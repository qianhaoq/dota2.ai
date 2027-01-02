import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  createTraceBuilder,
  deathContext,
  itemTimeline,
  linkHeroNames,
} from '../../packages/review-engine/src/trace/index.js';
import { traceIsOutdated, TRACE_BUILD_VERSION } from '../../lib/agent/traceBuild.js';
import { hasReplayXpSources, xpBySource } from '../../lib/agent/goldSources.js';
import { laneReport } from '../../lib/agent/knowledgeTools.js';
import { laneProcess } from '../../lib/agent/laneProcess.js';
import { farmReport } from '../../lib/agent/farmReport.js';
import { saveReport } from '../../lib/agent/saveReport.js';
import { wardReport } from '../../lib/agent/wardReport.js';
import { macroReport } from '../../lib/agent/macroReport.js';
import { deathRow } from '../../lib/agent/deathOverview.js';
import { combatLog } from '../../lib/agent/replayQuery.js';
import { resolveRef } from '../../lib/agent/evidence.js';

const legacyTrace = linkHeroNames(
  JSON.parse(
    gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString(),
  ),
);

const makeState = (t: number, hero: string, team: number, slot: number, extra: Record<string, unknown> = {}) => ({
  entity_kind: 'real_hero',
  t,
  hero,
  team,
  player_index: slot,
  x: team === 2 ? -5500 : 5500,
  y: team === 2 ? -5500 : 5500,
  hp: 1000,
  max_hp: 1000,
  mana: 500,
  level: 10,
  life_state: 0,
  abilities: [],
  items: [],
  controls: {},
  ...extra,
});

function buildFullV5Trace() {
  const b = createTraceBuilder();
  const rad = ['axe', 'dazzle', 'lina', 'sven', 'lion'];
  const dire = ['zuus', 'pudge', 'ursa', 'earthshaker', 'crystal_maiden'];

  // Sample every second across the laning stage (55..625s) + death/macro windows so laneOf (>= 90% coverage) & intervals are populated cleanly.
  const secs = new Set<number>();
  for (let s = 0; s <= 1920; s += 15) secs.add(s);
  for (let s = 55; s <= 625; s += 1) secs.add(s); // laning + stash/backpack delivery + unit_states + ward placement + heals
  for (let s = 1190; s <= 1220; s += 1) secs.add(s); // death window with charges, defensive & break modifiers
  for (let s = 1830; s <= 1870; s += 1) secs.add(s); // late death with buyback_cd

  const laneCoords: Record<string, [number, number]> = {
    axe: [-5800, 4200],
    dazzle: [-5600, 4000],
    lina: [-200, -200],
    sven: [4200, -5600],
    lion: [4000, -5800],
    zuus: [200, 200],
    pudge: [-5200, 4600],
    ursa: [-5000, 4800],
    earthshaker: [4600, -5200],
    crystal_maiden: [4800, -5000],
  };

  for (const t of [...secs].sort((a, b2) => a - b2)) {
    rad.forEach((hero, i) => {
      const [lx, ly] = laneCoords[hero];
      const isAxe = hero === 'axe';
      const isDazzle = hero === 'dazzle';
      const items: Array<Record<string, unknown>> = [];

      if (isAxe) {
        // Magic Wand charges transition: 10 charges at 1190..1205, 14 charges at 1206..1220.
        if (t >= 60 && t <= 1920) {
          items.push({ name: 'item_magic_wand', slot: 0, cooldown: 0, charges: t >= 1206 ? 14 : 10 });
        }
        // Blink Dagger: purchased at 90s -> in stash (slot 10) at 91..99s -> in backpack (slot 6) at 100..109s -> held (slot 1) from 110s+.
        if (t >= 91 && t <= 99) items.push({ name: 'item_blink', slot: 10, cooldown: 0 });
        else if (t >= 100 && t <= 109) items.push({ name: 'item_blink', slot: 6, cooldown: 0 });
        else if (t >= 110) items.push({ name: 'item_blink', slot: 1, cooldown: 0 });
      }
      if (isDazzle && t >= 590 && t <= 630) {
        items.push({ name: 'item_ward_observer', slot: 2, cooldown: 0 });
      }

      // Unit state bitmask on Axe:
      // 70..75: disarmed (bit 1 = 2) + attack_immune (bit 2 = 4) -> 6
      // 80..83: invisible (bit 7 = 128) as string bigint -> "128"
      // 84: omitted unit_state to test unobserved_end, 85: cleared -> 0
      // 88..90: invulnerable (bit 8 = 256)
      let unitState: number | string | undefined = 0;
      if (isAxe) {
        if (t >= 70 && t <= 75) unitState = (1 << 1) | (1 << 2);
        else if (t >= 80 && t <= 83) unitState = '128';
        else if (t === 84) unitState = undefined;
        else if (t >= 88 && t <= 90) unitState = 1 << 8;
      }

      const dead = isAxe && ((t >= 1210 && t <= 1218) || (t >= 1850 && t <= 1860));
      b.addState(makeState(t, hero, 2, i, {
        x: t < 600 ? lx : 0,
        y: t < 600 ? ly : 0,
        hp: dead ? 0 : 1100,
        max_hp: 1500,
        life_state: dead ? 2 : 0,
        xp: Math.round((t / 60) * 520),
        reliable_gold: isAxe ? 800 : 400,
        unreliable_gold: isAxe ? 600 : 300,
        buyback_cd: isAxe && t >= 1845 && t <= 1865 ? 240 : 0,
        facet: isAxe ? 2 : isDazzle ? 'nothl_boon' : 1,
        items,
        ...(unitState !== undefined ? { unit_state: unitState } : {}),
      }));
    });

    dire.forEach((hero, i) => {
      const [lx, ly] = laneCoords[hero];
      b.addState(makeState(t, hero, 3, 5 + i, {
        x: t < 600 ? lx : 250,
        y: t < 600 ? ly : 250,
        xp: Math.round((t / 60) * 480),
        reliable_gold: 400,
        unreliable_gold: 300,
        buyback_cd: 0,
        facet: 1,
        unit_state: 0,
      }));
    });
  }

  let row = 1;
  // 1. DOTA_COMBATLOG_XP: creep (2), hero (1), roshan (3), wisdom shrine (4), outpost (5)
  b.addEvent({ type: 'DOTA_COMBATLOG_XP', t: 120, target: 'npc_dota_hero_axe', xp_reason: 2, value: 450 }, row += 1);
  b.addEvent({ type: 'DOTA_COMBATLOG_XP', t: 240, target: 'npc_dota_hero_axe', xp_reason: 1, value: 320 }, row += 1);
  b.addEvent({ type: 'DOTA_COMBATLOG_XP', t: 420, target: 'npc_dota_hero_axe', xp_reason: 4, value: 280 }, row += 1);
  b.addEvent({ type: 'DOTA_COMBATLOG_XP', t: 430, target: 'npc_dota_hero_pudge', xp_reason: 2, value: 390 }, row += 1);
  b.addEvent({ type: 'DOTA_COMBATLOG_XP', t: 900, target: 'npc_dota_hero_axe', xp_reason: 3, value: 600 }, row += 1);
  b.addEvent({ type: 'DOTA_COMBATLOG_XP', t: 1000, target: 'npc_dota_hero_axe', reason: 5, value: 150 }, row += 1);

  // 2. DOTA_COMBATLOG_HEAL: real-hero heals >= 50 HP kept; < 50 HP & illusion heals filtered out.
  b.addEvent({
    type: 'DOTA_COMBATLOG_HEAL', t: 605.2,
    attacker: 'npc_dota_hero_dazzle', attacker_hero: true, attacker_illusion: false,
    target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false,
    inflictor: 'dazzle_shadow_wave', value: 260,
  }, row += 1);
  b.addEvent({
    type: 'DOTA_COMBATLOG_HEAL', t: 608.4,
    attacker: 'npc_dota_hero_dazzle', attacker_hero: true, attacker_illusion: false,
    target: 'npc_dota_hero_sven', target_hero: true, target_illusion: false,
    inflictor: 'item_mekansm', value: 275,
  }, row += 1);
  // Small heal below 50 HP threshold -> excluded from trace.heals
  b.addEvent({
    type: 'DOTA_COMBATLOG_HEAL', t: 612.0,
    attacker: 'npc_dota_hero_dazzle', attacker_hero: true, attacker_illusion: false,
    target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false,
    inflictor: 'item_holy_locket', value: 22,
  }, row += 1);
  // Illusion target -> excluded
  b.addEvent({
    type: 'DOTA_COMBATLOG_HEAL', t: 614.0,
    attacker: 'npc_dota_hero_dazzle', attacker_hero: true, attacker_illusion: false,
    target: 'npc_dota_hero_axe', target_hero: true, target_illusion: true,
    inflictor: 'dazzle_shadow_wave', value: 300,
  }, row += 1);

  // 3. Purchase Blink Dagger at 90s (delivery delay + stash & backpack visibility)
  b.addEvent({ type: 'DOTA_COMBATLOG_PURCHASE', t: 90, target: 'npc_dota_hero_axe', value_name: 'item_blink' }, row += 1);

  // 4. Death at 1210s with defensive modifier (Glimmer), break modifier (Silver Edge), and real stun
  b.addEvent({
    type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 1204.5,
    target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false,
    attacker: 'npc_dota_hero_dazzle', inflictor: 'modifier_item_glimmer_cape_fade',
    stun_duration: 0, silence: false, root: false,
  }, row += 1);
  b.addEvent({
    type: 'DOTA_COMBATLOG_MODIFIER_REMOVE', t: 1208.0,
    target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false,
    attacker: 'npc_dota_hero_dazzle', inflictor: 'modifier_item_glimmer_cape_fade',
  }, row += 1);
  b.addEvent({
    type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 1205.5,
    target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false,
    attacker: 'npc_dota_hero_ursa', inflictor: 'modifier_silver_edge_debuff',
    stun_duration: 0, silence: false, root: false,
  }, row += 1);
  b.addEvent({
    type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 1207.0,
    target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false,
    attacker: 'npc_dota_hero_earthshaker', inflictor: 'modifier_stunned',
    stun_duration: 1.5, silence: false, root: false,
  }, row += 1);
  b.addEvent({
    type: 'DOTA_COMBATLOG_DAMAGE', t: 1206,
    attacker: 'npc_dota_hero_ursa', attacker_hero: true, attacker_illusion: false,
    target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false,
    inflictor: null, value: 900,
  }, row += 1);
  b.addEvent({
    type: 'DOTA_COMBATLOG_DEATH', t: 1210,
    target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false,
    attacker: 'npc_dota_hero_ursa', attacker_hero: true, attacker_illusion: false,
  }, row += 1);

  // Late death at 1850s where buyback_cd sample = 240 > 0 (even with zero buybacks in trace.buybacks!)
  b.addEvent({
    type: 'DOTA_COMBATLOG_DEATH', t: 1850,
    target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false,
    attacker: 'npc_dota_hero_zuus', attacker_hero: true, attacker_illusion: false,
  }, row += 1);

  // 5. Glyphs & Scans
  b.addEvent({ type: 'DOTA_GLYPH', t: 720, team: 2 }, row += 1);
  b.addEvent({ type: 'DOTA_GLYPH', t: 950, attacker_team: 3 }, row += 1);
  b.addEvent({ type: 'DOTA_SCAN', t: 1100, team: 2, x: 3200, y: 2600 }, row += 1);
  b.addEvent({ type: 'DOTA_RADAR_ALERT', t: 1350, team: 3 }, row += 1);

  // 6. Ward item uses + native ward creation/deletion with HP (1 dewarded hp=0, 1 expired hp=100)
  b.addEvent({
    type: 'DOTA_COMBATLOG_ITEM', t: 600.0,
    attacker: 'npc_dota_hero_dazzle', attacker_hero: true, attacker_illusion: false,
    inflictor: 'item_ward_observer',
  }, row += 1);
  b.addEvent({
    type: 'DOTA_COMBATLOG_ITEM', t: 620.0,
    attacker: 'npc_dota_hero_dazzle', attacker_hero: true, attacker_illusion: false,
    inflictor: 'item_ward_observer',
  }, row += 1);
  b.addWard({ entity_id: 'w1', event: 'created', t: 600.1, team: 2, kind: 'observer', x: -1200, y: 800 });
  b.addWard({ entity_id: 'w1', event: 'deleted', t: 670.1, hp: 0 }); // dewarded!
  b.addWard({ entity_id: 'w2', event: 'created', t: 620.1, team: 2, kind: 'observer', x: 1400, y: -900 });
  b.addWard({ entity_id: 'w2', event: 'deleted', t: 980.1, hp: 100 }); // expired naturally!

  // 7. Metadata: net worth (in 10g units -> 60 = 600g) + camps_stacked (both hero_key and slot fallback)
  b.addMetadata({
    players: [
      ...rad.map((hk, i) => ({
        ...(hk === 'dazzle' ? { game_player_id: i, dota_team: 2 } : { hero_key: `npc_dota_hero_${hk}` }),
        camps_stacked: hk === 'dazzle' ? 7 : hk === 'axe' ? 2 : 0,
        graph_net_worth: Array.from({ length: 33 }, (_, m) => 60 + m * 42),
      })),
      ...dire.map((hk) => ({
        hero_key: `npc_dota_hero_${hk}`,
        camps_stacked: 1,
        graph_net_worth: Array.from({ length: 33 }, (_, m) => 60 + m * 40),
      })),
    ],
  });

  return linkHeroNames(b.finish({ match_id: 9900005001 }));
}

describe('Phase 3.2: build.js Trace v5 full consumer & pre-v5 blanking', () => {
  it('keeps v5 extractor fields and upgrades pre-frame traces to build 6', () => {
    expect(TRACE_BUILD_VERSION).toBe(6);
    const v5 = buildFullV5Trace();
    expect(traceIsOutdated({ ...v5, build: 4 })).toBe(true);
    expect(traceIsOutdated({ ...v5, build: 5 })).toBe(true);
    expect(traceIsOutdated({ ...v5, build: 6 })).toBe(false);
  });

  it('parses and surfaces xp_sources, heals, defensive/break modifiers, unit_states, item_charges, backpack/stash, camps_stacked, buyback_cd, facet, glyphs, scans & ward dewarded flag', () => {
    const trace: any = buildFullV5Trace();

    // Facets & camps_stacked (including slot fallback for Dazzle)
    const axeIdx = trace.heroes.findIndex((h: any) => h.key === 'axe');
    const dazzleIdx = trace.heroes.findIndex((h: any) => h.key === 'dazzle');
    expect(trace.heroes[axeIdx].facet).toBe(2);
    expect(trace.heroes[dazzleIdx].facet).toBe('nothl_boon');
    expect(trace.camps_stacked[axeIdx]).toBe(2);
    expect(trace.camps_stacked[dazzleIdx]).toBe(7);

    // XP sources: build -> goldSources -> laneReport, laneProcess, farmReport
    expect(hasReplayXpSources(trace)).toBe(true);
    const axeNpc = trace.names.indexOf(trace.heroes[axeIdx].npc);
    expect(xpBySource(trace, [axeNpc], -Infinity, 10)).toEqual({
      hero: 320,
      creep: 450,
      roshan: 0,
      wisdom_shrine_or_tome: 280,
      outpost: 0,
      other: 0,
      earned: 1050,
    });
    const lr: any = laneReport(trace, { hero: 'axe' }, {});
    expect(lr.camps_stacked).toBe(2);
    expect(lr.xp_by_source_before_10_00.wisdom_shrine_or_tome).toBe(280);
    const lp: any = laneProcess(trace, axeIdx);
    expect(lp.xp_by_source_before_10_00.me.earned).toBe(1050);
    expect(lp.xp_by_source_before_10_00.enemy.creep).toBe(390);
    const fr: any = farmReport(trace, { hero: 'axe' }, {});
    expect(fr.xp_by_source_over_the_game.me.roshan).toBe(600);
    expect(fr.xp_by_source_over_the_game.me.outpost).toBe(150);

    // Heals: >= 50 HP real-hero heals only -> saveReport
    expect(trace.heals).toHaveLength(2);
    const sr: any = saveReport(trace, { hero: 'dazzle' });
    expect(sr.heals_to_allies).toMatchObject({
      total_hp: 535,
      events_count: 2,
      by_ally: { axe: 260, sven: 275 },
      by_source: { dazzle_shadow_wave: 260, mekansm: 275 },
    });
    expect(sr.gaps.some((g: any) => g.topic === 'heals_to_allies')).toBe(false);

    // Unit states bitmask (integer + string bigint + unobserved_end)
    expect(trace.unit_states[axeIdx].disarmed).toEqual([[70, 76]]);
    expect(trace.unit_states[axeIdx].attack_immune).toEqual([[70, 76]]);
    expect(trace.unit_states[axeIdx].invisible).toEqual([[80, 85, 'unobserved_end']]);
    expect(trace.unit_states[axeIdx].invulnerable).toEqual([[88, 91]]);

    // Item charges + defensive & break modifiers -> deathContext, deathOverview, replayQuery
    expect(trace.item_charges[axeIdx].item_magic_wand).toEqual([[60, 10], [1206, 14]]);
    const dc: any = deathContext(trace, { hero: 'axe', index: 1 });
    const d1 = dc.deaths[0];
    expect(d1.defensive_modifiers_in_window).toEqual([
      { dt: -5.5, modifier: 'modifier_item_glimmer_cape_fade', from: 'dazzle' },
    ]);
    expect(d1.break_modifiers_in_window).toEqual([
      { dt: -4.5, modifier: 'modifier_silver_edge_debuff', from: 'ursa' },
    ]);
    // Defensive & break modifiers must NOT pollute controls_on_me!
    expect(d1.controls_on_me.map((c: any) => c.modifier)).toEqual(['modifier_stunned']);
    expect(d1.charge_items_at_death).toEqual([
      { item: 'magic_wand', charges_at_window_start: 10, charges_at_death: 14 },
    ]);
    const dr: any = deathRow(d1, 'axe');
    expect(dr.me.charge_items_at_death).toEqual(d1.charge_items_at_death);
    expect(dr.me.defensive_modifiers).toEqual(['modifier_item_glimmer_cape_fade']);
    expect(dr.me.break_modifiers).toEqual(['modifier_silver_edge_debuff']);
    const clog: any = combatLog(trace, { kinds: ['effect'], hero: 'axe', from: 1200, to: 1212 });
    expect(clog.rows.every((r: any) => r.kind === 'effect' && r.ref.startsWith('log:effect:'))).toBe(true);
    const kinds = new Set(clog.rows.map((r: any) => r.effect_kind));
    expect(kinds.has('defensive')).toBe(true);
    expect(kinds.has('break')).toBe(true);

    // Backpack & stash intervals -> itemTimeline clears stash_and_backpack_state gap
    expect(trace.stash_items[axeIdx].item_blink).toEqual([[91, 100]]);
    expect(trace.backpack_items[axeIdx].item_blink).toEqual([[100, 110]]);
    const tl: any = itemTimeline(trace, { hero: 'axe' }, { patchItems: { blink: { cost: 2250, components: null } } });
    const blink = tl.items.find((i: any) => i.item === 'blink');
    expect(blink).toMatchObject({
      delivery_delay_seconds: 20,
      seen_in_backpack_before_held: true,
      seen_in_stash_before_held: true,
    });
    expect(tl.gaps.some((g: any) => g.topic === 'stash_and_backpack_state')).toBe(false);

    // Buyback CD 1 Hz column + Glyphs + Scans -> macroReport + resolveRef
    expect(Array.isArray(trace.states[axeIdx].buyback_cd)).toBe(true);
    const mr: any = macroReport(trace, { hero: 'axe' });
    expect(mr.my_late_deaths_after_30_00[0].on_buyback_cooldown).toBe(true);
    expect(mr.my_team_glyphs_total).toBe(1);
    expect(mr.enemy_glyphs_total).toBe(1);
    expect(mr.glyphs.map((g: any) => [g.ref, g.side])).toEqual([
      ['macro:axe:glyph:1', 'my_team'],
      ['macro:axe:glyph:2', 'enemy'],
    ]);
    expect(mr.my_team_scans_total).toBe(1);
    expect(mr.enemy_scans_total).toBe(1);
    expect(mr.scans[0]).toMatchObject({ ref: 'macro:axe:scan:1', side: 'my_team' });
    expect(mr.scans[0].region).toBeTruthy();
    expect(mr.scans[1]).toMatchObject({ ref: 'macro:axe:scan:2', side: 'enemy', region: null });
    const scanEv: any = resolveRef(trace, 'macro:axe:scan:1', { hero: 'axe', lang: 'zh' });
    expect(scanEv?.record?.ref).toBe('macro:axe:scan:1');
    expect(scanEv?.names?.[scanEv.record.region]).toBeTruthy();
    const glyphEv: any = resolveRef(trace, 'macro:axe:glyph:1', { hero: 'axe', lang: 'en' });
    expect(glyphEv?.record).toMatchObject({ ref: 'macro:axe:glyph:1', side: 'my_team' });

    // Ward deletion HP -> dewarded_count vs expired_count
    const wr: any = wardReport(trace, { hero: 'dazzle' });
    expect(wr.dewarded_count).toBe(1);
    expect(wr.expired_count).toBe(1);
    expect(wr.placements.map((p: any) => p.dewarded)).toEqual([true, false]);
    expect(wr.gaps.some((g: any) => g.topic === 'ward_dewarded')).toBe(false);
  });

  it('honors unknown-is-not-false when v5 sources are blanked or absent on pre-v5 traces', () => {
    // 1. Builder run without any v5 optional inputs omits every v5 key cleanly.
    const b = createTraceBuilder();
    b.addState(makeState(0, 'axe', 2, 0));
    b.addState(makeState(60, 'axe', 2, 0));
    b.addState(makeState(0, 'ursa', 3, 5));
    b.addState(makeState(60, 'ursa', 3, 5));
    b.addWard({ entity_id: 'w_old', event: 'created', t: 10, team: 2, kind: 'observer', x: 0, y: 0 });
    b.addWard({ entity_id: 'w_old', event: 'deleted', t: 50 }); // no hp field!
    const v4Like: any = linkHeroNames(b.finish({ match_id: 9900004001 }));

    expect(v4Like).not.toHaveProperty('xp_sources');
    expect(v4Like).not.toHaveProperty('heals');
    expect(v4Like).not.toHaveProperty('healing_totals');
    expect(v4Like).not.toHaveProperty('healing_truncated');
    expect(v4Like).not.toHaveProperty('unit_states');
    expect(v4Like).not.toHaveProperty('item_charges');
    expect(v4Like).not.toHaveProperty('backpack_items');
    expect(v4Like).not.toHaveProperty('stash_items');
    expect(v4Like).not.toHaveProperty('camps_stacked');
    expect(v4Like).not.toHaveProperty('glyphs');
    expect(v4Like).not.toHaveProperty('scans');
    expect(v4Like.states[0]).not.toHaveProperty('buyback_cd');
    expect(v4Like.heroes[0]).not.toHaveProperty('facet');
    expect(v4Like.wards[0]).toHaveLength(6);

    // 2. Partial ward deletion HP keeps dewarded_count & expired_count null with an explicit gap.
    const partialWardTrace: any = structuredClone(buildFullV5Trace());
    partialWardTrace.wards[1][6] = null;
    const pwr: any = wardReport(partialWardTrace, { hero: 'dazzle' });
    expect(pwr.dewarded_count).toBeNull();
    expect(pwr.expired_count).toBeNull();
    expect(pwr.gaps).toEqual(expect.arrayContaining([
      expect.objectContaining({ topic: 'ward_dewarded', reason: 'ward_deletion_hp_missing_for_some_wards', count: 1 }),
    ]));

    // 3. Downstream consumers on legacy v1 trace return null + explicit gaps (never 0 / [] / false).
    expect(xpBySource(legacyTrace, [0], 0, 10)).toBeNull();
    const oldLane: any = laneReport(legacyTrace, { hero: 'beastmaster' }, {});
    expect(oldLane.camps_stacked).toBeNull();
    expect(oldLane.ancient_kills).toBeNull();
    expect(oldLane.lane_efficiency_pct).toBeNull();
    expect(oldLane.xp_by_source_before_10_00).toBeNull();
    expect(oldLane.gaps.map((g: any) => g.topic)).toEqual(
      expect.arrayContaining(['camps_stacked', 'ancient_kills', 'lane_efficiency_pct', 'xp_by_source_before_10_00']),
    );

    const oldSave: any = saveReport(legacyTrace, { hero: 'beastmaster' });
    expect(oldSave.heals_to_allies).toBeNull();
    expect(oldSave.gaps).toEqual(expect.arrayContaining([{ topic: 'heals_to_allies', reason: 'no_heal_rows_in_trace' }]));

    const oldMacro: any = macroReport(legacyTrace, { hero: 'beastmaster' });
    expect(oldMacro.pre_death_buyback_drains).toBeNull();
    expect(oldMacro.glyphs).toBeNull();
    expect(oldMacro.scans).toBeNull();
    expect(oldMacro.my_team_glyphs_total).toBeNull();
    expect(oldMacro.my_team_scans_total).toBeNull();
    expect(oldMacro.gaps.map((g: any) => g.topic)).toEqual(
      expect.arrayContaining(['pre_death_buyback_drains', 'glyphs', 'scans']),
    );

    const oldTl: any = itemTimeline(legacyTrace, { hero: 'beastmaster' });
    expect(oldTl.gaps.some((g: any) => g.topic === 'stash_and_backpack_state')).toBe(true);
  });

  it('preserves complete healing totals across 4,001 qualifying heal rows when trace.heals is capped at 4,000 (P1 #2)', () => {
    const b = createTraceBuilder();
    for (let t = 0; t <= 4100; t += 100) {
      b.addState(makeState(t, 'dazzle', 2, 0));
      b.addState(makeState(t, 'axe', 2, 1));
      b.addState(makeState(t, 'ursa', 3, 5));
    }
    let row = 1;
    // 4,001 qualifying 100 HP ally heals at distinct seconds -> exceeds MAX_HEAL_ROWS (4,000).
    for (let sec = 1; sec <= 4001; sec += 1) {
      b.addEvent({
        type: 'DOTA_COMBATLOG_HEAL', t: sec,
        attacker: 'npc_dota_hero_dazzle', attacker_hero: true, attacker_illusion: false,
        target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false,
        inflictor: 'dazzle_shadow_wave', value: 100,
      }, row += 1);
    }
    // Self-heal on Dazzle MUST NOT pollute allied heals_to_allies!
    b.addEvent({
      type: 'DOTA_COMBATLOG_HEAL', t: 4005,
      attacker: 'npc_dota_hero_dazzle', attacker_hero: true, attacker_illusion: false,
      target: 'npc_dota_hero_dazzle', target_hero: true, target_illusion: false,
      inflictor: 'dazzle_shadow_wave', value: 500,
    }, row += 1);

    const trace: any = linkHeroNames(b.finish({ match_id: 9900005012 }));
    expect(trace.heals).toHaveLength(4000);
    expect(trace.healing_truncated).toBe(true);
    expect(trace.healing_totals.dazzle).toMatchObject({
      total_hp: 400100,
      events_count: 4001,
      by_ally: { axe: 400100 },
      by_source: { dazzle_shadow_wave: 400100 },
    });

    // saveReport MUST use complete pre-truncation totals (400,100 HP across 4,001 events, NOT 400,000!).
    const sr: any = saveReport(trace, { hero: 'dazzle' });
    expect(sr.heals_to_allies).toMatchObject({
      total_hp: 400100,
      events_count: 4001,
      by_ally: { axe: 400100 },
      by_source: { dazzle_shadow_wave: 400100 },
    });
    expect(sr.gaps.some((g: any) => g.topic === 'heals_to_allies')).toBe(false);

    // Hero with zero ally heals in the same match still reads honest 0 from complete totals.
    const axeSr: any = saveReport(trace, { hero: 'axe' });
    expect(axeSr.heals_to_allies).toEqual({
      total_hp: 0,
      events_count: 0,
      by_ally: {},
      by_source: {},
      top_heals: [],
    });

    // If healing_truncated is true without healing_totals, saveReport MUST NOT emit understated sums -> null + gap.
    const truncNoTotals: any = { ...trace, healing_totals: undefined };
    const srTrunc: any = saveReport(truncNoTotals, { hero: 'dazzle' });
    expect(srTrunc.heals_to_allies).toBeNull();
    expect(srTrunc.gaps).toContainEqual({ topic: 'heals_to_allies', reason: 'heal_rows_truncated_without_totals' });
  });

  it('gates charges_at_death on usable inventory possession at the death timestamp (P1 #3)', () => {
    const b = createTraceBuilder();
    for (let t = 1185; t <= 1220; t += 1) {
      const dead = t >= 1210 && t <= 1218;
      const axeItems: Array<Record<string, unknown>> = [];
      // Magic Wand with 20 charges held until t=1204, sold/removed at t=1205 (5s before death at 1210).
      if (t < 1205) {
        axeItems.push({ name: 'item_magic_wand', slot: 0, cooldown: 0, charges: 20 });
      }
      // Urn of Shadows with 6 charges moved to backpack (slot 6) at t=1205 (5s before death at 1210).
      axeItems.push({ name: 'item_urn_of_shadows', slot: t < 1205 ? 1 : 6, cooldown: 0, charges: 6 });
      // Bottle with 2 charges held continuously through death.
      axeItems.push({ name: 'item_bottle', slot: 2, cooldown: 0, charges: 2 });

      b.addState(makeState(t, 'axe', 2, 0, {
        x: 0, y: 0, hp: dead ? 0 : 1000, max_hp: 1000, life_state: dead ? 2 : 0, items: axeItems,
      }));
      b.addState(makeState(t, 'ursa', 3, 5, { x: 200, y: 200 }));
    }
    b.addEvent({
      type: 'DOTA_COMBATLOG_DAMAGE', t: 1208,
      attacker: 'npc_dota_hero_ursa', attacker_hero: true, attacker_illusion: false,
      target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false,
      inflictor: null, value: 1000,
    }, 1);
    b.addEvent({
      type: 'DOTA_COMBATLOG_DEATH', t: 1210,
      target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false,
      attacker: 'npc_dota_hero_ursa', attacker_hero: true, attacker_illusion: false,
    }, 2);

    const trace: any = linkHeroNames(b.finish({ match_id: 9900005013 }));
    const dc: any = deathContext(trace, { hero: 'axe', index: 1 });
    const d1 = dc.deaths[0];
    expect(d1.charge_items_at_death).toEqual([
      { item: 'magic_wand', charges_at_window_start: 20, charges_at_death: null },
      { item: 'urn_of_shadows', charges_at_window_start: 6, charges_at_death: null },
      { item: 'bottle', charges_at_window_start: 2, charges_at_death: 2 },
    ]);
  });

  it('persists unknown charge markers when state rows stop reporting charges for a continuously held item', () => {
    const b = createTraceBuilder();
    for (let t = 1200; t <= 1245; t += 1) {
      const dead = t >= 1230 && t <= 1238;
      // Continuously held Magic Wand: charges observed (20) for t < 1220, then omitted for t >= 1220.
      const wand: Record<string, unknown> = t < 1220
        ? { name: 'item_magic_wand', slot: 0, cooldown: 0, charges: 20 }
        : { name: 'item_magic_wand', slot: 0, cooldown: 0 };
      b.addState(makeState(t, 'axe', 2, 0, {
        x: 0, y: 0, hp: dead ? 0 : 1000, max_hp: 1000, life_state: dead ? 2 : 0, items: [wand],
      }));
      b.addState(makeState(t, 'ursa', 3, 5, { x: 200, y: 200 }));
    }
    b.addEvent({
      type: 'DOTA_COMBATLOG_DAMAGE', t: 1228,
      attacker: 'npc_dota_hero_ursa', attacker_hero: true, attacker_illusion: false,
      target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false,
      inflictor: null, value: 1000,
    }, 1);
    b.addEvent({
      type: 'DOTA_COMBATLOG_DEATH', t: 1230,
      target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false,
      attacker: 'npc_dota_hero_ursa', attacker_hero: true, attacker_illusion: false,
    }, 2);

    const trace: any = linkHeroNames(b.finish({ match_id: 9900005020 }));
    const axeIdx = trace.heroes.findIndex((h: any) => h.key === 'axe');
    expect(trace.item_charges[axeIdx].item_magic_wand).toEqual([[1200, 20], [1220, null]]);
    const dc: any = deathContext(trace, { hero: 'axe', index: 1 });
    const d1 = dc.deaths[0];
    // Window start at t=1218 has observed 20 charges; death at t=1230 is in the unobserved interval -> null!
    expect(d1.charge_items_at_death).toEqual([
      { item: 'magic_wand', charges_at_window_start: 20, charges_at_death: null },
    ]);
  });
});
