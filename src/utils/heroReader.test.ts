import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { heroReader } from '../../lib/agent/study/reader.js';
import { library } from '../../lib/agent/study/library.js';
import { checkPublicFields } from '../../scripts/hero-study-audit.mjs';
import { namesIn } from '../../lib/agent/evidence.js';
import { fits, type Book } from '../study/read';

const notes=JSON.parse(readFileSync(new URL('../../docs/research/hero-notes-7.42a.json',import.meta.url),'utf8'));
const catalog=(hero:string,lang='zh')=>heroReader(hero,lang) as Book;
const heroes=Object.keys(notes.heroes);
afterEach(()=>vi.unstubAllEnvs());

describe('public, read-only hero studies',()=>{
  it('agrees with the trace at both checkpoints and keeps the selected play bound to that match',()=>{
    const book=catalog('tidehunter');
    expect(heroes).toHaveLength(128);
    expect(book.heroes).toHaveLength(heroes.length);
    expect([book.release,book.games,book.records]).toEqual(['7.42a',303,1421]);
    const row=book.rows.find(r=>r.match===9184640052)!;
    expect(row.laning?.lane).toMatchObject({
      gain5:207,gain10:-1148,
      ally:[['ogre_magi',5,11,5,6],['tidehunter',23,48,1,6]],
      enemy:[['slark',26,71,7,7],['venomancer',2,8,1,7]],
    });
    expect(row.study?.stages[1]).toEqual([300,600,6,48,3639,540]);
    expect(row.study?.play).toMatchObject({action:'tidehunter_ravage',ref:'log:cast:782'});
    expect(book.names.tidehunter).toBe('潮汐猎人');
    expect(catalog('tidehunter','en').names.tidehunter).toBe('Tidehunter');
    expect(fits(book,'axe')).toBe(false);
    expect(fits({...book,rows:book.rows.map(()=>row)},book.hero)).toBe(false);
    expect(fits({...book,reads:[1]},book.hero)).toBe(false);
  });

  it.each(Array.from({length:8},(_,i)=>i))('checks every linked edition and public field in batch %i',i=>{
    for(const hero of heroes.slice(16*i,16*(i+1))){
      const book=catalog(hero);
      const raw=library.open(hero,book.snapshot);
      expect(fits(book,hero)).toBe(true);
      expect(book.reads).toHaveLength(3);
      const pictures=book.rows.filter(r=>r.study?.clock);
      const note=notes.heroes[hero];
      expect(book.question).toBe(pictures.length?note.clinic.question:note.question);
      for(const row of pictures){
        expect(note.clinic.cuts).toContainEqual(expect.objectContaining({match:row.match,clock:row.study?.clock}));
      }
      expect(book.rows.filter(r=>r.study).map(r=>r.match).sort()).toEqual([...book.reads].sort());
      expect(book.rows.map(r=>r.match)).toEqual(raw.rows.map((r:{match:number})=>r.match));
      expect(book.heroes.find(r=>r[0]===hero)?.[3]).toBe(book.rows.length);
      expect(gzipSync(JSON.stringify(book),{level:2}).length).toBeLessThan(40*1024);
      // Engine IDs, including item_headdress and item_platemail, are data.
      // Prove the dictionary is generated from engine names, then scan all pairs.
      expect(book.names).toEqual(namesIn(Object.keys(book.names),'zh'));
      checkPublicFields({...book,names:Object.entries(book.names)});
      for(const r of book.rows){
        expect(r.roster).toHaveLength(10);
        expect(r.skills?.length).toBeGreaterThan(0);
        expect(r.gear?.length).toBeGreaterThan(0);
        if(!r.study)continue;
        const scene=r.study.play.scene;
        if(scene)expect(scene.seats[scene.focus]).toBe(hero);
        expect(r.study.zh).toMatchObject({headline:notes.heroes[hero].pages.find((p:{match:number})=>p.match===r.match).headline});
        expect(r.study.stages.at(-1)?.[1]).toBe(r.duration);
      }
    }
  });

  it('keeps incomplete lanes and unassignable unit positions unknown',()=>{
    const rows=['arc_warden','meepo'].flatMap(h=>catalog(h).rows);
    expect(rows.some(r=>r.laning===null)).toBe(true);
    const reads=rows.filter(r=>r.study);
    expect(reads).toHaveLength(6);
    for(const row of reads)expect(row.study?.play).toMatchObject({scene:null,follow:null});
  });

  it('never substitutes editorial text across revisions, matches or unverified citations',()=>{
    const hero='tidehunter';
    const original=notes.heroes[hero];
    const one=original.pages[0].match;
    const mixed={...original,clips:original.clips.map((a:[number,string])=>a[0]===one?[one,'log:cast:9999999']:a)};
    for(const source of [null,{...notes,snapshot:'old'}, {snapshot:notes.snapshot,heroes:{[hero]:mixed}}]){
      const book=heroReader(hero,'zh',library,()=>source) as Book;
      expect(book.rows.find(r=>r.match===one)!.study).toBeNull();
      expect(book.reads).not.toContain(one);
      expect(book.question).toBeNull();
      expect(book.rows).toHaveLength(catalog(hero).rows.length);
    }
  });

  it('rejects unknown names, retired data and disabled lookups even with a warm cache',()=>{
    for (const key of ['current','__proto__','../axe','hero/1','Tidehunter','none','a'.repeat(120)]){
      expect(heroReader(key,'zh')).toBeNull();
    }
    const book=catalog('tidehunter');
    expect(book.reads).toHaveLength(3);
    expect(heroReader('tidehunter','zh',{...library,open:()=>({...book,snapshot:'old'})})).toBeNull();
    vi.stubEnv('DOTA2AI_HERO_STUDY','0');
    expect(heroReader('tidehunter','zh')).toBeNull();
  });
});
