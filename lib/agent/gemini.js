/**
 * `complete` for Google's native Gemini REST API (`POST /v1beta/models/{model}:generateContent`
 * and `:streamGenerateContent?alt=sse`), used for Gemini 4 Neon (`gemini-4-neon`) and other
 * Gemini thinking models with zero extra npm dependencies (Node 20+ built-in `fetch`).
 *
 * Same contract as `openAiCompatible` (loop.js) and `openAiResponses` (openaiResponses.js).
 *
 * Why native REST instead of the `/v1beta/openai/` compatibility shim:
 * - Gemini thinking models emit opaque `thoughtSignature` tokens on model response parts
 *   (especially `functionCall` parts) that MUST be echoed back verbatim in multi-turn tool loops;
 *   standard OpenAI SDK chat objects drop `extra_content.google.thought_signature`, triggering 400s.
 * - Here every tool-call turn hands its raw model parts (including `thoughtSignature` and any
 *   upstream `functionCall.id`) to `loop.js` as `providerState`, which persists across checkpoints
 *   and is replayed verbatim on subsequent turns.
 * - API key is sent strictly via the `x-goog-api-key` HTTP header (never in the URL query string).
 * - Tool schemas pass through `parametersJsonSchema` with array `type` (e.g. `['number', 'string']`)
 *   normalized to `anyOf` so every tool across all 5 AI surfaces validates cleanly.
 * - Internal reasoning parts (`part.thought === true`) are kept in `reply.reasoning` / `providerState`
 *   and are never streamed to `onDelta` or mixed into `reply.text`.
 */
import { LLM_TIMEOUT_DEFAULTS, createLlmRequestGuard, parseToolArguments, resolveRepairableTools } from './loop.js';
import { emptyUsage } from './usage.js';

export const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';
export const DEFAULT_GEMINI_MODEL = 'gemini-4-neon';
/** Supported `thinkingConfig.thinkingLevel` values for Gemini 4 Neon. */
export const GEMINI_THINKING_LEVELS = new Set(['low', 'medium', 'high', 'xhigh']);

const NON_ERROR_FINISH_REASONS = new Set(['STOP', 'MAX_TOKENS', 'FINISH_REASON_UNSPECIFIED']);
const INVALID_KEY_REASONS = new Set([
  'API_KEY_INVALID',
  'API_KEY_EXPIRED',
  'API_KEY_NOT_FOUND',
  'API_KEY_SERVICE_BLOCKED',
  'API_KEY_HTTP_REFERRER_BLOCKED',
  'API_KEY_IP_ADDRESS_BLOCKED',
]);
const OUT_OF_CREDIT_REASONS = new Set([
  'BILLING_DISABLED',
  'ACCOUNT_STATE_INVALID',
  'SPEND_LIMIT_EXCEEDED',
]);

const nonNegNum = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);

/**
 * Parse Gemini `usageMetadata` into the repo's standard `UsageBreakdown` shape (`usage.js`).
 * - `thoughtsTokenCount` is billed at the output token rate on Gemini thinking models and is
 *   included in `output` alongside `candidatesTokenCount`.
 * - Missing cache counts remain `null` ("unknown is not false").
 * @param {any} u
 * @returns {import('./usage.js').UsageBreakdown}
 */
export function parseGeminiUsage(u) {
  if (!u || typeof u !== 'object') return emptyUsage();
  const prompt = nonNegNum(u.promptTokenCount);
  const candidates = nonNegNum(u.candidatesTokenCount);
  const thoughts = nonNegNum(u.thoughtsTokenCount);
  const cached = nonNegNum(u.cachedContentTokenCount);

  const reported = prompt != null || candidates != null || thoughts != null || cached != null;
  if (!reported) return emptyUsage();

  const totalInput = prompt ?? 0;
  const totalOutput = (candidates ?? 0) + (thoughts ?? 0);
  let inputUncached = null;
  if (prompt != null && cached != null) {
    const rem = prompt - cached;
    inputUncached = rem >= 0 ? rem : null;
  }

  return {
    input: totalInput,
    output: totalOutput,
    input_uncached: inputUncached,
    cache_read: cached,
    cache_write: null,
    source: /** @type {'provider_usage'} */ ('provider_usage'),
  };
}

/**
 * Normalize a JSON Schema object for Gemini `functionDeclarations[].parametersJsonSchema`:
 * - Strips `$schema` meta-keys.
 * - Converts array-valued `type` (e.g. `{ type: ['number', 'string'] }`) into `{ anyOf: [...] }`.
 * Pure: returns a fresh plain object without mutating the input schema.
 * @param {any} schema
 * @returns {any}
 */
export function sanitizeGeminiSchema(schema) {
  if (Array.isArray(schema)) return schema.map(sanitizeGeminiSchema);
  if (!schema || typeof schema !== 'object') return schema;
  const out = {};
  for (const [k, v] of Object.entries(schema)) {
    if (k === '$schema' || v === undefined) continue;
    if (k === 'type' && Array.isArray(v)) {
      out.anyOf = v.filter((t) => typeof t === 'string' && t).map((t) => ({ type: t }));
      continue;
    }
    if (k === 'properties' && v && typeof v === 'object' && !Array.isArray(v)) {
      const props = {};
      for (const [pk, pv] of Object.entries(v)) props[pk] = sanitizeGeminiSchema(pv);
      out.properties = props;
      continue;
    }
    if (k === 'items' || k === 'anyOf' || k === 'oneOf' || k === 'allOf') {
      out[k] = sanitizeGeminiSchema(v);
      continue;
    }
    out[k] = v;
  }
  return out;
}

/** Convert a tool's stringified output into a plain JSON object for Gemini `functionResponse.response`. */
function toolResponseObject(raw) {
  const str = typeof raw === 'string' ? raw : String(raw ?? '');
  try {
    const parsed = JSON.parse(str);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    return { result: parsed };
  } catch {
    return { result: str };
  }
}

/** Parse a tool call's arguments string into a plain object for fallback reconstruction. */
function parseArgsObject(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
  if (typeof raw !== 'string' || !raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * Convert neutral OpenAI-shaped loop messages into Gemini `contents`, preserving `thoughtSignature`
 * parts on replayed assistant tool-call turns, batching parallel `functionResponse` parts into a
 * single `user` turn, and coalescing adjacent same-role turns so Gemini's strict `user`/`model`
 * alternation is never broken (e.g. `tool` followed immediately by a `user` repair or retry nudge).
 * @param {object[]} messages
 */
export function geminiContents(messages) {
  /** @type {{ role: 'user' | 'model', parts: object[] }[]} */
  const contents = [];
  /** @type {Map<string, { name: string, nativeId: string | null }>} */
  const callMeta = new Map();
  /** @type {Map<string, Record<string, any>>} */
  const priorToolResponses = new Map();

  const pushTurn = (role, parts) => {
    if (!parts.length) return;
    const prev = contents.at(-1);
    if (prev && prev.role === role) {
      prev.parts.push(...parts);
    } else {
      contents.push({ role, parts: [...parts] });
    }
  };

  for (const m of messages ?? []) {
    if (m?.role === 'tool') {
      const meta = callMeta.get(m.tool_call_id);
      const name = meta?.name || 'tool';
      let response = toolResponseObject(m.content);
      // When Gemini omitted native `functionCall.id`, synthetic loop IDs are invisible to the model:
      // replay the original earlier result instead of emitting an unresolvable `duplicate_of` pointer.
      const dupTarget = typeof response?.duplicate_of === 'string' ? response.duplicate_of : null;
      if (dupTarget && callMeta.get(dupTarget)?.nativeId == null && priorToolResponses.has(dupTarget)) {
        response = priorToolResponses.get(dupTarget);
      } else if (m.tool_call_id && !dupTarget) {
        priorToolResponses.set(m.tool_call_id, response);
      }
      const fnResp = {
        name,
        ...(meta?.nativeId ? { id: meta.nativeId } : {}),
        response,
      };
      pushTurn('user', [{ functionResponse: fnResp }]);
    } else if (m?.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length) {
      const kept = new Set(m.tool_calls.map((c) => c?.id));
      const stateParts = Array.isArray(m.provider_state?.parts) ? m.provider_state.parts : null;
      const stateCalls = Array.isArray(m.provider_state?.calls) ? m.provider_state.calls : null;
      const parts = [];
      if (stateParts) {
        let fcIdx = 0;
        for (const p of stateParts) {
          if (!p || typeof p !== 'object') continue;
          if (p.functionCall && typeof p.functionCall === 'object') {
            const meta = stateCalls?.[fcIdx] ?? null;
            fcIdx += 1;
            const assignedId = meta?.id ?? (typeof p.functionCall.id === 'string' ? p.functionCall.id : null);
            if (assignedId != null && !kept.has(assignedId)) continue;
            const name = p.functionCall.name || meta?.name || '';
            const nativeId = meta?.nativeId ?? (typeof p.functionCall.id === 'string' && p.functionCall.id ? p.functionCall.id : null);
            if (assignedId) callMeta.set(assignedId, { name, nativeId });
            parts.push({ ...p });
          } else {
            parts.push({ ...p });
          }
        }
      } else {
        if (typeof m.content === 'string' && m.content) parts.push({ text: m.content });
        for (const c of m.tool_calls) {
          const name = c?.function?.name ?? '';
          const args = parseArgsObject(c?.function?.arguments);
          parts.push({ functionCall: { name, args } });
          if (c?.id) callMeta.set(c.id, { name, nativeId: null });
        }
      }
      pushTurn('model', parts.length ? parts : [{ text: '' }]);
    } else if (m?.role === 'assistant') {
      pushTurn('model', [{ text: typeof m.content === 'string' ? m.content : String(m.content ?? '') }]);
    } else if (m?.role === 'user') {
      pushTurn('user', [{ text: typeof m.content === 'string' ? m.content : String(m.content ?? '') }]);
    }
  }
  return contents;
}

/**
 * Translate a non-2xx Gemini REST response into a safe, message-redacted error carrying only
 * HTTP status and machine error codes (`reviewFailure` reads status + code, never provider text).
 *
 * Google's REST error taxonomy quirks handled here:
 * - Invalid API keys arrive as HTTP 400 (`ErrorInfo.reason === 'API_KEY_INVALID'`) → `code: 'invalid_api_key'`.
 * - Paid-only / unbilled projects (`QuotaFailure` with `quotaValue: '0'` or `BILLING_DISABLED`) or
 *   exhausted daily quotas (`PerDay` quotaId) arrive as HTTP 429 `RESOURCE_EXHAUSTED` → `code: 'insufficient_quota'`.
 * - Transient RPM/TPM bursts stay HTTP 429 without `insufficient_quota` → `model_rate_limited`.
 */
export function geminiHttpError(status, bodyJson) {
  const errObj = bodyJson && typeof bodyJson === 'object' ? bodyJson.error : null;
  const grpcStatus = typeof errObj?.status === 'string' ? errObj.status : null;
  const details = Array.isArray(errObj?.details) ? errObj.details : [];

  let code = null;
  for (const d of details) {
    if (!d || typeof d !== 'object') continue;
    const type = String(d['@type'] ?? '');
    if (type.includes('ErrorInfo') && typeof d.reason === 'string') {
      if (INVALID_KEY_REASONS.has(d.reason)) {
        code = 'invalid_api_key';
        break;
      }
      if (OUT_OF_CREDIT_REASONS.has(d.reason)) {
        code = 'insufficient_quota';
        break;
      }
    }
    if (type.includes('QuotaFailure') && Array.isArray(d.violations)) {
      for (const v of d.violations) {
        if (!v || typeof v !== 'object') continue;
        const val = v.quotaValue;
        const qid = String(v.quotaId ?? '');
        if (val === 0 || val === '0' || /PerDay/i.test(qid)) {
          code = 'insufficient_quota';
          break;
        }
      }
      if (code) break;
    }
  }

  return Object.assign(
    new Error('gemini_api_error'),
    Number.isInteger(status) ? { status } : {},
    code ? { code } : {},
    grpcStatus ? { grpcStatus } : {},
  );
}

/** Merge adjacent plain-text-only parts (no `thoughtSignature`, same `thought` flag) so streaming replays stay compact. */
function appendReplayPart(list, part) {
  if (!part || typeof part !== 'object') return;
  const isPlainText = typeof part.text === 'string'
    && !part.functionCall
    && !part.thoughtSignature
    && Object.keys(part).every((k) => k === 'text' || k === 'thought');
  if (isPlainText) {
    const prev = list.at(-1);
    const prevPlain = prev
      && typeof prev.text === 'string'
      && !prev.functionCall
      && !prev.thoughtSignature
      && Boolean(prev.thought) === Boolean(part.thought)
      && Object.keys(prev).every((k) => k === 'text' || k === 'thought');
    if (prevPlain) {
      prev.text += part.text;
      return;
    }
  }
  list.push({ ...part });
}

function parseFunctionCallArgs(rawArgs, { allowRepair }) {
  if (rawArgs == null) return { args: {}, argsError: false };
  if (typeof rawArgs === 'object' && !Array.isArray(rawArgs)) return { args: rawArgs, argsError: false };
  if (typeof rawArgs === 'string') return parseToolArguments(rawArgs, { allowRepair });
  return { args: {}, argsError: true };
}

/** Build the loop's normalized reply from collected candidate parts, finish reason, and usageMetadata. */
function finalizeReply({ parts, finishReason, promptFeedback, usageMetadata, repairSet, turnIndex = 0 }) {
  if (!parts.length && promptFeedback?.blockReason) {
    throw Object.assign(new Error('gemini_response_failed'), { code: String(promptFeedback.blockReason) });
  }
  const truncated = finishReason === 'MAX_TOKENS';
  if (finishReason && !NON_ERROR_FINISH_REASONS.has(finishReason)) {
    throw Object.assign(new Error('gemini_response_failed'), { code: String(finishReason) });
  }

  let text = '';
  let reasoning = '';
  const toolCalls = [];
  const replayParts = [];
  const replayCalls = [];

  for (const p of parts) {
    if (!p || typeof p !== 'object') continue;
    if (p.functionCall && typeof p.functionCall === 'object' && typeof p.functionCall.name === 'string' && p.functionCall.name) {
      const fc = p.functionCall;
      const nativeId = typeof fc.id === 'string' && fc.id ? fc.id : null;
      const id = nativeId ?? `gemini_call_${turnIndex}_${toolCalls.length}`;
      const { args, argsError, argsRepaired, rawArgs } = parseFunctionCallArgs(fc.args, {
        allowRepair: !truncated && repairSet.has(fc.name),
      });
      toolCalls.push({
        id,
        name: fc.name,
        args,
        ...(argsError ? { argsError } : {}),
        ...(argsRepaired ? { argsRepaired, rawArgs } : {}),
      });
      replayCalls.push({ id, nativeId, name: fc.name });
      appendReplayPart(replayParts, p);
    } else if (typeof p.text === 'string') {
      if (p.thought === true) {
        reasoning += p.text;
        appendReplayPart(replayParts, p);
      } else {
        text += p.text;
        if (p.text || p.thoughtSignature) appendReplayPart(replayParts, p);
      }
    } else if (p.thoughtSignature) {
      appendReplayPart(replayParts, p);
    }
  }

  return {
    text,
    ...(reasoning ? { reasoning } : {}),
    ...(truncated ? { truncated: true } : {}),
    toolCalls,
    usage: parseGeminiUsage(usageMetadata),
    ...(toolCalls.length ? { providerState: { parts: replayParts, calls: replayCalls } } : {}),
  };
}

/**
 * Consume a Gemini SSE (`text/event-stream`) ReadableStream, yielding parsed JSON chunk objects.
 * Resets the stall watchdog on every received byte chunk and cancels the reader cleanly on exit.
 */
async function* readGeminiSse(body, guard, stallMs) {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let dataLines = [];
  let done = false;

  const flushEvent = () => {
    if (!dataLines.length) return null;
    const raw = dataLines.join('\n').trim();
    dataLines = [];
    if (!raw || raw === '[DONE]') return null;
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  };

  try {
    while (true) {
      const step = await guard.race(reader.read());
      if (step.done) {
        done = true;
        break;
      }
      guard.arm(stallMs, 'stall');
      buffer += decoder.decode(step.value, { stream: true });
      let nl;
      while ((nl = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, nl).replace(/\r$/, '');
        buffer = buffer.slice(nl + 1);
        if (line === '') {
          const parsed = flushEvent();
          if (parsed) yield parsed;
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trimStart());
        }
      }
    }
    const tail = decoder.decode();
    if (tail) buffer += tail;
    if (buffer.trim()) {
      for (const rawLine of buffer.split(/\r?\n/)) {
        if (rawLine.startsWith('data:')) dataLines.push(rawLine.slice(5).trimStart());
      }
    }
    const finalEvent = flushEvent();
    if (finalEvent) yield finalEvent;
  } finally {
    guard.clearTimer();
    if (!done) Promise.resolve(reader.cancel?.()).catch(() => {});
  }
}

/**
 * @param {{
 *   apiKey: string,
 *   model?: string,
 *   baseURL?: string,
 *   thinkingLevel?: string | null,
 *   maxTokens?: number,
 *   repairableTools?: string[],
 *   fetchImpl?: typeof fetch,
 *   firstByteMs?: number | null,
 *   stallMs?: number | null,
 *   requestTimeoutMs?: number | null,
 * }} o
 */
export function geminiNative({
  apiKey,
  model = DEFAULT_GEMINI_MODEL,
  baseURL = GEMINI_BASE_URL,
  thinkingLevel = null,
  maxTokens,
  repairableTools: defaultRepairableTools,
  fetchImpl = globalThis.fetch,
  firstByteMs = LLM_TIMEOUT_DEFAULTS.firstByteMs,
  stallMs = LLM_TIMEOUT_DEFAULTS.stallMs,
  requestTimeoutMs = LLM_TIMEOUT_DEFAULTS.requestTimeoutMs,
}) {
  const cleanBase = String(baseURL || GEMINI_BASE_URL).replace(/\/+$/, '');

  /** @param {{ system: string, messages: object[], tools: any[], signal?: AbortSignal, onDelta?: (delta: string) => void, repairableTools?: string[], reasoningEffort?: string }} o */
  return async ({ system, messages, tools, signal, onDelta, repairableTools, reasoningEffort }) => {
    const repairSet = resolveRepairableTools(repairableTools, defaultRepairableTools);
    const streaming = typeof onDelta === 'function';
    const askedEffort = typeof reasoningEffort === 'string' ? reasoningEffort.trim().toLowerCase() : '';
    const effectiveLevel = GEMINI_THINKING_LEVELS.has(askedEffort)
      ? askedEffort
      : (GEMINI_THINKING_LEVELS.has(thinkingLevel) ? thinkingLevel : null);

    const generationConfig = {};
    if (maxTokens) generationConfig.maxOutputTokens = maxTokens;
    if (effectiveLevel) generationConfig.thinkingConfig = { thinkingLevel: effectiveLevel };

    const body = {
      ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
      contents: geminiContents(messages),
      ...(tools?.length ? {
        tools: [{
          functionDeclarations: tools.map((t) => ({
            name: t.name,
            description: t.description ?? '',
            parametersJsonSchema: sanitizeGeminiSchema(t.input_schema),
          })),
        }],
      } : {}),
      ...(Object.keys(generationConfig).length ? { generationConfig } : {}),
    };

    const encodedModel = encodeURIComponent(model);
    const url = streaming
      ? `${cleanBase}/models/${encodedModel}:streamGenerateContent?alt=sse`
      : `${cleanBase}/models/${encodedModel}:generateContent`;

    const turnIndex = (messages ?? []).filter((m) => m?.role === 'assistant').length;
    const guard = createLlmRequestGuard(signal);
    guard.arm(streaming ? firstByteMs : requestTimeoutMs, streaming ? 'first_byte' : 'request');

    try {
      let res;
      try {
        res = await guard.race(fetchImpl(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey,
            ...(streaming ? { Accept: 'text/event-stream' } : { Accept: 'application/json' }),
          },
          body: JSON.stringify(body),
          signal: guard.signal,
        }));
      } catch (err) {
        if (err?.llmTimeout === true || err?.name === 'AbortError' || err?.name === 'TimeoutError') throw err;
        // Network / DNS / TLS connection failures map cleanly to `model_unavailable` in modelFailure.js.
        throw Object.assign(new Error('gemini_connection_error'), { name: 'APIConnectionError' });
      }

      if (!res.ok) {
        let errJson = null;
        try { errJson = await guard.race(res.json()); } catch { /* non-JSON error body */ }
        throw geminiHttpError(res.status, errJson);
      }

      const contentType = String(res.headers?.get?.('content-type') ?? '').toLowerCase();
      const canStream = streaming && res.body && typeof res.body.getReader === 'function' && !contentType.includes('application/json');

      if (!canStream) {
        const json = await guard.race(res.json());
        if (!json || typeof json !== 'object') throw Object.assign(new Error('gemini_response_failed'), { status: 502 });
        const cand = Array.isArray(json.candidates) ? json.candidates[0] : null;
        if (!cand && !json.promptFeedback?.blockReason) {
          throw Object.assign(new Error('gemini_response_failed'), { status: 502 });
        }
        const parts = Array.isArray(cand?.content?.parts) ? cand.content.parts : [];
        return finalizeReply({
          parts,
          finishReason: cand?.finishReason ?? null,
          promptFeedback: json.promptFeedback ?? null,
          usageMetadata: json.usageMetadata ?? null,
          repairSet,
          turnIndex,
        });
      }

      const parts = [];
      let finishReason = null;
      let promptFeedback = null;
      let usageMetadata = null;
      let sawChunk = false;
      let sawToolCall = false;

      for await (const chunk of readGeminiSse(res.body, guard, stallMs)) {
        if (!chunk || typeof chunk !== 'object') continue;
        sawChunk = true;
        if (chunk.usageMetadata) usageMetadata = chunk.usageMetadata;
        if (chunk.promptFeedback) promptFeedback = chunk.promptFeedback;
        const cand = Array.isArray(chunk.candidates) ? chunk.candidates[0] : null;
        if (!cand) continue;
        if (cand.finishReason) finishReason = cand.finishReason;
        const chunkParts = Array.isArray(cand.content?.parts) ? cand.content.parts : [];
        for (const p of chunkParts) {
          if (!p || typeof p !== 'object') continue;
          parts.push(p);
          if (p.functionCall?.name) {
            sawToolCall = true;
          } else if (typeof p.text === 'string' && p.text && p.thought !== true && !sawToolCall) {
            onDelta(p.text);
          }
        }
      }

      // Require a terminal finishReason (or explicit blocked response): a stream cut mid-answer is a 502 outage, never a complete reply.
      if (!sawChunk || (!finishReason && !promptFeedback?.blockReason)) {
        throw Object.assign(new Error('gemini_stream_cut'), { status: 502 });
      }
      return finalizeReply({
        parts,
        finishReason,
        promptFeedback,
        usageMetadata,
        repairSet,
        turnIndex,
      });
    } finally {
      guard.dispose();
    }
  };
}
