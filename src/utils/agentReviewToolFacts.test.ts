import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { createTraceBuilder } from '../../packages/review-engine/src/trace/build.js';
import { linkHeroNames, runTraceTool } from '../../packages/review-engine/src/trace/index.js';
import { deathRow } from '../../lib/agent/deathOverview.js';
import { fightReport } from '../../lib/agent/fightReport.js';
import { draftReport } from '../../lib/agent/draftReport.js';
import { buildTeamStructure } from '../../lib/agent/draftStructure.js';
import { patchForGame } from '../../lib/agent/patchData.js';
import { archetypeOf } from '../../lib/data/reference/knowledge.js';
import { buildCheck } from '../../lib/agent/situationTools.js';

const fixture = linkHeroNames(JSON.parse(gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString()));
const match = JSON.parse(readFileSync(new URL('../fixtures/agent/match9100904020.scoreboard.json', import.meta.url), 'utf8'));

function synthDeathTrace(opts: { wards?: any; smokes?: any; controls?: any } = {}) {
  const n = 120;
  const arr = (v: any) => Array.from({ length: n }, () => v);
  return {
    schema: 'dota2.ai/match-trace@1',
    match_id: 999101,
    t0: 0,
    n,
    names: ['npc_dota_hero_razor', 'npc_dota_hero_legion_commander', 'npc_dota_hero_rubick', 'razor_static_link', 'legion_commander_duel'],
    heroes: [
      { key: 'razor', npc: 'npc_dota_hero_razor', team: 3, player_index: 5 },
      { key: 'legion_commander', npc: 'npc_dota_hero_legion_commander', team: 2, player_index: 0 },
      { key: 'rubick', npc: 'npc_dota_hero_rubick', team: 2, player_index: 1 },
    ],
    states: [
      { x: arr(5000), y: arr(-1500), hp: arr(1500), max_hp: arr(1500), mana: arr(400), mana_peak: arr(400), level: arr(8), alive: arr(1).map((v, i) => (i >= 100 ? 0 : v)) },
      { x: arr(5100), y: arr(-1500), hp: arr(1400), max_hp: arr(1400), mana: arr(400), mana_peak: arr(400), level: arr(9), alive: arr(1) },
      { x: arr(5200), y: arr(-1500), hp: arr(900), max_hp: arr(900), mana: arr(500), mana_peak: arr(500), level: arr(7), alive: arr(1) },
    ],
    abilities: [
      { razor_static_link: { levels: [[1, 3]], cd: [], mana: 55 } },
      { legion_commander_duel: { levels: [[60, 1]], cd: [], mana: 75 } },
      {},
    ],
    items: [{}, {}, {}],
    casts: [[95.4, 1, 4, 0, 20]],
    item_uses: [],
    purchases: [],
    buildings: [],
    modifiers: [[95.4, 0, 4, 1, 1, 4, 's']],
    damage: [[94, 1, 0, -1, 500], [96, 1, 0, -1, 1000]],
    deaths: [[100, 0, 1, 30]],
    buybacks: [],
    gaps: [],
    ...(opts.wards !== undefined ? { wards: opts.wards } : {}),
    ...(opts.smokes !== undefined ? { smokes: opts.smokes } : {}),
    ...(opts.controls !== undefined ? { controls: opts.controls } : {}),
  };
}

describe('PR-1: review tool facts layer (ward distance, smoke overview, initiation allies, draft abilities, build_check)', () => {
  it('death_context reports nearest_own_observer, own_observers_standing_on_map, and unblocked_seconds_from_first_damage in most_left_unused (and null on blank sources)', () => {
    const tr = synthDeathTrace({
      wards: [
        [20, 200, 3, 'o', 2000, -1500], // friendly observer standing, dist 3000
        [30, 90, 3, 'o', 5050, -1500],  // friendly observer expired before t=100 -> ignored
        [40, 200, 3, 's', 5010, -1500], // friendly sentry -> ignored
        [40, 200, 2, 'o', 5020, -1500], // enemy observer -> ignored
      ],
      smokes: [[84, 1, 2, 92], [84, 2, 2, 93]],
      controls: [{ silenced: [[95.5, 99.5]], taunted: [[95.5, 99.5]] }, {}, {}],
    });
    const res: any = runTraceTool(tr, 'death_context', { hero: 'razor' });
    const d = res.deaths[0];
    expect(d.own_observers_standing_on_map).toBe(1);
    expect(d.nearest_own_observer).toEqual({ dist: 3000, place: expect.any(String), placed_at: '0:20' });
    expect(d.observers_within_1600).toEqual({ my_team: 0, enemy: 1 });
    expect(res.most_left_unused[0]).toMatchObject({
      death: 1,
      seconds_before_first_disable: 7.4,
      unblocked_seconds_from_first_damage: { min: 1, max: 2 },
    });
    expect(res.note).toMatch(/NOT reaction time/);

    // deathRow surfaces smoke gank, spell-block intervals, cast abilities, and observer context verbatim.
    const row: any = deathRow(d);
    expect(row.enemies.smoked_in_window).toEqual([
      { hero: 'legion_commander', from: '1:24', until: '1:32' },
    ]);
    expect(row.controls.spell_blocked_seconds_in_window).toBe(d.spell_blocked_seconds_in_window);
    expect(row.controls.continuous_spell_block_to_death_seconds).toBe(d.continuous_spell_block_to_death_seconds);
    expect(row.controls).not.toHaveProperty('spell_blocked_intervals');
    expect(row.around.nearest_own_observer).toEqual(d.nearest_own_observer);
    expect(row.around.observers_within_1600).toEqual({ my_team: 0, enemy: 1 });
    expect(row.around).not.toHaveProperty('own_observers_standing_on_map');
    expect(row).not.toHaveProperty('my_cast_abilities');
    const rowWithCast: any = deathRow({ ...d, my_casts: [{ ability: 'razor_plasma_field', at: '1:34' }, { ability: 'razor_plasma_field', at: '1:39' }] });
    expect(rowWithCast.my_cast_abilities).toEqual(['razor_plasma_field']);

    // 0 standing friendly observers -> count 0, nearest null.
    const zeroWards: any = runTraceTool(synthDeathTrace({ wards: [[40, 200, 2, 'o', 5020, -1500]] }), 'death_context', { hero: 'razor' });
    expect(zeroWards.deaths[0].own_observers_standing_on_map).toBe(0);
    expect(zeroWards.deaths[0].nearest_own_observer).toBeNull();

    // Missing trace.wards -> both null (unknown is not false); missing controls -> unblocked & spell_blocked fields null.
    const noWardsNoCtrl: any = runTraceTool(synthDeathTrace(), 'death_context', { hero: 'razor' });
    expect(noWardsNoCtrl.deaths[0].own_observers_standing_on_map).toBeNull();
    expect(noWardsNoCtrl.deaths[0].nearest_own_observer).toBeNull();
    expect(noWardsNoCtrl.most_left_unused[0].unblocked_seconds_from_first_damage).toBeNull();
    expect(noWardsNoCtrl.most_left_unused[0].spell_blocked_seconds_in_window).toBeNull();
    const noCtrlRow: any = deathRow(noWardsNoCtrl.deaths[0]);
    expect(noCtrlRow.controls.spell_blocked_seconds_in_window).toBeNull();
    expect(noCtrlRow.controls.continuous_spell_block_to_death_seconds).toBeNull();

    // Standing friendly observer with null coordinates -> count stays 1, nearest stays null.
    const badCoordWard: any = runTraceTool(synthDeathTrace({ wards: [[20, 200, 3, 'o', null, null]] }), 'death_context', { hero: 'razor' });
    expect(badCoordWard.deaths[0].own_observers_standing_on_map).toBe(1);
    expect(badCoordWard.deaths[0].nearest_own_observer).toBeNull();
  });

  it('fight_report initiation_gap includes initiator_hp_pct and sorted allies_at_initiation with null on blank HP', () => {
    const b = createTraceBuilder();
    const hs = (t: number, hero: string, team: number, slot: number, extra: any = {}) => ({
      entity_kind: 'real_hero', t, hero, team, player_index: slot, x: 0, y: 0, hp: 800, max_hp: 1000, mana: 400, level: 12, life_state: 0, abilities: [], items: [], controls: {}, ...extra,
    });
    for (let t = 890; t <= 920; t += 1) {
      b.addState(hs(t, 'razor', 3, 5, { x: 0, y: 0, hp: 650, max_hp: 1000 }));
      b.addState(hs(t, 'pudge', 3, 6, { x: 900, y: 0, hp: 1000, max_hp: 1000 }));
      b.addState(hs(t, 'sand_king', 3, 7, { x: 1800, y: 0, hp: 500, max_hp: 1000 }));
      b.addState(hs(t, 'sniper', 2, 0, { x: 100, y: 0, life_state: t >= 905 ? 2 : 0 }));
      b.addState(hs(t, 'rubick', 2, 1, { x: 120, y: 0, life_state: t >= 907 ? 2 : 0 }));
      b.addState(hs(t, 'undying', 2, 2, { x: 140, y: 0, life_state: t >= 909 ? 2 : 0 }));
    }
    b.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 900, attacker: 'npc_dota_hero_razor', attacker_hero: true, target: 'npc_dota_hero_sniper', target_hero: true, value: 300 }, 1);
    b.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 902, attacker: 'npc_dota_hero_pudge', attacker_hero: true, target: 'npc_dota_hero_sniper', target_hero: true, value: 300 }, 2);
    b.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 903, attacker: 'npc_dota_hero_sand_king', attacker_hero: true, target: 'npc_dota_hero_rubick', target_hero: true, value: 300 }, 3);
    b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 905, attacker: 'npc_dota_hero_razor', attacker_hero: true, target: 'npc_dota_hero_sniper', target_hero: true }, 4);
    b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 907, attacker: 'npc_dota_hero_pudge', attacker_hero: true, target: 'npc_dota_hero_rubick', target_hero: true }, 5);
    b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 909, attacker: 'npc_dota_hero_sand_king', attacker_hero: true, target: 'npc_dota_hero_undying', target_hero: true }, 6);
    const tr: any = b.finish({ match_id: 999102 });
    const r: any = fightReport(tr, { hero: 'razor' });
    expect(r.fights[0].my_team.initiation_gap).toEqual({
      initiator: 'razor',
      at: '15:00',
      opened_fight: true,
      contact_role: 'side_opened',
      initiator_hit_by_enemy_before: false,
      initiator_controlled_before: false,
      first_action_by: 'attack',
      initiator_hp_pct: 65,
      nearest_ally_dist: 900,
      furthest_ally_dist: 1800,
      allies_within_1200: 1,
      other_allies_in_fight: 2,
      allies_at_initiation: [
        { hero: 'pudge', dist: 900, hp_pct: 100, ult_ready: null },
        { hero: 'sand_king', dist: 1800, hp_pct: 50, ult_ready: null },
      ],
    });

    // Blanking initiator HP keeps initiator_hp_pct null (never 0).
    const blankHp: any = structuredClone(tr);
    const rIdx = blankHp.heroes.findIndex((h: any) => h.key === 'razor');
    blankHp.states[rIdx].hp.fill(null);
    const rBlank: any = fightReport(blankHp, { hero: 'razor' });
    expect(rBlank.fights[0].my_team.initiation_gap.initiator_hp_pct).toBeNull();
  });

  it('draft_report & buildTeamStructure expose attack_range, signature_abilities, and attack_range_profile (null on missing metadata)', () => {
    const pd = patchForGame(9110803465, null);
    const st = buildTeamStructure(['razor', 'sniper', 'faceless_void', 'jakiro', 'pudge'], pd, 'zh');
    expect(st.attack_range_profile).toEqual({
      melee: ['faceless_void', 'pudge'],
      short_ranged_under_500: ['razor', 'jakiro'],
      long_ranged_500_plus: ['sniper'],
    });

    const missing = buildTeamStructure(['razor', 'nonexistent_hero'], pd, 'en');
    expect(missing.attack_range_profile).toBeNull();

    const dr: any = draftReport(fixture, { hero: 'beastmaster' }, { lang: 'zh', match });
    const bm = dr.lineups.my_team.find((h: any) => h.hero === 'beastmaster');
    expect(bm.attack_range).toBe(150);
    expect(bm.signature_abilities).toEqual(expect.arrayContaining([
      expect.objectContaining({ ability: 'beastmaster_primal_roar', ultimate: true, pierces_bkb: true }),
    ]));
    expect(dr.team_structure.note).toMatch(/damage_profile_abilities/);
  });

  it('archetypeOf classifies pos 3 Durable offlaner Razor as frontline_core and buildCheck exposes enemy_core_big_items with null/gap on missing items', () => {
    expect(archetypeOf({ slug: 'razor', roles: ['Carry', 'Durable', 'Nuker', 'Pusher'], attack: 'Ranged' }, { kind: 'core', pos: 3 })).toBe('frontline_core');
    expect(archetypeOf({ slug: 'razor', roles: ['Carry', 'Durable', 'Nuker', 'Pusher'], attack: 'Ranged' }, { kind: 'core', pos: 1 })).toBe('right_click_carry');
    expect(archetypeOf({ slug: 'tidehunter', roles: ['Initiator', 'Durable', 'Disabler'], attack: 'Melee' }, { kind: 'core', pos: 3 })).toBe('frontline_initiator');

    const full: any = buildCheck(fixture, { hero: 'beastmaster' }, { lang: 'zh', match });
    const brief: any = buildCheck(fixture, { hero: 'beastmaster', detail: 'brief' }, { lang: 'zh', match });
    expect(Array.isArray(full.enemy_core_big_items)).toBe(true);
    expect(full.enemy_core_big_items.length).toBeGreaterThan(0);
    expect(brief.enemy_core_big_items).toEqual(full.enemy_core_big_items);

    // Missing trace.items -> null + gap.
    const noItems: any = buildCheck({ ...fixture, items: undefined }, { hero: 'beastmaster' }, { lang: 'en', match });
    expect(noItems.enemy_core_big_items).toBeNull();
    expect(noItems.gaps).toEqual(expect.arrayContaining([
      expect.objectContaining({ topic: 'enemy_core_big_items', reason: 'no_items_in_trace' }),
    ]));

    // Single missing enemy inventory -> null + gap naming that enemy.
    const bmTeam = fixture.heroes.find((h: any) => h.key === 'beastmaster').team;
    const firstEnemyIdx = fixture.heroes.findIndex((h: any) => h.team !== bmTeam);
    const partial = fixture.items.map((inv: any, idx: number) => (idx === firstEnemyIdx ? null : inv));
    const oneMissing: any = buildCheck({ ...fixture, items: partial }, { hero: 'beastmaster' }, { lang: 'en', match });
    expect(oneMissing.enemy_core_big_items).toBeNull();
    expect(oneMissing.gaps).toEqual(expect.arrayContaining([
      expect.objectContaining({ topic: 'enemy_core_big_items', reason: expect.stringContaining(fixture.heroes[firstEnemyIdx].key) }),
    ]));
  });
});
