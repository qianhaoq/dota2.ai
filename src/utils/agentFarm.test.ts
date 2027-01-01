import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { farmReport } from '../../lib/agent/farmReport.js';
import { windowReport } from '../../lib/agent/windowReport.js';
import { resolveRef } from '../../lib/agent/evidence.js';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';
import { stateAt } from '../../packages/review-engine/src/trace/query.js';
import { lostBeforeFall } from '../../packages/review-engine/src/trace/tools/decisionSample.js';
import { playChecks } from '../../lib/agent/review/playChecks.js';
import { truncateToolResult } from '../../lib/agent/loop.js';
import { visibleResultsOf } from '../../lib/agent/verifiedRunner.js';
import { reviewToolkit, verifyReview, verifyText } from '../../lib/agent/deepReview.js';

const trace = JSON.parse(gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString());
const match = JSON.parse(readFileSync(new URL('../fixtures/agent/match9100904020.scoreboard.json', import.meta.url), 'utf8'));
const ID_OF: Record<string, number> = Object.fromEntries(match.players.map((p: any, i: number) => [trace.heroes[i < 5 ? i : i]?.key, p.hero_id]));
/**
 * Per-minute money for the fixture, as the two sources would give it: a line per hero, steeper for some.
 * Made up for the test — the shape is what matters: OpenDota's gold_t per player, or the trace's net_worth per hero.
 */
const slope = (key: string) => ({ phantom_assassin: 700, sven: 500 } as Record<string, number>)[key] ?? 300;
const series = (key: string) => Array.from({ length: 43 }, (_, m) => m * slope(key));
const withGold = { ...match, players: match.players.map((p: any) => { const key = trace.heroes.find((h: any) => ID_OF[h.key] === p.hero_id)?.key; return { ...p, gold_t: series(key), lh_t: series(key).map((g) => Math.round(g / 100)) }; }) };
const withNetWorth = { ...trace, net_worth: trace.heroes.map((h: any) => series(h.key).map((g) => g + 600)) };

describe('farm_report', () => {
  it.each([
    ['full', 88, .72, false], ['hp', null, null, null], ['max_hp', null, null, null], ['zero', 0, 0, true],
  ] as const)('keeps health separate from positions even with %s samples', (key, pct, share, low) => {
    const t = linkHeroNames(structuredClone(trace));
    if (key === 'zero') t.states[6].hp.fill(0);
    else if (key !== 'full') delete t.states[6][key];
    delete t.states[6].mana;
    delete t.states[6].level;
    const read = (ref: string) => resolveRef(t, ref, { hero: 'beastmaster', lang: 'zh' })!.record as any;
    const state = read('state:beastmaster:1505').my_team.heroes.find((h: any) => h.hero === 'beastmaster');
    expect(state).toMatchObject({ hp_pct: pct, mana: null, level: null });
    expect(read('death:beastmaster:1')).toMatchObject({
      health_share_at_window_start: share, below_half_health_at_window_start: low,
    });
    expect(read('farm:beastmaster:b4').positions_from_me_at_fall.distance.sven).toBe(14579);
  });

  it('binds each distance to its own sentence and keeps truncated numbers out of unrelated claims', () => {
    const hero = 'beastmaster', t = linkHeroNames(structuredClone(trace));
    const k = reviewToolkit({ trace: t, hero, lang: 'zh' })!;
    const src = [k.context, k.runTool('economy_and_tempo', { hero })];
    const check = (fact: string) => verifyReview({ verdict: 'v', findings: [], story: [{
      clock: '25:05', title: '拆塔', detail: fact, evidence: [{ refs: ['farm:beastmaster:b4', 'farm:beastmaster:b3'], fact }],
    }] }, src).problems.filter((p: any) => !p.soft);
    const fact = '25:05 天怒法师距你507码。19:46 斯温距你473码。';
    expect(check(fact)).toEqual([]);
    expect(check(fact.replace('473','14579'))).toContainEqual(expect.objectContaining({ where: 'story_evidence' }));
    for (const maxToolChars of [2500, 5000]) {
      const result = src[1], cut = truncateToolResult(result, maxToolChars);
      expect(cut.text).toContain('14579');
      expect(cut.value).toBeNull();
      const old = JSON.stringify(result).slice(0, maxToolChars);
      const evidence = visibleResultsOf([{ result, model_result: cut.value, truncated: true }, { result, model_result: old }]);
      expect(evidence).toEqual([null, null]);
      for (const bad of ['25:05 你拿到14579金币。', '25:05 斯温打出14579伤害。']) {
        expect(verifyText(bad, src, [], { maxToolChars }).ok).toBe(false);
        expect(verifyText(bad, [k.context, ...evidence], [], { maxToolChars }).ok).toBe(false);
      }
    }
    expect(truncateToolResult('12345', 3).value).toBe('123');
    expect(visibleResultsOf([{ result: '12345', model_result: '123' }])).toEqual(['123']);
  });

  it('ignores malformed death rows without hiding a valid same-second death', () => {
    const t = { ...trace, deaths: {} as any };
    expect(lostBeforeFall(t, 1505.9).size).toBe(0);
    t.deaths = [null, {}, [null, 3], [1505.6, t.names.indexOf(t.heroes[0].npc)]];
    expect([...lostBeforeFall(t, 1505.9)]).toEqual([0]);
  });

  it('shows who was next to the player at the fall, separately from enemies near any teammate',()=>{
    const t=linkHeroNames(structuredClone(trace));
    const hero='beastmaster',lang='zh',ref='farm:beastmaster:b4';
    const tools=reviewToolkit({trace:t,hero,lang,match:withGold})!;
    const overview=tools.runTool('economy_and_tempo',{hero}) as any;
    const sample=overview.farm.buildings_your_team_took[3];
    const row=tools.runTool('economy_and_tempo',{hero,ref}) as any;
    expect(row).toMatchObject(sample);
    expect(sample).toMatchObject({ref,hero,positions_from_me_at_fall:{
      clock:'25:05',distance:{skywrath_mage:507,sven:14579,phantom_assassin:12177,mirana:null},
    }});
    const record=(id:string)=>resolveRef(t,id,{hero,lang,match:withGold})!.record as any;
    expect(record(ref)).toEqual(sample);
    expect(record('sieges:beastmaster:7').positions_from_me_at_fall).toEqual(sample.positions_from_me_at_fall);
    expect(record('farm:sven:b4')).toMatchObject({hero:'sven',
      enemy_heroes_near_your_team:sample.enemy_heroes_near_your_team,
      positions_from_me_at_fall:{distance:{skywrath_mage:14864,beastmaster:14579}},
    });
    const checks=playChecks(hero,tools.context.hero_names);
    checks.observe(sample);
    expect(checks.revisit({story:[{evidence:[{refs:[ref]}]}]})).toMatchObject([{
      ref,hero,fell_at:'25:05',positions_from_me_at_fall:sample.positions_from_me_at_fall,
    }]);
    expect(checks.revisit({story:[{evidence:[{refs:['farm:beastmaster:b3']}]}]})).toEqual([]);
  });

  it('never promotes a measured distance into gold, damage, another pair or another moment',()=>{
    const hero='beastmaster',t=linkHeroNames(structuredClone(trace));
    const tools=reviewToolkit({trace:t,hero,lang:'zh'})!;
    const check=(ref:string,sources:any[],fact:string)=>{
      const review={verdict:'v',story:[{clock:'25:05',title:'拆塔',detail:fact,evidence:[{refs:[ref],fact}]}],findings:[]};
      return verifyReview(review,sources).problems.filter((p:any)=>!p.soft);
    };
    for (const ref of ['farm:beastmaster:b4','sieges:beastmaster:7']) {
      const sources=ref.startsWith('farm:')
        ? [tools.runTool('economy_and_tempo',{hero}),tools.runTool('economy_and_tempo',{hero,ref}),tools.runTool('farm_report',{hero})]
        : [resolveRef(t,ref,{hero,lang:'zh'})!.record];
      for (const source of sources) {
        const seen=[tools.context,source];
        expect(check(ref,seen,'25:05 斯温距你14579码，天怒法师离你507码。')).toEqual([]);
        for (const bad of [
          '25:05 斯温距你507码。','25:05 天怒法师距你14579码。','25:05 斯温打出14579伤害。',
          '25:05 你拿到14579金币。','25:05 斯温距你14579码。你拿到14579金币。',
          '25:05 斯温距你14579点伤害。','25:04 斯温距你14579码。',
        ]) {
          const problems=check(ref,seen,bad);
          expect(problems,bad).toEqual(expect.arrayContaining([
            expect.objectContaining({where:'story_evidence',kind:'moment'}),
            expect.objectContaining({where:'story',kind:'number'}),
          ]));
          expect(verifyText(bad,seen).ok,bad).toBe(false);
        }
      }
    }
    const ref='farm:sven:b4', other=[tools.context,tools.runTool('economy_and_tempo',{hero:'sven',ref})];
    expect(check(ref,other,'25:05 天怒法师距斯温14864码。')).toEqual([]);
    expect(check(ref,other,'25:05 天怒法师距你14864码。')).toContainEqual(
      expect.objectContaining({where:'story_evidence',kind:'moment'}));
  });

  it.each([
    ['zh','25:05 斯温离你14579码。'],['en','At 25:05 Sven was 14,579 units away from you.'],
    ['ru','В 25:05 Sven был в 14579 единицах от тебя.'],['es','A las 25:05 Sven estaba a 14579 unidades de ti.'],
  ])('accepts only measured pairs in %s', (lang,text)=>{
    const hero='beastmaster',ref='farm:beastmaster:b4';
    const tools=reviewToolkit({trace:linkHeroNames(structuredClone(trace)),hero,lang})!;
    const seen=[tools.context,tools.runTool('economy_and_tempo',{hero,ref})];
    expect(verifyText(text,seen).ok).toBe(true);
    expect(verifyText(text.replace(/斯温|Sven/,'Axe'),seen).ok).toBe(false);
    expect(verifyText(text,[tools.context]).ok).toBe(false);
  });

  it.each([1505.2,1505.9,1505.95])('does not count an earlier or simultaneous death as present at the fall (%s)',(time)=>{
    const t=linkHeroNames(structuredClone(trace));
    const axe=t.heroes.findIndex((h:any)=>h.key==='axe');
    t.deaths.push([time,t.names.indexOf(t.heroes[axe].npc),10,51155]);
    t.deaths.sort((a:any,b:any)=>a[0]-b[0]);
    t.states[axe].alive.fill(0,1506-t.t0,1530-t.t0);
    const read=(ref:string)=>resolveRef(t,ref,{hero:'beastmaster',lang:'zh'})!.record as any;
    const changed=time<=1505.9;
    const b=read('farm:beastmaster:b4');
    expect(b.sample_clock).toBe('25:05');
    expect(b.enemy_heroes_alive).toBe(changed?null:4);
    expect(b.enemy_heroes_near_your_team).toEqual(changed?null:['axe','necrolyte','venomancer']);
    expect(b.positions_from_me_at_fall.distance.axe).toBe(changed?null:1959);
    expect(b.positions_from_me_at_fall.distance.sven).toBe(14579);
    expect(read('sieges:beastmaster:7').positions_from_me_at_fall).toEqual(b.positions_from_me_at_fall);
    const axeAtFall = read('sieges:axe:7');
    if (changed) {
      expect(axeAtFall.me_when_it_fell).toEqual({ known: false });
      expect(axeAtFall.positions_from_me_at_fall).toBeNull();
    } else {
      expect(axeAtFall.me_when_it_fell.distance).toBe(2202);
      expect(axeAtFall.positions_from_me_at_fall.distance.beastmaster).toBe(1959);
    }
  });

  it('never uses the following second even for a building that fell late in the second',()=>{
    // 41:25.7. Dark Willow was still within 2200 of a member of Axe’s team
    // at 41:25, and outside that radius at 41:26.
    const rec=resolveRef(linkHeroNames(structuredClone(trace)),'farm:axe:b14',{hero:'axe',lang:'en'})!;
    expect(rec.record).toMatchObject({clock:'41:25',enemy_heroes_near_your_team:['beastmaster','undying','dark_willow'],
      positions_from_me_at_fall:{clock:'41:25',distance:{dark_willow:3862}}});
  });

  it.each(['x','y','alive'])('keeps a missing %s sample unknown instead of reporting a distant or dead player',field=>{
    const read=(key:string)=>{
      const t=linkHeroNames(structuredClone(trace));
      t.states[t.heroes.findIndex((h:any)=>h.key===key)][field][1505-t.t0]=null;
      return (farmReport(t,{hero:'beastmaster'},{match}) as any).buildings_your_team_took[3];
    };
    const enemy=read('axe');
    expect(enemy).toMatchObject({enemy_heroes_alive:null,enemy_heroes_near_your_team:null,
      positions_from_me_at_fall:{distance:{axe:null,sven:14579}}});
    const ally=read('skywrath_mage');
    expect(ally).toMatchObject({enemy_heroes_alive:4,enemy_heroes_near_your_team:null,
      positions_from_me_at_fall:{distance:{skywrath_mage:null,axe:1959}}});
    expect(read('beastmaster').positions_from_me_at_fall).toBeNull();
    const sparse=linkHeroNames(structuredClone(trace));
    delete sparse.states[0][field];
    for(const ref of ['farm:beastmaster:b4','sieges:beastmaster:7']){
      const row=resolveRef(sparse,ref,{hero:'beastmaster',lang:'zh'})!.record as any;
      expect(row.positions_from_me_at_fall.distance.axe).toBeNull();
    }
  });

  it('retains position without inventing unavailable hp, mana or level on an older replay',()=>{
    const t=linkHeroNames(structuredClone(trace));
    for (const key of ['hp','max_hp','mana','level']) delete t.states[0][key];
    expect(stateAt(t,0,1505)).toMatchObject({hp:null,max_hp:null,mana:null,level:null,alive:true});
    for (const ref of ['farm:beastmaster:b4','sieges:beastmaster:7']){
      const row=resolveRef(t,ref,{hero:'beastmaster',lang:'zh'})!.record as any;
      expect(row.positions_from_me_at_fall.distance.axe).toBe(1959);
    }
  });

  it('who on each side gained the most in each stretch and inside each window, from the match data\'s gold', () => {
    const r: any = farmReport(trace, { hero: 'beastmaster' }, { match: withGold });
    expect(r).toMatchObject({ ref: 'farm:beastmaster', ref_scope: 'summary', money: 'match_data_gold_earned' });
    expect(r.gained_most_over_the_game).toEqual({ my_team: 'sven', enemy: 'phantom_assassin' });
    expect(r.stretches.map((s: any) => s.clock)).toEqual(['0:00–10:00', '10:00–20:00', '20:00–30:00', '30:00–40:00', '40:00–42:00']);
    expect(r.stretches[1]).toMatchObject({ ref: 'farm:beastmaster:2', gained: { phantom_assassin: 7000, sven: 5000, beastmaster: 3000 }, last_hits: { phantom_assassin: 70 }, gained_total: { my_team: 5000 + 4 * 3000, enemy: 7000 + 4 * 3000 } });
    // Inside the team's window (19:00–29:00): ten minutes of each hero's line.
    const w = r.windows.find((x: any) => x.ahead === 'my_team');
    expect(w).toMatchObject({ ref: 'farm:beastmaster:w2', window: 'window:beastmaster:2', clock: '19:00–29:00', gained: { phantom_assassin: 7000 }, gained_most: { enemy: 'phantom_assassin', my_team: 'sven' } });
    // The legacy fixture has no gold log, wave fronts, or post-v2 activity logs (creep_kills/roshan_damage/smokes):
    // gold_by_source, idle_stretches, experience_by_source, farm_zones_after_10_00, core_farm_overlap_seconds,
    // wave_push_presence_after_10_00, and where_buildings_stand are reported as gaps.
    expect(r.gaps.map((g: any) => g.topic)).toEqual([
      'gold_by_source',
      'idle_stretches',
      'experience_by_source',
      'farm_zones_after_10_00',
      'core_farm_overlap_seconds',
      'wave_push_presence_after_10_00',
      'where_buildings_stand',
    ]);
  });

  it('falls back to the replay\'s net worth, says so, and has no last hits then', () => {
    const r: any = farmReport(withNetWorth, { hero: 'beastmaster' }, {});
    expect(r).toMatchObject({ money: 'replay_net_worth', gained_most_over_the_game: { enemy: 'phantom_assassin' } });
    expect(r.money_note).toContain('net worth');
    expect(r.stretches[0]).not.toHaveProperty('last_hits');
    expect(r.gaps.map((g: any) => g.topic)).toContain('last_hits_by_minute');
    // The match data wins when it has all ten; with one player missing it is not used at all.
    const nine = { ...withGold, players: withGold.players.map((p: any, i: number) => (i === 0 ? { ...p, gold_t: undefined } : p)) };
    expect((farmReport(withNetWorth, { hero: 'beastmaster' }, { match: nine }) as any).money).toBe('replay_net_worth');
    expect((farmReport(withNetWorth, { hero: 'beastmaster' }, { match: withGold }) as any).money).toBe('match_data_gold_earned');
  });

  it('with no money by minute it says so, and still tells who was near the buildings the team took', () => {
    const r: any = farmReport(trace, { hero: 'beastmaster' }, { match });
    expect(r.money).toBeNull();
    expect(r.gaps).toEqual([
      { topic: 'money_by_minute', reason: 'no_per_minute_gold_in_the_match_data_and_no_net_worth_in_the_replay' },
      { topic: 'gold_by_source', reason: 'no_gold_rows_in_trace' },
      { topic: 'idle_stretches', reason: 'missing_activity_logs_in_trace', missing: ['creep_kills', 'roshan_damage', 'smokes'] },
      { topic: 'cs_per_min_by_5m', reason: 'no_last_hit_series_or_creep_kills' },
      { topic: 'farm_zones_after_10_00', reason: 'no_creep_kills_in_trace' },
      { topic: 'core_farm_overlap_seconds', reason: 'no_creep_kills_in_trace' },
      { topic: 'wave_push_presence_after_10_00', reason: 'no_wave_or_lane_kill_data_in_trace' },
    ]);
    expect(r).not.toHaveProperty('stretches');
    expect(r.buildings_your_team_took.map((b: any) => [b.ref, b.clock, b.enemy_heroes_alive, b.enemy_heroes_near_your_team])).toEqual([
      ['farm:beastmaster:b1', '18:07', 4, ['axe', 'necrolyte', 'mirana']],
      ['farm:beastmaster:b2', '18:45', 3, []],
      ['farm:beastmaster:b3', '19:46', 5, ['venomancer', 'mirana']],
      ['farm:beastmaster:b4', '25:05', 4, ['axe', 'necrolyte', 'venomancer']],
    ]);
    expect(r.buildings_your_team_took_with_no_enemy_near).toEqual(['18:45']);
    // An enemy whose position was not sampled: who was near is not known, not "nobody".
    const pa = trace.heroes.findIndex((h: any) => h.key === 'phantom_assassin');
    const blind = { ...trace, states: trace.states.map((s: any, i: number) => (i === pa ? { ...s, x: s.x.map(() => null) } : s)) };
    const b2 = (farmReport(blind, { hero: 'beastmaster' }, { match }) as any).buildings_your_team_took[1];
    expect(b2.enemy_heroes_near_your_team).toBeNull();
    // Nor how many of them were alive: she may have been (review of #285).
    expect(b2.enemy_heroes_alive).toBeNull();
    // An ally whose position was not sampled may have stood next to an enemy: "nobody near" is not concluded either.
    const sv = trace.heroes.findIndex((h: any) => h.key === 'sven');
    const allyBlind = { ...trace, states: trace.states.map((s: any, i: number) => (i === sv ? { ...s, x: s.x.map(() => null) } : s)) };
    const a2 = (farmReport(allyBlind, { hero: 'beastmaster' }, { match }) as any).buildings_your_team_took[1];
    expect(a2).toMatchObject({ enemy_heroes_alive: 3, enemy_heroes_near_your_team: null });
    expect((farmReport(blind, { hero: 'beastmaster' }, { match }) as any).buildings_your_team_took_with_no_enemy_near).toEqual([]);
    expect(farmReport(trace, { hero: 'pudge' }, {})).toMatchObject({ error: 'unknown_hero' });
  });

  it('is a tool of the agent; its refs open the same records; a sentence may state their numbers', () => {
    const kit: any = reviewToolkit({ trace, hero: 'beastmaster', lang: 'zh', match: withGold });
    const record = kit.runTool('farm_report', { hero: 'beastmaster' });
    expect(record).toMatchObject({ tool: 'farm_report', ref: 'farm:beastmaster' });
    for (const ref of ['farm:beastmaster:2', 'farm:beastmaster:w2', 'farm:beastmaster:b2']) expect(resolveRef(trace, ref, { hero: 'beastmaster', match: withGold })!.record.ref).toBe(ref);
    expect(resolveRef(trace, 'farm:beastmaster', { hero: 'beastmaster', match: withGold })!.record).not.toHaveProperty('stretches');
    for (const bad of ['farm:beastmaster:w9', 'farm:beastmaster:x1', 'farm', 'farm:pudge']) expect(resolveRef(trace, bad, { hero: 'beastmaster', match: withGold })).toBeNull();
    const ev = (refs: string[], fact: string) => verifyReview({ verdict: 'v', mainline: [], findings: [], game_plan: { course: 'c', evidence: [{ refs, fact }] } }, [record]).problems.filter((p: any) => p.where === 'plan_evidence');
    expect(ev(['farm:beastmaster:w2'], '19:00 到 29:00 你们领先时，幻影刺客多赚了 7000，是对面最多的。')).toEqual([]);
    expect(ev(['farm:beastmaster:b2'], '18:45 拆中路一塔时对面 3 人存活，没有人在你们附近。')).toEqual([]);
    expect(ev(['farm:beastmaster:b2'], '18:45 拆中路一塔时对面 5 人存活。')).toEqual([expect.objectContaining({ kind: 'moment' })]);
  });
});

describe('farm_report when a money source does not reach the end of the game (review of #285)', () => {
  // One hero's match-data gold stops at 10:00.
  const short = { ...withGold, players: withGold.players.map((p: any, i: number) => (i === 0 ? { ...p, gold_t: p.gold_t.slice(0, 11), lh_t: p.lh_t.slice(0, 11) } : p)) };
  it('a complete source is preferred to one that stops early', () => {
    const r: any = farmReport(withNetWorth, { hero: 'beastmaster' }, { match: short });
    expect(r.money).toBe('replay_net_worth');
    expect(r.windows.find((w: any) => w.ahead === 'my_team').gained.phantom_assassin).toBe(7000);
  });
  it('with none complete, gains after its end are unknown, and no one is named as gaining most', () => {
    const r: any = farmReport(trace, { hero: 'beastmaster' }, { match: short });
    expect(r.money).toBe('match_data_gold_earned');
    expect(r.gaps).toContainEqual({ topic: 'money_by_minute', reason: 'ends_at_10:00; gains after it are unknown' });
    expect(r.stretches[0].gained.phantom_assassin).toBe(7000);
    // 19:00–29:00 lies after the end: unknown, not zero, and nobody gained most.
    const w = r.windows.find((x: any) => x.ahead === 'my_team');
    expect(Object.values(w.gained)).toEqual(Array(10).fill(null));
    expect(w.gained_most).toEqual({ my_team: null, enemy: null });
    expect(w.gained_total).toEqual({ my_team: null, enemy: null });
    expect(r.gained_most_over_the_game).toEqual({ my_team: null, enemy: null });
  });
  it('every stretch and window record says what it measured', () => {
    const r: any = farmReport(withNetWorth, { hero: 'beastmaster' }, {});
    for (const x of [...r.stretches, ...r.windows]) expect(x.money).toBe('replay_net_worth');
    expect(resolveRef(withNetWorth, 'farm:beastmaster:2', { hero: 'beastmaster' })!.record.money).toBe('replay_net_worth');
  });
});

describe('window_report without the match data\'s gold', () => {
  it('draws its windows from the replay\'s net worth, and says that is what it read', () => {
    const r: any = windowReport(withNetWorth, { hero: 'beastmaster' }, {});
    expect(r.lead_source).toBe('replay_net_worth_lead');
    expect(r.windows.length).toBeGreaterThan(0);
    expect((windowReport(trace, { hero: 'beastmaster' }, { match }) as any).lead_source).toBe('match_data_gold_lead');
    expect((windowReport(trace, { hero: 'beastmaster' }, {}) as any).windows).toBeNull();
  });

  it('with the replay\'s gold rows it reads gold earned from the combat log, to the last minute, and says so', () => {
    // The rows today's builder keeps for this game (packages/review-engine/test/fixtures/gold-9100904020.json.gz).
    const real = JSON.parse(gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/gold-9100904020.json.gz', import.meta.url))).toString());
    const withRows = { ...trace, gold: real.gold.map(([m, npc, reason, sum]: [number, string, number, number]) => [m, trace.names.indexOf(npc), reason, sum]) };
    const r: any = windowReport(withRows, { hero: 'beastmaster' }, {});
    expect(r.lead_source).toBe('replay_gold_log_lead');
    // Dire's lead as the match record has it (its radiant_gold_adv is 482 at 10:00 and 2245 the other way at 20:00), within a few gold.
    expect([real.radiant_gold_adv[10], real.radiant_gold_adv[20]]).toEqual([482, -2245]);
    expect(r.my_team_gold_lead_at).toMatchObject({ '10:00': -475, '20:00': 2246 });
    expect(r.windows.length).toBeGreaterThan(0);
    // The record wins when the caller has it; the net worth graph is read only when there are no rows.
    expect((windowReport(withRows, { hero: 'beastmaster' }, { match: { ...match, radiant_gold_adv: real.radiant_gold_adv } }) as any).lead_source).toBe('match_data_gold_lead');
    expect((windowReport({ ...withNetWorth, gold: withRows.gold }, { hero: 'beastmaster' }, {}) as any).lead_source).toBe('replay_gold_log_lead');
  });

  it('farm_report does not read a net worth graph that is not one point a minute', () => {
    const sparse = { ...trace, net_worth: trace.heroes.map((h: any) => series(h.key).slice(0, 21).map((g) => g + 600)) };
    const r: any = farmReport(sparse, { hero: 'beastmaster' }, {});
    expect(r.money).toBeNull();
    expect(r.gaps).toContainEqual({ topic: 'money_by_minute', reason: 'no_per_minute_gold_in_the_match_data_and_no_net_worth_in_the_replay' });
  });
});
