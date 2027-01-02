import { describe, expect, it } from 'vitest';
import { cueEvent, cueWindow, matchesReading, type Excerpt } from './cues';
import type { Playback } from '../studio/playback';

const r = {
  hero:'tidehunter',match:9184640052,seat:4,version:1,snapshot:'current',
  cut:{match:9184640052,clock:'9:25',at:565.6},
  cues:{'9:25':[[565.5,'death','night_stalker','windrunner'],[565.6,'cast','tidehunter','tidehunter_ravage',null]],
    '0:00':[[.1,'hold','item_quelling_blade']]},
  game:{end:1210, keys:['a','b','c','windrunner','tidehunter','d','e','f','night_stalker','g'],
    frames:Object.fromEntries([0,1,2,3,4,561,562,563,564,565,566,567,568,569].map(t=>[t,Array(10).fill(null)]))},
} as unknown as Excerpt;
const cast={ref:'log:cast:270',kind:'cast',actor:4,t:565.6,key:'tidehunter_ravage'} as const;
const board = {
  heroes:r.game.keys.map(hero=>({hero})), me:'tidehunter',
  events:[{ref:'log:death:16',kind:'death',actor:8,t:565.5,target:3},cast,
    {ref:'log:item_use:222',kind:'item',actor:8,t:565.8,key:'item_phase_boots'}],
} as Playback;

describe('public diagram boundaries',()=>{
  it('binds an episode to its release, match, hero, focus and actual tenth',()=>{
    const fits=(v:Excerpt)=>matchesReading(v,r.hero,r.snapshot,r.match,r.cut.clock);
    expect(fits(r)).toBe(true);
    for(const change of [{match:1},{snapshot:'old'},{hero:'slark'},{seat:5},{cut:{...r.cut,at:565.7}}]){
      expect(fits({...r,...change})).toBe(false);
    }
  });
  it('pins the exact cited action and rejects a different seat or ambiguous log entry',()=>{
    expect(cueWindow(r,'9:25')).toMatchObject({first:561,start:564.6,at:565.6,end:569,coached:true});
    const cue=r.cues['9:25'][1];
    expect(cueEvent(board,cue)?.ref).toBe(cast.ref);
    expect(cueEvent(board,[565.5,...cue.slice(1)] as typeof cue)).toBeNull();
    expect(cueEvent(board,[565.6,'cast','night_stalker',cast.key])).toBeNull();
    const duplicate={...cast,ref:'log:cast:271'};
    expect(cueEvent({...board,events:[...board.events,duplicate]},cue)).toBeNull();
  });
  it('never bridges an uncited clock, gap or unrecorded pre-horn lead-in',()=>{
    expect(cueWindow(r,'0:00')).toMatchObject({first:0,start:0,at:.1,end:4});
    expect(cueWindow(r,'9:26')).toBeNull();
    expect(cueWindow(r,'__proto__')).toBeNull();
    const frames={...r.game.frames};
    delete frames[564];
    expect(cueWindow({...r,game:{...r.game,frames}},'9:25')).toBeNull();
    frames[564]=Array(9).fill(null);
    expect(cueWindow({...r,game:{...r.game,frames}},'9:25')).toBeNull();
  });
});
