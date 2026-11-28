import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { openDotaLaneFor } from '../../lib/agent/scoreboard.js';
import { heroVs, laneMatchup, laneStanding, MATCHUP_SOURCE } from '../../lib/data/reference/matchups.js';

const DATA = JSON.parse(readFileSync(path.join(process.cwd(), 'lib/data/reference/data/matchups.json'), 'utf8'));
const NAMES = JSON.parse(readFileSync(path.join(process.cwd(), 'lib/data/reference/data/names.json'), 'utf8'));
const load = (name: string) => JSON.parse(readFileSync(path.join(process.cwd(), 'src/fixtures/coach', name), 'utf8'));
const TIDE = 29; const URSA = 70; const WEAVER = 63;

describe('matchups.json snapshot', () => {
  it('names its source and only lists known heroes with well-formed rows', () => {
    expect(DATA.source).toMatch(/OpenDota/);
    expect(DATA.games).toBeGreaterThan(1000);
    expect(MATCHUP_SOURCE.since).toBe(DATA.since);
    const known = (id: string) => Boolean(NAMES.heroes[id]);
    for (const [h, row] of Object.entries(DATA.lane) as [string, Record<string, number[]>][]) {
      expect(known(h), h).toBe(true);
      for (const [v, r] of Object.entries(row)) {
        expect(known(v), v).toBe(true);
        expect(r).toHaveLength(6);
        expect(r[0]).toBeGreaterThanOrEqual(10);
        expect(r[2]).toBeLessThanOrEqual(r[3]); // p25 <= p75
        expect(r[4]).toBeLessThanOrEqual(r[0]); // ahead <= games
      }
    }
    for (const [h, row] of Object.entries(DATA.vs) as [string, Record<string, number[]>][]) {
      for (const r of Object.values(row)) { expect(r[0]).toBeGreaterThanOrEqual(15); expect(r[1]).toBeLessThanOrEqual(r[0]); }
      expect(DATA.base[h], h).toBeTruthy();
    }
  });
});

describe('laneMatchup / heroVs: verdicts only on real gaps', () => {
  it('reads Tidehunter vs Ursa as an unfavoured lane, and the mirror as favoured', () => {
    const tu = laneMatchup(TIDE, URSA)!;
    expect(tu).toMatchObject({ n: DATA.lane[TIDE][URSA][0], mean: DATA.lane[TIDE][URSA][1], verdict: 'unfavoured' });
    const ut = laneMatchup(URSA, TIDE)!;
    expect(ut.mean).toBe(-tu.mean);
    expect(ut.verdict).toBe('favoured');
  });

  it('says nothing on thin or missing samples', () => {
    expect(DATA.lane[1][2][0]).toBeLessThan(20);
    expect(laneMatchup(1, 2)).toBeNull();
    expect(laneMatchup(TIDE, 99999)).toBeNull();
    expect(DATA.vs[1][2][0]).toBeLessThan(30);
    expect(heroVs(1, 2)).toBeNull();
  });

  it('calls a win-rate gap a verdict only past two standard errors', () => {
    const m = heroVs(TIDE, URSA)!;
    const se = Math.sqrt((m.base * (1 - m.base)) / m.n);
    expect(Math.abs(m.wr - m.base)).toBeLessThan(2 * se);
    expect(m.verdict).toBe('even');
    const w = heroVs(TIDE, WEAVER)!;
    expect(Math.abs(w.wr - w.base)).toBeGreaterThanOrEqual(2 * Math.sqrt((w.base * (1 - w.base)) / w.n));
    expect(w.verdict).toBe('favoured');
  });

  it('places one game against the middle half of pro games', () => {
    const lm = laneMatchup(TIDE, URSA)!;
    expect(laneStanding(lm.p25 - 1, lm)).toBe('worse');
    expect(laneStanding(lm.p25, lm)).toBe('typical');
    expect(laneStanding(lm.p75 + 1, lm)).toBe('better');
    expect(laneStanding(Number.NaN, lm)).toBeNull();
  });
});

describe('openDotaLaneFor: pro baseline & standing on parsed match 9091400302', () => {
  it('attaches pro lane baseline with standing=typical for Tidehunter vs Ursa, and standing=worse when gold drops', () => {
    const m = load('match9091400302.parsed.json');
    const lane = openDotaLaneFor(m, TIDE)!;
    expect(lane.lane).toBe('top');
    expect(lane.gold).toEqual([2986 + 1729, 3663 + 1776]);
    expect(lane.outcome).toBe('lost');
    expect(lane.baseline).toMatchObject({ hero: TIDE, vs: URSA, n: DATA.lane[TIDE][URSA][0], verdict: 'unfavoured', actual: -677, standing: 'typical' });

    const worse = structuredClone(m);
    worse.players[0].gold_t = worse.players[0].gold_t.map((g: number, i: number) => (i >= 10 ? g - 1500 : g));
    expect(openDotaLaneFor(worse, TIDE)!.baseline!.standing).toBe('worse');
  });

  it('returns null for an unparsed match (no per-minute gold)', () => {
    expect(openDotaLaneFor(load('match9091400302.unparsed.json'), TIDE)).toBeNull();
  });
});
