// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { EvidenceCard, stripLeadingClock } from './EvidenceCard';
import * as api from './api';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('EvidenceCard auto-triggered cast & unknown proximity rendering', () => {
  it('renders unknown proximity cleanly when auto-trigger positions are missing (both null and partial null)', async () => {
    const spy = vi.spyOn(api, 'fetchEvidence');
    spy.mockResolvedValueOnce({
      status: 'ok',
      ref: 'cast:abaddon:borrowed_time:1',
      kind: 'cast',
      names: { abaddon_borrowed_time: '回光返照' },
      record: {
        clock: '10:00',
        trigger: 'auto',
        target: null,
        target_hp: null,
        target_spell_immune: null,
        target_stunned_seconds: null,
        me: null,
        allies_within_1300: null,
        enemies_within_1300: null,
        deaths_within_12s: [],
      },
    });
    spy.mockResolvedValueOnce({
      status: 'ok',
      ref: 'cast:abaddon:borrowed_time:2',
      kind: 'cast',
      names: { sven: '流浪剑客', abaddon_borrowed_time: '回光返照' },
      record: {
        clock: '15:00',
        trigger: 'auto',
        target: null,
        target_hp: null,
        target_spell_immune: null,
        target_stunned_seconds: null,
        me: { hp: 380, max_hp: 1200 },
        allies_within_1300: ['sven'],
        enemies_within_1300: null,
        deaths_within_12s: [],
      },
    });

    render(
      <ul>
        <EvidenceCard
          matchId="9106357143"
          hero="abaddon"
          lang="zh"
          item={{ clock: '10:00', fact: '回光返照自动触发', refs: ['cast:abaddon:borrowed_time:1', 'cast:abaddon:borrowed_time:2'] }}
          onAsk={() => {}}
        />
      </ul>,
    );

    fireEvent.click(screen.getByRole('button', { name: '数据明细' }));
    await waitFor(() => expect(screen.getAllByText(/自动触发/).length).toBeGreaterThanOrEqual(2));
    expect(screen.getByText('未知')).toBeTruthy();
    expect(screen.getByText('流浪剑客')).toBeTruthy();
    expect(screen.getByText('敌方 · 未知')).toBeTruthy();
  });

  it('renders skill_build card in en/zh/ru and handles missing ability level data gracefully', async () => {
    const spy = vi.spyOn(api, 'fetchEvidence');
    const sbRecord = {
      ref: 'skill_build:beastmaster',
      hero: 'beastmaster',
      data_patch: '7.42',
      at_level_6: { clock: '7:28', abilities: { beastmaster_wild_axes: 2, beastmaster_primal_roar: 1 } },
      at_level_10: { clock: '14:53', abilities: { beastmaster_wild_axes: 4, beastmaster_primal_roar: 1 } },
      maxed_order: [{ ability: 'beastmaster_wild_axes', name: 'Wild Axes', level: 4, clock: '12:13', hero_level: 8 }],
      ultimate_levels: [{ ability: 'beastmaster_primal_roar', name: 'Primal Roar', level: 1, clock: '7:30', hero_level: 6 }],
      talents: [{ ability: 'special_bonus_unique_beastmaster_2', name: '+30 Wild Axes Damage' }],
      upgrade_timeline: [
        { clock: '0:00', t: 0, hero_level: 1, ability: 'beastmaster_inner_beast', name: 'Inner Beast', ability_level: 1, initial: true },
        { clock: '7:30', t: 450, hero_level: 6, ability: 'beastmaster_primal_roar', name: 'Primal Roar', ability_level: 1, ultimate: true },
      ],
    };
    const names = { beastmaster: '兽王', beastmaster_wild_axes: '野性之斧', beastmaster_primal_roar: '原始咆哮', beastmaster_inner_beast: '野性之心' };
    spy.mockResolvedValueOnce({ status: 'ok', ref: 'skill_build:beastmaster', kind: 'skill_build', names, record: sbRecord });
    render(
      <ul>
        <EvidenceCard matchId="9100904020" hero="beastmaster" lang="zh" item={{ fact: '加点路线', refs: ['skill_build:beastmaster'] }} onAsk={() => {}} />
      </ul>,
    );
    fireEvent.click(screen.getByRole('button', { name: '数据明细' }));
    await waitFor(() => expect(screen.getByText(/6 级加点/)).toBeTruthy());
    expect(screen.getByText(/10 级加点/)).toBeTruthy();
    expect(screen.getByText(/点满顺序/)).toBeTruthy();
    expect(screen.getByText(/大招升级/)).toBeTruthy();
    expect(screen.getByText('+30 Wild Axes Damage')).toBeTruthy();
    expect(screen.getByText('初始')).toBeTruthy();

    cleanup();
    spy.mockResolvedValueOnce({
      status: 'ok', ref: 'skill_build:beastmaster', kind: 'skill_build', names: { beastmaster: 'Beastmaster' },
      record: { ref: 'skill_build:beastmaster', hero: 'beastmaster', data_patch: '7.42', upgrade_timeline: null, at_level_6: null, at_level_10: null, maxed_order: null, ultimate_levels: null, talents: null },
    });
    render(
      <ul>
        <EvidenceCard matchId="9100904020" hero="beastmaster" lang="ru" item={{ fact: 'Прокачка', refs: ['skill_build:beastmaster'] }} onAsk={() => {}} />
      </ul>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Данные' }));
    await waitFor(() => expect(screen.getByText('В этом реплее нет данных об уровнях способностей.')).toBeTruthy());
  });

  it('renders bilateral death context, hides noisy low-HP rows in deaths summary, and shows me_in_fight on fights card', async () => {
    const spy = vi.spyOn(api, 'fetchEvidence');
    spy.mockResolvedValueOnce({
      status: 'ok',
      ref: 'death:beastmaster:9',
      kind: 'death',
      names: {
        venomancer: 'Venomancer', axe: 'Axe', necrolyte: 'Necrophos',
        venomancer_noxious_plague: 'Noxious Plague', venomancer_venomous_gale: 'Venomous Gale',
        spirit_vessel: 'Spirit Vessel', dire_top_lane: 'Dire top lane',
      },
      record: {
        clock: '36:05',
        killer: 'necrolyte',
        snapshots: [{
          dt: -12,
          me: { hp: 2915, max_hp: 2915 },
          enemies: [{ hero: 'venomancer', dist: 1647, hp: 1800, max_hp: 1820, hp_pct: 99, mana: 1406, level: 18 }],
        }],
        enemy_context_at_window_start: [{
          hero: 'venomancer', dist: 1647, hp_pct: 99, mana: 1406, level: 18,
          ready_abilities: ['venomancer_noxious_plague'],
          no_mana_abilities: [],
          on_cooldown_abilities: [{ ability: 'venomancer_venomous_gale', cooldown_left: 6.1 }],
          key_items: [{ item: 'spirit_vessel', ready: true }],
        }],
        attackers_arrived_after_window_start: [
          { hero: 'axe', dist_at_window_start: 3566, place_at_window_start: 'dire_top_lane' },
        ],
        enemy_active_buffs_in_window: {
          smokes: [{ hero: 'axe', by: 'venomancer', from: '35:50', until: '36:00' }],
          runes: [],
        },
        ready_not_cast: [],
        controls_on_me: [],
        damage_taken: [{ from: 'necrolyte', by: 'attack', value: 500 }],
      },
    });
    spy.mockResolvedValueOnce({
      status: 'ok',
      ref: 'deaths:beastmaster',
      kind: 'deaths',
      names: { beastmaster: 'Beastmaster' },
      record: {
        ref: 'deaths:beastmaster',
        ref_scope: 'summary',
        hero: 'beastmaster',
        deaths_total: 4,
        deaths_where: {
          health_below_half_at_window_start: ['1:00', '2:00'],
          health_below_half_at_window_start_outside_fights: ['1:00'],
          three_or_more_enemy_heroes_dealing_damage: ['8:27', '22:06'],
        },
      },
    });
    spy.mockResolvedValueOnce({
      status: 'ok',
      ref: 'fights:beastmaster:9',
      kind: 'fights',
      names: { beastmaster: 'Beastmaster', phantom_assassin: 'Phantom Assassin', pipe: 'Pipe of Insight' },
      record: {
        ref: 'fights:beastmaster:9',
        clock: '25:25',
        engaged_at: '25:10',
        me: 'took_part',
        me_in_fight: {
          died: true,
          hero_damage_dealt: 946,
          hero_damage_taken: 2808,
          enemy_deaths_i_damaged: 1,
          ult_cast: true,
          key_items_used: ['pipe'],
        },
        my_team: { deaths: 3, took_part_count: 1, took_part: ['beastmaster'], ultimates_ready: [], ultimates_not_ready: [], black_king_bars_ready: [], not_in_it: [] },
        enemy: { deaths: 1, took_part_count: 1, took_part: ['phantom_assassin'], ultimates_ready: [], ultimates_not_ready: [], black_king_bars_ready: [], not_in_it: [] },
      },
    });

    render(
      <ul>
        <EvidenceCard
          matchId="9100904020"
          hero="beastmaster"
          lang="en"
          item={{ clock: '36:05', fact: 'Died to collapse', refs: ['death:beastmaster:9', 'deaths:beastmaster', 'fights:beastmaster:9'] }}
          onAsk={() => {}}
        />
      </ul>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Data' }));
    await waitFor(() => expect(screen.getByText('Enemies within 2200 at window start')).toBeTruthy());
    // Snapshot shows enemy hp_pct, mana, level.
    expect(screen.getAllByText(/1647 · 99% · 1406 MP · Lv18/).length).toBeGreaterThanOrEqual(2);
    // Bilateral enemy abilities, items, arrived attackers, and smoke rendered.
    expect(screen.getByText(/ready · Noxious Plague/)).toBeTruthy();
    expect(screen.getByText(/CD · Venomous Gale 6\.1s/)).toBeTruthy();
    expect(screen.getByText(/items · Spirit Vessel/)).toBeTruthy();
    expect(screen.getByText('Attackers arrived after window start')).toBeTruthy();
    expect(screen.getByText(/Dire top lane · 3566 away/)).toBeTruthy();
    expect(screen.getByText(/Smoke/)).toBeTruthy();
    // Noisy low-HP rows are NOT rendered in deaths summary card even if present on a legacy record.
    expect(screen.queryByText(/below half health/i)).toBeNull();
    expect(screen.getByText(/Deaths to three or more enemy heroes/)).toBeTruthy();
    // Fight card renders me_in_fight stats.
    expect(screen.getByText('Your contribution')).toBeTruthy();
    expect(screen.getByText('946')).toBeTruthy();
    expect(screen.getByText('2808')).toBeTruthy();
    expect(screen.getByText(/ultimate cast · yes/)).toBeTruthy();
    expect(screen.getByText(/items used · Pipe of Insight/)).toBeTruthy();
  });

  it('renders lane 10:00 outcomes (gold, gold diff, LH, deaths, source, passive-income note) on draft evidence cards', async () => {
    const spy = vi.spyOn(api, 'fetchEvidence');
    spy.mockResolvedValueOnce({
      status: 'ok',
      ref: 'draft:beastmaster',
      kind: 'draft',
      names: { beastmaster: 'Beastmaster', undying: 'Undying', phantom_assassin: 'Phantom Assassin', venomancer: 'Venomancer', skywrath_mage: 'Skywrath Mage', necrolyte: 'Necrophos' },
      record: {
        ref: 'draft:beastmaster',
        lanes: [
          {
            lane: 'bot',
            my_team: ['beastmaster', 'undying'],
            enemy: ['phantom_assassin', 'venomancer'],
            solo: { my_team: false, enemy: false },
            at_10_00: {
              my_team_deaths_before_10_00: 4,
              enemy_deaths_before_10_00: 2,
              my_team_gold: 5600,
              enemy_gold: 6300,
              gold_diff: -700,
              my_team_last_hits: 59,
              enemy_last_hits: 72,
              source: 'match_record',
            },
            pairings: [],
          },
          {
            lane: 'mid',
            my_team: ['skywrath_mage'],
            enemy: ['necrolyte', 'venomancer'],
            solo: { my_team: true, enemy: false },
            at_10_00: {
              my_team_deaths_before_10_00: 1,
              enemy_deaths_before_10_00: 0,
              my_team_gold: 1900,
              enemy_gold: 3100,
              gold_diff: null,
              my_team_last_hits: 40,
              enemy_last_hits: 55,
              source: 'replay',
              passive_income_omitted: true,
              last_hits_are_lower_bounds: true,
            },
            pairings: [],
          },
        ],
      },
    });

    render(
      <ul>
        <EvidenceCard
          matchId="9100904020"
          hero="beastmaster"
          lang="en"
          item={{ clock: '10:00', fact: 'Bot lane trailed by 700 gold at 10:00', refs: ['draft:beastmaster'] }}
          onAsk={() => {}}
        />
      </ul>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Data' }));
    await waitFor(() => expect(screen.getByText(/5600 : 6300/)).toBeTruthy());
    expect(screen.getByText(/−700/)).toBeTruthy();
    expect(screen.getByText(/59 : 72/)).toBeTruthy();
    expect(screen.getByText(/4 : 2/)).toBeTruthy();
    expect(screen.getByText('match record')).toBeTruthy();
    expect(screen.getByText(/1900 : 3100/)).toBeTruthy();
    expect(screen.getByText(/≥40 : ≥55/)).toBeTruthy();
    expect(screen.getByText('replay log')).toBeTruthy();
    expect(screen.getByText('passive gold omitted')).toBeTruthy();
    expect(screen.getByText('LH lower bound')).toBeTruthy();
  });

  it('renders linked dual-ultimate skill_build and roaming lane_report cleanly in both en and zh with zero raw keys', async () => {
    const spy = vi.spyOn(api, 'fetchEvidence');
    const dwRecord = {
      ref: 'skill_build:dark_willow',
      hero: 'dark_willow',
      data_patch: '7.42',
      at_level_6: {
        clock: '8:36',
        abilities: {
          dark_willow_bramble_maze: 1,
          dark_willow_shadow_realm: 3,
          dark_willow_cursed_crown: 1,
          'dark_willow_bedlam+dark_willow_terrorize': 1,
        },
      },
      at_level_10: null,
      maxed_order: [],
      ultimate_levels: [
        { ability: 'dark_willow_bedlam', name: 'Bedlam', level: 1, clock: '8:37', hero_level: 6, linked_with: ['dark_willow_terrorize'] },
        { ability: 'dark_willow_terrorize', name: 'Terrorize', level: 1, clock: '8:37', hero_level: 6, linked_with: ['dark_willow_bedlam'] },
      ],
      talents: null,
      upgrade_timeline: [],
    };
    const roamRecord = {
      ref: 'lane:undying',
      hero: 'undying',
      lane: null,
      my_deaths_before_10_00_total: 1,
      my_deaths_before_10_00: [{ clock: '7:00', killer: 'necrolyte' }],
      how_the_lane_went: {
        roaming_before_10_00: true,
        my_lane_seconds_by_third: { top: 160, mid: 160, bot: 180, base: 20, dead: 20, not_known: 0 },
        roaming_trips_before_10_00: [
          { lane: 'mid', from: '4:30', to: '6:59', duration_s: 150, traded_damage_with_enemy_hero: true, enemy_deaths_in_lane: 1, ally_deaths_in_lane: 0, my_death: '7:00' },
        ],
      },
    };

    // English rendering.
    spy.mockResolvedValueOnce({
      status: 'ok', ref: 'skill_build:dark_willow', kind: 'skill_build',
      names: { dark_willow: 'Dark Willow', dark_willow_bramble_maze: 'Bramble Maze', dark_willow_shadow_realm: 'Shadow Realm', dark_willow_cursed_crown: 'Cursed Crown', dark_willow_bedlam: 'Bedlam', dark_willow_terrorize: 'Terrorize' },
      record: dwRecord,
    });
    spy.mockResolvedValueOnce({
      status: 'ok', ref: 'lane:undying', kind: 'lane',
      names: { undying: 'Undying', necrolyte: 'Necrophos' },
      record: roamRecord,
    });
    render(
      <ul>
        <EvidenceCard matchId="9100904020" hero="dark_willow" lang="en" item={{ fact: 'Skill build and roaming', refs: ['skill_build:dark_willow', 'lane:undying'] }} onAsk={() => {}} />
      </ul>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Data' }));
    await waitFor(() => expect(screen.getByText(/Bedlam \/ Terrorize/)).toBeTruthy());
    expect(screen.queryByText(/dark_willow_bedlam/)).toBeNull();
    expect(screen.getByText('Roaming before 10:00 (no single lane)')).toBeTruthy();
    expect(screen.getByText('Time before 10:00 by lane')).toBeTruthy();
    expect(screen.getByText('Roaming trips before 10:00 (20 s+)')).toBeTruthy();
    expect(screen.getByText(/4:30–6:59 \(150s\) · Mid lane · traded damage · enemy died 1 · died 7:00/)).toBeTruthy();

    // Chinese rendering.
    cleanup();
    spy.mockResolvedValueOnce({
      status: 'ok', ref: 'skill_build:dark_willow', kind: 'skill_build',
      names: { dark_willow: '邪影芳灵', dark_willow_bramble_maze: '荆棘迷宫', dark_willow_shadow_realm: '暗影之境', dark_willow_cursed_crown: '诅咒王冠', dark_willow_bedlam: '作祟', dark_willow_terrorize: '恐吓' },
      record: dwRecord,
    });
    spy.mockResolvedValueOnce({
      status: 'ok', ref: 'lane:undying', kind: 'lane',
      names: { undying: '不朽尸王', necrolyte: '瘟疫法师' },
      record: roamRecord,
    });
    render(
      <ul>
        <EvidenceCard matchId="9100904020" hero="dark_willow" lang="zh" item={{ fact: '加点与游走', refs: ['skill_build:dark_willow', 'lane:undying'] }} onAsk={() => {}} />
      </ul>,
    );
    fireEvent.click(screen.getByRole('button', { name: '数据明细' }));
    await waitFor(() => expect(screen.getByText(/作祟 \/ 恐吓/)).toBeTruthy());
    expect(screen.queryByText(/dark_willow_/)).toBeNull();
    expect(screen.getByText('10 分钟前游走（无单一固定分路）')).toBeTruthy();
    expect(screen.getByText('10 分钟前各路停留时间')).toBeTruthy();
    expect(screen.getByText('10 分钟前各路游走时段（20 秒以上）')).toBeTruthy();
    expect(screen.getByText(/4:30–6:59 \(150秒\) · 中路 · 交手换血 · 敌方阵亡 1 · 阵亡 7:00/)).toBeTruthy();
  });

  it('renders item and build purchase vs delivery timing and courier deaths in en/zh/ru without raw engine keys (#483)', async () => {
    const spy = vi.spyOn(api, 'fetchEvidence');
    const itemRecord = {
      ref: 'item:beastmaster:ultimate_scepter',
      item: 'ultimate_scepter',
      first_purchased: { t: 900, clock: '15:00', source: 'components' },
      first_held: { t: 1080, clock: '18:00' },
      delivery_delay_seconds: 180,
      my_team_courier_deaths_during_delivery: [{ t: 920, clock: '15:20', killed_by: 'phantom_assassin' }],
    };
    const buildRecord = {
      ref: 'build:beastmaster',
      hero: 'beastmaster',
      data_patch: '7.42',
      damage_in_my_deaths: { share_from_enemy_attacks: 0.5, share_from_enemy_abilities_and_items: 0.5, by_enemy: [] },
      my_big_items_in_order: [
        {
          item: 'ultimate_scepter',
          name: 'Aghanim\'s Scepter',
          first_held: '18:00',
          first_purchased: '15:00',
          delivery_delay_seconds: 180,
          my_team_courier_deaths_during_delivery: [{ clock: '15:20', killed_by: 'phantom_assassin' }],
          cost: 4200,
          built_for: [],
        },
      ],
      my_team_courier_deaths: [{ t: 920, clock: '15:20', killed_by: 'phantom_assassin' }],
      answers_to_top_killers: [],
      most_built_in_this_bracket: null,
      most_built_by_pros_on_this_hero: null,
      gap_closers: { mine: null, enemies: [] },
    };

    // English
    spy.mockResolvedValueOnce({
      status: 'ok', ref: 'item:beastmaster:ultimate_scepter', kind: 'item',
      names: { ultimate_scepter: 'Aghanim\'s Scepter', phantom_assassin: 'Phantom Assassin' },
      record: itemRecord,
    });
    spy.mockResolvedValueOnce({
      status: 'ok', ref: 'build:beastmaster', kind: 'build',
      names: { ultimate_scepter: 'Aghanim\'s Scepter', phantom_assassin: 'Phantom Assassin' },
      record: buildRecord,
    });
    render(
      <ul>
        <EvidenceCard matchId="9100904020" hero="beastmaster" lang="en" item={{ fact: 'Aghs bought early, delivered late', refs: ['item:beastmaster:ultimate_scepter', 'build:beastmaster'] }} onAsk={() => {}} />
      </ul>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Data' }));
    await waitFor(() => expect(screen.getByText(/all components bought/)).toBeTruthy());
    expect(screen.getAllByText(/\+180s/).length).toBe(2);
    expect(screen.getByText('Team courier killed during delivery')).toBeTruthy();
    expect(screen.getByText('Your team\'s courier deaths')).toBeTruthy();
    expect(screen.getAllByText(/15:20 ← Phantom Assassin/).length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText(/Purchased 15:00 \(\+180s\)/)).toBeTruthy();
    expect(screen.queryByText(/phantom_assassin/)).toBeNull();
    expect(screen.queryByText(/ultimate_scepter/)).toBeNull();

    // Chinese
    cleanup();
    spy.mockResolvedValueOnce({
      status: 'ok', ref: 'item:beastmaster:ultimate_scepter', kind: 'item',
      names: { ultimate_scepter: '阿哈利姆神杖', phantom_assassin: '幻影刺客' },
      record: itemRecord,
    });
    spy.mockResolvedValueOnce({
      status: 'ok', ref: 'build:beastmaster', kind: 'build',
      names: { ultimate_scepter: '阿哈利姆神杖', phantom_assassin: '幻影刺客' },
      record: { ...buildRecord, my_big_items_in_order: [{ ...buildRecord.my_big_items_in_order[0], name: '阿哈利姆神杖' }] },
    });
    render(
      <ul>
        <EvidenceCard matchId="9100904020" hero="beastmaster" lang="zh" item={{ fact: '神杖提前买齐但延迟送达', refs: ['item:beastmaster:ultimate_scepter', 'build:beastmaster'] }} onAsk={() => {}} />
      </ul>,
    );
    fireEvent.click(screen.getByRole('button', { name: '数据明细' }));
    await waitFor(() => expect(screen.getByText(/散件买齐/)).toBeTruthy());
    expect(screen.getAllByText(/\+180秒/).length).toBe(2);
    expect(screen.getByText('送达期间己方信使阵亡')).toBeTruthy();
    expect(screen.getByText('我方信使阵亡')).toBeTruthy();
    expect(screen.getAllByText(/15:20 ← 幻影刺客/).length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText(/购齐于 15:00 \(\+180秒\)/)).toBeTruthy();
    expect(screen.queryByText(/phantom_assassin/)).toBeNull();

    // Russian + legacy item without first_purchased
    cleanup();
    spy.mockResolvedValueOnce({
      status: 'ok', ref: 'item:beastmaster:ultimate_scepter', kind: 'item',
      names: { ultimate_scepter: 'Aghanim\'s Scepter', phantom_assassin: 'Phantom Assassin' },
      record: itemRecord,
    });
    spy.mockResolvedValueOnce({
      status: 'ok', ref: 'item:beastmaster:blink', kind: 'item',
      names: { blink: 'Blink Dagger' },
      record: { ref: 'item:beastmaster:blink', item: 'blink', first_purchased: null, first_held: { t: 720, clock: '12:00' }, delivery_delay_seconds: null },
    });
    render(
      <ul>
        <EvidenceCard matchId="9100904020" hero="beastmaster" lang="ru" item={{ fact: 'Покупка и доставка', refs: ['item:beastmaster:ultimate_scepter', 'item:beastmaster:blink'] }} onAsk={() => {}} />
      </ul>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Данные' }));
    await waitFor(() => expect(screen.getByText(/все компоненты куплены/)).toBeTruthy());
    expect(screen.getByText('Курьер команды убит при доставке')).toBeTruthy();
    expect(screen.getByText(/Blink Dagger/)).toBeTruthy();
  });

  it('renders control-chain intervals and cast-opportunity window on death cards in en/zh/ru without raw engine keys (#482)', async () => {
    const spy = vi.spyOn(api, 'fetchEvidence');
    const deathRecord = {
      clock: '28:15',
      killer: 'axe',
      snapshots: [{ dt: -12, me: { hp: 1400, max_hp: 1400 }, enemies: [] }],
      ready_not_cast: ['sandking_epicenter'],
      controls_on_me: [],
      disable_seconds_in_window: 5.1,
      control_intervals: [
        { kind: 'rooted', blocks_spells: false, from_dt: -5.1, to_dt: -3.2, seconds: 1.9 },
        { kind: 'taunted', blocks_spells: true, from_dt: -3.2, to_dt: -0.3, seconds: 2.9 },
        { kind: 'command_restricted', blocks_spells: true, from_dt: -1.1, to_dt: 0, seconds: 1.1 },
      ],
      spell_blocked_intervals: [{ from_dt: -3.2, to_dt: 0, seconds: 3.2, kinds: ['taunted', 'command_restricted'] }],
      continuous_spell_block_to_death_seconds: 3.2,
      unblocked_seconds_from_first_damage: { min: 0, max: 0 },
      spell_blocked_at_first_damage: true,
      damage_taken: [{ from: 'axe', by: 'attack', value: 800 }],
    };
    const rangeDeathRecord = {
      ...deathRecord,
      clock: '36:05',
      unblocked_seconds_from_first_damage: { min: 0, max: 0.5 },
      spell_blocked_at_first_damage: null,
    };
    const namesEn = { axe: 'Axe', sandking_epicenter: 'Epicenter' };
    const namesZh = { axe: '斧王', sandking_epicenter: '地震' };

    // English (both exact { min: 0, max: 0 } and bounded range { min: 0, max: 0.5 })
    spy.mockResolvedValueOnce({ status: 'ok', ref: 'death:sand_king:4', kind: 'death', names: namesEn, record: deathRecord });
    spy.mockResolvedValueOnce({ status: 'ok', ref: 'death:sand_king:6', kind: 'death', names: namesEn, record: rangeDeathRecord });
    render(
      <ul>
        <EvidenceCard matchId="9100904020" hero="sand_king" lang="en" item={{ clock: '28:15', fact: 'Locked to death', refs: ['death:sand_king:4', 'death:sand_king:6'] }} onAsk={() => {}} />
      </ul>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Data' }));
    await waitFor(() => expect(screen.getAllByText('Control chain')).toHaveLength(2));
    expect(screen.getAllByText(/rooted \(movement\/items only\)/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/taunted/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/command restricted/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/Spell-blocked to death/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('3.2s').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('0s')).toBeTruthy();
    expect(screen.getByText('0–0.5s')).toBeTruthy();
    expect(screen.getAllByText(/Unblocked cast window after first damage/).length).toBe(2);
    expect(screen.getAllByText(/already spell-blocked at first damage/)).toHaveLength(1);
    expect(screen.queryByText(/command_restricted/)).toBeNull();
    expect(screen.queryByText(/blocks_spells/)).toBeNull();

    // Chinese
    cleanup();
    spy.mockResolvedValueOnce({ status: 'ok', ref: 'death:sand_king:4', kind: 'death', names: namesZh, record: deathRecord });
    render(
      <ul>
        <EvidenceCard matchId="9100904020" hero="sand_king" lang="zh" item={{ clock: '28:15', fact: '被控到死', refs: ['death:sand_king:4'] }} onAsk={() => {}} />
      </ul>,
    );
    fireEvent.click(screen.getByRole('button', { name: '数据明细' }));
    await waitFor(() => expect(screen.getByText('控制链')).toBeTruthy());
    expect(screen.getByText(/缠绕 \(不封技能\)/)).toBeTruthy();
    expect(screen.getByText(/嘲讽/)).toBeTruthy();
    expect(screen.getByText(/无法操作/)).toBeTruthy();
    expect(screen.getByText(/阵亡前连续禁施法/)).toBeTruthy();
    expect(screen.getByText(/首次受敌伤害后未禁施法时长/)).toBeTruthy();
    expect(screen.getByText(/首次受敌伤害时已被控/)).toBeTruthy();
    expect(screen.queryByText(/command_restricted/)).toBeNull();

    // Russian + null/unknown control fields on a second card
    cleanup();
    spy.mockResolvedValueOnce({ status: 'ok', ref: 'death:sand_king:4', kind: 'death', names: namesEn, record: deathRecord });
    spy.mockResolvedValueOnce({
      status: 'ok', ref: 'death:sand_king:5', kind: 'death', names: namesEn,
      record: {
        ...deathRecord,
        clock: '31:00',
        control_intervals: null,
        spell_blocked_intervals: null,
        continuous_spell_block_to_death_seconds: null,
        unblocked_seconds_from_first_damage: null,
        spell_blocked_at_first_damage: null,
      },
    });
    render(
      <ul>
        <EvidenceCard matchId="9100904020" hero="sand_king" lang="ru" item={{ clock: '28:15', fact: 'Контроль до смерти', refs: ['death:sand_king:4', 'death:sand_king:5'] }} onAsk={() => {}} />
      </ul>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Данные' }));
    await waitFor(() => expect(screen.getByText('Цепочка контроля')).toBeTruthy());
    expect(screen.getByText(/оцепенение \(не блокирует заклинания\)/)).toBeTruthy();
    expect(screen.getByText(/провокация/)).toBeTruthy();
    expect(screen.getByText(/потеря управления/)).toBeTruthy();
    expect(screen.getByText(/Непрерывный запрет заклинаний до смерти/)).toBeTruthy();
    expect(screen.getByText(/Окно без запрета заклинаний после первого урона/)).toBeTruthy();
    expect(screen.getByText(/уже в контроле при первом уроне/)).toBeTruthy();
    expect(screen.queryByText(/command_restricted/)).toBeNull();
    // Second card with null control fields renders its header cleanly and does not duplicate control-chain block.
    expect(screen.getByText('31:00')).toBeTruthy();
    expect(screen.getAllByText('Цепочка контроля')).toHaveLength(1);
  });

  it('renders dedicated saves (single + summary) and building cards cleanly in en and zh, handling unknown fields honestly', async () => {
    const spy = vi.spyOn(api, 'fetchEvidence');
    spy.mockResolvedValueOnce({
      status: 'ok',
      ref: 'saves:dazzle:1',
      kind: 'saves',
      names: { dazzle_shallow_grave: '薄葬', sven: '流浪剑客' },
      record: {
        ref: 'saves:dazzle:1',
        clock: '22:10',
        kind: 'ability',
        what: 'dazzle_shallow_grave',
        to: 'sven',
        in_danger: true,
        enemy_damage_taken_before: 640,
        died_within_5s: false,
      },
    });
    spy.mockResolvedValueOnce({
      status: 'ok',
      ref: 'saves:dazzle',
      kind: 'saves',
      names: { dazzle: '戴泽', sven: '流浪剑客', crystal_maiden: '水晶室女' },
      record: {
        ref: 'saves:dazzle',
        ref_scope: 'summary',
        hero: 'dazzle',
        given_to_allies: 5,
        given_to_allies_in_danger: 3,
        of_those_the_ally_died_within_5s: 1,
        used_on_self: 2,
        by_ally: { sven: 3, crystal_maiden: 2 },
        rule: 'raw English rule should never appear',
      },
    });
    spy.mockResolvedValueOnce({
      status: 'ok',
      ref: 'building:badguys_tower1_mid',
      kind: 'building',
      names: {},
      record: {
        ref: 'building:badguys_tower1_mid',
        t: 1087,
        clock: '18:07',
        building: 'badguys_tower1_mid',
        lost_by: 'enemy',
        row: 4219,
      },
    });

    render(
      <ul>
        <EvidenceCard
          matchId="9100904020"
          hero="dazzle"
          lang="zh"
          item={{ clock: '22:10', fact: '薄葬救下流浪剑客，18:07 拆掉中路一塔', refs: ['saves:dazzle:1', 'saves:dazzle', 'building:badguys_tower1_mid'] }}
          onAsk={() => {}}
        />
      </ul>,
    );
    fireEvent.click(screen.getByRole('button', { name: '数据明细' }));
    await waitFor(() => expect(screen.getByText(/薄葬 → 流浪剑客/)).toBeTruthy());
    expect(screen.getByText('处于危险中')).toBeTruthy();
    expect(screen.getByText('640')).toBeTruthy();
    expect(screen.getByText('5 秒内存活')).toBeTruthy();
    expect(screen.getByText(/救人与队友协助/)).toBeTruthy();
    expect(screen.getByText(/对队友施放/)).toBeTruthy();
    expect(screen.getByText(/按受助队友/)).toBeTruthy();
    expect(screen.getByText(/水晶室女/)).toBeTruthy();
    expect(screen.queryByText(/raw English rule/)).toBeNull();
    // Building card renders localized tower name + side and NEVER exposes raw `t` or `row`.
    expect(screen.getByText(/中路 1 塔/)).toBeTruthy();
    expect(screen.getByText('我方拆掉')).toBeTruthy();
    expect(screen.queryByText('4219')).toBeNull();
    expect(screen.queryByText('1087')).toBeNull();
  });

  it('localizes pro_items/build % bars, runes, Roshan, and timeline buildings in zh without raw English notes', async () => {
    const spy = vi.spyOn(api, 'fetchEvidence');
    spy.mockResolvedValueOnce({
      status: 'ok',
      ref: 'pro_items:beastmaster',
      kind: 'pro_items',
      names: { beastmaster: '兽王' },
      record: {
        ref: 'pro_items:beastmaster',
        hero: 'beastmaster',
        public_items_in_this_bracket: {
          bracket_name: '万古–超凡',
          role_name: '劣势路',
          public_games: 1200,
          window: 'finished between 10:00 and 24:59',
          items: [{ item: 'blink', name: '闪烁匕首', share_of_public_games: 0.42, win_rate: 0.54, player_first_held: null }],
        },
        mid_game_items: {
          pro_games: 80,
          window: 'finished between 10:00 and 24:59',
          items: [{ item: 'black_king_bar', name: '黑皇杖', share_of_pro_games: 0.35, player_first_held: '21:10' }],
        },
        built_more_against_these_enemies: [],
        note: 'mid_game_items are professional games, not this player rank.',
      },
    });
    spy.mockResolvedValueOnce({
      status: 'ok',
      ref: 'macro:beastmaster:rune:1',
      kind: 'macro',
      names: { phantom_assassin: '幻影刺客' },
      record: { ref: 'macro:beastmaster:rune:1', clock: '12:04', hero: 'phantom_assassin', kind: 'haste', side: 'enemy', duration_s: 22 },
    });
    spy.mockResolvedValueOnce({
      status: 'ok',
      ref: 'wards:beastmaster:1',
      kind: 'wards',
      names: { river_top: '上河道' },
      record: { ref: 'wards:beastmaster:1', clock: '29:50', kind: 'observer', place: 'river_top', lifespan_s: 120, near_objective: { kind: 'roshan', clock: '30:20' } },
    });
    spy.mockResolvedValueOnce({
      status: 'ok',
      ref: 'timeline:1080-1100',
      kind: 'timeline',
      names: { beastmaster: '兽王' },
      record: {
        ref: 'timeline:1080-1100',
        clock: '18:00–18:20',
        positions_at_start: [],
        events: [{ clock: '18:07', kind: 'building', building: 'badguys_tower1_mid', side: 'enemy' }],
        damage_to_heroes_by_unit: [{ unit: 'beastmaster', value: 8524 }],
      },
    });

    const onJumpTime = vi.fn();
    render(
      <ul>
        <EvidenceCard
          matchId="9100904020"
          hero="beastmaster"
          lang="zh"
          item={{ clock: '12:04', fact: '18:07 拆掉中路一塔', refs: ['pro_items:beastmaster', 'macro:beastmaster:rune:1', 'wards:beastmaster:1', 'timeline:1080-1100'] }}
          onAsk={() => {}}
          onJumpTime={onJumpTime}
        />
      </ul>,
    );

    // Clickable evidence clock and fact clock jump to tactical map.
    fireEvent.click(screen.getByRole('button', { name: '在战术地图上查看 12:04 附近轨迹' }));
    expect(onJumpTime).toHaveBeenCalledWith(724);
    fireEvent.click(screen.getByRole('button', { name: '在战术地图上查看 18:07 附近轨迹' }));
    expect(onJumpTime).toHaveBeenCalledWith(1087);

    fireEvent.click(screen.getByRole('button', { name: '数据明细' }));
    await waitFor(() => expect(screen.getByText('42%')).toBeTruthy());
    expect(screen.getByText('35%')).toBeTruthy();
    expect(screen.getByText('8524')).toBeTruthy();
    expect(screen.queryByText('8524%')).toBeNull();
    expect(screen.getAllByText(/10:00–24:59 成型/).length).toBe(2);
    expect(screen.queryByText(/finished between 10:00/)).toBeNull();
    expect(screen.queryByText(/professional games, not this player/)).toBeNull();
    expect(screen.getByText(/强化神符 · 极速/)).toBeTruthy();
    expect(screen.getByText(/30:20 · 肉山/)).toBeTruthy();
    expect(screen.queryByText(/Roshan/)).toBeNull();
    expect(screen.getByText('中路 1 塔')).toBeTruthy();
    expect(screen.queryByText(/badguys tower1 mid/)).toBeNull();
  });

  it('provides Russian translations for every evidence label in T and TOTALS', async () => {
    const { T, TOTALS } = await import('./evidence/shared');
    const missing: string[] = [];
    const walk = (obj: Record<string, any>, prefix: string) => {
      for (const [k, v] of Object.entries(obj)) {
        if (!v || typeof v !== 'object') continue;
        if ('en' in v && 'zh' in v) {
          if (v.ru === undefined) missing.push(`${prefix}.${k}`);
        } else {
          walk(v, `${prefix}.${k}`);
        }
      }
    };
    walk(T as unknown as Record<string, any>, 'T');
    walk(TOTALS as unknown as Record<string, any>, 'TOTALS');
    expect(missing).toEqual([]);
  });

  it('renders fight opener chip on fights:<hero>:<n> cards in en and zh (including unknown side fallback)', async () => {
    const spy = vi.spyOn(api, 'fetchEvidence');
    const mkFight = (ref: string, opener: any) => ({
      status: 'ok' as const,
      ref,
      kind: 'fights',
      names: {
        razor: '剃刀',
        faceless_void: '虚空假面',
        faceless_void_time_dilation: '时间膨胀',
        sand_king: '沙王',
      },
      record: {
        ref,
        clock: '34:55',
        engaged_at: '34:38',
        me: 'took_part',
        opener,
        my_team: { deaths: 4, took_part_count: 5, took_part: ['razor', 'sand_king'], ultimates_ready: [], ultimates_not_ready: [], black_king_bars_ready: [], not_in_it: [] },
        enemy: { deaths: 0, took_part_count: 5, took_part: ['faceless_void'], ultimates_ready: [], ultimates_not_ready: [], black_king_bars_ready: [], not_in_it: [] },
      },
    });
    spy.mockResolvedValueOnce(mkFight('fights:razor:13', {
      side: 'enemy',
      hero: 'faceless_void',
      target: 'razor',
      at: '34:38',
      kind: 'damage',
      by: 'faceless_void_time_dilation',
    }));
    spy.mockResolvedValueOnce(mkFight('fights:razor:14', { side: null, at: '38:00' }));

    render(
      <ul>
        <EvidenceCard
          matchId="9110803465"
          hero="razor"
          lang="zh"
          item={{ clock: '34:55', fact: '敌方先手开团', refs: ['fights:razor:13', 'fights:razor:14'] }}
          onAsk={() => {}}
        />
      </ul>,
    );
    fireEvent.click(screen.getByRole('button', { name: '数据明细' }));
    await waitFor(() => expect(screen.getAllByText('先手接触').length).toBe(2));
    expect(screen.getByText(/敌方 · 虚空假面 → 剃刀 \(时间膨胀\)/)).toBeTruthy();
    expect(screen.getByText('未知')).toBeTruthy();
    expect(screen.getByText('38:00')).toBeTruthy();

    cleanup();
    spy.mockResolvedValueOnce({
      ...mkFight('fights:razor:13', {
        side: 'my_team',
        hero: 'sand_king',
        target: 'faceless_void',
        at: '34:38',
        kind: 'control',
        by: 'sandking_burrowstrike',
      }),
      names: { sand_king: 'Sand King', faceless_void: 'Faceless Void', sandking_burrowstrike: 'Burrowstrike' },
    });
    render(
      <ul>
        <EvidenceCard
          matchId="9110803465"
          hero="razor"
          lang="en"
          item={{ clock: '34:55', fact: 'Team opened first', refs: ['fights:razor:13'] }}
          onAsk={() => {}}
        />
      </ul>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Data' }));
    await waitFor(() => expect(screen.getByText('First strike')).toBeTruthy());
    expect(screen.getByText(/Your team · Sand King → Faceless Void \(Burrowstrike\)/)).toBeTruthy();
  });

  it('renders enemy gap-closers, high-HP lock/gap, lethal drop, item-block divergence, ready unused items, and pre-contact movement on death cards in en/zh/ru', async () => {
    const spy = vi.spyOn(api, 'fetchEvidence');
    const death9Record = {
      clock: '36:05',
      killer: 'necrolyte',
      snapshots: [{ dt: -12, me: { hp: 2915, max_hp: 2915 }, enemies: [] }],
      ready_not_cast: ['beastmaster_primal_roar'],
      ready_items_not_used: [
        { item: 'black_king_bar' },
        { item: 'blink', damage_disabled_possible: true },
      ],
      controls_on_me: [],
      control_intervals: [{ kind: 'taunted', blocks_spells: true, from_dt: -3.4, to_dt: -0.4, seconds: 3 }],
      continuous_spell_block_to_death_seconds: 3.4,
      continuous_item_block_to_death_seconds: 0,
      hp_pct_at_final_spell_block_start: 98,
      max_unblocked_gap_after_first_spell_block: 0,
      unblocked_seconds_from_first_damage: { min: 8.1, max: 8.6 },
      lethal_drop: {
        from_dt: -3.5,
        hp_pct_at_start: 98,
        unblocked_spell_seconds: { min: 0, max: 0.1 },
        unblocked_item_seconds: { min: 3.5, max: 3.5 },
      },
      initiation_gap_closers: [
        { by: 'axe', dt: -4, via: 'blink', kind: 'item', from_dist: 1051, to_dist: 137 },
        { by: 'phantom_assassin', dt: -2.7, via: 'phantom_assassin_phantom_strike', kind: 'ability', from_dist: 1032, to_dist: 56 },
        { by: 'mirana', dt: -1.5, via: 'distance_jump', kind: 'jump', from_dist: 900, to_dist: 180 },
      ],
      movement_context: {
        contact_dt: -3.5,
        my_path_distance: 2459,
        my_closing_toward_attackers: 1381,
        attackers_closing_toward_me: 397,
        closest_attacker_dist: { at_window_start: 1975, at_contact: 137, min_while_unblocked: 137 },
        nearest_ally_dist: { at_window_start: 417, at_contact: 1334, at_death: 1479 },
        waypoints: [],
      },
      damage_taken: [{ from: 'necrolyte', by: 'attack', value: 900 }],
    };
    const namesEn = {
      axe: 'Axe', necrolyte: 'Necrophos', phantom_assassin: 'Phantom Assassin', mirana: 'Mirana',
      blink: 'Blink Dagger', black_king_bar: 'Black King Bar',
      phantom_assassin_phantom_strike: 'Phantom Strike', beastmaster_primal_roar: 'Primal Roar',
    };
    const namesZh = {
      axe: '斧王', necrolyte: '瘟疫法师', phantom_assassin: '幻影刺客', mirana: '米拉娜',
      blink: '闪烁匕首', black_king_bar: '黑皇杖',
      phantom_assassin_phantom_strike: '幻影突袭', beastmaster_primal_roar: '原始咆哮',
    };

    // English
    spy.mockResolvedValueOnce({ status: 'ok', ref: 'death:beastmaster:9', kind: 'death', names: namesEn, record: death9Record });
    render(
      <ul>
        <EvidenceCard matchId="9100904020" hero="beastmaster" lang="en" item={{ clock: '36:05', fact: 'Blink jump chain lock', refs: ['death:beastmaster:9'] }} onAsk={() => {}} />
      </ul>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Data' }));
    await waitFor(() => expect(screen.getByText('Enemy gap-closers')).toBeTruthy());
    expect(screen.getByText(/Axe · Blink Dagger/)).toBeTruthy();
    expect(screen.getByText(/1051→137/)).toBeTruthy();
    expect(screen.getByText(/Phantom Assassin · Phantom Strike/)).toBeTruthy();
    expect(screen.getByText(/Mirana · rapid jump/)).toBeTruthy();
    expect(screen.getByText('Pre-contact movement')).toBeTruthy();
    expect(screen.getByText('+1381')).toBeTruthy();
    expect(screen.getByText('1334')).toBeTruthy();
    expect(screen.getByText('Ready items not used')).toBeTruthy();
    expect(screen.getByText(/Blink Dagger \(damage CD possible\)/)).toBeTruthy();
    expect(screen.getByText(/from 98% HP · max gap 0s/)).toBeTruthy();
    expect(screen.getByText(/Item-blocked to death/)).toBeTruthy();
    expect(screen.getByText(/Unblocked during lethal drop/)).toBeTruthy();
    expect(screen.getByText('0–0.1s')).toBeTruthy();
    expect(screen.queryByText(/distance_jump/)).toBeNull();
    expect(screen.queryByText(/damage_disabled_possible/)).toBeNull();

    // Chinese
    cleanup();
    spy.mockResolvedValueOnce({ status: 'ok', ref: 'death:beastmaster:9', kind: 'death', names: namesZh, record: death9Record });
    render(
      <ul>
        <EvidenceCard matchId="9100904020" hero="beastmaster" lang="zh" item={{ clock: '36:05', fact: '先手跳吼无缝控死', refs: ['death:beastmaster:9'] }} onAsk={() => {}} />
      </ul>,
    );
    fireEvent.click(screen.getByRole('button', { name: '数据明细' }));
    await waitFor(() => expect(screen.getByText('敌方先手位移')).toBeTruthy());
    expect(screen.getByText(/斧王 · 闪烁匕首/)).toBeTruthy();
    expect(screen.getByText(/米拉娜 · 快速突进/)).toBeTruthy();
    expect(screen.getByText('接战前移动路线')).toBeTruthy();
    expect(screen.getByText(/向敌方推进/)).toBeTruthy();
    expect(screen.getByText('就绪物品未用')).toBeTruthy();
    expect(screen.getByText(/闪烁匕首 \(可能因受伤害进入冷却\)/)).toBeTruthy();
    expect(screen.getByText(/自 98% 血量起 · 最大缝隙 0秒/)).toBeTruthy();
    expect(screen.getByText(/阵亡前连续禁物品/)).toBeTruthy();
    expect(screen.getByText(/爆发掉血期未禁施法/)).toBeTruthy();

    // Russian
    cleanup();
    spy.mockResolvedValueOnce({ status: 'ok', ref: 'death:beastmaster:9', kind: 'death', names: namesEn, record: death9Record });
    render(
      <ul>
        <EvidenceCard matchId="9100904020" hero="beastmaster" lang="ru" item={{ clock: '36:05', fact: 'Прыжок и цепочка контроля', refs: ['death:beastmaster:9'] }} onAsk={() => {}} />
      </ul>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Данные' }));
    await waitFor(() => expect(screen.getByText('Сближение врагов')).toBeTruthy());
    expect(screen.getByText(/Mirana · резкий рывок/)).toBeTruthy();
    expect(screen.getByText('Движение до контакта')).toBeTruthy();
    expect(screen.getByText('Готовые предметы не нажаты')).toBeTruthy();
    expect(screen.getByText(/Непрерывный запрет предметов до смерти/)).toBeTruthy();
    expect(screen.getByText(/Окно без контроля при падении HP/)).toBeTruthy();
  });

  it('renders trilingual counter-item mechanics on build pro_items_against_this_killer chips while staying backwards-compatible with legacy records', async () => {
    const spy = vi.spyOn(api, 'fetchEvidence');
    const makeBuildRecord = (lang: 'en' | 'zh' | 'ru') => ({
      ref: 'build:tidehunter',
      hero: 'tidehunter',
      data_patch: '7.41f',
      damage_in_my_deaths: {
        share_from_enemy_attacks: 0.65,
        share_from_enemy_abilities_and_items: 0.35,
        by_enemy: [{ enemy: 'ursa', kills_of_me: 8, share_from_their_attacks: 0.65, share_from_their_abilities_and_items: 0.08 }],
      },
      my_big_items_in_order: [],
      answers_to_top_killers: [
        {
          killer: 'ursa',
          kills_of_me: 8,
          pro_items_against_this_killer: [
            {
              item: 'cyclone',
              name: lang === 'zh' ? 'Eul的神圣法杖' : "Eul's Scepter of Divinity",
              share_of_pro_games_against_this_hero: 0.37,
              share_usually: 0.08,
              pro_games: 98,
              player_first_held: null,
              how: ['makes_a_unit_invulnerable', 'applies_a_dispel', 'target_cannot_act', 'removes_their_buffs'],
              lasts_seconds: 2.5,
              applies_dispel: 'basic',
              dispel_lands_on: 'an_enemy_target',
              their_effects_it_removes: [{ name: lang === 'zh' ? '超强力量' : 'Overpower', removed: 5, games: 3 }],
              dispellable_enemy_buffs: [{ ability: 'ursa_overpower', name: lang === 'zh' ? '超强力量' : 'Overpower', dispelled_by: 'basic' }],
            },
            {
              // Legacy item without mechanism fields still renders cleanly
              item: 'blink',
              name: lang === 'zh' ? '闪烁匕首' : 'Blink Dagger',
              share_of_pro_games_against_this_hero: 0.81,
              share_usually: 0.7,
              pro_games: 98,
              player_first_held: '29:31',
            },
          ],
        },
      ],
      gap_closers: { mine: null, enemies: [] },
    });

    // Chinese
    spy.mockResolvedValueOnce({
      status: 'ok', ref: 'build:tidehunter', kind: 'build',
      names: { tidehunter: '潮汐猎人', ursa: '熊战士' },
      record: makeBuildRecord('zh'),
    });
    render(
      <ul>
        <EvidenceCard matchId="9091400302" hero="tidehunter" lang="zh" item={{ fact: '对熊战士可出风杖限制输出并驱散超强力量', refs: ['build:tidehunter'] }} onAsk={() => {}} />
      </ul>,
    );
    fireEvent.click(screen.getByRole('button', { name: '数据明细' }));
    await waitFor(() => expect(screen.getByText(/Eul的神圣法杖 37%/)).toBeTruthy());
    expect(screen.getByText(/2\.5秒 无法行动 · 驱散 超强力量/)).toBeTruthy();
    expect(screen.getByText(/闪烁匕首 81% \(平时 70%\)/)).toBeTruthy();

    // English
    cleanup();
    spy.mockResolvedValueOnce({
      status: 'ok', ref: 'build:tidehunter', kind: 'build',
      names: { tidehunter: 'Tidehunter', ursa: 'Ursa' },
      record: makeBuildRecord('en'),
    });
    render(
      <ul>
        <EvidenceCard matchId="9091400302" hero="tidehunter" lang="en" item={{ fact: "Eul's counters Ursa", refs: ['build:tidehunter'] }} onAsk={() => {}} />
      </ul>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Data' }));
    await waitFor(() => expect(screen.getByText(/2\.5s stops action · dispels Overpower/)).toBeTruthy());

    // Russian
    cleanup();
    spy.mockResolvedValueOnce({
      status: 'ok', ref: 'build:tidehunter', kind: 'build',
      names: { tidehunter: 'Tidehunter', ursa: 'Ursa' },
      record: makeBuildRecord('ru'),
    });
    render(
      <ul>
        <EvidenceCard matchId="9091400302" hero="tidehunter" lang="ru" item={{ fact: "Eul's против Ursa", refs: ['build:tidehunter'] }} onAsk={() => {}} />
      </ul>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Данные' }));
    await waitFor(() => expect(screen.getByText(/2\.5с бездействия · снимает Overpower/)).toBeTruthy());
  });
});

describe('EvidenceCard poster timeline variant & leading clock deduplication', () => {
  it('strips a redundant leading clock matching item.clock while preserving ranges and standalone clocks', () => {
    expect(stripLeadingClock('27:27 吼进她的黑皇杖，仍然晕住 3.4 秒。', '27:27')).toBe('吼进她的黑皇杖，仍然晕住 3.4 秒。');
    expect(stripLeadingClock('27:27，原始咆哮眩晕了幻影刺客。', '27:27')).toBe('原始咆哮眩晕了幻影刺客。');
    expect(stripLeadingClock('27:27: Roar stunned PA.', '27:27')).toBe('Roar stunned PA.');
    // Time ranges stay intact so grammar never breaks.
    expect(stripLeadingClock('30:26 到 30:48 这波团里，幻影刺客打出 8524 伤害。', '30:26')).toBe('30:26 到 30:48 这波团里，幻影刺客打出 8524 伤害。');
    expect(stripLeadingClock('30:26–30:48 fight turned the game.', '30:26')).toBe('30:26–30:48 fight turned the game.');
    expect(stripLeadingClock('30:26 to 30:48 PA killed four.', '30:26')).toBe('30:26 to 30:48 PA killed four.');
    // Different leading clock or missing clock stays untouched.
    expect(stripLeadingClock('30:26 到 30:48 这波团里…', '30:05')).toBe('30:26 到 30:48 这波团里…');
    expect(stripLeadingClock('27:27', '27:27')).toBe('27:27');
    expect(stripLeadingClock('No clock here', null)).toBe('No clock here');
  });

  it('renders clean neutral poster timeline controls without self-justifying "Show the record" copy', async () => {
    const onJumpTime = vi.fn();
    const onAsk = vi.fn();
    render(
      <ul className="pz-ev-list">
        <EvidenceCard
          matchId="9100904020"
          hero="beastmaster"
          lang="zh"
          item={{ clock: '27:27', fact: '27:27 吼进她的黑皇杖，仍然晕住 3.4 秒，她在 27:38 阵亡。', refs: ['cast:beastmaster:primal_roar:6'] }}
          onAsk={onAsk}
          onJumpTime={onJumpTime}
        />
      </ul>,
    );
    const clockBtn = screen.getByRole('button', { name: '在战术地图上查看 27:27 附近轨迹' });
    expect(clockBtn.textContent).toBe('27:27');
    expect(document.querySelector('.pz-ev-fact')!.textContent).toBe('吼进她的黑皇杖，仍然晕住 3.4 秒，她在 27:38 阵亡。');
    expect(screen.queryByRole('button', { name: '看原始记录' })).toBeNull();
    expect(screen.getByRole('button', { name: '数据明细' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '地图回放' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '追问' }));
    expect(onAsk).toHaveBeenCalledWith('27:27', ['cast:beastmaster:primal_roar:6']);
  });

  it('#711: renders late-death respawn, 5s alive counts, buildings lost, and enemy Roshan across all 4 languages without conflating null with empty', async () => {
    const spy = vi.spyOn(api, 'fetchEvidence');
    const ldRecord = {
      ref: 'macro:razor:ld:1',
      clock: '48:22',
      t: 2903,
      bought_back: false,
      on_buyback_cooldown: false,
      liquid_gold: 3050,
      estimated_buyback_cost: 2215,
      had_liquid_gold_for_buyback: true,
      respawned: '50:03',
      seconds_dead: 100,
      alive_5s_after_death: { my_team: 0, enemy: 1 },
      my_team_buildings_lost: [
        { building: 'range_rax_mid', clock: '48:38', while_dead: true },
        { building: 'tower2_top', clock: '50:06', while_dead: false, seconds_after_respawn: 3 },
      ],
      enemy_roshan: {
        attempt_started: '50:34',
        killed_at: '50:56',
        while_dead: false,
        seconds_after_respawn: 31,
      },
    };
    const cases: Array<{ lang: 'en' | 'zh' | 'ru' | 'es'; dataBtn: string; respawnTxt: RegExp; raxTxt: RegExp; roshTxt: RegExp }> = [
      { lang: 'en', dataBtn: 'Data', respawnTxt: /Respawned/, raxTxt: /mid ranged barracks/i, roshTxt: /Enemy Roshan/ },
      { lang: 'zh', dataBtn: '数据明细', respawnTxt: /复活于/, raxTxt: /中路远程兵营/, roshTxt: /敌方肉山/ },
      { lang: 'ru', dataBtn: 'Данные', respawnTxt: /Возрождение/, raxTxt: /мид казарма дальнего боя/i, roshTxt: /Рошан врага/ },
      { lang: 'es', dataBtn: 'Datos', respawnTxt: /Reapareció/, raxTxt: /barracones a distancia de mid/i, roshTxt: /Roshan enemigo/ },
    ];
    for (const c of cases) {
      spy.mockResolvedValueOnce({ status: 'ok', ref: 'macro:razor:ld:1', kind: 'macro', names: { razor: 'Razor' }, record: ldRecord });
      render(
        <ul>
          <EvidenceCard matchId="9130456250" hero="razor" lang={c.lang} item={{ clock: '48:22', fact: '48:22 late death', refs: ['macro:razor:ld:1'] }} onAsk={() => {}} />
        </ul>,
      );
      fireEvent.click(screen.getByRole('button', { name: c.dataBtn }));
      await waitFor(() => expect(screen.getByText(c.respawnTxt)).toBeTruthy());
      expect(screen.getByText(c.raxTxt)).toBeTruthy();
      expect(screen.getByText(c.roshTxt)).toBeTruthy();
      cleanup();
    }

    // Null buildings_lost (unknown) must NOT display "none", whereas [] displays "none".
    spy.mockResolvedValueOnce({
      status: 'ok',
      ref: 'macro:razor:ld:2',
      kind: 'macro',
      names: { razor: 'Razor' },
      record: { ...ldRecord, ref: 'macro:razor:ld:2', my_team_buildings_lost: null, enemy_roshan: null, alive_5s_after_death: null, respawned: null, seconds_dead: null },
    });
    render(
      <ul>
        <EvidenceCard matchId="9130456250" hero="razor" lang="en" item={{ clock: '48:22', fact: 'unknown fields', refs: ['macro:razor:ld:2'] }} onAsk={() => {}} />
      </ul>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Data' }));
    await waitFor(() => expect(screen.getByText(/Late-game death/)).toBeTruthy());
    expect(screen.queryByText(/Buildings lost/)).toBeNull();
    expect(screen.queryByText(/Enemy Roshan/)).toBeNull();
  });

  it('#712: renders cast target_net_worth_rank_at_minute and richer_enemies_within_1300 across all 4 languages', async () => {
    const spy = vi.spyOn(api, 'fetchEvidence');
    const castRecord = {
      clock: '42:48',
      target: 'ogre_magi',
      target_hp: { hp: 2000, max_hp: 2500 },
      target_spell_immune: false,
      target_stunned_seconds: 0,
      target_net_worth_rank_at_minute: 2,
      richer_enemies_within_1300: ['monkey_king'],
      allies_within_1300: [],
      enemies_within_1300: ['ogre_magi', 'monkey_king'],
      deaths_within_12s: [],
    };
    const cases: Array<{ lang: 'en' | 'zh' | 'ru' | 'es'; dataBtn: string; nwTxt: RegExp; richerTxt: RegExp }> = [
      { lang: 'en', dataBtn: 'Data', nwTxt: /Enemy NW #2/, richerTxt: /Richer enemies within 1300/ },
      { lang: 'zh', dataBtn: '数据明细', nwTxt: /敌方经济第 2/, richerTxt: /1300 码内更高经济敌人/ },
      { lang: 'ru', dataBtn: 'Данные', nwTxt: /Нетворс врага #2/, richerTxt: /Более богатые враги в 1300/ },
      { lang: 'es', dataBtn: 'Datos', nwTxt: /Valor neto rival #2/, richerTxt: /Enemigos con más oro en 1300/ },
    ];
    for (const c of cases) {
      spy.mockResolvedValueOnce({
        status: 'ok',
        ref: 'cast:razor:static_link:18',
        kind: 'cast',
        names: { ogre_magi: 'Ogre Magi', monkey_king: 'Monkey King' },
        record: castRecord,
      });
      render(
        <ul>
          <EvidenceCard matchId="9130456250" hero="razor" lang={c.lang} item={{ clock: '42:48', fact: '42:48 link', refs: ['cast:razor:static_link:18'] }} onAsk={() => {}} />
        </ul>,
      );
      fireEvent.click(screen.getByRole('button', { name: c.dataBtn }));
      await waitFor(() => expect(screen.getByText(c.nwTxt)).toBeTruthy());
      expect(screen.getByText(c.richerTxt)).toBeTruthy();
      cleanup();
    }
  });
});

describe('EvidenceCard: the records a line names under a summary (row_refs, #625)', () => {
  const rec = (ref: string, clock: string) => ({ status: 'ok', ref, kind: 'cast', names: {}, record: { clock, trigger: 'auto', target: null, target_hp: null, target_spell_immune: null, target_stunned_seconds: null, me: null, allies_within_1300: null, enemies_within_1300: null, deaths_within_12s: [] } });

  it('openRefsOf lists the cited records, then the rows — each once', () => {
    expect(api.openRefsOf({ refs: ['audit:x:roar'] })).toEqual(['audit:x:roar']);
    expect(api.openRefsOf({ refs: ['audit:x:roar', 'death:x:5'], row_refs: ['death:x:5', 'death:x:9', 'death:x:9', '' as string] })).toEqual(['audit:x:roar', 'death:x:5', 'death:x:9']);
    expect(api.openRefsOf({ refs: ['audit:x:roar'], row_refs: null as any })).toEqual(['audit:x:roar']);
    const refs = ['audit:x:roar'];
    expect(api.openRefsOf({ refs, row_refs: [] })).toBe(refs);
  });

  it('opens the rows\' records beside the cited one, and asks about all of them', async () => {
    const spy = vi.spyOn(api, 'fetchEvidence').mockImplementation(async (_m: any, _h: any, _l: any, ref: any) => rec(ref, ref === 'death:x:5' ? '11:03' : '36:05') as any);
    const onAsk = vi.fn();
    const item = { refs: ['audit:x:roar'], row_refs: ['death:x:5', 'death:x:9'], fact: '11:03、36:05 两次阵亡时它亮着没放。' };
    render(<EvidenceCard matchId="1" hero="x" lang="zh" item={item} onAsk={onAsk} />);
    fireEvent.click(screen.getByRole('button', { name: '数据明细' }));
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(3));
    expect(spy.mock.calls.map((c) => c[3])).toEqual(['audit:x:roar', 'death:x:5', 'death:x:9']);
    // Asking about the line hands the chat the same records.
    await waitFor(() => expect(screen.getAllByText(/11:03|36:05/).length).toBeGreaterThan(0));
    fireEvent.click(screen.getAllByRole('button').find((b) => /问/.test(b.textContent ?? '')) as HTMLElement);
    expect(onAsk).toHaveBeenCalledWith('audit:x:roar', ['audit:x:roar', 'death:x:5', 'death:x:9']);
  });
});

