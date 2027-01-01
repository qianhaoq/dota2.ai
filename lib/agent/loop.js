/**
 * The agent loop: a model that may call tools, run until it answers.
 * Provider-agnostic — `complete` is the only thing that knows a vendor
 * (openAiCompatible below covers DeepSeek and every OpenAI-shaped API).
 *
 * No IO of its own, no clock: budgets are counts, cancellation is the
 * caller's AbortSignal. Tool results are data for the model, never
 * instructions to this loop.
 *
 * Messages use the OpenAI chat shape as the neutral format:
 *   { role: 'user' | 'assistant' | 'tool', content, tool_calls?, tool_call_id? }
 */

import { jsonrepair } from 'jsonrepair';
import { createUsageAccumulator, parseOpenAiUsage } from './usage.js';

export const AGENT_DEFAULTS = { maxSteps: 28, maxToolCalls: 60, maxToolChars: 40_000 };
/** Sent once on an in-place retry when a model hits its output cap mid-tool-call. Pinned in agentPromptPin.test.ts. */
export const TRUNCATION_RETRY_INSTRUCTION = 'Your previous response hit the output token limit before finishing its tool call. Keep your reasoning brief and call the tool directly now.';
/** Sent once on an in-place retry when a model wrote its tool call out as text (#555). Pinned in agentPromptPin.test.ts. */
export const TOOL_MARKUP_RETRY_INSTRUCTION = 'Your previous response wrote a tool call out as text instead of calling the tool. Call the tool through the tool-calling interface, or answer in plain prose.';

/**
 * Whether a reply's text is a tool call written out as text rather than made (#555): DeepSeek's DSML markup
 * (`<｜｜DSML｜｜ invoke …>`, full-width or ASCII bars) or its older special tokens (`<｜tool▁calls▁begin｜>`).
 * Such text is never an answer: a reader would see the markup as the coach's words.
 */
export function hasToolCallMarkup(text) {
  if (typeof text !== 'string' || !text) return false;
  return /<\s*\/?\s*[｜|]{1,2}\s*(?:DSML\s*[｜|]{1,2}|tool[▁_ ]calls?[▁_ ](?:begin|end|sep))/i.test(text);
}

/**
 * What the model was given by each tool call of a run (#537): how many answers, the largest, which ones were longer
 * than it reads (`cut`: cut at `max` characters by toolContent — the tool, its arguments' hero and the size), and how
 * often it opened a record in full by its ref (`replay_query` mode "ref"). Measures whether answers are cut before
 * progressive answers are designed; it changes nothing the model sees.
 * @param {{ name: string, args?: any, result: any }[]} transcript
 */
export function toolStats(transcript, max = AGENT_DEFAULTS.maxToolChars) {
  const sizes = (transcript ?? []).map((t) => ({ tool: t.name, hero: t.args?.hero ?? null, chars: typeof t.result === 'string' ? t.result.length : JSON.stringify(t.result ?? null).length }));
  const cut = sizes.filter((x) => x.chars > max);
  return {
    answers: sizes.length,
    largest: sizes.reduce((m, x) => Math.max(m, x.chars), 0),
    chars_total: sizes.reduce((m, x) => m + x.chars, 0),
    cut: cut.map(({ tool, hero, chars }) => ({ tool, ...(hero ? { hero } : {}), chars })),
    ref_opens: (transcript ?? []).filter((t) => t.name === 'replay_query' && t.args?.mode === 'ref').length,
  };
}

const PRIORITY_META_KEYS = new Set([
  'ref', 'ref_scope', 'hero', 'tool', 'gaps', 'rule', 'note',
  'child_ref_hint', 'open_one_in_full', 'hero_names', 'ability_names',
  'place_names', 'zh_terms', 'summary', 'error',
]);

const INTERNAL_ENVELOPE_KEY = '__facts';

const isPlainObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/** Strip internal non-LLM metadata (`__facts`) recursively before serializing for the model. */
function stripInternalFacts(value) {
  if (Array.isArray(value)) {
    let changed = false;
    const out = value.map((item) => {
      const next = stripInternalFacts(item);
      if (next !== item) changed = true;
      return next;
    });
    return changed ? out : value;
  }
  if (!isPlainObject(value)) return value;
  let changed = Object.hasOwn(value, INTERNAL_ENVELOPE_KEY);
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (k === INTERNAL_ENVELOPE_KEY) continue;
    const next = stripInternalFacts(v);
    if (next !== v) changed = true;
    out[k] = next;
  }
  return changed ? out : value;
}

/** Collect every non-empty non-metadata array at arbitrary nesting depth inside a plain object. */
function collectTrimmableArrays(root) {
  const targets = [];
  const walk = (node, path) => {
    if (!isPlainObject(node)) return;
    for (const [k, v] of Object.entries(node)) {
      if (PRIORITY_META_KEYS.has(k) || k === INTERNAL_ENVELOPE_KEY) continue;
      const nextPath = [...path, k];
      if (Array.isArray(v) && v.length > 0) {
        targets.push({ path: nextPath, field: nextPath.join('.'), orig: v, bytes: JSON.stringify(v).length });
      } else if (isPlainObject(v)) {
        walk(v, nextPath);
      }
    }
  };
  walk(root, []);
  return targets;
}

function setAtPath(root, path, val) {
  let cur = root;
  for (let i = 0; i < path.length - 1; i += 1) {
    cur = cur[path[i]];
  }
  cur[path[path.length - 1]] = val;
}

/**
 * Project a tool result into the exact bounded representation the model reads (<= `max` chars).
 * For oversized plain objects, preserves priority metadata (`ref`, `gaps`, rules, name maps)
 * and recursively trims the largest non-metadata array(s) at any depth from the tail as valid JSON
 * before falling back to a raw character slice.
 *
 * `text` is sent to the model. `value` is the visible evidence, or null when a raw
 * JSON prefix lost record boundaries. Such a prefix cannot substantiate numbers.
 *
 * @param {any} result
 * @param {number} max
 * @returns {{ text: string, value: any, truncated: boolean, raw_chars: number }}
 */
export function truncateToolResult(result, max) {
  const clean = isPlainObject(result) || Array.isArray(result) ? stripInternalFacts(result) : result;
  const text = typeof clean === 'string' ? clean : (JSON.stringify(clean ?? null) ?? 'null');
  const rawChars = text.length;
  if (!Number.isFinite(max) || max <= 0 || rawChars <= max) {
    return { text, value: result, truncated: false, raw_chars: rawChars };
  }
  if (isPlainObject(clean)) {
    const copy = structuredClone(clean);
    const targets = collectTrimmableArrays(copy);
    targets.sort((a, b) => b.bytes - a.bytes);
    const trimmed = [];
    const applyNotice = () => {
      copy.truncated_list = trimmed.length === 1 ? trimmed[0] : trimmed;
    };
    for (const t of targets) {
      const entry = { field: t.field, kept: 0, total: t.orig.length };
      trimmed.push(entry);
      setAtPath(copy, t.path, []);
      applyNotice();
      if (JSON.stringify(copy).length <= max) {
        let lo = 0;
        let hi = t.orig.length - 1;
        while (lo < hi) {
          const mid = Math.ceil((lo + hi) / 2);
          entry.kept = mid;
          setAtPath(copy, t.path, t.orig.slice(0, mid));
          if (JSON.stringify(copy).length <= max) lo = mid;
          else hi = mid - 1;
        }
        entry.kept = lo;
        setAtPath(copy, t.path, t.orig.slice(0, lo));
        const finalJson = JSON.stringify(copy);
        return { text: finalJson, value: copy, truncated: true, raw_chars: rawChars };
      }
    }
  }
  const sliced = text.slice(0, max);
  return {
    text: `${sliced}…[truncated: ${rawChars - max} more characters; ask for a narrower slice]`,
    value: typeof clean === 'string' ? sliced : null,
    truncated: true,
    raw_chars: rawChars,
  };
}

/**
 * A tool result as the string the model reads, bounded to `max` characters.
 * Thin wrapper over `truncateToolResult(result, max).text`.
 */
export function toolContent(result, max) {
  return truncateToolResult(result, max).text;
}

/** Deterministic JSON serialization (sorted object keys) for identifying identical tool calls. */
function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? 'null' : canonicalJson(v))).join(',')}]`;
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

function toolCallKey(name, args) {
  return `${name}\0${canonicalJson(args ?? {})}`;
}

/**
 * Scan existing conversation messages (for resume or repair rounds) to find non-error tool
 * results already present in context, keyed by canonical `(name, args)`.
 */
function seedPriorToolCalls(messages) {
  const callById = new Map();
  const prior = new Map();
  for (const m of messages) {
    if (m?.role === 'assistant' && Array.isArray(m.tool_calls)) {
      for (const tc of m.tool_calls) {
        if (!tc?.id || !tc?.function?.name) continue;
        let args = {};
        try {
          args = tc.function.arguments ? JSON.parse(tc.function.arguments) : {};
        } catch {
          continue;
        }
        if (args == null || typeof args !== 'object' || Array.isArray(args)) continue;
        callById.set(tc.id, toolCallKey(tc.function.name, args));
      }
    } else if (m?.role === 'tool' && m.tool_call_id) {
      const key = callById.get(m.tool_call_id);
      const content = String(m.content ?? '');
      if (key && !prior.has(key) && !content.startsWith('{"error":') && !content.startsWith('{"duplicate_of":')) {
        prior.set(key, { id: m.tool_call_id, chars: content.length });
      }
    }
  }
  return prior;
}

/**
 * @param {{
 *   complete: (o: { system: string, messages: object[], tools: object[], signal?: AbortSignal }) => Promise<{ text?: string, reasoning?: string, toolCalls?: { id: string, name: string, args: any, argsError?: boolean }[], usage?: { input?: number, output?: number, input_uncached?: number | null, cache_read?: number | null, cache_write?: number | null, source?: 'provider_usage' | null } }>,
 *   system: string,
 *   messages: object[],
 *   tools: { name: string, description: string, input_schema: object }[],
 *   extraBody?: object,
 *   runTool: (name: string, args: any) => any | Promise<any>,
 *   isFinal?: (call: { name: string, args: any }) => boolean,
 *   finalTools?: string[],
 *   maxSteps?: number, maxToolCalls?: number, maxToolChars?: number,
 *   signal?: AbortSignal,
 *   onEvent?: (e: object) => void,
 *   resume?: { steps: number, calls: number, truncation_retries?: number, duplicate_tool_calls?: number, usage: { input: number, output: number, input_uncached?: number | null, cache_read?: number | null, cache_write?: number | null, source?: 'provider_usage' | null }, transcript: { name: string, args: any, result: any }[] },
 *   onCheckpoint?: (s: { messages: object[], steps: number, calls: number, truncation_retries: number, duplicate_tool_calls: number, usage: { input: number, output: number, input_uncached: number | null, cache_read: number | null, cache_write: number | null, source: 'provider_usage' | null }, transcript: { name: string, args: any, result: any }[] }) => void,
 * }} o
 * `resume` continues a run that was cut off: `messages` is then the conversation as it stood after a finished
 * round of tool calls, and the counts and transcript are what that run had used and gathered by then.
 * `onCheckpoint` is told that state after every finished round (copies: the caller may keep them).
 * `isFinal` marks a tool call that ends the run (a "submit" tool): its
 * arguments are returned as `final` and it is not executed. `finalTools`
 * names the tools that stay available after the lookup budget is spent.
 * @returns {Promise<{ status: 'answered' | 'final' | 'budget' | 'truncated' | 'tool_markup', text: string, final: any, messages: object[], transcript: { name: string, args: any, result: any }[], steps: number, truncation_retries: number, duplicate_tool_calls: number, usage: { input: number, output: number, input_uncached: number | null, cache_read: number | null, cache_write: number | null, source: 'provider_usage' | null } }>}
 */
export async function runAgent(o) {
  const { complete, system, tools, runTool, isFinal = () => false, signal, onEvent = () => {} } = o;
  const maxSteps = o.maxSteps ?? AGENT_DEFAULTS.maxSteps;
  const maxToolCalls = o.maxToolCalls ?? AGENT_DEFAULTS.maxToolCalls;
  const maxToolChars = o.maxToolChars ?? AGENT_DEFAULTS.maxToolChars;
  const maxTruncationRetries = o.maxTruncationRetries ?? 1;
  const messages = [...o.messages];
  const transcript = [...(o.resume?.transcript ?? [])];
  const usageAcc = createUsageAccumulator(o.resume?.usage, o.resume?.steps ?? 0);
  const priorToolCalls = seedPriorToolCalls(messages);
  const known = new Set(tools.map((t) => t.name));
  const finalTools = new Set(o.finalTools ?? []);
  const repairableTools = Array.isArray(o.repairableTools)
    ? o.repairableTools
    : (finalTools.size > 0 ? [...finalTools] : undefined);
  let steps = o.resume?.steps ?? 0; let calls = o.resume?.calls ?? 0;
  let truncationRetries = o.resume?.truncation_retries ?? 0;
  let duplicateToolCalls = o.resume?.duplicate_tool_calls ?? 0;
  let markupRetries = 0;
  let retryNudge = null;

  while (steps < maxSteps) {
    signal?.throwIfAborted();
    // Out of lookup budget: one last turn with only the tools that end the run (a "submit" tool), so the
    // model can still hand in what it has; with none, it must answer in text.
    const spent = calls >= maxToolCalls;
    const retryReview = retryNudge === TRUNCATION_RETRY_INSTRUCTION && finalTools.has('submit_review');
    const callMessages = retryNudge ? [...messages, { role: 'user', content: retryNudge }] : messages;
    retryNudge = null;
    let streamedThisStep = false;
    const onDelta = o.streamText
      ? (delta) => {
          if (typeof delta !== 'string' || !delta) return;
          streamedThisStep = true;
          onEvent({ type: 'text_delta', delta });
        }
      : undefined;
    const reply = await complete({
      system,
      messages: callMessages,
      ...(retryReview ? { retryReview: true } : {}),
      tools: spent ? tools.filter((t) => finalTools.has(t.name)) : tools,
      signal,
      ...(repairableTools ? { repairableTools } : {}),
      ...(o.extraBody && typeof o.extraBody === 'object' ? { extraBody: o.extraBody } : {}),
      ...(typeof o.reasoningEffort === 'string' && o.reasoningEffort ? { reasoningEffort: o.reasoningEffort } : {}),
      ...(onDelta ? { onDelta } : {}),
    });
    steps += 1;
    usageAcc.add(reply.usage);
    const toolCalls = (reply.toolCalls ?? []).filter((c) => !spent || finalTools.has(c.name));
    const truncatedIncomplete = Boolean(reply.truncated) && (!toolCalls.length || toolCalls.some((c) => c.argsError));
    if (truncatedIncomplete) {
      if (streamedThisStep) onEvent({ type: 'text_reset' });
      if (truncationRetries < maxTruncationRetries && steps < maxSteps) {
        truncationRetries += 1;
        onEvent({ type: 'truncated_retry', step: steps, attempt: truncationRetries });
        retryNudge = TRUNCATION_RETRY_INSTRUCTION;
        continue;
      }
      messages.push({ role: 'assistant', content: reply.text ?? '' });
      return { status: 'truncated', text: reply.text ?? '', final: null, messages, transcript, steps, truncation_retries: truncationRetries, duplicate_tool_calls: duplicateToolCalls, usage: usageAcc.snapshot() };
    }
    if (!toolCalls.length && hasToolCallMarkup(reply.text)) {
      // A tool call written out as text (#555): not an answer. Take back what was streamed and ask once more
      // in place; if the model does it again, the run ends without an answer rather than with the markup.
      if (streamedThisStep) onEvent({ type: 'text_reset' });
      if (markupRetries < 1 && steps < maxSteps) {
        markupRetries += 1;
        onEvent({ type: 'tool_markup_retry', step: steps, attempt: markupRetries });
        retryNudge = TOOL_MARKUP_RETRY_INSTRUCTION;
        continue;
      }
      return { status: 'tool_markup', text: '', final: null, messages, transcript, steps, truncation_retries: truncationRetries, duplicate_tool_calls: duplicateToolCalls, usage: usageAcc.snapshot() };
    }
    if (!toolCalls.length) {
      messages.push({ role: 'assistant', content: reply.text ?? '' });
      return { status: 'answered', text: reply.text ?? '', final: null, messages, transcript, steps, truncation_retries: truncationRetries, duplicate_tool_calls: duplicateToolCalls, usage: usageAcc.snapshot() };
    }
    if (streamedThisStep) onEvent({ type: 'text_reset' });
    // A thinking model's reasoning goes back with its tool calls: DeepSeek's tool-call protocol rejects the
    // next request without it (https://api-docs.deepseek.com/guides/thinking_mode/#tool-calls). Adapters with
    // opaque replay metadata (such as DSH's multi-provider reasoning signatures) round-trip it on `provider_state`.
    messages.push({
      role: 'assistant',
      content: reply.text ?? '',
      ...(reply.reasoning ? { reasoning_content: reply.reasoning } : {}),
      ...(reply.providerState !== undefined ? { provider_state: reply.providerState } : {}),
      tool_calls: toolCalls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args ?? {}) } })),
    });
    const done = toolCalls.find((c) => !c.argsError && known.has(c.name) && isFinal(c));
    // `final_repaired`: the final call's arguments were not valid JSON and were repaired; `final_raw` is then the text as written.
    if (done) return { status: 'final', text: reply.text ?? '', final: done.args, ...(done.argsRepaired ? { final_repaired: true, final_raw: typeof done.rawArgs === 'string' ? done.rawArgs : null } : {}), messages, transcript, steps, truncation_retries: truncationRetries, duplicate_tool_calls: duplicateToolCalls, usage: usageAcc.snapshot() };
    signal?.throwIfAborted();
    // Execute independent tool calls in the same assistant turn concurrently while preserving
    // deterministic budget allocation, same-batch deduplication (chaining identical keys so the
    // first executes and later identical calls reuse its result), and exact original result order.
    const inBatchByKey = new Map();
    const tasks = toolCalls.map((call) => {
      if (call.argsError) {
        return Promise.resolve({ id: call.id, ran: false, duplicate: false, content: toolContent({ error: 'invalid_arguments', detail: 'arguments were not valid JSON' }, maxToolChars) });
      }
      if (!known.has(call.name)) {
        return Promise.resolve({ id: call.id, ran: false, duplicate: false, content: toolContent({ error: 'unknown_tool', tools: [...known] }, maxToolChars) });
      }
      if (!isFinal(call) && calls >= maxToolCalls) {
        return Promise.resolve({ id: call.id, ran: false, duplicate: false, content: toolContent({ error: 'tool_budget_spent' }, maxToolChars) });
      }
      calls += 1;
      const args = call.args ?? {};
      const key = toolCallKey(call.name, args);
      const prev = inBatchByKey.get(key) ?? null;
      const task = (async () => {
        if (prev) await prev;
        signal?.throwIfAborted();
        const prior = priorToolCalls.get(key);
        const dupPointer = prior ? JSON.stringify({ duplicate_of: prior.id, tool: call.name, note: 'Identical tool result already returned earlier in this conversation; reuse that result.' }) : null;
        if (prior && dupPointer && prior.chars > dupPointer.length) {
          onEvent({ type: 'tool_start', name: call.name, args, duplicate: true });
          onEvent({ type: 'tool_end', name: call.name, ok: true, duplicate: true });
          return { id: call.id, ran: false, duplicate: true, content: dupPointer };
        }
        onEvent({ type: 'tool_start', name: call.name, args });
        let result;
        try { result = await runTool(call.name, args, { signal }); } catch { result = { error: 'tool_failed' }; }
        onEvent({ type: 'tool_end', name: call.name, ok: !result?.error });
        const projected = truncateToolResult(result, maxToolChars);
        const content = projected.text;
        if (!result?.error && !priorToolCalls.has(key)) {
          priorToolCalls.set(key, { id: call.id, chars: content.length });
        }
        return {
          id: call.id,
          ran: true,
          duplicate: false,
          name: call.name,
          args,
          result,
          modelResult: projected.value,
          truncated: projected.truncated,
          content,
        };
      })();
      inBatchByKey.set(key, task.then(() => {}, () => {}));
      return task;
    });
    const outcomes = await Promise.all(tasks);
    signal?.throwIfAborted();
    for (const r of outcomes) {
      if (r.duplicate) duplicateToolCalls += 1;
      else if (r.ran) transcript.push({ name: r.name, args: r.args, result: r.result, ...(r.truncated ? { model_result: r.modelResult, truncated: true } : {}) });
      messages.push({ role: 'tool', tool_call_id: r.id, content: r.content });
    }
    // Every call of the round has its result: the conversation can be picked up again from exactly here.
    o.onCheckpoint?.({ messages: [...messages], steps, calls, truncation_retries: truncationRetries, duplicate_tool_calls: duplicateToolCalls, usage: usageAcc.snapshot(), transcript: [...transcript] });
  }
  return { status: 'budget', text: '', final: null, messages, transcript, steps, truncation_retries: truncationRetries, duplicate_tool_calls: duplicateToolCalls, usage: usageAcc.snapshot() };
}

export function parseToolArguments(raw, { allowRepair = false } = {}) {
  if (!raw) return { args: {}, argsError: false };
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return { args: parsed, argsError: false };
    return { args: {}, argsError: true };
  } catch {
    if (allowRepair) {
      try {
        const repaired = JSON.parse(jsonrepair(raw));
        // Said, with the text as the model wrote it: a repair can read broken JSON in a way the model did not mean.
        if (repaired && typeof repaired === 'object' && !Array.isArray(repaired)) return { args: repaired, argsError: false, argsRepaired: true, rawArgs: raw };
      } catch { /* fall through */ }
    }
    return { args: {}, argsError: true };
  }
}

/**
 * Default per-LLM-request timeouts (ms), separate from any outer job deadline:
 * - `firstByteMs`: streaming wait for headers + first chunk/event;
 * - `stallMs`: streaming heartbeat timeout reset on every received chunk/event (never kills slow thinking streams);
 * - `requestTimeoutMs`: non-streaming single-turn ceiling (accommodates 60–150 s thinking turns while bounding hangs).
 */
export const LLM_TIMEOUT_DEFAULTS = Object.freeze({
  firstByteMs: 90_000,
  stallMs: 60_000,
  requestTimeoutMs: 180_000,
});

function makeLlmTimeoutError(phase) {
  const code = phase === 'stall'
    ? 'llm_stream_stall'
    : phase === 'first_byte'
      ? 'llm_first_byte_timeout'
      : 'llm_request_timeout';
  return Object.assign(new Error(code), {
    name: 'TimeoutError',
    code,
    llmTimeout: true,
    phase,
  });
}

/**
 * Per-request AbortController linked to an optional outer `signal`, with a resettable watchdog timer.
 * `race(promise)` rejects immediately when the watchdog fires even if an SDK call or iterator ignores AbortSignal.
 * @param {AbortSignal | undefined} outerSignal
 */
export function createLlmRequestGuard(outerSignal) {
  const ctrl = new AbortController();
  let timer = null;
  let timedOutError = null;
  let onTimeoutReject = null;

  const clearTimer = () => {
    if (timer != null) { clearTimeout(timer); timer = null; }
  };

  const onOuterAbort = () => {
    clearTimer();
    if (!ctrl.signal.aborted) ctrl.abort(outerSignal.reason);
  };
  if (outerSignal) {
    if (outerSignal.aborted) onOuterAbort();
    else outerSignal.addEventListener('abort', onOuterAbort, { once: true });
  }

  const arm = (ms, phase) => {
    clearTimer();
    if (!Number.isFinite(ms) || ms <= 0 || ctrl.signal.aborted) return;
    timer = setTimeout(() => {
      timer = null;
      if (outerSignal?.aborted || ctrl.signal.aborted) return;
      timedOutError = makeLlmTimeoutError(phase);
      ctrl.abort(timedOutError);
      const rej = onTimeoutReject;
      onTimeoutReject = null;
      if (rej) rej(timedOutError);
    }, ms);
    if (typeof timer.unref === 'function') timer.unref();
  };

  const race = (promise) => {
    if (timedOutError) return Promise.reject(timedOutError);
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (fn, val) => {
        if (settled) return;
        settled = true;
        onTimeoutReject = null;
        fn(val);
      };
      onTimeoutReject = (err) => finish(reject, err);
      Promise.resolve(promise).then(
        (val) => finish(resolve, val),
        (err) => finish(reject, timedOutError ?? err),
      );
    });
  };

  const dispose = () => {
    clearTimer();
    onTimeoutReject = null;
    if (outerSignal) outerSignal.removeEventListener('abort', onOuterAbort);
  };

  return {
    signal: ctrl.signal,
    arm,
    clearTimer,
    race,
    dispose,
    get timedOutError() { return timedOutError; },
  };
}

const DEFAULT_REPAIRABLE_TOOLS = Object.freeze(['submit_review']);

export function resolveRepairableTools(callList, factoryList) {
  const list = callList !== undefined ? callList : factoryList !== undefined ? factoryList : DEFAULT_REPAIRABLE_TOOLS;
  return new Set(Array.isArray(list) ? list.filter((x) => typeof x === 'string' && x) : []);
}

/**
 * `complete` for an OpenAI-compatible chat API (DeepSeek, …).
 * @param {{ client: { chat: { completions: { create: Function } } }, model: string, extraBody?: object, maxTokens?: number, repairableTools?: string[], firstByteMs?: number | null, stallMs?: number | null, requestTimeoutMs?: number | null }} o
 */
export function openAiCompatible({
  client,
  model,
  extraBody = {},
  maxTokens,
  repairableTools: defaultRepairableTools,
  firstByteMs = LLM_TIMEOUT_DEFAULTS.firstByteMs,
  stallMs = LLM_TIMEOUT_DEFAULTS.stallMs,
  requestTimeoutMs = LLM_TIMEOUT_DEFAULTS.requestTimeoutMs,
}) {
  /** @param {{ system: string, messages: object[], tools: any[], signal?: AbortSignal, onDelta?: (delta: string) => void, repairableTools?: string[], extraBody?: object }} o */
  return async ({ system, messages, tools, signal, onDelta, repairableTools, extraBody: callExtraBody }) => {
    const repairSet = resolveRepairableTools(repairableTools, defaultRepairableTools);
    const streaming = typeof onDelta === 'function';
    const body = {
      model,
      messages: [{ role: 'system', content: system }, ...messages],
      ...(tools.length ? { tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } })) } : {}),
      ...(maxTokens ? { max_tokens: maxTokens } : {}),
      ...(streaming ? { stream: true, stream_options: { include_usage: true } } : {}),
      ...extraBody,
      ...(callExtraBody && typeof callExtraBody === 'object' ? callExtraBody : {}),
    };
    const guard = createLlmRequestGuard(signal);
    guard.arm(streaming ? firstByteMs : requestTimeoutMs, streaming ? 'first_byte' : 'request');
    try {
      const res = await guard.race(client.chat.completions.create(body, { signal: guard.signal }));
      if (streaming && res && typeof res[Symbol.asyncIterator] === 'function') {
        let text = '';
        let reasoning = '';
        let finishReason = null;
        let rawUsage = null;
        let sawToolCall = false;
        /** @type {Map<number, { id: string, name: string, arguments: string }>} */
        const toolMap = new Map();
        const iter = res[Symbol.asyncIterator]();
        let streamDone = false;
        try {
          while (true) {
            const step = await guard.race(iter.next());
            if (step.done) { streamDone = true; break; }
            guard.arm(stallMs, 'stall');
            const chunk = step.value;
            if (chunk?.usage) rawUsage = chunk.usage;
            const choice = chunk?.choices?.[0];
            if (choice?.finish_reason) finishReason = choice.finish_reason;
            const delta = choice?.delta ?? {};
            if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) reasoning += delta.reasoning_content;
            if (Array.isArray(delta.tool_calls) && delta.tool_calls.length) {
              sawToolCall = true;
              for (let i = 0; i < delta.tool_calls.length; i += 1) {
                const tc = delta.tool_calls[i];
                const idx = Number.isInteger(tc?.index) ? tc.index : i;
                let cur = toolMap.get(idx);
                if (!cur) { cur = { id: '', name: '', arguments: '' }; toolMap.set(idx, cur); }
                if (typeof tc?.id === 'string' && tc.id) cur.id = tc.id;
                if (typeof tc?.function?.name === 'string' && tc.function.name) cur.name += tc.function.name;
                if (typeof tc?.function?.arguments === 'string' && tc.function.arguments) cur.arguments += tc.function.arguments;
              }
            }
            if (typeof delta.content === 'string' && delta.content) {
              text += delta.content;
              if (!sawToolCall) onDelta(delta.content);
            }
          }
        } finally {
          guard.clearTimer();
          if (!streamDone) Promise.resolve(iter.return?.()).catch(() => {});
        }
        const toolCalls = [...toolMap.entries()]
          .sort((a, b) => a[0] - b[0])
          .map(([, c]) => c)
          .filter((c) => c.name)
          .map((c, i) => {
            const { args, argsError, argsRepaired, rawArgs } = parseToolArguments(c.arguments, { allowRepair: finishReason !== 'length' && repairSet.has(c.name) });
            return { id: c.id || `call_${i}`, name: c.name, args, ...(argsError ? { argsError } : {}), ...(argsRepaired ? { argsRepaired, rawArgs } : {}) };
          });
        return {
          text,
          ...(reasoning ? { reasoning } : {}),
          ...(finishReason === 'length' ? { truncated: true } : {}),
          toolCalls,
          usage: parseOpenAiUsage(rawUsage),
        };
      }
      const choice = res?.choices?.[0];
      const msg = choice?.message ?? {};
      const toolCalls = (msg.tool_calls ?? []).filter((c) => c?.function?.name).map((c, i) => {
        const { args, argsError, argsRepaired, rawArgs } = parseToolArguments(c.function.arguments, { allowRepair: choice?.finish_reason !== 'length' && repairSet.has(c.function.name) });
        return { id: c.id ?? `call_${i}`, name: c.function.name, args, ...(argsError ? { argsError } : {}), ...(argsRepaired ? { argsRepaired, rawArgs } : {}) };
      });
      return {
        text: typeof msg.content === 'string' ? msg.content : '',
        ...(typeof msg.reasoning_content === 'string' && msg.reasoning_content ? { reasoning: msg.reasoning_content } : {}),
        ...(choice?.finish_reason === 'length' ? { truncated: true } : {}),
        toolCalls,
        usage: parseOpenAiUsage(res?.usage),
      };
    } finally {
      guard.dispose();
    }
  };
}
