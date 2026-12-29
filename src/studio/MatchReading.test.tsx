import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { DeepReview } from '../agent/api';
import { MatchNotes, MatchReading, matchLead, matchNotes, openingPause } from './MatchReading';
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
