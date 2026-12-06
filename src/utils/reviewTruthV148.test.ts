import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createTraceBuilder, linkHeroNames } from '../../packages/review-engine/src/trace/build.js';
import { wardReport } from '../../lib/agent/wardReport.js';
import { fightReport } from '../../lib/agent/fightReport.js';
import { fightOverview } from '../../lib/agent/fightOverview.js';
import { buildMatchBrief } from '../../lib/agent/matchBrief.js';
import { reviewToolkit, nameHeroes } from '../../lib/agent/review/toolkit.js';
import { allBracketsItemsFor } from '../../lib/data/reference/bracketItems.js';
import { buildCheck } from '../../lib/agent/situation/buildCheck.js';
import { proItemChoices } from '../../lib/agent/knowledgeTools.js';
import { checkupForHero } from '../../lib/agent/benchmarks.js';
import {
  actionsOf,
  blueprintOf,
  bracketScopeContradictions,
  distanceRulerAdvice,
  englishWords,
  itemOrderContradictions,
  malformedFragments,
  mechanicsContradictions,
  planOf,
  tempoCheckOf,
  verifyReview,
} from '../../lib/agent/review/verify.js';
import { runDeepReview } from '../../lib/agent/review/run.js';
import { applyTranslation, extractTranslatable } from '../../lib/agent/review/translate.js';
import { checkedPart } from '../../lib/agent/chat.js';
import { shapeReview } from '../../lib/agent/replayTool.js';
import { reviewTexts, rubricOf } from '../../lib/agent/evalReview.js';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createAgentService, createFileTraceStore } from '../../lib/agent/service.js';
import { DEEP_REVIEW_PROMPT_VERSION, DEEP_REVIEW_SCHEMA } from '../../lib/agent/review/schema.js';
import { patchData } from '../../lib/agent/patchData.js';

const trace9100 = linkHeroNames(
  JSON.parse(
    gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString(),
  ),
);
const match9100 = JSON.parse(
  readFileSync(new URL('../fixtures/agent/match9100904020.scoreboard.json', import.meta.url), 'utf8'),
);

function makeWardTrace({ wards, uses, kills }: { wards: any[]; uses: any[]; kills?: any[] }) {
  const heroes = [
    ['primal_beast', 2],
    ['sniper', 2],
    ['monkey_king', 3],
    ['witch_doctor', 3],
  ].map(([key, team], i) => ({ key, npc: `npc_dota_hero_${key}`, team, player_index: i }));
  const names = [...heroes.map((h) => h.npc), 'item_ward_observer', 'item_ward_sentry'];
  const n = (s: string) => names.indexOf(s);
  return {
    t0: 0,
    n: 2000,
    heroes,
    names,
    item_uses: uses.map(([t, hero, item]) => [t, n(`npc_dota_hero_${hero}`), n(item), 0]),
    wards,
    ...(kills !== undefined
      ? { creep_kills: kills.map(([t, hero, kind]) => [t, n(`npc_dota_hero_${hero}`), kind, null, null]) }
      : {}),
  };
}

const heroState = (t: number, hero: string, team: number, slot: number, extra: Record<string, any> = {}) => ({
  entity_kind: 'real_hero',
  t,
  hero,
  team,
  player_index: slot,
  x: 0,
  y: 0,
  hp: 1500,
  max_hp: 1800,
  mana: 500,
  level: 12,
  life_state: 0,
  abilities: [],
  items: [],
  controls: {},
  ...extra,
});

describe('PR 1 (v148) Step 1 — Tool truth fixes', () => {
  it('wardReport & buildTrace preserve null uncertainty on ambiguous full-lifespan wards while catching summon & hero kills', () => {
    // Reproduces 9121044324 Primal Beast: 2 observers living 359s & 370s with hp===0 (flag 1) and no enemy hero ward kills ->
    // NEVER falsely dewarded, AND NEVER falsely confirmed expired (a summon kill could be absent from creep_kills): stay null + explicit gap.
    const tAmbig = makeWardTrace({
      uses: [
        [600, 'primal_beast', 'item_ward_observer'],
        [1200, 'primal_beast', 'item_ward_observer'],
      ],
      wards: [
        [600, 959, 2, 'o', 0, 0, 1],
        [1200, 1570, 2, 'o', 500, 500, 1],
      ],
      kills: [],
    });
    const rAmbig: any = wardReport(tAmbig, { hero: 'primal_beast' });
    expect(rAmbig.dewarded_count).toBeNull();
    expect(rAmbig.expired_count).toBeNull();
    expect(rAmbig.placements.every((p: any) => p.dewarded === null)).toBe(true);
    expect(rAmbig.gaps).toContainEqual({
      topic: 'ward_dewarded',
      reason: 'full_lifespan_ward_expiry_or_non_hero_kill_ambiguous',
      count: 2,
    });

    // Confirmed hp > 0 expiry (flag 0) -> expired_count: 1, dewarded: false.
    const tConfirmedExp = makeWardTrace({
      uses: [[600, 'primal_beast', 'item_ward_observer']],
      wards: [[600, 960, 2, 'o', 0, 0, 0]],
      kills: [],
    });
    const rConfirmedExp: any = wardReport(tConfirmedExp, { hero: 'primal_beast' });
    expect(rConfirmedExp.dewarded_count).toBe(0);
    expect(rConfirmedExp.expired_count).toBe(1);
    expect(rConfirmedExp.placements[0].dewarded).toBe(false);

    // Real early deward (70s) + last-second enemy hero deward (359s WITH matching enemy 'o' kill within 2.5s) -> both dewarded.
    const tDewarded = makeWardTrace({
      uses: [
        [300, 'primal_beast', 'item_ward_observer'],
        [600, 'primal_beast', 'item_ward_observer'],
      ],
      wards: [
        [300, 370, 2, 'o', 0, 0, 1],
        [600, 959, 2, 'o', 500, 500, 1],
      ],
      kills: [[958.5, 'witch_doctor', 'o']],
    });
    const rDew: any = wardReport(tDewarded, { hero: 'primal_beast' });
    expect(rDew.dewarded_count).toBe(2);
    expect(rDew.expired_count).toBe(0);

    // Unknown != false: full-lifespan ward with hp===0 and missing creep_kills stays null + explicit gap.
    const tBlank = makeWardTrace({
      uses: [[600, 'primal_beast', 'item_ward_observer']],
      wards: [[600, 959, 2, 'o', 0, 0, 1]],
    });
    const rBlank: any = wardReport(tBlank, { hero: 'primal_beast' });
    expect(rBlank.dewarded_count).toBeNull();
    expect(rBlank.expired_count).toBeNull();
    expect(rBlank.placements[0].dewarded).toBeNull();
    expect(rBlank.gaps.some((g: any) => g.topic === 'ward_dewarded')).toBe(true);

    // Trace builder: boar (non-hero summon) killing a 355s observer keeps dewarded = 1 (never 0);
    // unmatched 360s hp===0 expiry writes null (never false 0 or 1); hp > 0 writes 0.
    const wb = createTraceBuilder();
    wb.addState(heroState(0, 'primal_beast', 2, 0));
    wb.addState(heroState(400, 'primal_beast', 2, 0));
    wb.addState(heroState(0, 'beastmaster', 3, 5));
    wb.addState(heroState(400, 'beastmaster', 3, 5));
    wb.addEvent({
      type: 'DOTA_COMBATLOG_ITEM',
      t: 10.0,
      attacker: 'npc_dota_hero_primal_beast',
      attacker_hero: true,
      attacker_illusion: false,
      inflictor: 'item_ward_observer',
    }, 1);
    wb.addWard({ entity_id: 'w_boar', event: 'created', t: 10, team: 2, kind: 'observer', x: 0, y: 0 });
    wb.addWard({ entity_id: 'w_boar', event: 'deleted', t: 365, hp: 0 });
    wb.addEvent({
      type: 'DOTA_COMBATLOG_DEATH',
      t: 365,
      target: 'npc_dota_observer_wards',
      target_hero: false,
      target_team: 2,
      attacker: 'npc_dota_beastmaster_boar_4',
      attacker_hero: false,
      attacker_team: 3,
    }, 2);
    wb.addWard({ entity_id: 'w_nat0', event: 'created', t: 20, team: 2, kind: 'observer', x: 100, y: 100 });
    wb.addWard({ entity_id: 'w_nat0', event: 'deleted', t: 380, hp: 0 });
    wb.addWard({ entity_id: 'w_nat100', event: 'created', t: 30, team: 2, kind: 'observer', x: 200, y: 200 });
    wb.addWard({ entity_id: 'w_nat100', event: 'deleted', t: 390, hp: 100 });
    const built = linkHeroNames(wb.finish({ match_id: 9121044324 }));
    expect(built.source?.ward_deward_verified).toBe(true);
    expect(built.wards.map((w: any) => w[6])).toEqual([1, null, 0]);
    // End-to-end builder -> wardReport preserves the confirmed Boar summon deward!
    const rBoar: any = wardReport(built, { hero: 'primal_beast' });
    expect(rBoar.dewarded_count).toBe(1);
    expect(rBoar.expired_count).toBe(0);
    expect(rBoar.placements[0].dewarded).toBe(true);
  });

  it('fightReport excludes item_chipped_vest and necrolyte_heartstopper_aura from opener/initiator and sets factual contact_role', () => {
    const b = createTraceBuilder();
    for (let t = 1000; t <= 1030; t += 1) {
      b.addState(heroState(t, 'primal_beast', 2, 0, { x: 0, y: 0 }));
      b.addState(heroState(t, 'sniper', 2, 1, { x: 1400, y: 0 }));
      b.addState(heroState(t, 'monkey_king', 3, 5, { x: 150, y: 0, life_state: t >= 1015 ? 2 : 0 }));
      b.addState(heroState(t, 'necrolyte', 3, 6, { x: 200, y: 0, life_state: t >= 1018 ? 2 : 0 }));
      b.addState(heroState(t, 'witch_doctor', 3, 7, { x: 250, y: 0, life_state: t >= 1020 ? 2 : 0 }));
    }
    // Passive aura / chipped vest damage BEFORE real engagement must be ignored for opener/initiator.
    b.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 1008, attacker: 'npc_dota_hero_necrolyte', attacker_hero: true, target: 'npc_dota_hero_primal_beast', target_hero: true, inflictor: 'necrolyte_heartstopper_aura', value: 40 }, 1);
    b.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 1009, attacker: 'npc_dota_hero_primal_beast', attacker_hero: true, target: 'npc_dota_hero_monkey_king', target_hero: true, inflictor: 'item_chipped_vest', value: 30 }, 2);
    // Monkey King genuinely opens the fight on Primal Beast at 1010.
    b.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 1010, attacker: 'npc_dota_hero_monkey_king', attacker_hero: true, target: 'npc_dota_hero_primal_beast', target_hero: true, inflictor: 'monkey_king_boundless_strike', value: 450 }, 3);
    // Primal Beast counter-engages at 1012 and Radiant wins the fight 3-0.
    b.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 1012, attacker: 'npc_dota_hero_primal_beast', attacker_hero: true, target: 'npc_dota_hero_monkey_king', target_hero: true, inflictor: 'primal_beast_onslaught', value: 500 }, 4);
    b.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 1014, attacker: 'npc_dota_hero_sniper', attacker_hero: true, target: 'npc_dota_hero_necrolyte', target_hero: true, value: 500 }, 5);
    b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 1015, attacker: 'npc_dota_hero_primal_beast', attacker_hero: true, target: 'npc_dota_hero_monkey_king', target_hero: true }, 6);
    b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 1018, attacker: 'npc_dota_hero_sniper', attacker_hero: true, target: 'npc_dota_hero_necrolyte', target_hero: true }, 7);
    b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 1020, attacker: 'npc_dota_hero_primal_beast', attacker_hero: true, target: 'npc_dota_hero_witch_doctor', target_hero: true }, 8);

    const tr = b.finish({ match_id: 9121044324 });
    const full: any = fightReport(tr, { hero: 'primal_beast' });
    expect(full.fights).toHaveLength(1);
    const f = full.fights[0];
    expect(f.opener).toMatchObject({ side: 'enemy', hero: 'monkey_king', by: 'monkey_king_boundless_strike' });
    expect(f.my_team.initiation_gap).toMatchObject({
      initiator: 'primal_beast',
      opened_fight: false,
      contact_role: 'caught_or_countered',
      first_action_by: 'primal_beast_onslaught',
    });
    const ov: any = fightOverview(full);
    expect(ov.fights[0].my_team.initiation_gap.contact_role).toBe('caught_or_countered');
  });

  it('preserves stash/backpack assembly & component_for in item_analysis and keeps match_brief compact with economy rank', () => {
    const tMod = JSON.parse(JSON.stringify(trace9100));
    const bmIdx = tMod.heroes.findIndex((h: any) => h.key === 'beastmaster');
    const bmNpcIdx = tMod.names.indexOf(tMod.heroes[bmIdx].npc);
    const ensureName = (s: string) => {
      const i = tMod.names.indexOf(s);
      if (i >= 0) return i;
      tMod.names.push(s);
      return tMod.names.length - 1;
    };
    const mhIdx = ensureName('item_mithril_hammer');
    const bkbIdx = ensureName('item_black_king_bar');
    // Inject a classic 6-slot stash assembly: mithril_hammer bought at 1500, sat in stash [1500, 1758], held briefly, then upgraded into BKB at 1760.
    tMod.purchases = Array.isArray(tMod.purchases) ? [...tMod.purchases] : [];
    tMod.purchases.push([1500, bmNpcIdx, mhIdx], [1760, bmNpcIdx, bkbIdx]);
    tMod.items[bmIdx].item_mithril_hammer = { held: [[1758, 1760]], cd: [] };
    tMod.items[bmIdx].item_black_king_bar = { held: [[1760, tMod.t0 + tMod.n - 1]], cd: [] };
    tMod.stash_items = Array.isArray(tMod.stash_items) ? tMod.stash_items : tMod.heroes.map(() => ({}));
    tMod.stash_items[bmIdx] = { ...(tMod.stash_items[bmIdx] ?? {}), item_mithril_hammer: [[1500, 1758]] };

    const kit: any = reviewToolkit({ trace: tMod, hero: 'beastmaster', lang: 'zh', match: match9100 });
    const itemRes: any = kit.runTool('item_analysis', { hero: 'beastmaster', mode: 'full' });
    const mh = itemRes.item_timeline.items.find((i: any) => i.item === 'mithril_hammer');
    expect(mh).toBeTruthy();
    expect(mh.seen_in_stash_before_held).toBe(true);
    expect(mh.component_for).toBe('black_king_bar');

    // matchBrief stays < 5000 bytes, surfaces my_economy_rank, and skips stash component delays.
    const brief: any = buildMatchBrief(tMod, 'beastmaster', { lang: 'zh', match: match9100 });
    expect(JSON.stringify(brief).length).toBeLessThan(5000);
    expect(brief.my_economy_rank).toMatchObject({
      gpm: expect.any(Number),
      team_gpm_rank: expect.any(Number),
      match_gpm_rank: expect.any(Number),
    });
    const mhBrief = (brief.first_big_items ?? []).find((x: any) => x.item === 'mithril_hammer');
    expect(mhBrief?.delivery_delay_seconds).toBeUndefined();

    // Unknown != false: blanking match players omits my_economy_rank without guessing 0.
    const briefNoMatch: any = buildMatchBrief(tMod, 'beastmaster', { lang: 'zh', match: null });
    expect(briefNoMatch.my_economy_rank).toBeUndefined();
  });
});

describe('PR 1 (v148) Step 2 — 7.42a STRATZ all-bracket fallback, own-hero kit upgrades & benchmark timings', () => {
  const pd742a = patchData('7.42a');

  it('allBracketsItemsFor pools hg/ca/la/di STRATZ items and surfaces in build_check, pro_item_choices & checkupForHero for anonymous matches', () => {
    // Primal Beast hero_id = 137 on 7.42a Pos 3
    const pooled: any = allBracketsItemsFor(137, { pos: 3, kind: 'core' }, pd742a);
    expect(pooled.result).toBeTruthy();
    expect(pooled.result.bracket).toBe('all');
    expect(pooled.result.scope).toBe('all_brackets_combined');
    expect(pooled.result.public_games).toBeGreaterThan(1000);
    expect(pooled.result.items.length).toBeGreaterThanOrEqual(4);
    expect(pooled.result.items.some((x: any) => x.item === 'blink' || x.item === 'black_king_bar')).toBe(true);

    // Codex P1: items censored (<25 buys) in some brackets (e.g. Chen pos 4 Rod of Atos) are omitted with an explicit gap,
    // never summed as partial counts against the all-brackets game denominator.
    const chenPos4: any = allBracketsItemsFor(66, { pos: 4, kind: 'support' }, pd742a);
    expect(chenPos4.result).toBeTruthy();
    expect(chenPos4.result.items.some((x: any) => x.item === 'rod_of_atos')).toBe(false);
    expect(chenPos4.result.items.some((x: any) => x.item === 'vladmir')).toBe(true);
    expect(chenPos4.gaps.some((g: any) => g.topic === 'all_brackets_items_censored' && g.omitted_count > 0)).toBe(true);

    // Unknown != false: missing hero id or role returns null + gap.
    const missing = allBracketsItemsFor(null as any, { pos: null, kind: null } as any, pd742a);
    expect(missing.result).toBeNull();
    expect(missing.gaps.length).toBeGreaterThan(0);

    // Anonymous match (no rank_tier): most_built_in_this_bracket stays null + existing rank_bracket_items gap, while public_items_all_brackets provides Top 6 STRATZ context!
    const anonMatch = { ...match9100, players: match9100.players.map((p: any) => ({ ...p, rank_tier: null })) };
    const build: any = buildCheck(trace9100, { hero: 'beastmaster' }, { lang: 'zh', match: anonMatch });
    expect(build.most_built_in_this_bracket).toBeNull();
    expect(build.gaps.some((g: any) => g.topic === 'rank_bracket_items')).toBe(true);
    expect(build.public_items_all_brackets).toMatchObject({
      bracket: 'all',
      scope: 'all_brackets_combined',
      source: 'STRATZ',
    });
    expect(build.public_items_all_brackets.items.length).toBeGreaterThanOrEqual(3);
    expect(build.public_items_all_brackets.items.length).toBeLessThanOrEqual(6);

    const pro: any = proItemChoices(trace9100, { hero: 'beastmaster' }, { lang: 'zh', match: anonMatch });
    expect(pro.public_items_in_this_bracket).toBeNull();
    expect(pro.public_items_all_brackets?.scope).toBe('all_brackets_combined');

    // counter_mechanics recommended_items are structured objects carrying active_mechanics (not bare name strings).
    const firstKiller = (build.answers_to_top_killers ?? []).find((k: any) => Array.isArray(k.counter_mechanics) && k.counter_mechanics.length);
    if (firstKiller) {
      const rec = firstKiller.counter_mechanics[0].recommended_items?.[0];
      if (rec) {
        expect(typeof rec).toBe('object');
        expect(typeof rec.item).toBe('string');
        expect(typeof rec.name).toBe('string');
      }
    }

    // checkupForHero (`benchmark:<hero>`) always carries player_item_timings_vs_stratz even when cohorts has 0 rows!
    const checkup: any = checkupForHero(trace9100, { hero: 'beastmaster' }, { match: anonMatch });
    expect(checkup.player_item_timings_vs_stratz).toMatchObject({
      scope: 'all_brackets',
      bracket: 'all',
      source: 'STRATZ',
    });
    expect(checkup.player_item_timings_vs_stratz.public_games).toBeGreaterThan(100);
    expect(Array.isArray(checkup.player_item_timings_vs_stratz.matched_built)).toBe(true);
    expect(Array.isArray(checkup.player_item_timings_vs_stratz.notable_unbuilt)).toBe(true);
    // Codex P1: never invent a scalar delta_minutes by averaging median_minute_range endpoints.
    for (const row of checkup.player_item_timings_vs_stratz.matched_built) {
      if (row.median_minute == null && Array.isArray(row.median_minute_range)) {
        expect(row.delta_minutes).toBeUndefined();
      } else if (Number.isInteger(row.median_minute)) {
        expect(typeof row.delta_minutes).toBe('number');
      }
    }

    // Unknown != false: blanking trace.items or player inventory omits player_item_timings_vs_stratz (never invents notable_unbuilt) and emits a gap.
    const noItemsTrace: any = { ...trace9100, items: undefined };
    const checkupNoItems: any = checkupForHero(noItemsTrace, { hero: 'beastmaster' }, { match: anonMatch });
    expect(checkupNoItems.player_item_timings_vs_stratz).toBeUndefined();
    expect(checkupNoItems.gaps).toContainEqual({
      topic: 'player_item_timings_vs_stratz',
      reason: 'player_inventory_missing_in_trace',
    });
    const emptyInvTrace: any = {
      ...trace9100,
      items: trace9100.items.map((inv: any, idx: number) => (trace9100.heroes[idx]?.key === 'beastmaster' ? {} : inv)),
    };
    const checkupEmptyInv: any = checkupForHero(emptyInvTrace, { hero: 'beastmaster' }, { match: anonMatch });
    expect(checkupEmptyInv.player_item_timings_vs_stratz).toBeUndefined();
    expect(checkupEmptyInv.gaps).toContainEqual({
      topic: 'player_item_timings_vs_stratz',
      reason: 'player_inventory_missing_in_trace',
    });
  });

  it('buildCheck surfaces my_hero_kit_upgrades with readable descriptions when player Scepter/Shard intersects enemy passives or channels', () => {
    const tPb = JSON.parse(JSON.stringify(trace9100));
    const replaceHero = (oldKey: string, newKey: string) => {
      const h = tPb.heroes.find((x: any) => x.key === oldKey);
      if (!h) return;
      const oldNpc = h.npc;
      const newNpc = `npc_dota_hero_${newKey}`;
      h.key = newKey;
      h.npc = newNpc;
      const idx = tPb.names.indexOf(oldNpc);
      if (idx >= 0) tPb.names[idx] = newNpc;
    };
    const bmTeam = tPb.heroes.find((x: any) => x.key === 'beastmaster')?.team;
    const enemyKeys = tPb.heroes.filter((x: any) => x.team !== bmTeam).map((x: any) => x.key);
    replaceHero('beastmaster', 'primal_beast');
    replaceHero(enemyKeys[0], 'monkey_king');
    replaceHero(enemyKeys[1], 'necrolyte');
    replaceHero(enemyKeys[2], 'witch_doctor');
    tPb.patch = '7.42a';
    const b: any = buildCheck(tPb, { hero: 'primal_beast' }, { lang: 'zh' });
    expect(b.my_hero_kit_upgrades).toBeTruthy();
    expect(b.my_hero_kit_upgrades.scepter).toMatchObject({
      item: 'ultimate_scepter',
      mechanics: expect.arrayContaining(['applies_break']),
    });
    expect(b.my_hero_kit_upgrades.scepter.summary?.[0]).toBeTruthy();
    expect(b.my_hero_kit_upgrades.scepter.summary?.[0]).not.toContain('[object Object]');
    expect(b.my_hero_kit_upgrades.scepter.matches_enemies?.enemy_breakable_passives?.some((m: any) => m.enemy === 'monkey_king' || m.enemy === 'necrolyte')).toBe(true);
    expect(b.my_hero_kit_upgrades.shard).toMatchObject({
      item: 'aghanims_shard',
      mechanics: expect.arrayContaining(['grants_stun']),
    });
    expect(b.my_hero_kit_upgrades.shard.summary?.[0]).toBeTruthy();
    expect(b.my_hero_kit_upgrades.shard.summary?.[0]).not.toContain('[object Object]');
    expect(b.my_hero_kit_upgrades.shard.matches_enemies?.enemy_channeling_threats).toContain('witch_doctor');

    // Codex P1: distinguish self/ally dispels from enemy purges (Huskar Shard self-dispel != Necrophos Ghost Shroud purge;
    // Sven Scepter enemy-targeted Storm Hammer dispel IS an enemy purge).
    const makePairTrace = (myKey: string, foeKey: string) => {
      const tr = JSON.parse(JSON.stringify(trace9100));
      const rep = (oldK: string, newK: string) => {
        const h = tr.heroes.find((x: any) => x.key === oldK);
        if (!h) return;
        const oldNpc = h.npc;
        h.key = newK;
        h.npc = `npc_dota_hero_${newK}`;
        const idx = tr.names.indexOf(oldNpc);
        if (idx >= 0) tr.names[idx] = h.npc;
      };
      const myTeam = tr.heroes.find((x: any) => x.key === 'beastmaster')?.team;
      const foe0 = tr.heroes.find((x: any) => x.team !== myTeam)?.key;
      rep('beastmaster', myKey);
      if (foe0) rep(foe0, foeKey);
      tr.patch = '7.42a';
      return tr;
    };
    const huskarBuild: any = buildCheck(makePairTrace('huskar', 'necrolyte'), { hero: 'huskar' }, { lang: 'en' });
    expect(huskarBuild.my_hero_kit_upgrades?.shard?.mechanics).toContain('applies_self_or_ally_dispel');
    expect(huskarBuild.my_hero_kit_upgrades?.shard?.mechanics).not.toContain('applies_enemy_dispel');
    expect(huskarBuild.my_hero_kit_upgrades?.shard?.matches_enemies?.enemy_dispellable_buffs).toBeUndefined();

    const svenBuild: any = buildCheck(makePairTrace('sven', 'necrolyte'), { hero: 'sven' }, { lang: 'en' });
    expect(svenBuild.my_hero_kit_upgrades?.scepter?.mechanics).toContain('applies_enemy_dispel');
    expect(svenBuild.my_hero_kit_upgrades?.scepter?.matches_enemies?.enemy_dispellable_buffs?.some((m: any) => m.enemy === 'necrolyte')).toBe(true);
  });
});

describe('PR 1 (v148) Step 3 — Verifier guards, structured actions/tempo_check, translation & compatibility', () => {
  it('mechanicsContradictions binds immunity claims to the clause & subject item without blaming an earlier item', () => {
    expect(mechanicsContradictions('天堂之戟可对减益免疫单位施放，用来打断大圣。')).not.toEqual([]);
    expect(mechanicsContradictions('Heaven\'s Halberd pierces Debuff Immunity against Monkey King.')).not.toEqual([]);
    expect(mechanicsContradictions('Heaven\'s Halberd disarms and pierces BKB.')).not.toEqual([]);
    expect(mechanicsContradictions('天堂之戟在对方开BKB时可穿透减益免疫。')).not.toEqual([]);
    expect(mechanicsContradictions('天堂之戟无法对减益免疫单位施放，需要等大圣 BKB 结束。')).toEqual([]);
    expect(mechanicsContradictions('Halberd cannot be cast on BKB targets.')).toEqual([]);
    expect(mechanicsContradictions('深渊之刃可无视减益免疫控住开启 BKB 的大圣。')).toEqual([]);
    // Multi-item clauses: do NOT attribute the second item's BKB-pierce to the first item!
    expect(mechanicsContradictions('Use Heaven\'s Halberd first, then Abyssal Blade pierces BKB.')).toEqual([]);
    expect(mechanicsContradictions('Build Heaven\'s Halberd into Abyssal Blade which pierces BKB.')).toEqual([]);
    expect(mechanicsContradictions('先用天堂之戟，再接深渊之刃无视减益免疫。')).toEqual([]);
  });

  it('itemOrderContradictions flags false historical purchase-order claims while allowing forward-looking recommendations', () => {
    const heldMap = new Map([
      ['black_king_bar', { t: 1899, clock: '31:39' }],
      ['reaver', { t: 2291, clock: '38:11' }],
      ['heart', { t: 2514, clock: '41:54' }],
    ]);
    // Reproduces 9121044324 live hallucination: claiming Reaver / Heart came BEFORE BKB in this game.
    expect(itemOrderContradictions('别再让掠夺者之斧、恐鳌之心插到黑皇杖前面。', heldMap).length).toBeGreaterThanOrEqual(1);
    expect(itemOrderContradictions('你先出了恐鳌之心再出黑皇杖。', heldMap).length).toBeGreaterThanOrEqual(1);
    expect(itemOrderContradictions('你在黑皇杖之前先出了恐鳌之心。', heldMap).length).toBeGreaterThanOrEqual(1);
    expect(itemOrderContradictions('You bought Heart before Black King Bar.', heldMap).length).toBeGreaterThanOrEqual(1);
    expect(itemOrderContradictions('Stop building Heart before Black King Bar.', heldMap).length).toBeGreaterThanOrEqual(1);
    // Forward-looking or counterfactual recommendations MUST pass cleanly (model judges build advice).
    expect(itemOrderContradictions('Next game, buy Heart before Black King Bar.', heldMap)).toEqual([]);
    expect(itemOrderContradictions('Do not build Heart before Black King Bar.', heldMap)).toEqual([]);
    expect(itemOrderContradictions('You should have bought Heart before Black King Bar.', heldMap)).toEqual([]);
    expect(itemOrderContradictions('下局建议先出恐鳌之心再补黑皇杖。', heldMap)).toEqual([]);
    expect(itemOrderContradictions('下局不要把恐鳌之心放到黑皇杖前面。', heldMap)).toEqual([]);
    expect(itemOrderContradictions('如果先出了恐鳌之心再出黑皇杖会更好。', heldMap)).toEqual([]);
    // Negated historical assertions must pass cleanly (never flip polarity).
    expect(itemOrderContradictions('You never bought Heart of Tarrasque before Black King Bar.', heldMap)).toEqual([]);
    expect(itemOrderContradictions('You had not bought Heart before Black King Bar.', heldMap)).toEqual([]);
    expect(itemOrderContradictions('你从未在黑皇杖之前先出了恐鳌之心。', heldMap)).toEqual([]);
    expect(itemOrderContradictions('你并没有先出了恐鳌之心再出黑皇杖。', heldMap)).toEqual([]);
    // Codex P1: respect first_purchased vs first_held when delivery order differed from purchase order.
    const delayedHeldMap = new Map([
      ['black_king_bar', { t: 1200, purchasedT: 1200, clock: '20:00' }],
      ['heart', { t: 1800, purchasedT: 900, clock: '30:00' }],
    ]);
    expect(itemOrderContradictions('You bought Heart of Tarrasque before Black King Bar.', delayedHeldMap)).toEqual([]);
    // True chronological order passes cleanly.
    expect(itemOrderContradictions('你先做出黑皇杖，之后才补了恐鳌之心。', heldMap)).toEqual([]);
    // Subject-scoped: claims about another hero (ally or enemy) are NOT checked against the player's timeline!
    const heroOpts = { playerHero: 'axe', heroNames: { axe: '斧王', sven: '斯温' } };
    expect(itemOrderContradictions('Sven bought Heart before Black King Bar.', heldMap, heroOpts)).toEqual([]);
    expect(itemOrderContradictions('斯温先出了恐鳌之心再出黑皇杖。', heldMap, heroOpts)).toEqual([]);
    expect(itemOrderContradictions('敌方在黑皇杖之前先出了恐鳌之心。', heldMap, heroOpts)).toEqual([]);
    expect(itemOrderContradictions('Axe bought Heart before Black King Bar.', heldMap, heroOpts).length).toBeGreaterThanOrEqual(1);
    expect(itemOrderContradictions('斧王先出了恐鳌之心再出黑皇杖。', heldMap, heroOpts).length).toBeGreaterThanOrEqual(1);
    expect(itemOrderContradictions('Sven bought BKB, and you bought Heart before Black King Bar.', heldMap, heroOpts).length).toBeGreaterThanOrEqual(1);
  });

  it('malformedFragments catches broken parenthetical fragments like 到手（3）之前 and BKB (3) before', () => {
    expect(malformedFragments('黑皇杖到手（3）之前团战站位过深。').length).toBeGreaterThanOrEqual(1);
    expect(malformedFragments('BKB (3) before fighting.').length).toBeGreaterThanOrEqual(1);
    expect(malformedFragments('黑皇杖 31:39 到手之前先围绕队友打。')).toEqual([]);
  });

  it('end-to-end v149 review ships cleanly via tempo_check + structured actions + teamfight_steps across verify, run, translate, chat, shapeReview & service', async () => {
    const kit: any = reviewToolkit({ trace: trace9100, hero: 'beastmaster', lang: 'zh', match: match9100 });
    const audit = kit.runTool('ability_audit', { hero: 'beastmaster', ability: 'primal_roar' });
    const fights = kit.runTool('fight_report', { hero: 'beastmaster' });
    const tempo = kit.runTool('economy_and_tempo', { hero: 'beastmaster' });
    const v149Payload = {
      verdict: '这局 27:27 咆哮交得过早，错过了压制幻影刺客黑皇杖的关键窗口。',
      highlights: [
        { title: '27:27 命中目标', detail: '27:27 原始咆哮直接命中了目标。', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 施放原始咆哮。' }] },
      ],
      findings: [
        {
          title: '原始咆哮未留给幻影刺客开黑皇杖的窗口',
          claim: '27:27 提前交掉原始咆哮后，后续团战缺少无视减益免疫的先手控制。',
          actions: [
            {
              when: '小地图看到敌方核心开启黑皇杖进场时',
              do: '把原始咆哮留给开启黑皇杖的幻影刺客，并提前补出闪烁匕首找侧翼角度',
              why: '原始咆哮无视减益免疫，能直接打断敌方核心的黑皇杖输出窗口',
              items: ['blink', 'black_king_bar', 'not_a_real_item'],
            },
          ],
          evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 施放原始咆哮。' }],
        },
      ],
      draft_blueprint: {
        our_strengths: '兽王拥有无视减益免疫的强点控。',
        our_weaknesses: '缺少持续远程反手。',
        win_condition: '围绕原始咆哮和召唤物在中期压缩地图。',
        my_team_roles: [{ hero: 'beastmaster', job: '留咆哮给敌方开黑皇杖的核心。' }],
        enemy_roles: [{ hero: 'phantom_assassin', job: '开启黑皇杖切入后排。' }],
        teamfight_steps: [
          '开团前站侧翼等待敌方核心露头。',
          '敌方核心开黑皇杖后立刻交原始咆哮集火。',
        ],
      },
      game_plan: {
        main_reason: 'your_play',
        why: '中期核心团战控制目标选择偏急。',
        tempo_check: [
          {
            phase: 'early',
            should: '对线期稳住补刀并尽快补出关键装。',
            actual: '前期正常发育过渡。',
            evidence: [{ refs: ['tempo:beastmaster'], fact: '前期节奏平稳过渡。' }],
          },
          {
            phase: 'mid',
            should: '围绕原始咆哮针对敌方核心黑皇杖窗口打团。',
            actual: '27:27 施放原始咆哮后团战节奏受阻。',
            evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 施放原始咆哮。' }],
          },
        ],
      },
      blind_spots: ['录像不含双方战争迷雾视野。'],
    };

    const checked = verifyReview(v149Payload, [kit.context, audit, fights, tempo], [], { requireStructure: true, lang: 'zh' });
    expect(checked.problems.filter((p: any) => !p.soft)).toEqual([]);
    expect(checked.ok).toBe(true);

    const shippedActions = actionsOf(v149Payload.findings[0].actions, checked.problems, 0, new Set(Object.keys(kit.ctx.patchItems)));
    expect(shippedActions).toHaveLength(1);
    expect(shippedActions[0].items).toEqual(['blink', 'black_king_bar']);

    const shippedTempo = tempoCheckOf(v149Payload.game_plan.tempo_check, checked.problems, checked.refs);
    expect(shippedTempo).toHaveLength(2);
    expect(shippedTempo.map((r: any) => r.phase)).toEqual(['early', 'mid']);

    const shippedPlan = planOf(v149Payload.game_plan, checked.problems, checked.refs);
    expect(shippedPlan?.tempo_check).toHaveLength(2);

    const shippedBp = blueprintOf(v149Payload.draft_blueprint, checked.problems, { heroNames: kit.context.hero_names });
    expect(shippedBp?.teamfight_steps).toHaveLength(2);

    // runDeepReview accepts pure v149 review with tempo_check >= 2 as status: 'ok' (zero chapters field emitted)
    const steps = [
      {
        toolCalls: [
          { id: 'c1', name: 'ability_audit', args: { hero: 'beastmaster', ability: 'primal_roar' } },
          { id: 'c2', name: 'economy_and_tempo', args: { hero: 'beastmaster' } },
        ],
      },
      {
        toolCalls: [{ id: 's1', name: 'submit_review', args: v149Payload }],
      },
    ];
    let turn = 0;
    const ran: any = await runDeepReview({
      complete: async () => steps[turn++] ?? { text: '' },
      trace: trace9100,
      hero: 'beastmaster',
      lang: 'zh',
      match: match9100,
    });
    expect(ran.status).toBe('ok');
    expect(ran.review).not.toHaveProperty('chapters');
    expect(ran.review.findings[0]).not.toHaveProperty('fix');
    expect(ran.review.findings[0].actions).toHaveLength(1);
    expect(ran.review.findings[0].actions[0].items).toEqual(['blink', 'black_king_bar']);
    expect(ran.review.game_plan.tempo_check).toHaveLength(2);
    expect(ran.review.draft_blueprint).not.toHaveProperty('teamfight_plan');
    expect(ran.review.draft_blueprint.teamfight_steps).toHaveLength(2);

    // nameHeroes normalizes hero keys inside actions, tempo_check, and teamfight_steps while preserving action items
    const named: any = nameHeroes(
      {
        ...ran.review,
        findings: [{
          ...ran.review.findings[0],
          actions: [{ when: 'phantom_assassin 开黑皇杖', do: '用闪烁匕首切入', why: '克制 phantom_assassin', items: ['blink'] }],
        }],
        draft_blueprint: { ...ran.review.draft_blueprint, teamfight_steps: ['先控 phantom_assassin。', '再集火。'] },
      },
      { phantom_assassin: '幻影刺客' },
    );
    expect(named.findings[0].actions[0].when).toContain('幻影刺客');
    expect(named.findings[0].actions[0].items).toEqual(['blink']);
    expect(named.draft_blueprint.teamfight_steps[0]).toContain('幻影刺客');

    // extractTranslatable & applyTranslation round-trip actions, tempo_check, and teamfight_steps cleanly
    const ex: any = extractTranslatable(ran.review);
    expect(ex.findings[0].actions).toHaveLength(1);
    expect(ex.game_plan.tempo_check).toHaveLength(2);
    expect(ex.draft_blueprint.teamfight_steps).toHaveLength(2);
    const applied: any = applyTranslation(ran.review, {
      verdict: 'At 27:27 Roar was spent too early against Phantom Assassin BKB.',
      highlights: [{ title: '27:27 Roar hit', detail: 'Primal Roar hit at 27:27.', evidence: ['Primal Roar cast at 27:27.'] }],
      findings: [{
        title: 'Save Roar for PA BKB',
        claim: 'Spending Roar at 27:27 left no BKB-piercing lockdown.',
        actions: [{ when: 'Enemy core activates BKB', do: 'Hold Roar and Blink from flank', why: 'Pierces Debuff Immunity' }],
        evidence: ['Primal Roar cast at 27:27.'],
      }],
      draft_blueprint: {
        our_strengths: 'BKB-piercing disable.',
        our_weaknesses: 'Limited counter-initiation.',
        win_condition: 'Play around Roar midgame.',
        my_team_roles: ['Hold Roar for BKB core.'],
        enemy_roles: ['Jump backline with BKB.'],
        teamfight_steps: ['Wait on flank.', 'Roar enemy core on BKB.'],
      },
      game_plan: {
        why: 'Midgame target priority slipped.',
        tempo_check: [
          { should: 'Farm smoothly early.', actual: 'Clean laning transition.', evidence: ['Early tempo held steady.'] },
          { should: 'Hold Roar for BKB.', actual: 'Spent Roar at 27:27.', evidence: ['Primal Roar cast at 27:27.'] },
        ],
        evidence: [],
      },
      blind_spots: ['No fog-of-war vision data.'],
    }, 'en');
    expect(applied).not.toBeNull();
    expect(applied.findings[0].actions[0]).toEqual({
      when: 'Enemy core activates BKB',
      do: 'Hold Roar and Blink from flank',
      why: 'Pierces Debuff Immunity',
      items: ['blink', 'black_king_bar'],
    });
    expect(applied.game_plan.tempo_check[1].phase).toBe('mid');
    expect(applied.draft_blueprint.teamfight_steps).toEqual(['Wait on flank.', 'Roar enemy core on BKB.']);

    // checkedPart, shapeReview, and reviewTexts include pure v149 fields
    const part: any = checkedPart(ran.review);
    expect(part.game_plan.tempo_check).toHaveLength(2);
    expect(part.draft_blueprint.teamfight_steps).toHaveLength(2);

    const shaped: any = shapeReview('9100904020', 'beastmaster', 'zh', { review: ran.review });
    expect(shaped.findings[0].actions).toHaveLength(1);
    expect(shaped.game_plan.tempo_check).toHaveLength(2);
    expect(shaped.draft_blueprint.teamfight_steps).toHaveLength(2);

    const texts = reviewTexts(ran.review);
    expect(texts.some((t: any) => t.where === 'finding_action')).toBe(true);
    expect(texts.some((t: any) => t.where === 'plan_tempo')).toBe(true);
    expect(texts.some((t: any) => t.where === 'blueprint_step')).toBe(true);

    // rubricOf findingView reads structured actions prose & clocks directly.
    const rubric = {
      must_hit: [
        {
          id: 'blink_bkb_action',
          lead: true,
          terms: { zh: ['闪烁匕首'] },
          and_terms: { zh: ['无视减益免疫'] },
        },
      ],
      lead_any: ['blink_bkb_action'],
    };
    const scored: any = rubricOf(ran.review, rubric);
    expect(scored.hit_rate).toBe(1);
    expect(scored.must_hit[0].hit).toBe(true);
    expect(scored.lead_ok).toBe(true);

    // service.isCompatibleReview accepts canonical v149 review (tempo_check >= 2) and rejects legacy chapters-only payload without tempo_check.
    const tmpDir = mkdtempSync(join(tmpdir(), 'v149-svc-'));
    const svc: any = createAgentService({
      traces: createFileTraceStore(tmpDir),
      complete: async () => ({ text: '' }),
      model: 'test-model',
      reviewDir: tmpDir,
    });
    const v149Stored = { ...ran.review, schema: DEEP_REVIEW_SCHEMA, prompt_version: DEEP_REVIEW_PROMPT_VERSION, match_id: '9100904020', hero: 'beastmaster', lang: 'zh' };
    writeFileSync(
      join(tmpDir, `9100904020.beastmaster.p${DEEP_REVIEW_PROMPT_VERSION}.review.json`),
      JSON.stringify({ reviews: { zh: v149Stored }, primary_lang: 'zh', prompt_version: DEEP_REVIEW_PROMPT_VERSION }),
    );
    const v149Peek = await svc.peek('9100904020', 'beastmaster', 'zh');
    expect(v149Peek?.game_plan?.tempo_check).toHaveLength(2);
    expect(v149Peek).not.toHaveProperty('chapters');

    // Legacy chapters-only stored doc without tempo_check is rejected cleanly.
    const tmpDirOld = mkdtempSync(join(tmpdir(), 'v149-legacy-svc-'));
    const svcOld: any = createAgentService({
      traces: createFileTraceStore(tmpDirOld),
      complete: async () => ({ text: '' }),
      model: 'test-model',
      reviewDir: tmpDirOld,
    });
    const legacyOnly = { ...v149Stored, game_plan: { main_reason: 'your_play', why: 'old', evidence: [] }, chapters: [{ topic: 'midgame', title: 'Old', analysis: 'Old', evidence: [] }] };
    writeFileSync(
      join(tmpDirOld, `9100904020.beastmaster.p${DEEP_REVIEW_PROMPT_VERSION}.review.json`),
      JSON.stringify({ reviews: { zh: legacyOnly }, primary_lang: 'zh', prompt_version: DEEP_REVIEW_PROMPT_VERSION }),
    );
    const oldPeek = await svcOld.peek('9100904020', 'beastmaster', 'zh');
    expect(oldPeek).toBeNull();
  });

  it('v149 guards: bracketScopeContradictions, distanceRulerAdvice, bare English fragment in englishWords, and strict highlight/step structure', () => {
    // 1. bracketScopeContradictions: catches "同段位" / "this bracket" when bracket is unknown (all-brackets fallback),
    //    allows "全分段", negated disclaimers, and "同段位" when bracket IS known.
    const unknownBracketSources = [{
      ref: 'build:primal_beast',
      most_built_in_this_bracket: null,
      public_items_all_brackets: { bracket: 'all', scope: 'all_brackets_combined', public_games: 12000 },
      gaps: [{ topic: 'rank_bracket_items', reason: 'match_rank_bracket_unknown' }],
    }];
    expect(bracketScopeContradictions('同段位 3 号位獸中位 21 分钟出黑皇杖。', unknownBracketSources).length).toBeGreaterThanOrEqual(1);
    expect(bracketScopeContradictions('Players in this bracket finish BKB at 21:00.', unknownBracketSources).length).toBeGreaterThanOrEqual(1);
    expect(bracketScopeContradictions('全分段 3 号位獸中位 21 分钟出黑皇杖。', unknownBracketSources)).toEqual([]);
    expect(bracketScopeContradictions('本局未获取同段位数据，因此对比全分段统计。', unknownBracketSources)).toEqual([]);
    expect(bracketScopeContradictions('This match has unknown bracket, so we use all-brackets data.', unknownBracketSources)).toEqual([]);

    const knownBracketSources = [{
      ref: 'build:primal_beast',
      most_built_in_this_bracket: { bracket: 'divine_immortal', public_games: 4000 },
    }];
    expect(bracketScopeContradictions('同段位 3 号位獸中位 21 分钟出黑皇杖。', knownBracketSources)).toEqual([]);

    // Codex P1 regression (PRRT_kwDORFnYps7AWJkO): real heroMatchup & draftReport `by_bracket` reference rows
    // (with `bracket_basis: 'not known: every bracket'`) must NEVER disable the unknown-bracket guard!
    const anonMatch = { ...match9100, players: match9100.players.map((p: any) => ({ ...p, rank_tier: null })) };
    const anonBrief: any = buildMatchBrief(trace9100, 'beastmaster', { lang: 'en', match: anonMatch });
    const anonKit: any = reviewToolkit({ trace: trace9100, hero: 'beastmaster', lang: 'en', match: anonMatch });
    const realMatchup: any = anonKit.runTool('match_baselines', { kind: 'matchup', hero: 'beastmaster', against: 'phantom_assassin' });
    const realDraft: any = anonKit.runTool('draft_and_timing', { hero: 'beastmaster' });
    expect(anonBrief.bracket).toBeNull();
    expect(realMatchup.bracket_basis).toBe('not known: every bracket');
    expect(Array.isArray(realMatchup.by_bracket) && realMatchup.by_bracket.length > 1).toBe(true);
    const anonWithRefTables = [anonBrief, realMatchup, realDraft];
    expect(bracketScopeContradictions('In your bracket this build wins more.', anonWithRefTables).length).toBeGreaterThanOrEqual(1);
    expect(bracketScopeContradictions('同段位里这个对位胜率更高。', anonWithRefTables).length).toBeGreaterThanOrEqual(1);
    // And when match_brief DOES carry an object bracket (`{ key, name, basis }`), same-bracket claims ARE allowed.
    const knownBriefSources = [{ ref: 'overview', bracket: { key: 'la', name: 'Legend–Ancient', basis: 'median' } }];
    expect(bracketScopeContradictions('In your bracket this build wins more.', knownBriefSources)).toEqual([]);

    // 2. distanceRulerAdvice: rejects unit-distance rulers in forward-looking advice, ignores gold/HP/mana/clocks.
    expect(distanceRulerAdvice('确认 1200 码内至少两名队友再开冲。').length).toBeGreaterThanOrEqual(1);
    expect(distanceRulerAdvice('1200 内不到两个队友就先拉扯。').length).toBeGreaterThanOrEqual(1);
    expect(distanceRulerAdvice('Only initiate if 2 allies are within 1600 units.').length).toBeGreaterThanOrEqual(1);
    expect(distanceRulerAdvice('1200+ 码外不要接团。').length).toBeGreaterThanOrEqual(1);
    expect(distanceRulerAdvice('攒够 1437 金币留买活再接高地团。')).toEqual([]);
    expect(distanceRulerAdvice('血量低于 1200 HP 时先交黑皇杖撤退。')).toEqual([]);
    expect(distanceRulerAdvice('小地图确认队友已就位可接技能再开冲。')).toEqual([]);

    // In verifyReview, distanceRulerAdvice triggers on actions[].when/do & teamfight_steps, NOT on factual evidence/claims!
    const distSources = [{ ref: 'death:x:1', t: 600, clock: '10:00', nearest_ally_distance: 1200 }];
    const distRev = {
      verdict: '10:00 阵亡时最近队友在 1200 码外。',
      highlights: [{ title: '站位复盘', detail: '10:00 阵亡时队友在 1200 码外。', evidence: [{ refs: ['death:x:1'], fact: '10:00 阵亡，队友在 1200 码外。' }] }],
      findings: [{
        title: '脱节先手',
        claim: '10:00 阵亡时最近队友在 1200 码外。',
        actions: [{ when: '1200 码内不到两名队友时', do: '先等队友到场再冲', why: '10:00 队友在 1200 码外脱节。' }],
        evidence: [{ refs: ['death:x:1'], fact: '10:00 阵亡，队友在 1200 码外。' }],
      }],
      draft_blueprint: {
        our_strengths: '团控强。',
        our_weaknesses: '缺少远程救人。',
        win_condition: '抱团先手。',
        my_team_roles: [{ hero: 'axe', job: '先手开团。' }],
        enemy_roles: [{ hero: 'lina', job: '远程爆发。' }],
        teamfight_steps: ['确保 1200 码内有队友再进场。', '开黑皇杖控住核心。'],
      },
      game_plan: {
        main_reason: 'your_play',
        why: '10:00 阵亡脱节。',
        tempo_check: [
          { phase: 'early', should: '抱团先手。', actual: '10:00 阵亡时队友在 1200 码外。', evidence: [{ refs: ['death:x:1'], fact: '10:00 阵亡。' }] },
          { phase: 'mid', should: '等队友就位。', actual: '10:00 阵亡。', evidence: [{ refs: ['death:x:1'], fact: '10:00 阵亡。' }] },
        ],
      },
      blind_spots: ['录像不含战争迷雾视野。'],
    };
    const distCheck = verifyReview(distRev, distSources, [], { lang: 'zh', requireStructure: true });
    expect(distCheck.problems.filter((p: any) => p.kind === 'advice_ruler')).toEqual([
      expect.objectContaining({ where: 'finding_action', index: 0, item: 0, kind: 'advice_ruler' }),
      expect.objectContaining({ where: 'blueprint_step', index: 0, kind: 'advice_ruler' }),
    ]);

    // 3. englishWords: catches bare "Eul" / "Black" while allowing full localized item name "Eul的神圣法杖" / "Eul 的神圣法杖".
    expect(englishWords('可以补 Eul 打断对面技能。')).toContain('Eul');
    expect(englishWords('补出 Eul的神圣法杖 打断对面技能。')).toEqual([]);
    expect(englishWords('补出 Eul 的神圣法杖 打断对面技能。')).toEqual([]);

    // 4. requireStructure: true rejects highlights without evidence and draft_blueprint with < 2 teamfight_steps.
    const badStruct = verifyReview({
      verdict: '10:00 阵亡。',
      highlights: [{ title: '无证据亮点', detail: '对线尚可。', evidence: [] }],
      findings: [],
      draft_blueprint: {
        our_strengths: '强。',
        our_weaknesses: '弱。',
        win_condition: '推塔。',
        my_team_roles: [{ hero: 'axe', job: '先手。' }],
        enemy_roles: [{ hero: 'lina', job: '爆发。' }],
        teamfight_steps: ['只有一步。'],
      },
      game_plan: {
        main_reason: 'your_play',
        why: '10:00 阵亡。',
        tempo_check: [
          { phase: 'early', should: '稳住对线。', actual: '10:00 阵亡。', evidence: [{ refs: ['death:x:1'], fact: '10:00 阵亡。' }] },
          { phase: 'mid', should: '打好团战。', actual: '10:00 阵亡。', evidence: [{ refs: ['death:x:1'], fact: '10:00 阵亡。' }] },
        ],
      },
      blind_spots: [],
    }, distSources, [], { lang: 'zh', requireStructure: true });
    expect(badStruct.problems).toEqual(expect.arrayContaining([
      expect.objectContaining({ where: 'highlight_evidence', index: 0, kind: 'ref', text: '(no evidence)' }),
      expect.objectContaining({ where: 'blueprint_step', kind: 'missing', text: 'draft_blueprint.teamfight_steps' }),
    ]));
  });
});
