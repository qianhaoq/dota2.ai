import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  VERIFIED_VISIBILITY_SOURCE,
  createTraceBuilder,
  deathContext,
  exposedToEnemyAt,
  hasVerifiedEnemyVisibility,
  heroStateAt,
  linkHeroNames,
} from '../../packages/review-engine/src/trace/index.js';
import { unitStatesInWindow } from '../../packages/review-engine/src/trace/tools/deaths/controlChain.js';
import { renderReferenceCard } from '../agent/evidence/ReferenceCards';
import { pickLang } from '../agent/evidence/shared';
import { laneFromReplay } from '../../lib/agent/laneFromReplay.js';
import { heroAbilities, laneReport } from '../../lib/agent/knowledgeTools.js';
import { buildMatchBrief } from '../../lib/agent/matchBrief.js';
import { draftReport } from '../../lib/agent/draftReport.js';
import { macroReport } from '../../lib/agent/macroReport.js';
import { siegeReport } from '../../lib/agent/siegeReport.js';
import { siegeOverview } from '../../lib/agent/siegeOverview.js';
import { fightReport, gameState } from '../../lib/agent/fightReport.js';
import { fightOverview } from '../../lib/agent/fightOverview.js';
import { deathRow } from '../../lib/agent/deathOverview.js';
import { LOG_KINDS, combatLog, heroTrack, logRow } from '../../lib/agent/replayQuery.js';
import { resolveRef } from '../../lib/agent/evidence.js';
import { verifyReview } from '../../lib/agent/review/verify.js';

const legacyTrace = linkHeroNames(
  JSON.parse(
    gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString(),
  ),
);

const makeHeroRow = (t: number, hero: string, team: number, slot: number, extra: Record<string, unknown> = {}) => ({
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

function buildAwakeningTrace({ visibilityVerified = true }: { visibilityVerified?: boolean } = {}) {
  const b = createTraceBuilder();
  const rad = ['axe', 'dazzle', 'lina', 'sven', 'lion'];
  const dire = ['zuus', 'pudge', 'ursa', 'earthshaker', 'crystal_maiden'];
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

  const secs = new Set<number>();
  for (let s = 0; s <= 1500; s += 15) secs.add(s);
  for (let s = 55; s <= 605; s += 1) secs.add(s); // laning (coverage >= 90%) + exact 5:00 & 10:00 XP
  for (let s = 890; s <= 940; s += 1) secs.add(s); // fight + push + scan + glyph window
  for (let s = 1190; s <= 1225; s += 1) secs.add(s); // death window with disarmed, backpack BKB, visible_enemy

  for (const t of [...secs].sort((a, c) => a - c)) {
    rad.forEach((hero, i) => {
      const [lx, ly] = laneCoords[hero];
      const isAxe = hero === 'axe';
      const isDazzle = hero === 'dazzle';
      const items: Array<Record<string, unknown>> = [];
      let unitState = 0;
      if (isAxe) {
        if (t >= 1195 && t <= 1215) {
          items.push({ name: 'item_black_king_bar', slot: 6, cooldown: 0 }); // sitting in backpack!
          items.push({ name: 'item_blink', slot: 0, cooldown: 0 });
        }
        // Disarmed during 1204..1207 (observed end at 1208)
        if (t >= 1204 && t <= 1207) unitState = 1 << 1;
      }
      const dead = isAxe && t >= 1210 && t <= 1218;
      const inFightArea = t >= 895 && t <= 935;
      b.addState(makeHeroRow(t, hero, 2, i, {
        x: inFightArea ? 1500 : t < 600 ? lx : 0,
        y: inFightArea ? 1500 : t < 600 ? ly : 0,
        hp: dead ? 0 : 1000,
        max_hp: 1000,
        life_state: dead ? 2 : 0,
        xp: Math.round((t / 60) * (500 + i * 20)),
        facet: isAxe ? 2 : isDazzle ? 'nothl_boon' : 1,
        unit_state: unitState,
        items,
        visible_enemy: isAxe ? (t >= 1198 && t <= 1203) : false,
      }));
    });
    dire.forEach((hero, i) => {
      const [lx, ly] = laneCoords[hero];
      const inFightArea = t >= 895 && t <= 935;
      const deadInFight = i < 3 && t >= 912 && t <= 925;
      b.addState(makeHeroRow(t, hero, 3, 5 + i, {
        x: inFightArea ? 1550 : t < 600 ? lx : 250,
        y: inFightArea ? 1550 : t < 600 ? ly : 250,
        life_state: deadInFight ? 2 : 0,
        xp: Math.round((t / 60) * (460 + i * 15)),
        facet: 1,
        unit_state: 0,
        visible_enemy: false,
      }));
    });
  }

  let row = 1;
  // Lane gold & creep kills so laneFromReplay runs cleanly
  b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 200, attacker: 'npc_dota_hero_axe', attacker_hero: true, attacker_illusion: false, attacker_team: 2, target: 'npc_dota_creep_badguys_melee', target_hero: false, target_team: 3, last_hits: 25, networth: 2200 }, row += 1);
  b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 500, attacker: 'npc_dota_hero_axe', attacker_hero: true, attacker_illusion: false, attacker_team: 2, target: 'npc_dota_creep_badguys_melee', target_hero: false, target_team: 3, last_hits: 55, networth: 4100 }, row += 1);
  b.addEvent({ type: 'DOTA_COMBATLOG_GOLD', t: 300, target: 'npc_dota_hero_axe', gold_reason: 13, value: 1800 }, row += 1);
  b.addEvent({ type: 'DOTA_COMBATLOG_GOLD', t: 300, target: 'npc_dota_hero_pudge', gold_reason: 13, value: 1400 }, row += 1);

  // Wisdom Shrines at 7:00 and 14:00 (xp_reason = 4)
  b.addEvent({ type: 'DOTA_COMBATLOG_XP', t: 425, target: 'npc_dota_hero_dazzle', xp_reason: 4, value: 280 }, row += 1);
  b.addEvent({ type: 'DOTA_COMBATLOG_XP', t: 430, target: 'npc_dota_hero_crystal_maiden', xp_reason: 4, value: 280 }, row += 1);
  b.addEvent({ type: 'DOTA_COMBATLOG_XP', t: 845, target: 'npc_dota_hero_dazzle', xp_reason: 4, value: 560 }, row += 1);

  // Heals, Buyback, Scan & Glyph around 905-930s fight & push
  b.addEvent({ type: 'DOTA_COMBATLOG_HEAL', t: 910, attacker: 'npc_dota_hero_dazzle', attacker_hero: true, attacker_illusion: false, target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false, inflictor: 'dazzle_shadow_wave', value: 280 }, row += 1);
  b.addEvent({ type: 'DOTA_SCAN', t: 900, team: 2, x: 1600, y: 1600 }, row += 1);
  b.addEvent({ type: 'DOTA_GLYPH', t: 922, team: 3 }, row += 1);
  b.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 908, attacker: 'npc_dota_hero_axe', attacker_hero: true, attacker_illusion: false, target: 'npc_dota_hero_zuus', target_hero: true, target_illusion: false, value: 600 }, row += 1);
  b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 910, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_zuus', target_hero: true }, row += 1);
  b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 912, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_pudge', target_hero: true }, row += 1);
  b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 913, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_ursa', target_hero: true }, row += 1);
  b.addEvent({ type: 'DOTA_COMBATLOG_BUYBACK', t: 916, value: 5 }, row += 1); // zuus (slot 5)

  // Siege on Dire mid T1 at 920-926s (3+ hero-seconds of tower damage, defender Dire uses Glyph at 922!)
  for (let sec = 920; sec <= 925; sec += 1) {
    b.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: sec, attacker: 'npc_dota_hero_axe', attacker_hero: true, attacker_illusion: false, target: 'npc_dota_badguys_tower1_mid', target_hero: false, value: 180 }, row += 1);
  }
  b.addEvent({ type: 'DOTA_COMBATLOG_TEAM_BUILDING_KILL', t: 926, target: 'npc_dota_badguys_tower1_mid', attacker_team: 2 }, row += 1);

  // Axe death at 1210s (first hero damage at 1206 -> exposed 1198..1203 = 6s before damage, disarmed 1204..1208, BKB in backpack)
  b.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 1206, attacker: 'npc_dota_hero_ursa', attacker_hero: true, attacker_illusion: false, target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false, value: 1000 }, row += 1);
  b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 1210, attacker: 'npc_dota_hero_ursa', attacker_hero: true, target: 'npc_dota_hero_axe', target_hero: true }, row += 1);

  return linkHeroNames(b.finish({
    match_id: 9900006001,
    extractor: visibilityVerified ? { visibility_verified: true, trace_version: 5 } : { trace_version: 5 },
  }));
}

describe('P0-B: Trace v5 dormant signal awakening & verified exposed_to_enemy policy', () => {
  it('reads replay-only XP at 5:00 & 10:00 in laneFromReplay / laneReport, keeping null + gap when blanked', () => {
    const tr: any = buildAwakeningTrace();
    const lr: any = laneReport(tr, { hero: 'axe' }, {});
    expect(lr.read_from).toBe('replay');
    expect(lr.xp_at_5_00.axe).toBe(2500);
    expect(lr.xp_at_10_00.axe).toBe(5000);
    expect(lr.xp_at_10_00.pudge).toBe(4750);
    expect(lr.gaps.some((g: any) => g.topic === 'xp_at_10_00')).toBe(false);

    // Partial blanking: unknown is not 0 -> null for blanked hero + partial gap
    const partial: any = structuredClone(tr);
    partial.states[0].xp[600 - partial.t0] = null;
    const pRes: any = laneFromReplay(partial, 0);
    expect(pRes.xp_at_10_00.axe).toBeNull();
    expect(pRes.xp_at_10_00.pudge).toBe(4750);
    expect(pRes.gaps).toContainEqual({ topic: 'xp_at_10_00', reason: 'xp_unsampled_for_some_heroes' });

    // Full blanking (pre-v5 trace): null + not_in_replay_data gap
    const noXp: any = structuredClone(tr);
    noXp.states.forEach((s: any) => { delete s.xp; });
    const oldRes: any = laneReport(noXp, { hero: 'axe' }, {});
    expect(oldRes.xp_at_5_00).toBeNull();
    expect(oldRes.xp_at_10_00).toBeNull();
    expect(oldRes.gaps).toContainEqual({ topic: 'xp_at_10_00', reason: 'not_in_replay_data' });
  });

  it('surfaces heroes[].facet in matchBrief, draftReport, and heroAbilities when present, omitting when absent', () => {
    const tr: any = buildAwakeningTrace();
    const brief: any = buildMatchBrief(tr, 'axe', { lang: 'en' });
    expect(brief.lineups.my_team.find((h: any) => h.hero === 'axe')?.facet).toBe(2);
    expect(brief.lineups.my_team.find((h: any) => h.hero === 'dazzle')?.facet).toBe('nothl_boon');
    const draft: any = draftReport(tr, { hero: 'axe' }, { lang: 'en' });
    expect(draft.lineups.my_team.find((h: any) => h.hero === 'axe')?.facet).toBe(2);
    const ab: any = heroAbilities(tr, { hero: 'axe' }, { lang: 'en' });
    expect(ab.selected_facet).toBe(2);

    // Legacy trace without facet: omitted (never guessed)
    const oldBrief: any = buildMatchBrief(legacyTrace, 'beastmaster', { lang: 'en' });
    expect(oldBrief.lineups.my_team.every((h: any) => !('facet' in h))).toBe(true);
    const oldAb: any = heroAbilities(legacyTrace, { hero: 'beastmaster' }, { lang: 'en' });
    expect('selected_facet' in oldAb).toBe(false);
  });

  it('surfaces unit_states and backpack key items in death_context, deathRow, and hero_track, keeping null + gap on unobserved/missing', () => {
    const tr: any = buildAwakeningTrace();
    const dc: any = deathContext(tr, { hero: 'axe', index: 1 });
    const d1 = dc.deaths[0];
    expect(d1.unit_states_in_window).toMatchObject({
      disarmed: { seconds: 4, intervals: [[-6, -2]] },
    });
    expect(d1.backpack_key_items_at_death).toEqual([
      { item: 'black_king_bar', at_window_start: true, at_death: true },
    ]);
    const dr: any = deathRow(d1, 'axe');
    expect(dr.me.unit_states).toEqual({ disarmed: 4 });
    expect(dr.me.backpack_key_items).toEqual([
      { item: 'black_king_bar', at_window_start: true, at_death: true },
    ]);

    const track: any = heroTrack(tr, { hero: 'axe', from: 1203, to: 1208 });
    expect(track.seconds.find((s: any) => s.clock === '20:05')?.unit_states).toEqual(['disarmed']);
    expect(track.seconds.find((s: any) => s.clock === '20:03')?.unit_states).toBeUndefined();

    // Unobserved unit_state end -> null + explicit gap (never understated)
    const unobs: any = structuredClone(tr);
    unobs.unit_states[0].disarmed = [[1204, 1208, 'unobserved_end']];
    const dcUnobs: any = deathContext(unobs, { hero: 'axe', index: 1 });
    expect(dcUnobs.deaths[0].unit_states_in_window).toBeNull();
    expect(dcUnobs.gaps).toContainEqual({ topic: 'unit_states', reason: 'unobserved_unit_state_end_in_death_window' });

    // Codex P1: blanking one hero state sample inside the death window with empty unit_states returns null + coverage gap (never `{}`)
    const gapped: any = structuredClone(tr);
    gapped.unit_states[0] = {};
    gapped.states[0].alive[1202 - gapped.t0] = null;
    const dcGapped: any = deathContext(gapped, { hero: 'axe', index: 1 });
    expect(dcGapped.deaths[0].unit_states_in_window).toBeNull();
    expect(dcGapped.gaps).toContainEqual({ topic: 'unit_states', reason: 'unit_state_samples_incomplete_in_death_window' });

    // Codex P1: per-hero `unit_state` coverage — Axe omitting `unit_state` while Lina sends `unit_state: 0`
    // MUST yield `trace.unit_states[0] === null` and never report `{}` for Axe!
    const bHeroOmit = createTraceBuilder();
    for (let t = 0; t <= 20; t += 1) {
      bHeroOmit.addState(makeHeroRow(t, 'axe', 2, 0, { hp: t === 15 ? 0 : 1000, life_state: t === 15 ? 2 : 0 }));
      bHeroOmit.addState(makeHeroRow(t, 'lina', 3, 5, { unit_state: 0 }));
    }
    bHeroOmit.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 15, attacker: 'npc_dota_hero_lina', attacker_hero: true, target: 'npc_dota_hero_axe', target_hero: true }, 1);
    const omitTrace: any = linkHeroNames(bHeroOmit.finish({ match_id: 9900006002, extractor: { trace_version: 5 } }));
    expect(omitTrace.unit_states[0]).toBeNull();
    expect(omitTrace.unit_states_unobserved[0]).toBeNull();
    expect(omitTrace.unit_states[1]).toEqual({});
    expect(unitStatesInWindow(omitTrace, 0, 5, 15)).toEqual({ available: false, incomplete: false, unobserved: false, value: null });
    const omitDc: any = deathContext(omitTrace, { hero: 'axe', index: 1 });
    expect(omitDc.deaths[0].unit_states_in_window).toBeUndefined();
    expect(omitDc.gaps).toContainEqual({ topic: 'unit_states', reason: 'unit_states_missing_in_trace' });
    const omitTrack: any = heroTrack(omitTrace, { hero: 'axe', from: 5, to: 10 });
    expect(omitTrack.gaps).toContainEqual({ topic: 'unit_states', reason: 'no_unit_states_in_trace' });

    // Codex P1: Axe has `unit_state: 0` on all seconds EXCEPT omitting `unit_state` at `t = 10` (with intact x/y/hp/alive!)
    // MUST mark the window incomplete (`null`), never `{}`!
    const bMidOmit = createTraceBuilder();
    for (let t = 0; t <= 20; t += 1) {
      bMidOmit.addState(makeHeroRow(t, 'axe', 2, 0, {
        hp: t === 15 ? 0 : 1000,
        life_state: t === 15 ? 2 : 0,
        ...(t === 10 ? {} : { unit_state: 0 }),
      }));
      bMidOmit.addState(makeHeroRow(t, 'lina', 3, 5, { unit_state: 0 }));
    }
    bMidOmit.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 15, attacker: 'npc_dota_hero_lina', attacker_hero: true, target: 'npc_dota_hero_axe', target_hero: true }, 1);
    const midOmitTrace: any = linkHeroNames(bMidOmit.finish({ match_id: 9900006003, extractor: { trace_version: 5 } }));
    expect(midOmitTrace.unit_states_unobserved[0]).toEqual([[10, 10]]);
    expect(unitStatesInWindow(midOmitTrace, 0, 5, 15)).toEqual({ available: true, incomplete: true, unobserved: false, value: null });
    const midOmitDc: any = deathContext(midOmitTrace, { hero: 'axe', index: 1 });
    expect(midOmitDc.deaths[0].unit_states_in_window).toBeNull();
    expect(midOmitDc.gaps).toContainEqual({ topic: 'unit_states', reason: 'unit_state_samples_incomplete_in_death_window' });
    const midOmitTrack: any = heroTrack(midOmitTrace, { hero: 'axe', from: 9, to: 11 });
    expect(midOmitTrack.seconds.find((s: any) => s.clock === '0:10')?.unit_states).toBeNull();
    expect(midOmitTrack.seconds.find((s: any) => s.clock === '0:09')?.unit_states).toBeUndefined();
    expect(midOmitTrack.gaps).toContainEqual({ topic: 'unit_states', reason: 'unit_state_samples_incomplete_in_window' });

    // Pre-coverage trace lacking `unit_states_unobserved` cannot confirm observed-zero `{}` -> incomplete (`null`)
    const preCov: any = structuredClone(tr);
    delete preCov.unit_states_unobserved;
    expect(unitStatesInWindow(preCov, 0, 1198, 1210)).toEqual({ available: true, incomplete: true, unobserved: false, value: null });

    // Legacy trace lacking unit_states & backpack_items -> omitted + explicit gaps
    const oldDc: any = deathContext(legacyTrace, { hero: 'beastmaster', index: 1 });
    expect(oldDc.deaths[0].unit_states_in_window).toBeUndefined();
    expect(oldDc.gaps).toEqual(expect.arrayContaining([
      { topic: 'unit_states', reason: 'unit_states_missing_in_trace' },
      { topic: 'backpack_items', reason: 'backpack_items_missing_in_trace' },
    ]));
  });

  it('surfaces Wisdom XP recipient grants & team totals in macroReport without conflating recipient rows with shrine activations', () => {
    const tr: any = buildAwakeningTrace();
    const mr: any = macroReport(tr, { hero: 'axe' });
    expect(mr.my_team_wisdom_xp_recipients_total).toBe(2);
    expect(mr.enemy_wisdom_xp_recipients_total).toBe(1);
    expect(mr.my_team_wisdom_xp_total).toBe(840);
    expect(mr.enemy_wisdom_xp_total).toBe(280);
    expect(mr.wisdom_xp_grants).toHaveLength(3);
    expect(mr.wisdom_xp_grants[0]).toMatchObject({ ref: 'macro:axe:wisdom:1', minute: 7, from: 420, to: 479, window: '7:00–7:59', side: 'enemy', hero: 'crystal_maiden', xp: 280 });
    expect(mr.wisdom_xp_grants[0]).not.toHaveProperty('clock');
    expect(mr.wisdom_xp_grants[0]).not.toHaveProperty('t');
    expect(mr.wisdom_xp_grants[1]).toMatchObject({ ref: 'macro:axe:wisdom:2', minute: 7, from: 420, to: 479, window: '7:00–7:59', side: 'my_team', hero: 'dazzle', xp: 280 });
    expect(mr.gaps).toContainEqual({
      topic: 'wisdom_shrine_activations',
      reason: 'xp_sources_logs_per_recipient_shared_xp_grants_not_distinct_shrine_activation_count',
    });

    const ev: any = resolveRef(tr, 'macro:axe:wisdom:2', { hero: 'axe', lang: 'zh' });
    expect(ev?.record).toMatchObject({ ref: 'macro:axe:wisdom:2', hero: 'dazzle', xp: 280 });

    // Legacy trace without xp_sources -> null + explicit gap
    const oldMr: any = macroReport(legacyTrace, { hero: 'beastmaster' });
    expect(oldMr.wisdom_xp_grants).toBeNull();
    expect(oldMr.my_team_wisdom_xp_recipients_total).toBeNull();
    expect(oldMr.gaps).toContainEqual({ topic: 'wisdom_xp_grants', reason: 'no_xp_sources_in_trace' });
  });

  it('correlates Trace v5 glyphs & scans in siegeReport and fightReport, staying null when absent', () => {
    const tr: any = buildAwakeningTrace();
    const sr: any = siegeReport(tr, { hero: 'axe' });
    expect(sr.pushes).toHaveLength(1);
    expect(sr.pushes[0].defender_glyph_used).toBe(true);
    expect(sr.pushes[0].glyphs_in_push).toEqual([{ clock: '15:22', side: 'enemy', defender: true }]);
    expect(sr.pushes[0].scans_near_push).toHaveLength(1);
    expect(sr.pushes[0].scans_near_push[0]).toMatchObject({ clock: '15:00', side: 'my_team' });
    expect(sr.pushes_with_defender_glyph).toBe(1);
    const sOv: any = siegeOverview(sr);
    expect(sOv.pushes[0].defender_glyph_used).toBe(true);
    expect(sOv.pushes[0].scans_near_push).toHaveLength(1);

    const fr: any = fightReport(tr, { hero: 'axe' });
    expect(fr.fights).toHaveLength(1);
    expect(fr.fights[0].scans_before_or_in_fight).toHaveLength(1);
    expect(fr.fights[0].scans_before_or_in_fight[0]).toMatchObject({ clock: '15:00', side: 'my_team' });
    expect(fr.fights[0].glyphs_in_fight).toEqual([]);
    const fOv: any = fightOverview(fr);
    expect(fOv.fights[0].scans_before_or_in_fight).toHaveLength(1);

    // Blanked glyphs/scans -> null (never false/0/[])
    const noGs: any = structuredClone(tr);
    delete noGs.glyphs;
    delete noGs.scans;
    const srOld: any = siegeReport(noGs, { hero: 'axe' });
    expect(srOld.pushes_with_defender_glyph).toBeNull();
    expect(srOld.pushes[0].defender_glyph_used).toBeNull();
    expect(srOld.pushes[0].glyphs_in_push).toBeNull();
    expect(srOld.pushes[0].scans_near_push).toBeNull();
    expect(srOld.gaps).toEqual(expect.arrayContaining([
      { topic: 'glyphs', reason: 'no_glyphs_in_trace' },
      { topic: 'scans', reason: 'no_scans_in_trace' },
    ]));
    const frOld: any = fightReport(noGs, { hero: 'axe' });
    expect(frOld.fights[0].scans_before_or_in_fight).toBeNull();
    expect(frOld.fights[0].glyphs_in_fight).toBeNull();
  });

  it('exposes xp, heal, glyph, scan, buyback in combatLog & logRow, with hero filtering and missing-field gaps', () => {
    expect(LOG_KINDS).toEqual(expect.arrayContaining(['xp', 'heal', 'glyph', 'scan', 'buyback']));
    const tr: any = buildAwakeningTrace();
    const res: any = combatLog(tr, { from: 895, to: 930, kinds: ['heal', 'glyph', 'scan', 'buyback'] }, { perspective: 'axe' });
    expect(res.rows.map((r: any) => r.kind)).toEqual(['scan', 'heal', 'buyback', 'glyph']);
    expect(res.rows[0]).toMatchObject({ kind: 'scan', side: 'my_team' });
    expect(res.rows[1]).toMatchObject({ kind: 'heal', by: 'dazzle', to: 'axe', amount: 280 });
    expect(res.rows[2]).toMatchObject({ kind: 'buyback', hero: 'zuus' });
    expect(res.rows[3]).toMatchObject({ kind: 'glyph', side: 'enemy' });

    // Buyback hero filter works via heroIndex
    const bbZuus: any = combatLog(tr, { from: 900, to: 930, hero: 'zuus', kinds: ['buyback'] });
    expect(bbZuus.rows).toHaveLength(1);
    const bbAxe: any = combatLog(tr, { from: 900, to: 930, hero: 'axe', kinds: ['buyback'] });
    expect(bbAxe.rows).toHaveLength(0);

    // XP log rows & evidence resolution
    const xpRes: any = combatLog(tr, { from: 420, to: 480, hero: 'dazzle', kinds: ['xp'] });
    expect(xpRes.rows).toHaveLength(1);
    expect(xpRes.rows[0]).toMatchObject({ kind: 'xp', hero: 'dazzle', reason: 'wisdom_shrine_or_tome', xp: 280 });
    const scanEv: any = resolveRef(tr, 'log:scan:0', { hero: 'axe', lang: 'zh' });
    expect(scanEv?.record).toMatchObject({ ref: 'log:scan:0', kind: 'scan', side: 'my_team' });
    expect(logRow(tr, 'buyback', 0)).toMatchObject({ ref: 'log:buyback:0', hero: 'zuus' });

    // Codex P2: ReferenceCards renders side/team, region, xp, amount, and hero for the new log evidence kinds
    const renderLogHtml = (record: any, lang: 'en' | 'zh' = 'en') => renderToStaticMarkup(
      renderReferenceCard({
        data: { kind: 'log', record } as any,
        r: record,
        lang,
        t: (b) => pickLang(b, lang),
        N: (k) => String(k ?? ''),
        doingOf: () => '',
      })!,
    );
    const glyphHtml = renderLogHtml(res.rows[3], 'en');
    expect(glyphHtml).toContain('Fortification Glyph');
    expect(glyphHtml).toContain('Enemy');
    const scanHtml = renderLogHtml(res.rows[0], 'en');
    expect(scanHtml).toContain('Scan');
    expect(scanHtml).toContain('Your team');
    expect(scanHtml).toContain(res.rows[0].region);
    const xpHtml = renderLogHtml(xpRes.rows[0], 'en');
    expect(xpHtml).toContain('XP');
    expect(xpHtml).toContain('dazzle');
    expect(xpHtml).toContain('Wisdom shrine');
    expect(xpHtml).toContain('280 XP');
    const healHtml = renderLogHtml(res.rows[1], 'en');
    expect(healHtml).toContain('heal');
    expect(healHtml).toContain('dazzle');
    expect(healHtml).toContain('axe');
    expect(healHtml).toContain('280');
    const bbHtml = renderLogHtml(res.rows[2], 'en');
    expect(bbHtml).toContain('buyback');
    expect(bbHtml).toContain('zuus');

    // Legacy trace without v5 arrays produces explicit gaps
    const oldLog: any = combatLog(legacyTrace, { from: 600, to: 660, kinds: ['xp', 'heal', 'glyph', 'scan'] });
    expect(oldLog.rows).toEqual([]);
    expect(oldLog.gaps.map((g: any) => g.topic)).toEqual(['xp', 'heal', 'glyph', 'scan']);

    // Codex P1: heal queries always disclose the >= 50 HP bucket threshold (even when healing_truncated is unset and window has 0 rows)
    const smallHealLog: any = combatLog(tr, { from: 100, to: 160, kinds: ['heal'] });
    expect(smallHealLog.rows).toEqual([]);
    expect(smallHealLog.rule).toContain('>= 50 HP');
    expect(smallHealLog.gaps).toContainEqual({ topic: 'heal', reason: 'heal_buckets_below_50_hp_omitted' });

    // Codex P1: truncated trace.heals propagates explicit gap even when the queried window has 0 rows
    const truncHealTrace: any = { ...tr, healing_truncated: true };
    const truncHealLog: any = combatLog(truncHealTrace, { from: 100, to: 160, kinds: ['heal'] });
    expect(truncHealLog.rows).toEqual([]);
    expect(truncHealLog.gaps).toContainEqual({ topic: 'heal', reason: 'heal_buckets_below_50_hp_omitted' });
    expect(truncHealLog.gaps).toContainEqual({
      topic: 'heal',
      reason: 'heal_rows_truncated_at_4000_largest_only_not_complete_window',
    });
  });

  it('enforces Decision 3A: exposes source-labeled exposed_to_enemy ONLY when visibility_verified === true and keeps unverified + ward/fog sight bans strict', () => {
    const verified: any = buildAwakeningTrace({ visibilityVerified: true });
    const unverified: any = buildAwakeningTrace({ visibilityVerified: false });

    // 1. Helpers & heroStateAt / gameState / heroTrack / deathContext on verified trace
    expect(hasVerifiedEnemyVisibility(verified, 0)).toBe(true);
    expect(exposedToEnemyAt(verified, 0, 1200)).toBe(true);
    expect(exposedToEnemyAt(verified, 0, 1205)).toBe(false);
    expect((heroStateAt(verified, 0, 1200) as any).exposed_to_enemy).toBe(true);
    expect((heroStateAt(verified, 0, 1205) as any).exposed_to_enemy).toBe(false);

    const gs: any = gameState(verified, { hero: 'axe', at: 1200 });
    expect(gs.visibility_source).toBe(VERIFIED_VISIBILITY_SOURCE);
    expect(gs.my_team.heroes.find((h: any) => h.hero === 'axe')?.exposed_to_enemy).toBe(true);

    const trk: any = heroTrack(verified, { hero: 'axe', from: 1200, to: 1205 });
    expect(trk.visibility_source).toBe(VERIFIED_VISIBILITY_SOURCE);
    expect(trk.seconds.find((s: any) => s.clock === '20:00')?.exposed_to_enemy).toBe(true);
    expect(trk.seconds.find((s: any) => s.clock === '20:05')?.exposed_to_enemy).toBe(false);

    const dc: any = deathContext(verified, { hero: 'axe', index: 1 });
    expect(dc.visibility_source).toBe(VERIFIED_VISIBILITY_SOURCE);
    expect(dc.deaths_where.exposed_to_enemy_at_window_start).toEqual(['20:10']);
    expect(dc.deaths[0].exposed_to_enemy).toEqual({
      source: VERIFIED_VISIBILITY_SOURCE,
      at_window_start: true,
      seconds_exposed_in_window: 6,
      seconds_exposed_before_first_damage: 6,
      sampled_seconds: 12,
    });
    expect(deathRow(dc.deaths[0], 'axe').around.exposed_to_enemy).toEqual(dc.deaths[0].exposed_to_enemy);

    // 2. Unverified trace MUST NEVER expose exposed_to_enemy anywhere
    expect(hasVerifiedEnemyVisibility(unverified, 0)).toBe(false);
    expect(exposedToEnemyAt(unverified, 0, 1200)).toBeNull();
    expect('exposed_to_enemy' in heroStateAt(unverified, 0, 1200)).toBe(false);
    const unvDc: any = deathContext(unverified, { hero: 'axe', index: 1 });
    expect('exposed_to_enemy' in unvDc.deaths[0]).toBe(false);
    expect('visibility_source' in unvDc).toBe(false);

    // 3. Verifier: narrow enemy-exposure statements backed by verified record are permitted...
    const verifiedReview = {
      verdict: '20:10 阵亡前你连续 6 秒暴露在敌方视野中。',
      findings: [{
        title: '阵亡前暴露',
        claim: '20:10 阵亡前你在 19:58-20:03 持续对敌方可见。',
        actions: ['提前后撤避免继续暴露。'],
        evidence: [{ refs: ['death:axe:1'], fact: '20:10 阵亡窗口起始时对敌方可见，受击前暴露在敌方视野 6 秒。' }],
      }],
    };
    const okCheck = verifyReview(verifiedReview, [dc], [], { lang: 'zh' });
    expect(okCheck.problems.filter((p: any) => p.kind === 'sight')).toEqual([]);

    // ...yet ward attribution, fog speculation, and player-sight claims stay STRICTLY blocked even on verified trace!
    const overreachReview = {
      verdict: '20:10 你被敌方假眼照到后阵亡。',
      findings: [{
        title: '盲区',
        claim: '你摸黑走进战争迷雾且没有视野，没看到熊战士。',
        actions: ['避免摸黑。'],
        evidence: [{ refs: ['death:axe:1'], fact: '20:10 在敌方假眼下被看到。' }],
      }],
    };
    const overreachCheck = verifyReview(overreachReview, [dc], [], { lang: 'zh' });
    expect(overreachCheck.problems.filter((p: any) => p.kind === 'sight').length).toBeGreaterThanOrEqual(3);

    // ...and on an UNVERIFIED trace, the exact same enemy-exposure statement stays STRICTLY blocked!
    const unvCheck = verifyReview(verifiedReview, [unvDc], [], { lang: 'zh' });
    expect(unvCheck.problems.some((p: any) => p.kind === 'sight')).toBe(true);

    // 4. Codex P1: verifyReview validates polarity, hero, and clock against observed visibility values
    // state:axe:1205 has axe.exposed_to_enemy === false (while another hero could be true):
    const gsFalse: any = structuredClone(gameState(verified, { hero: 'axe', at: 1205 }));
    gsFalse.my_team.heroes.find((h: any) => h.hero === 'dazzle').exposed_to_enemy = true;
    const falseClaimOnFalseState = verifyReview({
      verdict: '20:05 You were visible to the enemy.',
      findings: [{
        title: 'Exposure',
        claim: '20:05 Axe was visible to the enemy.',
        actions: ['Pull back earlier.'],
        evidence: [{ refs: ['state:axe:1205'], fact: '20:05 You were visible to the enemy.' }],
      }],
    }, [gsFalse], [], { lang: 'en' });
    expect(falseClaimOnFalseState.problems.filter((p: any) => p.kind === 'sight').length).toBeGreaterThanOrEqual(3);

    // Negative claim matching axe=false and positive claim matching dazzle=true are permitted!
    const trueClaimsOnState = verifyReview({
      verdict: '20:05 You were not visible to the enemy.',
      findings: [{
        title: 'Exposure',
        claim: '20:05 Dazzle was visible to the enemy.',
        actions: ['Play around Dazzle positioning.'],
        evidence: [{ refs: ['state:axe:1205'], fact: '20:05 You were not visible to the enemy.' }],
      }],
    }, [gsFalse], [], { lang: 'en' });
    expect(trueClaimsOnState.problems.filter((p: any) => p.kind === 'sight')).toEqual([]);

    // Track with 20:00 true and 20:05 false rejects positive claim at 20:05 (even in a multi-clause sentence!)
    const wrongClockOnTrack = verifyReview({
      verdict: '20:00 You were visible to the enemy, and 20:05 you were visible to the enemy.',
      findings: [],
    }, [trk], [], { lang: 'en' });
    expect(wrongClockOnTrack.problems.filter((p: any) => p.kind === 'sight')).toHaveLength(1);

    // 5. Codex P1: mixed death window (at_window_start: true, seconds_exposed_in_window: 6, sampled_seconds: 12)
    // MUST reject "At the window start you were not visible to the enemy" in both full deathContext AND compact deathRow!
    const compactDc: any = { ...dc, deaths: [deathRow(dc.deaths[0], 'axe')] };
    const falseWindowStartReview = {
      verdict: 'At the window start you were not visible to the enemy.',
      findings: [{
        title: 'Window start',
        claim: 'At the window start you were not visible to the enemy.',
        actions: ['Position safer before fights.'],
        evidence: [{ refs: ['death:axe:1'], fact: 'At the window start you were not visible to the enemy.' }],
      }],
    };
    expect(verifyReview(falseWindowStartReview, [dc], [], { lang: 'en' }).problems.filter((p: any) => p.kind === 'sight').length).toBeGreaterThanOrEqual(3);
    expect(verifyReview(falseWindowStartReview, [compactDc], [], { lang: 'en' }).problems.filter((p: any) => p.kind === 'sight').length).toBeGreaterThanOrEqual(3);
  });
});
