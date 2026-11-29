import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  createTraceBuilder,
  linkHeroNames,
  observedWaveFrontsAt,
  waveFrontSourceOf,
} from '../../packages/review-engine/src/trace/index.js';
import { buildTraceFromExtract, TRACE_BUILD_VERSION } from '../../lib/agent/traceBuild.js';
import { hasReplayXp, xpGainForRange } from '../../lib/agent/goldSources.js';
import { farmReport } from '../../lib/agent/farmReport.js';
import { estimatedBuybackCost, liquidGoldAfterDeath, macroReport } from '../../lib/agent/macroReport.js';
import { fightReport } from '../../lib/agent/fightReport.js';
import { verifyReview } from '../../lib/agent/deepReview.js';
import { xpLeadOf } from '../../packages/review-engine/src/value/index.js';

const legacyTrace = linkHeroNames(
  JSON.parse(gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString()),
);

const heroState = (t: number, hero: string, team: number, slot: number, extra: Record<string, unknown> = {}) => ({
  entity_kind: 'real_hero',
  t,
  hero,
  team,
  player_index: slot,
  x: 0,
  y: 0,
  hp: 900,
  max_hp: 1000,
  mana: 400,
  level: 12,
  life_state: 0,
  abilities: [],
  items: [],
  controls: {},
  ...extra,
});

function buildSyntheticV5Trace({ visibilityVerified = false, includeVisibleField = true } = {}) {
  const b = createTraceBuilder();
  const radHeroes = ['axe', 'lion', 'lina', 'sven', 'dazzle'];
  const direHeroes = ['zuus', 'crystal_maiden', 'pudge', 'ursa', 'earthshaker'];

  const sampleSecs = new Set<number>([1960]);
  for (let m = 0; m <= 32; m += 1) sampleSecs.add(m * 60);
  for (let s = 895; s <= 925; s += 1) sampleSecs.add(s);
  for (let s = 1835; s <= 1910; s += 1) sampleSecs.add(s);

  for (const t of [...sampleSecs].sort((a, b2) => a - b2)) {
    const min = t / 60;
    radHeroes.forEach((hero, i) => {
      // Axe dies at 1840s (has enough liquid gold: 1000 rel + 600 unrel = 1600 >= 1284)
      // and again at 1895s (short on liquid gold: 300 rel + 150 unrel = 450 < 1284)
      const isAxe = hero === 'axe';
      const rel = isAxe ? (t >= 1896 ? 300 : t >= 1841 ? 1000 : 1200) : 500;
      const unrel = isAxe ? (t >= 1896 ? 150 : t >= 1841 ? 600 : 900) : 400;
      b.addState(heroState(t, hero, 2, i, {
        x: t >= 905 && t <= 920 ? 1500 : -4000,
        y: t >= 905 && t <= 920 ? 1500 : -4000,
        life_state: isAxe && ((t >= 1840 && t < 1850) || (t >= 1895 && t <= 1905)) ? 2 : 0,
        xp: Math.round(min * (500 + i * 25)),
        reliable_gold: rel,
        unreliable_gold: unrel,
        ...(includeVisibleField ? { visible_enemy: t === 910 } : {}),
      }));
    });
    direHeroes.forEach((hero, i) => {
      b.addState(heroState(t, hero, 3, 5 + i, {
        x: 1550,
        y: 1550,
        life_state: i < 3 && t >= 910 && t < 925 ? 2 : 0,
        xp: Math.round(min * (420 + i * 20)),
        reliable_gold: 400,
        unreliable_gold: 300,
        ...(includeVisibleField ? { visible_enemy: false } : {}),
      }));
    });
  }

  // Real lane creep-wave fronts around the 908-914s fight (top pushed into enemy half, mid at river, bot absent)
  b.addWave({ t: 908.0, lane: 'top', radiant: { x: -2000, y: 6000, count: 5 }, dire: { x: -1600, y: 6200, count: 2 } });
  b.addWave({ t: 909.8, lane: 'top', radiant: { x: -2000, y: 6000, count: 5 }, dire: { x: -1600, y: 6200, count: 2 } });
  b.addWave({ t: 908.0, lane: 'mid', radiant_x: 0, radiant_y: 0, radiant_count: 4, dire_x: 100, dire_y: 100, dire_count: 4 });
  b.addWave({ t: 910.0, lane: 'mid', radiant_x: 0, radiant_y: 0, radiant_count: 4, dire_x: 100, dire_y: 100, dire_count: 4 });

  // Net worth graph (14,100g at 30:00 -> estimated buyback cost = 200 + floor(14100/13) = 1284)
  const nwArr = Array.from({ length: 33 }, (_, m) => 60 + m * 45);
  b.addMetadata({
    players: [...radHeroes, ...direHeroes].map((h) => ({ hero_key: `npc_dota_hero_${h}`, graph_net_worth: nwArr })),
  });

  // Fight at 908-914s (3 Dire deaths -> qualifies as a teamfight)
  b.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 908, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_zuus', target_hero: true, value: 500 }, 1);
  b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 910, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_zuus', target_hero: true }, 2);
  b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 912, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_crystal_maiden', target_hero: true }, 3);
  b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 913, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_pudge', target_hero: true }, 4);

  // Late deaths for Axe at 1840s (bought back at 1850s) and 1895s (did not buy back, insufficient liquid gold)
  b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 1840, attacker: 'npc_dota_hero_zuus', attacker_hero: true, target: 'npc_dota_hero_axe', target_hero: true }, 5);
  b.addEvent({ type: 'DOTA_COMBATLOG_BUYBACK', t: 1850, value: 0 }, 6);
  b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 1895, attacker: 'npc_dota_hero_zuus', attacker_hero: true, target: 'npc_dota_hero_axe', target_hero: true }, 7);

  return b.finish({ match_id: 999020, extractor: visibilityVerified ? { visibility_verified: true } : {} });
}

describe('PR-20 (#360): Trace v5 forward-compatible ingestion and downstream tools', () => {
  it('consumes real trace.waves in lanePressure & fightReport, while falling back cleanly on v4 and legacy traces', () => {
    const v5: any = buildSyntheticV5Trace();
    expect(waveFrontSourceOf(v5)).toBe('creep_waves');
    expect(v5.gaps.some((g: any) => g.topic === 'creeps')).toBe(false);

    const frontsRad: any = observedWaveFrontsAt(v5, 910, { team: 2 });
    expect(frontsRad.top).toMatchObject({
      source: 'creep_waves',
      observed: true,
      half: 'enemy_half',
      my_creeps: 5,
      enemy_creeps: 2,
      seconds_ago: 0,
    });
    expect(frontsRad.mid).toMatchObject({
      source: 'creep_waves',
      observed: true,
      half: 'river',
      my_creeps: 4,
      enemy_creeps: 4,
    });
    expect(frontsRad.bot).toBeNull(); // unsampled lane stays null

    // Dire perspective reverses half and creek counts
    const frontsDire: any = observedWaveFrontsAt(v5, 910, { team: 3 });
    expect(frontsDire.top).toMatchObject({
      source: 'creep_waves',
      half: 'my_team_half',
      my_creeps: 2,
      enemy_creeps: 5,
    });

    // fightReport uses real waves and removes the creeps gap
    const fr: any = fightReport(v5, { hero: 'axe' });
    expect(fr.fights[0].observed_wave_fronts.top.source).toBe('creep_waves');
    expect(fr.gaps.some((g: any) => g.topic === 'creeps')).toBe(false);

    // Stripping trace.waves falls back to v4 proxy source & restores creeps gap
    const v4Fallback: any = structuredClone(v5);
    delete v4Fallback.waves;
    expect(waveFrontSourceOf(v4Fallback)).toBe('observed_creep_kills_proxy');
    expect((fightReport(v4Fallback, { hero: 'axe' }) as any).gaps.some((g: any) => g.topic === 'creeps')).toBe(true);

    // Legacy trace without waves or lane_kills stays null (zero regression)
    expect(waveFrontSourceOf(legacyTrace)).toBeNull();
    expect(observedWaveFrontsAt(legacyTrace, 900, { team: 2 })).toBeNull();

    // Missing wave side stays null (Unknown is not 0), whereas an explicit count: 0 stays 0!
    const bPartial = createTraceBuilder();
    bPartial.addState(heroState(0, 'axe', 2, 0));
    bPartial.addState(heroState(100, 'axe', 2, 0));
    // Top: only Radiant provided, Dire omitted -> enemy_creeps MUST be null
    bPartial.addWave({ t: 60, lane: 'top', radiant: { x: -2000, y: 6000, count: 4 } });
    // Bot: Radiant provided, Dire explicitly established as 0 -> enemy_creeps MUST be 0
    bPartial.addWave({ t: 60, lane: 'bot', radiant: { x: 2000, y: -6000, count: 3 }, dire: { count: 0 } });
    const partialTrace: any = bPartial.finish({ match_id: 999021 });
    const partialFronts: any = observedWaveFrontsAt(partialTrace, 60, { team: 2 });
    expect(partialFronts.top).toMatchObject({ source: 'creep_waves', my_creeps: 4, enemy_creeps: null });
    expect(partialFronts.bot).toMatchObject({ source: 'creep_waves', my_creeps: 3, enemy_creeps: 0 });

    // Explicit empty-lane observation ([0, 0]) is preserved and invalidates older wave fronts (no stale resurrection!)
    const bCleared = createTraceBuilder();
    bCleared.addState(heroState(0, 'axe', 2, 0));
    bCleared.addState(heroState(20, 'axe', 2, 0));
    bCleared.addWave({ t: 10, lane: 'top', radiant: { x: -2000, y: 6000, count: 4 }, dire: { x: -1800, y: 6100, count: 4 } });
    bCleared.addWave({ t: 11, lane: 'top', radiant: { count: 0 }, dire: { count: 0 } });
    const clearedTrace: any = bCleared.finish({ match_id: 999022 });
    expect(clearedTrace.waves.top[11]).toEqual([0, 0]);
    expect((observedWaveFrontsAt(clearedTrace, 10, { team: 2 }) as any)?.top).toMatchObject({ my_creeps: 4, enemy_creeps: 4 });
    expect((observedWaveFrontsAt(clearedTrace, 11, { team: 2 }) as any)?.top).toBeNull();
  });

  it('computes real per-phase XP diffs in goldSources/farmReport and feeds winProb xpLeadOf, staying null on old traces', () => {
    const v5: any = buildSyntheticV5Trace();
    expect(hasReplayXp(v5)).toBe(true);
    const xp0to10: any = xpGainForRange(v5, 2, 0, 10);
    expect(xp0to10.xp_source).toBe('replay_hero_xp');
    expect(xp0to10.xp_gained.axe).toBe(5000);
    expect(xp0to10.xp_gained_total.my_team).toBeGreaterThan(xp0to10.xp_gained_total.enemy);
    expect(xp0to10.xp_gained_total.my_team_minus_enemy).toBe(
      xp0to10.xp_gained_total.my_team - xp0to10.xp_gained_total.enemy,
    );

    // Wired into farmReport stretches & whole-game summary
    const farm: any = farmReport(v5, { hero: 'axe' }, {});
    expect(farm.xp_gained_over_the_game.axe).toBeGreaterThan(10000);
    expect(farm.stretches[0].xp_source).toBe('replay_hero_xp');
    expect(farm.stretches[0].xp_gained.axe).toBe(5000);
    expect(farm.gaps).toContainEqual({ topic: 'experience_by_source', reason: 'total_xp_sampled_not_split_by_creep_vs_kill_source' });

    // Blanking one hero's XP sample at minute 10 yields null for that hero & team total (Unknown is not 0)
    const blanked: any = structuredClone(v5);
    blanked.states[0].xp[600 - blanked.t0] = null;
    const xpBlank: any = xpGainForRange(blanked, 2, 0, 10);
    expect(xpBlank.xp_gained.axe).toBeNull();
    expect(xpBlank.xp_gained_total.my_team).toBeNull();
    expect(xpBlank.xp_gained_total.my_team_minus_enemy).toBeNull();

    // Seamlessly feeds PR-18 winProb v2 xpLeadOf
    expect(xpLeadOf(v5)?.source).toBe('replay_xp');

    // Trace with money (net_worth) but no states[].xp (v4) -> xp_gained_over_the_game: null + original experience gap
    const v4NoXp: any = structuredClone(v5);
    v4NoXp.states.forEach((s: any) => { delete s.xp; });
    expect(hasReplayXp(v4NoXp)).toBe(false);
    const v4Farm: any = farmReport(v4NoXp, { hero: 'axe' }, {});
    expect(v4Farm.xp_gained_over_the_game).toBeNull();
    expect(v4Farm.gaps).toContainEqual({ topic: 'experience_by_source', reason: 'not_in_replay_data' });

    // Legacy trace without net_worth or states[].xp -> xp_gained_over_the_game: null (zero regression)
    expect(hasReplayXp(legacyTrace)).toBe(false);
    expect((farmReport(legacyTrace, { hero: 'beastmaster' }, {}) as any).xp_gained_over_the_game).toBeNull();
  });

  it('computes real post-death pre-buyback liquid gold in macroReport, staying null + gap on old traces', () => {
    const v5: any = buildSyntheticV5Trace();
    const m: any = macroReport(v5, { hero: 'axe' });
    expect(m.my_late_deaths_after_30_00).toHaveLength(2);
    // Death 1 at 1840s (buyback at 1850s): post-death liquid gold = 1000 + 600 = 1600 >= 1284
    expect(m.my_late_deaths_after_30_00[0]).toMatchObject({
      clock: '30:40',
      bought_back: '30:50',
      estimated_buyback_cost: estimatedBuybackCost(14100),
      reliable_gold: 1000,
      unreliable_gold: 600,
      liquid_gold: 1600,
      had_liquid_gold_for_buyback: true,
    });
    // Death 2 at 1895s (no buyback): post-death liquid gold = 300 + 150 = 450 < 1284
    expect(m.my_late_deaths_after_30_00[1]).toMatchObject({
      clock: '31:35',
      bought_back: false,
      reliable_gold: 300,
      unreliable_gold: 150,
      liquid_gold: 450,
      had_liquid_gold_for_buyback: false,
    });
    expect(m.gaps.some((g: any) => g.topic === 'liquid_gold')).toBe(false);

    // Same-second instant buyback avoids reading post-buyback balance -> returns null
    expect(liquidGoldAfterDeath(v5, 0, 1840, 1840.5)).toBeNull();

    // Rounded-bucket safety (Codex P1): death at 1840.9 -> bucket 1841 covers [1840.5, 1841.5) and can be pre-death,
    // so sampling MUST skip 1841 and pick >= 1842 (which covers [1841.5, 1842.5), strictly after 1840.9).
    const shifted: any = structuredClone(v5);
    shifted.states[0].reliable_gold[1841 - shifted.t0] = 9999; // pre-death decoy in bucket 1841
    shifted.states[0].reliable_gold[1842 - shifted.t0] = 800;
    shifted.states[0].unreliable_gold[1842 - shifted.t0] = 200;
    expect(liquidGoldAfterDeath(shifted, 0, 1840.9, 1850)).toMatchObject({
      reliable_gold: 800,
      unreliable_gold: 200,
      liquid_gold: 1000,
      sampled_at: '30:42',
    });
    // When buyback happens at 1842.2, bucket 1842 covers [1841.5, 1842.5) and could be post-buyback -> returns null!
    expect(liquidGoldAfterDeath(shifted, 0, 1840.9, 1842.2)).toBeNull();

    // Legacy trace has no reliable/unreliable gold -> liquid_gold stays null with explicit gap
    const oldM: any = macroReport(legacyTrace, { hero: 'beastmaster' });
    expect(oldM.gaps).toContainEqual({ topic: 'liquid_gold', reason: 'net_worth_only_not_unspent_gold_or_reliable_gold' });
  });

  it('gates visible_enemy strictly behind visibility_verified === true (both builder & extract dir) and keeps verifyReview sightClaims strict', async () => {
    // 1. Default / unverified extractor: visible_enemy is NEVER written even if states.jsonl included it
    const unverified: any = buildSyntheticV5Trace({ visibilityVerified: false, includeVisibleField: true });
    expect(unverified.states[0].visible_enemy).toBeUndefined();
    expect(unverified.source.visibility_verified).toBeUndefined();
    expect(unverified.gaps).toContainEqual({ topic: 'vision', reason: 'no_fog_of_war_in_trace' });

    // 2. Explicitly verified extractor: visible_enemy IS written (1/0/null)
    const verified: any = buildSyntheticV5Trace({ visibilityVerified: true, includeVisibleField: true });
    expect(Array.isArray(verified.states[0].visible_enemy)).toBe(true);
    expect(verified.states[0].visible_enemy[910 - verified.t0]).toBe(1);
    expect(verified.states[0].visible_enemy[909 - verified.t0]).toBe(0);
    expect(verified.source.visibility_verified).toBe(true);
    expect(verified.gaps).toContainEqual({ topic: 'vision', reason: 'verified_enemy_visibility_sampled_not_full_fog_map' });

    // 3. verifyReview sightClaims stays strictly enforced
    const vCheck = verifyReview({
      verdict: '15:10 敌方在视野内看到你了。',
      findings: [{ title: '视野', claim: '你在敌方视野里被抓。', fix: '避开视野。', evidence: [] }],
    }, []);
    expect(vCheck.problems.some((p: any) => p.kind === 'sight')).toBe(true);

    // 4. End-to-end buildTraceFromExtract reads waves.jsonl and summary.json visibility_verified
    const dir = mkdtempSync(join(tmpdir(), 'trace-v5-extract-'));
    try {
      const traceDir = join(dir, 'trace');
      mkdirSync(traceDir, { recursive: true });
      writeFileSync(join(traceDir, 'states.jsonl'), `${[
        JSON.stringify(heroState(0, 'axe', 2, 0, { xp: 0, reliable_gold: 600, unreliable_gold: 0, visible_enemy: false })),
        JSON.stringify(heroState(60, 'axe', 2, 0, { xp: 500, reliable_gold: 700, unreliable_gold: 200, visible_enemy: true })),
        JSON.stringify(heroState(0, 'lina', 3, 5, { xp: 0, reliable_gold: 600, unreliable_gold: 0, visible_enemy: false })),
        JSON.stringify(heroState(60, 'lina', 3, 5, { xp: 400, reliable_gold: 650, unreliable_gold: 100, visible_enemy: false })),
      ].join('\n')}\n`);
      writeFileSync(join(traceDir, 'events.jsonl'), '\n');
      writeFileSync(join(traceDir, 'waves.jsonl'), `${JSON.stringify({ t: 60, lane: 'mid', radiant: { x: 0, y: 0, count: 4 }, dire: { x: 50, y: 50, count: 4 } })}\n`);

      // Without summary.json visibility_verified -> visible_enemy omitted!
      const trNoVerify: any = await buildTraceFromExtract(dir, { match_id: 1001 });
      expect(trNoVerify.build).toBe(TRACE_BUILD_VERSION);
      expect(trNoVerify.waves.mid[60]).toEqual([[0, 0, 4], [50, 50, 4]]);
      expect(trNoVerify.states[0].xp[60]).toBe(500);
      expect(trNoVerify.states[0].reliable_gold[60]).toBe(700);
      expect(trNoVerify.states[0].unreliable_gold[60]).toBe(200);
      expect(trNoVerify.states[0].visible_enemy).toBeUndefined();

      // With summary.json { visibility_verified: true } -> visible_enemy kept!
      writeFileSync(join(traceDir, 'summary.json'), JSON.stringify({ visibility_verified: true }));
      const trVerified: any = await buildTraceFromExtract(dir, { match_id: 1001 });
      expect(trVerified.source.visibility_verified).toBe(true);
      expect(trVerified.states[0].visible_enemy[60]).toBe(1);
      expect(trVerified.states[0].visible_enemy[0]).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
