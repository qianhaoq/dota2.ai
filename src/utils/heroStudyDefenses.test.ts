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
    // Process a hero-grouped copy so the 24-entry shard cache opens each of the
    // 75 heroes once instead of evicting and re-decompressing 139 times.
    const pagesByHero=[...archive.pages].sort((a:any,b:any)=>a.hero.localeCompare(b.hero));
    for(const p of pagesByHero){
      const book=library.open(p.hero,archive.snapshot)!;
      const d={...checkedDefense(p,book),names:{}} as DefenseExcerpt;
      const b=studyBoard(d.game,d.match,d.seat,d.names);
      expect(book.reads).toHaveLength(3);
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
  it('populates sparse studyBoard samples and fronts identically to dense indexing across edge cases',()=>{
    const radiant=archive.pages.find((p:any)=>p.game.teams[p.seat]===2&&p.game.fronts);
    const dire=archive.pages.find((p:any)=>p.game.teams[p.seat]===3&&p.game.fronts);
    expect(radiant&&dire).toBeTruthy();
    for(const p of [radiant,dire]){
      const g=p.game, len=1+Math.floor(g.end);
      const board=studyBoard(g,p.match,p.seat,{});
      const denseFronts=Array.from({length:len},(_,s)=>{
        const pair=g.fronts?.[s];
        return pair&&g.teams[p.seat]===3?pair.map((_:unknown,i:number)=>pair[i^1]):pair??null;
      });
      expect(board.fronts).toEqual(denseFronts);
      for(let i=0;i<g.keys.length;i++){
        const denseSamples=Array.from({length:len},(_,s)=>{
          const v=g.frames[s]?.[i];
          if(!v||v[0]==='dead')return null;
          return [v[0],v[1],1,v[2],v[3],v[4],v[5]];
        });
        expect(board.heroes[i].samples).toEqual(denseSamples);
      }
    }
    const synthetic:any={
      half:8000,end:3.7,teams:[2,3],keys:['axe','ursa'],
      frames:{
        0:[[10,20,100,100,50,50],['dead']],
        2:[null,[30,40,80,100,20,40]],
        '':[[99,99,1,1,1,1],['dead']],
        '01':[[88,88,1,1,1,1],['dead']],
        '-1':[[77,77,1,1,1,1],['dead']],
        '1.5':[[66,66,1,1,1,1],['dead']],
        4:[[55,55,1,1,1,1],['dead']],
      },
      fronts:{
        1:[[1,2,3],[4,5,6]],
        '':[[9,9,9],[8,8,8]],
        '01':[[7,7,7],[6,6,6]],
        4:[[5,5,5],[4,4,4]],
      },
      windows:[null,null],actions:[],towers:[],wards:null,
    };
    const radBoard=studyBoard(synthetic,1,0,{});
    expect(radBoard.heroes[0].samples).toEqual([[10,20,1,100,100,50,50],null,null,null]);
    expect(radBoard.heroes[1].samples).toEqual([null,null,[30,40,1,80,100,20,40],null]);
    expect(radBoard.fronts).toEqual([null,[[1,2,3],[4,5,6]],null,null]);
    const direBoard=studyBoard(synthetic,1,1,{});
    expect(direBoard.fronts).toEqual([null,[[4,5,6],[1,2,3]],null,null]);
  });
});
