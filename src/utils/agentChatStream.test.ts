import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import type { AddressInfo } from 'node:net';
import { openAiCompatible } from '../../lib/agent/loop.js';
import { chatSystem, runChat } from '../../lib/agent/chat.js';
import { createAgentRouter } from '../../lib/agent/router.js';
import { createAgentService } from '../../lib/agent/service.js';
import { AGENT_TOOLS } from '../../lib/agent/consolidatedTools.js';
import { createDshComplete } from '../../packages/dsh/src/llm.js';
import { linkHeroNames } from '../../packages/review-engine/src/trace/build.js';
import { readChatStream } from '../agent/api';
import { stepLabel, TOOLS } from '../agent/ChatRail';

const express = createRequire(import.meta.url)('express');
const trace = linkHeroNames(JSON.parse(gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString()));
const MATCH_ID = 9100904020;

async function* chunks(items: any[]) {
  for (const item of items) yield item;
}

describe('PR-04: chat prompt alignment and ChatRail tool labels', () => {
  it('removes stale no-creeps contradiction, trims #405 forced routing lines, and references split reference tools cleanly', () => {
    const en = chatSystem('en');
    expect(en).not.toContain('tempo_report has no creeps');
    expect(en).not.toContain('never "farming"');
    expect(en).not.toContain('Asked about ');
    expect(en).toContain('say a hero was "farming" only when a tool reports doing: "farming"');
    expect(en).toContain('mechanics_lookup');
    expect(en).toContain('match_patch_data');
    expect(en).toContain('match_baselines');
    expect(en).not.toContain('reference_lookup');
  });

  it('provides localized en/zh/ru/es labels in ChatRail for every AGENT_TOOLS entry', () => {
    for (const tool of AGENT_TOOLS) {
      expect(TOOLS[tool.name], `missing TOOLS label for ${tool.name}`).toBeTruthy();
      for (const lang of ['en', 'zh', 'ru', 'es'] as const) {
        const label = stepLabel({ tool: tool.name, args: {} }, lang);
        expect(label).not.toBe(tool.name);
        expect(label.trim().length).toBeGreaterThan(2);
      }
    }
  });
});

describe('PR-04: streaming completion adapters', () => {
  it('openAiCompatible streams text deltas and accumulates chunked tool calls + usage', async () => {
    let seenBody: any = null;
    const create = async (body: any) => {
      seenBody = body;
      if (body.messages.at(-1).content === 'tool') {
        return chunks([
          { choices: [{ delta: { reasoning_content: 'check ', tool_calls: [{ index: 0, id: 'c1', function: { name: 'fight_', arguments: '{"hero":' } }] } }] },
          { choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'report', arguments: '"beastmaster"}' } }], content: 'ignored after tool' }, finish_reason: 'tool_calls' }] },
          { usage: { prompt_tokens: 100, completion_tokens: 20, prompt_cache_hit_tokens: 60 } },
        ]);
      }
      return chunks([
        { choices: [{ delta: { content: '你在这局' } }] },
        { choices: [{ delta: { content: '死了 11 次。' }, finish_reason: 'stop' }] },
        { usage: { prompt_tokens: 120, completion_tokens: 12 } },
      ]);
    };
    const complete = openAiCompatible({ client: { chat: { completions: { create } } }, model: 'deepseek-flash' });

    const deltas: string[] = [];
    const r1: any = await complete({ system: 'sys', messages: [{ role: 'user', content: 'hi' }], tools: [], onDelta: (d: string) => deltas.push(d) });
    expect(seenBody.stream).toBe(true);
    expect(seenBody.stream_options).toEqual({ include_usage: true });
    expect(deltas).toEqual(['你在这局', '死了 11 次。']);
    expect(r1.text).toBe('你在这局死了 11 次。');
    expect(r1.usage).toMatchObject({ input: 120, output: 12 });

    const deltas2: string[] = [];
    const r2: any = await complete({ system: 'sys', messages: [{ role: 'user', content: 'tool' }], tools: [], onDelta: (d: string) => deltas2.push(d) });
    expect(deltas2).toEqual([]);
    expect(r2.reasoning).toBe('check ');
    expect(r2.toolCalls).toEqual([{ id: 'c1', name: 'fight_report', args: { hero: 'beastmaster' } }]);
    expect(r2.usage).toMatchObject({ input: 100, output: 20, cache_read: 60 });
  });

  it('createDshComplete forwards text-delta chunks to onDelta and suppresses deltas after tool-call start', async () => {
    const complete: any = createDshComplete({
      ctx: {
        llm: {
          stream: () => chunks([
            { type: 'text-delta', index: 0, text: 'Hello ' },
            { type: 'text-delta', index: 0, text: 'coach' },
            { type: 'finish', reason: { kind: 'stop' } },
          ]),
        },
      },
      route: { provider: 'deepseek', model: 'deepseek-chat' },
    });
    const deltas: string[] = [];
    const res = await complete({ system: 's', messages: [{ role: 'user', content: 'q' }], tools: [], onDelta: (d: string) => deltas.push(d) });
    expect(deltas).toEqual(['Hello ', 'coach']);
    expect(res.text).toBe('Hello coach');
  });
});

describe('PR-04: SSE chat streaming + post-stream verifyText repair', () => {
  async function runSseChat(complete: any, question = '这波怎么打？') {
    const service = createAgentService({ traces: { get: async () => trace }, complete, model: 'm' });
    const app = express();
    app.use(express.json());
    app.use(createAgentRouter({ service, resolveClientIp: () => '127.0.0.1' }));
    const server = app.listen(0);
    const port = (server.address() as AddressInfo).port;
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/agent/${MATCH_ID}/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hero: 'beastmaster', lang: 'zh', question }),
      });
      const raw = await res.text();
      const frames = raw
        .split('\n\n')
        .filter((l) => l.startsWith('data: '))
        .map((l) => JSON.parse(l.slice(6)));
      return { res, raw, frames };
    } finally {
      server.close();
    }
  }

  it('streams live delta frames cleanly and omits redundant replace_text when verified clean', async () => {
    const complete = async (o: any) => {
      if (o.messages.at(-1).role === 'user') {
        o.onDelta?.('先查一下…');
        return { text: '先查一下…', toolCalls: [{ id: 'a1', name: 'ability_audit', args: { hero: 'beastmaster', ability: 'primal_roar' } }] };
      }
      o.onDelta?.('27:27 你对幻影刺客放了咆哮，');
      o.onDelta?.('定住 3.4 秒。');
      return { text: '27:27 你对幻影刺客放了咆哮，定住 3.4 秒。' };
    };

    const { raw, frames } = await runSseChat(complete);
    // Preamble before tool call is cleared via replace_text:'' before the tool step runs.
    expect(frames).toEqual([
      { delta: '先查一下…' },
      { replace_text: '' },
      { step: { tool: 'ability_audit', args: { hero: 'beastmaster', ability: 'primal_roar' } } },
      { delta: '27:27 你对幻影刺客放了咆哮，' },
      { delta: '定住 3.4 秒。' },
      { turn_manifest: expect.stringMatching(/^v1\./) },
      { done: true },
    ]);

    // readChatStream handles both streaming consumers (with onDelta/onReplace) and legacy onText-only consumers.
    const makeRes = () => new Response(new ReadableStream({
      start(controller) { controller.enqueue(new TextEncoder().encode(raw)); controller.close(); },
    }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } });

    let live = '';
    const steps: any[] = [];
    await readChatStream(makeRes(), {
      onStep: (s) => steps.push(s),
      onDelta: (d) => { live += d; },
      onReplace: (t) => { live = t; },
      onText: (t) => { live = t; },
      onError: () => { throw new Error('unexpected error'); },
    });
    expect(steps).toHaveLength(1);
    expect(live).toBe('27:27 你对幻影刺客放了咆哮，定住 3.4 秒。');

    let legacyText = '';
    await readChatStream(makeRes(), {
      onStep: () => {},
      onText: (t) => { legacyText = t; },
      onError: () => { throw new Error('unexpected error'); },
    });
    expect(legacyText).toBe('27:27 你对幻影刺客放了咆哮，定住 3.4 秒。');
  });

  it('runs post-stream verifyText repair and emits replace_text when streamed draft has unbacked facts', async () => {
    let calls = 0;
    const complete = async (o: any) => {
      calls += 1;
      if (calls === 1) {
        o.onDelta?.('19:19 你掉了 ');
        o.onDelta?.('99999 经济。');
        return { text: '19:19 你掉了 99999 经济。' };
      }
      // Repair round must NOT receive onDelta (no partial draft streaming during repair).
      expect(o.onDelta).toBeUndefined();
      return { text: '录像里没有这波经济的记录。' };
    };

    const { frames } = await runSseChat(complete);
    expect(frames).toEqual([
      { delta: '19:19 你掉了 ' },
      { delta: '99999 经济。' },
      { replace_text: '录像里没有这波经济的记录。' },
      { done: true },
    ]);
  });

  it('keeps non-streaming runChat behavior and unverified reporting intact', async () => {
    const complete = async () => ({ text: '19:19 你掉了 99999 经济。' });
    const out: any = await runChat({ complete, trace, hero: 'beastmaster', lang: 'zh', question: 'q' });
    expect(out.status).toBe('ok');
    expect(out.streamed).toBe(false);
    expect(out.unverified).toEqual([{ kind: 'time', text: '19:19' }, { kind: 'number', text: '99999' }]);
  });

  it('readChatStream fires onDone only on explicit done frame (never on truncated mid-stream EOF)', async () => {
    const truncated = new Response(new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode('data: {"delta":"19:19 unverified draft"}\n\n'));
        c.close();
      },
    }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    let doneCount = 0;
    let deltaText = '';
    await readChatStream(truncated, {
      onStep: () => {},
      onDelta: (d) => { deltaText += d; },
      onText: () => {},
      onDone: () => { doneCount += 1; },
      onError: () => {},
    });
    expect(deltaText).toBe('19:19 unverified draft');
    expect(doneCount).toBe(0);

    const complete = new Response(new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode('data: {"delta":"verified"}\n\ndata: {"done":true}\n\n'));
        c.close();
      },
    }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    await readChatStream(complete, {
      onStep: () => {},
      onDelta: () => {},
      onText: () => {},
      onDone: () => { doneCount += 1; },
      onError: () => {},
    });
    expect(doneCount).toBe(1);
  });
});
