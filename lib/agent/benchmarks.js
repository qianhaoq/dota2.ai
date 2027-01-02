/**
 * Hero × position corpus benchmark engine (#362, PR-16).
 *
 * Pure & deterministic (except optional `loadDefaultBenchmarks` snapshot reader):
 * - Extracts 6 objective per-hero replay metrics strictly honoring "Unknown is not false":
 *   missing trace fields or games too short for a metric stay `null` + `gaps`, never `0`.
 * - Aggregates per `(hero, position 1..5)` percentiles (`p25 / p50 / p75 / n`), refusing to emit
 *   any metric with fewer than `MIN_BENCHMARK_SAMPLE` (30) samples.
 * - Evaluates one hero in one match against a benchmark table (`checkupForHero` -> `benchmark:<hero>`),
 *   returning factual quartile bands without judgment.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  fightParticipation,
  heroStateAt,
  itemTimeline,
  linkHeroNames,
  matchFights,
  realDeaths,
} from '../../packages/review-engine/src/trace/index.js';
import { HEROES_BY_KEY } from '../../packages/review-engine/src/staticHeroes.js';
import { ALWAYS_KEY_ITEMS, KEY_ITEM_MIN_COST } from '../data/reference/knowledge.js';
import { allBracketsItemsFor, bracketItemsFor } from '../data/reference/bracketItems.js';
import { reviewBracket } from '../data/reference/matchupsRank.js';
import { isBigItemIn, patchForGame } from './patchData.js';
import { laneReport } from './knowledgeTools.js';
import { farmReport } from './farmReport.js';
import { wardPlacers } from './wardReport.js';
import { roleFromReplay } from './roleFromReplay.js';
import { TURBO_GAME_MODE, classifyMatchType, gameModeOf } from './scoreboard.js';

export const BENCHMARKS_SCHEMA = 'dota2.ai/hero-role-benchmarks@1';
export const MIN_BENCHMARK_SAMPLE = 30;
export const MIN_FIGHTS_FOR_PARTICIPATION = 3;
export const MIN_OBS_FOR_MEDIAN = 2;

export const BENCHMARK_METRICS = Object.freeze([
  'lh_10m',
  'gold_10m',
  'first_big_item_min',
  'post_10m_idle_sec',
  'fight_participation_rate',
  'obs_median_lifespan_s',
  'gpm',
  'xpm',
  'post_10m_cs_per_min',
  'deaths_total',
  'key_item_timing_vs_bracket_median',
]);

/** Whether higher or lower values are generally favourable — UI display metadata only, not a verdict. */
export const METRIC_DIRECTION = Object.freeze({
  lh_10m: 'higher',
  gold_10m: 'higher',
  first_big_item_min: 'lower',
  post_10m_idle_sec: 'lower',
  fight_participation_rate: 'higher',
  obs_median_lifespan_s: 'higher',
  gpm: 'higher',
  xpm: 'higher',
  post_10m_cs_per_min: 'higher',
  deaths_total: 'lower',
  key_item_timing_vs_bracket_median: 'lower',
});

export const BRACKET_GROUPS = Object.freeze(['under_40', 'from_40_to_59', 'from_60', 'unknown']);

const round1 = (n) => Math.round(n * 10) / 10;
const round2 = (n) => Math.round(n * 100) / 100;
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

function roundMetric(metric, n) {
  if (!isNum(n)) return null;
  if (metric === 'fight_participation_rate') return round2(n);
  if (metric === 'first_big_item_min' || metric === 'post_10m_cs_per_min' || metric === 'key_item_timing_vs_bracket_median') return round1(n);
  return Math.round(n);
}

/** Linear-interpolation percentile over a sorted non-empty numeric array. */
export function quantileSorted(sorted, q) {
  if (!sorted.length) return null;
  if (sorted.length === 1) return sorted[0];
  const idx = (sorted.length - 1) * q;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

/**
 * Extract average numeric OpenDota `rank_tier` from a match record or trace, or null when unknown.
 * @param {any} [match]
 * @param {any} [trace]
 */
export function rankTierOfMatch(match = null, trace = null) {
  const direct = match?.avg_rank_tier ?? match?.rank_tier ?? trace?.rank_tier;
  if (isNum(direct) && direct > 0) return direct;
  if (Array.isArray(match?.players)) {
    const tiers = match.players.map((p) => p?.rank_tier).filter((v) => isNum(v) && v > 0);
    if (tiers.length >= 3) return round1(tiers.reduce((a, b) => a + b, 0) / tiers.length);
  }
  return null;
}

/** Map OpenDota `rank_tier` into wp.v1 bracket groups; missing/invalid stays `'unknown'`. */
export function bracketGroupOf(rankOrMatch, trace = null) {
  const tier = isNum(rankOrMatch)
    ? (rankOrMatch > 0 ? rankOrMatch : null)
    : rankTierOfMatch(rankOrMatch, trace);
  if (tier == null) return 'unknown';
  if (tier < 40) return 'under_40';
  if (tier < 60) return 'from_40_to_59';
  return 'from_60';
}

/**
 * Resolve 1–5 position for `heroKey` using replay inference (with optional match scoreboard).
 * Unknown stays `null`, never guessed.
 */
function resolveHeroPosition(trace, heroKey, match = null) {
  const r = roleFromReplay(trace, heroKey, match);
  if (Number.isInteger(r?.pos) && r.pos >= 1 && r.pos <= 5) {
    return { pos: r.pos, kind: r.kind ?? (r.pos <= 3 ? 'core' : 'support'), source: r.source ?? 'replay', gaps: [] };
  }
  return { pos: null, kind: null, source: null, gaps: r?.gaps ?? ['role_not_established'] };
}

/**
 * Extract the 6 objective benchmark metrics for one hero in one parsed replay trace.
 * @param {any} rawTrace
 * @param {string} heroKey
 * @param {{ match?: any }} [ctx]
 */
export function extractHeroBenchmarkSample(rawTrace, heroKey, ctx = {}) {
  const trace = rawTrace ? linkHeroNames(rawTrace) : null;
  const slug = String(heroKey ?? '').trim().toLowerCase();
  const heroIdx = Array.isArray(trace?.heroes) ? trace.heroes.findIndex((h) => h.key === slug) : -1;
  if (!trace || heroIdx < 0) {
    return { error: 'unknown_hero', heroes: Array.isArray(trace?.heroes) ? trace.heroes.map((h) => h.key) : [] };
  }
  const match = ctx.match ?? null;
  const gaps = [];
  const role = resolveHeroPosition(trace, slug, match);
  if (role.pos == null) gaps.push({ topic: 'position', reason: role.gaps[0] ?? 'role_not_established' });

  const endSec = isNum(trace.t0) && isNum(trace.n) ? trace.t0 + trace.n - 1 : 0;
  const pd = patchForGame(trace.match_id, match);
  const matchHeroId = trace.heroes[heroIdx]?.hero_id ?? HEROES_BY_KEY.get(slug)?.id ?? null;
  const matchPlayer = Array.isArray(match?.players) && matchHeroId != null
    ? match.players.find((p) => p?.hero_id === matchHeroId) ?? null
    : null;
  const myNpc = Array.isArray(trace.names) ? trace.names.indexOf(trace.heroes[heroIdx]?.npc) : -1;

  // 1 & 2. 10:00 last hits and 10:00 gold (only when game reached 10:00)
  let lh10m = null;
  let gold10m = null;
  if (endSec >= 600) {
    const lr = laneReport(trace, { hero: slug }, { match });
    const lrLh = lr?.last_hits_at_10_00?.[slug];
    const mpLh = Array.isArray(matchPlayer?.lh_t) ? matchPlayer.lh_t[10] : null;
    if (isNum(lrLh)) lh10m = Math.round(lrLh);
    else if (isNum(mpLh)) lh10m = Math.round(mpLh);
    else gaps.push({ topic: 'lh_10m', reason: 'no_10m_last_hits_in_trace' });

    const lrGold = lr?.gold_at_10_00?.[slug];
    const mpGold = Array.isArray(matchPlayer?.gold_t) ? matchPlayer.gold_t[10] : null;
    if (isNum(lrGold)) gold10m = Math.round(lrGold);
    else if (isNum(mpGold)) gold10m = Math.round(mpGold);
    else gaps.push({ topic: 'gold_10m', reason: 'no_10m_gold_in_trace' });
  } else {
    gaps.push({ topic: 'laning_10m', reason: 'game_shorter_than_10m' });
  }

  // 3. First big item minute
  let firstBigItemMin = null;
  let bigItems = [];
  const tl = itemTimeline(trace, { hero: slug }, { match, perspective: slug, patchItems: pd.items });
  if (Array.isArray(tl?.items)) {
    bigItems = tl.items
      .filter((i) => isBigItemIn(pd, i.item, { minCost: KEY_ITEM_MIN_COST, always: ALWAYS_KEY_ITEMS }) && isNum(i.first_held?.t))
      .sort((a, b) => a.first_held.t - b.first_held.t);
    if (bigItems.length > 0) firstBigItemMin = round1(bigItems[0].first_held.t / 60);
    else gaps.push({ topic: 'first_big_item_min', reason: 'no_big_item_held' });
  } else {
    gaps.push({ topic: 'first_big_item_min', reason: 'no_item_timeline_in_trace' });
  }

  // 4. Post-10:00 idle seconds (requires buildings & deaths arrays + >= 10m game)
  let post10mIdleSec = null;
  if (endSec >= 600 && Array.isArray(trace.buildings) && Array.isArray(trace.deaths)) {
    const fr = farmReport(trace, { hero: slug }, { match });
    if (isNum(fr?.my_idle_stretches_after_10_00?.total_seconds)) {
      post10mIdleSec = Math.round(fr.my_idle_stretches_after_10_00.total_seconds);
    } else {
      gaps.push({ topic: 'post_10m_idle_sec', reason: 'idle_stretches_not_readable' });
    }
  } else {
    gaps.push({ topic: 'post_10m_idle_sec', reason: endSec < 600 ? 'game_shorter_than_10m' : 'missing_trace_buildings_or_deaths' });
  }

  // 5. Fight participation rate (requires deaths, states with valid position coverage, damage, and >= 3 fights)
  let fightParticipationRate = null;
  if (Array.isArray(trace.deaths) && Array.isArray(trace.states) && Array.isArray(trace.damage)) {
    const fights = matchFights(trace);
    if (fights.length >= MIN_FIGHTS_FOR_PARTICIPATION) {
      let measurable = 0;
      let inCount = 0;
      for (const f of fights) {
        const fp = fightParticipation(trace, f);
        const meSampled = heroStateAt(trace, heroIdx, Math.floor(f.from)).known;
        if (!fp.spots.length || !meSampled) continue;
        measurable += 1;
        if (fp.took_part.has(heroIdx)) inCount += 1;
      }
      if (measurable >= MIN_FIGHTS_FOR_PARTICIPATION && measurable / fights.length >= 0.8) {
        fightParticipationRate = round2(inCount / measurable);
      } else {
        gaps.push({ topic: 'fight_participation_rate', reason: 'missing_position_samples_for_fights' });
      }
    } else {
      gaps.push({ topic: 'fight_participation_rate', reason: 'fewer_than_3_fights' });
    }
  } else {
    gaps.push({ topic: 'fight_participation_rate', reason: 'missing_deaths_states_or_damage' });
  }

  // 6. Observer ward median lifespan (requires trace.wards, readable ward attribution, and >= 2 completed observers)
  let obsMedianLifespanS = null;
  if (Array.isArray(trace.wards)) {
    const placers = wardPlacers(trace);
    if (!Array.isArray(placers)) {
      gaps.push({ topic: 'obs_median_lifespan_s', reason: 'ward_placer_attribution_unavailable' });
    } else {
      const spans = [];
      for (let i = 0; i < trace.wards.length; i += 1) {
        const w = trace.wards[i];
        if (w[3] !== 'o' || !isNum(w[0]) || !isNum(w[1])) continue;
        if (placers[i] === heroIdx) spans.push(Math.max(0, Math.round(w[1] - w[0])));
      }
      if (spans.length >= MIN_OBS_FOR_MEDIAN) {
        spans.sort((a, b) => a - b);
        obsMedianLifespanS = Math.round(quantileSorted(spans, 0.5));
      } else {
        gaps.push({ topic: 'obs_median_lifespan_s', reason: 'fewer_than_2_completed_observers_placed' });
      }
    }
  } else {
    gaps.push({ topic: 'obs_median_lifespan_s', reason: 'no_wards_in_trace' });
  }

  const gm = gameModeOf(match);
  const mt = classifyMatchType(match);

  // 7. GPM (strictly measured from match scoreboard / gold_t; never estimated from trace.gold without passive income)
  let gpm = null;
  if (isNum(matchPlayer?.gold_per_min) && matchPlayer.gold_per_min > 0) {
    gpm = Math.round(matchPlayer.gold_per_min);
  } else if (Array.isArray(matchPlayer?.gold_t) && matchPlayer.gold_t.length > 1) {
    const lastIdx = matchPlayer.gold_t.length - 1;
    if (isNum(matchPlayer.gold_t[lastIdx])) gpm = Math.round(matchPlayer.gold_t[lastIdx] / lastIdx);
  }
  if (gpm == null) gaps.push({ topic: 'gpm', reason: 'no_gpm_in_match_data' });

  // 8. XPM (match scoreboard / xp_t, else Trace v5 cumulative states[].xp)
  let xpm = null;
  const durationMin = isNum(match?.duration) && match.duration >= 60
    ? match.duration / 60
    : (endSec >= 60 ? endSec / 60 : null);
  if (isNum(matchPlayer?.xp_per_min) && matchPlayer.xp_per_min > 0) {
    xpm = Math.round(matchPlayer.xp_per_min);
  } else if (Array.isArray(matchPlayer?.xp_t) && matchPlayer.xp_t.length > 1) {
    const lastIdx = matchPlayer.xp_t.length - 1;
    if (isNum(matchPlayer.xp_t[lastIdx])) xpm = Math.round(matchPlayer.xp_t[lastIdx] / lastIdx);
  } else if (durationMin != null && Array.isArray(trace.states?.[heroIdx]?.xp)) {
    const xpArr = trace.states[heroIdx].xp;
    let endXp = null;
    for (let k = xpArr.length - 1; k >= Math.max(0, xpArr.length - 15); k -= 1) {
      if (isNum(xpArr[k]) && xpArr[k] >= 0) { endXp = xpArr[k]; break; }
    }
    if (endXp != null) xpm = Math.round(endXp / durationMin);
  }
  if (xpm == null) gaps.push({ topic: 'xpm', reason: 'no_xpm_in_match_or_trace' });

  // 9. Post-10:00 CS per minute (requires >= 11:00 game).
  // Strictly derived from cumulative last-hit series (OpenDota lh_t, hero state last_hits samples,
  // or replay creep_kills column 3 running LH — which includes summon kills). Never falls back to
  // counting direct-hero creep_kills rows because that silently drops summon farm.
  let post10mCsPerMin = null;
  if (endSec >= 660) {
    const postMins = (endSec - 600) / 60;
    const stateLh = trace.states?.[heroIdx]?.last_hits;
    const lastValidIn = (arr, fromIdx, toIdx) => {
      for (let k = Math.min(arr.length - 1, toIdx); k >= Math.max(0, fromIdx); k -= 1) {
        if (isNum(arr[k]) && arr[k] >= 0) return arr[k];
      }
      return null;
    };
    if (Array.isArray(matchPlayer?.lh_t) && matchPlayer.lh_t.length > 11
      && isNum(matchPlayer.lh_t[10]) && isNum(matchPlayer.lh_t[matchPlayer.lh_t.length - 1])) {
      const lhPostMins = matchPlayer.lh_t.length - 1 - 10;
      post10mCsPerMin = round1(Math.max(0, matchPlayer.lh_t[matchPlayer.lh_t.length - 1] - matchPlayer.lh_t[10]) / lhPostMins);
    } else if (Array.isArray(stateLh) && isNum(trace.t0)) {
      const idx10 = 600 - trace.t0;
      const idxEnd = Math.min(stateLh.length - 1, Math.round(endSec) - trace.t0);
      const lhAt10 = lastValidIn(stateLh, idx10 - 15, idx10);
      const lhAtEnd = lastValidIn(stateLh, idxEnd - 15, idxEnd);
      if (lhAt10 != null && lhAtEnd != null) {
        post10mCsPerMin = round1(Math.max(0, lhAtEnd - lhAt10) / postMins);
      } else {
        gaps.push({ topic: 'post_10m_cs_per_min', reason: 'cumulative_last_hits_not_in_trace' });
      }
    } else if (Array.isArray(trace.creep_kills) && trace.creep_kills.length > 0 && myNpc >= 0) {
      const myRows = trace.creep_kills
        .filter((r) => r[1] === myNpc && isNum(r[0]))
        .sort((a, b) => a[0] - b[0]);
      if (!myRows.length || !myRows.some((r) => Number.isInteger(r[3]))) {
        gaps.push({ topic: 'post_10m_cs_per_min', reason: 'cumulative_last_hits_not_in_trace' });
      } else {
        let rowsBefore10 = 0;
        let countedBefore10 = false;
        let lhBefore10 = 0;
        for (const r of myRows) {
          if (r[0] >= 600) break;
          rowsBefore10 += 1;
          if (Number.isInteger(r[3])) { lhBefore10 = r[3]; countedBefore10 = true; }
        }
        let lhAt10 = null;
        if (rowsBefore10 > 0) {
          lhAt10 = countedBefore10 ? lhBefore10 : null;
        } else {
          const firstCounted = myRows.find((r) => Number.isInteger(r[3]));
          // With zero pre-10:00 rows and >1 cumulative LH on the first post-10:00 row, unseen summon kills
          // cannot be split across the 10:00 boundary -> keep unknown (null).
          lhAt10 = firstCounted && firstCounted[3] <= 1 ? 0 : null;
        }

        let rowsAfter10 = 0;
        let countedAfter10 = false;
        let lhAfter10 = lhAt10;
        for (const r of myRows) {
          if (r[0] < 600 || r[0] > endSec + 1) continue;
          rowsAfter10 += 1;
          if (Number.isInteger(r[3])) { lhAfter10 = r[3]; countedAfter10 = true; }
        }
        if (isNum(matchPlayer?.last_hits) && matchPlayer.last_hits >= 0 && lhAt10 != null) {
          lhAfter10 = Math.max(countedAfter10 && lhAfter10 != null ? lhAfter10 : lhAt10, Math.round(matchPlayer.last_hits));
          countedAfter10 = true;
        }
        const lhEnd = rowsAfter10 > 0 && !countedAfter10 ? null : lhAfter10;
        if (lhAt10 != null && lhEnd != null) {
          post10mCsPerMin = round1(Math.max(0, lhEnd - lhAt10) / postMins);
        } else {
          gaps.push({ topic: 'post_10m_cs_per_min', reason: 'cumulative_last_hits_not_in_trace' });
        }
      }
    } else {
      gaps.push({ topic: 'post_10m_cs_per_min', reason: 'no_post_10m_cs_in_trace_or_match' });
    }
  } else {
    gaps.push({ topic: 'post_10m_cs_per_min', reason: 'game_shorter_than_11m' });
  }

  // 10. Total real hero deaths
  let deathsTotal = null;
  if (Array.isArray(trace.deaths) && myNpc >= 0) {
    deathsTotal = realDeaths(trace).filter((d) => d[1] === myNpc).length;
  } else if (isNum(matchPlayer?.deaths)) {
    deathsTotal = Math.round(matchPlayer.deaths);
  } else {
    gaps.push({ topic: 'deaths_total', reason: 'no_deaths_in_trace_or_match' });
  }

  // 11. Earliest key item timing minus STRATZ bracket median minute (negative = faster than median; skipped on non-standard modes)
  let keyItemTimingVsBracketMedian = null;
  if (gm.is_turbo === true) {
    gaps.push({ topic: 'key_item_timing_vs_bracket_median', reason: 'turbo_mode_not_comparable_to_ranked_benchmarks' });
  } else if (mt.standard_benchmarks_apply === false) {
    gaps.push({ topic: 'key_item_timing_vs_bracket_median', reason: `${mt.match_type}_mode_not_comparable_to_ranked_benchmarks` });
  } else if (!bigItems.length) {
    gaps.push({ topic: 'key_item_timing_vs_bracket_median', reason: 'no_big_item_held' });
  } else if (!match || matchHeroId == null) {
    gaps.push({ topic: 'key_item_timing_vs_bracket_median', reason: 'no_match_or_hero_id_for_bracket_lookup' });
  } else {
    const br = reviewBracket(match.players ?? [], matchPlayer ?? {});
    if (!br) {
      gaps.push({ topic: 'key_item_timing_vs_bracket_median', reason: 'bracket_unknown_for_this_game' });
    } else {
      const bi = bracketItemsFor(
        matchHeroId,
        { bracket: br.key, pos: role.pos, kind: role.kind, hasMatch: true },
        pd,
        ctx.bracketData,
      );
      const medByItem = new Map(
        (bi.result?.items ?? [])
          .filter((x) => Number.isInteger(x?.median_minute))
          .map((x) => [x.item, x.median_minute]),
      );
      const matched = bigItems.find((b) => medByItem.has(b.item));
      if (matched) {
        keyItemTimingVsBracketMedian = round1((matched.first_held.t / 60) - medByItem.get(matched.item));
      } else {
        gaps.push({ topic: 'key_item_timing_vs_bracket_median', reason: 'no_matching_bracket_item_median' });
      }
    }
  }
  return {
    match_id: Number(trace.match_id) || Number(match?.match_id) || null,
    hero: slug,
    game_mode: gm.game_mode,
    ...(mt.lobby_type != null ? { lobby_type: mt.lobby_type } : {}),
    ...(mt.match_type !== 'unknown' ? { match_type: mt.match_type } : {}),
    standard_benchmarks_apply: mt.standard_benchmarks_apply,
    is_turbo: gm.is_turbo,
    position: role.pos,
    role_kind: role.kind,
    role_source: role.source,
    bracket: bracketGroupOf(match, trace),
    patch: pd?.name ?? null,
    metrics: {
      lh_10m: lh10m,
      gold_10m: gold10m,
      first_big_item_min: firstBigItemMin,
      post_10m_idle_sec: post10mIdleSec,
      fight_participation_rate: fightParticipationRate,
      obs_median_lifespan_s: obsMedianLifespanS,
      gpm,
      xpm,
      post_10m_cs_per_min: post10mCsPerMin,
      deaths_total: deathsTotal,
      key_item_timing_vs_bracket_median: keyItemTimingVsBracketMedian,
    },
    gaps,
  };
}

function normalizeSourceBreakdown(src) {
  if (!src || typeof src !== 'object' || Array.isArray(src)) return null;
  const read = (k) => (Number.isInteger(src[k]) && src[k] >= 0 ? src[k] : null);
  const pro = read('pro');
  const pub = read('public');
  const unknown = read('unknown');
  if (pro == null && pub == null && unknown == null) return null;
  return { pro, public: pub, unknown };
}

/** Keep mode eligibility identical across percentiles, coverage and source counts. Unknown is eligible. */
export function benchmarkSampleExclusion(sample) {
  if (sample.is_turbo === true || sample.game_mode === TURBO_GAME_MODE) return 'turbo';
  return sample.standard_benchmarks_apply === false ? 'non_standard' : null;
}

/**
 * Count deduplicated observed hero-games and max measurable metric sample count per `(hero, position)` cohort.
 * Pure helper used alongside `aggregateBenchmarks` to track pre-threshold coverage progress.
 * @param {any[]} samples
 */
export function collectCohortSampleCounts(samples) {
  const list = Array.isArray(samples) ? samples : [];
  const groups = new Map();
  const seenHeroMatches = new Set();

  for (const s of list) {
    if (!s || s.error || typeof s.hero !== 'string') continue;
    if (benchmarkSampleExclusion(s)) continue;
    if (s.match_id != null) {
      const dedupeKey = `${s.match_id}:${s.hero}`;
      if (seenHeroMatches.has(dedupeKey)) continue;
      seenHeroMatches.add(dedupeKey);
    }
    if (!Number.isInteger(s.position) || s.position < 1 || s.position > 5) continue;
    const key = `${s.hero}:pos${s.position}`;
    if (!groups.has(key)) groups.set(key, { hero: s.hero, position: s.position, rows: [] });
    groups.get(key).rows.push(s);
  }

  /** @type {Record<string, { hero: string, position: number, games: number, max_metric_n: number }>} */
  const counts = {};
  for (const key of [...groups.keys()].sort()) {
    const { hero, position, rows } = groups.get(key);
    let maxMetricN = 0;
    for (const m of BENCHMARK_METRICS) {
      let n = 0;
      for (const r of rows) if (isNum(r.metrics?.[m])) n += 1;
      if (n > maxMetricN) maxMetricN = n;
    }
    counts[key] = { hero, position, games: rows.length, max_metric_n: maxMetricN };
  }
  return counts;
}

/**
 * Aggregate per-(hero, position) metric percentiles (`p25 / p50 / p75 / n`),
 * omitting every metric with `n < minSample` (default 30).
 * @param {any[]} samples
 * @param {{ minSample?: number, patch?: string | null, bracket?: string, generated?: string, sourceBreakdown?: { pro?: number | null, public?: number | null, unknown?: number | null } | null }} [opts]
 */
export function aggregateBenchmarks(samples, {
  minSample = MIN_BENCHMARK_SAMPLE,
  patch = null,
  bracket = 'all',
  generated = new Date().toISOString().slice(0, 10),
  sourceBreakdown = null,
} = {}) {
  const list = Array.isArray(samples) ? samples : [];
  const groups = new Map();
  const matchIds = new Set();
  const seenHeroMatches = new Set();
  let samplesWithPosition = 0;
  let duplicateSamplesSkipped = 0;
  let turboSamplesSkipped = 0;
  let nonStandardSamplesSkipped = 0;

  for (const s of list) {
    if (!s || s.error || typeof s.hero !== 'string') continue;
    const excluded = benchmarkSampleExclusion(s);
    if (excluded) {
      if (excluded === 'turbo') turboSamplesSkipped += 1;
      else nonStandardSamplesSkipped += 1;
      continue;
    }
    if (s.match_id != null) {
      const dedupeKey = `${s.match_id}:${s.hero}`;
      if (seenHeroMatches.has(dedupeKey)) {
        duplicateSamplesSkipped += 1;
        continue;
      }
      seenHeroMatches.add(dedupeKey);
      matchIds.add(s.match_id);
    }
    if (!Number.isInteger(s.position) || s.position < 1 || s.position > 5) continue;
    samplesWithPosition += 1;
    const key = `${s.hero}:pos${s.position}`;
    if (!groups.has(key)) groups.set(key, { hero: s.hero, position: s.position, rows: [] });
    groups.get(key).rows.push(s);
  }

  /** @type {Record<string, any>} */
  const cohorts = {};
  let cohortsEmitted = 0;
  let omittedBelowMinSample = 0;

  for (const key of [...groups.keys()].sort()) {
    const { hero, position, rows } = groups.get(key);
    const metrics = {};
    let emittedMetricCount = 0;
    for (const m of BENCHMARK_METRICS) {
      const vals = rows.map((r) => r.metrics?.[m]).filter(isNum).sort((a, b) => a - b);
      if (vals.length >= minSample) {
        metrics[m] = {
          n: vals.length,
          p25: roundMetric(m, quantileSorted(vals, 0.25)),
          p50: roundMetric(m, quantileSorted(vals, 0.5)),
          p75: roundMetric(m, quantileSorted(vals, 0.75)),
        };
        emittedMetricCount += 1;
      }
    }
    if (emittedMetricCount > 0) {
      cohorts[key] = { hero, position, games: rows.length, metrics };
      cohortsEmitted += 1;
    } else {
      omittedBelowMinSample += 1;
    }
  }

  const normalizedSource = normalizeSourceBreakdown(sourceBreakdown);

  return {
    schema: BENCHMARKS_SCHEMA,
    patch,
    bracket,
    min_sample: minSample,
    generated,
    games_scanned: matchIds.size,
    samples_scanned: list.length - duplicateSamplesSkipped - turboSamplesSkipped - nonStandardSamplesSkipped,
    duplicate_samples_skipped: duplicateSamplesSkipped,
    ...(turboSamplesSkipped > 0 ? { turbo_samples_skipped: turboSamplesSkipped } : {}),
    ...(nonStandardSamplesSkipped > 0 ? { non_standard_samples_skipped: nonStandardSamplesSkipped } : {}),
    samples_with_position: samplesWithPosition,
    cohorts_emitted: cohortsEmitted,
    omitted_below_min_sample: omittedBelowMinSample,
    ...(normalizedSource ? { source_breakdown: normalizedSource } : {}),
    cohorts,
  };
}

const COHORT_KEY_RE = /^([^:]+):pos([1-5])$/;

function parseCohortKey(key, fallbackObj = null) {
  const m = typeof key === 'string' ? COHORT_KEY_RE.exec(key) : null;
  const hero = typeof fallbackObj?.hero === 'string' && fallbackObj.hero.trim()
    ? fallbackObj.hero.trim().toLowerCase()
    : (m ? m[1].toLowerCase() : null);
  const position = Number.isInteger(fallbackObj?.position) && fallbackObj.position >= 1 && fallbackObj.position <= 5
    ? fallbackObj.position
    : (m ? Number(m[2]) : null);
  if (!hero || position == null) return null;
  return { hero, position, key: `${hero}:pos${position}` };
}

const NON_MATCH_LEVEL_SOURCES = new Set(['stratz_bracket_items', 'aggregate_item_medians']);

function validCohortMaxMetricN(cohort) {
  if (!cohort?.metrics || typeof cohort.metrics !== 'object') return null;
  if (cohort.observation_unit != null && cohort.observation_unit !== 'match') return null;
  let maxN = null;
  for (const key of BENCHMARK_METRICS) {
    const m = validBenchEntry(cohort.metrics[key], 0);
    if (!m) continue;
    if (maxN == null || m.n > maxN) maxN = m.n;
  }
  return maxN;
}

/**
 * Summarize benchmark coverage against the top-N most-observed heroes target (#362).
 * Pure & deterministic; strictly honors "Unknown is not false" — missing tables or
 * missing source metadata stay `null`, never fabricated `0`s.
 *
 * @param {any} table
 * @param {{
 *   topHeroes?: number,
 *   minSample?: number,
 *   sampleCountsByCohort?: Record<string, number | { hero?: string, position?: number, games?: number, samples?: number, max_metric_n?: number }> | Map<string, any> | null,
 *   sourceBreakdown?: { pro?: number | null, public?: number | null, unknown?: number | null } | null,
 * }} [opts]
 */
export function summarizeBenchmarkCoverage(table, {
  topHeroes = 40,
  minSample = MIN_BENCHMARK_SAMPLE,
  sampleCountsByCohort = null,
  sourceBreakdown = null,
} = {}) {
  const target = Number.isInteger(topHeroes) && topHeroes > 0 ? topHeroes : 40;
  const threshold = Number.isInteger(minSample) && minSample > 0 ? minSample : MIN_BENCHMARK_SAMPLE;
  const tableValid = Boolean(
    table
    && typeof table === 'object'
    && table.schema === BENCHMARKS_SCHEMA
    && table.cohorts
    && typeof table.cohorts === 'object'
    && !Array.isArray(table.cohorts),
  );
  const normalizedSource = normalizeSourceBreakdown(sourceBreakdown ?? (tableValid ? table.source_breakdown : null));

  const sampleEntries = sampleCountsByCohort instanceof Map
    ? [...sampleCountsByCohort.entries()]
    : (sampleCountsByCohort && typeof sampleCountsByCohort === 'object' && !Array.isArray(sampleCountsByCohort)
      ? Object.entries(sampleCountsByCohort)
      : null);

  if (!tableValid && !sampleEntries) {
    return {
      games_scanned: null,
      min_sample: threshold,
      cohorts_ready: null,
      top_heroes_target: target,
      top_heroes_ready: null,
      top_heroes_progress: null,
      source_breakdown: normalizedSource,
    };
  }

  /** @type {Map<string, { hero: string, position: number, tableMaxMetricN: number | null, tableGames: number | null, inTable: boolean, observedGames: number | null, observedMaxMetricN: number | null }>} */
  const merged = new Map();
  let cohortsReady = tableValid ? 0 : null;

  if (tableValid) {
    for (const [rawKey, cohort] of Object.entries(table.cohorts)) {
      const parsed = parseCohortKey(rawKey, cohort);
      if (!parsed) continue;
      const maxMetricN = validCohortMaxMetricN(cohort);
      const tableGames = Number.isInteger(cohort?.games) && cohort.games >= 0 ? cohort.games : null;
      if (maxMetricN != null && maxMetricN >= threshold) cohortsReady += 1;
      merged.set(parsed.key, {
        hero: parsed.hero,
        position: parsed.position,
        tableMaxMetricN: maxMetricN,
        tableGames,
        inTable: true,
        observedGames: null,
        observedMaxMetricN: null,
      });
    }
  }

  if (sampleEntries) {
    for (const [rawKey, rawVal] of sampleEntries) {
      const isObj = rawVal != null && typeof rawVal === 'object' && !Array.isArray(rawVal);
      const parsed = parseCohortKey(rawKey, isObj ? rawVal : null);
      if (!parsed) continue;
      const observedGames = Number.isInteger(rawVal) && rawVal >= 0
        ? rawVal
        : (isObj && Number.isInteger(rawVal.games) && rawVal.games >= 0
          ? rawVal.games
          : (isObj && Number.isInteger(rawVal.samples) && rawVal.samples >= 0 ? rawVal.samples : null));
      const observedMaxMetricN = isObj && Number.isInteger(rawVal.max_metric_n) && rawVal.max_metric_n >= 0
        ? rawVal.max_metric_n
        : null;
      if (observedGames == null && observedMaxMetricN == null) continue;
      const prev = merged.get(parsed.key);
      if (prev) {
        if (observedGames != null) prev.observedGames = observedGames;
        if (observedMaxMetricN != null) prev.observedMaxMetricN = observedMaxMetricN;
      } else {
        merged.set(parsed.key, {
          hero: parsed.hero,
          position: parsed.position,
          tableMaxMetricN: null,
          tableGames: null,
          inTable: false,
          observedGames,
          observedMaxMetricN,
        });
      }
    }
  }

  /** @type {Map<string, { hero: string, totalObserved: number, positions: Array<{ position: number, observed: number, samples: number | null, needed: number | null, ready: boolean }> }>} */
  const byHero = new Map();
  for (const entry of merged.values()) {
    const observed = entry.observedGames ?? entry.tableGames ?? entry.tableMaxMetricN ?? entry.observedMaxMetricN ?? 0;
    let samples = null;
    let ready = false;
    if (entry.inTable) {
      samples = entry.tableMaxMetricN;
      ready = samples != null && samples >= threshold;
    } else if (entry.observedMaxMetricN != null) {
      if (!tableValid) {
        samples = entry.observedMaxMetricN;
        ready = samples >= threshold;
      } else if (entry.observedMaxMetricN < threshold) {
        samples = entry.observedMaxMetricN;
        ready = false;
      } else {
        // Cohort was omitted from `table.cohorts` despite observed count >= threshold (e.g. stricter table.min_sample).
        samples = null;
        ready = false;
      }
    } else if (entry.observedGames != null) {
      if (!tableValid) {
        samples = entry.observedGames;
        ready = samples >= threshold;
      } else if (entry.observedGames < threshold) {
        samples = entry.observedGames;
        ready = false;
      } else {
        // Observed games met threshold, yet cohort was omitted from `table.cohorts` (missing metric data);
        // keep measurable sample count honestly unknown rather than claiming readiness.
        samples = null;
        ready = false;
      }
    }
    const needed = ready ? 0 : (samples != null ? Math.max(1, threshold - samples) : null);

    if (!byHero.has(entry.hero)) {
      byHero.set(entry.hero, { hero: entry.hero, totalObserved: 0, positions: [] });
    }
    const h = byHero.get(entry.hero);
    h.totalObserved += observed;
    h.positions.push({ position: entry.position, observed, samples, needed, ready });
  }

  const heroRows = [];
  for (const h of byHero.values()) {
    h.positions.sort((a, b) => (
      b.observed - a.observed
      || (b.samples ?? -1) - (a.samples ?? -1)
      || a.position - b.position
    ));
    const primary = h.positions[0];
    heroRows.push({
      hero: h.hero,
      totalObserved: h.totalObserved,
      primary_position: primary.position,
      samples: primary.samples,
      needed: primary.needed,
      ready: primary.ready,
    });
  }

  heroRows.sort((a, b) => (
    b.totalObserved - a.totalObserved
    || (b.samples ?? -1) - (a.samples ?? -1)
    || a.hero.localeCompare(b.hero)
  ));

  const topProgress = heroRows.slice(0, target).map(({ hero, primary_position, samples, needed, ready }) => ({
    hero,
    primary_position,
    samples,
    needed,
    ready,
  }));

  const gamesScanned = tableValid && Number.isInteger(table.games_scanned) && table.games_scanned >= 0
    ? table.games_scanned
    : null;

  return {
    games_scanned: gamesScanned,
    min_sample: threshold,
    cohorts_ready: cohortsReady,
    top_heroes_target: target,
    top_heroes_ready: topProgress.filter((h) => h.ready).length,
    top_heroes_progress: topProgress,
    source_breakdown: normalizedSource,
  };
}

let cachedDefaultTable;
/** Read optional repo benchmark snapshot (`lib/data/reference/data/benchmarks.json`), returning null when absent. */
export function loadDefaultBenchmarks() {
  if (cachedDefaultTable !== undefined) return cachedDefaultTable;
  try {
    const dir = dirname(fileURLToPath(import.meta.url));
    const candidates = [
      join(dir, '../data/reference/data/benchmarks.json'),
      join(dir, '../data/benchmarks.json'),
    ];
    const file = candidates.find((p) => existsSync(p));
    if (!file) {
      cachedDefaultTable = null;
      return null;
    }
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    cachedDefaultTable = parsed?.schema === BENCHMARKS_SCHEMA && parsed.cohorts && typeof parsed.cohorts === 'object' ? parsed : null;
  } catch {
    cachedDefaultTable = null;
  }
  return cachedDefaultTable;
}

/** Pure numeric quartile band of `value` relative to `{ p25, p50, p75 }`. */
function bandOf(value, bench) {
  if (!isNum(value) || !bench || !isNum(bench.p25) || !isNum(bench.p50) || !isNum(bench.p75)) return null;
  if (value < bench.p25) return 'below_p25';
  if (value < bench.p50) return 'p25_to_p50';
  if (value <= bench.p75) return 'p50_to_p75';
  return 'above_p75';
}

function validBenchEntry(rawBench, minSample) {
  if (!rawBench || typeof rawBench !== 'object') return null;
  // Never present aggregate per-item median snapshots (e.g. STRATZ bracket-items) as match-level quartiles.
  if (typeof rawBench.source === 'string' && NON_MATCH_LEVEL_SOURCES.has(rawBench.source)) return null;
  if (rawBench.observation_unit != null && rawBench.observation_unit !== 'match') return null;
  return Number.isInteger(rawBench.n)
    && rawBench.n >= minSample
    && isNum(rawBench.p25)
    && isNum(rawBench.p50)
    && isNum(rawBench.p75)
    && rawBench.p25 <= rawBench.p50
    && rawBench.p50 <= rawBench.p75
    ? { n: rawBench.n, p25: rawBench.p25, p50: rawBench.p50, p75: rawBench.p75 }
    : null;
}

function cohortHasValidMetric(cohort, minSample) {
  if (!cohort?.metrics || typeof cohort.metrics !== 'object') return false;
  if (cohort.observation_unit != null && cohort.observation_unit !== 'match') return false;
  return BENCHMARK_METRICS.some((k) => validBenchEntry(cohort.metrics[k], minSample) != null);
}

/**
 * Compare one hero in one match against hero×position benchmarks (`benchmark:<hero>`),
 * falling back explicitly to `role_bracket_cohorts` (`scope: 'role_bracket'`) only when
 * no valid hero×position cohort meets `minSample`.
 * Strictly hides/nulls any metric benchmark with `n < minSample` (default 30) or missing snapshot.
 * @param {any} trace
 * @param {{ hero: string }} args
 * @param {{ match?: any, benchmarkTable?: any, bracketData?: any }} [ctx]
 */
export function checkupForHero(trace, args = {}, ctx = {}) {
  const sample = extractHeroBenchmarkSample(trace, args.hero, ctx);
  if (sample.error) return sample;

  const isTurbo = sample.is_turbo === true;
  const nonStandard = isTurbo || sample.standard_benchmarks_apply === false;
  const table = nonStandard ? null : (ctx.benchmarkTable !== undefined ? ctx.benchmarkTable : loadDefaultBenchmarks());
  const minSample = Number.isInteger(table?.min_sample) && table.min_sample > 0 ? table.min_sample : MIN_BENCHMARK_SAMPLE;
  const canonicalSlug = HEROES_BY_KEY.get(sample.hero)?.internalSlug ?? sample.hero;
  const primaryKey = sample.position != null ? `${sample.hero}:pos${sample.position}` : null;
  const altKey = sample.position != null && canonicalSlug !== sample.hero ? `${canonicalSlug}:pos${sample.position}` : null;

  let cohort = null;
  let cohortKey = primaryKey;
  let cohortScope = null;

  if (!nonStandard && table?.schema === BENCHMARKS_SCHEMA && sample.position != null) {
    const heroCohort = (primaryKey ? table.cohorts?.[primaryKey] : null) ?? (altKey ? table.cohorts?.[altKey] : null) ?? null;
    if (heroCohort && cohortHasValidMetric(heroCohort, minSample)) {
      cohort = heroCohort;
      cohortKey = table.cohorts?.[primaryKey] ? primaryKey : altKey;
      cohortScope = heroCohort.scope ?? 'hero_position';
    } else if (table.role_bracket_cohorts && typeof table.role_bracket_cohorts === 'object') {
      const rbCandidates = sample.bracket && sample.bracket !== 'unknown'
        ? [`pos${sample.position}:${sample.bracket}`, `pos${sample.position}:all`]
        : [`pos${sample.position}:all`];
      for (const rbKey of rbCandidates) {
        const candidate = table.role_bracket_cohorts[rbKey];
        if (candidate && cohortHasValidMetric(candidate, minSample)) {
          cohort = candidate;
          cohortKey = rbKey;
          cohortScope = candidate.scope ?? 'role_bracket';
          break;
        }
      }
    }
  }

  const gaps = [...sample.gaps];
  if (isTurbo) {
    gaps.push({ topic: 'benchmarks', reason: 'turbo_mode_not_comparable_to_ranked_benchmarks' });
  } else if (sample.standard_benchmarks_apply === false) {
    gaps.push({ topic: 'benchmarks', reason: `${sample.match_type ?? 'non_standard'}_mode_not_comparable_to_ranked_benchmarks` });
  } else if (!table || table.schema !== BENCHMARKS_SCHEMA) {
    gaps.push({ topic: 'benchmarks', reason: 'no_benchmark_corpus_snapshot' });
  } else if (primaryKey && !cohort) {
    gaps.push({ topic: 'benchmarks', reason: `no_cohort_with_at_least_${minSample}_games_for_${primaryKey}` });
  } else if (cohortScope === 'role_bracket' && primaryKey) {
    gaps.push({ topic: 'benchmarks_scope', reason: `using_role_bracket_fallback_${cohortKey}_instead_of_${primaryKey}` });
  }

  const metrics = BENCHMARK_METRICS.map((key) => {
    const value = sample.metrics[key];
    const validBench = !nonStandard ? validBenchEntry(cohort?.metrics?.[key] ?? null, minSample) : null;
    if (cohort && !validBench) {
      gaps.push({ topic: `benchmark_${key}`, reason: `insufficient_sample_below_${minSample}` });
    }
    return {
      key,
      value,
      direction: METRIC_DIRECTION[key],
      benchmark: validBench,
      band: bandOf(value, validBench),
    };
  });

  const comparedCount = metrics.filter((m) => m.value != null && m.benchmark != null).length;
  const itemMedianRef = !nonStandard && table?.schema === BENCHMARKS_SCHEMA && sample.position != null && table.item_median_refs && typeof table.item_median_refs === 'object'
    ? ((primaryKey ? table.item_median_refs[primaryKey] : null) ?? (altKey ? table.item_median_refs[altKey] : null) ?? null)
    : null;

  // Player big-item timings paired directly against STRATZ hero×position medians (specific bracket when known,
  // else all-brackets combined) + top notable unbuilt hero×position items with exact sample & win rate.
  let playerItemTimingsVsStratz = null;
  if (!nonStandard) {
    const heroId = HEROES_BY_KEY.get(sample.hero)?.id ?? null;
    const pd = patchForGame(trace.match_id, ctx.match ?? null);
    if (heroId != null && (sample.position != null || sample.role_kind != null)) {
      const br = ctx.match ? reviewBracket(ctx.match.players ?? [], (ctx.match.players ?? []).find((p) => p && p.hero_id === heroId) ?? {}) : null;
      const single = br
        ? bracketItemsFor(heroId, { bracket: br.key, pos: sample.position, kind: sample.role_kind, hasMatch: true }, pd, ctx.bracketData)
        : { result: null };
      const allBr = !single.result
        ? allBracketsItemsFor(heroId, { pos: sample.position, kind: sample.role_kind }, pd, ctx.bracketData)
        : { result: null };
      const stratz = single.result ?? allBr.result;
      if (stratz && Array.isArray(stratz.items) && stratz.items.length > 0) {
        const seatIdx = Array.isArray(trace.heroes) ? trace.heroes.findIndex((h) => h?.key === sample.hero) : -1;
        const playerInv = seatIdx >= 0 && Array.isArray(trace.items) ? trace.items[seatIdx] : null;
        const hasPlayerInventory = playerInv != null
          && typeof playerInv === 'object'
          && !Array.isArray(playerInv)
          && Object.keys(playerInv).length > 0;
        if (!hasPlayerInventory) {
          gaps.push({ topic: 'player_item_timings_vs_stratz', reason: 'player_inventory_missing_in_trace' });
        } else {
          const tl = itemTimeline(trace, { hero: sample.hero }, { ...ctx, patchItems: pd.items });
          const heldMap = new Map(
            (tl?.items ?? [])
              .filter((it) => Number.isFinite(it?.first_held?.t))
              .map((it) => [it.item, it.first_held]),
          );
          const matchedBuilt = [];
          const notableUnbuilt = [];
          for (const it of stratz.items) {
            const held = heldMap.get(it.item);
            const exactMedMin = Number.isInteger(it.median_minute) ? it.median_minute : null;
            if (held) {
              const playerMin = Math.round((held.t / 60) * 10) / 10;
              matchedBuilt.push({
                item: it.item,
                player_clock: held.clock,
                player_minute: playerMin,
                ...(exactMedMin != null ? { median_minute: exactMedMin } : {}),
                ...(Array.isArray(it.median_minute_range) ? { median_minute_range: it.median_minute_range } : {}),
                ...(exactMedMin != null ? { delta_minutes: Math.round((playerMin - exactMedMin) * 10) / 10 } : {}),
                share_of_public_games: it.share_of_public_games,
                win_rate: it.win_rate,
                purchases: it.purchases,
              });
            } else if (notableUnbuilt.length < 4 && (it.share_of_public_games >= 0.04 || it.win_rate >= 0.54)) {
              notableUnbuilt.push({
                item: it.item,
                ...(Number.isInteger(it.median_minute) ? { median_minute: it.median_minute } : {}),
                ...(Array.isArray(it.median_minute_range) ? { median_minute_range: it.median_minute_range } : {}),
                share_of_public_games: it.share_of_public_games,
                win_rate: it.win_rate,
                purchases: it.purchases,
              });
            }
          }
          if (matchedBuilt.length > 0 || notableUnbuilt.length > 0) {
            playerItemTimingsVsStratz = {
              scope: single.result ? 'bracket' : 'all_brackets',
              bracket: stratz.bracket,
              role: stratz.role_group,
              ...(stratz.position != null ? { position: stratz.position } : {}),
              public_games: stratz.public_games,
              patch: stratz.patch,
              window: stratz.window,
              source: 'STRATZ',
              matched_built: matchedBuilt.slice(0, 6),
              notable_unbuilt: notableUnbuilt.slice(0, 3),
            };
          }
        }
      }
    }
  }

  return {
    ref: `benchmark:${sample.hero}`,
    schema: BENCHMARKS_SCHEMA,
    hero: sample.hero,
    game_mode: sample.game_mode,
    match_type: sample.match_type,
    is_turbo: sample.is_turbo,
    standard_benchmarks_apply: sample.standard_benchmarks_apply,
    position: sample.position,
    role_kind: sample.role_kind,
    role_source: sample.role_source,
    match_patch: sample.patch,
    cohort_key: cohortKey,
    cohort_scope: cohortScope,
    cohort_found: Boolean(cohort),
    compared_metrics: comparedCount,
    benchmark_source: !nonStandard && table?.schema === BENCHMARKS_SCHEMA
      ? {
        patch: table.patch ?? null,
        bracket: cohortScope === 'role_bracket' ? (cohort?.bracket ?? table.bracket ?? 'all') : (table.bracket ?? 'all'),
        min_sample: minSample,
        games_scanned: table.games_scanned ?? null,
        generated: table.generated ?? null,
        ...(typeof table.source === 'string' && table.source ? { source: table.source } : {}),
      }
      : null,
    ...(itemMedianRef ? { item_median_ref: itemMedianRef } : {}),
    ...(playerItemTimingsVsStratz ? { player_item_timings_vs_stratz: playerItemTimingsVsStratz } : {}),
    metrics,
    gaps,
  };
}
