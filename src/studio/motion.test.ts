import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';
import { frameRecorder } from '../../packages/review-engine/src/trace/frames.js';
import { parsePlaybackQuery } from '../../lib/agent/httpContract.js';
import { playbackOf, playbackFrames } from '../../lib/agent/playback.js';
import { acceptMotion, observedFrame, replayTicks } from './motion';
import { healthRatio, positionAt, slotsAt, type Playback } from './playback';

describe('replay clock',()=>{
  it.each([30,60,90,120,144])('avoids accumulating fractional frame error at %i Hz',hz=>{
    const tick=replayTicks(13);
    const elapsed=Array.from({length:hz*10},(_,i)=>tick(13+Math.round(10000*(i+1)/hz)/10));
    expect(elapsed.filter(ms=>ms>0)).toHaveLength(300);
    expect(elapsed.reduce((s,ms)=>s+ms,0)).toBeCloseTo(10000,8);
  });
  it('uses one real delta after a stall and ignores a timestamp before the click',()=>{
    const tick=replayTicks(260);
    expect([230,277,294,295,904,905,927].map(tick)).toEqual([0,0,34,0,610,0,23]);
  });
});

const trace=()=>linkHeroNames(JSON.parse(gunzipSync(readFileSync(
  new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz',import.meta.url))).toString()));
function record() {
  const data=trace();
  const slot=data.heroes.findIndex((h:{key:string})=>h.key==='beastmaster');
  const capture=frameRecorder();
  const branch={slot:0,name:'item_branches',charges:0}, duplicate={...branch,slot:5};
  for (const [t,x,items] of [
    [29.75,0,[branch,duplicate,{...branch,slot:9}]], [30,10,[branch,duplicate]],
    [30.25,20,[branch,{...duplicate,slot:6}]], [30.5,30,null], [30.75,40,[]],
    [32,50,[branch,duplicate]], [32.25,4000,[branch,duplicate]], [32.5,4010,[branch,duplicate]],
  ] as const) capture.push({t,x,y:15,items,life_state:0,hp:x+12,max_hp:100,steam_id:'never'});
  data.frames=data.heroes.map((_:unknown,i:number)=>i===slot?capture.finish():null);
  const b=playbackOf(data,'beastmaster','zh') as Playback;
  b.events=[];
  const block=(n:number)=>playbackFrames(data,'beastmaster',n);
  return {b,block,slot};
}

describe('native replay windows and observed held slots',()=>{
  it('switches off motion or depth independently, leaving recorded gear and the ordinary board available',()=>{
    try {
      vi.stubEnv('DOTA2AI_REPLAY_3D','0');
      const depth=record();
      expect(depth.b.mapOnly).toBe(true);
      expect(depth.b.segmentSeconds).toBe(30);
      expect(depth.block(1).status).toBe('ok');
      vi.stubEnv('DOTA2AI_REPLAY_3D','1');
      vi.stubEnv('DOTA2AI_REPLAY_MOTION','0');
      const coarse=record();
      expect(coarse.b.mapOnly).toBeUndefined();
      expect(coarse.b.segmentSeconds).toBeUndefined();
      expect(coarse.block(1).status).toBe('no_frames');
      expect(coarse.b.heroes[coarse.slot].slots).toEqual(depth.b.heroes[depth.slot].slots);
      expect(coarse.b.facts).toEqual(depth.b.facts);
    } finally {vi.unstubAllEnvs();}
  });
  it('folds identical paused states without hiding conflicting bodies or inventory changes',()=>{
    const row={t:1070.133,x:12,y:35,level:9,hp:754,items:[{slot:1,name:'item_blink'}]};
    const recorder=frameRecorder();
    for(let i=0;i<=265;i++)recorder.push(row);
    recorder.push({...row,t:1070.4});
    expect(recorder.finish().samples).toHaveLength(2);
    expect(recorder.finish().inventory).toEqual([[1070.133,1070.401,[[1,'item_blink',null]]]]);
    for (const change of [{x:14},{hp:10},{items:[]},{t:1070}]) {
      const ambiguous=frameRecorder();
      ambiguous.push(row);ambiguous.push({...row,...change});
      expect(ambiguous.finish()).toEqual({samples:null,inventory:null});
    }
  });
  it('preserves duplicate items, known empties and unknown intervals in either direction',()=>{
    const {b,slot}=record();
    const hero=b.heroes[slot];
    const pair=[[0,'item_branches',0],[5,'item_branches',0]];
    expect(slotsAt(hero,29.74)).toBeNull();
    expect(slotsAt(hero,30.24)).toEqual(pair);
    expect(slotsAt(hero,30.25)?.[1][0]).toBe(6);
    expect(slotsAt(hero,30.5)).toBeNull();
    expect(slotsAt(hero,30.75)).toEqual([]);
    expect(slotsAt(hero,31.2)).toBeNull();
    expect(slotsAt(hero,30)).toEqual(pair);
    expect(slotsAt(hero,33)).toBeNull();
    expect(JSON.stringify(b)).not.toContain('never');
    const ambiguous=frameRecorder();
    ambiguous.push({t:1,x:2,y:1,items:[]});
    ambiguous.push({t:1,x:2,y:2,items:[]});
    expect(ambiguous.finish()).toEqual({inventory:null,samples:null});
  });
  it('spans segment edges, uses only prior HP and cuts motion on jumps, gaps, death and blinks',()=>{
    const {b,slot,block}=record();
    expect(acceptMotion(b,0,block(0))).toBe(true);
    expect(positionAt(b,slot,29.875)).toEqual([5,15]);
    expect(acceptMotion(b,1,block(1))).toBe(true);
    expect(positionAt(b,slot,30.125)).toEqual([15,15]);
    expect(healthRatio(b,slot,30.125)).toBe(.22);
    expect(positionAt(b,slot,30.8)).toBeNull();
    expect(positionAt(b,slot,32.2)).toEqual([50,15]);
    const changed:Playback={...b,events:[{kind:'item',key:'item_blink',ref:'blink',actor:slot,t:30.1},
      {kind:'death',t:30.5,target:slot,ref:'death'}]};
    acceptMotion(changed,1,block(1));
    expect(positionAt(changed,slot,30.125)).toEqual([10,15]);
    expect(positionAt(changed,slot,30.6)).toBeNull();
    expect(healthRatio(changed,slot,30.6)).toBeNull();
  });
  it('isolates boards and rejects malformed, misordered and cross-match windows',()=>{
    const {b,slot,block}=record();
    for(const bad of [{...block(1),me:'axe'},{...block(1),segment:0},{...block(1),match_id:'1'},
      {...block(1),heroes:block(1).heroes!.reverse()}]) expect(acceptMotion(b,1,bad)).toBe(false);
    const wrong=block(1);
    wrong.heroes![slot]!.samples.reverse();
    expect(acceptMotion(b,1,wrong)).toBe(false);
    expect(observedFrame(b,slot,30)).toBeUndefined();
    const legacy=playbackOf(trace(),'beastmaster') as Playback;
    expect(legacy.segmentSeconds).toBeUndefined();
    expect(slotsAt(legacy.heroes[slot],30)).toBeNull();
    expect(acceptMotion(legacy,1,block(1))).toBe(false);
    expect(block(2000)).toMatchObject({status:'no_frames'});
    expect(parsePlaybackQuery({hero:'axe',segment:'0'})).toMatchObject({segment:0});
    for (const segment of ['00','12x','-1','2880','1.5',['1','2']])
      expect(parsePlaybackQuery({hero:'axe',segment})).toMatchObject({error:{status:400}});
  });
});
