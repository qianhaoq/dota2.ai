import { describe, expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { linkHeroNames } from '../../packages/review-engine/src/trace/build.js';
import { buildScoreboard, gameModeOf, TURBO_GAME_MODE } from '../../lib/agent/scoreboard.js';
import { synthesizeMatchFromScoreboard } from '../../packages/dsh/src/service.js';
import { buildMatchBrief } from '../../lib/agent/matchBrief.js';
import {
  BENCHMARKS_SCHEMA,
  aggregateBenchmarks,
  checkupForHero,
  collectCohortSampleCounts,
  extractHeroBenchmarkSample,
} from '../../lib/agent/benchmarks.js';
import { keyMoments } from '../../lib/agent/keyMoments.js';
import { buildCheck } from '../../lib/agent/situationTools.js';
import { laneReport, lineupTiming, proItemChoices } from '../../lib/agent/knowledgeTools.js';
import { reviewToolkit } from '../../lib/agent/review/toolkit.js';
import { resolveRef } from '../../lib/agent/evidence.js';
import { MatchHeroBanner } from '../agent/MatchHeroBanner';

const trace = linkHeroNames(
  JSON.parse(
    gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString(),
  ),
);
const rankedMatch = JSON.parse(
  readFileSync(new URL('../fixtures/agent/match9100904020.scoreboard.json', import.meta.url), 'utf8'),
);
const turboMatch = { ...rankedMatch, game_mode: TURBO_GAME_MODE };
const unknownModeMatch = (() => {
  const copy = { ...rankedMatch };
  delete copy.game_mode;
  return copy;
})();

const fakeBenchmarkTable = {
  schema: BENCHMARKS_SCHEMA,
  patch: '7.42',
  bracket: 'all',
  min_sample: 30,
  games_scanned: 100,
  generated: '2026-12-01',
  cohorts: {
    'beastmaster:pos3': {
      hero: 'beastmaster',
      position: 3,
      games: 50,
      metrics: {
        lh_10m: { n: 50, p25: 35, p50: 45, p75: 55 },
        gold_10m: { n: 50, p25: 2900, p50: 3400, p75: 3900 },
        first_big_item_min: { n: 50, p25: 13.5, p50: 15.5, p75: 17.5 },
        post_10m_idle_sec: { n: 50, p25: 60, p50: 90, p75: 130 },
        fight_participation_rate: { n: 50, p25: 0.45, p50: 0.6, p75: 0.75 },
        obs_median_lifespan_s: { n: 50, p25: 180, p50: 240, p75: 320 },
      },
    },
  },
};

describe('Turbo mode (game_mode=23) detection & standard-baseline isolation (#594)', () => {
  it('gameModeOf and buildScoreboard/synthesizeMatchFromScoreboard strictly preserve known modes and keep unknown null', () => {
    expect(gameModeOf(turboMatch)).toEqual({ game_mode: 23, is_turbo: true });
    expect(gameModeOf({ ...rankedMatch, game_mode: 22 })).toEqual({ game_mode: 22, is_turbo: false });
    // Unknown is not false: missing, null, or 0 (game_mode_unknown) must stay null.
    expect(gameModeOf(null)).toEqual({ game_mode: null, is_turbo: null });
    expect(gameModeOf(unknownModeMatch)).toEqual({ game_mode: null, is_turbo: null });
    expect(gameModeOf({ ...rankedMatch, game_mode: 0 })).toEqual({ game_mode: null, is_turbo: null });

    const turboBoard = buildScoreboard(turboMatch);
    expect(turboBoard.match.game_mode).toBe(23);
    expect(turboBoard.match.turbo).toBe(true);
    expect(synthesizeMatchFromScoreboard(turboBoard)?.game_mode).toBe(23);

    const rankedBoard = buildScoreboard({ ...rankedMatch, game_mode: 22 });
    expect(rankedBoard.match.game_mode).toBe(22);
    expect(rankedBoard.match.turbo).toBe(false);
    expect(synthesizeMatchFromScoreboard(rankedBoard)?.game_mode).toBe(22);

    const unknownBoard = buildScoreboard(unknownModeMatch);
    expect(unknownBoard.match.game_mode).toBeNull();
    expect(unknownBoard.match.turbo).toBe(false);
    expect(synthesizeMatchFromScoreboard(unknownBoard)?.game_mode).toBeUndefined();

    // Legacy cached scoreboard without game_mode field but turbo: true still synthesizes game_mode: 23.
    const legacyTurboBoard = { ...turboBoard, match: { ...turboBoard.match } };
    delete (legacyTurboBoard.match as any).game_mode;
    expect(synthesizeMatchFromScoreboard(legacyTurboBoard)?.game_mode).toBe(23);
  });

  it('buildMatchBrief exposes tri-state game_mode/is_turbo, flags Turbo gaps, and falls back to factual top_fights without wp.v1', () => {
    const turboBrief: any = buildMatchBrief(trace, 'beastmaster', { lang: 'zh', match: turboMatch });
    expect(turboBrief.game_mode).toBe(23);
    expect(turboBrief.is_turbo).toBe(true);
    expect(turboBrief.gaps).toContainEqual({
      topic: 'game_mode',
      reason: 'turbo_mode_accelerated_economy_xp_couriers_and_towers_standard_benchmarks_do_not_apply',
    });
    // Because keyMoments is disabled on Turbo, falling_stretch stays null while top_fights falls back to factual fights.
    expect(turboBrief.falling_stretch).toBeNull();
    expect(Array.isArray(turboBrief.top_fights)).toBe(true);
    expect(turboBrief.top_fights.length).toBeGreaterThan(0);
    expect(turboBrief.top_fights.length).toBeLessThanOrEqual(3);
    for (const f of turboBrief.top_fights) {
      expect(resolveRef(trace, f.ref, { hero: 'beastmaster', lang: 'zh', match: turboMatch })).toBeTruthy();
      expect(f).not.toHaveProperty('my_team_win_chance_before');
    }

    const rankedBrief: any = buildMatchBrief(trace, 'beastmaster', { lang: 'en', match: { ...rankedMatch, game_mode: 22 } });
    expect(rankedBrief.game_mode).toBe(22);
    expect(rankedBrief.is_turbo).toBe(false);
    expect(rankedBrief.gaps.some((g: any) => g.topic === 'game_mode')).toBe(false);

    const unknownBrief: any = buildMatchBrief(trace, 'beastmaster', { lang: 'en', match: unknownModeMatch });
    expect(unknownBrief.game_mode).toBeNull();
    expect(unknownBrief.is_turbo).toBeNull();
    expect(unknownBrief.gaps).toContainEqual({ topic: 'game_mode', reason: 'game_mode_not_in_match_record' });
  });

  it('isolates Turbo from ranked corpus benchmarks (aggregateBenchmarks, collectCohortSampleCounts, checkupForHero)', () => {
    const turboSample: any = extractHeroBenchmarkSample(trace, 'beastmaster', { match: turboMatch });
    expect(turboSample.game_mode).toBe(23);
    expect(turboSample.is_turbo).toBe(true);

    const normalSample: any = extractHeroBenchmarkSample(trace, 'beastmaster', { match: { ...rankedMatch, game_mode: 22 } });
    expect(normalSample.game_mode).toBe(22);
    expect(normalSample.is_turbo).toBe(false);

    const turboSamples = Array.from({ length: 35 }, (_, i) => ({
      ...turboSample,
      match_id: 9900000000 + i,
    }));
    const agg = aggregateBenchmarks(turboSamples, { minSample: 30 });
    expect(agg.cohorts_emitted).toBe(0);
    expect(agg.samples_with_position).toBe(0);
    expect(agg.turbo_samples_skipped).toBe(35);
    expect(collectCohortSampleCounts(turboSamples)).toEqual({});

    // checkupForHero preserves player's raw values on Turbo, nulls all benchmark/band comparisons, and explains via gap.
    const turboCheckup: any = checkupForHero(trace, { hero: 'beastmaster' }, { match: turboMatch, benchmarkTable: fakeBenchmarkTable });
    expect(turboCheckup.is_turbo).toBe(true);
    expect(turboCheckup.game_mode).toBe(23);
    expect(turboCheckup.cohort_found).toBe(false);
    expect(turboCheckup.compared_metrics).toBe(0);
    expect(turboCheckup.benchmark_source).toBeNull();
    expect(turboCheckup.metrics.every((m: any) => m.benchmark === null && m.band === null)).toBe(true);
    expect(turboCheckup.metrics.some((m: any) => m.value != null)).toBe(true);
    expect(turboCheckup.gaps).toContainEqual({
      topic: 'benchmarks',
      reason: 'turbo_mode_not_comparable_to_ranked_benchmarks',
    });

    // Standard ranked game with the same table DOES get benchmark comparisons.
    const rankedCheckup: any = checkupForHero(
      trace,
      { hero: 'beastmaster' },
      { match: { ...rankedMatch, game_mode: 22 }, benchmarkTable: fakeBenchmarkTable },
    );
    expect(rankedCheckup.is_turbo).toBe(false);
    expect(rankedCheckup.cohort_found).toBe(true);
    expect(rankedCheckup.compared_metrics).toBeGreaterThan(0);
  });

  it('disables ranked wp.v1 keyMoments on Turbo and flags Turbo gaps in buildCheck, proItemChoices, laneReport, lineupTiming, and reviewToolkit', () => {
    const km: any = keyMoments(trace, { hero: 'beastmaster' }, { match: turboMatch });
    expect(km.read).toBe(false);
    expect(km.is_turbo).toBe(true);
    expect(km.gaps).toContainEqual({ topic: 'key_moments', reason: 'turbo_mode_outside_ranked_wp_model' });

    const build: any = buildCheck(trace, { hero: 'beastmaster', detail: 'brief' }, { match: turboMatch, lang: 'en' });
    expect(build.is_turbo).toBe(true);
    expect(build.gaps.some((g: any) => g.topic === 'turbo_mode_baselines')).toBe(true);

    const pro: any = proItemChoices(trace, { hero: 'beastmaster' }, { match: turboMatch, lang: 'en' });
    expect(pro.is_turbo).toBe(true);
    expect(pro.gaps.some((g: any) => g.topic === 'turbo_mode_baselines')).toBe(true);

    const lane: any = laneReport(trace, { hero: 'beastmaster' }, { match: turboMatch, lang: 'en' });
    expect(lane.is_turbo).toBe(true);
    expect(lane.gaps.some((g: any) => g.topic === 'turbo_mode_baselines')).toBe(true);

    const timing: any = lineupTiming(trace, {}, { match: turboMatch, perspective: 'beastmaster', lang: 'en' });
    expect(timing.is_turbo).toBe(true);
    expect(timing.gaps.some((g: any) => g.topic === 'turbo_mode_baselines')).toBe(true);

    const tkTurbo = reviewToolkit({ trace, hero: 'beastmaster', lang: 'zh', match: turboMatch });
    expect(tkTurbo?.context).toMatchObject({ game_mode: 23, is_turbo: true });

    const tkUnknown = reviewToolkit({ trace, hero: 'beastmaster', lang: 'en', match: unknownModeMatch });
    expect(tkUnknown?.context).not.toHaveProperty('game_mode');
    expect(tkUnknown?.context).not.toHaveProperty('is_turbo');
  });

  it('renders a distinct Turbo badge with trilingual tooltip in MatchHeroBanner', () => {
    const turboBoard = buildScoreboard(turboMatch);
    const rankedBoard = buildScoreboard({ ...rankedMatch, game_mode: 22 });

    const zhHtml = renderToStaticMarkup(
      React.createElement(MatchHeroBanner, {
        matchId: '9100904020',
        lang: 'zh',
        hero: null,
        roster: [],
        board: turboBoard as any,
        onPickHero: () => {},
      }),
    );
    expect(zhHtml).toContain('is-turbo');
    expect(zhHtml).toContain('加速模式 · 不套用天梯标尺');

    const enHtml = renderToStaticMarkup(
      React.createElement(MatchHeroBanner, {
        matchId: '9100904020',
        lang: 'en',
        hero: null,
        roster: [],
        board: turboBoard as any,
        onPickHero: () => {},
      }),
    );
    expect(enHtml).toContain('Turbo · no standard baselines');

    const rankedHtml = renderToStaticMarkup(
      React.createElement(MatchHeroBanner, {
        matchId: '9100904020',
        lang: 'en',
        hero: null,
        roster: [],
        board: rankedBoard as any,
        onPickHero: () => {},
      }),
    );
    expect(rankedHtml).not.toContain('is-turbo');
    expect(rankedHtml).toContain('All Pick');
  });
});
