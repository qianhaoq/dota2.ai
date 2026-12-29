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

export function positionsAt(trace, seat, time) {
  const at = Math.floor(time);
  const me = livePoint(trace, seat, at);
  if (!me || ![2, 3].includes(trace.heroes[seat]?.team) || !uniqueUnit(trace,seat)) return null;
  return {
    clock: clock(at),
    // Keep the spell audit small even on often-used targeted stuns.
    distance: Object.fromEntries(trace.heroes.flatMap(({ key: hero }, j) => {
      if (j === seat) return [];
      const point = uniqueUnit(trace,j) && livePoint(trace, j, at);
      return [[hero, point ? dist(me, point) : null]];
    })),
  };
}

// A running cooldown without an observed starting value cannot be timed.
// An idle timer alone does not establish charges, mana, range or lack of stun.
export function sampledTimer(entry, at) {
  if (!Array.isArray(entry?.levels) || !abilityLevel(entry, at) || !Array.isArray(entry.cd)) return null;
  if (entry.cd.some(iv => !Number.isFinite(iv?.[0]) || !Number.isFinite(iv?.[1]) || iv[1] < iv[0])) return null;
  const span = entry.cd.find(([a,b]) => a <= at && at < b);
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
