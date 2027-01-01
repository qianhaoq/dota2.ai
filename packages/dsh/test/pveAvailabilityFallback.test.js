import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDshService } from '../src/service.js';
import { UNPARSED_MATCH_CACHE_TTL_MS } from '../../review-engine/src/matchParse.js';

// A synthetic 4-player Midway of Madness (game_mode 19, lobby_type 12) match id.
const MATCH_ID = '7777777777';

const rawMidway = {
  match_id: Number(MATCH_ID),
  game_mode: 19,
  lobby_type: 12,
  human_players: 4,
  start_time: 1_798_000_000,
  duration: 2_374,
  radiant_win: true,
  players: [
    { player_slot: 0, hero_id: 128, item_neutral: 12422, kills: 0, deaths: 5, assists: 0 },
    { player_slot: 1, hero_id: 145, item_neutral: 12422, kills: 0, deaths: 9, assists: 0 },
    { player_slot: 2, hero_id: 95, item_neutral: 12422, kills: 0, deaths: 11, assists: 0 },
    { player_slot: 3, hero_id: 40, item_neutral: 12422, kills: 0, deaths: 11, assists: 0 },
  ],
};

const hostedAvailability = {
  trace: false,
  degraded_available: false,
  model_configured: true,
  can_parse: false,
  review_supported: false,
  unsupported_reason: 'pve_not_supported',
  match_type: 'pve',
  midway_match_id: MATCH_ID,
  midway_players: [
    { slot: 0, hero: 'snapfire' },
    { slot: 1, hero: 'kez' },
    { slot: 2, hero: 'troll_warlord' },
    { slot: 3, hero: 'venomancer' },
  ],
  match_type_subtype: 'event',
  match_type_label: { en: 'Event / PVE', zh: '活动 / PVE' },
  heroes: [],
};

const hostedPveMatch = {
  id: MATCH_ID,
  win: true,
  duration: 2_374,
  difficulty: 'N5',
  parsed: false,
  players: [{ hero: 'snapfire', level: 25, deaths: 5 }],
};

const dirs = [];
function makeDir() {
  const dir = mkdtempSync(join(tmpdir(), 'd2a-pve-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function mockFetch({ openDotaFails = false } = {}) {
  return vi.fn(async (url) => {
    const u = String(url);
    if (u.includes('api.opendota.com')) {
      if (openDotaFails) throw Object.assign(new Error('simulated timeout'), { name: 'TimeoutError' });
      return new Response(JSON.stringify(rawMidway), { status: 200 });
    }
    // The 10-player scoreboard endpoint cannot represent a 4-player Midway match.
    if (u.endsWith(`/api/agent/${MATCH_ID}/scoreboard`)) {
      return new Response(JSON.stringify({ code: 'insufficient', error: 'OpenDota has no player data for this match yet' }), { status: 422 });
    }
    if (u.endsWith(`/api/agent/${MATCH_ID}`)) {
      return new Response(JSON.stringify(hostedAvailability), { status: 200 });
    }
    if (u.includes(`/api/pve/matches/${MATCH_ID}`)) {
      return new Response(JSON.stringify(hostedPveMatch), { status: 200 });
    }
    return new Response(JSON.stringify({ error: 'not_found' }), { status: 404 });
  });
}

describe('DSH host PVE (Midway) match availability', () => {
  const local = (fetchImpl) => createDshService({
    ctx: {}, config: { homeDir: makeDir(), apiBase: 'https://dota2.ai' }, fetchImpl,
  });
  const open = (service) => service.handleRequest({ method: 'GET', url: `/api/agent/${MATCH_ID}` });

  it('does not ask the site to classify an ordinary unparsed match', async () => {
    const fetchImpl = mockFetch();
    fetchImpl.mockImplementationOnce(async () =>
      Response.json({ ...rawMidway, game_mode: 22, lobby_type: 7, human_players: 10 }));
    const result = await open(local(fetchImpl));
    expect(result.status).toBe(200);
    expect(result.body.midway_match_id).toBeUndefined();
    expect(fetchImpl.mock.calls.some(([url]) => String(url).endsWith('/api/agent/' + MATCH_ID))).toBe(false);
  });

  it('does not persist an incomplete event as the final match', async () => {
    const dir = makeDir();
    const fetchImpl = mockFetch();
    fetchImpl.mockImplementationOnce(async () => Response.json({ ...rawMidway, players: rawMidway.players.slice(0, 1) }));
    await open(createDshService({ ctx: {}, config: { homeDir: dir }, fetchImpl }));
    expect(existsSync(join(dir, 'matches', MATCH_ID + '.raw.json'))).toBe(false);
  });

  it.each([false, true])('refreshes unparsed events after the short TTL, including on restart (%s)', async restart => {
    const dir = makeDir();
    let now = 1_798_200_000_000;
    const fetchImpl = vi.fn()
      .mockImplementationOnce(async () => Response.json({ ...rawMidway, od_data: { has_parsed: false } }))
      .mockImplementationOnce(async () => Response.json({ ...rawMidway, od_data: { has_parsed: true } }));
    const boot = () => createDshService({ ctx: {}, config: { homeDir: dir }, fetchImpl, now: () => now });
    const detail = svc => svc.handleRequest({ method: 'GET', url: '/api/pve/matches/' + MATCH_ID });
    const first = boot();
    expect((await detail(first)).body.parsed).toBe(false);
    now += UNPARSED_MATCH_CACHE_TTL_MS - 1;
    const again = restart ? boot() : first;
    expect((await detail(again)).body.parsed).toBe(false);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    now += 2;
    expect((await detail(again)).body.parsed).toBe(true);
    now += 24 * 60 * 60_000;
    expect((await detail(boot())).body.parsed).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('keeps hosted parse jobs, traces and upload controls out of the local replay, including on refresh', async () => {
    const replay_trace = {
      id: MATCH_ID, status: 'running', stage: 'extracting', can_parse: true, can_upload_dem: true,
      trace: { data: 'host-only' }, by_hero: { snapfire: { data: 'host-only' } },
    };
    const service = local(async url => String(url).includes('/api/pve/matches/')
      ? Response.json({ ...hostedPveMatch, replay_trace }) : new Response(null, { status: 502 }));
    const url = '/api/pve/matches/' + MATCH_ID;
    const detail = await service.handleRequest({ method: 'GET', url });
    const refresh = await service.handleRequest({ method: 'GET', url: url + '/trace' });
    expect(detail.status).toBe(200);
    expect(detail.body.replay_trace).toMatchObject({
      id: MATCH_ID, status: 'none', can_parse: false, can_upload_dem: false, trace: null,
    });
    expect(JSON.stringify(detail.body)).not.toContain('host-only');
    expect(refresh.body).toEqual(detail.body.replay_trace);
  });

  it('uses local replay controls after OpenDota recovers and confirms this event', async () => {
    let now = 1_798_200_000_000;
    const fetchImpl = mockFetch();
    fetchImpl.mockImplementationOnce(async () => new Response(null, { status: 502 }));
    const svc = createDshService({ ctx: {}, config: { homeDir: makeDir() }, fetchImpl, now: () => now });
    const detail = () => svc.handleRequest({ method: 'GET', url: '/api/pve/matches/' + MATCH_ID });
    expect((await detail()).body.replay_trace.can_parse).toBe(false);
    now += 60 * 60_000;
    expect((await detail()).body.replay_trace.can_parse).toBe(true);
    now += UNPARSED_MATCH_CACHE_TTL_MS + 1;
    fetchImpl.mockImplementationOnce(async () => new Response(null, { status: 502 }));
    expect((await open(svc)).body.midway_match_id).toBe(MATCH_ID);
    expect((await detail()).body.replay_trace.can_parse).toBe(false);
    expect(fetchImpl.mock.calls.filter(([u]) => u.endsWith('/api/agent/' + MATCH_ID))).toHaveLength(1);
  });

  it('only accepts the requested event and does not copy remote models, capabilities or account data', async () => {
    const hosted = (body) => local(async url =>
      String(url).endsWith('/api/agent/' + MATCH_ID) ? Response.json(body) : new Response(null, { status: 502 }));
    const wrong = await open(hosted({ ...hostedAvailability, midway_match_id: '8888888888' }));
    expect(wrong.body.midway_match_id).toBeUndefined();
    expect(wrong.body.review_supported).not.toBe(false);
    const ok = await open(hosted({
      ...hostedAvailability, models: ['host-only'], model_meta: { 'host-only': {} }, can_upload_dem: true,
      midway_players: [{ slot: 0, hero: 'snapfire', account_id: 123 }, null],
    }));
    expect(ok.body.midway_match_id).toBe(MATCH_ID);
    expect(ok.body.midway_players).toEqual([{ slot: 0, hero: 'snapfire' }]);
    expect(JSON.stringify(ok.body)).not.toContain('host-only');
    expect(ok.body.can_upload_dem).not.toBe(true);
  });

  it('forwards only public match options and refuses a mismatched or malformed remote detail', async () => {
    for (const reply of [() => Response.json({ ...hostedPveMatch, id: '8888888888' }), () => new Response('{')]) {
      const fetchImpl = vi.fn(async url =>
        String(url).includes('/api/pve/matches/') ? reply() : new Response(null, { status: 502 }));
      const result = await local(fetchImpl).handleRequest({
        method: 'GET', url: `/api/pve/matches/${MATCH_ID}?lang=es&hero=snapfire&souvenirs=1&local=private`,
      });
      const calls = fetchImpl.mock.calls.filter(([url]) => String(url).includes('/api/pve/matches/'));
      expect(calls).toHaveLength(1);
      expect(Object.fromEntries(new URL(calls[0][0]).searchParams)).toEqual({
        lang: 'es', hero: 'snapfire', souvenirs: '1',
      });
      expect(result).toEqual({ status: 502, body: { code: 'match_unavailable' } });
    }
  });

  it('caches the raw 4-player PVE match and exposes midway_match_id', async () => {
    const dir = makeDir();
    const fetchImpl = mockFetch();
    const svc = createDshService({
      ctx: {},
      config: { homeDir: dir, apiBase: 'https://dota2.ai' },
      fetchImpl,
    });

    const first = await svc.handleRequest({ method: 'GET', url: `/api/agent/${MATCH_ID}` });
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({
      review_supported: false,
      match_type: 'pve',
      midway_match_id: MATCH_ID,
      can_parse: false,
    });
    expect(existsSync(join(dir, 'matches', `${MATCH_ID}.raw.json`))).toBe(true);

    // A second open is served from the cached raw match, not another OpenDota call.
    const second = await svc.handleRequest({ method: 'GET', url: `/api/agent/${MATCH_ID}` });
    expect(second.body.midway_match_id).toBe(MATCH_ID);
    const openDotaCalls = fetchImpl.mock.calls.filter(([u]) => String(u).includes('api.opendota.com')).length;
    expect(openDotaCalls).toBe(1);
  });

  it('falls back to hosted availability and PVE detail when OpenDota is unreachable', async () => {
    const dir = makeDir();
    const fetchImpl = mockFetch({ openDotaFails: true });
    const svc = createDshService({
      ctx: {},
      config: { homeDir: dir, apiBase: 'https://dota2.ai' },
      fetchImpl,
    });

    const avail = await svc.handleRequest({ method: 'GET', url: `/api/agent/${MATCH_ID}` });
    expect(avail.status).toBe(200);
    expect(avail.body).toMatchObject({
      review_supported: false,
      unsupported_reason: 'pve_not_supported',
      match_type: 'pve',
      midway_match_id: MATCH_ID,
      can_parse: false,
    });
    expect(avail.body.midway_players).toHaveLength(4);

    const pve = await svc.handleRequest({ method: 'GET', url: `/api/pve/matches/${MATCH_ID}?lang=zh` });
    expect(pve.status).toBe(200);
    expect(pve.body).toMatchObject({ id: MATCH_ID, difficulty: 'N5' });
  });
});
