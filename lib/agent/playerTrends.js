/**
 * Pure deterministic cross-match player habits aggregator (PR-12).
 *
 * Reads 1..10 already-parsed `(trace, hero, match?)` entries — zero LLM calls,
 * zero network calls, zero replay downloads. Strictly obeys repository invariants:
 * - Unknown is not false: every metric aggregates ONLY over games where its
 *   source fields exist and are complete; missing games never contribute 0.
 * - Facts & sample sizes only (#405): no subjective verdicts or fixed fault rules.
 */
import {
  itemTimeline,
  linkHeroNames,
  realDeaths,
} from '../../packages/review-engine/src/trace/index.js';
import { laneReport } from './knowledgeTools.js';
import { farmReport } from './farmReport.js';
import { fightReport } from './fightReport.js';
import { decisionPoints } from './decisionPoints.js';
import { wardPlacers } from './wardReport.js';
import { LATE_DEATH_MIN_SEC, macroReport } from './macroReport.js';

export const PLAYER_TRENDS_SCHEMA = 'dota2.ai/player-trends@1';
export const TRENDS_MIN_GAMES = 3;
export const TRENDS_MAX_GAMES = 10;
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
 * Aggregate cross-match habits across up to `TRENDS_MAX_GAMES` parsed replay traces.
 * @param {{ match_id: number | string, hero: string, trace: any, match?: any }[]} entries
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
    valid.push({ match_id: mid, hero: item.hero, heroIdx, trace, match: item.match ?? null });
  }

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

  for (const g of valid) {
    const { trace, hero, heroIdx, match } = g;
    heroCounts.set(hero, (heroCounts.get(hero) ?? 0) + 1);
    const endSec = Number.isFinite(trace.t0) && Number.isFinite(trace.n) ? trace.t0 + trace.n - 1 : 0;

    // 1. Laning (0–10:00)
    if (endSec >= 600) {
      const lr = laneReport(trace, { hero }, { match });
      const lh10 = lr?.last_hits_at_10_00?.[hero];
      if (isNum(lh10)) lh10Vals.push(lh10);

      if (Array.isArray(trace.deaths)) {
        const myNpc = trace.names?.indexOf(trace.heroes[heroIdx].npc) ?? -1;
        if (myNpc >= 0) {
          const d10 = realDeaths(trace).filter((d) => d[1] === myNpc && d[0] < 600).length;
          earlyDeathsVals.push(d10);
        }
      }
    }

    // 2. Midgame farm tempo (10:00+ idle dead time & lane-vs-neutral gold split)
    if (Array.isArray(trace.buildings) && Array.isArray(trace.deaths)) {
      const fr = farmReport(trace, { hero }, { match });
      const s10To20 = Array.isArray(fr?.stretches) ? fr.stretches.find((s) => s.from === 600 && s.to === 1200) : null;
      if (isNum(s10To20?.my_idle_seconds_25s_plus)) idle10To20Vals.push(s10To20.my_idle_seconds_25s_plus);
      if (isNum(fr?.my_idle_stretches_after_10_00?.total_seconds)) idleAfter10Vals.push(fr.my_idle_stretches_after_10_00.total_seconds);
      if (isNum(fr?.my_farm_gold_split_after_10_00?.lane_share_pct)) {
        laneShareAfter10Vals.push(fr.my_farm_gold_split_after_10_00.lane_share_pct / 100);
      }
    }

    // 3. Fight participation & post-won-fight 120s objective conversion
    if (Array.isArray(trace.deaths)) {
      if (Array.isArray(trace.states) && Array.isArray(trace.damage)) {
        const fRep = fightReport(trace, { hero }, { match });
        if (Array.isArray(fRep?.fights) && fRep.fights.length > 0) {
          fightSampleGames += 1;
          totalFightsSum += fRep.fights.length;
          myFightsSum += fRep.fights.filter((f) => Array.isArray(f.my_team?.took_part) && f.my_team.took_part.includes(hero)).length;
        }
      }
      if (Array.isArray(trace.buildings) && Array.isArray(trace.items) && Array.isArray(trace.states)) {
        const dp = decisionPoints(trace, { hero }, { match });
        const wonCount = dp?.fights_my_team_won;
        const afterWins = dp?.my_team_after_its_wins;
        if (isNum(wonCount) && wonCount > 0 && afterWins && isNum(afterWins.took_a_building) && isNum(afterWins.took_roshan)) {
          conversionSampleGames += 1;
          wonFightsTotal += wonCount;
          wonFightsConverted += afterWins.took_a_building + afterWins.took_roshan;
        }
      }
    }

    // 4. Observer lifespan quality (pooled over all player-placed observers with known lifespan)
    const placers = wardPlacers(trace);
    if (Array.isArray(placers)) {
      const lifespans = [];
      for (let i = 0; i < trace.wards.length; i += 1) {
        const w = trace.wards[i];
        if (placers[i] === heroIdx && w[3] === 'o' && w[0] != null && w[1] != null) {
          lifespans.push(Math.max(0, Math.round(w[1] - w[0])));
        }
      }
      if (lifespans.length > 0) {
        wardSampleGames += 1;
        myObserverLifespans.push(...lifespans);
      }
    }

    // 5. Key defensive / mobility items (BKB, Blink)
    if (Array.isArray(trace.items) && trace.items[heroIdx] && typeof trace.items[heroIdx] === 'object' && Object.keys(trace.items[heroIdx]).length > 0) {
      const itl = itemTimeline(trace, { hero });
      const itemsByKey = new Map((Array.isArray(itl?.items) ? itl.items : []).map((it) => [it.item, it]));
      for (const k of TRACKED_KEY_ITEMS) {
        itemStats[k].sampleGames += 1;
        const found = itemsByKey.get(k);
        if (found?.first_held && isNum(found.first_held.t)) {
          itemStats[k].heldGames += 1;
          itemStats[k].firstHeldMins.push(round1(found.first_held.t / 60));
        }
      }
    }

    // 6. Late-game 30:00+ buyback discipline
    if (Array.isArray(trace.buybacks) && Array.isArray(trace.deaths)) {
      const mr = macroReport(trace, { hero });
      if (endSec >= LATE_DEATH_MIN_SEC && Array.isArray(mr?.my_late_deaths_after_30_00)) {
        const allKnown = mr.my_late_deaths_after_30_00.every((d) => d.bought_back !== null);
        if (allKnown) {
          lateGamesSample += 1;
          lateDeathsWithoutBbTotal += mr.my_late_deaths_after_30_00.filter((d) => d.bought_back === false).length;
        }
      }
      if (Array.isArray(mr?.buybacks)) {
        const mineBb = mr.buybacks.filter((b) => b.hero === hero);
        if (mineBb.every((b) => b.died_within_60s_after_buyback !== null)) {
          diebacksSampleGames += 1;
          myDiebacksTotal += mineBb.filter((b) => b.died_within_60s_after_buyback === true).length;
        }
      }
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

  const gaps = [];
  if (valid.length < TRENDS_MIN_GAMES) {
    gaps.push({ topic: 'sample_size', reason: `only_${valid.length}_parsed_games_need_${TRENDS_MIN_GAMES}_for_stable_trends` });
  }
  if (lh10Vals.length === 0) gaps.push({ topic: 'lane_10m_cs', reason: 'no_10m_last_hit_samples_in_parsed_traces' });
  if (idle10To20Vals.length === 0 && idleAfter10Vals.length === 0) gaps.push({ topic: 'idle_time', reason: 'no_complete_post_10m_activity_samples' });
  if (fightSampleGames === 0) gaps.push({ topic: 'fights', reason: 'no_fight_records_in_parsed_traces' });
  if (conversionSampleGames === 0) gaps.push({ topic: 'post_fight_conversion', reason: 'no_won_fight_building_records_in_parsed_traces' });
  if (wardSampleGames === 0) gaps.push({ topic: 'wards', reason: 'no_player_placed_observers_with_known_lifespan' });
  if (lateGamesSample === 0) gaps.push({ topic: 'late_buybacks', reason: 'no_30m_plus_games_with_known_buyback_status' });

  return {
    schema: PLAYER_TRENDS_SCHEMA,
    games_parsed: valid.length,
    games_considered: list.length,
    enough_sample: valid.length >= TRENDS_MIN_GAMES,
    match_ids: valid.map((g) => g.match_id),
    heroes_played: [...heroCounts.entries()].sort((a, b) => b[1] - a[1]).map(([hero, games]) => ({ hero, games })),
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
    note: 'Aggregated purely from already-cached replay traces (zero downloads). Missing metrics stay null and are listed in gaps; cross-match averages are factual baselines, not automatic fault verdicts.',
    ...(gaps.length ? { gaps } : {}),
  };
}

/**
 * Strip identifiers and return a compact anonymized summary suitable for optional injection
 * into `runDeepReview`'s opening payload (and `verifyReview` sources) when `enough_sample` holds.
 */
export function trendsPromptContext(trends) {
  if (!trends || trends.enough_sample !== true || !(trends.games_parsed >= TRENDS_MIN_GAMES)) return null;
  return {
    games_parsed: trends.games_parsed,
    laning: trends.laning,
    farm_tempo: trends.farm_tempo,
    fights_and_objectives: trends.fights_and_objectives,
    wards: trends.wards,
    key_items: trends.key_items,
    buyback_discipline: trends.buyback_discipline,
    note: 'Anonymized multi-match baseline from this player\'s recent cached replays (reference context only; every single-game claim must still cite this match\'s tools).',
  };
}
