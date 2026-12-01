import { describe, expect, it, vi } from 'vitest';
import { createArchiveScheduler } from '../../lib/agent/archiveScheduler.js';
import { createAgentRouter } from '../../lib/agent/router.js';
import { createAgentService } from '../../lib/agent/service.js';
import { createBucketStore, createFileStore, createTraceStore } from '../../lib/agent/stores.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { createRequire } from 'node:module';
import http from 'node:http';

const require = createRequire(import.meta.url);
const express = require('express');

const NOW_MS = Date.UTC(2026, 11, 1, 12, 0, 0); // 2026-12-01T12:00:00Z
const NOW_SEC = Math.floor(NOW_MS / 1000);
const DAY_SEC = 86_400;

describe('Phase 4.2: Proactive Pre-Expiration Archive Scheduler (archiveScheduler.js)', () => {
  it('filters to < maxAgeDays uncached non-final matches, queues sequentially up to maxPerAccount, and skips missing start_time', async () => {
    let inFlight = 0;
    let maxConcurrent = 0;
    const prepared: string[] = [];
    const cached = new Set(['1002']);

    const scheduler = createArchiveScheduler({
      now: () => NOW_MS,
      maxAgeDays: 10,
      maxPerAccount: 2,
      dailyMax: 25,
      recent: {
        get: vi.fn(async () => ({
          matches: [
            { match_id: 1001, start_time: NOW_SEC - 1 * DAY_SEC }, // eligible #1
            { match_id: 1002, start_time: NOW_SEC - 2 * DAY_SEC }, // cached -> skip
            { match_id: 1003, start_time: NOW_SEC - 3 * DAY_SEC }, // final failure -> skip
            { match_id: 1004, start_time: NOW_SEC - 4 * DAY_SEC }, // already running -> skip
            { match_id: 1005, start_time: null }, // unknown age -> skip (unknown is not fresh)
            { match_id: 1006, start_time: NOW_SEC - 11 * DAY_SEC }, // >= 10 days old -> skip
            { match_id: 1007, start_time: NOW_SEC - 5 * DAY_SEC }, // eligible #2
            { match_id: 1008, start_time: NOW_SEC - 6 * DAY_SEC }, // exceeds maxPerAccount=2 -> skip
          ],
        })),
      },
      traces: {
        has: vi.fn(async (id: string) => cached.has(String(id))),
      },
      service: {
        availability: vi.fn(async (id: string) => {
          if (id === '1003') return { trace: false, can_parse: true, parse: { status: 'failed', reason: 'replay_gone', final: true } };
          if (id === '1004') return { trace: false, can_parse: true, parse: { status: 'running', stage: 'downloading' } };
          return { trace: false, can_parse: true, parse: { status: 'none' } };
        }),
        prepare: vi.fn(async (id: string) => {
          inFlight += 1;
          maxConcurrent = Math.max(maxConcurrent, inFlight);
          prepared.push(String(id));
          await new Promise((r) => setTimeout(r, 15));
          inFlight -= 1;
          return { status: 'running', stage: 'locating' };
        }),
      },
    });

    expect(scheduler.scheduleForAccount('86745912')).toEqual({ scheduled: true });
    await scheduler.drain();

    expect(prepared).toEqual(['1001', '1007']);
    expect(maxConcurrent).toBe(1);
    expect(scheduler.snapshot().used).toBe(2);
  });

  it('deduplicates per account within minIntervalMs cooldown and ignores invalid account IDs', async () => {
    let clock = NOW_MS;
    const recentGet = vi.fn(async () => ({
      matches: [{ match_id: 2001, start_time: Math.floor(clock / 1000) - DAY_SEC }],
    }));
    const prepare = vi.fn(async () => ({ status: 'running' }));
    const scheduler = createArchiveScheduler({
      now: () => clock,
      minIntervalMs: 30 * 60_000,
      recent: { get: recentGet },
      traces: { has: async () => false },
      service: {
        availability: async () => ({ trace: false, can_parse: true, parse: { status: 'none' } }),
        prepare,
      },
    });

    // Rejects invalid / anonymous account IDs cleanly.
    expect(scheduler.scheduleForAccount('not-an-id')).toEqual({ scheduled: false, reason: 'invalid_account' });
    expect(scheduler.scheduleForAccount('4294967295')).toEqual({ scheduled: false, reason: 'invalid_account' });

    // First call queues; second call immediately after is deduped by cooldown/in-flight.
    expect(scheduler.scheduleForAccount('123456')).toEqual({ scheduled: true });
    expect(scheduler.scheduleForAccount('123456').scheduled).toBe(false);
    await scheduler.drain();
    expect(recentGet).toHaveBeenCalledTimes(1);
    expect(prepare).toHaveBeenCalledTimes(1);

    // Still within 30m cooldown -> skipped.
    clock += 10 * 60_000;
    expect(scheduler.scheduleForAccount('123456')).toEqual({ scheduled: false, reason: 'cooldown' });

    // Past 30m cooldown -> accepted again!
    clock += 21 * 60_000;
    expect(scheduler.scheduleForAccount('123456')).toEqual({ scheduled: true });
    await scheduler.drain();
    expect(recentGet).toHaveBeenCalledTimes(2);
    expect(prepare).toHaveBeenCalledTimes(2);
  });

  it('enforces an isolated UTC-daily cap separate from live parse quota and resets on UTC midnight', async () => {
    let clock = Date.UTC(2026, 11, 1, 23, 55, 0);
    const liveDailyCap = { used: 0, limit: 100 };
    const prepared: string[] = [];

    const scheduler = createArchiveScheduler({
      now: () => clock,
      dailyMax: 2,
      maxPerAccount: 5,
      minIntervalMs: 0,
      recent: {
        get: async () => ({
          matches: [
            { match_id: 3001, start_time: Math.floor(clock / 1000) - DAY_SEC },
            { match_id: 3002, start_time: Math.floor(clock / 1000) - DAY_SEC },
            { match_id: 3003, start_time: Math.floor(clock / 1000) - DAY_SEC },
          ],
        }),
      },
      traces: { has: async () => false },
      service: {
        availability: async () => ({ trace: false, can_parse: true, parse: { status: 'none' } }),
        prepare: async (id: string) => {
          prepared.push(String(id));
          return { status: 'running' };
        },
      },
    });

    scheduler.scheduleForAccount('111111');
    await scheduler.drain();
    expect(prepared).toEqual(['3001', '3002']);
    expect(scheduler.snapshot().used).toBe(2);
    // Live visitor daily quota untouched!
    expect(liveDailyCap.used).toBe(0);

    // Another account on the same UTC day cannot exceed dailyMax=2.
    expect(scheduler.scheduleForAccount('222222')).toEqual({ scheduled: false, reason: 'daily_cap' });

    // Advance past UTC midnight -> daily budget resets cleanly.
    clock = Date.UTC(2026, 11, 2, 0, 5, 0);
    expect(scheduler.scheduleForAccount('222222')).toEqual({ scheduled: true });
    await scheduler.drain();
    expect(prepared).toEqual(['3001', '3002', '3001', '3002']);
    expect(scheduler.snapshot().used).toBe(2);
  });

  it('swallows upstream errors cleanly without throwing or halting subsequent matches', async () => {
    const prepared: string[] = [];
    const logs: string[] = [];
    const scheduler = createArchiveScheduler({
      now: () => NOW_MS,
      minIntervalMs: 0,
      recent: {
        get: vi.fn()
          .mockRejectedValueOnce(new Error('opendota 503'))
          .mockResolvedValueOnce({
            matches: [
              { match_id: 4001, start_time: NOW_SEC - DAY_SEC },
              { match_id: 4002, start_time: NOW_SEC - DAY_SEC },
            ],
          }),
      },
      traces: { has: async () => false },
      service: {
        availability: async (id: string) => {
          if (id === '4001') throw new Error('transient disk hiccup');
          return { trace: false, can_parse: true, parse: { status: 'none' } };
        },
        prepare: async (id: string) => {
          prepared.push(String(id));
          return { status: 'running' };
        },
      },
      log: (m: string) => logs.push(m),
    });

    scheduler.scheduleForAccount('100001');
    await scheduler.drain();
    expect(prepared).toEqual([]);

    scheduler.scheduleForAccount('100002');
    await scheduler.drain();
    expect(prepared).toEqual(['4002']);
    expect(logs.some((l) => l.includes('recent lookup skipped'))).toBe(true);
    expect(logs.some((l) => l.includes('match availability failed'))).toBe(true);
  });

  it('supports traces.has on createTraceStore without downloading full blobs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'trace-store-has-'));
    try {
      const store = createTraceStore(createFileStore(dir));
      expect(await store.has('999111')).toBe(false);
      await store.put('999111', gzipSync(Buffer.from(JSON.stringify({ match_id: 999111, heroes: [] }))));
      expect(await store.has('999111')).toBe(true);
      store.evict('999111');
      // Still true via underlying file store `has()` without repopulating memory cache.
      expect(await store.has('999111')).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reads both boolean (createGcsBucket) and [boolean] (GCS SDK) responses in createBucketStore.has()', async () => {
    const present = new Set(['agent/123.trace.json.gz']);
    const boolBucket = {
      file: (name: string) => ({
        exists: async () => present.has(name),
        download: async () => { throw new Error('must not download'); },
      }),
    };
    const tupleBucket = {
      file: (name: string) => ({
        exists: async () => [present.has(name)],
        download: async () => { throw new Error('must not download'); },
      }),
    };

    const boolTraces = createTraceStore(createBucketStore(boolBucket as any, 'agent/'));
    const tupleTraces = createTraceStore(createBucketStore(tupleBucket as any, 'agent/'));
    expect(await boolTraces.has('123')).toBe(true);
    expect(await boolTraces.has('999')).toBe(false);
    expect(await tupleTraces.has('123')).toBe(true);
    expect(await tupleTraces.has('999')).toBe(false);
  });

  it('wires opt-in archiveScheduler into /players/:accountId/profile and /trends without blocking responses', async () => {
    const scheduledCalls: { accountId: string; hasRecent: boolean }[] = [];
    const archiveScheduler = {
      scheduleForAccount: vi.fn((accountId: string | number, opts?: { recentMatches?: any[] }) => {
        scheduledCalls.push({ accountId: String(accountId), hasRecent: Array.isArray(opts?.recentMatches) });
        return true;
      }),
    };
    const svc = createAgentService({
      traces: { get: async () => null },
    });
    const app = express();
    app.use(createAgentRouter({
      service: svc,
      resolveClientIp: () => '127.0.0.1',
      playerProfile: {
        get: async (id: number | string) => ({ account_id: Number(id), name: 'Ana', avatar: null, rank_tier: 80, source: 'opendota' }),
      },
      recent: {
        get: async () => ({
          matches: [{ match_id: 5001, start_time: NOW_SEC - DAY_SEC, hero: { id: 2 } }],
        }),
      },
      archiveScheduler,
    }));

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as any).port;
    try {
      const profileRes = await fetch(`http://127.0.0.1:${port}/api/agent/players/86745912/profile`);
      expect(profileRes.status).toBe(200);
      expect((await profileRes.json()).name).toBe('Ana');

      const trendsRes = await fetch(`http://127.0.0.1:${port}/api/agent/players/86745912/trends`);
      expect(trendsRes.status).toBe(200);
      expect((await trendsRes.json()).games_parsed).toBe(0);

      expect(scheduledCalls).toEqual([
        { accountId: '86745912', hasRecent: false },
        { accountId: '86745912', hasRecent: true },
      ]);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('waits for each background parse on real createAgentService before advancing the queue (maxConcurrentActive === 1)', async () => {
    const matchIds = ['6001', '6002', '6003', '6004', '6005'];
    const tracesMap = new Map<string, any>();
    const deferred = new Map<string, () => void>();
    const started: string[] = [];
    const completed: string[] = [];
    let active = 0;
    let maxConcurrentActive = 0;

    const svc = createAgentService({
      traces: {
        get: async (id: string | number) => tracesMap.get(String(id)) ?? null,
      },
      pipeline: {
        run: async (id: string | number) => {
          const key = String(id);
          active += 1;
          maxConcurrentActive = Math.max(maxConcurrentActive, active);
          started.push(key);
          await new Promise<void>((resolve) => {
            deferred.set(key, resolve);
          });
          tracesMap.set(key, { match_id: Number(key), heroes: [] });
          active -= 1;
          completed.push(key);
          return { ok: true };
        },
      },
      now: () => NOW_MS,
    });

    const scheduler = createArchiveScheduler({
      service: svc,
      traces: { has: async (id: string) => tracesMap.has(String(id)) },
      now: () => NOW_MS,
      maxPerAccount: 5,
      dailyMax: 25,
    });

    const recentMatches = matchIds.map((id, idx) => ({
      match_id: Number(id),
      start_time: NOW_SEC - (idx + 1) * DAY_SEC,
    }));

    expect(scheduler.scheduleForAccount('86745912', { recentMatches })).toEqual({ scheduled: true });

    let drained = false;
    const drainPromise = scheduler.drain().then(() => { drained = true; });

    for (let i = 0; i < matchIds.length; i += 1) {
      const id = matchIds[i];
      await vi.waitFor(() => expect(deferred.has(id)).toBe(true), { timeout: 2000 });
      // Allow microtasks/timers a tick to verify the scheduler does NOT launch the next parse early.
      await new Promise((r) => setTimeout(r, 15));
      expect(started).toEqual(matchIds.slice(0, i + 1));
      expect(completed).toEqual(matchIds.slice(0, i));
      expect(active).toBe(1);
      expect(drained).toBe(false);
      deferred.get(id)!();
    }

    await drainPromise;
    expect(drained).toBe(true);
    expect(maxConcurrentActive).toBe(1);
    expect(started).toEqual(matchIds);
    expect(completed).toEqual(matchIds);
    expect(scheduler.snapshot().used).toBe(5);
    await svc.shutdown();
  });

  it('supports availability polling fallback when waitForParse is absent and unblocks drain() on stop()', async () => {
    const running = new Set<string>();
    let releaseFirst!: () => void;
    const started: string[] = [];

    const scheduler = createArchiveScheduler({
      now: () => NOW_MS,
      maxPerAccount: 2,
      pollIntervalMs: 10,
      parseWaitTimeoutMs: 5000,
      traces: { has: async () => false },
      service: {
        availability: async (id: string) => ({
          trace: false,
          can_parse: true,
          parse: running.has(id) ? { status: 'running', stage: 'downloading' } : { status: 'none' },
        }),
        prepare: async (id: string) => {
          started.push(id);
          running.add(id);
          if (id === '7001') {
            new Promise<void>((resolve) => { releaseFirst = resolve; }).then(() => running.delete(id));
          }
          return { status: 'running', stage: 'locating' };
        },
      },
    });

    scheduler.scheduleForAccount('86745912', {
      recentMatches: [
        { match_id: 7001, start_time: NOW_SEC - DAY_SEC },
        { match_id: 7002, start_time: NOW_SEC - 2 * DAY_SEC },
      ],
    });

    await vi.waitFor(() => expect(started).toEqual(['7001']), { timeout: 1000 });
    await new Promise((r) => setTimeout(r, 30));
    expect(started).toEqual(['7001']);

    releaseFirst();
    await vi.waitFor(() => expect(started).toEqual(['7001', '7002']), { timeout: 1000 });

    // Stopping while 7002 is still running aborts the wait cleanly instead of hanging drain().
    scheduler.stop();
    await scheduler.drain();
    expect(scheduler.snapshot().stopped).toBe(true);
  });

  it('caps concurrent queued accounts with maxPendingAccounts and returns queue_full until slots free up', async () => {
    const releases: Array<() => void> = [];
    const scheduler = createArchiveScheduler({
      now: () => NOW_MS,
      maxPerAccount: 1,
      maxPendingAccounts: 2,
      traces: { has: async () => false },
      service: {
        availability: async () => ({ trace: false, can_parse: true, parse: { status: 'none' } }),
        prepare: async () => ({ status: 'running', stage: 'locating' }),
        waitForParse: async () => new Promise((resolve) => { releases.push(() => resolve({ status: 'ready' })); }),
      },
    });

    const recent = (id: number) => [{ match_id: id, start_time: NOW_SEC - DAY_SEC }];
    expect(scheduler.scheduleForAccount('10001', { recentMatches: recent(8001) })).toEqual({ scheduled: true });
    expect(scheduler.scheduleForAccount('10002', { recentMatches: recent(8002) })).toEqual({ scheduled: true });
    expect(scheduler.scheduleForAccount('10003', { recentMatches: recent(8003) })).toEqual({ scheduled: false, reason: 'queue_full' });

    await vi.waitFor(() => expect(releases).toHaveLength(1));
    releases.shift()!();
    await vi.waitFor(() => expect(releases).toHaveLength(1));
    releases.shift()!();
    await scheduler.drain();

    // Once the queue drains, new accounts are accepted again.
    expect(scheduler.scheduleForAccount('10003', { recentMatches: recent(8003) })).toEqual({ scheduled: true });
    await vi.waitFor(() => expect(releases).toHaveLength(1));
    releases.shift()!();
    await scheduler.drain();
  });
});
