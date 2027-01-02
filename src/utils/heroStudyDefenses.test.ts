import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {describe,expect,it} from 'vitest';
import {library} from '../../lib/agent/study/library.js';
import {checkPublicFields} from '../../scripts/hero-study-fields.mjs';
import {defensePages} from '../../scripts/hero-study-defenses.mjs';
import {checkedDefense,attachDefenseNote} from '../../scripts/hero-study-web.mjs';
import {matchesDefense,cueWindow,cueEvent,type DefenseExcerpt} from '../study/cues';
import {studyBoard} from '../studio/studyStage';

const archive=JSON.parse(gunzipSync(readFileSync(new URL('../../docs/research/hero-defenses-7.42a.json.gz',import.meta.url))).toString());
const notes=JSON.parse(readFileSync(new URL('../../docs/research/defense-notes-7.42a.json',import.meta.url),'utf8'));
const sample=(hero:string)=>structuredClone(archive.pages.find((p:any)=>p.hero===hero&&p.enemy==='ursa'));
const player=(p:any)=>library.open(p.hero).rows.find((r:any)=>r.match===p.match);
const compile=(p:any)=>checkedDefense(p,library.open(p.hero));
const reader=(p:any)=>{
  const clip=compile(p);
  return {...clip,names:{}} as DefenseExcerpt;
};

describe('separate training footage for counter items',()=>{
  it('binds all uses to a verified enemy and inventory, preserving simultaneous records and the three deep reads',()=>{
    expect(archive.snapshot).toBe(library.version().snapshot);
    expect(notes.snapshot).toBe(archive.snapshot);
    checkPublicFields(archive);
    checkPublicFields(notes);
    const unique=new Set(),actors=new Set(),enemies=new Set();
    let links=0,attached=0;
    for(const p of archive.pages){
      const d=reader(p);
      const b=studyBoard(d.game,d.match,d.seat,d.names);
      expect(library.open(d.hero).reads).toHaveLength(3);
      const meta={item:d.lesson.item,enemy:d.lesson.enemy,clocks:Object.keys(d.cues)};
      expect(matchesDefense(d,d.hero,d.snapshot,d.match,meta)).toBe(true);
      actors.add(d.hero);enemies.add(meta.enemy);
      for(const t of d.lesson.times){
        const window=cueWindow(d,t.clock)!;
        expect(window.at).toBe(t.at);
        expect(cueEvent(b,window.entries[0])?.ref).toBe(t.ref);
        unique.add(d.match+'/'+t.ref);
        links++;
      }
      for(const n of notes.notes)if(n.match===p.match&&n.item===p.item&&n.hero===p.hero&&n.enemy===p.enemy){
        attachDefenseNote(d,n);
        attached++;
      }
    }
    expect([archive.pages.length,actors.size,enemies.size,links,unique.size,attached]).toEqual([446,75,117,695,581,9]);
    expect(attached).toBe(notes.notes.length);
  });
  it('requires real opposing targets, distinct bodies, observed possession and the exact action',()=>{
    const p=sample('tidehunter'), r=player(p),g=p.game;
    const uses=(game=g,row=r)=>defensePages(game,row).find((x:any)=>x.enemy==='ursa')?.uses;
    expect(uses().map((u:any)=>u.at)).toEqual([1931.4,2098.8,2256,2385.1,2405.1]);
    expect(uses({...g,actions:[]})).toBeUndefined();
    expect(uses(g,{...r,held:null})).toBeUndefined();
    for(const i of [p.seat,g.keys.indexOf('ursa')]){
      const missing=structuredClone(g);missing.windows[i]=null;
      expect(uses(missing)).toBeUndefined();
    }
    for(const invalid of [null,p.seat,g.keys.indexOf('sven')]){
      const wrong=structuredClone(g);
      for(const a of wrong.actions)if(a[3]===p.item)a[4]=invalid;
      expect(uses(wrong)).toBeUndefined();
      expect(()=>compile({...p,game:wrong})).toThrow();
    }
    p.game.windows[p.seat].items=null;
    expect(uses()).toBeUndefined();
    expect(()=>compile(p)).toThrow();
  });
  it('never assigns a Ghost target or counts the current damage bucket',()=>{
    const p=sample('abyssal_underlord'),r=player(p),g=p.game;
    const [u]=p.uses;
    const find=(damage:any)=>defensePages({...g,damage},r).find((x:any)=>x.enemy==='ursa');
    expect(find(u.hits)?.uses[0].at).toBe(1179.1);
    expect(find(null)).toBeUndefined();
    const [hit]=u.hits;
    for(const v of [1176,1179,1180])expect(find([[v,...hit.slice(1)]])).toBeUndefined();
    const clip=reader(p);
    expect(clip.lesson.times[0].incoming).toBe(853);
    expect(clip.cues['19:39.1']).toEqual([[1179.1,'use','item_ghost',null]]);
    expect(cueWindow(clip,'19:39.1')).toMatchObject({start:1175.1,at:1179.1,end:1187});
    u.hits=null;
    expect(()=>compile(p)).toThrow();
  });
  it('rejects stale editions, shifted clocks, missing source moments and an annotation on the wrong event',()=>{
    const p=sample('jakiro'),r=reader(p);
    const meta={item:r.lesson.item,enemy:'ursa',clocks:['19:09.6']};
    const fits=(v:DefenseExcerpt)=>matchesDefense(v,p.hero,archive.snapshot,p.match,meta);
    expect(fits(r)).toBe(true);
    expect(fits({...r,snapshot:'stale'})).toBe(false);
    expect(fits({...r,match:r.match+1})).toBe(false);
    expect(fits({...r,lesson:{...r.lesson,enemy:'sven'}})).toBe(false);
    const note=structuredClone(notes.notes.find((n:any)=>n.match===r.match));
    note.rows[1][1]+=0.1;
    expect(()=>attachDefenseNote(reader(p),note)).toThrow();
    const {at}=r.lesson.times[0];
    delete r.game.frames[Math.floor(at)+8];
    expect(cueWindow(r,'19:09.6')).toBeNull();
    expect(()=>compile({...p,game:r.game})).toThrow();
    r.lesson.times[0].at+=0.1;
    expect(fits(r)).toBe(false);
  });
});
