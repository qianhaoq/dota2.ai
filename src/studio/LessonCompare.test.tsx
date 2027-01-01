// @vitest-environment jsdom
import React from 'react';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';
import { playbackOf } from '../../lib/agent/playback.js';
import { chapterLog, type Chapter } from './lessonChapters';
import { LessonCompare } from './LessonCompare';
import { distanceFromPlayer, type Playback } from './playback';

const trace = linkHeroNames(JSON.parse(gunzipSync(readFileSync(
  'packages/review-engine/test/fixtures/trace-9100904020.json.gz')).toString()));
const b = playbackOf(trace,'beastmaster','zh') as Playback;
const c:Chapter = {at:2276.2,ref:'log:cast:1576',index:0,before:2271,after:2292,notes:[]};
const log = chapterLog(b,c);
const open = vi.fn();
const props = {b,c,log,lang:'zh' as const,open};
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('Same spell at another clock', () => {
  it('opens collapsed and links both actual casts with their exact log rows', () => {
    const {container} = render(<LessonCompare {...props}/>);
    expect(container.querySelector('details')?.open).toBe(false);
    fireEvent.click(screen.getByText('同一个技能，另一次怎么放的？'));
    const other = screen.getByRole('combobox',{name:'另一次施法'}) as HTMLSelectElement;
    expect([...other.options].map(o => o.value)).toEqual(b.events.filter(e => e.kind === 'cast' &&
      e.key === 'beastmaster_primal_roar' && e.ref !== c.ref).map(e => e.ref));
    fireEvent.change(other,{target:{value:'log:cast:1610'}});
    const left = within(screen.getByRole('region',{name:'这一波'}));
    const right = within(screen.getByRole('region',{name:'另一次施法'}));
    expect(left.getByText('37:55')).toBeTruthy();
    expect(right.getByText('39:12')).toBeTruthy();
    fireEvent.click(left.getByRole('button'));
    fireEvent.click(right.getByRole('button'));
    expect(open.mock.calls).toEqual([[2276.2,c.ref],[2353.8,'log:cast:1610']]);
    fireEvent.change(screen.getByRole('combobox',{name:'对照英雄'}),{target:{value:'5'}});
    expect(left.getByText(distanceFromPlayer(b,5,2275.2)!.toLocaleString('zh'))).toBeTruthy();
  });

  it('omits comparisons when casts are missing or there is no matching use elsewhere', () => {
    const page = render(<LessonCompare {...props} b={{...b,gaps:['casts']}}/>);
    expect(page.container.childElementCount).toBe(0);
    page.rerender(<LessonCompare {...props} b={{...b,events:log}}/>);
    expect(page.container.childElementCount).toBe(0);
  });

  it('prefers the nearest use on the same hero, even with a more recent cast on someone else', () => {
    render(<LessonCompare {...props}/>);
    fireEvent.click(screen.getByText('同一个技能，另一次怎么放的？'));
    const other = screen.getByRole('combobox',{name:'另一次施法'}) as HTMLSelectElement;
    expect(other.value).toBe('log:cast:1081');
    expect(screen.getAllByText('目标 · '+b.names.phantom_assassin)).toHaveLength(2);
  });

  it('defaults to each actual target when the nearest other cast aimed elsewhere, and restores both after pinning', () => {
    const chapter = {...c,at:802.9,ref:'log:cast:480',before:797,after:818};
    render(<LessonCompare {...props} c={chapter} log={chapterLog(b,chapter)}/>);
    fireEvent.click(screen.getByText('同一个技能，另一次怎么放的？'));
    const left = within(screen.getByRole('region',{name:'这一波'}));
    const right = within(screen.getByRole('region',{name:'另一次施法'}));
    expect((screen.getByRole('combobox',{name:'另一次施法'}) as HTMLSelectElement).value).toBe('log:cast:656');
    expect(left.getByText('目标 · '+b.names.venomancer)).toBeTruthy();
    expect(right.getByText('目标 · '+b.names.mirana)).toBeTruthy();
    expect(left.getByText(distanceFromPlayer(b,3,801.9)!.toLocaleString('zh'))).toBeTruthy();
    expect(right.getByText(distanceFromPlayer(b,4,1051.1)!.toLocaleString('zh'))).toBeTruthy();
    const picker = screen.getByRole('combobox',{name:'对照英雄'});
    fireEvent.change(picker,{target:{value:'0'}});
    expect(screen.getAllByText('站位对照 · '+b.names.axe)).toHaveLength(2);
    fireEvent.change(picker,{target:{value:''}});
    expect(left.getByText('目标 · '+b.names.venomancer)).toBeTruthy();
    expect(right.getByText('目标 · '+b.names.mirana)).toBeTruthy();
  });

  it('changes both casts together and never turns the compared hero into an untargeted spell’s target', () => {
    const heroes = b.heroes.map(h => ({...h,samples:[]}));
    render(<LessonCompare {...props} b={{...b,heroes}}/>);
    fireEvent.click(screen.getByText('同一个技能，另一次怎么放的？'));
    fireEvent.change(screen.getByRole('combobox',{name:'这一波'}),{target:{value:'log:cast:1577'}});
    const left = screen.getByRole('region',{name:'这一波'});
    expect(left.querySelector('strong')?.textContent).toBe(b.names.beastmaster_summon_raptor);
    expect(left.querySelector('.lc-gap b')?.textContent).toBe('—');
    expect(left.querySelectorAll('.lc-unit')).toHaveLength(1);
    expect(left.querySelector('.lc-title small')?.textContent).toBe('未记录英雄目标');
    expect(screen.getByText('自选英雄仅用于对照站位。')).toBeTruthy();
    const choices = screen.getByRole('combobox',{name:'另一次施法'}) as HTMLSelectElement;
    expect([...choices.options].map(o => o.value)).toEqual(b.events.filter(e => e.actor === 6 &&
      e.kind === 'cast' && e.key === 'beastmaster_summon_raptor' && !log.includes(e)).map(e => e.ref));
  });
});
