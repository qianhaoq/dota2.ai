#!/usr/bin/env node
/**
 * Offline, game-disjoint evaluation. Keep cards, answer keys and private
 * inputs separate. An unseen local decision is a query, never a corpus row.
 * These checks measure retrieval only. A matched action is neither the right
 * answer nor a score for the person playing. No model or API calls.
 */
import {strict as assert} from 'node:assert';
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {parseArgs} from 'node:util';
import {pathToFileURL} from 'node:url';
import {studyLibrary,caseId} from '../lib/agent/study/library.js';
import {decisionContext,economicObservation} from '../lib/agent/study/context.js';
import {rankCases,lookupCases,readerCases} from '../lib/agent/study/lookup.js';
import {prepareStudy,partition,structure} from './hero-study-read.mjs';
import {readSource} from './hero-study-compile.mjs';
import {publicationRoot} from './hero-study-audit.mjs';
import {namesIn} from '../lib/agent/evidence.js';

const json=p=>JSON.parse(readFileSync(p,'utf8'));
const write=(path,v)=>writeFileSync(path,JSON.stringify(v,null,2)+'\n',{mode:0o600});
const digest=s=>createHash('sha256').update(s).digest('hex').slice(0,20);
const hash=(seed,k)=>digest(seed+'|'+JSON.stringify(k));
const modes=['none','lexical','numeric'];
const quantile=(xs,p)=>xs.length?Number(xs.slice().sort((a,b)=>a-b)[Math.max(0,Math.ceil(p*xs.length)-1)].toFixed(3)):null;
const empty=()=>({queries:0,returned:0,correctRejections:0,wrongRejections:0,candidates:0,invalid:0,leaks:0,
  firstSameZone:0,firstSameControl:0,firstSameSkill:0,anySameSkill:0,sameSkillEligible:0,
  sameSideOrder:0,sideOrderMeasured:0,latency:[]});
const summarize=({latency,...stats})=>({...stats,p50ms:quantile(latency,.5),p95ms:quantile(latency,.95)});
const sideOrder=q=>q.ally==null || q.enemy==null ? null: Math.sign(q.ally-q.enemy);
const candidates=(bundle,q,omit,mode)=>mode==='none'?[]:rankCases(bundle,q,omit,mode);
const picture=({scope,at,level,hp,net,netAt,ally,enemy,control,region,held,prior})=>
  ({scope,at,level,hp,net,netAt,ally,enemy,control,region,held,prior});

function verifyFrozen(data) {
  const matches=new Set();
  for(const row of data.rows) {
    assert.equal(partition(row.match),'reference');
    matches.add(row.match);
  }
  for (const read of data.reads)assert(matches.has(read.match));
}

function inspect(bundle,id,local,mode,db) {
  const q=local.before;
  const start=performance.now();
  const results=candidates(bundle,q,id,mode);
  const dt=performance.now()-start;
  const first=results[0]?.example;
  const together=first && sideOrder(first.before)!=null && sideOrder(q)!=null;
  const ids=new Set();
  let leaks=0,invalid=0;
  for (const {row,example:c} of results) {
    const cid=caseId(bundle,row,c);
    const verify=db.resolve(bundle.snapshot,cid,id);
    if (!verify || verify.example!==c || verify.row!==row || ids.has(row.match) ||
      c.before.hero!==q.hero || row.role!==q.role || c.before.role!==q.role || row.hotfix!==bundle.hotfix ||
      row.release!==bundle.release)invalid++;
    if (q.scope==='economy') {
      if(!economicObservation(q) || !economicObservation(c.before) || c.scene || c.resources.cooldown!=null)invalid++;
    } else if(c.before.sampled==null || c.before.sampled+.5>=c.before.at)invalid++;
    if (row.match===id || partition(row.match)!=='reference' || c.before.prior?.some(r=>r[0]>=c.before.at))leaks++;
    ids.add(row.match);
  }
  assert(results.length<=3);
  const eligible=bundle.rows.some(row=>row.role===q.role && row.match!==id &&
    (row.examples??bundle.reads.find(d=>d.match===row.match)?.cases??[]).some(c=>
      q.role && c.before.role===q.role && (q.at<1800)===(c.before.at<1800) &&
      (q.scope==='economy' ? (economicObservation(q)&&economicObservation(c.before)) :
        c.before.sampled!=null && c.before.level!=null && q.sampled!=null && q.level!=null)));
  const record={
    queries:1,returned:Number(!!first),candidates:results.length,invalid,leaks,
    correctRejections:Number(!eligible && !first),wrongRejections:Number(eligible && !first && mode!=='none'),
    firstSameZone:Number(!!first && !!q.region && first.before.region===q.region),
    firstSameControl:Number(!!first && !!q.control && q.control.some(x=>first.before.control?.includes(x))),
    firstSameSkill:Number(first?.move.key===local.move.key),
    anySameSkill:Number(results.some(r=>r.example.move.key===local.move.key)),
    sameSkillEligible:Number(!!first),
    sameSideOrder:Number(!!together && sideOrder(first.before)===sideOrder(q)),sideOrderMeasured:Number(!!together),
  };
  return {record,dt,results};
}

function count(target,read) {
  for(const [k,n] of Object.entries(read.record))target[k]+=n;
  target.latency.push(read.dt);
}

// A changed result following the selected command must never change the query
// or rank. Fields after the last safe tick are removed, even in the same second.
export function changedFuture(t,at) {
  const copy=structuredClone(t);
  const start=Math.ceil(at-.5)-copy.t0;
  for(const state of copy.states) for(const k of ['x','y','hp','level','mana','alive','max_hp'])
    state[k]?.fill(null,Math.max(start,0));
  for(const k of ['casts','item_uses','creep_kills','wards','deaths','damage','purchases'])
    if(Array.isArray(copy[k]))copy[k]=copy[k].filter(r=>r[0]<at);
  for(const k of ['gold','net_worth']) {
    if (!Array.isArray(copy[k]))continue;
    const minute=Math.floor(at/60);
    copy[k]=k==='gold'?copy[k].filter(r=>r[0]<minute):copy[k].map(col=>col?.slice(0,minute));
  }
  for(const seat of copy.items??[])for(const v of Object.values(seat??{}))
    if(Array.isArray(v.held))v.held=v.held.filter(a=>a[0]<at).map(([s,e])=>[s,e>=at?at+1:e]);
  copy.radiant_win=!copy.radiant_win;
  return copy;
}

// Mask strategy, game ID and retrieval score. Duplicate choices keep a
// shared opaque ID to avoid asking a reviewer to score the same clip twice.
function blindCard(seed,query,answers) {
  const id=hash(seed,[query.match,query.hero,query.local.ref]);
  const order=modes.slice().sort((a,b)=>hash(seed,id+a).localeCompare(hash(seed,id+b)));
  const key={},shown={},samples={},names={};
  for(const [i,mode] of order.entries()) {
    const letter='ABC'[i];
    key[letter]=mode;
    shown[letter]=answers[mode].results.map(({row,example:c})=>{
      const detail=[row.match,c.ref],k=hash(id,detail).slice(0,6);
      assert(!names[k] || JSON.stringify(names[k])===JSON.stringify(detail));
      names[k]=detail;
      samples[k]={...picture(c.before),action:c.move.key,target:c.move.target,
        next:c.before.scope==='economy'?null:c.after.actions?.[0]?.[1]??null};
      return k;
    });
  }
  return {card:{id,hero:query.hero,role:query.local.before.role,query:picture(query.local.before),samples,shown},
    key:{id,match:query.match,hero:query.hero,ref:query.local.ref,key,names}};
}

export function evaluateStudy({root=publicationRoot,dirs,split='blind',seed='v1',perGame=2}) {
  if(!['development','blind'].includes(split))throw Error('Choose a held-out split');
  const db=studyLibrary(p=>readFileSync(join(root,p)));
  const manifest=db.version();
  assert(manifest,'A frozen snapshot is required');
  const games=[],cards=[],answers=[],skipped={},runs=Object.fromEntries(modes.map(m=>[m,empty()]));
  let changed=0,lookups=0,reopened=0,agree=0,seats=0,negative=0,controlQueries=0;
  const lookupMs=[],ids=new Set();
  for(const dir of dirs)for(const raw of Object.keys(json(join(dir,'manifest.json')).collected).sort()){
    const id=Number(raw);
    if(ids.has(id) || partition(id)!==split)continue;
    ids.add(id);
    const {m,t}=readSource(dir,id);
    const g=prepareStudy(m,t);
    if(!g || g.version.release!==manifest.release) {skipped[id]='unavailable_or_release';continue;}
    const score=Object.fromEntries(modes.map(m=>[m,empty()]));
    const potential=[];
    for(const [seat,h] of t.heroes.entries()) {
      const row=structure(g,seat,{query:true});
      const book=db.open(h.key,manifest.snapshot);
      if(!row || !book || book.hotfix!==row.hotfix)continue;
      verifyFrozen(book);
      assert(!book.rows.some(r=>r.match===id));
      seats++;
      const bad=lookupCases(t,{hero:h.key,at:300},{match:m},db);
      assert.equal(bad.cases,null);
      negative++;
      for(const [ix,local] of row.examples.entries()) {
        const q=local.before;
        const measured={};
        if(q.control?.length)controlQueries++;
        for (const mode of modes) {
          const r=inspect(book,id,local,mode,db);
          measured[mode]=r;count(runs[mode],r);count(score[mode],r);
        }
        const signature=mode=>measured[mode].results.map(r=>caseId(book,r.row,r.example));
        if(JSON.stringify(signature('lexical'))===JSON.stringify(signature('numeric')))agree++;
        if(ix===0) {
          const altered=changedFuture(t,q.at);
          assert.deepEqual(decisionContext(altered,seat,q.at),q,'Future-dependent prefix at '+id+'/'+h.key);
          changed++;
        }
        const args={hero:h.key,at:q.at,snapshot:book.snapshot};
        const start=performance.now();
        const live=lookupCases(t,args,{match:m},db);
        lookupMs.push(performance.now()-start);
        assert.deepEqual(live.cases?.map(c=>c.id)??[],signature('lexical'));
        lookups++;
        if(live.cases?.length) {
          const clip=live.cases[0];
          const reader=readerCases(t,h.key,'en',{...args,id:clip.id},db);
          assert(reader.status==='ok' && reader.cases?.length===1 && reader.cases[0].id===clip.id);
          reopened++;
        }
        potential.push({query:{match:id,hero:h.key,local},measured});
      }
    }
    const ordered=potential.sort((a,b)=>hash(seed,[id,a.query.hero,a.query.local.ref]).localeCompare(hash(seed,[id,b.query.hero,b.query.local.ref])));
    const sampled=new Set();
    for(const v of ordered) {
      if(sampled.size>=perGame) break;
      if(sampled.has(v.query.hero))continue;
      sampled.add(v.query.hero);
      const {card,key}=blindCard(seed,v.query,v.measured);
      cards.push(card);answers.push(key);
    }
    games.push({match:id,...Object.fromEntries(modes.map(k=>[k,summarize(score[k])]))});
  }
  assert(lookups,'No matching holdouts');
  const statistics=Object.fromEntries(modes.map(k=>[k,summarize(runs[k])]));
  const summary={snapshot:manifest.snapshot,release:manifest.release,split,matches:games.length,skipped,seats,lookups,reopened,
    preRoleRefusals:negative,futureChecks:changed,sameOrderedIds:agree,controlQueries,
    lookupP50ms:quantile(lookupMs,.5),lookupP95ms:quantile(lookupMs,.95),statistics,masked:cards.length,
    modelCalls:0,remoteCalls:0};
  return {summary,games,cards,answers};
}

/** Give a second reviewer the input and deduplicated options only. Sort
 * by opaque ID so neither the method nor its rank can leak through order. */
export function ballot({summary:{snapshot,split},cards}) {
  assert(cards.length,'No held-out questions to review');
  const anonymous=cards.map(({id,hero,role,query,samples})=>({
    id,hero,role,query,options:Object.entries(samples).sort(([a],[b])=>a.localeCompare(b)),
  }));
  const data={snapshot,split,cards:anonymous,names:namesIn(anonymous,'zh')};
  return readFileSync(new URL('hero-study-ballot.html',import.meta.url),'utf8')
    .replace('<!-- DATA -->',()=>JSON.stringify(data).replaceAll('<','\\u003c'));
}

export function gradeComparison(result,grade) {
  assert.equal(grade.snapshot,result.summary.snapshot);
  assert.equal(grade.split,result.summary.split);
  assert.deepEqual(Object.keys(grade.ratings).sort(),result.cards.map(c=>c.id).sort());
  const byMatch=new Map();
  for (const [i,c] of result.cards.entries()) {
    const rubric=grade.ratings[c.id];
    const {match,key}=result.answers[i];
    if(!byMatch.has(match))byMatch.set(match,Object.fromEntries(modes.map(k=>[k,{cards:0,topOne:0,topThree:0,empty:0}])));
    for(const [letter,ids] of Object.entries(c.shown)) {
      const group=byMatch.get(match)[key[letter]];
      for(const id of ids)assert([0,1].includes(rubric[id]),'Missing masked judgment');
      group.cards++;
      group.topOne+=Number(!!rubric[ids[0]]);
      group.topThree+=Number(ids.some(k=>rubric[k]));
      group.empty+=Number(!ids.length);
    }
  }
  const scores=Object.fromEntries(modes.map(mode=>{
    const values=[...byMatch.values()].map(v=>v[mode]);
    const fraction=k=>Number((values.reduce((n,r)=>n+r[k]/r.cards,0)/values.length).toFixed(4));
    return [mode,{matches:values.length,topOne:fraction('topOne'),topThree:fraction('topThree'),empty:fraction('empty')}];
  }));
  return {scores,byMatch:Object.fromEntries(byMatch)};
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  process.umask(0o077);
  const {values:v}=parseArgs({options:{root:{type:'string'},input:{type:'string',multiple:true},
    split:{type:'string'},seed:{type:'string'},cards:{type:'string'},key:{type:'string'},report:{type:'string'},ratings:{type:'string'},
    ballot:{type:'string'}}});
  if(!v.input?.length)throw new Error('Provide held-out source directories');
  const result=evaluateStudy({root:v.root,dirs:v.input,split:v.split,seed:v.seed});
  if(v.cards)write(v.cards,{snapshot:result.summary.snapshot,split:result.summary.split,cards:result.cards});
  if(v.key)write(v.key,result.answers);
  if(v.ballot)writeFileSync(v.ballot,ballot(result),{mode:0o600});
  const ratings=v.ratings?gradeComparison(result,json(v.ratings)):undefined;
  const report={...result.summary,byMatch:result.games,ratings};
  if(v.report)write(v.report,report);
  console.log(JSON.stringify({...result.summary,ratings:ratings?.scores}));
  if(Object.values(result.summary.statistics).some(r=>r.invalid || r.leaks || r.wrongRejections))process.exitCode=2;
}
