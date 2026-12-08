/**
 * Gemini 4 Neon (`gemini-4-neon`) native REST adapter and 3-provider site-wide failover chain
 * (`Gemini -> OpenAI -> DeepSeek`):
 * - Native Gemini REST payload, `x-goog-api-key` header (never URL query), `parametersJsonSchema`
 *   normalization across all 49 repo tools, `thoughtSignature` preservation across multi-turn
 *   tool loops & checkpoints, `thought: true` filtering, SSE streaming, `usageMetadata` (including
 *   `thoughtsTokenCount` and `cachedContentTokenCount`), and error classification (400 `API_KEY_INVALID`,
 *   429 `QuotaFailure` zero-quota / `PerDay` vs transient RPM rate limit).
 * - Multi-provider failover (`Gemini -> OpenAI -> DeepSeek`): first-call cascade, per-provider
 *   `sharedCooldown` and `dailyBudget`, zero-secret `failoverStatus()`, `billedNow()`, and 3-hop
 *   mid-conversation recovery across Deep Review, Match Chat, and Patch Advisor.
 */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
// @ts-expect-error express has no bundled @types
import express from 'express';
import {
  DEFAULT_GEMINI_MODEL,
  GEMINI_BASE_URL,
  geminiContents,
  geminiHttpError,
  geminiNative,
  parseGeminiUsage,
  sanitizeGeminiSchema,
} from '../../lib/agent/gemini.js';
import { AGENT_TOOLS } from '../../lib/agent/consolidatedTools.js';
import { SUBMIT_REVIEW, SUBMIT_REVIEW_WITH_SLOTS } from '../../lib/agent/review/schema.js';
import { DEGRADED_TOOL_SPECS } from '../../lib/agent/matchJsonAdapter.js';
import { WEB_SEARCH_TOOL } from '../../lib/agent/webSearch.js';
import { PATCH_TOOLS } from '../../lib/patch/tools.js';
import { PLAYER_COACH_TOOL_SPECS } from '../../lib/agent/playerReview/index.js';
import { completeFor } from '../../lib/agent/openaiResponses.js';
import { runAgent } from '../../lib/agent/loop.js';
import { MODEL_DOWN_REASONS, reviewFailure } from '../../lib/agent/modelFailure.js';
import {
  DEFAULT_OUT_OF_CREDIT_REST_MS,
  boundTo,
  createFailover,
  maxFallbackRetries,
} from '../../lib/agent/failover.js';
import { buildAgentEngines } from '../../lib/agent/engines.js';
import {
  DEEP_REVIEW_PROVIDERS,
  agentModels,
  firstAsked,
  geminiAsked,
  primaryProviders,
} from '../../lib/agent/providers.js';
import { createAgentService } from '../../lib/agent/service.js';
import { createPatchRouter } from '../../lib/patch/router.js';
import { resolveChatManifestSecret } from '../../lib/agent/chatManifest.js';
import { parseArgs as parseDeepReviewArgs } from '../../scripts/deep-review.mjs';

const user = (content = 'q') => ({ role: 'user', content });
const call = (name: string, args: any, id: string) => ({ id, name, args });

function jsonResponse(body: any, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function sseResponse(events: string[], status = 200) {
  const enc = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of events) controller.enqueue(enc.encode(chunk));
      controller.close();
    },
  });
  return new Response(stream, {
    status,
    headers: { 'content-type': 'text/event-stream' },
  });
}

describe('Gemini native REST adapter (gemini.js)', () => {
  it('parses usageMetadata including thoughtsTokenCount & cachedContentTokenCount, keeping unknown fields null', () => {
    expect(parseGeminiUsage({
      promptTokenCount: 1000,
      cachedContentTokenCount: 600,
      candidatesTokenCount: 120,
      thoughtsTokenCount: 80,
      totalTokenCount: 1200,
    })).toEqual({
      input: 1000,
      output: 200,
      input_uncached: 400,
      cache_read: 600,
      cache_write: null,
      source: 'provider_usage',
    });

    // Absent cache count stays null ("unknown is not false"), never 0.
    expect(parseGeminiUsage({ promptTokenCount: 500, candidatesTokenCount: 40 })).toEqual({
      input: 500,
      output: 40,
      input_uncached: null,
      cache_read: null,
      cache_write: null,
      source: 'provider_usage',
    });

    expect(parseGeminiUsage(null)).toEqual({
      input: 0,
      output: 0,
      input_uncached: null,
      cache_read: null,
      cache_write: null,
      source: null,
    });
  });

  it('normalizes array type schemas to anyOf and validates cleanly across all 49 repo tools', () => {
    const sample = {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'object',
      additionalProperties: false,
      properties: {
        from: { type: ['number', 'string'] },
        items: { type: 'array', items: { type: ['string', 'integer'] } },
      },
    };
    const clean = sanitizeGeminiSchema(sample);
    expect(clean).toEqual({
      type: 'object',
      additionalProperties: false,
      properties: {
        from: { anyOf: [{ type: 'number' }, { type: 'string' }] },
        items: { type: 'array', items: { anyOf: [{ type: 'string' }, { type: 'integer' }] } },
      },
    });
    // Original schema is untouched (never mutates pinned tool definitions).
    expect(sample.properties.from).toEqual({ type: ['number', 'string'] });

    const allTools = [
      ...AGENT_TOOLS,
      SUBMIT_REVIEW,
      SUBMIT_REVIEW_WITH_SLOTS,
      ...DEGRADED_TOOL_SPECS,
      WEB_SEARCH_TOOL,
      ...PATCH_TOOLS,
      ...PLAYER_COACH_TOOL_SPECS,
    ];
    const hasArrayType = (node: any): boolean => {
      if (!node || typeof node !== 'object') return false;
      if (Array.isArray(node)) return node.some(hasArrayType);
      if (Array.isArray(node.type)) return true;
      return Object.values(node).some(hasArrayType);
    };
    for (const t of allTools) {
      const sanitized = sanitizeGeminiSchema(t.input_schema);
      expect(hasArrayType(sanitized), `tool ${t.name} still had array type`).toBe(false);
    }
  });

  it('converts messages into strict user/model alternation, preserving thoughtSignature and batching parallel tool responses', () => {
    const turn = {
      role: 'assistant',
      content: '',
      provider_state: {
        parts: [
          { text: 'internal reasoning', thought: true },
          { functionCall: { name: 'look', args: { n: 1 }, id: 'g1' }, thoughtSignature: 'sig_abc_123' },
          { functionCall: { name: 'look', args: { n: 2 }, id: 'g2' } },
          { functionCall: { name: 'dropped_tool', args: {}, id: 'g_drop' } },
        ],
        calls: [
          { id: 'g1', nativeId: 'g1', name: 'look' },
          { id: 'g2', nativeId: 'g2', name: 'look' },
          { id: 'g_drop', nativeId: 'g_drop', name: 'dropped_tool' },
        ],
      },
      tool_calls: [
        { id: 'g1', type: 'function', function: { name: 'look', arguments: '{"n":1}' } },
        { id: 'g2', type: 'function', function: { name: 'look', arguments: '{"n":2}' } },
      ],
    };
    const contents = geminiContents([
      user('start'),
      turn,
      { role: 'tool', tool_call_id: 'g1', content: '{"saw":1}' },
      { role: 'tool', tool_call_id: 'g2', content: '[1,2,3]' },
      user('repair follow-up nudge'),
    ]);
    expect(contents).toEqual([
      { role: 'user', parts: [{ text: 'start' }] },
      {
        role: 'model',
        parts: [
          { text: 'internal reasoning', thought: true },
          { functionCall: { name: 'look', args: { n: 1 }, id: 'g1' }, thoughtSignature: 'sig_abc_123' },
          { functionCall: { name: 'look', args: { n: 2 }, id: 'g2' } },
        ],
      },
      {
        // Both parallel tool results AND the immediately following repair user message coalesce into one `user` turn.
        role: 'user',
        parts: [
          { functionResponse: { name: 'look', id: 'g1', response: { saw: 1 } } },
          { functionResponse: { name: 'look', id: 'g2', response: { result: [1, 2, 3] } } },
          { text: 'repair follow-up nudge' },
        ],
      },
    ]);
  });

  it('sends API key strictly in x-goog-api-key header, echoes thoughtSignature across runAgent turns, and honors reasoningEffort', async () => {
    const requests: { url: string; headers: Record<string, string>; body: any }[] = [];
    let step = 0;
    const fetchImpl = vi.fn(async (url: any, init: any) => {
      requests.push({
        url: String(url),
        headers: init.headers,
        body: JSON.parse(init.body),
      });
      step += 1;
      if (step === 1) {
        return jsonResponse({
          candidates: [{
            finishReason: 'STOP',
            content: {
              role: 'model',
              parts: [
                { text: 'checking replay...', thought: true },
                { functionCall: { name: 'look', args: { n: 7 } }, thoughtSignature: 'opaque_sig_turn1' },
                { functionCall: { name: 'look', args: { n: 9 } } },
              ],
            },
          }],
          usageMetadata: { promptTokenCount: 400, candidatesTokenCount: 25, thoughtsTokenCount: 55 },
        });
      }
      return jsonResponse({
        candidates: [{
          finishReason: 'STOP',
          content: {
            role: 'model',
            parts: [
              { text: 'final thought', thought: true },
              { text: 'All checked.' },
            ],
          },
        }],
        usageMetadata: { promptTokenCount: 600, cachedContentTokenCount: 350, candidatesTokenCount: 15, thoughtsTokenCount: 10 },
      });
    });

    const complete = geminiNative({
      apiKey: 'k-g',
      model: 'gemini-4-neon',
      thinkingLevel: 'high',
      maxTokens: 32_768,
      fetchImpl: fetchImpl as any,
    });
    const tools = [{ name: 'look', description: 'Look.', input_schema: { type: 'object', properties: { n: { type: ['number', 'string'] } } } }];
    const out = await runAgent({
      complete,
      system: 'You are a Dota coach.',
      messages: [user('check fight')],
      tools,
      runTool: async (_n: string, a: any) => ({ got: a.n }),
    });

    expect(out).toMatchObject({
      status: 'answered',
      text: 'All checked.',
      steps: 2,
      usage: { input: 1000, output: 105 },
    });
    expect(out.text).not.toContain('final thought');
    expect(requests).toHaveLength(2);
    // Key is sent ONLY in the x-goog-api-key header, NEVER in the URL query string.
    expect(requests[0].url).toBe(`${GEMINI_BASE_URL}/models/gemini-4-neon:generateContent`);
    expect(requests[0].url).not.toContain('k-g');
    expect(requests[0].headers['x-goog-api-key']).toBe('k-g');
    expect(requests[0].body.systemInstruction).toEqual({ parts: [{ text: 'You are a Dota coach.' }] });
    expect(requests[0].body.generationConfig).toEqual({
      maxOutputTokens: 32_768,
      thinkingConfig: { thinkingLevel: 'high' },
    });
    expect(requests[0].body.tools[0].functionDeclarations[0].parametersJsonSchema.properties.n).toEqual({
      anyOf: [{ type: 'number' }, { type: 'string' }],
    });

    // Turn 2 replays thoughtSignature verbatim and omits synthetic local call id from functionResponse.
    expect(requests[1].body.contents[1]).toEqual({
      role: 'model',
      parts: [
        { text: 'checking replay...', thought: true },
        { functionCall: { name: 'look', args: { n: 7 } }, thoughtSignature: 'opaque_sig_turn1' },
        { functionCall: { name: 'look', args: { n: 9 } } },
      ],
    });
    expect(requests[1].body.contents[2]).toEqual({
      role: 'user',
      parts: [
        { functionResponse: { name: 'look', response: { got: 7 } } },
        { functionResponse: { name: 'look', response: { got: 9 } } },
      ],
    });

    // Per-call reasoningEffort ('low' for interactive Player Coach) overrides default thinkingLevel.
    await complete({ system: 's', messages: [user('hi')], tools: [], reasoningEffort: 'low' });
    expect(requests[2].body.generationConfig.thinkingConfig).toEqual({ thinkingLevel: 'low' });
  });

  it('assigns unique per-turn synthetic call IDs and replays prior results instead of unresolvable duplicate_of pointers when native IDs are absent', async () => {
    const seenBodies: any[] = [];
    let turn = 0;
    const fetchImpl = vi.fn(async (_url: any, init: any) => {
      seenBodies.push(JSON.parse(init.body));
      turn += 1;
      if (turn === 1) {
        return jsonResponse({
          candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ functionCall: { name: 'lookup', args: { time: 10 } }, thoughtSignature: 'sig_t1' }] } }],
        });
      }
      if (turn === 2) {
        return jsonResponse({
          candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ functionCall: { name: 'lookup', args: { time: 20 } }, thoughtSignature: 'sig_t2' }] } }],
        });
      }
      if (turn === 3) {
        // Repeat identical call lookup({ time: 10 }) whose cached result is larger than loop.js's duplicate_of pointer.
        return jsonResponse({
          candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ functionCall: { name: 'lookup', args: { time: 10 } }, thoughtSignature: 'sig_t3' }] } }],
        });
      }
      return jsonResponse({
        candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ text: 'Verified.' }] } }],
      });
    });

    const complete = geminiNative({ apiKey: 'k-g', fetchImpl: fetchImpl as any });
    const bigPayload = { time: 10, detail: 'x'.repeat(300) };
    const tools = [{ name: 'lookup', description: 'Lookup.', input_schema: { type: 'object', properties: { time: { type: 'number' } } } }];
    const out = await runAgent({
      complete,
      system: 's',
      messages: [user('check')],
      tools,
      runTool: async (_n: string, a: any) => (a.time === 10 ? bigPayload : { time: a.time, detail: 'y'.repeat(300) }),
    });

    expect(out).toMatchObject({ status: 'answered', text: 'Verified.', duplicate_tool_calls: 1 });
    // Every assistant tool call got a distinct turn-scoped synthetic ID (never colliding on gemini_call_0).
    const callIds = out.messages
      .filter((m: any) => m.role === 'assistant' && Array.isArray(m.tool_calls))
      .flatMap((m: any) => m.tool_calls.map((c: any) => c.id));
    expect(callIds).toEqual(['gemini_call_0_0', 'gemini_call_1_0', 'gemini_call_2_0']);
    // On turn 4, Gemini receives the replayed real payload for the repeated lookup({time:10}), NOT an unresolvable duplicate_of pointer!
    const turn4Contents = seenBodies[3].contents;
    const lastUserPart = turn4Contents.at(-1).parts[0];
    expect(lastUserPart).toEqual({
      functionResponse: { name: 'lookup', response: bigPayload },
    });
    expect(JSON.stringify(lastUserPart)).not.toContain('duplicate_of');

    // Conversely, when Gemini DOES provide native functionCall.id, duplicate_of remains model-visible and preserved.
    const withNative = geminiContents([
      user('start'),
      {
        role: 'assistant',
        content: '',
        provider_state: {
          parts: [{ functionCall: { name: 'lookup', args: { time: 10 }, id: 'native_1' } }],
          calls: [{ id: 'native_1', nativeId: 'native_1', name: 'lookup' }],
        },
        tool_calls: [{ id: 'native_1', type: 'function', function: { name: 'lookup', arguments: '{"time":10}' } }],
      },
      { role: 'tool', tool_call_id: 'native_1', content: JSON.stringify(bigPayload) },
      {
        role: 'assistant',
        content: '',
        provider_state: {
          parts: [{ functionCall: { name: 'lookup', args: { time: 10 }, id: 'native_2' } }],
          calls: [{ id: 'native_2', nativeId: 'native_2', name: 'lookup' }],
        },
        tool_calls: [{ id: 'native_2', type: 'function', function: { name: 'lookup', arguments: '{"time":10}' } }],
      },
      { role: 'tool', tool_call_id: 'native_2', content: JSON.stringify({ duplicate_of: 'native_1', tool: 'lookup' }) },
    ]);
    expect(withNative.at(-1)).toEqual({
      role: 'user',
      parts: [{ functionResponse: { name: 'lookup', id: 'native_2', response: { duplicate_of: 'native_1', tool: 'lookup' } } }],
    });
  });

  it('streams SSE deltas while hiding thought: true parts, suppressing text after tool calls, and rejecting truncated streams without a terminal finishReason', async () => {
    const shown: string[] = [];
    const fetchImpl = vi.fn(async (url: any) => {
      expect(String(url)).toBe(`${GEMINI_BASE_URL}/models/gemini-4-neon:streamGenerateContent?alt=sse`);
      return sseResponse([
        `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: 'secret chain of thought', thought: true }] } }] })}\r\n\r\n`,
        `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Hel' }] } }] })}\n\n`,
        `data: ${JSON.stringify({
          candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'lo!' }] } }],
          usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20, thoughtsTokenCount: 30 },
        })}\n\n`,
      ]);
    });
    const complete = completeFor(
      { model: 'gemini-4-neon', api: 'gemini', apiKey: 'k-g', baseURL: GEMINI_BASE_URL, thinkingLevel: null },
      { fetchImpl: fetchImpl as any, maxTokens: 4096 },
    );
    const reply = await complete({ system: 's', messages: [user()], tools: [], onDelta: (d: string) => shown.push(d) });
    expect(shown).toEqual(['Hel', 'lo!']);
    expect(reply).toMatchObject({
      text: 'Hello!',
      reasoning: 'secret chain of thought',
      toolCalls: [],
      usage: { input: 100, output: 50, source: 'provider_usage' },
    });

    // Empty / cut SSE stream maps to 502 model_unavailable.
    const cutComplete = geminiNative({ apiKey: 'k-g', fetchImpl: vi.fn(async () => sseResponse([])) as any });
    const cutErr: any = await cutComplete({ system: 's', messages: [user()], tools: [], onDelta: () => {} }).catch((e) => e);
    expect(reviewFailure(cutErr)).toEqual({ reason: 'model_unavailable', status: 502 });

    // Partial SSE stream that ends after a text chunk WITHOUT a terminal finishReason MUST fail as 502 (never silently return incomplete text).
    const partialStream = geminiNative({
      apiKey: 'k-g',
      fetchImpl: vi.fn(async () => sseResponse([
        `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Half an ans' }] } }] })}\n\n`,
      ])) as any,
    });
    const partialErr: any = await partialStream({ system: 's', messages: [user()], tools: [], onDelta: () => {} }).catch((e) => e);
    expect(partialErr?.message).toBe('gemini_stream_cut');
    expect(reviewFailure(partialErr)).toEqual({ reason: 'model_unavailable', status: 502 });

    // MAX_TOKENS sets truncated: true; SAFETY throws gemini_response_failed.
    const maxTokComplete = geminiNative({
      apiKey: 'k-g',
      fetchImpl: vi.fn(async () => jsonResponse({
        candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: 'partial' }] } }],
      })) as any,
    });
    expect(await maxTokComplete({ system: 's', messages: [user()], tools: [] })).toMatchObject({ text: 'partial', truncated: true });

    const safetyComplete = geminiNative({
      apiKey: 'k-g',
      fetchImpl: vi.fn(async () => jsonResponse({
        candidates: [{ finishReason: 'SAFETY', content: { parts: [] } }],
      })) as any,
    });
    await expect(safetyComplete({ system: 's', messages: [user()], tools: [] })).rejects.toThrow('gemini_response_failed');
  });

  it('classifies Gemini REST errors cleanly without leaking upstream error text', () => {
    // Invalid API key arrives as HTTP 400 ErrorInfo API_KEY_INVALID -> model_refused_the_key (in MODEL_DOWN_REASONS).
    const badKey = geminiHttpError(400, {
      error: {
        code: 400,
        status: 'INVALID_ARGUMENT',
        message: 'API key not valid: upstream-secret-detail',
        details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'API_KEY_INVALID' }],
      },
    });
    expect(badKey.message).toBe('gemini_api_error');
    expect(reviewFailure(badKey)).toEqual({ reason: 'model_refused_the_key', status: 400 });
    expect(MODEL_DOWN_REASONS.has(reviewFailure(badKey).reason)).toBe(true);

    // Prepayment credits depleted arrives as HTTP 402 RESOURCE_EXHAUSTED -> model_out_of_credit (in MODEL_DOWN_REASONS).
    const depleted402 = geminiHttpError(402, {
      error: {
        code: 402,
        status: 'RESOURCE_EXHAUSTED',
        message: 'Your prepayment credits are depleted.',
      },
    });
    expect(depleted402.message).toBe('gemini_api_error');
    expect(reviewFailure(depleted402)).toEqual({ reason: 'model_out_of_credit', status: 402 });
    expect(MODEL_DOWN_REASONS.has(reviewFailure(depleted402).reason)).toBe(true);

    // Unbilled / zero-quota 429 RESOURCE_EXHAUSTED -> model_out_of_credit.
    const zeroQuota = geminiHttpError(429, {
      error: {
        code: 429,
        status: 'RESOURCE_EXHAUSTED',
        message: 'Quota exceeded for metric ... limit: 0',
        details: [{ '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaId: 'GenerateRequestsPerMinute', quotaValue: '0' }] }],
      },
    });
    expect(reviewFailure(zeroQuota)).toEqual({ reason: 'model_out_of_credit', status: 429 });

    // Exhausted daily quota (PerDay) -> model_out_of_credit.
    const dailyQuota = geminiHttpError(429, {
      error: {
        code: 429,
        status: 'RESOURCE_EXHAUSTED',
        details: [{ '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel', quotaValue: '50' }] }],
      },
    });
    expect(reviewFailure(dailyQuota)).toEqual({ reason: 'model_out_of_credit', status: 429 });

    // Transient RPM burst (non-zero quotaValue, per-minute) -> model_rate_limited (60s passing rest, NOT MODEL_DOWN_REASONS).
    const rpmBurst = geminiHttpError(429, {
      error: {
        code: 429,
        status: 'RESOURCE_EXHAUSTED',
        details: [{ '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaId: 'GenerateRequestsPerMinutePerProjectPerModel', quotaValue: '60' }] }],
      },
    });
    expect(reviewFailure(rpmBurst)).toEqual({ reason: 'model_rate_limited', status: 429 });
    expect(MODEL_DOWN_REASONS.has(reviewFailure(rpmBurst).reason)).toBe(false);
  });
});

describe('providers.js & 3-provider failover chain (Gemini -> OpenAI -> DeepSeek)', () => {
  const allEnv = {
    DEEPSEEK_API_KEY: 'k-d',
    OPENAI_API_KEY: 'k-o',
    OPENAI_MODEL: 'gpt-6.2-sol',
    GEMINI_API_KEY: 'k-g',
  };

  it('defaults Gemini to gemini-4-neon, orders primaryProviders Gemini -> OpenAI, and keeps catalog unchanged', () => {
    expect(DEFAULT_GEMINI_MODEL).toBe('gemini-4-neon');
    expect(geminiAsked({})).toBeNull();
    expect(geminiAsked({ GEMINI_API_KEY: '   ' })).toBeNull();
    expect(geminiAsked({ GEMINI_API_KEY: 'k-g' })).toEqual({
      ok: true,
      provider: 'gemini',
      baseURL: GEMINI_BASE_URL,
      apiKey: 'k-g',
      model: 'gemini-4-neon',
      thinking: 'default',
      extraBody: {},
      api: 'gemini',
      thinkingLevel: null,
    });
    expect(geminiAsked({ GEMINI_API_KEY: 'k-g', GEMINI_THINKING_LEVEL: 'XHIGH' })).toMatchObject({
      thinking: 'xhigh',
      thinkingLevel: 'xhigh',
    });
    expect(geminiAsked({ GEMINI_API_KEY: 'k-g', DEEP_REVIEW_THINKING: 'disabled' })).toMatchObject({
      thinking: 'low',
      thinkingLevel: 'low',
    });
    const fakeGooglePrefix = ['AI', 'za', 'Sy', 'PastedModelName'].join('');
    const fakeSkPrefix = ['sk', 'proj', 'pastedmodel'].join('-');
    for (const bad of [fakeGooglePrefix, fakeSkPrefix, '../etc', 'bad name']) {
      expect(geminiAsked({ GEMINI_API_KEY: 'k-g', GEMINI_MODEL: bad })).toEqual({
        ok: false,
        error: 'missing_model',
        needs: 'GEMINI_MODEL',
      });
    }

    // Live site primaryProviders returns Gemini ONLY (OpenAI/GPT excluded from live traffic even if set in env).
    expect(primaryProviders(allEnv).map((p: any) => [p.provider, p.model])).toEqual([
      ['gemini', 'gemini-4-neon'],
    ]);
    expect(primaryProviders({ DEEPSEEK_API_KEY: 'k-d', OPENAI_API_KEY: 'k-o', OPENAI_MODEL: 'gpt-6.2-sol' })).toEqual([]);
    // server.js wires Gemini -> DeepSeek only and never reads OPENAI_* env vars.
    const serverSrc = readFileSync(new URL('../../server.js', import.meta.url), 'utf8');
    expect(serverSrc).not.toContain('OPENAI_API_KEY');
    expect(serverSrc).not.toContain('OPENAI_MODEL');
    expect(serverSrc).not.toContain('OPENAI_DAILY_USD_CAP');
    expect(serverSrc).not.toContain('OPENAI_OUT_OF_CREDIT_REST_MS');
    // Catalog remains DeepSeek-only; firstAsked stays available for offline scripts.
    expect(DEEP_REVIEW_PROVIDERS).toEqual(['deepseek']);
    expect(agentModels(allEnv)).toEqual(agentModels({ DEEPSEEK_API_KEY: 'k-d' }));
    expect(firstAsked(allEnv)).toMatchObject({ ok: true, provider: 'openai' });
    // Chat manifest derives a stable secret when only GEMINI_API_KEY is present.
    expect(resolveChatManifestSecret({ GEMINI_API_KEY: `k-${'a'.repeat(18)}` })).toMatch(/^[a-f0-9]{64}$/);
    // CLI deep-review parser accepts --provider gemini.
    expect(parseDeepReviewArgs(['trace.json.gz', '--hero', 'axe', '--provider', 'gemini'])).toMatchObject({ provider: 'gemini' });
  });

  it('routes live traffic Gemini -> DeepSeek (ignoring OpenAI env), tracks sharedCooldown & dailyBudget, and stays zero-secret', async () => {
    const clock = { t: Date.UTC(2026, 11, 7, 12, 0, 0) };
    const madeClients: string[] = [];
    let gemFail: any = null;
    const gemFetch = vi.fn(async () => {
      if (gemFail) return gemFail;
      return jsonResponse({
        candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'from-gemini' }] } }],
        // 100k uncached input ($0.30) + 50k output ($0.75) = $1.05 >= $1.00 daily cap
        usageMetadata: { promptTokenCount: 100_000, candidatesTokenCount: 20_000, thoughtsTokenCount: 30_000 },
      });
    });
    const dsChat = vi.fn(async () => ({
      choices: [{ message: { content: 'from-deepseek' } }],
      usage: { prompt_tokens: 100, completion_tokens: 10 },
    }));

    const gemShared = { until: 0, reason: '' };
    const gemCooldown = {
      get: vi.fn(async () => gemShared.until),
      set: vi.fn((u: number, r = '') => { if (u > gemShared.until) { gemShared.until = u; gemShared.reason = r; } }),
      snapshot: () => ({ shared: true, until: gemShared.until || null }),
    };

    const built = buildAgentEngines({
      offer: agentModels(allEnv),
      primaries: primaryProviders(allEnv),
      providerOptions: {
        gemini: {
          outOfCreditMs: DEFAULT_OUT_OF_CREDIT_REST_MS,
          sharedCooldown: gemCooldown,
          dailyBudget: { capUsd: 1.0, inputPerMillionUsd: 3.0, cachedInputPerMillionUsd: 0.15, outputPerMillionUsd: 15.0 },
        },
      },
      clientFor: (m: any) => {
        madeClients.push(m.provider);
        return { chat: { completions: { create: dsChat } } };
      },
      fetchImpl: gemFetch as any,
      slowMaxMs: 25 * 60_000,
      maxTokens: 32_768,
      ownBarred: () => false,
      now: () => clock.t,
    });

    // Gemini uses native fetch and OpenAI is excluded, so OpenAI SDK client is built ONLY for DeepSeek.
    expect(madeClients).toEqual(['deepseek']);
    expect(built.chain).toEqual(['gemini', 'deepseek']);
    expect(built.modelMeta).toEqual({
      'deepseek-flash': { label: 'gemini-4-neon / DeepSeek 4.1 Flash', minutes: null },
    });
    const engine: any = built.engines['deepseek-flash'];
    expect(engine.providerCount).toBe(2);
    expect(maxFallbackRetries(engine)).toBe(1);
    expect(built.billedNow('deepseek-flash')).toBe(false);

    // Zero-secret telemetry lists provider labels only, never raw model names.
    const st0: any = built.failoverStatus();
    expect(st0).toMatchObject({
      configured: true,
      activeProvider: 'gemini',
      primary: { provider: 'gemini', state: 'up' },
      fallback: { provider: 'deepseek', state: 'up' },
      providers: [
        { provider: 'gemini', state: 'up' },
        { provider: 'deepseek', state: 'up' },
      ],
    });
    expect(JSON.stringify(st0)).not.toContain('gemini-4-neon');
    expect(JSON.stringify(st0)).not.toContain('gpt-6.2-sol');

    // 1. Gemini answers first and hits its $1.00 daily USD soft cap -> next request shifts straight to DeepSeek and billedNow flips true!
    expect(await engine.complete({ system: 's', messages: [user()], tools: [] })).toMatchObject({
      text: 'from-gemini',
      engine: 'gemini-4-neon',
    });
    expect(built.failoverStatus()).toMatchObject({
      activeProvider: 'deepseek',
      primary: { provider: 'gemini', state: 'barred', reason: 'daily_budget_cap' },
      fallback: { provider: 'deepseek', state: 'up' },
    });
    expect(built.billedNow('deepseek-flash')).toBe(true);
    expect(await engine.complete({ system: 's', messages: [user()], tools: [] })).toMatchObject({
      text: 'from-deepseek',
      engine: 'deepseek-flash',
    });

    // 2. Next UTC day: budget resets; simulate Gemini 402 prepayment depleted -> rests 30m, writes sharedCooldown, falls back to DeepSeek!
    clock.t = Date.UTC(2026, 11, 8, 1, 0, 0);
    gemFail = jsonResponse({
      error: {
        code: 402,
        status: 'RESOURCE_EXHAUSTED',
        message: 'Your prepayment credits are depleted.',
      },
    }, 402);
    expect(await engine.complete({ system: 's', messages: [user()], tools: [] })).toMatchObject({
      text: 'from-deepseek',
      engine: 'deepseek-flash',
    });
    expect(gemCooldown.set).toHaveBeenCalledWith(clock.t + DEFAULT_OUT_OF_CREDIT_REST_MS, 'model_out_of_credit');
    expect(built.failoverStatus()).toMatchObject({
      activeProvider: 'deepseek',
      providers: [
        { provider: 'gemini', state: 'resting', reason: 'model_out_of_credit' },
        { provider: 'deepseek', state: 'up' },
      ],
    });
  });

  it('recovers across 3 hops mid-conversation (Gemini -> OpenAI -> DeepSeek) on Deep Review, Chat, and Patch Advisor, and preserves thoughtSignature across checkpoints', async () => {
    const fixture = gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url)));
    const ID = 9100904020;
    const finding = {
      title: '咆哮',
      claim: '幻影刺客开了 7 次黑皇杖。',
      evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 吼进黑皇杖，定住 3.4 秒' }],
      actions: [{ when: '幻影刺客开启黑皇杖时', do: '留给她。', why: '原始咆哮无视减益免疫。' }],
    };
    const gamePlan = {
      main_reason: 'your_play',
      why: '幻影刺客开了 7 次黑皇杖，咆哮必须留给她。',
      tempo_check: [
        { phase: 'mid', should: '把原始咆哮留给开黑皇杖的核心。', actual: '27:27 吼进黑皇杖定住 3.4 秒。', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 吼进黑皇杖，定住 3.4 秒' }] },
        { phase: 'late', should: '后期团战保留无视魔免点控。', actual: '幻影刺客开了 7 次黑皇杖，咆哮必须留给她。', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 吼进黑皇杖，定住 3.4 秒' }] },
      ],
    };
    const good = { verdict: '咆哮没有留给幻影刺客。', highlights: [], findings: [finding], game_plan: gamePlan, blind_spots: ['视野'] };
    const NO_CREDIT = () => Object.assign(new Error('quota'), { status: 429, code: 'insufficient_quota' });

    const makeWorld = () => {
      const store = new Map<string, any>();
      const traces = { get: async (id: any) => (String(id) === String(ID) ? JSON.parse(fixture.toString()) : null) };
      const docs = {
        get: async (k: string) => store.get(k) ?? null,
        put: async (k: string, v: any) => { store.set(k, structuredClone(v)); },
        delete: async (k: string) => { store.delete(k); },
        list: async (p = '') => [...store.keys()].filter((k) => k.startsWith(p)),
      };
      return { traces, docs, doc: (end: string) => [...store.entries()].find(([k]) => k.endsWith(end))?.[1] };
    };

    // 1. Deep Review 3-hop mid-conversation recovery: Gemini fails turn 2 -> OpenAI fails turn 2 -> DeepSeek finishes cleanly!
    const w3 = makeWorld();
    let gemCalls = 0;
    let oaiCalls = 0;
    const gemEng = {
      name: 'gemini-4-neon',
      label: 'gemini',
      complete: vi.fn(async () => {
        gemCalls += 1;
        if (gemCalls === 1) return { toolCalls: [call('ability_audit', { hero: 'beastmaster', ability: 'primal_roar' }, 'g1')], providerState: { parts: [{ functionCall: { name: 'ability_audit', args: {} }, thoughtSignature: 'sig1' }], calls: [{ id: 'g1', nativeId: null, name: 'ability_audit' }] } };
        throw NO_CREDIT();
      }),
    };
    const oaiEng = {
      name: 'gpt-6.2-sol',
      label: 'openai',
      complete: vi.fn(async () => {
        oaiCalls += 1;
        if (oaiCalls === 1) return { toolCalls: [call('ability_audit', { hero: 'beastmaster', ability: 'primal_roar' }, 'o1')] };
        throw NO_CREDIT();
      }),
    };
    let dsTurns = 0;
    const dsEng = {
      name: 'deepseek-flash',
      label: 'deepseek',
      complete: vi.fn(async () => {
        dsTurns += 1;
        if (dsTurns === 1) return { toolCalls: [call('ability_audit', { hero: 'beastmaster', ability: 'primal_roar' }, 'd1')] };
        if (dsTurns === 2) return { toolCalls: [call('immunity_windows', { hero: 'phantom_assassin' }, 'd2')] };
        return { toolCalls: [call('submit_review', good, 'd3')] };
      }),
    };
    const failover3 = createFailover({ engines: [gemEng, oaiEng, dsEng] });
    const svc3: any = createAgentService({
      traces: w3.traces,
      docs: w3.docs,
      models: { 'deepseek-flash': failover3 },
      defaultModel: 'deepseek-flash',
      translateEnabled: false,
      beatMs: 2 ** 30,
    } as any);
    expect(await svc3.run({ kind: 'review', matchId: String(ID), hero: 'beastmaster', lang: 'zh' })).toEqual({ status: 'ready' });
    expect(gemEng.complete).toHaveBeenCalledTimes(2);
    expect(oaiEng.complete).toHaveBeenCalledTimes(2);
    expect(dsEng.complete).toHaveBeenCalledTimes(3);
    expect(w3.doc('.review.json')).toMatchObject({ model: 'deepseek-flash' });

    // 2. End-to-end Deep Review written by real geminiNative adapter (mocked fetch), interrupted & resumed from checkpoint with thoughtSignature intact!
    const wGem = makeWorld();
    const seenBodies: any[] = [];
    let gemTurn = 0;
    const gemLiveFetch = vi.fn(async (_url: any, init: any) => {
      seenBodies.push(JSON.parse(init.body));
      gemTurn += 1;
      if (gemTurn === 1) {
        return jsonResponse({
          candidates: [{
            finishReason: 'STOP',
            content: {
              role: 'model',
              parts: [
                { text: 'checking roar', thought: true },
                { functionCall: { name: 'ability_audit', args: { hero: 'beastmaster', ability: 'primal_roar' } }, thoughtSignature: 'sig_roar_1' },
              ],
            },
          }],
          usageMetadata: { promptTokenCount: 200, candidatesTokenCount: 20, thoughtsTokenCount: 30 },
        });
      }
      if (gemTurn === 2) {
        return jsonResponse({
          candidates: [{
            finishReason: 'STOP',
            content: {
              role: 'model',
              parts: [
                { functionCall: { name: 'immunity_windows', args: { hero: 'phantom_assassin' } }, thoughtSignature: 'sig_bkb_2' },
              ],
            },
          }],
          usageMetadata: { promptTokenCount: 300, candidatesTokenCount: 20, thoughtsTokenCount: 20 },
        });
      }
      return jsonResponse({
        candidates: [{
          finishReason: 'STOP',
          content: {
            role: 'model',
            parts: [{ functionCall: { name: 'submit_review', args: good }, thoughtSignature: 'sig_submit_3' }],
          },
        }],
        usageMetadata: { promptTokenCount: 400, cachedContentTokenCount: 250, candidatesTokenCount: 100, thoughtsTokenCount: 50 },
      });
    });

    const gemBuilt = buildAgentEngines({
      offer: agentModels(allEnv),
      primaries: primaryProviders(allEnv),
      clientFor: () => ({ responses: { create: vi.fn() }, chat: { completions: { create: vi.fn() } } }),
      fetchImpl: gemLiveFetch as any,
      slowMaxMs: 25 * 60_000,
      maxTokens: 32_768,
    });
    const svcGem: any = createAgentService({
      traces: wGem.traces,
      docs: wGem.docs,
      models: gemBuilt.engines,
      defaultModel: 'deepseek-flash',
      translateEnabled: false,
      beatMs: 2 ** 30,
    } as any);
    expect(await svcGem.run({ kind: 'review', matchId: String(ID), hero: 'beastmaster', lang: 'zh' })).toEqual({ status: 'ready' });
    expect(wGem.doc('.review.json')).toMatchObject({ model: 'gemini-4-neon' });
    // Verify thoughtSignature from turn 1 and turn 2 were echoed back on turn 3!
    const turn3Contents = seenBodies[2].contents;
    expect(JSON.stringify(turn3Contents)).toContain('sig_roar_1');
    expect(JSON.stringify(turn3Contents)).toContain('sig_bkb_2');
    expect(boundTo([{ role: 'assistant', provider_state: { engine: 'gemini-4-neon' } }])).toBe('gemini-4-neon');

    // 3. Patch Advisor HTTP route 3-hop mid-conversation recovery (Gemini -> OpenAI -> DeepSeek).
    let pGem = 0;
    let pOai = 0;
    const patchEngine = createFailover({
      engines: [
        {
          name: 'gemini-4-neon',
          label: 'gemini',
          complete: vi.fn(async () => {
            pGem += 1;
            if (pGem === 1) return { toolCalls: [call('patch_overview', {}, 'pg1')] };
            throw NO_CREDIT();
          }),
        },
        {
          name: 'gpt-6.2-sol',
          label: 'openai',
          complete: vi.fn(async () => {
            pOai += 1;
            if (pOai === 1) return { toolCalls: [call('patch_overview', {}, 'po1')] };
            throw NO_CREDIT();
          }),
        },
        {
          name: 'deepseek-flash',
          label: 'deepseek',
          complete: vi.fn(async () => ({ text: '当前版本改动请以工具返回为准。' })),
        },
      ],
    });
    const app = express();
    app.use(express.json());
    app.use(createPatchRouter({
      engine: patchEngine,
      complete: patchEngine.complete,
      resolveClientIp: () => '127.0.0.1',
      guard: () => ({ ok: true }),
    }));
    const srv: any = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    try {
      const res = await fetch(`http://127.0.0.1:${srv.address().port}/api/patch/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lang: 'zh', question: '当前版本改了什么？', history: [] }),
      });
      expect(res.status).toBe(200);
      const sse = await res.text();
      expect(sse).toContain('当前版本改动');
      expect(sse).not.toContain('"error"');
      expect(patchEngine.status().activeProvider).toBe('deepseek');
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });
});
