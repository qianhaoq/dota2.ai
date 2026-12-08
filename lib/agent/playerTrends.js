/**
 * Pure deterministic cross-match player habits aggregator (PR-12 / Phase 4.2).
 *
 * Reads 1..10 already-parsed `(trace, hero, match?)` entries — zero LLM calls,
 * zero network calls, zero replay downloads. Strictly obeys repository invariants:
 * - Unknown is not false: every metric aggregates ONLY over games where its
 *   source fields exist and are complete; missing games never contribute 0.
 * - Unknown roles stay omitted from `by_role` / `by_role_group` (never guessed).
 * - Facts & sample sizes only (#405): no subjective verdicts or fixed fault rules;
 *   trajectories report strictly neutral `up` / `down` / `flat` shifts.
 * - Standard-mode isolation: excludes Turbo (game_mode=23) and known non-standard
 *   modes/lobbies without dropping matches whose mode is unknown (recorded in gaps).
 * - Role & patch awareness: stratifies by replay-inferred core/support role and
 *   tracks per-game patch labels so single-match prompts compare like with like.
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
import { inferRoles } from './scoreboard.js';
import { CUSTOM_GAME_MODES, CUSTOM_LOBBY_TYPES, PVE_GAME_MODES, PVE_LOBBY_TYPES, classifyMatchType } from './matchType.js';
import { roleFromReplay } from './roleFromReplay.js';
import { PATCH_NAMES, gamePatch } from './patchData.js';

export const PLAYER_TRENDS_SCHEMA = 'dota2.ai/player-trends@1';
export const TRENDS_MIN_GAMES = 3;
export const TRENDS_MAX_GAMES = 10;
export const TRAJECTORY_MIN_GAMES = 4;
const SHORT_LIVED_OBSERVER_SEC = 90;
const TRACKED_KEY_ITEMS = ['black_king_bar', 'blink'];

/** Known non-standard Dota 2 game modes (PVE/Event + Ability Draft/Custom/ARDM/Mid Only/Mutation). */
export const NON_STANDARD_GAME_MODES = new Set([...PVE_GAME_MODES, ...CUSTOM_GAME_MODES]);
/** Known non-standard Dota 2 lobby types (Practice/Co-op Bots/Local Bots/Tutorial/Event/New Player/1v1 Mid/Featured). */
export const NON_STANDARD_LOBBY_TYPES = new Set([...PVE_LOBBY_TYPES, ...CUSTOM_LOBBY_TYPES]);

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
 * Classify a match's game mode / lobby type for standard-mode trend aggregation.
 * Delegates to canonical `classifyMatchType()` (excludes Turbo, PVE/Bots/Event, and Custom/Ability Draft).
 * Honors "Unknown is not false": when mode & lobby are both absent, never drops the game and instead
 * marks `unknown: true` so callers can record `mode_unknown_for_some_games`.
 *
 * @param {any} match
 * @returns {{ excluded: boolean, reason: 'turbo' | 'non_standard_mode' | null, unknown: boolean }}
 */
export function classifyTrendMatchMode(match) {
  if (!match || typeof match !== 'object') {
    return { excluded: false, reason: null, unknown: true };
  }
  const mt = classifyMatchType(match);
  if (mt.match_type === 'turbo') {
    return { excluded: true, reason: 'turbo', unknown: false };
  }
  if (mt.match_type === 'pve' || mt.match_type === 'custom') {
    return { excluded: true, reason: 'non_standard_mode', unknown: false };
  }
  const unknown = mt.is_standard_pvp !== true;
  return { excluded: false, reason: null, unknown };
}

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

function resolveGamePatchLabel(matchId, match) {
  const gp = gamePatch(matchId, match);
  const patch = gp.release ?? (gp.id != null ? PATCH_NAMES[gp.id] ?? null : null);
  return { patch, exact: Boolean(patch && gp.exact) };
}

function normalizeRoleKind(role) {
  if (role === 'core' || role === 'support') return role;
  if (role && typeof role === 'object') {
    if (role.kind === 'core' || role.kind === 'support') return role.kind;
    if (Number.isInteger(role.pos)) {
      if (role.pos >= 1 && role.pos <= 3) return 'core';
      if (role.pos === 4 || role.pos === 5) return 'support';
    }
  }
  return null;
}

function patchMajor(label) {
  if (typeof label !== 'string') return null;
  const m = /^(\d+\.\d+)/.exec(label.trim());
  return m ? m[1] : null;
}

function normalizePatchInfo(raw) {
  if (typeof raw === 'string') {
    const s = raw.trim();
    return s ? { patch: s, exact: true } : { patch: null, exact: false };
  }
  if (raw && typeof raw === 'object') {
    if (typeof raw.release === 'string' && raw.release.trim()) {
      return { patch: raw.release.trim(), exact: raw.exact !== false };
    }
    if (typeof raw.name === 'string' && raw.name.trim()) {
      const reason = String(raw.reason ?? '');
      if (raw.exact === false) {
        if (raw.how == null || /patch_of_this_game_unknown|older_than|no_data|newer_than/.test(reason)) {
          return { patch: null, exact: false };
        }
        if (/letter_release_unknown/.test(reason)) {
          const major = typeof raw.major === 'string' && raw.major.trim() ? raw.major.trim() : patchMajor(raw.name);
          return { patch: major ?? raw.name.trim(), exact: false };
        }
        return { patch: raw.name.trim(), exact: false };
      }
      return { patch: raw.name.trim(), exact: true };
    }
    if (Number.isInteger(raw.id) && PATCH_NAMES[raw.id]) {
      return { patch: PATCH_NAMES[raw.id], exact: Boolean(raw.exact) };
    }
  }
  return { patch: null, exact: false };
}

/**
 * Compare two patch labels while preserving uncertainty when either label is inexact
 * (e.g. OpenDota major-only `'7.42'` with `exact: false` vs `'7.42a'`).
 * Different major versions (e.g. `'7.41'` vs `'7.42a'`) are definitely different;
 * same-major comparisons involving an inexact label stay `'unresolved'`.
 *
 * @param {{ patch: string, exact: boolean }} a
 * @param {{ patch: string, exact: boolean }} b
 * @returns {'same' | 'different' | 'unresolved'}
 */
function comparePatchLabels(a, b) {
  if (a.exact && b.exact) return a.patch === b.patch ? 'same' : 'different';
  const majA = patchMajor(a.patch);
  const majB = patchMajor(b.patch);
  if (majA && majB && majA !== majB) return 'different';
  return 'unresolved';
}

function hasDefinitePairwiseDiff(list) {
  for (let i = 0; i < list.length; i += 1) {
    for (let j = i + 1; j < list.length; j += 1) {
      if (comparePatchLabels(list[i], list[j]) === 'different') return true;
    }
  }
  return false;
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

function computeTrajectory(samples) {
  const chrono = sortChronologically(samples);

  const lh10Series = chrono.map((g) => g.lh10).filter(isNum);
  const deaths10Series = chrono.map((g) => g.earlyDeaths).filter(isNum);
  const idle10To20Series = chrono.map((g) => g.idle10To20).filter(isNum);

  const fightGames = chrono.filter((g) => g.fightSample && g.fightSample.totalFights > 0);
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
    const oldDen = oldF.reduce((s, g) => s + g.fightSample.totalFights, 0);
    const newDen = newF.reduce((s, g) => s + g.fightSample.totalFights, 0);
    const earlierRate = oldDen > 0 ? oldF.reduce((s, g) => s + g.fightSample.myFights, 0) / oldDen : null;
    const recentRate = newDen > 0 ? newF.reduce((s, g) => s + g.fightSample.myFights, 0) / newDen : null;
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

  const lateNoBbSeries = chrono.map((g) => g.lateDeathNoBb).filter(isNum);

  return {
    lh_10m: numericSeriesTrajectory(lh10Series, { deadband: 3, round: round1 }),
    deaths_before_10: numericSeriesTrajectory(deaths10Series, { deadband: 0.35, round: round1 }),
    idle_10_to_20_s: numericSeriesTrajectory(idle10To20Series, { deadband: 10, round: Math.round }),
    fight_participation_rate: fightPart,
    obs_median_lifespan_s: obsLifespan,
    late_deaths_no_buyback_rate: numericSeriesTrajectory(lateNoBbSeries, { deadband: 0.25, round: round2 }),
  };
}

/** Extract all deterministic per-game facts once so top-level, per-role buckets, and local player_history share identical calculations. */
export function extractGameSample(g) {
  const { match_id: matchId, start_time: startTimeRaw, trace, hero, heroIdx, match, modeUnknown } = g;
  const endSec = Number.isFinite(trace.t0) && Number.isFinite(trace.n) ? trace.t0 + trace.n - 1 : 0;

  let lh10 = null;
  let earlyDeaths = null;
  // 1. Laning (0–10:00)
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
  // 2. Midgame farm tempo (10:00+ idle dead time & lane-vs-neutral gold split)
  if (Array.isArray(trace.states) && trace.states.length > heroIdx && Array.isArray(trace.buildings) && Array.isArray(trace.deaths)) {
    const fr = farmReport(trace, { hero }, { match });
    const s10To20 = Array.isArray(fr?.stretches) ? fr.stretches.find((s) => s.from === 600 && s.to === 1200) : null;
    if (isNum(s10To20?.my_idle_seconds_25s_plus)) idle10To20 = s10To20.my_idle_seconds_25s_plus;
    if (isNum(fr?.my_idle_stretches_after_10_00?.total_seconds)) idleAfter10 = fr.my_idle_stretches_after_10_00.total_seconds;
    if (isNum(fr?.my_farm_gold_split_after_10_00?.lane_share_pct)) {
      laneShareAfter10 = fr.my_farm_gold_split_after_10_00.lane_share_pct / 100;
    }
  }

  let fightSample = null;
  let conversionSample = null;
  // 3. Fight participation & post-won-fight 120s objective conversion
  if (Array.isArray(trace.deaths)) {
    if (Array.isArray(trace.states) && Array.isArray(trace.damage)) {
      const fRep = fightReport(trace, { hero }, { match });
      if (Array.isArray(fRep?.fights) && fRep.fights.length > 0) {
        fightSample = {
          totalFights: fRep.fights.length,
          myFights: fRep.fights.filter((f) => Array.isArray(f.my_team?.took_part) && f.my_team.took_part.includes(hero)).length,
        };
      }
    }
    if (Array.isArray(trace.buildings) && Array.isArray(trace.items) && Array.isArray(trace.states)) {
      const dp = decisionPoints(trace, { hero }, { match });
      const wonCount = dp?.fights_my_team_won;
      const afterWins = dp?.my_team_after_its_wins;
      if (isNum(wonCount) && wonCount > 0 && afterWins && isNum(afterWins.took_a_building) && isNum(afterWins.took_roshan)) {
        conversionSample = {
          wonFights: wonCount,
          converted: afterWins.took_a_building + afterWins.took_roshan,
        };
      }
    }
  }

  let observerLifespans = null;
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
    if (lifespans.length > 0) observerLifespans = lifespans;
  }

  let keyItemSample = null;
  // 5. Key defensive / mobility items (BKB, Blink)
  if (Array.isArray(trace.items) && trace.items[heroIdx] && typeof trace.items[heroIdx] === 'object' && Object.keys(trace.items[heroIdx]).length > 0) {
    const itl = itemTimeline(trace, { hero });
    const itemsByKey = new Map((Array.isArray(itl?.items) ? itl.items : []).map((it) => [it.item, it]));
    keyItemSample = {};
    for (const k of TRACKED_KEY_ITEMS) {
      const found = itemsByKey.get(k);
      const hasFirst = Boolean(found?.first_held && isNum(found.first_held.t));
      keyItemSample[k] = {
        held: hasFirst,
        firstHeldMin: hasFirst ? round1(found.first_held.t / 60) : null,
      };
    }
  }

  let lateDeathNoBb = null;
  let diebacks = null;
  // 6. Late-game 30:00+ buyback discipline
  if (Array.isArray(trace.buybacks) && Array.isArray(trace.deaths)) {
    const mr = macroReport(trace, { hero });
    if (endSec >= LATE_DEATH_MIN_SEC && Array.isArray(mr?.my_late_deaths_after_30_00)) {
      const allKnown = mr.my_late_deaths_after_30_00.every((d) => d.bought_back !== null);
      if (allKnown) {
        lateDeathNoBb = mr.my_late_deaths_after_30_00.filter((d) => d.bought_back === false).length;
      }
    }
    if (Array.isArray(mr?.buybacks)) {
      const mineBb = mr.buybacks.filter((b) => b.hero === hero);
      if (mineBb.every((b) => b.died_within_60s_after_buyback !== null)) {
        diebacks = mineBb.filter((b) => b.died_within_60s_after_buyback === true).length;
      }
    }
  }

  const role = roleFromReplay(trace, hero, match);
  let roleKind = role.kind === 'core' || role.kind === 'support' ? role.kind : null;
  const rolePos = Number.isInteger(role.pos) && role.pos >= 1 && role.pos <= 5 ? role.pos : null;
  if (roleKind == null && match && Array.isArray(match.players) && match.players.length === 10) {
    roleKind = inferRoleGroup(trace, hero, match);
  }
  const { patch, exact: patchExact } = resolveGamePatchLabel(matchId, match);
  const startTime = isNum(startTimeRaw) && startTimeRaw > 0
    ? startTimeRaw
    : (isNum(match?.start_time) && match.start_time > 0 ? match.start_time : null);

  return {
    match_id: matchId,
    start_time: startTime,
    hero,
    roleKind,
    rolePos,
    patch,
    patchExact,
    modeUnknown,
    lh10,
    earlyDeaths,
    idle10To20,
    idleAfter10,
    laneShareAfter10,
    fightSample,
    conversionSample,
    observerLifespans,
    keyItemSample,
    lateDeathNoBb,
    diebacks,
  };
}

function aggregateBucket(samples, { includeUnknownRoleGap = false, roleGroup = null } = {}) {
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
  const posCounts = new Map();
  const patchMap = new Map();
  let modeUnknownCount = 0;
  let patchUnknownCount = 0;
  let roleUnknownCount = 0;

  for (const s of samples) {
    heroCounts.set(s.hero, (heroCounts.get(s.hero) ?? 0) + 1);
    if (s.rolePos != null) posCounts.set(s.rolePos, (posCounts.get(s.rolePos) ?? 0) + 1);
    if (s.roleKind == null) roleUnknownCount += 1;
    if (s.modeUnknown) modeUnknownCount += 1;

    if (s.patch != null) {
      const key = `${s.patch}\0${s.patchExact ? '1' : '0'}`;
      const prev = patchMap.get(key);
      if (prev) {
        prev.games += 1;
      } else {
        patchMap.set(key, { patch: s.patch, games: 1, exact: s.patchExact });
      }
    } else {
      patchUnknownCount += 1;
    }

    if (isNum(s.lh10)) lh10Vals.push(s.lh10);
    if (isNum(s.earlyDeaths)) earlyDeathsVals.push(s.earlyDeaths);
    if (isNum(s.idle10To20)) idle10To20Vals.push(s.idle10To20);
    if (isNum(s.idleAfter10)) idleAfter10Vals.push(s.idleAfter10);
    if (isNum(s.laneShareAfter10)) laneShareAfter10Vals.push(s.laneShareAfter10);

    if (s.fightSample) {
      fightSampleGames += 1;
      totalFightsSum += s.fightSample.totalFights;
      myFightsSum += s.fightSample.myFights;
    }
    if (s.conversionSample) {
      conversionSampleGames += 1;
      wonFightsTotal += s.conversionSample.wonFights;
      wonFightsConverted += s.conversionSample.converted;
    }
    if (s.observerLifespans) {
      wardSampleGames += 1;
      myObserverLifespans.push(...s.observerLifespans);
    }
    if (s.keyItemSample) {
      for (const k of TRACKED_KEY_ITEMS) {
        const st = s.keyItemSample[k];
        itemStats[k].sampleGames += 1;
        if (st?.held && isNum(st.firstHeldMin)) {
          itemStats[k].heldGames += 1;
          itemStats[k].firstHeldMins.push(st.firstHeldMin);
        }
      }
    }
    if (isNum(s.lateDeathNoBb)) {
      lateGamesSample += 1;
      lateDeathsWithoutBbTotal += s.lateDeathNoBb;
    }
    if (isNum(s.diebacks)) {
      diebacksSampleGames += 1;
      myDiebacksTotal += s.diebacks;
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
  const obsShort = myObserverLifespans.filter((sec) => sec < SHORT_LIVED_OBSERVER_SEC).length;

  const gaps = [];
  if (samples.length < TRENDS_MIN_GAMES) {
    gaps.push({ topic: 'sample_size', reason: `only_${samples.length}_parsed_games_need_${TRENDS_MIN_GAMES}_for_stable_trends` });
  }
  if (modeUnknownCount > 0) gaps.push({ topic: 'game_mode', reason: 'mode_unknown_for_some_games' });
  if (patchUnknownCount > 0) gaps.push({ topic: 'patch', reason: 'patch_unknown_for_some_games' });
  if (includeUnknownRoleGap && roleUnknownCount > 0) {
    gaps.push({ topic: 'role', reason: 'role_unknown_for_some_games' });
    gaps.push({ topic: 'role_segmentation', reason: `${roleUnknownCount}_games_omitted_from_role_buckets_due_to_unknown_role` });
  }
  if (lh10Vals.length === 0) gaps.push({ topic: 'lane_10m_cs', reason: 'no_10m_last_hit_samples_in_parsed_traces' });
  if (idle10To20Vals.length === 0 && idleAfter10Vals.length === 0) gaps.push({ topic: 'idle_time', reason: 'no_complete_post_10m_activity_samples' });
  if (fightSampleGames === 0) gaps.push({ topic: 'fights', reason: 'no_fight_records_in_parsed_traces' });
  if (conversionSampleGames === 0) gaps.push({ topic: 'post_fight_conversion', reason: 'no_won_fight_building_records_in_parsed_traces' });
  if (wardSampleGames === 0) gaps.push({ topic: 'wards', reason: 'no_player_placed_observers_with_known_lifespan' });
  if (lateGamesSample === 0) gaps.push({ topic: 'late_buybacks', reason: 'no_30m_plus_games_with_known_buyback_status' });

  const heroes_played = [...heroCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([hero, games]) => ({ hero, games }));
  const positions_played = [...posCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0] - b[0])
    .map(([pos, games]) => ({ pos, games }));
  const patches = [...patchMap.values()]
    .sort((a, b) => b.games - a.games || b.patch.localeCompare(a.patch) || Number(b.exact) - Number(a.exact));

  return {
    ...(roleGroup ? { role_group: roleGroup } : {}),
    games_parsed: samples.length,
    enough_sample: samples.length >= TRENDS_MIN_GAMES,
    match_ids: samples.map((s) => s.match_id),
    heroes_played,
    positions_played,
    patches,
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
    trajectory: computeTrajectory(samples),
    ...(gaps.length ? { gaps } : {}),
  };
}

/**
 * Extract a compact (~1.5 KB) trend sample from one parsed replay entry so callers can stream
 * traces one at a time and release raw 1 Hz trace objects immediately for GC.
 *
 * @param {{ match_id: number | string, hero: string, trace: any, match?: any, start_time?: number | null }} item
 * @returns {{ ok: true, sample: ReturnType<typeof extractGameSample> } | { ok: false, excluded?: 'turbo' | 'non_standard_mode' }}
 */
export function extractPlayerTrendSample(item) {
  if (!item?.trace || typeof item.hero !== 'string') return { ok: false };
  const mid = Number(item.match_id) || Number(item.trace.match_id) || 0;
  const modeCheck = classifyTrendMatchMode(item.match);
  if (modeCheck.excluded) {
    return { ok: false, excluded: modeCheck.reason };
  }
  const trace = linkHeroNames(item.trace);
  const heroIdx = Array.isArray(trace.heroes) ? trace.heroes.findIndex((h) => h.key === item.hero) : -1;
  if (heroIdx < 0) return { ok: false };
  const sample = extractGameSample({
    match_id: mid,
    start_time: item.start_time ?? item.match?.start_time ?? null,
    hero: item.hero,
    heroIdx,
    trace,
    match: item.match ?? null,
    modeUnknown: modeCheck.unknown,
  });
  return { ok: true, sample };
}

/**
 * Aggregate cross-match habits across up to `TRENDS_MAX_GAMES` parsed standard-mode replay traces.
 * Accepts either full `entries` or stream-extracted `opts.prebuiltSamples` (zero raw traces held in RAM).
 * @param {{ match_id: number | string, hero: string, trace: any, match?: any, start_time?: number | null }[]} entries
 * @param {{ excluded?: { turbo?: number, non_standard_mode?: number }, prebuiltSamples?: ReturnType<typeof extractGameSample>[], gamesConsidered?: number }} [opts]
 */
export function summarizePlayerTrends(entries, opts = {}) {
  const input = Array.isArray(entries) ? entries : [];
  const prebuilt = Array.isArray(opts?.prebuiltSamples) ? opts.prebuiltSamples : null;
  const samples = [];
  const seenMatchIds = new Set();

  const preTurbo = Number.isInteger(opts?.excluded?.turbo) && opts.excluded.turbo > 0 ? opts.excluded.turbo : 0;
  const preNonStd = Number.isInteger(opts?.excluded?.non_standard_mode) && opts.excluded.non_standard_mode > 0 ? opts.excluded.non_standard_mode : 0;
  let turboExcluded = preTurbo;
  let nonStdExcluded = preNonStd;
  let considered = 0;

  if (prebuilt) {
    for (const s of prebuilt) {
      if (samples.length >= TRENDS_MAX_GAMES) break;
      if (!s || typeof s !== 'object') continue;
      const mid = Number(s.match_id) || 0;
      if (mid > 0) {
        if (seenMatchIds.has(mid)) continue;
        seenMatchIds.add(mid);
      }
      samples.push(s);
    }
    considered = Number.isInteger(opts?.gamesConsidered) && opts.gamesConsidered >= samples.length
      ? opts.gamesConsidered
      : samples.length;
  } else {
    for (const item of input) {
      if (samples.length >= TRENDS_MAX_GAMES) break;
      considered += 1;
      if (!item?.trace || typeof item.hero !== 'string') continue;
      const mid = Number(item.match_id) || Number(item.trace.match_id) || 0;
      if (mid > 0) {
        if (seenMatchIds.has(mid)) continue;
        seenMatchIds.add(mid);
      }
      const res = extractPlayerTrendSample(item);
      if (!res.ok) {
        if (res.excluded === 'turbo') turboExcluded += 1;
        else if (res.excluded === 'non_standard_mode') nonStdExcluded += 1;
        continue;
      }
      samples.push(res.sample);
    }
  }
  const allBucket = aggregateBucket(samples, { includeUnknownRoleGap: true });
  const coreSamples = samples.filter((s) => s.roleKind === 'core');
  const supportSamples = samples.filter((s) => s.roleKind === 'support');
  const unknownRoleCount = samples.length - coreSamples.length - supportSamples.length;

  const coreBucket = coreSamples.length > 0 ? aggregateBucket(coreSamples, { roleGroup: 'core' }) : null;
  const supportBucket = supportSamples.length > 0 ? aggregateBucket(supportSamples, { roleGroup: 'support' }) : null;

  return {
    schema: PLAYER_TRENDS_SCHEMA,
    games_parsed: allBucket.games_parsed,
    games_considered: considered + preTurbo + preNonStd,
    enough_sample: allBucket.enough_sample,
    match_ids: allBucket.match_ids,
    heroes_played: allBucket.heroes_played,
    role_counts: {
      core: coreSamples.length,
      support: supportSamples.length,
      unknown: unknownRoleCount,
    },
    positions_played: allBucket.positions_played,
    patches: allBucket.patches,
    excluded_games: {
      total: turboExcluded + nonStdExcluded,
      turbo: turboExcluded,
      non_standard_mode: nonStdExcluded,
    },
    by_role: {
      core: coreBucket,
      support: supportBucket,
    },
    by_role_group: {
      core: coreBucket,
      support: supportBucket,
    },
    laning: allBucket.laning,
    farm_tempo: allBucket.farm_tempo,
    fights_and_objectives: allBucket.fights_and_objectives,
    wards: allBucket.wards,
    key_items: allBucket.key_items,
    buyback_discipline: allBucket.buyback_discipline,
    trajectory: allBucket.trajectory,
    note: 'Aggregated purely from already-cached replay traces (zero downloads). Missing metrics stay null and are listed in gaps; cross-match averages are factual baselines, not automatic fault verdicts.',
    ...(allBucket.gaps ? { gaps: allBucket.gaps } : {}),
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

function anonymizeBucket(bucket, fallbackRoleGroup = null) {
  if (!bucket || typeof bucket !== 'object' || !(bucket.games_parsed > 0)) return null;
  const traj = compactTrajectory(bucket.trajectory);
  const roleGroup = bucket.role_group ?? fallbackRoleGroup;
  return {
    ...(roleGroup ? { role_group: roleGroup } : {}),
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

function buildPatchScope(patches, gamesParsed, currentPatch) {
  const list = Array.isArray(patches)
    ? patches
        .filter((p) => p && typeof p.patch === 'string' && p.patch && Number.isInteger(p.games) && p.games > 0)
        .map((p) => ({ patch: p.patch, games: p.games, exact: Boolean(p.exact) }))
    : [];
  const cur = normalizePatchInfo(currentPatch);
  const curPatch = cur.patch;
  const knownGames = list.reduce((sum, p) => sum + p.games, 0);
  const unknownGames = Math.max(0, (Number.isInteger(gamesParsed) ? gamesParsed : 0) - knownGames);
  const pairwiseDiff = hasDefinitePairwiseDiff(list);

  if (curPatch == null) {
    return {
      current_patch: null,
      same_patch_games: null,
      other_patch_games: null,
      cross_patch: pairwiseDiff ? true : null,
      patches: list,
    };
  }
  if (knownGames === 0) {
    return {
      current_patch: curPatch,
      same_patch_games: null,
      other_patch_games: null,
      cross_patch: null,
      patches: list,
    };
  }
  let same = 0;
  let other = 0;
  let unresolved = unknownGames;
  for (const p of list) {
    const cmp = comparePatchLabels(p, cur);
    if (cmp === 'same') same += p.games;
    else if (cmp === 'different') other += p.games;
    else unresolved += p.games;
  }
  const cross = other > 0 || pairwiseDiff
    ? true
    : unresolved > 0
      ? null
      : false;
  return {
    current_patch: curPatch,
    same_patch_games: unresolved > 0 ? null : same,
    other_patch_games: unresolved > 0 ? null : other,
    cross_patch: cross,
    patches: list,
  };
}

function deriveTopRoleScope(trends) {
  const rc = trends?.role_counts;
  if (rc && typeof rc === 'object') {
    const core = Number(rc.core) || 0;
    const support = Number(rc.support) || 0;
    const unknown = Number(rc.unknown) || 0;
    if (core > 0 && support > 0) return 'mixed';
    if (core > 0 && unknown === 0) return 'core';
    if (support > 0 && unknown === 0) return 'support';
  }
  return 'unknown';
}

function mergePromptGaps(bucketGaps, patchScope) {
  const list = Array.isArray(bucketGaps) ? bucketGaps.map((g) => ({ ...g })) : [];
  if (patchScope?.cross_patch === true && !list.some((g) => g?.topic === 'patch_scope')) {
    list.push({ topic: 'patch_scope', reason: 'trends_span_multiple_patches' });
  }
  return list;
}

function formatPromptContext({
  games_parsed,
  role_scope,
  positions_played,
  heroes_played,
  patch_scope,
  laning,
  farm_tempo,
  fights_and_objectives,
  wards,
  key_items,
  buyback_discipline,
  trajectory,
  current_role_group,
  matching_role_trends,
  gaps,
  note,
}) {
  return {
    games_parsed,
    role_scope,
    ...(Array.isArray(positions_played) ? { positions_played } : {}),
    ...(Array.isArray(heroes_played) ? { heroes_played } : {}),
    ...(patch_scope !== undefined ? { patch_scope } : {}),
    laning,
    farm_tempo,
    fights_and_objectives,
    wards,
    key_items,
    buyback_discipline,
    ...(trajectory ? { trajectory } : {}),
    ...(current_role_group ? { current_role_group } : {}),
    ...(matching_role_trends ? { matching_role_trends } : {}),
    note: typeof note === 'string' && note ? note : trendsPromptNote(current_role_group ?? null),
    ...(Array.isArray(gaps) && gaps.length ? { gaps } : {}),
  };
}

/**
 * Strip identifiers and return a compact role- and patch-scoped anonymized summary suitable for
 * optional injection into `runDeepReview`'s opening payload (and `verifyReview` sources) when
 * `enough_sample` holds.
 *
 * Strictly idempotent: calling again on an already-projected object (has `role_scope` and no
 * `by_role`/`by_role_group`, e.g. saved/restored via review checkpoints) returns the exact same
 * structure without recomputing scope or losing metadata, while still stripping `account_id`/`match_ids`.
 *
 * @param {any} trends
 * @param {{ currentRole?: 'core' | 'support' | { kind?: string | null, pos?: number | null } | null, currentRoleGroup?: 'core' | 'support' | null, currentPatch?: string | { release?: string | null, name?: string | null, major?: string | null, id?: number | null, exact?: boolean, how?: string | null, reason?: string | null } | null }} [opts]
 */
export function trendsPromptContext(trends, { currentRole = null, currentRoleGroup = null, currentPatch = null } = {}) {
  if (!trends || typeof trends !== 'object') return null;

  // Idempotent pass-through for already-projected contexts (e.g. checkpoint restore or repeated calls).
  if (typeof trends.role_scope === 'string' && trends.by_role === undefined && trends.by_role_group === undefined) {
    if (trends.enough_sample === false || !(trends.games_parsed >= TRENDS_MIN_GAMES)) return null;
    return formatPromptContext({
      games_parsed: trends.games_parsed,
      role_scope: trends.role_scope,
      positions_played: Array.isArray(trends.positions_played) ? trends.positions_played : undefined,
      heroes_played: Array.isArray(trends.heroes_played) ? trends.heroes_played : undefined,
      patch_scope: trends.patch_scope,
      laning: trends.laning,
      farm_tempo: trends.farm_tempo,
      fights_and_objectives: trends.fights_and_objectives,
      wards: trends.wards,
      key_items: trends.key_items,
      buyback_discipline: trends.buyback_discipline,
      trajectory: trends.trajectory && typeof trends.trajectory === 'object' ? trends.trajectory : undefined,
      current_role_group: trends.current_role_group === 'core' || trends.current_role_group === 'support' ? trends.current_role_group : undefined,
      matching_role_trends: trends.matching_role_trends && typeof trends.matching_role_trends === 'object' ? trends.matching_role_trends : undefined,
      gaps: Array.isArray(trends.gaps) ? trends.gaps : undefined,
      note: trends.note,
    });
  }

  if (trends.enough_sample !== true || !(trends.games_parsed >= TRENDS_MIN_GAMES)) return null;

  const roleKind = normalizeRoleKind(currentRole) ?? normalizeRoleKind(currentRoleGroup);
  const roleBuckets = trends.by_role && typeof trends.by_role === 'object'
    ? trends.by_role
    : (trends.by_role_group && typeof trends.by_role_group === 'object' ? trends.by_role_group : null);

  if (roleKind && roleBuckets) {
    const bucket = roleBuckets[roleKind];
    if (!bucket || bucket.enough_sample !== true || !(bucket.games_parsed >= TRENDS_MIN_GAMES)) return null;
    const patchScope = buildPatchScope(bucket.patches, bucket.games_parsed, currentPatch);
    const gaps = mergePromptGaps(bucket.gaps, patchScope);
    const traj = compactTrajectory(bucket.trajectory);
    const matchingRole = anonymizeBucket(bucket, roleKind);
    return formatPromptContext({
      games_parsed: bucket.games_parsed,
      role_scope: roleKind,
      positions_played: Array.isArray(bucket.positions_played) ? bucket.positions_played : [],
      heroes_played: Array.isArray(bucket.heroes_played) ? bucket.heroes_played : [],
      patch_scope: patchScope,
      laning: bucket.laning,
      farm_tempo: bucket.farm_tempo,
      fights_and_objectives: bucket.fights_and_objectives,
      wards: bucket.wards,
      key_items: bucket.key_items,
      buyback_discipline: bucket.buyback_discipline,
      trajectory: traj,
      current_role_group: roleKind,
      matching_role_trends: matchingRole,
      gaps,
      note: trendsPromptNote(roleKind),
    });
  }

  const roleScope = deriveTopRoleScope(trends);
  const patchScope = buildPatchScope(trends.patches, trends.games_parsed, currentPatch);
  const gaps = mergePromptGaps(trends.gaps, patchScope);
  const traj = compactTrajectory(trends.trajectory);
  return formatPromptContext({
    games_parsed: trends.games_parsed,
    role_scope: roleScope,
    positions_played: Array.isArray(trends.positions_played) ? trends.positions_played : [],
    heroes_played: Array.isArray(trends.heroes_played) ? trends.heroes_played : [],
    patch_scope: patchScope,
    laning: trends.laning,
    farm_tempo: trends.farm_tempo,
    fights_and_objectives: trends.fights_and_objectives,
    wards: trends.wards,
    key_items: trends.key_items,
    buyback_discipline: trends.buyback_discipline,
    trajectory: traj,
    gaps,
    note: trendsPromptNote(null),
  });
}
