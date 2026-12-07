/**
 * `complete` for OpenAI's Responses API (POST /v1/responses), the one API where its models reason and call tools
 * together (providers.js). Same contract as loop.js's `openAiCompatible`; what differs is the wire.
 *
 * Nothing is kept at OpenAI (`store: false`): every request carries the whole conversation. A turn in which the
 * model called tools comes back as a list of items — its reasoning (encrypted), any text, the calls — and OpenAI's
 * guides (reasoning, function calling; read 2026-12-02) ask for those items back as they were, in their order,
 * followed by each call's output. So the reply hands the items to the loop as `providerState`, the loop keeps
 * them on the assistant turn (`provider_state`, checkpoints included), and the next request replays them.
 *
 * Written from the SDK's types (openai 4.104) and the guides, then run against the API on 2026-12-02: whole
 * reviews by gpt-6.2-sol, gpt-6.1-terra and gpt-6-luna (tool calls over several steps with the items replayed,
 * `strict: false` schemas, the cached-token count), and a streamed answer after a tool call.
 */
import { LLM_TIMEOUT_DEFAULTS, createLlmRequestGuard, openAiCompatible, parseToolArguments, resolveRepairableTools } from './loop.js';
import { geminiNative } from './gemini.js';
import { parseOpenAiUsage } from './usage.js';

/** Item types of a model turn that are replayed. Anything else the API might add is not sent back. */
const REPLAYED = new Set(['reasoning', 'message', 'function_call']);

/** The Responses usage, in the shape usage.js reads (an absent count stays absent). */
function usageOf(u) {
  if (!u || typeof u !== 'object') return parseOpenAiUsage(null);
  return parseOpenAiUsage({
    prompt_tokens: u.input_tokens,
    completion_tokens: u.output_tokens,
    ...(u.input_tokens_details && typeof u.input_tokens_details === 'object' ? { prompt_tokens_details: { cached_tokens: u.input_tokens_details.cached_tokens } } : {}),
  });
}

/** The conversation as Responses input items. */
export function responsesInput(messages) {
  const input = [];
  for (const m of messages ?? []) {
    if (m?.role === 'tool') {
      input.push({ type: 'function_call_output', call_id: m.tool_call_id, output: String(m.content ?? '') });
    } else if (m?.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length) {
      // Only the calls the loop kept have an output coming: a call with none is an error at the API.
      const kept = new Set(m.tool_calls.map((c) => c?.id));
      const items = Array.isArray(m.provider_state?.output) ? m.provider_state.output : null;
      if (items) {
        for (const it of items) if (it?.type !== 'function_call' || kept.has(it.call_id)) input.push(it);
      } else {
        // A turn with no items of its own (not written through this adapter): its text and its calls.
        if (typeof m.content === 'string' && m.content) input.push({ role: 'assistant', content: m.content });
        for (const c of m.tool_calls) input.push({ type: 'function_call', call_id: c.id, name: c.function?.name, arguments: c.function?.arguments ?? '{}' });
      }
    } else if (m?.role === 'assistant' || m?.role === 'user') {
      input.push({ role: m.role, content: typeof m.content === 'string' ? m.content : String(m.content ?? '') });
    }
  }
  return input;
}

/** A response that did not finish as an answer, as an error the caller classifies by status (never by the provider's text). */
function failure(response) {
  const code = response?.error?.code ?? null;
  // The codes of a failed response (SDK: ResponseError.code) that say whose trouble it was; the rest is "an error".
  const status = code === 'rate_limit_exceeded' ? 429 : code === 'server_error' ? 500 : null;
  return Object.assign(new Error('openai_response_failed'), status != null ? { status } : {}, code ? { code } : {});
}

/** What the loop needs from a finished (or cut-off) response. */
function replyOf(response, repairSet) {
  if (!response || response.status === 'failed' || response.status === 'cancelled') throw failure(response);
  const output = Array.isArray(response.output) ? response.output : [];
  const truncated = response.status === 'incomplete' && response.incomplete_details?.reason === 'max_output_tokens';
  // Cut off for any other reason (the API names a content filter): not an answer, and not one to retry as cut short.
  if (response.status === 'incomplete' && !truncated) throw failure(response);
  const text = output.filter((it) => it?.type === 'message')
    .flatMap((it) => (Array.isArray(it.content) ? it.content : []))
    .filter((c) => c?.type === 'output_text' && typeof c.text === 'string')
    .map((c) => c.text).join('');
  const toolCalls = output.filter((it) => it?.type === 'function_call' && it.name).map((it, i) => {
    const { args, argsError, argsRepaired, rawArgs } = parseToolArguments(it.arguments, { allowRepair: !truncated && repairSet.has(it.name) });
    return { id: it.call_id ?? `call_${i}`, name: it.name, args, ...(argsError ? { argsError } : {}), ...(argsRepaired ? { argsRepaired, rawArgs } : {}) };
  });
  return {
    text,
    ...(truncated ? { truncated: true } : {}),
    toolCalls,
    usage: usageOf(response.usage),
    // Only a turn with calls is carried on from; an answer in text ends the run and needs nothing kept.
    ...(toolCalls.length ? { providerState: { output: output.filter((it) => REPLAYED.has(it?.type)) } } : {}),
  };
}

/**
 * @param {{ client: { responses: { create: Function } }, model: string, effort?: string | null, maxTokens?: number, firstByteMs?: number | null, stallMs?: number | null, requestTimeoutMs?: number | null }} o
 * `effort`: the reasoning effort to ask for, or null for the model's own default.
 * `maxTokens`: the output limit (`max_output_tokens`: reasoning and the visible answer together).
 */
export function openAiResponses({
  client,
  model,
  effort = null,
  maxTokens,
  repairableTools: defaultRepairableTools,
  firstByteMs = LLM_TIMEOUT_DEFAULTS.firstByteMs,
  stallMs = LLM_TIMEOUT_DEFAULTS.stallMs,
  requestTimeoutMs = LLM_TIMEOUT_DEFAULTS.requestTimeoutMs,
}) {
  /** @param {{ system: string, messages: object[], tools: any[], signal?: AbortSignal, onDelta?: (delta: string) => void, repairableTools?: string[], reasoningEffort?: string | null }} o */
  return async ({ system, messages, tools, signal, onDelta, repairableTools, reasoningEffort }) => {
    const repairSet = resolveRepairableTools(repairableTools, defaultRepairableTools);
    const streaming = typeof onDelta === 'function';
    const effectiveEffort = typeof reasoningEffort === 'string' && reasoningEffort.trim()
      ? reasoningEffort.trim()
      : effort;
    const body = {
      model,
      instructions: system,
      input: responsesInput(messages),
      // `strict` is on unless said (SDK: FunctionTool.strict), and asks for schemas with every field required; these are not.
      ...(tools.length ? { tools: tools.map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: t.input_schema, strict: false })) } : {}),
      ...(maxTokens ? { max_output_tokens: maxTokens } : {}),
      ...(effectiveEffort ? { reasoning: { effort: effectiveEffort } } : {}),
      store: false,
      // Not needed any more for the reasoning to come back encrypted, still accepted (reasoning guide): kept for an API version that wants it.
      include: ['reasoning.encrypted_content'],
      ...(streaming ? { stream: true } : {}),
    };
    const guard = createLlmRequestGuard(signal);
    guard.arm(streaming ? firstByteMs : requestTimeoutMs, streaming ? 'first_byte' : 'request');
    try {
      const res = await guard.race(client.responses.create(body, { signal: guard.signal }));
      if (!(streaming && res && typeof res[Symbol.asyncIterator] === 'function')) return replyOf(res, repairSet);
      let done = null;
      let sawToolCall = false;
      const iter = res[Symbol.asyncIterator]();
      let streamDone = false;
      try {
        while (true) {
          const step = await guard.race(iter.next());
          if (step.done) { streamDone = true; break; }
          guard.arm(stallMs, 'stall');
          const event = step.value;
          const type = event?.type;
          if (type === 'response.output_item.added' && event.item?.type === 'function_call') sawToolCall = true;
          // Text before a tool call is the answer being written; with a call in the turn it is not shown (as openAiCompatible).
          else if (type === 'response.output_text.delta' && typeof event.delta === 'string' && event.delta && !sawToolCall) onDelta(event.delta);
          else if (type === 'response.completed' || type === 'response.incomplete' || type === 'response.failed') done = event.response;
          else if (type === 'error') throw Object.assign(new Error('openai_response_failed'), typeof event.code === 'string' ? { code: event.code } : {});
        }
      } finally {
        guard.clearTimer();
        if (!streamDone) Promise.resolve(iter.return?.()).catch(() => {});
      }
      // The stream ended with no final event: the connection was cut, which is the provider being unavailable.
      if (!done) throw Object.assign(new Error('openai_stream_cut'), { status: 502 });
      return replyOf(done, repairSet);
    } finally {
      guard.dispose();
    }
  };
}

/**
 * `complete` for a provider's settings (providers.js, evalProviders.js): through the API the settings name.
 * @param {{ model: string, apiKey?: string, baseURL?: string, extraBody?: object, api?: 'responses' | 'gemini', effort?: string | null, thinkingLevel?: string | null }} settings
 * @param {{ client?: any, fetchImpl?: typeof fetch, maxTokens?: number, firstByteMs?: number | null, stallMs?: number | null, requestTimeoutMs?: number | null }} o
 */
export function completeFor(settings, { client, fetchImpl, maxTokens, firstByteMs, stallMs, requestTimeoutMs }) {
  const timeouts = {
    ...(firstByteMs !== undefined ? { firstByteMs } : {}),
    ...(stallMs !== undefined ? { stallMs } : {}),
    ...(requestTimeoutMs !== undefined ? { requestTimeoutMs } : {}),
  };
  if (settings.api === 'gemini') {
    return geminiNative({
      apiKey: settings.apiKey,
      baseURL: settings.baseURL,
      model: settings.model,
      thinkingLevel: settings.thinkingLevel ?? null,
      maxTokens,
      ...(fetchImpl ? { fetchImpl } : {}),
      ...timeouts,
    });
  }
  return settings.api === 'responses'
    ? openAiResponses({ client, model: settings.model, effort: settings.effort ?? null, maxTokens, ...timeouts })
    : openAiCompatible({ client, model: settings.model, extraBody: settings.extraBody, maxTokens, ...timeouts });
}
