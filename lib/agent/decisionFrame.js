/**
 * game_state with a focus compares both teams at the last whole second
 * reached. Keep this a separate projection. heroStateAt's activity windows
 * and respawn times intentionally use *later* observations in a postmortem.
 * These are replay facts, never a reconstruction of the player's vision.
 */
import { traceClock, observedWaveFrontsAt } from '../../packages/review-engine/src/trace/index.js';
import { decisionSample, lostBeforeFall, positionsAt, uniqueUnit } from '../../packages/review-engine/src/trace/tools/decisionSample.js';
import { hasNoCooldown, ultimatesOf } from './ultimates.js';

const LANES = ['top','mid','bot'];
const finite = n => Number.isFinite(n) ? n : null;
const present = point => Number.isFinite(point?.[0]) && Number.isFinite(point?.[1]);

// Control span ends are outcomes. Say only which flags were on at this
// sample. A missing flag never establishes that an input was possible.
function controlFlags(controls, sec, kinds) {
  const active = kinds.filter(k => Array.isArray(controls?.[k]) &&
    controls[k].some(row => present(row) && row[0] <= sec && sec < row[1]));
  return active.length ? active : null;
}

export function decisionFrame(trace, seat, focus, sec, kinds) {
  const hero = trace.heroes[seat], target = trace.heroes[focus];
  const team = hero.team;
  if (![2,3].includes(team) || ![2,3].includes(target?.team)) return {error:'unknown_team'};
  const j = sec - trace.t0;
  const clock = traceClock(sec);
  // A death on the boundary can contradict an earlier live sample. Do
  // not invent a sub-frame order or use that body as a range origin.
  const transitions = lostBeforeFall(trace,sec);
  const gaps = [
    {topic:'vision', reason:'positions_are_replay_samples_not_what_the_player_saw'},
    {topic:'orders', reason:'distances_and_ultimate_timers_do_not_establish_reach_charges_or_ability_to_act'},
  ];
  const group = side => {
    const heroes = trace.heroes.flatMap((u,i) => {
      if (u.team !== side) return [];
      const state = trace.states?.[i];
      const living = state?.alive?.[j];
      const unique = uniqueUnit(trace,i);
      const tied = living===1 && transitions.has(i);
      const alive = unique && !tied && (living===0 || living===1) ? living===1 : null;
      const sample = alive ? decisionSample(trace,i,sec,hasNoCooldown(u.key) ? null : ultimatesOf(u.key)) : null;
      if (alive===null || (alive && !sample)) gaps.push({topic:u.key,reason:!unique ? 'ambiguous_body' : tied ? 'death_at_boundary' : 'exact_sample_missing'});
      return [{hero:u.key, alive, level: unique ? finite(state?.level?.[j]) : null,
        hp:finite(sample?.hp), mana:finite(sample?.mana),
        ultimates:sample?.ultimates ?? null,
        control_flags:sample ? controlFlags(trace.controls?.[i],sec,kinds) : null}];
    });
    return {heroes};
  };
  // A creep kill is not a wave position. Use only an entity observation
  // from this exact second. No backfill or nearest-neighbour lookup.
  const wave = LANES.some(lane => Array.isArray(trace.waves?.[lane]) && Array.isArray(trace.waves[lane][j]))
    ? observedWaveFrontsAt(trace,sec,{team,lookbackSec:0}) : null;
  const missing = LANES.filter(lane => !wave?.[lane]);
  if (missing.length) gaps.push({topic:'waves',reason:'no_exact_creep_front',lanes:missing});
  const sides = {my_team:group(team),enemy:group(team===2?3:2)};
  return {
    ref:'state:'+hero.key+':'+sec+':at_'+target.key, clock, hero:hero.key, focus:target.key,
    view:'decision', ...sides,
    positions_from_hero:positionsAt(trace,seat,sec,transitions),
    ...(focus!==seat && {positions_from_focus:positionsAt(trace,focus,sec,transitions)}),
    observed_wave_fronts:missing.length===LANES.length ? null : wave,
    gaps,
  };
}
