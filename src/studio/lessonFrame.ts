import type { CoachReport } from '../coach/types';
import { inkTrendData, type TrendRow } from './inkTrendData';
import {
  activeControl, atTime, cooldownAt, distanceFromPlayer, eventIndex, recentDeath, sampleAt,
  type Playback, type ReplayEvent, type Unit,
} from './playback';

export type LessonGear = { key: string; level: number | null; cd: ReturnType<typeof cooldownAt> };
export type LessonSeat = {
  index: number; hero: string; side: Unit['side']; at: number;
  reviving?: true; alive: boolean | null; hp: number | null; maxHp: number | null;
  mana: number | null; level: number | null; distance: number | null;
  controls: string[] | null; ultimates: LessonGear[] | null; items: LessonGear[] | null;
  actions: ReplayEvent[] | null;
};
export type LessonTrend = {
  key: TrendRow['key']; from: number; to: number; before: number; after: number;
};

const observed = <T,>(rows?: T[] | null) => rows?.length ? rows : null;
const measured = (n?: number | null) => n != null && Number.isFinite(n) && n >= 0 ? n : null;

// Aegis and reincarnation are logged at the trigger, not the return.
// Only bridge uninterrupted, inactive samples after that exact trigger.
export function awaitingRevival(b:Playback,index:number,t:number) {
  if (b.gaps?.includes('deaths')) return false;
  for(let i=eventIndex(b.events,t); i>=0; i--){
    const e=b.events[i];
    if (e.target!==index || (e.kind!=='death' && e.kind!=='revive')) continue;
    if (e.kind==='death') return false;
    for(let s=Math.floor(e.t)+1;s<=Math.floor(t);s++) if(sampleAt(b,index,s)?.[2]!==0) return false;
    return true;
  }
  return false;
}

/** The sampled state is at the last whole second. The log can also show
 * actions and deaths between then and the pause, never after it. A timer
 * describes a cooldown, not whether a cast was possible. */
export function lessonFrame(b: Playback, t: number): LessonSeat[] {
  if (!Number.isFinite(t) || t < b.from || t > b.to) return [];
  const at = Math.floor(t);
  const recent = b.events.slice(eventIndex(b.events, t - 7) + 1, eventIndex(b.events, t) + 1)
    .filter(e => e.t >= b.from && e.key && e.ref && (e.kind === 'cast' || e.kind === 'item'));
  return b.heroes.map((unit, index) => {
    const base = { index, hero: unit.hero, side: unit.side, at };
    // Without a unique body neither the recorded location nor a named
    // caster in the log identifies this player with certainty.
    if (!unit.singleBody) return { ...base, alive:null, hp:null, maxHp:null, mana:null, level:null,
      distance:null, controls:null, ultimates:null, items:null, actions:null };
    const sample = sampleAt(b, index, t);
    const transition = recentDeath(b, index, t);
    const alive = transition ? (transition.kind === 'death' ? false : null) :
      sample?.[2] === 1 ? true : sample?.[2] === 0 ? false : null;
    const ultimates = unit.abilities?.flatMap(a => {
      if (!a.ultimate) return [];
      const level = a.levels.filter(([s]) => s <= t).at(-1)?.[1];
      return level && level > 0 ? [{ key:a.key, level, cd:cooldownAt(a.cd, t) }] : [];
    });
    const items = unit.items?.filter(i => atTime(i.held, t))
      .map(i => ({ key:i.key, level:null, cd:cooldownAt(i.cd, t) }));
    const pending=(alive===false||transition?.kind==='revive') && awaitingRevival(b,index,t);
    return { ...base, alive:pending?null:alive, ...(pending && {reviving:true as const}),
      hp:alive ? measured(sample?.[3]) : null, maxHp:measured(sample?.[4]),
      mana:alive ? measured(sample?.[5]) : null, level:measured(sample?.[6]),
      distance:distanceFromPlayer(b, index, t), controls:alive ? observed(activeControl(unit, t)) : null,
      ultimates:observed(ultimates), items:observed(items),
      actions:observed(recent.filter(e => e.actor === index)),
    };
  });
}

/** Use the chart's perspective, source and kill-credit check. A positive
 * death differential means more enemy deaths. Never interpolate a lead at
 * a kill second or skip a missing minute to find a more convenient sample. */
export function lessonTrends(b: Playback, from: number, to: number, report?: CoachReport | null): LessonTrend[] {
  if (!Number.isFinite(from) || !Number.isFinite(to) || from < b.from || to > b.to || to <= from) return [];
  const chart = inkTrendData(b, report);
  if (!chart) return [];
  return chart.rows.flatMap(row => {
    const combat = row.key === 'kills' || row.key === 'deaths';
    const start = combat ? from : Math.floor(from / 60) * 60;
    const end = combat ? to : Math.floor(to / 60) * 60;
    if (start === end) return [];
    const read = (t: number) => {
      if (!combat) return row.values[t / 60];
      // A step has two points at the same time. Include all rows up to t.
      for (let i = row.points.length - 1; i >= 0; --i) {
        if (row.points[i][0] <= t) return row.points[i][1];
      }
      return null;
    };
    const before = read(start), after = read(end);
    return before == null || after == null ? [] : [{ key:row.key, from:start, to:end, before, after }];
  });
}
