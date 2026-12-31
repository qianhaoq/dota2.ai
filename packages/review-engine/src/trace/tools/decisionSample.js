/**
 * A whole-second observation belongs to that instant. Never borrow a nearby
 * state, extrapolate from the end of the cooldown interval or use a corpse
 * as a range origin. No sampled distance implies vision or the ability to act.
 */
import { abilityLevel, clock, dist } from '../query.js';

function livePoint(trace, seat, at) {
  const s = trace.states?.[seat];
  const i = at - trace.t0;
  const x = s?.x?.[i], y = s?.y?.[i];
  return s?.alive?.[i] === 1 && Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
}

// The log names a unit, not the handle of the caster or victim. Do not
// assign a clone the position of the player-controlled body.
export function uniqueUnit(trace, seat) {
  const hero = trace.heroes[seat];
  return Boolean(hero?.npc && hero.key && !['arc_warden','meepo'].includes(hero.key)
    && !trace.heroes.some((o,j) => j !== seat && (o.key === hero.key || o.npc === hero.npc)));
}

/** The log can invalidate a live sample before the structure actually falls.
 * Include tied rows without assuming a sub-frame order or a respawn time. */
export function lostBeforeFall(trace, time) {
  const at = Math.floor(time);
  const names = new Set();
  if (Array.isArray(trace.deaths)) for (const row of trace.deaths) {
    if (!Array.isArray(row) || !Number.isFinite(row[0]) || row[0] < at || row[0] > time) continue;
    const npc = trace.names?.[row[1]];
    if (npc) names.add(npc);
  }
  return new Set(trace.heroes.flatMap((h,i) => names.has(h.npc) ? [i] : []));
}

/** @param {ReadonlySet<number> | null} [unavailable] Seats invalidated since the sample. */
export function positionsAt(trace, seat, time, unavailable = null) {
  const at = Math.floor(time);
  const me = livePoint(trace, seat, at);
  if (!me || unavailable?.has(seat) || ![2, 3].includes(trace.heroes[seat]?.team) || !uniqueUnit(trace,seat)) return null;
  return {
    clock: clock(at),
    // Keep the spell audit small even on often-used targeted stuns.
    distance: Object.fromEntries(trace.heroes.flatMap(({ key: hero }, j) => {
      if (j === seat) return [];
      const point = !unavailable?.has(j) && uniqueUnit(trace,j) && livePoint(trace, j, at);
      return [[hero, point ? dist(me, point) : null]];
    })),
  };
}

// A running cooldown without an observed starting value cannot be timed.
// An idle timer alone does not establish charges, mana, range or lack of stun.
export function sampledTimer(entry, at) {
  if (!Array.isArray(entry?.levels) || !abilityLevel(entry, at) || !Array.isArray(entry.cd)) return null;
  // A later interval (even one truncated by end of recording) cannot
  // change what was known at this sample. Unplaceable starts stay unknown.
  const observed = entry.cd.filter(iv => !Number.isFinite(iv?.[0]) || iv[0] <= at);
  if (observed.some(iv => !Number.isFinite(iv?.[0]) || !Number.isFinite(iv?.[1]) || iv[1] < iv[0])) return null;
  const span = observed.find(([,b]) => at < b);
  if (!span) return 0;
  const remaining = span[2] - (at - span[0]);
  return Number.isFinite(span[2]) && remaining > 0 ? Math.max(.1, Math.round(remaining * 10) / 10) : null;
}

export function decisionSample(trace, seat, time, ultimates) {
  const at = Math.floor(time);
  if (!Number.isFinite(at) || !livePoint(trace, seat, at)) return null;
  const s = trace.states[seat], i = at - trace.t0;
  return {
    clock: clock(at),
    hp: s.hp?.[i] ?? null,
    mana: s.mana?.[i] ?? null,
    ultimates: Array.isArray(ultimates) && ultimates.length ? ultimates.map(ability => ({
      ability, cooldown_left: sampledTimer(trace.abilities?.[seat]?.[ability], at),
    })) : null,
  };
}
