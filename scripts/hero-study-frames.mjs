#!/usr/bin/env node
/** Offline companion only. Keep exact event rows and one-second team samples
 * near the editor's clocks out of the search index and the live model. */
import assert from 'node:assert/strict';
import {existsSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {gzipSync,gunzipSync} from 'node:zlib';
import {AUTO_TRIGGERED_ACTIVE_ABILITIES,isNonCombatAbility} from '../packages/review-engine/src/trace/index.js';
import {uniqueUnit} from '../packages/review-engine/src/trace/tools/decisionSample.js';
import {studyLibrary} from '../lib/agent/study/library.js';
import {replayFacts,gear,SUPPORT_KEYS} from '../lib/agent/matchFacts.js';
import {waveSample,farmTrack} from '../lib/agent/waveFacts.js';
import {observedControls} from '../lib/agent/playback.js';
import {MAP_WORLD_HALF} from '../lib/agent/mapBounds.js';
import {checkPublicFields,publicationRoot} from './hero-study-audit.mjs';
import {readSource} from './hero-study-compile.mjs';
import {prepareStudy} from './hero-study-read.mjs';
import {damageRows} from '../lib/agent/study/progression.js';
import {clocks} from './hero-study-cues.mjs';

export const framePath=new URL('../docs/research/hero-frames-7.42a.json.gz',import.meta.url);
export const offsets=[-4,-3,-2,-1,0,1,2,3,4];

// A log credits a removal to a hero. Never link it to a particular ward
// location by nearest time or infer that a placement granted sight.
export function removals(t,i,end) {
  const id=t.heroes?.[i]?.npc;
  const actor=id?t.names?.indexOf(id):-1;
  if(!(actor>=0)||!t.creep_kills?.length)return null;
  const found=t.creep_kills.flatMap((r,j)=>r?.[1]===actor&&Number.isFinite(r[0])&&r[0]<=end&&
    (r[2]==='s'||r[2]==='o')?[[r[0],r[2],j]]:[]);
  return found.length?found:null;
}

// A teammate or opponent is part of the context for this recording. Their
// final build and skill order do not confer a rank, a new sample or a win
// condition. Explicit projection also keeps raw match records out of HTML.
export function lineup({t,m,end}){
  const {players}=replayFacts(t,k=>k,2,end,true);
  const value=n=>Number.isSafeInteger(n)&&n>=0?n:null;
  return players.map((x,i)=>{
    const h=t.heroes[i];
    const p=m.players.find(p=>p.hero_id===x.id&&p.player_slot===h.player_index+(h.team===3?123:0));
    assert(p&&x.hero===h.key,'Score does not match recording '+m.match_id);
    const skills=x.skills?.filter(([s,,,,kind])=>s<=end&&['ability','ultimate','talent'].includes(kind));
    const buys=x.buys?.filter(([s,k])=>s<=end&&SUPPORT_KEYS.includes(k)).map(([s,k])=>[s,k]);
    const uses=t.item_uses?.filter(([s,a,k])=>s<=end&&t.names[a]===h.npc&&
      ['item_dust','item_smoke_of_deceit'].includes(t.names[k])).map(([s,,k])=>[s,t.names[k]]);
    return {hero:x.hero,won:(h.team===2)===m.radiant_win,level:value(p.level),gear:gear(p),
      kda:[p.kills,p.deaths,p.assists].map(value),net:value(p.net_worth),damage:value(p.hero_damage),
      tower:value(p.tower_damage),heal:value(p.hero_healing),taken:x.taken,
      vision:[p.obs_placed,p.sen_placed,p.observer_kills,p.sentry_kills].map(value),
      removed:removals(t,i,end),
      skills:skills?.length?skills:null,buys:buys?.length?buys:null,uses:uses?.length?uses:null};
  });
}

export function lineupKeys(rows) {
  return rows?.flatMap(({gear,skills,buys,uses})=>[
    ...[...gear.main,...gear.backpack,gear.neutral,gear.enchantment].filter(Boolean).map(k=>'item_'+k),
    ...skills?.map(([,k])=>k)??[],...buys?.map(([,k])=>'item_'+k)??[],...uses?.map(([,k])=>k)??[],
  ])??[];
}

export function freezePoint(t,i,s){
  if(!Number.isInteger(s)||!Array.isArray(t?.heroes)||!uniqueUnit(t,i))return null;
  const q=t.states?.[i],j=s-t.t0;
  if(q?.alive?.[j]===0)return ['dead'];
  if(q?.alive?.[j]!==1||![q?.x?.[j],q?.y?.[j]].every(Number.isFinite))return null;
  return ['x','y','hp','max_hp','mana','level'].map(k=>Number.isFinite(q[k]?.[j])?q[k][j]:null);
}

export function extract(g,base){
  const {t,end,index,deaths}=g;
  const keys=t.heroes.map(h=>h.key),valid=new Set();
  const frames={};
  if(!base){
    for(let u=0;u<=end;u++){
      valid.add(u);
      frames[u]=keys.map((_,i)=>freezePoint(t,i,u));
    }
  }else for(const s of [...base].sort((a,b)=>a-b)){
    assert(s>=0&&s<=end,'Outside this game');
    for(const step of offsets){
      const u=s+step;
      if(u<0||u>end||frames[u])continue;
      frames[u]=keys.map((_,i)=>freezePoint(t,i,u));
    }
    for(let j=Math.max(0,s-4);j<=Math.min(end,s+4);j++)valid.add(j);
  }
  const actions=[];
  for(const [type,events] of [['cast',t.casts],['item_use',t.item_uses]]){
    for(const [ref,row] of events.entries()){
      const [s,a,k]=row;
      if(s<0||s>end||!valid.has(Math.floor(s))||!index.has(a))continue;
      const ability=t.names[k];
      if(typeof ability!=='string'||!/^[a-z][a-z0-9_]{1,87}$/.test(ability))continue;
      if(type==='cast'&&(isNonCombatAbility(ability)||AUTO_TRIGGERED_ACTIVE_ABILITIES.has(ability)))continue;
      actions.push([s,type,index.get(a),ability,index.get(row[type==='cast'?3:4])??null,ref]);
    }
  }
  for(const [s,k,v,ref] of deaths){
    if(s<0||s>end||!valid.has(Math.floor(s)))continue;
    actions.push([s,'death',k?keys.indexOf(k):null,null,keys.indexOf(v),ref]);
  }
  // The bucket is a whole second. A named damage row is evidence of that
  // damage, never a link to the closest cast or to every unit it targeted.
  const damage=damageRows(g)?.filter(([s])=>valid.has(s))??null;
  const towers=t.buildings.flatMap(([s,k],j)=>{
    const m=/^npc_dota_(goodguys|badguys)_(tower[1-3])_(bot|mid|top)$/.exec(t.names[k]);
    return m&&Number.isFinite(s)&&s<=end?[[s,m[1]==='goodguys'?2:3,m[2],m[3],j]]:[];
  });
  const teams=t.heroes.map(h=>h.team);
  const windows=keys.map((_,i)=>{
    if(!uniqueUnit(t,i))return null;
    const controls=observedControls(t.controls?.[i]);
    const inventory=t.items?.[i];
    const items=inventory?Object.entries(inventory).flatMap(([k,x])=>{
      if(!/^item_[a-z0-9_]{1,70}$/.test(k)||k.startsWith('item_recipe_'))return [];
      return (x?.held??[]).flatMap(([a,b,why])=>Number.isFinite(a)&&Number.isFinite(b)&&
        a<b&&why!=='unobserved_end'?[[a,b,k]]:[]);
    }).sort(([a],[b])=>a-b):null;
    return {controls:controls?.length?controls:null,items:items?.length?items:null};
  });
  const wards=g.wards?.length?g.wards:null;
  const fronts={};
  for(const s of valid){
    const row=waveSample(t,s);
    if(row)fronts[s]=row;
  }
  const farm=farmTrack(t,0,end);
  return {keys,teams,end,summary:lineup(g),fronts:Object.keys(fronts).length?fronts:null,farm,half:MAP_WORLD_HALF,towers,wards,windows,frames,damage,actions:actions.sort((a,b)=>a[0]-b[0])};
}

export function collectFrames(notes,dirs,root=publicationRoot){
  const db=studyLibrary(f=>readFileSync(join(root,f)),()=>true);
  assert.equal(db.version().snapshot,notes.snapshot);
  const requested=new Map(),games={};
  let readings=0;
  for(const [hero,h] of Object.entries(notes.heroes)){
    const book=db.open(hero,notes.snapshot);
    for(const p of h.pages??[]){
      const {match}=p;
      assert(book.reads.some(r=>r.match===match));
      if(!requested.has(match))requested.set(match,new Set());
      const group=requested.get(match);
      for(const k of ['headline','lane','mid','test','pivot'])for(const [,sec] of clocks(p[k]??''))group.add(sec);
      readings++;
    }
  }
  for(const [match,base] of requested){
    const dir=dirs.find(v=>existsSync(join(v,'traces',match+'.trace.json.gz')));
    assert(dir,'Missing source for '+match);
    const {m,t}=readSource(dir,match);
    const g=prepareStudy(m,t);
    assert(g,'Incomplete trace '+match);
    games[match]=extract(g,base);
  }
  const data={snapshot:notes.snapshot,readings,offsets,games};
  checkPublicFields(data);
  return data;
}

export function readFrames(file=framePath){
  const data=JSON.parse(gunzipSync(readFileSync(file)));
  assert.deepEqual(data.offsets,offsets);
  checkPublicFields(data);
  return data;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const {values:v}=parseArgs({options:{
    notes:{type:'string'},root:{type:'string'},out:{type:'string'},check:{type:'boolean'},
    input:{type:'string',multiple:true},
  }});
  if(!v.notes||!v.input?.length)throw Error('Supply --notes and one or more --input directories');
  const data=collectFrames(JSON.parse(readFileSync(v.notes)),v.input,v.root);
  if(v.check)assert.deepEqual(data,readFrames(v.out));
  else writeFileSync(v.out??framePath,gzipSync(JSON.stringify(data),{level:9}));
  const entries=Object.values(data.games);
  console.log(JSON.stringify({snapshot:data.snapshot,readings:data.readings,games:entries.length,
    observations:entries.reduce((n,g)=>n+Object.keys(g.frames).length,0),
    hits:entries.reduce((n,g)=>n+(g.damage?.length??0),0),
    events:entries.reduce((n,g)=>n+g.actions.length,0)}));
}
