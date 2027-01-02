#!/usr/bin/env node
/** Split only the released, identity-free excerpts, outside the static web
 * root. The web process never opens a full archive or decompresses 191 games.
 * The agent and its tools do not depend on this educational material. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync, gunzipSync } from 'node:zlib';
import { studyLibrary } from '../lib/agent/study/library.js';
import { checkPublicFields } from './hero-study-fields.mjs';
import { checkedClinic, citedEvents } from './hero-study-cues.mjs';

const file=path=>fileURLToPath(new URL('../'+path,import.meta.url));
const digest=s=>createHash('sha256').update(s).digest('hex');
const bookPath=file('lib/data/reference/data/study');
const zip=file('docs/research/hero-frames-7.42a.json.gz');
const notesPath=file('docs/research/hero-notes-7.42a.json');
const output=file('study.local');

function episode(book,page,game) {
  const match=page.match;
  const r=book.rows.find(o=>o.match===match);
  const reading=book.reads.find(o=>o.match===match);
  assert(r&&reading&&game&&game.end===r.duration&&game.keys[r.seat]===book.hero);
  assert.deepEqual(game.keys,r.development.roster.map(p=>p[0]));
  assert.deepEqual(game.teams.map(team=>team===game.teams[r.seat]?'ally':'enemy'),r.development.roster.map(p=>p[1]));
  const row={match,page,seat:r.seat,development:r.development,wards:r.wards,
    held:r.held?.map(([t,key])=>[t,'item_'+key]),
    skills:r.skills.filter(a=>['ability','ultimate','talent'].includes(a[4]))};
  const moments=reading.cases.map(c=>({at:c.before.at,move:c.move}));
  const cues=citedEvents(row,{match,moments},game);
  const seconds=new Set();
  for(const events of Object.values(cues)){
    assert(events.length);
    const s=Math.floor(events[0][0]);
    for(let t=Math.max(0,s-4);t<=Math.min(game.end,s+4);t++){
      assert(game.frames[t]?.length===10,'Missing team frame '+match+' at '+t);
      seconds.add(t);
    }
  }
  const slice=data=>data?Object.fromEntries(Object.entries(data).filter(([s])=>seconds.has(Number(s)))):null;
  const observed=[...seconds];
  const overlaps=([start,end])=>observed.some(t=>start<=t+1&&(end==null||end>t));
  const last=Math.max(...seconds);
  const {keys,teams,end,half}=game;
  // A tower destroyed before the excerpt must still be down on the map.
  // Disjoint windows never grant continuous action or damage coverage.
  return {match,page,duration:r.duration,seat:r.seat,cues,game:{keys,teams,end,half,
    frames:slice(game.frames),fronts:slice(game.fronts),
    actions:game.actions.filter(([t])=>seconds.has(Math.floor(t))),
    towers:game.towers.filter(([t])=>t<=last+1),
    wards:game.wards?.filter(overlaps)??null,
    windows:game.windows.map(w=>w?{
      controls:w.controls?.filter(overlaps)??null,items:w.items?.filter(overlaps)??null,
    }:null),
  }};
}

export function compileStudy(out=output){
  const db=studyLibrary(key=>readFileSync(join(bookPath,key)),()=>true);
  const manifest=db.version();
  const raw=readFileSync(notesPath);
  const notes=JSON.parse(raw);
  const archive=JSON.parse(gunzipSync(readFileSync(zip),{maxOutputLength:128*1024*1024}));
  assert(manifest && notes.snapshot===manifest.snapshot && archive.snapshot===manifest.snapshot);
  assert.deepEqual(archive.offsets,[-4,-3,-2,-1,0,1,2,3,4]);
  checkPublicFields(notes);
  checkPublicFields(archive);
  const index={version:1,snapshot:manifest.snapshot,notes:digest(raw),pages:{}};
  const totals={heroes:0,pages:0,clocks:0,bytes:0,largest:0};
  const write=(name,bytes)=>{
    const target=join(out,name),temp=target+'.'+process.pid+'.tmp';
    writeFileSync(temp,bytes);
    renameSync(temp,target);
  };
  mkdirSync(out,{recursive:true});
  for(const {hero} of Object.values(manifest.index)){
    const book=db.open(hero,manifest.snapshot);
    const note=notes.heroes[hero];
    assert(book&&book.reads.length===3);
    assert.deepEqual(note.pages.map(p=>p.match),book.reads.map(p=>p.match));
    const rows=note.pages.map(p=>episode(book,p,archive.games[p.match]));
    const clinic=checkedClinic(note,rows);
    for(const {match,seat,cues,game} of rows){
      const cut=clinic.cuts.find(c=>c.match===match);
      const body={version:index.version,snapshot:index.snapshot,hero,match,seat,cues,game,cut};
      checkPublicFields(body);
      const bytes=gzipSync(JSON.stringify(body),{level:4});
      const hash=digest(bytes);
      write(hash+'.json.gz',bytes);
      index.pages[hero+'.'+match]={hash,clock:cut.clock};
      totals.pages++;
      totals.clocks+=Object.keys(cues).length;
      totals.bytes+=bytes.length;
      totals.largest=Math.max(totals.largest,bytes.length);
    }
    totals.heroes++;
  }
  assert(totals.pages===archive.readings&&totals.pages===manifest.deep);
  write('index.json',JSON.stringify(index));
  return totals;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  console.log('Public study excerpts',compileStudy());
}
