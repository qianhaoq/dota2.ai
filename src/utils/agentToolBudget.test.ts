import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { reviewToolkit, verifyReview, verifyText } from '../../lib/agent/deepReview.js';
import { buildFactEnvelope } from '../../lib/agent/review/factEnvelope.js';
import { siegeReport } from '../../lib/agent/siegeReport.js';
import { siegeOverview, siegeRow } from '../../lib/agent/siegeOverview.js';
import { compactWaveFronts } from '../../lib/agent/economyOverview.js';
import { fightRow } from '../../lib/agent/fightOverview.js';
import { MAX_DEATH_ROWS_OVERVIEW, MAX_MOST_LEFT_UNUSED_OVERVIEW, deathOverview } from '../../lib/agent/deathOverview.js';
import { decisionPoints } from '../../lib/agent/decisionPoints.js';
import { decisionOverview, decisionRow } from '../../lib/agent/decisionOverview.js';
import { fightReport } from '../../lib/agent/fightReport.js';
import { resolveRef } from '../../lib/agent/evidence.js';
import { AGENT_DEFAULTS, toolStats } from '../../lib/agent/loop.js';
import { AGENT_TOOLS, MAX_CASTS_LISTED, capAbilityAuditCasts } from '../../lib/agent/consolidatedTools.js';
import { INTERACT_MAX_CHARS, wikiLookup } from '../../lib/agent/wikiLookup.js';
import { wikiInteract } from '../../lib/data/wiki/query.js';
import { MAX_CALLS as WEB_SEARCH_MAX_CALLS } from '../../lib/agent/webSearch.js';
import { linkHeroNames, runTraceTool } from '../../packages/review-engine/src/trace/index.js';

const trace = linkHeroNames(JSON.parse(gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString()));
const match = JSON.parse(readFileSync(new URL('../fixtures/agent/match9100904020.scoreboard.json', import.meta.url), 'utf8'));
const H = 'beastmaster';
const card = (ref: string, hero = H) => resolveRef(trace, ref, { hero, lang: 'en', match })!.record as any;

/** #537 progressive-governed tools must stay compact (<= 24k chars on a standard 42-minute match). */
const PROGRESSIVE_BUDGET = 24_000;
const PROGRESSIVE_TOOLS = ['death_context', 'economy_and_tempo', 'fight_report', 'siege_report', 'decision_points'] as const;

/**
 * Build a synthetic 60-minute bloodbath trace by extending fixture 9100904020 from 42:31 to 60:00
 * with extra late-game deaths, multi-hero fights, and tower/rax building pushes.
 */
function buildLongMatch60mTrace() {
  const base: any = structuredClone(trace);
  const oldEnd = base.t0 + base.n;
  const targetEnd = 3600;
  const extraSec = targetEnd - oldEnd;
  base.n += extraSec;
  // Extend each hero's columnar 1Hz state arrays with alive samples so death/fight/siege queries stay sampled.
  for (let hi = 0; hi < base.states.length; hi += 1) {
    const col = base.states[hi];
    for (const [k, arr] of Object.entries(col)) {
      if (!Array.isArray(arr)) continue;
      const fill = k === 'alive' ? 1 : (arr[arr.length - 1] ?? 0);
      for (let s = 0; s < extraSec; s += 1) arr.push(fill);
    }
  }
  const bmIdx = base.heroes.findIndex((h: any) => h.key === 'beastmaster');
  const paIdx = base.heroes.findIndex((h: any) => h.key === 'phantom_assassin');
  const svenIdx = base.heroes.findIndex((h: any) => h.key === 'sven');
  const axeIdx = base.heroes.findIndex((h: any) => h.key === 'axe');
  const bmNpc = base.names.indexOf(base.heroes[bmIdx].npc);
  const paNpc = base.names.indexOf(base.heroes[paIdx].npc);
  const svenNpc = base.names.indexOf(base.heroes[svenIdx].npc);
  const axeNpc = base.names.indexOf(base.heroes[axeIdx].npc);
  const towerNpc = base.names.findIndex((n: string) => n === 'npc_dota_badguys_tower3_mid');

  // Add 7 late-game fights (each with 3 deaths including Beastmaster) -> ~23 fights & ~18 Beastmaster deaths.
  for (let k = 0; k < 7; k += 1) {
    const t = oldEnd + 60 + k * 120;
    base.deaths.push([t, bmNpc, paNpc, 500]);
    base.deaths.push([t + 2, svenNpc, axeNpc, 500]);
    base.deaths.push([t + 5, axeNpc, svenNpc, 500]);
    if (Array.isArray(base.damage)) {
      base.damage.push([t - 2, paNpc, bmNpc, -1, 1400]);
      base.damage.push([t - 1, axeNpc, svenNpc, -1, 1200]);
      base.damage.push([t + 1, svenNpc, axeNpc, -1, 1600]);
    }
    // Add extra late-game building pushes on Dire mid T3.
    if (towerNpc >= 0 && Array.isArray(base.damage)) {
      for (let d = 0; d < 4; d += 1) {
        base.damage.push([t + 20 + d, paNpc, towerNpc, -1, 220]);
        base.damage.push([t + 20 + d, axeNpc, towerNpc, -1, 180]);
      }
    }
  }
  return linkHeroNames(base);
}

describe('PR-26 (#537): siege_report progressive overview', () => {
  const kit = reviewToolkit({ trace, hero: H, lang: 'en', match })!;

  it('without push: summary whole, every push as a brief row, compact and matching full records', async () => {
    const full: any = siegeReport(trace, { hero: H });
    const got: any = await kit.runTool('siege_report', { hero: H });

    expect(JSON.stringify(full).length).toBeGreaterThan(24_000);
    expect(JSON.stringify(got).length).toBeLessThan(17_000);
    expect(JSON.stringify(got).length).toBeLessThan(PROGRESSIVE_BUDGET);

    expect(got.ref).toBe(`sieges:${H}`);
    expect(got.ref_scope).toBe('summary');
    expect(got.my_team_pushes).toBe(full.my_team_pushes);
    expect(got.enemy_pushes).toBe(full.enemy_pushes);
    expect(got.my_buildings_taken_with_me_not_near).toBe(full.my_buildings_taken_with_me_not_near);
    expect(got.open_one_in_full).toMatch(/siege_report/);
    expect(got.open_one_in_full).toMatch(/replay_query/);
    expect(got.open_one_in_full).not.toMatch(/\d/);

    expect(got.pushes).toHaveLength(full.pushes.length);
    for (let i = 0; i < got.pushes.length; i += 1) {
      const r = got.pushes[i];
      const f = card(r.ref);
      expect(r.push).toBe(i + 1);
      expect(r.building).toBe(f.building);
      expect(r.clock).toBe(f.clock);
      expect(r.until).toBe(f.until);
      expect(r.pushed_by).toBe(f.pushed_by);
      expect(r.took_it).toBe(f.took_it);
      expect(r.fell_at).toBe(f.fell_at);
      expect(r.hitting).toEqual(f.hitting);
      expect(r.hitting_count).toBe(f.hitting_count);
      expect(r.owners_near).toEqual(f.owners_near);
      expect(r.owners_near_count).toBe(f.owners_near_count);
      expect(r.hitting_minus_owners_near).toBe(f.hitting_minus_owners_near);
      expect(r.owners_dead_when_it_began).toBe(f.owners_dead_when_it_began);
      expect(r.me).toBe(f.me);
      expect(r.me_when_it_fell).toEqual(f.me_when_it_fell);
      expect(r.observed_wave_fronts_at_start).toEqual(f.observed_wave_fronts_at_start);
      expect(r.pushing_side_not_hitting).toEqual(f.pushing_side_not_hitting.map((x: any) => x.hero));
      expect(r.owners_not_near).toEqual(f.owners_not_near.map((x: any) => x.hero));
    }
  });

  it('with push or replay_query ref: opens that push in full without leaking gaps, and rejects invalid indices', async () => {
    const byPush: any = await kit.runTool('siege_report', { hero: H, push: 1 });
    const byRef: any = await kit.runTool('replay_query', { mode: 'ref', ref: `sieges:${H}:1` });
    const full1 = card(`sieges:${H}:1`);

    expect(byPush.ref).toBe(`sieges:${H}`);
    expect(byPush.ref_scope).toBe('summary');
    expect(byPush.pushes_total).toBe(24);
    expect(Array.isArray(byPush.gaps)).toBe(true);
    expect(byPush.push).toEqual(full1);
    expect(byRef).toMatchObject(full1);

    for (const bad of [0, -1, 1.5, 99, true, false, '', '1abc', []]) {
      const err: any = await kit.runTool('siege_report', { hero: H, push: bad });
      expect(err.error, String(bad)).toBe('unknown_push');
      expect(err.pushes_total).toBe(24);
    }

    const check = verifyReview({
      verdict: 'At 13:55 Phantom Assassin was 14513 units away during the top push.',
      findings: [{
        title: 'Push attendance',
        claim: 'At 13:55 3 heroes hit top while Phantom Assassin was 14513 units away.',
        fix: 'Capitalize on absent carries.',
        evidence: [{ refs: [`sieges:${H}:1`], fact: '13:55 top push: 3 hitting, Phantom Assassin 14513 units away.' }],
      }],
    }, [byPush]);
    expect(check.problems.filter((p: any) => !p.soft)).toEqual([]);
  });

  it('unknown stays unknown and errors pass through unchanged', () => {
    expect(siegeOverview({ error: 'unknown_hero' })).toEqual({ error: 'unknown_hero' });
    expect(siegeOverview({ ref: 'sieges:a', pushes: null })).toEqual({ ref: 'sieges:a', pushes: null });
    expect(siegeRow({
      ref: 'sieges:a:1',
      building: 'goodguys_tower1_top',
      clock: '10:00',
      observed_wave_fronts_at_start: null,
      pushing_side_not_hitting: null,
      owners_not_near: null,
    })).toEqual({
      ref: 'sieges:a:1',
      building: 'goodguys_tower1_top',
      clock: '10:00',
      observed_wave_fronts_at_start: null,
      pushing_side_not_hitting: null,
      owners_not_near: null,
    });
  });
});

describe('PR-26 (#537): decision_points progressive overview', () => {
  const kit = reviewToolkit({ trace, hero: H, lang: 'en', match })!;

  it('without index: summary whole, every point across all 3 kinds as a brief row under budget', async () => {
    const full: any = decisionPoints(trace, { hero: H }, { match });
    const got: any = await kit.runTool('decision_points', { hero: H });

    expect(JSON.stringify(full).length).toBeGreaterThan(25_000);
    expect(JSON.stringify(got).length).toBeLessThan(20_000);
    expect(JSON.stringify(got).length).toBeLessThan(PROGRESSIVE_BUDGET);

    expect(got.ref).toBe(`decision:${H}`);
    expect(got.ref_scope).toBe('summary');
    expect(got.after_won_fights).toEqual(full.after_won_fights);
    expect(got.after_towers_fell).toEqual(full.after_towers_fell);
    expect(got.fights_after_big_items).toEqual(full.fights_after_big_items);
    expect(got.open_one_in_full).toMatch(/decision_points/);
    expect(got.open_one_in_full).toMatch(/replay_query/);
    expect(got.open_one_in_full).not.toMatch(/\d/);

    expect(got.points).toHaveLength(full.points.length);
    for (let i = 0; i < got.points.length; i += 1) {
      const r = got.points[i];
      const f = card(r.ref);
      expect(r.index).toBe(i + 1);
      expect(r.kind).toBe(f.kind);
      expect(r.clock).toBe(f.clock);
      if (r.kind === 'after_a_won_fight') {
        expect(r.buildings_winners_took).toEqual(f.buildings_winners_took);
        expect(r.losers_still_dead_10s_after).toBe(f.losers_still_dead_10s_after);
        expect(r.losers_richest).toEqual(f.losers_richest);
        expect(r.pushes_count).toBe(f.pushes.length);
        expect(r).not.toHaveProperty('losers_respawn_in');
        expect(r).not.toHaveProperty('pushes');
      } else if (r.kind === 'after_a_tower_fell') {
        expect(r.buildings_takers_took_next).toEqual(f.buildings_takers_took_next);
        expect(r.owners_took_back).toEqual(f.owners_took_back);
        expect(r.hitting_count).toBe(f.hitting.length);
        expect(r.pushes_count).toBe(f.pushes.length);
        expect(r).not.toHaveProperty('pushes');
      } else if (r.kind === 'fight_after_a_big_item') {
        expect(r.items).toEqual(f.items.map((it: any) => ({ hero: it.hero, side: it.side, item: it.item })));
        expect(r.deaths).toEqual(f.deaths);
        expect(r.lost_fewer).toBe(f.lost_fewer);
      }
    }
  });

  it('with index or replay_query ref: opens that point in full without leaking gaps, and rejects invalid indices', async () => {
    const byIndex: any = await kit.runTool('decision_points', { hero: H, index: 16 });
    const byRef: any = await kit.runTool('replay_query', { mode: 'ref', ref: `decision:${H}:16` });
    const full16 = card(`decision:${H}:16`);

    expect(byIndex.ref).toBe(`decision:${H}`);
    expect(byIndex.ref_scope).toBe('summary');
    expect(byIndex.points_total).toBe(38);
    expect(Array.isArray(byIndex.gaps)).toBe(true);
    expect(byIndex.point).toEqual(full16);
    expect(byRef).toMatchObject(full16);

    for (const bad of [0, -1, 1.5, 999, true, false, '', '16x', []]) {
      const err: any = await kit.runTool('decision_points', { hero: H, index: bad });
      expect(err.error, String(bad)).toBe('unknown_point');
      expect(err.points_total).toBe(38);
    }

    const check = verifyReview({
      verdict: 'At 18:07 after top tower fell you were 594 units from the hitters.',
      findings: [{
        title: 'Post-tower follow-up',
        claim: 'At 18:07 you stood 594 units from the hitters as mid tower fell at 18:45.',
        fix: 'Keep pressure up.',
        evidence: [{ refs: [`decision:${H}:16`], fact: '18:07 top tower fell, distance 594, mid tower fell at 18:45.' }],
      }],
    }, [byIndex]);
    expect(check.problems.filter((p: any) => !p.soft)).toEqual([]);
  });

  it('unknown stays unknown and unknown kinds/errors pass through unchanged', () => {
    expect(decisionOverview({ error: 'unknown_hero' })).toEqual({ error: 'unknown_hero' });
    expect(decisionOverview({ ref: 'decision:a', points: null })).toEqual({ ref: 'decision:a', points: null });
    expect(decisionRow({
      ref: 'decision:a:1',
      kind: 'after_a_won_fight',
      clock: '10:00',
      pushes: null,
      observed_wave_fronts_at_fight_end: null,
    })).toEqual({
      ref: 'decision:a:1',
      kind: 'after_a_won_fight',
      clock: '10:00',
      pushes_count: null,
      observed_wave_fronts_at_fight_end: null,
    });
    expect(decisionRow({ ref: 'decision:a:9', kind: 'future_kind', foo: 1 })).toEqual({ ref: 'decision:a:9', kind: 'future_kind', foo: 1 });
  });
});

describe('PR-26 (#537): global tool payload budget guard', () => {
  it.each(['beastmaster', 'axe'])('fixture 9100904020 (%s): all 5 progressive tools stay <= 24,000 chars and all default tools stay uncut (< 40,000)', async (hero) => {
    const kit = reviewToolkit({ trace, hero, lang: 'en', match })!;
    const defaultCalls: [string, Record<string, any>][] = [
      ['match_overview', {}],
      ['key_moments', { hero }],
      ['draft_and_timing', { hero }],
      ['lane_report', { hero }],
      ['economy_and_tempo', { hero }],
      ['item_analysis', { hero }],
      ['power_spikes', { hero }],
      ['fight_report', { hero }],
      ['death_context', { hero }],
      ['skill_build', { hero }],
      ['immunity_windows', { hero }],
      ['roshan_report', { hero }],
      ['siege_report', { hero }],
      ['decision_points', { hero }],
      ['ward_report', { hero }],
      ['macro_report', { hero }],
      ['save_report', { hero }],
    ];
    const transcript: { name: string; args: Record<string, any>; result: any }[] = [];
    for (const [name, args] of defaultCalls) {
      const result = await kit.runTool(name, args);
      const chars = JSON.stringify(result).length;
      expect(chars, `${hero}:${name}`).toBeLessThan(AGENT_DEFAULTS.maxToolChars);
      if ((PROGRESSIVE_TOOLS as readonly string[]).includes(name)) {
        expect(chars, `${hero}:${name} <= ${PROGRESSIVE_BUDGET}`).toBeLessThanOrEqual(PROGRESSIVE_BUDGET);
      }
      transcript.push({ name, args, result });
    }
    expect(toolStats(transcript).cut).toEqual([]);
  });

  it('synthetic 60-minute bloodbath stress trace: all 5 progressive tools stay strictly uncut (< 40,000) and beat full payloads', async () => {
    const longTrace = buildLongMatch60mTrace();
    const longMatch = {
      ...match,
      duration: 3600,
      radiant_gold_adv: [...(match.radiant_gold_adv ?? []), ...Array(20).fill(3500)],
    };
    const kit = reviewToolkit({ trace: longTrace, hero: H, lang: 'en', match: longMatch })!;

    const fullSizes: Record<string, number> = {
      death_context: JSON.stringify(runTraceTool(longTrace, 'death_context', { hero: H }, kit.ctx)).length,
      fight_report: JSON.stringify(fightReport(longTrace, { hero: H }, kit.ctx)).length,
      siege_report: JSON.stringify(siegeReport(longTrace, { hero: H })).length,
      decision_points: JSON.stringify(decisionPoints(longTrace, { hero: H }, kit.ctx)).length,
    };

    const transcript: { name: string; args: Record<string, any>; result: any }[] = [];
    for (const name of PROGRESSIVE_TOOLS) {
      const result = await kit.runTool(name, { hero: H });
      const chars = JSON.stringify(result).length;
      expect(chars, `60m:${name}`).toBeLessThan(AGENT_DEFAULTS.maxToolChars);
      if (fullSizes[name] != null) {
        expect(chars, `60m:${name} smaller than full`).toBeLessThan(fullSizes[name]);
      }
      transcript.push({ name, args: { hero: H }, result });
    }
    expect(toolStats(transcript).cut).toEqual([]);
  });

  it('caps spammable ability_audit casts at MAX_CASTS_LISTED while keeping exact totals, high-signal priority, and replay_query ref drill-down', async () => {
    // Every hero + ability in fixture 9100904020 stays strictly under maxToolChars via the agent tool.
    for (const h of trace.heroes) {
      const kit = reviewToolkit({ trace, hero: h.key, lang: 'en', match })!;
      const hIdx = trace.heroes.findIndex((x: any) => x.key === h.key);
      for (const ab of Object.keys(trace.abilities[hIdx] ?? {})) {
        const res: any = await kit.runTool('ability_audit', { hero: h.key, ability: ab });
        expect(JSON.stringify(res).length, `${h.key}:${ab}`).toBeLessThan(AGENT_DEFAULTS.maxToolChars);
      }
    }

    const skyKit = reviewToolkit({ trace, hero: 'skywrath_mage', lang: 'en', match })!;
    const rawBolt: any = runTraceTool(trace, 'ability_audit', { hero: 'skywrath_mage', ability: 'arcane_bolt' }, skyKit.ctx);
    const cappedBolt: any = await skyKit.runTool('ability_audit', { hero: 'skywrath_mage', ability: 'arcane_bolt' });
    expect(rawBolt.casts.length).toBeGreaterThan(MAX_CASTS_LISTED);
    expect(cappedBolt.casts).toHaveLength(MAX_CASTS_LISTED);
    expect(cappedBolt.casts_total).toBe(rawBolt.casts_total);
    expect(cappedBolt.by_target).toEqual(rawBolt.by_target);
    expect(cappedBolt.casts_truncated).toEqual({
      listed: MAX_CASTS_LISTED,
      total: rawBolt.casts.length,
      omitted: rawBolt.casts.length - MAX_CASTS_LISTED,
    });
    expect(cappedBolt.open_one_in_full).toMatch(/replay_query/);
    expect(cappedBolt.open_one_in_full).not.toMatch(/\d/);
    // Returned casts stay in chronological order.
    for (let i = 1; i < cappedBolt.casts.length; i += 1) {
      expect(cappedBolt.casts[i].t).toBeGreaterThanOrEqual(cappedBolt.casts[i - 1].t);
    }
    // Every cast into spell immunity is prioritized into the listed slice.
    const immuneRefs = rawBolt.casts.filter((c: any) => c.target_spell_immune).map((c: any) => c.ref);
    for (const ref of immuneRefs) expect(cappedBolt.casts.some((c: any) => c.ref === ref)).toBe(true);
    // An omitted cast can still be opened in full via replay_query { mode: 'ref' }.
    const listedSet = new Set(cappedBolt.casts.map((c: any) => c.ref));
    const omittedCast = rawBolt.casts.find((c: any) => !listedSet.has(c.ref));
    expect(omittedCast).toBeTruthy();
    const opened: any = await skyKit.runTool('replay_query', { mode: 'ref', ref: omittedCast.ref });
    expect(opened.ref).toBe(omittedCast.ref);

    // Non-spammable abilities and null casts pass through unchanged without casts_truncated.
    const bmKit = reviewToolkit({ trace, hero: H, lang: 'en', match })!;
    const roar: any = await bmKit.runTool('ability_audit', { hero: H, ability: 'primal_roar' });
    expect(roar.casts).toHaveLength(10);
    expect(roar.casts_truncated).toBeUndefined();
    expect(capAbilityAuditCasts({ ref: 'audit:x:y', casts: null })).toEqual({ ref: 'audit:x:y', casts: null });
  });

  it('deduplicates item_analysis(mode="full") payload and aligns web_search tool description with MAX_CALLS', async () => {
    const kit = reviewToolkit({ trace, hero: H, lang: 'en', match })!;
    const full: any = await kit.runTool('item_analysis', { hero: H });
    expect(full.build.ref).toBe(`build:${H}`);
    expect(full.build.most_built_by_pros_on_this_hero).toBeTruthy();
    expect(full.pro_items.ref).toBe(`pro_items:${H}`);
    // Redundant pro mid-game items (already in build.most_built_by_pros_on_this_hero) and top-killer lifts are omitted from pro_items.
    expect(full.pro_items).not.toHaveProperty('mid_game_items');
    expect(full.pro_items).not.toHaveProperty('note');
    const topKillersWithPro = new Set(
      (full.build.answers_to_top_killers ?? [])
        .filter((k: any) => Array.isArray(k.pro_items_against_this_killer) && k.pro_items_against_this_killer.length > 0)
        .map((k: any) => k.killer),
    );
    for (const row of full.pro_items.built_more_against_these_enemies ?? []) {
      expect(topKillersWithPro.has(row.enemy)).toBe(false);
    }
    // item_timeline keeps refs & first_held while dropping duplicate courier deaths, note, and gaps already on build.
    expect(full.item_timeline.items.length).toBeGreaterThan(0);
    expect(full.item_timeline).not.toHaveProperty('my_team_courier_deaths');
    expect(full.item_timeline).not.toHaveProperty('note');
    expect(full.item_timeline).not.toHaveProperty('gaps');

    const webTool = AGENT_TOOLS.find((t) => t.name === 'web_search');
    expect(webTool?.description).toContain(`max ${WEB_SEARCH_MAX_CALLS}`);
  });

  it('governs untargeted wiki mode="interact" under INTERACT_MAX_CHARS without mutating query.js wikiInteract', async () => {
    // 1. Standard 10-hero match (no Rubick / Grimstroke / Arc Warden): omits hero-conditional buckets,
    //    strips redundant hero_zh/ability_zh/ability_en, and stays strictly under 24,000 chars.
    const kit = reviewToolkit({ trace, hero: H, lang: 'en', match })!;
    const matchInteract: any = await kit.runTool('mechanics_lookup', { source: 'wiki', mode: 'interact' });
    expect(JSON.stringify(matchInteract).length).toBeLessThanOrEqual(INTERACT_MAX_CHARS);
    expect(matchInteract.truncated).toBeUndefined();
    expect(matchInteract.omitted_buckets).toEqual(
      expect.arrayContaining(['stealable_by_rubick', 'shared_by_soulbind', 'tempest_clonable_false']),
    );
    expect(matchInteract.interactions.stealable_by_rubick).toBeUndefined();
    expect(matchInteract.interactions.shared_by_soulbind).toBeUndefined();
    for (const entries of Object.values<any[]>(matchInteract.interactions ?? {})) {
      for (const e of entries) {
        expect(e).not.toHaveProperty('hero_zh');
        expect(e).not.toHaveProperty('ability_zh');
        expect(e).not.toHaveProperty('ability_en');
      }
    }
    // withHeroNames still supplies centralized hero & ability display names.
    expect(matchInteract.hero_names?.beastmaster).toBeTruthy();
    expect(matchInteract.ability_names?.beastmaster_primal_roar).toBeTruthy();

    // 2. Match WITH Rubick & Grimstroke keeps stealable_by_rubick / shared_by_soulbind when under budget,
    //    and heavy payload (+ includeItems) sheds low-priority buckets + compacts item_interactions <= 24,000.
    const heavyTrace = {
      ...trace,
      heroes: ['invoker', 'rubick', 'morphling', 'doom_bringer', 'kez', 'grimstroke', 'arc_warden', 'ember_spirit', 'shadow_demon', 'pugna'].map((k, i) => ({
        key: k,
        npc: `npc_dota_hero_${k}`,
        team: i < 5 ? 2 : 3,
      })),
    };
    const heavyItems: any = wikiLookup(heavyTrace, { mode: 'interact', includeItems: true }, { lang: 'en', perspective: 'invoker' });
    expect(JSON.stringify(heavyItems).length).toBeLessThanOrEqual(INTERACT_MAX_CHARS);
    expect(heavyItems.truncated).toBe(true);
    expect(heavyItems.hint).toBeTruthy();
    expect(heavyItems.omitted_buckets?.[0]).toBe('undispellable');
    expect(heavyItems.item_interactions && typeof heavyItems.item_interactions === 'object').toBe(true);
    expect(heavyItems.item_interactions.pierces_bkb).toBeGreaterThan(0);

    // 3. hero="all" across all 127 heroes also stays strictly <= INTERACT_MAX_CHARS.
    const allInteract: any = wikiLookup(trace, { mode: 'interact', hero: 'all' }, { lang: 'en', perspective: H });
    expect(JSON.stringify(allInteract).length).toBeLessThanOrEqual(INTERACT_MAX_CHARS);
    expect(allInteract.truncated).toBe(true);
    expect(allInteract.hint).toBeTruthy();

    // 4. Direct query.js wikiInteract remains untouched (keeps hero_zh / ability_zh / ability_en).
    const rawDirect: any = wikiInteract({ heroes: ['beastmaster'], topics: ['pierces_bkb'] });
    const roarEntry = rawDirect.interactions.pierces_bkb.find((e: any) => e.ability === 'beastmaster_primal_roar');
    expect(roarEntry?.hero_zh).toBe('兽王');
    expect(roarEntry?.ability_zh).toBe('原始咆哮');
    expect(roarEntry?.ability_en).toBe('Primal Roar');
  });

  it('#710: all 10 heroes of fixture 9100904020 stay <= 36,000 chars across every default tool (headroom under 40,000 maxToolChars)', async () => {
    const HEADROOM_BUDGET = 36_000;
    const defaultTools = [
      'match_overview', 'key_moments', 'draft_and_timing', 'lane_report',
      'economy_and_tempo', 'item_analysis', 'power_spikes', 'fight_report',
      'death_context', 'skill_build', 'immunity_windows', 'roshan_report',
      'siege_report', 'decision_points', 'ward_report', 'macro_report', 'save_report',
    ];
    for (const h of trace.heroes) {
      const kit = reviewToolkit({ trace, hero: h.key, lang: 'en', match })!;
      const transcript: { name: string; args: Record<string, any>; result: any }[] = [];
      for (const name of defaultTools) {
        const args = name === 'match_overview' ? {} : { hero: h.key };
        const result = await kit.runTool(name, args);
        const chars = JSON.stringify(result).length;
        expect(chars, `${h.key}:${name}`).toBeLessThanOrEqual(HEADROOM_BUDGET);
        transcript.push({ name, args, result });
      }
      expect(toolStats(transcript).cut, `${h.key} cut`).toEqual([]);
    }
  }, 30_000);

  it('#710: compacts observed_wave_fronts in Level-1 siege/fight/decision rows while keeping null unknown and stale clocks intact', () => {
    const wf = {
      top: { source: 'creep_waves', observed: true, progress_toward_enemy_base: 52, half: 'river', clock: '10:00', seconds_ago: 0, my_creeps: 8, enemy_creeps: 9, my_front_progress: 47, enemy_front_progress: 57 },
      mid: { source: 'lane_kills', observed: true, progress_toward_enemy_base: 80, half: 'enemy_half', clock: '9:40', seconds_ago: 20, by_side: 'my_team' },
      bot: null,
    };
    expect(compactWaveFronts(wf)).toEqual({
      top: { half: 'river', progress: 52 },
      mid: { half: 'enemy_half', progress: 80, clock: '9:40' },
      bot: null,
    });
    expect(compactWaveFronts(null)).toBeNull();
    expect(siegeRow({ ref: 'sieges:a:1', observed_wave_fronts_at_start: wf }).observed_wave_fronts_at_start).toEqual(compactWaveFronts(wf));
    expect(fightRow({ ref: 'fights:a:1', observed_wave_fronts: wf, me_in_fight: { died: false, bkb_timing: { held: true, activated: true, clock: '10:05', hp_pct_at_bkb: 90, delay_from_first_enemy_damage_s: { min: 1, max: 2 }, activated_after_first_damage: true } } })).toMatchObject({
      observed_wave_fronts: compactWaveFronts(wf),
      me_in_fight: { died: false, bkb_timing: { held: true, activated: true, clock: '10:05', hp_pct_at_bkb: 90 } },
    });
    expect(decisionRow({ ref: 'decision:a:1', kind: 'after_a_won_fight', observed_wave_fronts_at_fight_end: wf }).observed_wave_fronts_at_fight_end).toEqual(compactWaveFronts(wf));
  });

  it('#710: deathOverview caps extreme 22-death matches using truncated_list without leaking capped lengths into verifier counts', () => {
    const deaths = Array.from({ length: 22 }, (_, i) => ({
      ref: `death:necrolyte:${i + 1}`,
      n: i + 1,
      t: 200 + i * 140,
      clock: `${Math.floor((200 + i * 140) / 60)}:${String((200 + i * 140) % 60).padStart(2, '0')}`,
      killer: 'sand_king',
      level: Math.min(25, 3 + i),
      ready_not_cast: i % 2 === 0 ? ['necrolyte_reapers_scythe'] : [],
      in_a_fight: i % 3 !== 0,
      traded_within_15s: i % 4 === 0,
      damage_taken: [
        { from: 'sand_king', by: 'sandking_epicenter', value: 600 },
        { from: 'clinkz', by: 'attack', value: 500 },
        { from: 'pudge', by: 'pudge_rot', value: 300 },
      ],
    }));
    const full = {
      ref: 'deaths:necrolyte',
      ref_scope: 'summary',
      hero: 'necrolyte',
      deaths_total: 22,
      most_left_unused: deaths.slice(0, 11).map((d) => ({ death: d.n, clock: d.clock, ready_not_cast: d.ready_not_cast })),
      deaths,
    };
    const ov: any = deathOverview(full);
    expect(ov.deaths_total).toBe(22);
    expect(ov.deaths).toHaveLength(MAX_DEATH_ROWS_OVERVIEW);
    expect(ov.most_left_unused).toHaveLength(MAX_MOST_LEFT_UNUSED_OVERVIEW);
    expect(ov.truncated_list).toEqual([
      { field: 'deaths', kept: MAX_DEATH_ROWS_OVERVIEW, total: 22 },
      { field: 'most_left_unused', kept: MAX_MOST_LEFT_UNUSED_OVERVIEW, total: 11 },
    ]);
    for (let i = 1; i < ov.deaths.length; i += 1) {
      expect(ov.deaths[i].t).toBeGreaterThan(ov.deaths[i - 1].t);
    }
    // Verifier must use the original totals (22 / 11), never the capped array lengths (20 / 6).
    expect(verifyText('You died 22 times.', [ov]).ok).toBe(true);
    expect(verifyText('You died 20 times.', [ov]).ok).toBe(false);
    expect(verifyText('You had 6 deaths with unused spells.', [ov]).ok).toBe(false);
    const env = buildFactEnvelope([ov]);
    expect(env.summary.has(22)).toBe(true);
    expect(env.summary.has(11)).toBe(true);
    expect(env.summary.has(MAX_DEATH_ROWS_OVERVIEW)).toBe(false);
    expect(env.summary.has(MAX_MOST_LEFT_UNUSED_OVERVIEW)).toBe(false);
  });

  it('#710: brief counter_mechanics marks seen items only after the per-archetype cap and compact item refs preserve timestamps', async () => {
    // 1. Sven vs Phantom Assassin in 9100904020: silver_edge capped out of evasion_core must still appear on break_vulnerable_passive.
    const svenKit = reviewToolkit({ trace, hero: 'sven', lang: 'en', match })!;
    const svenItems: any = await svenKit.runTool('item_analysis', { hero: 'sven' });
    const paKiller = (svenItems.build?.answers_to_top_killers ?? []).find((k: any) => k.killer === 'phantom_assassin');
    const breakCm = (paKiller?.counter_mechanics ?? []).find((cm: any) => cm.id === 'break_vulnerable_passive');
    expect(breakCm).toBeTruthy();
    expect((breakCm.recommended_items ?? []).map((x: any) => x.item)).toContain('silver_edge');

    // 2. Default item_analysis string `first_held` preserves ref timestamps (`at`) in factEnvelope for evidence clocks & replay jumps.
    const bmKit = reviewToolkit({ trace, hero: H, lang: 'en', match })!;
    const bmItems: any = await bmKit.runTool('item_analysis', { hero: H });
    const env = buildFactEnvelope([bmItems]);
    const scepterRef = env.refs.get('item:beastmaster:ultimate_scepter');
    expect(scepterRef).toBeTruthy();
    expect(scepterRef?.at).toBe(1008);
    expect(bmItems.item_timeline?.omitted_small_items).toBeUndefined();
    if (bmItems.item_timeline?.truncated_list) {
      expect(bmItems.truncated_list).toEqual({
        ...bmItems.item_timeline.truncated_list,
        field: 'item_timeline.items',
      });
    }
  });
});
