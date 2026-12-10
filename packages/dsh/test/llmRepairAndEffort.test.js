import { describe, expect, it } from 'vitest';
import { createDshComplete } from '../src/llm.js';

function mockCtx({ chunks, resolveModelInfo, onStream }) {
  return {
    llm: {
      ...(resolveModelInfo ? { resolveModelInfo } : {}),
      async *stream(opts) {
        onStream?.(opts);
        for (const chunk of chunks) {
          yield chunk;
        }
      },
    },
  };
}

describe('createDshComplete tool JSON repair and call-level reasoningEffort (PR-4)', () => {
  it('repairs malformed JSON for default repairable submit_review when finish.kind is stop', async () => {
    const raw = '{verdict: "Save Primal Roar for PA BKB", findings: [],}';
    const ctx = mockCtx({
      chunks: [
        { type: 'tool-call-delta', index: 0, id: 'c1', name: 'submit_review', argumentsDelta: raw },
        { type: 'finish', reason: { kind: 'stop' } },
      ],
    });
    const complete = createDshComplete({ ctx, route: { provider: 'deepseek', model: 'deepseek-chat' } });
    const out = await complete({ system: 'sys', messages: [{ role: 'user', content: 'go' }], tools: [] });

    expect(out.truncated).toBeUndefined();
    expect(out.toolCalls).toHaveLength(1);
    expect(out.toolCalls[0]).toEqual({
      id: 'c1',
      name: 'submit_review',
      args: { verdict: 'Save Primal Roar for PA BKB', findings: [] },
      argsRepaired: true,
      rawArgs: raw,
    });
  });

  it('honors call-level repairableTools and does not repair non-repairable lookup tools', async () => {
    const raw = '{verdict: "Fixed",}';
    const ctx = mockCtx({
      chunks: [
        { type: 'tool-call-delta', index: 0, id: 'c1', name: 'submit_player_review', argumentsDelta: raw },
        { type: 'tool-call-delta', index: 1, id: 'c2', name: 'death_context', argumentsDelta: '{hero: "axe",}' },
        { type: 'finish', reason: { kind: 'stop' } },
      ],
    });
    const complete = createDshComplete({ ctx, route: { provider: 'deepseek', model: 'deepseek-chat' } });
    const out = await complete({
      system: 'sys',
      messages: [{ role: 'user', content: 'go' }],
      tools: [],
      repairableTools: ['submit_player_review'],
    });

    expect(out.toolCalls[0]).toMatchObject({
      name: 'submit_player_review',
      args: { verdict: 'Fixed' },
      argsRepaired: true,
      rawArgs: raw,
    });
    expect(out.toolCalls[1]).toEqual({
      id: 'c2',
      name: 'death_context',
      args: {},
      argsError: true,
    });
  });

  it('refuses to repair truncated tool calls when finish.kind is max-tokens', async () => {
    const raw = '{"verdict": "Truncated output", "findings": [';
    const ctx = mockCtx({
      chunks: [
        { type: 'tool-call-delta', index: 0, id: 'c1', name: 'submit_review', argumentsDelta: raw },
        { type: 'finish', reason: { kind: 'max-tokens' } },
      ],
    });
    const complete = createDshComplete({ ctx, route: { provider: 'deepseek', model: 'deepseek-chat' } });
    const out = await complete({ system: 'sys', messages: [{ role: 'user', content: 'go' }], tools: [] });

    expect(out.truncated).toBe(true);
    expect(out.toolCalls[0]).toEqual({
      id: 'c1',
      name: 'submit_review',
      args: {},
      argsError: true,
    });
    expect(out.toolCalls[0].argsRepaired).toBeUndefined();
  });

  it('forwards call-level reasoningEffort overriding route effort, and omits unsupported efforts', async () => {
    const seenConfigs = [];
    const ctx = mockCtx({
      chunks: [{ type: 'text-delta', index: 0, text: 'ok' }, { type: 'finish', reason: { kind: 'stop' } }],
      resolveModelInfo: async () => ({ reasoning: { efforts: [{ id: 'low' }, { id: 'high' }] } }),
      onStream: (opts) => seenConfigs.push(opts),
    });
    const complete = createDshComplete({
      ctx,
      route: { provider: 'deepseek', model: 'deepseek-reasoner', reasoningEffort: 'high' },
    });

    // Call-level supported override replaces route effort.
    await complete({ system: 'sys', messages: [{ role: 'user', content: 'a' }], tools: [], reasoningEffort: 'low' });
    expect(seenConfigs.at(-1).reasoningEffort).toBe('low');

    // Call-level unsupported effort is dropped instead of causing upstream rejection.
    await complete({ system: 'sys', messages: [{ role: 'user', content: 'b' }], tools: [], reasoningEffort: 'xhigh' });
    expect(seenConfigs.at(-1).reasoningEffort).toBeUndefined();

    // Omitting call-level effort falls back to route effort.
    await complete({ system: 'sys', messages: [{ role: 'user', content: 'c' }], tools: [] });
    expect(seenConfigs.at(-1).reasoningEffort).toBe('high');

    // Model with reasoning disabled drops call-level effort cleanly.
    const disabledSeen = [];
    const disabledComplete = createDshComplete({
      ctx: mockCtx({
        chunks: [{ type: 'text-delta', index: 0, text: 'ok' }, { type: 'finish', reason: { kind: 'stop' } }],
        resolveModelInfo: async () => ({ reasoning: false }),
        onStream: (opts) => disabledSeen.push(opts),
      }),
      route: { provider: 'deepseek', model: 'deepseek-chat' },
    });
    await disabledComplete({ system: 'sys', messages: [{ role: 'user', content: 'd' }], tools: [], reasoningEffort: 'high' });
    expect(disabledSeen.at(-1).reasoningEffort).toBeUndefined();
  });
});
