import {distanceBetween, eventIndex, healthRatio, readingAt, type Playback, type ReplayEvent} from './playback';

// A short log, never a causal chain. Include a third enemy's targeted
// intervention and keep the killer's actions even when aimed elsewhere.
// A shared timestamp is a tie. No same-tick or post-death casts.
export function beforeKill(b:Playback, death:ReplayEvent) {
  const {actor:foe,target:me,t}=death;
  if (!Number.isFinite(b.from) || !Number.isFinite(b.to) || !b.names ||
      death.kind!=='death' || foe==null || me==null || !Number.isFinite(t) || t-5<b.from || t>b.to ||
      b.heroes[me]?.side!=='me' || b.heroes[foe]?.side!=='enemy' ||
      !b.heroes[foe].singleBody || !b.heroes[me].singleBody || !Array.isArray(b.gaps) ||
      !b.names[b.heroes[foe].hero] || !b.names[b.heroes[me].hero] ||
      b.gaps.some(k=>['deaths','casts','item_uses'].includes(k))) return null;
  const rows:ReplayEvent[]=[];
  let found=false;
  for (let i=eventIndex(b.events,t); i>=0 && b.events[i].t>=t-5; i--) {
    const e=b.events[i];
    if (e===death) {found=true;continue;}
    if ((e.kind==='death'||e.kind==='revive') && (e.target===foe || e.target===me)) return null;
    if (!Number.isFinite(e.t) || e.t>=t || (e.kind!=='cast' && e.kind!=='item') || e.actor==null) continue;
    const actor=b.heroes[e.actor];
    if (e.actor!==foe && e.actor!==me && !(e.target===me && actor?.side==='enemy')) continue;
    if (!actor?.singleBody || !e.ref || !e.key || !b.names[e.key] || !b.names[actor.hero] ||
        (e.target!=null && !b.names[b.heroes[e.target]?.hero])) continue;
    rows.push(e);
  }
  if (!found || !rows.length || !death.ref) return null;
  rows.reverse().push(death);
  return new Set(rows.map(e=>e.ref)).size===rows.length ? rows : null;
}

// Compare whole-second observations strictly before this death, never
// interpolate health, infer damage from the difference or carry a reading.
export function lastReadings(b:Playback, death:ReplayEvent) {
  const {actor:foe,target:me,t}=death;
  if (me==null || foe==null || death.kind!=='death' || !Number.isFinite(t) ||
      !b.heroes[me]?.singleBody || !b.heroes[foe]?.singleBody) return null;
  const result=Array.from({length:5},(_,i)=>{
    const at=Math.ceil(t)-5+i;
    const hp=(seat:number)=>{
      const {time,sample}=readingAt(b,seat,at);
      if (time!==at || sample?.[3]==null || sample[3]<0 || !Number.isFinite(sample[3]) ||
          !Number.isFinite(sample[4])) return null;
      const ratio=healthRatio(b,seat,at);
      return ratio==null ? null : {hp:sample[3],ratio};
    };
    const own=hp(me),other=hp(foe);
    const distance=readingAt(b,me,at).time===at && readingAt(b,foe,at).time===at
      ? distanceBetween(b,me,foe,at) : null;
    return {at,own,other,distance};
  });
  return result.some(s=>s.own || s.other || s.distance!=null) ? result : null;
}
