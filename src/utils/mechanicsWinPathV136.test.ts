import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';
import { AGENT_TOOLS, runAgentLookup } from '../../lib/agent/consolidatedTools.js';
import { DEEP_REVIEW_PROMPT_VERSION, SUBMIT_REVIEW, deepReviewSystem, verifyReview, verifyText } from '../../lib/agent/deepReview.js';
import { kbHero, kbItem, kbMatchBrief, loadKb } from '../../lib/data/kb/query.js';
import { kbLookup } from '../../lib/agent/wikiLookup.js';
import { buildCheck } from '../../lib/agent/situationTools.js';
import { draftReport } from '../../lib/agent/draftReport.js';
import { itemInfo } from '../../lib/agent/referenceTools.js';
import { heroAbilities } from '../../lib/agent/knowledgeTools.js';
import { fromSnapshot, patchData } from '../../lib/agent/patchData.js';
import { patchDataWithoutCdMc } from '../fixtures/agent/patchDataWithoutCdMc';

const trace = linkHeroNames(JSON.parse(gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString()));
const match = JSON.parse(readFileSync(new URL('../fixtures/agent/match9100904020.scoreboard.json', import.meta.url), 'utf8'));
const trace742a = { ...trace, match_id: 9106070129 };
const trace741f = { ...trace, match_id: 9091400302 };

const CJK_RE = /[\u4e00-\u9fff]/;

describe('PR 4 (Prompt v136): Dota 2 mechanics compiler, KB language isolation, 5-enemy counters & play-to-win upgrade', () => {
  it('KB mechanics compiler accurately classifies control_types, save_defense_types, ignores_status_resistance, and fixes false positives/negatives', () => {
    const ab = (hero: string, key: string) => (kbHero(hero) as any)?.hero?.abilities?.find((a: any) => a.key === key);

    // Fixed false positive: Oracle False Promise is a save/heal, NEVER a control
    const fp = ab('oracle', 'oracle_false_promise');
    expect(fp?.is_control).toBeUndefined();
    expect(fp?.control_types).toBeUndefined();
    expect(fp?.save_defense_types).toEqual(expect.arrayContaining(['damage_negation', 'heal']));

    // Fixed missing hard controls (taunt, root, silence, leash, stun) vs slow-only Epicenter
    expect(ab('legion_commander', 'legion_commander_duel')).toMatchObject({ is_control: true, control_types: expect.arrayContaining(['taunt']) });
    expect(ab('axe', 'axe_berserkers_call')).toMatchObject({ is_control: true, control_types: ['taunt'] });
    expect(ab('winter_wyvern', 'winter_wyvern_winters_curse')).toMatchObject({
      is_control: true,
      control_types: expect.arrayContaining(['taunt']),
      ignores_status_resistance: 'partial',
    });
    expect(ab('necrolyte', 'necrolyte_reapers_scythe')).toMatchObject({
      is_control: true,
      control_types: ['stun'],
      ignores_status_resistance: true,
    });
    expect(ab('crystal_maiden', 'crystal_maiden_frostbite')).toMatchObject({ is_control: true, control_types: expect.arrayContaining(['root']) });
    expect(ab('disruptor', 'disruptor_static_storm')).toMatchObject({ is_control: true, control_types: expect.arrayContaining(['silence']) });
    expect(ab('mars', 'mars_arena_of_blood')).toMatchObject({ is_control: true, control_types: expect.arrayContaining(['leash']) });
    expect(ab('sand_king', 'sandking_burrowstrike')).toMatchObject({ is_control: true, control_types: ['stun'] });
    expect(ab('sand_king', 'sandking_epicenter')?.is_control).toBeUndefined();
    expect(ab('sand_king', 'sandking_epicenter')?.control_types).toBeUndefined();

    // Save/defense taxonomy across key defensive & anti-heal spells
    expect(ab('dazzle', 'dazzle_shallow_grave')?.save_defense_types).toEqual(expect.arrayContaining(['damage_negation']));
    expect(ab('omniknight', 'omniknight_martyr')?.save_defense_types).toEqual(expect.arrayContaining(['debuff_immunity']));
    expect(ab('obsidian_destroyer', 'obsidian_destroyer_astral_imprisonment')?.save_defense_types).toEqual(expect.arrayContaining(['hidden']));
    expect(ab('pugna', 'pugna_decrepify')?.save_defense_types).toEqual(expect.arrayContaining(['ethereal']));
    expect(ab('abaddon', 'abaddon_aphotic_shield')?.save_defense_types).toEqual(expect.arrayContaining(['damage_shield']));
    expect(ab('ancient_apparition', 'ancient_apparition_ice_blast')?.save_defense_types).toEqual(expect.arrayContaining(['anti_heal']));
  });

  it('KB items-and-counters enriches dispel_tier, 7.42a capabilities, CJK-free active_mechanics, tightened Break, and 4 new threat archetypes', () => {
    const itemOf = (k: string) => (kbItem(k) as any)?.item;
    expect(itemOf('nullifier')).toMatchObject({
      dispel_tier: 'continuous',
      capabilities: expect.arrayContaining(['dispel_enemy']),
      active_mechanics: expect.stringMatching(/60%/),
    });
    expect(itemOf('aeon_disk')).toMatchObject({ dispel_tier: 'strong', capabilities: expect.arrayContaining(['status_resistance']) });
    expect(itemOf('lotus_orb')).toMatchObject({ dispel_tier: 'basic', capabilities: expect.arrayContaining(['spell_reflect', 'dispel_ally']) });
    expect(itemOf('black_king_bar')).toMatchObject({ dispel_tier: 'basic', capabilities: expect.arrayContaining(['debuff_immune']) });
    expect(itemOf('cyclone')).toMatchObject({ dispel_tier: 'basic', capabilities: expect.arrayContaining(['save_invulnerable', 'dispel_enemy']) });
    expect(itemOf('blink')).toMatchObject({ capabilities: expect.arrayContaining(['blink_initiation', 'gap_closer']), active_mechanics: expect.stringMatching(/3s/) });
    expect(itemOf('blade_mail')?.capabilities).toContain('damage_return');
    expect(itemOf('monkey_king_bar')?.capabilities).toContain('true_strike');
    expect(itemOf('butterfly')?.capabilities).toContain('evasion');
    expect(itemOf('sange_and_yasha')?.capabilities).toContain('status_resistance');
    expect(itemOf('skadi')?.capabilities).toContain('anti_heal');
    expect(itemOf('spirit_vessel')?.capabilities).toContain('anti_heal');
    // 7.42a factual accuracy: Shiva's Guard does NOT reduce healing in 7.42a
    expect(itemOf('shivas_guard')?.capabilities ?? []).not.toContain('anti_heal');

    // Threat counter archetypes: tightened break_vulnerable_passive + 4 new archetypes
    const kb = loadKb();
    const byId = new Map((kb?.itemsAndCounters?.threat_counter_archetypes ?? []).map((a: any) => [a.id, a]));
    const brk: any = byId.get('break_vulnerable_passive');
    expect(brk.heroes).toEqual(expect.arrayContaining(['phantom_assassin', 'bristleback', 'huskar', 'tidehunter', 'spectre', 'shredder']));
    // Medusa Mana Shield is NOT breakable -> excluded from break_vulnerable_passive
    expect(brk.heroes).not.toContain('medusa');

    expect((byId.get('evasion_core') as any)?.heroes).toContain('phantom_assassin');
    expect((byId.get('evasion_core') as any)?.recommended_items).toEqual(expect.arrayContaining(['monkey_king_bar', 'bloodthorn']));
    expect((byId.get('ally_save_support') as any)?.heroes).toEqual(expect.arrayContaining(['oracle', 'dazzle', 'abaddon', 'shadow_demon', 'winter_wyvern', 'omniknight']));
    expect((byId.get('ranged_backline_artillery') as any)?.heroes).toEqual(expect.arrayContaining(['sniper', 'drow_ranger', 'arc_warden', 'muerta']));
    expect((byId.get('mana_shield_or_drain_sensitive') as any)?.heroes).toContain('medusa');
    expect((byId.get('mana_shield_or_drain_sensitive') as any)?.recommended_items).toEqual(expect.arrayContaining(['diffusal_blade', 'disperser']));
  });

  it('kbLookup strips all CJK in EN and RU across every mode while keeping ZH intact, and emits patch-matched ability kb_verified_facts only when exact', () => {
    const queries: any[] = [
      { mode: 'rule', query: 'dispel' },
      { mode: 'hero', hero: 'phantom_assassin' },
      { mode: 'hero', hero: 'oracle', ability: 'oracle_false_promise' },
      { mode: 'item', item: 'nullifier' },
      { mode: 'interact', heroes: ['beastmaster', 'phantom_assassin', 'axe', 'oracle'], items: ['black_king_bar', 'nullifier'] },
      { mode: 'counters', hero: 'phantom_assassin' },
      { mode: 'macro', role: 'pos3', bracket: 'la' },
      { mode: 'units', query: 'tormentor' },
    ];
    for (const lang of ['en', 'ru'] as const) {
      for (const q of queries) {
        const res = kbLookup(trace742a, q, { lang });
        expect(CJK_RE.test(JSON.stringify(res)), `CJK leaked in lang=${lang} mode=${q.mode}`).toBe(false);
      }
    }
    // ZH preserves localized Chinese strings
    const zhHero: any = kbLookup(trace742a, { mode: 'hero', hero: 'phantom_assassin' }, { lang: 'zh' });
    expect(CJK_RE.test(JSON.stringify(zhHero))).toBe(true);

    // Patch-matched kb_ability emits structured kb_verified_facts (cd, vals; mc ONLY when release-exact), never on 7.41f or unknown patch
    const ab742: any = kbLookup(trace, { mode: 'hero', hero: 'tidehunter', ability: 'tidehunter_ravage' }, { lang: 'en' });
    expect(ab742.patch_matched).toBe(true);
    expect(ab742.ability?.cd).toEqual([150, 145, 140]);
    expect(ab742.ability?.mc).toEqual([125, 225, 325]);
    expect(ab742.kb_verified_facts?.durations).toEqual(expect.arrayContaining([150, 145, 140]));
    expect(ab742.kb_verified_facts?.constants).toEqual(expect.arrayContaining([125, 225, 325]));

    const ab742a: any = kbLookup(trace742a, { mode: 'hero', hero: 'tidehunter', ability: 'tidehunter_ravage' }, { lang: 'en' });
    expect(ab742a.patch_matched).toBe(true);
    expect(ab742a.ability?.cd).toEqual([150, 145, 140]);
    expect(ab742a.ability?.mc).toEqual([125, 225, 325]);
    expect(ab742a.kb_verified_facts?.durations).toEqual(expect.arrayContaining([150, 145, 140]));
    expect(ab742a.kb_verified_facts?.constants).toEqual(expect.arrayContaining([125, 225, 325]));
    expect((ab742a.gaps ?? []).some((g: any) => g.topic === 'ability_mana_cost')).toBe(false);

    const ab741f: any = kbLookup(trace741f, { mode: 'hero', hero: 'tidehunter', ability: 'tidehunter_ravage' }, { lang: 'en' });
    expect(ab741f.patch_matched).toBe(false);
    expect(ab741f.kb_verified_facts).toBeUndefined();

    const abUnknown: any = kbLookup({ ...trace, match_id: undefined }, { mode: 'hero', hero: 'tidehunter', ability: 'tidehunter_ravage' }, { lang: 'en' });
    expect(abUnknown.patch_matched).toBe(false);
    expect(abUnknown.kb_verified_facts).toBeUndefined();
  });

  it('item_analysis surfaces 5-enemy enemy_kit_mechanics (even with 0 deaths), keeps break_vulnerable_passive + MKB/Silver Edge, and honors Unknown != false on blanked KB', () => {
    const briefWrapped: any = runAgentLookup(trace, 'item_analysis', { hero: 'beastmaster' }, { lang: 'en', match });
    const build = briefWrapped.build;

    // Covers all 5 enemies, not only top-2 killers
    expect(Array.isArray(build.enemy_kit_mechanics)).toBe(true);
    expect(build.enemy_kit_mechanics).toHaveLength(5);
    const paKit = build.enemy_kit_mechanics.find((e: any) => e.enemy === 'phantom_assassin');
    expect(paKit?.breakable_passives).toEqual(expect.arrayContaining(['immaterial', 'coup_de_grace']));
    expect(paKit?.counter_archetypes).toEqual(expect.arrayContaining(['root_dependent_catch', 'evasion_core', 'break_vulnerable_passive']));

    // PA in answers_to_top_killers retains break_vulnerable_passive alongside other archetypes and surfaces MKB + Silver Edge in kit_counter_items
    const paKiller = build.answers_to_top_killers.find((k: any) => k.killer === 'phantom_assassin');
    expect(paKiller?.counter_mechanics?.map((c: any) => c.id)).toEqual(expect.arrayContaining(['root_dependent_catch', 'evasion_core', 'break_vulnerable_passive']));
    const paKitCounters = new Set((paKiller?.kit_counter_items ?? []).map((x: any) => x.item));
    expect(paKitCounters.has('monkey_king_bar')).toBe(true);
    expect(paKitCounters.has('silver_edge')).toBe(true);
    expect(paKitCounters.has('aeon_disk')).toBe(true);
    expect(paKitCounters.has('blade_mail')).toBe(true);
    // Passive raw stats stay out of kit_counter_items
    for (const item of paKiller?.kit_counter_items ?? []) {
      for (const w of item.how ?? []) expect(['armor', 'evasion', 'magic_resistance']).not.toContain(w);
    }

    // 0-death game: enemy_kit_mechanics STILL populates all 5 enemies for offensive/win-condition itemization
    const zeroDeathTrace = { ...trace, deaths: [] };
    const zeroDeathBuild: any = buildCheck(zeroDeathTrace, { hero: 'beastmaster' }, { lang: 'en', match });
    expect(zeroDeathBuild.answers_to_top_killers).toEqual([]);
    expect(zeroDeathBuild.enemy_kit_mechanics).toHaveLength(5);

    // Blanked KB source: enemy_kit_mechanics stays null (never []) with explicit gap
    const blankKbBuild: any = buildCheck(trace, { hero: 'beastmaster' }, { lang: 'en', match, kbOpts: { dataDir: '/nonexistent/kb-dir' } });
    expect(blankKbBuild.enemy_kit_mechanics).toBeNull();
    expect(blankKbBuild.gaps).toContainEqual(expect.objectContaining({ topic: 'enemy_kit_mechanics' }));
  });

  it('draft_and_timing stays compact (<26 KB), includes Scepter/Shard granted spells, and builds a <1500B side-by-side 5v5 match_kb_interactions map', () => {
    const res: any = runAgentLookup(trace, 'draft_and_timing', { hero: 'beastmaster' }, { lang: 'en', match });
    expect(JSON.stringify(res).length).toBeLessThan(26_000);

    const mki = res.draft.match_kb_interactions;
    expect(mki).toBeTruthy();
    expect(JSON.stringify(mki).length).toBeLessThan(1500);
    expect(mki.my_team).toEqual(expect.objectContaining({
      hard_controls: expect.any(Array),
      saves_and_immunities: expect.any(Array),
      bkb_piercing_threats: expect.any(Array),
      breakable_passives: expect.any(Array),
      linkens_and_lotus_targets: expect.any(Array),
    }));
    expect(mki.enemy).toEqual(expect.objectContaining({
      hard_controls: expect.any(Array),
      breakable_passives: expect.arrayContaining([expect.stringMatching(/^phantom_assassin:/)]),
    }));
    expect(Array.isArray(mki.dispellable_enemy_buffs)).toBe(true);

    // Lineup with Oracle/Abaddon surfaces basic_and_strong_dispels + saves_and_immunities side-by-side
    const dispelBrief: any = kbMatchBrief([
      { key: 'oracle', side: 'my_team' },
      { key: 'abaddon', side: 'enemy' },
    ]);
    expect(dispelBrief.my_team.basic_and_strong_dispels).toEqual(expect.arrayContaining([expect.stringContaining('oracle:fortunes_end')]));
    expect(dispelBrief.enemy.basic_and_strong_dispels).toEqual(expect.arrayContaining([expect.stringContaining('abaddon:aphotic_shield')]));

    // Scepter/Shard-granted spells are included in signature_abilities tagged with_scepter / with_shard
    const enchTrace: any = {
      ...trace742a,
      heroes: trace.heroes.map((h: any, i: number) => (i === 5 ? { ...h, key: 'enchantress', npc: 'npc_dota_hero_enchantress' } : h)),
    };
    const dEnch: any = draftReport(enchTrace, { hero: 'enchantress' }, { lang: 'en' });
    const ench = dEnch.lineups.my_team.find((x: any) => x.hero === 'enchantress');
    expect(ench.signature_abilities).toEqual(expect.arrayContaining([
      expect.objectContaining({ ability: 'enchantress_little_friends', granted_by: 'with_scepter' }),
      expect.objectContaining({ ability: 'enchantress_bunny_hop', granted_by: 'with_shard' }),
    ]));

    // Blanked KB source: match_kb_interactions stays null with explicit gap (Unknown != false)
    const blankDraft: any = draftReport(trace, { hero: 'beastmaster' }, { lang: 'en', kbOpts: { dataDir: '/nonexistent/kb-dir' } });
    expect(blankDraft.match_kb_interactions).toBeNull();
    expect(blankDraft.gaps).toContainEqual(expect.objectContaining({ topic: 'match_kb_interactions' }));
    expect(kbMatchBrief([], { dataDir: '/nonexistent/kb-dir' })).toBeNull();
  });

  it('reference_lookup surfaces item cooldown/mana_cost/kb_mechanics and ability mana_cost on 7.42/7.42a, and honors Unknown != false on historical 7.41f and blanked sources', () => {
    // 7.42 live item lookup: cooldown, mana_cost, kb_mechanics present and verified by verifyReview
    const glimmer: any = itemInfo(trace, { item: 'glimmer_cape' }, { lang: 'en' });
    expect(glimmer).toMatchObject({
      patch: '7.42',
      cooldown: 15,
      mana_cost: 125,
      kb_mechanics: {
        capabilities: expect.arrayContaining(['barrier_magic', 'invis_save']),
        active_mechanics: expect.stringContaining('375'),
      },
      gaps: [],
    });
    const check = verifyReview({
      verdict: 'Glimmer Cape blocks 375 magic damage.',
      findings: [{
        title: 'Build Glimmer Cape',
        claim: 'Glimmer Cape costs 2150 gold.',
        fix: 'Hold Glimmer Cape for magic burst.',
        evidence: [{ refs: ['item_info:glimmer_cape'], fact: 'Glimmer Cape has a 15s cooldown and costs 125 mana.' }],
      }],
      blind_spots: [],
    }, [glimmer]);
    expect(check.problems.filter((p: any) => p.where === 'evidence' || p.where === 'finding')).toEqual([]);

    // 7.42a changed item (skadi) gets kb_mechanics on 7.42a, NOT back-ported onto 7.42
    expect((itemInfo(trace742a, { item: 'skadi' }, { lang: 'en' }) as any).kb_mechanics?.capabilities).toContain('anti_heal');
    expect((itemInfo(trace, { item: 'skadi' }, { lang: 'en' }) as any).kb_mechanics).toBeUndefined();

    // 7.42 abilities lookup surfaces mana_cost
    const tide742: any = heroAbilities(trace, { hero: 'tidehunter' }, { lang: 'en' });
    expect(tide742.abilities.find((a: any) => a.ability === 'tidehunter_ravage')?.mana_cost).toEqual([125, 225, 325]);

    // Historical 7.41f: its snapshot was rebuilt from the 7.41f game files (Client 6933) and records that release's
    // own cooldowns and mana costs, so they are told from it and no gap is raised. kb_mechanics, compiled for
    // 7.42a, is still not back-ported.
    const snap741f = JSON.parse(readFileSync(new URL('../../lib/data/constants/patches/7.41f.json', import.meta.url), 'utf8'));
    expect(snap741f.items.glimmer_cape).toMatchObject({ cd: 15, mc: 125 });
    const glimmer741: any = itemInfo(trace741f, { item: 'glimmer_cape' }, { lang: 'en' });
    expect(glimmer741).toMatchObject({ patch: '7.41f', cooldown: 15, mana_cost: 125 });
    expect(glimmer741.kb_mechanics).toBeUndefined();
    expect(glimmer741.gaps).not.toContainEqual(expect.objectContaining({ topic: 'item_cooldown_mana_cost' }));

    const tide741: any = heroAbilities(trace741f, { hero: 'tidehunter' }, { lang: 'en' });
    expect(tide741.abilities.find((a: any) => a.ability === 'tidehunter_ravage')?.mana_cost).toEqual([125, 225, 325]);
    expect(tide741.gaps).not.toContainEqual(expect.objectContaining({ topic: 'ability_mana_cost_for_this_patch' }));
    // A release's own number, not the current one: Freezing Field costs 200/400/600 mana in 7.41f, 250/425/600 in 7.42a.
    const fieldMana = (t: any) => (heroAbilities(t, { hero: 'crystal_maiden' }, { lang: 'en' }) as any).abilities.find((a: any) => a.ability === 'crystal_maiden_freezing_field')?.mana_cost;
    expect(fieldMana(trace741f)).toEqual([200, 400, 600]);
    expect(fieldMana(trace742a)).toEqual([250, 425, 600]);

    // The same release from a snapshot that does not record them (as 7.41f's was before the rebuild): the values
    // are left out, never 7.42's, and the gap says what is missing and for which release.
    const pd741fBlank = patchDataWithoutCdMc('7.41f');
    expect(Object.values(pd741fBlank.items).some((x: any) => x?.cd != null || x?.mc != null)).toBe(false);
    const glimmerBlank: any = itemInfo(trace741f, { item: 'glimmer_cape' }, { lang: 'en', patchData: pd741fBlank });
    expect(glimmerBlank.patch).toBe('7.41f');
    expect(glimmerBlank.cooldown).toBeUndefined();
    expect(glimmerBlank.mana_cost).toBeUndefined();
    expect(glimmerBlank.kb_mechanics).toBeUndefined();
    expect(glimmerBlank.gaps).toContainEqual({ topic: 'item_cooldown_mana_cost', reason: 'cooldown_mana_cost_not_in_release_snapshot_for_7.41f' });
    const tideBlank: any = heroAbilities(trace741f, { hero: 'tidehunter' }, { lang: 'en', patchData: pd741fBlank });
    expect(tideBlank.abilities.find((a: any) => a.ability === 'tidehunter_ravage')?.mana_cost).toBeUndefined();
    expect(tideBlank.gaps).toContainEqual({ topic: 'ability_mana_cost_for_this_patch', reason: 'mana_cost_not_in_release_snapshot_for_7.41f' });

    // Blanked snapshot + constants source on 7.42: omits cd/mc (never 0/false) + emits gap
    const pd742NoCdMc = {
      ...patchData('7.42'),
      items: Object.fromEntries(
        Object.entries(patchData('7.42').items).map(([k, v]: [string, any]) => {
          const { cd: _cd, mc: _mc, ...rest } = v ?? {};
          return [k, rest];
        }),
      ),
    };
    const blankConst: any = itemInfo(trace, { item: 'glimmer_cape' }, { lang: 'en', patchData: pd742NoCdMc, constItems: {} });
    expect(blankConst.cooldown).toBeUndefined();
    expect(blankConst.mana_cost).toBeUndefined();
    expect(blankConst.gaps).toContainEqual({ topic: 'item_cooldown_mana_cost', reason: 'not_in_constants_item_data' });

    // Batch item lookup via `match_patch_data({ kind: 'item', items: [...] })` resolves each item cleanly
    const batchItems: any = runAgentLookup(trace, 'match_patch_data', { kind: 'item', items: ['blink', 'glimmer_cape'] }, { lang: 'en' });
    expect(batchItems.items).toHaveLength(2);
    expect(batchItems.items[0]).toMatchObject({ ref: 'item_info:blink', cooldown: 15 });
    expect(batchItems.items[1]).toMatchObject({ ref: 'item_info:glimmer_cape', cooldown: 15, mana_cost: 125 });
  });

  it('Prompt v136+ obeys all hard tool/prompt budget caps and guides play-to-win coaching without fixed judgment rules', () => {
    expect(DEEP_REVIEW_PROMPT_VERSION).toBeGreaterThanOrEqual(136);
    expect(AGENT_TOOLS.length).toBe(23);
    for (const t of AGENT_TOOLS) expect(t.description.length).toBeLessThanOrEqual(450);
    expect(AGENT_TOOLS.find((t) => t.name === 'mechanics_lookup')!.description.length).toBeLessThanOrEqual(300);

    const toolsJson = JSON.stringify(AGENT_TOOLS.map(({ name, description, input_schema }) => ({ name, description, input_schema })));
    const submitJson = JSON.stringify(SUBMIT_REVIEW);
    const en = deepReviewSystem('en');
    const zh = deepReviewSystem('zh');
    expect(Buffer.byteLength(en, 'utf8')).toBeLessThan(10_000);
    expect(toolsJson.length + en.length + submitJson.length).toBeLessThan(20_000);
    expect(toolsJson.length + zh.length + submitJson.length).toBeLessThan(20_000);

    expect(en).toContain('Upstream root cause');
    expect(en).toContain('match_kb_interactions');
    expect(en).toContain('enemy_kit_mechanics');
  });

  it('Codex P1 regressions: Bloodthorn True Strike scope, ability value unit classification, and exact letter-release mana costs', () => {
    // P1 #1: Bloodthorn True Strike is restricted to the caster and units they control, never every attacker.
    const btKb = (kbItem('bloodthorn') as any)?.item;
    expect(btKb?.active_mechanics).toMatch(/caster and units they control/i);
    expect(btKb?.active_mechanics).not.toMatch(/True Strike for all attacks/i);
    const btInfo: any = itemInfo(trace742a, { item: 'bloodthorn' }, { lang: 'en' });
    expect(btInfo.kb_mechanics?.active_mechanics).toMatch(/caster and units they control/i);
    expect(btInfo.kb_mechanics?.active_mechanics).not.toMatch(/True Strike for all attacks/i);

    // P1 #2: Preserve numeric units in extractAbilityVerifiedFacts — DPS rates are NOT durations, SLOW DURATION is NOT a percentage.
    const viperRes: any = kbLookup(trace742a, { mode: 'hero', hero: 'viper', ability: 'viper_viper_strike' }, { lang: 'en' });
    expect(viperRes.patch_matched).toBe(true);
    expect(viperRes.kb_verified_facts?.constants).toEqual(expect.arrayContaining([70, 110, 150]));
    expect(viperRes.kb_verified_facts?.durations).toContain(6);
    expect(viperRes.kb_verified_facts?.durations).not.toContain(110);
    expect(verifyText('Viper Strike lasts 110 seconds.', [], [], { lang: 'en', kbSources: [viperRes] }).ok).toBe(false);
    expect(verifyText('Viper Strike lasts 6 seconds and deals 110 damage per second.', [], [], { lang: 'en', kbSources: [viperRes] }).ok).toBe(true);

    const daggerRes: any = kbLookup(trace742a, { mode: 'hero', hero: 'phantom_assassin', ability: 'phantom_assassin_stifling_dagger' }, { lang: 'en' });
    expect(daggerRes.patch_matched).toBe(true);
    expect(daggerRes.kb_verified_facts?.durations).toEqual(expect.arrayContaining([2.1, 2.4, 2.7, 3]));
    expect(daggerRes.kb_verified_facts?.percentages).toContain(50);
    expect(daggerRes.kb_verified_facts?.percentages).not.toContain(2.7);
    expect(verifyText('Stifling Dagger slows for 2.7 seconds.', [], [], { lang: 'en', kbSources: [daggerRes] }).ok).toBe(true);

    // P1 #3: Never copy 7.42 constants mana costs onto a 7.42a match (Snapfire Lil' Shredder changed 70/80/90/100 -> 60/65/70/75 in 7.42a).
    // Now that 7.42a snapshots include Valve-derived `mc`, 7.42a returns its own exact [60, 65, 70, 75] without falling back to 7.42 constants.
    const snap742a: any = heroAbilities(trace742a, { hero: 'snapfire' }, { lang: 'en' });
    expect(snap742a.patch).toBe('7.42a');
    expect(snap742a.abilities.find((a: any) => a.ability === 'snapfire_lil_shredder')?.mana_cost).toEqual([60, 65, 70, 75]);
    expect((snap742a.gaps ?? []).some((g: any) => g.topic === 'ability_mana_cost_for_this_patch')).toBe(false);

    const snapKb742a: any = kbLookup(trace742a, { mode: 'hero', hero: 'snapfire', ability: 'snapfire_lil_shredder' }, { lang: 'en' });
    expect(snapKb742a.patch_matched).toBe(true);
    expect(snapKb742a.ability?.mc).toEqual([60, 65, 70, 75]);
    expect(snapKb742a.kb_verified_facts?.constants).toEqual(expect.arrayContaining([60, 65, 70, 75]));
    expect(snapKb742a.kb_verified_facts?.constants ?? []).not.toContain(80);
    expect(snapKb742a.kb_verified_facts?.constants ?? []).not.toContain(90);
    expect(snapKb742a.kb_verified_facts?.constants ?? []).not.toContain(100);
    expect((snapKb742a.gaps ?? []).some((g: any) => g.topic === 'ability_mana_cost')).toBe(false);

    // Proof exactConstRelease is still NEVER relaxed: a synthetic letter release snapshot (`7.42x`) without `mc`
    // must keep `hasManaCost: false` and omit `mc` rather than copying 7.42's [70, 80, 90, 100].
    const synth742x = fromSnapshot({
      release: '7.42x',
      major: '7.42',
      items: {},
      heroes: {
        npc_dota_hero_snapfire: [{ id: 'snapfire_lil_shredder', en: "Lil' Shredder", dmg: 'P', cd: [21, 18, 15, 12] }],
      },
    });
    expect(synth742x.hasManaCost).toBe(false);
    expect(synth742x.heroAbilities(128)?.find((a: any) => a.id === 'snapfire_lil_shredder')?.mc).toBeUndefined();

    // On exact 7.42 match (matching constants/meta.json patch === '7.42'), Snapfire Lil' Shredder returns exact 7.42 mana_cost with no mana_cost gap.
    const snap742: any = heroAbilities(trace, { hero: 'snapfire' }, { lang: 'en' });
    expect(snap742.patch).toBe('7.42');
    expect(snap742.abilities.find((a: any) => a.ability === 'snapfire_lil_shredder')?.mana_cost).toEqual([70, 80, 90, 100]);
    expect((snap742.gaps ?? []).some((g: any) => g.topic === 'ability_mana_cost_for_this_patch')).toBe(false);
  });

  it('Codex Round 2 regressions: upgrade-granted tags in compact maps, Skadi % attack speed, scoped ignores_status_resistance, and physical_damage_barrier vs attacks', () => {
    // Round 2 P1 #1: Preserve with_shard / with_scepter on upgrade-granted abilities in enemy_kit_mechanics, kbMatchBrief, and brief their_abilities.
    const traceST: any = structuredClone(trace);
    const myTeam = traceST.heroes.find((h: any) => h.key === 'beastmaster').team;
    const enemies = traceST.heroes.filter((h: any) => h.team !== myTeam);
    enemies[0].key = 'sniper';
    enemies[1].key = 'tusk';
    enemies[2].key = 'necrolyte';

    const stBrief: any = buildCheck(traceST, { hero: 'beastmaster', detail: 'brief' }, { lang: 'en' });
    const sniperKit = stBrief.enemy_kit_mechanics.find((r: any) => r.enemy === 'sniper');
    const tuskKit = stBrief.enemy_kit_mechanics.find((r: any) => r.enemy === 'tusk');
    const necroKit = stBrief.enemy_kit_mechanics.find((r: any) => r.enemy === 'necrolyte');

    expect(sniperKit?.hard_controls).toContain('concussive_grenade(disarm/forced_movement/stun,with_shard)');
    expect(tuskKit?.hard_controls).toContain('walrus_kick(forced_movement/stun,bkb,with_scepter)');
    expect(tuskKit?.dispellable_buffs).toContain('drinking_buddies(with_shard)');
    expect(tuskKit?.linkens_lotus_targets).toContain('walrus_kick(with_scepter)');
    expect(necroKit?.saves_and_defense).toContain('death_seeker(hidden,with_shard)');
    expect(necroKit?.linkens_lotus_targets).toContain('death_seeker(with_shard)');

    const stMatchBrief: any = kbMatchBrief([
      { slug: 'beastmaster', side: 'me' },
      { slug: 'sniper', side: 'enemy' },
      { slug: 'tusk', side: 'enemy' },
    ]);
    expect(stMatchBrief.enemy.hard_controls).toContain('sniper:concussive_grenade(disarm/forced_movement,with_shard)');
    expect(stMatchBrief.enemy.hard_controls).toContain('tusk:walrus_kick(forced_movement/stun,bkb,with_scepter)');
    expect(stMatchBrief.enemy.bkb_piercing_threats).toContain('tusk:walrus_kick(with_scepter)');
    expect(stMatchBrief.enemy.linkens_and_lotus_targets).toContain('tusk:walrus_kick(L/R,with_scepter)');
    expect(stMatchBrief.dispellable_enemy_buffs).toContain('tusk:drinking_buddies(with_shard)');
    expect(Buffer.byteLength(JSON.stringify(stMatchBrief), 'utf8')).toBeLessThan(1500);

    // Brief their_abilities also preserves granted_by (e.g. Phantom Assassin Scepter Fan of Knives).
    const paBriefBuild: any = buildCheck(trace, { hero: 'beastmaster', detail: 'brief' }, { lang: 'en', match });
    const paKillerBrief = paBriefBuild.answers_to_top_killers.find((k: any) => k.killer === 'phantom_assassin');
    const fanOfKnives = paKillerBrief?.their_abilities?.find((a: any) => a.ability === 'phantom_assassin_fan_of_knives');
    expect(fanOfKnives?.granted_by).toBe('scepter');

    // Round 2 P1 #2: Skadi retains percentage-based attack speed reduction (-25%, never flat -25 attack speed).
    const skadiKb = (kbItem('skadi') as any)?.item;
    expect(skadiKb?.active_mechanics).toMatch(/-25% attack speed/i);
    expect(skadiKb?.active_mechanics).not.toMatch(/-25 attack speed/i);
    const skadiInfo: any = itemInfo(trace742a, { item: 'skadi' }, { lang: 'en' });
    expect(skadiInfo.kb_mechanics?.active_mechanics).toMatch(/-25% attack speed/i);
    expect(skadiInfo.kb_mechanics?.active_mechanics).not.toMatch(/-25 attack speed/i);

    // Round 2 P1 #3: Effect-scoped ignores_status_resistance (never unconditional true when control stun is SR-affected).
    const ab = (hero: string, key: string) => (kbHero(hero) as any)?.hero?.abilities?.find((a: any) => a.key === key);
    expect(ab('skeleton_king', 'skeleton_king_hellfire_blast')).toMatchObject({
      control_types: ['stun'],
      ignores_status_resistance: 'partial',
    });
    expect(ab('tusk', 'tusk_snowball')).toMatchObject({
      control_types: ['stun'],
      ignores_status_resistance: 'partial',
    });
    expect(ab('dark_willow', 'dark_willow_cursed_crown')).toMatchObject({
      control_types: ['stun'],
      ignores_status_resistance: 'partial',
    });
    expect(ab('puck', 'puck_dream_coil')?.ignores_status_resistance).toBe('partial');
    expect(ab('faceless_void', 'faceless_void_time_walk')?.ignores_status_resistance).toBe('with_scepter');
    // Unconditional true stays intact for abilities whose enemy effects all ignore status resistance.
    expect(ab('necrolyte', 'necrolyte_reapers_scythe')?.ignores_status_resistance).toBe(true);
    expect(ab('pudge', 'pudge_meat_hook')?.ignores_status_resistance).toBe(true);
    expect(ab('tiny', 'tiny_toss')?.ignores_status_resistance).toBe(true);
    expect(ab('viper', 'viper_viper_strike')?.ignores_status_resistance).toBe(true);
    // Also verify kbLookup surfaces 'partial' (not true) for Wraithfire Blast.
    const wkKb: any = kbLookup(trace742a, { mode: 'hero', hero: 'skeleton_king', ability: 'skeleton_king_hellfire_blast' }, { lang: 'en' });
    expect(wkKb.ability?.ignores_status_resistance).toBe('partial');

    // Round 2 P2 #4: Solar Crest surfaces via physical_damage_barrier against attack killer PA (in other_answers & brief kit_counter_items, not stop_it).
    const paFullBuild: any = buildCheck(trace, { hero: 'beastmaster' }, { lang: 'en', match });
    const paKillerFull = paFullBuild.answers_to_top_killers.find((k: any) => k.killer === 'phantom_assassin');
    expect(paKillerFull.items_acting_on_their_damage.against_their).toBe('attacks');
    expect(paKillerFull.items_acting_on_their_damage.stop_it.map((x: any) => x.item)).not.toContain('solar_crest');
    const solarFull = paKillerFull.items_acting_on_their_damage.other_answers.find((x: any) => x.item === 'solar_crest');
    expect(solarFull?.how).toContain('physical_damage_barrier');
    const solarBrief = paKillerBrief.kit_counter_items.find((x: any) => x.item === 'solar_crest');
    expect(solarBrief?.how).toContain('physical_damage_barrier');
  });

  it('Codex Round 3 regressions: patch-scoped enemy_kit_mechanics & match_kb_interactions (7.41f Undying) and dispel-tier matching in kit_counter_items (Lion vs Skywrath)', () => {
    // Round 3 P1 #1 (updated in v137): Historical 7.41f trace with enemy Undying must STILL NEVER emit
    // 7.42a Zombie Bite (`bite(silence,with_shard)`), while retaining filtered 7.41f KB mechanics + explicit gap.
    const undy741: any = structuredClone(trace);
    undy741.match_id = 9091400302; // 7.41f
    const myTeam = undy741.heroes.find((h: any) => h.key === 'beastmaster').team;
    const enemies741 = undy741.heroes.filter((h: any) => h.team !== myTeam);
    enemies741[0].key = 'undying';
    enemies741[0].npc = 'npc_dota_hero_undying';

    const build741: any = buildCheck(undy741, { hero: 'beastmaster', detail: 'brief' }, { lang: 'en' });
    expect(build741.data_patch).toBe('7.41f');
    expect(Array.isArray(build741.enemy_kit_mechanics)).toBe(true);
    const undyKit741 = build741.enemy_kit_mechanics.find((e: any) => e.enemy === 'undying');
    expect(undyKit741).toBeTruthy();
    expect(JSON.stringify(undyKit741)).not.toMatch(/bite/i);
    expect(build741.gaps).toContainEqual({
      topic: 'enemy_kit_mechanics',
      reason: 'kb_compiled_for_7.42a_filtered_to_7.41f',
    });

    const draft741: any = draftReport(undy741, { hero: 'beastmaster' }, { lang: 'en' });
    expect(draft741.match_kb_interactions).not.toBeNull();
    expect(JSON.stringify(draft741.match_kb_interactions)).not.toMatch(/undying:bite/i);
    expect(draft741.gaps).toContainEqual({
      topic: 'match_kb_interactions',
      reason: 'kb_compiled_for_7.42a_filtered_to_7.41f',
    });

    // Unresolved/unknown game patch also omits KB mechanics maps with explicit gap (Unknown != false).
    const unkTrace: any = { ...undy741, match_id: undefined };
    const buildUnk: any = buildCheck(unkTrace, { hero: 'beastmaster', detail: 'brief' }, { lang: 'en' });
    expect(buildUnk.enemy_kit_mechanics).toBeNull();
    expect(buildUnk.gaps).toContainEqual({
      topic: 'enemy_kit_mechanics',
      reason: 'game_patch_not_established_kb_compiled_for_7.42a',
    });
    const draftUnk: any = draftReport(unkTrace, { hero: 'beastmaster' }, { lang: 'en' });
    expect(draftUnk.match_kb_interactions).toBeNull();
    expect(draftUnk.gaps).toContainEqual({
      topic: 'match_kb_interactions',
      reason: 'game_patch_not_established_kb_compiled_for_7.42a',
    });

    // Round 3 P1 #2: Match dispel tier before promoting self-dispel items in kit_counter_items.
    const makeSpellKillerBrief = (killerSlug: string) => {
      const t: any = structuredClone(trace);
      const meIdx = t.heroes.findIndex((h: any) => h.key === 'beastmaster');
      const meNpc = t.names.indexOf(t.heroes[meIdx].npc);
      const enemyIdx = t.heroes.findIndex((h: any) => h.team !== t.heroes[meIdx].team);
      const oldNpc = t.heroes[enemyIdx].npc;
      const newNpc = `npc_dota_hero_${killerSlug}`;
      t.heroes[enemyIdx].key = killerSlug;
      t.heroes[enemyIdx].npc = newNpc;
      const oldNameIx = t.names.indexOf(oldNpc);
      t.names[oldNameIx] = newNpc;
      const spellInflIx = t.names.length;
      t.names.push(`${killerSlug}_spell`);
      t.deaths = [[600, meNpc, oldNameIx]];
      t.damage = [[598, oldNameIx, meNpc, spellInflIx, 800], [599, oldNameIx, meNpc, spellInflIx, 800]];
      const b: any = buildCheck(t, { hero: 'beastmaster', detail: 'brief' }, { lang: 'en' });
      return b.answers_to_top_killers.find((x: any) => x.killer === killerSlug);
    };

    // Lion (Earth Spike & Hex are strong-dispel-only): basic-dispel items must NOT be promoted via applies_a_dispel.
    const lionKiller = makeSpellKillerBrief('lion');
    const lionCounters = lionKiller?.kit_counter_items ?? [];
    expect(lionCounters.find((i: any) => i.item === 'guardian_greaves')).toBeUndefined();
    expect(lionCounters.find((i: any) => i.item === 'manta')).toBeUndefined();
    const lionLotus = lionCounters.find((i: any) => i.item === 'lotus_orb');
    expect(lionLotus?.how).toEqual(['reflects_or_blocks_targeted_spells']);
    // Strong-dispel item (Aeon Disk) DOES match Lion's strong-dispel-only debuffs.
    const lionAeon = lionCounters.find((i: any) => i.item === 'aeon_disk');
    expect(lionAeon?.how).toEqual(expect.arrayContaining(['prevents_burst_damage', 'applies_a_dispel']));

    // Skywrath Mage (Ancient Seal & Concussive Shot are basic-dispellable): basic-dispel items ARE promoted cleanly.
    const skyKiller = makeSpellKillerBrief('skywrath_mage');
    const skyCounters = skyKiller?.kit_counter_items ?? [];
    expect(skyCounters.find((i: any) => i.item === 'guardian_greaves')?.how).toContain('applies_a_dispel');
    expect(skyCounters.find((i: any) => i.item === 'manta')?.how).toContain('applies_a_dispel');
    expect(skyCounters.find((i: any) => i.item === 'lotus_orb')?.how).toEqual(
      expect.arrayContaining(['reflects_or_blocks_targeted_spells', 'applies_a_dispel']),
    );
  });

  it('Codex Round 4 regressions: Scepter-tagged effect variants (Arc Warden Flux) and enemy-debuff fallback (Primal Beast Rock Throw)', () => {
    const ab = (hero: string, key: string) => (kbHero(hero) as any)?.hero?.abilities?.find((a: any) => a.key === key);

    // Round 4 P1: Arc Warden Flux silence carries Wiki tag `神杖技能` -> never leaks into unconditional base control_types.
    const flux = ab('arc_warden', 'arc_warden_flux');
    expect(flux?.is_control).toBeUndefined();
    expect(flux?.control_types).toBeUndefined();
    const arcBrief: any = kbMatchBrief([{ key: 'arc_warden', side: 'enemy' }]);
    expect(arcBrief.enemy.hard_controls ?? []).not.toContain('arc_warden:flux(silence)');

    // Round 4 P2: Primal Beast Rock Throw stun carries `敌方暗红色DEBUFF` without `敌方英雄` -> keeps stun + with_shard.
    const rockThrow = ab('primal_beast', 'primal_beast_rock_throw');
    expect(rockThrow).toMatchObject({
      granted_by: 'shard',
      is_control: true,
      control_types: ['stun'],
    });
    const pbBrief: any = kbMatchBrief([{ key: 'primal_beast', side: 'enemy' }]);
    expect(pbBrief.enemy.hard_controls).toContain('primal_beast:rock_throw(stun,with_shard)');

    // Guardrail: self-debuff / dummy-unit `敌方*DEBUFF` effects must NOT leak false enemy controls.
    expect(ab('monkey_king', 'monkey_king_tree_dance')?.is_control).toBeUndefined();
    expect(ab('witch_doctor', 'witch_doctor_voodoo_switcheroo')?.is_control).toBeUndefined();
    expect(ab('batrider', 'batrider_flaming_lasso')?.control_types ?? []).not.toContain('disarm');

    // Round 5 P1: Other-ability conditional effects (`其他技能来源升级`) and cosmetic-only (`饰品专属`) effects
    // must NEVER leak into unconditional base control_types, save_defense_types, or ignores_status_resistance.
    const poisonTouch = ab('dazzle', 'dazzle_poison_touch');
    expect(poisonTouch?.is_control).toBeUndefined();
    expect(poisonTouch?.control_types).toBeUndefined();
    const dazzleBrief: any = kbMatchBrief([{ key: 'dazzle', side: 'enemy' }]);
    expect(dazzleBrief.enemy.hard_controls ?? []).toEqual([]);
    expect(ab('dazzle', 'dazzle_shallow_grave')?.save_defense_types).toEqual(['damage_negation']);
    expect(ab('keeper_of_the_light', 'keeper_of_the_light_illuminate')?.save_defense_types).toBeUndefined();
    expect(ab('queenofpain', 'queenofpain_sonic_wave')?.ignores_status_resistance).toBeUndefined();

    // Round 6 P1: Honor explicit percentage keys (`mana_per_hit_pct`, `percent_damage_per_burn`, `kill_pct`, etc.)
    // even when Valve supplies a label without `%`, while keeping legacy flat attack-speed keys (`attack_speed_bonus_pct`) in constants.
    const manaBreakRes: any = kbLookup(trace742a, { mode: 'hero', hero: 'antimage', ability: 'antimage_mana_break' }, { lang: 'en' });
    expect(manaBreakRes.patch_matched).toBe(true);
    expect(manaBreakRes.kb_verified_facts?.constants).toEqual([25, 30, 35, 40]);
    expect(manaBreakRes.kb_verified_facts?.constants).not.toContain(65);
    expect(manaBreakRes.kb_verified_facts?.constants).not.toContain(4.5);
    expect(manaBreakRes.kb_verified_facts?.percentages).toEqual(expect.arrayContaining([65, 1.8, 2.7, 3.6, 4.5]));
    expect(verifyText('Mana Break burns 4.5% of maximum mana per hit.', [], [], { lang: 'en', kbSources: [manaBreakRes] }).ok).toBe(true);
    expect(verifyText('Mana Break deals 65% of mana burned as damage.', [], [], { lang: 'en', kbSources: [manaBreakRes] }).ok).toBe(true);
    expect(verifyText('Mana Break deals 4.5 damage.', [], [], { lang: 'en', kbSources: [manaBreakRes] }).ok).toBe(false);

    // Sibling percentage keys without `%` in label (`kill_pct`, `arc_lightning_damage_pct`, `move_slow`) vs legacy flat attack-speed keys (`ursa_overpower`).
    const iceBlastRes: any = kbLookup(trace742a, { mode: 'hero', hero: 'ancient_apparition', ability: 'ancient_apparition_ice_blast' }, { lang: 'en' });
    expect(iceBlastRes.kb_verified_facts?.percentages).toEqual(expect.arrayContaining([12, 13, 14]));
    expect(verifyText('Ice Blast shatters below 14% HP.', [], [], { lang: 'en', kbSources: [iceBlastRes] }).ok).toBe(true);

    const overpowerRes: any = kbLookup(trace742a, { mode: 'hero', hero: 'ursa', ability: 'ursa_overpower' }, { lang: 'en' });
    expect(overpowerRes.kb_verified_facts?.constants).toContain(400);
    expect(overpowerRes.kb_verified_facts?.percentages).not.toContain(400);
    expect(verifyText('Overpower grants 400 attack speed.', [], [], { lang: 'en', kbSources: [overpowerRes] }).ok).toBe(true);
    expect(verifyText('Overpower grants 400% attack speed.', [], [], { lang: 'en', kbSources: [overpowerRes] }).ok).toBe(false);
  });
});
