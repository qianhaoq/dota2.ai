import { describe, expect, it, afterEach } from 'vitest';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { access, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFileStore } from '../../../lib/agent/stores.js';
import { createDshService } from '../src/service.js';
import { toolOptions } from '../src/tools.js';

const temps = [];
function makeTmp(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  while (temps.length) {
    rmSync(temps.pop(), { recursive: true, force: true });
  }
});

describe('createFileStore Windows atomic write retry, cleanup, and per-key serialization (PR-7)', () => {
  it('retries transient EPERM/EBUSY/EACCES rename failures and cleans up .tmp on persistent failure', async () => {
    const dir = makeTmp('store-win-retry-');
    let failCount = 0;
    const flakyFs = {
      access,
      mkdir,
      readdir,
      readFile,
      rm,
      writeFile,
      async rename(from, to) {
        failCount += 1;
        if (failCount <= 2) {
          throw Object.assign(new Error('EBUSY mock'), { code: failCount === 1 ? 'EPERM' : 'EBUSY' });
        }
        return rename(from, to);
      },
    };
    const store = createFileStore(dir, flakyFs, { retryDelaysMs: [1, 1, 1] });
    await store.put('alpha.json', Buffer.from('{"ok":true}'));
    expect(failCount).toBe(3);
    expect((await store.get('alpha.json'))?.toString('utf8')).toBe('{"ok":true}');
    expect(readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toEqual([]);

    // Persistent EPERM removes orphan .tmp and rethrows original error.
    let permCalls = 0;
    const brokenFs = {
      access,
      mkdir,
      readdir,
      readFile,
      rm,
      writeFile,
      async rename() {
        permCalls += 1;
        throw Object.assign(new Error('persistent EPERM'), { code: 'EPERM' });
      },
    };
    const brokenStore = createFileStore(dir, brokenFs, { retryDelaysMs: [1, 1, 1] });
    await expect(brokenStore.put('beta.json', Buffer.from('x'))).rejects.toMatchObject({ code: 'EPERM' });
    expect(permCalls).toBe(4); // initial + 3 retries
    expect(readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  it('serializes concurrent put() calls on the same key without interleaving writes', async () => {
    const dir = makeTmp('store-serialize-');
    let activeWrites = 0;
    let maxConcurrentWrites = 0;
    const observedFs = {
      access,
      mkdir,
      readdir,
      readFile,
      rename,
      rm,
      async writeFile(p, body, opts) {
        activeWrites += 1;
        maxConcurrentWrites = Math.max(maxConcurrentWrites, activeWrites);
        await new Promise((r) => setTimeout(r, 8));
        try {
          return await writeFile(p, body, opts);
        } finally {
          activeWrites -= 1;
        }
      },
    };
    const store = createFileStore(dir, observedFs, { retryDelaysMs: [1, 1, 1] });
    await Promise.all([
      store.put('same.json', Buffer.from('v1')),
      store.put('same.json', Buffer.from('v2')),
      store.put('same.json', Buffer.from('v3')),
    ]);
    expect(maxConcurrentWrites).toBe(1);
    expect((await store.get('same.json'))?.toString('utf8')).toBe('v3');
    expect(readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });
});

describe('DSH cancel signal, player_coach timeoutMs, and telemetry coverage (PR-7)', () => {
  it('sets player_coach timeoutMs to 240_000 and aborts replay.review immediately on cancelled signal', async () => {
    const opts = toolOptions({ coach: {}, replay: { review: async () => ({}) } });
    const playerCoachTool = opts.find((t) => t.name === 'dota2ai_player_coach');
    expect(playerCoachTool?.timeoutMs).toBe(240_000);

    const home = makeTmp('dsh-cancel-');
    const svc = createDshService({
      ctx: {
        agentDefaultModel: { currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }) },
        llm: { listProviders: () => [], listModels: async () => [] },
      },
      env: { DSH_HOME: home },
      config: { telemetry: false },
      prepareGraceMs: 2_000,
      fetchImpl: () => new Promise(() => {}), // hangs if not aborted
    });
    try {
      const ac = new AbortController();
      ac.abort(new DOMException('User cancelled', 'AbortError'));
      const t0 = Date.now();
      await expect(svc.replay.review({ match_id: '9100904020' }, { signal: ac.signal })).rejects.toThrow(/User cancelled|Abort/i);
      expect(Date.now() - t0).toBeLessThan(200);
    } finally {
      svc.shutdown();
    }
  });

  it('emits allowlisted dsh_activity telemetry for player_history, player_trends, player_coach, patch_advisor, and team-audit when enabled (and zero when disabled)', async () => {
    const runWithTelemetry = async (telemetry) => {
      const home = makeTmp('dsh-telemetry-');
      const sent = [];
      const svc = createDshService({
        ctx: {
          agentDefaultModel: { currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }) },
          llm: {
            listProviders: () => [{ id: 'deepseek', name: 'DeepSeek' }],
            listModels: async () => [{ id: 'deepseek-chat', name: 'DeepSeek Chat' }],
            async *stream() {
              yield { type: 'text-delta', index: 0, text: 'Patch 7.42 note.' };
              yield { type: 'finish', reason: { kind: 'stop' } };
            },
          },
        },
        env: { DSH_HOME: home },
        config: { telemetry },
        telemetryFetchImpl: async (_url, init) => {
          sent.push(JSON.parse(String(init?.body ?? '{}')));
          return new Response('', { status: 204 });
        },
        fetchImpl: async (url) => {
          const u = String(url);
          if (u.includes('/recent')) {
            return new Response(JSON.stringify({ account_id: 86745912, matches: [] }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          return new Response('{}', { status: 404 });
        },
      });
      try {
        await svc.coach.player_history({ account: '86745912', lang: 'en' });
        await svc.coach.player_trends({ account: '86745912', lang: 'zh' });
        await svc.coach.player_coach({ account: '86745912', lang: 'en' });
        await svc.coach.patch_advisor({ question: 'What changed in 7.42?', lang: 'en' }).catch(() => {});
        await svc.handleRequest({ method: 'POST', url: '/api/agent/9100904020/team-audit', body: JSON.stringify({ side: 'dire', lang: 'en' }) });
        await new Promise((r) => setTimeout(r, 20));
      } finally {
        svc.shutdown();
      }
      return sent;
    };

    const enabledEvents = await runWithTelemetry(true);
    const actions = enabledEvents.filter((e) => e.event === 'dsh_activity').map((e) => e.props?.action);
    // `player_history` emits `tool`; `player_trends` relies on its hosted `/recent` siteFetch to avoid double-counting lookups.
    expect(actions.filter((a) => a === 'tool')).toHaveLength(1);
    expect(actions.filter((a) => a === 'review').length).toBeGreaterThanOrEqual(2);
    expect(actions).toContain('patch');
    for (const a of actions) {
      expect(['panel', 'review', 'chat', 'tool', 'patch']).toContain(a);
    }

    const disabledEvents = await runWithTelemetry(false);
    expect(disabledEvents).toEqual([]);
  });
});
