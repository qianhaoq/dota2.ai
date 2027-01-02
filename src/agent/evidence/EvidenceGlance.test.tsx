// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { EvidenceGlance, primaryGlanceRef } from './EvidenceGlance';
import { playerGotLabel } from './shared';
import { EvidenceRecordView } from '../EvidenceCard';
import type { EvidenceRecord } from '../api';

afterEach(cleanup);

describe('primaryGlanceRef', () => {
  it('picks the highest-signal ref in priority order (build > lane > fights > death > audit)', () => {
    expect(primaryGlanceRef([
      { refs: ['death:tidehunter:5'], clock: '19:29', fact: 'Died.' },
      { refs: ['build:tidehunter:ursa'], fact: 'Items.' },
    ])).toBe('build:tidehunter:ursa');

    expect(primaryGlanceRef([
      { refs: ['audit:tidehunter:ravage'], fact: '11 casts.' },
      { refs: ['fights:tidehunter:5'], clock: '22:24', fact: 'Fight.' },
    ])).toBe('fights:tidehunter:5');

    expect(primaryGlanceRef([
      { refs: ['death:tidehunter:1'], clock: '4:21', fact: 'Death.' },
      { refs: ['lane:tidehunter'], fact: 'Lane.' },
    ])).toBe('lane:tidehunter');

    expect(primaryGlanceRef([])).toBeNull();
    expect(primaryGlanceRef([{ refs: ['timeline:100-120'], fact: 'Timeline.' }])).toBeNull();
  });
});

describe('EvidenceGlance', () => {
  it('renders damage split, top killer, ordered big items, enemy gap closer, and pro counter item for build records', () => {
    const data: EvidenceRecord = {
      status: 'ok',
      ref: 'build:tidehunter:ursa',
      kind: 'build',
      names: { ursa: '熊战士', tidehunter: '潮汐猎人' },
      record: {
        damage_in_my_deaths: {
          share_from_enemy_attacks: 0.68,
          share_from_enemy_abilities_and_items: 0.32,
          by_enemy: [{ enemy: 'ursa', kills_of_me: 8, share_from_their_attacks: 0.65, share_from_their_abilities_and_items: 0.03 }],
        },
        my_big_items_in_order: [
          { item: 'mage_slayer', name: '法师克星', first_held: '16:06' },
          { item: 'blink', name: '闪烁匕首', first_held: '29:31' },
        ],
        gap_closers: {
          mine: { item: 'blink', name: '闪烁匕首', first_held: '29:31' },
          enemies: [{ enemy: 'ursa', item: 'blink', name: '闪烁匕首', first_held: '17:21', before_my_first_gap_closer: true }],
        },
        answers_to_top_killers: [{
          killer: 'ursa',
          pro_items_against_this_killer: [{
            item: 'cyclone',
            name: 'Eul的神圣法杖',
            share_of_pro_games_against_this_hero: 0.367,
            share_usually: 0.083,
            player_first_held: null,
            dispellable_enemy_buffs: [{ name: '超强力量' }],
          }],
        }],
      },
    };
    const { container } = render(<EvidenceGlance data={data} lang="zh" />);
    const text = container.textContent ?? '';
    expect(text).toContain('普攻 68%');
    expect(text).toContain('技能 32%');
    expect(text).toContain('熊战士');
    expect(text).toContain('8 杀');
    expect(text).toContain('16:06');
    expect(text).toContain('法师克星');
    expect(text).toContain('29:31');
    expect(text).toContain('17:21');
    expect(text).toContain('Eul的神圣法杖 37%');
    expect(text).toContain('驱散 超强力量');
  });

  it('omits unknown/null fields rather than fabricating 0 (unknown != false)', () => {
    const emptyBuild: EvidenceRecord = {
      status: 'ok',
      ref: 'build:axe',
      kind: 'build',
      names: {},
      record: { damage_in_my_deaths: null, my_big_items_in_order: [], gap_closers: { mine: null, enemies: [] }, answers_to_top_killers: null },
    };
    const { container } = render(<EvidenceGlance data={emptyBuild} lang="en" />);
    expect(container.querySelector('.pz-glance')).toBeNull();
  });

  it('renders death, fights, lane, and audit glance strips cleanly', () => {
    const deathRec: EvidenceRecord = {
      status: 'ok',
      ref: 'death:tidehunter:5',
      kind: 'death',
      names: { ursa: 'Ursa', skywrath_mage: 'Skywrath Mage', blink: 'Blink Dagger' },
      record: {
        clock: '19:29',
        killer: 'skywrath_mage',
        initiation_gap_closers: [{ by: 'ursa', via: 'blink', dt: -8.3 }],
        disable_seconds_in_window: 3.2,
        ready_not_cast: [],
        damage_taken: [{ from: 'ursa', by: 'attack', value: 858 }],
      },
    };
    const { container, rerender } = render(<EvidenceGlance data={deathRec} lang="en" />);
    expect(container.textContent).toContain('19:29');
    expect(container.textContent).toContain('Skywrath Mage');
    expect(container.textContent).toContain('3.2s');

    const fightRec: EvidenceRecord = {
      status: 'ok',
      ref: 'fights:tidehunter:5',
      kind: 'fights',
      names: { spectre: '幽鬼' },
      record: {
        clock: '22:24',
        my_team_gold_lead: -7895,
        my_team: { deaths: 4, not_in_it: [{ hero: 'spectre', respawn_in: 23 }] },
        enemy: { deaths: 1 },
      },
    };
    rerender(<EvidenceGlance data={fightRec} lang="zh" />);
    expect(container.textContent).toContain('我方 4 : 敌方 1');
    expect(container.textContent).toContain('−7,895');
    expect(container.textContent).toContain('幽鬼');

    const laneRec: EvidenceRecord = {
      status: 'ok',
      ref: 'lane:tidehunter',
      kind: 'lane',
      names: {},
      record: {
        lane: 'top',
        lane_result: 'lost',
        lane_gold_at_10_00: { my_team: 4000, enemy: 4724 },
        my_deaths_before_10_00: [{ clock: '4:21' }, { clock: '6:07' }],
        how_the_lane_went: { gold_gap_by_source: { my_team_minus_enemy: { lane_creeps: 148, hero_kills_and_assists: -621 } } },
      },
    };
    rerender(<EvidenceGlance data={laneRec} lang="zh" />);
    expect(container.textContent).toContain('上路');
    expect(container.textContent).toContain('+148');
    expect(container.textContent).toContain('−621');

    const auditRec: EvidenceRecord = {
      status: 'ok',
      ref: 'audit:tidehunter:ravage',
      kind: 'audit',
      names: { ravage: '毁灭' },
      record: { ability: 'ravage', casts_total: 11, deaths_with_it_ready_and_not_cast_total: 2 },
    };
    rerender(<EvidenceGlance data={auditRec} lang="zh" />);
    expect(container.textContent).toContain('毁灭');
    expect(container.textContent).toContain('11');
    expect(container.textContent).toContain('阵亡前冷却已好，未记录施放');
    expect(container.textContent).not.toContain('就绪未交阵亡');
    expect(container.querySelector('.pz-glance-seg.is-warn')).toBeNull();
    expect(container.textContent).toContain('2');

    const proItemsRec: EvidenceRecord = {
      status: 'ok',
      ref: 'pro_items:beastmaster',
      kind: 'pro_items',
      names: {},
      record: {
        mid_game_items: {
          pro_games: 17,
          items: [
            { item: 'blink', name: '闪烁匕首', share_of_pro_games: 0.47, player_first_held: null },
            { item: 'black_king_bar', name: '黑皇杖', share_of_pro_games: 0.53, player_first_held: null },
          ],
        },
      },
    };
    rerender(<EvidenceGlance data={proItemsRec} lang="zh" />);
    expect(container.textContent).toContain('闪烁匕首');
    expect(container.textContent).toContain('47%');
    expect(container.textContent).toContain('未出');
    expect(container.textContent).toContain('黑皇杖');
    expect(container.textContent).toContain('53%');
  });

  it('preserves degraded OpenDota pro_items timings without turning unknown inventory samples into "not built"', () => {
    const degradedRec: EvidenceRecord = {
      status: 'ok',
      ref: 'pro_items:tidehunter',
      kind: 'pro_items',
      names: {},
      record: {
        read_from: 'opendota_parsed_only',
        gaps: [{ topic: 'player_first_held', reason: 'no_1hz_inventory_samples_in_opendota_json_null_does_not_mean_never_held' }],
        mid_game_items: {
          pro_games: 20,
          items: [
            { item: 'blink', name: 'Blink Dagger', share_of_pro_games: 0.85, player_first_held: null, player_first_purchased: '17:20' },
            { item: 'pipe', name: 'Pipe of Insight', share_of_pro_games: 0.4, player_first_held: null, player_first_purchased: null },
          ],
        },
      },
    };
    const { container } = render(<EvidenceGlance data={degradedRec} lang="en" />);
    expect(container.textContent).toContain('Blink Dagger');
    expect(container.textContent).toContain('17:20');
    expect(container.textContent).toContain('Pipe of Insight');
    expect(container.textContent).not.toContain('not built');
    expect(container.querySelectorAll('.pz-glance-chip').length).toBe(0);
    expect(container.querySelectorAll('.pz-glance-seg.is-warn').length).toBe(0);
    expect(container.querySelectorAll('.pz-glance-seg.is-good').length).toBe(1);
  });
});

describe('an upgrade used up on pickup is shown by its purchase (#707)', () => {
  const buildWith = (row: Record<string, unknown>): EvidenceRecord => ({
    status: 'ok',
    ref: 'build:razor:silencer',
    kind: 'build',
    names: { silencer: 'Silencer', razor: 'Razor' },
    record: {
      ref: 'build:razor',
      hero: 'razor',
      damage_in_my_deaths: { share_from_enemy_attacks: 0.3, share_from_enemy_abilities_and_items: 0.7, by_enemy: [] },
      my_big_items_in_order: [],
      my_team_courier_deaths: [],
      answers_to_top_killers: [{
        killer: 'silencer',
        pro_items_against_this_killer: [{ item: 'aghanims_shard', name: "Aghanim's Shard", share_of_pro_games_against_this_hero: 0.44, share_usually: 0.27, ...row }],
      }],
      most_built_in_this_bracket: null,
      most_built_by_pros_on_this_hero: null,
      gap_closers: { mine: null, enemies: [] },
    },
  });

  it('a Shard the player bought is not "not built" / "never held"', () => {
    const bought = buildWith({ consumed_on_pickup: true, player_first_purchased: '30:24' });
    const glance = render(<EvidenceGlance data={bought} lang="en" />);
    expect(glance.container.textContent).toContain('Purchased 30:24');
    expect(glance.container.textContent).not.toContain('not built');
    cleanup();
    const card = render(<EvidenceRecordView data={bought} lang="en" />);
    expect(card.container.textContent).toContain('Purchased 30:24');
    expect(card.container.textContent).not.toContain('never held');
    expect(card.container.querySelectorAll('.ag-chip.is-good').length).toBe(1);
  });

  it('with no purchase row it is "never" only when the record can say so', () => {
    // A purchase log with no Shard in it, and a match record that says they ended without one.
    expect(playerGotLabel({ consumed_on_pickup: true, player_first_purchased: null, player_has_it_at_end: false }, 'Purchased', 'never held')).toBe('never held');
    // A purchase log with no Shard in it and no match record: whether they have one is not known (a Tormentor's).
    expect(playerGotLabel({ consumed_on_pickup: true, player_first_purchased: null }, 'Purchased', 'never held')).toBeNull();
    // No purchase log at all: not known.
    expect(playerGotLabel({ consumed_on_pickup: true, player_first_purchased: null, purchase_not_known: 'no_purchases_in_trace' }, 'Purchased', 'never held')).toBeNull();
    // The match record says they have one (a Tormentor's): not "never".
    expect(playerGotLabel({ consumed_on_pickup: true, player_first_purchased: null, player_has_it_at_end: true }, 'Purchased', 'never held')).toBeNull();
    // The trace names the player as the recipient of a Tormentor's Shard: its time.
    expect(playerGotLabel({ consumed_on_pickup: true, player_first_purchased: null, player_granted_by_tormentor: '20:50' }, 'Purchased', 'never held')).toBe('20:50');
    // An item that sits in a slot reads as before.
    expect(playerGotLabel({ player_first_held: '17:20' }, 'Purchased', 'never held')).toBe('17:20');
    expect(playerGotLabel({ player_first_held: null }, 'Purchased', 'never held')).toBe('never held');
  });

  it('the Shard\'s own record opens on its purchase instead of crashing on a slot time it does not have', () => {
    const rec: EvidenceRecord = {
      status: 'ok', ref: 'item:razor:aghanims_shard', kind: 'item', names: { aghanims_shard: "Aghanim's Shard" },
      record: { ref: 'item:razor:aghanims_shard', item: 'aghanims_shard', first_purchased: { t: 1824.1, clock: '30:24' } },
    };
    const { container } = render(<EvidenceRecordView data={rec} lang="en" />);
    expect(container.textContent).toContain('30:24');
    expect(container.textContent).toContain('Purchased');
    expect(container.textContent).not.toContain('First held');
    cleanup();
    const granted: EvidenceRecord = { ...rec, record: { ref: 'item:razor:aghanims_shard', item: 'aghanims_shard', granted_by_tormentor: { t: 1250, clock: '20:50' } } };
    const again = render(<EvidenceRecordView data={granted} lang="en" />);
    expect(again.container.textContent).toContain('20:50');
    expect(again.container.textContent).toContain('Tormentor');
  });
});

describe('EvidenceRecordView scroll containment', () => {
  it('keeps observed controls in the activity cell without changing missing or zero values', () => {
    const statuses = ['silenced', 'feared', 'command_restricted', 'rooted'].map(kind => ({kind, from: 1, until: 2}));
    const state: EvidenceRecord = {
      status: 'ok', ref: 'state:beastmaster:1825', kind: 'state',
      names: {necrolyte:'Necrophos', sven:'Sven', axe:'Axe'},
      record: {clock:'30:25', my_team:{heroes:[
        {hero:'sven', hp_pct:0, observed_controls:statuses.slice(0,1)},
        {hero:'axe', hp_pct:null},
      ]}, enemy:{heroes:[{hero:'necrolyte', level:18, hp_pct:78, observed_controls:statuses}]}},
    };
    const {container, rerender} = render(<EvidenceRecordView data={state} lang="en" />);
    const table = container.querySelector<HTMLTableElement>('.ag-lane-scroll[tabindex="0"] > table')!;
    const [sven, axe, necro] = Array.from(table.tBodies[0].rows);
    expect(sven.cells[1].querySelectorAll('.ag-chip')).toHaveLength(1);
    expect(sven.cells[3].textContent).toBe('0%');
    expect(axe.cells[1].querySelectorAll('.ag-chip')).toHaveLength(0);
    expect(axe.cells[3].textContent).toBe('–');
    expect(Array.from(necro.cells[1].querySelectorAll('.ag-chip'), c => c.textContent))
      .toEqual(['silenced','feared','command restricted','rooted']);
    expect(Array.from(necro.cells).slice(2,5).map(c => c.textContent)).toEqual(['18','78%','–']);
    expect(table.rows[0].cells).toHaveLength(7);
    const record = {...state.record, enemy:{heroes:[{hero:'necrolyte', exposed_to_enemy:false}]}};
    rerender(<EvidenceRecordView data={{...state,record}} lang="en" />);
    expect(table.rows[0].cells).toHaveLength(8);
    expect(table.rows[3].cells[7].textContent).toBe('Not exposed');
    expect(table.rows[1].cells[7].textContent).toBe('–');
    expect(container.querySelector('.ag-state-record')).toBeTruthy();
    // Economy / networth tables keep their own layout without state-table classes.
    const farm: EvidenceRecord = {
      status: 'ok', ref: 'farm:beastmaster:1825', kind: 'farm',
      names: { beastmaster: 'Beastmaster', necrolyte: 'Necrophos' },
      record: { clock: '30:25', money: 'replay_net_worth', gained: { beastmaster: 14200, necrolyte: 13800 } },
    };
    rerender(<EvidenceRecordView data={farm} lang="en" />);
    expect(container.querySelector('.ag-state-record')).toBeNull();
    expect(container.querySelector('.ag-state-activity')).toBeNull();
    expect(container.querySelector('.ag-lane-scroll[tabindex="0"] > table.ag-lane')).toBeTruthy();
  });

  it('wraps wide death snapshot and track tables inside .ag-lane-scroll so narrow cards never overflow', () => {
    const deathData: EvidenceRecord = {
      status: 'ok',
      ref: 'death:tidehunter:5',
      kind: 'death',
      names: { ursa: 'Ursa' },
      record: {
        clock: '19:29',
        killer: 'ursa',
        snapshots: [{ dt: -12, me: { hp: 2031, max_hp: 2031 }, enemies: [{ hero: 'ursa', dist: 1671, hp_pct: 91, mana: 433, level: 14 }] }],
        ready_not_cast: [],
        controls_on_me: [],
        damage_taken: [],
      },
    };
    const { container, rerender } = render(<EvidenceRecordView data={deathData} lang="en" />);
    expect(container.querySelector('.ag-lane-scroll > table.ag-snap')).toBeTruthy();

    const trackData: EvidenceRecord = {
      status: 'ok',
      ref: 'track:tidehunter:10-12',
      kind: 'track',
      names: { tidehunter: 'Tidehunter' },
      record: { hero: 'tidehunter', from: '0:10', to: '0:12', seconds: [{ clock: '0:10', alive: true, hp_pct: 100, mana: 300 }] },
    };
    rerender(<EvidenceRecordView data={trackData} lang="en" />);
    expect(container.querySelector('.ag-lane-scroll > table.ag-lane')).toBeTruthy();
  });
});
