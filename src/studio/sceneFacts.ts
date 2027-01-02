import { distanceBetween, eventIndex, healthRatio, mapLink, matchesEvent, reading, readingAt, recentDeath, selectedEvent, type Playback, type Shot, type ReplayFacts } from './playback';

export type Ward = NonNullable<ReplayFacts['wards']>[number];

/** A deliberate pause is a question. No future cast, outcome or suggested
 * target is used to decide which two observed players to compare. */
export const beforeDecision=(s:Shot)=>s.mode!=='video' && !s.inspect && !s.overview &&
  s.pauseOn!=null && s.pauseOn===s.frameAt && s.time<s.pauseOn;
export function priorPlayers(b:Playback,focus:number,t:number) {
  const origin=b.heroes[focus];
  if(!origin?.singleBody) return null;
  const time=readingAt(b,focus,t).time;
  if(time==null || time>t) return null;
  const known=b.heroes.flatMap((u,i)=>{
    const distance=distanceBetween(b,focus,i,t);
    if (distance==null) return [];
    return [{i,distance,health:healthRatio(b,i,t),rival:(origin.side==='enemy')!==(u.side==='enemy')}];
  }).sort((a,c)=>a.distance-c.distance);
  return known.length ? {time,rows:[known.find(p=>!p.rival),known.find(p=>p.rival)]} : null;
}

/** A ward is a point in the log. There is no vision polygon. An absent end
 * only supports a placement mark at that instant, never continued presence. */
export function wardAt(w:Ward,t:number) {
  return w[0]<=t && (w[1]==null || w[1]===w[0] ? t===w[0] : t<w[1]);
}
export function fieldWards(b:Playback,t:number) {
  return b.facts?.wards?.filter(w=>wardAt(w,t) && Math.max(Math.abs(w[4]),Math.abs(w[5]))<=b.half) ?? null;
}

/** Distinguish the action command from a modifier landing, damage or death.
 * A pinned row wins even on a busy clock. Never turn a clock into a cast. */
export function castCue(b:Playback,s:Shot) {
  const active=selectedEvent(b,s);
  if (active && (active.kind==='item' || active.kind==='cast') && active.actor!=null &&
      (active.t===s.time || (s.time-active.t<1.05 && matchesEvent(active,s.eventRef)))) return active;
  if (reading(s) || (s.frameAt===s.time && s.eventRef)) return null;
  const link=mapLink(b,s);
  if (link) return link;
  for(let j=eventIndex(b.events,s.time);j>=0 && b.events[j].t>s.time-1.05;j--) {
    const e=b.events[j];
    if((e.kind==='cast'||e.kind==='item') && e.actor===s.focus) return e;
  }
  return null;
}

/** The closest measured teammate to the target, excluding the caster.
 * With no named target (e.g. Ravage) measure from the caster. No cast
 * range, arrival time or ability to follow up is implied. */
export function followUp(b:Playback,s:Shot) {
  if(s.mode!=='depth' || s.playing || s.overview || s.inspect || !s.eventRef || s.time!==s.frameAt)return null;
  const cue=castCue(b,s);
  if(cue?.kind!=='cast' || cue.t!==s.time || cue.actor==null || !matchesEvent(cue,s.eventRef))return null;
  const actor=cue.actor, anchor=cue.target??actor;
  const side=b.heroes[actor]?.side;
  if(!side || !b.heroes[actor].singleBody || !b.heroes[anchor]?.singleBody)return null;
  const time=readingAt(b,actor,s.time).time;
  if(time==null || time>s.time)return null;
  const points=b.heroes.map((u,i):[number,number]|null=>{
    if(!u.singleBody || recentDeath(b,i,s.time))return null;
    const p=readingAt(b,i,s.time),v=p.sample;
    if(p.time!==time || v?.[2]!==1 || !Number.isFinite(v[0]) || !Number.isFinite(v[1]))return null;
    return [v[0],v[1]];
  });
  const to=points[anchor];
  if(!to || !points[actor])return null;
  const pick=points.flatMap((p,i)=>!p || i===actor || i===anchor ||
    (side==='enemy')!==(b.heroes[i].side==='enemy')?[]:
      [{i,distance:Math.hypot(p[0]-to[0],p[1]-to[1])}]).sort((a,z)=>a.distance-z.distance)[0];
  if(!pick)return null;
  const ref=cue.ref+'/'+pick.i;
  return {actor,anchor,ally:pick.i,points,distance:Math.round(pick.distance),time,ref,active:s.measureRef===ref};
}

/** Only the user's explicit 'before' choice arms a one-time stop. Scrubs,
 * unrelated rounds and normal playback keep their existing semantics. */
export function sceneStep(b:Playback,s:Shot,part:-1|0|1):Partial<Shot>|null {
  if (s.mode==='video' || s.inspect || s.frameAt==null || s.frameAt<b.from || s.frameAt>b.to) return null;
  const at=s.frameAt;
  const from=Math.max(b.from,Math.min(s.range?.from??at,at-5));
  const to=Math.min(b.to,Math.max(s.range?.to??at,at+5));
  const time=Math.min(to,Math.max(from,at+part*3));
  return {time,range:{...s.range,from,to},pauseOn:time<at ? at:undefined,playing:false,
    overview:false,directed:true};
}
