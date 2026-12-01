/**
 * Pure deterministic cross-match player habits aggregator (PR-12 / Phase 4.2).
 *
 * Reads 1..10 already-parsed `(trace, hero, match?)` entries — zero LLM calls,
 * zero network calls, zero replay downloads. Strictly obeys repository invariants:
 * - Unknown is not false: every metric aggregates ONLY over games where its
 *   source fields exist and are complete; missing games never contribute 0.
 * - Unknown roles stay omitted from `by_role_group` (never guessed).
 * - Facts & sample sizes only (#405): no subjective verdicts or fixed fault rules.
 */
import {
  itemTimeline,
  linkHeroNames,
  realDeaths,
} from '../../packages/review-engine/src/trace/index.js';
import { heroByKey } from '../../packages/review-engine/src/staticHeroes.js';
import { laneReport } from './knowledgeTools.js';
import { farmReport } from './farmReport.js';
import { fightReport } from './fightReport.js';
import { decisionPoints } from './decisionPoints.js';
import { wardPlacers } from './wardReport.js';
import { LATE_DEATH_MIN_SEC, macroReport } from './macroReport.js';
import { roleFromReplay } from './roleFromReplay.js';
import { inferRoles } from './scoreboard.js';

export const PLAYER_TRENDS_SCHEMA = 'dota2.ai/player-trends@1';
export const TRENDS_MIN_GAMES = 3;
export const TRENDS_MAX_GAMES = 10;
export const TRAJECTORY_MIN_GAMES = 4;
const SHORT_LIVED_OBSERVER_SEC = 90;
const TRACKED_KEY_ITEMS = ['black_king_bar', 'blink'];

const round1 = (n) => Math.round(n * 10) / 10;
const round2 = (n) => Math.round(n * 100) / 100;
const meanOf = (nums) => (nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : null);
const medianOf = (nums) => {
  if (!nums.length) return null;
  const s = [...nums].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * Determine `'core' | 'support' | null` strictly from replay role inference or
 * parsed OpenDota `lane_role` assignment. Returns `null` when unknown (never guesses).
 */
export function inferRoleGroup(trace, hero, match = null) {
  const rep = roleFromReplay(trace, hero, match);
  if (rep?.kind === 'core' || rep?.kind === 'support') return rep.kind;
  if (match && Array.isArray(match.players) && match.players.length === 10) {
    const heroId = heroByKey(hero)?.id ?? null;
    if (heroId != null) {
      const idx = match.players.findIndex((p) => Number(p?.hero_id) === heroId);
      if (idx >= 0) {
        const roles = inferRoles(match.players, true);
        const role = roles[idx];
        if (role?.source === 'lanes' && (role.kind === 'core' || role.kind === 'support')) {
          return role.kind;
        }
      }
    }
  }
  return null;
}

/** Sort valid game samples oldest -> newest without mutating caller input. */
function sortChronologically(games) {
  const allStartTimes = games.length > 0 && games.every((g) => isNum(g.start_time) && g.start_time > 0);
  if (allStartTimes) {
    return [...games].sort((a, b) => (a.start_time - b.start_time) || (a.match_id - b.match_id));
  }
  const allMatchIds = games.length > 0 && games.every((g) => isNum(g.match_id) && g.match_id > 0);
  if (allMatchIds) {
    return [...games].sort((a, b) => a.match_id - b.match_id);
  }
  return [...games];
}

function classifyDelta(earlier, recent, { deadband, round }) {
  if (!isNum(earlier) || !isNum(recent)) {
    return { direction: 'insufficient_sample', earlier_avg: null, recent_avg: null, delta: null };
  }
  const diff = recent - earlier;
  const direction = Math.abs(diff) < deadband
    ? 'flat'
    : diff > 0
      ? 'up'
      : 'down';
  return {
    direction,
    earlier_avg: round(earlier),
    recent_avg: round(recent),
    delta: round(diff),
  };
}

function numericSeriesTrajectory(series, opts) {
  const n = series.length;
  if (n < TRAJECTORY_MIN_GAMES) {
    return {
      direction: 'insufficient_sample',
      earlier_avg: null,
      recent_avg: null,
      delta: null,
      earlier_games: 0,
      recent_games: 0,
      sample_games: n,
    };
  }
  const mid = Math.floor(n / 2);
  const earlierVals = series.slice(0, mid);
  const recentVals = series.slice(mid);
  const earlier = meanOf(earlierVals);
  const recent = meanOf(recentVals);
  return {
    ...classifyDelta(earlier, recent, opts),
    earlier_games: earlierVals.length,
    recent_games: recentVals.length,
    sample_games: n,
  };
}

function computeTrajectory(games) {
  const chrono = sortChronologically(games);

  const lh10Series = chrono.map((g) => g.lh10).filter(isNum);
  const deaths10Series = chrono.map((g) => g.earlyDeaths).filter(isNum);
  const idle10To20Series = chrono.map((g) => g.idle10To20).filter(isNum);

  const fightGames = chrono.filter((g) => isNum(g.myFights) && isNum(g.totalFights) && g.totalFights > 0);
  let fightPart;
  if (fightGames.length < TRAJECTORY_MIN_GAMES) {
    fightPart = {
      direction: 'insufficient_sample',
      earlier_avg: null,
      recent_avg: null,
      delta: null,
      earlier_games: 0,
      recent_games: 0,
      sample_games: fightGames.length,
    };
  } else {
    const mid = Math.floor(fightGames.length / 2);
    const oldF = fightGames.slice(0, mid);
    const newF = fightGames.slice(mid);
    const oldDen = oldF.reduce((s, g) => s + g.totalFights, 0);
    const newDen = newF.reduce((s, g) => s + g.totalFights, 0);
    const earlierRate = oldDen > 0 ? oldF.reduce((s, g) => s + g.myFights, 0) / oldDen : null;
    const recentRate = newDen > 0 ? newF.reduce((s, g) => s + g.myFights, 0) / newDen : null;
    fightPart = {
      ...classifyDelta(earlierRate, recentRate, { deadband: 0.05, round: round2 }),
      earlier_games: oldF.length,
      recent_games: newF.length,
      sample_games: fightGames.length,
    };
  }

  const wardGames = chrono.filter((g) => Array.isArray(g.observerLifespans) && g.observerLifespans.length > 0);
  let obsLifespan;
  if (wardGames.length < TRAJECTORY_MIN_GAMES) {
    obsLifespan = {
      direction: 'insufficient_sample',
      earlier_avg: null,
      recent_avg: null,
      delta: null,
      earlier_games: 0,
      recent_games: 0,
      sample_games: wardGames.length,
    };
  } else {
    const mid = Math.floor(wardGames.length / 2);
    const oldW = wardGames.slice(0, mid);
    const newW = wardGames.slice(mid);
    const earlierMed = medianOf(oldW.flatMap((g) => g.observerLifespans));
    const recentMed = medianOf(newW.flatMap((g) => g.observerLifespans));
    obsLifespan = {
      ...classifyDelta(earlierMed, recentMed, { deadband: 20, round: Math.round }),
      earlier_games: oldW.length,
      recent_games: newW.length,
      sample_games: wardGames.length,
    };
  }

  const lateNoBbSeries = chrono.map((g) => g.lateDeathsWithoutBb).filter(isNum);

  return {
    lh_10m: numericSeriesTrajectory(lh10Series, { deadband: 3, round: round1 }),
    deaths_before_10: numericSeriesTrajectory(deaths10Series, { deadband: 0.35, round: round1 }),
    idle_10_to_20_s: numericSeriesTrajectory(idle10To20Series, { deadband: 10, round: Math.round }),
    fight_participation_rate: fightPart,
    obs_median_lifespan_s: obsLifespan,
    late_deaths_no_buyback_rate: numericSeriesTrajectory(lateNoBbSeries, { deadband: 0.25, round: round2 }),
  };
}

function extractGameMetrics(g) {
  const { trace, hero, heroIdx, match, match_id, start_time } = g;
  const endSec = Number.isFinite(trace.t0) && Number.isFinite(trace.n) ? trace.t0 + trace.n - 1 : 0;
  const role_group = inferRoleGroup(trace, hero, match);

  let lh10 = null;
  let earlyDeaths = null;
  if (endSec >= 600) {
    if (Array.isArray(trace.states) && trace.states.length > heroIdx) {
      const lr = laneReport(trace, { hero }, { match });
      const lh = lr?.last_hits_at_10_00?.[hero];
      if (isNum(lh)) lh10 = lh;
    }

    if (Array.isArray(trace.deaths)) {
      const myNpc = trace.names?.indexOf(trace.heroes[heroIdx].npc) ?? -1;
      if (myNpc >= 0) {
        earlyDeaths = realDeaths(trace).filter((d) => d[1] === myNpc && d[0] < 600).length;
      }
    }
  }

  let idle10To20 = null;
  let idleAfter10 = null;
  let laneShareAfter10 = null;
  if (Array.isArray(trace.states) && trace.states.length > heroIdx && Array.isArray(trace.buildings) && Array.isArray(trace.deaths)) {
    const fr = farmReport(trace, { hero }, { match });
    const s10To20 = Array.isArray(fr?.stretches) ? fr.stretches.find((s) => s.from === 600 && s.to === 1200) : null;
    if (isNum(s10To20?.my_idle_seconds_25s_plus)) idle10To20 = s10To20.my_idle_seconds_25s_plus;
    if (isNum(fr?.my_idle_stretches_after_10_00?.total_seconds)) idleAfter10 = fr.my_idle_stretches_after_10_00.total_seconds;
    if (isNum(fr?.my_farm_gold_split_after_10_00?.lane_share_pct)) {
      laneShareAfter10 = fr.my_farm_gold_split_after_10_00.lane_share_pct / 100;
    }
  }

  let myFights = null;
  let totalFights = null;
  let wonFightsConverted = null;
  let wonFightsTotal = null;
  if (Array.isArray(trace.deaths)) {
    if (Array.isArray(trace.states) && Array.isArray(trace.damage)) {
      const fRep = fightReport(trace, { hero }, { match });
      if (Array.isArray(fRep?.fights) && fRep.fights.length > 0) {
        totalFights = fRep.fights.length;
        myFights = fRep.fights.filter((f) => Array.isArray(f.my_team?.took_part) && f.my_team.took_part.includes(hero)).length;
      }
    }
    if (Array.isArray(trace.buildings) && Array.isArray(trace.items) && Array.isArray(trace.states)) {
      const dp = decisionPoints(trace, { hero }, { match });
      const wonCount = dp?.fights_my_team_won;
      const afterWins = dp?.my_team_after_its_wins;
      if (isNum(wonCount) && wonCount > 0 && afterWins && isNum(afterWins.took_a_building) && isNum(afterWins.took_roshan)) {
        wonFightsTotal = wonCount;
        wonFightsConverted = afterWins.took_a_building + afterWins.took_roshan;
      }
    }
  }

  let observerLifespans = null;
  const placers = wardPlacers(trace);
  if (Array.isArray(placers)) {
    const lifespans = [];
    for (let i = 0; i < trace.wards.length; i += 1) {
      const w = trace.wards[i];
      if (placers[i] === heroIdx && w[3] === 'o' && w[0] != null && w[1] != null) {
        lifespans.push(Math.max(0, Math.round(w[1] - w[0])));
      }
    }
    if (lifespans.length > 0) observerLifespans = lifespans;
  }

  let keyItems = null;
  if (Array.isArray(trace.items) && trace.items[heroIdx] && typeof trace.items[heroIdx] === 'object' && Object.keys(trace.items[heroIdx]).length > 0) {
    const itl = itemTimeline(trace, { hero });
    const itemsByKey = new Map((Array.isArray(itl?.items) ? itl.items : []).map((it) => [it.item, it]));
    keyItems = Object.fromEntries(TRACKED_KEY_ITEMS.map((k) => {
      const found = itemsByKey.get(k);
      if (found?.first_held && isNum(found.first_held.t)) {
        return [k, { held: true, firstHeldMin: round1(found.first_held.t / 60) }];
      }
      return [k, { held: false, firstHeldMin: null }];
    }));
  }

  let lateDeathsWithoutBb = null;
  let diebacks = null;
  if (Array.isArray(trace.buybacks) && Array.isArray(trace.deaths)) {
    const mr = macroReport(trace, { hero });
    if (endSec >= LATE_DEATH_MIN_SEC && Array.isArray(mr?.my_late_deaths_after_30_00)) {
      const allKnown = mr.my_late_deaths_after_30_00.every((d) => d.bought_back !== null);
      if (allKnown) {
        lateDeathsWithoutBb = mr.my_late_deaths_after_30_00.filter((d) => d.bought_back === false).length;
      }
    }
    if (Array.isArray(mr?.buybacks)) {
      const mineBb = mr.buybacks.filter((b) => b.hero === hero);
      if (mineBb.every((b) => b.died_within_60s_after_buyback !== null)) {
        diebacks = mineBb.filter((b) => b.died_within_60s_after_buyback === true).length;
      }
    }
  }

  return {
    match_id,
    start_time: isNum(start_time) && start_time > 0 ? start_time : (isNum(match?.start_time) && match.start_time > 0 ? match.start_time : null),
    hero,
    role_group,
    lh10,
    earlyDeaths,
    idle10To20,
    idleAfter10,
    laneShareAfter10,
    myFights,
    totalFights,
    wonFightsConverted,
    wonFightsTotal,
    observerLifespans,
    keyItems,
    lateDeathsWithoutBb,
    diebacks,
  };
}

function aggregateMetrics(games) {
  const lh10Vals = [];
  const earlyDeathsVals = [];
  const idle10To20Vals = [];
  const idleAfter10Vals = [];
  const laneShareAfter10Vals = [];

  let myFightsSum = 0;
  let totalFightsSum = 0;
  let fightSampleGames = 0;

  let wonFightsConverted = 0;
  let wonFightsTotal = 0;
  let conversionSampleGames = 0;

  const myObserverLifespans = [];
  let wardSampleGames = 0;

  const itemStats = Object.fromEntries(TRACKED_KEY_ITEMS.map((k) => [k, { heldGames: 0, sampleGames: 0, firstHeldMins: [] }]));

  let lateGamesSample = 0;
  let lateDeathsWithoutBbTotal = 0;
  let diebacksSampleGames = 0;
  let myDiebacksTotal = 0;

  const heroCounts = new Map();

  for (const g of games) {
    heroCounts.set(g.hero, (heroCounts.get(g.hero) ?? 0) + 1);
    if (isNum(g.lh10)) lh10Vals.push(g.lh10);
    if (isNum(g.earlyDeaths)) earlyDeathsVals.push(g.earlyDeaths);
    if (isNum(g.idle10To20)) idle10To20Vals.push(g.idle10To20);
    if (isNum(g.idleAfter10)) idleAfter10Vals.push(g.idleAfter10);
    if (isNum(g.laneShareAfter10)) laneShareAfter10Vals.push(g.laneShareAfter10);

    if (isNum(g.totalFights) && g.totalFights > 0 && isNum(g.myFights)) {
      fightSampleGames += 1;
      totalFightsSum += g.totalFights;
      myFightsSum += g.myFights;
    }
    if (isNum(g.wonFightsTotal) && g.wonFightsTotal > 0 && isNum(g.wonFightsConverted)) {
      conversionSampleGames += 1;
      wonFightsTotal += g.wonFightsTotal;
      wonFightsConverted += g.wonFightsConverted;
    }
    if (Array.isArray(g.observerLifespans) && g.observerLifespans.length > 0) {
      wardSampleGames += 1;
      myObserverLifespans.push(...g.observerLifespans);
    }
    if (g.keyItems) {
      for (const k of TRACKED_KEY_ITEMS) {
        const st = g.keyItems[k];
        if (!st) continue;
        itemStats[k].sampleGames += 1;
        if (st.held) {
          itemStats[k].heldGames += 1;
          if (isNum(st.firstHeldMin)) itemStats[k].firstHeldMins.push(st.firstHeldMin);
        }
      }
    }
    if (isNum(g.lateDeathsWithoutBb)) {
      lateGamesSample += 1;
      lateDeathsWithoutBbTotal += g.lateDeathsWithoutBb;
    }
    if (isNum(g.diebacks)) {
      diebacksSampleGames += 1;
      myDiebacksTotal += g.diebacks;
    }
  }

  const keyItems = Object.fromEntries(TRACKED_KEY_ITEMS.map((k) => {
    const st = itemStats[k];
    if (st.sampleGames === 0) return [k, null];
    const medMin = medianOf(st.firstHeldMins);
    return [k, {
      held_games: st.heldGames,
      sample_games: st.sampleGames,
      hold_rate: round2(st.heldGames / st.sampleGames),
      median_first_held_min: medMin != null ? round1(medMin) : null,
    }];
  }));

  const obsMed = medianOf(myObserverLifespans);
  const obsShort = myObserverLifespans.filter((s) => s < SHORT_LIVED_OBSERVER_SEC).length;

  return {
    games_parsed: games.length,
    enough_sample: games.length >= TRENDS_MIN_GAMES,
    match_ids: games.map((g) => g.match_id),
    heroes_played: [...heroCounts.entries()].sort((a, b) => b[1] - a[1]).map(([hero, count]) => ({ hero, games: count })),
    laning: {
      avg_last_hits_at_10: lh10Vals.length ? { value: round1(meanOf(lh10Vals)), sample_games: lh10Vals.length } : null,
      avg_deaths_before_10: earlyDeathsVals.length ? { value: round1(meanOf(earlyDeathsVals)), sample_games: earlyDeathsVals.length } : null,
    },
    farm_tempo: {
      avg_idle_10_to_20_s: idle10To20Vals.length ? { value: Math.round(meanOf(idle10To20Vals)), sample_games: idle10To20Vals.length } : null,
      avg_idle_after_10_s: idleAfter10Vals.length ? { value: Math.round(meanOf(idleAfter10Vals)), sample_games: idleAfter10Vals.length } : null,
      avg_lane_gold_share_after_10: laneShareAfter10Vals.length ? { value: round2(meanOf(laneShareAfter10Vals)), sample_games: laneShareAfter10Vals.length } : null,
    },
    fights_and_objectives: {
      fight_participation_rate: totalFightsSum > 0
        ? { value: round2(myFightsSum / totalFightsSum), sample_fights: totalFightsSum, sample_games: fightSampleGames }
        : null,
      post_won_fight_objective_rate: wonFightsTotal > 0
        ? { value: round2(wonFightsConverted / wonFightsTotal), sample_fights: wonFightsTotal, sample_games: conversionSampleGames }
        : null,
    },
    wards: myObserverLifespans.length > 0
      ? {
          median_observer_lifespan_s: Math.round(obsMed),
          short_lived_under_90s_share: round2(obsShort / myObserverLifespans.length),
          sample_observers: myObserverLifespans.length,
          sample_games: wardSampleGames,
        }
      : null,
    key_items: keyItems,
    buyback_discipline: {
      late_deaths_without_buyback_per_late_game: lateGamesSample > 0
        ? { value: round2(lateDeathsWithoutBbTotal / lateGamesSample), total: lateDeathsWithoutBbTotal, sample_games: lateGamesSample }
        : null,
      diebacks_within_60s_total: diebacksSampleGames > 0
        ? { value: myDiebacksTotal, sample_games: diebacksSampleGames }
        : null,
    },
    trajectory: computeTrajectory(games),
    _counts: {
      lh10: lh10Vals.length,
      idle: idle10To20Vals.length + idleAfter10Vals.length,
      fightSampleGames,
      conversionSampleGames,
      wardSampleGames,
      lateGamesSample,
    },
  };
}

/**
 * Aggregate cross-match habits across up to `TRENDS_MAX_GAMES` parsed replay traces.
 * @param {{ match_id: number | string, hero: string, trace: any, match?: any, start_time?: number | null }[]} entries
 */
export function summarizePlayerTrends(entries) {
  const list = (Array.isArray(entries) ? entries : []).slice(0, TRENDS_MAX_GAMES);
  const valid = [];
  const seenMatchIds = new Set();

  for (const item of list) {
    if (!item?.trace || typeof item.hero !== 'string') continue;
    const trace = linkHeroNames(item.trace);
    const heroIdx = Array.isArray(trace.heroes) ? trace.heroes.findIndex((h) => h.key === item.hero) : -1;
    if (heroIdx < 0) continue;
    const mid = Number(item.match_id) || Number(trace.match_id) || 0;
    if (mid > 0) {
      if (seenMatchIds.has(mid)) continue;
      seenMatchIds.add(mid);
    }
    valid.push({
      match_id: mid,
      start_time: item.start_time ?? item.match?.start_time ?? null,
      hero: item.hero,
      heroIdx,
      trace,
      match: item.match ?? null,
    });
  }

  const perGame = valid.map(extractGameMetrics);
  const { _counts, ...overall } = aggregateMetrics(perGame);

  const coreGames = perGame.filter((g) => g.role_group === 'core');
  const supportGames = perGame.filter((g) => g.role_group === 'support');
  const unknownRoleGames = perGame.length - coreGames.length - supportGames.length;

  const packBucket = (roleGroup, bucketGames) => {
    if (!bucketGames.length) return null;
    const { _counts: _c, ...agg } = aggregateMetrics(bucketGames);
    return { role_group: roleGroup, ...agg };
  };

  const gaps = [];
  if (valid.length < TRENDS_MIN_GAMES) {
    gaps.push({ topic: 'sample_size', reason: `only_${valid.length}_parsed_games_need_${TRENDS_MIN_GAMES}_for_stable_trends` });
  }
  if (_counts.lh10 === 0) gaps.push({ topic: 'lane_10m_cs', reason: 'no_10m_last_hit_samples_in_parsed_traces' });
  if (_counts.idle === 0) gaps.push({ topic: 'idle_time', reason: 'no_complete_post_10m_activity_samples' });
  if (_counts.fightSampleGames === 0) gaps.push({ topic: 'fights', reason: 'no_fight_records_in_parsed_traces' });
  if (_counts.conversionSampleGames === 0) gaps.push({ topic: 'post_fight_conversion', reason: 'no_won_fight_building_records_in_parsed_traces' });
  if (_counts.wardSampleGames === 0) gaps.push({ topic: 'wards', reason: 'no_player_placed_observers_with_known_lifespan' });
  if (_counts.lateGamesSample === 0) gaps.push({ topic: 'late_buybacks', reason: 'no_30m_plus_games_with_known_buyback_status' });
  if (unknownRoleGames > 0) gaps.push({ topic: 'role_segmentation', reason: `${unknownRoleGames}_games_omitted_from_role_buckets_due_to_unknown_role` });

  return {
    schema: PLAYER_TRENDS_SCHEMA,
    games_parsed: overall.games_parsed,
    games_considered: list.length,
    enough_sample: overall.enough_sample,
    match_ids: overall.match_ids,
    heroes_played: overall.heroes_played,
    laning: overall.laning,
    farm_tempo: overall.farm_tempo,
    fights_and_objectives: overall.fights_and_objectives,
    wards: overall.wards,
    key_items: overall.key_items,
    buyback_discipline: overall.buyback_discipline,
    by_role_group: {
      core: packBucket('core', coreGames),
      support: packBucket('support', supportGames),
    },
    trajectory: overall.trajectory,
    note: 'Aggregated purely from already-cached replay traces (zero downloads). Missing metrics stay null and are listed in gaps; cross-match averages are factual baselines, not automatic fault verdicts.',
    ...(gaps.length ? { gaps } : {}),
  };
}

function compactTrajectory(trajectory) {
  if (!trajectory || typeof trajectory !== 'object') return null;
  const out = {};
  for (const [k, v] of Object.entries(trajectory)) {
    if (!v || typeof v !== 'object' || v.direction === 'insufficient_sample') continue;
    out[k] = {
      direction: v.direction,
      earlier_avg: v.earlier_avg,
      recent_avg: v.recent_avg,
      delta: v.delta,
      sample_games: v.sample_games,
    };
  }
  return Object.keys(out).length ? out : null;
}

function anonymizeBucket(bucket) {
  if (!bucket || typeof bucket !== 'object' || !(bucket.games_parsed > 0)) return null;
  const traj = compactTrajectory(bucket.trajectory);
  return {
    role_group: bucket.role_group,
    games_parsed: bucket.games_parsed,
    laning: bucket.laning,
    farm_tempo: bucket.farm_tempo,
    fights_and_objectives: bucket.fights_and_objectives,
    wards: bucket.wards,
    key_items: bucket.key_items,
    buyback_discipline: bucket.buyback_discipline,
    ...(traj ? { trajectory: traj } : {}),
  };
}

/**
 * Opening-context instruction attached to `recent_player_trends` in `runDeepReview`.
 * Pinned in `src/utils/agentPromptPin.test.ts` so changes require raising `DEEP_REVIEW_PROMPT_VERSION`.
 * @param {'core' | 'support' | null} [roleGroup]
 */
export function trendsPromptNote(roleGroup = null) {
  return roleGroup
    ? `Anonymized multi-match baseline from this player's recent cached replays. Prefer matching_role_trends (${roleGroup}) and neutral trajectory shifts (direction: up/down/flat with earlier_avg, recent_avg, and delta — interpret in match context rather than treating higher/lower as automatically better) when comparing against this match rather than mixing core and support averages; every single-game claim must still cite this match's tools.`
    : 'Anonymized multi-match baseline from this player\'s recent cached replays (factual reference context and neutral up/down/flat trajectory shifts only; every single-game claim must still cite this match\'s tools).';
}

/**
 * Strip identifiers and return a compact anonymized summary suitable for optional injection
 * into `runDeepReview`'s opening payload (and `verifyReview` sources) when `enough_sample` holds.
 *
 * When `currentRoleGroup` (`'core' | 'support'`) is supplied, highlights the matching role-group
 * baseline and trajectory so core vs support habits are never conflated.
 *
 * @param {any} trends
 * @param {{ currentRoleGroup?: 'core' | 'support' | null }} [opts]
 */
export function trendsPromptContext(trends, { currentRoleGroup = null } = {}) {
  if (!trends || trends.enough_sample !== true || !(trends.games_parsed >= TRENDS_MIN_GAMES)) return null;
  const roleGroup = currentRoleGroup === 'core' || currentRoleGroup === 'support' ? currentRoleGroup : null;
  const coreBucket = anonymizeBucket(trends.by_role_group?.core);
  const supportBucket = anonymizeBucket(trends.by_role_group?.support);
  const hasRoleBuckets = Boolean(coreBucket || supportBucket);
  const traj = compactTrajectory(trends.trajectory);
  const matchingRole = roleGroup === 'core' ? coreBucket : roleGroup === 'support' ? supportBucket : null;

  return {
    games_parsed: trends.games_parsed,
    laning: trends.laning,
    farm_tempo: trends.farm_tempo,
    fights_and_objectives: trends.fights_and_objectives,
    wards: trends.wards,
    key_items: trends.key_items,
    buyback_discipline: trends.buyback_discipline,
    ...(hasRoleBuckets ? { by_role_group: { ...(coreBucket ? { core: coreBucket } : {}), ...(supportBucket ? { support: supportBucket } : {}) } } : {}),
    ...(traj ? { trajectory: traj } : {}),
    ...(roleGroup ? { current_role_group: roleGroup } : {}),
    ...(matchingRole ? { matching_role_trends: matchingRole } : {}),
    note: trendsPromptNote(matchingRole ? roleGroup : null),
  };
}
