import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { goldLead, linkHeroNames } from '../../packages/review-engine/src/trace/index.js';
import { reviewToolkit, verifyReview } from '../../lib/agent/deepReview.js';
import { gameState } from '../../lib/agent/fightReport.js';
import { playChecks } from '../../lib/agent/review/playChecks.js';
import { resolveRef } from '../../lib/agent/evidence.js';
import { collectFacts } from '../../lib/agent/review/verify.js';

const trace = linkHeroNames(JSON.parse(gunzipSync(readFileSync(
  new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url)
)).toString()));
const match = JSON.parse(readFileSync(new URL('../fixtures/agent/match9100904020.scoreboard.json', import.meta.url), 'utf8'));
const hero = 'beastmaster', lang = 'zh';
const ref = 'fights:beastmaster:11';
const kit = reviewToolkit({ trace, hero, lang, match })!;
const overview: any = kit.runTool('fight_report', { hero });
const one: any = kit.runTool('fight_report', { hero, fight: 11 });
const sample = { minute_index: 30, source: 'match_record', ahead: 'enemy' };

describe('a team lead belongs to a particular minute and viewpoint', () => {
  it('binds contact, the first death, the scoreboard minute and the signed delta independently', () => {
    expect(match.radiant_gold_adv[30]).toBe(745);
    expect(one.fight).toMatchObject({ ref, clock:'30:26', engaged_at:'30:11', my_team_gold_lead:-745, gold_sample:sample });
    expect(overview.gold_source_at_engaged_minute).toBe('match_record');
    expect(overview.fights[10]).toMatchObject({ ref, engaged_at:'30:11', my_team_gold_lead:-745 });
    const state: any = kit.runTool('game_state', { hero, at:1811 });
    const decision: any = kit.runTool('decision_points', { hero });
    for (const row of [one.fight, decision.points.find((x:any) => x.ref === 'decision:beastmaster:33'), state]) {
      const actual = resolveRef(trace, row.ref, { hero, lang, match })!;
      expect(row.gold_sample).toEqual(sample);
      expect(actual.record).toMatchObject({ gold_sample: sample, my_team_gold_lead:-745 });
    }
    const checks = playChecks(hero);
    checks.observe(one.fight);
    expect(checks.revisit({story:[{evidence:[{refs:[ref]}]}]})).toMatchObject([
      {ref, gold_sample:sample, my_team_gold_lead:-745},
    ]);
  });

  it('rejects a story that says we were ahead even with all numbers correct in its evidence', () => {
    const review = (detail: string) => ({
      verdict:'v', findings:[], story:[{ clock:'30:26', title:'五人齐的一波打崩', detail,
        evidence:[{refs:[ref], clock:'30:26', fact:'30:26 我队 5 死、对面 3 死，进团时落后 745，五人全部参战'}] }],
    });
    for (const answer of [one, overview]) {
      const check = (text:string) => verifyReview(review(text), [kit.context, answer]).problems.filter(p => !p.soft);
      expect(check('领先只剩一点，五人全在还是打输，对面接着拆中二塔、拿不朽盾。')).toEqual([
        expect.objectContaining({ where:'story', kind:'play', text:expect.stringContaining('(match_record): enemy') }),
      ]);
      expect(check('我方经济落后，五个人都参战了。')).toEqual([]);
    }
  });

  it('checks explicit team claims in all four languages but leaves personal leads, questions and alternatives alone', () => {
    const checks = playChecks(hero);
    checks.observe(one.fight);
    const blocked = (s: string) => checks.contradictions(s,[ref],'30:26');
    for (const s of [
      '我方经济领先。','对面经济落后。','30:11 我们经济依然领先。','30:26 经济领先只剩一点。',
      '领先只剩一点，但五个人都没打过对面。','我方经济领先，斯温没有及时跟上。','经济领先的是我方。',
      'We were ahead in gold, but we did not win this fight.',
      'At 30:26, we were still ahead on gold.', 'The enemy was behind in gold.',
      'Мы были впереди по золоту.', 'Nuestro equipo iba por delante en oro.',
    ]) expect(blocked(s), s).toHaveLength(1);
    for (const s of [
      '你个人经济领先。','人头领先只剩一个。','幻影刺客经济领先。','领先的是等级。','我们经济领先过。',
      '假如我方经济领先。','之前我方经济领先，这时已经落后。','经济领先时要抓紧打。','敌方经济领先。',
      '我方经济领先吗？','对面的领先只剩一点。','我们从领先打到落后。','我们经济领先不了多久。',
      '经济领先的是对面。','经济领先的一方是对面。','我方经济领先优势已经消失。','领先只剩1个人头。','领先只剩1级。',
      'We were ahead on kills.', 'If we were ahead in gold.', 'Мы отставали по золоту.', 'Tu equipo iba por detrás en oro.',
      '31:30 我方经济领先。','30:11 到 30:26 我方经济领先。','30:17 我方经济领先。',
    ]) expect(blocked(s),s).toEqual([]);
    expect(checks.contradictions('30:26 经济领先。', [], null, true)).toHaveLength(1);
    expect(checks.contradictions('经济领先。',[],null,true)).toEqual([]);
    expect(checks.contradictions('经济领先。',['fights:beastmaster:13'],'30:26')).toEqual([]);
  });

  it('normalizes a signed assertion only with a visible affiliation across brief, detailed and enemy lookups', () => {
    const queries: [string, any, string, string][] = [
      ['replay_query',{mode:'ref',ref:'fight:11'},'fight:11','30:26'],
      ['replay_query',{mode:'ref',ref:'fights:axe:11'},'fights:axe:11','30:26'],
      ['fight_report',{hero:'axe',fight:11},'fights:axe:11','30:26'],
      ['fight_report',{hero:'axe'},'fights:axe:11','30:26'],
      ['fight_report',{hero:'sven'},'fights:sven:11','30:26'],
      ['game_state',{hero:'axe',at:1826},'state:axe:1826','30:26'],
      ['decision_points',{hero:'axe'},'decision:axe:33','30:11'],
    ];
    for (const [tool,args,key,clock] of queries) {
      const source = kit.runTool(tool,args);
      const original = JSON.stringify(source);
      const check = (text:string, ctx:any=kit.context) => verifyReview({
        verdict:'v', findings:[], story:[{clock,title:'团战',detail:text,evidence:[{refs:[key],clock,fact:text}]}],
      },[ctx,source]).problems.filter(p => !p.soft);
      for (const text of ['我方经济落后745。','对面经济领先745。','领先的是对面。']) expect(check(text),key).toEqual([]);
      for (const text of ['领先只剩一点。','我方经济领先745。','对面经济落后745。']) {
        expect(check(text).some(p => p.kind === 'play'),[key,text].join(' ')).toBe(true);
      }
      if (key.includes(':axe:')) {
        expect(check('我方经济领先745。',{...kit.context, hero_sides:undefined}).length).toBeGreaterThan(0);
      }
      expect(JSON.stringify(source)).toEqual(original);
    }
  });

  it('does not turn the sampled minute into gold or damage, including on first-death references', () => {
    for (const [key,clock] of [
      ['fight:11','30:26'], [ref,'30:26'], ['state:beastmaster:1826','30:26'], ['decision:beastmaster:33','30:11'],
    ]) {
      const source:any = key.startsWith('state:') ? kit.runTool('game_state',{hero,at:1826})
        : kit.runTool('replay_query',{mode:'ref',ref:key});
      expect(source.gold_sample).toEqual(sample);
      const facts = collectFacts([source]);
      expect(facts.refs.get(key)?.numbers.has(30)).toBe(false);
      for (const text of ['我方经济落后30金币。','兽王造成30点伤害。']) {
        const problems = verifyReview({verdict:'v',findings:[],story:[{
          clock,title:'团战',detail:text,evidence:[{refs:[key],clock,fact:text}],
        }]},[kit.context,source]).problems;
        expect(problems.some(p => p.kind === 'moment' || p.kind === 'number'),key).toBe(true);
      }
    }
    const early:any = kit.runTool('replay_query',{mode:'ref',ref:'fights:beastmaster:3'});
    const death:any = kit.runTool('replay_query',{mode:'ref',ref:'fight:3'});
    expect(early).toMatchObject({engaged_at:'5:53',clock:'6:08',my_team_gold_lead:-1654,gold_sample:{minute_index:5}});
    expect(death).toMatchObject({my_team_gold_lead_before:-2585,gold_sample:{minute_index:6},gold_sample_after:{minute_index:8}});
    const noTeam = {...trace,heroes:trace.heroes.map((h:any) => h.key==='axe'?{...h,team:null}:h)};
    const unknown:any = resolveRef(noTeam,'fight:11',{hero:'axe',lang,match})?.record;
    expect(unknown?.my_team_gold_lead_before).toBeUndefined();
    expect(unknown?.gold_sample).toBeUndefined();
  });

  it('does not allow an incomplete income log to manufacture an advantage, or equate it with net worth', () => {
    const axe = trace.names.indexOf('npc_dota_hero_axe');
    const me = trace.names.indexOf('npc_dota_hero_beastmaster');
    const game = {...trace, gold:[[29,axe,0,500],[29,me,0,300]]};
    expect(goldLead(game)?.lead.slice(29,32)).toEqual([0,200,200]);
    for (const first of [[29,axe,0,null],[29,axe,null,500],[29,null,0,500]]) {
      expect(goldLead({...game,gold:[first,game.gold[1]]})?.lead.slice(29,32)).toEqual([0,null,null]);
    }
    const noTeam = {...game,heroes:trace.heroes.map((h:any)=>h.key==='axe'?{...h,team:null}:h)};
    expect(goldLead(noTeam)?.lead.slice(29,32)).toEqual([0,null,null]);
    const row = gameState(game,{hero,at:1826}) as any;
    const checks = playChecks(hero);
    checks.observe(row);
    expect(checks.contradictions('We were ahead in net worth.',[row.ref],row.clock)).toEqual([]);
    expect(checks.contradictions('We were ahead in gold earned.',[row.ref],row.clock)).toHaveLength(1);
  });

  it('binds a stated gold delta to the sample before or after the fight, not just the same record', () => {
    const row:any = kit.runTool('replay_query',{mode:'ref',ref:'fight:11'});
    const checks = playChecks(hero);
    checks.observe(row);
    const check = (s: string) => checks.contradictions(s,[row.ref]);
    expect(row.my_team_gold_lead_2min_after).toBe(-4298);
    expect(check('30:26 我方经济落后 4,298 金币。')).toHaveLength(1);
    expect(check('30:26 我方经济已经落后4,298金币。')).toHaveLength(1);
    expect(check('30:26 我方经济还在落后4,298金币。')).toHaveLength(1);
    expect(check('30:26 我方经济落后745金币。')).toEqual([]);
    expect(check('32:00 我方经济落后745金币。')).toHaveLength(1);
    expect(check('32:00 我方经济落后4298金币。')).toEqual([]);
    expect(collectFacts([row]).refs.get(row.ref)?.numbers.has(32)).toBe(false);
  });

  it('checks only the player’s own visible side, with a unique clock and unambiguous direction', () => {
    const row = one.fight;
    for (const change of [
      { gold_sample:null }, { gold_sample:undefined }, { my_team_gold_lead:null },
      { ref:'fights:axe:11' }, { clock:'31:02' },
    ]) {
      const r = {...row,...change};
      const checks = playChecks(hero);
      checks.observe(r);
      expect(checks.contradictions('我方经济领先。',[r.ref],r.clock)).toEqual([]);
    }
    const checks = playChecks(hero);
    const state: any = kit.runTool('game_state',{hero,at:1826});
    checks.observe(row);
    checks.observe({...state, my_team_gold_lead:12, gold_sample:{...sample,ahead:'my_team'}});
    expect(checks.contradictions('我方经济落后。',[state.ref],'30:26')).toHaveLength(1);
    expect(checks.contradictions('我方经济领先。',[state.ref,ref],'30:26')).toEqual([]);
    const tie = playChecks(hero);
    tie.observe({...state,my_team_gold_lead:0,gold_sample:{...sample,ahead:'even'}});
    expect(tie.contradictions('敌方经济领先。',[state.ref],'30:26')).toHaveLength(1);
  });

  it('keeps the same point missing if one hero or side is unknown, and never turns a graph minute into an exact second', () => {
    const net = trace.heroes.map((h:any) => Array(45).fill(h.team === 2 ? 100 : 50));
    const game = {...trace, net_worth:net};
    const state = () => gameState(game,{ hero, at:1811 }) as any;
    const first = state();
    expect(first).toMatchObject({ my_team_gold_lead:-250, gold_sample:{ ...sample, source:'replay_net_worth' } });
    expect(collectFacts([first.gold_sample]).times.has(1800)).toBe(false);
    const checks = playChecks(hero);
    checks.observe(first);
    expect(checks.contradictions('30:00 我方经济领先。',[first.ref])).toEqual([]);
    expect(checks.contradictions('30:11 我方经济领先。',[first.ref])).toHaveLength(1);
    expect(goldLead({...game, heroes:game.heroes.map((h:any,i:number)=> i ? h : {...h,team:null})})?.lead[30]).toBeNull();
    for (const v of [null, undefined, NaN, '99']) {
      net[2][30] = v;
      expect(goldLead(game)?.lead.slice(29,32)).toEqual([250,null,250]);
      expect(state().gold_sample).toBeNull();
      expect(state()).not.toHaveProperty('my_team_gold_lead');
    }
    const absent = gameState(trace,{hero,at:1811},{match:{radiant_gold_adv:Array(42).fill(null)}}) as any;
    expect(absent.gold_sample).toBeNull();
    expect(absent).not.toHaveProperty('my_team_gold_lead');
    const earned = gameState({...trace, gold:[[29,trace.names.indexOf('npc_dota_hero_beastmaster'),0,500]]},{hero,at:1811}) as any;
    expect(earned).toMatchObject({my_team_gold_lead:500,gold_sample:{ minute_index:30, source:'replay_gold_log', ahead:'my_team'}});
  });
});
