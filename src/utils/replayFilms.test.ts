import {createHash} from 'node:crypto';
import {readFileSync, readdirSync} from 'node:fs';
import {mkdtemp, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {gunzipSync} from 'node:zlib';
import {describe,expect,it} from 'vitest';
import type {Playback} from '../studio/playback';
import {linkHeroNames} from '../../packages/review-engine/src/trace/index.js';
import {playbackOf} from '../../lib/agent/playback.js';
import {createReplayFilms,filmIndex,projectRoles} from '../../lib/replayFilms.js';
import {planFilms} from '../../scripts/prepare-replay-films.mjs';

const root=fileURLToPath(new URL('../../lessons/',import.meta.url));
const id='9100904020';
const sha=(text:string)=>createHash('sha256').update(text).digest('hex');
const view={hero:'beastmaster',sha256:sha('silent')};
const scene={from:1830,to:1840,at:1832.9,views:[view]};
const entry={schema:'dota-film/v1',match_id:id,approved_for_public_review:true,identities_redacted:true,scenes:[scene]};

describe('approved replay edits',()=>{
  it('anchors each role to this game and its side, including when the reader changes team',async()=>{
    const trace=linkHeroNames(JSON.parse(gunzipSync(readFileSync(new URL(
      '../../packages/review-engine/test/fixtures/trace-9100904020.json.gz',import.meta.url))).toString()));
    const data=JSON.parse(readFileSync(join(root,id+'.roles.json'),'utf8'));
    const service=createReplayFilms(root)!;
    for (const lang of ['en','zh','ru','es']) {
      for (const me of ['beastmaster','phantom_assassin']) {
        const b=playbackOf(trace,me,lang) as Playback;
        const roles=await service.rolesForBoard(b,lang);
        expect(roles?.map(r=>r.hero).sort()).toEqual(b.heroes.map(h=>h.hero).sort());
        for (const role of roles!) {
          const seat=data.seats.find((x:{hero:string})=>x.hero===role.hero);
          expect(role.job).toBe(seat.plan[lang]);
          for(const p of role.plays){
            const src=seat.plays.find((x:{ref:string})=>x.ref===p.ref);
            expect(p).toEqual({at:src.at,ref:src.ref,title:src.title[lang],text:src.text[lang]});
          }
        }
        // These three recipients were not recorded by this older parser.
        const refs=roles!.flatMap(r=>r.plays.map(p=>p.ref));
        expect(refs).toHaveLength(27);
        for(const key of [393,645,816]) expect(refs).not.toContain('log:item_use:'+key);
        expect(roles!.find(r=>r.hero==='beastmaster')!.plays.map(p=>p.at)).toEqual([47.5,1505.9,1825.6]);
      }
    }
    const b=playbackOf(trace,'beastmaster','zh') as Playback;
    for (const change of [{match_id:'9100904021'},{schema:'other'},{teams:[]},{seats:[]}]){
      expect(projectRoles({...data,...change},b,'zh')).toBeUndefined();
    }
    const flipped=b.heroes.map(h=>h.hero==='sven'?{...h,side:'enemy'}:h);
    expect(projectRoles(data,{...b,heroes:flipped},'zh')).toBeUndefined();
    expect(projectRoles(data,{...b,events:[]},'zh')).toBeUndefined();
    // The indexed event must also match on the clock, target and action.
    for(const change of [{actor:4},{target:1},{t:1825.7},{key:'sven_storm_bolt'},{kind:'item'}]){
      const events=b.events.map(e=>e.ref==='log:cast:1242'?{...e,...change}:e);
      const rows=projectRoles(data,{...b,events},'zh')!.flatMap(r=>r.plays);
      expect(rows.map(p=>p.at)).not.toContain(1825.6);
      expect(rows.map(p=>p.at)).toContain(1505.9);
    }
  });
  it('projects only known heroes, intervals and digests from an approved release',()=>{
    expect(filmIndex({...entry,scenes:[{...scene,privateFile:'x',views:[{...view,source:'private'}]}]},id)).toEqual([scene]);
    for(const change of [{approved_for_public_review:false},{identities_redacted:false},{match_id:1},{schema:'anything'}, {scenes:[]}])
      expect(filmIndex({...entry,...change},id)).toBeNull();
    for(const change of [{from:-1},{to:scene.at},{at:NaN},{from:1841},{to:2200},{views:[]},{views:[view,view]},
      {views:[{...view,hero:'bogus'}]},{views:[{...view,sha256:'../secret'}]}])
      expect(filmIndex({...entry,scenes:[{...scene,...change}]},id)).toBeNull();
    expect(filmIndex({...entry,scenes:[scene,{...scene,views:[{hero:'axe',sha256:sha('a')}]}]},id)).toBeNull();
    expect(createReplayFilms('relative')).toBeNull();
  });
  it('will not serve an unlisted movie, wrong game, changed contents, or a symlink',async()=>{
    const root=await mkdtemp(join(tmpdir(),'dota-edits-'));
    const service=createReplayFilms(root)!;
    try {
      const json=join(root,id+'.json'),file=join(root,view.sha256+'.mp4');
      await writeFile(file,'silent');
      expect(await service.read(id,view.sha256)).toBeNull();
      await writeFile(json,JSON.stringify(entry));
      expect(await service.read(id,view.sha256)).toEqual(Buffer.from('silent'));
      expect(await service.read(id,sha('unknown'))).toBeNull();
      expect(await service.read('1',view.sha256)).toBeNull();
      expect(await service.read('../'+id,view.sha256)).toBeNull();
      expect(await service.read(id,'../x')).toBeNull();
      await writeFile(file,'changed');
      expect(await service.read(id,view.sha256)).toBeNull();
      await rm(file); await writeFile(join(root,'private'),'silent');
      await symlink(join(root,'private'),file);
      expect(await service.read(id,view.sha256)).toBeNull();
      expect(await service.forBoard({match_id:id,heroes:[],from:0,to:2000},'zh')).toEqual([]);
    } finally { await rm(root,{recursive:true,force:true}); }
  });
  it('shares one game clock across cameras and never merges across an unrecorded second',()=>{
    const src=(hero:string,from:number,to:number)=>({hero,windows:[{from,to,offset:0}]});
    const inputs=[src('axe',0,10),src('sven',3,14),src('phantom_assassin',5,17)];
    const shot=planFilms(inputs,[{at:7,first:6,last:11,pair:['phantom_assassin','sven']},{at:8},{at:42}]);
    expect(shot).toHaveLength(1);
    expect(shot[0]).toMatchObject({from:5,to:14,at:7,cameras:[{source:inputs[2]},{source:inputs[1]}]});
    expect(planFilms([inputs[0],src('axe',11,22)],[{at:8,first:7,last:11}])).toEqual([]);
    expect(planFilms(inputs,[{at:12,first:12,last:17}])).toEqual([]);
    expect(planFilms(inputs,[{at:14}])[0].cameras).toHaveLength(1);
    const coverage=[src('axe',0,60),src('sven',3,44)];
    const long = planFilms(coverage,[{at:23,first:10,last:40}]);
    expect(long[0]).toMatchObject({from:9,to:41,at:23});
    expect(long[0].cameras).toHaveLength(2);
    expect(planFilms(coverage,[{at:23,first:10,last:42}])).toEqual([]);
  });
  it('checks each published digest, all four languages and every caption against the linked replay',async()=>{
    const trace=linkHeroNames(JSON.parse(gunzipSync(readFileSync(new URL(
      '../../packages/review-engine/test/fixtures/trace-9100904020.json.gz',import.meta.url))).toString()));
    const service=createReplayFilms(root)!;
    const files=new Set<string>();
    for (const lang of ['zh','en','ru','es']) {
      const b=playbackOf(trace,'beastmaster',lang);
      const scenes=await service.forBoard(b,lang);
      expect(scenes.map(s=>s.at)).toEqual([1505.9,1647.4,1832.9,2007.4,2353.8,2515]);
      expect(scenes.filter(s=>s.lesson?.opening).map(s=>s.at)).toEqual([1832.9]);
      for (const [key,at] of Object.entries({sven:1647.4,skywrath_mage:2007.4,phantom_assassin:1832.9,axe:null})) {
        const views=await service.forBoard(playbackOf(trace,key,lang),lang);
        expect(views.filter(s=>s.lesson?.opening).map(s=>s.at)).toEqual(at==null?[]:[at]);
      }
      for(const s of scenes) {
        expect(s.lesson?.title).toBeTruthy();
        for(const v of s.views) {
          expect(s.lesson?.byHero[v.hero]).toBeTruthy();
          if(lang!=='zh') continue;
          const bytes=await service.read(id,v.sha256);
          expect(bytes?.subarray(4,8).toString()).toBe('ftyp');
          expect(bytes?.includes(Buffer.from('soun'))).toBe(false);
          files.add(v.sha256+'.mp4');
        }
      }
      const blank=await service.forBoard({...b,events:[]},lang);
      expect(blank.every(s=>!s.lesson)).toBe(true);
    }
    expect(files.size).toBe(11);
    expect(readdirSync(root).filter(f=>f.endsWith('.mp4')).sort()).toEqual([...files].sort());
  });
});
