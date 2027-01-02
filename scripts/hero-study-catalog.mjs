#!/usr/bin/env node
/** Compact index for the 7.42a research companion. Reads only the validated
 * atlas. Nothing in the index is a tool answer, prompt or training label. */
import {strict as assert} from 'node:assert';
import {mkdirSync,readFileSync,writeFileSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {atlas,documentOf} from './hero-study-atlas.mjs';
import {auditStudy,publicationRoot} from './hero-study-audit.mjs';
import {studyGroups} from '../src/studio/studyGroups.js';

const read=name=>readFileSync(new URL('../docs/research/'+name,import.meta.url),'utf8');
const notesName='hero-notes-7.42a.json';
const logName='hero-study-7.42a.json';
const safe=k=>/^[a-z][a-z0-9_]{0,89}$/.test(k);

// A shared match alone is insufficient. Require the reciprocal opponent,
// and verify the two signed ledgers before presenting them as one lane.
export function reciprocal(a,key,b,foe){
  return key!==foe&&a?.match===b?.match&&Number.isSafeInteger(a?.match)&&a.match>0&&
    a.enemies?.includes(foe)===true&&b?.enemies?.includes(key)===true&&
    a.byMinute?.length===11&&b.byMinute?.length===11&&a.byMinute.every((row,i)=>
      row?.length===7&&b.byMinute[i]?.length===7&&row.every((v,j)=>
        Number.isSafeInteger(v)&&Number.isSafeInteger(b.byMinute[i][j])&&v===-b.byMinute[i][j]));
}

function example(r,cut,keys){
  assert.equal(r?.page?.match,cut.match);
  const {development:d,minutes,laners}=r;
  const {members,at,differential,primary}=d.ledger;
  const identity=j=>d.roster[j][0];
  const side=laners?members.filter(j=>j!==r.seat&&d.roster[j][1]==='ally').map(identity):null;
  const marks=laners?[r.seat,...members.filter(j=>j!==r.seat)].map(j=>
    [identity(j),...primary[j].marks.map(m=>m.slice(0,3))]):null;
  const split=minutes?at[1][0].slice(0,3).map((v,j)=>v-at[1][1][j]):null;
  const sequence=r.skills.filter(s=>s[4]==='ability'||s[4]==='ultimate').slice(0,4)
    .map(([s,k,,lv])=>{keys.add(k);return [s,k,lv];});
  const steps=d.steps?.filter(([s,k,built])=>s>=0&&s<1200&&
    ((built&&k!=='ward_dispenser'&&k!=='tango_single')||k==='boots'||k==='blink'));
  const held=steps?.slice(0,4).map(([s,k])=>{keys.add('item_'+k);return [s,'item_'+k];})??null;
  const actions=steps?.filter(([,k,built,,use])=>(built||k==='blink')&&use&&use[0]>=0)
    .map(([s,k,,,use])=>{keys.add('item_'+k);return [s,'item_'+k,use[0],use[2]];})??null;
  const blocks=d.after.slice(0,2);
  const periods=blocks.map(p=>p.to-p.from===300?p.earned?.slice(0,3)??null:null);
  const place=blocks.map(p=>p.to-p.from===300?p.places?.[0]??null:null);
  return {...r.page,role:r.role,tier:r.tier,enemies:laners,side,byMinute:minutes,marks,place,
    actions,values:minutes?differential:null,split,periods,sequence,held,cut};
}

export function catalogProjection(data){
  const study=JSON.parse(read(logName));
  assert.equal(data.snapshot,study.snapshot,'Catalog and audit differ');
  assert.equal(data.release,study.release);
  const keys=new Set();
  const heroes=study.coverage.map(({hero,n,leaderboard:lb,immortal:im,pro})=>{
    assert(safe(hero));
    const {name,en,rows,clinic}=data.heroes[hero];
    assert.equal(rows.length,n);
    assert.deepEqual(['leaderboard','immortal','pro'].map(t=>rows.filter(r=>r.tier===t).length),[lb,im,pro]);
    const versus=studyGroups(rows).map(g=>[g.role,g.enemy,g.matches.length]);
    const {question,practice:drill,cuts}=clinic;
    const examples=cuts.map(c=>example(rows.find(r=>r.match===c.match),c,keys));
    return {hero,name,en,n,lb,im,pro,question,drill,versus,examples};
  });
  const byHero=new Map(heroes.map(h=>[h.hero,h.examples]));
  for(const {hero,examples} of heroes)for(const r of examples){
    r.peers=r.enemies?.filter(foe=>reciprocal(r,hero,
      byHero.get(foe)?.find(b=>b.match===r.match),foe))??null;
  }
  const dict=Object.fromEntries([...keys].map(key=>{
    assert(safe(key)&&data.names[key],'Unresolved icon '+key);
    return [key,data.names[key]];
  }));
  return {heroes,dict};
}

// Extra links belong only in the presentation folder with its four local
// recordings. A standalone export must work on a machine with no server.
export function catalogPage(projection,art,whole,recordings=false){
  const template=readFileSync(new URL('hero-study-catalog.html',import.meta.url),'utf8');
  const payload=JSON.stringify({...projection,art,whole}).replaceAll('<','\\u003c');
  return template.replaceAll('<!-- HOME -->',recordings?'index.html':'catalog.html')
    .replace('<!-- EXTRAS -->',recordings?
      '<a href="index.html#duel">看同步讲解 ↗</a><a href="hero-study-7.42a.csv">下载清单 ↓</a>':
      '<a href="hero-study-7.42a.json" download>下载样本清单 ↓</a>')
    .replace('<!-- AUDIT -->',recordings?'<a href="acceptance.md">验收记录</a>':'')
    .replace('<!-- BALLOT -->',recordings?'<a href="cases-blind.html">试做原题</a>':'')
    .replace('<!-- SIZE -->',whole?'整局版':'片段版')
    .replace('<!-- PAYLOAD -->',()=>payload);
}

function writeArt(output,data,{heroes,dict},dir){
  const art=[];
  mkdirSync(join(output,'screens','heroes'),{recursive:true});
  for(const {hero} of heroes)writeFileSync(join(output,'screens','heroes',hero+'.webp'),
    Buffer.from(data.heroes[hero].portrait,'base64'));
  if(!dir)return art;
  mkdirSync(join(output,'screens','skills'));
  for(const type of ['abilities','items']){
    for(const f of readdirSync(join(dir,type),{withFileTypes:true})){
      if(!f.isFile()||!f.name.endsWith('.png'))continue;
      const key=(type==='items'?'item_':'')+f.name.slice(0,-4);
      if(!Object.hasOwn(dict,key))continue;
      // The matching icon sheets were validated by documentOf before export.
      writeFileSync(join(output,'screens','skills',key+'.png'),readFileSync(join(dir,type,f.name)));
      art.push(key);
    }
  }
  return art;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const {values:{out,reels,icons}}=parseArgs({options:{
    out:{type:'string'},reels:{type:'string'},icons:{type:'string'}}});
  if(!out)throw Error('Provide --out with a new folder name');
  mkdirSync(out,{mode:0o700});
  auditStudy({root:publicationRoot});
  const data=atlas(publicationRoot,JSON.parse(read(notesName)));
  const projection=catalogProjection(data);
  const guide=documentOf(data,reels,icons);
  const art=writeArt(out,data,projection,icons);
  writeFileSync(join(out,'hero-study-7.42a.html'),guide);
  for(const f of [notesName,logName])writeFileSync(join(out,f),read(f));
  writeFileSync(join(out,'catalog.html'),catalogPage(projection,art,!!reels));
  console.log(JSON.stringify({heroes:projection.heroes.length,icons:art.length,whole:!!reels}));
}
