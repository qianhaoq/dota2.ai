/**
 * Shared transport-agnostic Mechanics (KB + Wiki) dispatcher (`lib/data/kb/dispatch.js`).
 *
 * Powers `mechanics_lookup` across HTTP (`/api/agent/mechanics`), MCP (`mechanics_lookup`),
 * CLI (vendored offline), and DSH (`dota2ai_mechanics_lookup`), and provides shared conflict
 * propagation and language sanitization for `lib/agent/wikiLookup.js`.
 *
 * Conflict-propagation invariant (ADR-007):
 * - Whenever a Wiki result touches a mechanism with known pre-patch contradictions recorded in
 *   `meta.conflicts_overridden`, `kb_conflicts` and a `wiki_kb_conflict` gap are surfaced
 *   explicitly — never swallowed silently.
 * - Whenever a KB rule result overrides known pre-patch wiki claims, `wiki_conflicts_overridden`
 *   is surfaced explicitly alongside the verified rule.
 */
import {
  kbAbility,
  kbCountersForHero,
  kbHero,
  kbInteract,
  kbItem,
  kbMacroBenchmark,
  kbMeta,
  kbRule,
  kbUnits,
} from './query.js';
import { dispatchWikiQuery, parseStrList } from '../wiki/dispatch.js';

export const VALID_KB_MODES = Object.freeze(['rule', 'hero', 'item', 'interact', 'counters', 'macro', 'units']);
export const WIKI_ONLY_MODES = Object.freeze(['search', 'mechanic', 'table', 'list']);
export const VALID_MECHANICS_SOURCES = Object.freeze(['kb', 'wiki']);

const CJK_RE = /[\u4e00-\u9fff\u3400-\u4dbf]/;
const KB_CATE_EN = Object.freeze({
  商店物品: 'shop_item',
  合成分类: 'upgrade',
  基础分类: 'basic',
  神秘商店: 'secret_shop',
  中立物品: 'neutral_item',
  中立附魔: 'neutral_enchantment',
  兵刃: 'weapons',
  武器: 'weapons',
  防具: 'armor',
  法器: 'magical',
  辅助: 'support',
  消耗品: 'consumables',
  属性: 'attributes',
  装备: 'equipment',
  配件: 'accessories',
  秘法: 'arcane',
  圣物: 'artifacts',
  其他: 'other',
});

function stripCjkFromSourceText(s) {
  return String(s ?? '')
    .replace(/\s*&?\s*wiki\s+[^\s,)]*[\u4e00-\u9fff\u3400-\u4dbf][^\s,)]*/gi, '')
    .replace(/\([^)]*[\u4e00-\u9fff\u3400-\u4dbf][^)]*\)/g, '')
    .replace(/[\u4e00-\u9fff\u3400-\u4dbf]+/g, '')
    .replace(/\s*&\s*(?=&|$)/g, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/[,\s&]+$/g, '')
    .trim();
}

/**
 * Strip/localize raw Chinese fields from compiled KB records when `lang !== 'zh'`
 * so EN/RU/ES outputs never leak CJK characters.
 */
export function sanitizeKbPayloadForLang(value, lang) {
  if (lang === 'zh' || value == null) return value;
  if (typeof value === 'string') return CJK_RE.test(value) ? stripCjkFromSourceText(value) : value;
  if (Array.isArray(value)) {
    return value
      .map((item) => sanitizeKbPayloadForLang(item, lang))
      .filter((item) => item !== undefined && item !== '');
  }
  if (typeof value !== 'object') return value;

  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (k === 'zh' || k === 'hero_zh' || k === 'unit_zh' || k === 'patch_notes_742_zh') continue;
    if (k === 'ru' && lang !== 'ru') continue;
    if (k === 'es' && lang !== 'es') continue;
    if (k === 'cate' && Array.isArray(v)) {
      const mapped = [...new Set(
        v.map((c) => KB_CATE_EN[String(c ?? '').trim()] ?? (CJK_RE.test(String(c ?? '')) ? null : String(c).trim())).filter(Boolean),
      )];
      if (mapped.length) out[k] = mapped;
      continue;
    }
    if ((k === 'edge_cases' || k === 'affected_item_abilities') && Array.isArray(v)) {
      const clean = v.filter((x) => typeof x === 'string' && x.trim() && !CJK_RE.test(x));
      if (clean.length) out[k] = clean;
      continue;
    }
    if (k === 'talents' && Array.isArray(v)) {
      const cleanTalents = v
        .filter((t) => t && typeof t === 'object')
        .map((t) => {
          const { summary, ...restT } = t;
          const cleanRest = sanitizeKbPayloadForLang(restT, lang);
          if (typeof summary === 'string' && summary.trim() && !CJK_RE.test(summary)) {
            return { ...cleanRest, summary };
          }
          return cleanRest;
        });
      if (cleanTalents.length) out[k] = cleanTalents;
      continue;
    }
    if (k === 'source' && typeof v === 'string') {
      const cleaned = CJK_RE.test(v) ? stripCjkFromSourceText(v) : v;
      if (cleaned) out[k] = cleaned;
      continue;
    }
    const sanitized = sanitizeKbPayloadForLang(v, lang);
    if (sanitized !== undefined && !(typeof sanitized === 'string' && sanitized === '' && typeof v === 'string' && CJK_RE.test(v))) {
      out[k] = sanitized;
    }
  }
  return out;
}

/**
 * Find any KB conflict overrides (`meta.conflicts_overridden`) relevant to a Wiki payload.
 * Never swallows conflicts silently: returns every matching override record.
 */
export function conflictsForWikiResult(payload, kbOpts = {}) {
  if (!payload || typeof payload !== 'object' || payload.error) return [];
  const all = kbMeta(kbOpts)?.conflicts_overridden;
  if (!Array.isArray(all) || !all.length) return [];

  const names = new Set();
  const addName = (v) => { if (typeof v === 'string' && v.trim()) names.add(v.trim()); };
  addName(payload.name);
  addName(payload.redirected_from);
  addName(payload.mechanic_summary?.name);
  addName(payload.mechanic_summary?.redirected_from);
  addName(payload.related_mechanic?.name);
  addName(payload.related_mechanic?.redirected_from);
  if (payload.kind === 'search' && Array.isArray(payload.results)) {
    for (const r of payload.results) addName(r?.name);
  }
  if (!names.size) return [];
  return all.filter((c) => c?.mechanism && names.has(c.mechanism));
}

/**
 * Find any pre-patch Wiki conflict overrides (`meta.conflicts_overridden`) superseded by a KB rule result.
 */
export function conflictsForKbResult(raw, kbOpts = {}) {
  if (!raw || typeof raw !== 'object' || raw.error || raw.kind !== 'kb_rule') return [];
  const all = kbMeta(kbOpts)?.conflicts_overridden;
  if (!Array.isArray(all) || !all.length) return [];
  const rules = Array.isArray(raw.rules) ? raw.rules : [];
  const domains = new Set(rules.map((r) => r?.domain).filter(Boolean));
  const ids = new Set(rules.map((r) => r?.id).filter(Boolean));
  if (!domains.size && !ids.size) return [];
  return all.filter((c) => c?.rule_id && (domains.has(c.rule_id) || ids.has(c.rule_id)));
}

/**
 * Decide whether a `mechanics_lookup` call targets `'kb'` or `'wiki'`.
 * Explicit `source` wins; otherwise defaults to `'kb'` unless wiki-only mode/params are passed.
 */
export function resolveMechanicsSource(args = {}) {
  const rawSource = args.source != null ? String(args.source).trim().toLowerCase() : '';
  if (rawSource) {
    return VALID_MECHANICS_SOURCES.includes(rawSource) ? rawSource : { error: 'invalid_source', source: args.source, valid_sources: [...VALID_MECHANICS_SOURCES] };
  }
  const mode = args.mode != null ? String(args.mode).trim().toLowerCase() : '';
  if (WIKI_ONLY_MODES.includes(mode)) return 'wiki';
  if (args.table != null || args.section != null || args.tables === true || args.tables === 'true' || args.tables === '1') {
    return 'wiki';
  }
  return 'kb';
}

/**
 * Transport-agnostic standalone `mechanics_lookup` dispatcher for HTTP `/api/agent/mechanics`,
 * MCP `mechanics_lookup`, CLI, and DSH `dota2ai_mechanics_lookup`.
 */
export function dispatchMechanicsQuery(args = {}, { kbOpts = {}, wikiOpts = {}, env } = {}) {
  const resolvedKbOpts = env && !kbOpts.env ? { ...kbOpts, env } : kbOpts;
  const resolvedWikiOpts = env && !wikiOpts.env ? { ...wikiOpts, env } : wikiOpts;
  const source = resolveMechanicsSource(args);
  if (typeof source === 'object' && source.error) return source;

  const lang = typeof args.lang === 'string' && ['en', 'zh', 'ru', 'es'].includes(args.lang.trim().toLowerCase())
    ? args.lang.trim().toLowerCase()
    : 'en';

  if (source === 'wiki') {
    const out = dispatchWikiQuery({ ...args, lang }, resolvedWikiOpts);
    if (!out || out.error) return out ?? { error: 'wiki_lookup_failed' };
    const conflicts = conflictsForWikiResult(out, resolvedKbOpts);
    if (!conflicts.length) return { ...out, mechanics_source: 'wiki' };
    const gaps = Array.isArray(out.gaps) ? [...out.gaps] : [];
    gaps.push({
      topic: 'wiki_kb_conflict',
      reason: `wiki article has ${conflicts.length} known pre-patch contradiction(s) overridden in patch-verified KB`,
    });
    return {
      ...out,
      mechanics_source: 'wiki',
      kb_conflicts: lang === 'zh' ? conflicts : sanitizeKbPayloadForLang(conflicts, lang),
      kb_override_hint: 'This wiki article has known pre-patch contradictions; query mechanics_lookup({ source: "kb", mode: "rule", query }) for patch-verified constants.',
      gaps,
    };
  }

  // source === 'kb'
  const meta = kbMeta(resolvedKbOpts);
  if (!meta) return { error: 'kb_snapshot_missing' };
  const kbPatch = meta.target_patch ?? null;
  const rawMode = args.mode != null ? String(args.mode).trim().toLowerCase() : '';
  if (rawMode && !VALID_KB_MODES.includes(rawMode)) {
    return { error: 'invalid_kb_mode', mode: rawMode, valid_modes: [...VALID_KB_MODES] };
  }

  const query = typeof args.query === 'string' ? args.query.trim() : typeof args.q === 'string' ? args.q.trim() : '';
  const hero = args.hero != null && String(args.hero).trim() ? String(args.hero).trim() : null;
  const heroes = parseStrList(args.heroes);
  const item = args.item != null && String(args.item).trim() ? String(args.item).trim() : null;
  const items = parseStrList(args.items);
  const topics = parseStrList(args.topics);
  const ability = args.ability != null && String(args.ability).trim() ? String(args.ability).trim() : null;
  const detail = args.detail === 'full' ? 'full' : 'brief';

  let raw;
  if (rawMode === 'rule') {
    raw = kbRule(query || 'all', resolvedKbOpts);
  } else if (rawMode === 'hero') {
    if (ability) {
      const abilityOpts = hero ? { ...resolvedKbOpts, hero } : resolvedKbOpts;
      raw = kbAbility(ability, abilityOpts) ?? { error: 'kb_ability_not_found', ability, target_patch: kbPatch };
    } else {
      if (!hero && !query) return { error: 'hero_required' };
      raw = kbHero(hero ?? query, resolvedKbOpts);
    }
  } else if (rawMode === 'item') {
    if (!item && !query) return { error: 'item_required' };
    raw = kbItem(item ?? query, resolvedKbOpts);
  } else if (rawMode === 'counters') {
    if (!hero && !query) return { error: 'hero_required' };
    raw = kbCountersForHero(hero ?? query, resolvedKbOpts);
  } else if (rawMode === 'macro') {
    raw = kbMacroBenchmark({
      role: args.role ?? args.scope ?? null,
      bracket: args.bracket ?? null,
      topic: query || args.type || 'all',
    }, resolvedKbOpts);
  } else if (rawMode === 'units') {
    raw = kbUnits(query || 'all', resolvedKbOpts);
  } else if (rawMode === 'interact') {
    const targetHeroes = heroes ?? (hero && hero.toLowerCase() !== 'all' ? [hero] : []);
    if (!targetHeroes.length && !items?.length) {
      return { error: 'heroes_or_items_required' };
    }
    raw = kbInteract(
      targetHeroes.map((k) => ({ key: k, side: null })),
      { topics, items, compact: detail !== 'full' },
      resolvedKbOpts,
    );
  } else {
    // Auto-dispatch when `mode` is omitted
    if (ability) {
      const abilityOpts = hero ? { ...resolvedKbOpts, hero } : resolvedKbOpts;
      raw = kbAbility(ability, abilityOpts) ?? { error: 'kb_ability_not_found', ability, target_patch: kbPatch };
    } else if (heroes?.length) {
      raw = kbInteract(
        heroes.map((k) => ({ key: k, side: null })),
        { topics, items, compact: detail !== 'full' },
        resolvedKbOpts,
      );
    } else if (hero && !item && !query) {
      raw = kbHero(hero, resolvedKbOpts);
    } else if (item && !query) {
      raw = kbItem(item, resolvedKbOpts);
    } else if (query) {
      const exactRule = kbRule(query, { ...resolvedKbOpts, exactOnly: true });
      if (!exactRule.error) {
        raw = exactRule;
      } else {
        const h = kbHero(query, resolvedKbOpts);
        if (!h.error) raw = h;
        else {
          const it = kbItem(query, resolvedKbOpts);
          if (!it.error) raw = it;
          else {
            const abilityOpts = hero ? { ...resolvedKbOpts, hero } : resolvedKbOpts;
            const ab = kbAbility(query, abilityOpts);
            if (ab && !ab.error) raw = ab;
            else {
              const r = kbRule(query, resolvedKbOpts);
              raw = !r.error ? r : kbUnits(query, resolvedKbOpts);
            }
          }
        }
      }
    } else {
      raw = kbRule('all', resolvedKbOpts);
    }
  }

  if (!raw || raw.error) return raw ?? { error: 'kb_lookup_failed' };

  const conflicts = conflictsForKbResult(raw, resolvedKbOpts);
  const localized = lang === 'zh' ? raw : sanitizeKbPayloadForLang(raw, lang);
  const localizedConflicts = conflicts.length
    ? (lang === 'zh' ? conflicts : sanitizeKbPayloadForLang(conflicts, lang))
    : null;
  return {
    ...localized,
    mechanics_source: 'kb',
    source: 'dota2.ai/kb@1',
    kb_patch: kbPatch,
    ...(localizedConflicts ? { wiki_conflicts_overridden: localizedConflicts } : {}),
  };
}
