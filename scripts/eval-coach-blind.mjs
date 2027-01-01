#!/usr/bin/env node
// Local, two-reader comparison. No provider requests, accounts or telemetry.
// Only allowlisted player-visible strings pass through to the reading sheets.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { randomInt, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';

const json=p=>JSON.parse(readFileSync(p,'utf8'));
const deck=json(new URL('../evals/coach/cases.json',import.meta.url));
const ids=deck.map(c=>c.id);
const check=(condition,message)=>{if(!condition) throw new Error(message);};
const text=s=>typeof s==='string' && s.trim().length>0;
const criteria={
  decision:['指出当时还来得及改的决定','讲清两种打法各要付出什么','说清什么情况会改判'],
  fact:['答得直接，事情和先后都说对了'],
  limit:['说清录像或战报能确认的事','说清缺什么，没把猜测当事实'],
};
const kind=id=>['D11','D12','D16'].includes(id)?'fact':
  ['D07','D09','D13','D14','D15','D17','D20','D26'].includes(id)?'limit':'decision';
const labels=['A','B'];
const versions=['before','after'];
const mean=values=>values.length?values.reduce((sum,n)=>sum+n,0)/values.length:null;
const synthetic=c=>c.source==='player-pool'||c.source==='pve-synthetic';
const group=c=>synthetic(c)?'fixture:'+c.id:String(c.match);

function candidate(value,c) {
  if (value==null) return null; // Unrun, distinct from attempted and failed.
  if (value==='failed') return 'failed';
  check(Array.isArray(value) && value.length===Math.max(1,c.turns.length) && value.every(text),
    c.id+' needs one non-empty answer per turn');
  return value;
}

export function prepare(before,after,flip=()=>randomInt(2)) {
  for (const source of [before,after]) {
    check(source && typeof source==='object' && !Array.isArray(source) && Object.keys(source).every(k=>ids.includes(k)),
      'Unexpected answer ID or envelope');
  }
  const run=randomUUID();
  /** @type {{run:string,cases:Record<string,{offset:number,status:string[]}>}} */
  const key={run,cases:{}};
  /** @type {{run:string,reader:number,cases:{id:string,answers:(string[]|'failed')[]|null}[]}[]} */
  const sheets=[1,2].map(reader=>({run,reader,cases:[]}));
  for (const c of deck) {
    const pair=[candidate(before[c.id],c),candidate(after[c.id],c)];
    const offset=flip();
    const status=pair.map(v=>v==null?'missing':v==='failed'?'failed':'ready');
    const paired=!status.includes('missing');
    key.cases[c.id]={offset,status};
    for (const [i,sheet] of sheets.entries()) {
      const first=offset^i;
      sheet.cases.push({...c, criteria:criteria[kind(c.id)], answers:paired?[pair[first],pair[1-first]]:null});
    }
  }
  return {key,sheets};
}

function markFor(mark,c,failed) {
  if(failed) return {status:'request_failed',score:0};
  if(!mark) return null;
  check(['ok','unsupported','unanswered'].includes(mark.status),c.id+' missing verdict');
  check(text(mark.evidence),c.id+' needs a timestamp or a source gap');
  if(mark.status!=='ok') return {status:mark.status,score:0};
  const n=criteria[kind(c.id)].length;
  check(Array.isArray(mark.checks)&&mark.checks.length===n&&mark.checks.every(b=>typeof b==='boolean'),c.id+' incomplete marks');
  return {status:'ok',score:mean(mark.checks.map(Number)),checks:mark.checks};
}

export function score(key,one,two) {
  check(text(key.run)&&one.run===key.run && two.run===key.run,'Mixed assessment runs');
  const readers=[one,two].sort((a,b)=>a.reader-b.reader);
  check(readers[0].reader===1&&readers[1].reader===2,'Two distinct reading sheets required');
  const rows=[];
  for (const c of deck) {
    const {offset,status}=key.cases[c.id];
    /** @type {{id:string, group:string, kind:string, source:string, hero:string, status:string[], state?:string, marks?:ReturnType<typeof markFor>[][], scores?:number[]}} */
    const row={id:c.id,group:group(c),kind:kind(c.id),source:c.source,hero:c.hero,status};
    rows.push(row);
    if(status.includes('missing')){row.state='unpaired';continue;}
    const marks=versions.map((_,v)=>readers.map((r,i)=>
      markFor(r.marks?.[c.id]?.[labels[offset^i^v]],c,status[v]==='failed')));
    if(marks.some(pair=>pair.includes(null))){row.state='unread';continue;}
    row.marks=marks;
    // Compare signals, not just totals. Preserve each original ballot on disk.
    if(marks.some(([a,b])=>JSON.stringify(a)!==JSON.stringify(b))){row.state='disputed';continue;}
    row.state='agreed';
    row.scores=marks.map(pair=>pair[0].score);
  }
  const groups=[...new Set(rows.map(r=>r.group))].map(id=>{
    const cases=rows.filter(row=>row.group===id&&row.state!=='unpaired');
    const complete=cases.length>0&&cases.every(row=>row.state==='agreed');
    return {id,paired:cases.length,synthetic:id.startsWith('fixture:'),
      scores:complete?versions.map((_,i)=>mean(cases.map(r=>r.scores[i]))):null};
  });
  const real=groups.filter(g=>!g.synthetic && g.paired);
  const comparable=real.length>0&&real.every(g=>g.scores);
  return {
    stage:'development', versions, realMatches:real.length,
    meanByMatch:comparable?versions.map((_,i)=>mean(real.map(g=>g.scores[i]))):null,
    failedRequests:versions.map((_,i)=>rows.filter(r=>r.status[i]==='failed').map(r=>r.id)),
    unpaired:rows.filter(r=>r.state==='unpaired').map(r=>r.id),
    pending:rows.filter(r=>r.state==='unread'||r.state==='disputed').map(r=>r.id),
    groups,rows,
  };
}

export function renderSheet(sheet, viewer) {
  const template=readFileSync(new URL('../evals/coach/reader.html',import.meta.url),'utf8');
  const inline=value=>JSON.stringify(value).replaceAll('<','\\u003c');
  return template.replace('/*FILM_CSS*/',()=>viewer?.css??'')
    .replace('/*FILM_SOURCE*/',()=>viewer?.js??'')
    .replace('/*MATERIAL*/null',()=>inline(viewer?.material??null))
    .replace('/*PACKET*/null',()=>inline(sheet));
}

async function main([mode,...paths]) {
  if(mode==='score'&&paths.length===3){
    const [key,one,two]=paths.map(json);
    console.log(JSON.stringify(score(key,one,two),null,2));return;
  }
  const practice=mode==='read'&&paths.length===1;
  check(practice||(mode==='prepare'&&paths.length===3),'Use read NEW_DIR | prepare BEFORE.json AFTER.json NEW_DIR | score KEY.json ONE.json TWO.json');
  const directory=paths.at(-1);
  const {key,sheets}=practice?prepare({},{}):prepare(json(paths[0]),json(paths[1]));
  const {bundleMaterial}=await import('./eval-coach-material.mjs');
  const viewer=await bundleMaterial();
  mkdirSync(directory,{mode:0o700});
  const save=(name,data)=>writeFileSync(join(directory,name),data,{flag:'wx',mode:0o600});
  if(practice) {save('read.html',renderSheet(sheets[0],viewer));return;}
  save('private.json',JSON.stringify(key));
  for (const sheet of sheets) save('reader-'+sheet.reader+'.html',renderSheet(sheet,viewer));
  console.log('Keep private.json separate. Give each reader only their own HTML file.');
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
