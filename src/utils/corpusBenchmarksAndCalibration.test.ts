import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  BENCHMARKS_SCHEMA,
  MIN_BENCHMARK_SAMPLE,
  aggregateBenchmarks,
  bracketGroupOf,
  checkupForHero,
  collectCohortSampleCounts,
  extractHeroBenchmarkSample,
  rankTierOfMatch,
  summarizeBenchmarkCoverage,
} from '../../lib/agent/benchmarks.js';
import { resolveRef } from '../../lib/agent/evidence.js';
import { createTraceBuilder } from '../../packages/review-engine/src/trace/build.js';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';
import { COVERAGE_SCHEMA, matchesBenchmarkPatch, parseBenchmarkArgs, runCorpusBenchmarks } from '../../scripts/corpus-benchmarks.mjs';
import { CheckupCardView } from '../agent/CheckupCard';

const fixtureTracePath = new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url);
const trace = linkHeroNames(JSON.parse(gunzipSync(readFileSync(fixtureTracePath)).toString()));
const match = JSON.parse(readFileSync(new URL('../fixtures/agent/match9100904020.scoreboard.json', import.meta.url), 'utf8'));

describe('PR-16 (#362): hero×position corpus benchmarks & strict sample gate', () => {
  it('extracts objective hero metrics on real fixture 9100904020 (parsed & legacy) and keeps missing trace sources strictly null', () => {
    // Legacy fixture without creep_kills and unparsed scoreboard: 10m LH/gold/idle/wards are honestly unknown (null), while big-item/fights are known
    const sample: any = extractHeroBenchmarkSample(trace, 'beastmaster', { match });
    expect(sample.error).toBeUndefined();
    expect(sample.hero).toBe('beastmaster');
    expect(sample.position).toBe(3);
    expect(sample.metrics.lh_10m).toBeNull();
    expect(sample.metrics.post_10m_idle_sec).toBeNull();
    expect(sample.metrics.obs_median_lifespan_s).toBeNull();
    expect(typeof sample.metrics.first_big_item_min).toBe('number');
    expect(typeof sample.metrics.fight_participation_rate).toBe('number');
    expect(sample.metrics.fight_participation_rate).toBeGreaterThanOrEqual(0);
    expect(sample.metrics.fight_participation_rate).toBeLessThanOrEqual(1);

    // With parsed match lh_t / gold_t per-minute arrays, 10:00 LH & gold are extracted accurately (even when hero roamed or trace lacks creep_kills)
    const parsedMatch = {
      ...match,
      players: match.players.map((p: any) => ({
        ...p,
        lane: p.hero_id === 38 ? 1 : 2,
        lane_role: p.hero_id === 38 ? 3 : 1,
        lh_t: Array.from({ length: 12 }, (_, m) => m * 5),
        gold_t: Array.from({ length: 12 }, (_, m) => m * 350),
        xp_t: Array.from({ length: 12 }, (_, m) => m * 400),
      })),
    };
    const parsedSample: any = extractHeroBenchmarkSample(trace, 'beastmaster', { match: parsedMatch });
    expect(parsedSample.metrics.lh_10m).toBe(50);
    expect(parsedSample.metrics.gold_10m).toBe(3500);

    // Trace with creep_kills + wards (+ matching item_ward_observer item_uses) extracts post_10m_idle_sec and obs_median_lifespan_s too
    const bmIdx = trace.heroes.findIndex((h: any) => h.key === 'beastmaster');
    const bmTeam = trace.heroes[bmIdx].team;
    const bmNpc = trace.names.indexOf(trace.heroes[bmIdx].npc);
    const names = [...trace.names];
    let obsItemIdx = names.indexOf('item_ward_observer');
    if (obsItemIdx < 0) { obsItemIdx = names.length; names.push('item_ward_observer'); }
    const tW1 = 200 + trace.t0;
    const tW2 = 500 + trace.t0;
    const enrichedTrace: any = {
      ...trace,
      names,
      creep_kills: [[100, bmNpc, 'l', 10, 500]],
      roshan_damage: [],
      smokes: [],
      item_uses: [...(trace.item_uses ?? []), [tW1, bmNpc, obsItemIdx], [tW2, bmNpc, obsItemIdx]],
      wards: [
        [tW1, tW1 + 240, bmTeam, 'o', 0, 0],
        [tW2, tW2 + 360, bmTeam, 'o', 100, 100],
      ],
    };
    const enrichedSample: any = extractHeroBenchmarkSample(enrichedTrace, 'beastmaster', { match: parsedMatch });
    expect(typeof enrichedSample.metrics.post_10m_idle_sec).toBe('number');
    expect(enrichedSample.metrics.obs_median_lifespan_s).toBe(300);

    // Completed observer present but item_uses missing -> wardPlacers returns undefined; must NOT throw and keeps obs_median_lifespan_s null
    const noItemUsesTrace: any = { ...enrichedTrace };
    delete noItemUsesTrace.item_uses;
    const noAttrSample: any = extractHeroBenchmarkSample(noItemUsesTrace, 'beastmaster', { match: parsedMatch });
    expect(noAttrSample.metrics.obs_median_lifespan_s).toBeNull();
    expect(noAttrSample.gaps).toContainEqual({ topic: 'obs_median_lifespan_s', reason: 'ward_placer_attribution_unavailable' });

    // Blanked position samples -> fight_participation_rate must stay strictly null (never victim-only 0.63)
    const blankPosTrace: any = {
      ...trace,
      states: trace.states.map((s: any) => ({ ...s, x: s.x.map(() => null), y: s.y.map(() => null) })),
    };
    const blankPosSample: any = extractHeroBenchmarkSample(blankPosTrace, 'beastmaster', { match: parsedMatch });
    expect(blankPosSample.metrics.fight_participation_rate).toBeNull();
    expect(blankPosSample.gaps).toContainEqual({ topic: 'fight_participation_rate', reason: 'missing_position_samples_for_fights' });

    // Blank / short trace: every derived metric without source data stays strictly null, never 0
    const b = createTraceBuilder();
    for (let t = 0; t <= 120; t += 1) {
      b.addState({ entity_kind: 'real_hero', t, hero: 'axe', team: 2, player_index: 0, x: 0, y: 0, hp: 1000, max_hp: 1000, mana: 400, level: 3, life_state: 0, abilities: [], items: [], controls: {} });
      b.addState({ entity_kind: 'real_hero', t, hero: 'lina', team: 3, player_index: 5, x: 500, y: 500, hp: 1000, max_hp: 1000, mana: 400, level: 3, life_state: 0, abilities: [], items: [], controls: {} });
    }
    const bare: any = b.finish({ match_id: 9601 });
    delete bare.deaths;
    delete bare.buildings;
    delete bare.wards;

    const bareSample: any = extractHeroBenchmarkSample(bare, 'axe', {});
    expect(bareSample.position).toBeNull();
    expect(bareSample.bracket).toBe('unknown');
    expect(bareSample.metrics).toEqual({
      lh_10m: null,
      gold_10m: null,
      first_big_item_min: null,
      post_10m_idle_sec: null,
      fight_participation_rate: null,
      obs_median_lifespan_s: null,
      gpm: null,
      xpm: null,
      post_10m_cs_per_min: null,
      deaths_total: null,
      key_item_timing_vs_bracket_median: null,
    });
    expect(bareSample.gaps.length).toBeGreaterThan(0);

    // Bracket classifier keeps unknown separate
    expect(rankTierOfMatch({ avg_rank_tier: 72 })).toBe(72);
    expect(bracketGroupOf({ avg_rank_tier: 32 })).toBe('under_40');
    expect(bracketGroupOf({ avg_rank_tier: 51 })).toBe('from_40_to_59');
    expect(bracketGroupOf({ avg_rank_tier: 72 })).toBe('from_60');
    expect(bracketGroupOf({})).toBe('unknown');
  });

  it('enforces MIN_BENCHMARK_SAMPLE (30) strictly in aggregateBenchmarks and checkupForHero / resolveRef', () => {
    const makeSample = (id: number, lh: number, idle: number, obs: number | null) => ({
      match_id: id,
      hero: 'beastmaster',
      position: 3,
      metrics: {
        lh_10m: lh,
        gold_10m: lh * 60,
        first_big_item_min: 14.5,
        post_10m_idle_sec: idle,
        fight_participation_rate: 0.72,
        obs_median_lifespan_s: obs,
      },
    });

    // 29 samples -> below MIN_BENCHMARK_SAMPLE (30) -> cohort omitted
    const below = aggregateBenchmarks(
      Array.from({ length: MIN_BENCHMARK_SAMPLE - 1 }, (_, i) => makeSample(1000 + i, 40 + i, 60 + i * 2, null)),
      { patch: '7.42', bracket: 'from_60', generated: '2026-11-29' },
    );
    expect(below.schema).toBe(BENCHMARKS_SCHEMA);
    expect(below.cohorts_emitted).toBe(0);
    expect(below.omitted_below_min_sample).toBe(1);

    // 30 samples -> emitted for metrics with >=30 values, while sparse obs_median_lifespan_s (n=5) stays omitted
    const atMin = aggregateBenchmarks(
      Array.from({ length: MIN_BENCHMARK_SAMPLE }, (_, i) => makeSample(2000 + i, 40 + i, 50 + i * 2, i < 5 ? 210 : null)),
      { patch: '7.42', bracket: 'from_60', generated: '2026-11-29' },
    );
    expect(atMin.cohorts_emitted).toBe(1);
    const cohort = atMin.cohorts['beastmaster:pos3'];
    expect(cohort.metrics.lh_10m.n).toBe(30);
    expect(cohort.metrics.lh_10m.p50).toBe(55);
    expect(cohort.metrics.obs_median_lifespan_s).toBeUndefined();

    // checkupForHero & resolveRef with null table -> graceful benchmark: null
    const noTable: any = resolveRef(trace, 'benchmark:beastmaster', { hero: 'beastmaster', lang: 'en', match, benchmarkTable: null });
    expect(noTable).not.toBeNull();
    expect(noTable.kind).toBe('benchmark');
    expect(noTable.record.cohort_found).toBe(false);
    expect(noTable.record.compared_metrics).toBe(0);
    expect(noTable.record.metrics.every((m: any) => m.benchmark === null && m.band === null)).toBe(true);

    // With valid >=30 cohort table matching beastmaster's inferred position (and parsed lh_t/gold_t)
    const parsedMatch = {
      ...match,
      players: match.players.map((p: any) => ({
        ...p,
        lane_role: p.hero_id === 38 ? 3 : 1,
        lh_t: Array.from({ length: 12 }, (_, m) => m * 5),
        gold_t: Array.from({ length: 12 }, (_, m) => m * 350),
        xp_t: Array.from({ length: 12 }, (_, m) => m * 400),
      })),
    };
    const inferredPos = noTable.record.position;
    const validTable = {
      ...atMin,
      cohorts: { [`beastmaster:pos${inferredPos}`]: { ...cohort, position: inferredPos } },
    };
    const withTable: any = resolveRef(trace, 'benchmark:beastmaster', { hero: 'beastmaster', lang: 'zh', match: parsedMatch, benchmarkTable: validTable });
    expect(withTable.record.cohort_found).toBe(true);
    expect(withTable.record.compared_metrics).toBeGreaterThanOrEqual(4);
    const lhRow = withTable.record.metrics.find((m: any) => m.key === 'lh_10m');
    expect(lhRow.value).toBe(50);
    expect(lhRow.benchmark.n).toBe(30);
    expect(['below_p25', 'p25_to_p50', 'p50_to_p75', 'above_p75']).toContain(lhRow.band);
    // Metric missing in cohort stays null
    expect(withTable.record.metrics.find((m: any) => m.key === 'obs_median_lifespan_s').benchmark).toBeNull();

    // Malformed table carrying n=12 below min_sample is still rejected
    const badTable = {
      ...validTable,
      cohorts: {
        [`beastmaster:pos${inferredPos}`]: {
          hero: 'beastmaster',
          position: inferredPos,
          games: 12,
          metrics: { lh_10m: { n: 12, p25: 40, p50: 50, p75: 60 } },
        },
      },
    };
    const rejected: any = checkupForHero(trace, { hero: 'beastmaster' }, { match, benchmarkTable: badTable });
    expect(rejected.metrics.find((m: any) => m.key === 'lh_10m').benchmark).toBeNull();
  });

  it('runs scripts/corpus-benchmarks.mjs and scripts/calibrate.mjs --by-bracket cleanly offline', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'corpus-bench-'));
    const tracesDir = join(dir, 'traces');
    const matchesDir = join(dir, 'matches');
    const outFile = join(dir, 'out', 'benchmarks.json');
    try {
      const { mkdirSync } = await import('node:fs');
      mkdirSync(tracesDir, { recursive: true });
      mkdirSync(matchesDir, { recursive: true });

      copyFileSync(fixtureTracePath, join(tracesDir, '9100904020.trace.json.gz'));
      // Duplicate uncompressed copy of the exact same match -> must be deduplicated, never double-counted
      writeFileSync(join(tracesDir, '9100904020.trace.json'), JSON.stringify(trace));
      writeFileSync(join(matchesDir, '9100904020.json'), JSON.stringify({ ...match, avg_rank_tier: 74 }));

      // Second copy with different match_id and NO match metadata -> stays in 'unknown' bracket
      const cloneTrace = { ...trace, match_id: 9100904021 };
      writeFileSync(join(tracesDir, '9100904021.trace.json.gz'), gzipSync(Buffer.from(JSON.stringify(cloneTrace))));

      const parsedArgs = parseBenchmarkArgs([tracesDir, '--matches', matchesDir, '--out', outFile, '--min-sample', '1', '--bracket', 'from_60', '--patch', '7.42']);
      expect(parsedArgs).not.toBeNull();
      const res = await runCorpusBenchmarks({ ...parsedArgs!, generated: '2026-11-29' });
      expect(res.readable_traces).toBe(3);
      expect(res.skipped_duplicate).toBe(1);
      expect(res.skipped_bracket).toBe(1); // unknown-rank trace excluded from from_60!
      expect(res.skipped_patch).toBe(0);
      expect(res.snapshot.games_scanned).toBe(1);
      expect(res.snapshot.cohorts_emitted).toBeGreaterThan(0);
      expect(res.snapshot.cohorts['beastmaster:pos3'].games).toBe(1);

      // Requesting a mismatched patch (--patch 7.41) filters out 7.42 games rather than mislabeling them
      const wrongPatch = await runCorpusBenchmarks({ dir: tracesDir, matches: matchesDir, minSample: 1, bracket: 'from_60', patch: '7.41', generated: '2026-11-29' });
      expect(wrongPatch.skipped_patch).toBe(1);
      expect(wrongPatch.snapshot.cohorts_emitted).toBe(0);

      const saved = JSON.parse(readFileSync(outFile, 'utf8'));
      expect(saved.schema).toBe(BENCHMARKS_SCHEMA);
      expect(saved.bracket).toBe('from_60');
      expect(saved.patch).toBe('7.42');

      // calibrate.mjs --by-bracket separates from_60 and unknown cleanly
      const rawCal = execFileSync(
        process.execPath,
        ['scripts/calibrate.mjs', tracesDir, '--by-bracket', '--matches', matchesDir, '--json'],
        { encoding: 'utf8' },
      );
      const cal = JSON.parse(rawCal);
      expect(cal.games).toBe(2);
      expect(cal.by_bracket.from_60.games).toBe(1);
      expect(cal.by_bracket.unknown.games).toBe(1);
      expect(cal.by_bracket.from_60.fights_with_a_winner).toBeGreaterThan(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);

  it('matchesBenchmarkPatch handles major patches (7.42 -> 7.42 + 7.42a), exact letter releases, and rollout boundaries honestly', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'corpus-bench-patch-'));
    const tracesDir = join(dir, 'traces');
    const matchesDir = join(dir, 'matches');
    try {
      const { mkdirSync } = await import('node:fs');
      mkdirSync(tracesDir, { recursive: true });
      mkdirSync(matchesDir, { recursive: true });

      const patch742BaseId = 9100904020;
      const patch742aId = 9111239590;
      const patch741fId = 9001500000;

      copyFileSync(fixtureTracePath, join(tracesDir, `${patch742BaseId}.trace.json.gz`));
      writeFileSync(join(matchesDir, `${patch742BaseId}.json`), JSON.stringify({ ...match, match_id: patch742BaseId, avg_rank_tier: 75 }));
      writeFileSync(
        join(tracesDir, `${patch742aId}.trace.json.gz`),
        gzipSync(Buffer.from(JSON.stringify({ ...trace, match_id: patch742aId }))),
      );
      writeFileSync(
        join(matchesDir, `${patch742aId}.json`),
        JSON.stringify({ ...match, match_id: patch742aId, patch: 61, start_time: Math.floor(Date.parse('2026-11-29T12:00:00Z') / 1000), avg_rank_tier: 75 }),
      );
      writeFileSync(
        join(tracesDir, `${patch741fId}.trace.json.gz`),
        gzipSync(Buffer.from(JSON.stringify({ ...trace, match_id: patch741fId }))),
      );
      writeFileSync(
        join(matchesDir, `${patch741fId}.json`),
        JSON.stringify({ ...match, match_id: patch741fId, patch: 60, start_time: Math.floor(Date.parse('2026-10-15T12:00:00Z') / 1000), avg_rank_tier: 75 }),
      );

      // Major patch (--patch 7.42) matches BOTH 7.42 and 7.42a games and excludes 7.41f
      const major742 = await runCorpusBenchmarks({ dir: tracesDir, matches: matchesDir, minSample: 1, bracket: 'from_60', patch: '7.42', generated: '2026-11-30' });
      expect(major742.snapshot.games_scanned).toBe(2);
      expect(major742.skipped_patch).toBe(1);

      // Exact letter release (--patch 7.42a) matches ONLY 7.42a and excludes 7.42 base & 7.41f
      const letter742a = await runCorpusBenchmarks({ dir: tracesDir, matches: matchesDir, minSample: 1, bracket: 'from_60', patch: '7.42a', generated: '2026-11-30' });
      expect(letter742a.snapshot.games_scanned).toBe(1);
      expect(letter742a.skipped_patch).toBe(2);

      // Rollout ambiguity boundary checks (Unknown is not false)
      // 7.41f -> 7.42 cross-major rollout window without match.patch stays unknown -> false for 7.42
      expect(matchesBenchmarkPatch(9095855377, null, '7.42')).toBe(false);
      // 7.42 -> 7.42a same-major letter rollout window without match.patch matches major 7.42, rejected for exact 7.42a
      expect(matchesBenchmarkPatch(9104435000, null, '7.42')).toBe(true);
      expect(matchesBenchmarkPatch(9104435000, null, '7.42a')).toBe(false);
      // Invalid --patch format rejected by parseBenchmarkArgs; uppercase normalized
      expect(parseBenchmarkArgs([tracesDir, '--patch', 'not-a-patch'])).toBeNull();
      expect(parseBenchmarkArgs([tracesDir, '--patch', '7.42A'])?.patch).toBe('7.42a');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);

  it('summarizeBenchmarkCoverage tracks top-hero readiness accurately and preserves nulls when data is missing', () => {
    // Unknown is not false: missing / null benchmark table must never fabricate 0s
    const unknownCov = summarizeBenchmarkCoverage(null);
    expect(unknownCov).toEqual({
      games_scanned: null,
      min_sample: MIN_BENCHMARK_SAMPLE,
      cohorts_ready: null,
      top_heroes_target: 40,
      top_heroes_ready: null,
      top_heroes_progress: null,
      source_breakdown: null,
    });

    const mk = (id: number, hero: string, position: number, lh: number | null = 50) => ({
      match_id: id,
      hero,
      position,
      metrics: {
        lh_10m: lh,
        gold_10m: lh == null ? null : lh * 65,
        first_big_item_min: lh == null ? null : 15.0,
        post_10m_idle_sec: null,
        fight_participation_rate: null,
        obs_median_lifespan_s: null,
      },
    });

    const samples = [
      // axe: 32 games at pos3 (ready) + 30 games at pos4 (also ready) -> 2 cohorts_ready, 1 hero ready (primary pos3)
      ...Array.from({ length: 32 }, (_, i) => mk(1000 + i, 'axe', 3, 45 + (i % 10))),
      ...Array.from({ length: 30 }, (_, i) => mk(2000 + i, 'axe', 4, 20 + (i % 5))),
      // pudge: 18 games at pos4 + 6 games at pos3 -> total 24, primary pos4, needs 12 more
      ...Array.from({ length: 18 }, (_, i) => mk(3000 + i, 'pudge', 4, 22 + (i % 5))),
      ...Array.from({ length: 6 }, (_, i) => mk(4000 + i, 'pudge', 3, 40 + i)),
      // lina: 35 games at pos2 but ALL metrics null -> NOT ready in table, samples=0, needed=30
      ...Array.from({ length: 35 }, (_, i) => mk(5000 + i, 'lina', 2, null)),
    ];

    const table = aggregateBenchmarks(samples, {
      minSample: MIN_BENCHMARK_SAMPLE,
      patch: '7.42',
      bracket: 'all',
      generated: '2026-11-30',
      sourceBreakdown: { pro: 40, public: 75, unknown: 6 },
    });
    const counts = collectCohortSampleCounts(samples);
    const cov = summarizeBenchmarkCoverage(table, {
      topHeroes: 2,
      minSample: MIN_BENCHMARK_SAMPLE,
      sampleCountsByCohort: counts,
    });

    expect(cov.games_scanned).toBe(121);
    expect(cov.cohorts_ready).toBe(2); // axe:pos3 + axe:pos4
    expect(cov.top_heroes_target).toBe(2);
    expect(cov.top_heroes_ready).toBe(1); // axe is ready; lina (35 games, 0 measurable) is NOT ready
    expect(cov.source_breakdown).toEqual({ pro: 40, public: 75, unknown: 6 });
    expect(cov.top_heroes_progress).toEqual([
      { hero: 'axe', primary_position: 3, samples: 32, needed: 0, ready: true },
      { hero: 'lina', primary_position: 2, samples: 0, needed: 30, ready: false },
    ]);

    // With topHeroes=40, pudge also appears in order of total observed appearances (62, 35, 24)
    const covAll = summarizeBenchmarkCoverage(table, {
      topHeroes: 40,
      minSample: MIN_BENCHMARK_SAMPLE,
      sampleCountsByCohort: counts,
    });
    expect(covAll.top_heroes_progress).toEqual([
      { hero: 'axe', primary_position: 3, samples: 32, needed: 0, ready: true },
      { hero: 'lina', primary_position: 2, samples: 0, needed: 30, ready: false },
      { hero: 'pudge', primary_position: 4, samples: 18, needed: 12, ready: false },
    ]);
  });

  it('distinguishes Turbo from other excluded modes without excluding unknown modes or changing metric counts', () => {
    const hero = { hero: 'axe', position: 3, metrics: { lh_10m: 44 } };
    const samples = [
      { ...hero, match_id: 1, standard_benchmarks_apply: null },
      { ...hero, match_id: 2, is_turbo: true, standard_benchmarks_apply: false },
      { ...hero, match_id: 3, game_mode: 23 },
      { ...hero, match_id: 4, game_mode: 22, standard_benchmarks_apply: false },
    ];
    const result: any = aggregateBenchmarks(samples, { minSample: 1 });
    expect(result.turbo_samples_skipped).toBe(2);
    expect(result.non_standard_samples_skipped).toBe(1);
    expect(result.games_scanned).toBe(1);
    expect(result.samples_scanned).toBe(1);
    expect(result.cohorts['axe:pos3'].metrics.lh_10m.n).toBe(1);
    expect(collectCohortSampleCounts(samples)['axe:pos3'].games).toBe(1);
  });

  it('counts only games represented in each benchmark snapshot and coverage report by source', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'corpus-bench-sources-'));
    try {
      const { mkdirSync } = await import('node:fs');
      const matches = join(dir, 'matches');
      const outDir = join(dir, 'out');
      const manifest = join(dir, 'manifest.json');
      mkdirSync(matches);
      const collected: Record<string, { source: string }> = {};
      const games = [
        [9100905101, 'public', 65, 22, 7],
        [9100905102, 'pro', 78, 1, 1], // practice lobby
        [9100905103, 'pro', 78, 22, 1], // same game mode as ranked, still practice
        [9100905104, 'public', 65, 23, 0], // Turbo
        [9100905105, 'pro', 35, 22, 7],
        [9100905106, 'public', 65, 22, 7], // readable trace without samples
      ] as const;
      for (const [match_id, source, avg_rank_tier, game_mode, lobby_type] of games) {
        const data = match_id === 9100905106 ? { heroes: [] } : trace;
        writeFileSync(join(dir, match_id + '.trace.json'), JSON.stringify({ ...data, match_id }));
        writeFileSync(join(matches, match_id + '.json'), JSON.stringify({ ...match, match_id, avg_rank_tier, game_mode, lobby_type }));
        collected[match_id] = { source };
      }
      writeFileSync(manifest, JSON.stringify({ collected }));
      const res: any = await runCorpusBenchmarks({ dir, matches, outDir, manifest });
      expect(res.readable_traces).toBe(6);
      for (const snapshot of [res.snapshot, res.coverage]) {
        expect(snapshot.source_breakdown).toEqual({ pro: 1, public: 1, unknown: 0 });
        expect(snapshot.games_scanned).toBe(2);
      }
      for (const snapshot of [res.from_60_snapshot, res.from_60_coverage]) {
        expect(snapshot.source_breakdown).toEqual({ pro: 0, public: 1, unknown: 0 });
        expect(snapshot.games_scanned).toBe(1);
      }
      for (const snapshot of [res.snapshot, res.from_60_snapshot]) {
        expect(snapshot.turbo_samples_skipped).toBe(10);
        expect(snapshot.non_standard_samples_skipped).toBe(20);
        expect(snapshot.samples_scanned).toBe(snapshot.games_scanned * 10);
        expect(snapshot.cohorts_emitted).toBe(0);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('supports --coverage, --manifest source breakdown, and --out-dir multi-snapshot generation compatible with checkupForHero & CheckupCardView', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'corpus-bench-cov-'));
    const tracesDir = join(dir, 'traces');
    const matchesDir = join(dir, 'matches');
    const outDir = join(dir, 'snapshots');
    const manifestPath = join(dir, 'manifest.json');
    try {
      const { mkdirSync } = await import('node:fs');
      mkdirSync(tracesDir, { recursive: true });
      mkdirSync(matchesDir, { recursive: true });

      const parsedMatchBase = {
        ...match,
        players: match.players.map((p: any) => ({
          ...p,
          lane_role: p.hero_id === 38 ? 3 : 1,
          lh_t: Array.from({ length: 12 }, (_, m) => m * 5),
          gold_t: Array.from({ length: 12 }, (_, m) => m * 350),
          xp_t: Array.from({ length: 12 }, (_, m) => m * 400),
        })),
      };

      // 3 distinct real traces: 1 pro (from_60), 1 public (from_60), 1 unknown-source (under_40)
      const proId = 9100905001;
      const pubId = 9100905002;
      const lowRankId = 9100905003;
      const fixtureGz = gzipSync(Buffer.from(JSON.stringify({ ...trace, match_id: proId })));
      writeFileSync(join(tracesDir, `${proId}.trace.json.gz`), fixtureGz);
      writeFileSync(join(matchesDir, `${proId}.json`), JSON.stringify({ ...parsedMatchBase, match_id: proId, avg_rank_tier: 78 }));

      writeFileSync(join(tracesDir, `${pubId}.trace.json.gz`), gzipSync(Buffer.from(JSON.stringify({ ...trace, match_id: pubId }))));
      writeFileSync(join(matchesDir, `${pubId}.json`), JSON.stringify({ ...parsedMatchBase, match_id: pubId, avg_rank_tier: 65 }));

      writeFileSync(join(tracesDir, `${lowRankId}.trace.json.gz`), gzipSync(Buffer.from(JSON.stringify({ ...trace, match_id: lowRankId }))));
      writeFileSync(join(matchesDir, `${lowRankId}.json`), JSON.stringify({ ...parsedMatchBase, match_id: lowRankId, avg_rank_tier: 35 }));

      writeFileSync(
        manifestPath,
        JSON.stringify({
          schema: 'dota2.ai/corpus-manifest@1',
          collected: {
            [String(proId)]: { match_id: proId, source: 'pro' },
            [String(pubId)]: { match_id: pubId, source: 'public' },
          },
        }, null, 2),
      );

      const parsed = parseBenchmarkArgs([
        tracesDir,
        '--matches', matchesDir,
        '--manifest', manifestPath,
        '--out-dir', outDir,
        '--min-sample', '2',
        '--coverage',
        '--json',
      ]);
      expect(parsed).not.toBeNull();
      expect(parsed!.coverage).toBe(true);
      expect(parsed!.manifest).toBe(manifestPath);
      expect(parsed!.outDir).toBe(outDir);

      const res: any = await runCorpusBenchmarks({ ...parsed!, generated: '2026-11-30' });
      expect(res.snapshot.schema).toBe(BENCHMARKS_SCHEMA);
      expect(res.snapshot.games_scanned).toBe(3);
      expect(res.snapshot.source_breakdown).toEqual({ pro: 1, public: 1, unknown: 1 });
      expect(res.coverage.games_scanned).toBe(3);
      expect(res.coverage.cohorts_ready).toBeGreaterThanOrEqual(1);
      expect(res.coverage.source_breakdown).toEqual({ pro: 1, public: 1, unknown: 1 });

      // Multi-snapshot --out-dir wrote benchmarks.json, benchmarks.from_60.json, and coverage.json in one pass
      const allSnap = JSON.parse(readFileSync(join(outDir, 'benchmarks.json'), 'utf8'));
      const from60Snap = JSON.parse(readFileSync(join(outDir, 'benchmarks.from_60.json'), 'utf8'));
      const covDoc = JSON.parse(readFileSync(join(outDir, 'coverage.json'), 'utf8'));

      expect(allSnap.schema).toBe(BENCHMARKS_SCHEMA);
      expect(allSnap.bracket).toBe('all');
      expect(allSnap.games_scanned).toBe(3);

      expect(from60Snap.schema).toBe(BENCHMARKS_SCHEMA);
      expect(from60Snap.bracket).toBe('from_60');
      expect(from60Snap.games_scanned).toBe(2);
      expect(from60Snap.source_breakdown).toEqual({ pro: 1, public: 1, unknown: 0 });
      expect(from60Snap.cohorts['beastmaster:pos3'].metrics.lh_10m.n).toBe(2);

      expect(covDoc.schema).toBe(COVERAGE_SCHEMA);
      expect(covDoc.top_heroes_ready).toBeGreaterThanOrEqual(1);
      expect(covDoc.from_60.games_scanned).toBe(2);
      expect(covDoc.from_60.source_breakdown).toEqual({ pro: 1, public: 1, unknown: 0 });

      // CLI --coverage --json emits valid dota2.ai/hero-role-benchmarks@1 snapshot with coverage progress
      const cliOut = execFileSync(
        process.execPath,
        ['scripts/corpus-benchmarks.mjs', tracesDir, '--matches', matchesDir, '--manifest', manifestPath, '--bracket', 'from_60', '--coverage', '--json'],
        { encoding: 'utf8' },
      );
      const cliJson = JSON.parse(cliOut);
      expect(cliJson.schema).toBe(BENCHMARKS_SCHEMA);
      expect(cliJson.cohorts_emitted).toBe(0); // Default min_sample=30 hides 2-game cohorts!
      expect(cliJson.coverage.games_scanned).toBe(2);
      expect(cliJson.coverage.top_heroes_ready).toBe(0);
      const bmProgress = cliJson.coverage.top_heroes_progress.find((h: any) => h.hero === 'beastmaster');
      expect(bmProgress).toEqual({ hero: 'beastmaster', primary_position: 3, samples: 2, needed: 28, ready: false });

      // Full >=30 sample snapshot from real extracted sample integrates seamlessly with checkupForHero & CheckupCardView
      const baseSample: any = extractHeroBenchmarkSample(trace, 'beastmaster', { match: parsedMatchBase });
      const thirtySamples = Array.from({ length: MIN_BENCHMARK_SAMPLE }, (_, i) => ({
        ...baseSample,
        match_id: 9100910000 + i,
      }));
      const fullSnap = aggregateBenchmarks(thirtySamples, {
        minSample: MIN_BENCHMARK_SAMPLE,
        patch: '7.42',
        bracket: 'from_60',
        generated: '2026-11-30',
        sourceBreakdown: { pro: 15, public: 15, unknown: 0 },
      });
      const fullCov = summarizeBenchmarkCoverage(fullSnap, {
        minSample: MIN_BENCHMARK_SAMPLE,
        sampleCountsByCohort: collectCohortSampleCounts(thirtySamples),
      });
      expect(fullCov.cohorts_ready).toBe(1);
      expect(fullCov.top_heroes_ready).toBe(1);
      expect(fullCov.source_breakdown).toEqual({ pro: 15, public: 15, unknown: 0 });

      const checkup: any = checkupForHero(trace, { hero: 'beastmaster' }, { match: parsedMatchBase, benchmarkTable: fullSnap });
      expect(checkup.cohort_found).toBe(true);
      expect(checkup.compared_metrics).toBeGreaterThanOrEqual(4);
      const cardHtml = renderToStaticMarkup(React.createElement(CheckupCardView, { record: checkup, lang: 'en' }));
      expect(cardHtml).toContain('Hero &amp; role checkup');
      expect(cardHtml).toContain('Ancient+');
      expect(cardHtml).toContain('n=30');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);
});
