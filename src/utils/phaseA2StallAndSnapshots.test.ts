import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { LLM_TIMEOUT_DEFAULTS, openAiCompatible } from '../../lib/agent/loop.js';
import { completeFor, openAiResponses } from '../../lib/agent/openaiResponses.js';
import { createFailover } from '../../lib/agent/failover.js';
import { pruneHeroes, pruneItems } from '../../scripts/coach-patch-snapshots.mjs';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';
import { itemInfo } from '../../lib/agent/referenceTools.js';
import { heroAbilities } from '../../lib/agent/knowledgeTools.js';
import { fromSnapshot, patchData } from '../../lib/agent/patchData.js';
import { patchDataWithoutCdMc } from '../fixtures/agent/patchDataWithoutCdMc';

const trace = linkHeroNames(JSON.parse(gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString()));
const trace742a = { ...trace, match_id: 9106070129 };
const trace741f = { ...trace, match_id: 9091400302 };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('PR-A2: LLM first-byte & stream-stall timeouts + failover cooling', () => {
  it('exposes conservative default timeouts that never kill slow thinking turns', () => {
    expect(LLM_TIMEOUT_DEFAULTS).toEqual({
      firstByteMs: 90_000,
      stallMs: 60_000,
      requestTimeoutMs: 180_000,
    });
  });

  it('openAiCompatible: fires llm_first_byte_timeout when streaming create() hangs and aborts inner signal', async () => {
    let seenSignal: AbortSignal | undefined;
    const client = {
      chat: {
        completions: {
          create: (_body: any, opts: any) => {
            seenSignal = opts?.signal;
            return new Promise(() => {});
          },
        },
      },
    };
    const complete = openAiCompatible({ client, model: 'deepseek-reasoner', firstByteMs: 30, stallMs: 40 });
    await expect(complete({
      system: 'sys',
      messages: [{ role: 'user', content: 'hi' }],
      tools: [],
      onDelta: () => {},
    })).rejects.toMatchObject({
      name: 'TimeoutError',
      code: 'llm_first_byte_timeout',
      llmTimeout: true,
      phase: 'first_byte',
    });
    expect(seenSignal?.aborted).toBe(true);
  });

  it('openAiCompatible: resets stall heartbeat on reasoning-only chunks (slow thinking succeeds) and aborts when chunks stop', async () => {
    // Part 1: slow stream delivering reasoning chunks every 20ms for 100ms total with stallMs=55 must succeed.
    const slowClient = {
      chat: {
        completions: {
          create: async () => ({
            [Symbol.asyncIterator]() {
              let idx = 0;
              const chunks = [
                { choices: [{ delta: { reasoning_content: 'think 1' } }] },
                { choices: [{ delta: { reasoning_content: 'think 2' } }] },
                { choices: [{ delta: { reasoning_content: 'think 3' } }] },
                { choices: [{ delta: { content: 'Answer!' } }] },
                { choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } },
              ];
              return {
                async next() {
                  if (idx >= chunks.length) return { done: true, value: undefined };
                  await sleep(20);
                  return { done: false, value: chunks[idx++] };
                },
              };
            },
          }),
        },
      },
    };
    const deltas: string[] = [];
    const slowComplete = openAiCompatible({ client: slowClient, model: 'deepseek-reasoner', firstByteMs: 80, stallMs: 55 });
    const reply = await slowComplete({
      system: 'sys',
      messages: [{ role: 'user', content: 'hi' }],
      tools: [],
      onDelta: (d: string) => deltas.push(d),
    });
    expect(reply.text).toBe('Answer!');
    expect(deltas).toEqual(['Answer!']);

    // Part 2: stream delivers one chunk, then hangs forever -> llm_stream_stall + iter.return() invoked.
    const iterReturn = vi.fn(async () => ({ done: true, value: undefined }));
    const stallClient = {
      chat: {
        completions: {
          create: async () => ({
            [Symbol.asyncIterator]() {
              let sent = false;
              return {
                next() {
                  if (!sent) {
                    sent = true;
                    return Promise.resolve({ done: false, value: { choices: [{ delta: { content: 'partial' } }] } });
                  }
                  return new Promise(() => {});
                },
                return: iterReturn,
              };
            },
          }),
        },
      },
    };
    const stallComplete = openAiCompatible({ client: stallClient, model: 'deepseek-reasoner', firstByteMs: 80, stallMs: 35 });
    await expect(stallComplete({
      system: 'sys',
      messages: [{ role: 'user', content: 'hi' }],
      tools: [],
      onDelta: () => {},
    })).rejects.toMatchObject({
      name: 'TimeoutError',
      code: 'llm_stream_stall',
      llmTimeout: true,
      phase: 'stall',
    });
    expect(iterReturn).toHaveBeenCalledTimes(1);
  });

  it('openAiCompatible: enforces requestTimeoutMs on non-streaming calls and preserves caller AbortSignal without llmTimeout', async () => {
    const hangClient = {
      chat: { completions: { create: () => new Promise(() => {}) } },
    };
    const nonStream = openAiCompatible({ client: hangClient, model: 'deepseek-chat', requestTimeoutMs: 30 });
    await expect(nonStream({
      system: 'sys',
      messages: [{ role: 'user', content: 'hi' }],
      tools: [],
    })).rejects.toMatchObject({
      name: 'TimeoutError',
      code: 'llm_request_timeout',
      llmTimeout: true,
      phase: 'request',
    });

    const abortClient = {
      chat: {
        completions: {
          create: (_body: any, opts: any) => new Promise((_resolve, reject) => {
            opts.signal.addEventListener('abort', () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })), { once: true });
          }),
        },
      },
    };
    const outer = new AbortController();
    const cancelComplete = openAiCompatible({ client: abortClient, model: 'deepseek-chat', requestTimeoutMs: 500 });
    setTimeout(() => outer.abort(new Error('user_cancel')), 15);
    let caught: any = null;
    try {
      await cancelComplete({ system: 'sys', messages: [{ role: 'user', content: 'hi' }], tools: [], signal: outer.signal });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeTruthy();
    expect(caught.llmTimeout).toBeUndefined();
  });

  it('openAiResponses & completeFor: enforce first_byte, resettable stall heartbeat, iter.return(), and non-streaming requestTimeoutMs', async () => {
    // 1. Streaming first_byte timeout
    const fbClient = { responses: { create: () => new Promise(() => {}) } };
    const fbComplete = completeFor({ model: 'gpt-5', api: 'responses' }, { client: fbClient, firstByteMs: 30, stallMs: 40 });
    await expect(fbComplete({
      system: 'sys',
      messages: [{ role: 'user', content: 'hi' }],
      tools: [],
      onDelta: () => {},
    })).rejects.toMatchObject({
      name: 'TimeoutError',
      code: 'llm_first_byte_timeout',
      llmTimeout: true,
      phase: 'first_byte',
    });

    // 2. Streaming stall after initial delta calls iter.return()
    const iterReturn = vi.fn(async () => ({ done: true, value: undefined }));
    const stallClient = {
      responses: {
        create: async () => ({
          [Symbol.asyncIterator]() {
            let sent = false;
            return {
              next() {
                if (!sent) {
                  sent = true;
                  return Promise.resolve({ done: false, value: { type: 'response.output_text.delta', delta: 'Hi' } });
                }
                return new Promise(() => {});
              },
              return: iterReturn,
            };
          },
        }),
      },
    };
    const stallComplete = openAiResponses({ client: stallClient, model: 'gpt-5', firstByteMs: 80, stallMs: 35 });
    await expect(stallComplete({
      system: 'sys',
      messages: [{ role: 'user', content: 'hi' }],
      tools: [],
      onDelta: () => {},
    })).rejects.toMatchObject({
      name: 'TimeoutError',
      code: 'llm_stream_stall',
      llmTimeout: true,
      phase: 'stall',
    });
    expect(iterReturn).toHaveBeenCalledTimes(1);

    // 3. Non-streaming requestTimeoutMs
    const reqComplete = openAiResponses({ client: fbClient, model: 'gpt-5', requestTimeoutMs: 30 });
    await expect(reqComplete({
      system: 'sys',
      messages: [{ role: 'user', content: 'hi' }],
      tools: [],
    })).rejects.toMatchObject({
      name: 'TimeoutError',
      code: 'llm_request_timeout',
      llmTimeout: true,
      phase: 'request',
    });
  });

  it('createFailover: first-call llmTimeout cools primary and fails over; bound-conversation llmTimeout cools safely while caller abort does not blame provider', async () => {
    let t = 1_000_000;
    const logs: string[] = [];
    const stallErr = () => Object.assign(new Error('llm_stream_stall'), { name: 'TimeoutError', code: 'llm_stream_stall', llmTimeout: true, phase: 'stall' });
    const fbErr = () => Object.assign(new Error('llm_first_byte_timeout'), { name: 'TimeoutError', code: 'llm_first_byte_timeout', llmTimeout: true, phase: 'first_byte' });

    // Scenario A: first call hits llm_first_byte_timeout -> cools primary (60s) and fails over to backup
    let pCalls = 0;
    let bCalls = 0;
    const fo1 = createFailover({
      engines: [
        { name: 'openai', complete: async () => { pCalls += 1; throw fbErr(); } },
        { name: 'deepseek', complete: async () => { bCalls += 1; return { text: 'from backup', calls: [], raw: null }; } },
      ],
      now: () => t,
      log: (m: string) => logs.push(m),
    });
    const r1 = await fo1.complete({ system: 's', messages: [{ role: 'user', content: 'q' }], tools: [] });
    expect(r1.text).toBe('from backup');
    expect(pCalls).toBe(1);
    expect(bCalls).toBe(1);
    expect(fo1.continues('openai')).toBe(false);
    expect(fo1.name).toBe('deepseek');
    expect(logs.some((l) => l.includes('openai rests 60s (first call)') && l.includes('reason=timeout'))).toBe(true);

    // Scenario B: bound conversation stalls mid-stream -> cools openai so NEXT conversation routes to deepseek immediately
    let p2 = 0;
    let b2 = 0;
    const fo2 = createFailover({
      engines: [
        {
          name: 'openai',
          complete: async (o: any) => {
            p2 += 1;
            if (o.messages.length > 1) throw stallErr();
            return { text: '', calls: [{ id: 'c1', name: 'x', args: {} }], providerState: { prev: '1' }, raw: null };
          },
        },
        {
          name: 'deepseek',
          complete: async () => { b2 += 1; return { text: 'backup ok', calls: [], raw: null }; },
        },
      ],
      now: () => t,
      log: () => {},
    });
    const turn1 = await fo2.complete({ system: 's', messages: [{ role: 'user', content: 'q' }], tools: [] });
    const boundMsgs = [
      { role: 'user', content: 'q' },
      { role: 'assistant', content: '', tool_calls: [{ id: 'c1', name: 'x', args: {} }], provider_state: turn1.providerState },
      { role: 'tool', tool_call_id: 'c1', content: '{}' },
    ];
    await expect(fo2.complete({ system: 's', messages: boundMsgs, tools: [] })).rejects.toMatchObject({ code: 'llm_stream_stall' });
    expect(fo2.continues('openai')).toBe(false);
    expect(fo2.name).toBe('deepseek');
    // Next fresh conversation skips cooled primary and goes straight to backup
    const nextConv = await fo2.complete({ system: 's', messages: [{ role: 'user', content: 'next' }], tools: [] });
    expect(nextConv.text).toBe('backup ok');
    expect(p2).toBe(2);
    expect(b2).toBe(1);

    // Scenario C: bound conversation aborted by outer job signal (WITHOUT llmTimeout) must NOT cool provider
    const fo3 = createFailover({
      engines: [
        {
          name: 'openai',
          complete: async (o: any) => {
            if (o.messages.length > 1) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
            return { text: '', calls: [{ id: 'c1', name: 'x', args: {} }], providerState: { prev: '1' }, raw: null };
          },
        },
        { name: 'deepseek', complete: async () => ({ text: 'ok', calls: [], raw: null }) },
      ],
      now: () => t,
      log: () => {},
    });
    const t1 = await fo3.complete({ system: 's', messages: [{ role: 'user', content: 'q' }], tools: [] });
    const boundMsgs3 = [
      { role: 'user', content: 'q' },
      { role: 'assistant', content: '', tool_calls: [{ id: 'c1', name: 'x', args: {} }], provider_state: t1.providerState },
      { role: 'tool', tool_call_id: 'c1', content: '{}' },
    ];
    const outerAbort = new AbortController();
    outerAbort.abort(new Error('job_deadline'));
    await expect(fo3.complete({ system: 's', messages: boundMsgs3, tools: [], signal: outerAbort.signal })).rejects.toThrow('Aborted');
    expect(fo3.continues('openai')).toBe(true);
    expect(fo3.name).toBe('openai');

    // Scenario D: first call stalls AFTER text already streamed to reader -> cools primary, throws without double-writing to backup
    let b4 = 0;
    const deltas4: string[] = [];
    const fo4 = createFailover({
      engines: [
        {
          name: 'openai',
          complete: async (o: any) => {
            o.onDelta?.('partial');
            throw stallErr();
          },
        },
        { name: 'deepseek', complete: async () => { b4 += 1; return { text: 'should not run', calls: [], raw: null }; } },
      ],
      now: () => t,
      log: () => {},
    });
    await expect(fo4.complete({
      system: 's',
      messages: [{ role: 'user', content: 'q' }],
      tools: [],
      onDelta: (d: string) => deltas4.push(d),
    })).rejects.toMatchObject({ code: 'llm_stream_stall' });
    expect(deltas4).toEqual(['partial']);
    expect(b4).toBe(0);
    expect(fo4.continues('openai')).toBe(false);
    expect(fo4.name).toBe('deepseek');
  });
});

describe('PR-A2: coach-patch-snapshots cd/mc extraction & 7.42a/7.42 snapshot fidelity', () => {
  it('pruneItems & pruneHeroes extract positive cd/mc while omitting false/0/empty strings', () => {
    const items: Record<string, any> = pruneItems({
      black_king_bar: { dname: 'Black King Bar', cost: 4050, cd: 95, mc: 50, created: true },
      blink: { dname: 'Blink Dagger', cost: 2250, cd: 15, mc: false },
      branches: { dname: 'Iron Branch', cost: 55, cd: false, mc: '' },
      zero_item: { dname: 'Zero Item', cost: 0, cd: 0, mc: 0 },
    });
    expect(items.black_king_bar).toMatchObject({ cd: 95, mc: 50, created: true });
    expect(items.blink).toMatchObject({ cd: 15 });
    expect(items.blink.mc).toBeUndefined();
    expect(items.branches.cd).toBeUndefined();
    expect(items.branches.mc).toBeUndefined();
    expect(items.zero_item.cd).toBeUndefined();
    expect(items.zero_item.mc).toBeUndefined();

    const heroes: Record<string, any> = pruneHeroes(
      {
        npc_dota_hero_snapfire: {
          abilities: ['snapfire_lil_shredder', 'snapfire_passive_mock'],
        },
      },
      {
        snapfire_lil_shredder: {
          dname: "Lil' Shredder",
          dmg_type: 'Physical',
          cd: ['21', '18', '15', '12'],
          mc: ['60', '65', '70', '75'],
          attrib: [],
        },
        snapfire_passive_mock: {
          dname: 'Mock Passive',
          cd: false,
          mc: ['0', '0', '0', '0'],
          attrib: [],
        },
      },
    );
    expect(heroes.npc_dota_hero_snapfire[0]).toMatchObject({
      id: 'snapfire_lil_shredder',
      cd: [21, 18, 15, 12],
      mc: [60, 65, 70, 75],
    });
    expect(heroes.npc_dota_hero_snapfire[1].cd).toBeUndefined();
    expect(heroes.npc_dota_hero_snapfire[1].mc).toBeUndefined();
  });

  it('7.42a snapshot supplies exact Valve item cd/mc and ability mc without false gaps on passive items or relaxing exactConstRelease', () => {
    const bkb742a: any = itemInfo(trace742a, { item: 'black_king_bar' }, { lang: 'en' });
    expect(bkb742a).toMatchObject({ patch: '7.42a', cooldown: 95, mana_cost: 50, gaps: [] });

    const blink742a: any = itemInfo(trace742a, { item: 'blink' }, { lang: 'en' });
    expect(blink742a).toMatchObject({ patch: '7.42a', cooldown: 15, gaps: [] });
    expect(blink742a.mana_cost).toBeUndefined();

    // Passive item on 7.42a has no cd/mc and MUST NOT emit a false snapshot-missing gap
    const branches742a: any = itemInfo(trace742a, { item: 'branches' }, { lang: 'en' });
    expect(branches742a.cooldown).toBeUndefined();
    expect(branches742a.mana_cost).toBeUndefined();
    expect(branches742a.gaps).toEqual([]);

    // Historical 7.41f: its rebuilt snapshot records that release's own cd/mc, told without a gap.
    const bkb741f: any = itemInfo(trace741f, { item: 'black_king_bar' }, { lang: 'en' });
    expect(bkb741f).toMatchObject({ patch: '7.41f', cooldown: 95, mana_cost: 50 });
    expect(bkb741f.gaps).not.toContainEqual(expect.objectContaining({ topic: 'item_cooldown_mana_cost' }));
    // A release's own number, not the current one: Pipe of Insight's cooldown is 60 in 7.41f and 50 in 7.42a.
    expect((itemInfo(trace741f, { item: 'pipe' }, { lang: 'en' }) as any).cooldown).toBe(60);
    expect((itemInfo(trace742a, { item: 'pipe' }, { lang: 'en' }) as any).cooldown).toBe(50);

    // A 7.41f snapshot with no cd/mc in it (as it was before the rebuild) still emits the explicit unknown gap.
    const bkbBlank: any = itemInfo(trace741f, { item: 'black_king_bar' }, { lang: 'en', patchData: patchDataWithoutCdMc('7.41f') });
    expect(bkbBlank.patch).toBe('7.41f');
    expect(bkbBlank.cooldown).toBeUndefined();
    expect(bkbBlank.mana_cost).toBeUndefined();
    expect(bkbBlank.gaps).toContainEqual({
      topic: 'item_cooldown_mana_cost',
      reason: 'cooldown_mana_cost_not_in_release_snapshot_for_7.41f',
    });

    // Snapfire Lil' Shredder differs between 7.42 ([70,80,90,100]) and 7.42a ([60,65,70,75])
    const snap742: any = heroAbilities(trace, { hero: 'snapfire' }, { lang: 'en' });
    const snap742a: any = heroAbilities(trace742a, { hero: 'snapfire' }, { lang: 'en' });
    expect(snap742.abilities.find((a: any) => a.ability === 'snapfire_lil_shredder')?.mana_cost).toEqual([70, 80, 90, 100]);
    expect(snap742a.abilities.find((a: any) => a.ability === 'snapfire_lil_shredder')?.mana_cost).toEqual([60, 65, 70, 75]);

    // exactConstRelease guard stays strict: synthetic 7.42x snapshot without cd/mc gets neither 7.42 item cd/mc nor 7.42 ability mc
    const synthSnap = fromSnapshot({
      release: '7.42x',
      major: '7.42',
      items: { black_king_bar: { dname: 'Black King Bar', cost: 4050, attrib: [] } },
      heroes: { npc_dota_hero_snapfire: [{ id: 'snapfire_lil_shredder', en: "Lil' Shredder", cd: [21, 18, 15, 12] }] },
    });
    expect(synthSnap.hasManaCost).toBe(false);
    expect(synthSnap.heroAbilities(128)?.[0]?.mc).toBeUndefined();
    const synthItem: any = itemInfo(trace, { item: 'black_king_bar' }, {
      lang: 'en',
      patchData: { ...patchData('7.42'), name: '7.42x', exact: true, items: synthSnap.items },
    });
    expect(synthItem.cooldown).toBeUndefined();
    expect(synthItem.mana_cost).toBeUndefined();
    expect(synthItem.gaps).toContainEqual({
      topic: 'item_cooldown_mana_cost',
      reason: 'cooldown_mana_cost_not_in_release_snapshot_for_7.42x',
    });
  });
});
