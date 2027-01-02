#!/usr/bin/env node
// Exercise the same post-match comparison as a browser, with each seat as
// the query once. This is a reproducibility check, not a relevance rating.
import assert from 'node:assert/strict';
import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {parseArgs,isDeepStrictEqual} from 'node:util';
import {pathToFileURL} from 'node:url';
import {studyLibrary} from '../lib/agent/study/library.js';
import {readerLanes,opening,laneExamples} from '../lib/agent/study/lanes.js';
import {readSource} from './hero-study-compile.mjs';
import {publicationRoot} from './hero-study-audit.mjs';

export function checkLanes(dirs,root=publicationRoot) {
  const db=studyLibrary(f=>readFileSync(join(root,f)),()=>true);
  const {snapshot,index,games,records}=db.version();
  const rows=new Map(),seen=new Set(),opponents=new Set();
  let checked=0,available=0,common=0,mirrored=0,examples=0,interrupted=0,team=0;
  const gaps={},tiers={};
  for(const {hero} of Object.values(index)){
    const book=db.open(hero,snapshot);
    // The original immutable row, without the query's projection.
    for(const row of book.rows){
      const id=row.match;
      if(!rows.has(id))rows.set(id,[]);
      rows.get(id).push(row);
    }
  }
  assert.equal(rows.size,games);
  for(const [id,group] of rows){
    const dir=dirs.find(v=>existsSync(join(v,'traces',id+'.trace.json.gz')));
    if(!dir)throw Error('Missing match '+id);
    const {t}=readSource(dir,id);
    for(const row of group){
      const {hero,role}=row;
      const q=readerLanes(t,hero,'zh',db);
      checked++;
      if(q.status!=='ok'){
        const why=q.gaps[0];
        gaps[why]=(gaps[why]??0)+1;
        continue;
      }
      assert.equal(q.hero,hero);
      assert.equal(q.match_id,String(id));
      assert.equal(q.role,role);
      assert.equal(q.snapshot,snapshot);
      assert.equal(q.examples.length,new Set(q.examples.map(e=>e.match)).size);
      assert(q.examples.length>=1&&q.examples.length<=3);
      const expected=opening(row);
      if(!isDeepStrictEqual(q.local,expected)){
        for(const k of Object.keys(expected))assert.deepEqual(q.local[k],expected[k],hero+' '+id+' '+k);
        assert.deepEqual(q.local,expected);
      }
      const model=laneExamples(t,{hero},{},db);
      assert(!('local' in model));
      assert.deepEqual(model.examples,q.examples);
      if(q.local.exchange)team++;
      if(q.local.exchange?.farm)interrupted++;
      available++;
      seen.add(hero);
      for(const e of q.examples){
        assert.notEqual(e.match,id);
        const other=rows.get(e.match).find(r=>r.hero===hero);
        assert.equal(other.role,role);
        assert.equal(other.tier,e.tier);
        assert.equal(other.release,row.release);
        assert.equal(other.hotfix,row.hotfix);
        assert.deepEqual(opening(other),e.opening);
        const shared=e.opening.lane.enemy.map(r=>r[0]).filter(h=>q.local.lane.enemy.some(x=>x[0]===h));
        assert.deepEqual(shared.length?shared:null,e.shared);
        tiers[e.tier]=(tiers[e.tier]??0)+1;
        examples++;
      }
      const first=q.examples[0];
      const shared=first.shared?.length;
      if(shared){
        common++;
        opponents.add(hero);
        if(shared===first.opening.lane.enemy.length&&shared===q.local.lane.enemy.length)mirrored++;
      }
    }
  }
  assert.equal(checked,records);
  return {snapshot,games,checked,available,heroes:seen.size,gaps,examples,tiers,firstSharesOpponent:common,
    heroesWithSharedOpponent:opponents.size,firstSameOpponents:mirrored,hasExchange:team,hasFarmWindow:interrupted};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
  const {values:v}=parseArgs({options:{input:{type:'string',multiple:true},root:{type:'string'},report:{type:'string'}}});
  if(!v.input?.length)throw Error('Supply --input directories');
  const summary=checkLanes(v.input,v.root);
  if(v.report)writeFileSync(v.report,JSON.stringify(summary,null,2)+'\n');
  console.log(JSON.stringify(summary));
}
