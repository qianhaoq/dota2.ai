import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { checkKb } from '../../scripts/kb-compile.mjs';
import {
  KB_HIGH_SIGNAL_TOPICS,
  kbAbility,
  kbArticleFreshness,
  kbCountersForHero,
  kbHero,
  kbInteract,
  kbItem,
  kbMacroBenchmark,
  kbMatchBrief,
  kbMeta,
  kbRule,
  loadKb,
} from '../../lib/data/kb/query.js';
import { wikiHero, wikiItem } from '../../lib/data/wiki/query.js';
import { dispatchLocalWiki } from '../../packages/cli/src/wiki.js';
import { attachDeathCastConstraints, deathRow } from '../../lib/agent/deathOverview.js';
import { draftReport } from '../../lib/agent/draftReport.js';
import { buildCheck } from '../../lib/agent/situationTools.js';
import { AGENT_TOOLS, runAgentLookup } from '../../lib/agent/consolidatedTools.js';
import { wikiPatchLookup } from '../../lib/patch/tools.js';

const trace = JSON.parse(gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString());

describe('Phase 2.1: 2-Layer Structured KB compilation, conflict overrides & wiki bug fixes', () => {
  it('committed lib/data/kb/data/ passes deterministic --check with 127 heroes and 0 untranscribed formula images', () => {
    const res = checkKb();
    expect(res.ok).toBe(true);
    expect(res.errors).toEqual([]);
    expect(res.meta.untranscribed_formula_images).toBe(0);

    const meta = kbMeta();
    expect(meta).toBeTruthy();
    expect(meta.schema).toBe('dota2.ai/kb@1');
    expect(meta.target_patch).toBe('7.42a');
    expect(meta.counts.heroes).toBe(127);
    expect(meta.counts.rules).toBeGreaterThanOrEqual(12);
    expect(meta.counts.items_active).toBeGreaterThan(400);
    expect(meta.counts.items_historical).toBeGreaterThanOrEqual(40);
    expect(meta.untranscribed_formula_images).toBe(0);
  });

  it('conflict detector overrides pre-7.42 contradictions (22 HP/STR, 0.7 Universal, 0.1% INT MR, 20:00 Tormentor)', () => {
    const meta = kbMeta();
    const overrides = meta.conflicts_overridden ?? [];
    expect(overrides.some((c: any) => c.mechanism === '全才' && /22 HP/.test(c.stale_claim) && /20 HP/.test(c.override_value))).toBe(true);
    expect(overrides.some((c: any) => c.mechanism === '全才' && /0\.7/.test(c.stale_claim) && /0\.45/.test(c.override_value))).toBe(true);
    expect(overrides.some((c: any) => c.mechanism === '魔法抗性' && /0\.1%/.test(c.stale_claim) && /0\.125%/.test(c.override_value))).toBe(true);
    expect(overrides.some((c: any) => c.mechanism === '痛苦魔方' && /20:00/.test(c.stale_claim) && /15:00/.test(c.override_value))).toBe(true);

    const attrRule = kbRule('attributes_scaling') as any;
    expect(attrRule.kb_verified_facts.constants).toContain(20);
    expect(attrRule.kb_verified_facts.constants).toContain(0.45);
    expect(attrRule.kb_verified_facts.percentages).toContain(0.125);
    expect(attrRule.kb_verified_facts.constants).not.toContain(22);
    expect(attrRule.kb_verified_facts.constants).not.toContain(0.7);
    expect(attrRule.kb_verified_facts.percentages).not.toContain(0.1);

    const objRule = kbRule('tormentor') as any;
    expect(objRule.kb_verified_facts.map_clocks).toContain('15:00');
    expect(objRule.kb_verified_facts.map_clocks).not.toContain('20:00');
  });

  it('fixes wiki aliases (crellas_crozier, 7.42 items, skeleton_king_bone_guard) and keeps historical removed items', () => {
    // Fixed dead alias `crozier` -> `crellas_crozier`
    const crozierWiki = wikiItem({ item: 'crozier' }) as any;
    expect(crozierWiki.error).toBeUndefined();
    expect(crozierWiki.key).toBe('crellas_crozier');

    const crozierKb = kbItem('crozier') as any;
    expect(crozierKb.error).toBeUndefined();
    expect(crozierKb.item.key).toBe('crellas_crozier');
    expect(crozierKb.item.cost).toBe(4800);

    // 7.42 item short aliases
    for (const [alias, expected] of [
      ['hydras', 'hydras_breath'],
      ['greater horn', 'horn_of_battle_greater'],
      ['bloodslinger', 'bloodslinger'],
      ['ristul', 'ristuls_devotion'],
      ['wraps', 'consecrated_wraps'],
      ['sabatons', 'berserkers_sabatons'],
      ['starforge', 'starforge'],
      ['skypiercer', 'skypiercer'],
      ['caduceus', 'caduceus'],
    ]) {
      const hit = kbItem(alias) as any;
      expect(hit.error).toBeUndefined();
      expect(hit.item.key).toBe(expected);
    }

    // Historical 7.40-7.41 removed item preserved with `removed_in_patch`
    const hist = kbItem('samurai_tabi') as any;
    expect(hist.error).toBeUndefined();
    expect(hist.historical).toBe(true);
    expect(hist.item.removed_in_patch).toBeTruthy();

    // Wraith King Bone Guard alias + zero missing `en` across all 127 heroes
    const wkBg = kbAbility('skeleton_king_bone_guard') as any;
    expect(wkBg).toBeTruthy();
    expect(wkBg.hero).toBe('skeleton_king');
    expect(wkBg.ability.en).toBe('Bone Guard');

    const wkWiki = wikiHero({ hero: 'skeleton_king', ability: 'skeleton_king_bone_guard' }) as any;
    expect(wkWiki.error).toBeUndefined();
    expect(wkWiki.ability.en).toBe('Bone Guard');

    const kb = loadKb();
    const missingEn = Object.values(kb.heroesMechanics.heroes).flatMap((h: any) =>
      (h.abilities ?? []).filter((a: any) => !a.en || !String(a.en).trim()).map((a: any) => `${h.slug}:${a.key}`),
    );
    expect(missingEn).toEqual([]);
  });

  it('aligns CLI dispatchLocalWiki hero+query with wikiLookup and fixes Rubick/Morphling stolen spell cast constraints', async () => {
    const cliHit = await dispatchLocalWiki({ hero: 'abaddon', query: '强驱散' }) as any;
    expect(cliHit.error).toBeUndefined();
    expect(cliHit.kind).toBe('hero_mechanic_filter');
    expect(cliHit.hero).toBe('abaddon');

    // Rubick dying with stolen Antimage Blink (root-blocked) and Abaddon Borrowed Time (stun-castable)
    const fakeDeath = {
      ref: 'death:rubick:1',
      n: 1,
      t: 1200,
      clock: '20:00',
      killer: 'antimage',
      ready_not_cast: ['antimage_blink', 'abaddon_borrowed_time'],
    };
    const row = deathRow(fakeDeath, 'rubick', ['rubick', 'antimage', 'abaddon']) as any;
    expect(row.wiki_cast_constraints?.antimage_blink?.blocked_by_root).toBe(true);
    expect(row.wiki_cast_constraints?.abaddon_borrowed_time?.castable_while_stunned).toBe(true);

    // Even without matchHeroSlugs, cross-hero kbAbility fallback resolves stolen spells!
    const attached = attachDeathCastConstraints({ hero: 'rubick', deaths: [fakeDeath] }) as any;
    expect(attached.deaths[0].wiki_cast_constraints?.antimage_blink?.blocked_by_root).toBe(true);
    expect(attached.deaths[0].wiki_cast_constraints?.abaddon_borrowed_time?.castable_while_stunned).toBe(true);
  });

  it('keeps compact kbInteract < 10 KB for 10 heroes, kbMatchBrief < 1.5 KB, and embeds match_kb_interactions in draft_report', () => {
    const heroes10 = trace.heroes.map((h: any) => h.key);
    expect(heroes10).toHaveLength(10);

    const interact = kbInteract(heroes10, { compact: true }) as any;
    expect(interact.error).toBeUndefined();
    expect(interact.topics).toEqual([...KB_HIGH_SIGNAL_TOPICS]);
    const interactBytes = Buffer.byteLength(JSON.stringify(interact), 'utf8');
    expect(interactBytes).toBeLessThan(10_000);

    const brief = kbMatchBrief(heroes10) as any;
    expect(brief).toBeTruthy();
    const briefBytes = Buffer.byteLength(JSON.stringify(brief), 'utf8');
    expect(briefBytes).toBeLessThan(1500);

    const draft = draftReport(trace, { hero: 'beastmaster' }, { lang: 'en' }) as any;
    expect(draft.match_kb_interactions).toBeTruthy();
    expect(Buffer.byteLength(JSON.stringify(draft.match_kb_interactions), 'utf8')).toBeLessThan(1500);
  });

  it('classifies article freshness accurately and guards PatchAdvisor from stale 2024 wiki articles', () => {
    expect(kbArticleFreshness('2026-11-30', '2026-11-18', { mechanism: '物品威力' })).toBe('fresh');
    expect(kbArticleFreshness('2024-06-01', '2026-11-18', { mechanism: '护甲' })).toBe('timeless_verified');
    expect(kbArticleFreshness('2024-12-02', '2026-11-18', { mechanism: '全才' })).toBe('stale_unverified');

    const freshPatchWiki = wikiPatchLookup({ mode: 'mechanic', query: '物品威力' }, { lang: 'zh' }) as any;
    expect(freshPatchWiki.freshness).toBe('fresh');
    expect((freshPatchWiki.gaps ?? []).some((g: any) => g.topic === 'wiki_freshness')).toBe(false);

    const stalePatchWiki = wikiPatchLookup({ mode: 'mechanic', query: '全才' }, { lang: 'zh' }) as any;
    expect(stalePatchWiki.freshness).toBe('stale_unverified');
    expect(stalePatchWiki.background_only).toBe(true);
    expect(stalePatchWiki.gaps).toEqual(expect.arrayContaining([
      expect.objectContaining({ topic: 'wiki_freshness', reason: 'wiki_article_predates_patch' }),
    ]));
  });

  it('exposes kind:"kb" and all previously missing schema properties (including role and bracket) in reference_lookup, blocks hero:"all" on match interact, and returns Layer 2 macro benchmarks + Ursa counter archetypes', () => {
    const refTool = AGENT_TOOLS.find((t: any) => t.name === 'reference_lookup') as any;
    expect(refTool.description.length).toBeLessThanOrEqual(300);
    expect(refTool.input_schema.additionalProperties).toBe(false);
    expect(refTool.input_schema.properties.kind.enum).toContain('kb');
    for (const prop of ['heroes', 'items', 'topics', 'includeItems', 'type', 'scope', 'role', 'bracket', 'detail', 'tables', 'limit']) {
      expect(refTool.input_schema.properties[prop]).toBeDefined();
    }

    const macroViaTool = runAgentLookup(trace, 'reference_lookup', { kind: 'kb', mode: 'macro', role: 'pos1', bracket: 'di' }, { lang: 'en' }) as any;
    expect(macroViaTool.error).toBeUndefined();
    expect(macroViaTool.stratz_bracket_timings?.by_bracket_and_role?.di?.pos_1?.sample_n).toBeGreaterThan(0);

    const blocked = runAgentLookup(trace, 'reference_lookup', { kind: 'wiki', mode: 'interact', hero: 'all' }, { perspective: 'beastmaster' }) as any;
    expect(blocked.error).toBe('hero_all_disallowed_in_match_context');

    const ursaCounters = kbCountersForHero('ursa') as any;
    expect(ursaCounters.threat_archetypes.some((a: any) => a.id === 'undispellable_attack_stacker')).toBe(true);
    expect(ursaCounters.recommended_counter_tags).toEqual(expect.arrayContaining(['disarm', 'ethereal', 'cyclone', 'force_reposition']));
    expect(ursaCounters.anti_patterns).toContain('armor_alone_insufficient');

    const macro = kbMacroBenchmark({ role: 'pos1', bracket: 'di' }) as any;
    expect(macro.calibration.games_sample_n).toBeGreaterThan(0);
    expect(macro.stratz_bracket_timings.by_bracket_and_role.di.pos_1.sample_n).toBeGreaterThan(0);

    // Timing-only macro query still emits kb_verified_facts covering returned STRATZ timings, counts & win rates
    const macroTiming = kbMacroBenchmark({ role: 'pos1', bracket: 'di', topic: 'timing' }) as any;
    const diPos1 = macroTiming.stratz_bracket_timings.by_bracket_and_role.di.pos_1;
    expect(macroTiming.kb_verified_facts?.constants).toContain(diPos1.avg_big_item_minute);
    expect(macroTiming.kb_verified_facts?.constants).toContain(diPos1.sample_n);
    if (diPos1.top_midgame_items?.[0]) {
      expect(macroTiming.kb_verified_facts?.constants).toContain(diPos1.top_midgame_items[0].avg_median_minute);
      expect(macroTiming.kb_verified_facts?.percentages).toContain(diPos1.top_midgame_items[0].win_rate_pct);
    }

    const kbHeroRes = kbHero('phantom_assassin') as any;
    expect(kbHeroRes.hero.slug).toBe('phantom_assassin');
    expect(kbHeroRes.hero.abilities.length).toBeGreaterThanOrEqual(4);
  });

  it('reserves save_invulnerable strictly for actual invulnerability items and gives Glimmer Cape / Aeon Disk accurate defensive capability tags wired into kbCountersForHero', () => {
    const glimmer = kbItem('glimmer_cape') as any;
    expect(glimmer.item.capabilities).not.toContain('save_invulnerable');
    expect(glimmer.item.capabilities).toEqual(expect.arrayContaining(['barrier_magic', 'invis_save']));

    const aeon = kbItem('aeon_disk') as any;
    expect(aeon.item.capabilities).not.toContain('save_invulnerable');
    expect(aeon.item.capabilities).toEqual(expect.arrayContaining(['dispel_self', 'save_combo_breaker']));

    const euls = kbItem('cyclone') as any;
    const windWaker = kbItem('wind_waker') as any;
    const outworldStaff = kbItem('outworld_staff') as any;
    expect(euls.item.capabilities).toContain('save_invulnerable');
    expect(windWaker.item.capabilities).toContain('save_invulnerable');
    expect(outworldStaff.item.capabilities).toContain('save_invulnerable');

    const kb = loadKb();
    const invulnKeys = Object.values(kb.itemsAndCounters.items)
      .filter((it: any) => (it.capabilities ?? []).includes('save_invulnerable'))
      .map((it: any) => it.key)
      .sort();
    expect(invulnKeys).toEqual(['cyclone', 'outworld_staff', 'wind_waker']);

    // Magic burst threats recommend Glimmer Cape via barrier_magic + invis_save and Aeon Disk via save_combo_breaker
    const skyCounters = kbCountersForHero('skywrath_mage') as any;
    expect(skyCounters.threat_archetypes.some((a: any) => a.id === 'magic_burst')).toBe(true);
    expect(skyCounters.counter_items_by_tag.barrier_magic.map((i: any) => i.key)).toContain('glimmer_cape');
    expect(skyCounters.counter_items_by_tag.invis_save.map((i: any) => i.key)).toContain('glimmer_cape');
    expect(skyCounters.counter_items_by_tag.save_combo_breaker.map((i: any) => i.key)).toContain('aeon_disk');

    // BKB-piercing / initiation threats recommend Aeon Disk under save_combo_breaker and Eul's/Wind Waker under save_invulnerable
    const enigmaCounters = kbCountersForHero('enigma') as any;
    expect(enigmaCounters.counter_items_by_tag.save_combo_breaker.map((i: any) => i.key)).toEqual(['aeon_disk']);
    expect(enigmaCounters.counter_items_by_tag.save_invulnerable.map((i: any) => i.key)).toEqual(['cyclone', 'wind_waker']);

    // Invis initiators recommend Glimmer Cape, Aeon Disk, and Eul's/Wind Waker under distinct accurate tags
    const rikiCounters = kbCountersForHero('riki') as any;
    expect(rikiCounters.counter_items_by_tag.invis_save.map((i: any) => i.key)).toEqual(['glimmer_cape']);
    expect(rikiCounters.counter_items_by_tag.save_combo_breaker.map((i: any) => i.key)).toEqual(['aeon_disk']);
    expect(rikiCounters.counter_items_by_tag.save_invulnerable.map((i: any) => i.key)).toEqual(['cyclone', 'wind_waker']);
  });

  it('precomputes deterministic opportunity-cost fields (gold_cost_in_farm_minutes, share_of_20m_gold_pct) and upgraded killerWikiMechanics in build_check', () => {
    const syntheticMatch = {
      match_id: trace.match_id,
      duration: 2400,
      players: [
        { hero_id: 38, gold_per_min: 520, net_worth: 19000, gold_t: Array.from({ length: 40 }, (_, i) => i * 500) },
      ],
    };
    const res = buildCheck(trace, { hero: 'beastmaster', detail: 'brief' }, { match: syntheticMatch, lang: 'en' }) as any;
    expect(res.my_economy.gold_per_min).toBe(520);
    expect(res.my_economy.gold_at_20_00).toBe(10000);
    expect(res.my_big_items_in_order.length).toBeGreaterThan(0);
    for (const item of res.my_big_items_in_order) {
      if (item.cost > 0) {
        expect(item.gold_cost_in_farm_minutes).toBe(Number((item.cost / 520).toFixed(1)));
        expect(item.share_of_20m_gold_pct).toBe(Number(((item.cost / 10000) * 100).toFixed(1)));
      }
    }

    // Unknown economy (no match, blank trace.gold/net_worth) -> opportunity-cost fields stay omitted, never 0!
    const noEconTrace = { ...trace, gold: undefined, net_worth: undefined };
    const unknownRes = buildCheck(noEconTrace, { hero: 'beastmaster', detail: 'brief' }, { lang: 'en' }) as any;
    expect(unknownRes.my_economy).toBeNull();
    for (const item of unknownRes.my_big_items_in_order) {
      expect(item.gold_cost_in_farm_minutes).toBeUndefined();
      expect(item.share_of_20m_gold_pct).toBeUndefined();
    }

    // Upgraded killerWikiMechanics stays <= 700 bytes and enriches top killers with structured flags/archetypes
    for (const k of res.answers_to_top_killers ?? []) {
      if (k.wiki_mechanics) {
        expect(Buffer.byteLength(JSON.stringify(k.wiki_mechanics), 'utf8')).toBeLessThanOrEqual(700);
      }
    }
  });
});
