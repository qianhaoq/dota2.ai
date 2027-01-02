import {readFileSync} from 'node:fs';
import {beforeAll,describe,expect,it} from 'vitest';
import {gzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {verifyReel,verifyReport} from '../../scripts/hero-study-archive.mjs';
import {checkedClinic,citedEvents,clocks} from '../../scripts/hero-study-cues.mjs';
import {damageRows} from '../../lib/agent/study/progression.js';
import {studyBoard,studyGroups} from '../studio/studyStage';
import {freezePoint,removals} from '../../scripts/hero-study-frames.mjs';
import {atlas,documentOf,openAtlas,opposingLaners} from '../../scripts/hero-study-atlas.mjs';
import {checkPublicFields,publicationRoot} from '../../scripts/hero-study-audit.mjs';
import {STATIC_HEROES} from '../../packages/review-engine/src/staticHeroes.js';
import {partition} from '../../scripts/hero-study-read.mjs';

const notes=JSON.parse(readFileSync(new URL('../../docs/research/hero-notes-7.42a.json',import.meta.url),'utf8'));

describe('offline, version-bound study guide',()=>{
  let source:ReturnType<typeof openAtlas>;
  beforeAll(()=>{source=openAtlas(publicationRoot,notes);},5000);
  it('gives each hero three different full reads, each with an actual question and jump target',()=>{
    const data=source.build(false);
    const heroes=Object.values(data.heroes) as any[];
    expect(data.release).toBe('7.42a');
    expect(data.snapshot).toBe(notes.snapshot);
    expect(heroes.map(h=>h.id).sort((a,b)=>a-b)).toEqual(Object.keys(STATIC_HEROES).map(Number).sort((a,b)=>a-b));
    expect(new Set(heroes.map(h=>h.question)).size).toBe(heroes.length);
    expect(new Set(heroes.map(h=>h.clinic.question)).size).toBe(heroes.length);
    expect(heroes.flatMap(h=>h.reads)).toHaveLength(3*heroes.length);
    const games=new Set<number>();
    expect(data.records).toBe(1421);
    expect(data.deep).toBe(384);
    expect(Object.keys(data.scenes.games)).toHaveLength(191);
    let cueCount=0;
    for (const h of heroes) {
      expect(h.rows).toHaveLength(h.stats.n);
      expect(h.stats.n).toBeGreaterThanOrEqual(10);
      expect(h.stats.n).toBeLessThanOrEqual(20);
      expect(h.rows.filter((r:any)=>r.tier!=='pro').length).toBeGreaterThanOrEqual(10);
      expect(h.rows.filter((r:any)=>r.tier==='leaderboard').length).toBeGreaterThanOrEqual(3);
      expect(new Set(h.rows.map((r:any)=>r.match)).size).toBe(h.stats.n);
      expect(h.reads).toHaveLength(3);
      expect(new Set(h.reads.map((r:any)=>r.match)).size).toBe(3);
      expect(h.clinic.cuts).toHaveLength(3);
      expect(h.clinic.cuts.map((c:any)=>c.match).sort()).toEqual(h.reads.map((r:any)=>r.match).sort());
      for (const {match,clock,chapter,at} of h.clinic.cuts) {
        const row=h.rows.find((r:any)=>r.match===match);
        expect(['lane','mid']).toContain(chapter);
        expect(row.page[chapter]).toContain(clock);
        expect(row.cues[clock].some((c:any)=>c[0]===at)).toBe(true);
        expect(data.scenes.games[match].frames[Math.floor(at)-3]).toHaveLength(10);
      }
      for(const r of h.rows) {
        games.add(r.match);
        expect(partition(r.match)).toBe('reference');
      }
      for(const r of h.reads) {
        const seat=h.rows.find((row:any)=>r.match===row.match);
        expect(seat.tier).not.toBe('pro');
        const game=data.scenes.games[r.match];
        expect(seat.page.match).toBe(r.match);
        const times=['headline','lane','mid','test'].flatMap(k=>clocks(seat.page[k]).map(([clock]:any)=>clock));
        expect(Object.keys(seat.cues).sort()).toEqual([...new Set(times)].sort());
        expect(Object.values(seat.cues).every((e:any)=>e.length&&game.frames[Math.floor(e[0][0])]?.length===10)).toBe(true);
        cueCount+=Object.keys(seat.cues).length;
        expect(r.stages.at(-1).to).toBe(seat.duration);
        const moment=r.moments.find((m:any)=>m.ref===r.focus);
        expect(moment).toBeDefined();
        expect(moment.at).toBeGreaterThanOrEqual(0);
        expect(moment.at).toBeLessThanOrEqual(seat.duration);
        expect(r.stages.some((stage:any)=>stage.from<=moment.at && stage.to>=moment.at)).toBe(true);
        if(['meepo','arc_warden'].includes(h.hero)){
          expect(moment).toMatchObject({hp:null,sampled:null,ally:null,enemy:null});
          expect(moment.netAt).toBeLessThan(moment.at);
        }
      }
    }
    expect(cueCount).toBe(5137);
    expect(heroes.flatMap(h=>h.rows).filter(r=>r.minutes)).toHaveLength(1363);
    const warlock=(data.heroes as any).warlock.rows.find((r:any)=>r.match===9184615849);
    expect(warlock.laners).toEqual(['axe','dazzle']);
    const sk=(data.heroes as any).sand_king;
    const groupList=heroes.map(h=>studyGroups(h.rows));
    expect(groupList.filter(list=>list.length)).toHaveLength(84);
    expect(groupList.flat()).toHaveLength(137);
    expect(groupList.flat().reduce((n,g)=>n+g.matches.length*(g.matches.length-1)/2,0)).toBe(163);
    expect(studyGroups(sk.rows)).toContainEqual({enemy:'queen_of_pain',role:2,matches:[9184626878,9184607280]});
    expect(sk.rows.filter((r:any)=>r.role===2&&r.laners?.includes('queen_of_pain'))
      .map((r:any)=>r.match)).toEqual([9184626878,9184607280]);
    expect(opposingLaners({...warlock,development:null})).toBeNull();
    for(const patch of [{members:[]},{at:null},{members:[warlock.seat]},{members:[5,9]}])
      expect(opposingLaners({...warlock,development:{...warlock.development,
        ledger:{...warlock.development.ledger,...patch}}})).toBeNull();
    const altered=structuredClone(notes.heroes.warlock);
    const cut=altered.clinic.cuts.find((c:any)=>c.match===warlock.match);
    const check=()=>checkedClinic(altered,(data.heroes as any).warlock.rows);
    expect(cut.at).toBe(314.2);
    cut.at=314.3;
    expect(check).toThrow(/Wrong practice action/);
    delete cut.at;
    expect(check).toThrow(/Wrong practice action/);
    cut.at=314.2;
    cut.match=1;
    expect(check).toThrow(/Missing practice scene/);
    const g=data.scenes.games[warlock.match];
    expect(warlock.cues['8:51.4'][0][0]).toBe(531.4);
    expect(warlock.minutes[9]).toEqual([-259,-49,-292,0,0,-104,-100]);
    expect(g.summary[5]).toMatchObject({hero:'axe',kda:[12,4,13],net:17301,damage:27182,
      gear:{main:['blink','bracer','phase_boots','blade_mail','meteor_hammer','sange'],
        backpack:['magic_wand','',''],neutral:'chipped_vest'},
      taken:{total:36103,enemy:21697,other:14406}});
    expect(g.summary[5].skills[2]).toEqual([171.1,'axe_counter_helix',2,3,'ability']);
    expect(g.summary[0].buys[0]).toEqual([-80.9,'ward_observer']);
    expect(g.summary[0].removed[0].slice(0,2)).toEqual([163.9,'s']);
    expect(g.summary[0].vision).toEqual([null,null,null,null]);
    const validate=(changes={})=>verifyReport(g,[{hero:'warlock',row:{...warlock,...changes}}]);
    expect(()=>validate()).not.toThrow();
    expect(()=>validate({purchases:null})).toThrow(/support purchases/);
    expect(()=>validate({skills:warlock.skills.slice(1)})).toThrow(/skills/);
    expect(()=>validate({stats:{...warlock.stats,taken:null}})).toThrow(/taken/);
    expect(()=>validate({seat:5})).toThrow();
    for(const [match,game] of Object.entries(data.scenes.games) as [string,any][]) {
      expect(game.summary.map((r:any)=>r.hero)).toEqual(game.keys);
      expect(game.summary).toHaveLength(10);
      for(const seat of game.summary) {
        expect(seat.gear.main).toHaveLength(6);
        expect(seat.gear.backpack).toHaveLength(3);
        expect(seat).not.toHaveProperty('tier');
        const row=(data.heroes as any)[seat.hero].rows.find((r:any)=>r.match===Number(match));
        if(row) {
          expect(seat.kda).toEqual(row.kda);
          expect(seat.taken?.total??null).toBe(row.stats.taken);
          expect(seat.skills).toEqual(row.skills);
        }
      }
    }
    expect(g.damage).toContainEqual([314,8,1,'pudge_meat_hook',150,1006]);
    expect(g.actions).toContainEqual([314.2,'cast',8,'pudge_meat_hook',null,152]);
    expect(g.actions).toContainEqual([317,'cast',0,'warlock_shadow_word',1,expect.any(Number)]);
    const v=studyBoard(g,warlock.match,8,data.names as Record<string,string>);
    expect(v.heroes[8].side).toBe('me');
    expect(v.heroes[7].samples[314]).toBeNull();
    expect(v.heroes[1].samples[314]).toEqual([5458,-5760,1,709,920,202,4]);
    expect(v.fronts?.[314]?.slice(0,2)).toEqual([[-6182,4312,10],[-6059,4331,11]]);
    expect(v.events.find(e=>e.ref==='log:cast:152')).toMatchObject({actor:8,target:null,t:314.2});
    const cues=(page:any,game:any)=>citedEvents({...warlock,page:{...warlock.page,...page}},null,game);
    expect(()=>cues({test:'99:65'},g)).toThrow(/Invalid clock/);
    expect(()=>cues({test:'99:55'},g)).toThrow(/Missing event/);
    expect(()=>cues({match:1},g)).toThrow(/Mismatched recording/);
    expect(()=>cues({},{...g,frames:{}})).toThrow(/Missing team sample/);
    expect(games.size).toBe(data.games);
    expect(heroes.flatMap(h=>h.rows).length).toBe(data.records);
    checkPublicFields(notes);
  });
  it('refuses a stale annotation or a fabricated play, even if the hero exists',()=>{
    expect(()=>atlas(publicationRoot,{...notes,snapshot:'retired'},false)).toThrow(/snapshot/);
    const source=structuredClone(notes);
    for (const note of Object.values(source.heroes) as any[])note.clips[0][1]='log:cast:9999999';
    expect(()=>atlas(publicationRoot,source,false)).toThrow(/Unknown focus/);
  });
  it('treats guide content as JSON, not markup or replacement patterns',()=>{
    const payload={text:'</script><style>$&</style>',study:'<&>'};
    const html=documentOf(payload);
    const literal=html.match(/<script type="application\/json" id="data">([^<]*)<\/script>/)?.[1];
    expect(literal).toBeDefined();
    expect(JSON.parse(literal!)).toEqual(payload);
    expect(html).not.toContain(payload.text);
    expect(html).not.toMatch(/(?:src|href)="https?:\/\//);
  });
});

describe('observation gaps and provenance of the offline replay',()=>{
  const heroes=[{npc:'npc_warlock',key:'warlock'},{npc:'npc_axe',key:'axe'}];
  const row={alive:[1],x:[233],y:[0],hp:[440]};
  const point=(overrides:any={},key='warlock')=>freezePoint({heroes:[{...heroes[0],key},heroes[1]],t0:-1,states:[{...row,...overrides}]},0,-1);
  it('counts only recorded enemy ward kills by this actor and never assigns a guessed location',()=>{
    const trace={heroes,names:['npc_warlock','npc_axe'],creep_kills:[[2,0,'l'],[3.1,0,'s'],[4,1,'o'],[8,0,'o']]};
    expect(removals(trace,0,7)).toEqual([[3.1,'s',1]]);
    expect(removals({...trace,names:[]},0,7)).toBeNull();
    expect(removals({...trace,creep_kills:null},0,7)).toBeNull();
    expect(removals(trace,0,1)).toBeNull();
  });
  it('does not place a hero without an observed single living unit',()=>{
    expect(point()).toEqual([233,0,440,null,null,null]);
    expect(point({alive:[0]})).toEqual(['dead']);
    for(const k of ['x','y','alive'])expect(point({[k]:null})).toBeNull();
    for(const k of ['arc_warden','meepo','axe'])expect(point({},k)).toBeNull();
    expect(damageRows({t:{damage:null},index:new Map()})).toBeNull();
  });
  it('ties a whole replay to the exact excerpt including its time, heroes and credited events',()=>{
    const row=Array(10).fill(null);
    const g={match:345,snapshot:'here',end:1,half:8600,keys:Array.from({length:10},(_,i)=>'key_'+i),
      frames:[row,row],actions:[[.7,'cast',3,'warlock_shadow_word',4,206]],damage:null};
    const bytes=gzipSync(JSON.stringify(g)),hash=createHash('sha256').update(bytes).digest('hex');
    expect(()=>verifyReel(bytes,hash,g,g)).not.toThrow();
    expect(()=>verifyReel(bytes,'other',g,g)).toThrow(/Damaged recording/);
    expect(()=>verifyReel(bytes,hash,{...g,match:543},g)).toThrow();
    expect(()=>verifyReel(bytes,hash,g,{...g,actions:[]})).toThrow();
    expect(()=>verifyReel(bytes,hash,g,{...g,frames:[row,[['dead'],...row.slice(1)]]})).toThrow();
  });
});
