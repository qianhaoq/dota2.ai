import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';
import { playbackOf } from '../../lib/agent/playback.js';
import { decisionDistances, decisionRows } from './inkCitations';
import { MatchReading } from './MatchReading';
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

describe('the replay clock on a decision card',()=>{
  const trace = linkHeroNames(JSON.parse(gunzipSync(readFileSync(new URL(
    '../../packages/review-engine/test/fixtures/trace-9100904020.json.gz',import.meta.url))).toString()));
  const b = playbackOf(trace,'beastmaster','zh') as Playback;
  const fight = {refs:['fights:beastmaster:9'],clock:'25:25',fact:'斯温在14151外，天怒距离1631。25:19原始咆哮命中斧王。'};
  const death = {refs:['death:beastmaster:7'],clock:'25:30',fact:'25:26幻影突袭，25:30你阵亡。'};
  const evidence = [fight,death];
  const action = {when:'塔倒了',do:'喊退',why:'斯温在下路'};
  const finding = {title:'少人时接团',claim:'交完大招还在打。',actions:[action,{...action,do:'等支援'}],evidence};
  const review: DeepReview = {match_id:9100904020,hero:b.me,lang:'zh',schema:'test',
    findings:[finding,{...finding,title:'第二个例子'}],highlights:[],verdict:'先拿塔。',blind_spots:[]};
  const rows = decisionRows(evidence,b,1525.5);
  it('identifies a named cast inside its own cited fight, and separates the two deaths and two distance measurements',()=>{
    expect(rows.map(r=>[r.t,r.ref])).toEqual([[1519.8,'log:cast:1002'],[1525.5,'log:death:51'],[1530.6,'log:death:53']]);
    expect(decisionDistances(rows,evidence,b,'zh')).toEqual({from:1510,at:1519,allies:[
      {name:'斯温',field:14151,actual:12484},{name:'天怒法师',field:1631,actual:3828},
    ]});
    const noop=()=>{};
    const html=renderToStaticMarkup(<InkDecisions review={review} board={b} stops={coachStops(review,b)}
      lang="zh" visit={noop} jump={noop} cue={noop} onTime={noop}/>);
    expect(html).toContain('下一个例子');
    expect(html).not.toContain('第二个例子');
    expect(html).toContain('塔倒了，喊退');
    expect(html).toContain('斯温在下路');
    expect(html).toContain('等支援');
    expect(html.indexOf('斯温在下路')).toBeLessThan(html.indexOf('交完大招还在打'));
    for(const time of ['25:19.8','25:25.5','25:30.6']) expect(html).toContain(time);
  });
  it('leaves unknowns out for missing samples, unnamed or ambiguous casts, or a different citation',()=>{
    for(const fact of ['25:19 原始咆哮。','25:19 斧王。','25:18原始咆哮命中斧王。','25:19 天怒放大。原始咆哮命中斧王。']){
      expect(decisionRows([{...fight,fact}],b,1525.5).map(r=>r.t)).toEqual([1525.5]);
    }
    const en={...b,names:{...b.names,axe:'Axe',beastmaster_primal_roar:'Primal Roar'}};
    for (const [target,expected] of [['Axe',[1519.8,1525.5]],['Axel',[1525.5]]] as const) {
      expect(decisionRows([{...fight,fact:'25:19 Primal Roar on '+target+'.'}],en,1525.5).map(r=>r.t)).toEqual(expected);
    }
    const missing = {...b,heroes:b.heroes.map(u=>({...u,samples:[]}))};
    expect(decisionDistances(rows,evidence,missing,'zh')).toBeUndefined();
    expect(decisionDistances(rows,[death],b,'zh')).toBeUndefined();
    expect(decisionDistances(rows,[{...fight,fact:'斯温有14151金。'}],b,'zh')).toBeUndefined();
    const duplicate = {...b,events:[...b.events,{...rows[0],ref:'log:cast:9999'}]};
    for (const replay of [duplicate,{...b,gaps:['casts']}]) {
      expect(decisionRows([fight],replay,1525.5).map(r=>r.t)).toEqual([1525.5]);
    }
  });
  it('only expands objective aliases when the original evidence identifies their clocks',()=>{
    const towers = {refs:['farm:beastmaster:b1','farm:beastmaster:b2','farm:beastmaster:b3'],
      clock:'18:07',fact:'18:07 上塔，18:45 中塔，19:46 下塔。'};
    expect(decisionRows([towers],b,1008).map(r=>r.t)).toEqual([1087.9,1125.3,1186.3]);
    expect(decisionRows([{...towers,fact:'18:07 上塔。'}],b,1008).map(r=>r.t)).toEqual([1087.9]);
    expect(decisionRows([{...towers,refs:[]}],b,1008)).toEqual([]);
  });
  it('keeps the full rationale and its links when the summary is condensed',()=>{
    const r = {...review, game_plan:{why:'25:19 '+ '和队友一起撤。'.repeat(16),evidence:[]},
      draft_blueprint:{win_condition:'推进时等斯温。'} as DeepReview['draft_blueprint']};
    const html=renderToStaticMarkup(<MatchReading review={r} lang="zh" ink jump={()=>{}}/>);
    expect(html).toContain('推进时等斯温。');
    expect(html).toMatch(/<details class="ink-commentary">.*ag-clock-jump.*25:19.*和队友一起撤。.*<\/details>/);
  });
});
