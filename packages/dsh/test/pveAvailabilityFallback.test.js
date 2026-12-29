import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDshService } from '../src/service.js';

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
