import { describe, expect, it, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDshService, synthesizeMatchFromScoreboard } from '../src/service.js';
import { buildScoreboard } from '../../../lib/agent/scoreboard.js';
import { patchForGame } from '../../../lib/agent/patchData.js';
import { replayReview } from '../../../lib/agent/replayTool.js';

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

describe('Unknown is not false (PR-8)', () => {
  it('keeps missing scoreboard fields as null in synthesizeMatchFromScoreboard and remains safe downstream', () => {
    const blankBoard = {
      match: { id: 9100904020 },
      players: Array.from({ length: 10 }, (_, idx) => ({
        radiant: idx < 5,
        hero: {},
      })),
    };
    const synth = synthesizeMatchFromScoreboard(blankBoard);
    expect(synth).not.toBeNull();
    expect(synth.radiant_win).toBeNull();
    expect(synth.radiant_score).toBeNull();
    expect(synth.dire_score).toBeNull();
    for (const p of synth.players) {
      expect(p.hero_id).toBeNull();
      expect(p.kills).toBeNull();
      expect(p.deaths).toBeNull();
      expect(p.assists).toBeNull();
      expect(p.net_worth).toBeNull();
      expect(p.gold_per_min).toBeNull();
      expect(p.xp_per_min).toBeNull();
      expect(p.last_hits).toBeNull();
      expect(p.denies).toBeNull();
      expect(p.hero_damage).toBeNull();
      expect(p.tower_damage).toBeNull();
    }

    // Missing radiant flag also stays null (not false).
    const unknownSide = synthesizeMatchFromScoreboard({
      match: { id: 9100904020 },
      players: [{ hero: { id: 38 } }],
    });
    expect(unknownSide.players[0].isRadiant).toBeNull();
    expect(unknownSide.players[0].player_slot).toBeNull();

    // Preserves genuine 0 values when present.
    const realZero = synthesizeMatchFromScoreboard({
      match: { id: 9100904020, radiant_win: false, score: [0, 0] },
      players: [{ radiant: true, hero: { id: 38 }, kda: [0, 0, 0], net_worth: 0, gpm: 0, xpm: 0, last_hits: 0, denies: 0, hero_damage: 0, tower_damage: 0 }],
    });
    expect(realZero.radiant_win).toBe(false);
    expect(realZero.radiant_score).toBe(0);
    expect(realZero.dire_score).toBe(0);
    expect(realZero.players[0]).toMatchObject({
      kills: 0,
      deaths: 0,
      assists: 0,
      net_worth: 0,
      gold_per_min: 0,
      xp_per_min: 0,
      last_hits: 0,
      denies: 0,
      hero_damage: 0,
      tower_damage: 0,
    });

    // Downstream consumers tolerate null fields without throwing.
    expect(() => buildScoreboard(synth)).not.toThrow();
    expect(() => patchForGame(9100904020, synth)).not.toThrow();
  });

  it('distinguishes fetch failures from genuinely empty matches in DSH recent.get', async () => {
    const makeSvc = (fetchImpl) => createDshService({
      ctx: {
        agentDefaultModel: { currentSelection: () => null },
        llm: { listProviders: () => [], listModels: async () => [] },
      },
      env: { DSH_HOME: makeTmp('dsh-recent-') },
      config: { telemetry: false },
      fetchImpl,
    });

    // 1. Genuinely empty matches list succeeds with empty array.
    const emptySvc = makeSvc(async () => new Response(JSON.stringify({ account_id: 86745912, matches: [] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }));
    try {
      const out = await emptySvc.recent.get(86745912);
      expect(out.matches).toEqual([]);
    } finally {
      emptySvc.shutdown();
    }

    // 2. HTTP 502 throws UPSTREAM instead of faking { matches: [] }.
    const httpErrSvc = makeSvc(async () => new Response('Bad Gateway', { status: 502 }));
    try {
      await expect(httpErrSvc.recent.get(86745912)).rejects.toMatchObject({ code: 'UPSTREAM', status: 502 });
    } finally {
      httpErrSvc.shutdown();
    }

    // 3. Network error throws instead of faking { matches: [] }.
    const netErrSvc = makeSvc(async () => { throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }); });
    try {
      await expect(netErrSvc.recent.get(86745912)).rejects.toMatchObject({ code: 'ECONNRESET' });
    } finally {
      netErrSvc.shutdown();
    }

    // 4. Malformed payload missing matches throws UPSTREAM instead of faking { matches: [] }.
    const malformedSvc = makeSvc(async () => new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }));
    try {
      await expect(malformedSvc.recent.get(86745912)).rejects.toMatchObject({ code: 'UPSTREAM' });
    } finally {
      malformedSvc.shutdown();
    }
  });

  it('reports removed_for_lack_of_evidence as null when verification metadata is missing, and keeps genuine 0/N counts', async () => {
    const baseReview = {
      verdict: 'Hold Primal Roar for PA BKB.',
      findings: [],
      blind_spots: ['Fog of war is unknown.'],
    };
    const makeApi = (state) => ({
      read: () => ({ ok: true }),
      validMatch: () => true,
      availability: async () => ({
        trace: true,
        heroes: [{ hero: 'beastmaster', hero_id: 38 }],
      }),
      status: async () => state,
      prepare: async () => ({ status: 200, body: { status: 'ready' } }),
      start: async () => ({ status: 200, body: state }),
    });

    // Missing verification -> null (unknown, not 0).
    const missingRes = await replayReview(makeApi({ status: 'ready', review: baseReview }), { match_id: '9100904020', hero: 'beastmaster' });
    expect(missingRes.checked.removed_for_lack_of_evidence).toBeNull();

    // Missing dropped field inside verification -> null.
    const partialRes = await replayReview(makeApi({ status: 'ready', review: baseReview, verification: {} }), { match_id: '9100904020', hero: 'beastmaster' });
    expect(partialRes.checked.removed_for_lack_of_evidence).toBeNull();

    // Genuine 0 and positive counts preserved verbatim.
    const zeroRes = await replayReview(makeApi({ status: 'ready', review: baseReview, verification: { dropped: 0 } }), { match_id: '9100904020', hero: 'beastmaster' });
    expect(zeroRes.checked.removed_for_lack_of_evidence).toBe(0);

    const droppedRes = await replayReview(makeApi({ status: 'ready', review: baseReview, verification: { dropped: 2 } }), { match_id: '9100904020', hero: 'beastmaster' });
    expect(droppedRes.checked.removed_for_lack_of_evidence).toBe(2);
  });
});
