import {describe,it,expect} from 'vitest';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {linkHeroNames} from '../../packages/review-engine/src/trace/index.js';
import {playbackOf,playbackFrames} from '../../lib/agent/playback.js';
import {beforeDecision,castCue,followUp,priorPlayers,sceneStep,wardAt,fieldWards,type Ward} from './sceneFacts';
import {advance,defaultCamera,readingAt,distanceFromPlayer,healthRatio,type Playback,type Shot} from './playback';
import {acceptMotion} from './motion';
import {lessonFrame} from './lessonFrame';
import {replayReport,seatsOf} from './tenData';

const load=(url:URL)=>linkHeroNames(JSON.parse(gunzipSync(readFileSync(url)).toString()));
const old=load(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz',import.meta.url));
const demo=load(new URL('../../evals/coach/trace-9184670298.json.gz',import.meta.url));
const board=playbackOf(old,'beastmaster','zh') as Playback;
const shot:Shot={time:1318.7,frameAt:1318.7,eventRef:'log:cast:834',focus:6,mode:'depth',
  playing:false,rate:1,camera:defaultCamera,inspect:false,stop:null};
describe('single event and clock across the tactical views',()=>{
  it('measures a third seat from the target at the last common sample and never predicts its arrival',()=>{
    const b=playbackOf(demo,'beastmaster','zh') as Playback;
    const roar={...shot,focus:4,time:1215.7,frameAt:1215.7,eventRef:'cast:beastmaster:primal_roar:4'};
    expect(acceptMotion(b,40,playbackFrames(demo,b.me,40))).toBe(true);
    const near=followUp(b,roar)!;
    expect(near).toMatchObject({actor:4,anchor:8,ally:1,time:1215.533,distance:7082,active:false});
    expect(near.points[1]).toEqual(readingAt(b,1,1215.7).sample!.slice(0,2));
    const wide={...roar,measureRef:near.ref};
    expect(followUp(b,wide)?.active).toBe(true);
    for(const patch of [{time:1215.6},{playing:true},{mode:'map' as const},{inspect:true},
      {eventRef:'clock'},{eventRef:'log:cast:99999'},{frameAt:1215.6}])
      expect(followUp(b,{...wide,...patch})).toBeNull();
    b.heroes.forEach((u,i)=>{if(i!==4 && i!==8)delete u.singleBody;});
    expect(followUp(b,wide)).toBeNull();
  });
  it('ties a measurement to the precise cast even with different actors on one clock',()=>{
    const a=followUp(board,shot)!;
    const z=followUp(board,{...shot,measureRef:a.ref,eventRef:'log:cast:835'})!;
    expect(a).toMatchObject({actor:1,anchor:8});
    expect(z).toMatchObject({actor:8,anchor:0,active:false});
    expect(board.heroes[a.ally].side).toBe(board.heroes[1].side);
    expect(board.heroes[z.ally].side==='enemy').toBe(board.heroes[8].side==='enemy');
    const missing={...board,heroes:board.heroes.map((u,i)=>i===8?{...u,samples:[]}:u)};
    expect(followUp(missing,shot)).toBeNull();
  });
  it('distinguishes both casts at 21:58.7, with no link for an unbound clock',()=>{
    expect(castCue(board,shot)).toMatchObject({key:'phantom_assassin_phantom_strike',actor:1,target:8});
    expect(castCue(board,{...shot,mode:'map',eventRef:'log:cast:835'})).toMatchObject({key:'skywrath_mage_arcane_bolt',actor:8,target:0});
    expect(castCue(board,{...shot,eventRef:'clock'})).toBeNull();
    expect(castCue(board,{...shot,eventRef:'log:cast:999999'})).toBeNull();
  });
  it('stops before crossing the decision once, including at fast playback',()=>{
    const prev=sceneStep(board,shot,-1)!;
    expect(beforeDecision({...shot,...prev})).toBe(true);
    expect(beforeDecision({...shot,...prev,frameAt:1452})).toBe(false);
    expect(beforeDecision({...shot,...prev,mode:'video'})).toBe(false);
    expect(prev).toMatchObject({time:1315.7,pauseOn:1318.7,playing:false});
    const pause=advance({...shot,...prev,playing:true,rate:2},1800,board.to);
    expect(pause).toMatchObject({time:1318.7,playing:false,eventRef:shot.eventRef});
    expect(pause.pauseOn).toBeUndefined();
    expect(beforeDecision(pause)).toBe(false);
    expect(advance({...pause,playing:true},1500,board.to).time).toBe(1321.7);
    expect(sceneStep(board,shot,1)?.time).toBe(1321.7);
    expect(sceneStep(board,{...shot,inspect:true},1)).toBeNull();
    expect(sceneStep(board,{...shot,mode:'video'},1)).toBeNull();
  });
  it('shows observed players relative to either side and drops unknown, dead and ambiguous bodies',()=>{
    const b=playbackOf(demo,'beastmaster','zh') as Playback;
    const t=1215.7;
    expect(acceptMotion(b,40,playbackFrames(demo,b.me,40))).toBe(true);
    const p=priorPlayers(b,4,t)!;
    expect(p.time).toBe(1215.533);
    expect(p.rows[1]).toEqual({i:8,distance:436,rival:true,health:1310/2000});
    const rival=priorPlayers(b,8,t)!;
    expect(b.heroes[rival.rows[0]!.i].side).toBe('enemy');
    expect(b.heroes[rival.rows[1]!.i].side).not.toBe('enemy');
    b.heroes.forEach((u,i)=>{if (i!==4 && i!==8) delete u.singleBody;});
    expect(priorPlayers(b,4,t)?.rows[0]).toBeUndefined();
    b.events=[{kind:'death',target:8,t:1215.65,ref:'death'}];
    expect(priorPlayers(b,4,t)).toBeNull();
    b.events=[];delete b.heroes[4].singleBody;
    expect(priorPlayers(b,4,t)).toBeNull();
  });
  it('never prolongs an unknown ward lifetime or places it before the log',()=>{
    const w:Ward=[81,null,'ally','o',2500,-1500,5,2];
    expect([80.9,81,81.1].map(t=>wardAt(w,t))).toEqual([false,true,false]);
    const bounded:Ward=[...w];bounded[1]=98;
    expect([81,97.9,98].map(t=>wardAt(bounded,t))).toEqual([true,true,false]);
    expect(fieldWards({...board,facts:undefined},81)).toBeNull();
  });
  it('compares simultaneous measurements and never uses an observation after the pause',()=>{
    const b=playbackOf(demo,'beastmaster','zh') as Playback;
    expect(acceptMotion(b,40,playbackFrames(demo,b.me,40))).toBe(true);
    const at=1215.7;
    expect(readingAt(b,4,at)).toMatchObject({time:1215.533,sample:[7844,-3893,1,1730,1730,614,11]});
    const frame=lessonFrame(b,at);
    expect(frame[8]).toMatchObject({at:1215.533,hp:1310,maxHp:2000,distance:436});
    expect(distanceFromPlayer(b,8,at)).toBe(436);
    expect(healthRatio(b,8,at)).toBe(1310/2000);
    expect(lessonFrame(b,1215.8)[8].hp).toBe(1188);
    expect(lessonFrame(b,at)[8].hp).toBe(1310);
  });
});
describe('report before match metadata',()=>{
  it('keeps end slots, sides and missing values separate while the scoreboard loads',()=>{
    for(const hero of ['beastmaster','primal_beast']){
      const b=playbackOf(demo,hero,'zh') as Playback;
      const report=replayReport(b)!;
      expect(report.replayOnly).toBe(true);
      expect(report.match.score).toEqual([null,null]);
      const rows=seatsOf(report,b,'zh');
      expect(rows).toHaveLength(10);
      expect(rows[4].p.radiant).toBe(true);
      expect(rows[8].p.radiant).toBe(false);
      expect(rows[4].p.detail?.gear.main).toEqual(['essence_distiller','magic_wand','boots_of_bearing','','','consecrated_wraps']);
      expect(rows[4].p.detail?.gear.neutral).toBe('stonefeather_satchel');
      expect(rows[4].p.kda[2]).toBeNull();
      expect(rows[4].taken?.total).toBe(16579);
      expect(rows[4].partial).toBe(true);
      expect(rows[4].p.net_worth).toBeNull();
      expect(rows[4].p.hero_damage).toBeGreaterThan(0);
    }
  });
  it('does not bind a mismatched seat or turn the last frame of an incomplete match into end gear',()=>{
    expect(replayReport({...board,home:undefined})).toBeNull();
    expect(replayReport({...board,facts:undefined})).toBeNull();
    expect(replayReport({...board,heroes:[...board.heroes].reverse()})).toBeNull();
    const partial=replayReport({...board,end:'last_sample'})!;
    expect(partial.players[0].hero_damage).toBeNull();
    expect(partial.players[0].detail).toBeUndefined();
    expect(partial.players[0].kda).toEqual([null,null,null]);
    expect(partial.players[0].level).toBeNull();
  });
});
