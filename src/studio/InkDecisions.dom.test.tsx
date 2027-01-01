// @vitest-environment jsdom
import React from 'react';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';
import { playbackOf } from '../../lib/agent/playback.js';
import type { DeepReview } from '../agent/api';
import type { Playback } from './playback';
import { coachStops } from './playback';
import { InkDecisions } from './InkDecisions';
import { MatchReading } from './MatchReading';
import { ReplayDesk } from './ReplayDesk';

it('returns from an actual replay pause to the same two examples and resets them for a new review', () => {
  const trace=linkHeroNames(JSON.parse(gunzipSync(readFileSync('packages/review-engine/test/fixtures/trace-9100904020.json.gz')).toString()));
  const board=playbackOf(trace,'beastmaster','zh') as Playback;
  const roar=(clock:string,n:number)=>[{clock,refs:['cast:beastmaster:primal_roar:'+n],fact:'原始咆哮'}];
  const review:DeepReview={
    match_id:9100904020,schema:'test',hero:board.me,lang:'zh',verdict:'谁能接上伤害？',blind_spots:[],
    highlights:[
      {title:'留下控制',detail:'先看站位',evidence:[]},
      {title:'守家时吼斧王',detail:'天怒能接大',evidence:roar('33:27',8)},
    ],
    findings:[
      {title:'沟通时机',claim:'先问队友',actions:[],evidence:[]},
      {title:'拆塔后吼斧王',claim:'天怒还没大',actions:[],evidence:roar('25:19',5)},
    ],
  };
  const bookmark={};
  const desk=(r:DeepReview)=><ReplayDesk review={r} board={board} lang="zh" bookmark={bookmark}
    initialTime={null} question="" chatting={null} chat={{current:null}} hasChat={false}
    onPlayer={()=>{}} team={null} won={false}/>;
  const view=render(desk(review));
  const summary=()=>within(view.container.querySelector<HTMLElement>('.ink-decisions')!);
  const root=view.container.querySelector<HTMLElement>('.rd-desk')!;
  root.scrollIntoView=vi.fn();
  try {
    for(const next of summary().getAllByRole('button',{name:/下一个例子/})) fireEvent.click(next);
    fireEvent.click(summary().getByRole('button',{name:/看这一波.*25:19\.8.*拆塔后吼斧王/}));
    expect(view.container.querySelector('.ink-decisions')).toBeNull();
    expect(view.container.querySelector('.rd-kicker time')?.textContent).toBe('25:19.8');
    fireEvent.click(view.getByRole('button',{name:'整局判断'}));
    expect(summary().getByRole('heading',{name:'守家时吼斧王'})).toBeTruthy();
    expect(summary().getByRole('heading',{name:'拆塔后吼斧王'})).toBeTruthy();
    fireEvent.click(summary().getByRole('button',{name:/可以改.*上一个例子/}));
    fireEvent.click(summary().getByRole('button',{name:/看这一波.*33:27\.4.*守家时吼斧王/}));
    expect(view.container.querySelector('.rd-kicker time')?.textContent).toBe('33:27.4');
    fireEvent.keyDown(root,{key:'Escape'});
    expect(summary().getByRole('heading',{name:'守家时吼斧王'})).toBeTruthy();
    expect(summary().getByRole('heading',{name:'沟通时机'})).toBeTruthy();
    fireEvent.click(summary().getByRole('button',{name:/可以改.*下一个例子/}));
    view.rerender(desk({...review,verdict:'再看先手时机。'}));
    expect(summary().getByRole('heading',{name:'留下控制'})).toBeTruthy();
    expect(summary().getByRole('heading',{name:'沟通时机'})).toBeTruthy();
  } finally {view.unmount();}
});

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
