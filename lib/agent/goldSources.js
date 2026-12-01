/**
 * Gold by where it came from, summed from the replay's gold log (`trace.gold`: [game minute, hero name index, the
 * log's reason code, gold], build.js). One reading for lane_report's how_the_lane_went and farm_report's stretches.
 *
 * - Income by source: lane creeps, neutrals, hero kills and assists, buildings, Roshan and the Tormentor (one code
 *   for both), bounty runes, and the rest (wards, couriers, codes the log does not name).
 * - lost_on_dying: what dying cost (a negative sum). Some replays' logs have no dying rows at all (15 of 209 parsed
 *   games with gold rows, 2026-11-27, deaths or not): then it is null — not known, never 0.
 * - Left out: selling (money moved, not earned) and the starting purse (reason 0 before the horn, minute < 0).
 * - The income every hero gets over time has no rows: it is in no source.
 */

const SOURCE = { 13: 'lane_creeps', 14: 'neutrals', 12: 'hero_kills_and_assists', 11: 'buildings', 15: 'roshan_and_tormentor', 17: 'bounty_runes' };
const SOLD = 6; const DYING = 1;
export const GOLD_SOURCES = ['lane_creeps', 'neutrals', 'hero_kills_and_assists', 'buildings', 'roshan_and_tormentor', 'bounty_runes', 'other'];

/** Valve `EDOTA_XP_Reason`: 0=other, 1=hero, 2=creep, 3=roshan, 4=tome/wisdom_shrine, 5=outpost. */
const XP_REASON = {
  1: 'hero',
  2: 'creep',
  3: 'roshan',
  4: 'wisdom_shrine_or_tome',
  5: 'outpost',
};
export const XP_SOURCES = ['hero', 'creep', 'roshan', 'wisdom_shrine_or_tome', 'outpost', 'other'];

/** Whether the trace carries per-source XP combat-log rows (`trace.xp_sources`, Trace v5). */
export function hasReplayXpSources(trace) {
  return Array.isArray(trace?.xp_sources) && trace.xp_sources.length > 0;
}

/**
 * XP by where it came from, summed from Trace v5 `trace.xp_sources` (`[min, heroNameIdx, reasonCode, xp]`).
 * Returns `null` when `trace.xp_sources` is absent (pre-v5 trace — unknown, never 0).
 * @param {any} trace
 * @param {number[]} heroes  name indexes (trace.names) of the heroes summed
 * @param {number} from  first game minute counted (inclusive)
 * @param {number} to  minute the sum ends before (exclusive)
 * @returns {Record<string, number>|null}
 */
export function xpBySource(trace, heroes, from, to) {
  if (!Array.isArray(trace?.xp_sources)) return null;
  const s = Object.fromEntries(XP_SOURCES.map((k) => [k, 0]));
  for (const r of trace.xp_sources) {
    if (!Array.isArray(r) || r[0] < from || r[0] >= to || !heroes.includes(r[1])) continue;
    if (Number.isFinite(r[3]) && r[3] > 0) {
      s[XP_REASON[r[2]] ?? 'other'] += Math.round(r[3]);
    }
  }
  s.earned = XP_SOURCES.reduce((a, k) => a + s[k], 0);
  return s;
}

/**
 * @param {any} trace
 * @param {number[]} heroes  name indexes (trace.names) of the heroes summed
 * @param {number} from  first game minute counted (inclusive)
 * @param {number} to  minute the sum ends before (exclusive)
 * @returns {Record<string, number>|null}  each source, lost_on_dying and earned (the sources added); null without gold rows
 */
export function goldBySource(trace, heroes, from, to) {
  if (!Array.isArray(trace.gold)) return null;
  const s = Object.fromEntries([...GOLD_SOURCES, 'lost_on_dying'].map((k) => [k, 0]));
  if (!logsDying(trace)) s.lost_on_dying = null;
  for (const g of trace.gold) {
    if (g[0] < from || g[0] >= to || !heroes.includes(g[1]) || g[2] === SOLD || (g[2] === 0 && g[0] < 0)) continue;
    if (g[2] === DYING) { if (s.lost_on_dying != null) s.lost_on_dying += g[3]; continue; }
    if (g[3] > 0) s[SOURCE[g[2]] ?? 'other'] += g[3];
  }
  s.earned = GOLD_SOURCES.reduce((a, k) => a + s[k], 0);
  return s;
}

/** a − b for every key of two goldBySource sums; null where either is not known. */
export function goldDifference(a, b) {
  return Object.fromEntries(Object.keys(a).map((k) => [k, a[k] == null || b[k] == null ? null : a[k] - b[k]]));
}

const dyingLogged = new WeakMap();
/** Whether the trace's gold log has dying rows at all: without any, what dying cost is not known. */
function logsDying(trace) {
  if (!dyingLogged.has(trace)) dyingLogged.set(trace, trace.gold.some((g) => g[2] === DYING));
  return dyingLogged.get(trace);
}

/**
 * Whether a trace carries real hero experience arrays (`trace.states[h].xp`, Trace v5).
 * Requires every hero in `trace.heroes` to have a `states[h].xp` array.
 */
export function hasReplayXp(trace) {
  if (!Array.isArray(trace?.heroes) || !trace.heroes.length || !Array.isArray(trace.states) || trace.states.length !== trace.heroes.length || !Number.isFinite(trace.t0)) {
    return false;
  }
  return trace.states.every((s) => Array.isArray(s?.xp) && s.xp.length > 0);
}

function xpSampleAt(trace, heroIndex, sec) {
  const arr = trace.states[heroIndex]?.xp;
  if (!Array.isArray(arr) || !arr.length) return null;
  const center = Math.round(sec) - trace.t0;
  for (const dt of [0, -1, 1, -2, 2]) {
    const idx = center + dt;
    if (idx >= 0 && idx < arr.length && Number.isFinite(arr[idx]) && arr[idx] >= 0) {
      return arr[idx];
    }
  }
  return null;
}

/**
 * Hero & team XP gained over `[fromMin, toMin]` (in game minutes) from Trace v5 `trace.states[h].xp`.
 * Returns `null` when the trace does not carry `states[].xp`. Missing start/end samples stay `null`
 * (never zero-filled), and a team total stays `null` if any hero on that side lacks a gain.
 */
export function xpGainForRange(trace, myTeam, fromMin, toMin) {
  if (!hasReplayXp(trace) || !(myTeam === 2 || myTeam === 3) || !Number.isFinite(fromMin) || !Number.isFinite(toMin) || toMin <= fromMin) {
    return null;
  }
  const fromSec = fromMin * 60;
  const toSec = toMin * 60;
  const xpGained = {};
  let mySum = 0; let enemySum = 0;
  let myMissing = false; let enemyMissing = false;
  for (let i = 0; i < trace.heroes.length; i += 1) {
    const h = trace.heroes[i];
    const startXp = xpSampleAt(trace, i, fromSec);
    const endXp = xpSampleAt(trace, i, toSec);
    const delta = startXp != null && endXp != null && endXp >= startXp ? Math.round(endXp - startXp) : null;
    xpGained[h.key] = delta;
    if (h.team === myTeam) {
      if (delta == null) myMissing = true;
      else mySum += delta;
    } else if (h.team === 2 || h.team === 3) {
      if (delta == null) enemyMissing = true;
      else enemySum += delta;
    }
  }
  const myTotal = myMissing ? null : mySum;
  const enemyTotal = enemyMissing ? null : enemySum;
  return {
    xp_source: 'replay_hero_xp',
    xp_gained: xpGained,
    xp_gained_total: {
      my_team: myTotal,
      enemy: enemyTotal,
      my_team_minus_enemy: myTotal != null && enemyTotal != null ? myTotal - enemyTotal : null,
    },
  };
}
