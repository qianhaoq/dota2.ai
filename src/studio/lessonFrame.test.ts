import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { playbackOf } from '../../lib/agent/playback.js';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';
import type { CoachReport } from '../coach/types';
import { lessonFrame, lessonTrends } from './lessonFrame';
import type { Playback, Unit } from './playback';

const trace = linkHeroNames(JSON.parse(gunzipSync(readFileSync(
  'packages/review-engine/test/fixtures/trace-9100904020.json.gz')).toString()));
const real = playbackOf(trace, 'beastmaster', 'zh') as Playback;

function board(): Playback {
  const me: Unit = {
    hero:'axe', side:'me', icon:null, singleBody:true, samples:[[0,0,1,600,900,100,8]],
    controls:null, abilities:null, items:null,
  };
  return {
    status:'ok', match_id:'42', me:me.hero, from:0, to:155, half:8192, home:'northeast',
    interval:1, end:'last_sample', names:{}, gaps:[],
    heroes:[me, {
      hero:'sven', side:'enemy', icon:null, singleBody:true, samples:[[3,4,1,500,900,0,7]],
      controls:[[0,1,'rooted'], [1,3,'stunned']],
      abilities:[{key:'sven_gods_strength', ultimate:true, levels:[[0,1],[1,2]], cd:[[0,1,28]]}],
      items:[
        {key:'item_tpscroll', held:[[0,1]], cd:null},
        {key:'item_black_king_bar', held:[[1,2]], cd:[]},
      ],
    }, {...me, hero:'lina',side:'ally'}],
    events:[
      {t:0.2, kind:'cast', ref:'log:cast:0', actor:1, target:0, key:'sven_storm_bolt'},
      {t:0.3, kind:'item', ref:'log:item_use:0', actor:1, key:'item_tpscroll'},
      {t:0.5, kind:'death', ref:'log:death:0', target:1},
      {t:90.2, kind:'death', ref:'log:death:1', target:0},
      {t:90.2, kind:'death', ref:'log:death:2', target:2},
    ],
    trends:{xp:[0,110,-90], gold:{kind:'net_worth',lead:[0,-80,120]}},
  };
}

describe('The pause belongs to the player', () => {
  it('projects ten seats and only the logged actions at or before a fractional pause', () => {
    const seats = lessonFrame(real, 1832.8);
    expect(seats).toHaveLength(10);
    const pa = seats.find(s => s.hero === 'phantom_assassin')!;
    expect(pa.actions?.map(e => e.t)).toEqual([1832.2]);
    expect(lessonFrame(real, 1832.9)[pa.index].actions?.map(e => e.t)).toEqual([1832.2,1832.9]);
    expect(lessonFrame(real, 1833).find(s => s.side === 'me')).toMatchObject({
      hero:'beastmaster', hp:2165, maxHp:2755, mana:786, level:18, distance:null,
    });
    expect(lessonFrame(real, 1833)[pa.index].distance).toBe(Math.round(Math.hypot(934,426)));
  });

  it('does not reveal later items, skill levels, timer resets, control or casts', () => {
    const b = board();
    const pause = lessonFrame(b, 0.2);
    expect(pause[1]).toMatchObject({
      at:0, alive:true, mana:0, distance:5, controls:['rooted'],
      ultimates:[{key:'sven_gods_strength',level:1,cd:{cooling:true,seconds:28}}],
      items:[{key:'item_tpscroll',cd:null}], actions:[{ref:'log:cast:0'}],
    });
    const cut = board();
    cut.events = cut.events.slice(0,1);
    const enemy = cut.heroes[1];
    enemy.controls = [[0,30,'rooted']];
    enemy.items = enemy.items!.slice(0,1);
    enemy.abilities![0].cd = [[0,28,28]];
    enemy.abilities![0].levels = [[0,1]];
    expect(lessonFrame(cut,0.2)).toEqual(pause);
    expect(lessonFrame(b, 8)[1].actions).toBeNull();
    expect(lessonFrame(b, 0.5)[1]).toMatchObject({alive:false, hp:null, mana:null, distance:null, controls:null});
    b.events[2].kind = 'revive';
    expect(lessonFrame(b, 0.5)[1]).toMatchObject({alive:null, hp:null, distance:null});
    b.events[2].target = 0;
    expect(lessonFrame(b, 0.5)[1].distance).toBeNull();
  });

  it('keeps missing sources, truncated timers and ambiguous bodies unknown', () => {
    const b = board();
    const unit = b.heroes[1];
    unit.abilities![0].cd = [[0,1]];
    expect(lessonFrame(b, 0)[1].ultimates?.[0].cd).toEqual({cooling:true,seconds:null});
    unit.samples = [null];
    unit.controls = unit.items = unit.abilities = null;
    expect(lessonFrame(b, 0)[1]).toMatchObject({
      alive:null, hp:null, maxHp:null, mana:null, level:null, distance:null, controls:null,
      ultimates:null, items:null, actions:null,
    });
    delete b.heroes[0].singleBody;
    expect(lessonFrame(b, 0)[0]).toMatchObject({alive:null,hp:null,level:null});
    for (const t of [NaN,-1,156]) expect(lessonFrame(b,t)).toEqual([]);
  });
});

describe('Observed leads at two pauses', () => {
  it('uses whole minutes for economy and XP, exact steps for deaths and no future values', () => {
    const b = board();
    expect(lessonTrends(b,0.5,90.1)).toEqual([
      {key:'net_worth',from:0,to:60,before:0,after:-80},
      {key:'xp',from:0,to:60,before:0,after:110},
      {key:'deaths',from:0.5,to:90.1,before:1,after:1},
    ]);
    expect(lessonTrends(b,90.1,90.2)).toEqual([{key:'deaths',from:90.1,to:90.2,before:1,after:-1}]);
    expect(lessonTrends(b,90.1,155)[1]).toEqual({key:'xp',from:60,to:120,before:110,after:-90});
  });

  it('uses the same scoreboard perspective and verified kill credit as the chart', () => {
    const b = board();
    const report = {match:{id:42,score:[2,1]},timeline:{radiant_gold_adv:[0,400,220]}} as CoachReport;
    expect(lessonTrends(b,60,120,report)).toEqual([
      {key:'income',from:60,to:120,before:-400,after:-220},
      {key:'xp',from:60,to:120,before:110,after:-90},
      {key:'kills',from:60,to:120,before:1,after:-1},
    ]);
    expect(lessonTrends({...b,match_id:'43'},60,120,report)).toEqual(lessonTrends(b,60,120));
  });

  it('does not invent leads across missing samples, missing death logs or invalid ranges', () => {
    const b = board();
    b.gaps.push('deaths');
    b.trends!.xp![1] = null;
    b.trends!.gold!.lead[2] = null;
    expect(lessonTrends(b,60,120)).toEqual([]);
    b.trends = null;
    expect(lessonTrends(b,0,155)).toEqual([]);
    for (const [a,z] of [[NaN,60],[0,Infinity],[-1,60],[90,89],[120,120],[60,156]]) {
      expect(lessonTrends(board(),a,z)).toEqual([]);
    }
  });
});

it('keeps the fractional stun and cooldown clocks separate from whole-second positions',()=>{
  const before=lessonFrame(real,1647.4), after=lessonFrame(real,1647.5);
  expect(before[1].controls ?? []).not.toContain('stunned');
  expect(after[1].controls).toContain('stunned');
  expect(after[1].items?.find(i=>i.key==='item_black_king_bar')?.cd?.cooling).toBe(true);
  expect(after[6].ultimates?.find(i=>i.key==='beastmaster_primal_roar')?.cd?.cooling).toBe(true);
  expect(lessonFrame(real,1650.9)[1].controls ?? []).not.toContain('stunned');
  expect(before[1].at).toBe(after[1].at);
});
it('presents a linked revival as pending only through continuous down samples',()=>{
  const b=board();
  b.heroes[0].samples=[[0,0,1,60,90,10,8],[0,0,0,0,90,10,8],[0,0,1,90,90,10,8]];
  b.events=[{t:0.3,ref:'log:death:0',kind:'revive',target:0}];
  expect(lessonFrame(b,1)[0]).toMatchObject({reviving:true,alive:null});
  expect(lessonFrame(b,2)[0].reviving).toBeUndefined();
  b.heroes[0].samples[1]=null;
  expect(lessonFrame(b,1)[0].reviving).toBeUndefined();
});
