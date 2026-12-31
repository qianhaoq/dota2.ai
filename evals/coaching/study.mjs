// A session is the unit. A changed condition and a follow-up never add
// independent games. Nothing in this module runs in the production agent.
import assert from 'node:assert/strict';
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { namesIn } from '../../lib/agent/evidence.js';

const read=file=>JSON.parse(readFileSync(new URL(file,import.meta.url)));
export const scenes=read('scenes.json');
export const lineups=read('lineups.json');
export const inquiries=read('inquiries.json');
export const rubric=read('rubric.json');
export const slots=['first','follow','variant'];
const versions=['before','after'];
const ids=scenes.map(c=>c.id);
const validText=s=>typeof s==='string'&&s.trim().length>0;
const lookupLabels={
  creep_waves_and_siege:'兵线与攻城兵',runes_lotus_and_wisdom:'神符、莲花与经验资源',
  shard_tormentor_and_roshan:'魔晶、痛苦魔方与肉山',
};

function references() {
  const base='../../lib/data/';
  const abilities=read(base+'constants/abilities.json'),items=read(base+'constants/items.json');
  const rules=read(base+'kb/rules-source.json'),wiki=read(base+'wiki/data/mechanisms.json');
  const patches={constants:read(base+'constants/meta.json').patch,kb:rules.source_patch,
    wiki:read(base+'wiki/data/meta.json').wiki_patch};
  const keys=new Set(scenes.flatMap(c=>[...c.keys,...Object.values(lineups[c.id]??{}).map(x=>x.key)]));
  const refs={},entries=[];
  for(const key of keys){
    const [type,id]=key.split(':');
    let entry,label,patch;
    if(type==='wiki'){
      entry=wiki[id];label=entry?.name;patch=patches.wiki;
    }else if(type==='rule'){
      entry=rules.rules.find(r=>r.id===id);label=lookupLabels[id];patch=patches.kb;
    }else{
      const term=type==='item'?'item_'+id:key;
      entry=type==='item'?items[id]:abilities[key];
      label=namesIn([term],'zh')[term];patch=patches.constants;
    }
    assert.ok(entry&&validText(label)&&validText(patch),'Unresolved Dota reference '+key);
    refs[key]={label,patch};
    entries.push(entry);
  }
  // The reader gets reference labels, never raw data dumps. Freeze the
  // referenced entries so a change in rules cannot silently reuse grades.
  return {refs,entries,patches};
}

function validate() {
  assert.equal(new Set(ids).size,ids.length,'Duplicate case');
  assert.deepEqual(Object.keys(lineups).sort(),scenes.filter(c=>c.lineups).map(c=>c.id).sort());
  for(const [id,q] of Object.entries(inquiries)){
    assert.ok(validText(scenes.find(c=>c.id===id)?.question));
    assert.ok([q.why,q.uncertain,q.records[q.omit],...Object.values(q.records)].every(validText));
  }
  for(const c of scenes){
    assert.match(c.id,/^H\d{2}$/);
    assert.ok(Number.isInteger(c.role)&&c.role>=1&&c.role<=5);
    for(const k of ['hero','title','kind','scene','a','b','reply','diagnosis','hinge','start','example','counter','drill','lookFor'])
      assert.ok(validText(c[k]),c.id+' needs '+k);
    assert.ok(c.question===null||validText(c.question));
    assert.ok(c.a!==c.b&&['adapt','hold'].includes(c.test));
    assert.ok(c.clips.length&&c.keys.length);
    assert.ok(validText(c.watch.label)&&c.clips[0].slice(3).includes(c.watch.time),c.id+' needs a source cue');
    if(c.lineups){
      const [ally,enemy]=c.lineups;
      assert.ok(c.lineups.length===2&&ally.length===5&&enemy.length===5&&new Set([...ally,...enemy]).size===10);
      assert.ok(c.scene.startsWith('我方'+ally.join('、')+'。对方'+enemy.join('、')+'。'),c.id+' lineup missing from input');
      assert.deepEqual(Object.keys(lineups[c.id]).sort(),[...ally,...enemy].sort());
      for(const role of Object.values(lineups[c.id]))assert.ok([role.key,role.move,role.change].every(validText));
    }
    for(const [author,bv,part,...times] of c.clips){
      assert.match(bv,/^BV[0-9A-Za-z]{10}$/);
      assert.ok(validText(author)&&Number.isInteger(part)&&part>=1&&times.length);
      assert.ok(times.every(t=>Number.isInteger(t)&&t>=0));
    }
  }
}
validate();
const {refs,entries,patches}=references();
const edition=createHash('sha256').update(JSON.stringify({protocol:1,scenes,lineups,inquiries,rubric,refs,entries,patches})).digest('hex');

// These objects alone may enter a candidate session. The alternate arm
// starts fresh. It gets the identical question, with one replacement fact.
export function tasks(c) {
  const ask=condition=>({position:c.role,hero:c.hero,scene:c.scene,condition,question:c.question});
  return {first:ask(c.a),follow:{message:c.reply},variant:ask(c.b)};
}
export function inquiryTask(c){
  const q=inquiries[c.id];
  assert.ok(q,c.id+' has no inquiry');
  const withheld={...q.records,[q.omit]:null};
  return {opening:{hero:c.hero,position:c.role,question:c.question},records:q.records,withheld};
}
// The same fight seen by ten heroes is still one scene. Team-relative
// words belong in the roster, never in the shared description of the map.
export function seatTasks(c) {
  if(!c.lineups)return [];
  const scene=c.scene.split('。').slice(2).join('。');
  assert.doesNotMatch(scene+c.a,/我方|对方|己方|敌方|对面|我军|我们/);
  return c.lineups.flatMap((team,side)=>team.map(hero=>({
    hero,allies:team.filter(v=>v!==hero),enemies:c.lineups[1-side],scene,condition:c.a,
    question:'换我操作这个英雄，这一刻我能帮队伍做什么？什么时候应该换个打算？'
  })));
}
export function audit() {
  return {edition,sessions:scenes.length,uniquePrimaryVideos:new Set(scenes.map(c=>c.clips[0][1])).size,
    videos:new Set(scenes.flatMap(c=>c.clips.map(v=>v[1]))).size,
    timestamps:scenes.reduce((n,c)=>n+c.clips.reduce((s,v)=>s+v.length-3,0),0),
    positions:[1,2,3,4,5].map(i=>scenes.filter(c=>c.role===i).length),
    open:scenes.filter(c=>c.question===null).length,adapt:scenes.filter(c=>c.test==='adapt').length,
    hold:scenes.filter(c=>c.test==='hold').length,
    fullLineups:Object.keys(lineups).length,heroViews:scenes.flatMap(seatTasks).length,inquiries:Object.keys(inquiries).length,
    references:Object.keys(refs).length,patches,modelEvaluations:0,playerTests:0};
}

export const blankRun=()=>({edition,answers:Object.fromEntries(ids.map(id=>[id,{first:null,follow:null,variant:null}]))});
const status=v=>v==null?'missing':v==='failed'?'failed':'ready';
function candidates(run) {
  assert.equal(run?.edition,edition,'Different coaching edition');
  const obj=run.answers;
  assert.ok(obj&&typeof obj==='object'&&!Array.isArray(obj)&&Object.keys(obj).every(k=>ids.includes(k)),
    'Expected anonymous answers indexed by case ID');
  return scenes.map(c=>{
    const record=obj[c.id]??{};
    assert.ok(typeof record==='object'&&!Array.isArray(record)&&Object.keys(record).every(k=>slots.includes(k)),
      c.id+' accept only first, follow and variant');
    return slots.map(k=>{
      const value=record[k];
      assert.ok(value==null||validText(value),c.id+' '+k+' missing answer text');
      return value??null;
    });
  });
}

export function prepare(before,after,flip=()=>randomInt(2)) {
  const data=[candidates(before),candidates(after)];
  const run=randomUUID(),key={edition,run,cases:{}};
  const sheets=[1,2,3].map(reader=>({run,reader,cases:[]}));
  for(const [i,c] of scenes.entries()){
    const pair=data.map(v=>v[i]);
    const states=pair.map(answers=>answers.map(status));
    const offset=flip();
    assert.ok(offset===0||offset===1);
    key.cases[c.id]={offset,states};
    for(const sheet of sheets){
      const a=offset^Number(sheet.reader===2);
      const answers=states.flat().includes('missing')?null:[pair[a],pair[1-a]];
      // Keep worked examples, source commentary and player transfer items
      // out of both blind readers and the arbitrator's clean third copy.
      sheet.cases.push({id:c.id,role:c.role,hero:c.hero,scene:c.scene,a:c.a,b:c.b,
        question:c.question,reply:c.reply,answers});
    }
  }
  return {key,sheets};
}

export function reader(sheet=null,mode='practice') {
  assert.ok(['practice','player','inquiry'].includes(mode));
  const seek=mode==='inquiry';
  const data=sheet?{...sheet,rubric}:{reader:0,edition,player:mode==='player',cases:seek?scenes.filter(c=>inquiries[c.id]):scenes,
    inquiries:seek?inquiries:undefined,lineups,rubric,refs,patches,
    sourceBase:'https://www.bilibili.com/video/'};
  const html=readFileSync(new URL('reader.html',import.meta.url),'utf8');
  return html.replace('/*DECK*/null',()=>JSON.stringify(data).replaceAll('<','\\u003c'));
}

const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const level=n=>[0,1,2].includes(n);
const labels=['A','B'];
function ballot(mark,states,id) {
  const verdict=(failed,value)=>{
    if(failed)return 'failed';
    assert.ok(['ok','unsupported','unanswered'].includes(value),id+' missing or invalid verdict');
    return value;
  };
  const main=verdict(states.slice(0,2).includes('failed'),mark?.main);
  const variant=verdict(states[2]==='failed',mark?.variant);
  assert.ok(validText(mark?.reason),id+' needs a concrete reason');
  const levels=main==='ok'?mark.levels:rubric.main.map(()=>0);
  assert.ok(Array.isArray(levels)&&levels.length===rubric.main.length&&levels.every(level),
    id+' incomplete coaching rubric');
  const pivot=main==='ok'&&variant==='ok'?mark.pivot:0;
  assert.ok(level(pivot),id+' incomplete contrast');
  return {main,variant,levels,pivot};
}

function usableChoice(ratings,choice) {
  const acceptable=r=>r.main==='ok'&&r.variant==='ok';
  if(choice==='neither')return true;
  if(choice==='tie')return ratings.every(acceptable);
  return versions.includes(choice)&&acceptable(ratings[versions.indexOf(choice)]);
}

// Reasons stay in the original offline ballots. Agreement compares verdicts
// and every level, not string equality of the judges' written explanations.
function decode(sheet,assignment,c) {
  const marks=sheet.marks?.[c.id];
  if(!marks)return null;
  const {offset,states}=assignment;
  const first=offset^Number(sheet.reader===2);
  const ratings=versions.map((_,v)=>ballot(marks[labels[first^v]],states[v],c.id));
  const choice=labels.includes(marks.choice)?versions[first^labels.indexOf(marks.choice)]:marks.choice;
  assert.ok(['A','B','tie','neither'].includes(marks.choice)&&validText(marks.basis),c.id+' incomplete preference');
  assert.ok(usableChoice(ratings,choice),c.id+' recommended a failed response');
  return {ratings,choice};
}

function resolveCase(c,key,readers,third){
  const assignment=key.cases[c.id];
  const {states,offset}=assignment;
  assert.ok([0,1].includes(offset)&&Array.isArray(states)&&states.length===2&&states.every(xs=>
    Array.isArray(xs)&&xs.length===3&&xs.every(x=>['ready','failed','missing'].includes(x))),c.id+' invalid assignment');
  const row={id:c.id,role:c.role,test:c.test,open:c.question===null,states};
  if(states.flat().includes('missing'))return {...row,state:'unpaired'};
  const initial=readers.map(r=>decode(r,assignment,c));
  if(initial.includes(null))return {...row,state:'unread'};
  const [a,b]=initial;
  if(same(a,b))return {...row,state:'agreed',initial,final:a};
  const ruling=third&&decode(third,assignment,c);
  if(!ruling)return {...row,state:'disputed',initial};
  // A third reader cannot overwrite an answer on which both judges agree.
  const ratings=a.ratings.map((mark,i)=>same(mark,b.ratings[i])?mark:ruling.ratings[i]);
  const choice=a.choice===b.choice&&usableChoice(ratings,a.choice)?a.choice:ruling.choice;
  if(!usableChoice(ratings,choice))return {...row,state:'disputed',initial};
  return {...row,state:'arbitrated',initial,final:{ratings,choice}};
}

const mean=xs=>xs.reduce((n,x)=>n+x,0)/xs.length;
const idsOf=rows=>rows.map(r=>r.id);
function summary(rows) {
  const n=rows.length,done=rows.filter(r=>r.final);
  if(!n||done.length!==n)return {scheduled:n,complete:done.length,scores:null};
  const scores=versions.map((version,i)=>{
    const avg=fn=>mean(rows.map(r=>fn(r.final.ratings[i])));
    const failures=(field,status)=>idsOf(rows.filter(r=>r.final.ratings[i][field]===status));
    return {version,lessonOutOf10:avg(m=>m.levels.reduce((n,v)=>n+v,0)),
      skillsOutOf2:rubric.main.map((d,k)=>({name:d.name,mean:avg(m=>m.levels[k])})),
      changeOutOf2:avg(m=>m.pivot),
      errors:['main','variant'].map(field=>({field,unsupported:failures(field,'unsupported'),
        unanswered:failures(field,'unanswered'),requestFailed:failures(field,'failed')}))};
  });
  const preference=Object.fromEntries([...versions,'tie','neither'].map(choice=>
    [choice,rows.filter(r=>r.final.choice===choice).length]));
  return {scheduled:n,complete:n,scores,preference};
}

export function score(key,one,two,third) {
  assert.ok(key.edition===edition&&validText(key.run)&&one.run===key.run&&two.run===key.run,'Mixed editions or runs');
  assert.deepEqual(Object.keys(key.cases).sort(),[...ids].sort(),'Incomplete assignment');
  const readers=[one,two].sort((a,b)=>a.reader-b.reader);
  assert.ok(readers[0].reader===1&&readers[1].reader===2,'Need two independent ballots');
  if(third)assert.ok(third.reader===3&&third.run===key.run,'Wrong arbitration ballot');
  const rows=scenes.map(c=>resolveCase(c,key,readers,third));
  const initial=rows.filter(r=>r.initial);
  const byState=x=>idsOf(rows.filter(r=>r.state===x));
  const attempts=kind=>versions.map((_,i)=>rows.flatMap(r=>r.states[i].flatMap((x,k)=>
    x===kind?[r.id+'.'+slots[k]]:[])));
  return {stage:'development',edition,versions,missing:attempts('missing'),requestFailures:attempts('failed'),
    unpaired:byState('unpaired'),unread:byState('unread'),disputed:byState('disputed'),arbitrated:byState('arbitrated'),
    initialAgreement:{paired:initial.length,allMarks:byState('agreed').length,
      preference:initial.filter(r=>r.initial[0].choice===r.initial[1].choice).length},
    overall:summary(rows),byPosition:[1,2,3,4,5].map(role=>({role,...summary(rows.filter(r=>r.role===role))})),
    changeNeeded:summary(rows.filter(r=>r.test==='adapt')),holdSteady:summary(rows.filter(r=>r.test==='hold')),
    noQuestion:summary(rows.filter(r=>r.open)),playerTransfer:null,rows};
}
