import { describe, expect, it } from 'vitest';
// @ts-expect-error express has no bundled .d.ts in devDependencies
import express from 'express';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createGrokChannelAuth,
  extractGrokChannelSecret,
  normalizeGrokChannelSecret,
} from '../../lib/agent/grokChannel.js';
import { createAgentRouter } from '../../lib/agent/router.js';
import { replayReview } from '../../lib/agent/replayTool.js';
import { createFileStore, createJsonStore } from '../../lib/agent/stores.js';
import { CHAT_LOG_SURFACES, buildChatLogRecord, summarizeChatLogs } from '../../lib/chatLog.js';
import { createSlidingWindowLimiter } from '../../lib/rateLimiter.js';
import { createLlmRateLimit } from '../../lib/llmRateLimit.js';
import {
  USAGE_CHANNELS,
  createUsageStatsService,
  createUsageTrackingMiddleware,
  detectRequestChannel,
  instrumentMcpReplayApi,
  normalizeClientHeader,
} from '../../lib/usageStats.js';

const TEST_SECRET = 'grok-secret-token-2026-abcdef123456';

function fakeReq(headers: Record<string, string> = {}, extra: Record<string, any> = {}) {
  const lowered = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    headers: lowered,
    path: '/mcp',
    originalUrl: '/mcp',
    get: (name: string) => lowered[name.toLowerCase()],
    ...extra,
  };
}

function makeStubService() {
  const failNext = { review: false, chat: false };
  return {
    failNext,
    availability: async (id: string) => ({
      match_id: Number(id),
      trace: true,
      can_parse: true,
      model_configured: true,
      heroes: [{ hero: 'beastmaster', hero_id: 38, side: 'radiant' }],
    }),
    status: async () => ({ status: 'none' }),
    lastFailure: async () => null,
    prepare: async (_id: string, opts: any = {}) => {
      const refusal = await opts?.admit?.();
      if (refusal) return { status: 'refused', refusal };
      return { status: 'running', stage: 'downloading' };
    },
    start: async (_id: string, _hero: string, _lang: string, opts: any = {}) => {
      const refusal = await opts?.admit?.();
      if (refusal) return { status: 'refused', refusal };
      if (failNext.review) {
        failNext.review = false;
        opts?.onFailure?.();
        return { status: 'failed', reason: 'error' };
      }
      return { status: 'running', steps: [] };
    },
    chat: async () => {
      if (failNext.chat) {
        failNext.chat = false;
        return { status: 'failed' };
      }
      return { status: 'ok', text: 'Use Primal Roar on PA.', tool_calls: [], unverified: [] };
    },
  };
}

async function withServer(app: any, fn: (base: string) => Promise<void>) {
  const srv = await new Promise<import('node:http').Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  try {
    const addr = srv.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
}

describe('Grok Bot dedicated channel authentication (lib/agent/grokChannel.js)', () => {
  it('accepts X-Dota2ai-Channel-Secret and Authorization: Bearer headers while rejecting query params and weak secrets', () => {
    const warnings: string[] = [];
    const weak = createGrokChannelAuth({ secret: 'short-secret', log: (m: string) => warnings.push(m) });
    expect(weak.enabled).toBe(false);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).not.toContain('short-secret');
    expect(normalizeGrokChannelSecret('short-secret')).toBeNull();
    expect(normalizeGrokChannelSecret(TEST_SECRET)).toBe(TEST_SECRET);

    const auth = createGrokChannelAuth({ secret: TEST_SECRET });
    expect(auth.enabled).toBe(true);
    expect(auth.isGrokRequest(fakeReq({ 'X-Dota2ai-Channel-Secret': TEST_SECRET }))).toBe(true);
    expect(auth.isGrokRequest(fakeReq({ Authorization: `Bearer ${TEST_SECRET}` }))).toBe(true);
    expect(auth.isGrokRequest(fakeReq({ Authorization: `bearer ${TEST_SECRET}` }))).toBe(true);

    // Wrong secret, missing header, or query-only secret are rejected.
    expect(auth.isGrokRequest(fakeReq({ 'X-Dota2ai-Channel-Secret': `${TEST_SECRET}x` }))).toBe(false);
    expect(auth.isGrokRequest(fakeReq({}))).toBe(false);
    expect(extractGrokChannelSecret(fakeReq({}, { query: { secret: TEST_SECRET }, originalUrl: `/mcp?secret=${TEST_SECRET}` }))).toBeNull();
    expect(auth.isGrokRequest(fakeReq({}, { query: { secret: TEST_SECRET }, originalUrl: `/mcp?secret=${TEST_SECRET}` }))).toBe(false);

    // Optional opaque user token is returned only when authenticated and well-formed.
    expect(auth.userTokenOf(fakeReq({ 'X-Dota2ai-Channel-Secret': TEST_SECRET, 'X-Dota2ai-Channel-User': 'xai-u-42' }))).toBe('grok:xai-u-42');
    expect(auth.userTokenOf(fakeReq({ 'X-Dota2ai-Channel-User': 'xai-u-42' }))).toBeNull();
    expect(auth.userTokenOf(fakeReq({ 'X-Dota2ai-Channel-Secret': TEST_SECRET, 'X-Dota2ai-Channel-User': 'bad user\nid' }))).toBeNull();
  });
});

describe('Grok Bot dedicated channel quotas on /mcp (lib/agent/router.js)', () => {
  it('uses dedicated channel daily quota instead of per-IP 2/day cap while preserving site-wide caps and refunding failures', async () => {
    const auth = createGrokChannelAuth({ secret: TEST_SECRET });
    const service = makeStubService();
    const router = createAgentRouter({
      service,
      resolveClientIp: () => '198.51.100.10', // shared x.ai egress IP
      reviewCallerDailyMax: 2,
      reviewHourlyMax: 10,
      reviewDailyMax: 10,
      grokChannel: auth,
      grokReviewDailyMax: 3,
      grokChatDailyMax: 2,
    });

    const grokReq = fakeReq({ 'X-Dota2ai-Channel-Secret': TEST_SECRET });
    const plainReq = fakeReq({});
    const grokApi = router.forRequest(grokReq, null);
    const plainApi = router.forRequest(plainReq, null);

    // 1. Authenticated Grok requests exceed the 2/IP/day caller cap up to grokReviewDailyMax (3).
    expect((await grokApi.start('9100904020', 'beastmaster', 'en')).status).toBe(202);
    expect((await grokApi.start('9100904021', 'beastmaster', 'en')).status).toBe(202);

    // Failed Grok review refunds the channel daily slot so it does not waste quota.
    service.failNext.review = true;
    const failed = await grokApi.start('9100904022', 'beastmaster', 'en');
    expect(failed.body?.status).toBe('failed');

    // 3rd successful Grok start succeeds (slot refunded above), 4th hits channel daily cap (503 daily_cap).
    expect((await grokApi.start('9100904023', 'beastmaster', 'en')).status).toBe(202);
    const fourthGrok = await grokApi.start('9100904024', 'beastmaster', 'en');
    expect(fourthGrok.status).toBe(503);
    expect(fourthGrok.body?.code).toBe('daily_cap');
    await expect(replayReview(grokApi, { match_id: 9100904024, hero: 'beastmaster', lang: 'en' }))
      .rejects.toMatchObject({ code: 'RATE_LIMITED' });

    // 2. Normal unauthenticated caller from the SAME IP still has its own 2/IP/day bucket untouched by Grok.
    expect((await plainApi.start('9100904030', 'beastmaster', 'en')).status).toBe(202);
    expect((await plainApi.start('9100904031', 'beastmaster', 'en')).status).toBe(202);
    const thirdPlain = await plainApi.start('9100904032', 'beastmaster', 'en');
    expect(thirdPlain.status).toBe(429);
    expect(thirdPlain.body?.code).toBe('caller_daily_cap');

    // 3. Dedicated Grok chat daily cap (2) refunds on failure and caps cleanly with RATE_LIMITED.
    expect((await grokApi.ask('9100904020', 'beastmaster', 'q1', { lang: 'en' })).answer).toContain('Primal Roar');
    service.failNext.chat = true;
    await expect(grokApi.ask('9100904020', 'beastmaster', 'q-fail', { lang: 'en' })).rejects.toMatchObject({ code: 'UPSTREAM' });
    expect((await grokApi.ask('9100904020', 'beastmaster', 'q2', { lang: 'en' })).answer).toContain('Primal Roar');
    await expect(grokApi.ask('9100904020', 'beastmaster', 'q3', { lang: 'en' })).rejects.toMatchObject({ code: 'RATE_LIMITED' });
  });

  it('still enforces fleet-wide daily, hourly, and LLM concurrency limits on authenticated Grok traffic', async () => {
    const auth = createGrokChannelAuth({ secret: TEST_SECRET });
    const service = makeStubService();
    const router = createAgentRouter({
      service,
      resolveClientIp: () => '198.51.100.10',
      reviewDailyMax: 1, // fleet-wide daily ceiling < grokReviewDailyMax
      grokChannel: auth,
      grokReviewDailyMax: 50,
    });

    const grokApi = router.forRequest(fakeReq({ Authorization: `Bearer ${TEST_SECRET}` }), null);
    expect((await grokApi.start('9100904020', 'beastmaster', 'en')).status).toBe(202);
    const second = await grokApi.start('9100904021', 'beastmaster', 'en');
    expect(second.status).toBe(503);
    expect(second.body?.code).toBe('daily_cap');

    // LLM concurrency guard still applies too.
    const busyRouter = createAgentRouter({
      service,
      resolveClientIp: () => '198.51.100.10',
      llm: { acquire: () => ({ ok: false, reason: 'cost_guard', retryAfterSec: 30 }) },
      grokChannel: auth,
      grokReviewDailyMax: 50,
    });
    const busyGrok = busyRouter.forRequest(fakeReq({ 'X-Dota2ai-Channel-Secret': TEST_SECRET }), null);
    const blocked = await busyGrok.start('9100904020', 'beastmaster', 'en');
    expect(blocked.status).toBe(503);
    expect(blocked.body?.code).toBe('busy');
  });
});

describe('Grok Bot usage attribution in /stats (lib/usageStats.js)', () => {
  it('tracks authenticated /mcp traffic under grok, prevents X-Dota2ai-Client: grok spoofing, and never persists raw user tokens', async () => {
    expect(USAGE_CHANNELS).toContain('grok');
    expect(normalizeClientHeader('grok')).toBeNull();

    const auth = createGrokChannelAuth({ secret: TEST_SECRET });
    expect(detectRequestChannel(fakeReq({ 'X-Dota2ai-Channel-Secret': TEST_SECRET }), { isGrokRequest: auth.isGrokRequest })).toBe('grok');
    expect(detectRequestChannel(fakeReq({}), { isGrokRequest: auth.isGrokRequest })).toBe('remote_mcp');
    // Non-MCP endpoints cannot claim `grok` even with spoofed headers.
    expect(detectRequestChannel({ path: '/api/agent/123/scoreboard', headers: { 'x-dota2ai-client': 'grok', 'x-dota2ai-channel-secret': TEST_SECRET } }, { isGrokRequest: auth.isGrokRequest })).toBe('http_api');

    const dir = mkdtempSync(join(tmpdir(), 'dota2ai-grok-stats-'));
    try {
      const store = createJsonStore(createFileStore(dir));
      const service = createUsageStatsService({ store, storageKind: 'file', salt: 'grok-stats-salt' });

      // 1. Middleware attribution for /mcp replay_ask & match_scoreboard.
      const app = express();
      app.use(express.json());
      app.use(createUsageTrackingMiddleware({
        service,
        resolveClientIp: () => '198.51.100.10',
        isGrokRequest: auth.isGrokRequest,
        grokUserToken: auth.userTokenOf,
      }));
      app.post('/mcp', (_req: any, res: any) => res.json({ jsonrpc: '2.0', result: {} }));

      await withServer(app, async (base) => {
        await fetch(`${base}/mcp`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Dota2ai-Channel-Secret': TEST_SECRET,
            'X-Dota2ai-Channel-User': 'secret-grok-uid-999',
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'replay_ask', arguments: {} } }),
        });
        await fetch(`${base}/mcp`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'match_scoreboard', arguments: {} } }),
        });
      });

      // 2. instrumentMcpReplayApi attribution for Grok vs plain remote_mcp replay_review starts.
      const grokWrapped = instrumentMcpReplayApi(
        {
          prepare: async (..._args: any[]) => ({ status: 202, body: { status: 'running' } }),
          start: async (..._args: any[]) => ({ status: 202, body: { status: 'running' } }),
        },
        {
          service,
          req: fakeReq({ 'X-Dota2ai-Channel-Secret': TEST_SECRET, 'X-Dota2ai-Channel-User': 'secret-grok-uid-888' }),
          resolveClientIp: () => '198.51.100.10',
          isGrokRequest: auth.isGrokRequest,
          grokUserToken: auth.userTokenOf,
        },
      );
      await grokWrapped.prepare('9100904020');
      await grokWrapped.start('9100904020', 'beastmaster', 'en');

      const stats = await service.getStats(7);
      const grokRow = stats.channels.find((c: any) => c.channel === 'grok');
      const remoteRow = stats.channels.find((c: any) => c.channel === 'remote_mcp');
      expect(grokRow.actions).toEqual({ reviews: 1, chats: 1, parses: 1, lookups: 0 });
      expect(grokRow.today_uses).toBe(3);
      expect(grokRow.today_dau).toBe(2); // two distinct X-Dota2ai-Channel-User tokens from same egress IP
      expect(remoteRow.actions).toEqual({ reviews: 0, chats: 0, parses: 0, lookups: 1 });

      // Flush and confirm zero raw user tokens or channel secrets hit disk (ADR-003).
      await service.flush();
      const dayFile = join(dir, `day-${stats.daily.at(-1).day}.json`);
      const persisted = readFileSync(dayFile, 'utf8');
      expect(persisted).not.toContain('secret-grok-uid-999');
      expect(persisted).not.toContain('secret-grok-uid-888');
      expect(persisted).not.toContain(TEST_SECRET);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('preserves mcp_grok_ask in chat logs and isolates Grok LLM admission from the per-IP bucket while keeping the global cost guard', async () => {
    // 1. Chat log surface attribution (`mcp_grok_ask` must not silently coerce to `match_chat`).
    expect(CHAT_LOG_SURFACES).toContain('mcp_grok_ask');
    const rec = buildChatLogRecord({
      surface: 'mcp_grok_ask',
      matchId: '9100904020',
      hero: 'beastmaster',
      lang: 'en',
      question: 'Which death hurt the most?',
      status: 'ok',
      answer: '36:05.',
    });
    expect(rec?.surface).toBe('mcp_grok_ask');
    const summary = summarizeChatLogs([rec]);
    const bySurface = summary.by_surface as Record<string, number>;
    expect(bySurface.mcp_grok_ask).toBe(1);
    expect(bySurface.match_chat ?? 0).toBe(0);

    // 2. Production-equivalent `createLlmRateLimit` + `channelBucket` isolates Grok from the per-IP bucket
    //    (limit=2/IP, globalLimit=5) so >2 Grok chats succeed without consuming the IP's bucket, while global=5 still trips cost_guard.
    const auth = createGrokChannelAuth({ secret: TEST_SECRET });
    const llm = createLlmRateLimit({
      limiter: createSlidingWindowLimiter({ limit: 2, globalLimit: 5, windowMs: 60_000 }),
      resolveClientIp: () => '198.51.100.10',
      channelBucket: (req: any) => {
        const pathname = String(req?.path || req?.originalUrl || '').split('?')[0];
        if ((pathname === '/mcp' || pathname.startsWith('/mcp/')) && auth.isGrokRequest(req)) {
          return { key: 'channel:grok', globalOnly: true };
        }
        return null;
      },
      name: 'review',
      log: () => {},
      warn: () => {},
    });
    const service = makeStubService();
    const router = createAgentRouter({
      service,
      resolveClientIp: () => '198.51.100.10',
      llm,
      grokChannel: auth,
      grokChatDailyMax: 20,
    });

    const grokApi = router.forRequest(fakeReq({ 'X-Dota2ai-Channel-Secret': TEST_SECRET }), null);
    const plainApi = router.forRequest(fakeReq({}), null);

    // 3 Grok calls exceed the 2/IP per-client LLM limit cleanly (3/5 global used).
    for (let i = 0; i < 3; i += 1) {
      expect((await grokApi.ask('9100904020', 'beastmaster', `q-${i}`, { lang: 'en' })).answer).toContain('Primal Roar');
    }
    // Same-IP unauthenticated caller STILL has its full 2/IP allowance untouched (4/5 and 5/5 global used).
    expect((await plainApi.ask('9100904020', 'beastmaster', 'plain-1', { lang: 'en' })).answer).toContain('Primal Roar');
    expect((await plainApi.ask('9100904020', 'beastmaster', 'plain-2', { lang: 'en' })).answer).toContain('Primal Roar');
    // 6th call (Grok) hits the shared global cost guard (5/5 exhausted -> 503 UPSTREAM).
    await expect(grokApi.ask('9100904020', 'beastmaster', 'grok-over-global', { lang: 'en' }))
      .rejects.toMatchObject({ code: 'UPSTREAM' });
  });
});
