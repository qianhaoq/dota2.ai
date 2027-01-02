#!/usr/bin/env node
/** Publish only short item actions by admitted seats. The private full reels
 * stay on the analyst's machine. This is a viewer index, never a source for
 * a recommendation or a fourth in-depth study. */
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {gzipSync} from 'node:zlib';
import {parseArgs} from 'node:util';
import {MAP_WORLD_HALF} from '../lib/agent/mapBounds.js';
import {library} from '../lib/agent/study/library.js';
import {compactRow} from './hero-study-atlas.mjs';
import {verifyReel,verifyReport} from './hero-study-archive.mjs';
import {cropStudy} from './hero-study-web.mjs';
import {checkPublicFields} from './hero-study-fields.mjs';

const supported=new Set(['item_cyclone','item_heavens_halberd','item_ghost']);

// Do not infer a target for a self-use. The two completed damage buckets
// describe the lead-up only. A single activation can have several sources.
export function defensePages(g,r){
  const {seat,hero,match}=r, groups=new Map();
  const sides=r.development.roster;
  assert.equal(g.keys[seat],hero);
  assert.deepEqual(g.keys,sides.map(a=>a[0]));
  assert.deepEqual(g.teams.map(t=>t===g.teams[seat]?'ally':'enemy'),sides.map(a=>a[1]));
  for(const [at,type,actor,item,target,ref] of g.actions){
    if(type!=='item_use'||actor!==seat||!supported.has(item)||!Number.isFinite(at))continue;
    if(!r.held?.some(([a,k])=>a<=at&&'item_'+k===item)||
       !g.windows[actor]?.items?.some(([a,z,k])=>a<=at&&at<z&&k===item))continue;
    const s=Math.floor(at);
    const self=item==='item_ghost';
    if(self&&target!=null&&target!==seat)continue;
    const hits=self?g.damage?.filter(([t,i,j,,n])=>Number.isInteger(t)&&t>=s-2&&t<s&&
      Number.isInteger(i)&&j===seat&&Number.isFinite(n)&&n>0)??[]:[];
    const foes=self?new Set(hits.map(d=>d[1])):[target];
    for(const foe of foes){
      if(!Number.isInteger(foe)||!g.windows[foe]||sides[foe]?.[1]!=='enemy')continue;
      const enemy=g.keys[foe], key=item+'.'+enemy;
      if(!groups.has(key))groups.set(key,{match,hero,seat,item,enemy,uses:[]});
      groups.get(key).uses.push({at,ref,...(self?{hits:hits.filter(d=>d[1]===foe)}:{})});
    }
  }
  return [...groups.values()].map(page=>{
    const events=page.uses.map(e=>[[e.at]]);
    return {...page,game:cropStudy(g,match,events,8)};
  });
}

export function defenseArchive(dir){
  const {snapshot,index,games}=library.version();
  const meta=JSON.parse(readFileSync(join(dir,'index.json')));
  assert.equal(meta.snapshot,snapshot);
  const byMatch=new Map();
  for(const {hero} of Object.values(index)){
    for(const row of library.open(hero,snapshot).rows){
      if(!byMatch.has(row.match))byMatch.set(row.match,[]);
      byMatch.get(row.match).push({hero,row});
    }
  }
  assert.equal(byMatch.size,games);
  assert.equal(Object.keys(meta.hashes).length,games);
  const pages=[];
  for(const [match,entries] of byMatch){
    const r=entries[0].row;
    const g=verifyReel(readFileSync(join(dir,match+'.json.gz')),meta.hashes[match],
      {snapshot,match,end:r.duration,keys:r.development.roster.map(a=>a[0]),half:MAP_WORLD_HALF});
    verifyReport(g,entries.map(({hero,row})=>({hero,row:compactRow(row)})));
    for(const {row} of entries)pages.push(...defensePages(g,row));
  }
  const result={snapshot,pages};
  checkPublicFields(result);
  return result;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const {values:v}=parseArgs({options:{reels:{type:'string'},out:{type:'string'},check:{type:'string'}}});
  assert(v.reels&&!!v.out!==!!v.check,'Pass --reels and one of --out or --check');
  const data=defenseArchive(v.reels);
  const encoded=Buffer.from(JSON.stringify(data));
  if(v.check){
    const {gunzipSync}=await import('node:zlib');
    assert(gunzipSync(readFileSync(v.check)).equals(encoded),'Rebuild differs from published examples');
  }else writeFileSync(v.out,gzipSync(encoded,{level:9}));
  const uses=data.pages.flatMap(p=>p.uses.map(u=>p.match+'.'+u.ref));
  console.log({snapshot:data.snapshot,pages:data.pages.length,links:uses.length,
    activations:new Set(uses).size,actors:new Set(data.pages.map(p=>p.hero)).size,
    opponents:new Set(data.pages.map(p=>p.enemy)).size});
}
