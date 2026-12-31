// @vitest-environment jsdom
import React from 'react';
import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { DeepReview } from '../agent/api';
import type { Playback } from './playback';
import { coachStops } from './playback';
import { InkDecisions } from './InkDecisions';
import { MatchReading } from './MatchReading';

it('pages through one side without changing the other or playing a stale example',()=>{
  const board: Playback = {
    status:'ok',match_id:'12345',me:'axe',from:0,to:300,half:8192,interval:1,end:'ancient',gaps:[],heroes:[],names:{},
    events:[{ref:'log:death:1',cite:'death:axe:1',t:130.7,kind:'death'}],
  };
  const source = {clock:'02:10',fact:'Axe died.',refs:['death:axe:1']};
  const review: DeepReview = {
    match_id:12345,schema:'test',lang:'en',hero:'axe',verdict:'Group up.',blind_spots:[],
    highlights:[{title:'The push',detail:'You took the tower.',evidence:[]}],
    findings:[
      {title:'The chase',claim:'No backup.',actions:[],evidence:[]},
      {title:'The jump',claim:'Early.',actions:[{when:'Before jumping',do:'Check allies',why:'Your team needs to follow.'}],evidence:[source]},
    ],
  };
  const props = {board,review,stops:coachStops(review,board),visit:vi.fn(),cue:vi.fn(),jump:vi.fn(),onTime:vi.fn()};
  for (const [lang,next] of [['en','Next example'],['zh','下一个例子'],['es','Ejemplo siguiente'],['ru','Следующий пример']] as const) {
    const {unmount,container} = render(<InkDecisions {...props} lang={lang}/>);
    const pager=screen.getByRole('button',{name:new RegExp(next)});
    fireEvent.click(pager);
    expect(screen.getByRole('heading',{name:'The push'})).toBeTruthy();
    expect(screen.getByRole('heading',{name:'The jump'})).toBeTruthy();
    expect(screen.getByText('Your team needs to follow.')).toBeTruthy();
    fireEvent.click(screen.getByRole('group',{name:/Replay log|录像记录|Registro de partida|Запись матча/}).querySelector('button')!);
    expect(props.onTime).toHaveBeenCalledWith(130.7,'log:death:1');
    fireEvent.click(pager);
    expect(screen.getByRole('heading',{name:'The chase'})).toBeTruthy();
    expect(container.textContent).not.toContain('02:10.7');
    expect(props.visit).not.toHaveBeenCalled();
    unmount();
    vi.clearAllMocks();
  }
});

it('opens only the featured chapter on the cited frame, even on a shared clock',()=>{
  const source = {clock:'03:10',fact:'Axe blinked.',refs:['log:item_use:73']};
  const review: DeepReview = {match_id:12345,schema:'test',lang:'en',hero:'axe',verdict:'Fight together.',findings:[],highlights:[],blind_spots:[]};
  const pause = {title:'The blink',t:190.4,detail:'',evidence:[source]};
  const jump=vi.fn();
  const renderLead = (chapter?: typeof pause) => <MatchReading review={review} lang="en" ink pause={chapter} jump={jump}/>;
  const { rerender, unmount } = render(renderLead(pause));
  fireEvent.click(screen.getByRole('button',{name:/Watch the play.*03:10.4.*The blink/}));
  expect(jump).toHaveBeenCalledWith(190.4,undefined,source,'log:item_use:73');
  for (const invalid of [undefined,{...pause,evidence:[]},{...pause,t:NaN}]) {
    rerender(renderLead(invalid));
    expect(screen.queryByRole('button')).toBeNull();
  }
  unmount();
});
