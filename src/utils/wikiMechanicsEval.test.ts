import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import {
  ITEM_SHORT_ALIASES,
  RU_HERO_ALIASES,
  clearWikiCache,
  wikiHero,
  wikiHeroAbilityMechanics,
  wikiInteract,
  wikiItem,
  wikiItemMeta,
  wikiMechanic,
  wikiSearch,
  wikiTable,
} from '../../lib/data/wiki/query.js';
import {
  CN_EN_GLOSSARY,
  CN_RU_GLOSSARY,
  EN_MECHANIC_ALIASES,
  RU_MECHANIC_ALIASES,
  isAllowedWikiUrl,
} from '../../lib/data/wiki/sync.js';
import { patchChanges } from '../../lib/agent/referenceTools.js';
import {
  dispatchWikiQuery,
  isWikiReferenceResult,
  selectGlossary,
  wikiLookup,
} from '../../lib/agent/wikiLookup.js';
import { reviewToolkit, runDeepReview } from '../../lib/agent/deepReview.js';
import { AGENT_DEFAULTS } from '../../lib/agent/loop.js';
import { verifyText } from '../../lib/agent/review/verify.js';
import { deathRow } from '../../lib/agent/deathOverview.js';
import { buildTeamPhaseDossier } from '../../lib/agent/teamAudit.js';
import { linkHeroNames } from '../../packages/review-engine/src/trace/build.js';
import { LLMS_TXT } from '../../lib/llmsTxt.js';
import { accessSnippets, MCP_TOOLS } from '../coach/accessSnippets';

const trace = linkHeroNames(
  JSON.parse(
    gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString(),
  ),
);

describe('Golden Dota 2 Mechanics Benchmark (zero-LLM-cost)', () => {
  it('resolves all 7 canonical mechanics families across EN, ZH, and RU queries under tool budget', () => {
    clearWikiCache();
    const cases: Array<[string, string]> = [
      // Dispel
      ['strong dispel', '驱散'],
      ['undispellable', '驱散'],
      ['развеивание', '驱散'],
      ['сильное развеивание', '驱散'],
      // Debuff immunity / BKB
      ['debuff immunity', '减益免疫'],
      ['бкб', '减益免疫'],
      // Break
      ['break', '破坏'],
      ['истощение', '破坏'],
      // Damage order & formulas
      ['damage order', '伤害结算流程'],
      ['порядок урона', '伤害结算流程'],
      ['magic barrier', '伤害护盾'],
      ['сила предметов', '物品威力'],
      // Illusions & clones
      ['illusions', '幻象'],
      ['иллюзии', '幻象'],
      ['tempest double', '克隆体'],
      // Linken's & Lotus
      ['linkens', '技能抵挡'],
      ['lotus orb', '技能反弹'],
      ['линкен', '技能抵挡'],
      ['лотус', '技能反弹'],
      // Economy / aggro
      ['buyback', '金钱'],
      ['creep aggro', '仇恨'],
    ];

    for (const [query, expectedName] of cases) {
      const res: any = wikiLookup(trace, { query }, { lang: 'en' });
      expect(res.error, `query=${query}`).toBeUndefined();
      expect(res.name, `query=${query}`).toBe(expectedName);
      expect(res.background_only).toBe(true);
      expect(res.truncated, `query=${query} truncated`).toBeUndefined();
      expect(JSON.stringify(res).length, `query=${query} budget`).toBeLessThan(AGENT_DEFAULTS.maxToolChars);
    }
  });

  it('finds tables, formulas, and multi-word queries via wikiSearch v2', () => {
    const formulaArmor: any = wikiSearch({ query: 'armor formula', limit: 8 });
    expect(formulaArmor.kind).toBe('search');
    expect(formulaArmor.results.some((r: any) => r.name === '护甲' || r.mechanism === '护甲')).toBe(true);

    const formulaStatus: any = wikiSearch({ query: 'status resistance formula', limit: 8 });
    expect(formulaStatus.results.some((r: any) => r.name === '状态抗性' || r.mechanism === '状态抗性')).toBe(true);

    const pierceBkb: any = wikiSearch({ query: 'pierce bkb', limit: 8 });
    expect(pierceBkb.results.some((r: any) => r.name === '减益免疫')).toBe(true);

    const attackLanded: any = wikiSearch({ query: 'ATTACK_LANDED', type: 'table', limit: 5 });
    expect(attackLanded.results.some((r: any) => r.kind === 'table' && String(r.name).includes('ATTACK_LANDED'))).toBe(true);

    const fullDisable: any = wikiSearch({ query: '完全控制', limit: 8 });
    expect(fullDisable.results.some((r: any) => r.name === '完全控制' || r.kind === 'table')).toBe(true);

    const ruHero: any = wikiHero({ hero: 'антимаг' });
    expect(ruHero.error).toBeUndefined();
    expect(ruHero.hero).toBe('antimage');
    expect(ruHero.abilities.some((a: any) => Array.isArray(a.key_tags) && a.key_tags.length > 0)).toBe(true);

    for (const [alias, expected] of [
      ['stick', 'magic_stick'],
      ['mango', 'enchanted_mango'],
      ['drums', 'ancient_janggo'],
      ['линкен', 'sphere'],
      ['лотус', 'lotus_orb'],
      ['бкб', 'black_king_bar'],
      ['шива', 'shivas_guard'],
    ]) {
      const itRes: any = wikiItem({ item: alias });
      expect(itRes.error, `item=${alias}`).toBeUndefined();
      expect(itRes.key, `item=${alias}`).toBe(expected);
    }
  });

  it('builds accurate 1-call cross-hero/item interaction matrix (dispels, Break, BKB, root/stun, illusions)', () => {
    // Dispel discriminator: Aeon Disk & Abaddon/LC apply strong dispel; Slark Pounce does NOT apply bkb dispel
    const dispel: any = wikiInteract({
      heroes: ['abaddon', 'legion_commander', 'slark', 'ursa'],
      items: ['aeon_disk', 'silver_edge', 'rapier', 'black_king_bar'],
    });
    expect(dispel.kind).toBe('interact');
    expect(dispel.interactions.applies_strong_dispel.some((e: any) => e.hero === 'abaddon')).toBe(true);
    expect(dispel.interactions.applies_strong_dispel.some((e: any) => e.hero === 'legion_commander')).toBe(true);
    expect(dispel.interactions.applies_strong_dispel.some((e: any) => e.item === 'aeon_disk')).toBe(true);
    expect((dispel.interactions.applies_bkb_dispel ?? []).some((e: any) => e.ability === 'slark_pounce')).toBe(false);
    expect(dispel.interactions.applies_break.some((e: any) => e.item === 'silver_edge')).toBe(true);
    expect(dispel.interactions.tempest_clonable_false.some((e: any) => e.item === 'rapier')).toBe(true);
    expect(dispel.interactions.castable_while_stunned.some((e: any) => e.ability === 'abaddon_borrowed_time')).toBe(true);

    // Upstream Break tag-vs-text contradiction fix: elder_titan_momentum & bristleback_prickly are break_immune
    const breakCheck: any = wikiInteract({
      heroes: ['elder_titan', 'bristleback', 'antimage', 'shredder'],
      topics: ['break', 'cast'],
    });
    expect((breakCheck.interactions.breakable ?? []).some((e: any) => e.ability === 'elder_titan_momentum')).toBe(false);
    expect((breakCheck.interactions.breakable ?? []).some((e: any) => e.ability === 'bristleback_prickly')).toBe(false);
    expect((breakCheck.interactions.break_immune ?? []).some((e: any) => e.ability === 'elder_titan_momentum')).toBe(true);
    expect((breakCheck.interactions.break_immune ?? []).some((e: any) => e.ability === 'bristleback_prickly')).toBe(true);
    expect((breakCheck.interactions.root_blocks_cast ?? []).some((e: any) => e.ability === 'antimage_blink')).toBe(true);
    expect((breakCheck.interactions.root_blocks_cast ?? []).some((e: any) => e.ability === 'shredder_timber_chain')).toBe(true);

    // Match-scoped 10-hero interact via reviewToolkit partitions player-relative sides (me/ally/enemy)
    const kit: any = reviewToolkit({ trace, hero: 'beastmaster', lang: 'en' });
    const matchMatrix: any = kit.runTool('mechanics_lookup', { source: 'wiki', mode: 'interact' });
    expect(matchMatrix.kind).toBe('interact');
    expect(matchMatrix.background_only).toBe(true);
    expect(matchMatrix.teams?.my_team).toContain('beastmaster');
    expect(matchMatrix.teams?.enemy?.length).toBeGreaterThan(0);
    expect(matchMatrix.interactions.pierces_bkb.some((e: any) => e.ability === 'beastmaster_primal_roar' && e.side === 'me')).toBe(true);
  });

  it('preserves effect-target semantics for pierces_bkb (excludes self/ally/illusion-only tags and qualifies partial enemy-hero pierces)', () => {
    // Self-only, ally-only, illusion-only, or creep-only 无视减益免疫 effects must NOT mark pierces_bkb
    const bkbCheck: any = wikiInteract({
      heroes: ['monkey_king', 'sand_king', 'undying', 'abaddon', 'tusk', 'phoenix', 'beastmaster', 'legion_commander', 'faceless_void'],
      items: ['dagon', 'sheepstick', 'helm_of_the_dominator', 'abyssal_blade', 'basher', 'desolator'],
      topics: ['pierces_bkb'],
    });
    const list: any[] = bkbCheck.interactions.pierces_bkb ?? [];
    const abKeys = list.filter((e) => e.hero).map((e) => e.ability);
    const itemKeys = list.filter((e) => e.item).map((e) => e.item);

    expect(abKeys).not.toContain('monkey_king_boundless_strike');
    expect(abKeys).not.toContain('sandking_burrowstrike');
    expect(abKeys).not.toContain('undying_decay');
    expect(abKeys).not.toContain('abaddon_death_coil');
    expect(itemKeys).not.toContain('dagon');
    expect(itemKeys).not.toContain('sheepstick');
    expect(itemKeys).not.toContain('helm_of_the_dominator');

    expect(itemKeys).toContain('abyssal_blade');
    expect(itemKeys).toContain('basher');
    expect(itemKeys).toContain('desolator');

    // Full enemy-hero BKB piercers remain unqualified
    for (const fullAb of ['beastmaster_primal_roar', 'legion_commander_duel', 'faceless_void_chronosphere']) {
      const entry = list.find((e) => e.ability === fullAb);
      expect(entry, fullAb).toBeTruthy();
      expect(entry.note, fullAb).toBeUndefined();
    }

    // Mixed enemy-hero abilities stay explicitly qualified as partial with effect lists
    const snowball = list.find((e) => e.ability === 'tusk_snowball');
    expect(snowball?.note).toBe('partial');
    expect(snowball?.piercing_effects?.length).toBeGreaterThan(0);
    expect(snowball?.blocked_effects?.length).toBeGreaterThan(0);

    const supernova = list.find((e) => e.ability === 'phoenix_supernova');
    expect(supernova?.note).toBe('partial');
    expect(supernova?.piercing_effects?.length).toBeGreaterThan(0);
    expect(supernova?.blocked_effects?.length).toBeGreaterThan(0);

    // Hero ability mechanics map and summary key_tags stay consistent
    expect(wikiHeroAbilityMechanics('monkey_king')?.abilities?.monkey_king_boundless_strike?.pierces_bkb).toBeUndefined();
    expect(wikiHeroAbilityMechanics('tusk')?.abilities?.tusk_snowball?.pierces_bkb).toBe('partial');
    expect(wikiHeroAbilityMechanics('beastmaster')?.abilities?.beastmaster_primal_roar?.pierces_bkb).toBe(true);

    const mkSummary: any = wikiHero({ hero: 'monkey_king' });
    const boundless = mkSummary.abilities.find((a: any) => a.key === 'monkey_king_boundless_strike');
    expect(boundless?.key_tags ?? []).not.toContain('无视减益免疫');

    // Upgrade-gated enemy-hero BKB piercers (Scepter/Shard/Talent) must preserve their upgrade qualifier
    const upBkb: any = wikiInteract({
      heroes: ['faceless_void', 'naga_siren', 'jakiro', 'skeleton_king', 'troll_warlord', 'kunkka'],
      topics: ['pierces_bkb'],
    });
    const upList: any[] = upBkb.interactions.pierces_bkb ?? [];
    expect(upList.find((e) => e.ability === 'faceless_void_time_walk')?.note).toBe('with_scepter');
    expect(upList.find((e) => e.ability === 'naga_siren_ensnare')?.note).toBe('with_scepter');
    expect(upList.find((e) => e.ability === 'jakiro_macropyre')?.note).toBe('with_scepter');
    expect(upList.find((e) => e.ability === 'skeleton_king_mortal_strike')?.note).toBe('with_shard');
    expect(upList.find((e) => e.ability === 'troll_warlord_whirling_axes_ranged')?.note).toBe('with_talent');
    expect(upList.find((e) => e.ability === 'kunkka_tidebringer')?.note).toBe('with_talent');

    expect(wikiHeroAbilityMechanics('faceless_void')?.abilities?.faceless_void_time_walk?.pierces_bkb).toBe('with_scepter');
    expect(wikiHeroAbilityMechanics('naga_siren')?.abilities?.naga_siren_ensnare?.pierces_bkb).toBe('with_scepter');
    expect(wikiHeroAbilityMechanics('jakiro')?.abilities?.jakiro_macropyre?.pierces_bkb).toBe('with_scepter');
    expect(wikiHeroAbilityMechanics('troll_warlord')?.abilities?.troll_warlord_whirling_axes_ranged?.pierces_bkb).toBe('with_talent');

    // Conditional Linken's/Illusion upgrades must not override base mechanics
    expect(wikiHeroAbilityMechanics('centaur')?.abilities?.centaur_return?.illusion).toBe('no_inherit');
    expect(wikiHeroAbilityMechanics('ogre_magi')?.abilities?.ogre_magi_fireblast?.linkens).not.toBe('not_blocked');
    expect(wikiHeroAbilityMechanics('lion')?.abilities?.lion_finger_of_death?.linkens).toBe('blocked');
  });

  it('preserves upgrade/state requirements on castable_while_stunned and castable_on_bkb across wikiInteract, mechanics, and deathRow', () => {
    const res: any = wikiInteract({
      heroes: ['abaddon', 'templar_assassin', 'morphling', 'ursa', 'troll_warlord', 'earth_spirit', 'phoenix', 'abyssal_underlord'],
      topics: ['castable_while_stunned', 'castable_on_bkb'],
    });
    const stunList: any[] = res.interactions.castable_while_stunned ?? [];
    const byAb = Object.fromEntries(stunList.map((e) => [e.ability, e]));

    // Only genuinely unconditional stun-castable abilities omit note / get boolean true
    expect(byAb.abaddon_borrowed_time).toBeTruthy();
    expect(byAb.abaddon_borrowed_time.note).toBeUndefined();

    // Upgrade- or state-gated stun-castable saves preserve their exact requirement
    expect(byAb.templar_assassin_refraction?.note).toBe('with_shard');
    expect(byAb.morphling_morph_agi?.note).toBe('with_shard');
    expect(byAb.morphling_morph_str?.note).toBe('with_shard');
    expect(byAb.ursa_enrage?.note).toBe('with_scepter');
    expect(byAb.troll_warlord_battle_trance?.note).toBe('with_talent');
    expect(byAb.earth_spirit_boulder_smash?.note).toBe('conditional');

    // Upgrade-gated castable_on_bkb also keeps its requirement
    const bkbCastList: any[] = res.interactions.castable_on_bkb ?? [];
    expect(bkbCastList.find((e) => e.ability === 'phoenix_supernova')?.note).toBe('with_scepter');
    expect(bkbCastList.find((e) => e.ability === 'abyssal_underlord_firestorm')?.note).toBe('with_shard');

    // Normalized mechanics and summary key_tags never claim unconditional true on gated saves
    expect(wikiHeroAbilityMechanics('abaddon')?.abilities?.abaddon_borrowed_time?.castable_while_stunned).toBe(true);
    expect(wikiHeroAbilityMechanics('templar_assassin')?.abilities?.templar_assassin_refraction?.castable_while_stunned).toBe('with_shard');
    expect(wikiHeroAbilityMechanics('ursa')?.abilities?.ursa_enrage?.castable_while_stunned).toBe('with_scepter');
    expect(wikiHeroAbilityMechanics('troll_warlord')?.abilities?.troll_warlord_battle_trance?.castable_while_stunned).toBe('with_talent');
    expect(wikiHeroAbilityMechanics('earth_spirit')?.abilities?.earth_spirit_boulder_smash?.castable_while_stunned).toBe('conditional');

    const taSummary: any = wikiHero({ hero: 'templar_assassin' });
    const refraction = taSummary.abilities.find((a: any) => a.key === 'templar_assassin_refraction');
    expect(refraction?.key_tags ?? []).not.toContain('无视控制及行动队列');

    // deathRow() must NOT stamp castable_while_stunned: true on unconfirmed Shard/Scepter/Talent saves
    const taDeath: any = deathRow({ ref: 'death:templar_assassin:1', n: 1, t: 600, clock: '10:00', ready_not_cast: ['templar_assassin_refraction'] });
    expect(taDeath.wiki_cast_constraints?.templar_assassin_refraction?.castable_while_stunned).toBe('with_shard');
    const trollDeath: any = deathRow({ ref: 'death:troll_warlord:1', n: 1, t: 900, clock: '15:00', ready_not_cast: ['troll_warlord_battle_trance'] });
    expect(trollDeath.wiki_cast_constraints?.troll_warlord_battle_trance?.castable_while_stunned).toBe('with_talent');
    const ursaDeath: any = deathRow({ ref: 'death:ursa:1', n: 1, t: 900, clock: '15:00', ready_not_cast: ['ursa_enrage'] });
    expect(ursaDeath.wiki_cast_constraints?.ursa_enrage?.castable_while_stunned).toBe('with_scepter');
    const abaddonDeath: any = deathRow({ ref: 'death:abaddon:1', n: 1, t: 900, clock: '15:00', ready_not_cast: ['abaddon_borrowed_time'] });
    expect(abaddonDeath.wiki_cast_constraints?.abaddon_borrowed_time?.castable_while_stunned).toBe(true);
  });

  it('preserves mixed dispel tiers, upgrade-gated applied dispels/break, and base-vs-talent break polarity', () => {
    // Mixed-dispel abilities must NOT collapse to `basic` when a stun or buff requires strong/death dispel
    const mkMech = wikiHeroAbilityMechanics('monkey_king')?.abilities?.monkey_king_boundless_strike;
    expect(mkMech?.dispelled_by).toBe('mixed(basic,strong,death_only)');
    expect(mkMech?.dispelled_by).not.toBe('basic');

    const bmRoarMech = wikiHeroAbilityMechanics('beastmaster')?.abilities?.beastmaster_primal_roar;
    expect(bmRoarMech?.dispelled_by).toBe('mixed(basic,strong)');

    const undyingUltMech = wikiHeroAbilityMechanics('undying')?.abilities?.undying_flesh_golem;
    expect(undyingUltMech?.dispelled_by).toBe('mixed(basic,death_only)');

    // wikiInteract qualifies mixed dispel entries with `note: 'partial'` and per-bucket `effects`
    const mkDispel: any = wikiInteract({ heroes: ['monkey_king'], topics: ['dispel'] });
    const mkBasic = (mkDispel.interactions.dispelled_by_basic ?? []).find((e: any) => e.ability === 'monkey_king_boundless_strike');
    const mkStrong = (mkDispel.interactions.dispelled_by_strong ?? []).find((e: any) => e.ability === 'monkey_king_boundless_strike');
    expect(mkBasic?.note).toBe('partial');
    expect(mkBasic?.effects).toContain('乾坤之跃');
    expect(mkStrong?.note).toBe('partial');
    expect(mkStrong?.effects).toContain('擎天一击');

    // Summary key_tags omits bare 弱驱散 on mixed-dispel abilities
    const mkSummary: any = wikiHero({ hero: 'monkey_king' });
    const boundless = mkSummary.abilities.find((a: any) => a.key === 'monkey_king_boundless_strike');
    expect(boundless?.key_tags ?? []).not.toContain('弱驱散');

    // Upgrade-gated dispel_applied & applies_break preserve upgrade qualifiers
    expect(wikiHeroAbilityMechanics('troll_warlord')?.abilities?.troll_warlord_battle_trance?.dispel_applied).toBe('basic');
    expect(wikiHeroAbilityMechanics('grimstroke')?.abilities?.grimstroke_spirit_walk?.dispel_applied).toBe('strong:with_shard');
    expect(wikiHeroAbilityMechanics('obsidian_destroyer')?.abilities?.obsidian_destroyer_objurgation?.dispel_applied).toBe('strong:with_scepter');
    expect(wikiHeroAbilityMechanics('elder_titan')?.abilities?.elder_titan_ancestral_spirit?.dispel_applied).toBe('bkb:with_scepter');
    expect(wikiHeroAbilityMechanics('phoenix')?.abilities?.phoenix_supernova?.dispel_applied).toBe('strong');
    expect(wikiHeroAbilityMechanics('abaddon')?.abilities?.abaddon_aphotic_shield?.dispel_applied).toBe('strong');

    const dispelQual: any = wikiInteract({ heroes: ['troll_warlord', 'grimstroke', 'shadow_demon'], topics: ['dispel', 'break'] });
    expect((dispelQual.interactions.applies_strong_dispel ?? []).find((e: any) => e.ability === 'troll_warlord_battle_trance')?.note).toBe('with_talent');
    expect((dispelQual.interactions.applies_strong_dispel ?? []).find((e: any) => e.ability === 'grimstroke_spirit_walk')?.note).toBe('with_shard');
    expect((dispelQual.interactions.applies_break ?? []).find((e: any) => e.ability === 'shadow_demon_demonic_purge')?.note).toBe('with_scepter');

    // Base-vs-talent Break polarity: Beastmaster Inner Beast base aura is disabled by Break (only lvl-20 talent damage is immune)
    expect(wikiHeroAbilityMechanics('beastmaster')?.abilities?.beastmaster_inner_beast?.break).toBe('disabled');
    expect(wikiHeroAbilityMechanics('elder_titan')?.abilities?.elder_titan_momentum?.break).toBe('immune');
    expect(wikiHeroAbilityMechanics('bristleback')?.abilities?.bristleback_prickly?.break).toBe('immune');
    expect(wikiHeroAbilityMechanics('troll_warlord')?.abilities?.troll_warlord_fervor?.break).toBe('partial');

    // Ensure every normalized heroAbilityMechanics value across all 127 heroes remains strictly digit-free
    const allHeroes = JSON.parse(readFileSync(new URL('../../lib/data/wiki/data/hero-notes.json', import.meta.url), 'utf8'));
    for (const slug of Object.keys(allHeroes)) {
      const m = wikiHeroAbilityMechanics(slug);
      expect(JSON.stringify(Object.values(m?.abilities ?? {})), `digits leaked in ${slug}`).not.toMatch(/\d/);
    }
  });
});

describe('P0 Glossary Non-Inversion, Honesty & Security Guards', () => {
  it('never injects inverted Break/Lotus/Linken glosses when negated tags appear', () => {
    const breakImmuneGloss = selectGlossary({ text: '本技能不会被破坏禁用。' }, {
      会被破坏: 'disabled by Break',
      不会被破坏: 'not disabled by Break',
    });
    expect(breakImmuneGloss).toEqual({ 不会被破坏: 'not disabled by Break' });
    expect(breakImmuneGloss).not.toHaveProperty('会被破坏');

    const noReflectGloss = selectGlossary({ text: '不会反弹，不会抵挡。' }, {
      不反弹: 'no-reflection',
      会反弹: 'reflected by Lotus Orb',
      不会反弹: 'not reflected by Lotus Orb',
      会抵挡: 'blocked by Linken\'s Sphere',
      不会抵挡: 'not blocked by Linken\'s Sphere',
    });
    expect(noReflectGloss).toEqual({
      不会反弹: 'not reflected by Lotus Orb',
      不会抵挡: 'not blocked by Linken\'s Sphere',
    });

    const ruRes: any = wikiLookup(trace, { query: 'strong dispel' }, { lang: 'ru' });
    expect(ruRes.ru_glossary).toBeTruthy();
    expect(ruRes.en_glossary).toBeTruthy();

    // Dispel glossary polarity: 负面弱驱散 removes debuffs; 正面弱驱散 removes buffs
    expect(CN_EN_GLOSSARY['负面弱驱散']).toMatch(/removes debuffs/i);
    expect(CN_EN_GLOSSARY['负面弱驱散']).not.toMatch(/enemies/i);
    expect(CN_EN_GLOSSARY['正面弱驱散']).toMatch(/removes buffs/i);
    expect(CN_EN_GLOSSARY['正面弱驱散']).not.toMatch(/allies/i);
    expect(CN_EN_GLOSSARY['双面弱驱散']).toMatch(/debuffs on allies.*buffs on enemies/i);
    expect(CN_EN_GLOSSARY['全面弱驱散']).toMatch(/both buffs and debuffs/i);
    expect(CN_RU_GLOSSARY['负面弱驱散']).toMatch(/отрицательные эффекты/i);
    expect(CN_RU_GLOSSARY['正面弱驱散']).toMatch(/положительные эффекты/i);

    const enchantEn: any = wikiLookup(trace, { hero: 'enchantress', ability: 'enchant' }, { lang: 'en' });
    expect(enchantEn.en_glossary?.['正面弱驱散']).toMatch(/removes buffs/i);
  });

  it('preserves upstream_empty & incomplete_upstream honesty in gaps/note and auto-filters type-1 tables by entry count', () => {
    const emptyTbl: any = wikiLookup(trace, { table: '184' }, { lang: 'en' });
    expect(emptyTbl.upstream_empty).toBe(true);
    expect(emptyTbl.gaps?.some((g: any) => g.topic === 'wiki_table')).toBe(true);
    expect(emptyTbl.note).toMatch(/unknown, not none/i);
    expect(emptyTbl.next_lookup).toBeUndefined();

    // Upstream removed embedded table #188 (强驱散) from 驱散; recoverable incomplete tables (146/147/156/182)
    // keep gaps AND attach structured next_lookup + hint.
    for (const [tid, expectedTopics] of [
      ['146', ['linkens']],
      ['147', ['lotus']],
      ['156', ['bkb']],
      ['182', ['break']],
    ] as const) {
      const incompleteTbl: any = wikiLookup(trace, { table: tid, hero: 'all' }, { lang: 'en' });
      expect(incompleteTbl.incomplete_upstream, tid).toBe(true);
      expect(incompleteTbl.scope, tid).toBe('hero_abilities_only');
      expect(incompleteTbl.gaps?.some((g: any) => g.topic === 'wiki_table'), tid).toBe(true);
      expect(incompleteTbl.next_lookup, tid).toEqual({
        tool: 'mechanics_lookup',
        args: { source: 'wiki', mode: 'interact', query: expectedTopics.join(','), include_items: true },
        topics: [...expectedTopics],
      });
      expect(incompleteTbl.hint, tid).toContain('mode: "interact"');
      expect(incompleteTbl.hint, tid).toContain('include_items: true');
    }

    // Synthetic snapshot check for table 188 (recoverable -> strong_dispel) vs non-recoverable vision tables 216/218 (NO fake next_lookup).
    const synthDir = mkdtempSync(join(tmpdir(), 'wiki-incomplete-tbls-'));
    try {
      writeFileSync(join(synthDir, 'meta.json'), JSON.stringify({ wiki_patch: '7.42a', max_update_time: 1000 }));
      writeFileSync(join(synthDir, 'index.json'), JSON.stringify({ wiki_patch: '7.42a', mechanisms: [], heroes: [], items: [], categories: [] }));
      writeFileSync(join(synthDir, 'tables.json'), JSON.stringify({
        188: { id: '188', name: '强驱散', type: 2, rows: [{ hero: 'abaddon', ability: 'abaddon_aphotic_shield' }] },
        216: { id: '216', name: '地面视野', type: 2, rows: [{ hero: 'slardar', ability: 'slardar_amplify_damage' }] },
        218: { id: '218', name: '空中视野', type: 2, rows: [{ hero: 'zeus', ability: 'zuus_thundergods_wrath' }] },
      }));
      const wikiOpts = { cacheDir: synthDir, bundledDir: synthDir };
      const t188: any = wikiLookup(trace, { table: '188', hero: 'all' }, { lang: 'en', wikiOpts });
      expect(t188.incomplete_upstream).toBe(true);
      expect(t188.next_lookup?.topics).toEqual(['strong_dispel']);
      expect(t188.hint).toContain('strong_dispel');

      for (const vid of ['216', '218']) {
        const vt: any = wikiLookup(trace, { table: vid, hero: 'all' }, { lang: 'en', wikiOpts });
        expect(vt.incomplete_upstream, vid).toBe(true);
        expect(vt.gaps?.some((g: any) => g.topic === 'wiki_table'), vid).toBe(true);
        expect(vt.next_lookup, vid).toBeUndefined();
      }
    } finally {
      rmSync(synthDir, { recursive: true, force: true });
    }

    // Table #3 (基础攻击间隔) has <=30 rows (7 rows) but 127 hero entries -> must auto-filter to 10 match heroes
    const batTbl: any = wikiLookup(trace, { table: '3' }, { lang: 'en' });
    expect(batTbl.match_filtered).toBe(true);
    expect(batTbl.unfiltered_total_entries).toBeGreaterThan(100);
    expect(batTbl.total_entries).toBeLessThanOrEqual(15);
  });

  it('enforces strict HTTPS allowlist on isAllowedWikiUrl (SSRF guard)', () => {
    expect(isAllowedWikiUrl('https://wiki.dota2.com.cn/apg/config/list')).toBe(true);
    expect(isAllowedWikiUrl('https://www.dota2.com.cn/datafeed/heroList?task=hero')).toBe(true);
    expect(isAllowedWikiUrl('http://wiki.dota2.com.cn/apg/config/list')).toBe(false);
    expect(isAllowedWikiUrl('file:///etc/passwd')).toBe(false);
    expect(isAllowedWikiUrl('https://169.254.169.254/latest/meta-data/')).toBe(false);
    expect(isAllowedWikiUrl('https://evil.example.com/apg/config/list')).toBe(false);
    expect(isAllowedWikiUrl('https://user:pass@wiki.dota2.com.cn/apg/config/list')).toBe(false);
    // CDN hosts allowed ONLY for binary image downloads
    expect(isAllowedWikiUrl('https://img.dota2.com.cn/foo.png', { binary: false })).toBe(false);
    expect(isAllowedWikiUrl('https://img.dota2.com.cn/foo.png', { binary: true })).toBe(true);
    expect(isAllowedWikiUrl('https://esports-static.oss-cn-shanghai.aliyuncs.com/bar.png', { binary: true })).toBe(true);
  });
});

describe('End-to-End Review Isolation, Digit-Free Bridges & Language Guards', () => {
  it('isolates wiki example numbers and rejects CJK + Chinese punctuation leaks in runDeepReview end-to-end', async () => {
    let calls = 0;
    const submitGood = {
      verdict: 'Your Primal Roar at 27:27 set up the fight cleanly.',
      highlights: [{ clock: '27:27', title: 'Roar timing', detail: 'Primal Roar landed at 27:27.', refs: ['cast:beastmaster:primal_roar:6'] }],
      findings: [],
      chapters: [
        { topic: 'midgame', title: 'Midgame fight', analysis: 'Primal Roar landed cleanly at 27:27.', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], clock: '27:27', fact: 'Primal Roar cast at 27:27.' }] },
        { topic: 'skills_and_items', title: 'Spell priority', analysis: 'Keep prioritizing BKB-piercing disables.', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], clock: '27:27', fact: 'Primal Roar used at 27:27.' }] },
      ],
      game_plan: { main_reason: 'your_play', why: 'Your Primal Roar timing at 27:27 mattered.' },
      blind_spots: [],
    };
    const submitBad = {
      ...submitGood,
      verdict: 'You took 6000 damage，triggered 强驱散 at 27:27.',
    };

    const complete = async () => {
      calls += 1;
      if (calls === 1) {
        return {
          toolCalls: [
            { id: 't1', name: 'mechanics_lookup', args: { source: 'wiki', query: 'damage order' } },
            { id: 't2', name: 'ability_audit', args: { hero: 'beastmaster', ability: 'primal_roar' } },
          ],
        };
      }
      if (calls === 2) {
        return { toolCalls: [{ id: 's1', name: 'submit_review', args: submitBad }] };
      }
      return { toolCalls: [{ id: 's2', name: 'submit_review', args: submitGood }] };
    };

    const res: any = await runDeepReview({ complete, trace, hero: 'beastmaster', lang: 'en' });
    expect(res.verification.repaired).toBe(true);
    expect(res.review.verdict).toBe(submitGood.verdict);
    // Telemetry logged mechanics_lookup wiki sub-kind
    const wikiLog = res.tool_call_log.find((e: any) => (e.name ?? e.tool) === 'mechanics_lookup' && e.args_kind === 'wiki');
    expect(wikiLog).toBeTruthy();
    expect(wikiLog.wiki_truncated).toBe(false);
  });

  it('rejects leaked full-width CJK punctuation in EN/RU verifyText and ignores wiki bridge keys in collectFacts', () => {
    const punctLeak = verifyText('Silver Edge applies Break，disabling passives。', [], [], { lang: 'en' });
    expect(punctLeak.ok).toBe(false);
    expect(punctLeak.problems.some((p: any) => p.kind === 'language')).toBe(true);

    const ruClean = verifyText('Silver Edge накладывает Истощение — пассивка отключена.', [], [], { lang: 'ru' });
    expect(ruClean.ok).toBe(true);

    // Bridge outputs (abilities, item, build_check, death_context, teamAudit) never smuggle wiki_patch numbers into collectFacts
    const kit: any = reviewToolkit({ trace, hero: 'beastmaster', lang: 'en' });
    const ab = kit.runTool('match_patch_data', { kind: 'abilities', hero: 'beastmaster' });
    const it = kit.runTool('match_patch_data', { kind: 'item', item: 'black_king_bar' });
    expect(ab.wiki_mechanics?.wiki_patch).toBeTruthy();
    expect(it.wiki_meta?.wiki_patch).toBeTruthy();

    // Verify IGNORED_FACT_KEYS prevents digits in wiki_mechanics / wiki_meta from validating fabricated numbers
    const fakeSources = [
      { wiki_mechanics: { wiki_patch: '7.42a', fabricated: 8765 }, wiki_meta: { wiki_patch: '7.42a', fabricated: 4321 } },
    ];
    const check = verifyText('You dealt 8765 damage and spent 4321 gold.', fakeSources, [], { lang: 'en' });
    expect(check.ok).toBe(false);

    // Team audit dossier stays under budget and carries digit-free ability_mechanics when applicable
    const built: any = buildTeamPhaseDossier(trace, { side: 'loser', lang: 'en' });
    expect('error' in built).toBe(false);
    expect(Buffer.byteLength(JSON.stringify(built.dossier), 'utf8')).toBeLessThanOrEqual(14_000);
  });
});

describe('Discovery Drift & Wiki Snapshot Integrity Gates', () => {
  it('keeps LLMS_TXT and accessSnippets synced with MCP_TOOLS and /api/agent/wiki', () => {
    for (const tool of MCP_TOOLS) {
      expect(LLMS_TXT, `LLMS_TXT missing ${tool}`).toContain(tool);
    }
    expect(LLMS_TXT).toContain('GET  /api/agent/wiki');
    expect(LLMS_TXT).toContain('dota2ai.js wiki');
    expect(LLMS_TXT).toContain('--lang en|zh|ru|es');

    const modes = accessSnippets('9100904020', 'beastmaster');
    const mcpMode = modes.find((m) => m.mode === 'mcp');
    const cliMode = modes.find((m) => m.mode === 'cli');
    const httpMode = modes.find((m) => m.mode === 'http');
    expect(mcpMode?.note.en).toContain('wiki_lookup');
    expect(mcpMode?.note.zh).toContain('wiki_lookup');
    expect(mcpMode?.note.ru).toContain('wiki_lookup');
    expect(mcpMode?.note.es).toContain('wiki_lookup');
    expect(cliMode?.lines.join('\n')).toContain('wiki');
    expect(httpMode?.lines.join('\n')).toContain('/api/agent/wiki');
  });

  it('enforces wiki snapshot referential integrity across meta, mechanisms, tables, heroes, items, and aliases', () => {
    const load = (f: string) => JSON.parse(readFileSync(new URL(`../../lib/data/wiki/data/${f}`, import.meta.url), 'utf8'));
    const meta = load('meta.json');
    const index = load('index.json');
    const mechanisms = load('mechanisms.json');
    const tables = load('tables.json');
    const heroes = load('hero-notes.json');
    const items = load('item-notes.json');
    const formulas = load('formulas.json');

    expect(Object.keys(mechanisms).length).toBe(meta.counts.mechanisms);
    expect(Object.keys(tables).length).toBe(meta.counts.tables);
    expect(Object.keys(heroes).length).toBe(meta.counts.heroes);
    expect(Object.keys(items).length).toBe(meta.counts.items);
    expect(Object.keys(formulas.images ?? {}).length).toBe(meta.counts.formulas);

    for (const [name, mech] of Object.entries<any>(mechanisms)) {
      for (const link of mech.links ?? []) {
        expect(mechanisms[link], `${name} broken link -> ${link}`).toBeTruthy();
      }
      for (const t of mech.tables ?? []) {
        expect(tables[String(t.id)], `${name} broken table -> #${t.id}`).toBeTruthy();
      }
    }
    for (const [alias, target] of Object.entries<string>(index.en_aliases ?? {})) {
      expect(mechanisms[target], `broken en_alias ${alias} -> ${target}`).toBeTruthy();
    }

    // Hero ability & item bridge metadata helpers return cleanly with zero digits
    const bm = wikiHeroAbilityMechanics('beastmaster');
    expect(bm?.abilities?.beastmaster_primal_roar?.pierces_bkb).toBe(true);
    const bkb = wikiItemMeta('black_king_bar');
    expect(bkb?.key).toBe('black_king_bar');
    expect(dispatchWikiQuery({ mode: 'invalid_xyz' }).error).toBe('invalid_mode');
    expect(isWikiReferenceResult(wikiLookup(trace, { query: 'dispel' }))).toBe(true);
  });

  it('enforces 100% target validity across all 4 alias tables and zero index.en_aliases drift', () => {
    const load = (f: string) => JSON.parse(readFileSync(new URL(`../../lib/data/wiki/data/${f}`, import.meta.url), 'utf8'));
    const index = load('index.json');
    const mechanisms = load('mechanisms.json');
    const heroes = load('hero-notes.json');
    const items = load('item-notes.json');

    for (const [alias, target] of Object.entries<string>(EN_MECHANIC_ALIASES)) {
      expect(mechanisms[target], `EN_MECHANIC_ALIASES[${alias}] -> ${target}`).toBeTruthy();
    }
    for (const [alias, target] of Object.entries<string>(RU_MECHANIC_ALIASES)) {
      expect(mechanisms[target], `RU_MECHANIC_ALIASES[${alias}] -> ${target}`).toBeTruthy();
    }
    for (const [alias, target] of Object.entries<string>(RU_HERO_ALIASES)) {
      expect(heroes[target], `RU_HERO_ALIASES[${alias}] -> ${target}`).toBeTruthy();
    }
    for (const [alias, target] of Object.entries<string>(ITEM_SHORT_ALIASES)) {
      expect(items[target], `ITEM_SHORT_ALIASES[${alias}] -> ${target}`).toBeTruthy();
    }

    // Committed index.json en_aliases must strictly match sync.js EN_MECHANIC_ALIASES (zero drift)
    expect(index.en_aliases).toEqual(EN_MECHANIC_ALIASES);
    // Regression: crozier alias points to crellas_crozier (never dead wizened_crozier)
    expect((wikiItem({ item: 'crozier' }) as any).key).toBe('crellas_crozier');
  });

  it('enforces zero Valve $token leaks, zero untranscribed raw http images, and valid index.categories targets', () => {
    const loadRaw = (f: string) => readFileSync(new URL(`../../lib/data/wiki/data/${f}`, import.meta.url), 'utf8');
    const index = JSON.parse(loadRaw('index.json'));
    const mechanismsRaw = loadRaw('mechanisms.json');
    const mechanisms = JSON.parse(mechanismsRaw);
    const itemsRaw = loadRaw('item-notes.json');
    const items = JSON.parse(itemsRaw);

    // Zero raw Valve localization tokens (e.g. $aoe_bonus) leaked in item-notes.json
    expect(itemsRaw.match(/\$[a-z_]+/g) ?? []).toEqual([]);
    expect(items.chasm_stone?.stats).toContain('+作用范围 40');
    expect(items.shivas_guard?.stats).toContain('+作用范围 60');
    expect(items.gungir?.stats).toContain('+作用范围 60');

    // Zero untranscribed raw markdown http(s) image links in mechanisms.json
    expect(mechanismsRaw.match(/!\[[^\]]*\]\(https?:[^)]+\)/g) ?? []).toEqual([]);

    // Every index.categories nav node target resolves to an existing mechanism
    const walk = (nodes: any[]) => {
      for (const node of nodes ?? []) {
        if (node?.target) {
          expect(mechanisms[node.target], `broken category target -> ${node.target}`).toBeTruthy();
        }
        if (Array.isArray(node?.children)) walk(node.children);
      }
    };
    for (const cat of index.categories ?? []) walk(cat.items ?? []);
  });

  it('enforces zero formula_image_drift and exact SHA-256 content_hash across the 5 core wiki JSONs', () => {
    const loadRaw = (f: string) => readFileSync(new URL(`../../lib/data/wiki/data/${f}`, import.meta.url), 'utf8');
    const meta = JSON.parse(loadRaw('meta.json'));

    expect(meta.formula_image_drift ?? []).toEqual([]);

    const digest = createHash('sha256')
      .update(loadRaw('index.json'))
      .update(loadRaw('mechanisms.json'))
      .update(loadRaw('tables.json'))
      .update(loadRaw('hero-notes.json'))
      .update(loadRaw('item-notes.json'))
      .digest('hex');
    expect(digest).toBe(meta.content_hash);
  });

  it('enforces item-notes.json non-recipe component referential integrity (with explicit upstream missing allowlist)', () => {
    // Upstream wiki.dota2.com.cn marks `javelin` as is_obsolete=1 / cate1="已移除物品" (removed by Valve in 7.42),
    // so sync.js rightly omits it from item-notes.json, while upstream bloodthorn/maelstrom/monkey_king_bar
    // recipe.components still carry stale "javelin" entries. Never fabricate removed item data.
    const KNOWN_UPSTREAM_MISSING_COMPONENTS = new Set<string>(['javelin']);
    const items = JSON.parse(readFileSync(new URL('../../lib/data/wiki/data/item-notes.json', import.meta.url), 'utf8'));
    const unexpectedMissing: string[] = [];
    for (const [key, item] of Object.entries<any>(items)) {
      for (const comp of item.components ?? []) {
        if (typeof comp !== 'string' || comp.startsWith('recipe_')) continue;
        if (!items[comp] && !KNOWN_UPSTREAM_MISSING_COMPONENTS.has(comp)) {
          unexpectedMissing.push(`${key}->${comp}`);
        }
      }
    }
    expect(unexpectedMissing).toEqual([]);
  });

  it('prevents ally-only BKB false positives while preserving enemy AoE BKB piercers and merged 7.42a patchChanges', () => {
    // Ally/self-only casts whose upstream buff effects are dual-tagged 友方英雄+敌方英雄 must NOT report pierces_bkb
    for (const [hero, ability] of [
      ['ringmaster', 'ringmaster_the_box'],
      ['snapfire', 'snapfire_firesnap_cookie'],
      ['oracle', 'oracle_false_promise'],
      ['shadow_demon', 'shadow_demon_demonic_cleanse'],
    ] as const) {
      const m = wikiHeroAbilityMechanics(hero)?.abilities?.[ability];
      expect(m?.pierces_bkb, `${hero}/${ability} should not pierce BKB`).toBeUndefined();
    }

    // Genuine enemy-damaging / enemy-stunning effects on ally/self-castable abilities remain BKB-piercing
    expect(wikiHeroAbilityMechanics('omniknight')?.abilities?.omniknight_purification?.pierces_bkb).toBe(true);
    expect(wikiHeroAbilityMechanics('phoenix')?.abilities?.phoenix_supernova?.pierces_bkb).toBe('partial');

    const bkbInteract: any = wikiInteract({
      heroes: ['ringmaster', 'snapfire', 'oracle', 'shadow_demon', 'omniknight', 'phoenix'],
      topics: ['pierces_bkb'],
    });
    const bkbAbilities = (bkbInteract.interactions.pierces_bkb ?? []).map((e: any) => e.ability);
    expect(bkbAbilities).not.toContain('ringmaster_the_box');
    expect(bkbAbilities).not.toContain('snapfire_firesnap_cookie');
    expect(bkbAbilities).not.toContain('oracle_false_promise');
    expect(bkbAbilities).not.toContain('shadow_demon_demonic_cleanse');
    expect(bkbAbilities).toContain('omniknight_purification');
    expect(bkbAbilities).toContain('phoenix_supernova');

    // patchChanges exposes merged 7.42a hero & item changes with `patch: '7.42a'` and clean gaps on 7.42a matches
    const match742a = { start_time: Date.UTC(2026, 10, 25, 12) / 1000 };
    const jugg: any = patchChanges(trace, { hero: 'juggernaut' }, { lang: 'en', match: match742a });
    expect(jugg).toMatchObject({ ref: 'patch_notes:juggernaut', notes_of: '7.42a', game_patch: '7.42a', gaps: [] });
    expect(jugg.changes.some((c: any) => c.patch === '7.42a' && c.ability === 'Bladeform')).toBe(true);

    const bloodslinger: any = patchChanges(trace, { item: 'bloodslinger' }, { lang: 'zh', match: match742a });
    expect(bloodslinger).toMatchObject({ ref: 'patch_notes:bloodslinger', notes_of: '7.42a', game_patch: '7.42a', gaps: [] });
    expect(bloodslinger.changes.some((c: any) => c.patch === '7.42a' && /抛掷榴弹/.test(c.text))).toBe(true);
  });
});
