import {describe,expect,it} from 'vitest';
import {waveSample,waveTrack,farmTrack} from '../../lib/agent/waveFacts.js';
import {waveMarkers,frontsAt,laneCount,farmNear} from './waves';
import type {Playback,Harvest} from './playback';

describe('front cluster location and whole-lane population',()=>{
  const t={t0:-1,waves:{top:[null,[[100,150,8],0],null],bot:[null,[[5,6,0],[5,6,11]]]}};
  const a=[[100,150,8],0,null,null,null,[5,6,11]];
  const b={from:0,to:2,half:8000,home:'southwest',fronts:[a,null,null]} as Playback;
  it('preserves surveyed zero, swaps only sides, and keeps no observation distinct',()=>{
    expect(waveSample(t,0)).toEqual(a);
    expect(waveSample(t,0,3)).toEqual([0,[100,150,8],null,null,[5,6,11],null]);
    expect(waveSample(t,0,4)).toBeNull();
    expect(waveTrack(t,-1,3,2)).toEqual([null,a,null]);
    expect(waveTrack({...t,waves:null},0,3,2)).toBeNull();
    expect(waveSample({...t,waves:{top:[null,[0,0]]}},0)).toEqual([0,0,null,null,null,null]);
    expect(frontsAt(b,.99)?.map(laneCount)).toEqual([8,0,null,null,null,11]);
    expect(waveMarkers(b,0)).toEqual([
      {x:100,y:150,count:8,ally:true,lane:'top_lane',slot:0,sw:true},
      {x:5,y:6,count:11,ally:false,lane:'bot_lane',slot:5,sw:false},
    ]);
    expect(waveMarkers({...b,home:'northeast'},0).map(r=>r.sw)).toEqual([false,true]);
    expect(waveMarkers({...b,fronts:undefined},0)).toEqual([]);
    expect(waveMarkers({...b,half:120},0).map(r=>r.slot)).toEqual([5]);
    for(const s of [-1,1,1.1,2,9,NaN])expect(frontsAt(b,s)).toBeNull();
  });
  it('filters credited hits by seat, retaining ties, denies and unresolved creeps without future knowledge',()=>{
    const trace={names:['npc_a','npc_b'],heroes:[{npc:'npc_b'},{npc:'npc_a'}],
      creep_kills:[[2,0,'n'],[30,1,'d'],[30.1,0,'l'],[1,1,'l'],[2,1,'n'],[32,1,'u'],[32.1,1,'l'],[32,1,'n']]};
    const rows=farmTrack(trace,0,33) as Harvest[];
    expect(farmNear(rows,32,0)).toEqual([[2,0,'n',4],[30,0,'d',1],[32,0,'u',5],[32,0,'n',7]]);
    expect(farmNear(rows,32.1,1)).toEqual([[30.1,1,'l',2]]);
    expect(farmNear(rows,0,1)).toBeNull();
    expect(farmNear(undefined,2,0)).toBeNull();
    expect(farmTrack({...trace,creep_kills:null},0,33)).toBeNull();
    expect(farmTrack({...trace,names:['npc_a']},0,33)).toBeNull();
    expect(farmTrack({...trace,heroes:[trace.heroes[0],trace.heroes[0]]},0,33)).toBeNull();
  });
});
