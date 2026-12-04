/**
 * Pure, lazy-loaded progressive query engine for DOTA2 刀塔百科 snapshots (lib/data/wiki/data/).
 *
 * Uses `readFileSync(new URL(...))` (never static `createRequire`) so esbuild does NOT inline
 * megabytes of JSON into bundled plugins (`packages/dsh/lib/index.js`). Automatically resolves
 * the newest valid snapshot between user sync cache (`~/.dota2ai/wiki-cache/` or
 * `DOTA2AI_WIKI_CACHE_DIR`) and the package-bundled snapshot.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { heroByInput, STATIC_HEROES } from '@dota2ai/review-engine';
import {
  CN_EN_GLOSSARY,
  CN_ES_GLOSSARY,
  CN_RU_GLOSSARY,
  EN_MECHANIC_ALIASES,
  ES_MECHANIC_ALIASES,
  RU_MECHANIC_ALIASES,
} from './sync.js';

const CORE_SNAPSHOT_FILES = Object.freeze([
  'meta.json',
  'index.json',
  'mechanisms.json',
  'tables.json',
  'hero-notes.json',
  'item-notes.json',
]);

/** Severely under-populated upstream wiki tables that should guide callers to `mode="interact"`. */
const INCOMPLETE_UPSTREAM_TABLES = Object.freeze({
  146: '技能抵挡',
  147: '技能反弹',
  156: '减益免疫',
  182: '破坏',
  188: '强驱散',
  216: '地面视野',
  218: '空中视野',
});

/** High-signal mechanics/effect tags surfaced in compact `wikiHero` summary mode. */
const HIGH_SIGNAL_ABILITY_TAGS = new Set([
  '无视减益免疫',
  '有视减益免疫',
  '可以对减益免疫单位施法',
  '强驱散',
  '弱驱散',
  '死亡驱散',
  '无法驱散',
  '负面弱驱散',
  '正面弱驱散',
  '双面弱驱散',
  '全面弱驱散',
  '减益免疫驱散',
  '会被破坏',
  '不会被破坏',
  '部分被破坏',
  '破坏',
  '会抵挡',
  '主完全抵挡、次不触发',
  '会反弹',
  '主反弹、次不反弹',
  '会共享',
  '主共享、次不共享',
  '幻象继承',
  '幻象部分继承',
  '幻象不继承',
  '缠绕束缚会阻止施法',
  '无视控制及行动队列',
  '可以被窃取',
  '无法被窃取',
]);

export const ITEM_SHORT_ALIASES = Object.freeze({
  // Classic English abbreviations & alternate names
  bkb: 'black_king_bar',
  mkb: 'monkey_king_bar',
  ac: 'assault',
  bf: 'bfury',
  battlefury: 'bfury',
  aghs: 'ultimate_scepter',
  scepter: 'ultimate_scepter',
  shard: 'aghanims_shard',
  hex: 'sheepstick',
  scythe: 'sheepstick',
  linken: 'sphere',
  linkens: 'sphere',
  "linken's": 'sphere',
  lotus: 'lotus_orb',
  eul: 'cyclone',
  euls: 'cyclone',
  force: 'force_staff',
  pike: 'hurricane_pike',
  glimmer: 'glimmer_cape',
  halberd: 'heavens_halberd',
  shiva: 'shivas_guard',
  shivas: 'shivas_guard',
  vessel: 'spirit_vessel',
  urn: 'urn_of_shadows',
  crimson: 'crimson_guard',
  aeon: 'aeon_disk',
  tp: 'tpscroll',
  bots: 'travel_boots',
  treads: 'power_treads',
  phase: 'phase_boots',
  tranqs: 'tranquil_boots',
  arcanes: 'arcane_boots',
  greaves: 'guardian_greaves',
  mek: 'mekansm',
  midas: 'hand_of_midas',
  snk: 'kaya_and_sange',
  sny: 'sange_and_yasha',
  ynk: 'yasha_and_kaya',
  dagon: 'dagon',
  abys: 'abyssal_blade',
  abyssal: 'abyssal_blade',
  silver: 'silver_edge',
  shadow_blade: 'invis_sword',
  shadowblade: 'invis_sword',
  sb: 'invis_sword',
  se: 'silver_edge',
  eblade: 'ethereal_blade',
  gleipnir: 'gungir',
  atos: 'rod_of_atos',
  parasma: 'devastator',
  bmail: 'blade_mail',
  blademail: 'blade_mail',
  mom: 'mask_of_madness',
  hotd: 'helm_of_the_dominator',
  vlads: 'vladmir',
  octarine: 'octarine_core',
  deso: 'desolator',
  armlet: 'armlet',
  vanguard: 'vanguard',
  vang: 'vanguard',
  butter: 'butterfly',
  daedalus: 'greater_crit',
  crit: 'greater_crit',
  diffu: 'diffusal_blade',
  diffusal: 'diffusal_blade',
  disperser: 'disperser',
  nullifier: 'nullifier',
  locket: 'holy_locket',
  stick: 'magic_stick',
  mango: 'enchanted_mango',
  drums: 'ancient_janggo',
  drum: 'ancient_janggo',
  obs: 'ward_observer',
  observer: 'ward_observer',
  sentry: 'ward_sentry',
  dust: 'dust',
  smoke: 'smoke_of_deceit',
  gem: 'gem',
  aegis: 'aegis',
  cheese: 'cheese',
  refresher: 'refresher',
  rapier: 'rapier',
  brooch: 'revenants_brooch',
  // 7.42 items
  skypiercer: 'skypiercer',
  caduceus: 'caduceus',
  wraps: 'consecrated_wraps',
  consecrated: 'consecrated_wraps',
  consecrated_wraps: 'consecrated_wraps',
  sabatons: 'berserkers_sabatons',
  mordiggian_sabatons: 'berserkers_sabatons',
  berserkers_sabatons: 'berserkers_sabatons',
  starforge: 'starforge',
  crozier: 'crellas_crozier',
  crella: 'crellas_crozier',
  crellas: 'crellas_crozier',
  crellas_crozier: 'crellas_crozier',
  hydra: 'hydras_breath',
  hydras: 'hydras_breath',
  hydras_breath: 'hydras_breath',
  horn: 'horn_of_battle_greater',
  battle_horn: 'horn_of_battle_greater',
  greater_horn: 'horn_of_battle_greater',
  horn_of_battle: 'horn_of_battle_greater',
  horn_of_battle_greater: 'horn_of_battle_greater',
  bloodslinger: 'bloodslinger',
  slinger: 'bloodslinger',
  ristul: 'ristuls_devotion',
  ristuls: 'ristuls_devotion',
  devotion: 'ristuls_devotion',
  ristuls_devotion: 'ristuls_devotion',
  // Chinese common nicknames & 7.42 items
  羊刀: 'sheepstick',
  林肯: 'sphere',
  莲花: 'lotus_orb',
  清莲: 'lotus_orb',
  吹风: 'cyclone',
  大吹风: 'wind_waker',
  推推: 'force_staff',
  大推推: 'hurricane_pike',
  微光: 'glimmer_cape',
  天堂: 'heavens_halberd',
  冰甲: 'shivas_guard',
  冰眼: 'skadi',
  大骨灰: 'spirit_vessel',
  骨灰: 'urn_of_shadows',
  笛子: 'pipe',
  烟斗: 'pipe',
  赤红甲: 'crimson_guard',
  盘子: 'aeon_disk',
  跳刀: 'blink',
  银月: 'moon_shard',
  紫苑: 'orchid',
  血棘: 'bloodthorn',
  大晕: 'abyssal_blade',
  大晕锤: 'abyssal_blade',
  大隐刀: 'silver_edge',
  白银: 'silver_edge',
  隐刀: 'invis_sword',
  分身: 'manta',
  分身斧: 'manta',
  狂战: 'bfury',
  辉耀: 'radiance',
  强袭: 'assault',
  龙心: 'heart',
  撒旦: 'satanic',
  大电锤: 'mjollnir',
  大雷锤: 'mjollnir',
  电锤: 'maelstrom',
  魔晶: 'aghanims_shard',
  神杖: 'ultimate_scepter',
  a杖: 'ultimate_scepter',
  否决: 'nullifier',
  大散失: 'disperser',
  散失: 'diffusal_blade',
  绿杖: 'ghost',
  虚灵刀: 'ethereal_blade',
  虚灵: 'ethereal_blade',
  刷新: 'refresher',
  刷新球: 'refresher',
  圣剑: 'rapier',
  假腿: 'power_treads',
  相位: 'phase_boots',
  点金: 'hand_of_midas',
  点金手: 'hand_of_midas',
  大鞋: 'guardian_greaves',
  梅肯: 'mekansm',
  秘法: 'arcane_boots',
  秘法鞋: 'arcane_boots',
  绿鞋: 'tranquil_boots',
  飞鞋: 'travel_boots',
  大飞鞋: 'travel_boots_2',
  疯脸: 'mask_of_madness',
  支配: 'helm_of_the_dominator',
  祭品: 'vladmir',
  刃甲: 'blade_mail',
  先锋: 'vanguard',
  先锋盾: 'vanguard',
  臂章: 'armlet',
  黯灭: 'desolator',
  大炮: 'greater_crit',
  蝴蝶: 'butterfly',
  玲珑心: 'octarine_core',
  阿托斯: 'rod_of_atos',
  大阿托斯: 'gungir',
  雷托斯: 'gungir',
  红杖: 'dagon',
  大魔棒: 'magic_wand',
  魔棒: 'magic_stick',
  吃树: 'tango',
  大药: 'flask',
  小蓝: 'clarity',
  假眼: 'ward_observer',
  真眼: 'ward_sentry',
  显影之尘: 'dust',
  粉: 'dust',
  雾: 'smoke_of_deceit',
  宝石: 'gem',
  不朽盾: 'aegis',
  奶酪: 'cheese',
  黑皇: 'black_king_bar',
  破天: 'skypiercer',
  破天之矛: 'skypiercer',
  双蛇: 'caduceus',
  双蛇杖: 'caduceus',
  锻星: 'starforge',
  锻星炉: 'starforge',
  圣化: 'consecrated_wraps',
  圣化护服: 'consecrated_wraps',
  胸针: 'revenants_brooch',
  英灵胸针: 'revenants_brooch',
  护足: 'berserkers_sabatons',
  莫尔迪基安的护足: 'berserkers_sabatons',
  克莱拉: 'crellas_crozier',
  克莱拉牧杖: 'crellas_crozier',
  牧杖: 'crellas_crozier',
  怪蛇: 'hydras_breath',
  怪蛇之息: 'hydras_breath',
  战斗号角: 'horn_of_battle_greater',
  大战斗号角: 'horn_of_battle_greater',
  血腥投带: 'bloodslinger',
  投带: 'bloodslinger',
  瑞斯图尔: 'ristuls_devotion',
  瑞斯图尔的奉献: 'ristuls_devotion',
  // Russian common Dota 2 item nicknames
  бкб: 'black_king_bar',
  мкб: 'monkey_king_bar',
  линкен: 'sphere',
  линка: 'sphere',
  лотус: 'lotus_orb',
  шива: 'shivas_guard',
  сатаник: 'satanic',
  аганим: 'ultimate_scepter',
  шард: 'aghanims_shard',
  хекс: 'sheepstick',
  еул: 'cyclone',
  форс: 'force_staff',
  пика: 'hurricane_pike',
  глиммер: 'glimmer_cape',
  алебарда: 'heavens_halberd',
  кираса: 'assault',
  бабочка: 'butterfly',
  дезоль: 'desolator',
  даедалус: 'greater_crit',
  криты: 'greater_crit',
  манта: 'manta',
  блинк: 'blink',
  даггер: 'blink',
  сильвер: 'silver_edge',
  лотар: 'invis_sword',
  абиссал: 'abyssal_blade',
  нуллифаер: 'nullifier',
  дифуза: 'diffusal_blade',
  дисперсер: 'disperser',
  блейдмейл: 'blade_mail',
  бм: 'blade_mail',
  орчид: 'orchid',
  бладторн: 'bloodthorn',
  рефрешер: 'refresher',
  рапира: 'rapier',
  скади: 'skadi',
  тараска: 'heart',
  пайп: 'pipe',
  кримсон: 'crimson_guard',
  аеон: 'aeon_disk',
  диск: 'aeon_disk',
  мидас: 'hand_of_midas',
  радианс: 'radiance',
  радик: 'radiance',
  бф: 'bfury',
  глейпнир: 'gungir',
  атос: 'rod_of_atos',
  вессел: 'spirit_vessel',
  урна: 'urn_of_shadows',
  октарин: 'octarine_core',
  гост: 'ghost',
  этериал: 'ethereal_blade',
  стики: 'magic_wand',
  ванд: 'magic_wand',
  дасты: 'dust',
  смок: 'smoke_of_deceit',
  гем: 'gem',
  аегис: 'aegis',
  сыр: 'cheese',
  армлет: 'armlet',
  вангвард: 'vanguard',
  мом: 'mask_of_madness',
  владимир: 'vladmir',
  травела: 'travel_boots',
  пт: 'power_treads',
  фейзы: 'phase_boots',
  транквилы: 'tranquil_boots',
  арканы: 'arcane_boots',
  гривсы: 'guardian_greaves',
});

export const RU_HERO_ALIASES = Object.freeze({
  антимаг: 'antimage',
  акс: 'axe',
  пудж: 'pudge',
  инвокер: 'invoker',
  медуза: 'medusa',
  джаггер: 'juggernaut',
  джаггернаут: 'juggernaut',
  фантомка: 'phantom_assassin',
  па: 'phantom_assassin',
  сф: 'nevermore',
  тинкер: 'tinker',
  шторм: 'storm_spirit',
  эмбер: 'ember_spirit',
  войд: 'faceless_void',
  рубик: 'rubick',
  легионка: 'legion_commander',
  лк: 'legion_commander',
  абаддон: 'abaddon',
  сларк: 'slark',
  урса: 'ursa',
  тролль: 'troll_warlord',
  тайд: 'tidehunter',
  марс: 'mars',
  шейкер: 'earthshaker',
  энигма: 'enigma',
  магнус: 'magnataur',
  спектра: 'spectre',
  морф: 'morphling',
  морфлинг: 'morphling',
  бристл: 'bristleback',
  бристлбек: 'bristleback',
  тимбер: 'shredder',
  тимберсоу: 'shredder',
  дум: 'doom_bringer',
  вк: 'skeleton_king',
  разор: 'razor',
  вайпер: 'viper',
  хускар: 'huskar',
  вивер: 'weaver',
  тракса: 'drow_ranger',
  дровка: 'drow_ranger',
  снайпер: 'sniper',
  лина: 'lina',
  лион: 'lion',
  шаман: 'shadow_shaman',
  оракл: 'oracle',
  даззл: 'dazzle',
  омник: 'omniknight',
  гримстроук: 'grimstroke',
  арк: 'arc_warden',
  мипо: 'meepo',
  нага: 'naga_siren',
  тб: 'terrorblade',
  террорблейд: 'terrorblade',
  плансер: 'phantom_lancer',
  пл: 'phantom_lancer',
  бистмастер: 'beastmaster',
  бист: 'beastmaster',
  люкан: 'lycan',
  некрофос: 'necrolyte',
  некр: 'necrolyte',
  пугна: 'pugna',
  квопа: 'queenofpain',
  пак: 'puck',
  зевс: 'zuus',
  титан: 'elder_titan',
  кентавр: 'centaur',
  ск: 'sand_king',
  'сенд кинг': 'sand_king',
  туск: 'tusk',
  бара: 'spirit_breaker',
  худвинк: 'hoodwink',
  белка: 'hoodwink',
  вр: 'windrunner',
  виндрейнджер: 'windrunner',
  муэрта: 'muerta',
  рингмастер: 'ringmaster',
  кез: 'kez',
  цм: 'crystal_maiden',
  кристалка: 'crystal_maiden',
  вд: 'witch_doctor',
  'вич доктор': 'witch_doctor',
  шд: 'shadow_demon',
  'шадоу демон': 'shadow_demon',
  дс: 'dark_seer',
  'дарк сир': 'dark_seer',
  од: 'obsidian_destroyer',
  дестр: 'obsidian_destroyer',
  бх: 'bounty_hunter',
  баунти: 'bounty_hunter',
  бс: 'bloodseeker',
  сикер: 'bloodseeker',
  'сэнд кинг': 'sand_king',
  варлок: 'warlock',
  дк: 'dragon_knight',
  'драгон найт': 'dragon_knight',
  джакиро: 'jakiro',
  тхд: 'jakiro',
  кунка: 'kunkka',
  кункка: 'kunkka',
  цк: 'chaos_knight',
  хаос: 'chaos_knight',
  слардар: 'slardar',
  селедка: 'slardar',
  баланар: 'night_stalker',
  нс: 'night_stalker',
  ликан: 'lycan',
  андерлорд: 'abyssal_underlord',
  питлорд: 'abyssal_underlord',
  праймал: 'primal_beast',
  марси: 'marci',
  снэпфайр: 'snapfire',
  бабка: 'snapfire',
  'войд спирит': 'void_spirit',
  даунбрейкер: 'dawnbreaker',
  дб: 'dawnbreaker',
  веномансер: 'venomancer',
  веник: 'venomancer',
  мк: 'monkey_king',
  панго: 'pangolier',
  пангольер: 'pangolier',
  вилка: 'dark_willow',
  лешрак: 'leshrac',
  дп: 'death_prophet',
  та: 'templar_assassin',
  темпларка: 'templar_assassin',
  алхимик: 'alchemist',
  найкс: 'life_stealer',
  луна: 'luna',
  гиро: 'gyrocopter',
  гирокоптер: 'gyrocopter',
  свен: 'sven',
  тини: 'tiny',
  висп: 'wisp',
  ио: 'wisp',
  феникс: 'phoenix',
  виверна: 'winter_wyvern',
  аппарат: 'ancient_apparition',
  бейн: 'bane',
  бэтрайдер: 'batrider',
  брю: 'brewmaster',
  бруда: 'broodmother',
  чен: 'chen',
  клинкз: 'clinkz',
  клок: 'rattletrap',
  клокверк: 'rattletrap',
  дизраптор: 'disruptor',
  энча: 'enchantress',
  фурион: 'furion',
  котл: 'keeper_of_the_light',
  лич: 'lich',
  друид: 'lone_druid',
  мирана: 'mirana',
  никс: 'nyx_assassin',
  огр: 'ogre_magi',
  рики: 'riki',
  сайленсер: 'silencer',
  скаймаг: 'skywrath_mage',
  течис: 'techies',
  трент: 'treant',
  андаинг: 'undying',
  венга: 'vengefulspirit',
  визаж: 'visage',
  ларго: 'largo',
});

/** Bidirectional ability-key alias map for renamed abilities between Valve constants and wiki DB. */
export const ABILITY_KEY_ALIASES = Object.freeze({
  skeleton_king_vampiric_aura: 'skeleton_king_bone_guard',
  skeleton_king_bone_guard: 'skeleton_king_vampiric_aura',
  bone_guard: 'skeleton_king_vampiric_aura',
  vampiric_aura: 'skeleton_king_bone_guard',
});

/** Canonical English ability names for wiki entries missing `en` in upstream DB. */
export const ABILITY_EN_FALLBACK = Object.freeze({
  skeleton_king_vampiric_aura: 'Bone Guard',
  skeleton_king_bone_guard: 'Bone Guard',
});

const SEARCH_NOISE_WORDS = new Set([
  'formula', 'formulas', 'rule', 'rules', 'mechanic', 'mechanics',
  'how', 'does', 'do', 'work', 'works', 'what', 'is', 'are', 'the',
  'a', 'an', 'of', 'in', 'to', 'for', 'with', 'about', 'dota', 'dota2', 'wiki',
  '公式', '机制', '规则', '怎么', '如何',
  'формула', 'механика', 'правила', 'как', 'работает',
]);

const INTERACT_BUCKETS = Object.freeze([
  'pierces_bkb',
  'castable_on_bkb',
  'breakable',
  'partially_breakable',
  'break_immune',
  'applies_break',
  'applies_strong_dispel',
  'applies_basic_dispel',
  'applies_bkb_dispel',
  'dispelled_by_basic',
  'dispelled_by_strong',
  'undispellable',
  'blocked_by_linkens',
  'reflected_by_lotus',
  'shared_by_soulbind',
  'illusion_inherits',
  'illusion_no_inherit',
  'stealable_by_rubick',
  'root_blocks_cast',
  'castable_while_stunned',
  'tempest_clonable_false',
]);

const INTERACT_BUCKET_SET = new Set(INTERACT_BUCKETS);

const INTERACT_TOPIC_ALIASES = Object.freeze({
  bkb: ['pierces_bkb', 'castable_on_bkb'],
  debuff_immunity: ['pierces_bkb', 'castable_on_bkb'],
  减益免疫: ['pierces_bkb', 'castable_on_bkb'],
  бкб: ['pierces_bkb', 'castable_on_bkb'],
  pierce_bkb: ['pierces_bkb'],
  break: ['breakable', 'partially_breakable', 'break_immune', 'applies_break'],
  破坏: ['breakable', 'partially_breakable', 'break_immune', 'applies_break'],
  истощение: ['breakable', 'partially_breakable', 'break_immune', 'applies_break'],
  dispel: [
    'applies_strong_dispel',
    'applies_basic_dispel',
    'applies_bkb_dispel',
    'dispelled_by_basic',
    'dispelled_by_strong',
    'undispellable',
  ],
  驱散: [
    'applies_strong_dispel',
    'applies_basic_dispel',
    'applies_bkb_dispel',
    'dispelled_by_basic',
    'dispelled_by_strong',
    'undispellable',
  ],
  развеивание: [
    'applies_strong_dispel',
    'applies_basic_dispel',
    'applies_bkb_dispel',
    'dispelled_by_basic',
    'dispelled_by_strong',
    'undispellable',
  ],
  strong_dispel: ['applies_strong_dispel', 'dispelled_by_strong'],
  强驱散: ['applies_strong_dispel', 'dispelled_by_strong'],
  basic_dispel: ['applies_basic_dispel', 'dispelled_by_basic'],
  弱驱散: ['applies_basic_dispel', 'dispelled_by_basic'],
  linkens: ['blocked_by_linkens'],
  linken: ['blocked_by_linkens'],
  spell_block: ['blocked_by_linkens'],
  技能抵挡: ['blocked_by_linkens'],
  линкен: ['blocked_by_linkens'],
  lotus: ['reflected_by_lotus'],
  lotus_orb: ['reflected_by_lotus'],
  spell_reflection: ['reflected_by_lotus'],
  技能反弹: ['reflected_by_lotus'],
  лотус: ['reflected_by_lotus'],
  soulbind: ['shared_by_soulbind'],
  spell_sharing: ['shared_by_soulbind'],
  技能共享: ['shared_by_soulbind'],
  illusion: ['illusion_inherits', 'illusion_no_inherit'],
  illusions: ['illusion_inherits', 'illusion_no_inherit'],
  幻象: ['illusion_inherits', 'illusion_no_inherit'],
  иллюзии: ['illusion_inherits', 'illusion_no_inherit'],
  иллюзия: ['illusion_inherits', 'illusion_no_inherit'],
  rubick: ['stealable_by_rubick'],
  spell_steal: ['stealable_by_rubick'],
  技能窃取: ['stealable_by_rubick'],
  cast: ['root_blocks_cast', 'castable_while_stunned'],
  root: ['root_blocks_cast'],
  stun: ['castable_while_stunned'],
  tempest: ['tempest_clonable_false'],
  tempest_double: ['tempest_clonable_false'],
  clone: ['tempest_clonable_false'],
});

const BASIC_DISPEL_APPLIED_TAGS = new Set(['负面弱驱散', '正面弱驱散', '双面弱驱散', '全面弱驱散']);
const STRONG_DISPEL_NAME_RE = /强.*驱散|强断连招驱散/;
const CONTROL_EFFECT_TAG_MAP = Object.freeze([
  ['眩晕', 'stun'],
  ['沉默', 'silence'],
  ['缠绕', 'root'],
  ['束缚', 'leash'],
  ['束缚边缘', 'leash'],
  ['嘲讽', 'taunt'],
  ['远离型恐惧', 'fear'],
  ['蛊惑型恐惧', 'fear'],
  ['定向型恐惧', 'fear'],
  ['恐惧', 'fear'],
  ['妖术', 'hex'],
  ['缴械', 'disarm'],
  ['锁闭', 'mute'],
  ['睡眠', 'sleep'],
  ['强制位移', 'forced_movement'],
  ['牵引', 'forced_movement'],
  ['击退', 'forced_movement'],
]);
const SAVE_DEFENSE_FRIENDLY_TAG_MAP = Object.freeze([
  ['无敌', 'invulnerable'],
  ['隐藏', 'hidden'],
  ['虚无', 'ethereal'],
  ['减益免疫', 'debuff_immunity'],
  ['全类型伤害护盾', 'damage_shield'],
  ['魔法伤害护盾', 'damage_shield'],
  ['物理伤害护盾', 'damage_shield'],
  ['物理攻击伤害护盾', 'damage_shield'],
  ['全类型伤害无效化', 'damage_negation'],
  ['尾端伤害无效化', 'damage_negation'],
  ['物理伤害无效化', 'damage_negation'],
  ['魔法伤害无效化', 'damage_negation'],
  ['纯粹伤害无效化', 'damage_negation'],
  ['最低生命值设定', 'damage_negation'],
  ['状态抗性', 'status_resistance'],
  ['治疗', 'heal'],
  ['单位持续治疗', 'heal'],
  ['范围持续治疗', 'heal'],
  ['特殊治疗', 'heal'],
]);
const ANTI_HEAL_EFFECT_TAGS = new Set([
  '生命回复降低',
  '生命恢复降低',
  '生命获取无效化',
  '承受方治疗降低',
  '施加方治疗降低',
]);
const SHAREABILITY_META_MAP = Object.freeze({
  不可共享: 'not_shareable',
  部分共享: 'partial',
  完全共享: 'full',
  '完全共享（可叠加）': 'full_stacking',
});

const fileCache = new Map();
const derivedCache = new Map();
const statSigCache = new Map();
const WIKI_STAT_THROTTLE_MS = 5000;
let defaultBundledWikiDirs = null;

function isBundledWikiDir(dir) {
  if (!dir) return false;
  if (!defaultBundledWikiDirs) {
    defaultBundledWikiDirs = new Set(
      ['./data/', '../data/wiki/', '../../data/wiki/', '../../../data/wiki/', '../../../lib/data/wiki/data/']
        .map((rel) => safeDirFromUrl(rel))
        .filter(Boolean),
    );
  }
  return defaultBundledWikiDirs.has(dir);
}

/** Clear in-memory lazy file & derived index caches (for tests or after `syncWikiCache`). */
export function clearWikiCache() {
  fileCache.clear();
  derivedCache.clear();
  statSigCache.clear();
}

function statSig(dir, name) {
  const key = `${dir}\0${name}`;
  const nowMs = Date.now();
  const canThrottle = isBundledWikiDir(dir);
  const hit = statSigCache.get(key);
  if (canThrottle && hit && nowMs - hit.checkedAt < WIKI_STAT_THROTTLE_MS) return hit.sig;
  let sig;
  try {
    const st = statSync(join(dir, name), { bigint: true });
    sig = `${st.mtimeNs}:${st.ctimeNs}:${st.size}:${st.ino}`;
  } catch {
    sig = 'missing';
  }
  statSigCache.set(key, { sig, checkedAt: nowMs });
  return sig;
}

function readJsonFile(dir, name) {
  const full = join(dir, name);
  const key = `${dir}\0${name}`;
  const nowMs = Date.now();
  const cached = fileCache.get(key);
  if (cached && isBundledWikiDir(dir) && nowMs - (cached.checkedAt ?? 0) < WIKI_STAT_THROTTLE_MS) {
    return cached.data;
  }
  let st;
  try {
    st = statSync(full, { bigint: true });
  } catch {
    fileCache.delete(key);
    return null;
  }
  if (
    cached
    && cached.mtimeNs === st.mtimeNs
    && cached.ctimeNs === st.ctimeNs
    && cached.size === st.size
    && cached.ino === st.ino
  ) {
    cached.checkedAt = nowMs;
    return cached.data;
  }
  try {
    const data = JSON.parse(readFileSync(full, 'utf8'));
    fileCache.set(key, {
      mtimeNs: st.mtimeNs,
      ctimeNs: st.ctimeNs,
      size: st.size,
      ino: st.ino,
      checkedAt: nowMs,
      data,
    });
    return data;
  } catch {
    fileCache.delete(key);
    return null;
  }
}

function getDerived(cacheKey, builder) {
  if (derivedCache.has(cacheKey)) return derivedCache.get(cacheKey);
  const value = builder();
  if (derivedCache.size > 64) derivedCache.clear();
  derivedCache.set(cacheKey, value);
  return value;
}

function safeDirFromUrl(rel) {
  try {
    return fileURLToPath(new URL(rel, import.meta.url));
  } catch {
    return null;
  }
}

export function defaultUserCacheDir(env = process.env) {
  if (env.DOTA2AI_WIKI_CACHE_DIR) return env.DOTA2AI_WIKI_CACHE_DIR;
  try {
    return join(homedir(), '.dota2ai', 'wiki-cache');
  } catch {
    return null;
  }
}

function hasAllCoreSnapshotFiles(dir) {
  return CORE_SNAPSHOT_FILES.every((f) => existsSync(join(dir, f)));
}

/**
 * Resolve the active wiki snapshot directory.
 * Prefers user cache only when it has all 6 core snapshot files and is newer than the bundled
 * snapshot (or explicitly passed via `cacheDir`).
 */
export function resolveWikiDataDir({ cacheDir = null, bundledDir = null, env = process.env } = {}) {
  const candidates = [
    bundledDir,
    safeDirFromUrl('./data/'),
    safeDirFromUrl('../data/wiki/'),
    safeDirFromUrl('../../data/wiki/'),
    safeDirFromUrl('../../../data/wiki/'),
    safeDirFromUrl('../../../lib/data/wiki/data/'),
  ].filter((d) => d && existsSync(join(d, 'meta.json')) && existsSync(join(d, 'index.json')));

  const bundled = candidates[0] ?? null;
  const bundledMeta = bundled ? readJsonFile(bundled, 'meta.json') : null;

  const userDir = cacheDir ?? defaultUserCacheDir(env);
  const userReady = userDir
    && existsSync(join(userDir, 'meta.json'))
    && existsSync(join(userDir, 'index.json'))
    && (Boolean(cacheDir) || !bundledMeta || hasAllCoreSnapshotFiles(userDir));
  if (userReady) {
    const userMeta = readJsonFile(userDir, 'meta.json');
    if (userMeta) {
      if (!bundledMeta) return { dir: userDir, origin: 'cache', meta: userMeta };
      const uTs = Number(userMeta.max_update_time ?? 0);
      const bTs = Number(bundledMeta.max_update_time ?? 0);
      if (cacheDir || uTs > bTs) return { dir: userDir, origin: 'cache', meta: userMeta };
    }
  }
  if (bundled && bundledMeta) return { dir: bundled, origin: 'bundled', meta: bundledMeta };
  return null;
}

const norm = (s) => String(s ?? '').trim().toLowerCase();
const normKey = (s) =>
  norm(s)
    .replace(/^npc_dota_hero_/, '')
    .replace(/^item_/, '')
    .replace(/['’]/g, '')
    .replace(/[\s-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');

function ensureStore(opts) {
  const resolved = resolveWikiDataDir(opts);
  if (!resolved) {
    return {
      error: 'wiki_snapshot_missing',
      hint: 'Run `node scripts/coach-wiki.mjs` or `dota2ai wiki sync` to build the local wiki snapshot.',
    };
  }
  const index = readJsonFile(resolved.dir, 'index.json');
  if (!index) return { error: 'wiki_index_missing' };
  const indexes = getStoreIndexes(resolved.dir, index);
  return { ...resolved, index, indexes };
}

function getStoreIndexes(dir, index) {
  const key = `idx\0${dir}\0${statSig(dir, 'meta.json')}\0${statSig(dir, 'index.json')}`;
  return getDerived(key, () => {
    const mechanisms = Array.isArray(index.mechanisms) ? index.mechanisms : [];
    const heroes = Array.isArray(index.heroes) ? index.heroes : [];
    const items = Array.isArray(index.items) ? index.items : [];

    const byMechName = new Map();
    const byMechId = new Map();
    for (const m of mechanisms) {
      byMechName.set(m.name, m);
      if (m.id != null) byMechId.set(String(m.id), m);
    }

    const byHeroSlug = new Map();
    const byHeroId = new Map();
    const abilityEnByKey = new Map();
    for (const h of heroes) {
      byHeroSlug.set(h.slug, h);
      if (h.id != null) byHeroId.set(Number(h.id), h);
      for (const a of h.abilities ?? []) {
        if (a?.key && a?.en) abilityEnByKey.set(normKey(a.key), a.en);
      }
    }

    const byItemKey = new Map();
    for (const it of items) byItemKey.set(it.key, it);

    const allAliases = {
      ...(index.en_aliases ?? {}),
      ...EN_MECHANIC_ALIASES,
      ...RU_MECHANIC_ALIASES,
      ...ES_MECHANIC_ALIASES,
    };

    const reverseAliases = new Map();
    for (const m of mechanisms) {
      const set = new Set((m.aliases ?? []).map(norm));
      reverseAliases.set(m.name, set);
    }
    for (const [alias, target] of Object.entries(allAliases)) {
      let set = reverseAliases.get(target);
      if (!set) {
        set = new Set();
        reverseAliases.set(target, set);
      }
      set.add(norm(alias));
    }

    const reverseAliasesList = new Map();
    for (const [name, set] of reverseAliases.entries()) {
      reverseAliasesList.set(name, [...set]);
    }

    return {
      byMechName,
      byMechId,
      byHeroSlug,
      byHeroId,
      byItemKey,
      abilityEnByKey,
      allAliases,
      reverseAliases: reverseAliasesList,
    };
  });
}

function getRedirectMap(store) {
  const key = `redir\0${store.dir}\0${statSig(store.dir, 'mechanisms.json')}`;
  return getDerived(key, () => {
    const mechs = readJsonFile(store.dir, 'mechanisms.json') ?? {};
    const map = new Map();
    for (const m of Object.values(mechs)) {
      if ((m.body ?? '').length <= 80 && (m.links ?? []).length === 1 && /请查询/.test(m.body ?? '')) {
        const target = mechs[m.links[0]];
        if (target && target.name !== m.name) {
          map.set(m.name, {
            target: target.name,
            tables_count: target.tables?.length ?? 0,
            desc: target.desc ?? null,
          });
        }
      }
    }
    return map;
  });
}

function getTableSearchList(store) {
  const key = `tbls\0${store.dir}\0${statSig(store.dir, 'tables.json')}\0${statSig(store.dir, 'mechanisms.json')}`;
  return getDerived(key, () => {
    const allTables = readJsonFile(store.dir, 'tables.json') ?? {};
    const mechs = readJsonFile(store.dir, 'mechanisms.json') ?? {};
    const mechsByTableId = new Map();
    for (const m of Object.values(mechs)) {
      for (const t of m.tables ?? []) {
        const tid = String(t.id);
        let arr = mechsByTableId.get(tid);
        if (!arr) {
          arr = [];
          mechsByTableId.set(tid, arr);
        }
        if (!arr.includes(m.name)) arr.push(m.name);
      }
    }
    const list = [];
    for (const t of Object.values(allTables)) {
      const id = String(t.id);
      const rows = t.rows?.length ?? 0;
      const upstreamEmpty = Boolean(t.upstream_empty || rows === 0);
      const mechanisms = mechsByTableId.get(id) ?? [];
      list.push({
        id,
        name: t.name || `表#${id}`,
        rows,
        upstream_empty: upstreamEmpty,
        mechanisms,
        normName: norm(t.name),
        normMechs: mechanisms.map(norm),
      });
    }
    return list;
  });
}

function getFormulaSearchList(store) {
  const key = `fmls\0${store.dir}\0${statSig(store.dir, 'formulas.json')}`;
  return getDerived(key, () => {
    const f = readJsonFile(store.dir, 'formulas.json');
    const imgs = f?.images && typeof f.images === 'object' ? f.images : {};
    const list = [];
    for (const entry of Object.values(imgs)) {
      if (!entry || !entry.text) continue;
      const cleanText = String(entry.text).replace(/\s+/g, ' ').trim();
      const preview = cleanText.length > 160 ? `${cleanText.slice(0, 157)}…` : cleanText;
      list.push({
        mechanism: entry.mechanism ?? '',
        title: entry.title ?? '',
        preview,
        normMech: norm(entry.mechanism),
        normTitle: norm(entry.title),
        normText: norm(cleanText),
      });
    }
    return list;
  });
}

function conditionalUpgradeQualifier(text) {
  const s = String(text ?? '').trim();
  if (!s) return null;
  if (/^(?:魔晶升级后|拥有魔晶|装备魔晶)/.test(s)) return 'with_shard';
  if (/^(?:神杖升级后|拥有神杖|装备神杖)/.test(s)) return 'with_scepter';
  if (/^(?:(?:\d+级[左右]?)?天赋升级后|(?:\d+级[左右]?)?天赋)/.test(s)) return 'with_talent';
  if (/^(?:命石|选择.*命石)/.test(s)) return 'with_facet';
  if (/^仅在/.test(s)) return 'conditional';
  return null;
}

function effectUpgradeQualifier(tags) {
  // Multiple upgrade tags on a single effect are conjunctive (e.g. Scepter + lvl-25 talent on
  // Troll Whirling Axes): keep the strictest requirement so a talent gate is never weakened
  // into a Scepter-only requirement. Match every Wiki upgrade/conditional tag variant from
  // the full hero-notes census (`神杖升级`/`神杖技能`, `魔晶升级`/`魔晶技能`, `天赋`/`*天赋升级`,
  // `命石`, and cross-ability upgrades `其他技能来源升级` like Dazzle Nothl Projection Hex).
  const found = new Set();
  for (const t of tags) {
    if (/天赋/.test(t)) found.add('with_talent');
    else if (/神杖/.test(t)) found.add('with_scepter');
    else if (/魔晶/.test(t)) found.add('with_shard');
    else if (/命石/.test(t)) found.add('with_facet');
    else if (/其他技能来源升级/.test(t)) found.add('conditional');
  }
  if (found.has('with_talent')) return 'with_talent';
  if (found.has('with_scepter')) return 'with_scepter';
  if (found.has('with_shard')) return 'with_shard';
  if (found.has('with_facet')) return 'with_facet';
  if (found.has('conditional')) return 'conditional';
  return null;
}

function mergeConditionalFlag(current, qualifier) {
  if (current === true) return true;
  if (!qualifier) return true;
  if (!current) return qualifier;
  // Prefer item upgrades over late-game talents when multiple upgrade-gated effects exist
  const rank = { with_shard: 1, with_scepter: 2, with_facet: 3, with_talent: 4, conditional: 5 };
  return (rank[qualifier] ?? 9) < (rank[current] ?? 9) ? qualifier : current;
}

export function classifyAbilityFlags(a) {
  const detailTags = new Set(a.detail_tags ?? []);
  const mechList = Array.isArray(a.mechanisms) ? a.mechanisms : [];
  const mechTags = new Set(mechList.map((m) => m?.tag).filter(Boolean));
  const baseMechTags = new Set(
    mechList.filter((m) => m?.tag && !conditionalUpgradeQualifier(m?.text)).map((m) => m.tag),
  );
  const effects = Array.isArray(a.effects) ? a.effects : [];
  const effectTags = new Set();
  for (const e of effects) {
    for (const t of e?.tags ?? []) effectTags.add(t);
  }

  // Preserve effect-target AND upgrade-requirement semantics when deriving BKB piercing:
  // - Self-only, ally-only, illusion-only, or creep-only `无视减益免疫` effects (e.g. Boundless Strike
  //   Shard self-movement, Burrowstrike self-movement, Decay self-STR, Dagon/Scythe illusion kill,
  //   Helm creep dispel) are excluded.
  // - Base (non-upgrade) enemy-hero piercing effects yield `true`, or `'partial'` when base
  //   enemy-hero blocked effects also exist.
  // - Abilities whose only enemy-hero piercing effects carry an upgrade tag (e.g. Faceless Void
  //   Time Walk Scepter, Naga Siren Ensnare Scepter, Jakiro Macropyre Scepter, Troll Whirling Axes
  //   lvl-25 talent, WK Mortal Strike Shard) preserve their digit-free upgrade qualifier instead of
  //   emitting unconditional `true`.
  const baseEnemyHeroPierceEffects = [];
  const baseEnemyHeroBlockedEffects = [];
  const upgradeEnemyHeroPierceEffects = [];
  let upgradePierceQual = false;
  const seenBasePierce = new Set();
  const seenBaseBlocked = new Set();
  const seenUpgradePierce = new Set();
  const allyOnlyCast = !detailTags.has('敌方英雄') && (detailTags.has('友方英雄') || detailTags.has('自身英雄'));
  const isEnemyHeroEffect = (tags) => {
    // Some enemy debuff effects (e.g. Primal Beast Rock Throw stun) carry `敌方暗红色DEBUFF`
    // without repeating `敌方英雄`; accept those enemy-debuff tags only when they do NOT target
    // self/ally/dummy units (excluding self-stuns/self-disarms like Tree Dance, Flaming Lasso,
    // and ward dummies like Voodoo Switcheroo).
    const enemyDebuffFallback = (tags.includes('敌方暗红色DEBUFF') || tags.includes('敌方亮红色DEBUFF'))
      && !tags.includes('自身英雄')
      && !tags.includes('友方英雄')
      && !tags.includes('特定单位')
      && !tags.includes('触发单位');
    return (tags.includes('敌方英雄') || enemyDebuffFallback) && !(allyOnlyCast && tags.includes('友方英雄'));
  };
  for (const e of effects) {
    const tags = Array.isArray(e?.tags) ? e.tags : [];
    if (tags.includes('饰品专属')) continue;
    if (!isEnemyHeroEffect(tags)) continue;
    const eName = typeof e?.name === 'string' && e.name.trim() ? e.name.trim() : null;
    const upgradeQual = effectUpgradeQualifier(tags);
    if (tags.includes('无视减益免疫')) {
      if (upgradeQual) {
        upgradePierceQual = mergeConditionalFlag(upgradePierceQual, upgradeQual);
        if (eName) {
          if (!seenUpgradePierce.has(eName)) {
            seenUpgradePierce.add(eName);
            upgradeEnemyHeroPierceEffects.push(eName);
          }
        } else {
          upgradeEnemyHeroPierceEffects.push('');
        }
      } else if (eName) {
        if (!seenBasePierce.has(eName)) {
          seenBasePierce.add(eName);
          baseEnemyHeroPierceEffects.push(eName);
        }
      } else {
        baseEnemyHeroPierceEffects.push('');
      }
    }
    if (tags.includes('有视减益免疫') && !upgradeQual) {
      if (eName) {
        if (!seenBaseBlocked.has(eName)) {
          seenBaseBlocked.add(eName);
          baseEnemyHeroBlockedEffects.push(eName);
        }
      } else {
        baseEnemyHeroBlockedEffects.push('');
      }
    }
  }
  const hasBasePierce = baseEnemyHeroPierceEffects.length > 0;
  const hasBaseBlocked = baseEnemyHeroBlockedEffects.length > 0;
  const hasUpgradePierce = upgradeEnemyHeroPierceEffects.length > 0;
  const piercesBkb = hasBasePierce
    ? (hasBaseBlocked ? 'partial' : true)
    : hasUpgradePierce
      ? upgradePierceQual
      : (effects.length === 0 && detailTags.has('无视减益免疫'));
  const piercesBkbPartial = piercesBkb === 'partial';
  const piercingEffects = (hasBasePierce ? baseEnemyHeroPierceEffects : upgradeEnemyHeroPierceEffects).filter(Boolean);
  const blockedBkbEffects = hasBasePierce ? baseEnemyHeroBlockedEffects.filter(Boolean) : [];

  const hasCastableOnBkbTag = mechTags.has('可以对减益免疫单位施法')
    || detailTags.has('可以对减益免疫单位施法')
    || effectTags.has('可以对减益免疫单位施法');
  let castableOnBkb = false;
  if (hasCastableOnBkbTag) {
    const bkbMechText = mechList
      .filter((m) => m?.tag === '可以对减益免疫单位施法')
      .map((m) => String(m?.text ?? ''))
      .join(' ');
    castableOnBkb = conditionalUpgradeQualifier(bkbMechText) ?? true;
  }

  // Classify Break interaction by separating unconditional base mechanisms from upgrade-gated
  // clauses (e.g. Beastmaster Inner Beast base aura is disabled by Break while only its lvl-20
  // talent damage is immune; Elder Titan Momentum / Bristleback Prickly carry an upstream
  // `会被破坏` tag whose base text explicitly says `均不会被破坏禁用`).
  let baseBreakImmune = detailTags.has('不会被破坏');
  let basePartiallyBreakable = detailTags.has('部分被破坏');
  let baseBreakable = detailTags.has('会被破坏');
  let condBreakImmune = false;
  let condPartiallyBreakable = false;
  let condBreakable = false;
  let hasBreakImmuneText = false;
  for (const m of mechList) {
    const tag = m?.tag;
    const text = String(m?.text ?? '');
    const qual = conditionalUpgradeQualifier(text);
    const saysImmune = text.includes('均不会被破坏禁用');
    if (saysImmune && !qual) {
      hasBreakImmuneText = true;
      baseBreakImmune = true;
      continue;
    }
    if (tag === '不会被破坏') {
      if (qual) condBreakImmune = mergeConditionalFlag(condBreakImmune, qual);
      else baseBreakImmune = true;
    } else if (tag === '部分被破坏') {
      if (qual) condPartiallyBreakable = mergeConditionalFlag(condPartiallyBreakable, qual);
      else basePartiallyBreakable = true;
    } else if (tag === '会被破坏') {
      if (qual) condBreakable = mergeConditionalFlag(condBreakable, qual);
      else baseBreakable = true;
    }
  }
  const hasBaseBreak = baseBreakImmune || basePartiallyBreakable || baseBreakable;
  const breakImmune = baseBreakImmune ? true : (!hasBaseBreak ? condBreakImmune : false);
  const partiallyBreakable = !baseBreakImmune && basePartiallyBreakable
    ? true
    : (!hasBaseBreak && !breakImmune ? condPartiallyBreakable : false);
  const breakable = !baseBreakImmune && !basePartiallyBreakable && baseBreakable
    ? true
    : (!hasBaseBreak && !breakImmune && !partiallyBreakable ? condBreakable : false);

  let appliesBreak = detailTags.has('破坏') ? true : false;
  let appliesStrongDispel = false;
  let appliesBasicDispel = false;
  let appliesBkbDispel = detailTags.has('减益免疫驱散') ? true : false;
  let dispelledByBasic = false;
  let dispelledByStrong = false;
  let undispellable = detailTags.has('死亡驱散') || detailTags.has('无法驱散') || detailTags.has('不可驱散');
  const dispelBasicEffects = [];
  const dispelStrongEffects = [];
  const dispelUndispellableEffects = [];
  const seenBasicEff = new Set();
  const seenStrongEff = new Set();
  const seenUndispEff = new Set();
  const pushEff = (arr, seen, name) => {
    const clean = name.trim();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      arr.push(clean);
    }
  };

  for (const t of detailTags) {
    if (BASIC_DISPEL_APPLIED_TAGS.has(t)) appliesBasicDispel = true;
  }

  for (const e of effects) {
    const tags = Array.isArray(e?.tags) ? e.tags : [];
    if (tags.includes('饰品专属')) continue;
    const name = String(e?.name ?? '');
    const isInstant = tags.includes('即时效果');
    const isStrongDispelName = STRONG_DISPEL_NAME_RE.test(name);
    const upgradeQual = effectUpgradeQualifier(tags);

    if (tags.includes('破坏')) {
      appliesBreak = mergeConditionalFlag(appliesBreak, upgradeQual);
    }
    if (tags.includes('强驱散')) {
      if (isInstant || isStrongDispelName) {
        appliesStrongDispel = mergeConditionalFlag(appliesStrongDispel, upgradeQual);
      } else {
        dispelledByStrong = true;
        pushEff(dispelStrongEffects, seenStrongEff, name);
      }
    }
    if (tags.some((t) => BASIC_DISPEL_APPLIED_TAGS.has(t)) || (tags.includes('弱驱散') && isInstant)) {
      appliesBasicDispel = mergeConditionalFlag(appliesBasicDispel, upgradeQual);
    } else if (tags.includes('弱驱散') && !isInstant) {
      dispelledByBasic = true;
      pushEff(dispelBasicEffects, seenBasicEff, name);
    }
    if (tags.includes('减益免疫驱散')) {
      if (isInstant || /驱散/.test(name)) {
        appliesBkbDispel = mergeConditionalFlag(appliesBkbDispel, upgradeQual);
      }
    }
    if (tags.includes('死亡驱散') || tags.includes('无法驱散') || tags.includes('不可驱散')) {
      undispellable = true;
      pushEff(dispelUndispellableEffects, seenUndispEff, name);
    }
  }

  const dispelTiers = [];
  if (dispelledByBasic) dispelTiers.push('basic');
  if (dispelledByStrong) dispelTiers.push('strong');
  if (undispellable) dispelTiers.push('death_only');
  const dispelledByMixed = dispelTiers.length > 1;

  const linkensPrimaryOnly = baseMechTags.has('主完全抵挡、次不触发') || detailTags.has('主完全抵挡、次不触发');
  const linkensBlocked = baseMechTags.has('会抵挡') || detailTags.has('会抵挡') || linkensPrimaryOnly;
  const linkensNotBlocked = !linkensBlocked && (baseMechTags.has('不会抵挡') || baseMechTags.has('不抵挡'));

  const lotusPrimaryOnly = baseMechTags.has('主反弹、次不反弹') || detailTags.has('主反弹、次不反弹');
  const lotusReflected = baseMechTags.has('会反弹') || detailTags.has('会反弹') || lotusPrimaryOnly;
  const lotusNotReflected = !lotusReflected && (baseMechTags.has('不会反弹') || baseMechTags.has('不反弹技能'));

  const soulbindPrimaryOnly = baseMechTags.has('主共享、次不共享') || detailTags.has('主共享、次不共享');
  const soulbindShared = baseMechTags.has('会共享') || detailTags.has('会共享') || soulbindPrimaryOnly;

  const illusionPartial = baseMechTags.has('幻象部分继承') || detailTags.has('幻象部分继承');
  const illusionInherits = baseMechTags.has('幻象继承')
    || baseMechTags.has('幻象继承（物品）')
    || detailTags.has('幻象继承')
    || detailTags.has('幻象继承（物品）')
    || illusionPartial;
  const illusionNoInherit = baseMechTags.has('幻象不继承') || detailTags.has('幻象不继承');

  const stealableByRubick = [...mechTags].some((t) => t.startsWith('可以被窃取')) || detailTags.has('可以被窃取');
  const rootBlocksCast = mechTags.has('缠绕束缚会阻止施法') || detailTags.has('缠绕束缚会阻止施法');
  const hasCastableWhileStunnedTag = mechTags.has('无视控制及行动队列') || detailTags.has('无视控制及行动队列');
  let castableWhileStunned = false;
  if (hasCastableWhileStunnedTag) {
    // Preserve upgrade/state requirements (`with_shard`, `with_scepter`, `with_talent`, `with_facet`,
    // `conditional`) rather than flattening conditional saves (e.g. TA Refraction Shard, Ursa Enrage
    // Scepter, Troll Battle Trance lvl-25 talent, Earth Spirit Enchant Remnant) into unconditional `true`.
    const stunMechText = mechList
      .filter((m) => m?.tag === '无视控制及行动队列')
      .map((m) => String(m?.text ?? ''))
      .join(' ');
    const scepterText = String(a?.scepter ?? '');
    const shardText = String(a?.shard ?? '');
    const fromMech = conditionalUpgradeQualifier(stunMechText);
    if (fromMech) {
      castableWhileStunned = fromMech;
    } else if (/被控制|眩晕/.test(shardText) && /使用|施放/.test(shardText)) {
      castableWhileStunned = 'with_shard';
    } else if (/被控制|眩晕/.test(scepterText) && /使用|施放/.test(scepterText)) {
      castableWhileStunned = 'with_scepter';
    } else {
      castableWhileStunned = true;
    }
  }

  const STATUS_RES_AFFECTED_RE = /因状态抗性影响/;
  const controlTypeSet = new Set();
  const saveDefenseTypeSet = new Set();
  let baseSrIgnoreCount = 0;
  let baseSrAffectedCount = 0;
  let upgradeSrIgnoreQual = false;
  let upgradeSrAffectedCount = 0;
  for (const e of effects) {
    const tags = Array.isArray(e?.tags) ? e.tags : [];
    if (tags.includes('饰品专属')) continue;
    const upgradeQual = effectUpgradeQualifier(tags);
    const isUpgradeGated = Boolean(upgradeQual);
    const isEnemyEffect = isEnemyHeroEffect(tags);
    const isFriendlyEffect = tags.includes('自身英雄') || tags.includes('友方英雄');
    if (isEnemyEffect) {
      const srIgnores = tags.includes('无视状态抗性');
      const srAffected = tags.some((t) => STATUS_RES_AFFECTED_RE.test(t));
      if (!isUpgradeGated) {
        if (srIgnores) baseSrIgnoreCount += 1;
        if (srAffected) baseSrAffectedCount += 1;
        for (const [zh, en] of CONTROL_EFFECT_TAG_MAP) {
          if (tags.includes(zh)) controlTypeSet.add(en);
        }
        // Fountain-fleeing fear abilities (e.g. Dark Willow Terrorize, Lone Druid Savage Roar)
        // encode fear as 无法行动 + 沉默 + 锁闭 + 缴械 (without taunt/stun).
        if (
          tags.includes('无法行动')
          && tags.includes('沉默')
          && tags.includes('锁闭')
          && tags.includes('缴械')
          && !tags.includes('嘲讽')
          && !tags.includes('眩晕')
        ) {
          controlTypeSet.add('fear');
        }
        // Naga Siren Song of the Siren encodes AoE sleep as 完全控制 + 无敌 + 缠绕.
        if (tags.includes('完全控制') && tags.includes('无敌') && tags.includes('缠绕')) {
          controlTypeSet.add('sleep');
        }
        if (tags.some((t) => ANTI_HEAL_EFFECT_TAGS.has(t))) {
          saveDefenseTypeSet.add('anti_heal');
        }
      } else {
        if (srIgnores) upgradeSrIgnoreQual = mergeConditionalFlag(upgradeSrIgnoreQual, upgradeQual);
        if (srAffected) upgradeSrAffectedCount += 1;
      }
    }
    if (isFriendlyEffect && !isUpgradeGated) {
      for (const [zh, en] of SAVE_DEFENSE_FRIENDLY_TAG_MAP) {
        if (tags.includes(zh)) saveDefenseTypeSet.add(en);
      }
    }
  }
  // Preserve effect scope (matching `piercesBkb`):
  // - `true` only when base enemy-hero effects ignore status resistance and none are affected by it
  //   (e.g. Reaper's Scythe, Meat Hook, Toss, Viper Strike, Maledict).
  // - `'partial'` when an ability mixes status-resistance-ignoring and status-resistance-affected
  //   effects (e.g. Wraithfire Blast DoT vs stun, Snowball markers vs stun, Cursed Crown countdown
  //   vs stun, Winter's Curse AoE taunt vs primary target stun).
  // - upgrade qualifier (`'with_scepter'` / `'with_shard'` / `'with_talent'`) when only an
  //   upgrade-gated enemy effect ignores status resistance and no effect is affected.
  let ignoresStatusResistance = false;
  if (baseSrIgnoreCount > 0) {
    ignoresStatusResistance = (baseSrAffectedCount > 0 || upgradeSrAffectedCount > 0) ? 'partial' : true;
  } else if (upgradeSrIgnoreQual) {
    ignoresStatusResistance = (baseSrAffectedCount > 0 || upgradeSrAffectedCount > 0) ? 'partial' : upgradeSrIgnoreQual;
  }
  const controlTypes = [...controlTypeSet].sort();
  const saveDefenseTypes = [...saveDefenseTypeSet].sort();

  return {
    piercesBkb,
    piercesBkbPartial,
    piercingEffects,
    blockedBkbEffects,
    castableOnBkb,
    breakable,
    partiallyBreakable,
    breakImmune,
    appliesBreak,
    appliesStrongDispel,
    appliesBasicDispel,
    appliesBkbDispel,
    dispelledByBasic,
    dispelledByStrong,
    undispellable,
    dispelTiers,
    dispelledByMixed,
    dispelBasicEffects,
    dispelStrongEffects,
    dispelUndispellableEffects,
    linkensBlocked,
    linkensPrimaryOnly,
    linkensNotBlocked,
    lotusReflected,
    lotusPrimaryOnly,
    lotusNotReflected,
    soulbindShared,
    soulbindPrimaryOnly,
    illusionInherits,
    illusionPartial,
    illusionNoInherit,
    stealableByRubick,
    rootBlocksCast,
    castableWhileStunned,
    hasBreakImmuneText,
    controlTypes,
    saveDefenseTypes,
    ignoresStatusResistance,
  };
}

function extractHighSignalTags(a) {
  const flags = classifyAbilityFlags(a);
  const found = [];
  const seen = new Set();
  const push = (t) => {
    if (!t || seen.has(t)) return;
    if (t === '无视减益免疫' && flags.piercesBkb !== true) return;
    if (t === '无视控制及行动队列' && flags.castableWhileStunned !== true) return;
    if (t === '可以对减益免疫单位施法' && flags.castableOnBkb !== true) return;
    if (t === '弱驱散' && flags.dispelledByMixed) return;
    if (t === '不会被破坏' && flags.breakImmune !== true) return;
    if (flags.hasBreakImmuneText && t === '会被破坏') {
      if (!seen.has('不会被破坏')) {
        seen.add('不会被破坏');
        found.push('不会被破坏');
      }
      return;
    }
    if (HIGH_SIGNAL_ABILITY_TAGS.has(t)) {
      seen.add(t);
      found.push(t);
    }
  };
  for (const t of a.detail_tags ?? []) push(t);
  for (const m of a.mechanisms ?? []) push(m?.tag);
  for (const e of a.effects ?? []) {
    for (const t of e?.tags ?? []) push(t);
  }
  return found;
}

function getInteractionIndex(store) {
  const key = `intx\0${store.dir}\0${statSig(store.dir, 'hero-notes.json')}\0${statSig(store.dir, 'item-notes.json')}`;
  return getDerived(key, () => {
    const allHeroes = readJsonFile(store.dir, 'hero-notes.json') ?? {};
    const allItems = readJsonFile(store.dir, 'item-notes.json') ?? {};

    const buckets = {};
    for (const b of INTERACT_BUCKETS) buckets[b] = { heroes: [], items: [] };
    const heroAbilityMechanicsBySlug = new Map();
    const heroDispellableSelfBuffsBySlug = new Map();

    for (const [slug, h] of Object.entries(allHeroes)) {
      const abMetaOut = {};
      const selfBuffsOut = {};
      for (const a of h?.abilities ?? []) {
        const flags = classifyAbilityFlags(a);
        const mkHeroEntry = (note = null) => ({
          hero: slug,
          hero_zh: h.zh,
          ability: a.key,
          ability_zh: a.zh,
          ...(a.en ? { ability_en: a.en } : {}),
          ...(note ? { note } : {}),
        });

        if (flags.piercesBkb) {
          const pierceNote = typeof flags.piercesBkb === 'string' ? flags.piercesBkb : null;
          buckets.pierces_bkb.heroes.push({
            ...mkHeroEntry(pierceNote),
            ...(pierceNote && flags.piercingEffects.length ? { piercing_effects: flags.piercingEffects } : {}),
            ...(flags.piercesBkbPartial && flags.blockedBkbEffects.length ? { blocked_effects: flags.blockedBkbEffects } : {}),
          });
        }
        if (flags.castableOnBkb) {
          buckets.castable_on_bkb.heroes.push(mkHeroEntry(typeof flags.castableOnBkb === 'string' ? flags.castableOnBkb : null));
        }
        const noteOf = (v) => (typeof v === 'string' ? v : null);
        if (flags.breakable) buckets.breakable.heroes.push(mkHeroEntry(noteOf(flags.breakable)));
        if (flags.partiallyBreakable) buckets.partially_breakable.heroes.push(mkHeroEntry(noteOf(flags.partiallyBreakable)));
        if (flags.breakImmune) buckets.break_immune.heroes.push(mkHeroEntry(noteOf(flags.breakImmune)));
        if (flags.appliesBreak) buckets.applies_break.heroes.push(mkHeroEntry(noteOf(flags.appliesBreak)));
        if (flags.appliesStrongDispel) buckets.applies_strong_dispel.heroes.push(mkHeroEntry(noteOf(flags.appliesStrongDispel)));
        if (flags.appliesBasicDispel) buckets.applies_basic_dispel.heroes.push(mkHeroEntry(noteOf(flags.appliesBasicDispel)));
        if (flags.appliesBkbDispel) buckets.applies_bkb_dispel.heroes.push(mkHeroEntry(noteOf(flags.appliesBkbDispel)));
        if (flags.dispelledByBasic) {
          buckets.dispelled_by_basic.heroes.push({
            ...mkHeroEntry(flags.dispelledByMixed ? 'partial' : null),
            ...(flags.dispelledByMixed && flags.dispelBasicEffects.length ? { effects: flags.dispelBasicEffects } : {}),
          });
        }
        if (flags.dispelledByStrong) {
          buckets.dispelled_by_strong.heroes.push({
            ...mkHeroEntry(flags.dispelledByMixed ? 'partial' : null),
            ...(flags.dispelledByMixed && flags.dispelStrongEffects.length ? { effects: flags.dispelStrongEffects } : {}),
          });
        }
        if (flags.undispellable) {
          buckets.undispellable.heroes.push({
            ...mkHeroEntry(flags.dispelledByMixed ? 'partial' : null),
            ...(flags.dispelledByMixed && flags.dispelUndispellableEffects.length ? { effects: flags.dispelUndispellableEffects } : {}),
          });
        }
        if (flags.linkensBlocked) buckets.blocked_by_linkens.heroes.push(mkHeroEntry(flags.linkensPrimaryOnly ? 'primary_only' : null));
        if (flags.lotusReflected) buckets.reflected_by_lotus.heroes.push(mkHeroEntry(flags.lotusPrimaryOnly ? 'primary_only' : null));
        if (flags.soulbindShared) buckets.shared_by_soulbind.heroes.push(mkHeroEntry(flags.soulbindPrimaryOnly ? 'primary_only' : null));
        if (flags.illusionInherits) buckets.illusion_inherits.heroes.push(mkHeroEntry(flags.illusionPartial ? 'partial' : null));
        if (flags.illusionNoInherit) buckets.illusion_no_inherit.heroes.push(mkHeroEntry());
        if (flags.stealableByRubick) buckets.stealable_by_rubick.heroes.push(mkHeroEntry());
        if (flags.rootBlocksCast) buckets.root_blocks_cast.heroes.push(mkHeroEntry());
        if (flags.castableWhileStunned) {
          buckets.castable_while_stunned.heroes.push(
            mkHeroEntry(typeof flags.castableWhileStunned === 'string' ? flags.castableWhileStunned : null),
          );
        }

        if (a.key) {
          const meta = {};
          const qualVal = (base, flag) => (typeof flag === 'string' ? `${base}:${flag}` : base);
          if (flags.breakImmune) meta.break = qualVal('immune', flags.breakImmune);
          else if (flags.partiallyBreakable) meta.break = qualVal('partial', flags.partiallyBreakable);
          else if (flags.breakable) meta.break = qualVal('disabled', flags.breakable);

          // Prefer unconditional dispel_applied over upgrade-gated tiers so e.g. Troll Warlord
          // Battle Trance reports base `basic` rather than unconditional `strong` (lvl-25 talent).
          if (flags.appliesStrongDispel === true) meta.dispel_applied = 'strong';
          else if (flags.appliesBkbDispel === true) meta.dispel_applied = 'bkb';
          else if (flags.appliesBasicDispel === true) meta.dispel_applied = 'basic';
          else if (flags.appliesStrongDispel) meta.dispel_applied = qualVal('strong', flags.appliesStrongDispel);
          else if (flags.appliesBkbDispel) meta.dispel_applied = qualVal('bkb', flags.appliesBkbDispel);
          else if (flags.appliesBasicDispel) meta.dispel_applied = qualVal('basic', flags.appliesBasicDispel);

          // Preserve per-effect dispel requirements: never collapse mixed-dispel abilities
          // (e.g. Boundless Strike strong stun + Shard weak slow, Primal Roar strong stun + weak slow)
          // to `basic`; emit explicit digit-free `mixed(...)` listing every tier present.
          if (flags.dispelTiers.length === 1) meta.dispelled_by = flags.dispelTiers[0];
          else if (flags.dispelTiers.length > 1) meta.dispelled_by = `mixed(${flags.dispelTiers.join(',')})`;

          if (flags.piercesBkb === true) meta.pierces_bkb = true;
          else if (typeof flags.piercesBkb === 'string') meta.pierces_bkb = flags.piercesBkb;
          if (flags.castableOnBkb) meta.castable_on_bkb = flags.castableOnBkb;
          if (flags.rootBlocksCast) meta.blocked_by_root = true;
          if (flags.castableWhileStunned) meta.castable_while_stunned = flags.castableWhileStunned;

          if (flags.linkensPrimaryOnly) meta.linkens = 'primary_only';
          else if (flags.linkensBlocked) meta.linkens = 'blocked';
          else if (flags.linkensNotBlocked) meta.linkens = 'not_blocked';

          if (flags.lotusPrimaryOnly) meta.lotus = 'primary_only';
          else if (flags.lotusReflected) meta.lotus = 'reflected';
          else if (flags.lotusNotReflected) meta.lotus = 'not_reflected';

          if (flags.illusionPartial) meta.illusion = 'partial';
          else if (flags.illusionInherits) meta.illusion = 'inherits';
          else if (flags.illusionNoInherit) meta.illusion = 'no_inherit';

          if (flags.controlTypes.length) meta.control_types = flags.controlTypes;
          if (flags.saveDefenseTypes.length) meta.save_defense_types = flags.saveDefenseTypes;
          if (flags.ignoresStatusResistance) meta.ignores_status_resistance = flags.ignoresStatusResistance;

          if ((a.notes?.length ?? 0) > 0 || (a.mechanisms?.length ?? 0) > 0) meta.has_notes = true;
          if (Object.keys(meta).length) {
            abMetaOut[a.key] = meta;
            const aliasKey = ABILITY_KEY_ALIASES[a.key];
            if (aliasKey && !abMetaOut[aliasKey]) abMetaOut[aliasKey] = meta;
          }
          let buffBasic = false;
          let buffStrong = false;
          let buffImmunity = false;
          let buffNonImmunity = false;
          for (const eff of a.effects ?? []) {
            const tags = Array.isArray(eff?.tags) ? eff.tags : [];
            // Match positive friendly/self BUFF tags only (explicitly exclude DEBUFF tags like `友方暗红色DEBUFF`
            // on Bane Nightmare) AND require the caster hero as recipient (`自身英雄`, excluding both hidden/trigger
            // dummy modifiers like Dark Willow Jex and ally-only modifiers like Marci Bodyguard `被护卫`).
            const isFriendlyPositiveBuff = tags.some((t) => typeof t === 'string' && !t.includes('DEBUFF') && /(?:友方|自身)[^A-Za-z]*BUFF$/.test(t));
            if (!isFriendlyPositiveBuff) continue;
            if (!tags.includes('自身英雄')) continue;
            if (tags.includes('死亡驱散') || tags.includes('无法驱散')) continue;
            const isBasic = tags.includes('弱驱散');
            const isStrong = tags.includes('强驱散');
            if (!isBasic && !isStrong) continue;
            if (isBasic) buffBasic = true;
            else buffStrong = true;
            if (tags.includes('减益免疫')) buffImmunity = true;
            else buffNonImmunity = true;
          }
          if (buffBasic || buffStrong) {
            const buffEntry = {
              dispelled_by: buffBasic ? 'basic' : 'strong',
              ...(buffImmunity && !buffNonImmunity ? { grants_debuff_immunity: true } : {}),
            };
            selfBuffsOut[a.key] = buffEntry;
            const aliasKey = ABILITY_KEY_ALIASES[a.key];
            if (aliasKey && !selfBuffsOut[aliasKey]) selfBuffsOut[aliasKey] = buffEntry;
          }
        }
      }
      heroAbilityMechanicsBySlug.set(slug, abMetaOut);
      heroDispellableSelfBuffsBySlug.set(slug, selfBuffsOut);
    }

    for (const [itemKey, it] of Object.entries(allItems)) {
      if (it?.tempest_clonable === false) {
        buckets.tempest_clonable_false.items.push({
          item: itemKey,
          item_zh: it.zh,
          item_en: it.en,
        });
      }
      const seenPerBucket = new Map();
      const pushItem = (bucketName, ab, note = null, extra = null) => {
        let seen = seenPerBucket.get(bucketName);
        if (!seen) {
          seen = new Set();
          seenPerBucket.set(bucketName, seen);
        }
        const abLabel = ab?.zh || ab?.key || '';
        const dedupeKey = `${itemKey}\0${abLabel}`;
        if (seen.has(dedupeKey)) return;
        seen.add(dedupeKey);
        buckets[bucketName].items.push({
          item: itemKey,
          item_zh: it.zh,
          item_en: it.en,
          ...(abLabel ? { ability: abLabel } : {}),
          ...(note ? { note } : {}),
          ...(extra ?? {}),
        });
      };

      for (const a of it?.abilities ?? []) {
        const flags = classifyAbilityFlags(a);
        if (flags.piercesBkb) {
          const pierceNote = typeof flags.piercesBkb === 'string' ? flags.piercesBkb : null;
          pushItem(
            'pierces_bkb',
            a,
            pierceNote,
            pierceNote
              ? {
                  ...(flags.piercingEffects.length ? { piercing_effects: flags.piercingEffects } : {}),
                  ...(flags.piercesBkbPartial && flags.blockedBkbEffects.length ? { blocked_effects: flags.blockedBkbEffects } : {}),
                }
              : null,
          );
        }
        const noteOf = (v) => (typeof v === 'string' ? v : null);
        if (flags.castableOnBkb) pushItem('castable_on_bkb', a, noteOf(flags.castableOnBkb));
        if (flags.breakable) pushItem('breakable', a, noteOf(flags.breakable));
        if (flags.partiallyBreakable) pushItem('partially_breakable', a, noteOf(flags.partiallyBreakable));
        if (flags.breakImmune) pushItem('break_immune', a, noteOf(flags.breakImmune));
        if (flags.appliesBreak) pushItem('applies_break', a, noteOf(flags.appliesBreak));
        if (flags.appliesStrongDispel) pushItem('applies_strong_dispel', a, noteOf(flags.appliesStrongDispel));
        if (flags.appliesBasicDispel) pushItem('applies_basic_dispel', a, noteOf(flags.appliesBasicDispel));
        if (flags.appliesBkbDispel) pushItem('applies_bkb_dispel', a, noteOf(flags.appliesBkbDispel));
        if (flags.dispelledByBasic) {
          pushItem(
            'dispelled_by_basic',
            a,
            flags.dispelledByMixed ? 'partial' : null,
            flags.dispelledByMixed && flags.dispelBasicEffects.length ? { effects: flags.dispelBasicEffects } : null,
          );
        }
        if (flags.dispelledByStrong) {
          pushItem(
            'dispelled_by_strong',
            a,
            flags.dispelledByMixed ? 'partial' : null,
            flags.dispelledByMixed && flags.dispelStrongEffects.length ? { effects: flags.dispelStrongEffects } : null,
          );
        }
        if (flags.undispellable) {
          pushItem(
            'undispellable',
            a,
            flags.dispelledByMixed ? 'partial' : null,
            flags.dispelledByMixed && flags.dispelUndispellableEffects.length ? { effects: flags.dispelUndispellableEffects } : null,
          );
        }
        if (flags.linkensBlocked) pushItem('blocked_by_linkens', a, flags.linkensPrimaryOnly ? 'primary_only' : null);
        if (flags.lotusReflected) pushItem('reflected_by_lotus', a, flags.lotusPrimaryOnly ? 'primary_only' : null);
        if (flags.soulbindShared) pushItem('shared_by_soulbind', a, flags.soulbindPrimaryOnly ? 'primary_only' : null);
        if (flags.illusionInherits) pushItem('illusion_inherits', a, flags.illusionPartial ? 'partial' : null);
        if (flags.illusionNoInherit) pushItem('illusion_no_inherit', a);
        if (flags.rootBlocksCast) pushItem('root_blocks_cast', a);
        if (flags.castableWhileStunned) pushItem('castable_while_stunned', a, typeof flags.castableWhileStunned === 'string' ? flags.castableWhileStunned : null);
      }
    }

    return { buckets, heroAbilityMechanicsBySlug, heroDispellableSelfBuffsBySlug };
  });
}

function resolveMechanicName(input, index, indexes = null) {
  const raw = String(input ?? '').trim();
  if (!raw) return null;
  const q = norm(raw);
  const byName = indexes?.byMechName ?? new Map(index.mechanisms.map((m) => [m.name, m]));
  if (byName.has(raw)) return raw;
  const byId = indexes?.byMechId?.get(raw) ?? index.mechanisms.find((m) => String(m.id) === raw);
  if (byId) return byId.name;
  const allAliases = indexes?.allAliases ?? { ...(index.en_aliases ?? {}), ...EN_MECHANIC_ALIASES, ...RU_MECHANIC_ALIASES, ...ES_MECHANIC_ALIASES };
  const aliasTarget = allAliases[q] ?? allAliases[q.replace(/_/g, ' ')];
  if (aliasTarget && byName.has(aliasTarget)) return aliasTarget;
  const exactAlias = index.mechanisms.find((m) => {
    const rev = indexes?.reverseAliases?.get(m.name) ?? (m.aliases ?? []).map(norm);
    return rev.includes(q);
  });
  if (exactAlias) return exactAlias.name;
  const sub = index.mechanisms
    .filter((m) => norm(m.name).includes(q) || q.includes(norm(m.name)))
    .sort((a, b) => a.name.length - b.name.length);
  if (sub.length === 1 || (sub.length > 1 && norm(sub[0].name).startsWith(q))) return sub[0].name;
  return null;
}

function resolveHeroSlug(input, index, indexes = null) {
  const raw = String(input ?? '').trim();
  if (!raw) return null;
  const bySlug = indexes?.byHeroSlug ?? new Map(index.heroes.map((h) => [h.slug, h]));
  const q = norm(raw);
  const k = normKey(raw);
  if (bySlug.has(k)) return k;
  const ruHit = RU_HERO_ALIASES[q] ?? RU_HERO_ALIASES[k];
  if (ruHit && bySlug.has(ruHit)) return ruHit;
  const staticHit = heroByInput(raw);
  if (staticHit) {
    const s = staticHit.internalSlug ?? normKey(staticHit.internalName);
    if (bySlug.has(s)) return s;
    const byId = indexes?.byHeroId?.get(Number(staticHit.id)) ?? index.heroes.find((h) => h.id === staticHit.id);
    if (byId) return byId.slug;
  }
  const hit = index.heroes.find(
    (h) => String(h.id) === raw || norm(h.zh) === q || norm(h.en) === q || norm(h.slug).replace(/_/g, '') === q.replace(/[\s_-]+/g, ''),
  );
  return hit ? hit.slug : null;
}

function resolveItemKey(input, index, indexes = null) {
  const raw = String(input ?? '').trim();
  if (!raw) return null;
  const byKey = indexes?.byItemKey ?? new Map(index.items.map((it) => [it.key, it]));
  const q = norm(raw);
  const k = normKey(raw);
  if (byKey.has(k)) return k;
  const alias = ITEM_SHORT_ALIASES[q] ?? ITEM_SHORT_ALIASES[k];
  if (alias && byKey.has(alias)) return alias;
  const exactMatches = index.items
    .filter((it) => norm(it.zh) === q || norm(it.en) === q || normKey(it.en) === k || norm(it.key) === q)
    .sort((a, b) => a.key.length - b.key.length);
  if (exactMatches.length) return exactMatches[0].key;
  const sub = index.items
    .filter((it) => norm(it.zh).includes(q) || norm(it.en).includes(q) || normKey(it.en).includes(k) || norm(it.key).includes(k))
    .sort((a, b) => a.key.length - b.key.length);
  if (sub.length === 1 || (sub.length > 1 && (norm(sub[0].zh).startsWith(q) || normKey(sub[0].en).startsWith(k)))) {
    return sub[0].key;
  }
  return null;
}

/** Strip hero slug prefix (including underscore-agnostic `sandking_` for `sand_king`) from an ability key. */
function stripHeroPrefix(abilityKey, heroSlug) {
  const ak = normKey(abilityKey);
  const hs = normKey(heroSlug);
  if (ak.startsWith(`${hs}_`)) return ak.slice(hs.length + 1);
  const compactSlug = hs.replace(/_/g, '');
  if (ak.startsWith(`${compactSlug}_`)) return ak.slice(compactSlug.length + 1);
  return ak;
}

/** Match an ability within a hero's ability list without hero-prefix substring collisions (e.g. Doom vs Devour). */
function resolveHeroAbility(abilities, heroSlug, query) {
  const raw = String(query ?? '').trim();
  const aq = norm(raw);
  const ak = normKey(raw);
  const strippedQuery = stripHeroPrefix(raw, heroSlug);
  const aliasKeys = new Set([ak, strippedQuery]);
  if (ABILITY_KEY_ALIASES[ak]) aliasKeys.add(normKey(ABILITY_KEY_ALIASES[ak]));
  if (ABILITY_KEY_ALIASES[strippedQuery]) aliasKeys.add(normKey(ABILITY_KEY_ALIASES[strippedQuery]));
  const list = Array.isArray(abilities) ? abilities : [];
  const enOf = (a) => a.en || ABILITY_EN_FALLBACK[a.key] || '';

  // 1. Exact ID, key, alias key, zh, en, or hero-prefix-stripped suffix
  const exact = list.find(
    (a) => {
      const en = enOf(a);
      const keyNorm = normKey(a.key);
      const keyAlias = ABILITY_KEY_ALIASES[keyNorm] ? normKey(ABILITY_KEY_ALIASES[keyNorm]) : null;
      return (
        String(a.id) === raw
        || aliasKeys.has(keyNorm)
        || (keyAlias && aliasKeys.has(keyAlias))
        || norm(a.zh) === aq
        || (en && (norm(en) === aq || normKey(en) === ak))
        || stripHeroPrefix(a.key, heroSlug) === strippedQuery
      );
    },
  );
  if (exact) return exact;

  // 2. Prefix match on suffix / zh / en
  const pref = list.find(
    (a) => {
      const en = enOf(a);
      return (
        norm(a.zh).startsWith(aq)
        || (en && (norm(en).startsWith(aq) || normKey(en).startsWith(ak)))
        || stripHeroPrefix(a.key, heroSlug).startsWith(strippedQuery)
      );
    },
  );
  if (pref) return pref;

  // 3. Substring match on suffix / zh / en (never on the hero-name prefix!)
  const subs = list
    .filter(
      (a) => {
        const en = enOf(a);
        return (
          norm(a.zh).includes(aq)
          || (en && (norm(en).includes(aq) || normKey(en).includes(ak)))
          || stripHeroPrefix(a.key, heroSlug).includes(strippedQuery)
        );
      },
    )
    .sort((a, b) => stripHeroPrefix(a.key, heroSlug).length - stripHeroPrefix(b.key, heroSlug).length);
  return subs[0] ?? null;
}

function parseInputList(val) {
  if (Array.isArray(val)) return val.map((x) => String(x ?? '').trim()).filter(Boolean);
  if (typeof val === 'string' && val.trim()) {
    return val.split(/[,，;]+/).map((s) => s.trim()).filter(Boolean);
  }
  return [];
}

function expandInteractTopics(topics) {
  if (topics == null || (typeof topics === 'string' && !topics.trim()) || (Array.isArray(topics) && !topics.length)) {
    return { selected: [...INTERACT_BUCKETS], invalid: [] };
  }
  const rawItems = Array.isArray(topics)
    ? topics.map((t) => String(t ?? '').trim()).filter(Boolean)
    : String(topics).split(/[,，;]+/).map((t) => t.trim()).filter(Boolean);
  const selected = [];
  const seen = new Set();
  const invalid = [];
  const addBucket = (b) => {
    if (!seen.has(b)) {
      seen.add(b);
      selected.push(b);
    }
  };
  for (const rawItem of rawItems) {
    const q = norm(rawItem);
    const k = normKey(rawItem);
    if (INTERACT_BUCKET_SET.has(k)) {
      addBucket(k);
    } else if (INTERACT_TOPIC_ALIASES[q]) {
      for (const b of INTERACT_TOPIC_ALIASES[q]) addBucket(b);
    } else if (INTERACT_TOPIC_ALIASES[k]) {
      for (const b of INTERACT_TOPIC_ALIASES[k]) addBucket(b);
    } else {
      // Try splitting whitespace-separated tokens (e.g. "bkb break")
      const parts = q.split(/\s+/).filter(Boolean);
      let anyMatched = false;
      if (parts.length > 1) {
        for (const p of parts) {
          const pk = normKey(p);
          if (INTERACT_BUCKET_SET.has(pk)) {
            addBucket(pk);
            anyMatched = true;
          } else if (INTERACT_TOPIC_ALIASES[p]) {
            for (const b of INTERACT_TOPIC_ALIASES[p]) addBucket(b);
            anyMatched = true;
          } else if (INTERACT_TOPIC_ALIASES[pk]) {
            for (const b of INTERACT_TOPIC_ALIASES[pk]) addBucket(b);
            anyMatched = true;
          }
        }
      }
      if (!anyMatched) invalid.push(rawItem);
    }
  }
  return { selected, invalid };
}

/**
 * Structured cross-hero & cross-item interaction compiler derived from hero-notes.json & item-notes.json.
 * Replaces severely under-populated upstream tables (#188 strong dispel, #182 break, #156 BKB, #146/#147).
 *
 * @param {{ heroes?: string[] | string | null, items?: string[] | string | null, topics?: string[] | string | null, includeItems?: boolean }} [args]
 * @param {object} [opts]
 * @returns {any}
 */
export function wikiInteract({ heroes = null, items = null, topics = null, includeItems = false } = {}, opts = {}) {
  const store = ensureStore(opts);
  if (store.error) return store;

  const rawHeroes = parseInputList(heroes);
  const rawItems = parseInputList(items);

  const resolvedHeroes = [];
  const unresolvedHeroes = [];
  const heroSet = new Set();
  for (const h of rawHeroes) {
    const slug = resolveHeroSlug(h, store.index, store.indexes);
    if (slug) {
      if (!heroSet.has(slug)) {
        heroSet.add(slug);
        resolvedHeroes.push(slug);
      }
    } else {
      unresolvedHeroes.push(h);
    }
  }

  const resolvedItems = [];
  const unresolvedItems = [];
  const itemSet = new Set();
  for (const it of rawItems) {
    const k = resolveItemKey(it, store.index, store.indexes);
    if (k) {
      if (!itemSet.has(k)) {
        itemSet.add(k);
        resolvedItems.push(k);
      }
    } else {
      unresolvedItems.push(it);
    }
  }

  const { selected, invalid } = expandInteractTopics(topics);
  if (!selected.length) {
    return {
      error: 'invalid_topics',
      topics: invalid,
      valid_topics: [...INTERACT_BUCKETS],
      topic_aliases: Object.keys(INTERACT_TOPIC_ALIASES),
    };
  }

  const hasHeroFilter = rawHeroes.length > 0;
  const hasItemFilter = rawItems.length > 0;
  const includeHeroEntries = hasHeroFilter || !hasItemFilter;
  const explicitTempestTopic = topics != null && selected.includes('tempest_clonable_false');

  const compiled = getInteractionIndex(store);
  const interactions = {};

  for (const bucketName of selected) {
    const bucket = compiled.buckets[bucketName];
    if (!bucket) continue;
    const out = [];
    if (includeHeroEntries) {
      for (const e of bucket.heroes) {
        if (!hasHeroFilter || heroSet.has(e.hero)) out.push(e);
      }
    }
    const wantItemsForBucket = hasItemFilter
      || includeItems
      || !hasHeroFilter
      || (bucketName === 'tempest_clonable_false' && explicitTempestTopic);
    if (wantItemsForBucket) {
      for (const e of bucket.items) {
        if (!hasItemFilter || itemSet.has(e.item)) out.push(e);
      }
    }
    if (out.length || (!hasHeroFilter && !hasItemFilter)) {
      interactions[bucketName] = out;
    }
  }

  return {
    kind: 'interact',
    wiki_patch: store.meta.wiki_patch,
    source_origin: store.origin,
    ...(hasHeroFilter ? { heroes: resolvedHeroes } : {}),
    ...(hasItemFilter ? { items: resolvedItems } : {}),
    ...(unresolvedHeroes.length ? { unresolved_heroes: unresolvedHeroes } : {}),
    ...(unresolvedItems.length ? { unresolved_items: unresolvedItems } : {}),
    topics: selected,
    interactions,
    source_note: 'Derived from structured hero/item ability tags in DOTA2 Wiki snapshot.',
  };
}

/**
 * Strictly digit-free normalized hero ability mechanics map for replay/reference tool bridges.
 * Never returns raw prose, damage numbers, or numeric IDs.
 */
export function wikiHeroAbilityMechanics(heroInput, opts = {}) {
  const store = ensureStore(opts);
  if (store.error) return null;
  const slug = resolveHeroSlug(heroInput, store.index, store.indexes);
  if (!slug) return null;
  const compiled = getInteractionIndex(store);
  const abilities = compiled.heroAbilityMechanicsBySlug.get(slug);
  if (!abilities) return null;
  return {
    wiki_patch: store.meta.wiki_patch ?? null,
    hero: slug,
    abilities,
  };
}

/**
 * Strictly digit-free map of a hero's self/ally buff abilities whose Wiki effect tags mark them
 * dispellable (`弱驱散` -> 'basic', `强驱散` -> 'strong', excluding `死亡驱散`/`无法驱散` and
 * enemy-only debuffs). Returns null when the Wiki snapshot is missing or hero is unknown (`Unknown != false`).
 */
export function wikiHeroDispellableSelfBuffs(heroInput, opts = {}) {
  const store = ensureStore(opts);
  if (store.error) return null;
  const slug = resolveHeroSlug(heroInput, store.index, store.indexes);
  if (!slug) return null;
  const compiled = getInteractionIndex(store);
  const abilities = compiled.heroDispellableSelfBuffsBySlug.get(slug);
  if (!abilities) return null;
  return {
    wiki_patch: store.meta.wiki_patch ?? null,
    hero: slug,
    abilities,
  };
}

/**
 * Strictly digit-free normalized item metadata for replay/reference tool bridges.
 * Never returns raw prose, prices, cooldown numbers, or numeric IDs.
 */
export function wikiItemMeta(itemInput, opts = {}) {
  const store = ensureStore(opts);
  if (store.error) return null;
  const key = resolveItemKey(itemInput, store.index, store.indexes);
  if (!key) return null;
  const allItems = readJsonFile(store.dir, 'item-notes.json');
  const it = allItems?.[key];
  if (!it) return null;
  const disassemble = it.disassemble === '可随时拆分'
    ? 'always'
    : it.disassemble === '不可拆分'
      ? 'never'
      : undefined;
  const shareability = it.shareability ? SHAREABILITY_META_MAP[it.shareability] : undefined;
  const hasNotes = (it.notes?.length ?? 0) > 0
    || (it.abilities ?? []).some((a) => (a.notes?.length ?? 0) > 0 || (a.mechanisms?.length ?? 0) > 0);
  return {
    wiki_patch: store.meta.wiki_patch ?? null,
    key,
    ...(typeof it.tempest_clonable === 'boolean' ? { tempest_clonable: it.tempest_clonable } : {}),
    ...(disassemble ? { disassemble } : {}),
    ...(shareability ? { shareability } : {}),
    ...(hasNotes ? { has_notes: true } : {}),
  };
}

const SEARCH_KIND_PRIORITY = Object.freeze({
  mechanic: 0,
  hero: 1,
  item: 2,
  formula: 3,
  table: 4,
});

/**
 * L1 progressive search across mechanisms, heroes (including ability names), active items,
 * 290 embedded tables, and 77 transcribed formulas.
 * @param {{ query?: string, type?: string, limit?: number }} [args]
 * @param {object} [opts]
 * @returns {any}
 */
export function wikiSearch({ query = '', type = 'all', limit = 10 } = {}, opts = {}) {
  const store = ensureStore(opts);
  if (store.error) return store;
  const raw = String(query ?? '').trim();
  if (!raw) return { error: 'query_required' };
  const q = norm(raw);
  const k = normKey(raw);
  const rawTokens = q.split(/[\s/]+/).filter(Boolean);
  const wantsFormula = rawTokens.some((t) => t === 'formula' || t === 'formulas' || t === '公式' || t === 'формула') || q.includes('公式');
  const wantsPierce = rawTokens.some((t) => t === 'pierce' || t === 'pierces' || t === 'piercing' || t === 'through' || t === 'пробивает' || t === 'сквозь');
  const wantsTable = rawTokens.some((t) => t === 'table' || t === 'tables' || t === 'list' || t === '表' || t === 'таблица');
  const contentTokens = rawTokens.filter((t) => !SEARCH_NOISE_WORDS.has(t));
  const effectiveTokens = contentTokens.length ? contentTokens : rawTokens;
  const contentPhrase = effectiveTokens.join(' ');
  const cap = Math.max(1, Math.min(25, Number(limit) || 10));
  const results = [];
  const allow = (t) => type === 'all' || type === t;

  const { allAliases, reverseAliases } = store.indexes;
  const directAliasTarget = allAliases[q] ?? allAliases[q.replace(/_/g, ' ')] ?? null;
  const phraseAliasTarget = directAliasTarget
    ?? allAliases[contentPhrase]
    ?? allAliases[contentPhrase.replace(/_/g, ' ')]
    ?? null;
  const tokenAliasTargets = new Set();
  for (const t of effectiveTokens) {
    const hit = allAliases[t] ?? allAliases[t.replace(/_/g, ' ')];
    if (hit) tokenAliasTargets.add(hit);
  }
  if (wantsPierce && (tokenAliasTargets.has('减益免疫') || q.includes('bkb') || q.includes('减益免疫'))) {
    tokenAliasTargets.add('减益免疫');
  }

  if (allow('mechanic')) {
    const redirectMap = getRedirectMap(store);
    for (const m of store.index.mechanisms) {
      let score = 0;
      const nm = norm(m.name);
      const desc = norm(m.desc);
      const aliases = reverseAliases.get(m.name) ?? (m.aliases ?? []).map(norm);
      if (m.name === raw || m.name === directAliasTarget || aliases.includes(q)) {
        score = 100;
      } else if (phraseAliasTarget && m.name === phraseAliasTarget) {
        score = 96;
      } else if (wantsPierce && m.name === '减益免疫' && tokenAliasTargets.has('减益免疫')) {
        score = 95;
      } else if (nm.startsWith(q) || aliases.some((a) => a.startsWith(q))) {
        score = 80;
      } else if (contentPhrase && contentPhrase !== q && (nm.startsWith(contentPhrase) || aliases.some((a) => a === contentPhrase || a.startsWith(contentPhrase)))) {
        score = 78;
      } else if (tokenAliasTargets.has(m.name)) {
        score = 72;
      } else if (nm.includes(q) || aliases.some((a) => a.includes(q))) {
        score = 65;
      } else if (contentPhrase && contentPhrase !== q && (nm.includes(contentPhrase) || aliases.some((a) => a.includes(contentPhrase)))) {
        score = 62;
      } else if (desc.includes(q) || (contentPhrase.length >= 2 && desc.includes(contentPhrase))) {
        score = 45;
      } else if (effectiveTokens.length > 1) {
        let matched = 0;
        for (const t of effectiveTokens) {
          if (nm.includes(t) || desc.includes(t) || aliases.some((a) => a.includes(t))) matched += 1;
        }
        const coverage = matched / effectiveTokens.length;
        if (coverage === 1) score = 58;
        else if (coverage >= 0.5) score = Math.round(32 + 22 * coverage);
      }

      if (score > 0 && wantsFormula && m.formulas) score += 12;

      if (score > 0) {
        const redir = redirectMap.get(m.name);
        const tablesCount = redir && !(m.tables ?? 0) && redir.tables_count ? redir.tables_count : (m.tables ?? 0);
        const outDesc = m.desc || redir?.desc || null;
        results.push({
          kind: 'mechanic',
          name: m.name,
          section: m.section,
          ...(redir ? { redirects_to: redir.target } : {}),
          ...(outDesc ? { desc: outDesc } : {}),
          ...(m.aliases?.length ? { aliases: m.aliases.slice(0, 4) } : {}),
          links_count: m.links?.length ?? 0,
          tables_count: tablesCount,
          ...(m.formulas ? { formulas_count: m.formulas } : {}),
          score,
        });
      }
    }
  }

  if (allow('hero')) {
    const resolvedHero = resolveHeroSlug(raw, store.index, store.indexes);
    for (const h of store.index.heroes) {
      let score = 0;
      let matchedAbility = null;
      if (h.slug === resolvedHero) score = 95;
      else if (norm(h.zh).includes(q) || norm(h.en).includes(q) || norm(h.slug).includes(k)) score = 60;
      else {
        const ab = (h.abilities ?? []).find(
          (a) => norm(a.zh).includes(q) || (a.en && (norm(a.en).includes(q) || normKey(a.en).includes(k))) || stripHeroPrefix(a.key, h.slug).includes(k),
        );
        if (ab) {
          score = norm(ab.zh) === q || (ab.en && norm(ab.en) === q) || stripHeroPrefix(ab.key, h.slug) === k ? 90 : 58;
          matchedAbility = ab.zh || ab.en || ab.key;
        }
      }
      if (score > 0) {
        results.push({
          kind: 'hero',
          hero: h.slug,
          zh: h.zh,
          en: h.en,
          attr: h.attr,
          ...(matchedAbility ? { matched_ability: matchedAbility } : {}),
          abilities_count: h.abilities?.length ?? 0,
          score,
        });
      }
    }
  }

  if (allow('item')) {
    const resolvedItem = resolveItemKey(raw, store.index, store.indexes);
    for (const it of store.index.items) {
      let score = 0;
      if (it.key === resolvedItem) score = 95;
      else if (norm(it.zh).includes(q) || norm(it.en).includes(q) || normKey(it.en).includes(k) || norm(it.key).includes(k)) score = 62;
      if (score > 0) {
        results.push({
          kind: 'item',
          item: it.key,
          zh: it.zh,
          en: it.en,
          ...(it.cost != null ? { cost: it.cost } : {}),
          ...(it.cate?.length ? { cate: it.cate } : {}),
          notes_count: it.notes ?? 0,
          score,
        });
      }
    }
  }

  if (allow('table')) {
    const tableList = getTableSearchList(store);
    const idNeedle = q.replace(/^#/, '');
    const aliasMechNorm = phraseAliasTarget ? norm(phraseAliasTarget) : null;
    for (const t of tableList) {
      let score = 0;
      if (t.id === idNeedle) score = 100;
      else if (t.normName === q || (contentPhrase && t.normName === contentPhrase)) score = 100;
      else if (wantsPierce && (t.normName.includes('无视减益免疫') || t.normName.includes('减益免疫'))) score = 84;
      else if (t.normName.startsWith(q)) score = 82;
      else if (t.normName.includes(q) || (contentPhrase.length >= 2 && t.normName.includes(contentPhrase))) score = 70;
      else if (aliasMechNorm && (t.normName === aliasMechNorm || t.normName.includes(aliasMechNorm))) score = 74;
      else if (phraseAliasTarget && t.mechanisms.includes(phraseAliasTarget)) score = 58;
      else if ([...tokenAliasTargets].some((at) => t.normName.includes(norm(at)) || t.mechanisms.includes(at))) score = 52;
      else if (effectiveTokens.length > 1) {
        let matched = 0;
        let nameHit = false;
        for (const tok of effectiveTokens) {
          if (t.normName.includes(tok)) {
            matched += 1;
            nameHit = true;
          } else if (t.normMechs.some((mn) => mn.includes(tok))) {
            matched += 1;
          }
        }
        const coverage = matched / effectiveTokens.length;
        if (coverage === 1) score = 64;
        else if (nameHit && coverage >= 0.5) score = Math.round(30 + 25 * coverage);
      }

      if (score > 0 && wantsTable) score += 15;

      if (score > 0) {
        results.push({
          kind: 'table',
          id: t.id,
          name: t.name,
          rows: t.rows,
          ...(t.upstream_empty ? { upstream_empty: true } : {}),
          ...(t.mechanisms.length ? { mechanisms: t.mechanisms.slice(0, 3) } : {}),
          score,
        });
      }
    }
  }

  if (allow('formula')) {
    const formulaList = getFormulaSearchList(store);
    for (const f of formulaList) {
      let score = 0;
      if (f.normTitle === q || f.normMech === q) score = 92;
      else if (phraseAliasTarget && f.mechanism === phraseAliasTarget) score = wantsFormula ? 98 : 68;
      else if (f.normTitle.includes(q) || (contentPhrase.length >= 2 && f.normTitle.includes(contentPhrase))) score = 82;
      else if (f.normMech.includes(q) || (contentPhrase.length >= 2 && f.normMech.includes(contentPhrase))) score = 76;
      else if ([...tokenAliasTargets].some((at) => f.mechanism === at)) score = wantsFormula ? 88 : 55;
      else if (f.normText.includes(q) || (contentPhrase.length >= 2 && f.normText.includes(contentPhrase))) score = 60;
      else if (effectiveTokens.length > 1) {
        let matched = 0;
        for (const tok of effectiveTokens) {
          if (f.normTitle.includes(tok) || f.normMech.includes(tok) || f.normText.includes(tok)) matched += 1;
        }
        const coverage = matched / effectiveTokens.length;
        if (coverage === 1) score = wantsFormula ? 85 : 56;
        else if (coverage >= 0.5) score = Math.round(28 + 20 * coverage);
      }

      if (score > 0 && wantsFormula) score += 18;

      if (score > 0) {
        results.push({
          kind: 'formula',
          mechanism: f.mechanism,
          title: f.title,
          preview: f.preview,
          score,
        });
      }
    }
  }

  results.sort((a, b) => (b.score - a.score) || ((SEARCH_KIND_PRIORITY[a.kind] ?? 9) - (SEARCH_KIND_PRIORITY[b.kind] ?? 9)));
  return {
    kind: 'search',
    query: raw,
    wiki_patch: store.meta.wiki_patch,
    source_origin: store.origin,
    total_matches: results.length,
    results: results.slice(0, cap).map(({ score: _s, ...rest }) => rest),
  };
}

/**
 * Parse Markdown headings (`##`..`####`) in a mechanism body into deterministic sections,
 * skipping fenced code blocks and cleaning `[label](wiki:...)` links in titles.
 * Each section spans until the next heading with `level <= current.level` (or EOF).
 *
 * @param {string} body
 * @returns {Array<{ level: number, title: string, chars: number, start: number, end: number }>}
 */
export function parseMarkdownSections(body) {
  if (typeof body !== 'string' || !body) return [];
  const sections = [];
  let pos = 0;
  let inCodeFence = false;
  while (pos < body.length) {
    const nl = body.indexOf('\n', pos);
    const lineEnd = nl === -1 ? body.length : nl;
    const rawLine = body.slice(pos, lineEnd);
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    const nextPos = nl === -1 ? body.length : nl + 1;

    if (/^\s*```/.test(line)) {
      inCodeFence = !inCodeFence;
    } else if (!inCodeFence) {
      const m = /^(#{2,4})\s+(.+?)\s*#*$/.exec(line);
      if (m) {
        const level = m[1].length;
        const title = m[2].replace(/\[([^\]]+)\]\(wiki:[^)]+\)/g, '$1').trim();
        if (title) {
          sections.push({ level, title, chars: 0, start: pos, end: body.length });
        }
      }
    }
    pos = nextPos;
  }
  for (let i = 0; i < sections.length; i += 1) {
    let end = body.length;
    for (let j = i + 1; j < sections.length; j += 1) {
      if (sections[j].level <= sections[i].level) {
        end = sections[j].start;
        break;
      }
    }
    sections[i].end = end;
    sections[i].chars = body.slice(sections[i].start, end).trimEnd().length;
  }
  return sections;
}

/**
 * Match a requested section heading (exact -> prefix -> substring, case-insensitive).
 * @param {Array<{ level: number, title: string, chars: number, start: number, end: number }>} sections
 * @param {string} query
 */
export function matchMarkdownSection(sections, query) {
  const q = norm(query);
  if (!q || !Array.isArray(sections) || !sections.length) return null;
  return sections.find((s) => norm(s.title) === q)
    ?? sections.find((s) => norm(s.title).startsWith(q))
    ?? sections.find((s) => norm(s.title).includes(q))
    ?? null;
}

/**
 * L2 progressive read of one mechanism article, auto-following single-link redirect stubs
 * (e.g. `强驱散 -> 驱散`, `克敌机先 -> 命中`) to avoid wasted round-trips.
 * @param {{ name?: string, includeTables?: boolean, maxChars?: number, offset?: number, section?: string }} [args]
 * @param {object} [opts]
 * @returns {any}
 */
export function wikiMechanic({ name = '', includeTables = false, maxChars = 22000, offset = 0, section = '' } = {}, opts = {}) {
  const store = ensureStore(opts);
  if (store.error) return store;
  const resolved = resolveMechanicName(name, store.index, store.indexes);
  if (!resolved) {
    const suggestions = wikiSearch({ query: name, type: 'mechanic', limit: 5 }, opts);
    return { error: 'mechanic_not_found', query: name, suggestions: suggestions.results ?? [] };
  }
  const mechanisms = readJsonFile(store.dir, 'mechanisms.json');
  let m = mechanisms?.[resolved];
  if (!m) return { error: 'mechanic_not_found', query: name };

  // Auto-follow single-link redirect stubs (`请查询[X](wiki:mechanic:X)页面。`)
  let redirectedFrom = null;
  if ((m.body ?? '').length <= 80 && (m.links ?? []).length === 1 && /请查询/.test(m.body ?? '')) {
    const target = mechanisms?.[m.links[0]];
    if (target && target.name !== m.name) {
      redirectedFrom = m.name;
      m = target;
    }
  }

  const fullBody = m.body ?? '';
  const sections = parseMarkdownSections(fullBody);
  const toc = sections.length
    ? sections.map(({ level, title, chars }) => ({ level, title, chars }))
    : null;
  const sectionQuery = typeof section === 'string' ? section.trim() : '';
  let selectedSection = null;
  let targetBody = fullBody;
  if (sectionQuery) {
    const matched = matchMarkdownSection(sections, sectionQuery);
    if (!matched) {
      return {
        error: 'section_not_found',
        kind: 'mechanic',
        name: m.name,
        section: sectionQuery,
        toc: toc ?? [],
        hint: 'Pick a section title from toc or omit section to read from the start.',
      };
    }
    selectedSection = matched.title;
    targetBody = fullBody.slice(matched.start, matched.end).trimEnd();
  }

  const start = Number.isFinite(Number(offset)) && Number(offset) > 0 ? Math.floor(Number(offset)) : 0;
  const cap = Number.isFinite(Number(maxChars)) && Number(maxChars) > 0 ? Math.floor(Number(maxChars)) : 0;
  const end = cap > 0 ? start + cap : targetBody.length;
  let body = targetBody.slice(start, end);
  let truncated = false;
  let nextOffset = null;
  if (cap > 0 && end < targetBody.length) {
    truncated = true;
    nextOffset = end;
    body = `${body}\n…[truncated: ${targetBody.length - end} more chars; pass offset=${end} to continue]`;
  }

  let expandedTables = null;
  if (includeTables && m.tables?.length) {
    const allTables = readJsonFile(store.dir, 'tables.json') ?? {};
    expandedTables = m.tables.map((t) => allTables[t.id]).filter(Boolean);
  }

  return {
    kind: 'mechanic',
    id: m.id,
    name: m.name,
    ...(redirectedFrom ? { redirected_from: redirectedFrom } : {}),
    section: m.section,
    url: m.url,
    wiki_patch: store.meta.wiki_patch,
    source_origin: store.origin,
    ...(m.updated ? { updated: m.updated } : {}),
    ...(m.desc ? { desc: m.desc } : {}),
    ...(toc ? { toc } : {}),
    ...(selectedSection ? { selected_section: selectedSection } : {}),
    body,
    ...(truncated || start > 0 ? { offset: start, total_chars: targetBody.length } : {}),
    ...(truncated ? { truncated: true, next_offset: nextOffset } : {}),
    related_links: m.links ?? [],
    tables: m.tables ?? [],
    ...(expandedTables ? { expanded_tables: expandedTables } : {}),
  };
}

/**
 * L2 progressive read of one hero's wiki enrichment (facets + per-ability mechanisms & notes).
 * @param {{ hero?: string | number, ability?: string | null, detail?: string | null }} [args]
 * @param {object} [opts]
 * @returns {any}
 */
export function wikiHero({ hero = '', ability = null, detail = null } = {}, opts = {}) {
  const store = ensureStore(opts);
  if (store.error) return store;
  const slug = resolveHeroSlug(hero, store.index, store.indexes);
  if (!slug) {
    const suggestions = wikiSearch({ query: hero, type: 'hero', limit: 5 }, opts);
    return { error: 'hero_not_found', query: hero, suggestions: suggestions.results ?? [] };
  }
  const allHeroes = readJsonFile(store.dir, 'hero-notes.json');
  const h = allHeroes?.[slug];
  if (!h) return { error: 'hero_not_found', query: hero };

  if (ability) {
    const found = resolveHeroAbility(h.abilities, h.slug, ability);
    if (!found) {
      return {
        error: 'ability_not_found',
        hero: h.slug,
        query: ability,
        available_abilities: (h.abilities ?? []).map((a) => {
          const en = a.en || ABILITY_EN_FALLBACK[a.key] || null;
          return { key: a.key, zh: a.zh, ...(en ? { en } : {}) };
        }),
      };
    }
    const foundEn = found.en || ABILITY_EN_FALLBACK[found.key] || null;
    return {
      kind: 'hero_ability',
      hero: h.slug,
      zh: h.zh,
      en: h.en,
      url: h.url,
      wiki_patch: store.meta.wiki_patch,
      source_origin: store.origin,
      ability: foundEn && !found.en ? { ...found, en: foundEn } : found,
    };
  }

  const mode = detail === 'full' ? 'full' : 'summary';
  const abilities = (h.abilities ?? []).map((a) => {
    const en = a.en || ABILITY_EN_FALLBACK[a.key] || null;
    if (mode === 'full') return en && !a.en ? { ...a, en } : a;
    const keyTags = extractHighSignalTags(a);
    return {
      id: a.id,
      key: a.key,
      zh: a.zh,
      ...(en ? { en } : {}),
      ...(a.innate ? { innate: true } : {}),
      ...(a.granted_by ? { granted_by: a.granted_by } : {}),
      ...(a.scepter ? { scepter: a.scepter } : {}),
      ...(a.shard ? { shard: a.shard } : {}),
      ...(keyTags.length ? { key_tags: keyTags } : {}),
      ...(a.detail_tags?.length ? { detail_tags: a.detail_tags } : {}),
      ...(a.mechanisms?.length ? { mechanisms: a.mechanisms } : {}),
      notes_count: a.notes?.length ?? 0,
      ...(a.notes?.length ? { notes_preview: a.notes.slice(0, 3) } : {}),
    };
  });

  return {
    kind: 'hero',
    id: h.id,
    hero: h.slug,
    zh: h.zh,
    en: h.en,
    attr: h.attr,
    url: h.url,
    wiki_patch: store.meta.wiki_patch,
    source_origin: store.origin,
    ...(h.facets?.length ? { facets: h.facets } : {}),
    abilities,
    ...(mode === 'summary' ? { drill_down_hint: 'Pass `ability` (key, English or Chinese name) to read full skill_notes and effect tags.' } : {}),
  };
}

/**
 * L2 read of one active item's full wiki notes, stats, recipe links, and bound ability rules.
 * @param {{ item?: string }} [args]
 * @param {object} [opts]
 * @returns {any}
 */
export function wikiItem({ item = '' } = {}, opts = {}) {
  const store = ensureStore(opts);
  if (store.error) return store;
  const key = resolveItemKey(item, store.index, store.indexes);
  if (!key) {
    const suggestions = wikiSearch({ query: item, type: 'item', limit: 5 }, opts);
    return { error: 'item_not_found', query: item, suggestions: suggestions.results ?? [] };
  }
  const allItems = readJsonFile(store.dir, 'item-notes.json');
  const it = allItems?.[key];
  if (!it) return { error: 'item_not_found', query: item };

  return {
    kind: 'item',
    wiki_patch: store.meta.wiki_patch,
    source_origin: store.origin,
    ...it,
  };
}

/**
 * L3 drill-down into an embedded {t<id>t} mechanism interaction table.
 * Supports hero/heroes filtering (with type-1 row `entries` pruning), ability filtering
 * (including English display names), and `offset` pagination.
 * @param {{ id?: string | number, hero?: string | null, heroes?: string[] | null, ability?: string | null, offset?: number, limit?: number }} [args]
 * @param {object} [opts]
 * @returns {any}
 */
export function wikiTable({ id = '', hero = null, heroes = null, ability = null, offset = 0, limit = 60 } = {}, opts = {}) {
  const store = ensureStore(opts);
  if (store.error) return store;
  const tid = String(id ?? '').trim().replace(/^#/, '');
  if (!tid) return { error: 'table_id_required' };
  const allTables = readJsonFile(store.dir, 'tables.json');
  const tbl = allTables?.[tid];
  if (!tbl) return { error: 'table_not_found', id: tid };

  const filterSlugs = new Set();
  const addFilter = (h) => {
    const slug = resolveHeroSlug(h, store.index, store.indexes);
    if (slug) {
      filterSlugs.add(slug);
      const st = Object.values(STATIC_HEROES).find((x) => x.internalSlug === slug || normKey(x.internalName) === slug);
      if (st?.internalSlug) filterSlugs.add(st.internalSlug);
    } else if (h) {
      filterSlugs.add(normKey(h));
    }
  };
  if (hero) addFilter(hero);
  if (Array.isArray(heroes)) for (const h of heroes) addFilter(h);

  const abFilter = ability ? norm(ability) : null;
  const abKeyFilter = ability ? normKey(ability) : null;
  const { abilityEnByKey } = store.indexes;
  const matchesEntry = (e) => {
    const heroOk = !filterSlugs.size || (e.hero && filterSlugs.has(normKey(e.hero)));
    const abEn = e.ability ? abilityEnByKey.get(normKey(e.ability)) : null;
    const abOk = !abFilter
      || (e.ability && normKey(e.ability).includes(abKeyFilter))
      || (e.ability_zh && norm(e.ability_zh).includes(abFilter))
      || (abEn && (norm(abEn).includes(abFilter) || normKey(abEn).includes(abKeyFilter)));
    return heroOk && abOk;
  };

  let rows = tbl.rows ?? [];
  if (filterSlugs.size || abFilter) {
    rows = rows
      .map((r) => {
        if (Array.isArray(r.entries)) {
          const keptEntries = r.entries.filter(matchesEntry);
          return keptEntries.length ? { ...r, entries: keptEntries } : null;
        }
        return matchesEntry(r) ? r : null;
      })
      .filter(Boolean);
  }

  let totalEntries = 0;
  for (const r of rows) {
    totalEntries += Array.isArray(r.entries) ? r.entries.length : 1;
  }

  const start = Math.max(0, Number(offset) || 0);
  const cap = Math.max(1, Math.min(200, Number(limit) || 60));
  const total = rows.length;
  const sliced = rows.slice(start, start + cap);
  const isUpstreamEmpty = Boolean(tbl.upstream_empty || (tbl.rows?.length ?? 0) === 0);
  const isIncomplete = !isUpstreamEmpty && Boolean(INCOMPLETE_UPSTREAM_TABLES[tid]);

  return {
    kind: 'table',
    id: tbl.id,
    name: tbl.name,
    type: tbl.type,
    scope: 'hero_abilities_only',
    ...(tbl.headers ? { headers: tbl.headers } : {}),
    wiki_patch: store.meta.wiki_patch,
    source_origin: store.origin,
    ...(isUpstreamEmpty
      ? { upstream_empty: true, note: 'This upstream wiki table currently has no populated rows (unknown, not none).' }
      : isIncomplete
        ? {
            incomplete_upstream: true,
            note: 'This upstream wiki table is severely under-populated and covers hero abilities only; use mode="interact" for complete hero+item coverage.',
          }
        : {}),
    ...(filterSlugs.size ? { filtered_heroes: [...filterSlugs] } : {}),
    ...(abFilter ? { filtered_ability: ability } : {}),
    total_rows: total,
    total_entries: totalEntries,
    ...(start > 0 ? { offset: start } : {}),
    rows: sliced,
    ...(start + sliced.length < total ? { truncated: true, next_offset: start + sliced.length } : {}),
  };
}

/**
 * List navigation categories, mechanism catalog, heroes, or items.
 * @param {{ scope?: string }} [args]
 * @param {object} [opts]
 * @returns {any}
 */
export function wikiList({ scope = 'categories' } = {}, opts = {}) {
  const store = ensureStore(opts);
  if (store.error) return store;
  if (scope === 'mechanisms') {
    const bySection = {};
    for (const m of store.index.mechanisms) {
      const sec = m.section || '其他机制';
      if (!bySection[sec]) bySection[sec] = [];
      bySection[sec].push({ id: m.id, name: m.name, tables: m.tables, links: m.links?.length ?? 0 });
    }
    return { kind: 'list', scope, wiki_patch: store.meta.wiki_patch, source_origin: store.origin, meta: store.meta, sections: bySection };
  }
  if (scope === 'heroes') {
    return {
      kind: 'list',
      scope,
      wiki_patch: store.meta.wiki_patch,
      source_origin: store.origin,
      total: store.index.heroes.length,
      heroes: store.index.heroes.map((h) => ({ id: h.id, slug: h.slug, zh: h.zh, en: h.en, attr: h.attr })),
    };
  }
  if (scope === 'items') {
    const byCate = {};
    for (const it of store.index.items) {
      const c = (it.cate ?? []).join(' / ') || '未分类';
      if (!byCate[c]) byCate[c] = [];
      byCate[c].push({ key: it.key, zh: it.zh, ...(it.cost != null ? { cost: it.cost } : {}) });
    }
    return { kind: 'list', scope, wiki_patch: store.meta.wiki_patch, source_origin: store.origin, total: store.index.items.length, categories: byCate };
  }
  return {
    kind: 'list',
    scope: 'categories',
    wiki_patch: store.meta.wiki_patch,
    source_origin: store.origin,
    meta: store.meta,
    categories: store.index.categories,
  };
}

export function wikiGlossary(opts = {}) {
  const store = ensureStore(opts);
  if (store.error) return { ...CN_EN_GLOSSARY };
  return { ...(store.index.en_glossary ?? {}), ...CN_EN_GLOSSARY };
}

export function wikiRuGlossary() {
  return CN_RU_GLOSSARY;
}

export function wikiEsGlossary() {
  return CN_ES_GLOSSARY;
}
