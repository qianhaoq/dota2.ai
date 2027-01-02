/** Source material for inspecting a different match. Never an evidence
 * source for the reviewed game and never an input to the retrieval score. */
import { uniqueUnit } from '../packages/review-engine/src/trace/tools/decisionSample.js';
import { traceRegion } from '../packages/review-engine/src/trace/index.js';

const observed=x=>Number.isFinite(x)?x:null;
const round=x=>Math.round(x*10)/10;
const unique=rows=>rows.length===1 ? rows[0]:null;
const region=(h,x,y)=>traceRegion(x,y)
  .replace(/^radiant_/,h.team===2?'ally_':'enemy_').replace(/^dire_/,h.team===3?'ally_':'enemy_');

/** A view of sampled locations, never fog of war. Keep the absolute second
 * on every frame. Frames after the decision live only in this inspection
 * record. Absences (dead, ambiguous entity, lost sample) are left blank. */
export function sceneFrames(t,i,at,until) {
  const prior=Math.ceil(at-.5)-1;
  const hero=t.heroes[i];
  if(!hero || prior<t.t0 || !uniqueUnit(t,i))return null;
  const frames=[];
  const seats=t.heroes.map((h,j)=>uniqueUnit(t,j)?h.key:null);
  const side=t.heroes.map(h=>h.team===hero.team?'ally':'enemy');
  for(const s of [prior-4,prior,Math.ceil(at)+2,Math.ceil(at)+6,Math.ceil(at)+10]) {
    if(s<t.t0 || s+.5>until)continue;
    const dots=t.heroes.map((_,j)=>{
      const pos=t.states?.[j],k=s-t.t0;
      if(!seats[j] || pos?.alive?.[k]!==1 || ![pos.x?.[k],pos.y?.[k]].every(Number.isFinite))return null;
      const hp=pos.hp?.[k],max=pos.max_hp?.[k];
      return [Math.round(pos.x[k]),Math.round(pos.y[k]),Number.isFinite(hp)&&Number.isFinite(max)&&max>0?Math.round(100*hp/max):null];
    });
    frames.push([s,dots]);
  }
  if(!frames.find(r=>r[0]===prior)?.[1]?.[i])return null;
  return {seats,side,focus:i,prior,frames};
}

/** Observed follow-up cost. Report the start of a cooldown and the
 * observed change in resources. The log cannot assign that entire delta to
 * a single spell. No nominal patch numbers are substituted for samples. */
export function readResources(t,i,at,until,move,prior) {
  if(!uniqueUnit(t,i))return {cooldown:null,sampled:null,mana:null,hp:null};
  const entry=move.key.startsWith('item_')?t.items?.[i]?.[move.key]:t.abilities?.[i]?.[move.key];
  const period=unique((entry?.cd??[]).filter(r=>Array.isArray(r)&&r[0]>=at-.15&&r[0]<=at+.45&&r[1]>r[0]));
  const sample=Math.floor(until-.51);
  const self=t.states?.[i],k=sample-t.t0;
  const show=prior.sampled!=null && sample>at && self?.alive?.[k]===1;
  const mana=show?observed(self.mana?.[k]):null;
  const hp=show && observed(self.hp?.[k])!=null && self.max_hp?.[k]>0 ?
    Math.round(self.hp[k]*100/self.max_hp[k]):null;
  return {cooldown:period && Number.isFinite(period[2]) && period[2]>0 ? [period[0],period[2]]:null,
    sampled:show?sample:null,mana,hp};
}

/** Every 5-minute block includes time spent in regions and team objectives,
 * independent of actor credit. The reviewer can distinguish time spent
 * farming or moving from the isolated spell snapshots. */
export function stageMap(t,i,start,end,final) {
  const counts=new Map();
  const seat=t.heroes[i];
  const state=t.states[i];
  const observedPosition=uniqueUnit(t,i);
  for(let s=start;observedPosition && s<end;s++){
    const k=s-t.t0;
    if(state.alive[k]!==1 || !Number.isFinite(state.x[k]) || !Number.isFinite(state.y[k]))continue;
    const zone=region(seat,state.x[k],state.y[k]);
    counts.set(zone,(counts.get(zone)??0)+1);
  }
  const side=team=>team!==2 && team!==3?null:team===seat.team?'ally':'enemy';
  const events=[];
  const during=at=>at>=start && (final?at<=end:at<end);
  for(const [j,[s,k,attacker]] of t.buildings.entries()) {
    if(during(s) && /^npc_dota_(goodguys|badguys)_(tower|fort|.*rax)/.test(t.names[k])) {
      events.push([s,t.names[k].replace(/^npc_dota_(goodguys|badguys)_/,''),side(attacker),'log:building:'+j]);
    }
  }
  for(const [s,,team] of t.roshan_kills??[]) if(during(s))events.push([s,'roshan',side(team),null]);
  for(const [s,who] of t.buybacks??[]) if(who===i && during(s))events.push([s,'buyback','me',null]);
  return {regions:counts.size?Object.fromEntries([...counts].sort((a,b)=>b[1]-a[1])):null,
    objectives:events.length?events.sort((a,b)=>a[0]-b[0]):null};
}

/** Cross-links for reading, computed only after the index is built. Never
 * use a later result or the hero's action as a retrieval feature. Compare
 * observations in the same role and phase rather than simulate a what-if. */
export function linkAlternatives(reads,score) {
  for(const read of reads) {
    const links=[];
    for (const c of read.cases) {
      if(c.before?.sampled==null && c.before?.scope!=='economy')continue;
      let best=null;
      for(const other of reads) {
        if(other.match===read.match || other.hero!==read.hero)continue;
        for(const o of other.cases) {
          if(o.move.key===c.move.key && o.move.target===c.move.target)continue;
          const sim=score(c.before,o.before);
          if(sim==null || !Number.isFinite(sim))continue;
          // This is editorial pairing, never the blind candidate ranking.
          const sameSpell=o.move.key===c.move.key;
          const sameClass=!!o.move.target===!!c.move.target && o.move.key.startsWith('item_')===c.move.key.startsWith('item_');
          const priority=sim+(sameSpell?2:sameClass?1:0);
          if(best && best.priority>=priority)continue;
          best={priority,link:{ref:c.ref,other:other.match,alternative:o.ref,
            contrast:sameSpell?'other_target':'other_move',minutesApart:round(Math.abs(o.before.at-c.before.at)/60)}};
        }
      }
      if(best)links.push(best);
    }
    links.sort((a,b)=>b.priority-a.priority);
    read.alternatives=links.length?links.slice(0,3).map(v=>v.link):null;
  }
}
