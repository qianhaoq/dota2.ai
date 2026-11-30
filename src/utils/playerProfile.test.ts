import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { AddressInfo } from 'node:net';
import {
  accountIdToSteamId64,
  createSteamWebApiClient as createSteam,
  mapWebApiPlayerSummary,
  mapWebApiVanity,
  sanitizeSteamAvatarUrl,
  steamId64ToAccountId,
} from '../../lib/upstream/steamWebApi.js';
import { createPlayerProfileService, mapOpenDotaPlayer } from '../../lib/agent/playerProfile.js';
import { createAgentRouter } from '../../lib/agent/router.js';
import { createDshService } from '../../packages/dsh/src/service.js';

const express = createRequire(import.meta.url)('express');
const createSteamWebApiClient = (o: any): any => createSteam(o);
const KEY = `webapi-${'P'.repeat(26)}`;
const ME = 86745912;
const ME64 = '76561198047011640';

const jsonRes = (status: number, body: any) => ({
  status,
  ok: status >= 200 && status < 300,
  headers: new Headers(),
  json: async () => body,
});

describe('SteamID64 / avatar / Web API player helpers', () => {
  it('converts 32-bit account IDs and 64-bit Steam IDs bidirectionally and rejects out-of-range values', () => {
    expect(accountIdToSteamId64(ME)).toBe(ME64);
    expect(accountIdToSteamId64(String(ME))).toBe(ME64);
    expect(steamId64ToAccountId(ME64)).toBe(ME);

    for (const bad of [0, -1, 1.5, '0', 'abc', 2 ** 32, null, undefined]) {
      expect(accountIdToSteamId64(bad as any)).toBeNull();
    }
    for (const bad64 of ['', '76561197960265728', '12345', 'not-digits', '99999999999999999']) {
      expect(steamId64ToAccountId(bad64)).toBeNull();
    }
  });

  it('sanitizes Steam avatar URLs to HTTPS Valve CDN hosts only', () => {
    expect(sanitizeSteamAvatarUrl('https://avatars.steamstatic.com/abc_full.jpg')).toBe('https://avatars.steamstatic.com/abc_full.jpg');
    expect(sanitizeSteamAvatarUrl('https://avatars.akamai.steamstatic.com/xyz.jpg')).toBe('https://avatars.akamai.steamstatic.com/xyz.jpg');
    expect(sanitizeSteamAvatarUrl('http://avatars.steamstatic.com/abc.jpg')).toBeNull();
    expect(sanitizeSteamAvatarUrl('https://evil.example.com/avatar.png')).toBeNull();
    expect(sanitizeSteamAvatarUrl('javascript:alert(1)')).toBeNull();
    expect(sanitizeSteamAvatarUrl('')).toBeNull();
  });

  it('maps GetPlayerSummaries and ResolveVanityURL cleanly and never leaks the API key', async () => {
    expect(mapWebApiPlayerSummary(ME, {
      response: {
        players: [{
          steamid: ME64,
          personaname: '  DotaPlayer  ',
          avatarfull: 'https://avatars.steamstatic.com/a_full.jpg',
        }],
      },
    })).toEqual({
      name: 'DotaPlayer',
      avatar: 'https://avatars.steamstatic.com/a_full.jpg',
    });

    expect(mapWebApiPlayerSummary(ME, { response: { players: [] } })).toBeNull();
    expect(mapWebApiVanity({ response: { success: 1, steamid: ME64 } })).toEqual({ account_id: ME, steam_id64: ME64 });
    expect(mapWebApiVanity({ response: { success: 42 } })).toBeNull();

    const seen: string[] = [];
    const client = createSteamWebApiClient({
      key: KEY,
      fetchImpl: async (url: string) => {
        seen.push(url);
        if (url.includes('GetPlayerSummaries')) {
          return jsonRes(200, { response: { players: [{ steamid: ME64, personaname: 'Dendi', avatarfull: 'https://avatars.steamstatic.com/d.jpg' }] } });
        }
        return jsonRes(200, { response: { success: 1, steamid: ME64 } });
      },
    });

    expect(await client.fetchPlayerSummary(ME)).toEqual({ name: 'Dendi', avatar: 'https://avatars.steamstatic.com/d.jpg' });
    expect(await client.resolveVanityUrl('DendiBoss')).toEqual({ account_id: ME, steam_id64: ME64 });
    expect(seen[0]).toContain(`steamids=${ME64}`);
    expect(seen[1]).toContain('vanityurl=DendiBoss');

    // Error paths never leak the key in message, cause, or logs.
    const logs: string[] = [];
    const failing = createSteamWebApiClient({
      key: KEY,
      fetchImpl: async () => { throw new Error(`failed url=https://api.steampowered.com/?key=${KEY}`); },
      log: (m: string) => logs.push(m),
    });
    const err = await failing.resolveVanityUrl('DendiBoss').catch((e: any) => e);
    expect(JSON.stringify([err.message, err.cause?.message ?? null, logs])).not.toContain(KEY);
  });
});

describe('createPlayerProfileService', () => {
  it('prefers OpenDota when available and skips Steam summary', async () => {
    let steamCalls = 0;
    const svc = createPlayerProfileService({
      fetchOpenDotaPlayer: async () => ({
        rank_tier: 63,
        profile: { personaname: 'Topson', avatarfull: 'https://avatars.steamstatic.com/t.jpg' },
      }),
      fetchSteamSummary: async () => {
        steamCalls += 1;
        return { name: 'Fallback', avatar: null };
      },
    });
    expect(await svc.get(ME)).toEqual({
      account_id: ME,
      name: 'Topson',
      avatar: 'https://avatars.steamstatic.com/t.jpg',
      rank_tier: 63,
      source: 'opendota',
    });
    expect(steamCalls).toBe(0);
  });

  it('falls back to Steam Web API when OpenDota fails or lacks persona fields, and never fabricates unknown fields', async () => {
    const svc = createPlayerProfileService({
      fetchOpenDotaPlayer: async () => { throw new Error('503'); },
      fetchSteamSummary: async () => ({ name: 'Miracle', avatar: 'https://avatars.akamai.steamstatic.com/m.jpg' }),
    });
    expect(await svc.get(ME)).toEqual({
      account_id: ME,
      name: 'Miracle',
      avatar: 'https://avatars.akamai.steamstatic.com/m.jpg',
      rank_tier: null,
      source: 'steam_web_api',
    });

    // When both sources fail, every unknown field stays null and is NOT cached so recovery works.
    let calls = 0;
    const recovering = createPlayerProfileService({
      fetchOpenDotaPlayer: async () => {
        calls += 1;
        if (calls === 1) throw new Error('transient');
        return { rank_tier: 80, profile: { personaname: 'Recovered' } };
      },
    });
    expect(await recovering.get(ME)).toEqual({
      account_id: ME,
      name: null,
      avatar: null,
      rank_tier: null,
      source: null,
    });
    expect(await recovering.get(ME)).toEqual({
      account_id: ME,
      name: 'Recovered',
      avatar: null,
      rank_tier: 80,
      source: 'opendota',
    });
    expect(mapOpenDotaPlayer({ rank_tier: 0, profile: { personaname: '  ' } })).toEqual({
      name: null,
      avatar: null,
      rank_tier: null,
    });
  });

  it('handles vanity resolution statuses (invalid, unconfigured, not_found, ok, upstream) and avoids caching upstream errors', async () => {
    const unconfigured = createPlayerProfileService({});
    expect(await unconfigured.resolveVanity('gaben')).toEqual({ ok: false, reason: 'unconfigured' });
    expect(await unconfigured.resolveVanity('a')).toEqual({ ok: false, reason: 'invalid' });
    expect(await unconfigured.resolveVanity('../bad')).toEqual({ ok: false, reason: 'invalid' });

    let calls = 0;
    const svc = createPlayerProfileService({
      resolveVanity: async (v: string) => {
        calls += 1;
        if (v === 'flaky' && calls === 1) throw new Error('503');
        if (v === 'missing') return null;
        return { account_id: ME, steam_id64: ME64 };
      },
    });
    expect(await svc.resolveVanity('flaky')).toEqual({ ok: false, reason: 'upstream' });
    expect(await svc.resolveVanity('flaky')).toEqual({ ok: true, account_id: ME, steam_id64: ME64 });
    // Cached on second hit (case-insensitive).
    expect(await svc.resolveVanity('FLAKY')).toEqual({ ok: true, account_id: ME, steam_id64: ME64 });
    expect(calls).toBe(2);
    expect(await svc.resolveVanity('missing')).toEqual({ ok: false, reason: 'not_found' });
  });
});

describe('agent router player profile & vanity routes', () => {
  async function withRouter(playerProfile: any, run: (base: string) => Promise<void>) {
    const app = express();
    app.use(createAgentRouter({
      service: { availability: async () => ({ trace: false }) },
      playerProfile,
      resolveClientIp: () => '10.0.0.1',
    }));
    const srv = app.listen(0, '127.0.0.1');
    await new Promise((r) => srv.once('listening', r));
    const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    try {
      await run(base);
    } finally {
      await new Promise((r) => srv.close(r));
    }
  }

  it('serves /api/agent/players/:accountId/profile and /api/agent/players/resolve without route collision', async () => {
    const profileSvc = createPlayerProfileService({
      fetchOpenDotaPlayer: async () => ({
        rank_tier: 54,
        profile: { personaname: 'Ana', avatarfull: 'https://avatars.steamstatic.com/ana.jpg' },
      }),
      resolveVanity: async (v: string) => (v === 'ana' ? { account_id: ME, steam_id64: ME64 } : null),
    });

    await withRouter(profileSvc, async (base) => {
      const r1 = await fetch(`${base}/api/agent/players/${ME}/profile`);
      expect(r1.status).toBe(200);
      expect(r1.headers.get('cache-control')).toBe('private, max-age=300');
      expect(await r1.json()).toEqual({
        account_id: ME,
        name: 'Ana',
        avatar: 'https://avatars.steamstatic.com/ana.jpg',
        rank_tier: 54,
        source: 'opendota',
      });

      const bad = await fetch(`${base}/api/agent/players/notanumber/profile`);
      expect(bad.status).toBe(400);

      const okVanity = await fetch(`${base}/api/agent/players/resolve?vanity=ana`);
      expect(okVanity.status).toBe(200);
      expect(await okVanity.json()).toEqual({ account_id: ME, steam_id64: ME64 });

      const missingVanity = await fetch(`${base}/api/agent/players/resolve?vanity=nobody`);
      expect(missingVanity.status).toBe(404);

      const badVanity = await fetch(`${base}/api/agent/players/resolve?vanity=x`);
      expect(badVanity.status).toBe(400);
    });

    await withRouter(createPlayerProfileService({}), async (base) => {
      const uncfg = await fetch(`${base}/api/agent/players/resolve?vanity=ana`);
      expect(uncfg.status).toBe(501);
    });
  });

  it('DSH local service proxies /api/agent/players/:accountId/profile and /api/agent/players/resolve cleanly', async () => {
    const dir = mkdtempSync(`${tmpdir()}/dsh-profile-proxy-`);
    const seen: string[] = [];
    try {
      const dsh = createDshService({
        ctx: {},
        config: { apiBase: 'https://dota2.ai', dataDir: dir },
        fetchImpl: async (url: string) => {
          seen.push(url);
          if (url.includes('/profile')) {
            return jsonRes(200, { account_id: ME, name: 'Faith_bian', avatar: null, rank_tier: 80, source: 'opendota' }) as any;
          }
          return jsonRes(200, { account_id: ME, steam_id64: ME64 }) as any;
        },
        llmPrimitives: { listModels: async () => [], complete: async () => ({}) },
      } as any);

      const pRes = await dsh.handleRequest({ method: 'GET', url: `/api/agent/players/${ME}/profile` });
      expect(pRes).toMatchObject({ status: 200, body: { account_id: ME, name: 'Faith_bian', rank_tier: 80 } });

      const vRes = await dsh.handleRequest({ method: 'GET', url: '/api/agent/players/resolve?vanity=faith_bian' });
      expect(vRes).toMatchObject({ status: 200, body: { account_id: ME, steam_id64: ME64 } });

      expect(seen).toEqual([
        `https://dota2.ai/api/agent/players/${ME}/profile`,
        'https://dota2.ai/api/agent/players/resolve?vanity=faith_bian',
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
