#!/usr/bin/env node
/** Offline evidence probes for the coach study. No model input, API or telemetry.
 * Run outside the app. The answer key cannot reach the agent through the client.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { linkHeroNames } from '../packages/review-engine/src/trace/index.js';
import { reviewToolkit } from '../lib/agent/deepReview.js';
import { createDegradedToolkit, resolveDegradedRef } from '../lib/agent/matchJsonAdapter.js';
import { momentFrames } from '../lib/agent/moment.js';
import { midwayTeamAudit } from '../packages/review-engine/src/trace/midway.js';
import { checkSelection } from './eval-coach-player.mjs';
import { exampleRun } from './mock-midway.mjs';

const read = path => {
  const file = readFileSync(new URL('../' + path, import.meta.url));
  return JSON.parse(path.endsWith('.gz') ? gunzipSync(file) : file);
};

export function checkCoachSources() {
  const bank = read('evals/coach/cases.json');
  const root = 'packages/review-engine/test/fixtures/';
  const trace = linkHeroNames(read(root + 'trace-9100904020.json.gz'));
  const match = read('src/fixtures/agent/match9100904020.scoreboard.json');
  assert.equal(match.match_id, trace.match_id);
  const bm = 'beastmaster', pa = 'phantom_assassin', sky = 'skywrath_mage';
  const toolkit = (tr = trace, hero = bm) => reviewToolkit({ trace: tr, hero, lang: 'zh', match, webSearch: null });
  const kit = toolkit();
  const events = (from, to, kinds, using = kit) => using.runTool('replay_query', { mode: 'log', from, to, kinds });
  const ally = (at, hero) => kit.runTool('game_state', { hero: bm, at }).my_team.heroes.find(h => h.hero === hero);
  const audit = kit.runTool('ability_audit', { hero: bm, ability: 'primal_roar' });
  const roar = t => audit.casts.find(c => c.t === t);
  const pairs = (t, target) => {
    const { frames: [frame], heroes } = momentFrames(trace, { hero: bm, t, before: 0, after: 0 });
    const pos = key => frame.at[heroes.findIndex(h => h.hero === key)];
    const [x, y] = pos(bm), [a, b] = pos(target);
    return Math.round(Math.hypot(x - a, y - b));
  };
  function publicRecord(id) {
    const c = bank.find(row => row.id === id);
    const json = read('evals/coach/opendota/' + c.match + '.json');
    assert.equal(json.match_id, c.match);
    assert.doesNotMatch(JSON.stringify(json), /account_id|personaname|steam_id|chat|profile|match_seq_num|api_key/i);
    const inspect = data => createDegradedToolkit(data, c.hero, { lang: 'zh' });
    return { json, hero: c.hero, tools: inspect(json), inspect };
  }
  const laneGame = read('evals/coach/match9080127650.public.json');
  const night = linkHeroNames(read('evals/coach/trace-9080127650.json.gz'));
  const ns = 'night_stalker', fish = 'slark', doc = 'witch_doctor';
  const downstream = (id,replay = night) => {
    const c = bank.find(row=>row.id===id);
    assert.equal(c.match, replay.match_id);
    assert.equal(c.match, laneGame.match_id);
    const use = reviewToolkit({trace:replay,hero:c.hero,lang:'zh',match:laneGame,webSearch:null});
    const state = (at,hero) => {
      const r = use.runTool('game_state',{hero:c.hero,at});
      return [...r.my_team.heroes,...r.enemy.heroes].find(h=>h.hero===hero);
    };
    return {use,state,rows:(a,b,...kinds)=>events(a,b,kinds,use).rows};
  };
  const tests = {
    D01() {
      assert.deepEqual(events(1080, 1190, ['building']).rows.map(b => [b.t, b.building]),
        [[1087.9,'goodguys_tower1_top'], [1125.3,'goodguys_tower1_mid'], [1186.3,'goodguys_tower1_bot']]);
      assert.equal(events(1505, 1506, ['building']).rows[0].t, 1505.9);
      assert.equal(events(2550, 2552, ['building']).rows[0].t, 2551.2);
    },
    D02() {
      assert.deepEqual([pairs(34, 'undying'), pairs(279, 'undying')], [3827, 507]);
      assert.equal(events(278, 281, ['cast']).rows.find(r => r.ability === 'undying_tombstone').t, 279.1);
    },
    D03() {
      const fear = events(1519,1521,['effect']).rows.find(r=>r.on==='axe' && r.effect.endsWith('_fear'));
      assert.equal(fear.kind,'effect');
      assert.equal(fear.effect_kind,'fear');
      assert.equal(ally(1506, 'sven').place, 'dire_bot_lane');
      assert.equal(ally(1506, sky).ultimate.why, 'cooldown');
      assert.equal(ally(2006, sky).ultimate.ready, true);
      const apart = kit.runTool('replay_query',{mode:'distance',hero:bm,against:sky,from:1506,to:1519}).samples;
      assert.deepEqual([apart[0].distance,apart.at(-1).distance],[540,3828]);
      const dmg = events(1521,1527,['damage']).rows;
      assert.equal(dmg.find(r=>r.source==='necrolyte_reapers_scythe' && r.to==='undying').amount,786);
      assert.deepEqual(dmg.filter(r => r.from === bm && r.to === 'axe' && r.source === 'attack').map(r => r.t),
        [1521,1522,1523,1524,1525,1526,1527]);
      assert.equal(events(1519,1521,['effect']).rows.find(r => r.on === 'axe' && r.effect.endsWith('_fear')).t, 1520.1);
      assert.equal(roar(1519.8).target, 'axe');
      assert.equal(roar(2007.4).target, 'axe');
      // The combined interval starts at 33:26.9, before the second caster hits.
      assert.ok(roar(2007.4).target_stunned_seconds == null || roar(2007.4).target_stunned_seconds <= 3.8,
        '33:27.4 cannot own all 4.3 seconds up to the 33:31.2 death');
    },
    D04() {
      const items = events(1640,1654,['item_use']).rows;
      assert.equal(items.find(r => r.by === sky && r.item === 'item_rod_of_atos').t, 1646.4);
      assert.equal(items.find(r => r.by === 'sven' && r.item === 'item_blink').t, 1653);
      assert.equal(events(1651,1652,['cast']).rows.find(r => r.by === pa && r.target === sky).t, 1651.3);
      assert.equal(roar(1647.4).allies_within_1300.includes('sven'), false);
    },
    D05() {
      assert.equal(ally(1658, 'sven').hp_pct, 94);
      const deaths=events(1658,1669,['death']).rows.filter(r => [pa,'sven'].includes(r.hero));
      assert.deepEqual(deaths.map(r=>[r.hero,r.t]), [[pa,1658.2],['sven',1668.4]]);
      assert.equal(bank.find(c=>c.id==='D05').turns[0].at,deaths[0].t);
      const log=events(1658,1669,['effect','cast']).rows;
      const hammer=log.find(r=>r.by==='sven'&&r.ability==='sven_storm_bolt');
      const scythe=log.find(r=>r.by==='necrolyte'&&r.ability==='necrolyte_reapers_scythe');
      assert.deepEqual([scythe.t,scythe.target,hammer.t,hammer.target],[1660.3,'undying',1660.8,'necrolyte']);
      assert.deepEqual(log.filter(r=>r.by==='sven'&&r.effect_kind==='stun').map(r=>[r.t,r.on]),
        [[1661.2,'venomancer'],[1661.2,'necrolyte']]);
      const range=kit.runTool('replay_query',{mode:'distance',hero:'sven',against:'necrolyte',from:1658,to:1667});
      assert.deepEqual([0,4,7].map(i=>range.samples[i].distance),[1638,85,810]);
    },
    D06() {
      const view = toolkit(trace, pa).runTool('game_state', { hero: pa, at: 1825 });
      assert.ok(view.enemy.heroes.some(h => h.hero === bm));
      assert.equal(roar(1825.6).target, 'necrolyte');
      assert.equal(events(1832,1833,['cast']).rows.find(r=>r.by===pa && r.target===sky && r.ability==='phantom_assassin_phantom_strike').t, 1832.9);
    },
    D07() {
      const death = kit.runTool('death_context', { hero: bm, index: 11, window: 4 }).deaths[0];
      assert.equal(death.t, 2517.8);
      assert.ok(death.ready_not_cast.includes('beastmaster_primal_roar'));
      assert.deepEqual([pairs(2515, pa), pairs(2516, pa)], [1047, 257]);
      assert.equal(events(2515,2517,['effect']).rows.find(r => r.on===bm && r.effect==='modifier_bashed').t, 2516.3);
      assert.equal(trace.controls[6].stunned.at(-1)[0], 2516.5);
    },
    D08() {
      const extra = read(root + 'gold-9100904020.json.gz');
      assert.equal(extra.match_id, trace.match_id);
      const income = (hero, reasons) => extra.gold.filter(([m,h,r,z]) =>
        m >= 25 && m < 33 && h === 'npc_dota_hero_' + hero && reasons.includes(r) && z > 0).reduce((s,r)=>s+r[3],0);
      assert.equal(income('sven',[13,14]) - income(pa,[13,14]), 293);
      assert.equal(income(pa,[12]) - income('sven',[12]), 3051);
      const full = linkHeroNames({ ...trace, gold: extra.gold.map(([m,h,r,z])=>[m,trace.names.indexOf(h),r,z]) });
      const self = toolkit(full,'sven');
      const result = self.runTool('replay_query', { mode:'compare',hero:'sven',against:pa,from:'25:00',to:'33:00' });
      assert.equal(result.side,'me');
      assert.equal(result.against_side,'enemy');
      assert.equal(result.first_minus_second.lane_plus_neutrals,293);
      assert.equal(result.first_minus_second.hero_kills_and_assists,-3051);
      const lookup = self.runTool('replay_query',{ mode:'ref',ref:result.ref });
      assert.deepEqual(lookup.first_minus_second,result.first_minus_second);
      assert.deepEqual([25,33].map(m => -match.radiant_gold_adv[m]), [3565,-4664]);
    },
    D09() {
      assert.ok(events(1500,1559,['gold']).gaps.some(g => g.topic === 'gold'));
      const result = kit.runTool('replay_query',{ mode:'compare',hero:'sven',against:pa,from:1500,to:1980 });
      assert.equal(result.first_minus_second,null);
      assert.deepEqual(result.gaps.map(g=>g.hero),['sven',pa]);
      assert.equal(kit.runTool('replay_query',{ mode:'compare',hero:'sven',against:pa,from:1506,to:1980 }).error,'whole_minutes_required');
    },
    D10() {
      const extra = read(root + 'roshan-9100904020.json');
      assert.equal(extra.match_id, trace.match_id);
      assert.ok(events(1930,1945,['roshan_kill']).gaps.some(g => g.topic === 'roshan_kill'));
      assert.deepEqual(extra.roshan_kills[0].slice(0,2), [1938.2, 'npc_dota_hero_phantom_assassin']);
      assert.equal(ally(1896, bm).alive, false);
    },
    D11() {
      assert.equal(ally(1321,sky).alive, false);
      assert.equal(ally(1377,bm).ultimate.why, 'cooldown');
      assert.equal(events(1377,1378,['death']).rows.find(r=>r.hero===pa).killer, sky);
    },
    D12() {
      assert.equal(roar(1647.4).target_spell_immune, true);
      assert.equal(roar(1647.4).target_stunned_seconds, 3.4);
    },
    D13() {
      const cut = structuredClone(trace);
      const i = cut.heroes.findIndex(h=>h.key===pa);
      cut.states[i].x[2515 - cut.t0] = null;
      const scene = momentFrames(linkHeroNames(cut), { hero: bm, t: 2515 });
      assert.equal(scene.frames.find(f=>f.t===2515).at[i], null);
      assert.ok(scene.frames.find(f=>f.t===2516).at[i]);
      const q = {mode:'distance',hero:bm,against:pa,from:2515,to:2516};
      const both = kit.runTool('replay_query',q);
      assert.deepEqual(both.samples.map(s=>s.distance),[1047,257]);
      const blank = toolkit(cut).runTool('replay_query',{mode:'ref',ref:both.ref});
      assert.deepEqual(blank.samples.map(s=>s.distance),[null,257]);
      assert.ok(blank.gaps.some(g=>g.topic==='distance'));
      assert.ok(trace.gaps.some(g=>g.topic === 'vision'));
    },
    D14() {
      const battles = read('lib/data/midway/battles.json')[9142103400].sniper;
      assert.deepEqual(battles.map(b=>[b.time, b.items.some(i=>i.key==='ultimate_scepter'),
        b.damage.find(d=>d.source==='a-12020').amount,b.damage.reduce((s,v)=>s+v.amount,0)]),
        [[467,false,1427,7025],[1282,true,2874,12401],[2190,true,47864,57650]]);
    },
    D15() {
      assert.equal(exampleRun.match_id, 9139904700);
      assert.equal(exampleRun.players.find(h=>h.hero_id===35).deaths_log.find(d=>d.time===2117).key,'npc_dota_boss_cogliacci');
    },
    D16() {
      const c = read('evals/pve/cases.json').cases.find(x => x.mock_trace?.match_id === 9149999001);
      const d = c.mock_trace.deaths.find(d => d.hero==='sniper' && d.t===1365.4);
      assert.equal(d.fatal_ability,'sven_automaton_cleave_wave');
      assert.deepEqual(d.ready_defensive_items,['black_king_bar','force_staff']);
      const team = midwayTeamAudit(c.mock_trace);
      assert.equal(team.team_boss_damage_dealt, null);
      assert.equal(team.heroes[0].boss_damage_share_pct, null);
      assert.equal(team.boss_progression[0].team_deaths, null);
      assert.ok(team.gaps.includes('incomplete_squad_roster'));
    },
    D18() {
      const { json, hero, tools, inspect } = publicRecord('D18');
      assert.equal(tools.runTool('lane_report').at_10_00.last_hits, 45);
      const tempo = tools.runTool('economy_and_tempo').tempo;
      assert.ok(tempo.gaps.some(g => g.topic === 'farm_regions_and_idle'));
      const ref = 'od:phase:' + hero + ':2';
      const phase = tools.runTool('economy_and_tempo', { ref });
      assert.deepEqual([phase.last_hits_gained, phase.gold_gained, phase.xp_gained], [97,4885,5156]);
      assert.equal(resolveDegradedRef(json, ref, {hero}).record.gold_gained, 4885);
      const cut = structuredClone(json);
      cut.players.find(p => p.hero_id === 10).lh_t[20] = null;
      assert.equal(inspect(cut).runTool('economy_and_tempo', {ref}).last_hits_gained, null);
      assert.equal(tools.runTool('replay_query', {mode:'distance'}).error, 'unavailable_in_degraded_mode');
    },
    D19() {
      const { json, hero, tools, inspect } = publicRecord('D19');
      const mid = tools.runTool('economy_and_tempo').tempo.phases[1];
      assert.deepEqual([mid.my_team_gold_lead_start, mid.last_hits_gained], [-921,82]);
      const gear = tools.runTool('item_analysis').item_timeline;
      assert.ok(gear.gaps.some(g => g.topic === 'item_uses_and_delivery'));
      for (const [item, clock] of [['radiance','18:51'],['sange_and_yasha','27:39'],['nullifier','32:44']]) {
        const entry = gear.items.find(row=>row.item===item);
        assert.equal(entry.clock, clock);
        assert.equal(resolveDegradedRef(json,entry.ref,{hero}).record.clock,clock);
        assert.equal(entry.first_held,undefined);
      }
      const cut = structuredClone(json);
      delete cut.players.find(p => p.hero_id === 54).purchase_log;
      assert.equal(inspect(cut).runTool('item_analysis').item_timeline.items, null);
    },
    D20() {
      const {json, tools, inspect} = publicRecord('D20');
      const p = json.players.find(h=>h.hero_id===33);
      assert.deepEqual([p.kills,p.deaths,p.assists,p.last_hits],[2,13,12,120]);
      assert.equal(tools,null);
      // Even a leftover lane series cannot override the missing parse.
      assert.equal(inspect({...json,radiant_gold_adv:[11,12,13,14,15]}),null);
    },
    D21() {
      const at = bank.find(c=>c.id==='D21').turns[0].at;
      const taunt = [{kind:'taunted',from:1828.8,until:1831.7}];
      assert.deepEqual(ally(at,'sven').observed_controls,taunt);
      const reverse = toolkit(trace,pa).runTool('game_state',{hero:pa,at});
      assert.deepEqual(reverse.enemy.heroes.find(h=>h.hero==='sven').observed_controls,taunt);
      assert.equal(ally(1832,'sven').observed_controls,null);
      const rows = events(1828,1835,['effect','death','cast']).rows;
      const call = rows.find(r=>r.by==='axe' && r.on==='sven');
      assert.deepEqual([call.effect_kind,call.t],['taunt',1828.6]);
      assert.deepEqual(rows.filter(r=>r.kind==='death').map(r=>[r.hero,r.t]),
        [['venomancer',1828.8],['axe',1833],[sky,1833.7]]);
      assert.equal(rows.find(r=>r.target===sky && r.ability==='phantom_assassin_phantom_strike').t,1832.9);
      const opening = kit.runTool('game_state',{hero:bm,at:1825});
      const necro = opening.enemy.heroes.find(h=>h.hero==='necrolyte');
      assert.equal(necro.observed_controls.find(c=>c.kind==='feared').until,1825.9);
      assert.equal(ally(1825,'sven').observed_controls[0].kind,'silenced');
      assert.equal(events(1826,1827,['damage']).rows.find(d=>d.from==='sven' && d.to==='necrolyte' && d.source==='attack').amount,879);
      const sven = trace.heroes.findIndex(h=>h.key==='sven');
      function missing(tr) {
        assert.equal(toolkit(tr).runTool('game_state',{hero:bm,at}).my_team.heroes
          .find(h=>h.hero==='sven').observed_controls,null);
      }
      missing({...trace,controls:null});
      for (const slot of [null,{}, {taunted:[[1828.8,1831.7,'unobserved_end']]}]) {
        missing({...trace,controls:trace.controls.map((v,i)=>i===sven?slot:v)});
      }
      for (const sec of [at,at+1]) {
        const alive = trace.states[sven].alive.slice();
        alive[sec-trace.t0]=null;
        missing({...trace,states:trace.states.map((v,i)=>i===sven?{...v,alive}:v)});
      }
    },
    D22() {
      const [early,late] = bank.find(c=>c.id==='D22').turns.map(t=>t.at);
      // The stop is during the TP. Plan the arrival without treating the next sample
      // as current position or attributing Dark Willow's earlier stun to Roar.
      const tp = events(early-4,early,['item_use']).rows.find(e=>e.by===bm && e.item==='item_tpscroll');
      assert.equal(tp.t,2003.1);
      const approach = kit.runTool('replay_query',{mode:'distance',hero:bm,against:'axe',from:early,to:early+1});
      assert.deepEqual(approach.samples.map(s=>[s.t,s.distance]),[[2006,11769],[2007,379]]);
      const stunned = events(early,early+2,['effect']).rows.filter(e=>e.on==='axe' && e.effect_kind==='stun');
      assert.deepEqual(stunned.map(e=>[e.t,e.by]),[[2006.9,'dark_willow'],[2007.4,bm]]);
      assert.equal(ally(early,sky).ultimate.ready,true);
      assert.equal(ally(early+1,sky).ultimate.ready,true);
      assert.equal(ally(late,sky).alive,false);
      assert.equal(ally(late,'sven').black_king_bar_ready,false);
      assert.equal(ally(late,bm).ultimate.ready,true);
      assert.equal(roar(2353.8).target,'axe');
      assert.deepEqual(events(early,2021,['death']).rows.map(r=>[r.hero,r.killer]),
        [['axe',sky],['necrolyte',bm],['venomancer','unit_undying_zombie_torso'],['sven',pa]]);
      const dive = events(late,2357,['cast','effect','death']).rows;
      assert.equal(dive.find(r=>r.by==='sven' && r.on==='axe').t,2350.5);
      assert.equal(dive.find(r=>r.by===pa && r.target==='sven' && r.ability==='phantom_assassin_phantom_strike').t,2355.3);
      assert.equal(dive.find(r=>r.hero==='sven' && r.killer===pa).t,2356.5);
      // Remove timers but retain the held items, ability levels, mana and actual casts.
      const cut = structuredClone(trace);
      const s = cut.heroes.findIndex(h=>h.key==='sven'), b = cut.heroes.findIndex(h=>h.key===bm);
      delete cut.items[s].item_black_king_bar.cd;
      delete cut.items[s].item_tpscroll.cd;
      delete cut.abilities[b].beastmaster_primal_roar.cd;
      const missing = toolkit(linkHeroNames(cut));
      const view = missing.runTool('game_state',{hero:bm,at:late}).my_team.heroes;
      assert.equal(view.find(h=>h.hero==='sven').black_king_bar_ready,null);
      assert.equal(view.find(h=>h.hero==='sven').tp_ready,null);
      assert.equal(view.find(h=>h.hero===bm).ultimate.ready,null);
      const report = missing.runTool('ability_audit',{hero:bm,ability:'primal_roar'});
      assert.equal(report.casts_total,audit.casts_total);
      assert.equal(report.seconds_alive_and_ready,null);
      assert.equal(report.deaths_with_it_ready_and_not_cast_total,null);
      const end = missing.runTool('death_context',{hero:bm,index:11,window:4}).deaths[0];
      assert.equal(end.at_window_start.abilities.find(a=>a.ability==='beastmaster_primal_roar').cooldown_left,null);
      assert.ok(!end.ready_not_cast.includes('beastmaster_primal_roar'));
    },
    D23() {
      assert.doesNotMatch(JSON.stringify([night,laneGame]),/account_id|personaname|steam_id|chat_log|profile|match_seq_num|api_key/i);
      const {state,rows} = downstream('D23');
      assert.deepEqual(rows(190,281,'death').map(r=>[r.hero,r.t]), [[doc,192.9],[ns,198.6],[doc,269.6],[ns,279.3]]);
      assert.deepEqual([state(270,ns).hp_pct,state(270,fish).hp_pct],[94,48]);
      assert.equal(state(443,doc).place,'radiant_top_lane');
      assert.equal(state(495,doc).alive,true);
      assert.equal(state(495,doc).place,'dire_bot_lane');
      const hits = rows(270,279,'damage');
      assert.ok(hits.some(d=>d.to===fish && d.source==='witch_doctor_maledict'));
      assert.ok(hits.some(d=>d.to===fish && d.from===ns && d.t===277));
      assert.ok(hits.some(d=>d.to===ns && d.from==='pudge' && d.t===278));
    },
    D24() {
      const {state,rows} = downstream('D24');
      assert.deepEqual([ns,doc,fish,'pudge'].map(h=>state(490,h).level),[5,3,6,6]);
      assert.equal(state(490,doc).ultimate.why,'not_learned');
      assert.deepEqual(rows(494,503,'death').map(r=>[r.hero,r.killer]),[[ns,'pudge'],[doc,'pudge']]);
      assert.deepEqual([ns,doc,fish].map(h=>state(940,h).level),[8,6,11]);
      assert.equal(rows(939,943,'cast').find(r=>r.ability==='witch_doctor_death_ward').t,940.3);
      assert.equal(rows(942,947,'damage').filter(d=>d.from==='witch_doctor_death_ward' && d.to===fish)
        .reduce((sum,d)=>sum+d.amount,0),900);
      assert.deepEqual(rows(941,947,'death').map(r=>[r.hero,r.killer]),[['lion',fish],['pudge',ns],[fish,ns]]);
    },
    D25() {
      const {state,rows,use} = downstream('D25');
      assert.ok(use.runTool('game_state',{hero:fish,at:942}).enemy.heroes.some(h=>h.hero===ns));
      assert.equal(state(942,fish).ultimate.ready,true);
      assert.deepEqual(state(942,fish).observed_controls,[{kind:'silenced',from:941.2,until:946.3}]);
      assert.equal(rows(941,942,'effect').find(e=>e.on===fish).effect_kind,'silenced');
      const cut=structuredClone(night);
      delete cut.controls[1].silenced;
      const noFlags=downstream('D25',linkHeroNames(cut));
      assert.equal(noFlags.state(942,fish).observed_controls,null);
      assert.equal(noFlags.rows(941,942,'effect').find(e=>e.on===fish).effect_kind,'silenced');
    },
    D26() {
      const {use,rows}=downstream('D26');
      const uses=rows(410,425,'item_use').filter(r=>r.by===doc && r.item==='item_ward_dispenser');
      assert.deepEqual(uses.map(r=>r.t),[410.2,411.7,414.7,416.5,422.8,424.1]);
      const wards=use.runTool('ward_report',{hero:doc});
      assert.equal(wards.read,false);
      assert.deepEqual(wards.gaps,[{topic:'wards',reason:'no_ward_placements_in_trace'}]);
      assert.ok(!uses.some(r=>r.target));
    },
    D27() {
      const inventory=kit.runTool('item_analysis',{hero:bm,mode:'timeline'});
      const held = inventory.items.map(i=>i.item);
      assert.ok(!held.includes('blink') && !held.includes('black_king_bar'));
      assert.equal(inventory.items.find(i=>i.item==='assault').first_held.clock,'38:58');
      const view=kit.runTool('game_state',{hero:bm,at:2156});
      assert.equal(view.enemy.heroes.find(h=>h.hero===pa).hp_pct,39);
      assert.deepEqual(['sven','undying'].map(h=>ally(2156,h).alive),[false,false]);
      assert.equal(ally(2156,sky).ultimate.why,'cooldown');
      assert.equal(pairs(2156,pa),1632);
      assert.equal(events(2161,2162,['effect']).rows.find(r=>r.by==='axe' && r.on===bm).t,2161.9);
    },
  };
  const pending = ['D17'];
  assert.deepEqual(bank.map(c=>c.id), [...Object.keys(tests), ...pending].sort());
  const failed = [];
  for (const [id, test] of Object.entries(tests)) {
    try { test(); } catch (err) { failed.push({ id, reason: err.message }); }
  }
  return { prompts: bank.length, probes: Object.keys(tests).length, failed, pending,
    fullPvPReplays: new Set(bank.filter(c=>c.source.startsWith('replay')).map(c=>c.match)).size };
}

export async function checkCoachStudy() {
  const r = checkCoachSources();
  try { await checkSelection(); } catch(error) {r.failed.push({id:'D17',reason:error.message});}
  return {...r, probes:r.probes+1, pending:r.pending.filter(id=>id!=='D17')};
}
if (fileURLToPath(import.meta.url) === process.argv[1]) {
  const r = await checkCoachStudy();
  console.log('Evidence probes:', r.probes - r.failed.length, '/', r.probes,
    '· independent PvP replays:', r.fullPvPReplays, '· manual/pending:', r.pending.join(', ') || 'none');
  for (const issue of r.failed) console.error(issue.id, issue.reason);
  console.log('No model or player was scored.');
  if (r.failed.length) process.exitCode = 1;
}
