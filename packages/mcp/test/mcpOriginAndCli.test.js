import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import express from 'express';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { attachMcp } from '../src/index.js';
import { coachErrorText, createCoachHandlers } from 'dota2ai/handlers';
import { createCoachApi } from 'dota2ai/coach';
import { createAgentRouter } from '../../../lib/agent/router.js';
import { replayReview } from '../../../lib/agent/replayTool.js';
import { validateSameOrigin } from '../../../lib/matchReview/reviewRequestGuard.js';

const parsedMatch = JSON.parse(readFileSync(new URL('../../../src/fixtures/coach/match9091400302.parsed.json', import.meta.url), 'utf8'));

const servers = [];
const clients = [];
afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.close().catch(() => {})));
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => { s.closeAllConnections(); s.close(r); })));
});

function countingLimiter() {
  let consumed = 0;
  return {
    get consumed() { return consumed; },
    tryConsume: () => { consumed += 1; return { ok: true }; },
    refund: () => { consumed = Math.max(0, consumed - 1); },
  };
}

async function startMcp({ hasTrace = true, reviewStatus = { status: 'none' } } = {}) {
  const logs = [];
  let prepareCalls = 0;
  let startCalls = 0;
  let chatCalls = 0;
  const parseLimiter = countingLimiter();
  const reviewLimiter = countingLimiter();
  const chatLimiter = countingLimiter();

  const service = {
    availability: async (id) => ({
      trace: hasTrace && String(id) === '9091400302',
      can_parse: true,
      model_configured: true,
      heroes: hasTrace ? [
        { hero: 'tidehunter', team: 'radiant', hero_id: 29, en: 'Tidehunter', zh: '潮汐猎人' },
        { hero: 'ursa', team: 'dire', hero_id: 70, en: 'Ursa', zh: '熊战士' },
      ] : [],
      parse: { status: 'none' },
    }),
    status: async () => reviewStatus,
    prepare: async () => { prepareCalls += 1; return { status: 'running', stage: 'locating' }; },
    start: async () => { startCalls += 1; return { status: 'running', steps: [] }; },
    modelOf: () => false,
    chat: async ({ hero, question }) => {
      chatCalls += 1;
      return { status: 'ok', text: `Verified answer for ${hero}: ${question}`, tool_calls: [], unverified: [] };
    },
  };

  const agentRouter = createAgentRouter({
    service,
    getMatchDetail: async () => structuredClone(parsedMatch),
    resolveClientIp: (req) => String(req.headers['x-test-ip'] ?? '127.0.0.1'),
    mapError: (e) => ({ status: e?.status === 404 ? 404 : 502, body: { error: 'err' } }),
    recent: { get: async (accountId) => ({ account_id: accountId, matches: [] }) },
    parseLimiter,
    reviewLimiter,
    chatLimiter,
    log: (line) => logs.push(line),
  });

  const app = express();
  app.use(express.json());
  app.use(agentRouter);
  attachMcp(app, {
    log: (line) => logs.push(line),
    coachForRequest: agentRouter.forRequest,
    replayForRequest: (req, res) => {
      const api = agentRouter.forRequest(req, res);
      return { review: (args) => replayReview(api, args) };
    },
  });

  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  servers.push(server);
  const port = server.address().port;
  return {
    base: `http://127.0.0.1:${port}`,
    port,
    logs,
    counts: () => ({
      prepareCalls,
      startCalls,
      chatCalls,
      parseConsumed: parseLimiter.consumed,
      reviewConsumed: reviewLimiter.consumed,
      chatConsumed: chatLimiter.consumed,
    }),
  };
}

async function connectWithHeaders(base, headers = {}) {
  const client = new Client({ name: 'mcp-origin-test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL('/mcp', base), {
    requestInit: { headers },
  }));
  clients.push(client);
  return client;
}

describe('validateSameOrigin helper (PR-9.1)', () => {
  it('enforces same-origin, rejects Origin: null and lookalike hosts, and optionally allows loopback', () => {
    expect(validateSameOrigin({ headers: { host: 'dota2.ai' } }, { allowLoopback: true }).ok).toBe(true);
    expect(validateSameOrigin({ headers: { host: 'dota2.ai', origin: 'https://dota2.ai' } }, { allowLoopback: true }).ok).toBe(true);
    expect(validateSameOrigin({ headers: { host: 'dota2.ai', origin: 'http://localhost:5173' } }, { allowLoopback: true }).ok).toBe(true);
    expect(validateSameOrigin({ headers: { host: 'dota2.ai', origin: 'http://127.0.0.1:6274' } }, { allowLoopback: true }).ok).toBe(true);
    expect(validateSameOrigin({ headers: { host: 'dota2.ai', origin: 'http://[::1]:3000' } }, { allowLoopback: true }).ok).toBe(true);

    expect(validateSameOrigin({ headers: { host: 'dota2.ai', origin: 'null' } }, { allowLoopback: true }).ok).toBe(false);
    expect(validateSameOrigin({ headers: { host: 'dota2.ai', origin: 'https://example.com' } }, { allowLoopback: true })).toMatchObject({
      ok: false,
      status: 403,
      originHost: 'example.com',
    });
    expect(validateSameOrigin({ headers: { host: 'dota2.ai', origin: 'http://localhost.evil.com' } }, { allowLoopback: true }).ok).toBe(false);
    expect(validateSameOrigin({ headers: { origin: 'https://example.com' } }, { allowLoopback: true }).ok).toBe(false);
  });
});

describe('Hosted /mcp cross-origin policy Option A (PR-9.1)', () => {
  it('allows read-only tools & cached replay_review cross-origin while blocking paid prepare/start/ask without burning quota', async () => {
    // 1. Foreign Origin: read-only tools work AND cached replay_review returns ready.
    const cachedReview = {
      status: 'ready',
      review: { verdict: 'Save Ravage for BKB timings.', findings: [], blind_spots: [] },
      verification: { dropped: 0 },
    };
    const srvCached = await startMcp({ hasTrace: true, reviewStatus: cachedReview });
    const foreignCached = await connectWithHeaders(srvCached.base, { Origin: 'https://example.com' });

    const wiki = await foreignCached.callTool({ name: 'wiki_lookup', arguments: { mode: 'search', query: '驱散' } });
    expect(wiki.isError).toBeFalsy();
    const board = await foreignCached.callTool({ name: 'match_scoreboard', arguments: { match_id: 9091400302 } });
    expect(board.isError).toBeFalsy();
    const matchup = await foreignCached.callTool({ name: 'hero_matchup', arguments: { hero: 'axe', vs: 'ursa' } });
    expect(matchup.isError).toBeFalsy();
    const readyReview = await foreignCached.callTool({ name: 'replay_review', arguments: { match_id: 9091400302, hero: 'tidehunter' } });
    expect(readyReview.isError).toBeFalsy();
    expect(readyReview.structuredContent.status).toBe('ready');

    // CORS Access-Control-Allow-Origin: * stays enabled for read-only browser access.
    const corsRes = await fetch(`${srvCached.base}/mcp`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://example.com' },
    });
    expect(corsRes.headers.get('access-control-allow-origin')).toBe('*');

    // 2. Foreign Origin needing parse (prepare) is rejected with FORBIDDEN wording (not "temporary; retry later"), zero quota spent.
    const srvNoTrace = await startMcp({ hasTrace: false });
    const foreignNoTrace = await connectWithHeaders(srvNoTrace.base, { Origin: 'https://example.com' });
    const blockedPrepare = await foreignNoTrace.callTool({ name: 'replay_review', arguments: { match_id: 9091400302, hero: 'tidehunter' } });
    expect(blockedPrepare.isError).toBe(true);
    expect(blockedPrepare.content[0].text).toMatch(/Cross-origin browser requests cannot start/i);
    expect(blockedPrepare.content[0].text).not.toMatch(/temporary; retry later/i);
    expect(srvNoTrace.counts()).toMatchObject({ prepareCalls: 0, parseConsumed: 0, reviewConsumed: 0 });
    expect(srvNoTrace.logs.some((l) => l.includes('mcp cross-origin refused action=prepare origin_host=example.com'))).toBe(true);

    // 3. Foreign Origin & Origin: null needing review start or replay_ask are rejected with zero quota spent.
    const srvUncached = await startMcp({ hasTrace: true, reviewStatus: { status: 'none' } });
    for (const badOrigin of ['https://example.com', 'null']) {
      const badClient = await connectWithHeaders(srvUncached.base, { Origin: badOrigin });
      const blockedStart = await badClient.callTool({ name: 'replay_review', arguments: { match_id: 9091400302, hero: 'tidehunter' } });
      expect(blockedStart.isError).toBe(true);
      expect(blockedStart.content[0].text).toMatch(/Cross-origin browser requests cannot start/i);
      expect(blockedStart.content[0].text).not.toMatch(/temporary; retry later/i);

      const blockedAsk = await badClient.callTool({
        name: 'replay_ask',
        arguments: { match_id: 9091400302, hero: 'tidehunter', question: 'Why did we lose?' },
      });
      expect(blockedAsk.isError).toBe(true);
      expect(blockedAsk.content[0].text).toMatch(/Cross-origin browser requests cannot start/i);
      expect(blockedAsk.content[0].text).not.toMatch(/temporary; retry later/i);
    }
    expect(srvUncached.counts()).toMatchObject({ startCalls: 0, chatCalls: 0, reviewConsumed: 0, chatConsumed: 0 });
    expect(srvUncached.logs.some((l) => l.includes('mcp cross-origin refused action=start origin_host=example.com'))).toBe(true);
    expect(srvUncached.logs.some((l) => l.includes('mcp cross-origin refused action=ask origin_host=invalid'))).toBe(true);

    // 4. Missing Origin, same-origin, and loopback origins all allow paid start & ask normally.
    for (const hdrs of [
      {},
      { Origin: srvUncached.base },
      { Origin: 'http://localhost:5173' },
      { Origin: 'http://127.0.0.1:6274' },
      { Origin: 'http://[::1]:3000' },
    ]) {
      const okClient = await connectWithHeaders(srvUncached.base, hdrs);
      const okStart = await okClient.callTool({ name: 'replay_review', arguments: { match_id: 9091400302, hero: 'tidehunter' } });
      expect(okStart.isError).toBeFalsy();
      expect(okStart.structuredContent.status).toBe('reviewing');

      const okAsk = await okClient.callTool({
        name: 'replay_ask',
        arguments: { match_id: 9091400302, hero: 'tidehunter', question: 'Check Ravage timings' },
      });
      expect(okAsk.isError).toBeFalsy();
      expect(okAsk.structuredContent.answer).toContain('Check Ravage timings');
    }
    expect(srvUncached.counts().startCalls).toBe(5);
    expect(srvUncached.counts().chatCalls).toBe(5);
  });
});

describe('stdio MCP & CLI dead-end copy and stream read UPSTREAM error mapping (PR-9.2 & PR-9.3)', () => {
  it('points stdio_mcp scoreboard responses to web / hosted MCP instead of unregistered replay_review', async () => {
    const fetchImpl = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        schema: 'dota2.ai/scoreboard@1',
        match: { id: 9091400302, parsed: true, duration: 2400, radiant_win: true, score: [30, 20] },
        data_gaps: [],
        players: [{
          slot: 0,
          radiant: true,
          hero: { id: 29, slug: 'tidehunter', en: 'Tidehunter', zh: '潮汐猎人' },
          role: { pos: 3, kind: 'core' },
          kda: [2, 4, 15],
          net_worth: 18000,
          gpm: 450,
          xpm: 500,
          last_hits: 180,
          denies: 10,
          hero_damage: 19000,
          tower_damage: 1200,
          items: ['blink'],
        }],
        timeline: {},
        spikes: null,
      }),
    });

    const stdioHandlers = createCoachHandlers({ env: {}, fetchImpl, surface: 'stdio_mcp' });
    const roster = await stdioHandlers.match_scoreboard({ match_id: '9091400302' });
    expect(roster.note).toContain('https://dota2.ai/r/9091400302');
    expect(roster.note).toContain('https://dota2.ai/mcp');
    expect(roster.note).not.toMatch(/Use replay_review/);

    const seat = await stdioHandlers.match_scoreboard({ match_id: '9091400302', hero: 'tidehunter' });
    expect(seat.next_tool).toBeUndefined();
    expect(seat.note).toContain('https://dota2.ai/r/9091400302');
    expect(seat.note).toContain('https://dota2.ai/mcp');
  });

  it('gives non-dead-end no_trace guidance and maps raw stream read errors to UPSTREAM in coachApi.ask', async () => {
    const encoder = new TextEncoder();
    const apiNoTrace = createCoachApi({
      env: {},
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        body: (async function* () {
          yield encoder.encode('data: {"error":"no_trace"}\n\n');
        })(),
      }),
    });
    await expect(apiNoTrace.ask('9091400302', 'tidehunter', 'Why?')).rejects.toMatchObject({
      code: 'NOT_FOUND',
      reason: 'no_trace',
      message: expect.stringMatching(/https:\/\/dota2\.ai\/r\/9091400302.*https:\/\/dota2\.ai\/mcp/),
    });

    const apiDrop = createCoachApi({
      env: {},
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        body: (async function* () {
          yield encoder.encode('data: {"delta":"half"}\n\n');
          throw new TypeError('terminated');
        })(),
      }),
    });
    let caught;
    try {
      await apiDrop.ask('9091400302', 'tidehunter', 'Why?');
    } catch (e) {
      caught = e;
    }
    expect(caught).toMatchObject({ code: 'UPSTREAM' });
    expect(coachErrorText(caught)).toContain('(temporary; retry later)');
  });
});
