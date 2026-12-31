import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { playbackOf } from '../../lib/agent/playback.js';
import { resolveRef } from '../../lib/agent/evidence.js';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';
import type { DeepReview } from '../agent/api';
import { towerBearings } from './landmarks';
import { groupMarks, readClock } from './ReplayTimeline';
import { castOrder, questionExcerpt, questionPointer, replayMoments, sameTimeEffect } from './ReplayMoments';
import {
  activeControl, activeLink, advance, clipFor, coachStops, pauseRecords, continuous, cooldownAt, deathSource, defaultCamera, eventAt, eventIndex,
  distanceFromPlayer, distanceReadback, evidenceTime, fmt, healthRatio, impactAt, linkedStop, parseClock, pinnedAction, positionAt, proseTarget, restoredActionRange, sampleAt, sequenceOf, shareReplay,
  type Playback, type Shot,
} from './playback';

const read=()=>linkHeroNames(JSON.parse(gunzipSync(readFileSync(
  new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz',import.meta.url))).toString()));
const project=(trace:ReturnType<typeof read>)=>playbackOf(trace,'beastmaster','zh') as Playback;
const board=project(read());

describe('what a viewer can verify in the full recording',()=>{
  it('matches the named ultimate inside the cited fight and retains the first death as a separate action',()=>{
    const detail='你吼斧王时斯温还在下路。';
    const ref='fights:beastmaster:9';
    const chapter=(text=detail,clock='25:19',source=ref,fact='25:19 你吼了斧王。')=>({
      match_id:9100904020,hero:board.me,lang:'zh',story:[{clock,title:'上路',detail:text,
        evidence:[{clock:'25:25',refs:[source],fact}]}],
    } as DeepReview);
    const stops=coachStops(chapter(),board);
    const [stop]=stops;
    expect(stop.t).toBe(1519.8);
    expect(stop.pair?.cue.ref).toBe('log:cast:1002');
    expect(stop.pair?.primary).toMatchObject({ref:'log:death:51',t:1525.5,fightFrom:1510});
    expect(evidenceTime(stop.evidence[0],board)).toBe(1525.5);
    expect(proseTarget(stops,board,1519)).toEqual({index:0,time:1519.8,ref:'log:cast:1002'});
    expect(linkedStop(stops,board,1525.5,'log:death:51')).toBe(0);
    expect(linkedStop(stops,board,1519.8,'log:effect:179')).toBe(-1);
    expect(coachStops(chapter('斯温还在下路。'),board)[0].t).toBe(1525.5);
    expect(coachStops(chapter(detail,'25:18'),board)[0].t).toBe(1525.5);
    expect(coachStops(chapter(detail,'25:19','fights:sven:9'),board)[0].t).toBe(1525.5);
    expect(coachStops(chapter(detail,'25:19',ref,'你吼了斧王。'),board)[0].t).toBe(1525.5);
    const missing=read();
    delete missing.damage;
    const partial=project(missing);
    expect(partial.events.find(e=>e.ref==='log:death:51')?.fightFrom).toBeUndefined();
    expect(coachStops(chapter(),partial)[0].t).toBe(1525.5);
    for (const fightFrom of [undefined,1520,Number.NaN]) {
      const b={...board,events:board.events.map(r=>r.ref==='log:death:51'?{...r,fightFrom}:r)};
      expect(coachStops(chapter(),b)[0].t).toBe(1525.5);
    }
    const repeated=board.events.flatMap(r=>r.ref==='log:cast:1002'?[r,{...r,ref:'log:cast:2100'}]:[r]);
    expect(coachStops(chapter(),{...board,events:repeated})[0].t).toBe(1525.5);
    for (const field of ['deaths','casts']) {
      expect(coachStops(chapter(),{...board,gaps:[field]})[0].t).toBe(1525.5);
    }
    for (const fightSeats of [undefined,[0],[6]]) {
      const events=board.events.map(r=>r.ref==='log:death:51' ? {...r,fightSeats} : r);
      expect(coachStops(chapter(),{...board,events})[0].t).toBe(1525.5);
    }
    const precise=chapter('你吼斧王时，斯温还在下路。','25:19',ref,'25:19你开团，斯温在下路。');
    precise.story![0].evidence[0].refs.push('window:beastmaster:2');
    expect(coachStops(precise,board)[0].t).toBe(1519.8);
    const old={...stop,detail:'你吼斧王时斯温在14,151外。'};
    expect(distanceReadback(board,old)).toEqual({hero:'斯温',from:1510,field:14151,at:1519,actual:12484});
    const evidenceOnly=chapter('你吼斧王。','25:19',ref,'25:19你吼斧王，斯温离你14,151，队友没法接。');
    expect(distanceReadback(board,coachStops(evidenceOnly,board)[0])).toEqual(distanceReadback(board,old));
    expect(distanceReadback(board,{...old,detail:'25:10斯温距14,151。'})).toBeNull();
    expect(distanceReadback(board,{...old,detail:'开战时，斯温在14,151码外（相对战斗中心）。'})).toBeNull();
    expect(distanceReadback(board,stop)).toBeNull();
    expect(distanceReadback(board,{...old,detail:'斯温此时有14,151经济。'})).toBeNull();
    const pair=old.pair!;
    expect(distanceReadback(board,{...old,pair:{...pair,primary:{...pair.primary,fightCenter:undefined}}})).toBeNull();
    for (const [id,t] of [[5,1510],[5,1519],[6,1519]]) {
      const incomplete=structuredClone(board);
      incomplete.heroes[id].samples[t-board.from]=null;
      expect(distanceReadback(incomplete,old)).toBeNull();
    }
    const english={...board,names:{...board.names,axe:'Axe'}};
    expect(coachStops(chapter('You ulted Axe.','25:19',ref,'25:19 You ulted Axe.'),english)[0].t).toBe(1519.8);
    expect(coachStops(chapter('You ulted Axel.','25:19',ref,'25:19 You ulted Axel.'),english)[0].t).toBe(1525.5);
    const other=chapter('斧王进场后，25:19 邪影芳灵交了恐吓。','25:19',ref,'25:19 尸王放下墓碑，邪影芳灵放了恐吓。');
    const refs=other.story![0].evidence[0].refs;
    expect(coachStops(other,board)[0].t).toBe(1525.5);
    refs.push('cast:dark_willow:terrorize:5');
    expect(coachStops(other,board)[0].t).toBe(1519.6);
    refs.push('cast:undying:tombstone:11');
    expect(coachStops(other,board)[0].t).toBe(1525.5);
    precise.story![0].evidence[0].refs.push(...refs.slice(1));
    expect(coachStops(precise,board)[0].t).toBe(1525.5);
  });
  it('compares a targeted ultimate with the same opponent’s last commands, even without a review',()=>{
    const axe=board.events.find(e=>e.ref==='log:cast:1002')!;
    const pa=board.events.find(e=>e.ref==='log:cast:1081')!;
    expect(castOrder(board,axe)?.map(e=>[e.t,e.key])).toEqual([
      [1517.5,'item_blink'],[1517.9,'axe_berserkers_call'],[1519.8,'beastmaster_primal_roar'],
    ]);
    expect(castOrder(board,pa)?.map(e=>e.ref)).toEqual(['log:cast:1077','log:item_use:712','log:cast:1081']);
    expect(castOrder(board,{...pa})).toBeNull();
    const blink=board.events.find(e=>e.ref==='log:item_use:634')!;
    expect(castOrder(board,blink)).toBeNull();
    for (const key of ['casts','item_uses','deaths']) {
      expect(castOrder({...board,gaps:[key]},axe)).toBeNull();
    }
    for (const seat of [0,6]) {
      const heroes=board.heroes.map((h,i)=>i===seat ? {...h,singleBody:undefined} : h);
      expect(castOrder({...board,heroes},axe)).toBeNull();
      for (const kind of ['death','revive'] as const)
        expect(castOrder({...board,events:[blink,{kind,target:seat,t:1518,ref:'log:death:2'},axe]},axe)).toBeNull();
    }
    expect(castOrder({...board,events:[{...blink,t:1514.7},axe]},axe)).toBeNull();
    for (const row of [undefined,axe.row,axe.row!+1]) {
      const events=[{...blink,t:axe.t,row},axe];
      expect(castOrder({...board,events},axe)).toBeNull();
    }
    const events=[{...blink,t:axe.t,row:axe.row!-1},axe];
    expect(castOrder({...board,events},axe)).toEqual(events);
  });
  it('keeps a death citation’s custom window when the chapter and its share identify one record',()=>{
    const base='death:beastmaster:4',short=base+':w4',long=base+':w30';
    const event=board.events.find(e=>e.cite===base)!;
    const chapter=(refs:string[])=>({t:event.t,title:'阵亡',detail:'这一次',evidence:[{clock:'8:27',refs,fact:'8:27阵亡'}]});
    expect(deathSource(event,event.ref)).toBe(base);
    expect(deathSource(event,short)).toBe(short);
    expect(deathSource(event,event.ref,chapter([short,'death:beastmaster:40:w4']))).toBe(short);
    expect(deathSource(event,event.ref,chapter([long]))).toBe(long);
    expect(deathSource(event,short,chapter([long]))).toBe(long);
    expect(deathSource(event,base,chapter([long,short]))).toBeUndefined();
    expect(deathSource(event,event.ref,chapter([short,long]))).toBeUndefined();
    expect(deathSource(event,long,chapter([short,long]))).toBe(long);
    expect(deathSource(null,event.ref)).toBeUndefined();
  });
  it('matches the first minute of each peak against the same signed series as the review',()=>{
    const trace=read();
    expect(project(trace).leadPeaks).toBeNull();
    // The older fixture has no gold log. Project the actual scoreboard
    // differences into a separate log, one increase per minute.
    const {radiant_gold_adv:lead}=JSON.parse(readFileSync(
      new URL('../fixtures/agent/match9100904020.scoreboard.json',import.meta.url),'utf8'));
    const who=(team:number)=>trace.names.indexOf(trace.heroes.find((h:any)=>h.team===team).npc);
    const gold=lead.map((v:number,i:number)=>{
      const change=v-(lead[i-1] ?? 0);
      return [i-1,who(change<0?3:2),1,Math.abs(change)];
    });
    const peaks=project({...trace,gold}).leadPeaks;
    expect(peaks).toEqual([
      {ref:'window:beastmaster:1',from:60,t:360,value:2585,ahead:'enemy'},
      {ref:'window:beastmaster:2',from:1140,t:1500,value:3565,ahead:'my_team'},
      {ref:'window:beastmaster:3',from:1740,t:2520,value:27728,ahead:'enemy'},
    ]);
    expect(project({...trace,gold:[...gold,[22,null,1,20]]}).leadPeaks).toBeNull();
    expect(project({...trace,gold:null,net_worth:trace.heroes.map(()=>lead)}).leadPeaks).toBeNull();
    expect(project({...trace,gold:[[0,who(2),1,3000],[2,who(2),1,1],[3,who(3),1,1],[4,who(2),1,1]]}).leadPeaks)
      .toEqual([{ref:'window:beastmaster:1',from:60,t:180,value:3001,ahead:'enemy'}]);
  });
  it('plays the stated lead peak without moving the underlying evidence clock',()=>{
    const ref='window:beastmaster:2',peak={ref,from:1140,t:1500,value:3565,ahead:'my_team'} as const;
    const film={...board,leadPeaks:[peak]};
    const evidence={clock:'19:00',refs:[ref,'phase:beastmaster:3'],fact:'25:00团队领先3565，29:00落后574。'};
    const jump=(e=evidence,clock='25:00',b:Playback=film)=>coachStops({
      match_id:9100904020,hero:board.me,
      story:[{title:'拿盾的时间',detail:e.fact,clock,evidence:[e]}],
    } as any,b)[0]?.t;
    expect(jump()).toBe(1500);
    expect(evidenceTime(evidence,film)).toBe(1140);
    for (const fact of ['25:00，团队领先3565','25:00 up 3,565','25:00, we led by 3,565 gold.',
      '25:00 преимущество 3 565', '25:00, преимущество 3 565', '25:00 ventaja de 3565','25:00, ventaja de 3.565 de oro']) {
      expect(jump({...evidence,fact})).toBe(1500);
    }
    const behind:Playback={...board,leadPeaks:[{...peak,ahead:'enemy'}]};
    expect(jump(evidence,'25:00',behind)).toBe(1140);
    for (const fact of ['25:00落后3565', '25:00 we were down 3,565', '25:00 отставание 3565','25:00 desventaja de 3565']) {
      expect(jump({...evidence,fact},'25:00',behind)).toBe(1500);
    }
    expect(jump(evidence,'24:00')).toBe(1140);
    for(const fact of ['25:00领先35650','25:00领先3565.2','24:00领先3565','25:00打肉山。29:00领先3565',
      '25:00 斯温造成 3565 伤害','25:00领先3565点伤害','25:00敌方领先3565','25:00团队落后3565',
      '25:00我方领先 -3565','25:00, their lead was 3,565','25:00, desventaja de 3.565']) {
      expect(jump({...evidence,fact})).toBe(1140);
    }
    expect(jump({...evidence,clock:'18:00'})).toBe(1080);
    expect(jump({...evidence,refs:['window:sven:2']})).toBe(1140);
    for (const leadPeaks of [undefined,null,[],[peak,peak],[{...peak,ref:'window:beastmaster:3'}]]) {
      expect(jump(evidence,'25:00',{...film,leadPeaks})).toBe(1140);
    }
  });
  it('aligns a finding and the plan with their own peak but keeps a simultaneous position separate',()=>{
    const ref='window:beastmaster:2';
    const film:Playback={...board,leadPeaks:[{ref,from:1140,t:1500,value:3565,ahead:'my_team'}]};
    const fact='25:00领先3565，29:00落后574。',evidence=[{clock:'19:00',refs:[ref],fact}];
    const peak={clock:'25:00',title:'最大优势',detail:fact,evidence};
    const pos={clock:'25:00',title:'看站位',detail:'看这里',evidence:[{clock:'25:00',refs:['state:beastmaster:1500'],fact:'站位'}]};
    const finding={title:'别急着开',claim:fact,evidence};
    const review={match_id:9100904020,hero:board.me,verdict:'领先时怎么打',
      story:[pos,peak],findings:[finding],game_plan:{why:'拆完塔能走',evidence}};
    for (const story of [[pos,peak],[peak,pos]]) {
      const stops=coachStops({...review,story} as any,film);
      expect(stops.map(s=>s.t)).toEqual([1500,1500]);
      expect(stops.map(s=>s.title)).toEqual(story.map(s=>s.title));
      const window=stops.find(s=>s.title===peak.title);
      expect(window?.anchors).toHaveLength(3);
      expect(window?.evidence[0].clock).toBe('19:00');
    }
    for (const change of [{claim:'24:00开得太早'},{title:'24:00集结'},{evidence:[{...evidence[0],fact:'先拆。'+fact}]}]) {
      expect(coachStops({...review,story:[],game_plan:null,findings:[{...finding,...change}]} as any,film)[0].t).toBe(1140);
    }
  });
  it('keeps a shared action named while replaying it, without guessing from the live ticker',()=>{
    const s:Shot={frameAt:1647.3,time:1647.3,eventRef:'log:effect:196',focus:6,mode:'map',
      playing:false,rate:1,camera:defaultCamera,inspect:false,stop:null};
    expect(pinnedAction(board,s)?.key).toBe('modifier_black_king_bar_immune');
    expect(pinnedAction(board,{...s,eventRef:'log:item_use:712'})?.key).toBe('item_black_king_bar');
    const window={...s,range:{from:1642.3,to:1652.3},playing:true,time:1647.4};
    expect(pinnedAction(board,window)?.ref).toBe(s.eventRef);
    expect(pinnedAction(board,{...window,playing:false,mode:'depth'})?.ref).toBe(s.eventRef);
    expect(pinnedAction(board,{...window,range:{from:1650,to:1655}})).toBeNull();
    for(const patch of [{eventRef:undefined},{eventRef:'clock'},{eventRef:'log:effect:197'},
      {time:1647.4},{playing:true},{overview:true},{stop:0},{inspect:true},{frameAt:undefined}]) {
      expect(pinnedAction(board,{...s,...patch})).toBeNull();
    }
    expect(pinnedAction(board,{...window,mode:'video'})).toBeNull();
    const missing={...board,events:board.events.filter(e=>e.ref!==s.eventRef)};
    expect(pinnedAction(missing,s)).toBeNull();
    expect(restoredActionRange(board,window)).toEqual(window.range);
    expect(restoredActionRange(missing,window)).toBeUndefined();
    for(const patch of [{eventRef:'clock'},{eventRef:undefined},{eventRef:'log:effect:197'},
      {time:1652.4},{time:NaN},{range:{from:1647.4,to:1652}},{range:{from:1642,to:board.to+1}}]){
      expect(restoredActionRange(board,{...window,...patch})).toBeUndefined();
    }
  });
  it('keeps the playback cursor separate from any clock written in a refused question',()=>{
    const at={time:1647.4,focus:'beastmaster',eventRef:'log:cast:1081'};
    expect(questionPointer(at,'27:27 这波该吼吗？')).toBe(at);
    expect(questionPointer(at,'27:27.4 这波该吼吗？')).toBe(at);
    expect(questionPointer(at,'https://example.org/21:58.7 这一波呢')).toBe(at);
    const point=questionPointer(at,'21:58.7 天怒的技能打了谁？')!;
    expect(point).toEqual({time:1318.7,focus:'beastmaster',eventRef:'clock'});
    expect(questionPointer(at,'２１：５８，７ 这波呢？')).toEqual(point);
    expect(questionExcerpt(board,point)).toEqual({range:{from:1313.7,to:1323.7},rows:[]});
    expect(questionPointer(at,'21:58 和 27:27 哪个更好？')).toBeNull();
    expect(questionPointer(at,'-0:28 出门')).toBeNull();
    expect(questionExcerpt(board,questionPointer(at,'50:00 那一波')!)).toBeNull();
  });
  it('keeps the original question time and participants when the model cannot answer', () => {
    const at={time:1647.4,focus:'beastmaster'};
    const clip=questionExcerpt(board,at)!;
    expect(clip.range).toEqual({from:1642.4,to:1652.4});
    expect(clip.rows.map(e=>e.ref)).toEqual(['log:item_use:712','log:cast:1081']);
    expect(clip.rows.map(e=>e.key)).toEqual(['item_black_king_bar','beastmaster_primal_roar']);
    // A chosen row wins even if a different fight is closer to the player's hero.
    const sameTenth=questionExcerpt(board,{...at,time:1318.7,eventRef:'log:cast:835'})!;
    expect(sameTenth.rows.map(e=>e.ref)).toEqual(['log:cast:834','log:cast:835']);
    const tower=questionExcerpt(board,{...at,time:1505.9,eventRef:'log:building:5'})!;
    expect(tower.rows.map(e=>e.ref)).toEqual(['log:building:5']);
  });
  it('shows a recorded state beside the action even when the first control sample is later',()=>{
    const clip=questionExcerpt(board,{time:1647.4,focus:'beastmaster'})!;
    expect(clip.rows.map(e=>sameTimeEffect(board,e))).toEqual([
      {state:'debuff_immune',ref:'log:effect:196'}, {state:'stunned',ref:'log:effect:197'},
    ]);
    const trace=read();
    delete trace.modifiers;
    const noLog=project(trace);
    const excerpt=questionExcerpt(noLog,{time:1647.4,focus:'beastmaster'})!;
    expect(excerpt.rows.map(e=>e.ref)).toEqual(clip.rows.map(e=>e.ref));
    expect(excerpt.rows.map(e=>sameTimeEffect(noLog,e))).toEqual([null,null]);
  });
  it('keeps explicit effects on their own row and separates BKB from another action on the same hero',()=>{
    const explicit=questionExcerpt(board,{time:1647.4,focus:'beastmaster',eventRef:'log:effect:197'})!;
    expect(explicit.rows.map(e=>e.ref)).toEqual(['log:cast:1081','log:effect:197']);
    expect(explicit.rows.map(e=>sameTimeEffect(board,e,explicit.rows))).toEqual([null,null]);
    const simultaneous=board.events.filter(e=>e.t===2520.7);
    expect(simultaneous.map(e=>e.key)).toEqual(['sven_gods_strength','item_black_king_bar','modifier_black_king_bar_immune']);
    expect(simultaneous.map(e=>sameTimeEffect(board,e))).toEqual([null,{state:'debuff_immune',ref:'log:effect:363'},null]);
    const partial=read();
    partial.deaths=[[1647.4,43,10,57196],null];
    const gap=project(partial);
    expect(gap.gaps).toContain('deaths');
    const roar=gap.events.find(e=>e.ref==='log:cast:1081')!;
    expect(sameTimeEffect(gap,roar)).toBeNull();
  });
  it('does not attribute a neighbouring state to a lookalike, ambiguous frame or other life',()=>{
    const find=(ref:string)=>board.events.find(e=>e.ref===ref)!;
    const cast=find('log:cast:1081'), stun=find('log:effect:197'), bkb=find('log:item_use:712'), immune=find('log:effect:196');
    const check=(action:typeof cast,...rest:typeof cast[])=>sameTimeEffect({...board,events:[action,...rest]},action);
    expect(check(cast,stun)?.state).toBe('stunned');
    expect(check(bkb,immune)?.state).toBe('debuff_immune');
    for (const patch of [{actor:null},{target:null},{target:3},{actor:5},{key:'unknown'},
      {row:undefined},{row:NaN},{row:cast.row},{row:cast.row!-1},{t:cast.t+.1}]) {
      expect(check(cast,{...stun,...patch})).toBeNull();
    }
    expect(check({...cast,target:null},stun)).toBeNull();
    expect(check({...cast,row:undefined},stun)).toBeNull();
    expect(check(bkb,{...immune,key:'modifier_stunned'})).toBeNull();
    expect(check({...bkb,key:'item_blink'},immune)).toBeNull();
    expect(check(cast,{...stun,kind:'death'},stun)).toBeNull();
    expect(check(cast,stun,{...stun,kind:'revive'})).toBeNull();
    expect(check(cast,{...cast,ref:'other'},stun)).toBeNull();
    expect(check(bkb,{...bkb,ref:'other'},immune)).toBeNull();
    expect(check(cast,stun,{...stun,ref:'other'})).toBeNull();
    for (const seat of [cast.actor,cast.target]) {
      const heroes=board.heroes.map((h,i)=>i===seat ? {...h,singleBody:undefined} : h);
      expect(sameTimeEffect({...board,heroes},cast)).toBeNull();
    }
  });
  it('never extends a question clip past the film, guesses a hero or invents entries in a gap',()=>{
    const at={time:board.from,focus:'beastmaster'};
    expect(questionExcerpt({...board,events:[]},at)).toEqual({range:{from:board.from,to:board.from+5},rows:[]});
    expect(questionExcerpt(board,{...at,time:board.to})?.range).toEqual({from:board.to-5,to:board.to});
    for (const time of [NaN,-Infinity,board.from-1,board.to+1]) expect(questionExcerpt(board,{...at,time})).toBeNull();
    expect(questionExcerpt(board,{...at,focus:'unknown'})).toBeNull();
  });
  it('uses the recorded player and selected hero at one second, never interpolated movement or the next sample',()=>{
    const pa=board.heroes.findIndex(h=>h.hero==='phantom_assassin');
    const me=board.heroes.findIndex(h=>h.side==='me');
    const sky=board.heroes.findIndex(h=>h.hero==='skywrath_mage');
    expect(distanceFromPlayer(board,me,1505.9)).toBeNull();
    expect(distanceFromPlayer(board,sky,1505.9)).toBe(507);
    expect(distanceFromPlayer(board,sky,1506)).toBe(540);
    expect(distanceFromPlayer(board,pa,1516.99)).toBe(11611);
    expect(distanceFromPlayer(board,pa,1517)).toBe(2012);
    expect(distanceFromPlayer(board,pa,1647.4)).toBe(812);
    expect(distanceFromPlayer(board,pa,board.to+1)).toBeNull();
    for (const i of [pa,me]) {
      const copy=structuredClone(board);
      const u=copy.heroes[i];
      delete u.singleBody;
      expect(distanceFromPlayer(copy,pa,1505.9)).toBeNull();
      u.singleBody=true;
      const k=1505-board.from;
      for(const alive of [null,0]) {
        u.samples[k]![2]=alive;
        expect(distanceFromPlayer(copy,pa,1505.9)).toBeNull();
      }
      u.samples[k]=null;
      expect(distanceFromPlayer(copy,pa,1505.9)).toBeNull();
      copy.events=[{kind:'death',t:1516.3,target:i,ref:'log:death:1'}];
      expect(distanceFromPlayer(copy,pa,1516.2)).toBe(11611);
      expect(distanceFromPlayer(copy,pa,1516.3)).toBeNull();
    }
  });
  it('indexes recorded events before a review, without deriving missing casts, kills or deaths',()=>{
    const me=board.heroes.findIndex(h=>h.side==='me');
    const get=(b:Playback)=>Object.fromEntries(replayMoments(b).map(({k,rows})=>[k,rows]));
    const events=get(board);
    expect(events.ultimates).toContainEqual(expect.objectContaining({actor:me,t:1647.4,key:'beastmaster_primal_roar'}));
    expect(events.ultimates).toEqual(board.events.filter(e=>e.actor===me && e.kind==='cast' && e.key==='beastmaster_primal_roar'));
    expect(events.deaths).toEqual(board.events.filter(e=>e.kind==='death' && e.target===me));
    expect(events.kills).toEqual(board.events.filter(e=>e.kind==='death' && e.actor===me && e.target!=null && board.heroes[e.target]?.side==='enemy'));
    expect(events.buildings).toEqual(board.events.filter(e=>e.kind==='building'));
    const blanks=get({...board,heroes:board.heroes.map(h=>({...h,abilities:null})),events:board.events.map(e=>({...e,target:null}))});
    expect(blanks.ultimates).toBeUndefined();
    expect(blanks.kills).toBeUndefined();
    expect(blanks.deaths).toBeUndefined();
    expect(replayMoments({...board,events:[]})).toEqual([]);
  });
  it('cuts at the ancient and reports the match from the selected hero’s side',()=>{
    expect(board).toMatchObject({status:'ok',me:'beastmaster',home:'northeast',from:0,end:'ancient',interval:1});
    expect(board.to).toBeGreaterThanOrEqual(2551);
    expect(board.to).toBeLessThan(2552);
    expect(board.heroes).toHaveLength(10);
    expect(board.heroes.filter(u=>u.side==='ally')).toHaveLength(4);
    expect(board.heroes.filter(u=>u.side==='enemy')).toHaveLength(5);
    expect(board.heroes[1]).toMatchObject({hero:'phantom_assassin',side:'enemy'});
    expect(board.heroes[6]).toMatchObject({hero:'beastmaster',side:'me'});
    expect(towerBearings(board)).toContainEqual(expect.objectContaining({lane:'top',side:'enemy',down:1505.9}));
    expect(sampleAt(board,6,board.to+1)).toBeNull();
    expect(board.names.beastmaster).toBe('兽王');
    expect(JSON.stringify(board)).not.toMatch(/account_id|steam_id|personaname|chat_logs|chat_wheel|api_key/i);
  });
  it('uses the observed cooldown, never the time to a future reset, sale or recording cutoff',()=>{
    expect(cooldownAt([[35,39,60]],38)).toEqual({cooling:true,seconds:57});
    expect(cooldownAt([[35,39]],38)).toEqual({cooling:true,seconds:null});
    expect(cooldownAt([[35,39,60]],39)).toEqual({cooling:false});
    expect(cooldownAt(null,39)).toBeNull();
    const bkb=(b:Playback)=>b.heroes[5].items?.find(a=>a.key==='item_black_king_bar')!;
    expect(cooldownAt(bkb(board).cd,2350)).toEqual({cooling:true,seconds:11});
    const sparse=read();
    delete sparse.items[5].item_black_king_bar.cd;
    expect(bkb(project(sparse)).cd).toBeNull();
  });
  it('respects original log order and the chosen cast at the same tenth of a second', () => {
    const at = board.events.filter(e => e.t === 1647.4);
    expect(at.map(e => e.ref)).toEqual(['log:item_use:713', 'log:cast:1081', 'log:effect:197']);
    expect(eventAt(board,1647.4)?.ref).toBe('log:cast:1081');
    expect(activeLink(board,1647.4,'log:effect:197')).toBeNull();
    for (const ref of ['log:cast:834','log:cast:835']) {
      const event = eventAt(board,1318.7,ref);
      expect(event?.ref).toBe(ref);
      expect(activeLink(board,1318.7,ref)).toBe(event);
      expect(eventAt(board,1318.6,ref)?.ref).not.toBe(ref);
    }
    expect(shareReplay('https://dota2.ai',board,'zh',null)).toBe('https://dota2.ai/r/9100904020?hero=beastmaster&lang=zh');
  });
  it('does not keep showing a live hero for the rest of an exact-second death', () => {
    expect(positionAt(board, 6, 662.9)).not.toBeNull();
    expect(healthRatio(board, 6, 662.9)).toBeGreaterThan(0);
    for (const t of [663, 663.9]) {
      expect(positionAt(board, 6, t)).toBeNull();
      expect(healthRatio(board, 6, t)).toBeNull();
    }
  });
  it('separates the first hit from the exact fall of the same cited tower',()=>{
    const ref='sieges:beastmaster:7';
    const event=eventAt(board,1505.9,ref)!;
    expect(event).toMatchObject({ref:'log:building:5',cite:ref,kind:'building',side:'enemy',key:'tower2',pushFrom:1500});
    const pause=(cue:string,at='25:00',refs=[ref],film=board)=>{
      const evidence=[{clock:at,refs,fact:'推塔'}];
      const review={hero:board.me,match_id:9100904020,story:[{title:'塔倒了',detail:'先走',clock:cue,evidence}]};
      return coachStops(review as any,film)[0]?.t;
    };
    expect(pause('25:05')).toBe(1505.9);
    expect(pause('25:00')).toBe(1500);
    expect(pause('25:06')).toBe(1500);
    expect(pause('25:05','25:01')).toBe(1501);
    expect(pause('25:05','25:00',['state:beastmaster:1500',ref])).toBe(1500);
    expect(pause('25:05','25:00',[ref],{...board,events:[...board.events,event]})).toBe(1500);
    expect(shareReplay('https://dota2.ai',board,'zh',1505.9,ref)).toContain('event=log%3Abuilding%3A5');
    expect(board.events.filter(e=>e.key==='tower4').every(e=>!e.cite)).toBe(true);
    const older=read();delete older.damage;
    expect(pause('25:05','25:00',[ref],project(older))).toBe(1500);
    const duplicate=read();duplicate.buildings.push([...duplicate.buildings[5]]);
    expect(pause('25:05','25:00',[ref],project(duplicate))).toBe(1500);
    duplicate.buildings.at(-1)[0]=1505.8;
    expect(pause('25:05','25:00',[ref],project(duplicate))).toBe(1500);
    duplicate.buildings.reverse();
    expect(pause('25:05','25:00',[ref],project(duplicate))).toBe(1500);
    const instant={...board,events:[{...event,t:1500.9}]};
    expect(pause('25:05','25:00',[ref],instant)).toBe(1500);
    expect(pause('','25:00',[ref],instant)).toBe(1500);
    expect(pause('25:00','25:00',[ref],instant)).toBe(1500.9);
  });
  it('separates the push clock, the named fall and the first death in a cited timeline',()=>{
    const siege='sieges:beastmaster:7', fight='fights:beastmaster:9';
    const first={clock:'25:00',refs:[siege,'state:beastmaster:1505'],fact:'25:05 tower fell'};
    const next={clock:'25:00',refs:['timeline:1500-1560',fight],fact:'25:25 first death'};
    const story={clock:'25:00',title:'25:05 Take the tower',detail:'25:25 your support died',evidence:[first,next]};
    const stops=(change:Partial<typeof story>={},film=board)=>coachStops({
      match_id:9100904020,hero:film.me,story:[{...story,...change}],
    } as DeepReview,film);
    const chapter=stops();
    expect(chapter[0]).toMatchObject({t:1505.9,pair:{cue:{ref:'log:building:5'},primary:{ref:'log:death:51'}}});
    expect(proseTarget(chapter,board,1525,0)).toEqual({index:0,time:1525.5,ref:'log:death:51'});
    expect(linkedStop(chapter,board,1525.5,'log:death:51')).toBe(0);
    expect(proseTarget(chapter,board,1500,0)).toEqual({index:0,time:1500,ref:'clock'});
    expect(evidenceTime(first,board)).toBe(1500);
    expect(next.refs[0]).toBe('timeline:1500-1560');
    for(const title of ['25:05拿塔','Torre a las 25:05','Башня в 25:05']) expect(stops({title})[0].t).toBe(1505.9);
    for(const title of ['25:05–25:25','25:06','25:05.9','https://example.org/25:05','']) expect(stops({title})[0].t).toBe(1500);
    expect(stops({clock:'25:01'})[0].t).toBe(1500);
    expect(stops({evidence:[{...first,fact:'Took a tower'}]})[0].t).toBe(1500);
    const ward='cast:venomancer:plague_ward:122';
    for(const evidence of [[first,next,{refs:[ward],clock:'25:05',fact:'25:05 Plague Ward'}],
      [{...first,refs:[...first.refs,ward]},next]]) {
      const competing=stops({title:'25:05 Plague Ward',evidence});
      expect(competing[0].t).toBe(1500);
      expect(proseTarget(competing,board,1505,0)).toEqual({index:0,time:1505,ref:'clock'});
    }
    const building=board.events.find(e=>e.ref==='log:building:5')!;
    for(const events of [board.events.filter(e=>e!==building),[...board.events,building],
      board.events.map(e=>e===building?{...building,pushFrom:undefined}:e)]) {
      expect(stops({},{...board,events})[0].t).toBe(1500);
    }
    for(const other of [{...next,refs:[next.refs[0]]},{...next,clock:'25:01'},{...next,fact:'fight'},
      {...next,refs:['timeline:1500-1525',fight]},{...next,refs:['timeline:1500-1560','fights:sven:9']},
      {...next,refs:[...next.refs,'log:cast:1015']}]) {
      const ch=stops({evidence:[first,other]});
      expect(ch[0].t).toBe(1505.9);
      expect(ch[0].pair).toBeUndefined();
      expect(proseTarget(ch,board,1525,0)).toEqual({index:0,time:1525,ref:'clock'});
    }
    expect(stops({detail:'you lost a hero'})[0].pair).toBeUndefined();
    const death=board.events.find(e=>e.ref==='log:death:51')!;
    expect(stops({},{...board,events:[...board.events,death]})[0].pair).toBeUndefined();
    // A second siege citation can also supply the earlier precision to a fight-first chapter.
    const mixed=stops({clock:'25:05',evidence:[{...next,refs:[fight],clock:'25:25'},first]});
    expect(mixed[0]).toMatchObject({t:1505.9,pair:{primary:{ref:'log:death:51'}}});
    const finding={title:'Why it mattered',claim:'25:05 tower fell. 25:25 Undying died.',evidence:[first,next]};
    const both=(evidence=[first,next].map(e=>({...e})))=>coachStops({
      match_id:9100904020,hero:board.me,story:[story],findings:[{...finding,evidence}],
    } as DeepReview,board);
    expect(both()).toHaveLength(1);
    expect(both()[0].anchors).toHaveLength(2);
    expect(both([{...first,fact:'push'},next]).map(s=>s.t)).toEqual([1505.9,1500]);
    // Same building but no fight in the finding cannot borrow that death.
    expect(both([first]).map(s=>s.pair?.primary.t)).toEqual([1525.5,undefined]);
  });
  it('shares the exact fall across the building log, farm report and allies, without swapping sides',()=>{
    const at=(ref:string,clock='25:05',film=board)=>evidenceTime({refs:[ref],clock,fact:'天辉上路二塔'},film);
    for(const ref of ['building:goodguys_tower2_top','farm:beastmaster:b4','farm:sven:b4']) {
      expect(at(ref)).toBe(1505.9);
      expect(eventAt(board,1505.9,ref)).toMatchObject({ref:'log:building:5',row:51194});
      expect(shareReplay('https://dota2.ai',board,'zh',1505.9,ref)).toContain('event=log%3Abuilding%3A5');
      expect(at(ref,'25:04')).toBe(1504);
    }
    const evidence=[{clock:'25:05',refs:['farm:beastmaster:b4'],fact:'上路二塔'}];
    const review={hero:'beastmaster',match_id:9100904020,story:[{title:'塔倒了',detail:'撤',evidence}]};
    expect(coachStops(review as any,board)[0].t).toBe(1505.9);
    expect(at('farm:axe:b4')).toBe(1505);
    expect(at('farm:axe:b4','31:35')).toBe(1895.4);
    for (const ref of ['farm:beastmaster:w4','farm:beastmaster:4','farm:unknown:b4','building:badguys_tower2_top']) {
      expect(at(ref)).toBe(1505);
    }
    const tower=board.events.find(e=>e.ref==='log:building:5')!;
    const duplicated={...board,events:[...board.events,{...tower,t:1505.8}]};
    expect(at('farm:beastmaster:b4','25:05',duplicated)).toBe(1505);
    const twice=read();twice.buildings.push([...twice.buildings[5]]);
    const film=project(twice);
    expect(at('building:goodguys_tower2_top','25:05',film)).toBe(1505);
    expect(at('farm:beastmaster:b4','25:05',film)).toBe(1505);
    expect(board.events.filter(e=>e.key==='tower4').map(e=>e.aliases)).toEqual([undefined,undefined]);
    expect(board.events.find(e=>e.key==='fort')?.aliases).toContain('farm:axe:b18');
    const partial=read();partial.buildings.splice(1,0,null);
    const sparse=project(partial);
    expect(at('farm:beastmaster:b4','25:05',sparse)).toBe(1505);
    expect(at('building:goodguys_tower2_top','25:05',sparse)).toBe(1505.9);
  });
  it('links a fight to its first real death only if unambiguous, preserving other clocks',()=>{
    const at=(ref:string,clock='25:25',film=board)=>evidenceTime({refs:[ref],clock,fact:'尸王阵亡'},film);
    for (const ref of ['fight:9','fights:beastmaster:9','fights:axe:9','death:undying:8','log:death:51']) {
      expect(at(ref)).toBe(1525.5);
      expect(at(ref,'25:10')).toBe(1510);
      expect(eventAt(board,1525.5,ref)).toMatchObject({ref:'log:death:51',row:52644});
      expect(at(ref,'25:27')).toBe(1527);
    }
    expect(at('fight:8')).toBe(1525);
    expect(at('fights:unknown:9')).toBe(1525);
    const tie=read();tie.deaths[52][0]=tie.deaths[51][0];
    const film=project(tie);
    expect(at('fight:9','25:25',film)).toBe(1525);
    expect(at('death:undying:8','25:25',film)).toBe(1525.5);
  });
  it('keeps unrelated logs playable without renumbering casts or guessing deaths across an invalid row',()=>{
    const corrupt=read();
    corrupt.casts.splice(3,0,null);
    corrupt.deaths.splice(3,0,null);
    const film=project(corrupt);
    expect(film.events.find(e=>e.ref==='log:cast:836')).toMatchObject({t:1318.7,kind:'cast'});
    expect(film.events.some(e=>e.kind==='cast' && e.cite)).toBe(false);
    expect(film.gaps).toContain('deaths');
    expect(film.events.some(e=>e.kind==='death'||e.kind==='revive')).toBe(false);
    expect(film.events.find(e=>e.ref==='log:building:5')?.aliases).toContain('farm:beastmaster:b4');
  });
  it('distinguishes Aegis from a spell cast on the same tenth before loading any evidence',()=>{
    const ref='resurrection:phantom_assassin:1';
    expect(evidenceTime({refs:[ref],clock:'36:43',fact:'不朽盾'},board)).toBe(2203.2);
    expect(eventAt(board,2203.2,ref)).toMatchObject({kind:'revive',row:80889,ref:'log:death:78'});
    expect(eventAt(board,2203.2,'log:cast:1517')).toMatchObject({kind:'cast',row:80891,ref:'log:cast:1517'});
    expect(shareReplay('https://dota2.ai',board,'zh',2203.2,ref)).toContain('event=log%3Adeath%3A78');
  });
  it.each(['alive','y','x'])('keeps historical siege ordinals when hitters lack %s samples', (field) => {
    const t = read();
    for (const i of [6, 8]) t.states[i][field].fill(null, 1497, 1509);
    const ref = 'sieges:beastmaster:7', hero = 'beastmaster', lang = 'zh';
    const row = resolveRef(t, ref, { hero, lang })!.record as any;
    const film = project(t), e = film.events.find(ev => ev.cite === ref);
    if (field === 'x') {
      // These pushes were never indexed in the old reader.
      expect(row).toMatchObject({ building: 'badguys_tower1_top', fell_at: '25:59' });
      expect(e).toMatchObject({ ref:'log:building:6', t:1559.4 });
    } else {
      expect(row).toMatchObject({ building: 'goodguys_tower2_top', fell_at: '25:05',
        owners_near_count:null, hitting_minus_owners_near:null, positions_from_me_at_fall:null });
      expect(e).toMatchObject({ ref:'log:building:5', t:1505.9 });
    }
  });
  it('keeps the raw building log usable when a siege lookup cannot read the trace',()=>{
    for (const field of ['x','y','alive','mana','hp','max_hp','level','damage','buildings']) {
      const sparse=read();
      if (field==='damage'||field==='buildings') sparse[field].splice(6,0,null);
      else delete sparse.states[6][field];
      const projected=project(sparse);
      expect(projected.status,field).toBe('ok');
      expect(projected.to,field).toBe(board.to);
      expect(projected.events.filter(e=>e.kind==='building'),field).toHaveLength(board.events.filter(e=>e.kind==='building').length);
      const tower=projected.events.find(e=>e.ref==='log:building:5');
      expect(tower,field).toMatchObject({kind:'building',t:1505.9,key:'tower2'});
      expect(tower?.cite,field).toBeUndefined();
      expect(tower?.pushFrom,field).toBeUndefined();
      if (field !== 'buildings') expect(tower?.aliases,field).toContain('farm:beastmaster:b4');
    }
  });
  it('follows an audited cast through the same tenth and row as its raw log citation',()=>{
    const ref='cast:skywrath_mage:arcane_bolt:138';
    expect(eventAt(board,2163,ref)).toMatchObject({ref:'log:cast:1488',row:79079,cite:ref});
    expect(activeLink(board,2163,ref)).toBe(activeLink(board,2163,'log:cast:1488'));
    const roar='cast:beastmaster:primal_roar:6';
    expect(evidenceTime({clock:'27:27',refs:[roar],fact:'A'},board)).toBe(1647.4);
    expect(eventAt(board,1647.4,roar)?.ref).toBe('log:cast:1081');
    expect(evidenceTime({clock:'27:26',refs:[roar],fact:'B'},board)).toBe(1646);
  });
  it('separates the cast, the sampled state and the next recorded hit',()=>{
    const e=board.events[eventIndex(board.events,1647.4)];
    expect(e.t).toBe(1647.4);
    expect(activeLink(board,1647.4)).toMatchObject({ref:'log:cast:1081',actor:6,target:1,key:'beastmaster_primal_roar'});
    expect(activeControl(board.heroes[1],1647.4)).not.toContain('stunned');
    expect(activeControl(board.heroes[1],1647.5)).toContain('stunned');
    expect(activeControl(board.heroes[1],1650.9)).not.toContain('stunned');
    expect(board.events.find(e=>e.ref==='log:item_use:722')).toMatchObject({actor:5,t:1653});
    expect(board.events.find(e=>e.ref==='log:effect:358')).toMatchObject({actor:1,target:6,t:2516.3});
    expect(continuous(board,1,1651)).toBe(false);
    expect(continuous(board,5,1653)).toBe(false);
    expect(positionAt(board,8,1653.3)).toBeNull();
    expect(healthRatio(board,8,1653.3)).toBeNull();
    expect(eventIndex(board.events,-1)).toBe(-1);
  });
  it('shows the impact timestamp before a sampled flag catches up and withdraws it without the log',()=>{
    expect(impactAt(board,1,1647.2)).toBeNull();
    expect(impactAt(board,1,1647.3)).toEqual({t:1647.3,kind:'debuff_immune'});
    expect(impactAt(board,1,1647.4)).toEqual({t:1647.4,kind:'stunned'});
    expect(impactAt(board,1,1647.5)).toBeNull();
    expect(impactAt(board,6,2516.3)).toEqual({t:2516.3,kind:'bash'});
    expect(impactAt(board,6,2516.5)).toBeNull();
    expect(board.heroes.flatMap(h=>h.abilities ?? []).map(a=>a.key)).not.toContain('ability_lamp_use');
    const trace=read();
    delete trace.modifiers;
    const sparse=project(trace);
    expect(impactAt(sparse,6,2516.3)).toBeNull();
    expect(impactAt(sparse,1,1647.4)).toBeNull();
  });
  it('does not bridge missing locations, unobserved ends, or manufacture a zero',()=>{
    const trace=read(), i=6;
    const k=1506-trace.t0;
    trace.states[i].x[k]=null;
    trace.states[i].hp[k+1]=null;
    trace.controls[i]={stunned:[[1506,1512,'unobserved_end']]};
    delete trace.controls[1];
    delete trace.items[i];
    delete trace.buildings;
    const sparse=project(trace);
    expect(sparse.end).toBe('last_sample');
    expect(sparse.gaps).toContain('buildings');
    expect(towerBearings(sparse).every(t=>t.down===null)).toBe(true);
    expect(sparse.heroes[i].items).toBeNull();
    expect(sparse.heroes[i].controls).toEqual([]);
    expect(activeControl(sparse.heroes[1],1506)).toBeNull();
    expect(positionAt(sparse,i,1506.7)).toBeNull();
    expect(continuous(sparse,i,1505)).toBe(false);
    expect(continuous(sparse,i,1506)).toBe(false);
    expect(healthRatio(sparse,i,1507)).toBeNull();
    trace.states=[];
    expect(project(trace).status).toBe('no_positions');
  });
  it('uses only a matching verified first reference for fractional seconds',()=>{
    const evidence={fact:'A',clock:'25:19',refs:['log:cast:1002','log:effect:180']};
    expect(evidenceTime(evidence,board)).toBe(1519.8);
    expect(evidenceTime({...evidence,clock:'25:18'},board)).toBe(1518);
    expect(evidenceTime({...evidence,clock:'-1:01'},board)).toBeNull();
    expect(sequenceOf([evidence],board,1519.8).map(e=>e.t)).toEqual([1519.8,1520.1]);
    const review={match_id:9100904020,hero:'beastmaster',story:[
      {title:'A',detail:'a',clock:'32:21',evidence:[evidence]},
      {title:'B',detail:'b',evidence:[{fact:'no ref',clock:'05:30',refs:[]}]},
      {title:'C',detail:'c',evidence:[{fact:'second',clock:'25:06',refs:['state:beastmaster:1506']}]},
    ]} as unknown as DeepReview;
    const stops=coachStops(review,board);
    expect(stops.map(s=>s.t)).toEqual([1519.8,1506]);
    const total={fact:'all casts',refs:['audit:beastmaster:primal_roar']};
    const mixed=coachStops({...review,story:[{title:'later',detail:'target',evidence:[total,evidence]}]},board);
    expect(pauseRecords(mixed[0])).toEqual([evidence,total]);
    expect(mixed[0]).toMatchObject({t:1519.8,anchors:[evidence],evidence:[total,evidence]});
    expect(groupMarks(stops,320,0,board.to)).toEqual([{at:1506,marks:[1,0]}]);
    expect(coachStops({...review,match_id:9100904021},board)).toEqual([]);
    expect(coachStops({...review,source_mode:'opendota_parsed_only'},board)).toEqual([]);
    expect(coachStops({...review,hero:'axe'},board)).toEqual([]);
  });
  it('requires two distinct log records for a chapter that opens on a second citation',()=>{
    const death='fights:beastmaster:9', siege='sieges:beastmaster:7';
    const action=(refs:string[],clock='25:05',at='25:25',film=board)=>{
      const review={match_id:9100904020,hero:board.me,story:[
        {clock,title:'Take the tower',detail:'and leave',evidence:[{refs,fact:'The fight followed',clock:at}]},
      ]} as DeepReview;
      return coachStops(review,film)[0];
    };
    expect(action([death,siege])).toMatchObject({t:1505.9,pair:{cue:{ref:'log:building:5'}}});
    expect(action([death,'log:cast:986'])).toMatchObject({t:1505.5,pair:{cue:{ref:'log:cast:986'}}});
    const chapters=[action([death,siege]),action(['log:cast:986'],'25:05','25:05')];
    expect(proseTarget(chapters,board,1505,0)).toEqual({index:0,time:1505.9,ref:'log:building:5'});
    expect(proseTarget(chapters,board,1505,1)).toEqual({index:1,time:1505.5,ref:'log:cast:986'});
    expect(proseTarget(chapters,board,1505)).toEqual({index:-1,time:1505,ref:'clock'});
    expect(proseTarget(chapters,board,1525,0)).toEqual({index:0,time:1525.5,ref:'log:death:51'});
    expect(proseTarget(chapters,board,1525)).toEqual({index:0,time:1525.5,ref:'log:death:51'});
    const conflict=[action([death,siege,'log:cast:986']),chapters[1]];
    expect(proseTarget(conflict,board,1505,0)).toEqual({index:0,time:1505,ref:'clock'});
    const separate=coachStops({match_id:9100904020,hero:board.me,story:[{
      title:'Leave after the tower',detail:'Fall then death',clock:'25:05',evidence:[
        {clock:'25:25',refs:[death],fact:'First death'},
        {clock:'25:05',refs:['farm:beastmaster:b4'],fact:'Tower fell'},
      ],
    }]} as DeepReview,board);
    expect(separate[0]).toMatchObject({t:1505.9,pair:{primary:{t:1525.5}}});
    expect(action([death,siege,'log:cast:986']).t).toBe(1525.5);
    expect(action([death,'timeline:1495-1555']).t).toBe(1525.5);
    expect(action([death,siege],'25:05–25:17').t).toBe(1525.5);
    expect(action([death,siege],'25:04').t).toBe(1525.5);
    expect(action([death,siege],'25:05','25:24').t).toBe(1524);
    expect(action(['state:beastmaster:1525',siege]).t).toBe(1525);
    const events=board.events.filter(e=>e.ref!=='log:building:5');
    expect(action([death,siege],'25:05','25:25',{...board,events}).t).toBe(1525.5);
    const doubled=[...board.events,board.events.find(e=>e.ref==='log:building:5')!];
    expect(action([death,siege],'25:05','25:25',{...board,events:doubled}).t).toBe(1525.5);
  });
  it('starts at a cited timeline cue only with an actual event inside that first range',()=>{
    const cue=(clock:string, refs=['timeline:1500-1530'], anchor='25:00')=>{
      const review = {match_id:9100904020,hero:'beastmaster',story:[
        {title:'Pause',detail:'Look here',clock,evidence:[{fact:'window',clock:anchor,refs}]},
      ]} as unknown as DeepReview;
      return coachStops(review, {...board,events:[
        {t:1519.1,ref:'log:death:2',kind:'death'}, {t:1519.8,ref:'log:death:3',kind:'death'},
      ]})[0]?.t;
    };
    expect(cue('25:19')).toBe(1519);
    expect(cue('25:19–25:22')).toBe(1500);
    expect(cue('25:18')).toBe(1500);
    expect(cue('25:19',['timeline:1500-1519'])).toBe(1500);
    expect(cue('25:19',['state:beastmaster:1500','timeline:1500-1530'])).toBe(1500);
    expect(cue('25:19',undefined,'25:02')).toBe(1502);
    expect(cue('25:19',undefined,'')).toBeUndefined();
  });
  it('plays one game second per real second and shares a game clock, never question text',()=>{
    const shot:Shot={time:1646.4,playing:true,rate:1,stop:null,inspect:false,mode:'map',camera:defaultCamera,focus:6};
    expect(advance(shot,1000,board.to).time).toBeCloseTo(1647.4);
    expect(advance({...shot,rate:4},500,1647.4)).toMatchObject({playing:false,time:1647.4});
    expect(advance({...shot,playing:false},3000,board.to).time).toBe(shot.time);
    expect(fmt(1647.4,true)).toBe('27:27.4');
    expect(parseClock('27:27.4')).toBe(1647.4);
    expect(parseClock('27:60')).toBeNull();
    expect(shareReplay('https://dota2.ai',board,'zh',1647.4)).toBe('https://dota2.ai/r/9100904020?hero=beastmaster&lang=zh&t=1647.4');
  });
  it('uses verified events to restore commentary, preferring the exact pause and never snapping adjacent frames',()=>{
    const stops=[
      {t:1829,title:'Call',detail:'',evidence:[{refs:['log:cast:1253'],fact:'jump',clock:'30:32'}]},
      {t:1833,title:'After',detail:'',evidence:[{refs:['log:death:63'],fact:'kill',clock:'30:33'}]},
    ];
    expect(linkedStop(stops,board,1832.9)).toBe(0);
    expect(linkedStop(stops,board,1832.8)).toBe(-1);
    expect(linkedStop(stops,board,1833.7)).toBe(1);
    expect(linkedStop([...stops,{...stops[0],t:1832.9}],board,1832.9)).toBe(2);
    expect(linkedStop([{...stops[0],t:1506}],board,1832.9)).toBe(-1);
  });
  it('takes a clock on desktop or a short keypad entry on mobile, within this recording only',()=>{
    for (const input of ['27:27.4','2727.4','２７：２７．４','2727,4']) expect(readClock(input,0,2551.3)).toBe(1647.4);
    expect(readClock('439',0,2551.3)).toBe(279);
    for (const input of ['-', '0:80', '42:31.4', '43:00', '2760', '00:02']) expect(readClock(input,3,2551.3)).toBeNull();
  });
  it('never silently joins recordings split at a pause or outside the trace',()=>{
    const b={...board,clip_windows:[[1501,1518],[1518,1528],[2510,2600]] as [number,number][]};
    expect(clipFor(board,1519.8)).toBeNull();
    expect(clipFor(b,1519.8,{from:1512,to:1526})).toBeNull();
    expect(clipFor(b,1519.8)).toEqual({from:1518,to:1528});
    expect(clipFor(b,2549)?.to).toBe(board.to);
    expect(clipFor(b,2559)).toBeNull();
  });
});
