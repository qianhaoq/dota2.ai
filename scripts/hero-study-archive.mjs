#!/usr/bin/env node
/**
 * Optional full-duration diagram archive, local-only. The app, package and
 * model do not read this directory. Export only the recordings admitted to
 * the immutable study. Never use a raw demo, identity or a remote asset.
 */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {gzipSync,gunzipSync} from 'node:zlib';
import {MAP_WORLD_HALF} from '../lib/agent/mapBounds.js';
import {studyLibrary} from '../lib/agent/study/library.js';
import {checkPublicFields,publicationRoot} from './hero-study-audit.mjs';
import {readSource} from './hero-study-compile.mjs';
import {prepareStudy} from './hero-study-read.mjs';
import {extract,lineupKeys} from './hero-study-frames.mjs';

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const file=(dir,id)=>join(dir,id+'.json.gz');
const json=(dir,id,data)=>writeFileSync(join(dir,id+'.json'),JSON.stringify(data));
const toolsOf=g=>[
  ...lineupKeys(g.summary),
  ...g.actions.map(r=>r[3]),...g.damage?.map(r=>r[3])??[],
  ...g.windows.flatMap(t=>t?.items?.map(r=>r[2])??[]),
].filter(Boolean);

export function writeReels(dirs,out,root=publicationRoot){
  const db=studyLibrary(f=>readFileSync(join(root,f)),()=>true);
  const {snapshot,index}=db.version();
  const matches=new Map();
  for(const {hero} of Object.values(index)){
    for(const r of db.open(hero,snapshot).rows){
      matches.set(r.match,r.duration);
    }
  }
  mkdirSync(out,{mode:0o700,recursive:true});
  const stats={games:0,frames:0,events:0,hits:0,waves:0,farm:0,bytes:0};
  const hashes={},keys=new Set();
  for(const [id,end] of matches){
    const dir=dirs.find(v=>existsSync(join(v,'traces',id+'.trace.json.gz')));
    assert(dir,'Missing match '+id);
    const {m,t}=readSource(dir,id),game=prepareStudy(m,t);
    assert(game&&game.end===end,'Changed source '+id);
    const g={snapshot,match:id,...extract(game,null)};
    checkPublicFields(g);
    for(const k of toolsOf(g))keys.add(k);
    const bytes=gzipSync(JSON.stringify(g));
    writeFileSync(file(out,id),bytes,{mode:0o600});
    hashes[id]=hash(bytes);
    stats.games++;
    stats.frames+=Object.keys(g.frames).length;
    stats.events+=g.actions.length;
    stats.waves+=Object.keys(g.fronts??{}).length;
    stats.farm+=g.farm?.length??0;
    stats.hits+=g.damage?.length??0;
    stats.bytes+=bytes.length;
  }
  json(out,'index',{snapshot,hashes,keys:[...keys].sort(),stats});
  return stats;
}

// Bind the archive to the evidence by hero, clock, event and exact observation.
// Replacing even one roster or relabeling another match must fail the export.
export function verifyReel(bytes,hashValue,info,excerpt){
  assert.equal(hash(bytes),hashValue,'Damaged recording');
  const g=JSON.parse(gunzipSync(bytes,{maxOutputLength:16*1024*1024}));
  checkPublicFields(g);
  assert.equal(g.snapshot,info.snapshot);
  assert.equal(g.match,info.match);
  assert.equal(g.end,info.end);
  assert.deepEqual(g.keys,info.keys);
  assert.equal(g.half,info.half);
  assert.equal(Object.keys(g.frames).length,1+Math.floor(g.end));
  for(let s=0;s<=g.end;s++)assert.equal(g.frames[s]?.length,10);
  if(excerpt){
    for(const k of ['keys','teams','end','half','towers','wards','windows','farm','summary'])assert.deepEqual(g[k],excerpt[k]);
    const present=([s])=>Object.hasOwn(excerpt.frames,Math.floor(s));
    for(const [s,points] of Object.entries(excerpt.frames)){
      assert.deepEqual(g.frames[s],points);
      assert.deepEqual(g.fronts?.[s],excerpt.fronts?.[s]);
    }
    assert.deepEqual(g.actions.filter(present),excerpt.actions);
    assert.deepEqual(g.damage?.filter(present)??null,excerpt.damage);
  }
  return g;
}

// A contextual seat is displayed for this match only. All admitted hero
// studies, including ones without an annotated excerpt, must agree with it.
export function verifyReport(g,entries){
  assert.equal(g.summary?.length,10);
  assert.deepEqual(g.summary.map(s=>s.hero),g.keys);
  for(const {hero,row} of entries){
    const s=g.summary[row.seat];
    const which=hero+' '+row.match;
    assert.equal(s.hero,hero,which);
    assert.equal(g.end,row.duration,which);
    assert.equal(s.won,row.won,which);
    assert.deepEqual(s.kda,row.kda,which);
    for(const k of ['net','damage','tower','heal'])assert.equal(s[k],row.stats[k],which+' '+k);
    assert.equal(s.taken?.total??null,row.stats.taken,which+' taken');
    assert.deepEqual(s.skills,row.skills.length?row.skills:null,which+' skills');
    assert.deepEqual(s.buys?.map(([t,k])=>[t,'item_'+k])??null,
      row.purchases?.length?row.purchases:null,which+' support purchases');
  }
}

export function readReels(data,dir){
  const v=JSON.parse(readFileSync(join(dir,'index.json')));
  assert.equal(v.snapshot,data.snapshot);
  const byMatch=new Map(),reels=[];
  for(const hero of Object.values(data.heroes))for(const r of hero.rows) {
    if(!byMatch.has(r.match))byMatch.set(r.match,[]);
    byMatch.get(r.match).push({hero:hero.hero,row:r});
  }
  for(const entries of byMatch.values()){
    const r=entries[0].row;
    const bytes=readFileSync(file(dir,r.match));
    const keys=r.development.roster.map(([key])=>key);
    const g=verifyReel(bytes,v.hashes[r.match],{snapshot:data.snapshot,match:r.match,end:r.duration,keys,half:MAP_WORLD_HALF},
      data.scenes?.games[r.match]);
    verifyReport(g,entries);
    reels.push('<script type="application/octet-stream" id="game-'+r.match+'">'+bytes.toString('base64')+'</script>');
  }
  assert.equal(byMatch.size,data.games);
  assert.equal(Object.keys(v.hashes).length,data.games);
  assert(v.keys.every(k=>/^[a-z][a-z0-9_]{1,87}$/.test(k)));
  return {reels:reels.join('\n'),keys:v.keys};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const {values:v}=parseArgs({options:{root:{type:'string'},input:{type:'string',multiple:true},out:{type:'string'}}});
  if(!v.input?.length||!v.out)throw Error('Supply --input directories and --out directory');
  console.log(JSON.stringify(writeReels(v.input,v.out,v.root)));
}
