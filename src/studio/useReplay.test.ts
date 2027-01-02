// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { InstancedMesh, Scene, Texture } from 'three';
import { playbackOf } from '../../lib/agent/playback.js';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';
import type { DeepReview } from '../agent/api';
import { battleBoard } from './battleBoard';
import { CLOCK_ONLY, coachStops, eventAt, mapLink, selectedEvent, shareReplay, type Playback } from './playback';
import { usePlayback, usePlaybackRead, useReplay, type ReplayBookmark } from './useReplay';

const trace=linkHeroNames(JSON.parse(gunzipSync(readFileSync(
  'packages/review-engine/test/fixtures/trace-9100904020.json.gz')).toString()));
const b=playbackOf(trace,'dark_willow','zh') as Playback;
const cited='cast:dark_willow:bramble_maze:4';
const stops=coachStops({
  match_id:Number(b.match_id),hero:b.me,story:[{
    title:'荆棘迷宫',detail:'施放',evidence:[{clock:'03:08',refs:[cited],fact:'施放'}],
  }],
} as DeepReview,b);
function open(initialEvent?:string, bookmark:ReplayBookmark={}) {
  return renderHook(()=>useReplay(b,stops,188.9,'',bookmark,0,initialEvent));
}

afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();vi.useRealTimers();});

describe('reading a replay while waiting for the scoreboard',()=>{
  it.each([true,false])('finishes the in-flight preview on confirmation, retrying only a failed download (success %s)',async ok=>{
    vi.useFakeTimers();
    let release!:(response:Response)=>void;
    const flight=new Promise<Response>(resolve=>{release=resolve;});
    const fetch=vi.fn(async(_url:string,_opts:RequestInit)=>Response.json(b)).mockReturnValueOnce(flight);
    vi.stubGlobal('fetch',fetch);
    const hook=renderHook(({early})=>usePlayback(b.match_id,b.me,'zh',early),{initialProps:{early:true}});
    await act(()=>vi.advanceTimersByTimeAsync(1250));
    expect(fetch).toHaveBeenCalledTimes(1);
    hook.rerender({early:false});
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][1].signal?.aborted).toBe(false);
    await act(async()=>release(ok ? Response.json(b) : new Response(null,{status:404})));
    expect(hook.result.current?.me).toBe(b.me);
    expect(fetch).toHaveBeenCalledTimes(ok?1:2);
  });
  it.each([true,false])('keeps a replay throttle before or during confirmation (before %s) until a manual read',async before=>{
    vi.useFakeTimers();
    let release!:(response:Response)=>void;
    const flight=new Promise<Response>(resolve=>{release=resolve;});
    const fetch=vi.fn(async(_url:string,_opts:RequestInit)=>Response.json(b)).mockReturnValueOnce(flight);
    vi.stubGlobal('fetch',fetch);
    const hook=renderHook(({early})=>usePlaybackRead(b.match_id,b.me,'zh',early),{initialProps:{early:true}});
    await act(()=>vi.advanceTimersByTimeAsync(1250));
    if (!before) hook.rerender({early:false});
    const now=Date.now();
    await act(async()=>release(Response.json({retryAfterSec:55},{status:429,headers:{'Retry-After':'2'}})));
    if (before) hook.rerender({early:false});
    expect(hook.result.current.busy?.until).toBe(now+2000);
    expect(hook.result.current.board).toBeNull();
    const retry=hook.result.current.retry;
    act(retry);
    await act(()=>vi.advanceTimersByTimeAsync(60000));
    expect(fetch).toHaveBeenCalledTimes(1);
    await act(async()=>{retry();retry();});
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[1][0]).toBe(fetch.mock.calls[0][0]);
    expect(fetch.mock.calls[1][1].method ?? 'GET').toBe('GET');
    expect(hook.result.current.board?.me).toBe(b.me);
    expect(hook.result.current.busy).toBeNull();
    await act(async()=>retry());
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it('uses the JSON delay when no header arrives, and an unknown delay never invents a timer or carries to another seat',async()=>{
    vi.useFakeTimers();
    const fetch=vi.fn(async()=>Response.json(b))
      .mockResolvedValueOnce(Response.json({retryAfterSec:5},{status:429}))
      .mockResolvedValueOnce(new Response('limit',{status:429}));
    vi.stubGlobal('fetch',fetch);
    const hook=renderHook(({hero})=>usePlaybackRead(b.match_id,hero,'zh'),{initialProps:{hero:b.me}});
    await act(()=>vi.advanceTimersByTimeAsync(0));
    expect(hook.result.current.busy?.until).toBe(Date.now()+5000);
    await act(()=>vi.advanceTimersByTimeAsync(5001));
    await act(async()=>hook.result.current.retry());
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(hook.result.current.busy?.until).toBeNull();
    const staleRetry=hook.result.current.retry;
    hook.rerender({hero:'sven'});
    expect(hook.result.current.board).toBeUndefined();
    expect(hook.result.current.busy).toBeNull();
    await act(async()=>staleRetry());
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(hook.result.current.board).toBeNull();
  });
  it('keeps a preview choice across translation and a delayed answer to an untimed lookup',()=>{
    const bookmark:ReplayBookmark={};
    const hook=renderHook(()=>useReplay(b,[],null,'',bookmark));
    act(()=>hook.result.current.seek(469.2,true));
    hook.unmount();
    const english=playbackOf(trace,b.me,'en') as Playback;
    const translated=renderHook(()=>useReplay(english,[],null,'',bookmark));
    act(()=>translated.result.current.onStart(true));
    act(()=>translated.result.current.onAnswer(1647.4,undefined));
    expect(translated.result.current.shot.time).toBe(469.2);
    act(()=>translated.result.current.onStart());
    act(()=>translated.result.current.onAnswer(1647.4,undefined));
    expect(translated.result.current.shot.time).toBe(1647.4);
  });
  it('does no early work on a fast match read and keeps its verified replay',async()=>{
    vi.useFakeTimers();
    const fetch=vi.fn(async()=>Response.json(b));
    vi.stubGlobal('fetch',fetch);
    const hook=renderHook(({early})=>usePlayback(b.match_id,b.me,'zh',early),{initialProps:{early:true}});
    await act(()=>vi.advanceTimersByTimeAsync(1000));
    expect(fetch).not.toHaveBeenCalled();
    await act(async()=>hook.rerender({early:false}));
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(hook.result.current?.me).toBe(b.me);
    await act(()=>vi.advanceTimersByTimeAsync(3000));
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('retries a failed early read exactly once on server confirmation and hides another seat immediately',async()=>{
    vi.useFakeTimers();
    const fetch=vi.fn(async()=>Response.json(b)).mockResolvedValueOnce(new Response(null,{status:404}));
    vi.stubGlobal('fetch',fetch);
    const hook=renderHook(({hero,early})=>usePlayback(b.match_id,hero,'zh',early),
      {initialProps:{hero:b.me,early:true}});
    await act(()=>vi.advanceTimersByTimeAsync(1500));
    expect(hook.result.current).toBeNull();
    await act(async()=>hook.rerender({hero:b.me,early:false}));
    expect(hook.result.current?.me).toBe(b.me);
    expect(fetch).toHaveBeenCalledTimes(2);
    hook.rerender({hero:'sven',early:true});
    expect(hook.result.current).toBeUndefined();
    hook.unmount();
    await act(()=>vi.advanceTimersByTimeAsync(3000));
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

describe('the camera and the chosen log row',()=>{
  it('returns from a sequence to the personal death clip, then to the report',()=>{
    const film=playbackOf(trace,'beastmaster','zh') as Playback;
    const death=film.events.find(e=>e.ref==='log:death:53')!;
    const {result}=renderHook(()=>useReplay(film,[],null,'',{}));
    act(()=>result.current.overview());
    const origin=result.current.shot;
    act(()=>result.current.inspectPlay(film.me,death.t,death));
    const saved=result.current.shot;
    expect(saved.readAs).toBe('beastmaster');
    expect(saved.range!.from).toBeLessThan(1527.2);
    const open=(t:number,ref:string,first:boolean)=>act(()=>{
      result.current.cue(t,ref,first);
      result.current.patch({range:null,stop:null});
    });
    open(1527.2,'log:death:51',true);
    open(1530.6,'log:death:53',false);
    expect(result.current.shot.range).toBeNull();
    act(()=>result.current.back());
    expect(result.current.shot).toEqual(saved);
    act(()=>result.current.back());
    expect(result.current.shot).toEqual(origin);
  });

  it('keeps a dagger and a death at the very same tenth in their own chapters after a language switch',()=>{
    const film=playbackOf(trace,'beastmaster','zh') as Playback;
    const chapter=(title:string,clock:string,refs:string[])=>({
      title,detail:title,clock:'25:25',evidence:[{clock,refs,fact:title}],
    });
    const story=[
      chapter('Dagger','25:27',['death:axe:8','cast:phantom_assassin:stifling_dagger:38']),
      chapter('First trade','25:27',['death:axe:8','fights:beastmaster:9']),
      chapter('Death','25:30',['death:beastmaster:7','fights:beastmaster:9']),
    ];
    const chapters = coachStops({match_id:Number(film.match_id),hero:film.me,story} as DeepReview,film);
    expect(chapters.map(s=>[s.t,s.pair?.cue.ref,s.pair?.primary.t])).toEqual([
      [1525.5,'log:cast:1015',1527.2],[1525.5,'log:death:51',1527.2],[1525.5,'log:death:51',1530.6],
    ]);
    const memory:ReplayBookmark={};
    const start=renderHook(()=>useReplay(film,chapters,null,'',memory));
    act(()=>start.result.current.choose(2));
    expect(selectedEvent(film,start.result.current.shot)?.ref).toBe('log:death:51');
    act(()=>start.result.current.cue(1530.6,'log:death:53'));
    start.unmount();
    const other=playbackOf(trace,'beastmaster','en') as Playback;
    const translated=coachStops({match_id:Number(other.match_id),hero:other.me,story:[story[1],story[2],story[0]]} as DeepReview,other);
    const restored=renderHook(()=>useReplay(other,translated,null,'',memory)).result.current.shot;
    expect(restored.stop).toBe(1);
    expect(selectedEvent(other,restored)?.ref).toBe('log:death:53');
    const shared=renderHook(()=>useReplay(film,chapters,1525.5,'',{},0,'log:cast:1015')).result.current.shot;
    expect(shared.stop).toBe(0);
    expect(selectedEvent(film,shared)?.ref).toBe('log:cast:1015');
  });
  it('opens the tower, keeps the later death in the clip and never rewrites the evidence clock',()=>{
    const first = 'fights:dark_willow:9', second = 'sieges:dark_willow:7';
    const e = {clock:'25:25',refs:[first,second,'timeline:1495-1555'],fact:'The tower fell before the first death.'};
    const chapters = coachStops({match_id:Number(b.match_id),hero:b.me,story:[{
      clock:'25:05',title:'Back off',detail:e.fact,evidence:[e],
    }]} as DeepReview,b);
    expect(chapters[0]).toMatchObject({t:1505.9,pair:{cue:{ref:'log:building:5'}},anchors:[e]});
    const bookmark={};
    const {result}=renderHook(()=>useReplay(b,chapters,null,'',bookmark));
    const shot=()=>result.current.shot;
    expect(selectedEvent(b,shot())?.cite).toEqual(second);
    expect(shareReplay('https://dota2.ai',b,'zh',shot().time,shot().eventRef)).toContain('event=log%3Abuilding%3A5');
    act(()=>result.current.watch(false));
    expect(shot().range).toEqual({from:1498.9,to:1531.5});
    expect(shot()).toMatchObject({playing:true,frameAt:1505.9,eventRef:'log:building:5'});
    act(()=>result.current.cue(1525.5,first));
    expect(selectedEvent(b,shot())?.ref).toBe('log:death:51');
    act(()=>result.current.choose(0));
    expect(selectedEvent(b,shot())?.ref).toBe('log:building:5');
    expect(e.clock).toBe('25:25');
    expect(e.refs[0]).toBe(first);
    const mount=(time:number,event?:string)=>renderHook(()=>useReplay(b,chapters,time,'',{},0,event)).result.current.shot;
    const row=mount(1525.5,'log:death:51');
    expect(row.stop).toBe(0);
    expect(selectedEvent(b,row)?.ref).toBe('log:death:51');
    const dagger=mount(1525.5,'log:cast:1015');
    expect(dagger.stop).toBeNull();
    expect(selectedEvent(b,dagger)?.ref).toBe('log:cast:1015');
    for(const [time,action] of [[1525.5,'log:cast:1015'],[1505.9,CLOCK_ONLY]] as const) {
      const memory:ReplayBookmark={};
      const firstMount=renderHook(()=>useReplay(b,chapters,time,'',memory,0,action));
      firstMount.unmount();
      const restored=renderHook(()=>useReplay(b,chapters,null,'',memory)).result.current.shot;
      expect(restored).toMatchObject({time,eventRef:action,stop:null});
    }
    for(const event of ['log:cast:986','log:cast:99999',CLOCK_ONLY]) {
      const stale=mount(1505.9,event);
      expect(stale.eventRef).toBe(CLOCK_ONLY);
      expect(selectedEvent(b,stale)).toBeNull();
      expect(shareReplay('https://dota2.ai',b,'zh',stale.time,stale.eventRef)).toMatch(/t=1505\.9&frame=clock$/);
    }
    expect(selectedEvent(b,mount(1505.9))).toBeNull();
    expect(selectedEvent(b,mount(1505.9,'log:building:5'))?.ref).toBe('log:building:5');
  });
  it.each([2011,2017.5,188.9])('can share a clock alone at %s even without a matching chapter',time=>{
    const url=new URL(shareReplay('https://dota2.ai',b,'zh',time,CLOCK_ONLY));
    expect(url.searchParams.has('event')).toBe(false);
    expect(url.searchParams.get('frame')).toBe('clock');
    for (const chapters of [stops,[]]) {
      const {result}=renderHook(()=>useReplay(b,chapters,time,'',{},0,url.searchParams.get('frame')!));
      expect(result.current.shot.time).toBe(time);
      expect(selectedEvent(b,result.current.shot)).toBeNull();
      expect(mapLink(b,result.current.shot)).toBeNull();
      act(()=>result.current.seek(time,true));
      expect(selectedEvent(b,result.current.shot)).not.toBeNull();
    }
  });
  it('keeps a time-only sample separate from the simultaneous death across a share and remount',()=>{
    const ref='fights:dark_willow:9', at=1525.5;
    const film:Playback={...b,events:[
      {kind:'cast',t:at,actor:0,target:1,ref:'log:cast:1'},
      {kind:'death',t:at,target:2,aliases:[ref],ref:'log:death:51'},
    ]};
    const evidence=[{clock:'25:25',refs:[ref],fact:'团战'}];
    const rows=[{title:'同一时刻',detail:'',t:at,evidence,anchors:evidence}];
    const mount=(event?:string)=>renderHook(()=>useReplay(film,rows,at,'',{},0,event)).result;
    const first=mount('log:death:51');
    expect(selectedEvent(film,first.current.shot)?.ref).toBe('log:death:51');
    act(()=>first.current.cue(at));
    const url=new URL(shareReplay('https://dota2.ai',film,'zh',at,first.current.shot.eventRef));
    expect(url.searchParams.has('event')).toBe(false);
    for (const {current} of [first,mount()]) {
      expect(current.shot.eventRef).toBeUndefined();
      expect(selectedEvent(film,current.shot)).toBeNull();
      expect(mapLink(film,current.shot)).toBeNull();
    }
    const exact=mount('log:cast:1');
    expect(mapLink(film,exact.current.shot)?.ref).toBe('log:cast:1');
    expect(shareReplay('https://dota2.ai',b,'zh',at,ref)).toContain('event=log%3Adeath%3A51');
  });
  it('returns to the actual cast on reload and after scrubbing a guided clip',()=>{
    expect(eventAt(b,188.9)?.ref).toBe('log:cast:83');
    expect(stops[0]?.t).toBe(188.9);
    const {result}=open();
    expect(result.current.shot).toMatchObject({eventRef:'log:cast:85',stop:0,time:188.9});
    act(()=>result.current.choose(0));
    act(()=>result.current.watch(false));
    act(()=>result.current.seek(190));
    act(()=>result.current.seek(188.9));
    const s=result.current.shot;
    expect(s).toMatchObject({frameAt:188.9,time:188.9,playing:false,stop:0});
    expect(eventAt(b,s.time,s.eventRef)?.ref).toBe('log:cast:85');
    act(()=>result.current.seek(188.9,true,'log:cast:83'));
    expect(result.current.shot.eventRef).toBe('log:cast:83');
  });
  it('keeps a lone targeted spell when a shared timeline opens on its first second',()=>{
    const at=1299, ref='log:cast:821';
    expect(b.events.filter(e=>e.t===at).map(e=>e.ref)).toEqual([ref]);
    const evidence=[{clock:'21:39',refs:['timeline:1299-1304'],fact:'噬魂'}];
    const rows=[{title:'噬魂',detail:'',t:at,evidence,anchors:evidence}];
    const url=new URL(shareReplay('https://dota2.ai',b,'zh',at,ref));
    const chosen=url.searchParams.get('event')!;
    expect(chosen).toBe(ref);
    const {result}=renderHook(()=>useReplay(b,rows,at,'',{},0,chosen));
    expect(selectedEvent(b,result.current.shot)?.ref).toBe(ref);
    expect(mapLink(b,result.current.shot)?.ref).toBe(ref);
  });
  it('round trips a deliberate choice and never borrows another second or a private ref',()=>{
    const url=(time:number|null, ref?:string)=>new URL(shareReplay('https://dota2.ai',b,'zh',time,ref)).searchParams;
    expect(url(188.9,cited).get('event')).toBe('log:cast:85');
    expect(url(null,cited).has('event')).toBe(false);
    expect(url(189,cited).has('event')).toBe(false);
    expect(url(188.9,'private').has('event')).toBe(false);
    // Without a requested row the original guided chapter still opens.
    // A stale action ID must not be silently relabeled as its cast.
    expect(open().result.current.shot.eventRef).toBe('log:cast:85');
    const stale=open('log:cast:834').result.current.shot;
    expect(stale).toMatchObject({time:188.9,eventRef:CLOCK_ONLY,stop:null});
    expect(selectedEvent(b,stale)).toBeNull();
    expect(mapLink(b,stale)).toBeNull();
    expect(url(stale.time,stale.eventRef).get('frame')).toBe('clock');
    expect(url(stale.time,stale.eventRef).has('event')).toBe(false);
    const bookmark:ReplayBookmark={};
    const a=open('log:cast:83',bookmark);
    expect(a.result.current.shot.eventRef).toBe('log:cast:83');
    a.unmount();
    const back=open('log:cast:85',bookmark);
    expect(back.result.current.shot.eventRef).toBe('log:cast:83');
  });
  it('keeps the entire original tower layout visible to the frustum after a late start and rewind',()=>{
    vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue(null);
    const scene=new Scene(),board=battleBoard(scene,b,false,new Texture());
    const layers=scene.children.filter((o):o is InstancedMesh=>o instanceof InstancedMesh);
    expect(layers.length).toBeGreaterThan(2);
    const initial=layers.map(m=>m.instanceMatrix.array.slice());
    board.update(b.to);
    // First render after a late seek, when Three would lazily compute its bounds.
    layers.forEach(m=>{ if(!m.boundingSphere) m.computeBoundingSphere(); });
    expect(layers.at(-1)!.instanceMatrix.array).not.toEqual(initial.at(-1));
    board.update(20);
    layers.forEach((m,i)=>{
      expect(m.instanceMatrix.array).toEqual(initial[i]);
      const cached=m.boundingSphere!.clone();
      m.computeBoundingSphere();
      expect(m.boundingSphere!.equals(cached)).toBe(true);
    });
    board.dispose();
  });
});
