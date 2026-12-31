#!/usr/bin/env node
// Run locally from the repository root. No model or network required.
import {readFileSync, mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {auditSplits,matchReader,prepareMatches,roster,scoreMatches} from '../evals/coaching/wholeMatch.mjs';

const [cmd,...args]=process.argv.slice(2);
const dir=args.at(-1);
const json=v=>JSON.stringify(v,null,2);
const load=path=>JSON.parse(readFileSync(path,'utf8'));
function create(){mkdirSync(dir,{mode:0o700});}
function save(file,data) {
  writeFileSync(join(dir,file),typeof data==='string'?data:json(data)+'\n',{flag:'wx',mode:0o600});
}
if (cmd==='check' && args.length<=1) {
  const {rehearse}=await import('../evals/coaching/rehearse.mjs');
  const {examples,...results}=await rehearse();
  if (dir) {
    create();
    save('diagnostics.json',results);
    save('scripted.json',examples);
    save('games.json',{split:'development',games:Object.values(examples).map(({match_id,hero,lang})=>({
      match_id,hero,lang,source:'demo-'+match_id,role:null,phase:null,question:null,
    }))});
  }
  console.log(json(results.summary));
  const s=results.summary;
  if(s.clean!==s.attempts || s.unresolved || s.unlinked || s.withAllThree!==s.primaryViews ||
    s.rebuiltTwoOrigins!==s.primaryViews || s.intentRewinds!==s.languages.length ||
    results.rows.some(r=>!r.refs) || results.rows.some(r=>r.hero==='night_stalker' && !r.links))
    process.exitCode=1;
} else if(cmd==='frames' && !args.length) {
  const {checkFrames}=await import('../evals/coaching/rehearse.mjs');
  console.log(json(checkFrames()));
} else if(cmd==='template' && args.length===2) {
  const manifest=roster(args[0]);
  create();save('games.json',manifest);
} else if(cmd==='audit-splits' && [2,3].includes(args.length)) {
  console.log(json(auditSplits(...args.map(load))));
} else if(cmd==='prepare' && args.length===4) {
  const {key,sheets}=prepareMatches(...args.slice(0,3).map(load));
  create();save('private.json',key);
  for(const sheet of sheets)save('reviewer-'+sheet.reader+'.html',matchReader(sheet));
} else if(cmd==='score' && [3,4].includes(args.length)) {
  const result=scoreMatches(...args.map(load));
  console.log(json(result));
  if (!result.overall) process.exitCode=2;
} else {
  console.error('Use check [NEW_DIR] | frames | template pilot|holdout NEW_DIR | audit-splits PILOT.json HOLDOUT.json [DEV.json] | prepare GAMES.json BEFORE.json AFTER.json NEW_DIR | score PRIVATE.json ONE.json TWO.json [THREE.json]');
  process.exitCode=1;
}
