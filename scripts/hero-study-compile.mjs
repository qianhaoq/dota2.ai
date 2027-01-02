#!/usr/bin/env node
/** Compile an immutable, anonymous reference snapshot from private replay
 * directories. Incomplete snapshots can be audited but never promoted. */
import { createHash } from 'node:crypto';
import { readFileSync,writeFileSync,readdirSync,mkdirSync,existsSync,renameSync } from 'node:fs';
import { gzipSync,gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { heroByKey, STATIC_HEROES } from '../packages/review-engine/src/staticHeroes.js';
import { linkHeroNames } from '../packages/review-engine/src/trace/index.js';
import { partition,prepareStudy,structure,selectReads,readGame,byTier } from './hero-study-read.mjs';
import { CURRENT_RELEASE } from '../lib/agent/patchData.js';
import { linkAlternatives } from './hero-study-scenes.mjs';
import { prefixScore } from '../lib/agent/study/lookup.js';

const digest=s=>createHash('sha256').update(s).digest('hex');
const file=p=>JSON.parse(readFileSync(p,'utf8'));
const count=(list,key)=>list.filter(r=>r.tier===key).length;
const incr=(obj,k)=>obj[k]=(obj[k]??0)+1;
export const compilerVersion = 1;
export const pilotIds = [29,38,27,70,39];

export function readSource(dir,id) {
  const m=file(join(dir,'matches',id+'.json'));
  const t=linkHeroNames(JSON.parse(gunzipSync(readFileSync(join(dir,'traces',id+'.trace.json.gz')))));
  if (m.match_id!==id) throw new Error('Mismatched match and file ID');
  return {m,t};
}

export function validRead(r,record) {
  if (!r || !record || r.hero!==record.hero || r.match!==record.match || r.until!==record.duration ||
      !Array.isArray(r.stages) || !Array.isArray(r.cases) || !r.stages.length || !r.cases.length ||
      r.stages.at(-1)?.to!==record.duration || new Set(r.cases.map(c=>c?.ref)).size!==r.cases.length) return false;
  return r.stages.every((s,i)=>s.from===(r.stages[i-1]?.to??0) && s.to>s.from && s.to-s.from<=300) &&
    r.cases.every(c=>c?.before?.hero===record.hero && c.before.at>=0 && c.before.at<=c.after?.to &&
      c.after.to<=record.duration && c.after.damageFrom===Math.ceil(c.before.at) &&
      c.after.damageUntil===Math.floor(c.after.to) && c.move?.key &&
      /^log:(cast|item_use):\d+$/.test(c.ref) && !c.before.prior?.some(r=>r[0]>=c.before.at));
}

export function compileStudy({dirs,out,ids,release=CURRENT_RELEASE,hotfix,reportPath}) {
  const byHero=new Map(ids.map(id=>[id,[]])), byId=new Map();
  const audit={release,inputs:0,skipped:{},blind:[],development:[],eligible:0,heroes:{}};
  for (const dir of dirs) {
    const active=file(join(dir,'manifest.json')).collected;
    for (const name of readdirSync(join(dir,'matches')).sort()) {
      if (!/^[1-9]\d{0,14}\.json$/.test(name)) continue;
      const id=Number.parseInt(name,10);
      if (!Object.hasOwn(active,id) || byId.has(id)) continue;
      byId.set(id,dir);audit.inputs++;
      const part=partition(id);
      if (part!=='reference') {audit[part].push(id);continue;}
      const {m,t}=readSource(dir,id);
      const game=prepareStudy(m,t);
      if (!game) {incr(audit.skipped,'incomplete_match');continue;}
      if (game.version.release!==release || (hotfix!=null && (game.version.hotfix??'none')!==hotfix)) {
        incr(audit.skipped,'other_version');continue;
      }
      for (const [i,h] of t.heroes.entries()) {
        const rows=byHero.get(heroByKey(h.key)?.id);
        if (!rows) continue;
        const structured=structure(game,i);
        if (structured) {rows.push(structured);audit.eligible++;}
        else incr(audit.skipped,'unqualified_seat');
      }
    }
  }
  const shards=new Map(), matches=new Set();
  let records=0, deep=0, cases=0;
  for (const [id,pool] of byHero.entries()) {
    const hotfixes=new Set(pool.map(r=>r.hotfix));
    if (hotfixes.size>1) throw new Error('Specify --hotfix for a single compatible build');
    // Start from ten distinct ladder games. Keep every additional ranked
    // observation up to 18, reserving two seats for qualified league games.
    // With a short ladder, Immortal supplements fill the missing roles.
    const ranked=pool.filter(r=>r.tier==='leaderboard').sort(byTier);
    const ladder=ranked.slice(0,18);
    const reserve=pool.filter(r=>r.tier==='immortal').sort(byTier);
    // Keep a practical set of role alternatives without allowing one popular
    // hero to crowd out the highest quality matches for less common picks.
    for (const r of reserve) {
      if (ladder.length>=18) break;
      if (ladder.length<10 || (r.role && ladder.filter(q=>q.role===r.role).length<2)) ladder.push(r);
    }
    const pro=pool.filter(r=>r.tier==='pro').sort(byTier).slice(0,2);
    const rows=[...ladder,...pro];
    const selected=selectReads(rows);
    const reads=[];
    for (const row of selected) {
      const {m,t}=readSource(byId.get(row.match),row.match);
      const read=readGame(prepareStudy(m,t),row.seat);
      if (!validRead(read,row)) {incr(audit.skipped,'incomplete_read');continue;}
      reads.push(read);
      delete row.examples;
    }
    linkAlternatives(reads,prefixScore);
    const n=reads.reduce((a,r)=>a+r.cases.length,0)+rows.reduce((a,r)=>a+(r.examples?.length??0),0);
    const hero=rows[0]?.hero;
    const roles={},outcomes={};
    for (const r of rows) {
      incr(roles,r.role??'unknown');incr(outcomes,r.won?'win':'loss');matches.add(r.match);
    }
    const ready=!!hero && ladder.length>=10 && rows.length<=20 && reads.length===3 && n>0 &&
      new Set(rows.map(r=>r.match)).size===rows.length && new Set(reads.map(r=>r.match)).size===3;
    audit.heroes[id]={hero,ready,n:rows.length,leaderboard:count(rows,'leaderboard'),immortal:count(rows,'immortal'),pro:pro.length,
      roles,outcomes,reads:reads.length,cases:n};
    if (ready) {
      records+=rows.length;deep+=reads.length;cases+=n;
      const raw=JSON.stringify({hero,id,release,hotfix:rows[0].hotfix,rows,reads});
      if (/"(account_id|steam_id|steamid|profile|chat|personaname|replay_salt|url|api_key|name)"\s*:/.test(raw))
        throw new Error('Unsupported identity field in snapshot');
      shards.set(id,{raw,hash:digest(raw)});
    }
  }
  const pending=ids.filter(id=>!audit.heroes[id].ready);
  const result={release,ready:shards.size,records,deep,cases,games:matches.size,pending};
  if (reportPath) writeFileSync(reportPath,JSON.stringify({...audit,result},null,2)+'\n',{mode:0o600});
  if (pending.length || !out) return result;
  const index=Object.fromEntries([...shards.entries()].map(([id,s])=>[id,{...audit.heroes[id],hash:s.hash}]));
  const snapshot='s'+compilerVersion+'-'+digest(JSON.stringify(index)).slice(0,20);
  const dir=join(out,snapshot);
  mkdirSync(dir,{recursive:true});
  for (const [id,{raw,hash}] of shards.entries()) {
    const dest=join(dir,id+'.json.gz');
    if (existsSync(dest)) {
      if (digest(gunzipSync(readFileSync(dest)))!==hash) throw new Error('Immutable shard differs');
    } else writeFileSync(dest,gzipSync(raw,{level:9}),{flag:'wx'});
  }
  const manifest={snapshot,compiler:compilerVersion,release,records,deep,cases,games:matches.size,index};
  const write=(name,data)=>writeFileSync(join(out,name),JSON.stringify(data,null,2)+'\n');
  write(snapshot+'/manifest.json',manifest);
  write('current.tmp',{snapshot});
  renameSync(join(out,'current.tmp'),join(out,'current.json'));
  return {...result,snapshot};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const {values:v}=parseArgs({options:{
    input:{type:'string',multiple:true},out:{type:'string'},report:{type:'string'},
    pilot:{type:'boolean'},release:{type:'string'},hotfix:{type:'string'},
  }});
  if (!v.input?.length) throw new Error('Supply one or more --input directories');
  const result=compileStudy({dirs:v.input,out:v.out,reportPath:v.report,
    ids:v.pilot?pilotIds:Object.keys(STATIC_HEROES).map(Number),release:v.release,hotfix:v.hotfix});
  console.log(JSON.stringify(result));
  if (result.pending.length) process.exitCode=2;
}
