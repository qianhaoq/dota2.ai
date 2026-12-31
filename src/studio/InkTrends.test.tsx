// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { Playback } from './playback';
import { InkTrends } from './InkTrends';

const unit = { icon:null, samples:[], controls:null, items:null, abilities:null };
const b: Playback = {
  status:'ok', half:8192, end:'ancient', interval:1,
  match_id:'43210', me:'sven', home:'northeast', from:0, to:752, gaps:[],
  names:{sven:'斯温',axe:'斧王'},
  heroes:[{...unit,hero:'sven',side:'me'},{...unit,hero:'axe',side:'enemy'}],
  events:[{kind:'death',actor:0,target:1,t:125.7,ref:'log:death:1'}],
  trends:{xp:[0,1,3,8,13,22,23,24,25,26,27,28,29],gold:null},
};
const props = {
  board:b, lang:'zh' as const, active:0,
  stops:[
    {t:300,title:'撤退',detail:'',evidence:[]},
    {t:125.4,title:'先手',detail:'',evidence:[]},
  ],
  onStop:vi.fn(), onTime:vi.fn(),
};
afterEach(() => {cleanup(); vi.clearAllMocks();});

describe('Ink trends', () => {
  it('keeps coach order when displaying chronological chapters, and replays the precise event from that minute', () => {
    render(<InkTrends {...props}/>);
    expect(screen.queryByRole('slider')).toBeNull();
    const choices = within(screen.getByRole('group',{name:'教练标出的回合'})).getAllByRole('button');
    expect(choices.map(button=>button.textContent)).toEqual(['02:05先手','05:00撤退']);
    fireEvent.click(choices[0]);
    expect(screen.getByRole('heading',{name:'先手'})).toBeTruthy();
    expect(screen.getByText('02:00 – 03:00')).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'回看这波'}));
    expect(props.onStop).toHaveBeenCalledWith(1);
    fireEvent.click(screen.getByRole('button',{name:/02:05.7/}));
    expect(props.onTime).toHaveBeenCalledWith(125.7,'log:death:1');
  });

  it('retains a manual clock through zoom, shows missing final income/XP and drops stale captions', () => {
    render(<InkTrends {...props}/>);
    const select = screen.getByRole('combobox');
    fireEvent.change(select,{target:{value:'13'}});
    fireEvent.click(screen.getByRole('button',{name:'放大这段'}));
    expect(screen.getByText('12:00 – 12:32')).toBeTruthy();
    expect(screen.queryByRole('heading',{name:'撤退'})).toBeNull();
    expect(screen.getByText('—')).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'去看回放'}));
    expect(props.onTime).toHaveBeenCalledWith(752);
  });

  it('renders the available metric without coach stops in all four languages, and hides empty charts', () => {
    const {rerender,container} = render(<InkTrends {...props} board={{...b,events:[],trends:null}}/>);
    expect(container.children).toHaveLength(0);
    for (const lang of ['zh','en','ru','es'] as const) {
      rerender(<InkTrends {...props} stops={[]} lang={lang} board={{...b,events:[]}}/>);
      expect(screen.getByRole('combobox')).toBeTruthy();
      expect(screen.queryByRole('group')).toBeNull();
      expect(container.textContent).not.toMatch(/null|NaN|undefined/);
    }
  });
});
