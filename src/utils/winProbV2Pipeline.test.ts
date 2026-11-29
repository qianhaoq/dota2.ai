import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  FEATURES_V2,
  WIN_PROB_MODEL,
  WIN_PROB_SCHEMA_V2,
  aliveDiffAt,
  aliveDiffSeriesFromTrace,
  featuresOfV2,
  maxDecileCalibrationError,
  winProbability,
  winProbabilityAt,
  xpLeadOf,
} from '../../packages/review-engine/src/value/index.js';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';
import { enrichGameWithTrace, evaluateV2Gate, fit, rowsOfV2, score } from '../../scripts/wp-train.mjs';
import { auditXpVsTraceLevels, levelFromXp } from '../../scripts/wp-audit-levels.mjs';

const rawTrace = JSON.parse(gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString());
const trace = linkHeroNames(rawTrace);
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
    expect(maxDecileCalibrationError(badCal.calibration)).toBeCloseTo(0.07, 10);
    const gateFailCal = evaluateV2Gate({ candidate: badCal, baselineBrier: 0.17 });
    expect(gateFailCal.pass).toBe(false);
    expect(gateFailCal.calibration_ok).toBe(false);

    // Evaluates UNROUNDED Brier & decile means (never lets rounding sneak a 0.0304 error past 0.03!)
    const roundedSneak = {
      brier: 0.14,
      raw_brier: 0.14,
      calibration: [{ rows: 200, mean_said: 0.63, radiant_won: 0.6, mean_said_raw: 0.6304, radiant_won_raw: 0.6 }],
    };
    expect(maxDecileCalibrationError(roundedSneak.calibration)).toBeCloseTo(0.0304, 10);
    const sneakGate = evaluateV2Gate({ candidate: roundedSneak, baselineBrier: 0.17 });
    expect(sneakGate.pass).toBe(false);
    expect(sneakGate.calibration_ok).toBe(false);

    const brierSneak = {
      brier: 0.1749,
      raw_brier: 0.17494,
      calibration: [{ rows: 200, mean_said: 0.5, radiant_won: 0.5, mean_said_raw: 0.5, radiant_won_raw: 0.5 }],
    };
    expect(evaluateV2Gate({ candidate: brierSneak, baselineBrier: 0.1749 }).brier_improved).toBe(false);

    // Fails closed when Brier did not beat baseline
    const gateFailBrier = evaluateV2Gate({ candidate: sV1, baselineBrier: sV1.raw_brier! });
    expect(gateFailBrier.pass).toBe(false);
    expect(gateFailBrier.brier_improved).toBe(false);
  });

  it('enriches wp-collect games with trace alive_diff and enforces 200-game floor + metadata on usable v2 games only', () => {
    const series = aliveDiffSeriesFromTrace(trace);
    expect(Array.isArray(series)).toBe(true);
    expect(series!.length).toBeGreaterThan(20);
    expect(series!.filter((v) => v != null).every((v) => v! >= -5 && v! <= 5)).toBe(true);

    const baseGame = {
      id: 9100904020,
      win: true,
      dur: 1500,
      lobby: 7,
      mode: 22,
      patch: 61,
      rank: 52,
      leaver: false,
      gold: Array.from({ length: 26 }, (_, m) => m * 150),
      xp: Array.from({ length: 26 }, (_, m) => m * 120),
      b: [[1499, 'npc_dota_badguys_fort']],
    };
    const enriched = enrichGameWithTrace(baseGame, rawTrace);
    expect(Array.isArray(enriched.alive_diff)).toBe(true);
    expect(rowsOfV2(enriched).length).toBeGreaterThan(15);

    // Blanked trace does NOT synthesize or zero-fill alive_diff
    const badTrace = { ...rawTrace, states: rawTrace.states.map((s: any, i: number) => (i === 0 ? { ...s, alive: s.alive.map(() => null) } : s)) };
    expect(enrichGameWithTrace(baseGame, badTrace).alive_diff).toBeUndefined();

    // End-to-end CLI verification on temporary corpus
    const dir = mkdtempSync(join(tmpdir(), 'wp-v2-cli-'));
    try {
      const dataA = join(dir, 'dataA');
      const tracesA = join(dir, 'tracesA');
      const dataB = join(dir, 'dataB');
      const tracesB = join(dir, 'tracesB');
      const outPath = join(dir, 'wp.v2.json');
      mkdirSync(dataA, { recursive: true });
      mkdirSync(tracesA, { recursive: true });
      mkdirSync(dataB, { recursive: true });
      mkdirSync(tracesB, { recursive: true });

      let seed = 9001;
      const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
      const makeSyntheticTrace = (aliveByMin: number[]) => ({
        t0: 0,
        n: (aliveByMin.length - 1) * 60 + 1,
        heroes: Array.from({ length: 10 }, (_, h) => ({ key: `hero_${h}`, team: h < 5 ? 2 : 3 })),
        states: Array.from({ length: 10 }, (_, h) => {
          const alive = new Array((aliveByMin.length - 1) * 60 + 1).fill(1);
          for (let m = 0; m < aliveByMin.length; m += 1) {
            const diff = aliveByMin[m];
            if (diff > 0 && h >= 5 && h < 5 + diff) alive[m * 60] = 0;
            if (diff < 0 && h < -diff) alive[m * 60] = 0;
          }
          return { alive };
        }),
      });
      const makeGames = (total: number, withTraceCount: number) => {
        const specs: { id: number; gold: number[]; xp: number[]; aliveByMin: number[]; p: number; hasTrace: boolean; mins: number }[] = [];
        const simpleTruth = [0.0, 0.10, 0.10, 0.0, 0.0, 0.10, 0.10, 0.28];
        for (let i = 0; i < total; i += 1) {
          const id = 9_500_000_000 + i;
          const mins = 1;
          const gVal = Math.round((rnd() - 0.5) * 2400);
          const xpVal = Math.round((rnd() - 0.5) * 2400);
          const aVal = Math.floor(rnd() * 3) - 1; // -1, 0, +1
          const gold = [0, gVal];
          const xp = [0, xpVal];
          const aliveByMin = [0, aVal];
          const xAt1 = featuresOfV2({ minute: 1, gold: gVal, barracks: 0, xp: xpVal, alive_diff: aVal })!;
          const p = 1 / (1 + Math.exp(-xAt1.reduce((z, v, k) => z + v * simpleTruth[k], 0)));
          specs.push({ id, gold, xp, aliveByMin, p, hasTrace: i < withTraceCount, mins });
        }
        // Stratify outcomes across the usable (trace-backed) games per fold so every populated decile stays < 3pp
        const winById = new Map<number, boolean>();
        for (let f = 0; f < 5; f += 1) {
          const inFold = specs
            .filter((s) => s.hasTrace && Math.floor((((s.id * 2654435761) % 4294967296) / 4294967296) * 5) === f)
            .sort((a, b) => a.p - b.p);
          let acc = 0.5;
          for (const s of inFold) {
            acc += s.p;
            const w = acc >= 1;
            if (w) acc -= 1;
            winById.set(s.id, w);
          }
        }
        const lines: string[] = [];
        const traces: [number, any][] = [];
        for (const s of specs) {
          const win = winById.get(s.id) ?? (s.p >= 0.5);
          lines.push(JSON.stringify({
            id: s.id,
            win,
            dur: s.mins * 60 + 10,
            lobby: 7,
            mode: 22,
            patch: s.hasTrace ? 61 : 99,
            rank: s.hasTrace ? 50 : 10,
            leaver: false,
            gold: s.gold,
            xp: s.xp,
            b: [[s.mins * 60 + 9, win ? 'npc_dota_badguys_fort' : 'npc_dota_goodguys_fort']],
          }));
          if (s.hasTrace) traces.push([s.id, makeSyntheticTrace(s.aliveByMin)]);
        }
        return { lines, traces };
      };

      // Case A: 210 clean games, only 10 with traces -> MUST exit 3 (<200 usable v2 games)
      const setA = makeGames(210, 10);
      writeFileSync(join(dataA, 'games.jsonl'), `${setA.lines.join('\n')}\n`);
      for (const [id, tr] of setA.traces) writeFileSync(join(tracesA, `${id}.trace.json`), JSON.stringify(tr));
      let exitCodeA = 0;
      try {
        execFileSync(process.execPath, ['scripts/wp-train.mjs', '--data', dataA, '--traces', tracesA, '--schema', 'v2'], { stdio: 'pipe' });
      } catch (err: any) {
        exitCodeA = err.status;
      }
      expect(exitCodeA).toBe(3);

      // Case B: 620 clean games, 600 enriched via --traces, 20 without traces (patch 99 / rank 10)
      const setB = makeGames(620, 600);
      writeFileSync(join(dataB, 'games.jsonl'), `${setB.lines.join('\n')}\n`);
      for (const [id, tr] of setB.traces) writeFileSync(join(tracesB, `${id}.trace.json`), JSON.stringify(tr));
      const stdoutB = execFileSync(
        process.execPath,
        ['scripts/wp-train.mjs', '--data', dataB, '--traces', tracesB, '--schema', 'v2', '--out', outPath],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
      );
      expect(stdoutB).toContain('20 without usable v2 rows left out');
      expect(stdoutB).toContain('; 600 games / 600 rows, 5 parts');

      const written = JSON.parse(readFileSync(outPath, 'utf8'));
      expect(written.schema).toBe(WIN_PROB_SCHEMA_V2);
      expect(written.data.games_fitted_on).toBe(600);
      expect(written.data.left_out_without_v2_features).toBe(20);
      expect(written.data.opendota_patch_ids).toEqual([61]);
      expect(written.data.games_by_rank).toEqual({ under_40: 0, from_40_to_59: 600, from_60: 0, not_known: 0 });
      expect(written.data.match_ids).toEqual([9_500_000_000, 9_500_000_599]);
      expect(written.cross_validated.v2_gate.pass).toBe(true);
      expect(written.cross_validated.calibration.every((b: any) => !('mean_said_raw' in b) && !('radiant_won_raw' in b))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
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
