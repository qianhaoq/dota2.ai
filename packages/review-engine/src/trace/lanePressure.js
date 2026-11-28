/**
 * Observed lane-wave front proxy from Trace v4 `trace.lane_kills` + hero positions (PR-06).
 *
 * Pure, deterministic, no IO, no clock.
 *
 * Dota 2 replay extracts do not yet record live lane-creep entity positions; however, Trace v4
 * records `trace.lane_kills` containing ONLY lane-creep kills whose locality is established:
 *   - `[t, heroNameIdx, x, y]` when the combat log carried explicit non-zero kill coordinates; or
 *   - `[t, heroNameIdx]` when a confirmed non-illusion hero (`attacker_illusion === false`) killed
 *     or denied a lane creep with a direct basic attack (no spell/DoT `inflictor`), guaranteeing
 *     the creep stood within the real hero's attack range.
 *
 * Strict invariants ("Unknown is not false"):
 * - Absent `trace.lane_kills` (pre-v4 traces that merged illusion & spell kills) -> returns `null`.
 * - Illusion kills, unknown `attacker_illusion`, and spell/DoT kills without coordinates are never
 *   in `trace.lane_kills` and therefore never fabricate a wave at the hero's position.
 * - No verified-local lane-creep kill in that lane within `lookbackSec` (default 45 s) -> `null`.
 * - If a MORE RECENT local kill inside `[t - lookbackSec, t]` lacks a position sample (`stateAt == null`),
 *   any lane whose last placed observation is older than that unplaced kill returns `null`.
 */
import { clock as traceClock, heroOfName, stateAt } from './query.js';

export const WAVE_LOOKBACK_SEC = 45;
export const WAVE_LANES = /** @type {const} */ (['top', 'mid', 'bot']);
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
 * Returns `null` when `trace.lane_kills` is absent (pre-v4 trace), `t` is non-finite, or
 * positions cannot be resolved (no `trace.states` and no explicit kill coordinates).
 * Otherwise returns `{ top, mid, bot }` where each lane is either an observation object or `null`.
 */
export function observedWaveFrontsAt(trace, t, { lookbackSec = WAVE_LOOKBACK_SEC, team = 2 } = {}) {
  if (!Array.isArray(trace?.lane_kills) || !Number.isFinite(t)) return null;
  if (!(team === 2 || team === 3)) return null;
  const hasStates = Array.isArray(trace.states);
  const hasAnyExplicitLoc = trace.lane_kills.some((r) => Array.isArray(r) && Number.isFinite(r[2]) && Number.isFinite(r[3]));
  if (!hasStates && !hasAnyExplicitLoc) return null;

  const from = t - Math.max(1, lookbackSec);
  const latest = { top: null, mid: null, bot: null };
  let latestUnplacedT = -Infinity;

  for (const row of trace.lane_kills) {
    if (!Array.isArray(row) || !Number.isFinite(row[0])) continue;
    const rowT = row[0];
    if (rowT < from || rowT > t) continue;
    const hi = heroOfName(trace, row[1]);
    let x = null;
    let y = null;
    if (Number.isFinite(row[2]) && Number.isFinite(row[3]) && !(row[2] === 0 && row[3] === 0)) {
      x = row[2];
      y = row[3];
    } else {
      if (hi < 0 || !hasStates) {
        if (rowT > latestUnplacedT) latestUnplacedT = rowT;
        continue;
      }
      const st = trace.states[hi] ? stateAt(trace, hi, rowT) : null;
      if (!st) {
        if (rowT > latestUnplacedT) latestUnplacedT = rowT;
        continue;
      }
      if (!st.alive) continue;
      x = st.x;
      y = st.y;
    }
    const lane = laneCorridorOf(x, y);
    if (!lane) continue;
    const prev = latest[lane];
    if (!prev || rowT >= prev.rowT) {
      const progress = laneProgressForTeam(x, y, team);
      latest[lane] = {
        rowT,
        observed: true,
        progress_toward_enemy_base: progress,
        half: progress < 40 ? 'my_team_half' : progress > 60 ? 'enemy_half' : 'river',
        clock: traceClock(rowT),
        seconds_ago: Math.max(0, Math.round(t - rowT)),
        by_side: hi >= 0 ? (trace.heroes[hi].team === team ? 'my_team' : 'enemy') : null,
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
