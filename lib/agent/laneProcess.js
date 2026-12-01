/**
 * How the laning stage went, read from the replay: not the 10:00 result (lane_report has that) but how it came
 * about — when the lane's gold gap opened, what it was made of, and which heroes from outside the lane came into it.
 *
 * - The lane and who was in it: laneOf (laneFromReplay.js), the same reading lane_report uses for a game without a
 *   match record.
 * - gold_gap_by_source: the gold the log says each side of the lane received or lost before 10:00, by the log's
 *   reason — lane creeps, neutrals, hero kills and assists, bounty runes, the rest (not the starting purse) — and
 *   what each side lost on dying. The income every hero gets over time has no rows: it is in neither side. Selling moves money without
 *   earning it: left out.
 * - by_two_minutes: the same sums, running, at 2:00, 4:00 … 10:00 — when the gap opened.
 * - visits: a hero not in this lane (another lane's, a roamer, a jungler — not one in no single lane who spent
 *   PART_TIME_SHARE of the lane stage here: part_time_in_this_lane), alive in this lane's third of the map,
 *   exchanging damage with a hero of the lane's other side. Seconds of that, 30 s or less apart, are one visit. Each
 *   visit says what followed while it lasted and for 10 s after: which lane heroes and which visitors died in this
 *   lane (their place the second before the death; one who had gone elsewhere and died there is not counted).
 *   Damage, not sight: a hero who came and was never in a damage exchange is not a visit here.
 * - my_lane_seconds: of the player's lane-stage seconds, how many they were dead, in their base, elsewhere, in lane.
 *
 * Unknown stays unknown: a trace without gold rows has no gold sums (null); without positions for a hero, that hero's
 * lane is not known and neither are the visits (null, and `gaps` says why).
 */
import { realDeaths, traceClock, traceRegion } from '../../packages/review-engine/src/trace/index.js';
import { ownerHeroOfName } from '../../packages/review-engine/src/trace/query.js';
import { LANE_END, LANE_FROM, laneOf } from './laneFromReplay.js';
import { goldBySource, goldDifference, xpBySource } from './goldSources.js';
import { wardPlacers } from './wardReport.js';

/** Seconds of damage exchange this far apart or closer are one visit. */
export const VISIT_GAP = 30;
/** What happened in a visit: while it lasted and this many seconds after. */
export const VISIT_AFTER = 10;
/** Minimum consecutive seconds away from the player's main lane (1:00–10:00) to count as a rotation trip (#358). */
export const ROTATION_MIN_SECONDS = 20;
const HARASS_END_SEC = 360;
const LANE_CONSUMABLES = {
  item_tango: 'tango',
  item_flask: 'healing_salve',
  item_clarity: 'clarity',
  item_enchanted_mango: 'mango',
  item_faerie_fire: 'faerie_fire',
  item_blood_grenade: 'blood_grenade',
  item_ward_observer: 'observer_ward',
  item_ward_sentry: 'sentry_ward',
  item_magic_stick: 'magic_stick',
  item_magic_wand: 'magic_wand',
  item_smoke_of_deceit: 'smoke_of_deceit',
  item_dust: 'dust',
  item_bottle: 'bottle',
};
const LOTUS_CASTS = new Set(['ability_lotus_pool', 'ability_pluck_famango']);
const LOTUS_ITEMS = new Set(['item_famango', 'item_great_famango', 'item_greater_famango']);
/**
 * A hero in no single lane who spent this share of their living lane-stage seconds (outside base) in this lane shared
 * it — a support splitting two lanes — and is not a visitor to it. On 209 parsed games, 87 of the 88 heroes in no single
 * lane spent 40% or more in their most-used lane; 9099972085's Witch Doctor split 44% bottom (Luna's lane), 56% top.
 */
export const PART_TIME_SHARE = 0.3;
const LANE_NAME = { 1: 'bot', 2: 'mid', 3: 'top' };

const third = (x, y) => { const d = y - x; return Math.abs(d) < 2200 ? 2 : d > 0 ? 3 : 1; };
const inBase = (x, y) => (x > 4200 && y > 3800) || (x < -4600 && y < -4200);

/**
 * Hero i's lane-stage seconds outside base in each lane third, and the seconds the trace does not place them (alive
 * or not not known, or alive without a position) — those could have been in any lane. Null without a state row.
 */
function laneSeconds(trace, i) {
  const st = trace.states?.[i]; if (!st) return null;
  const c = { 1: 0, 2: 0, 3: 0 }; let n = 0; let missing = 0;
  for (let s = LANE_FROM; s < LANE_END; s += 1) {
    const k = s - trace.t0;
    if (st.alive?.[k] === 0) continue;
    if (st.alive?.[k] !== 1 || st.x?.[k] == null || st.y?.[k] == null) { missing += 1; continue; }
    if (inBase(st.x[k], st.y[k])) continue;
    c[third(st.x[k], st.y[k])] += 1; n += 1;
  }
  return { c, n, missing };
}

/**
 * Whether hero i shared this lane part-time: true, false, or null when the seconds the trace does not place them
 * could tip it either way (the share is between its bounds with them all out of the lane and all in it).
 */
export function sharedLane(trace, i, lane) {
  const x = laneSeconds(trace, i); if (!x) return null;
  const all = x.n + x.missing; if (!all) return null;
  const low = x.c[lane] / all; const high = (x.c[lane] + x.missing) / all;
  return low >= PART_TIME_SHARE ? true : high < PART_TIME_SHARE ? false : null;
}

/** The share of hero i's placed lane-stage seconds outside base in this lane (what part_time_in_this_lane states). */
export function laneShare(trace, i, lane) {
  const x = laneSeconds(trace, i); return x && x.n ? x.c[lane] / x.n : null;
}

/** Where hero i stood at second s: 'dead', 'base', a lane third (1–3), or null when the trace does not say. */
function placeAt(trace, i, s) {
  const st = trace.states?.[i];
  const k = s - trace.t0;
  if (!st || k < 0) return null;
  if (st.alive?.[k] === 0) return 'dead';
  if (st.alive?.[k] !== 1 || st.x?.[k] == null || st.y?.[k] == null) return null;
  return inBase(st.x[k], st.y[k]) ? 'base' : third(st.x[k], st.y[k]);
}

/**
 * Roaming breakdown before 10:00 for a hero in no single lane (`laneOf === null`, #358 item 3):
 * per-second placement across top/mid/bot/base/dead/not_known, plus contiguous lane stays of
 * ROTATION_MIN_SECONDS or more (missing/dead/base ALWAYS breaks a run — unknown is never merged).
 */
function roamingLaneProcess(trace, h) {
  const byThird = { top: 0, mid: 0, bot: 0, base: 0, dead: 0, not_known: 0 };
  const rawRuns = []; // [fromSec, toSec, laneNum]
  let curLane = null;
  let curFrom = -1;
  let curTo = -1;
  const flush = () => {
    if (curLane != null) {
      rawRuns.push([curFrom, curTo, curLane]);
      curLane = null;
      curFrom = -1;
      curTo = -1;
    }
  };
  for (let s = LANE_FROM; s < LANE_END; s += 1) {
    const p = placeAt(trace, h, s);
    if (p === 3) byThird.top += 1;
    else if (p === 2) byThird.mid += 1;
    else if (p === 1) byThird.bot += 1;
    else if (p === 'base') byThird.base += 1;
    else if (p === 'dead') byThird.dead += 1;
    else byThird.not_known += 1;

    if (typeof p === 'number') {
      if (curLane === p) curTo = s;
      else { flush(); curLane = p; curFrom = s; curTo = s; }
    } else {
      // Missing position (null), 'dead', or 'base' ALWAYS breaks a run.
      flush();
    }
  }
  flush();

  if (byThird.top + byThird.mid + byThird.bot === 0) {
    return { unknown: byThird.not_known > 0 ? 'positions_not_known' : 'no_single_lane' };
  }

  const team = trace.heroes[h].team;
  const all = trace.heroes.map((_, i) => i);
  const nameIx = (i) => trace.names.indexOf(trace.heroes[i].npc);
  const heroOfName = new Map(all.map((i) => [nameIx(i), i]));
  const myNpc = nameIx(h);
  const hasDamage = Array.isArray(trace.damage);
  const hasDeaths = Array.isArray(trace.deaths);
  const traceEnd = typeof trace.t0 === 'number' && typeof trace.n === 'number' ? trace.t0 + trace.n - 1 : null;
  const allRealDeaths = hasDeaths ? realDeaths(trace).filter((d) => d[0] >= LANE_FROM && d[0] <= LANE_END + VISIT_AFTER) : [];

  let deathPosMissing = false;
  let deathWindowTruncated = false;
  const trips = [];
  for (const [fromSec, toSec, runLane] of rawRuns) {
    const endSec = toSec + 1; // Exclusive end covering the entire final sampled second [toSec, toSec + 1).
    const duration = endSec - fromSec;
    if (duration < ROTATION_MIN_SECONDS) continue;

    let tradedDamage = null;
    if (hasDamage && myNpc >= 0) {
      tradedDamage = false;
      for (const row of trace.damage) {
        const [sec, att, tgt, , val] = row;
        if (sec < fromSec || sec >= endSec) continue;
        if (val != null && !(val > 0)) continue;
        if (att === myNpc) {
          const other = heroOfName.get(tgt);
          if (other != null && trace.heroes[other].team !== team) { tradedDamage = true; break; }
        } else if (tgt === myNpc) {
          const other = heroOfName.get(att);
          if (other != null && trace.heroes[other].team !== team) { tradedDamage = true; break; }
        }
      }
    }

    let enemyDeathsInLane = null;
    let allyDeathsInLane = null;
    let myDeath = null;
    if (hasDeaths) {
      if (traceEnd != null && toSec + VISIT_AFTER > traceEnd) {
        deathWindowTruncated = true;
      } else {
        const windowDeaths = allRealDeaths.filter((d) => d[0] >= fromSec && d[0] <= toSec + VISIT_AFTER && heroOfName.has(d[1]));
        const where = (d) => placeAt(trace, heroOfName.get(d[1]), Math.floor(d[0]) - 1);

        const enemyNear = windowDeaths.filter((d) => trace.heroes[heroOfName.get(d[1])].team !== team);
        if (enemyNear.some((d) => where(d) == null)) {
          deathPosMissing = true;
        } else {
          enemyDeathsInLane = enemyNear.filter((d) => where(d) === runLane).length;
        }

        const allyNear = windowDeaths.filter((d) => {
          const v = heroOfName.get(d[1]);
          return v !== h && trace.heroes[v].team === team;
        });
        if (allyNear.some((d) => where(d) == null)) {
          deathPosMissing = true;
        } else {
          allyDeathsInLane = allyNear.filter((d) => where(d) === runLane).length;
        }
      }

      if (myNpc >= 0) {
        const nextPlace = placeAt(trace, h, toSec + 1);
        const myDeathInTrip = allRealDeaths.find((d) => d[1] === myNpc && d[0] >= fromSec && d[0] < endSec);
        const myDeathAfter = allRealDeaths.find((d) => d[1] === myNpc && d[0] >= endSec && d[0] <= toSec + 2);
        if (myDeathInTrip) {
          myDeath = traceClock(myDeathInTrip[0]);
        } else if (myDeathAfter) {
          if (nextPlace === 'dead') myDeath = traceClock(myDeathAfter[0]);
          else if (nextPlace !== null) myDeath = false;
        } else if (traceEnd == null || toSec + 2 <= traceEnd) {
          myDeath = false;
        }
      }
    }

    trips.push({
      lane: LANE_NAME[runLane],
      from: traceClock(fromSec),
      to: traceClock(toSec),
      duration_s: duration,
      traded_damage_with_enemy_hero: tradedDamage,
      enemy_deaths_in_lane: enemyDeathsInLane,
      ally_deaths_in_lane: allyDeathsInLane,
      my_death: myDeath,
    });
  }

  const myXpBySource = Array.isArray(trace.xp_sources) && myNpc >= 0
    ? { me: xpBySource(trace, [myNpc], -Infinity, LANE_END / 60) }
    : null;

  const gaps = [
    { topic: 'single_lane', reason: 'no_single_lane_roamer' },
    ...(byThird.not_known > 0 ? [{ topic: 'hero_positions', reason: 'position_samples_missing_before_10_00', missing_seconds: byThird.not_known }] : []),
    ...(!hasDamage ? [{ topic: 'roaming_damage', reason: 'no_damage_rows_in_trace' }] : []),
    ...(!hasDeaths ? [{ topic: 'roaming_deaths', reason: 'no_deaths_in_trace' }] : []),
    ...(deathPosMissing ? [{ topic: 'roaming_deaths', reason: 'death_position_missing_during_roaming_trip' }] : []),
    ...(deathWindowTruncated ? [{ topic: 'roaming_deaths', reason: 'trace_ends_before_roaming_death_window' }] : []),
    ...(!myXpBySource ? [{ topic: 'xp_by_source_before_10_00', reason: 'no_xp_source_rows_in_trace' }] : []),
  ];

  return {
    roaming_before_10_00: true,
    my_lane_seconds_by_third: byThird,
    roaming_trips_before_10_00: trips,
    xp_by_source_before_10_00: myXpBySource,
    gaps,
  };
}

/**
 * @param {any} trace  hero names linked
 * @param {number} h  the player's seat
 */
export function laneProcess(trace, h) {
  const lanes = trace.heroes.map((_, i) => laneOf(trace, i));
  const lane = lanes[h];
  if (lane === undefined) return { unknown: 'positions_not_known' };
  if (lane === null) return roamingLaneProcess(trace, h);
  const team = trace.heroes[h].team;
  const all = trace.heroes.map((_, i) => i);
  const inLane = all.filter((i) => lanes[i] === lane);
  if (!inLane.some((i) => trace.heroes[i].team !== team)) return { unknown: 'no_enemy_in_the_lane' };
  const notKnown = all.filter((i) => lanes[i] === undefined);
  const key = (i) => trace.heroes[i].key;
  const who = (i) => (i === h ? 'me' : trace.heroes[i].team === team ? 'ally' : 'enemy');
  const nameIx = (i) => trace.names.indexOf(trace.heroes[i].npc);
  const heroOfName = new Map(all.map((i) => [nameIx(i), i]));
  const gaps = [];
  // Heroes in no single lane who shared this one: their fights here are their lane's, not visits.
  const shared = new Map(all.filter((i) => lanes[i] === null).map((i) => [i, sharedLane(trace, i, lane)]));
  const partTime = all.filter((i) => shared.get(i) === true);
  const partSet = new Set(partTime);
  // In no single lane, and the missing positions could make them a sharer or a visitor: their fights here are neither.
  const unsettled = new Set(all.filter((i) => shared.has(i) && shared.get(i) === null));

  // Gold by source, per side of the lane, running every two minutes.
  let gold = null; let byTwo = null;
  if (Array.isArray(trace.gold) && !notKnown.length) {
    const side = (mine) => inLane.filter((i) => (trace.heroes[i].team === team) === mine).map(nameIx);
    // From the horn's purse on (goldBySource leaves the purse out); minutes before 0 are pre-horn.
    const sum = (heroes, toMinute) => goldBySource(trace, heroes, -Infinity, toMinute);
    const mine = side(true); const theirs = side(false);
    const at10 = { my_team: sum(mine, LANE_END / 60), enemy: sum(theirs, LANE_END / 60) };
    gold = {
      ...at10,
      my_team_minus_enemy: goldDifference(at10.my_team, at10.enemy),
    };
    byTwo = [2, 4, 6, 8, 10].map((m) => {
      const a = sum(mine, m).earned; const b = sum(theirs, m).earned;
      return { at: traceClock(m * 60), my_team_earned: a, enemy_earned: b, my_team_minus_enemy: a - b };
    });
    if (gold.my_team.lost_on_dying == null) gaps.push({ topic: 'lost_on_dying', reason: 'no_dying_rows_in_the_replay_s_gold_log' });
  } else gaps.push({ topic: 'gold_gap_by_source', reason: notKnown.length ? 'a_hero_s_lane_stage_positions_not_in_trace' : 'no_gold_rows_in_trace' });

  // XP by source before 10:00 (Trace v5 DOTA_COMBATLOG_XP, including Wisdom Shrine XP).
  let xpSourcesBefore10 = null;
  if (Array.isArray(trace.xp_sources) && !notKnown.length) {
    const side = (mine) => inLane.filter((i) => (trace.heroes[i].team === team) === mine).map(nameIx);
    const mine = side(true);
    const theirs = side(false);
    const mySum = xpBySource(trace, mine, -Infinity, LANE_END / 60);
    const enemySum = xpBySource(trace, theirs, -Infinity, LANE_END / 60);
    const meSum = nameIx(h) >= 0 ? xpBySource(trace, [nameIx(h)], -Infinity, LANE_END / 60) : null;
    xpSourcesBefore10 = {
      me: meSum,
      my_team: mySum,
      enemy: enemySum,
      my_team_minus_enemy: goldDifference(mySum, enemySum),
    };
  } else {
    gaps.push({ topic: 'xp_by_source_before_10_00', reason: notKnown.length ? 'a_hero_s_lane_stage_positions_not_in_trace' : 'no_xp_source_rows_in_trace' });
  }

  // Visits from outside the lane: damage exchanged with the lane's other side, inside the lane's third.
  let visits = null;
  const unplaced = new Set(); const unplacedHeroes = new Set();
  if (!notKnown.length && Array.isArray(trace.damage)) {
    const laneSet = new Set(inLane);
    const seconds = new Map(); // visitor → Set of seconds
    for (const [t, a, b] of trace.damage) {
      // Before the horn (rune fights) is not the lane stage; the trace's positions start at the horn.
      if (t < 0 || t >= LANE_END) continue;
      const ia = heroOfName.get(a); const ib = heroOfName.get(b);
      if (ia == null || ib == null || trace.heroes[ia].team === trace.heroes[ib].team) continue;
      for (const [v, o] of [[ia, ib], [ib, ia]]) {
        if (laneSet.has(v) || partSet.has(v) || !laneSet.has(o)) continue;
        const p = placeAt(trace, v, t);
        if (unsettled.has(v) && p === lane) { unplaced.add(trace.heroes[v].team === team ? 'my_team' : 'enemy'); unplacedHeroes.add(key(v)); continue; }
        // An exchange with the lane whose visitor has no position that second may have been a visit: that side's
        // visits are then not known in full (laneOf lets a tenth of a hero's lane-stage seconds go unsampled).
        if (p == null) { unplaced.add(trace.heroes[v].team === team ? 'my_team' : 'enemy'); unplacedHeroes.add(key(v)); continue; }
        if (p !== lane) continue;
        if (!seconds.has(v)) seconds.set(v, new Set());
        seconds.get(v).add(t);
      }
    }
    const deaths = realDeaths(trace).filter((d) => d[0] < LANE_END + VISIT_AFTER);
    visits = [];
    for (const [v, set] of seconds) {
      const ts = [...set].sort((x, y) => x - y);
      let from = ts[0]; let to = ts[0];
      const close = () => {
        const near = deaths.filter((d) => d[0] >= from && d[0] <= to + VISIT_AFTER && heroOfName.has(d[1]) && (laneSet.has(heroOfName.get(d[1])) || heroOfName.get(d[1]) === v));
        // A death is the visit's only where the hero fell in this lane (their place the second before): one who had
        // gone elsewhere and died there is not. A place the trace does not have: that side's counts are not known.
        const where = (d) => placeAt(trace, heroOfName.get(d[1]), Math.floor(d[0]) - 1);
        const sideOf = trace.heroes[v].team === team ? 'my_team' : 'enemy';
        if (near.some((d) => where(d) == null)) { unplaced.add(sideOf); unplacedHeroes.add(key(v)); }
        const died = near.filter((d) => where(d) === lane);
        visits.push({
          hero: key(v), side: trace.heroes[v].team === team ? 'my_team' : 'enemy', their_lane: lanes[v] == null ? 'no_single_lane' : LANE_NAME[lanes[v]], from: traceClock(from), to: traceClock(to),
          died: died.map((d) => ({ clock: traceClock(d[0]), hero: key(heroOfName.get(d[1])), who: who(heroOfName.get(d[1])) })),
          _t: from,
        });
      };
      for (const t of ts.slice(1)) { if (t - to > VISIT_GAP) { close(); from = t; } to = t; }
      close();
    }
    visits.sort((x, y) => x._t - y._t);
    for (const x of visits) delete x._t;
  } else gaps.push({ topic: 'visits', reason: notKnown.length ? 'a_hero_s_lane_stage_positions_not_in_trace' : 'no_damage_rows_in_trace' });

  if (unplaced.size) gaps.push({ topic: 'visits', reason: 'an_exchange_with_the_lane_without_the_visitor_s_position_or_lane', sides: [...unplaced].sort(), heroes: [...unplacedHeroes].sort() });
  // A side with an exchange that could not be placed: its visits listed are the ones seen, its counts not known.
  const count = (side) => (visits && !unplaced.has(side) ? (() => {
    const own = visits.filter((x) => x.side === side);
    // A death inside two overlapping visits is one death.
    const lost = (w) => new Set(own.flatMap((x) => x.died.filter((d) => d.who === w || (w === 'ally' && d.who === 'me')).map((d) => `${d.clock}|${d.hero}`))).size;
    return { visits: own.length, heroes: [...new Set(own.map((x) => x.hero))], my_team_deaths_in_them: lost('ally'), enemy_deaths_in_them: lost('enemy') };
  })() : null);

  // The player's own lane-stage seconds, and early rotation trips away from their main lane (#358).
  const where = { in_lane: 0, elsewhere: 0, in_base: 0, dead: 0, not_known: 0 };
  const awaySeq = []; // { s, kind: 'away' | 'home' | 'missing', lane3?, region? }
  for (let s = LANE_FROM; s < LANE_END; s += 1) {
    const p = placeAt(trace, h, s);
    where[p == null ? 'not_known' : p === 'dead' ? 'dead' : p === 'base' ? 'in_base' : p === lane ? 'in_lane' : 'elsewhere'] += 1;
    if (p == null) {
      awaySeq.push({ s, kind: 'missing' });
    } else if (typeof p === 'number' && p !== lane) {
      const k = s - trace.t0;
      const st = trace.states[h];
      awaySeq.push({ s, kind: 'away', lane3: p, region: traceRegion(st.x[k], st.y[k]) });
    } else {
      awaySeq.push({ s, kind: 'home' });
    }
  }

  let myRotations = null;
  if (where.not_known > 0) {
    // Missing player positions in 1:00–10:00 could hide, split, or merge rotation trips: never bridge unknown seconds as away.
    gaps.push({ topic: 'my_rotations_before_10_00', reason: 'player_positions_missing_in_lane_stage' });
  } else {
    const rawTrips = [];
    let start = -1;
    for (let idx = 0; idx < awaySeq.length; idx += 1) {
      if (awaySeq[idx].kind === 'away') {
        if (start < 0) start = idx;
      } else if (start >= 0) {
        rawTrips.push([start, idx - 1]);
        start = -1;
      }
    }
    if (start >= 0) rawTrips.push([start, awaySeq.length - 1]);

    const myNpc = nameIx(h);
    const traceEnd = typeof trace.t0 === 'number' && typeof trace.n === 'number' ? trace.t0 + trace.n - 1 : null;
    const hasDeaths = Array.isArray(trace.deaths);
    const allRealDeaths = hasDeaths ? realDeaths(trace).filter((d) => d[0] >= LANE_FROM && d[0] <= LANE_END + 15) : [];
    const hasRunes = Array.isArray(trace.runes);
    const hasDamage = Array.isArray(trace.damage);
    const placers = wardPlacers(trace);
    const lanePartners = inLane.filter((i) => i !== h && trace.heroes[i].team === team);
    const partnerNpcs = new Set(lanePartners.map(nameIx));
    if (!hasDeaths) gaps.push({ topic: 'rotation_deaths', reason: 'no_deaths_in_trace' });
    if (!hasRunes) gaps.push({ topic: 'rotation_runes', reason: 'no_runes_in_trace' });
    if (placers === undefined) gaps.push({ topic: 'rotation_wards', reason: 'no_ward_placements_in_trace' });

    let ambiguousWardsDuringTrip = false;
    const trips = [];
    for (const [aIdx, bIdx] of rawTrips) {
      const from = awaySeq[aIdx].s;
      const to = awaySeq[bIdx].s;
      const end = to + 1; // Exclusive end boundary covering the entire final sampled second [to, to + 1) (Codex P2 on #466).
      const seconds = end - from;
      if (seconds < ROTATION_MIN_SECONDS) continue;
      const laneCounts = new Map();
      const regionCounts = new Map();
      for (let j = aIdx; j <= bIdx; j += 1) {
        const row = awaySeq[j];
        laneCounts.set(row.lane3, (laneCounts.get(row.lane3) ?? 0) + 1);
        if (row.region) regionCounts.set(row.region, (regionCounts.get(row.region) ?? 0) + 1);
      }
      const destLane = [...laneCounts.entries()].sort((x, y) => y[1] - x[1])[0]?.[0];
      const destRegion = [...regionCounts.entries()].sort((x, y) => y[1] - x[1])[0]?.[0] ?? null;
      // trace.runes records power-rune modifier additions (activations, not pickups: bottled runes activate later; Codex P1 on #466).
      const powerRunesActivated = hasRunes
        ? trace.runes.filter((r) => r[1] === myNpc && r[0] >= from && r[0] < end).map((r) => r[2])
        : null;
      let wardsPlaced = null;
      if (placers !== undefined && Array.isArray(trace.wards)) {
        let observers = 0; let sentries = 0; let ambiguous = false;
        trace.wards.forEach((w, wi) => {
          if (w[0] == null || w[0] < from || w[0] >= end) return;
          if (placers[wi] === h) {
            if (w[3] === 'o') observers += 1; else if (w[3] === 's') sentries += 1;
          } else if (placers[wi] === null && w[2] === team) {
            ambiguous = true;
          }
        });
        if (ambiguous) {
          ambiguousWardsDuringTrip = true;
          wardsPlaced = null;
        } else {
          wardsPlaced = { observers, sentries };
        }
      }
      let enemyDeathsDamaged = null;
      if (hasDeaths && hasDamage && traceEnd != null && to + 10 <= traceEnd) {
        // Count enemy deaths in [from, end + 10] where the player damaged that enemy during the trip [from, end) within 15 s before the death.
        const dmgByTarget = new Map();
        for (const [sec, att, tgt] of trace.damage) {
          if (att === myNpc && sec >= from && sec < end) {
            if (!dmgByTarget.has(tgt)) dmgByTarget.set(tgt, []);
            dmgByTarget.get(tgt).push(sec);
          }
        }
        enemyDeathsDamaged = allRealDeaths
          .filter((d) => {
            if (d[0] < from || d[0] > to + 10) return false;
            const victim = heroOfName.get(d[1]);
            if (victim == null || trace.heroes[victim].team === team) return false;
            const hits = dmgByTarget.get(d[1]);
            return Boolean(hits && hits.some((sec) => sec <= d[0] && d[0] - sec <= 15));
          })
          .map((d) => ({ hero: key(heroOfName.get(d[1])), clock: traceClock(d[0]) }));
      }
      let myDeath = null;
      if (hasDeaths) {
        // Death during [from, end), or immediately ending the trip (next sampled second is dead rather than back in lane/base).
        const myDeathRow = allRealDeaths.find((d) => d[1] === myNpc && d[0] >= from && (d[0] < end || (d[0] <= to + 2 && placeAt(trace, h, to + 1) === 'dead')));
        if (myDeathRow) myDeath = traceClock(myDeathRow[0]);
        else if (traceEnd != null && to + 2 <= traceEnd) myDeath = false;
      }
      const partnerDeaths = !hasDeaths || notKnown.length
        ? null
        : allRealDeaths
          .filter((d) => d[0] >= from && d[0] < end && partnerNpcs.has(d[1]))
          .map((d) => ({ hero: key(heroOfName.get(d[1])), clock: traceClock(d[0]) }));
      trips.push({
        from: traceClock(from),
        to: traceClock(to),
        seconds,
        destination_lane: destLane ? LANE_NAME[destLane] : null,
        destination_region: destRegion,
        power_runes_activated: powerRunesActivated,
        wards_placed: wardsPlaced,
        enemy_deaths_i_damaged: enemyDeathsDamaged,
        my_death: myDeath,
        lane_partner_deaths_while_away: partnerDeaths,
      });
    }
    if (ambiguousWardsDuringTrip) gaps.push({ topic: 'rotation_wards', reason: 'ward_placer_not_known_during_trip' });
    const allEnemyDeathsKnown = hasDeaths && hasDamage && trips.every((x) => x.enemy_deaths_i_damaged !== null);
    const allPartnerDeathsKnown = hasDeaths && !notKnown.length && trips.every((x) => x.lane_partner_deaths_while_away !== null);
    myRotations = {
      trips_total: trips.length,
      seconds_away_in_trips: trips.reduce((sum, x) => sum + x.seconds, 0),
      trips_with_enemy_death_i_damaged: allEnemyDeathsKnown ? trips.filter((x) => x.enemy_deaths_i_damaged.length > 0).length : null,
      trips_where_lane_partner_died: allPartnerDeathsKnown ? trips.filter((x) => x.lane_partner_deaths_while_away.length > 0).length : null,
      trips,
    };
  }

  const myNpc = nameIx(h);
  // Early trading (0:00–6:00) against this lane's enemies (including established part-time enemies while
  // they are in this lane's third), split by basic attacks vs spells/items.
  const laneEnemies = inLane.filter((i) => trace.heroes[i].team !== team);
  const partTimeEnemies = partTime.filter((i) => trace.heroes[i].team !== team);
  const unsettledEnemy = [...unsettled].some((i) => trace.heroes[i].team !== team);
  let earlyHarass = null;
  if (Array.isArray(trace.damage) && !notKnown.length && !unsettledEnemy && myNpc >= 0) {
    const laneEnemySet = new Set(laneEnemies);
    const partTimeEnemySet = new Set(partTimeEnemies);
    let dealtAttacks = 0; let dealtSpells = 0;
    let takenAttacks = 0; let takenSpells = 0;
    let badVal = false;
    let partTimePosMissing = false;
    for (const row of trace.damage) {
      const [sec, att, tgt, infl, val] = row;
      if (sec < 0 || sec >= HARASS_END_SEC) continue;
      const aOwn = ownerHeroOfName(trace, att);
      const tHero = heroOfName.get(tgt) ?? -1;
      if (!aOwn || tHero < 0) continue;
      let isDealt = false;
      let isTaken = false;
      if (aOwn.hero === h && (laneEnemySet.has(tHero) || partTimeEnemySet.has(tHero))) {
        if (partTimeEnemySet.has(tHero)) {
          const p = placeAt(trace, tHero, sec);
          if (p == null) { partTimePosMissing = true; break; }
          if (p !== lane) continue;
        }
        isDealt = true;
      } else if (tHero === h && (laneEnemySet.has(aOwn.hero) || partTimeEnemySet.has(aOwn.hero))) {
        if (partTimeEnemySet.has(aOwn.hero)) {
          const p = placeAt(trace, aOwn.hero, sec);
          if (p == null) { partTimePosMissing = true; break; }
          if (p !== lane) continue;
        }
        isTaken = true;
      }
      if (!isDealt && !isTaken) continue;
      if (!Number.isFinite(val)) { badVal = true; break; }
      if (!(val > 0)) continue;
      if (isDealt) {
        if (infl < 0) dealtAttacks += val; else dealtSpells += val;
      } else if (infl < 0) takenAttacks += val; else takenSpells += val;
    }
    if (!badVal && !partTimePosMissing) {
      earlyHarass = {
        from: '0:00',
        to: traceClock(HARASS_END_SEC),
        lane_enemies: laneEnemies.map(key),
        ...(partTimeEnemies.length ? { part_time_lane_enemies: partTimeEnemies.map(key) } : {}),
        dealt: Math.round(dealtAttacks + dealtSpells),
        dealt_attacks: Math.round(dealtAttacks),
        dealt_spells_and_items: Math.round(dealtSpells),
        taken: Math.round(takenAttacks + takenSpells),
        taken_attacks: Math.round(takenAttacks),
        taken_spells_and_items: Math.round(takenSpells),
      };
    } else {
      gaps.push({
        topic: 'early_harass_damage_0_6',
        reason: partTimePosMissing ? 'part_time_enemy_position_missing_during_exchange' : 'incomplete_damage_values_in_trace',
      });
    }
  } else {
    gaps.push({
      topic: 'early_harass_damage_0_6',
      reason: !Array.isArray(trace.damage) ? 'no_damage_rows_in_trace' : 'lane_roster_not_settled',
    });
  }

  // Lane sustain / vision / utility purchases (pre-horn through 10:00) + observed Healing Lotus activity.
  let laneConsumables = null;
  if (Array.isArray(trace.purchases) && myNpc >= 0) {
    const byItem = {};
    let totalPurchases = 0;
    for (const r of trace.purchases) {
      if (r[1] !== myNpc || !Number.isFinite(r[0]) || r[0] >= LANE_END) continue;
      const itemKey = trace.names?.[r[2]];
      const short = itemKey ? LANE_CONSUMABLES[itemKey] : null;
      if (!short) continue;
      byItem[short] = (byItem[short] ?? 0) + 1;
      totalPurchases += 1;
    }
    let lotusActions = null;
    if (Array.isArray(trace.casts) && Array.isArray(trace.item_uses)) {
      let c = 0;
      for (const r of trace.casts) if (r[1] === myNpc && r[0] >= 0 && r[0] < LANE_END && LOTUS_CASTS.has(trace.names?.[r[2]])) c += 1;
      for (const r of trace.item_uses) if (r[1] === myNpc && r[0] >= 0 && r[0] < LANE_END && LOTUS_ITEMS.has(trace.names?.[r[2]])) c += 1;
      lotusActions = c;
    } else {
      gaps.push({ topic: 'lotus_pool', reason: 'no_casts_or_item_uses_in_trace' });
    }
    laneConsumables = {
      by_item: byItem,
      total_purchases: totalPurchases,
      lotus_pool_actions_observed: lotusActions,
    };
  } else {
    gaps.push({ topic: 'lane_consumables_0_10', reason: 'no_purchases_in_trace' });
  }

  // Neutral creep kills & neutral gold before 10:00 (pulling / contesting / early jungling).
  let neutralActivity = null;
  const hasCreeps = Array.isArray(trace.creep_kills);
  const hasGold = Array.isArray(trace.gold);
  if ((hasCreeps || hasGold) && myNpc >= 0) {
    const neutralRows = hasCreeps
      ? trace.creep_kills.filter((r) => r[1] === myNpc && r[2] === 'n' && r[0] < LANE_END).sort((a, b) => a[0] - b[0])
      : null;
    const neutralGold = hasGold ? goldBySource(trace, [myNpc], -Infinity, LANE_END / 60).neutrals : null;
    neutralActivity = {
      my_neutral_kills: neutralRows ? neutralRows.length : null,
      first_neutral_kill_at: neutralRows?.length ? traceClock(neutralRows[0][0]) : null,
      my_neutral_gold: neutralGold,
    };
    if (!hasCreeps) gaps.push({ topic: 'neutral_kills_before_10', reason: 'no_creep_kills_in_trace' });
  } else {
    gaps.push({ topic: 'neutral_activity_before_10', reason: 'no_creep_kills_or_gold_in_trace' });
  }

  return {
    lane: LANE_NAME[lane],
    heroes_in_lane: Object.fromEntries(inLane.map((i) => [key(i), who(i)])),
    gold_gap_by_source: gold, by_two_minutes: byTwo,
    xp_by_source_before_10_00: xpSourcesBefore10,
    early_harass_damage_0_6: earlyHarass,
    lane_consumables_0_10: laneConsumables,
    neutral_activity_before_10: neutralActivity,
    // Shared the lane without being in one lane only: not visitors, and not in the gold sums above (the lane's result
    // is read over the heroes in this lane only, as lane_report's is).
    part_time_in_this_lane: partTime.map((i) => ({
      hero: key(i), side: trace.heroes[i].team === team ? 'my_team' : 'enemy', share_of_lane_stage_here: Math.round(laneShare(trace, i, lane) * 100) / 100,
      // All they earned before 10:00, by source, in whichever lane: what the sums above leave out of this side.
      gold_before_10_00_anywhere: Array.isArray(trace.gold) ? goldBySource(trace, [nameIx(i)], -Infinity, LANE_END / 60) : null,
    })),
    // The sums and the lane's result are over the heroes in this lane only. With a part-time sharer on one side, the
    // two sides may be compared one hero against two: say so beside them.
    ...(partTime.length ? { roster_note: {
      heroes_in_lane: { my_team: inLane.filter((i) => trace.heroes[i].team === team).length, enemy: inLane.filter((i) => trace.heroes[i].team !== team).length },
      part_time: { my_team: partTime.filter((i) => trace.heroes[i].team === team).map(key), enemy: partTime.filter((i) => trace.heroes[i].team !== team).map(key) },
      note: 'gold_gap_by_source, by_two_minutes and lane_report\'s lane_result compare only the heroes in this lane; a part-time sharer\'s gold is not in them (their own, earned in any lane, is under part_time_in_this_lane). With a different number of heroes in the lane on the two sides, part of the gap is that difference.',
    } } : {}),
    visits, enemy_visits: count('enemy'), my_team_visits: count('my_team'),
    my_lane_seconds: { from: traceClock(LANE_FROM), to: traceClock(LANE_END), ...where },
    my_rotations_before_10_00: myRotations,
    ...(notKnown.length ? { heroes_whose_lane_is_not_known: notKnown.map(key) } : {}),
    gaps,
  };
}

export const LANE_PROCESS_RULE = `gold_gap_by_source: gold the log says each side of the lane received before 10:00, by source, and lost on dying (the income every hero gets over time is in neither side); visits: a hero from outside the lane exchanging damage with the lane's other side inside the lane's third of the map, seconds ${VISIT_GAP} s or less apart are one visit, died = heroes of the lane or the visitor who died in this lane during it or ${VISIT_AFTER} s after; a hero who came without exchanging damage is not counted; a hero in no single lane who spent ${PART_TIME_SHARE * 100}% or more of the lane stage in this lane shared it (part_time_in_this_lane): not a visitor, and not in the gold sums — roster_note says when that leaves the sides uneven; a side's visit counts are null (not known) when one of its heroes exchanged damage with the lane at a second the replay has no position for them; my_rotations_before_10_00: trips between 1:00 and 10:00 where the player stayed alive outside base in another lane's third for ${ROTATION_MIN_SECONDS} s or more, with destination, power_runes_activated (power-rune buff modifier activations from trace.runes — not rune pickups, bottled runes, bounty, water or wisdom runes), wards placed (null if a same-team ward during the trip has an unknown placer), enemy deaths in [from, to + 10 s] that the player damaged during [from, to + 1 s) within 15 s before the death, whether the player died on the trip, and any fixed lane partner deaths while away (null when positions or source logs are missing); roaming_before_10_00: when the player spent under 60% of 1:00–10:00 in any single lane, my_lane_seconds_by_third counts seconds per lane third (top/mid/bot/base/dead/not_known) and roaming_trips_before_10_00 lists contiguous stays of ${ROTATION_MIN_SECONDS} s or more in one lane third (broken by missing positions, base, or death) with whether the player traded hero damage during [from, to + 1 s), enemy and ally deaths in that lane within [from, to + ${VISIT_AFTER} s] (null when any death's pre-death position or the log is missing), and my_death`;

/** Measured by scripts/calibrate-lane-process.mjs on 209 parsed games with gold rows (1225 lane sides), plus early_rotations on 59 games (562 single-lane heroes, 302 trips), 2026-11-27. */
export const LANE_PROCESS_REFERENCE = 'On 209 parsed games: in the 444 lane sides that lost their lane in the 194 games whose gold log has dying rows, the gold behind from hero kills, assists and dying (netted together) added up to about as much as the gold behind from lane creeps (255k against 286k), and was the larger part in 44% of them (197). How many times enemies visited a lane did not go with losing it (lost 39% with no visit, 37% with three or more); visits that cost the lane side more deaths in the lane than the enemy did (one or more net) did: lost 48% (141 of 295), against 36% (333 of 930) otherwise. 168 of the 1225 lane sides had a hero sharing the lane part-time (their sums leave that hero out); without them the same holds (45% of 392; 46% against 35%). On 59 games (562 single-lane heroes, 302 early rotation trips of 20 s+ before 10:00): 56% (170/302) included an enemy death the player damaged, 20% (59/302) placed a ward, 8% (24/302) activated a power rune, and in 7% (22/302) a fixed lane partner died while the player was away. A reference for how much each part usually weighs, not what happened here.';
