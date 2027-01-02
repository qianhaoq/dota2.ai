import type { EvidenceRecord } from '../agent/api';
import { atTime, cooldownAt, parseClock, type Playback, type ReplayEvent } from './playback';

type Buff = {ability:string; name:string; dispelled_by:string; cast_in_kills?:number; of_kills?:number};
type ItemFact = {
  item:string; name:string; cost?:number; how:string[]; active_mechanics?:string;
  player_first_held?:string|null; lasts_seconds?:number;
  applies_dispel?:string; dispel_lands_on?:string; dispellable_enemy_buffs?:Buff[];
  their_effects_it_removes?:{name:string;removed:number}[];
};
type Killer = {
  killer:string; kills_of_me:number;
  their_abilities?:{ability:string;name:string;dispelled_by:string;observed_on?:string}[];
  wiki_mechanics?:{dispel_applied?:Record<string,string>};
  items_acting_on_their_damage?:{against_their:string;stop_it:ItemFact[]};
};
type Evidence = EvidenceRecord & {gaps?:{topic?:string}[]};
const actions = {cyclone:'makes_a_unit_invulnerable', heavens_halberd:'disarms_target', ghost:'physical_immunity'};
export type Defense = keyof typeof actions;
export type Answer = {
  id:Defense; name:string; gold:number|null; duration:number|null; first:number|null;
  dispel?:string; strong?:string; stacks?:string;
  uses:ReplayEvent[]; windows:{
    death:ReplayEvent; cast?:ReplayEvent; cooling?:number|null; prior?:ReplayEvent;
  }[];
};
type HeldItem={item:string; name:string; cost:number; first_held:string; consumed_on_pickup?:boolean};
type Milestone={id:string; name:string; gold:number; at:number; before:number};
export type Matchup = {enemy:string; patch:string; count:number; options:Answer[]; milestones:Milestone[]};

// Use the item in a usable slot, never the shop, component or courier time.
// Require the same clock from the build record and the full playback.
function delivered(b:Playback, me:number, id:string, label?:string|null) {
  const spans=b.heroes[me].items?.find(i=>i.key==='item_'+id)?.held;
  const start=spans?.[0]?.[0], inBuild=parseClock(label);
  if (start==null || !Number.isFinite(start) || start<b.from || start>b.to ||
      inBuild==null || Math.floor(start)!==inBuild || spans?.some(s=>s[0]<start)) return null;
  return start;
}

function buildSteps(b:Playback, me:number, items:HeldItem[]|null, deaths:ReplayEvent[]):Milestone[] {
  if (b.from!==0 || !b.facts?.complete || !Array.isArray(items)) return [];
  return items.flatMap(i=>{
    if (!i?.item || !i.name || i.consumed_on_pickup || !Number.isSafeInteger(i.cost) || i.cost<=0 ||
        items.filter(x=>x?.item===i.item).length!==1) return [];
    const at=delivered(b,me,i.item,i.first_held);
    if (at==null || deaths.some(d=>d.t===at)) return [];
    return [{id:i.item,name:i.name,gold:i.cost,at,before:deaths.filter(d=>d.t<at).length}];
  }).sort((a,z)=>a.at-z.at);
}

function option(b:Playback, me:number, foe:number, k:Killer, deaths:ReplayEvent[], item:ItemFact):Answer|null {
  if (!item || !Object.hasOwn(actions,item.item) || !item.name || typeof item.name!=='string') return null;
  const id=item.item as Defense;
  if (!Array.isArray(item.how) || !item.how.includes(actions[id]) || !item.active_mechanics) return null;
  const key='item_'+id, gear=b.heroes[me].items?.find(i=>i.key===key);
  const first=delivered(b,me,id,item.player_first_held);
  const uses=b.events.filter(e=>e.kind==='item' && e.actor===me && e.key===key);
  const kit=Array.isArray(k.their_abilities)?k.their_abilities:[];
  const strong=kit.find(a=>k.wiki_mechanics?.dispel_applied?.[a.ability]==='strong' && a.ability==='ursa_enrage');
  const stacks=kit.find(a=>a.ability==='ursa_fury_swipes' && a.dispelled_by==='no');
  const windows:Answer['windows']=deaths.map(death=>{
    const cd=atTime(gear?.held??null,death.t) && cooldownAt(gear?.cd??null,death.t);
    if (!cd?.cooling) return {death};
    const prior=uses.filter(e=>e.t<death.t).at(-1);
    return {death,cooling:cd.seconds??null,prior};
  });
  // A cast in the preceding 15 s is not evidence that the buff was still running at the kill.
  // The build record must agree with the replay count, even for an unpurchased counter.
  let dispel:string|undefined;
  // A spell can have several modifiers. Only name a self buff if we also
  // have independent observations of this item removing it from an enemy.
  if (id==='cyclone' && item.applies_dispel==='basic' && item.dispel_lands_on==='an_enemy_target' &&
      Array.isArray(item.dispellable_enemy_buffs) && !b.gaps.includes('casts')) {
    const removals=item.their_effects_it_removes;
    const candidates=item.dispellable_enemy_buffs.filter(v=>v?.dispelled_by==='basic' && v.name &&
      v.of_kills===deaths.length && v.cast_in_kills && Array.isArray(removals) &&
      removals.some(r=>r.name===v.name && r.removed>0) &&
      kit.some(a=>a.ability===v.ability && a.dispelled_by==='basic' && a.observed_on==='them'));
    for (const buff of candidates.sort((a,z)=>(z.cast_in_kills??0)-(a.cast_in_kills??0))) {
      const casts=b.events.filter(e=>e.actor===foe && e.kind==='cast' && e.key===buff.ability &&
        (e.target==null || e.target===foe));
      const prior=deaths.map(d=>casts.filter(c=>c.t>=d.t-15 && c.t<d.t).at(-1));
      if (prior.filter(Boolean).length!==buff.cast_in_kills) continue;
      dispel=buff.name;
      windows.forEach((w,i)=>{w.cast=prior[i];});
      break;
    }
  }
  return {
    id,name:item.name,dispel,strong:strong?.name,stacks:stacks?.name,first,uses,windows,
    gold:typeof item.cost==='number' && Number.isFinite(item.cost) && item.cost>0 ? item.cost:null,
    duration:typeof item.lasts_seconds==='number' && Number.isFinite(item.lasts_seconds) && item.lasts_seconds>0 ? item.lasts_seconds:null,
  };
}

/** Read only exact-patch build evidence. Neither item timings nor kill counts choose a recommendation. */
export function attackAnswers(b:Playback, data?:Evidence|null):Matchup[] {
  const ref='build:'+b.me, record=data?.record;
  if (data?.kind!=='build' || data.ref!==ref || record?.ref!==ref || record.hero!==b.me ||
      !record.data_patch || typeof record.data_patch!=='string' ||
      !Array.isArray(record.answers_to_top_killers) || !Array.isArray(b.gaps) || b.gaps.includes('deaths') ||
      !Array.isArray(data.gaps) || data.gaps.some(g=>g?.topic==='item_and_ability_data_of_this_game_patch' ||
        g?.topic==='killer_ability_data_of_this_game_patch')) return [];
  const me=b.heroes.findIndex(h=>h.hero===b.me && h.side==='me');
  if (me===-1 || !b.heroes[me].singleBody) return [];
  const rows:Matchup[]=[];
  for (const k of record.answers_to_top_killers as Killer[]) {
    const acting=k?.items_acting_on_their_damage;
    if (acting?.against_their!=='attacks' || !Array.isArray(acting.stop_it)) continue;
    const foe=b.heroes.findIndex(h=>h.hero===k.killer && h.side==='enemy');
    if (foe===-1 || !b.heroes[foe].singleBody || !b.names[k.killer]) continue;
    const deaths=b.events.filter(e=>e.kind==='death' && e.actor===foe && e.target===me && e.t>=b.from && e.t<=b.to);
    if (!deaths.length || deaths.length!==k.kills_of_me || new Set(deaths.map(d=>d.ref)).size!==deaths.length) continue;
    const options=acting.stop_it.map(i=>option(b,me,foe,k,deaths,i)).filter((a):a is Answer=>!!a);
    if (options.length) rows.push({enemy:k.killer,patch:record.data_patch,count:deaths.length,options,
      milestones:buildSteps(b,me,record.my_big_items_in_order,deaths)});
  }
  return rows.sort((a,z)=>z.count-a.count);
}
