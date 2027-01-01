import { afterAll, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import {
  BYOK_BASE_URL,
  BYOK_HEADER,
  byokErrorCode,
  createByokConcurrencyGuard,
  createByokFactory,
  parseByokHeader,
} from '../../lib/agent/byok.js';
import { ALTERNATIVES, createAgentRouter } from '../../lib/agent/router.js';
import { createAgentService, createFileTraceStore } from '../../lib/agent/service.js';
import { createSharedCallerDailyCap } from '../../lib/agent/sharedDailyCap.js';
import { createSlots } from '../../lib/agent/slots.js';
import { createPatchRouter } from '../../lib/patch/router.js';

const express = createRequire(import.meta.url)('express');
const MATCH = '9100904020';
// Construct synthetic keys programmatically so gitleaks secret scanning never flags test fixtures.
const VALID_BYOK_KEY = ['sk', 'unit', '0'.repeat(24)].join('-');
const FAKE_SERVER_KEY = ['sk', 'srv', '0'.repeat(20)].join('-');

const dir = mkdtempSync(join(tmpdir(), 'agent-byok-'));
copyFileSync(
  new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url),
  join(dir, `${MATCH}.trace.json.gz`),
);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const call = (name: string, args: any, id: string) => ({ id, name, args });
const findingEn = {
  title: 'Roar',
  claim: 'Phantom Assassin used Black King Bar 7 times.',
  evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 roared through BKB, stunned 3.4 s' }],
  actions: [{ when: 'Phantom Assassin pops BKB', do: 'Save it for her.', why: 'Primal Roar pierces debuff immunity.' }],
};
const gamePlanEn = {
  main_reason: 'your_play',
  why: 'Phantom Assassin used Black King Bar 7 times; hold Roar for her.',
  tempo_check: [
    {
      phase: 'mid',
      should: 'Hold Primal Roar for Phantom Assassin BKB.',
      actual: '27:27 roared through BKB for 3.4 s.',
      evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 roared through BKB, stunned 3.4 s' }],
    },
    {
      phase: 'late',
      should: 'Preserve BKB-piercing lockdown in late fights.',
      actual: 'Phantom Assassin used Black King Bar 7 times; hold Roar for her.',
      evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 roared through BKB, stunned 3.4 s' }],
    },
  ],
};
const submitEn = {
  verdict: 'Primal Roar was not saved for Phantom Assassin.',
  highlights: [],
  findings: [findingEn],
  game_plan: gamePlanEn,
  blind_spots: ['Vision'],
};

function makeFakeModel() {
  const seen: any[] = [];
  const complete = async (o: any) => {
    seen.push(JSON.parse(JSON.stringify({ system: o.system, messages: o.messages, tools: o.tools?.map((t: any) => t.name) })));
    const last = o.messages.at(-1);
    const isChat = !o.tools?.some((t: any) => t.name === 'submit_review');
    if (isChat) {
      if (last.role === 'tool') return { text: 'At 36:05 you were full HP 2915 and got initiated on.' };
      return { toolCalls: [call('death_context', { hero: 'beastmaster', index: 9 }, 'd')] };
    }
    if (last.role === 'user') {
      return {
        toolCalls: [
          call('ability_audit', { hero: 'beastmaster', ability: 'primal_roar' }, 'a'),
          call('immunity_windows', { hero: 'phantom_assassin' }, 'b'),
        ],
      };
    }
    return { toolCalls: [call('submit_review', submitEn, 's')] };
  };
  return { seen, complete };
}

function fakeQuickService(stored = new Set<string>()) {
  const started: string[] = [];
  const service: any = {
    availability: async () => ({
      trace: true,
      model_configured: true,
      can_parse: false,
      heroes: [{ hero: 'beastmaster' }, { hero: 'axe' }],
    }),
    status: async (_m: string, hero: string) => ({ status: stored.has(hero) ? 'ready' : 'none' }),
    start: async (_m: string, hero: string, _l: string, o: any) => {
      const refusal = await o.admit();
      if (refusal) return { status: 'refused', refusal };
      started.push(hero);
      return { status: 'running' };
    },
    chat: async () => ({ status: 'ok', text: 'answer', unverified: [] }),
  };
  return { service, started };
}

async function serve(router: any) {
  const app = express();
  app.use(express.json());
  app.use(router);
  const srv = app.listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  const at = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  const req = async (method: string, path: string, body: object | null, ip: string, extraHeaders: Record<string, string> = {}) => {
    const r = await fetch(`${at}${path}`, {
      method,
      headers: {
        ...(body ? { 'content-type': 'application/json' } : {}),
        'x-test-ip': ip,
        ...extraHeaders,
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await r.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { /* SSE stream */ }
    return { status: r.status, body: json, text, retryAfter: r.headers.get('retry-after'), contentType: r.headers.get('content-type') };
  };
  return {
    get: (path: string, ip = '10.0.0.1', headers: Record<string, string> = {}) => req('GET', path, null, ip, headers),
    post: (path: string, body: object, ip = '10.0.0.1', headers: Record<string, string> = {}) => req('POST', path, body, ip, headers),
    close: () => new Promise((r) => srv.close(r)),
  };
}

function parseSseFrames(text: string): any[] {
  return text
    .split('\n\n')
    .filter((f) => f.startsWith('data: '))
    .map((f) => JSON.parse(f.slice(6)));
}

const ipOf = (req: any) => String(req.headers?.['x-test-ip'] ?? '10.0.0.1');

describe('lib/agent/byok helpers', () => {
  it('parseByokHeader accepts only strict sk-... keys and rejects whitespace/CRLF/malformed inputs', () => {
    expect(parseByokHeader({ headers: {} })).toEqual({ present: false, key: null, provider: null, model: null, error: null });
    expect(parseByokHeader({ headers: { [BYOK_HEADER]: '   ' } })).toEqual({ present: false, key: null, provider: null, model: null, error: null });
    for (const bad of ['sk-short', `pk-${'0'.repeat(16)}`, `sk-has space ${'0'.repeat(6)}`, 'sk-line\r\nX-Inject: 1', [`sk-${'0'.repeat(16)}`]]) {
      expect(parseByokHeader({ headers: { [BYOK_HEADER]: bad as any } })).toMatchObject({ present: true, key: null, error: 'byok_invalid_key' });
    }
    expect(parseByokHeader({ headers: { [BYOK_HEADER]: `  ${VALID_BYOK_KEY}  ` } })).toEqual({
      present: true,
      key: VALID_BYOK_KEY,
      provider: 'deepseek',
      model: null,
      error: null,
    });
  });

  it('byokErrorCode maps HTTP status / error class without leaking raw provider messages', () => {
    const err401 = Object.assign(new Error(`Invalid auth for ${VALID_BYOK_KEY}`), { status: 401 });
    const err402 = Object.assign(new Error(`Insufficient balance ${VALID_BYOK_KEY}`), { status: 402 });
    const err429 = Object.assign(new Error('rate limited'), { status: 429 });
    const err503 = Object.assign(new Error('upstream down'), { status: 503 });
    const errTimeout = Object.assign(new Error('aborted'), { name: 'TimeoutError' });
    expect(byokErrorCode(err401)).toBe('byok_invalid_key');
    expect(byokErrorCode(err402)).toBe('byok_insufficient_balance');
    expect(byokErrorCode(err429)).toBe('byok_rate_limited');
    expect(byokErrorCode(err503)).toBe('byok_unavailable');
    expect(byokErrorCode(errTimeout)).toBe('timeout');
    expect(byokErrorCode(new Error(`secret ${VALID_BYOK_KEY}`))).toBe('failed');
  });

  it('createByokConcurrencyGuard enforces per-caller and global limits with idempotent release', () => {
    const guard = createByokConcurrencyGuard({ perCallerMax: 1, globalMax: 2 });
    const a1 = guard.tryAcquire('caller-a');
    expect(a1.ok).toBe(true);
    const a2 = guard.tryAcquire('caller-a');
    expect(a2).toMatchObject({ ok: false, status: 429, code: 'rate_limited' });
    const b1 = guard.tryAcquire('caller-b');
    expect(b1.ok).toBe(true);
    const c1 = guard.tryAcquire('caller-c');
    expect(c1).toMatchObject({ ok: false, status: 503, code: 'busy' });
    if (a1.ok) {
      a1.release();
      a1.release(); // idempotent
    }
    expect(guard.counts()).toEqual({ global: 1, callers: 1 });
    const a3 = guard.tryAcquire('caller-a');
    expect(a3.ok).toBe(true);
    if (b1.ok) b1.release();
    if (a3.ok) a3.release();
    expect(guard.counts()).toEqual({ global: 0, callers: 0 });
  });

  it('createByokFactory hardcodes https://api.deepseek.com regardless of env baseURL and never falls back to server key for webSearch', async () => {
    const seenClients: any[] = [];
    const factory = createByokFactory({
      clientFor: (opts) => {
        seenClients.push(opts);
        return { chat: { completions: { create: vi.fn() } } };
      },
      env: {
        DEEPSEEK_BASE_URL: 'http://169.254.169.254/metadata',
        DEEPSEEK_API_KEY: FAKE_SERVER_KEY,
        AGENT_WEB_SEARCH: '0',
      },
    });
    const rt = factory(VALID_BYOK_KEY);
    expect(seenClients).toEqual([{ baseURL: BYOK_BASE_URL, apiKey: VALID_BYOK_KEY }]);
    expect(seenClients[0].baseURL).toBe('https://api.deepseek.com');
    const wsDisabled = await rt.webSearch({ query: 'BKB mechanics' });
    expect(wsDisabled).toMatchObject({ error: 'web_search_not_configured' });
  });
});

describe('dual-layer per-caller daily caps', () => {
  it('reviewCallerDailyMax refuses caller A with 429 caller_daily_cap while caller B succeeds and cached reviews stay free', async () => {
    const { service, started } = fakeQuickService(new Set(['axe']));
    const router = createAgentRouter({
      service,
      resolveClientIp: ipOf,
      llm: { acquire: () => ({ ok: true }) },
      reviewCallerDailyMax: 1,
      reviewDailyMax: 10,
    });
    const s = await serve(router);
    try {
      expect((await s.post(`/api/agent/${MATCH}/review`, { hero: 'beastmaster', lang: 'en' }, '10.1.0.1')).status).toBe(202);
      const secondA = await s.post(`/api/agent/${MATCH}/review`, { hero: 'beastmaster', lang: 'zh' }, '10.1.0.1');
      expect(secondA.status).toBe(429);
      expect(secondA.body).toMatchObject({ code: 'caller_daily_cap', alternatives: ALTERNATIVES });
      expect(secondA.body.retryAfterSec).toBeGreaterThan(3600);
      expect(Number(secondA.retryAfter)).toBe(secondA.body.retryAfterSec);
      // Different caller is unaffected.
      expect((await s.post(`/api/agent/${MATCH}/review`, { hero: 'beastmaster', lang: 'en' }, '10.1.0.2')).status).toBe(202);
      // Cached ready review is served free even for capped caller A.
      expect(await s.post(`/api/agent/${MATCH}/review`, { hero: 'axe', lang: 'en' }, '10.1.0.1')).toMatchObject({ status: 200, body: { status: 'ready' } });
      expect(started).toHaveLength(2);
    } finally {
      await s.close();
    }
  });

  it.each(['match', 'patch'])('reports safe %s chat failures, preserves key ownership and finishes each stream once', async surface => {
    const cases = [
      [{ status: 401 }, 'model_unavailable', 'byok_invalid_key'],
      [{ status: 402 }, 'model_out_of_credit', 'byok_insufficient_balance'],
      [{ status: 429 }, 'model_rate_limited', 'byok_rate_limited'],
      [{ status: 429, code: 'insufficient_quota' }, 'model_out_of_credit', 'byok_insufficient_balance'],
      [{ name: 'TimeoutError' }, 'timeout', 'timeout'],
      [{}, 'failed', 'failed'],
    ] as const;
    const { service } = fakeQuickService();
    const logs: string[] = [];
    let failure: object | null = null;
    const run = vi.fn(async () => {
      if (failure) throw Object.assign(new Error('private provider details ' + VALID_BYOK_KEY), failure);
      return { status: 'ok' as const, text: 'Recovered', unverified: [], tool_calls: [] };
    });
    const deps = {
      resolveClientIp: ipOf, log: (msg: string) => logs.push(msg),
      llm: { acquire: () => ({ ok: true }) }, byok: () => ({ complete: run }),
    };
    const match = surface === 'match';
    const server = await serve(match
      ? createAgentRouter({ ...deps, service: { ...service, chat: run } })
      : createPatchRouter({ ...deps, complete: run, run }));
    const route = match ? `/api/agent/${MATCH}/chat` : '/api/patch/chat';
    const body = { question: 'What changed?', lang: 'en', ...(match ? { hero: 'beastmaster' } : {}) };
    try {
      for (const [cause, siteCode, byokCode] of cases) {
        failure = cause;
        for (const own of [false, true]) {
          const r = await server.post(route, body, '10.9.0.1', own ? { [BYOK_HEADER]: VALID_BYOK_KEY } : {});
          expect(r.status).toBe(200);
          expect(parseSseFrames(r.text)).toEqual([{ error: own ? byokCode : siteCode }, { done: true }]);
        }
      }
      failure = null;
      const retry = await server.post(route, body, '10.9.0.1');
      expect(parseSseFrames(retry.text)).toMatchObject([{ text: 'Recovered' }, { done: true }]);
      expect(run).toHaveBeenCalledTimes(2 * cases.length + 1);
      expect(logs.join(' ')).not.toContain(VALID_BYOK_KEY);
      expect(logs.join(' ')).not.toContain('private provider details');
    } finally {
      await server.close();
    }
  });

  it('reports only the public credit reason and retry time for a paused chat model, leaving a slot for the next question',async()=>{
    const {service}=fakeQuickService();
    const complete=service.chat;
    service.chat=async()=>({status:'unavailable',reason:'model_out_of_credit',retry_in_sec:230,private_detail:'must stay private'});
    const s=await serve(createAgentRouter({service,resolveClientIp:ipOf,llm:{acquire:()=>({ok:true})},chatCallerDailyMax:1}));
    const ask=()=>s.post(`/api/agent/${MATCH}/chat`,{hero:'beastmaster',question:'Why?'},'10.2.0.1');
    try {
      const paused=await ask();
      expect(parseSseFrames(paused.text)).toEqual([{error:'unavailable',reason:'model_out_of_credit',retry_in_sec:230},{done:true}]);
      expect(paused.text).not.toContain('must stay private');
      service.chat=complete;
      const next=await ask();
      expect(parseSseFrames(next.text)).toContainEqual(expect.objectContaining({text:'answer'}));
    } finally {await s.close();}
  });

  it('chatCallerDailyMax refuses caller A on /chat with 429 caller_daily_cap while caller B succeeds', async () => {
    const { service } = fakeQuickService();
    const router = createAgentRouter({
      service,
      resolveClientIp: ipOf,
      llm: { acquire: () => ({ ok: true }) },
      chatCallerDailyMax: 1,
    });
    const s = await serve(router);
    try {
      expect((await s.post(`/api/agent/${MATCH}/chat`, { hero: 'beastmaster', question: 'first?' }, '10.2.0.1')).status).toBe(200);
      const secondA = await s.post(`/api/agent/${MATCH}/chat`, { hero: 'beastmaster', question: 'second?' }, '10.2.0.1');
      expect(secondA.status).toBe(429);
      expect(secondA.body).toMatchObject({ code: 'caller_daily_cap', alternatives: ALTERNATIVES });
      expect((await s.post(`/api/agent/${MATCH}/chat`, { hero: 'beastmaster', question: 'other ip?' }, '10.2.0.2')).status).toBe(200);
    } finally {
      await s.close();
    }
  });
});

describe('stateless Web DeepSeek BYOK review & chat', () => {
  it('POST /review/byok streams verified review, writes ZERO server storage objects, never leaks key to LLM/logs, and bypasses exhausted site quota', async () => {
    const docsPut = vi.fn(async () => {});
    const docs = {
      get: async () => null,
      put: docsPut,
      delete: async () => {},
    };
    // Server has NO model configured (`complete: null`) and exhausted site budget.
    const service = createAgentService({
      traces: createFileTraceStore(dir),
      docs,
      complete: null,
    });
    const fakeModel = makeFakeModel();
    const logs: string[] = [];
    const byokSpy = vi.fn((apiKey: string) => {
      expect(apiKey).toBe(VALID_BYOK_KEY);
      return { complete: fakeModel.complete, webSearch: undefined, model: 'deepseek-chat' };
    });
    const router = createAgentRouter({
      service,
      resolveClientIp: ipOf,
      llm: { acquire: () => ({ ok: false, reason: 'cost_guard', retryAfterSec: 3600 }) },
      reviewDailyMax: 0,
      reviewCallerDailyMax: 0,
      byok: byokSpy,
      byokKeepaliveMs: 0,
      log: (msg: string) => logs.push(msg),
    });
    const s = await serve(router);
    try {
      // Availability advertises byok_supported: true even when server model_configured is false.
      const avail = await s.get(`/api/agent/${MATCH}`);
      expect(avail.status).toBe(200);
      expect(avail.body).toMatchObject({ trace: true, model_configured: false, byok_supported: true });

      // Missing / bad key rejected cleanly with 400 byok_invalid_key.
      expect((await s.post(`/api/agent/${MATCH}/review/byok`, { hero: 'beastmaster', lang: 'en' })).status).toBe(400);
      expect((await s.post(`/api/agent/${MATCH}/review/byok`, { hero: 'beastmaster', lang: 'en' }, '10.3.0.1', { [BYOK_HEADER]: 'bad-key' })).body).toMatchObject({ code: 'byok_invalid_key' });

      // Valid BYOK key runs inline over SSE.
      const res = await s.post(
        `/api/agent/${MATCH}/review/byok`,
        { hero: 'beastmaster', lang: 'en' },
        '10.3.0.1',
        { [BYOK_HEADER]: VALID_BYOK_KEY },
      );
      expect(res.status).toBe(200);
      expect(res.contentType).toContain('text/event-stream');
      const frames = parseSseFrames(res.text);
      expect(frames.some((f) => f.step?.tool === 'ability_audit')).toBe(true);
      const ready = frames.find((f) => f.status === 'ready');
      expect(ready).toBeTruthy();
      expect(ready.byok).toBe(true);
      expect(ready.review.verdict).toBe(submitEn.verdict);
      expect(frames.at(-1)).toEqual({ done: true });

      // Zero writes to server public cache / checkpoints / jobs!
      expect(docsPut).not.toHaveBeenCalled();

      // User API key NEVER appears in any LLM prompt/message, SSE output, or server logs!
      expect(JSON.stringify(fakeModel.seen)).not.toContain(VALID_BYOK_KEY);
      expect(res.text).not.toContain(VALID_BYOK_KEY);
      expect(logs.join('\n')).not.toContain(VALID_BYOK_KEY);
    } finally {
      await s.close();
    }
  });

  it('POST /review/byok maps provider 401/402 cleanly without leaking key in SSE or logs', async () => {
    const service = createAgentService({
      traces: createFileTraceStore(dir),
      docs: { get: async () => null, put: async () => {}, delete: async () => {} },
      complete: null,
    });
    const logs: string[] = [];
    const router = createAgentRouter({
      service,
      resolveClientIp: ipOf,
      llm: { acquire: () => ({ ok: true }) },
      byok: () => ({
        complete: async () => {
          throw Object.assign(new Error(`Rejected key ${VALID_BYOK_KEY}`), { status: 401 });
        },
        model: 'deepseek-chat',
      }),
      byokKeepaliveMs: 0,
      log: (msg: string) => logs.push(msg),
    });
    const s = await serve(router);
    try {
      const res = await s.post(
        `/api/agent/${MATCH}/review/byok`,
        { hero: 'beastmaster', lang: 'en' },
        '10.3.0.9',
        { [BYOK_HEADER]: VALID_BYOK_KEY },
      );
      expect(res.status).toBe(200);
      const frames = parseSseFrames(res.text);
      expect(frames).toEqual([{ error: 'byok_invalid_key' }, { done: true }]);
      expect(res.text).not.toContain(VALID_BYOK_KEY);
      expect(logs.join('\n')).not.toContain(VALID_BYOK_KEY);
    } finally {
      await s.close();
    }
  });

  it('POST /chat with X-DeepSeek-Api-Key bypasses site caps, skips chatLog, works without server model, and never leaks key', async () => {
    const service = createAgentService({
      traces: createFileTraceStore(dir),
      docs: { get: async () => null, put: async () => {}, delete: async () => {} },
      complete: null,
    });
    const fakeModel = makeFakeModel();
    const chatLog = vi.fn();
    const logs: string[] = [];
    const chatDaily = createSlots({ limit: 1, windowMs: 86_400_000 });
    chatDaily.tryConsume('all'); // site daily chat budget exhausted
    const router = createAgentRouter({
      service,
      resolveClientIp: ipOf,
      llm: { acquire: () => ({ ok: false, reason: 'cost_guard' }) },
      chatDaily,
      chatCallerDailyMax: 1,
      chatLog,
      log: (msg: string) => logs.push(msg),
      byok: () => ({ complete: fakeModel.complete, model: 'deepseek-chat' }),
    });
    const s = await serve(router);
    try {
      // Malformed BYOK header rejected before touching service.
      const bad = await s.post(`/api/agent/${MATCH}/chat`, { hero: 'beastmaster', lang: 'en', question: 'why?' }, '10.4.0.1', { [BYOK_HEADER]: 'bad' });
      expect(bad).toMatchObject({ status: 400, body: { code: 'byok_invalid_key' } });

      // Valid BYOK key streams answer and skips chatLog completely.
      const ok = await s.post(
        `/api/agent/${MATCH}/chat`,
        { hero: 'beastmaster', lang: 'en', question: 'How did I die at 36:05?' },
        '10.4.0.1',
        { [BYOK_HEADER]: VALID_BYOK_KEY },
      );
      expect(ok.status).toBe(200);
      const frames = parseSseFrames(ok.text);
      expect(frames.some((f) => typeof f.text === 'string' && f.text.includes('36:05'))).toBe(true);
      expect(frames.at(-1)).toEqual({ done: true });
      expect(chatLog).not.toHaveBeenCalled();
      expect(JSON.stringify(fakeModel.seen)).not.toContain(VALID_BYOK_KEY);
      expect(ok.text).not.toContain(VALID_BYOK_KEY);
      expect(logs.join('\n')).not.toContain(VALID_BYOK_KEY);
    } finally {
      await s.close();
    }
  });
});

describe('lib/patch/router dual-layer caller daily cap & BYOK', () => {
  it('preserves the credit reason for a blocked advisor without submitting anything',async()=>{
    const complete=vi.fn();
    const s=await serve(createPatchRouter({complete,resolveClientIp:ipOf,
      balanceMonitor:{down:()=>({reason:'model_out_of_credit',retry_in_sec:164})}}));
    try {
      const blocked=await s.post('/api/patch/chat',{lang:'en',question:'What changed?'},'10.5.0.1');
      expect(blocked.status).toBe(503);
      expect(blocked.body).toMatchObject({code:'unavailable',reason:'model_out_of_credit',retry_in_sec:164});
      expect(complete).not.toHaveBeenCalled();
    } finally {await s.close();}
  });
  it('enforces chatCallerDailyMax and allows X-DeepSeek-Api-Key bypass even when server complete is null (skipping chatLog)', async () => {
    const chatLog = vi.fn();
    const runSpy = vi.fn(async ({ complete }: any) => {
      const r = await complete({ system: 's', messages: [{ role: 'user', content: 'q' }], tools: [] });
      return { status: 'ok' as const, text: String(r.text), unverified: [] as { kind: string; text: string }[], tool_calls: [] as object[] };
    });
    const routerWithServer = createPatchRouter({
      complete: async () => ({ text: 'server reply' }),
      resolveClientIp: ipOf,
      llm: { acquire: () => ({ ok: true }) },
      chatCallerDailyMax: 1,
      chatLog,
      run: runSpy,
      byok: () => ({ complete: async () => ({ text: 'byok reply' }) }),
    });
    const s1 = await serve(routerWithServer);
    try {
      expect((await s1.post('/api/patch/chat', { lang: 'en', question: 'q1' }, '10.5.0.1')).status).toBe(200);
      expect(chatLog).toHaveBeenCalledTimes(1);
      // 2nd free request from same caller hits 429 caller_daily_cap.
      const capped = await s1.post('/api/patch/chat', { lang: 'en', question: 'q2' }, '10.5.0.1');
      expect(capped.status).toBe(429);
      expect(capped.body).toMatchObject({ code: 'caller_daily_cap' });
      // Same caller with BYOK key succeeds immediately and skips chatLog!
      const byokRes = await s1.post('/api/patch/chat', { lang: 'en', question: 'q3' }, '10.5.0.1', { [BYOK_HEADER]: VALID_BYOK_KEY });
      expect(byokRes.status).toBe(200);
      expect(parseSseFrames(byokRes.text)).toEqual([{ text: 'byok reply' }, { done: true }]);
      expect(chatLog).toHaveBeenCalledTimes(1);
    } finally {
      await s1.close();
    }

    // Also works when server `complete` is null (`advisor: true, byok_supported: true`).
    const routerNoServer = createPatchRouter({
      complete: null,
      resolveClientIp: ipOf,
      run: runSpy,
      byok: () => ({ complete: async () => ({ text: 'byok-only reply' }) }),
    });
    const s2 = await serve(routerNoServer);
    try {
      const overview = await s2.get('/api/patch?lang=en');
      expect(overview.body).toMatchObject({ advisor: true, byok_supported: true });
      expect((await s2.post('/api/patch/chat', { lang: 'en', question: 'no key' }, '10.5.0.2')).status).toBe(503);
      const ok = await s2.post('/api/patch/chat', { lang: 'en', question: 'with key' }, '10.5.0.2', { [BYOK_HEADER]: VALID_BYOK_KEY });
      expect(ok.status).toBe(200);
      expect(parseSseFrames(ok.text)).toEqual([{ text: 'byok-only reply' }, { done: true }]);
    } finally {
      await s2.close();
    }
  });
});

function makeMemCasBlobs() {
  const store = new Map<string, { body: Buffer; generation: number }>();
  return {
    keys: () => [...store.keys()],
    async getWithMeta(key: string) {
      const hit = store.get(key);
      if (!hit) return { exists: false, body: null, generation: '0' };
      return { exists: true, body: hit.body, generation: String(hit.generation) };
    },
    async putIfMatch(key: string, body: Buffer, expectedGeneration: string) {
      const hit = store.get(key);
      const curGen = hit ? String(hit.generation) : '0';
      if (curGen !== expectedGeneration) return { ok: false, conflict: true };
      store.set(key, { body: Buffer.from(body), generation: (hit?.generation ?? 0) + 1 });
      return { ok: true };
    },
  };
}

describe('P1 security & quota hardening (Claude audit regressions)', () => {
  it('real createByokFactory + OpenAI client receives key ONLY in clientFor({ baseURL, apiKey }), never in LLM request body', async () => {
    const service = createAgentService({
      traces: createFileTraceStore(dir),
      docs: { get: async () => null, put: async () => {}, delete: async () => {} },
      complete: null,
    });
    const clientOpts: any[] = [];
    const llmBodies: any[] = [];
    const realFactory = createByokFactory({
      clientFor: (opts) => {
        clientOpts.push(opts);
        return {
          chat: {
            completions: {
              create: async (body: any) => {
                llmBodies.push(JSON.parse(JSON.stringify(body)));
                const last = body.messages.at(-1);
                if (last.role === 'user') {
                  return {
                    choices: [{
                      message: {
                        role: 'assistant',
                        content: null,
                        tool_calls: [
                          { id: 'c1', type: 'function', function: { name: 'ability_audit', arguments: JSON.stringify({ hero: 'beastmaster', ability: 'primal_roar' }) } },
                          { id: 'c2', type: 'function', function: { name: 'immunity_windows', arguments: JSON.stringify({ hero: 'phantom_assassin' }) } },
                        ],
                      },
                      finish_reason: 'tool_calls',
                    }],
                    usage: { prompt_tokens: 100, completion_tokens: 20 },
                  };
                }
                return {
                  choices: [{
                    message: {
                      role: 'assistant',
                      content: null,
                      tool_calls: [
                        { id: 's1', type: 'function', function: { name: 'submit_review', arguments: JSON.stringify(submitEn) } },
                      ],
                    },
                    finish_reason: 'tool_calls',
                  }],
                  usage: { prompt_tokens: 150, completion_tokens: 40 },
                };
              },
            },
          },
        };
      },
      env: { AGENT_WEB_SEARCH: '0' },
    });
    const router = createAgentRouter({
      service,
      resolveClientIp: ipOf,
      byok: realFactory,
      byokKeepaliveMs: 0,
    });
    const s = await serve(router);
    try {
      const res = await s.post(`/api/agent/${MATCH}/review/byok`, { hero: 'beastmaster', lang: 'en' }, '10.6.0.1', { [BYOK_HEADER]: VALID_BYOK_KEY });
      expect(res.status).toBe(200);
      const frames = parseSseFrames(res.text);
      expect(frames.find((f) => f.status === 'ready')).toMatchObject({ status: 'ready', byok: true });
      expect(clientOpts).toEqual([{ baseURL: BYOK_BASE_URL, apiKey: VALID_BYOK_KEY }]);
      expect(llmBodies.length).toBeGreaterThanOrEqual(2);
      expect(JSON.stringify(llmBodies)).not.toContain(VALID_BYOK_KEY);
      expect(res.text).not.toContain(VALID_BYOK_KEY);
    } finally {
      await s.close();
    }
  });

  it('locks out repeated BYOK invalid-key probes via byokAuthFailLimiter before touching availability or upstream', async () => {
    const availSpy = vi.fn(async () => ({
      trace: true,
      model_configured: false,
      can_parse: false,
      heroes: [{ hero: 'beastmaster' }],
    }));
    const service: any = {
      availability: availSpy,
      reviewByok: async () => { throw Object.assign(new Error('Unauthorized'), { status: 401 }); },
    };
    const router = createAgentRouter({
      service,
      resolveClientIp: ipOf,
      byok: () => ({ complete: async () => ({ text: 'x' }), model: 'deepseek-chat' }),
      byokAuthFailLimiter: createSlots({ limit: 2, windowMs: 600_000 }),
      byokKeepaliveMs: 0,
    });
    const s = await serve(router);
    try {
      // 2 invalid-key 401 failures from same IP trip the auth-fail limiter.
      const r1 = await s.post(`/api/agent/${MATCH}/review/byok`, { hero: 'beastmaster', lang: 'en' }, '10.7.0.1', { [BYOK_HEADER]: VALID_BYOK_KEY });
      expect(parseSseFrames(r1.text)).toEqual([{ error: 'byok_invalid_key' }, { done: true }]);
      const r2 = await s.post(`/api/agent/${MATCH}/review/byok`, { hero: 'beastmaster', lang: 'en' }, '10.7.0.1', { [BYOK_HEADER]: VALID_BYOK_KEY });
      expect(parseSseFrames(r2.text)).toEqual([{ error: 'byok_invalid_key' }, { done: true }]);
      expect(availSpy).toHaveBeenCalledTimes(2);

      // 3rd attempt is blocked immediately with 429 BEFORE calling availability!
      const r3 = await s.post(`/api/agent/${MATCH}/review/byok`, { hero: 'beastmaster', lang: 'en' }, '10.7.0.1', { [BYOK_HEADER]: VALID_BYOK_KEY });
      expect(r3.status).toBe(429);
      expect(r3.body).toMatchObject({ code: 'rate_limited' });
      expect(availSpy).toHaveBeenCalledTimes(2);
    } finally {
      await s.close();
    }
  });

  it('createSharedCallerDailyCap shares per-caller UTC-daily counts across instances, never stores raw IPs, and revalidates capped cache after cross-instance refund', async () => {
    const blobs = makeMemCasBlobs();
    let clock = Date.UTC(2026, 11, 5, 10, 0, 0);
    const now = () => clock;
    const capA = createSharedCallerDailyCap({ blobs, name: 'caller-chat', limit: 2, salt: 'test-salt', now, cappedCacheTtlMs: 15_000 });
    const capB = createSharedCallerDailyCap({ blobs, name: 'caller-chat', limit: 2, salt: 'test-salt', now, cappedCacheTtlMs: 15_000 });

    expect((await capA.tryConsume('203.0.113.42')).ok).toBe(true);
    expect((await capB.tryConsume('203.0.113.42')).ok).toBe(true);
    // Instance B observes caller reached limit 2; different caller still allowed.
    expect(await capB.tryConsume('203.0.113.42')).toMatchObject({ ok: false, reason: 'daily_cap' });
    expect((await capA.tryConsume('198.51.100.7')).ok).toBe(true);

    // Stored GCS object keys never contain raw IP addresses.
    expect(blobs.keys().join(',')).not.toContain('203.0.113.42');
    expect(blobs.keys().join(',')).not.toContain('198.51.100.7');

    // Instance A refunds one slot; once B's short capped-entry TTL elapses, B revalidates and allows the retry.
    await capA.refund('203.0.113.42');
    clock += 15_000;
    expect(capB.full('203.0.113.42')).toBe(false);
    expect((await capB.check('203.0.113.42')).ok).toBe(true);
    expect((await capB.tryConsume('203.0.113.42')).ok).toBe(true);
  });

  it('refunds chatCallerDaily when server chat fails so a site/model failure never burns the user daily quota', async () => {
    let shouldFail = true;
    const service: any = {
      availability: async () => ({ trace: true, model_configured: true, can_parse: false, heroes: [{ hero: 'beastmaster' }] }),
      chat: async () => {
        if (shouldFail) throw new Error('upstream 502');
        return { status: 'ok', text: 'recovered answer', unverified: [] };
      },
    };
    const blobs = makeMemCasBlobs();
    const chatCallerDaily = createSharedCallerDailyCap({ blobs, name: 'caller-chat', limit: 1, salt: 's' });
    const router = createAgentRouter({
      service,
      resolveClientIp: ipOf,
      llm: { acquire: () => ({ ok: true }) },
      chatCallerDaily,
    });
    const s = await serve(router);
    try {
      const r1 = await s.post(`/api/agent/${MATCH}/chat`, { hero: 'beastmaster', lang: 'en', question: 'q1' }, '10.8.0.1');
      expect(r1.status).toBe(200);
      expect(parseSseFrames(r1.text)).toEqual([{ error: 'failed' }, { done: true }]);
      // Quota was refunded on failure, so retry succeeds!
      shouldFail = false;
      const r2 = await s.post(`/api/agent/${MATCH}/chat`, { hero: 'beastmaster', lang: 'en', question: 'q1 retry' }, '10.8.0.1');
      expect(r2.status).toBe(200);
      expect(parseSseFrames(r2.text)).toEqual([{ text: 'recovered answer' }, { done: true }]);
      // Now the 1/day quota is genuinely consumed.
      const r3 = await s.post(`/api/agent/${MATCH}/chat`, { hero: 'beastmaster', lang: 'en', question: 'q2' }, '10.8.0.1');
      expect(r3.status).toBe(429);
      expect(r3.body).toMatchObject({ code: 'caller_daily_cap' });
    } finally {
      await s.close();
    }
  });
});
