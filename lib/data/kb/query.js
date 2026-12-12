/**
 * Lazy, zero-bundle-inlining query interface over the compiled 2-Layer Structured
 * Dota 2 Knowledge Base (`lib/data/kb/data/*.json`).
 *
 * Uses `readFileSync` + `statSync` cache signatures (never static `createRequire`
 * or ESM JSON imports) so `packages/dsh` esbuild never inlines KB JSON files into
 * the plugin JS bundle.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { heroByInput } from '@dota2ai/review-engine';
import {
  ABILITY_KEY_ALIASES,
  ITEM_SHORT_ALIASES,
  RU_HERO_ALIASES,
  wikiHeroDispellableSelfBuffs,
} from '../wiki/query.js';

/** Default 8 high-signal interaction topics for compact match-context queries (~4-8 KB for 10 heroes). */
export const KB_HIGH_SIGNAL_TOPICS = Object.freeze([
  'pierces_bkb',
  'breakable',
  'applies_break',
  'applies_strong_dispel',
  'applies_basic_dispel',
  'blocked_by_linkens',
  'root_blocks_cast',
  'castable_while_stunned',
]);

/** Engine-invariant wiki articles audited unchanged for the current major release (single source of truth for compile & query). */
export const KB_TIMELESS_MECHANISMS = Object.freeze(new Set([
  '护甲',
  '伤害结算流程',
  '伤害类型',
  '伤害标记',
  '伤害格挡',
  '伤害护盾',
  '伤害无效化',
  '状态抗性',
  '减速抗性',
  '驱散',
  '强驱散',
  '弱驱散',
  '减益免疫',
  '破坏',
  '技能抵挡',
  '技能反弹',
  '技能共享',
  '技能窃取',
  '幻象',
  '克隆体',
  '缠绕',
  '束缚',
  '眩晕',
  '沉默',
  '锁闭',
  '缴械',
  '妖术',
  '恐惧',
  '嘲讽',
  '虚无',
  '无敌',
  '隐藏',
  '隐身',
  '真实视域',
  '躲避',
  '持续施法',
  '仇恨',
  '反补',
  '攻击速度',
  '移动速度',
  '施法动作',
  '攻击动作',
  '攻击特效',
  '攻击分裂',
  '即时攻击',
  '闪避',
  '命中',
  '光环',
  '时点',
  '金钱',
  '经验',
  '肉山',
  '神符',
  '视野',
  '日夜',
  '物品威力',
  '力量',
  '敏捷',
  '智力',
]));

const KB_FILES = Object.freeze([
  'meta.json',
  'rules-and-formulas.json',
  'heroes-mechanics.json',
  'items-and-counters.json',
  'units-neutral-summons.json',
  'macro-economy-benchmarks.json',
]);

const RULE_KEYWORD_MAP = Object.freeze([
  [/attribute|strength|agility|intelligence|universal|全才|力量|敏捷|智力|属性|силы?|ловкост|интеллект|универсал|atributo|fuerza|agilidad|inteligencia/i, 'attributes_scaling'],
  [/armor|physical.*ehp|ehp|护甲|物理抗性|等效血量|брон|armadura/i, 'armor_and_physical_ehp'],
  [/magic\s*resist|魔抗|魔法抗性|маг.*сопротивлен|resistencia\s*m[aá]gic/i, 'magic_resistance_stacking'],
  [/status\s*resist|slow\s*resist|状态抗性|减速抗性|сопротивлен.*эффект|resistencia\s*(de|a)\s*estado|resistencia\s*a\s*ralentizaci[oó]n/i, 'status_and_slow_resistance'],
  [/damage.*order|damage.*resolution|伤害结算|伤害流程|порядок.*урон|orden.*da[nñ]o|resoluci[oó]n.*da[nñ]o/i, 'damage_resolution_order'],
  [/buyback|death.*gold|unreliable|买活|死亡掉钱|不可靠金钱|байбек|выкуп|recompra|oro\s*no\s*fiable/i, 'buyback_and_death_gold'],
  [/assist|streak|bounty|stack|拉野|屯野|助攻|连杀|赏金|ассист|стак|asistencia|recompensa|acumulaci[oó]n/i, 'assist_gold_and_bounties'],
  [/creep|wave|siege|catapult|小兵|兵线|攻城车|крип|oleada|asedio|catapulta/i, 'creep_waves_and_siege'],
  [/rune|lotus|wisdom|神符|莲花|智慧|рун|лотос|мудрост|runa|loto|sabidur[ií]a/i, 'runes_lotus_and_wisdom'],
  [/shard|tormentor|roshan|aegis|魔晶|魔方|痛苦魔方|肉山|不朽盾|торментор|рошан|эгид|fragmento|atormentador|[eé]gida/i, 'shard_tormentor_and_roshan'],
  [/ward|observer|sentry|smoke|blink|glyph|vision|视野|假眼|真眼|诡计之雾|开雾|跳刀|塔防|вард|смок|блинк|глиф|centinela|observador|humo|glifo|visi[oó]n/i, 'vision_smoke_blink_glyph'],
  [/item\s*potency|illusion|manta|物品威力|幻象|分身斧|сила\s*предмет|иллюз|potencia\s*de\s*objetos|ilusi[oó]n/i, 'item_potency_and_illusions'],
]);

const BRACKET_ALIAS = Object.freeze({
  hg: 'hg',
  herald: 'hg',
  guardian: 'hg',
  heraldo: 'hg',
  guardián: 'hg',
  guardian_es: 'hg',
  先锋: 'hg',
  卫士: 'hg',
  ca: 'ca',
  crusader: 'ca',
  archon: 'ca',
  cruzado: 'ca',
  arconte: 'ca',
  中军: 'ca',
  统帅: 'ca',
  la: 'la',
  legend: 'la',
  ancient: 'la',
  leyenda: 'la',
  ancestral: 'la',
  传奇: 'la',
  万古流芳: 'la',
  di: 'di',
  divine: 'di',
  immortal: 'di',
  divino: 'di',
  inmortal: 'di',
  超凡入圣: 'di',
  冠绝一世: 'di',
});

const ROLE_ALIAS = Object.freeze({
  '1': 'pos_1',
  pos1: 'pos_1',
  pos_1: 'pos_1',
  carry: 'pos_1',
  safelane: 'pos_1',
  '1号位': 'pos_1',
  一号位: 'pos_1',
  '2': 'pos_2',
  pos2: 'pos_2',
  pos_2: 'pos_2',
  mid: 'pos_2',
  midlane: 'pos_2',
  '2号位': 'pos_2',
  二号位: 'pos_2',
  中单: 'pos_2',
  '3': 'pos_3',
  pos3: 'pos_3',
  pos_3: 'pos_3',
  offlane: 'pos_3',
  '3号位': 'pos_3',
  三号位: 'pos_3',
  劣单: 'pos_3',
  '4': 'pos_4',
  pos4: 'pos_4',
  pos_4: 'pos_4',
  soft_support: 'pos_4',
  roam: 'pos_4',
  '4号位': 'pos_4',
  四号位: 'pos_4',
  '5': 'pos_5',
  pos5: 'pos_5',
  pos_5: 'pos_5',
  hard_support: 'pos_5',
  support: 'pos_5',
  '5号位': 'pos_5',
  五号位: 'pos_5',
});

const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

const kbCache = new Map();

/** Drop in-memory KB caches (used in tests and reloads). */
export function clearKbCache() {
  kbCache.clear();
}

function bundledKbDir() {
  const relCandidates = [
    './data/',
    '../data/kb/',
    '../../data/kb/',
    '../../../data/kb/',
    '../../../lib/data/kb/data/',
  ];
  for (const rel of relCandidates) {
    try {
      const dir = fileURLToPath(new URL(rel, import.meta.url).href);
      if (existsSync(join(dir, 'meta.json'))) return dir;
    } catch {
      // ignore non-file URLs (e.g. jsdom http://localhost:3000/...)
    }
  }
  if (!String(import.meta.url ?? '').startsWith('file:')) {
    try {
      const cwd = process.cwd();
      for (const sub of ['lib/data/kb/data', 'data/kb']) {
        const dir = join(cwd, sub);
        if (existsSync(join(dir, 'meta.json'))) return dir;
      }
    } catch {
      // ignore restricted cwd
    }
  }
  return null;
}

/** Resolve the directory containing compiled KB JSON files. */
export function resolveKbDataDir({ dataDir = null } = {}) {
  if (dataDir != null) return existsSync(join(dataDir, 'meta.json')) ? dataDir : null;
  return bundledKbDir();
}

function dirSignature(dir) {
  if (!dir) return 'missing';
  const parts = [];
  for (const name of KB_FILES) {
    const p = join(dir, name);
    try {
      const st = statSync(p);
      parts.push(`${name}:${st.size}:${Math.trunc(st.mtimeMs)}`);
    } catch {
      parts.push(`${name}:missing`);
    }
  }
  return parts.join('|');
}

function readJsonSafe(filePath, fallback = null) {
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

const STAT_THROTTLE_MS = 5000;

/** Lazy-load all 6 compiled KB JSON files via `readFileSync` with stat-based caching (throttled for bundled dir). */
export function loadKb(opts = {}) {
  const dir = resolveKbDataDir(opts);
  const cacheKey = dir ?? '__missing__';
  const cached = kbCache.get(cacheKey);
  const nowMs = Date.now();
  if (cached && !opts?.dataDir && nowMs - (cached.checkedAt ?? 0) < STAT_THROTTLE_MS) {
    return cached.data;
  }
  const sig = dirSignature(dir);
  if (cached && cached.sig === sig) {
    cached.checkedAt = nowMs;
    return cached.data;
  }

  const meta = dir ? readJsonSafe(join(dir, 'meta.json'), null) : null;
  const rulesAndFormulas = dir ? readJsonSafe(join(dir, 'rules-and-formulas.json'), { rules: [], domains: [] }) : { rules: [], domains: [] };
  const heroesMechanics = dir ? readJsonSafe(join(dir, 'heroes-mechanics.json'), { heroes: {}, ability_to_hero: {} }) : { heroes: {}, ability_to_hero: {} };
  const itemsAndCounters = dir ? readJsonSafe(join(dir, 'items-and-counters.json'), { items: {}, threat_counter_archetypes: [] }) : { items: {}, threat_counter_archetypes: [] };
  const unitsNeutralSummons = dir ? readJsonSafe(join(dir, 'units-neutral-summons.json'), { neutral_creeps_changed_742: [], key_neutral_abilities: [], hero_summons: [] }) : { neutral_creeps_changed_742: [], key_neutral_abilities: [], hero_summons: [] };
  const macroEconomyBenchmarks = dir ? readJsonSafe(join(dir, 'macro-economy-benchmarks.json'), {}) : {};

  // Build hero name lookup indexes once per load
  const heroByNorm = new Map();
  for (const [slug, h] of Object.entries(heroesMechanics?.heroes ?? {})) {
    heroByNorm.set(slug.toLowerCase(), slug);
    heroByNorm.set(slug.replace(/_/g, ' ').toLowerCase(), slug);
    heroByNorm.set(slug.replace(/_/g, '').toLowerCase(), slug);
    if (h?.en) {
      heroByNorm.set(h.en.toLowerCase(), slug);
      heroByNorm.set(h.en.toLowerCase().replace(/[^a-z0-9]/g, ''), slug);
    }
    if (h?.zh) heroByNorm.set(h.zh.trim().toLowerCase(), slug);
  }
  for (const [alias, slug] of Object.entries(RU_HERO_ALIASES)) {
    if (heroesMechanics?.heroes?.[slug]) heroByNorm.set(alias.toLowerCase(), slug);
  }

  // Build item lookup index once per load
  const itemByNorm = new Map();
  for (const [key, item] of Object.entries(itemsAndCounters?.items ?? {})) {
    itemByNorm.set(key.toLowerCase(), key);
    itemByNorm.set(key.replace(/_/g, ' ').toLowerCase(), key);
    itemByNorm.set(key.replace(/_/g, '').toLowerCase(), key);
    if (item?.en) {
      itemByNorm.set(item.en.toLowerCase(), key);
      itemByNorm.set(item.en.toLowerCase().replace(/[^a-z0-9]/g, ''), key);
    }
    if (item?.zh) itemByNorm.set(item.zh.trim().toLowerCase(), key);
  }
  for (const [alias, key] of Object.entries(ITEM_SHORT_ALIASES)) {
    if (itemsAndCounters?.items?.[key]) {
      const low = alias.toLowerCase();
      if (low) itemByNorm.set(low, key);
      const spaced = low.replace(/_/g, ' ');
      if (spaced) itemByNorm.set(spaced, key);
      const compact = low.replace(/[^a-z0-9\u4e00-\u9fff\u0400-\u04ff]/g, '');
      if (compact) itemByNorm.set(compact, key);
    }
  }

  const conflictMechanisms = new Set(
    (meta?.conflicts_overridden ?? []).map((c) => c?.mechanism).filter(Boolean),
  );

  const data = {
    dir,
    meta,
    rulesAndFormulas,
    heroesMechanics,
    itemsAndCounters,
    unitsNeutralSummons,
    macroEconomyBenchmarks,
    heroByNorm,
    itemByNorm,
    conflictMechanisms,
  };
  kbCache.set(cacheKey, { sig, data, checkedAt: nowMs });
  return data;
}

/** Return KB metadata (`meta.json`). */
export function kbMeta(opts = {}) {
  const kb = loadKb(opts);
  if (!kb.meta) return null;
  return { ...kb.meta, data_dir: kb.dir };
}

/** Parse a Dota 2 patch string (e.g. "7.41f", "7.42a") into { era, minor, major }, or null. */
export function parseDotaMajor(patch) {
  const m = String(patch ?? '').trim().toLowerCase().match(/^(\d+)\.(\d+)/);
  if (!m) return null;
  return { era: Number(m[1]), minor: Number(m[2]), major: `${m[1]}.${m[2]}` };
}

/**
 * Evaluate how compiled KB mechanics (`kbTargetPatch`, e.g. 7.42a) apply to a game's resolved
 * `patchData` (`pd`):
 * - `sameMajor`: game shares the KB's major patch (e.g. 7.42 / 7.42a).
 * - `crossPatchFiltered`: game has an established release snapshot (`pd.how`, `pd.heroAbilities`,
 *   `pd.items`) within 1 major patch of the KB (e.g. 7.41f vs 7.42a), so structural KB mechanics
 *   are usable ONLY after strict per-ability & per-item filtering against `pd` + an explicit gap.
 * - Unknown/unresolved/older-than-7.40/>1-major-apart patches stay `usable: false` (`Unknown != false`).
 */
export function kbPatchCompatibility(pd, kbTargetPatch) {
  if (!kbTargetPatch) {
    return { usable: false, sameMajor: false, crossPatchFiltered: false, patchUnresolved: false, reason: 'kb_not_available' };
  }
  const pdReason = String(pd?.reason ?? '');
  const patchUnresolved = !pd
    || !pd.major
    || !pd.how
    || pdReason === 'patch_of_this_game_unknown'
    || pdReason === 'no_data_kept_for_this_patch'
    || pdReason === 'no_data_kept_for_this_release'
    || pdReason === 'patch_newer_than_the_site_data'
    || pdReason.startsWith('older_than_');
  if (patchUnresolved) {
    return {
      usable: false,
      sameMajor: false,
      crossPatchFiltered: false,
      patchUnresolved: true,
      reason: `game_patch_not_established_kb_compiled_for_${kbTargetPatch}`,
    };
  }
  const gameVer = parseDotaMajor(pd.major);
  const kbVer = parseDotaMajor(kbTargetPatch);
  if (!gameVer || !kbVer) {
    return {
      usable: false,
      sameMajor: false,
      crossPatchFiltered: false,
      patchUnresolved: true,
      reason: `game_patch_not_established_kb_compiled_for_${kbTargetPatch}`,
    };
  }
  const sameMajor = gameVer.era === kbVer.era && gameVer.minor === kbVer.minor;
  if (sameMajor) {
    const exactMatch = Boolean(pd.exact && pd.name === kbTargetPatch);
    return {
      usable: true,
      sameMajor: true,
      crossPatchFiltered: false,
      patchUnresolved: false,
      reason: exactMatch
        ? null
        : (!pd.exact
          ? `game_patch_not_established_kb_compiled_for_${kbTargetPatch}`
          : `kb_compiled_for_${kbTargetPatch}_differs_from_game_patch_${pd.name}`),
    };
  }
  const hasSnapshotFilter = typeof pd.heroAbilities === 'function' && Boolean(pd.items && typeof pd.items === 'object');
  const withinOneMajor = gameVer.era === kbVer.era && Math.abs(gameVer.minor - kbVer.minor) <= 1;
  if (withinOneMajor && hasSnapshotFilter) {
    return {
      usable: true,
      sameMajor: false,
      crossPatchFiltered: true,
      patchUnresolved: false,
      reason: `kb_compiled_for_${kbTargetPatch}_filtered_to_${pd.name}`,
    };
  }
  return {
    usable: false,
    sameMajor: false,
    crossPatchFiltered: false,
    patchUnresolved: false,
    reason: `kb_compiled_for_${kbTargetPatch}_differs_from_game_patch_${pd.name}`,
  };
}

/**
 * Classify a Wiki article's freshness against a patch release date.
 * Returns `'fresh' | 'timeless_verified' | 'stale_unverified'`.
 *
 * Articles known to have pre-patch contradictions (`hasConflict` or listed in
 * `meta.conflicts_overridden`) are always marked `'stale_unverified'` so stale
 * 2024 numbers never enter the verified pool.
 * @param {string | null | undefined} articleUpdated
 * @param {string | null} [patchReleasedAt]
 * @param {{ hasConflict?: boolean, timelessVerified?: boolean, mechanism?: string | null, opts?: Record<string, any> }} [options]
 * @returns {'fresh' | 'timeless_verified' | 'stale_unverified'}
 */
export function kbArticleFreshness(
  articleUpdated,
  patchReleasedAt = null,
  { hasConflict = false, timelessVerified = false, mechanism = null, opts = {} } = {},
) {
  const kb = loadKb(opts);
  const effectiveConflict = hasConflict || (mechanism ? kb.conflictMechanisms.has(mechanism) : false);
  if (effectiveConflict) return 'stale_unverified';

  const cutoff = typeof patchReleasedAt === 'string' && ISO_DAY_RE.test(patchReleasedAt.slice(0, 10))
    ? patchReleasedAt.slice(0, 10)
    : (kb.meta?.major_patch_released_at ?? kb.meta?.patch_released_at ?? null);

  const updated = typeof articleUpdated === 'string' && ISO_DAY_RE.test(articleUpdated.slice(0, 10))
    ? articleUpdated.slice(0, 10)
    : null;

  if (updated && cutoff && updated >= cutoff) return 'fresh';
  if (timelessVerified || (mechanism && KB_TIMELESS_MECHANISMS.has(mechanism))) return 'timeless_verified';
  return 'stale_unverified';
}

function resolveKbHeroSlug(input, kb) {
  if (input == null || input === '') return null;
  const staticHit = heroByInput(input);
  if (staticHit?.internalSlug && kb.heroesMechanics?.heroes?.[staticHit.internalSlug]) {
    return staticHit.internalSlug;
  }
  const raw = String(input).trim().replace(/^npc_dota_hero_/, '');
  const low = raw.toLowerCase();
  if (!low) return null;
  if (kb.heroesMechanics?.heroes?.[low]) return low;
  if (kb.heroByNorm.has(low)) return kb.heroByNorm.get(low);
  const compact = low.replace(/[^a-z0-9\u4e00-\u9fff\u0400-\u04ff]/g, '');
  if (compact && kb.heroByNorm.has(compact)) return kb.heroByNorm.get(compact);
  return null;
}

function resolveKbItemKey(input, kb) {
  if (!input) return null;
  const raw = String(input).trim().replace(/^item_/, '');
  const low = raw.toLowerCase();
  if (!low) return null;
  if (kb.itemsAndCounters?.items?.[low]) return low;
  if (kb.itemByNorm.has(low)) return kb.itemByNorm.get(low);
  const compact = low.replace(/[^a-z0-9\u4e00-\u9fff\u0400-\u04ff]/g, '');
  if (compact && kb.itemByNorm.has(compact)) return kb.itemByNorm.get(compact);
  return null;
}

function collectVerifiedFactsFromRules(rules, targetPatch) {
  const constants = new Set();
  const percentages = new Set();
  const durations = new Set();
  const mapClocks = new Set();
  let freshness = 'timeless_verified';
  for (const r of rules) {
    if (!r || r.freshness === 'stale_unverified') continue;
    if (r.freshness === 'fresh') freshness = 'fresh';
    for (const c of r.constants ?? []) if (Number.isFinite(c)) constants.add(c);
    for (const p of r.percentages ?? []) if (Number.isFinite(p)) percentages.add(p);
    for (const d of r.durations ?? []) if (Number.isFinite(d)) durations.add(d);
    for (const clk of r.map_clocks ?? []) if (typeof clk === 'string' && clk.trim()) mapClocks.add(clk.trim());
  }
  return {
    verified_patch: targetPatch,
    freshness,
    constants: [...constants],
    percentages: [...percentages],
    durations: [...durations],
    map_clocks: [...mapClocks],
  };
}

/** Query patch-verified Layer 1 rules & formulas by domain, id, or EN/ZH/RU/ES keywords. */
export function kbRule(queryOrDomain = '', opts = {}) {
  const kb = loadKb(opts);
  const all = kb.rulesAndFormulas?.rules ?? [];
  const targetPatch = kb.meta?.target_patch ?? kb.rulesAndFormulas?.target_patch ?? null;
  const q = String(queryOrDomain ?? '').trim();

  let matched = [];
  if (!q || q.toLowerCase() === 'all') {
    matched = all;
  } else {
    const low = q.toLowerCase();
    // Exact domain or id match
    matched = all.filter((r) => r.domain.toLowerCase() === low || r.id.toLowerCase() === low);
    if (!opts?.exactOnly) {
      // Keyword map match
      if (!matched.length) {
        const ids = new Set();
        for (const [re, id] of RULE_KEYWORD_MAP) {
          if (re.test(q)) ids.add(id);
        }
        if (ids.size) matched = all.filter((r) => ids.has(r.id));
      }
      // Substring fallback over rule text/formula/id/domain
      if (!matched.length) {
        const tokens = low.split(/[\s,;/]+/).filter((t) => t.length >= 2);
        matched = all.filter((r) => {
          const hay = `${r.id} ${r.domain} ${r.formula} ${r.en} ${r.zh} ${r.ru} ${r.es ?? ''}`.toLowerCase();
          return tokens.length ? tokens.some((t) => hay.includes(t)) : hay.includes(low);
        });
      }
    }
  }

  if (!matched.length) {
    return {
      error: 'kb_rule_not_found',
      query: q,
      target_patch: targetPatch,
      available_domains: kb.rulesAndFormulas?.domains ?? [],
      available_rules: all.map((r) => ({ id: r.id, domain: r.domain })),
    };
  }

  const verifiedFacts = collectVerifiedFactsFromRules(matched, targetPatch);
  return {
    kind: 'kb_rule',
    target_patch: targetPatch,
    patch_released_at: kb.meta?.patch_released_at ?? null,
    freshness: verifiedFacts.freshness,
    count: matched.length,
    rules: matched,
    kb_verified_facts: verifiedFacts,
  };
}

/** Query unified Layer 1 mechanics for one hero (flags, talents, threat archetypes). */
export function kbHero(heroKey, opts = {}) {
  const kb = loadKb(opts);
  const slug = resolveKbHeroSlug(heroKey, kb);
  if (!slug) {
    return { error: 'kb_hero_not_found', query: String(heroKey ?? ''), target_patch: kb.meta?.target_patch ?? null };
  }
  const hero = kb.heroesMechanics.heroes[slug];
  const archetypes = (kb.itemsAndCounters?.threat_counter_archetypes ?? [])
    .filter((a) => Array.isArray(a.heroes) && a.heroes.includes(slug))
    .map((a) => ({
      id: a.id,
      counter_tags: a.counter_tags,
      recommended_items: a.recommended_items,
      anti_patterns: a.anti_patterns,
      en: a.en,
      zh: a.zh,
    }));

  return {
    kind: 'kb_hero',
    target_patch: kb.meta?.target_patch ?? null,
    freshness: 'fresh',
    hero,
    ...(archetypes.length ? { threat_archetypes: archetypes } : {}),
  };
}

/** Cross-hero O(1) ability lookup (handles Rubick/Morphling stolen spells and alias keys like `skeleton_king_bone_guard`). */
/**
 * Look up a single ability by key, alias, or display name.
 * When `opts.hero` is provided, display-name resolution searches that hero's abilities first
 * before falling back to all 127 heroes (preserving explicit stolen-ability keys and cross-hero queries).
 * @param {string} abilityKey
 * @param {{ hero?: string | null, dataDir?: string | null }} [opts]
 */
export function kbAbility(abilityKey, opts = {}) {
  const kb = loadKb(opts);
  const raw = String(abilityKey ?? '').trim();
  if (!raw) return null;
  const low = raw.toLowerCase();
  const idx = kb.heroesMechanics?.ability_to_hero ?? {};

  const hit = idx[low] ?? (ABILITY_KEY_ALIASES[low] ? idx[ABILITY_KEY_ALIASES[low]] : null);
  if (hit) {
    const hero = kb.heroesMechanics?.heroes?.[hit.hero];
    const ability = hero?.abilities?.find((a) => a.key === hit.ability_key);
    if (hero && ability) {
      return {
        kind: 'kb_ability',
        target_patch: kb.meta?.target_patch ?? null,
        freshness: 'fresh',
        hero: hero.slug,
        hero_en: hero.en,
        hero_zh: hero.zh,
        ability,
      };
    }
  }

  // Fallback: match by English or Chinese ability display name (scoped to requested hero first)
  const compact = low.replace(/[^a-z0-9\u4e00-\u9fff\u0400-\u04ff]/g, '');
  const matchInHero = (hero) => {
    for (const ab of hero?.abilities ?? []) {
      const enLow = String(ab.en ?? '').toLowerCase();
      const zhLow = String(ab.zh ?? '').toLowerCase();
      const enCompact = enLow.replace(/[^a-z0-9]/g, '');
      if (enLow === low || zhLow === low || (compact && enCompact && enCompact === compact)) {
        return {
          kind: 'kb_ability',
          target_patch: kb.meta?.target_patch ?? null,
          freshness: 'fresh',
          hero: hero.slug,
          hero_en: hero.en,
          hero_zh: hero.zh,
          ability: ab,
        };
      }
    }
    return null;
  };

  if (opts?.hero) {
    const slug = resolveKbHeroSlug(opts.hero, kb);
    if (slug) {
      const scoped = matchInHero(kb.heroesMechanics?.heroes?.[slug]);
      if (scoped) return scoped;
    }
  }

  for (const hero of Object.values(kb.heroesMechanics?.heroes ?? {})) {
    const matched = matchInHero(hero);
    if (matched) return matched;
  }
  return null;
}

/** Query active 7.42a or historical 7.40–7.41 removed item metadata & capability tags. */
export function kbItem(itemKey, opts = {}) {
  const kb = loadKb(opts);
  const key = resolveKbItemKey(itemKey, kb);
  if (!key) {
    return { error: 'kb_item_not_found', query: String(itemKey ?? ''), target_patch: kb.meta?.target_patch ?? null };
  }
  const item = kb.itemsAndCounters.items[key];
  const constants = [];
  const durations = [];
  if (Number.isFinite(item.cost) && item.cost > 0) constants.push(item.cost);
  if (Number.isFinite(item.recipe_cost) && item.recipe_cost > 0) constants.push(item.recipe_cost);
  if (Number.isFinite(item.mc) && item.mc > 0) constants.push(item.mc);
  if (Number.isFinite(item.cd) && item.cd > 0) durations.push(item.cd);
  return {
    kind: 'kb_item',
    target_patch: kb.meta?.target_patch ?? null,
    freshness: 'fresh',
    item,
    ...(item.removed_in_patch ? { historical: true } : {}),
    ...(constants.length || durations.length ? {
      kb_verified_facts: {
        verified_patch: kb.meta?.target_patch ?? null,
        freshness: 'fresh',
        constants,
        percentages: [],
        durations,
        map_clocks: [],
      },
    } : {}),
  };
}

function normalizeHeroList(heroes, kb) {
  const out = [];
  const seen = new Set();
  for (const entry of Array.isArray(heroes) ? heroes : []) {
    const raw = typeof entry === 'string' ? entry : (entry?.key ?? entry?.hero ?? entry?.slug ?? '');
    const side = typeof entry === 'object' && entry !== null ? (entry.side ?? null) : null;
    const slug = resolveKbHeroSlug(raw, kb);
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    out.push({ slug, side });
  }
  return out;
}

/**
 * Compact 10-hero match interaction matrix (~4-8 KB by default using 8 high-signal topics).
 * Supports `topics` override or `compact: false` for expanded buckets.
 * @param {Array<string | { key?: string, slug?: string, hero?: string, side?: string }>} [heroes]
 * @param {{ topics?: string[] | null, items?: string[] | null, compact?: boolean }} [params]
 * @param {object} [opts]
 */
export function kbInteract(heroes = [], { topics = null, items = null, compact = true } = {}, opts = {}) {
  const kb = loadKb(opts);
  const normalized = normalizeHeroList(heroes, kb);
  const targetPatch = kb.meta?.target_patch ?? null;
  if (!normalized.length) {
    return { error: 'kb_no_heroes', target_patch: targetPatch };
  }

  const allTopics = [
    ...KB_HIGH_SIGNAL_TOPICS,
    'reflected_by_lotus',
    'undispellable',
    'dispelled_by_strong_only',
    'illusion_inherits',
  ];
  const activeTopics = Array.isArray(topics) && topics.length
    ? topics.filter((t) => allTopics.includes(t))
    : (compact ? [...KB_HIGH_SIGNAL_TOPICS] : allTopics);

  const buckets = Object.fromEntries(activeTopics.map((t) => [t, []]));
  const want = (t) => Object.prototype.hasOwnProperty.call(buckets, t);

  for (const { slug, side } of normalized) {
    const h = kb.heroesMechanics?.heroes?.[slug];
    if (!h) continue;
    const base = (ab, note = null) => ({
      hero: slug,
      ...(side ? { side } : {}),
      ability: ab.key,
      en: ab.en,
      zh: ab.zh,
      ...(ab.granted_by ? { granted_by: ab.granted_by } : {}),
      ...(note ? { note } : {}),
    });

    for (const ab of h.abilities ?? []) {
      if (want('pierces_bkb') && ab.pierces_bkb) {
        buckets.pierces_bkb.push(base(ab, typeof ab.pierces_bkb === 'string' ? ab.pierces_bkb : null));
      }
      if (want('breakable') && ab.break_interaction && !String(ab.break_interaction).startsWith('immune')) {
        buckets.breakable.push(base(ab, ab.break_interaction !== 'disabled' ? ab.break_interaction : null));
      }
      if (want('applies_break') && ab.applies_break) {
        buckets.applies_break.push(base(ab, typeof ab.applies_break === 'string' ? ab.applies_break : null));
      }
      if (want('applies_strong_dispel') && typeof ab.dispel_applied === 'string' && ab.dispel_applied.startsWith('strong')) {
        buckets.applies_strong_dispel.push(base(ab, ab.dispel_applied !== 'strong' ? ab.dispel_applied : null));
      }
      if (want('applies_basic_dispel') && typeof ab.dispel_applied === 'string' && ab.dispel_applied.startsWith('basic')) {
        buckets.applies_basic_dispel.push(base(ab, ab.dispel_applied !== 'basic' ? ab.dispel_applied : null));
      }
      if (want('blocked_by_linkens') && (ab.linkens === 'blocked' || ab.linkens === 'primary_only')) {
        buckets.blocked_by_linkens.push(base(ab, ab.linkens === 'primary_only' ? 'primary_only' : null));
      }
      if (want('root_blocks_cast') && ab.blocked_by_root) {
        buckets.root_blocks_cast.push(base(ab));
      }
      if (want('castable_while_stunned') && ab.castable_while_stunned) {
        buckets.castable_while_stunned.push(base(ab, typeof ab.castable_while_stunned === 'string' ? ab.castable_while_stunned : null));
      }
      if (want('reflected_by_lotus') && (ab.lotus === 'reflected' || ab.lotus === 'primary_only')) {
        buckets.reflected_by_lotus.push(base(ab, ab.lotus === 'primary_only' ? 'primary_only' : null));
      }
      if (want('undispellable') && (ab.dispelled_by === 'death_only' || (typeof ab.dispelled_by === 'string' && ab.dispelled_by.includes('death_only')))) {
        buckets.undispellable.push(base(ab, ab.dispelled_by !== 'death_only' ? ab.dispelled_by : null));
      }
      if (want('dispelled_by_strong_only') && (ab.dispelled_by === 'strong' || ab.dispelled_by === 'mixed(strong,death_only)')) {
        buckets.dispelled_by_strong_only.push(base(ab, ab.dispelled_by !== 'strong' ? ab.dispelled_by : null));
      }
      if (want('illusion_inherits') && (ab.illusion_inherits === 'inherits' || ab.illusion_inherits === 'partial')) {
        buckets.illusion_inherits.push(base(ab, ab.illusion_inherits === 'partial' ? 'partial' : null));
      }
    }
  }

  // Drop empty buckets to save tokens
  const interactions = {};
  for (const [k, list] of Object.entries(buckets)) {
    if (list.length) interactions[k] = list;
  }

  // Matched threat archetypes across these heroes
  const slugSet = new Set(normalized.map((x) => x.slug));
  const archetypes = (kb.itemsAndCounters?.threat_counter_archetypes ?? [])
    .filter((a) => Array.isArray(a.heroes) && a.heroes.some((h) => slugSet.has(h)))
    .map((a) => ({
      id: a.id,
      heroes: a.heroes.filter((h) => slugSet.has(h)),
      counter_tags: a.counter_tags,
      ...(a.anti_patterns?.length ? { anti_patterns: a.anti_patterns } : {}),
    }));

  // Optional item capability summary
  let itemSummary = null;
  if (Array.isArray(items) && items.length) {
    itemSummary = [];
    const seenItems = new Set();
    for (const raw of items) {
      const key = resolveKbItemKey(raw, kb);
      if (!key || seenItems.has(key)) continue;
      seenItems.add(key);
      const it = kb.itemsAndCounters.items[key];
      if (it?.capabilities?.length) {
        itemSummary.push({ key: it.key, en: it.en, zh: it.zh, capabilities: it.capabilities });
      }
    }
  }

  return {
    kind: 'kb_interact',
    target_patch: targetPatch,
    freshness: 'fresh',
    compact: Boolean(compact),
    heroes: normalized.map((x) => x.slug),
    topics: activeTopics,
    interactions,
    ...(archetypes.length ? { threat_archetypes: archetypes } : {}),
    ...(itemSummary?.length ? { items: itemSummary } : {}),
  };
}

function shortAbilityRef(slug, abKey) {
  const pref = `${slug}_`;
  const compactKey = abKey.startsWith(pref) ? abKey.slice(pref.length) : abKey;
  return `${slug}:${compactKey}`;
}

/**
 * Ultra-compact (< 1.5 KB) 5v5 fight-mechanics digest for embedding in `draft_and_timing`.
 * Side-by-side (`my_team` vs `enemy`) when sides are provided; purely structural / digit-free
 * flags so it never pollutes replay numbers.
 */
export function kbMatchBrief(heroes = [], opts = {}) {
  const kb = loadKb(opts);
  const normalized = normalizeHeroList(heroes, kb);
  if (!normalized.length) return null;

  const hasSides = normalized.some((x) => x.side === 'me' || x.side === 'ally' || x.side === 'my_team' || x.side === 'enemy');
  const allowedMap = opts?.allowedAbilitiesByHero instanceof Map
    ? opts.allowedAbilitiesByHero
    : (opts?.allowedAbilitiesByHero && typeof opts.allowedAbilitiesByHero === 'object'
      ? new Map(Object.entries(opts.allowedAbilitiesByHero))
      : null);
  const strictAllAbilities = opts?.strictAllAbilities === true;
  const releaseFlagsMap = opts?.releaseAbilityFlagsByHero instanceof Map
    ? opts.releaseAbilityFlagsByHero
    : (opts?.releaseAbilityFlagsByHero && typeof opts.releaseAbilityFlagsByHero === 'object'
      ? new Map(Object.entries(opts.releaseAbilityFlagsByHero))
      : null);
  const grantTagOf = (ab) => (ab?.granted_by === 'shard' ? 'with_shard' : ab?.granted_by === 'scepter' ? 'with_scepter' : null);
  const fmtBriefRef = (ref, tags = [], grant = null) => {
    const all = [...tags, ...(grant ? [grant] : [])];
    return all.length ? `${ref}(${all.join(',')})` : ref;
  };
  const takeBaseFirst = (entries, cap) => {
    const baseEntries = entries.filter((x) => !x.granted).map((x) => x.text);
    const upgradeEntries = entries.filter((x) => x.granted).map((x) => x.text);
    return [...baseEntries, ...upgradeEntries].slice(0, cap);
  };
  const buildSideSummary = (list) => {
    const hardControls = [];
    const savesAndImmunities = [];
    const bkbPiercingThreats = [];
    const breakablePassives = [];
    const basicAndStrongDispels = [];
    const linkensAndLotusTargets = [];
    const dispellableBuffs = [];

    for (const { slug } of list) {
      const h = kb.heroesMechanics?.heroes?.[slug];
      if (!h) continue;
      const allowedSet = allowedMap?.get(slug) ?? null;
      const relFlagsByAb = releaseFlagsMap?.get(slug) ?? null;
      const selfBuffs = wikiHeroDispellableSelfBuffs(slug)?.abilities ?? {};
      for (const ab of h.abilities ?? []) {
        const aliasKeys = Array.isArray(ab.aliases) ? ab.aliases : [];
        if (
          allowedSet
          && (strictAllAbilities || !ab.innate)
          && !allowedSet.has(ab.key)
          && !aliasKeys.some((k) => allowedSet.has(k))
        ) {
          continue;
        }
        const relAb = relFlagsByAb
          ? (relFlagsByAb.get(ab.key) ?? aliasKeys.map((k) => relFlagsByAb.get(k)).find(Boolean) ?? null)
          : null;
        const effectivePierces = relAb?.pierces === false ? false : ab.pierces_bkb === true;
        const effectiveUndispellable = relAb?.dispel === 'no';
        const ref = shortAbilityRef(slug, ab.key);
        const grant = grantTagOf(ab);
        const granted = Boolean(grant);
        if (Array.isArray(ab.control_types) && ab.control_types.length) {
          const tag = ab.control_types.slice(0, 2).join('/');
          const tags = [tag, ...(effectivePierces ? ['bkb'] : [])];
          hardControls.push({ granted, text: fmtBriefRef(ref, tags, grant) });
        }
        if (Array.isArray(ab.save_defense_types) && ab.save_defense_types.length) {
          const priority = ab.save_defense_types.filter((t) => t !== 'anti_heal' && t !== 'status_resistance');
          const picked = (priority.length ? priority : ab.save_defense_types).slice(0, 2);
          savesAndImmunities.push({ granted, text: fmtBriefRef(ref, [picked.join('/')], grant) });
        }
        if (effectivePierces) {
          bkbPiercingThreats.push({ granted, text: fmtBriefRef(ref, [], grant) });
        }
        if (
          (ab.break_interaction === 'disabled' && !ab.innate)
          || (slug === 'shredder' && ab.key === 'shredder_reactive_armor')
        ) {
          breakablePassives.push({ granted, text: fmtBriefRef(ref, [], grant) });
        }
        if (typeof ab.dispel_applied === 'string' && (ab.dispel_applied === 'strong' || ab.dispel_applied === 'basic')) {
          basicAndStrongDispels.push({ granted, text: fmtBriefRef(ref, [ab.dispel_applied], grant) });
        }
        if (ab.linkens === 'blocked' || ab.linkens === 'primary_only' || ab.lotus === 'reflected' || ab.lotus === 'primary_only') {
          const tags = [];
          if (ab.linkens === 'blocked' || ab.linkens === 'primary_only') tags.push('L');
          if (ab.lotus === 'reflected' || ab.lotus === 'primary_only') tags.push('R');
          linkensAndLotusTargets.push({ granted, text: fmtBriefRef(ref, [tags.join('/')], grant) });
        }
        if (!effectiveUndispellable && selfBuffs[ab.key] && !selfBuffs[ab.key].grants_debuff_immunity) {
          dispellableBuffs.push({ granted, text: fmtBriefRef(ref, [], grant) });
        }
      }
    }

    const hc = takeBaseFirst(hardControls, 6);
    const sv = takeBaseFirst(savesAndImmunities, 4);
    const bp = takeBaseFirst(bkbPiercingThreats, 5);
    const br = takeBaseFirst(breakablePassives, 4);
    const dp = takeBaseFirst(basicAndStrongDispels, 4);
    const ll = takeBaseFirst(linkensAndLotusTargets, 4);
    const db = takeBaseFirst(dispellableBuffs, 4);

    return {
      ...(hc.length ? { hard_controls: hc } : {}),
      ...(sv.length ? { saves_and_immunities: sv } : {}),
      ...(bp.length ? { bkb_piercing_threats: bp } : {}),
      ...(br.length ? { breakable_passives: br } : {}),
      ...(dp.length ? { basic_and_strong_dispels: dp } : {}),
      ...(ll.length ? { linkens_and_lotus_targets: ll } : {}),
      ...(db.length ? { dispellable_buffs: db } : {}),
    };
  };

  let brief;
  if (hasSides) {
    const myList = normalized.filter((x) => x.side === 'me' || x.side === 'ally' || x.side === 'my_team');
    const enemyList = normalized.filter((x) => x.side === 'enemy');
    const mySummary = buildSideSummary(myList);
    const enemySummary = buildSideSummary(enemyList);
    const dispellableEnemyBuffs = enemySummary.dispellable_buffs ?? [];
    delete mySummary.dispellable_buffs;
    delete enemySummary.dispellable_buffs;
    brief = {
      patch: kb.meta?.target_patch ?? null,
      my_team: mySummary,
      enemy: enemySummary,
      ...(dispellableEnemyBuffs.length ? { dispellable_enemy_buffs: dispellableEnemyBuffs } : {}),
    };
  } else {
    brief = {
      patch: kb.meta?.target_patch ?? null,
      ...buildSideSummary(normalized),
    };
  }

  // Guarantee strict < 1.5 KB byte cap even on control-heavy 10-hero drafts
  const MAX_BYTES = 1480;
  const trimPass = (obj, keys, cap) => {
    if (!obj || typeof obj !== 'object') return;
    for (const k of keys) {
      if (Array.isArray(obj[k]) && obj[k].length > cap) {
        obj[k] = obj[k].slice(0, cap);
      }
    }
  };
  const sideTargets = hasSides ? [brief.my_team, brief.enemy] : [brief];
  const byteLen = () => Buffer.byteLength(JSON.stringify(brief), 'utf8');
  if (byteLen() > MAX_BYTES) {
    for (const t of sideTargets) trimPass(t, ['linkens_and_lotus_targets', 'basic_and_strong_dispels'], 3);
  }
  if (byteLen() > MAX_BYTES) {
    for (const t of sideTargets) trimPass(t, ['hard_controls', 'bkb_piercing_threats', 'saves_and_immunities', 'breakable_passives'], 3);
  }
  if (byteLen() > MAX_BYTES) {
    for (const t of sideTargets) trimPass(t, ['linkens_and_lotus_targets', 'basic_and_strong_dispels', 'saves_and_immunities', 'breakable_passives'], 2);
  }
  if (byteLen() > MAX_BYTES) {
    for (const t of sideTargets) trimPass(t, ['hard_controls', 'bkb_piercing_threats'], 2);
    if (Array.isArray(brief.dispellable_enemy_buffs)) brief.dispellable_enemy_buffs = brief.dispellable_enemy_buffs.slice(0, 2);
  }
  if (byteLen() > MAX_BYTES) {
    for (const t of sideTargets) {
      delete t.linkens_and_lotus_targets;
      trimPass(t, ['saves_and_immunities', 'basic_and_strong_dispels', 'breakable_passives'], 1);
    }
  }
  return brief;
}

/** Counter archetype + item graph + key ability mechanics for a threat hero. */
export function kbCountersForHero(heroKey, opts = {}) {
  const kb = loadKb(opts);
  const slug = resolveKbHeroSlug(heroKey, kb);
  if (!slug) {
    return { error: 'kb_hero_not_found', query: String(heroKey ?? ''), target_patch: kb.meta?.target_patch ?? null };
  }
  const hero = kb.heroesMechanics.heroes[slug];
  const allArchetypes = kb.itemsAndCounters?.threat_counter_archetypes ?? [];
  const matched = allArchetypes.filter((a) => Array.isArray(a.heroes) && a.heroes.includes(slug));

  // Derive tag-based counter items from KB items table
  const neededTags = new Set();
  const antiPatterns = new Set();
  for (const a of matched) {
    for (const t of a.counter_tags ?? []) neededTags.add(t);
    for (const ap of a.anti_patterns ?? []) antiPatterns.add(ap);
  }

  // Also inspect hero's own abilities for breakable passives / BKB-piercing / root-blocked / strong dispel
  const abilityFlags = {};
  for (const ab of hero.abilities ?? []) {
    const f = {};
    if (ab.pierces_bkb) f.pierces_bkb = ab.pierces_bkb;
    if (ab.linkens) f.linkens = ab.linkens;
    if (ab.lotus) f.lotus = ab.lotus;
    if (ab.blocked_by_root) f.blocked_by_root = true;
    if (ab.castable_while_stunned) f.castable_while_stunned = ab.castable_while_stunned;
    if (ab.break_interaction) f.break_interaction = ab.break_interaction;
    if (ab.dispel_applied) f.dispel_applied = ab.dispel_applied;
    if (ab.dispelled_by) f.dispelled_by = ab.dispelled_by;
    if (Object.keys(f).length) abilityFlags[ab.key] = f;
  }

  const counterItemsByTag = {};
  for (const tag of neededTags) {
    const items = Object.values(kb.itemsAndCounters?.items ?? {})
      .filter((it) => !it.removed_in_patch && Array.isArray(it.capabilities) && it.capabilities.includes(tag) && (it.cost ?? 0) > 0)
      .sort((a, b) => (a.cost ?? 0) - (b.cost ?? 0))
      .slice(0, 6)
      .map((it) => ({ key: it.key, en: it.en, zh: it.zh, cost: it.cost }));
    if (items.length) counterItemsByTag[tag] = items;
  }

  return {
    kind: 'kb_counters',
    target_patch: kb.meta?.target_patch ?? null,
    freshness: 'fresh',
    hero: slug,
    en: hero.en,
    zh: hero.zh,
    threat_archetypes: matched.map((a) => ({
      id: a.id,
      counter_tags: a.counter_tags,
      recommended_items: a.recommended_items,
      ...(a.anti_patterns?.length ? { anti_patterns: a.anti_patterns } : {}),
      en: a.en,
      zh: a.zh,
    })),
    recommended_counter_tags: [...neededTags],
    ...(antiPatterns.size ? { anti_patterns: [...antiPatterns] } : {}),
    counter_items_by_tag: counterItemsByTag,
    ability_flags: abilityFlags,
  };
}

/**
 * Query Layer 2 macro-economy & empirical corpus benchmarks (with explicit `sample_n`).
 * @param {{ role?: string | null, bracket?: string | null, topic?: string | null }} [filter]
 * @param {Record<string, any>} [opts]
 */
export function kbMacroBenchmark({ role = null, bracket = null, topic = null } = {}, opts = {}) {
  const kb = loadKb(opts);
  const macro = kb.macroEconomyBenchmarks ?? {};
  const targetPatch = kb.meta?.target_patch ?? macro.target_patch ?? null;

  const bKey = bracket ? (BRACKET_ALIAS[String(bracket).trim().toLowerCase()] ?? null) : null;
  const rKey = role ? (ROLE_ALIAS[String(role).trim().toLowerCase().replace(/\s+/g, '_')] ?? null) : null;
  const topicLow = topic ? String(topic).trim().toLowerCase() : null;

  const result = {
    kind: 'kb_macro',
    target_patch: targetPatch,
    freshness: 'fresh',
    caveat: macro.caveat ?? null,
  };

  const wantAll = !topicLow || topicLow === 'all';
  if (wantAll || /fight|push|death|ward|calibrat|团战|推塔|视野|眼位/i.test(topicLow)) {
    const cal = macro.calibration ?? {};
    if (wantAll) {
      result.calibration = cal;
    } else {
      const sub = { source: cal.source, games_sample_n: cal.games_sample_n };
      if (/fight|团战/i.test(topicLow)) sub.fight_measures = cal.fight_measures;
      if (/push|推塔/i.test(topicLow)) sub.pushes = cal.pushes;
      if (/death|阵亡/i.test(topicLow)) sub.death_trade_by_allies = cal.death_trade_by_allies;
      if (/ward|视野|眼位/i.test(topicLow)) sub.wards = cal.wards;
      result.calibration = sub;
    }
  }

  if (wantAll || /econ|gold|xp|tower|roshan|tormentor|stack|ward|经济|金钱|塔钱/i.test(topicLow)) {
    result.empirical_gold_sources = macro.empirical_gold_sources ?? null;
  }

  if (bKey || rKey || wantAll || /item|timing|bracket|role|出装|节奏|分段/i.test(topicLow ?? '')) {
    const st = macro.stratz_bracket_timings ?? {};
    const allBrackets = st.by_bracket_and_role ?? {};
    const filtered = {};
    const bKeys = bKey ? [bKey] : Object.keys(allBrackets);
    for (const bk of bKeys) {
      const byRole = allBrackets[bk];
      if (!byRole) continue;
      if (rKey) {
        if (byRole[rKey]) filtered[bk] = { [rKey]: byRole[rKey] };
      } else {
        filtered[bk] = byRole;
      }
    }
    result.stratz_bracket_timings = {
      source: st.source,
      patch: st.patch,
      window: st.window,
      weeks: st.weeks,
      ...(bKey ? { bracket: bKey } : {}),
      ...(rKey ? { role: rKey } : {}),
      by_bracket_and_role: filtered,
    };
  }

  // Extract explicit verified facts from empirical gold sources and calibration rates
  const constants = new Set();
  const percentages = new Set();
  const gs = result.empirical_gold_sources;
  if (gs) {
    for (const v of [gs.passive_gold_per_min, gs.passive_xp_per_min, gs.roshan_team_gold_742, gs.tormentor_base_team_gold_742, gs.deward_observer_base_gold]) {
      if (Number.isFinite(v)) constants.add(v);
    }
    if (Number.isFinite(gs.stacker_bonus_pct)) percentages.add(gs.stacker_bonus_pct);
    for (const v of Object.values(gs.tower_team_gold_742 ?? {})) if (Number.isFinite(v)) constants.add(v);
    for (const v of Object.values(gs.tower_lasthit_gold_742 ?? {})) if (Number.isFinite(v)) constants.add(v);
  }
  for (const m of result.calibration?.fight_measures ?? []) {
    if (Number.isFinite(m.win_rate_pct)) percentages.add(m.win_rate_pct);
    if (Number.isFinite(m.sample_n)) constants.add(m.sample_n);
  }
  if (result.calibration?.pushes) {
    const p = result.calibration.pushes;
    if (Number.isFinite(p.overall_take_rate_pct)) percentages.add(p.overall_take_rate_pct);
    if (Number.isFinite(p.two_or_more_hitters_advantage?.rate)) percentages.add(p.two_or_more_hitters_advantage.rate);
    if (Number.isFinite(p.at_most_one_hitter_advantage?.rate)) percentages.add(p.at_most_one_hitter_advantage.rate);
  }
  for (const d of result.calibration?.death_trade_by_allies ?? []) {
    if (Number.isFinite(d.trade_rate_pct)) percentages.add(d.trade_rate_pct);
  }
  // Only admit STRATZ per-cohort timings/rates into `kb_verified_facts` when the query narrowed
  // to a specific bracket or role, and never dump raw per-item `purchases` counts into `constants`
  // so broad macro lookups cannot turn `kb.constants` into a wildcard match-prose whitelist.
  const stratzByBracket = (bKey || rKey) ? result.stratz_bracket_timings?.by_bracket_and_role : null;
  if (stratzByBracket && typeof stratzByBracket === 'object') {
    for (const byRole of Object.values(stratzByBracket)) {
      if (!byRole || typeof byRole !== 'object') continue;
      for (const roleData of Object.values(byRole)) {
        if (!roleData || typeof roleData !== 'object') continue;
        if (Number.isFinite(roleData.sample_n)) constants.add(roleData.sample_n);
        if (Number.isFinite(roleData.avg_big_item_minute)) constants.add(roleData.avg_big_item_minute);
        for (const item of roleData.top_midgame_items ?? []) {
          if (Number.isFinite(item?.avg_median_minute)) constants.add(item.avg_median_minute);
          if (Number.isFinite(item?.win_rate_pct)) percentages.add(item.win_rate_pct);
        }
      }
    }
  }

  if (constants.size || percentages.size) {
    result.kb_verified_facts = {
      verified_patch: targetPatch,
      freshness: 'fresh',
      constants: [...constants],
      percentages: [...percentages],
      durations: [],
      map_clocks: [],
    };
  }
  return result;
}

/** Query neutral creeps & hero summons mechanics (Layer 1). */
export function kbUnits(query = '', opts = {}) {
  const kb = loadKb(opts);
  const u = kb.unitsNeutralSummons ?? {};
  const q = String(query ?? '').trim().toLowerCase();
  if (!q || q === 'all') {
    return {
      kind: 'kb_units',
      target_patch: kb.meta?.target_patch ?? null,
      freshness: 'fresh',
      key_neutral_abilities: u.key_neutral_abilities ?? [],
      hero_summons: u.hero_summons ?? [],
      neutral_creeps_changed_count: (u.neutral_creeps_changed_742 ?? []).length,
    };
  }
  const matchText = (o) => JSON.stringify(o).toLowerCase().includes(q);
  return {
    kind: 'kb_units',
    target_patch: kb.meta?.target_patch ?? null,
    freshness: 'fresh',
    key_neutral_abilities: (u.key_neutral_abilities ?? []).filter(matchText),
    hero_summons: (u.hero_summons ?? []).filter(matchText),
    neutral_creeps_changed_742: (u.neutral_creeps_changed_742 ?? []).filter(matchText).slice(0, 10),
  };
}
