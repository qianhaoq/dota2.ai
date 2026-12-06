import { afterAll, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import type { AddressInfo } from 'node:net';
import { generateKeyPairSync, sign } from 'node:crypto';
import { createAgentRouter } from '../../lib/agent/router.js';
import { createAgentService } from '../../lib/agent/service.js';
import { DEEP_REVIEW_PROMPT_VERSION } from '../../lib/agent/deepReview.js';
import { createTaskAuth, createTaskDispatcher, GOOGLE_OIDC_CERTS_URL, RUN_PATH } from '../../lib/agent/tasks.js';

const express = createRequire(import.meta.url)('express');
const fixture = gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url)));
const ID = 9100904020;
const call = (name: string, args: any, id: string) => ({ id, name, args });
const finding = { title: '咆哮', claim: '幻影刺客开了 7 次黑皇杖。', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 吼进黑皇杖，定住 3.4 秒' }], actions: [{ when: '幻影刺客开启黑皇杖时', do: '留给她。', why: '原始咆哮无视减益免疫。' }] };
const gamePlan = {
  main_reason: 'your_play',
  why: '幻影刺客开了 7 次黑皇杖，咆哮必须留给她。',
  tempo_check: [
    { phase: 'mid', should: '把原始咆哮留给开黑皇杖的核心。', actual: '27:27 吼进黑皇杖定住 3.4 秒。', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 吼进黑皇杖，定住 3.4 秒' }] },
    { phase: 'late', should: '后期团战保留无视魔免点控。', actual: '幻影刺客开了 7 次黑皇杖，咆哮必须留给她。', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 吼进黑皇杖，定住 3.4 秒' }] },
  ],
};
const submit = { verdict: '咆哮没有留给幻影刺客。', highlights: [], findings: [finding], game_plan: gamePlan, blind_spots: ['视野'] };
const findingEn = { title: 'Primal Roar', claim: 'Phantom Assassin used Black King Bar 7 times.', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 roared into BKB and stunned for 3.4s.' }], actions: [{ when: 'Phantom Assassin pops BKB', do: 'Hold Primal Roar for her.', why: 'Primal Roar pierces debuff immunity.' }] };
const gamePlanEn = {
  main_reason: 'your_play',
  why: 'Phantom Assassin used Black King Bar 7 times, so Primal Roar must be held for her.',
  tempo_check: [
    { phase: 'mid', should: 'Hold Primal Roar for BKB timing.', actual: 'At 27:27 Primal Roar stunned through BKB for 3.4s.', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 roared into BKB and stunned for 3.4s.' }] },
    { phase: 'late', should: 'Preserve BKB-piercing lockdown.', actual: 'Phantom Assassin used Black King Bar 7 times, so Primal Roar must be held for her.', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 roared into BKB and stunned for 3.4s.' }] },
  ],
};
const submitEn = { verdict: 'Primal Roar was not held for Phantom Assassin.', highlights: [], findings: [findingEn], game_plan: gamePlanEn, blind_spots: ['Fog of war'] };
/** A model that looks two things up (one turn) and submits a review (second); it would also translate, but a review is written in one language and asks for none. `calls` counts its turns. */
function model() {
  const m = { calls: 0, complete: async (o: any) => {
    m.calls += 1;
    if (!o.tools?.length && String(o.system ?? '').includes('Dota 2 coaching translator')) {
      return { text: JSON.stringify({ en: { verdict: 'Primal Roar was not held.', mainline: [], findings: [{ title: 'Roar', claim: 'PA used BKB 7 times.', evidence: ['27:27 stunned 3.4s'], actions: [{ when: 'PA pops BKB', do: 'Hold it.', why: 'Pierces BKB.' }] }], game_plan: { why: 'Hold Roar.', tempo_check: [{ should: 'Hold Roar.', actual: '27:27 stunned 3.4s.', evidence: ['27:27 stunned 3.4s'] }, { should: 'Keep Roar.', actual: 'PA used BKB 7 times.', evidence: ['27:27 stunned 3.4s'] }] }, blind_spots: ['Vision'] }, ru: { verdict: 'Primal Roar не был сохранён.', mainline: [], findings: [{ title: 'Рёв', claim: 'PA нажала BKB 7 раз.', evidence: ['27:27 оглушение 3.4 с'], actions: [{ when: 'Когда PA нажимает BKB', do: 'Берегите.', why: 'Пробивает BKB.' }] }], game_plan: { why: 'Берегите Рёв.', tempo_check: [{ should: 'Берегите Рёв.', actual: '27:27 оглушение 3.4 с.', evidence: ['27:27 оглушение 3.4 с'] }, { should: 'Держите ульт.', actual: 'PA нажала BKB 7 раз.', evidence: ['27:27 оглушение 3.4 с'] }] }, blind_spots: ['Обзор'] }, zh: { verdict: submit.verdict, mainline: [], findings: [{ title: finding.title, claim: finding.claim, evidence: [finding.evidence[0].fact], actions: finding.actions }], game_plan: { why: gamePlan.why, tempo_check: gamePlan.tempo_check.map((r) => ({ should: r.should, actual: r.actual, evidence: [r.evidence[0].fact] })) }, blind_spots: submit.blind_spots } }) };
    }
    const isZh = String(o.system ?? '').includes('简体中文');
    return o.messages.at(-1).role === 'user' ? { toolCalls: [call('ability_audit', { hero: 'beastmaster', ability: 'primal_roar' }, 'a'), call('immunity_windows', { hero: 'phantom_assassin' }, 'b')] } : { toolCalls: [call('submit_review', isZh ? submit : submitEn, 's')] };
  } };
  return m;
}
/** One bucket shared by every "instance", and a queue that only collects what was put on it. */
function world() {
  const blobs = new Map<string, any>();
  const docs = { get: async (k: string) => blobs.get(k) ?? null, put: async (k: string, v: any) => { blobs.set(k, v); } };
  const trace = JSON.parse(fixture.toString());
  const queue: any[] = [];
  const marker = () => blobs.get([...blobs.keys()].find((k) => k.endsWith('.job.json'))!);
  return { blobs, docs, traces: { get: async () => trace }, queue, dispatch: async (task: any) => { queue.push(task); }, marker };
}

describe('a started review is queued and done inside the request that delivers it', () => {
  it('the instance that takes the click calls no model; the one that gets the task does the review; both report it', async () => {
    const w = world();
    const front = model(); const back = model();
    const a: any = createAgentService({ traces: w.traces, docs: w.docs, complete: front.complete, dispatch: w.dispatch });
    const b: any = createAgentService({ traces: w.traces, docs: w.docs, complete: back.complete, dispatch: w.dispatch });
    const admit = vi.fn(() => null);
    expect(await a.start(ID, 'Beastmaster', 'zh', { admit })).toEqual({ status: 'running', steps: [] });
    // The task says which prompt version asked for it.
    expect(w.queue).toEqual([{ kind: 'review', version: DEEP_REVIEW_PROMPT_VERSION, matchId: String(ID), hero: 'beastmaster', lang: 'zh' }]);
    // Queued, not started: every instance says "running", and a second click neither queues nor charges again.
    expect(await b.status(ID, 'beastmaster', 'zh')).toMatchObject({ status: 'running' });
    expect(await b.start(ID, 'beastmaster', 'zh', { admit })).toMatchObject({ status: 'running' });
    expect(w.queue).toHaveLength(1);
    expect(admit).toHaveBeenCalledTimes(1);
    // The delivery: answered only when the review is there.
    expect(await b.run(w.queue[0])).toEqual({ status: 'ready' });
    expect(front.calls).toBe(0);
    expect(back.calls).toBe(2);
    expect(await a.status(ID, 'beastmaster', 'zh')).toMatchObject({ status: 'ready', review: { hero: 'beastmaster', lang: 'zh', verdict: submit.verdict } });
    // The task wrote the language it was asked in, and only that: English or Russian is a review of its own, started on request.
    expect(await a.status(ID, 'beastmaster', 'en')).toEqual({ status: 'none' });
    expect(await a.status(ID, 'beastmaster', 'ru')).toEqual({ status: 'none' });
    // Delivered twice (the queue promises at least once): the second finds the review and calls no model.
    expect(await a.run(w.queue[0])).toEqual({ status: 'ready' });
    expect(front.calls + back.calls).toBe(2);
  });

  it('when the task cannot be queued the review runs where it was started, as before', async () => {
    const w = world();
    const m = model();
    const log = vi.fn();
    const a: any = createAgentService({ traces: w.traces, docs: w.docs, complete: m.complete, log, dispatch: async () => { throw new Error('tasks_enqueue_failed'); } });
    expect(await a.start(ID, 'beastmaster', 'en')).toMatchObject({ status: 'running' });
    await vi.waitFor(async () => expect((await a.status(ID, 'beastmaster', 'en')).status).toBe('ready'));
    expect(log).toHaveBeenCalledWith(expect.stringContaining('review not queued'));
  });

  it('a task does not start a review somebody is doing: here, or elsewhere while it still reports in', async () => {
    const w = world();
    const clock = { t: 1000 };
    const thinking = () => new Promise(() => {});
    const a: any = createAgentService({ traces: w.traces, docs: w.docs, now: () => clock.t, complete: thinking, beatMs: 2 ** 30 });
    const m = model();
    const b: any = createAgentService({ traces: w.traces, docs: w.docs, now: () => clock.t, complete: m.complete, beatMs: 2 ** 30 });
    const task = { kind: 'review', matchId: String(ID), hero: 'beastmaster', lang: 'en' };
    void a.run(task);
    await vi.waitFor(() => expect(w.marker()?.runner).toBeTypeOf('string'));
    expect(await a.run(task)).toEqual({ status: 'busy' });
    expect(await b.run(task)).toEqual({ status: 'busy' });
    // The other runner has been silent for three beats: it is gone (a crash), and the delivery does the review.
    clock.t += 46_000;
    expect(await b.run(task)).toEqual({ status: 'ready' });
    expect(m.calls).toBe(2);
  });

  it('a review asked for by a newer prompt version is not this instance\'s to write, nor done: busy, so the queue delivers it again', async () => {
    const w = world();
    const m = model();
    const a: any = createAgentService({ traces: w.traces, docs: w.docs, complete: m.complete });
    const task = { kind: 'review', matchId: String(ID), hero: 'beastmaster', lang: 'zh' };
    // This instance has the review, written under its own version.
    expect(await a.run({ ...task, version: DEEP_REVIEW_PROMPT_VERSION })).toEqual({ status: 'ready' });
    expect(m.calls).toBe(2);
    // A deploy in progress: the new revision queued the review and the queue brought it here. What is stored
    // here is not that review — "ready" would end the task with nothing written under the new version.
    const newer = { ...task, version: DEEP_REVIEW_PROMPT_VERSION + 1 };
    expect(await a.run(newer)).toEqual({ status: 'busy' });
    // Nor is it written here, with the older prompt, on an instance that has no review of the game at all.
    const empty: any = createAgentService({ traces: w.traces, docs: world().docs, complete: m.complete });
    expect(await empty.run(newer)).toEqual({ status: 'busy' });
    expect(m.calls).toBe(2);
    // A task of this version, of an older one, or one that names none (or nothing that is a version) is run as before.
    for (const version of [DEEP_REVIEW_PROMPT_VERSION, DEEP_REVIEW_PROMPT_VERSION - 1, undefined, null, String(DEEP_REVIEW_PROMPT_VERSION + 1), DEEP_REVIEW_PROMPT_VERSION + 0.5]) {
      expect(await a.run({ ...task, version }), String(version)).toEqual({ status: 'ready' });
    }
    expect(m.calls).toBe(2);
    // An older version's task on an instance without the review: this instance writes it, with its own prompt.
    const later: any = createAgentService({ traces: w.traces, docs: world().docs, complete: m.complete });
    expect(await later.run({ ...task, version: DEEP_REVIEW_PROMPT_VERSION - 1 })).toEqual({ status: 'ready' });
    expect(m.calls).toBe(4);
    // A parse names no prompt version and is not held back by one.
    const store = new Map<string, any>();
    const ran = vi.fn(async (id: any) => { store.set(String(id), JSON.parse(fixture.toString())); return { ok: true }; });
    const p: any = createAgentService({ traces: { get: async (id: any) => store.get(String(id)) ?? null }, docs: world().docs, complete: null, pipeline: { run: ran } });
    expect(await p.run({ kind: 'parse', matchId: String(ID), version: DEEP_REVIEW_PROMPT_VERSION + 1 })).toEqual({ status: 'ready' });
    expect(ran).toHaveBeenCalledTimes(1);
  });

  it('two deliveries of one review arriving together on one instance are one review', async () => {
    const w = world();
    const m = model();
    const a: any = createAgentService({ traces: w.traces, docs: w.docs, complete: m.complete });
    const task = { kind: 'review', matchId: String(ID), hero: 'beastmaster', lang: 'en' };
    // The same seat under another spelling is the same job.
    const out = await Promise.all([a.run(task), a.run({ ...task, hero: 'Beastmaster' }), a.run(task)]);
    expect(out.map((o: any) => o.status).sort()).toEqual(['busy', 'busy', 'ready']);
    expect(m.calls).toBe(2);
    // The claim is given back: a later delivery is answered from what is stored.
    expect(await a.run(task)).toEqual({ status: 'ready' });
    expect(m.calls).toBe(2);
    // A parse likewise: one run of the pipeline.
    const store = new Map<string, any>();
    const ran = vi.fn(async (id: any) => { await new Promise((r) => setTimeout(r, 10)); store.set(String(id), JSON.parse(fixture.toString())); return { ok: true }; });
    const p: any = createAgentService({ traces: { get: async (id: any) => store.get(String(id)) ?? null }, docs: world().docs, complete: null, pipeline: { run: ran } });
    const parsed = await Promise.all([p.run({ kind: 'parse', matchId: String(ID) }), p.run({ kind: 'parse', matchId: ID })]);
    expect(parsed.map((o: any) => o.status).sort()).toEqual(['busy', 'ready']);
    expect(ran).toHaveBeenCalledTimes(1);
  });

  it('an instance told to stop answers "interrupted" and leaves the review running for the next delivery', async () => {
    const w = world();
    const a: any = createAgentService({ traces: w.traces, docs: w.docs, complete: () => new Promise(() => {}), beatMs: 5 });
    const m = model();
    const b: any = createAgentService({ traces: w.traces, docs: w.docs, complete: m.complete });
    const task = { kind: 'review', matchId: String(ID), hero: 'beastmaster', lang: 'en' };
    const first = a.run(task);
    await vi.waitFor(() => expect(w.marker()?.runner).toBeTypeOf('string'));
    await a.shutdown();
    expect(await first).toEqual({ status: 'interrupted' });
    // Not offered to the reader again (the queue has it), and no beat of the stopped instance claims it back.
    await new Promise((r) => setTimeout(r, 30));
    expect(w.marker()).toMatchObject({ state: 'running' });
    expect(w.marker().runner).toBeUndefined();
    expect(await b.status(ID, 'beastmaster', 'en')).toMatchObject({ status: 'running' });
    expect(await b.run(task)).toEqual({ status: 'ready' });
  });

  it('a task that names nothing to do is answered, not delivered again', async () => {
    const w = world();
    const a: any = createAgentService({ traces: w.traces, docs: w.docs, complete: model().complete });
    expect(await a.run({ kind: 'review', matchId: String(ID), hero: 'pudge', lang: 'en' })).toEqual({ status: 'gone' });
    expect(await a.run({ kind: 'review', matchId: '../x', hero: 'beastmaster' })).toEqual({ status: 'invalid' });
    expect(await a.run({ kind: 'sweep', matchId: String(ID) })).toEqual({ status: 'invalid' });
    expect(await a.run(null)).toEqual({ status: 'invalid' });
    const noModel: any = createAgentService({ traces: w.traces, docs: w.docs, complete: null });
    expect(await noModel.run({ kind: 'review', matchId: String(ID), hero: 'beastmaster' })).toEqual({ status: 'unavailable' });
    const noTrace: any = createAgentService({ traces: { get: async () => null }, docs: w.docs, complete: model().complete });
    expect(await noTrace.run({ kind: 'review', matchId: String(ID), hero: 'beastmaster' })).toEqual({ status: 'gone' });
  });
});

describe('a started parse is queued the same way', () => {
  it('prepare queues; the delivery parses and answers when the trace is there', async () => {
    const w = world();
    const store = new Map<string, any>();
    const traces = { get: async (id: any) => store.get(String(id)) ?? null };
    const ran: string[] = [];
    const pipeline = { run: async (id: any, o: any) => { ran.push(String(id)); o.onStage('extracting'); store.set(String(id), JSON.parse(fixture.toString())); return { ok: true }; } };
    const a: any = createAgentService({ traces, docs: w.docs, complete: null, pipeline, dispatch: w.dispatch });
    const b: any = createAgentService({ traces, docs: w.docs, complete: null, pipeline, dispatch: w.dispatch });
    const admit = vi.fn(() => null);
    expect(await a.prepare(ID, { admit })).toEqual({ status: 'running', stage: 'locating' });
    expect(w.queue).toEqual([{ kind: 'parse', matchId: String(ID) }]);
    expect(ran).toEqual([]);
    expect((await b.availability(ID)).parse).toMatchObject({ status: 'running' });
    expect(await b.prepare(ID, { admit })).toMatchObject({ status: 'running' });
    expect(w.queue).toHaveLength(1);
    expect(admit).toHaveBeenCalledTimes(1);
    expect(await b.run(w.queue[0])).toEqual({ status: 'ready' });
    expect(ran).toEqual([String(ID)]);
    expect((await a.availability(ID)).trace).toBe(true);
    // Delivered again: the trace is there, nothing is parsed twice.
    expect(await a.run(w.queue[0])).toEqual({ status: 'ready' });
    expect(ran).toHaveLength(1);
  });

  it('a parse that fails is reported as failed; one already running here is not started twice', async () => {
    const w = world();
    const traces = { get: async () => null };
    let release: any;
    const slow = { run: () => new Promise<{ ok: boolean; reason?: string }>((r) => { release = () => r({ ok: false, reason: 'replay_gone' }); }) };
    const a: any = createAgentService({ traces, docs: w.docs, complete: null, pipeline: slow });
    const task = { kind: 'parse', matchId: String(ID) };
    const first = a.run(task);
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    expect(await a.run(task)).toEqual({ status: 'busy' });
    release();
    expect(await first).toEqual({ status: 'failed', reason: 'replay_gone' });
    expect((await a.availability(ID)).parse).toMatchObject({ status: 'failed', reason: 'replay_gone', final: true });
    const none: any = createAgentService({ traces, docs: w.docs, complete: null, pipeline: null });
    expect(await none.run(task)).toEqual({ status: 'unavailable' });
    // Queueing failed: parsed where it was asked for.
    const ran = vi.fn(async () => ({ ok: false, reason: 'download_failed' }));
    const w2 = world();
    const local: any = createAgentService({ traces, docs: w2.docs, complete: null, pipeline: { run: ran }, dispatch: async () => { throw new Error('down'); } });
    expect(await local.prepare(ID)).toMatchObject({ status: 'running' });
    await vi.waitFor(() => expect(ran).toHaveBeenCalledTimes(1));
  });
});

describe('the run route', () => {
  const servers: any[] = [];
  afterAll(() => Promise.all(servers.map((s) => new Promise((r) => s.close(r)))));
  async function serve(deps: any) {
    const app = express();
    app.use(express.json());
    app.use(createAgentRouter({ resolveClientIp: () => '10.0.0.1', ...deps }));
    const server = app.listen(0, '127.0.0.1');
    servers.push(server);
    await new Promise((r) => server.once('listening', r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return async (body: any, token?: string) => { const r = await fetch(base + RUN_PATH, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) }); return { status: r.status, body: r.headers.get('content-type')?.includes('json') ? await r.json() : null }; };
  }

  it('does not exist unless the queue is configured', async () => {
    const w = world();
    const service = createAgentService({ traces: w.traces, docs: w.docs, complete: model().complete });
    const post = await serve({ service });
    expect((await post({ kind: 'review', matchId: String(ID), hero: 'beastmaster' }, 'good')).status).toBe(404);
  });

  it('only the queue may call it; 200 ends the task, 503 has it delivered again', async () => {
    const w = world();
    const m = model();
    const service: any = createAgentService({ traces: w.traces, docs: w.docs, complete: m.complete });
    const run = vi.fn((task: any) => service.run(task));
    const post = await serve({ service: { ...service, run }, runAuth: async (req: any) => req.headers.authorization === 'Bearer good' });
    const task = { kind: 'review', matchId: String(ID), hero: 'beastmaster', lang: 'zh' };
    expect(await post(task)).toMatchObject({ status: 403 });
    expect(await post(task, 'bad')).toMatchObject({ status: 403 });
    expect(run).not.toHaveBeenCalled();
    expect(m.calls).toBe(0);
    expect(await post(task, 'good')).toEqual({ status: 200, body: { status: 'ready' } });
    expect((await service.status(ID, 'beastmaster', 'zh')).status).toBe('ready');
    expect(await post({ kind: 'review', matchId: String(ID), hero: 'pudge' }, 'good')).toEqual({ status: 200, body: { status: 'gone' } });
    run.mockResolvedValueOnce({ status: 'busy' });
    expect(await post(task, 'good')).toEqual({ status: 503, body: { status: 'busy' } });
    // A review asked for by a newer prompt version is such a 503, though this instance has one stored: the queue
    // tries again, and by then the revision that asked has the traffic.
    expect(await post({ ...task, version: DEEP_REVIEW_PROMPT_VERSION + 1 }, 'good')).toEqual({ status: 503, body: { status: 'busy' } });
    expect(await post({ ...task, version: DEEP_REVIEW_PROMPT_VERSION }, 'good')).toEqual({ status: 200, body: { status: 'ready' } });
    run.mockResolvedValueOnce({ status: 'interrupted' });
    expect(await post(task, 'good')).toEqual({ status: 503, body: { status: 'interrupted' } });
    run.mockRejectedValueOnce(new Error('boom'));
    expect(await post(task, 'good')).toEqual({ status: 503, body: { status: 'interrupted' } });
  });
  it('throttles per-IP failed auth floods with 429 without blocking valid deliveries from another IP', async () => {
    const w = world();
    const service = createAgentService({ traces: w.traces, docs: w.docs, complete: model().complete });
    const app = express();
    app.use(express.json());
    const authCalls: string[] = [];
    app.use(createAgentRouter({
      service,
      resolveClientIp: (req: any) => String(req.headers['x-test-ip'] ?? '10.0.0.1'),
      runAuth: async (req: any) => {
        authCalls.push(String(req.headers['x-test-ip'] ?? ''));
        return req.headers.authorization === 'Bearer good';
      },
    }));
    const server = app.listen(0, '127.0.0.1');
    servers.push(server);
    await new Promise((r) => server.once('listening', r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const send = (ip: string, token?: string) => fetch(base + RUN_PATH, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-test-ip': ip,
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ kind: 'review', matchId: String(ID), hero: 'pudge' }),
    });

    for (let i = 0; i < 20; i += 1) {
      expect((await send('198.51.100.1', 'bad')).status).toBe(403);
    }
    const callsBefore429 = authCalls.length;
    const throttled = await send('198.51.100.1', 'bad');
    expect(throttled.status).toBe(429);
    expect(Number(throttled.headers.get('retry-after'))).toBeGreaterThan(0);
    // 429 short-circuits BEFORE invoking runAuth.
    expect(authCalls.length).toBe(callsBefore429);

    // Legitimate Cloud Tasks delivery from another IP is unaffected.
    const ok = await send('203.0.113.5', 'good');
    expect(ok.status).toBe(200);
  });
});

describe('Cloud Tasks: queueing and recognising a delivery', () => {
  const queue = 'projects/p/locations/asia-east1/queues/agent';
  const url = 'https://site.example.run.app';
  const serviceAccount = 'site@p.iam.gserviceaccount.com';
  const key1 = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const key2 = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const attackerKey = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk1 = { ...key1.publicKey.export({ format: 'jwk' }), kid: 'k1', use: 'sig', alg: 'RS256' };
  const jwk2 = { ...key2.publicKey.export({ format: 'jwk' }), kid: 'k2', use: 'sig', alg: 'RS256' };

  const signJwt = (
    payload: Record<string, any>,
    privateKey = key1.privateKey,
    header: Record<string, any> = { alg: 'RS256', typ: 'JWT', kid: 'k1' },
  ) => {
    const enc = (obj: Record<string, any>) => Buffer.from(JSON.stringify(obj)).toString('base64url');
    const signingInput = `${enc(header)}.${enc(payload)}`;
    const sig = sign('RSA-SHA256', Buffer.from(signingInput, 'utf8'), privateKey).toString('base64url');
    return `${signingInput}.${sig}`;
  };

  it('queues a task that calls this service back, as its service account, with the job as the body', async () => {
    const seen: any[] = [];
    const fetchImpl: any = async (u: string, o: any) => { seen.push({ u, o }); return u.includes('metadata') ? { ok: true, json: async () => ({ access_token: 'at' }) } : { ok: true, json: async () => ({}) }; };
    const job = { kind: 'review', matchId: '1', hero: 'axe', lang: 'zh' };
    await createTaskDispatcher({ queue, url: `${url}/`, serviceAccount, fetchImpl })(job);
    expect(seen[0].o.headers).toEqual({ 'Metadata-Flavor': 'Google' });
    expect(seen[1].u).toBe(`https://cloudtasks.googleapis.com/v2/${queue}/tasks`);
    expect(seen[1].o.headers.Authorization).toBe('Bearer at');
    const { task } = JSON.parse(seen[1].o.body);
    expect(task.dispatchDeadline).toBe('1800s');
    expect(task.httpRequest).toMatchObject({ url: `${url}${RUN_PATH}`, httpMethod: 'POST', oidcToken: { serviceAccountEmail: serviceAccount, audience: url } });
    expect(JSON.parse(Buffer.from(task.httpRequest.body, 'base64').toString())).toEqual(job);
  });

  it('a queue that says no, or no identity, is an error for the caller to act on', async () => {
    const refuse: any = async (u: string) => (u.includes('metadata') ? { ok: true, json: async () => ({ access_token: 'at' }) } : { ok: false, status: 403 });
    await expect(createTaskDispatcher({ queue, url, serviceAccount, fetchImpl: refuse })({})).rejects.toMatchObject({ message: 'tasks_enqueue_failed', code: 403 });
    await expect(createTaskDispatcher({ queue, url, serviceAccount, fetchImpl: (async () => ({ ok: false })) as any })({})).rejects.toThrow('tasks_identity_failed');
    await expect(createTaskDispatcher({ queue, url, serviceAccount, fetchImpl: (async () => ({ ok: true, json: async () => ({}) })) as any })({})).rejects.toThrow('tasks_identity_failed');
  });

  it('verifies Google OIDC RS256 signatures locally via cached JWKS without letting forged floods block valid deliveries', async () => {
    let nowMs = 1_000_000;
    const goodClaims = { aud: url, email: serviceAccount, email_verified: true, iss: 'https://accounts.google.com', exp: 2000 };
    const validJwt = signJwt(goodClaims, key1.privateKey, { alg: 'RS256', typ: 'JWT', kid: 'k1' });
    const asked: string[] = [];
    let activeKeys: any[] = [jwk1];
    const auth = createTaskAuth({
      audience: url,
      serviceAccount,
      now: () => nowMs,
      fetchImpl: (async (u: string) => {
        asked.push(u);
        return {
          ok: true,
          headers: new Headers({ 'cache-control': 'public, max-age=3600' }),
          json: async () => ({ keys: activeKeys }),
        };
      }) as any,
    });

    // Malformed / wrong-claim / expired / alg:none tokens are rejected locally before ANY JWKS fetch.
    const badBeforeWarm = [
      {},
      { authorization: 'Basic abc' },
      { authorization: 'Bearer a b' },
      { authorization: 'Bearer abc.def.ghi' },
      { authorization: `Bearer ${signJwt({ ...goodClaims, aud: 'https://other.example' })}` },
      { authorization: `Bearer ${signJwt({ ...goodClaims, email: 'someone@gmail.com' })}` },
      { authorization: `Bearer ${signJwt({ ...goodClaims, email_verified: false })}` },
      { authorization: `Bearer ${signJwt({ ...goodClaims, iss: 'https://evil.example' })}` },
      { authorization: `Bearer ${signJwt({ ...goodClaims, exp: 999 })}` },
      { authorization: `Bearer ${signJwt({ ...goodClaims, nbf: 1500 })}` },
      { authorization: `Bearer ${signJwt(goodClaims, key1.privateKey, { alg: 'none', kid: 'k1' })}` },
      { authorization: `Bearer ${signJwt(goodClaims, key1.privateKey, { alg: 'HS256', kid: 'k1' })}` },
    ];
    for (const headers of badBeforeWarm) expect(await auth({ headers })).toBe(false);
    expect(await auth(undefined as any)).toBe(false);
    expect(asked).toHaveLength(0);

    // First valid token fetches Google OIDC JWKS once and verifies RS256 locally.
    expect(await auth({ headers: { authorization: `Bearer ${validJwt}` } })).toBe(true);
    expect(asked).toEqual([GOOGLE_OIDC_CERTS_URL]);

    // 150 forged tokens signed with an attacker's key (matching aud/email/kid) trigger ZERO outbound fetches
    // and NEVER block subsequent legitimate Cloud Tasks deliveries.
    const forgedJwt = signJwt(goodClaims, attackerKey.privateKey, { alg: 'RS256', typ: 'JWT', kid: 'k1' });
    for (let i = 0; i < 150; i += 1) {
      expect(await auth({ headers: { authorization: `Bearer ${forgedJwt}` } })).toBe(false);
    }
    expect(asked).toHaveLength(1);
    expect(await auth({ headers: { authorization: `Bearer ${validJwt}` } })).toBe(true);

    // Unknown-kid flood within cooldown does not amplify outbound fetches.
    const unknownKidJwt = signJwt(goodClaims, attackerKey.privateKey, { alg: 'RS256', typ: 'JWT', kid: 'evil-kid' });
    for (let i = 0; i < 10; i += 1) {
      expect(await auth({ headers: { authorization: `Bearer ${unknownKidJwt}` } })).toBe(false);
    }
    expect(asked).toHaveLength(1);

    // Key rotation: after unknown-kid cooldown elapses, a token signed with rotated key k2 refreshes JWKS and succeeds.
    nowMs += 61_000;
    activeKeys = [jwk1, jwk2];
    const rotatedJwt = signJwt(goodClaims, key2.privateKey, { alg: 'RS256', typ: 'JWT', kid: 'k2' });
    expect(await auth({ headers: { authorization: `Bearer ${rotatedJwt}` } })).toBe(true);
    expect(asked).toHaveLength(2);

    // Fail-closed when JWKS fetch is offline and cache is empty.
    const offlineAuth = createTaskAuth({
      audience: url,
      serviceAccount,
      now: () => nowMs,
      fetchImpl: (async () => { throw new Error('offline'); }) as any,
    });
    expect(await offlineAuth({ headers: { authorization: `Bearer ${validJwt}` } })).toBe(false);
  });
});
