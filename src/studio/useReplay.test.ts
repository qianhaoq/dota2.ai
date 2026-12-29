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
import { usePlayback, useReplay, type ReplayBookmark } from './useReplay';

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
    const url=(time:number|null, ref:string)=>new URL(shareReplay('https://dota2.ai',b,'zh',time,ref)).searchParams;
    expect(url(188.9,cited).get('event')).toBe('log:cast:85');
    expect(url(null,cited).has('event')).toBe(false);
    expect(url(189,cited).has('event')).toBe(false);
    expect(url(188.9,'private').has('event')).toBe(false);
    expect(open('log:cast:834').result.current.shot.eventRef).toBe('log:cast:85');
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
