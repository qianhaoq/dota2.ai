/**
 * Bridge between DSH's host model service (`ctx.llm` / `agentDefaultModel`) and
 * dota2.ai's vendor-neutral `runAgent` `complete` contract (lib/agent/loop.js).
 *
 * Pure of static `@deepseek-ai/*` imports so unit tests run in Node 20 without a
 * DSH installation; `index.js` passes the `@deepseek-ai/dsh-llm` helpers in.
 */

import { createHash } from 'node:crypto';
import { parseToolArguments, resolveRepairableTools } from '../../../lib/agent/loop.js';
import { parseDshUsage } from '../../../lib/agent/usage.js';

const esc = (s) => String(s ?? '').replace(/[^A-Za-z0-9-]/g, (ch) => `_${ch.codePointAt(0).toString(16)}_`);
const unesc = (s) => String(s ?? '').replace(/_([0-9a-f]+)_/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)));
const cleanSlug = (s, max) => String(s ?? '')
  .replace(/[^A-Za-z0-9_-]/g, '-')
  .replace(/-+/g, '-')
  .replace(/^[-_]+|[-_]+$/g, '')
  .slice(0, max) || 'm';

/**
 * Maximum length of a `dsh.*` model identifier so the complete persistence key
 * (`<13d-match>.<24c-hero>.<lang>.p<ver>.plan-<plan>.m-<modelId>.f9.<24c-id>`)
 * always stays comfortably below `lib/agent/stores.js`'s 181-character `KEY` limit.
 */
export const MAX_MODEL_KEY_LENGTH = 64;

/**
 * Encode `{ provider, model }` into a bounded, collision-resistant ID starting
 * with `dsh.` (`<= 64` chars) so every review, checkpoint, and feedback document
 * persists cleanly in `createFileStore`.
 */
export function encodeModelKey(provider, model) {
  const p = String(provider ?? '');
  const m = String(model ?? '');
  const raw = `dsh.${esc(p)}.${esc(m)}`;
  if (raw.length <= MAX_MODEL_KEY_LENGTH) return raw;
  const digest = createHash('sha256').update(`${p}\0${m}`).digest('hex').slice(0, 12);
  return `dsh.${cleanSlug(p, 16)}.${cleanSlug(m, 28)}.${digest}`;
}

/** Decode a lossless 3-segment `dsh.<provider>.<model>` ID back to `{ provider, model }`, or null when hashed/invalid. */
export function decodeModelKey(key) {
  if (typeof key !== 'string' || !key.startsWith('dsh.')) return null;
  const parts = key.split('.');
  if (parts.length !== 3 || !parts[1] || !parts[2]) return null;
  return { provider: unesc(parts[1]), model: unesc(parts[2]) };
}

/** Minimal fallback message/assembler builders when `@deepseek-ai/dsh-llm` is mocked in unit tests. */
const fallbackPrimitives = {
  createUserMessage: ({ content, source }) => ({ id: 'u', role: 'user', content, source }),
  createAssistantMessage: ({ content, source }) => ({ id: 'a', role: 'assistant', content, source: { kind: 'model', ...source } }),
  createToolResultMessage: ({ callId, content, isError }) => ({ id: 't', role: 'tool', toolCallId: callId, content, isError, source: { kind: 'tool', callId } }),
  BlockAssembler: class FallbackBlockAssembler {
    constructor() {
      this._blocks = new Map();
      this._order = [];
      this.usage = undefined;
      this.finish = { kind: 'stop' };
      this.replayState = undefined;
    }
    push(chunk) {
      if (chunk.type === 'usage') { this.usage = chunk.usage; return; }
      if (chunk.type === 'finish') { this.finish = chunk.reason; this.replayState = chunk.replayState; return; }
      const idx = chunk.index ?? 0;
      if (!this._blocks.has(idx)) { this._blocks.set(idx, { type: chunk.blockType ?? 'text', text: '', arguments: '' }); this._order.push(idx); }
      const cur = this._blocks.get(idx);
      if (chunk.type === 'block-end') { this._blocks.set(idx, chunk.block); return; }
      if (chunk.type === 'text-delta') { cur.type = 'text'; cur.text += chunk.text; }
      else if (chunk.type === 'reasoning-delta') { cur.type = 'reasoning'; cur.text += chunk.text; }
      else if (chunk.type === 'tool-call-delta') {
        cur.type = 'tool-call';
        cur.id = chunk.id ?? cur.id;
        if (chunk.name) cur.name = chunk.name;
        cur.arguments += chunk.argumentsDelta ?? '';
      }
    }
    blocks() {
      return this._order.map((i) => this._blocks.get(i));
    }
  },
};

export const DEFAULT_MAX_TOKENS = 32_768;

/**
 * Build a `complete({ system, messages, tools, signal })` function backed by
 * `ctx.llm` for one concrete `{ provider, model, reasoningEffort? }` route.
 */
export function createDshComplete({
  ctx,
  route,
  primitives = fallbackPrimitives,
  maxTokens = DEFAULT_MAX_TOKENS,
  repairableTools: defaultRepairableTools = undefined,
  log = () => {},
  now = () => Date.now(),
}) {
  const { BlockAssembler, createUserMessage, createAssistantMessage, createToolResultMessage } = {
    ...fallbackPrimitives,
    ...primitives,
  };
  return async ({ system, messages = [], tools = [], signal = undefined, onDelta = undefined, repairableTools = undefined, reasoningEffort = undefined }) => {
    const llm = ctx.get?.('llm') ?? ctx.llm;
    if (!llm) {
      const err = new Error('DSH model service is unavailable');
      err.status = 503;
      throw err;
    }
    const repairSet = resolveRepairableTools(repairableTools, defaultRepairableTools);
    let effort = typeof reasoningEffort === 'string' && reasoningEffort ? reasoningEffort : route.reasoningEffort;
    let resolvedMaxTokens = maxTokens;
    if (typeof llm.resolveModelInfo === 'function') {
      try {
        const info = await llm.resolveModelInfo(route.provider, route.model, signal);
        if (effort) {
          if (info?.reasoning === false || info?.reasoning?.supported === false) {
            effort = undefined;
          } else if (Array.isArray(info?.reasoning?.efforts) && !info.reasoning.efforts.some((e) => e.id === effort)) {
            effort = undefined;
          }
        }
        if (Number.isInteger(info?.defaultMaxTokens) && info.defaultMaxTokens > 0 && info.defaultMaxTokens < resolvedMaxTokens) {
          resolvedMaxTokens = info.defaultMaxTokens;
        }
      } catch {
        // Model discovery metadata is advisory; prepareCall/stream owns dispatch validation.
        effort = undefined;
      }
    }

    const callConfig = {
      provider: route.provider,
      model: route.model,
      ...(effort ? { reasoningEffort: effort } : {}),
      ...(resolvedMaxTokens ? { maxTokens: resolvedMaxTokens } : {}),
    };

    const dshMessages = [];
    for (const m of messages) {
      if (!m || m.role === 'system') continue;
      if (m.role === 'user') {
        dshMessages.push(createUserMessage({
          content: [{ type: 'text', text: String(m.content ?? '') }],
          source: { kind: 'dota2ai', form: 'instructions' },
        }));
      } else if (m.role === 'assistant') {
        const content = [];
        if (typeof m.reasoning_content === 'string' && m.reasoning_content) {
          content.push({ type: 'reasoning', text: m.reasoning_content });
        }
        if (typeof m.content === 'string' && m.content) {
          content.push({ type: 'text', text: m.content });
        }
        for (const tc of m.tool_calls ?? []) {
          if (!tc?.function?.name) continue;
          content.push({
            type: 'tool-call',
            id: tc.id,
            name: tc.function.name,
            arguments: typeof tc.function.arguments === 'string' ? tc.function.arguments : JSON.stringify(tc.function.arguments ?? {}),
          });
        }
        if (!content.length) content.push({ type: 'text', text: '' });
        dshMessages.push(createAssistantMessage({
          content,
          source: {
            provider: route.provider,
            model: route.model,
            ...(m.provider_state !== undefined ? { replayState: m.provider_state } : {}),
          },
        }));
      } else if (m.role === 'tool') {
        dshMessages.push(createToolResultMessage({
          callId: m.tool_call_id,
          content: [{ type: 'text', text: String(m.content ?? '') }],
          isError: false,
        }));
      }
    }

    const dshTools = Array.isArray(tools) && tools.length > 0
      ? tools.map((t) => ({ name: t.name, description: t.description ?? '', parameters: t.input_schema ?? { type: 'object', properties: {} } }))
      : undefined;

    const startedAt = now();
    let firstChunkMs = null;
    let lastChunkAt = null;
    let maxGapMs = null;
    let reasoningStreamed = false;
    let chunkCount = 0;
    let outcome = 'ok';
    const assembler = new BlockAssembler();
    try {
      const streamSource = typeof llm.prepareCall === 'function'
        ? await llm.prepareCall(callConfig, signal)
        : { config: callConfig, stream: (opts) => llm.stream(opts) };

      let sawToolCall = false;
      for await (const chunk of streamSource.stream({
        ...streamSource.config,
        ...(system ? { system } : {}),
        messages: dshMessages,
        ...(dshTools ? { tools: dshTools } : {}),
        ...(signal ? { signal } : {}),
      })) {
        const t = now();
        if (firstChunkMs === null) {
          firstChunkMs = Math.max(0, Math.round(t - startedAt));
        } else if (lastChunkAt !== null) {
          const gap = Math.max(0, Math.round(t - lastChunkAt));
          if (maxGapMs === null || gap > maxGapMs) maxGapMs = gap;
        }
        lastChunkAt = t;
        chunkCount += 1;
        if (
          chunk?.type === 'reasoning-delta'
          || (chunk?.type === 'block-start' && chunk?.blockType === 'reasoning')
          || (chunk?.type === 'block-end' && chunk?.block?.type === 'reasoning')
        ) {
          reasoningStreamed = true;
        }
        assembler.push(chunk);
        if (chunk?.type === 'tool-call-delta' || (chunk?.type === 'block-start' && chunk?.blockType === 'tool-call')) {
          sawToolCall = true;
        } else if (typeof onDelta === 'function' && !sawToolCall && chunk?.type === 'text-delta' && typeof chunk.text === 'string' && chunk.text) {
          onDelta(chunk.text);
        }
      }

      const finish = assembler.finish;
      if (finish?.kind === 'aborted' || signal?.aborted) {
        outcome = 'aborted';
        const err = new DOMException(finish?.failure?.message || 'Aborted', 'AbortError');
        throw err;
      }
      if (finish?.kind === 'error') {
        outcome = 'error';
        const err = new Error(finish.failure?.message || 'Model call failed');
        err.fromProvider = true;
        if (Number.isInteger(finish.failure?.status)) err.status = finish.failure.status;
        else if (finish.failure?.code === 'AUTH') err.status = 401;
        else if (finish.failure?.code === 'RATE_LIMIT') err.status = 429;
        throw err;
      }
      if (finish?.kind === 'max-tokens') {
        outcome = 'max_tokens';
      }
    } catch (err) {
      if (outcome === 'ok') {
        outcome = signal?.aborted || err?.name === 'AbortError' || err?.name === 'TimeoutError' ? 'aborted' : 'error';
      }
      throw err;
    } finally {
      const totalMs = Math.max(0, Math.round(now() - startedAt));
      log(`dsh llm timing model=${route.provider}/${route.model} status=${outcome} first_chunk_ms=${firstChunkMs ?? 'none'} max_gap_ms=${maxGapMs ?? 'none'} total_ms=${totalMs} chunks=${chunkCount} reasoning_streamed=${reasoningStreamed}`);
    }

    const finish = assembler.finish;

    let text = '';
    let reasoning = '';
    const toolCalls = [];
    const blocks = assembler.blocks();
    for (let i = 0; i < blocks.length; i += 1) {
      const b = blocks[i];
      if (!b) continue;
      if (b.type === 'text') text += b.text ?? '';
      else if (b.type === 'reasoning') reasoning += b.text ?? '';
      else if (b.type === 'tool-call') {
        const allowRepair = finish?.kind !== 'max-tokens' && repairSet.has(b.name);
        const { args, argsError, argsRepaired, rawArgs } = parseToolArguments(b.arguments, { allowRepair });
        toolCalls.push({
          id: b.id ?? `call_${i}`,
          name: b.name,
          args,
          ...(argsError ? { argsError } : {}),
          ...(argsRepaired ? { argsRepaired, rawArgs } : {}),
        });
      }
    }

    const usage = parseDshUsage(assembler.usage);

    return {
      text,
      ...(reasoning ? { reasoning } : {}),
      ...(assembler.replayState !== undefined ? { providerState: assembler.replayState } : {}),
      ...(finish?.kind === 'max-tokens' ? { truncated: true } : {}),
      toolCalls,
      usage,
    };
  };
}

/**
 * Live catalog of models configured in the DSH host:
 * - Reads `agentDefaultModel.currentSelection()` synchronously so changing the
 *   default model in DSH takes effect immediately.
 * - Discovers all advertised models across `ctx.llm.listProviders()` in the
 *   background and refreshes whenever `'llm/adapters-updated'` fires.
 */
export function createDshModelRegistry({ ctx, primitives = fallbackPrimitives, log = () => {}, now = () => Date.now() }) {
  /** @type {Map<string, { provider: string, providerName: string, model: string, modelName: string }>} */
  let discovered = new Map();
  let refreshing = null;

  const currentSelection = () => {
    const sel = (ctx.get?.('agentDefaultModel') ?? ctx.agentDefaultModel)?.currentSelection?.();
    return sel?.provider && sel?.model ? { provider: sel.provider, model: sel.model, ...(sel.reasoningEffort ? { reasoningEffort: sel.reasoningEffort } : {}) } : null;
  };

  async function refresh() {
    if (refreshing) return refreshing;
    refreshing = (async () => {
      const llm = ctx.get?.('llm') ?? ctx.llm;
      if (!llm || typeof llm.listProviders !== 'function') {
        discovered = new Map();
        return;
      }
      const next = new Map();
      let providers = [];
      try { providers = llm.listProviders() ?? []; } catch { providers = []; }
      for (const p of providers) {
        if (!p?.id) continue;
        let models = [];
        try { models = (await llm.listModels?.(p.id)) ?? []; } catch { models = []; }
        for (const m of models) {
          if (!m?.id) continue;
          const key = encodeModelKey(p.id, m.id);
          next.set(key, {
            provider: p.id,
            providerName: p.name || p.id,
            model: m.id,
            modelName: m.name || m.id,
          });
        }
      }
      discovered = next;
    })().finally(() => { refreshing = null; });
    return refreshing;
  }

  function catalog() {
    const llm = ctx.get?.('llm') ?? ctx.llm;
    if (!llm) return { models: {}, defaultModel: null, modelMeta: null };
    const sel = currentSelection();
    /** @type {Record<string, { complete: Function, name: string, maxMs: number }>} */
    const models = {};
    /** @type {Record<string, { label: string, minutes: null }>} */
    const modelMeta = {};

    const add = (provider, model, label, reasoningEffort) => {
      const id = encodeModelKey(provider, model);
      if (models[id]) return id;
      const route = { provider, model, ...(reasoningEffort ? { reasoningEffort } : {}) };
      models[id] = {
        complete: createDshComplete({ ctx, route, primitives, log, now }),
        name: `${provider}/${model}`,
        // Host models may include slow thinking models or remote gateways: allow the 25-min ceiling.
        maxMs: 25 * 60_000,
      };
      modelMeta[id] = { label, minutes: null };
      return id;
    };

    let defaultModel = null;
    if (sel) {
      const known = discovered.get(encodeModelKey(sel.provider, sel.model));
      const label = known
        ? `${known.modelName} (${known.providerName})`
        : `${sel.model} (${sel.provider})`;
      defaultModel = add(sel.provider, sel.model, label, sel.reasoningEffort);
    }

    for (const entry of discovered.values()) {
      const id = add(entry.provider, entry.model, `${entry.modelName} (${entry.providerName})`);
      if (!defaultModel) defaultModel = id;
    }

    return { models, defaultModel, modelMeta: Object.keys(modelMeta).length ? modelMeta : null };
  }

  return {
    refresh,
    catalog,
    currentSelection,
    isConfigured: () => Boolean(catalog().defaultModel),
    defaultComplete: () => {
      const cat = catalog();
      return cat.defaultModel ? cat.models[cat.defaultModel]?.complete ?? null : null;
    },
  };
}
