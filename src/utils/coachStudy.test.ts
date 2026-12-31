import { expect, it, describe } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';
import { runDeepReview } from '../../lib/agent/deepReview.js';
import { runChat } from '../../lib/agent/chat.js';
import { studyComplete } from '../../scripts/coach-study.mjs';
import { playbackOf } from '../../lib/agent/playback.js';
import { activeControl, impactAt, coachStops, sequenceOf, type Playback } from '../studio/playback';
import { programme } from '../studio/director';
import type { DeepReview } from '../agent/api';

const trace=linkHeroNames(JSON.parse(gunzipSync(readFileSync(
  'packages/review-engine/test/fixtures/trace-9100904020.json.gz')).toString()));
const args={
  trace, hero:'beastmaster', complete:studyComplete,
  match:JSON.parse(readFileSync('src/fixtures/agent/match9100904020.scoreboard.json','utf8')),
};

// A valid tool ref isn't enough. The desk must find the right authored
// decision even if a phase summary cites the same action again.
function routes(review:DeepReview, board:Playback, stops:ReturnType<typeof coachStops>) {
  const second = (index?:number) => index == null ? null : Math.floor(stops[index].t);
  return programme(board,review,stops,0).map(({index,setup,compare}) =>
    [second(index),second(setup),second(compare)]);
}

describe('offline rehearsal through the real tools, verifier and desk',()=>{
  it.each(['zh','en','ru','es'])('keeps the verdict, jump time and event order together in %s', async(lang)=>{
    const session={...args,lang};
    const result=await runDeepReview(session);
    expect(result.status).toBe('ok');
    if (!('review' in result && 'verification' in result)) throw new Error('missing verified review');
    expect(result.verification).toMatchObject({repaired:false,dropped:0,first_pass_problems:0});
    const board=playbackOf(trace,'beastmaster',lang) as Playback;
    const stops=coachStops(result.review as DeepReview,board);
    expect(routes(result.review as DeepReview,board,stops)).toEqual([
      [1506,null,1641], [1519,1506,2350], [1829,1825,1641], [2007,null,2350],
    ]);
    const turn=stops.find(s=>s.t===1829)!;
    const sequence = (at: number) => {
      const stop=stops.find(s=>s.t===at)!;
      return sequenceOf(stop.evidence,board,stop.t).map(e=>[e.ref,e.t]);
    };
    expect(sequence(turn.t)).toEqual([
      ['log:effect:235',1828.6],['log:death:61',1828.8],
      ['log:cast:1253',1832.9],['log:death:62',1833],['log:death:63',1833.7],
    ]);
    expect(sequence(1825)).toEqual([
      ['log:cast:1242',1825.6],['log:death:60',1826.5],['log:death:63',1833.7],
      ['log:item_use:818',1834.7],['log:death:64',1837],
    ]);
    expect(sequence(2350)).toEqual([
      ['log:cast:1606',2350.3],['log:effect:322',2350.5],['log:cast:1610',2353.8],
      ['log:cast:1613',2355.3],['log:death:83',2356.5],
    ]);
    const sven = board.heroes.findIndex(h=>h.hero==='sven');
    expect(impactAt(board,sven,1828.6)).toEqual({kind:'taunted',t:1828.6});
    expect(activeControl(board.heroes[sven],turn.t)).toContain('taunted');
    expect(activeControl(board.heroes[sven],1832)).not.toContain('taunted');
    for(const [question,seconds] of [
      ['4:39 对线',279],['接尸王',1519],['27:27',1641],
      ['30:29',1829],['现在喊斯温回头保天怒，来得及吗？',1829],['那这个吼要省吗？',1825],['33:27',2007],['这盘出装怎么改？',2156],['39:10',2350],['最后一波',2515],['阵容怎么赢',1087],
    ] as const) {
      const answer=await runChat({...session,question});
      expect(answer.status,question).toBe('ok');
      expect(answer.unverified,question).toEqual([]);
      expect(answer.replay_time,question).toBe(seconds);
      expect(answer.text).toContain(stops.find(s=>Math.floor(s.t)===seconds)!.detail);
    }
  });
});

it('does not attribute Beastmaster’s tower push to the opposing team in the study', async()=>{
  const session={...args,hero:'phantom_assassin',lang:'zh'};
  const result=await runDeepReview(session);
  if (!('review' in result && 'verification' in result)) throw new Error('missing reverse angle');
  const board=playbackOf(trace,session.hero,session.lang) as Playback;
  const [turn]=coachStops(result.review as DeepReview,board);
  expect(result.verification).toMatchObject({repaired:false,dropped:0,first_pass_problems:0});
  expect(turn.t).toBe(1829);
  expect(turn.detail).toContain('幻刺先切天怒');
  expect(result.review?.game_plan?.why).not.toContain('你们连拆三座一塔');
  expect((await runChat({...session,question:'怎么进场？'})).text).toContain(turn.detail);
});

describe('second match, with the counterexample told from both sides',()=>{
  const laneTrace=linkHeroNames(JSON.parse(gunzipSync(readFileSync('evals/coach/trace-9080127650.json.gz')).toString()));
  const laneBoard=JSON.parse(readFileSync('evals/coach/match9080127650.public.json','utf8'));
  it.each(['zh','en','ru','es'])('uses that roster, result, controls and ability event in %s',async lang=>{
    const choices = [
      ['night_stalker','第二波小鱼有诅咒',270],
      ['slark','想换莱恩，值吗？',940],
      ['witch_doctor','我插了几只眼？',424],
    ] as const;
    for(const [hero,question,first] of choices){
      const session={trace:laneTrace,match:laneBoard,lang,hero,complete:studyComplete};
      const result=await runDeepReview(session);
      if (!('review' in result && 'verification' in result)) throw new Error('No review for '+hero);
      expect(result.verification).toMatchObject({repaired:false,dropped:0,first_pass_problems:0});
      const board=playbackOf(laneTrace,hero,lang) as Playback;
      expect(board.end).toBe('ancient');
      expect(board.to).toBe(1906.8);
      expect(board.heroes.find(h=>h.side==='me')?.hero).toBe(hero);
      const stops=coachStops(result.review as DeepReview,board);
      expect(stops[0].t).toBe(first);
      if (hero==='night_stalker') {
        expect(routes(result.review as DeepReview,board,stops)).toEqual([
          [270,null,940], [490,null,940], [940,null,490],
        ]);
      }
      const fight=stops.find(s=>s.t===940)!;
      expect(sequenceOf(fight.evidence,board,940).map(e=>e.t)).toEqual([940.3,941.1,942.2,942.5,946.2]);
      expect(impactAt(board,1,941.1)).toEqual({t:941.1,kind:'silenced'});
      expect(activeControl(board.heroes[1],942)).toContain('silenced');
      const answer=await runChat({...session,question});
      expect(answer).toMatchObject({status:'ok',replay_time:first,unverified:[]});
      expect(answer.text).toContain(stops[0].detail);
    }
  });
});

it('follows the inspected BKB in this fight and declines unrelated clocks in the recorded demo', async()=>{
  const ask=(time:number)=>runChat({...args,lang:'zh',question:'她开黑皇杖了吗？',playhead:{time,focus:'phantom_assassin'}});
  const roar=await ask(1647.4);
  expect(roar.status).toBe('ok');
  expect(roar.unverified).toEqual([]);
  expect(roar.text).toContain('27:27 幻刺开了黑皇杖，原始咆哮照样晕住了她');
  expect(roar.replay_time).toBeUndefined();
  const sky=await ask(1834.7);
  expect(sky.unverified).toEqual([]);
  expect(sky.text).toContain('幻刺先杀天怒，再开黑皇杖');
  expect((await ask(2515)).text).toContain('没有预录讲解');
  expect((await runChat({...args,lang:'zh',question:'这里呢？',playhead:{time:420,focus:'beastmaster'}})).text).toContain('没有预录讲解');
});

it('does not pass off the study trace as a game entered under an automated-test ID',async()=>{
  const {createMockAgent, AGENT_MATCH, AGENT_GONE}=await import('../../scripts/mock-agent.mjs');
  const mock = createMockAgent({root:process.cwd(),resolveClientIp:()=> 'local',completion:studyComplete});
  expect((await mock.getMatchDetail(AGENT_MATCH)).match_id).toBe(AGENT_MATCH);
  for(const id of [AGENT_GONE,9100904100,9100904999]){
    expect(mock.knows(id)).toBe(false);
    await expect(mock.getMatchDetail(id)).rejects.toMatchObject({status:404});
  }
});

it.each(['zh','en','ru','es'])('keeps Sven’s choice to cover Undying separate from starting the fight in %s',async lang=>{
  const session={...args,hero:'sven',lang};
  const result=await runDeepReview(session);
  if(!('review' in result && 'verification' in result)) throw new Error('No Sven review');
  expect(result.verification).toMatchObject({dropped:0,repaired:false,first_pass_problems:0});
  const b=playbackOf(trace,'sven',lang) as Playback;
  const stops=coachStops(result.review as DeepReview,b);
  expect(stops[0].t).toBe(1658.2);
  expect(sequenceOf(stops[0].evidence,b,1658.2).map(e=>e.t)).toEqual([1658.2,1660.3,1661.2,1661.2,1668.4]);
  expect(stops[1].t).toBe(1829);
  for(const stop of stops.slice(0,2)) {
    const reply=await runChat({...session,question:'这波呢？',playhead:{time:stop.t,focus:'sven'}});
    expect(reply.unverified).toEqual([]);
    expect(reply.text).toContain(stop.detail);
  }
});
