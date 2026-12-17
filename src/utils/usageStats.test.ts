import { describe, expect, it } from 'vitest';
// @ts-expect-error express has no bundled .d.ts in devDependencies
import express from 'express';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  USAGE_CHANNELS,
  classifyApiRequest,
  createHll,
  createUsageStatsRouter,
  createUsageStatsService,
  createUsageTrackingMiddleware,
  deserializeHll,
  detectRequestChannel,
  hllAdd,
  hllCount,
  hllMerge,
  instrumentMcpReplayApi,
  serializeHll,
} from '../../lib/usageStats.js';
import { createFileStore, createJsonStore } from '../../lib/agent/stores.js';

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

describe('HyperLogLog sketch primitives (zero-PII distinct counting)', () => {
  it('counts empty, small, and larger cardinalities accurately and round-trips sparse & dense forms', () => {
    const empty = createHll();
    expect(hllCount(empty)).toBe(0);
    expect(serializeHll(empty)).toBeNull();

    const small = createHll();
    for (let i = 0; i < 25; i += 1) hllAdd(small, `user-${i}`, 'salt-a');
    // Duplicates do not inflate cardinality.
    for (let i = 0; i < 25; i += 1) hllAdd(small, `user-${i}`, 'salt-a');
    const smallCount = hllCount(small);
    expect(smallCount).toBeGreaterThanOrEqual(22);
    expect(smallCount).toBeLessThanOrEqual(28);
    const encSmall = serializeHll(small);
    expect(encSmall && 's' in encSmall).toBe(true);
    expect(hllCount(deserializeHll(encSmall))).toBe(smallCount);

    const large = createHll();
    for (let i = 0; i < 600; i += 1) hllAdd(large, `u-${i}`, 'salt-a');
    const largeCount = hllCount(large);
    expect(largeCount).toBeGreaterThanOrEqual(520);
    expect(largeCount).toBeLessThanOrEqual(680);
    const encLarge = serializeHll(large);
    expect(encLarge && 'd' in encLarge).toBe(true);
    expect(hllCount(deserializeHll(encLarge))).toBe(largeCount);
  });

  it('merges overlapping sets across days/instances without double-counting shared users', () => {
    const day1 = createHll();
    const day2 = createHll();
    for (let i = 0; i < 40; i += 1) hllAdd(day1, `u-${i}`, 'salt-b');
    for (let i = 20; i < 60; i += 1) hllAdd(day2, `u-${i}`, 'salt-b');
    const merged = createHll();
    hllMerge(merged, day1);
    hllMerge(merged, day2);
    // True union size is 60 (0..59).
    const est = hllCount(merged);
    expect(est).toBeGreaterThanOrEqual(52);
    expect(est).toBeLessThanOrEqual(68);
  });
});

describe('channel attribution & API request classification', () => {
  it('classifies all 7 channels accurately without reading or storing BYOK secret text', () => {
    expect(detectRequestChannel({ path: '/mcp', headers: {} })).toBe('remote_mcp');
    expect(detectRequestChannel({ path: '/api/agent/123/review/byok', headers: {} })).toBe('byok');
    expect(detectRequestChannel({ path: '/api/agent/123/chat', headers: { 'x-deepseek-api-key': 'sk-test-never-logged' } })).toBe('byok');
    expect(detectRequestChannel({ path: '/api/agent/123/scoreboard', headers: { 'x-dota2ai-client': 'dsh' } })).toBe('dsh');
    expect(detectRequestChannel({ path: '/api/agent/123/scoreboard', headers: { 'x-dota2ai-client': 'cli' } })).toBe('cli');
    expect(detectRequestChannel({ path: '/api/agent/123/scoreboard', headers: { 'x-dota2ai-client': 'local_mcp' } })).toBe('local_mcp');
    expect(detectRequestChannel({ path: '/api/agent/123/scoreboard', headers: { 'x-dota2ai-client': 'stdio_mcp' } })).toBe('local_mcp');
    expect(detectRequestChannel({ path: '/api/agent/123/scoreboard', headers: { 'sec-fetch-site': 'same-origin' } })).toBe('web');
    expect(detectRequestChannel({ path: '/api/agent/123/scoreboard', headers: { host: 'dota2.ai', origin: 'https://dota2.ai' } })).toBe('web');
    expect(detectRequestChannel({ path: '/api/agent/123/scoreboard', headers: { host: 'dota2.ai' } })).toBe('http_api');
  });

  it('counts meaningful API/MCP actions while ignoring polling and MCP discovery probes', () => {
    expect(classifyApiRequest('POST', '/api/agent/9091400302/review')).toBe('reviews');
    expect(classifyApiRequest('POST', '/api/agent/9091400302/review/byok')).toBe('reviews');
    expect(classifyApiRequest('POST', '/api/agent/9091400302/chat')).toBe('chats');
    expect(classifyApiRequest('POST', '/api/agent/players/12345/coach')).toBe('chats');
    expect(classifyApiRequest('POST', '/api/patch/chat')).toBe('chats');
    expect(classifyApiRequest('POST', '/api/agent/9091400302/prepare')).toBe('parses');
    expect(classifyApiRequest('GET', '/api/agent/9091400302/scoreboard')).toBe('lookups');
    expect(classifyApiRequest('GET', '/api/agent/9091400302/trace')).toBe('lookups');
    expect(classifyApiRequest('GET', '/api/agent/wiki')).toBe('lookups');
    expect(classifyApiRequest('POST', '/mcp', { method: 'tools/call', params: { name: 'replay_review' } })).toBeNull();
    expect(classifyApiRequest('POST', '/mcp', { method: 'tools/call', params: { name: 'replay_ask' } })).toBe('chats');
    expect(classifyApiRequest('POST', '/mcp', { method: 'tools/call', params: { name: 'match_scoreboard' } })).toBe('lookups');
    // Ignored polling / discovery calls:
    expect(classifyApiRequest('GET', '/api/agent/9091400302')).toBeNull();
    expect(classifyApiRequest('GET', '/api/agent/9091400302/review')).toBeNull();
    expect(classifyApiRequest('GET', '/api/agent/9091400302/evidence')).toBeNull();
    expect(classifyApiRequest('POST', '/mcp', { method: 'initialize' })).toBeNull();
    expect(classifyApiRequest('POST', '/mcp', { method: 'tools/list' })).toBeNull();
  });
});

describe('usageStatsService persistence, multi-instance CAS merge & privacy', () => {
  it('merges deltas across two instances backed by the same file store and persists zero raw IPs or anonIds', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dota2ai-stats-'));
    try {
      const storeA = createJsonStore(createFileStore(dir));
      const storeB = createJsonStore(createFileStore(dir));
      const day1 = Date.parse('2026-12-09T10:00:00Z');
      const day2 = Date.parse('2026-12-10T10:00:00Z');
      let clock = day1;

      const svcA = createUsageStatsService({ store: storeA, storageKind: 'file', salt: 'test-salt', now: () => clock, cacheTtlMs: 0 });
      const svcB = createUsageStatsService({ store: storeB, storageKind: 'file', salt: 'test-salt', now: () => clock, cacheTtlMs: 0 });

      const userWeb = 'anon:anon_11111111-1111-4111-8111-111111111111';
      const userDsh = 'anon:anon_22222222-2222-4222-8222-222222222222';
      const userCli = 'caller:203.0.113.42';

      // Day 1 traffic across both instances.
      svcA.recordAnalyticsEvent({ event: 'page_view', props: { page: 'home' }, anonId: 'anon_11111111-1111-4111-8111-111111111111' });
      svcA.recordAnalyticsEvent({ event: 'arrived', props: { src: 'nga', page: 'home' }, anonId: 'anon_11111111-1111-4111-8111-111111111111' });
      svcA.recordUsage({ channel: 'web', action: 'reviews', userToken: userWeb });
      svcB.recordAnalyticsEvent({ event: 'dsh_activity', props: { action: 'review', lang: 'zh' }, anonId: 'anon_22222222-2222-4222-8222-222222222222' });
      svcB.recordUsage({ channel: 'cli', action: 'lookups', userToken: userCli });
      // Internal traffic must be excluded completely.
      svcA.recordAnalyticsEvent({ event: 'page_view', props: { page: 'stats' }, anonId: 'anon_99999999-9999-4999-8999-999999999999', internal: true });
      svcA.recordUsage({ channel: 'http_api', action: 'lookups', userToken: 'caller:198.51.100.9', internal: true });

      await Promise.all([svcA.flush(), svcB.flush()]);

      // Day 2: same web user returns and uses BYOK; new MCP user arrives.
      clock = day2;
      svcA.recordAnalyticsEvent({ event: 'page_view', props: { page: 'match' }, anonId: 'anon_11111111-1111-4111-8111-111111111111' });
      svcA.recordUsage({ channel: 'byok', action: 'reviews', userToken: userWeb });
      svcB.recordUsage({ channel: 'remote_mcp', action: 'chats', userToken: 'caller:198.51.100.77' });
      await Promise.all([svcA.flush(), svcB.flush()]);

      const stats = await svcA.getStats(7);
      expect(stats.storage).toBe('file');
      expect(stats.tracking_since).toBe('2026-12-09');
      expect(stats.summary.today_dau).toBe(2); // returning web/byok user + remote_mcp user
      expect(stats.summary.today_visits).toBe(1);
      expect(stats.summary.today_uses).toBe(2);
      expect(stats.summary.window_unique_users).toBe(4); // web, dsh, cli, remote_mcp (web+byok deduplicated!)
      expect(stats.summary.window_visits).toBe(2);
      expect(stats.summary.window_uses).toBe(5);
      expect(stats.summary.window_reviews).toBe(3);
      expect(stats.summary.window_chats).toBe(1);
      expect(stats.pages.home).toBe(1);
      expect(stats.pages.match).toBe(1);
      expect(stats.pages.stats).toBe(0); // internal excluded
      expect(stats.sources.nga).toBe(1);

      const byCh = Object.fromEntries(stats.channels.map((c: any) => [c.channel, c]));
      expect(Object.keys(byCh).sort()).toEqual([...USAGE_CHANNELS].sort());
      expect(byCh.web.window_uses).toBe(1);
      expect(byCh.byok.window_uses).toBe(1);
      expect(byCh.dsh.window_uses).toBe(1);
      expect(byCh.cli.window_uses).toBe(1);
      expect(byCh.remote_mcp.window_uses).toBe(1);
      expect(byCh.http_api.window_uses).toBe(0); // internal excluded

      // Privacy audit: verify stored JSON contains ZERO raw IPs or anonIds.
      const diskDay1 = readFileSync(join(dir, 'day-2026-12-09.json'), 'utf8');
      const diskDay2 = readFileSync(join(dir, 'day-2026-12-10.json'), 'utf8');
      for (const forbidden of ['203.0.113.42', '198.51.100.77', '11111111-1111', '22222222-2222']) {
        expect(diskDay1).not.toContain(forbidden);
        expect(diskDay2).not.toContain(forbidden);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('funnel by distinct browsers (#753)', () => {
  const A = 'anon_aaaaaaaa-1111-4111-8111-111111111111';
  const B = 'anon_bbbbbbbb-2222-4222-8222-222222222222';
  const C = 'anon_cccccccc-3333-4333-8333-333333333333';
  const memory = (at: () => number) => createUsageStatsService({ store: null, storageKind: 'memory', salt: 'funnel-salt', now: at, cacheTtlMs: 0 });

  it('counts a browser once per step however often it asks, beside how often the step happened', async () => {
    const t = Date.parse('2026-12-20T10:00:00Z');
    const svc = memory(() => t);
    for (const anonId of [A, B, C]) svc.recordAnalyticsEvent({ event: 'match_opened', props: { matchId: '9100904020' }, anonId });
    // One browser asks three times and is turned away twice; another asks once and gets its review.
    for (let i = 0; i < 3; i += 1) svc.recordAnalyticsEvent({ event: 'review_requested', props: { matchId: '9100904020' }, anonId: A });
    for (let i = 0; i < 2; i += 1) svc.recordAnalyticsEvent({ event: 'review_refused', props: { matchId: '9100904020', reason: 'caller_daily_cap', waits: false }, anonId: A });
    svc.recordAnalyticsEvent({ event: 'review_requested', props: { matchId: '9100904020' }, anonId: B });
    svc.recordAnalyticsEvent({ event: 'review_ready', props: { matchId: '9100904020' }, anonId: B });
    await svc.flush();

    const stats = await svc.getStats(7);
    expect(stats.funnel).toMatchObject({ match_opened: 3, review_requested: 4, review_refused: 2, review_ready: 1, chat_asked: 0, report_shared: 0, return_visit: 0 });
    expect(stats.funnel_users).toEqual({
      since: '2026-12-20',
      days_known: 1,
      days_unknown: 0,
      counts: { match_opened: 3, review_requested: 2, review_refused: 1, review_ready: 1, chat_asked: 0, report_shared: 0, return_visit: 0 },
    });
  });

  it('counts the same browser once across days, and a return only on a later day than its first', async () => {
    let clock = Date.parse('2026-12-20T10:00:00Z');
    const svc = memory(() => clock);
    svc.recordAnalyticsEvent({ event: 'match_opened', props: { matchId: '9100904020' }, anonId: A });
    // A second session on the first day sends return_visit with 0 days: not coming back.
    svc.recordAnalyticsEvent({ event: 'return_visit', props: { days_since_first: 0 }, anonId: A });
    await svc.flush();
    clock += 86_400_000;
    svc.recordAnalyticsEvent({ event: 'return_visit', props: { days_since_first: 1 }, anonId: A });
    svc.recordAnalyticsEvent({ event: 'match_opened', props: { matchId: '9100904021' }, anonId: A });
    svc.recordAnalyticsEvent({ event: 'match_opened', props: { matchId: '9100904021' }, anonId: B });
    await svc.flush();

    const stats = await svc.getStats(7);
    expect(stats.funnel.match_opened).toBe(3);
    expect(stats.funnel.return_visit).toBe(1);
    expect(stats.funnel_users).toMatchObject({ since: '2026-12-20', days_known: 2, days_unknown: 0 });
    expect(stats.funnel_users.counts.match_opened).toBe(2);
    expect(stats.funnel_users.counts.return_visit).toBe(1);
    // The first-day session still counts toward the day's users, as any event does.
    expect(stats.daily.find((d: any) => d.day === '2026-12-20').dau).toBe(1);
  });

  it('counts a visit to the event page under its own page, and an unknown page under other', async () => {
    const t = Date.parse('2026-12-20T10:00:00Z');
    const svc = memory(() => t);
    svc.recordAnalyticsEvent({ event: 'page_view', props: { page: 'pve' }, anonId: A });
    svc.recordAnalyticsEvent({ event: 'page_view', props: { page: 'pve' }, anonId: B });
    svc.recordAnalyticsEvent({ event: 'page_view', props: { page: 'somewhere_new' }, anonId: B });
    await svc.flush();
    const stats = await svc.getStats(7);
    expect(stats.pages.pve).toBe(2);
    expect(stats.pages.other).toBe(1);
  });

  it('the steps and the page first counted with the sketches are unknown on a day recorded before them, not zero', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dota2ai-stats-funnel-since-'));
    try {
      let clock = Date.parse('2026-12-20T10:00:00Z');
      const fresh = () => createUsageStatsService({ store: createJsonStore(createFileStore(dir)), storageKind: 'file', salt: 'funnel-salt', now: () => clock, cacheTtlMs: 0 });
      const svc = fresh();
      svc.recordAnalyticsEvent({ event: 'match_opened', props: { matchId: '9100904020' }, anonId: A });
      svc.recordAnalyticsEvent({ event: 'page_view', props: { page: 'match' }, anonId: A });
      await svc.flush();

      // The stored day as the revision before #753 wrote it: no sketches, and neither the two steps nor the page.
      const file = join(dir, 'day-2026-12-20.json');
      const doc = JSON.parse(readFileSync(file, 'utf8'));
      delete doc.funnel_users; delete doc.funnel.review_refused; delete doc.funnel.return_visit; delete doc.pages.pve;
      writeFileSync(file, JSON.stringify(doc));

      const old = await fresh().getStats(7);
      expect(old.funnel).toMatchObject({ match_opened: 1, review_requested: 0, review_ready: 0, review_refused: null, return_visit: null });
      expect(old.pages.pve).toBeNull();
      expect(old.pages.match).toBe(1);

      // The new revision takes over in the middle of that day: what it counts from then on is part of a day,
      // and a part is not the day's count.
      const sameDay = fresh();
      sameDay.recordAnalyticsEvent({ event: 'review_refused', props: { matchId: '9100904020' }, anonId: B });
      sameDay.recordAnalyticsEvent({ event: 'return_visit', props: { days_since_first: 3 }, anonId: B });
      sameDay.recordAnalyticsEvent({ event: 'page_view', props: { page: 'pve' }, anonId: B });
      sameDay.recordAnalyticsEvent({ event: 'match_opened', props: { matchId: '9100904020' }, anonId: B });
      await sameDay.flush();
      const still = await fresh().getStats(7);
      expect(still.funnel).toMatchObject({ match_opened: 2, review_refused: null, return_visit: null });
      expect(still.pages.pve).toBeNull();

      // From the first day recorded whole they are counted, over the days funnel_users covers; the earlier day stays out.
      clock += 86_400_000;
      const nextDay = fresh();
      nextDay.recordAnalyticsEvent({ event: 'review_refused', props: { matchId: '9100904021' }, anonId: C });
      nextDay.recordAnalyticsEvent({ event: 'page_view', props: { page: 'pve' }, anonId: C });
      nextDay.recordAnalyticsEvent({ event: 'page_view', props: { page: 'pve' }, anonId: C });
      await nextDay.flush();
      const after = await fresh().getStats(7);
      expect(after.funnel_users).toMatchObject({ since: '2026-12-21', days_known: 1, days_unknown: 1 });
      expect(after.funnel).toMatchObject({ match_opened: 2, review_refused: 1, return_visit: 0 });
      expect(after.pages.pve).toBe(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('with nothing recorded yet they are unknown too, and a quiet day that was recorded whole says zero', async () => {
    let clock = Date.parse('2026-12-20T10:00:00Z');
    const svc = createUsageStatsService({ store: null, storageKind: 'memory', salt: 'funnel-salt', now: () => clock, cacheTtlMs: 0 });
    const empty = await svc.getStats(7);
    expect(empty.funnel).toMatchObject({ match_opened: 0, review_refused: null, return_visit: null });
    expect(empty.pages.pve).toBeNull();
    svc.recordAnalyticsEvent({ event: 'match_opened', props: { matchId: '9100904020' }, anonId: A });
    const one = await svc.getStats(7);
    expect(one.funnel).toMatchObject({ match_opened: 1, review_refused: 0, return_visit: 0 });
    expect(one.pages.pve).toBe(0);
  });

  it('a day recorded before the sketches were kept is unknown, not zero browsers', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dota2ai-stats-funnel-'));
    try {
      const store = createJsonStore(createFileStore(dir));
      let clock = Date.parse('2026-12-20T10:00:00Z');
      const svc = createUsageStatsService({ store, storageKind: 'file', salt: 'funnel-salt', now: () => clock, cacheTtlMs: 0 });
      svc.recordAnalyticsEvent({ event: 'match_opened', props: { matchId: '9100904020' }, anonId: A });
      svc.recordAnalyticsEvent({ event: 'review_requested', props: { matchId: '9100904020' }, anonId: A });
      await svc.flush();

      // Blank the source: the stored day as a revision before this one wrote it.
      const file = join(dir, 'day-2026-12-20.json');
      const doc = JSON.parse(readFileSync(file, 'utf8'));
      expect(Object.keys(doc.funnel_users).sort()).toEqual(['chat_asked', 'match_opened', 'report_shared', 'return_visit', 'review_ready', 'review_refused', 'review_requested']);
      delete doc.funnel_users;
      writeFileSync(file, JSON.stringify(doc));

      const fresh = () => createUsageStatsService({ store: createJsonStore(createFileStore(dir)), storageKind: 'file', salt: 'funnel-salt', now: () => clock, cacheTtlMs: 0 });
      const before = await fresh().getStats(7);
      expect(before.funnel.match_opened).toBe(1);
      expect(before.funnel.review_requested).toBe(1);
      expect(before.funnel_users).toBeNull();

      // More events on that same day do not make it known: sketches for part of a day would read low.
      const sameDay = fresh();
      sameDay.recordAnalyticsEvent({ event: 'match_opened', props: { matchId: '9100904020' }, anonId: B });
      await sameDay.flush();
      const still = await fresh().getStats(7);
      expect(still.funnel.match_opened).toBe(2);
      expect(still.funnel_users).toBeNull();
      expect('funnel_users' in JSON.parse(readFileSync(file, 'utf8'))).toBe(false);

      // The next day is recorded whole: counted from then, with the earlier day named as left out.
      clock += 86_400_000;
      const nextDay = fresh();
      nextDay.recordAnalyticsEvent({ event: 'match_opened', props: { matchId: '9100904021' }, anonId: C });
      await nextDay.flush();
      const after = await fresh().getStats(7);
      expect(after.funnel.match_opened).toBe(3);
      expect(after.funnel_users).toEqual({
        since: '2026-12-21',
        days_known: 1,
        days_unknown: 1,
        counts: { match_opened: 1, review_requested: 0, review_refused: 0, review_ready: 0, chat_asked: 0, report_shared: 0, return_visit: 0 },
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses a stored day whose step sketch is not a sketch', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dota2ai-stats-funnel-bad-'));
    try {
      const t = Date.parse('2026-12-20T10:00:00Z');
      const svc = createUsageStatsService({ store: createJsonStore(createFileStore(dir)), storageKind: 'file', salt: 'funnel-salt', now: () => t, cacheTtlMs: 0 });
      svc.recordAnalyticsEvent({ event: 'match_opened', props: { matchId: '9100904020' }, anonId: A });
      await svc.flush();
      const file = join(dir, 'day-2026-12-20.json');
      const doc = JSON.parse(readFileSync(file, 'utf8'));
      doc.funnel_users.match_opened = { s: [[5000, 1]] };
      writeFileSync(file, JSON.stringify(doc));
      const reader = createUsageStatsService({ store: createJsonStore(createFileStore(dir)), storageKind: 'file', salt: 'funnel-salt', now: () => t, cacheTtlMs: 0 });
      await expect(reader.getStats(7)).rejects.toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Express middleware & GET /api/stats router', () => {
  it('returns a non-cacheable 503 for a failed day read and recovers on the next request', async () => {
    let offline = true;
    const service = createUsageStatsService({ store: {
      async get() {
        if (offline) throw new Error('read failure');
        return null;
      },
      async put() {},
    } });
    const app = express();
    app.use(createUsageStatsRouter({ service, resolveClientIp: () => '127.0.0.1' }));
    await withServer(app, async (base) => {
      const url = base + '/api/stats?days=7';
      const failed = await fetch(url);
      expect(failed.status).toBe(503);
      expect(failed.headers.get('cache-control')).toBe('no-store');
      expect(await failed.json()).not.toHaveProperty('summary');
      offline = false;
      expect((await fetch(url)).status).toBe(200);
    });
  });

  it('tracks live HTTP/MCP/BYOK requests, ignores failed/internal calls, and serves GET /api/stats', async () => {
    const svc = createUsageStatsService({ store: null, storageKind: 'memory', salt: 'http-salt', cacheTtlMs: 0 });
    const app = express();
    app.use(express.json());
    const resolveClientIp = (req: any) => String(req.headers['x-test-ip'] ?? '127.0.0.1');
    app.use(createUsageTrackingMiddleware({ service: svc, resolveClientIp }));
    app.use(createUsageStatsRouter({ service: svc, resolveClientIp }));

    app.get('/api/agent/:id/scoreboard', (_req: any, res: any) => res.status(200).json({ ok: true }));
    app.post('/api/agent/:id/review/byok', (req: any, res: any) => {
      if (!req.headers['x-deepseek-api-key']) return res.status(400).json({ code: 'byok_invalid_key' });
      return res.status(200).json({ ok: true });
    });
    app.post('/mcp', (_req: any, res: any) => res.status(200).json({ jsonrpc: '2.0', result: {} }));

    await withServer(app, async (base) => {
      // CLI request -> cli lookups
      await fetch(`${base}/api/agent/9091400302/scoreboard`, { headers: { 'X-Dota2ai-Client': 'cli', 'x-test-ip': '203.0.113.10' } });
      // Failed BYOK request (400) -> NOT counted
      await fetch(`${base}/api/agent/9091400302/review/byok`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      // Valid BYOK request -> counted on byok
      await fetch(`${base}/api/agent/9091400302/review/byok`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-DeepSeek-Api-Key': 'sk-valid-test',
          'X-Dota2ai-Anon': 'anon_33333333-3333-4333-8333-333333333333',
        },
        body: '{}',
      });
      // Remote MCP tool call (`replay_ask`) -> counted on remote_mcp chats; `replay_review` polls ignored by middleware
      await fetch(`${base}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-test-ip': '203.0.113.20' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'replay_ask', arguments: {} } }),
      });
      await fetch(`${base}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-test-ip': '203.0.113.20' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'replay_review', arguments: {} } }),
      });
      // Internal call -> excluded
      await fetch(`${base}/api/agent/9091400302/scoreboard`, {
        headers: { 'X-Dota2ai-Client': 'cli', 'X-Dota2ai-Internal': '1', 'x-test-ip': '203.0.113.99' },
      });

      const bad = await fetch(`${base}/api/stats?days=15`);
      expect(bad.status).toBe(400);
      const badMethod = await fetch(`${base}/api/stats`, { method: 'POST' });
      expect(badMethod.status).toBe(405);

      const res = await fetch(`${base}/api/stats?days=7`);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.summary.today_uses).toBe(3);
      expect(body.summary.today_dau).toBe(3);
      const byCh = Object.fromEntries(body.channels.map((c: any) => [c.channel, c]));
      expect(byCh.cli.today_uses).toBe(1);
      expect(byCh.byok.today_uses).toBe(1);
      expect(byCh.byok.actions.reviews).toBe(1);
      expect(byCh.remote_mcp.today_uses).toBe(1);
      expect(byCh.remote_mcp.actions.chats).toBe(1);
      expect(byCh.remote_mcp.actions.reviews).toBe(0);
    });
  });

  it('instrumentMcpReplayApi counts actual MCP parse/review starts only, not progress polls or refused calls', async () => {
    const svc = createUsageStatsService({ store: null, storageKind: 'memory', salt: 'mcp-salt', cacheTtlMs: 0 });
    const req = { headers: { 'x-test-ip': '203.0.113.55' } };
    const resolveClientIp = (r: any) => String(r.headers['x-test-ip']);
    const rawApi = {
      async prepare(_id: string) { return { status: 202, body: { status: 'running' } }; },
      async start(_id: string, hero: string, _lang: string) {
        if (hero === 'rate_limited') return { status: 429, body: { code: 'rate_limited' } };
        return { status: 202, body: { status: 'running' } };
      },
      async status() { return { status: 'running' }; },
    };
    const api = instrumentMcpReplayApi(rawApi, { service: svc, req, resolveClientIp });
    await api.prepare('9091400302');
    await api.start('9091400302', 'beastmaster', 'en');
    await api.start('9091400302', 'rate_limited', 'en');
    // Progress polls call `status()`, never `start()` or `prepare()`.
    await api.status();
    await api.status();

    const stats = await svc.getStats(7);
    const mcp = stats.channels.find((c: any) => c.channel === 'remote_mcp');
    expect(mcp.actions.parses).toBe(1);
    expect(mcp.actions.reviews).toBe(1);
    expect(mcp.today_uses).toBe(2);
    expect(mcp.today_dau).toBe(1);
  });

  it('preserves >14 days in memory-only mode, honors header-based internal exclusion, and drains mid-flush deltas', async () => {
    // 1. Memory-only mode retains full 30/90d window without evicting after 14 days
    const baseMs = Date.parse('2026-12-01T12:00:00Z');
    let clock = baseMs;
    const memSvc = createUsageStatsService({ store: null, storageKind: 'memory', salt: 'mem-salt', now: () => clock, cacheTtlMs: 0 });
    for (let i = 0; i < 20; i += 1) {
      clock = baseMs + i * 86_400_000;
      memSvc.recordUsage({ channel: 'web', action: 'lookups', userToken: `anon:anon_${String(i).padStart(8, '0')}-1111-4111-8111-111111111111` });
    }
    // Header-only internal event (body lacks internal: true) must be excluded.
    memSvc.recordAnalyticsEvent(
      { event: 'page_view', props: { page: 'stats' }, anonId: 'anon_99999999-9999-4999-8999-999999999999' },
      { internal: true },
    );
    const stats30 = await memSvc.getStats(30);
    expect(stats30.summary.window_uses).toBe(20);
    expect(stats30.pages.stats).toBe(0);

    // 2. Deltas recorded mid-flush are drained on the same/following flush pass
    let releaseFirstPut: () => void = () => {};
    const backing = new Map<string, any>();
    let putCalls = 0;
    const slowStore = {
      async get(k: string) { return backing.get(k) ?? null; },
      async put(k: string, v: any) {
        putCalls += 1;
        if (putCalls === 1) {
          await new Promise<void>((r) => { releaseFirstPut = r; });
        }
        backing.set(k, structuredClone(v));
      },
    };
    const svc = createUsageStatsService({ store: slowStore, storageKind: 'file', salt: 'flush-salt', now: () => baseMs, cacheTtlMs: 0 });
    svc.recordUsage({ channel: 'cli', action: 'lookups', userToken: 'caller:1.1.1.1' });
    const firstFlush = svc.flush();
    // Wait a tick until the first put is in-flight, then record another delta
    await new Promise((r) => setTimeout(r, 10));
    svc.recordUsage({ channel: 'cli', action: 'lookups', userToken: 'caller:2.2.2.2' });
    releaseFirstPut();
    await firstFlush;
    const saved = backing.get('day-2026-12-01.json');
    expect(saved.uses).toBe(2);
  });
});
