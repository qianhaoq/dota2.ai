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
const itemClips=file('docs/research/hero-defenses-7.42a.json.gz');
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
  return {match,page,duration:r.duration,seat:r.seat,cues,game:cropStudy(game,match,cues)};
}

export function cropStudy(game,match,cues,after=4){
  const seconds=new Set();
  for(const events of Object.values(cues)){
    assert(events.length);
    const s=Math.floor(events[0][0]);
    for(let t=Math.max(0,s-4);t<=Math.min(game.end,s+after);t++){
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
  return {keys,teams,end,half,
    frames:slice(game.frames),fronts:slice(game.fronts),
    actions:game.actions.filter(([t])=>seconds.has(Math.floor(t))),
    towers:game.towers.filter(([t])=>t<=last+1),
    wards:game.wards?.filter(overlaps)??null,
    windows:game.windows.map(w=>w?{
      controls:w.controls?.filter(overlaps)??null,items:w.items?.filter(overlaps)??null,
    }:null),
  };
}

// This separate shelf is for browsing public match footage. A direct cast
// needs its exact enemy target. Ghost Scepter only establishes a self-use,
// with independently observed incoming damage in two completed seconds.
export function checkedDefense(page,book){
  const {hero,match,item,enemy,uses,game,seat}=page;
  const r=book?.rows.find(x=>x.match===match);
  const foe=game.keys.indexOf(enemy), self=item==='item_ghost';
  assert(r&&r.hero===hero&&r.seat===seat&&r.duration===game.end&&uses.length);
  assert(game.keys.length===10&&game.keys[seat]===hero&&game.windows[seat]&&game.windows[foe]);
  assert.deepEqual(game.keys,r.development.roster.map(x=>x[0]));
  assert.deepEqual(game.teams.map(t=>t===game.teams[seat]?'ally':'enemy'),r.development.roster.map(x=>x[1]));
  assert(game.teams[foe]!==game.teams[seat]);
  assert(self||item==='item_heavens_halberd'||item==='item_cyclone');
  const cues={},times=[];
  for(const {at,ref,hits} of uses){
    const s=Math.floor(at);
    assert(Number.isFinite(at)&&at>=0&&at<=game.end&&Number.isSafeInteger(ref)&&ref>=0);
    assert(!times.length||times.at(-1).at<at);
    const found=game.actions.filter(a=>a[1]==='item_use'&&a[5]===ref);
    assert(found.length===1&&found[0][0]===at&&found[0][2]===seat&&found[0][3]===item);
    const target=found[0][4];
    assert(self?(target===null||target===seat):target===foe);
    assert(r.held?.some(([t,k])=>t<=at&&'item_'+k===item));
    assert(game.windows[seat].items?.some(([a,z,k])=>a<=at&&at<z&&k===item));
    const clock=Math.floor(s/60)+':'+String(s%60).padStart(2,'0')+'.'+Math.round(10*(at-s));
    assert(!Object.hasOwn(cues,clock)&&Math.round(at*10)/10===at);
    cues[clock]=[[at,'use',item,target==null?null:game.keys[target]]];
    const use={clock,at,ref:'log:item_use:'+ref};
    if(self){
      assert(hits?.length&&new Set(hits.map(d=>d[5])).size===hits.length);
      assert(hits.every(([t,from,to,,n,i])=>Number.isInteger(t)&&t>=s-2&&t<s&&from===foe&&to===seat&&
        Number.isFinite(n)&&n>0&&Number.isSafeInteger(i)&&i>=0));
      use.incoming=hits.reduce((sum,h)=>sum+h[4],0);
    }else assert(hits===undefined);
    times.push(use);
  }
  // Reject whole-game exports and coverage holes alike.
  assert.deepEqual(cropStudy(game,match,cues,8),game);
  const lesson={item:item.slice(5),enemy,times};
  return {version:1,snapshot:book.snapshot,hero,match,seat,lesson,cues,game};
}

// A written question and its reveal may only accompany the exact cast and
// corroborating actions they describe. Tied log times convey no ordering.
export function attachDefenseNote(body,note){
  const {hero,match,lesson,game}=body;
  assert.equal(note.hero,hero);
  assert.equal(note.match,match);
  assert.equal(note.enemy,lesson.enemy);
  assert.equal(note.item,'item_'+lesson.item);
  const first=note.rows[0];
  const use=lesson.times.find(e=>e.ref==='log:'+first[0]&&e.at===first[1]);
  assert(use&&!use.notes);
  const second=Math.floor(use.at);
  use.notes={};
  for(const lang of ['en','zh','ru','es']){
    assert(note[lang].length===2&&note[lang].every(s=>typeof s==='string'&&s.trim()));
    use.notes[lang]=note[lang];
  }
  use.refs=note.rows.map(([id,at,actor,key,target])=>{
    const rows=game.actions.filter(a=>a[1]+':'+a[5]===id);
    assert(rows.length===1&&at>=second-4&&at<=second+8);
    const [t,,a,k,z]=rows[0];
    assert.deepEqual([t,game.keys[a],k,game.keys[z]??null],[at,actor,key,target]);
    return 'log:'+id;
  });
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
  const itemData=JSON.parse(gunzipSync(readFileSync(itemClips),{maxOutputLength:64*1024*1024}));
  assert.equal(itemData.snapshot,index.snapshot);
  checkPublicFields(itemData);
  const annotations=JSON.parse(readFileSync(file('docs/research/defense-notes-7.42a.json')));
  assert.equal(annotations.snapshot,index.snapshot);
  checkPublicFields(annotations);
  let lessons=0;
  index.defenses=[];
  const found=new Set();
  for(const page of itemData.pages){
    const book=db.open(page.hero,index.snapshot);
    const body=checkedDefense(page,book);
    const {hero,match,lesson:{item,enemy,times}}=body;
    const row=book.rows.find(r=>r.match===match);
    const pair=[hero,match,item,enemy].join('.');
    assert(!found.has(pair));
    found.add(pair);
    for(const note of annotations.notes){
      if(note.hero===hero&&note.match===match&&note.item===page.item&&note.enemy===enemy){
        attachDefenseNote(body,note);
        lessons++;
      }
    }
    const bytes=gzipSync(JSON.stringify(body),{level:4});
    const hash=digest(bytes);
    write(hash+'.json.gz',bytes);
    index.defenses.push({hero,match,item,enemy,tier:row.tier,role:row.role,hash,
      clocks:times.map(u=>u.clock)});
  }
  assert.equal(lessons,annotations.notes.length);
  totals.defenses=found.size;
  totals.coachedUses=lessons;
  write('index.json',JSON.stringify(index));
  return totals;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  console.log('Public study excerpts',compileStudy());
}
