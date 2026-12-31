#!/usr/bin/env node
// All files are local. No model invocation, account lookup or network.
import assert from 'node:assert/strict';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { audit, scenes, blankRun, prepare, reader, tasks, seatTasks, inquiries, inquiryTask, score } from '../evals/coaching/study.mjs';

const [mode,...args]=process.argv.slice(2);
const stringify=v=>JSON.stringify(v,null,2);
const json=file=>JSON.parse(readFileSync(file,'utf8'));
const dir=args.at(-1);
function save(file,body) {
  writeFileSync(join(dir,file),typeof body==='string'?body:stringify(body),{mode:0o600,flag:'wx'});
}
const usage='Use audit | read NEW_DIR | inputs NEW_DIR | prepare BEFORE.json AFTER.json NEW_DIR | score PRIVATE.json ONE.json TWO.json [THREE.json]';
if(mode==='audit'&&!args.length) {
  console.log(stringify(audit()));
}else if(mode==='score'&&[3,4].includes(args.length)) {
  const [key,one,two,third]=args.map(json);
  console.log(stringify(score(key,one,two,third)));
}else if(mode==='prepare'&&args.length===3) {
  const {key,sheets}=prepare(json(args[0]),json(args[1]));
  mkdirSync(dir,{mode:0o700});
  save('private.json',key);
  for(const sheet of sheets)save('reader-'+sheet.reader+'.html',reader(sheet));
  console.log('Keep private.json separate. Reserve reader-3.html for disputed cases.');
}else{
  assert.ok(['read','inputs'].includes(mode)&&args.length===1,usage);
  mkdirSync(dir,{mode:0o700});
  if(mode==='read'){
    save('index.html',reader(null,'player'));
    save('practice.html',reader());
    save('inquiry.html',reader(null,'inquiry'));
  }
  else{
    for(const part of ['first','follow','variant','player','lineups','opening','records','withheld'])mkdirSync(join(dir,part),{mode:0o700});
    for(const c of scenes){
      for(const [part,data] of Object.entries(tasks(c)))save(part+'/'+c.id+'.json',data);
      // A player sees the new problem only, without the instructor's key.
      save('player/'+c.id+'.json',{question:c.drill});
      for(const [i,view] of seatTasks(c).entries())save('lineups/'+c.id+'-'+String(i+1).padStart(2,'0')+'.json',view);
      if(inquiries[c.id])for(const [part,data] of Object.entries(inquiryTask(c)))save(part+'/'+c.id+'.json',data);
    }
    save('answers.json',blankRun());
  }
}
