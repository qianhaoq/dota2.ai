import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {describe,expect,it} from 'vitest';
import {linkHeroNames} from '../../packages/review-engine/src/trace/index.js';
import {playbackOf} from '../../lib/agent/playback.js';
import type {DeepReview} from '../agent/api';
import {actionAt, actionFor, cameraFor, opponents, programme, sceneFor} from './director';
import {coachStops, filmAt, type Film, type Playback} from './playback';
import {exchanges,localSequence,replayMoments} from './ReplayMoments';
import {readings} from './RoleReadings';

const trace=linkHeroNames(JSON.parse(gunzipSync(readFileSync(new URL(
  '../../packages/review-engine/test/fixtures/trace-9100904020.json.gz',import.meta.url))).toString()));
const b=playbackOf(trace,'beastmaster','zh') as Playback;
const scene:Film={at:1832.9,from:1824,to:1849,views:[
  {hero:'beastmaster',sha256:'a'.repeat(64)},{hero:'phantom_assassin',sha256:'b'.repeat(64)},
]};
const board={...b,films:[scene]};
it('never supplies an invented job or assigns unrelated moments to a hero',()=>{
  const review={draft_blueprint:{
    my_team_roles:[{hero:'sven',job:'接吼。'},{hero:'skywrath_mage',job:'等先手。'}],
    enemy_roles:[{hero:'phantom_assassin',job:'等吼交了再跳。'}]
  }} as DeepReview;
  const stops=[{t:25,title:'先开大'},{t:145,title:'等兵线'}] as Parameters<typeof readings>[3];
  expect(readings(b,null,[],[])).toEqual([]);
  const rows=readings(b,review,[{index:0,pair:['sven','phantom_assassin']},{index:1}],stops);
  expect(rows).toHaveLength(3);
  expect(rows.find(r=>r.hero==='sven')?.choices).toEqual([{stop:0,time:25,text:'先开大'}]);
  expect(rows.find(r=>r.hero==='skywrath_mage')?.choices).toEqual([]);
  const editedRoles=[{hero:'sven',job:'先开大再开疯脸。',plays:[{at:1320.1,ref:'log:item_use:518',title:'斯温',text:'先开了疯脸'}]}];
  expect(readings({...b,editedRoles},review,[],stops)).toMatchObject([{hero:'sven',job:editedRoles[0].job}]);
  expect(readings({...b,editedRoles,events:[]},review,[],stops)).toEqual([]);
});
it('replays the original engagement through the last real death with the first victim pinned',()=>{
  const first=b.events.find(e=>e.kind==='death' && e.t===1826.5)!;
  const row=exchanges(b).get(first)!;
  expect(row.range).toEqual({from:1811,to:1851.2});
  expect(row.fallen.map(i=>b.heroes[i].hero)).toEqual([
    'necrolyte','venomancer','axe','skywrath_mage','sven','undying','beastmaster','dark_willow',
  ]);
  expect(exchanges({...b,events:b.events.filter(e=>e.ref!==first.fightDeaths![2])}).has(first)).toBe(false);
  expect(exchanges({...b,gaps:['deaths']}).size).toBe(0);
  for (const change of [{fightSeats:undefined},{fightSeats:[0,1]},{fightFrom:undefined},{fightDeaths:undefined},
    {fightDeaths:[first.ref,first.ref]}]) {
    const changed={...first,...change};
    expect(exchanges({...b,events:b.events.map(e=>e===first?changed:e)}).has(changed)).toBe(false);
  }
  const sparse=playbackOf({...trace,damage:undefined},'beastmaster','zh') as Playback;
  expect(sparse.events.some(e=>e.kind==='death')).toBe(true);
  expect(sparse.events.some(e=>e.fightDeaths)).toBe(false);
  expect(exchanges(sparse).size).toBe(0);
});

it('never swaps the editorial anchor for another action in the same tenth',()=>{
  const blink=b.events.find(e=>e.t===scene.at && e.kind==='cast')!;
  const other={...blink,ref:'log:cast:777777'};
  const lesson={...scene,lesson:{ref:blink.ref,title:'回看',byHero:{},opening:true}};
  expect(actionAt({...b,events:[other,blink]},lesson)).toBe(blink);
  expect(actionAt({...b,events:[other]},lesson)).toBeUndefined();
  expect(actionAt({...b,events:[{...blink,t:blink.t+.1}]},lesson)).toBeUndefined();
});
const pair={ally:'beastmaster',enemy:'phantom_assassin'};
const beat=(t:number,title:string,clock:string)=>{
  const cast=b.events.find(e=>e.kind==='cast' && e.t===t)!;
  return {title,detail:title,clock,evidence:[{refs:[cast.ref],fact:title,clock}]};
};
const story=[beat(1519.8,'上二塔','25:19'),beat(1832.9,'幻刺跳天怒','30:32')];
const picks=story.map(s=>({...pair,ref:s.evidence[0].refs[0]}));
const review={match_id:9100904020,hero:b.me,lang:'zh',story,watch:[picks[1],picks[0]]} as DeepReview;
const stops=coachStops(review,board);

describe('the coach’s viewing order and the two actual sides',()=>{
  it('lets another seat line up its own combat log with positive control samples',()=>{
    const seat=b.heroes.findIndex(h=>h.hero==='sven');
    const rows=localSequence(b,seat,1321.1)!;
    expect(rows.rows.map(e=>[e.t,e.key])).toEqual([
      [1317.5,'item_phase_boots'],[1320.1,'item_mask_of_madness'],[1324,'item_armlet'],
      [1326.4,'sven_gods_strength'],[1327.6,'sven_storm_bolt'],
    ]);
    expect(rows.states).toEqual([[1320.3,1326.1,'silenced']]);
    const blank={...b,heroes:b.heroes.map(h=>({...h,controls:null}))};
    expect(localSequence(blank,seat,1321.1)?.states).toBeUndefined();
    expect(localSequence({...blank,events:[]},seat,1321.1)).toBeNull();
  });
  it('a phase summary may cite the same play, but two different judgments cannot own a comparison',()=>{
    const watch=[{...picks[1],compare:picks[0].ref}];
    const r={...review,watch,game_plan:{evidence:[],tempo_check:[{phase:'mid' as const,
      should:'撤',actual:'交战',evidence:structuredClone(story[0].evidence)}]}};
    const order=(doc:DeepReview)=>programme(b,doc,coachStops(doc,b),0);
    expect(order(r)[0]).toMatchObject({index:1,compare:0});
    expect(order({...r,highlights:[structuredClone(story[0])]})[0]).not.toHaveProperty('compare');
    expect(order({...r,story:[story[1]]})[0]).not.toHaveProperty('compare');
    expect(order({...r,watch:[{...picks[0],setup:picks[1].ref}]})[0]).not.toHaveProperty('setup');
  });
  it('uses the verified order, keeping the full index stable and independent of media',()=>{
    expect(stops.map(s=>s.t)).toEqual([1519.8,1832.9]);
    const order=[{index:1,pair:Object.values(pair)},{index:0,pair:Object.values(pair)}];
    expect(programme(b,review,stops,0)).toEqual(order);
    expect(programme(board,review,stops,0)).toEqual(order);
    expect(programme(b,{...review,watch:undefined},stops,0)).toEqual([{index:0},{index:1}]);
    expect(programme(b,{...review,watch:[picks[1],picks[1],{...picks[0],enemy:'sven'},
      {...picks[0],ref:'fake'},{...picks[0],ally:'phantom_assassin'}]},stops,0)).toEqual(order.slice(0,1));
    expect(programme(b,{...review,match_id:1},stops,0)).toEqual([]);
    expect(programme(b,{...review,hero:'sven'},stops,0)).toEqual([]);
    expect(programme(b,{...review,source_mode:'opendota_parsed_only'},stops,0)).toEqual([]);
  });
  it('chooses cameras by seat, never extending video over a missing piece of evidence',()=>{
    expect(cameraFor(scene,['axe','phantom_assassin'])).toBe('phantom_assassin');
    expect(sceneFor(board,stops[0])).toBeNull();
    expect(sceneFor(board,stops[1])).toBe(scene);
    expect(filmAt(board,scene.to)).toBeUndefined();
    expect(filmAt(board,scene.from)).toBe(scene);
    expect(filmAt({...b,films:[{...scene,views:[{hero:'axe',sha256:'https://example.invalid'}]}]},scene.at)).toBeUndefined();
    expect(filmAt({...b,films:[{...scene,views:[{hero:'luna',sha256:'a'.repeat(64)}]}]},scene.at)).toBeUndefined();
    const primary=b.events.find(e=>e.t===1833.7 && e.kind==='death')!;
    const next={...stops[1],pair:{cue:actionAt(b,scene)!,primary}};
    expect(sceneFor({...b,films:[{...scene,to:1833.7}]},next)).toBeNull();
    expect(sceneFor(b,next)).toBeNull();
  });
  it('distinguishes the target, the POV of the recording and actions by a third hero',()=>{
    const cast=actionAt(b,scene)!;
    expect(cast.key).toBe('phantom_assassin_phantom_strike');
    expect(opponents(b,cast)).toEqual(['skywrath_mage','phantom_assassin']);
    expect(opponents(b,{...cast,target:0})).toBeUndefined();
    expect(opponents(b,{...cast,target:null})).toBeUndefined();
    expect(actionFor(b,'phantom_assassin',scene.at)).toBe(cast);
    expect(actionFor({...b,events:[]},'phantom_assassin',scene.at)).toBeUndefined();
    expect(actionAt({...b,events:[]},scene)).toBeUndefined();
    const pa=b.heroes.findIndex(h=>h.hero==='phantom_assassin');
    const rows=replayMoments(b,pa);
    expect(rows.find(g=>g.k==='kills')?.rows.some(e=>e.t===1833.7)).toBe(true);
    expect(rows.some(g=>g.k==='buildings' || g.k==='rosh')).toBe(false);
    expect(replayMoments({...b,events:[]},pa)).toEqual([]);
    expect(replayMoments(b,99)).toEqual([]);
    expect(replayMoments({...b,heroes:b.heroes.map(h=>({...h,abilities:null}))},pa).some(g=>g.k==='ultimates')).toBe(false);
  });
});
