import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { DeepReview } from '../agent/api';
import { MatchNotes, MatchReading, matchLead, matchNotes, matchExamples, moveAt, actionLine, openingPause } from './MatchReading';
import { coachStops, type Playback } from './playback';

const board = { me:'beastmaster', match_id:'9100904020', from:0, to:2551, events:[] } as unknown as Playback;
const early = { title:'守住经验', detail:'队友离开后退到兵线后面。', evidence:[{refs:['death:beastmaster:1'],clock:'0:47',fact:'阵亡'}] };
const tower = { title:'拿塔后先撤', detail:'斯温在另一边。', evidence:[{refs:['state:1505'],clock:'25:05',fact:'位置'}] };
const review: DeepReview = {
  schema:'test', lang:'zh', hero:board.me, match_id:9100904020,
  verdict:'抢在幻刺成型前拔掉外塔。', story:[early,tower],
  game_plan:{ why:'25:05 塔已拆掉，斯温还在另一路。', evidence:tower.evidence },
  highlights:[{ ...early,title:'没拖节奏',detail:'拿到神杖就带队拆塔。' }],
  findings:[{ ...tower, title:'留太久', claim:'没等输出位。',
    actions:[{ when:'斯温还在下路时',do:'带队撤回河道',why:'斧王能跳进来' }]}],
  blind_spots:[],
};
const stops = coachStops(review, board);
const html = (r:DeepReview) => renderToStaticMarkup(<MatchReading review={r} lang={r.lang} pause={stops[openingPause(r,stops)]}/>);

describe('what the player learns before touching the recording', () => {
  it('keeps the finding’s own evidence when a story and two decisions share a clock',()=>{
    const anchor={refs:['state:second'],clock:'25:05',fact:'行动前的位置'};
    const nuance={...review.findings[0],evidence:[anchor]};
    const candidate={...review,findings:[nuance]};
    const joint=[{...stops.find(s=>s.t===1505)!,anchors:[...tower.evidence,anchor]}];
    const examples=matchExamples(candidate,joint);
    expect(examples.adjust[0].anchor).toBe(anchor);
    expect(examples.adjust[0].index).toBe(0);
    expect(moveAt(candidate,joint[0])).toBeUndefined();
    expect(moveAt(candidate,{...joint[0],title:nuance.title,anchors:[anchor]})).toBe(nuance.actions![0]);
    const view=renderToStaticMarkup(<MatchReading lang="zh" review={candidate}
      guide={{examples,selected:{part:'adjust',n:0},stops:joint,open:()=>{},inspect:()=>{}}}/>);
    expect(view).toContain('带队撤回河道');
    expect(view).not.toContain(tower.detail);
    expect(view).not.toContain('下局');
  });
  it('shows an untimed note as written without borrowing a time or adding missing alternatives',()=>{
    const source={refs:['match:me'],fact:'关键装备未到'};
    const candidate={...review,highlights:[],findings:[{title:'先撤',claim:'正面接不了',evidence:[source],actions:[]}]};
    const examples=matchExamples(candidate,stops);
    expect(examples.adjust[0]).toMatchObject({index:-1,anchor:undefined});
    const view=renderToStaticMarkup(<MatchReading lang="zh" review={candidate}
      guide={{examples,selected:{part:'adjust',n:0},stops,open:()=>{},inspect:()=>{}}}/>);
    expect(view).toContain('正面接不了');
    expect(view).toContain('录像记录');
    expect(view).not.toMatch(/<time|哪里做得好|rd-task|25:05/);
  });
  it('preserves a complete condition without repeating punctuation',()=>{
    expect(actionLine({when:'塔拆了，',do:' 就撤。',why:''},'zh')).toBe('塔拆了，就撤。');
    expect(actionLine({when:'Once it falls,',do:'back off.',why:''},'en')).toBe('Once it falls, back off.');
  });
  it('surfaces the measured distance only for the same ally, clock and reading in the opening explanation',()=>{
    const sample={hero:'斯温',from:1510,at:1519,actual:12484,field:14151};
    const show=(why:string)=>renderToStaticMarkup(<MatchReading lang="zh" measurements={[null,sample]}
      review={{...review,game_plan:{why,evidence:[]}}} jump={()=>{}}/>);
    const updated=show('18:07–19:46 拆塔；但25:19你在斯温14,151外先手。');
    expect(updated).toContain('斯温离你 12,484。');
    expect(updated).not.toContain('14,151');
    expect(updated).toContain(review.verdict);
    for (const why of ['25:10斯温距14,151。','25:19天怒距14,151。','25:19斯温距14,151经济还有差距。',
      '25:19你交大，开战时斯温距14,151。','25:19斯温距交战中心14,151。','斯温距14,151。']) {
      expect(show(why)).toContain('14,151');
      expect(show(why)).not.toContain('斯温离你 12,484。');
    }
  });
  it('keeps the cited push in the lead when the coach pauses five seconds after the first hit',()=>{
    const ref='sieges:beastmaster:7';
    const push={...tower,clock:'25:05',evidence:[{refs:[ref],clock:'25:00',fact:'拆塔'}]};
    const later={...early,evidence:[{refs:['fights:beastmaster:11'],clock:'30:26',fact:'参团'}]};
    const story={...review,story:[push,later],game_plan:{why:'25:00 领先，30:26 又接了一波。',evidence:push.evidence}};
    const rows=coachStops(story,{...board,events:[{kind:'building',ref:'log:building:5',cite:ref,pushFrom:1500,t:1505.9}]});
    expect(rows[openingPause(story,rows)].t).toBe(1505.9);
    expect(rows[openingPause({...story,verdict:'30:26 这一波先看。'},rows)].t).toBe(1826);
  });
  it('does not use the first lane stat as a substitute for the coach’s chosen opening', () => {
    const lane={...early,evidence:[{refs:['lane:beastmaster'],clock:'10:00',fact:'补刀'}]};
    const other={...early,evidence:[{refs:['state:1830'],clock:'30:30',fact:'参团'}]};
    const story={...review,story:[tower,other],highlights:[lane],game_plan:{
      why:'10:00 还没拉开。25:25 这波少了一个人。',evidence:lane.evidence,
    }};
    const rows=coachStops(story,board);
    expect(rows.map(s=>s.t)).toContain(600);
    const start=(r:DeepReview)=>rows[openingPause(r,rows)].t;
    expect(start(story)).toBe(1505);
    expect(start({...story,game_plan:{...story.game_plan,why:'10:00 持平，30:30 决定了胜负。'}})).toBe(1830);
    expect(start({...story,verdict:'10:00 这波决定了后面怎么打。'})).toBe(600);
    expect(start({...story,story:[]})).toBe(600);
    expect(start({...story,story:[early]})).toBe(600);
    expect(start({...story,game_plan:undefined,verdict:'没有精确时间。'})).toBe(1505);
  });
  it('shows the match read, why it turned, a good play and an alternative with its own condition', () => {
    const view = html(review);
    for (const phrase of [review.verdict,review.game_plan!.why!,review.highlights[0].detail,'斯温还在下路时，带队撤回河道']) {
      expect(view).toContain(phrase);
    }
    expect(view).not.toContain('守住经验');
    expect(view).not.toMatch(/<select|<details/);
    expect(stops[openingPause(review,stops)].t).toBe(1505);
    expect(openingPause({...review,verdict:'28:15 拆塔。',game_plan:undefined},stops)).toBe(0);
  });
  it('never turns a local fallback into the game plan or invents a missing critique', () => {
    const r = {...review,verdict:early.title, highlights:[],findings:[]};
    expect(matchLead(r).sentence).toBe(review.game_plan?.why);
    expect(html(r)).not.toMatch(/打得好|可以改/);
    expect(html({...r,game_plan:undefined})).toContain('本局复盘');
    expect(html({...r,game_plan:undefined})).not.toContain('这局怎么赢');
  });
  it('does not cut a qualification off a long verdict or misread a decimal as a sentence ending', () => {
    const sentence = 'Your 2.5k lead ' + 'mattered '.repeat(24) + 'only if you could siege together.';
    const r = {...review,verdict:sentence+' More.',lang:'en' as const,game_plan:undefined};
    expect(matchLead(r).sentence).toBe(sentence);
    expect(html(r)).toContain(sentence);
  });
  it('does not promote a local trade to the game read, even when the headline is long', () => {
    const r = {...review,game_plan:undefined, highlights:[], findings:[]};
    expect(html(r)).not.toContain(early.detail);
    const verdict = '00:47 这波换血没决定比赛，双方中期都能抱团推塔，哪边先拿到盾才决定了下一波谁能上高。';
    const view = html({...r,verdict});
    expect(view).toMatch(/<h1[^>]*>00:47 这波换血没决定比赛/);
    expect(view).not.toContain(early.title);
  });
  it('reads decisions in chronological order while retaining untimed and simultaneous notes', () => {
    const r = {...review,story:[tower,early,{...early,title:'等兵线'}, {...early,title:'没时间记录',evidence:[]}]};
    const moments = coachStops(r,board);
    expect(matchNotes(r,moments).map(([i,rows])=>[i,rows.length])).toEqual([[1,3],[0,2],[-1,1]]);
    const out = renderToStaticMarkup(<MatchNotes review={r} lang="zh" stops={moments} choose={()=>{}} selected={null} inspect={()=>{}}/>);
    expect(out.indexOf('守住经验')).toBeLessThan(out.indexOf('拿塔后先撤'));
    expect(out).toContain('没时间记录');
    expect(out).toContain('拿到神杖就带队拆塔。');
    expect(out).toContain('没等输出位。');
    expect(out).toContain('带队撤回河道');
    expect(out).not.toMatch(/<select|<details/);
  });
  it('shows the trade on the map even with a story and retains each conditional alternative',()=>{
    const r={...review,findings:review.findings.map(f=>({...f,actions:[...f.actions,
      {when:'斯温能赶到',do:'在兵线后等人',why:'防斧王跳'}]})),
      game_plan:{...review.game_plan!,tempo_check:[{phase:'mid' as const,should:'控住下波兵',
        actual:'推掉塔后进了野区',evidence:tower.evidence}]}};
    const out=renderToStaticMarkup(<MatchNotes review={r} lang="zh" stops={coachStops(r,board)}
      choose={()=>{}} selected={null} inspect={()=>{}}/>);
    for(const t of ['拿塔后先撤','带队撤回河道','在兵线后等人','运营选择','控住下波兵','本局实际','推掉塔后进了野区']) expect(out).toContain(t);
  });
  it('coalesces identical text without losing distinct sources or mutating the submitted review', () => {
    const extra = {refs:['timeline:1505-1520'],clock:'25:05',fact:'斯温的位置'};
    const r = {...review, story:[tower],highlights:[{...tower,evidence:[...tower.evidence,extra]}],findings:[]};
    const notes = matchNotes(r,coachStops(r,board));
    expect(notes[0][1]).toHaveLength(1);
    expect(notes[0][1][0].evidence).toEqual([...tower.evidence,extra]);
    expect(tower.evidence).toHaveLength(1);
  });
  it('still reads player decisions without story beats and does not require mistakes', () => {
    const r={...review,story:undefined};
    expect(matchNotes(r,coachStops(r,board)).flatMap(([,rows])=>rows.map(n=>n.kind))).toEqual(['keep','change']);
    expect(html({...r,findings:[]})).not.toContain('可以改');
    expect(html({...r,highlights:[]})).not.toContain('打得好');
  });
});
