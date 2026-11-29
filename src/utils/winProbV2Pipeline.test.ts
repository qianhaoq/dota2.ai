import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  FEATURES_V2,
  WIN_PROB_MODEL,
  WIN_PROB_SCHEMA_V2,
  aliveDiffAt,
  featuresOfV2,
  maxDecileCalibrationError,
  winProbability,
  winProbabilityAt,
  xpLeadOf,
} from '../../packages/review-engine/src/value/index.js';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';
import { evaluateV2Gate, fit, rowsOfV2, score } from '../../scripts/wp-train.mjs';
import { auditXpVsTraceLevels, levelFromXp } from '../../scripts/wp-audit-levels.mjs';

const trace = linkHeroNames(JSON.parse(gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString()));
const match = JSON.parse(readFileSync(new URL('../fixtures/agent/match9100904020.scoreboard.json', import.meta.url), 'utf8'));

describe('PR-18 (#357): win-probability v2 schema, fallback, and strict calibration gate', () => {
  const v2Model = {
    schema: WIN_PROB_SCHEMA_V2,
    features: FEATURES_V2,
    weights: [0.05, 0.12, 0.55, 0.22, -0.25, 0.08, 0.20, 0.18],
  };

  it('requires finite xp and alive_diff in [-5, 5] for v2 features (Unknown is not zero)', () => {
    expect(featuresOfV2({ minute: 20, gold: 4000, barracks: 1, xp: 3000, alive_diff: 2 })).toHaveLength(FEATURES_V2.length);
    expect(featuresOfV2({ minute: 20, gold: 4000, barracks: 1, xp: null, alive_diff: 2 })).toBeNull();
    expect(featuresOfV2({ minute: 20, gold: 4000, barracks: 1, xp: 3000, alive_diff: null })).toBeNull();
    expect(featuresOfV2({ minute: 20, gold: 4000, barracks: 1, xp: 3000, alive_diff: 6 })).toBeNull();
    expect(winProbability(v2Model, { minute: 20, gold: 4000, barracks: 1 })).toBeNull();

    const pAhead = winProbability(v2Model, { minute: 20, gold: 4000, barracks: 1, xp: 3000, alive_diff: 2 })!;
    const pDead = winProbability(v2Model, { minute: 20, gold: 4000, barracks: 1, xp: 3000, alive_diff: -2 })!;
    expect(pAhead).toBeGreaterThan(pDead);
  });

  it('reads aliveDiffAt & xpLeadOf strictly and falls back to wp.v1 when v2 features are unavailable', () => {
    const ad = aliveDiffAt(trace, 900);
    expect(Number.isInteger(ad)).toBe(true);
    expect(ad).toBeGreaterThanOrEqual(-5);
    expect(ad).toBeLessThanOrEqual(5);

    // Blanking one hero's alive samples makes aliveDiffAt strictly null (never treats missing hero as dead/alive)
    const missingAlive = {
      ...trace,
      states: trace.states.map((s: any, i: number) => (i === 0 ? { ...s, alive: s.alive.map(() => null) } : s)),
    };
    expect(aliveDiffAt(missingAlive, 900)).toBeNull();

    // Without radiant_xp_adv or trace.states[].xp, v2 fails closed without fallback and falls back cleanly with wp.v1
    expect(xpLeadOf(trace, { match })).toBeNull();
    const noFallback: any = winProbabilityAt(v2Model, trace, 900, { match });
    expect(noFallback).toEqual({ unknown: 'missing_v2_features' });

    const withFallback: any = winProbabilityAt(v2Model, trace, 900, { match }, undefined, WIN_PROB_MODEL);
    expect(withFallback.model_used).toBe('v1_fallback');
    expect(withFallback.radiant).toBeGreaterThan(0);
    expect(withFallback.radiant).toBeLessThan(1);

    // When radiant_xp_adv IS present on match, v2 scores directly
    const parsedMatch = { ...match, radiant_xp_adv: Array.from({ length: 45 }, (_, m) => m * 200) };
    expect(xpLeadOf(trace, { match: parsedMatch })?.source).toBe('match_record');
    const scoredV2: any = winProbabilityAt(v2Model, trace, 900, { match: parsedMatch }, undefined, WIN_PROB_MODEL);
    expect(scoredV2.model_used).toBe('v2');
    expect(typeof scoredV2.xp).toBe('number');
    expect(typeof scoredV2.alive_diff).toBe('number');
  });

  it('trains v2 rows cleanly and enforces both Brier improvement and <=3pp decile calibration gate', () => {
    const game = {
      id: 101,
      win: true,
      dur: 1200,
      gold: Array.from({ length: 21 }, (_, m) => m * 150),
      xp: Array.from({ length: 21 }, (_, m) => m * 120),
      alive_diff: Array.from({ length: 21 }, (_, m) => (m % 3 === 0 ? 1 : 0)),
      b: [[1199, 'npc_dota_badguys_fort']],
    };
    expect(rowsOfV2(game)).toHaveLength(20);
    // Missing alive_diff skips cleanly instead of zero-filling
    expect(rowsOfV2({ ...game, alive_diff: undefined })).toEqual([]);

    // Fit synthetic v2 data where xp & alive_diff matter
    let seed = 4242;
    const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
    const truth = [0.0, 0.15, 0.4, 0.4, -0.2, 0.12, 0.25, 0.35];
    const rows: [number[], number][] = [];
    for (let i = 0; i < 6000; i += 1) {
      const minute = 1 + Math.floor(rnd() * 40);
      const x = featuresOfV2({
        minute,
        gold: (rnd() - 0.5) * 8000,
        barracks: Math.round((rnd() - 0.5) * 2),
        xp: (rnd() - 0.5) * 6000,
        alive_diff: Math.round((rnd() - 0.5) * 6),
      })!;
      const p = 1 / (1 + Math.exp(-x.reduce((z, v, k) => z + v * truth[k], 0)));
      rows.push([x, rnd() < p ? 1 : 0]);
    }
    const wV1 = fit(rows, [0, 1, 2, 3, 4]);
    const wV2 = fit(rows);
    const sV1 = score(wV1, rows);
    const sV2 = score(wV2, rows);
    expect(sV2.brier).toBeLessThan(sV1.brier);

    const gatePass = evaluateV2Gate({ candidate: sV2, baselineBrier: sV1.brier });
    expect(gatePass.pass).toBe(true);
    expect(gatePass.brier_improved).toBe(true);
    expect(gatePass.calibration_ok).toBe(true);

    // Fails closed when decile error > 3pp even if Brier improved
    const badCal = { brier: 0.14, calibration: [{ rows: 100, mean_said: 0.65, radiant_won: 0.58 }] };
    expect(maxDecileCalibrationError(badCal.calibration)).toBe(0.07);
    const gateFailCal = evaluateV2Gate({ candidate: badCal, baselineBrier: 0.17 });
    expect(gateFailCal.pass).toBe(false);
    expect(gateFailCal.calibration_ok).toBe(false);

    // Fails closed when Brier did not beat baseline
    const gateFailBrier = evaluateV2Gate({ candidate: sV1, baselineBrier: sV1.brier });
    expect(gateFailBrier.pass).toBe(false);
    expect(gateFailBrier.brier_improved).toBe(false);
  });

  it('audits OpenDota xp_t against trace levels across clock offsets without hardcoded balance numbers', () => {
    const sampleTable = [0, 240, 640, 1160, 1760, 2440];
    expect(levelFromXp(0, sampleTable)).toBe(1);
    expect(levelFromXp(640, sampleTable)).toBe(3);
    expect(levelFromXp(2500, sampleTable)).toBe(6);

    const syntheticTrace = {
      t0: 0,
      n: 361,
      heroes: [{ key: 'axe', hero_id: 2, team: 2 }],
      states: [{
        // Level jumps at exact minute marks: 60s->Lv2, 120s->Lv3, 180s->Lv4
        level: Array.from({ length: 361 }, (_, s) => (s < 60 ? 1 : s < 120 ? 2 : s < 180 ? 3 : 4)),
      }],
    };
    const syntheticMatch = {
      players: [{ hero_id: 2, xp_t: [0, 250, 700, 1200] }],
    };
    const audit = auditXpVsTraceLevels(syntheticTrace, syntheticMatch, { xpTable: sampleTable, offsets: [-1, 0, 1] });
    expect(audit.pairs).toBe(3);
    expect(audit.by_offset['0'].rate).toBe(1);
    expect(audit.by_offset['-1'].rate).toBe(0); // catches 1-second timestamp skew!
    expect(audit.empirical_xp_by_level['2']).toEqual({ n: 1, min_xp: 250, max_xp: 250 });
  });
});
