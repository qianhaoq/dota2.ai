import { describe, expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { InkDecisions, citedPlay } from './InkDecisions';
import type { Playback, Stop } from './playback';
import { coachStops } from './playback';
import type { DeepReview } from '../agent/api';

const anchor = { clock:'01:30', refs:['log:cast:1'], fact:'Roar' };
const other = { clock:'01:30', refs:['log:cast:2'], fact:'Dagger' };
const note = {title:'Good stun',detail:'The follow-up landed.',evidence:[anchor]};
const board: Playback = {
  status:'ok',match_id:'8829021',me:'axe',from:0,to:300,half:8192,interval:1,
  end:'ancient',gaps:[],heroes:[],names:{},
  events:[{ref:'log:cast:2',t:90,kind:'cast'},{ref:'log:cast:1',t:90,kind:'cast'}],
};
const stops: Stop[] = [{t:90,title:'Two actions',detail:'',evidence:[other],anchors:[other,anchor]}];

describe('the two sides of a replay decision',()=>{
  it('opens the cited correction separately from its positive example, never on an unsupported clock',()=>{
    const mistake = {clock:'02:00',refs:['log:death:3'],fact:'Died with roar ready.'};
    const comparison = {...anchor};
    const review: DeepReview = {hero:'axe',lang:'en',match_id:8829021,schema:'test',verdict:'A',
      findings:[{title:'Timing',claim:'Too late',actions:[],headline:{value:'02:00',label:'Death'},
        evidence:[comparison,mistake]}],highlights:[note],blind_spots:[]};
    const pauses = coachStops(review,board);
    expect(pauses.map(s => [s.title,s.t])).toEqual([['Timing',90]]);
    expect(pauses[0].evidence).toEqual([comparison,mistake]);
    expect(citedPlay(note,pauses,board).direct).toEqual({time:90,ref:'log:cast:1'});
    expect(citedPlay(review.findings[0],pauses,board).direct).toEqual({time:120,ref:'clock'});
    review.findings[0].headline!.value='02:58';
    expect(citedPlay(review.findings[0],pauses,board).direct).toBeUndefined();
    review.findings[0].headline!.value='02:00';
    review.findings[0].evidence.push({...mistake,refs:['log:death:4']});
    expect(citedPlay(review.findings[0],pauses,board).direct).toBeUndefined();
  });
  it('does not attribute a different commentary’s references to the same second',()=>{
    expect(citedPlay(note,stops,board)).toEqual({index:0, rows:[board.events[1]],direct:{time:90,ref:'log:cast:1'}});
    expect(citedPlay({...note,evidence:[]},stops,board)).toEqual({index:-1,rows:[]});
    expect(citedPlay(note,stops,{...board,events:[]})).toEqual({index:0,rows:[],direct:{time:90,ref:'clock'}});
  });
  it('does not create a correction or a jump when a review only contains an untimed positive',()=>{
    const review: DeepReview = {hero:'axe',lang:'en',match_id:8829021,schema:'test',verdict:'A',
      findings:[],highlights:[{...note,evidence:[]}],blind_spots:[]};
    const noop=()=>{};
    const markup=renderToStaticMarkup(<InkDecisions review={review} board={board} stops={stops}
      lang="en" visit={noop} jump={noop} cue={noop} onTime={noop}/>);
    expect(markup).toContain('The follow-up landed.');
    expect(markup).not.toContain('<button');
    expect(markup).not.toContain('What to change');
  });
});
