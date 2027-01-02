import {describe,it,expect} from 'vitest';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {linkHeroNames} from '../../packages/review-engine/src/trace/index.js';
import {playbackOf} from '../../lib/agent/playback.js';
import {beforeKill,lastReadings} from './beforeKill';
import {readingAt,type Playback,type ReplayEvent} from './playback';
import {acceptMotion} from './motion';

const t=linkHeroNames(JSON.parse(gunzipSync(readFileSync('packages/review-engine/test/fixtures/trace-9091400302.json.gz')).toString()));
const b=playbackOf(t,'tidehunter','zh') as Playback;
const end=b.events.find(e=>e.ref==='log:death:110')!;
const eq=(ref:string)=>b.events.find(e=>e.ref===ref)!;
const withSeat=(i:number)=>({...b,heroes:b.heroes.map((h,j)=>i===j?{...h,singleBody:undefined}:h)});
const withEvent=(e:ReplayEvent)=>({...b,events:[...b.events,e].sort((a,z)=>a.t-z.t)});

describe('spells and items before a kill',()=>{
  it('follows each targeted intervention and separates the same timestamp from later actions',()=>{
    const rows=beforeKill(b,end)!;
    expect(rows.map(r=>[r.t,r.ref])).toEqual([
      [2716.2,'log:item_use:1603'],[2716.4,'log:item_use:1604'],[2717.6,'log:cast:2068'],
      [2718.5,'log:cast:2071'],[2718.5,'log:cast:2072'],[2719.2,'log:item_use:1606'],
      [2719.3,'log:cast:2073'],[2719.6,'log:item_use:1607'],[2720.3,'log:death:110'],
    ]);
    const blade=eq('log:item_use:1606');
    expect(blade.key).toBe('item_abyssal_blade');
    expect(b.heroes[blade.actor!].hero).toBe('dawnbreaker');
    expect(blade.target).toBe(end.target);
    expect(eq('log:cast:2075')).toMatchObject({t:2720.4,key:'ursa_enrage'});
    expect(beforeKill(b,eq('log:death:96'))?.slice(-4).map(e=>e.ref)).toEqual([
      'log:cast:1766','log:item_use:1417','log:cast:1769','log:death:96',
    ]);
  });
  it('does not join unrelated targets, actors without a single body, or events tied with the death',()=>{
    const blade=eq('log:item_use:1606');
    const test=(change:Partial<ReplayEvent>)=>{
      const added={...blade,ref:'injected',...change};
      return beforeKill(withEvent(added),end)?.includes(added);
    };
    expect(test({t:end.t-5})).toBe(true);
    expect(test({t:end.t-5.1})).toBe(false);
    for(const data of [{target:null},{target:end.actor},{key:null},{t:end.t},{actor:null}]) expect(test(data)).toBe(false);
    expect(beforeKill(withSeat(blade.actor!),end)).not.toContain(blade);
    expect(beforeKill(withEvent(blade),end)).toBeNull();
    expect(beforeKill({...b,events:b.events.filter(e=>e.kind==='death')},end)).toBeNull();
  });
  it('uses whole seconds strictly before death and leaves an absent or invalid reading blank',()=>{
    const last=lastReadings(b,end)!;
    expect(last.map(s=>[s.at,s.own?.hp,s.other?.hp,s.distance])).toEqual([
      [2716,2911,1532,1063],[2717,2949,1443,922],[2718,2921,1395,595],
      [2719,1325,1518,219],[2720,286,1555,325],
    ]);
    expect(last.at(-1)?.own?.ratio).toBeCloseTo(286/3583);
    expect(lastReadings(b,eq('log:death:59'))?.map(s=>s.at)).toEqual([1528,1529,1530,1531,1532]);
    const partial=structuredClone(b);
    partial.heroes[end.target!].samples[2718]=null;
    const point=lastReadings(partial,end)![2];
    expect(point).toMatchObject({own:null,other:{hp:1395},distance:null});
    partial.heroes[end.actor!].samples[2720]![4]=null;
    expect(lastReadings(partial,end)?.at(-1)).toMatchObject({other:null,distance:325});
    for(const u of partial.heroes)u.samples=[];
    expect(lastReadings(partial,end)).toBeNull();
    expect(lastReadings(withSeat(end.actor!),end)).toBeNull();
  });
  it('keeps the chart on whole seconds after fine motion arrives and never fills a missing sample from it',()=>{
    const board:Playback={...structuredClone(b),segmentSeconds:30};
    const saved=lastReadings(board,end);
    const loaded=acceptMotion(board,90,{status:'ok',match_id:b.match_id,me:b.me,segment:90,from:2700,
      to:Math.min(b.to,2730),heroes:b.heroes.map((h,i)=>i===end.target||i===end.actor?{
        hero:h.hero,samples:Array.from({length:24},(_,n)=>[2715.9+n/4,1,2,1,12,22,null,null]),
      }:null)});
    expect(loaded).toBe(true);
    expect(readingAt(board,end.target!,2716)).toMatchObject({time:2715.9,sample:[1,2,1,12,22,null,null]});
    expect(lastReadings(board,end)).toEqual(saved);
    board.heroes[end.actor!].samples[2716]=null;
    expect(lastReadings(board,end)![0]).toMatchObject({other:null,own:{hp:2911},distance:null});
  });

  it('withholds the sequence on gaps, another seat or a window spanning different lives',()=>{
    for(const gaps of [['casts'],['deaths'],['item_uses'],undefined]){
      expect(beforeKill({...b,gaps} as Playback,end)).toBeNull();
    }
    for(const source of [withSeat(end.target!),withSeat(end.actor!),{...b,from:end.t-4.9},{...b,to:end.t-1},
      {...b,events:b.events.filter(e=>e!==end)}]) expect(beforeKill(source,end)).toBeNull();
    for(const kind of ['death','revive'] as const) for(const target of [end.actor,end.target]){
      expect(beforeKill(withEvent({...end,kind,ref:'other-life',t:end.t-1,target}),end)).toBeNull();
    }
    expect(beforeKill(b,eq('log:cast:2072'))).toBeNull();
    expect(beforeKill(b,b.events.find(e=>e.kind==='death' && e.target!==end.target)!)).toBeNull();
  });
});
