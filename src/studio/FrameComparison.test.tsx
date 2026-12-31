// @vitest-environment jsdom
import React from 'react';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { playbackOf } from '../../lib/agent/playback.js';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';
import { defaultCamera, type Playback, type Shot } from './playback';
import { EventLine } from './ReplayTimeline';

const trace = linkHeroNames(JSON.parse(gunzipSync(readFileSync(
  'packages/review-engine/test/fixtures/trace-9100904020.json.gz')).toString()));
const board = playbackOf(trace, 'beastmaster', 'zh') as Playback;
const player = board.heroes.findIndex(h=>h.side === 'me');
const sky = board.heroes.findIndex(h=>h.hero === 'skywrath_mage');
const pa = board.heroes.findIndex(h=>h.hero === 'phantom_assassin');
const axe = board.heroes.findIndex(h=>h.hero === 'axe');
const shot: Shot = { mode:'map', time:1833, playing:false, rate:1, stop:null, inspect:false, focus:player, camera:defaultCamera };
const props = { b:board, shot, lang:'zh' as const, pause:vi.fn(), step:vi.fn(), jump:vi.fn() };
const pair = () => within(screen.getByRole('group',{name:'对照两人站位和血量'}));
const selection = () => pair().getAllByRole('combobox').map(e=>(e as HTMLSelectElement).value);
const gap = () => pair().getByTitle('直线距离').querySelector('strong')!.textContent;
afterEach(()=>{cleanup();vi.clearAllMocks();});

describe('two whole seconds at the replay clock',()=>{
  it('follows the targeted cast without smoothing over a blink, then preserves the pair across one-second steps',()=>{
    const page = render(<EventLine {...props}/>);
    expect(selection()).toEqual([String(pa),String(sky)]);
    expect(gap()).toContain('1,073 → 85 码');
    expect(pair().getByText('30:32 → 30:33')).toBeTruthy();
    expect(screen.getByRole('group',{name:'对照两人站位和血量'}).textContent).toContain('76→26%');
    fireEvent.click(pair().getByRole('button',{name:'后退一秒'}));
    expect(props.step).toHaveBeenCalledWith(1832);
    expect(props.jump).not.toHaveBeenCalled();
    page.rerender(<EventLine {...props} shot={{...shot,time:1832}}/>);
    expect(selection()).toEqual([String(pa),String(sky)]);
    fireEvent.click(pair().getByRole('button',{name:'跟随当前动作'}));
    expect(selection()).toEqual([String(player),'']);
  });

  it('lets the reader choose a teammate and look at the same sampled second as the inspector',()=>{
    const page = render(<EventLine {...props} shot={{...shot, time:1831.8, playing:true}}/>);
    const left = pair().getByRole('combobox',{name:'第一个英雄'});
    fireEvent.focus(left);
    expect(props.pause).toHaveBeenCalledOnce();
    fireEvent.change(pair().getByRole('combobox',{name:'第二个英雄'}),{target:{value:String(sky)}});
    expect(selection()).toEqual([String(player),String(sky)]);
    expect(screen.getByRole('group',{name:'对照两人站位和血量'}).textContent).toContain('1,400 码');
    expect((left as HTMLSelectElement).options[sky].disabled).toBe(true);
    fireEvent.click(pair().getByRole('button',{name:'前进一秒'}));
    expect(props.step).toHaveBeenCalledWith(1832.8);
    page.rerender(<EventLine {...props} shot={{...shot, inspect:true, focus:axe}}/>);
    expect(selection()).toEqual([String(player),String(axe)]);
  });

  it('never compares a dead unit, and never carries an HP sample beyond the death log',()=>{
    render(<EventLine {...props} shot={{...shot, time:1833.7, inspect:true, focus:sky}}/>);
    expect(gap()).toContain('—');
    expect(pair().getByText('已阵亡')).toBeTruthy();
    expect(screen.getByRole('group',{name:'对照两人站位和血量'}).textContent).not.toContain('26%');
  });

  it('requires current, uniquely attributable samples and does not fill a gap in history',()=>{
    const blank = (time:number, unique=true) => ({ ...board, heroes:board.heroes.map((h,i)=>i!==sky?h:{
      ...h, singleBody:unique?true as const:undefined, samples:h.samples.map((p,j)=>j===time?null:p)
    }) });
    const page=render(<EventLine {...props} b={blank(1832)}/>);
    expect(gap()).toBe('直线距离 85 码');
    page.rerender(<EventLine {...props} b={blank(1833)}/>);
    expect(gap()).toBe('直线距离 —');
    expect(screen.getByRole('group',{name:'对照两人站位和血量'}).textContent).not.toContain('26%');
    page.rerender(<EventLine {...props} b={blank(-1,false)}/>);
    expect(gap()).toBe('直线距离 —');
    page.rerender(<EventLine {...props} b={{...board, heroes:board.heroes.map(h=>({...h,singleBody:undefined}))}}/>);
    expect(screen.queryByRole('group',{name:'对照两人站位和血量'})).toBeNull();
  });

  it('drops the earlier endpoint if a death or revive interrupted the two samples',()=>{
    const events=[...board.events,{t:1832.6,kind:'revive' as const,ref:'revive',target:sky}].sort((a,b)=>a.t-b.t);
    render(<EventLine {...props} b={{...board,events}}/>);
    expect(gap()).toBe('直线距离 85 码');
    expect(screen.getByRole('group',{name:'对照两人站位和血量'}).textContent).not.toContain('76→26%');
  });

  it('keeps sample-only clocks free of unrelated actors, supports empty logs and leaves native footage untouched',()=>{
    const page = render(<EventLine {...props} shot={{...shot, eventRef:'clock', frameAt:shot.time}}/>);
    expect(selection()).toEqual([String(player),'']);
    page.rerender(<EventLine {...props} b={{...board,events:[]}} shot={{...shot,time:board.from}}/>);
    expect((pair().getByRole('button',{name:'后退一秒'}) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('group',{name:'对照两人站位和血量'}).textContent).not.toContain('→');
    page.rerender(<EventLine {...props} shot={{...shot,time:board.to}}/>);
    expect((pair().getByRole('button',{name:'前进一秒'}) as HTMLButtonElement).disabled).toBe(true);
    page.rerender(<EventLine {...props} shot={{...shot,mode:'video'}}/>);
    expect(screen.queryByRole('group',{name:'对照两人站位和血量'})).toBeNull();
  });
});
