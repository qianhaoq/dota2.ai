// @vitest-environment jsdom
import React from 'react';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {act,cleanup,fireEvent,render,renderHook,waitFor} from '@testing-library/react';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {playbackOf} from '../../lib/agent/playback.js';
import {linkHeroNames} from '../../packages/review-engine/src/trace/index.js';
import type {DeepReview} from '../agent/api';
import {configureDota2AiRuntime} from '../runtime/dota2aiRuntime';
import {localMovie,useSteamRecording} from './localRecording';
import {matchClock} from './RecordingControl';
import {clipFor,coachStops,shareReplay,type Playback} from './playback';
import {localPlay,programme} from './director';
import {useReplay} from './useReplay';
import {useGuidedReel} from './useGuidedReel';
import {ReplayDesk} from './ReplayDesk';

const trace=linkHeroNames(JSON.parse(gunzipSync(readFileSync('packages/review-engine/test/fixtures/trace-9100904020.json.gz')).toString()));
const b=playbackOf(trace,'beastmaster','zh') as Playback;
const source={kind:'steam' as const,ticket:'not-public'};
const local={source,windows:[[1503,1531],[1819,1850]] as [number,number][]};
const board={...b,local};
const pair={ally:'beastmaster',enemy:'phantom_assassin'};
const story=[1519.8,1832.9].map((t,i)=>{
  const event=b.events.find(e=>e.t===t && e.kind==='cast')!;
  const clock=['25:19','30:32'][i];
  return {title:clock,clock,detail:clock,evidence:[{clock,refs:[event.ref],fact:clock}]};
});
const review={match_id:9100904020,hero:b.me,lang:'zh',story,
  watch:story.map(s=>({...pair,ref:s.evidence[0].refs[0]})).reverse()} as DeepReview;
const stops=coachStops(review,board), picks=programme(board,review,stops,0);
afterEach(()=>{cleanup();vi.useRealTimers();vi.unstubAllGlobals();});

describe('DSH recording and coach timeline',()=>{
  it('keeps one visible chapter and the same chat when a submission and the opening stop share a number',()=>{
    // A fresh panel starts with ticket 1. Here the coach leads with story[1].
    expect(picks[0].index).toBe(1);
    const Rail=()=> <input aria-label="question"/>;
    const bookmark={};
    const lesson={...review,verdict:'先看团战。',findings:[],highlights:[],blind_spots:[]};
    const desk=()=> <ReplayDesk board={b} review={lesson} lang="zh" initialTime={null} bookmark={bookmark}
      hasChat chatting={<Rail key={1}/>} chat={{current:null}} question="" onPlayer={()=>{}} team={null} won={false}
      steam={{state:'missing',initial:false,retry:()=>{}}}/>;
    const view=render(desk());
    const chat=view.getByLabelText('question');
    const replay=view.container.querySelector<HTMLElement>('.rd-desk')!;
    replay.scrollIntoView=vi.fn();
    fireEvent.click(view.container.querySelector('[data-coach-reel]')!);
    expect(replay.scrollIntoView).toHaveBeenCalledWith({block:'start',behavior:'instant'});
    const chapter=view.container.querySelector('.rd-chapter');
    expect(chapter?.querySelector('h1')?.textContent).toBe(story[1].title);
    for (let i=0;i<4;i++) view.rerender(desk());
    expect(view.container.querySelectorAll('.rd-chapter')).toHaveLength(1);
    expect(view.container.querySelector('.rd-chapter')).toBe(chapter);
    expect(replay.scrollIntoView).toHaveBeenCalledTimes(1);
    expect(view.getByLabelText('question')).toBe(chat);
  });
  it('starts paused on the first verified coach choice, leaving both actual timestamps intact',()=>{
    const h=renderHook(()=>useReplay(board,stops,null,'',{},picks[0].index,undefined,picks));
    expect(h.result.current.shot).toMatchObject({mode:'video',overview:true,playing:false,time:1832.9,stop:1,film:null});
    expect(h.result.current.shot.clip?.local).toBe(source);
    expect(h.result.current.cursor().time).toBe(1832.9);
    act(()=>h.result.current.choose(0,true,false,true));
    expect(h.result.current.shot).toMatchObject({mode:'video',time:1512.8,playing:true,stop:0});
    act(()=>h.result.current.seek(1518.4));
    const cursor=h.result.current.cursor();
    expect(cursor.time).toBe(1518.4);
    expect(JSON.stringify(cursor)).not.toContain('not-public');
    expect(shareReplay('https://dota2.ai',board,'zh',cursor.time)).not.toMatch(/not-public|film|recording/);
    act(()=>h.result.current.seek(1555));
    expect(h.result.current.shot).toMatchObject({mode:'map',clip:null,playing:false,time:1555});
  });
  it('keeps the original order when a cut lacks a cited moment, only trimming lead-in or tail',()=>{
    const window=(a:number,z:number)=>({...b,local:{source,windows:[[a,z]] as [number,number][]}});
    const earliest=window(1517,1522);
    expect(programme(earliest,review,stops,0)).toEqual(picks);
    expect(localPlay(earliest,stops[0])).toMatchObject({from:1517,to:1522});
    expect(localPlay(earliest,stops[1])).toBeNull();
    expect(clipFor(earliest,1522)).toBeNull();
    const both={...stops[0],evidence:[...stops[0].evidence,{fact:'earlier',clock:'25:05',refs:['building:goodguys_tower2_top']}]};
    expect(localPlay(earliest,both)).toBeNull();
    expect(clipFor(board,1519,{from:1502,to:1522})).toBeNull();
  });
  it('does not take over an active map or explicit time when the local lookup finishes late',()=>{
    for(const initial of [null,192]){
      const h=renderHook(({game})=>useReplay(game,stops,initial,'',{},1,undefined,picks),{initialProps:{game:b}});
      if(initial==null) act(()=>h.result.current.seek(1519.8));
      h.rerender({game:board});
      expect(h.result.current.shot).toMatchObject({time:initial??1519.8,mode:'map',playing:false});
      h.unmount();
    }
  });
  it('keeps the same paused picture on a rescan only if the whole play is still covered',()=>{
    const h=renderHook(({game})=>useReplay(game,stops,null,'',{},1,undefined,picks),{initialProps:{game:board}});
    const renewed={kind:'steam' as const,ticket:'refreshed'};
    h.rerender({game:{...board,local:{...board.local!,source:renewed}}});
    expect(h.result.current.shot).toMatchObject({time:1832.9,mode:'video',playing:false,clip:{local:renewed}});
    h.rerender({game:{...board,local:{source:{...renewed,ticket:'changed'},windows:[[1832,1833]]}}});
    expect(h.result.current.shot).toMatchObject({time:1832.9,mode:'map',clip:null,playing:false});
  });
  it('stops at the coach’s frame and cancels pending auto-advance when the reader intervenes',()=>{
    vi.useFakeTimers();
    const patch=vi.fn(),next=vi.fn();
    const shot={mode:'video',playing:true,time:1830,stop:1,range:{from:1826,to:1839}} as const;
    const h=renderHook(({time,playing})=>useGuidedReel({...shot,time,playing} as any,stops[1],picks,0,patch,next),
      {initialProps:{time:1830,playing:true}});
    act(()=>h.result.current.start());
    h.rerender({time:1833,playing:true});
    expect(patch).toHaveBeenCalledWith({time:1832.9,playing:false});
    h.rerender({time:1832.9,playing:false});
    act(()=>vi.advanceTimersByTime(2200));
    expect(patch).toHaveBeenCalledWith({playing:true});
    h.rerender({time:1839,playing:false});
    act(()=>h.result.current.cancel());
    act(()=>vi.advanceTimersByTime(5000));
    expect(next).not.toHaveBeenCalled();
    act(()=>h.result.current.start());
    act(()=>vi.advanceTimersByTime(1000));
    expect(next).toHaveBeenCalledExactlyOnceWith(0);
  });
  it('keeps Escape available even if switching plays removed the focused button',()=>{
    const patch=vi.fn(),next=vi.fn();
    const shot={mode:'map',playing:true,time:1830,stop:1,range:{from:1826,to:1839}};
    const h=renderHook(()=>useGuidedReel(shot as any,stops[1],picks,0,patch,next));
    act(()=>h.result.current.start());
    expect(h.result.current.phase).toBe('approach');
    act(()=>{ document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); });
    expect(h.result.current.phase).toBeUndefined();
    expect(patch).toHaveBeenCalledExactlyOnceWith({playing:false});
    expect(next).not.toHaveBeenCalled();
  });
  it('validates manual clock input and keeps file bytes and filenames out of requests',async()=>{
    const apiFetch=vi.fn();
    const restore=configureDota2AiRuntime({surface:'dsh',apiFetch});
    try {
      expect(matchClock('25：19.8',b)).toBe(1519.8);
      for(const s of ['25:60','10:1','42:32','-1:00','10:00.1s','30']) expect(matchClock(s,b)).toBeNull();
      const file=new File(['local'],'recording-name.mp4');
      const movie=await localMovie(b.match_id,{kind:'file',file,zero:-1503},1512.8,1525.8,new AbortController().signal);
      expect(movie.blob).toBe(file);
      expect(movie.lead).toBeCloseTo(9.8);
      expect(apiFetch).not.toHaveBeenCalled();
    } finally {restore();}
  });
  it('never sends recording capabilities to a web fallback or delivers a partial cut',async()=>{
    const fetch=vi.fn();
    vi.stubGlobal('fetch',fetch);
    const controller=new AbortController();
    const load=()=>localMovie(b.match_id,source,1,2,controller.signal);
    await expect(load()).rejects.toThrow('local_only');
    const apiFetch=vi.fn().mockResolvedValueOnce(Response.json({key:'transient',lead:0,size:9,parts:1}))
      .mockResolvedValueOnce(Response.json({data:'YQ=='}));
    const restore=configureDota2AiRuntime({surface:'dsh',apiFetch});
    try {
      await expect(load()).rejects.toThrow('incomplete_cut');
      controller.abort();
      await expect(load()).rejects.toThrow();
      expect(apiFetch).toHaveBeenCalledTimes(2);
      expect(fetch).not.toHaveBeenCalled();
    } finally {restore();}
  });
  it('scopes discovery to this match and keeps the viewing seat through a rescan',async()=>{
    const apiFetch=vi.fn().mockResolvedValueOnce(Response.json({state:'matched',ticket:'one',hero:'axe',windows:[[10,20]]}))
      .mockResolvedValueOnce(Response.json({state:'matched',ticket:'two',hero:'sven',windows:[[20,40]]}))
      .mockResolvedValueOnce(Response.json({state:'missing'}));
    const restore=configureDota2AiRuntime({surface:'dsh',apiFetch});
    try {
      const h=renderHook(({id})=>useSteamRecording(id,'axe',null),{initialProps:{id:b.match_id}});
      await waitFor(()=>expect(h.result.current?.hero).toBe('axe'));
      act(()=>h.result.current!.retry());
      await waitFor(()=>expect(h.result.current?.recording?.source).toEqual({kind:'steam',ticket:'two'}));
      expect(h.result.current?.hero).toBe('axe');
      h.rerender({id:'9100904019'});
      expect(h.result.current?.recording).toBeUndefined();
      await waitFor(()=>expect(h.result.current?.state).toBe('missing'));
      expect(h.result.current?.hero).toBeUndefined();
    } finally {restore();}
  });
});
