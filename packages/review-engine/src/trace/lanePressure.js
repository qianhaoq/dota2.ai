/**
 * Observed lane-wave front proxy from `trace.creep_kills` + hero positions (PR-06).
 *
 * Pure, deterministic, no IO, no clock.
 *
 * Dota 2 replay extracts do not yet record live lane-creep entity positions; however, whenever a
 * living hero kills or denies a lane creep (`kind === 'l' | 'd' | 'u'`) while standing in a lane
 * corridor, that hero's position at the kill second is an observed proxy for where the creep wave
 * stood at that second.
 *
 * Strict invariants ("Unknown is not false"):
 * - Absent `trace.creep_kills` or `trace.states` -> returns `null` (never guesses).
 * - No lane-creep kill in that lane within `lookbackSec` (default 45 s) -> returns `null`.
 * - Killer standing in the jungle or dead (e.g. illusion / summon / global spell kill from afar)
 *   is ignored for that lane rather than projecting jungle coordinates onto a lane.
 * - If a MORE RECENT lane-creep kill inside `[t - lookbackSec, t]` has a missing hero position
 *   sample (`stateAt == null`), it could have occurred in any lane — any lane whose last placed
 *   observation is older than that unplaced kill returns `null` rather than reporting stale data.
 */
import { clock as traceClock, heroOfName, stateAt } from './query.js';

export const WAVE_LOOKBACK_SEC = 45;
export const WAVE_LANES = /** @type {const} */ (['top', 'mid', 'bot']);
const LANE_CREEP_KINDS = new Set(['l', 'd', 'u']);
/** Half-span of `x + y` from Radiant highground (-11000) to Dire highground (+11000). */
const DIAG_HALF = 11000;

/**
 * Which lane corridor `(x, y)` lies in: `'top' | 'mid' | 'bot'`, or `null` when inside a jungle.
 * Uses the same diagonal geometry as `region(x, y)` with a slightly wider side-lane corridor
 * (4400 vs 4800) so tier-3 / barracks highground lane waves stay classified in their lane.
 */
export function laneCorridorOf(x, y) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const d = y - x;
  if (Math.abs(d) < 2200) return 'mid';
  if (d > 0) return (x < -4400 || y > 4400) ? 'top' : null;
  return (x > 4400 || y < -4400) ? 'bot' : null;
}

/**
 * Project `(x, y)` onto `[0, 100]` from `team`'s own base (`0`) to the enemy base (`100`).
 * River / halfway is ~`50`. Works monotonically along all three lanes because Dota 2's map
 * is symmetric across the river `x + y = 0`.
 */
export function laneProgressForTeam(x, y, team) {
  const raw = ((x + y) + DIAG_HALF) / (2 * DIAG_HALF);
  const clamped = Math.max(0, Math.min(1, raw));
  const pct = (team === 3 ? 1 - clamped : clamped) * 100;
  return Math.round(pct);
}

/**
 * Observed wave fronts across all three lanes (`top`, `mid`, `bot`) at game second `t`,
 * expressed from `team`'s side (`2` Radiant or `3` Dire).
 *
 * Returns `null` when `trace.creep_kills` or `trace.states` is absent or `t` is non-finite.
 * Otherwise returns `{ top, mid, bot }` where each lane is either an observation object or `null`.
 */
export function observedWaveFrontsAt(trace, t, { lookbackSec = WAVE_LOOKBACK_SEC, team = 2 } = {}) {
  if (!Array.isArray(trace?.creep_kills) || !Array.isArray(trace?.states) || !Number.isFinite(t)) return null;
  if (!(team === 2 || team === 3)) return null;
  const from = t - Math.max(1, lookbackSec);
  const latest = { top: null, mid: null, bot: null };
  let latestUnplacedT = -Infinity;

  for (const row of trace.creep_kills) {
    if (!Array.isArray(row) || !Number.isFinite(row[0]) || !LANE_CREEP_KINDS.has(row[2])) continue;
    const rowT = row[0];
    if (rowT < from || rowT > t) continue;
    const hi = heroOfName(trace, row[1]);
    if (hi < 0) {
      if (rowT > latestUnplacedT) latestUnplacedT = rowT;
      continue;
    }
    const st = trace.states[hi] ? stateAt(trace, hi, rowT) : null;
    if (!st) {
      if (rowT > latestUnplacedT) latestUnplacedT = rowT;
      continue;
    }
    if (!st.alive) continue;
    const lane = laneCorridorOf(st.x, st.y);
    if (!lane) continue;
    const prev = latest[lane];
    if (!prev || rowT >= prev.rowT) {
      const progress = laneProgressForTeam(st.x, st.y, team);
      latest[lane] = {
        rowT,
        observed: true,
        progress_toward_enemy_base: progress,
        half: progress < 40 ? 'my_team_half' : progress > 60 ? 'enemy_half' : 'river',
        clock: traceClock(rowT),
        seconds_ago: Math.max(0, Math.round(t - rowT)),
        by_side: trace.heroes[hi].team === team ? 'my_team' : 'enemy',
      };
    }
  }

  const out = {};
  for (const lane of WAVE_LANES) {
    const rec = latest[lane];
    if (!rec || rec.rowT < latestUnplacedT) {
      out[lane] = null;
    } else {
      const { rowT: _rowT, ...clean } = rec;
      out[lane] = clean;
    }
  }
  return out;
}

/** Observed wave front for one lane (`'top' | 'mid' | 'bot'`) at second `t`, or `null` when unobserved. */
export function observedWaveFrontAt(trace, lane, t, opts = {}) {
  if (!WAVE_LANES.includes(lane)) return null;
  const all = observedWaveFrontsAt(trace, t, opts);
  return all ? all[lane] : null;
}
