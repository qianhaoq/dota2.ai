/**
 * Review & chat agent adapter for DOTA2 刀塔百科 (`lib/data/wiki/query.js`).
 *
 * Exposes progressive Dota 2 mechanics, transcribed formulas, embedded interaction tables,
 * compiled hero/item interaction matrices, and hero/item edge-case notes via
 * `reference_lookup({ kind: 'wiki', ... })` — and shared `dispatchWikiQuery` for HTTP
 * `/api/agent/wiki`, MCP `wiki_lookup`, and DSH `dota2ai_wiki_lookup`.
 *
 * Safety invariants:
 * - Always sets `background_only: true` so `isWikiReferenceResult(r)` excludes wiki text and
 *   example numbers from `verifyReview`'s replay fact/number pool (preventing #295 collisions).
 * - Never returns a citable replay `ref`.
 * - Explicitly compares `wiki_patch` against this match's established patch (`gaps` on mismatch,
 *   missing `wiki_patch`, hotfix caveat, or unestablished exact release).
 * - Strips `[label](wiki:mechanic:...)` Markdown link tokens in agent output and attaches a
 *   non-inverted longest-match-first selective `en_glossary` / `ru_glossary` + translation note
 *   when `lang !== 'zh'` so non-Chinese reviews never leak CJK characters into `verify.js`.
 */
import { createRequire } from 'node:module';
import { heroByKey } from '../../packages/review-engine/src/staticHeroes.js';
import { patchData, patchForGame } from './patchData.js';

const require = createRequire(import.meta.url);
const CONST_ITEMS = require('../data/constants/items.json');
const CONST_META = require('../data/constants/meta.json');
import {
  wikiEsGlossary,
  wikiGlossary,
  wikiHero,
  wikiInteract,
  wikiItem,
  wikiList,
  wikiMechanic,
  wikiRuGlossary,
  wikiSearch,
  wikiTable,
} from '../data/wiki/query.js';
import {
  KB_HIGH_SIGNAL_TOPICS,
  kbAbility,
  kbArticleFreshness,
  kbCountersForHero,
  kbHero,
  kbInteract,
  kbItem,
  kbMacroBenchmark,
  kbMeta,
  kbRule,
  kbUnits,
} from '../data/kb/query.js';

const VALID_MODES = Object.freeze(['search', 'mechanic', 'hero', 'item', 'table', 'list', 'interact']);
const VALID_KB_MODES = Object.freeze(['rule', 'hero', 'item', 'interact', 'counters', 'macro', 'units']);
const VALID_SEARCH_TYPES = Object.freeze(['all', 'mechanic', 'hero', 'item', 'table', 'formula']);
const VALID_LIST_SCOPES = Object.freeze(['categories', 'mechanisms', 'heroes', 'items']);

/** Hard character budget for review-agent `mode="interact"` responses (kept well below `maxToolChars`). */
export const INTERACT_MAX_CHARS = 24_000;

/** Low-priority interact buckets shed first when untargeted `mode="interact"` exceeds `INTERACT_MAX_CHARS`. */
const INTERACT_DROP_ORDER = Object.freeze([
  'undispellable',
  'stealable_by_rubick',
  'illusion_no_inherit',
  'illusion_inherits',
  'shared_by_soulbind',
  'tempest_clonable_false',
  'castable_on_bkb',
]);

/** Incomplete upstream wiki tables that have complete hero+item replacements via `mode="interact"`. */
const INCOMPLETE_TABLE_INTERACT_TOPICS = Object.freeze({
  146: ['linkens'],
  147: ['lotus'],
  156: ['bkb'],
  182: ['break'],
  188: ['strong_dispel'],
});

/** True for wiki/KB background-reference tool answers that must not pollute replay fact checks. */
export const isWikiReferenceResult = (r) => r?.background_only === true || r?.tool === 'wiki_lookup';

/**
 * True when a tool result carries freshly verified, patch-matched structured KB numeric facts
 * eligible for the dual-pool verifier's `kbFacts` pool (separate from strict `replayFacts`).
 */
export const isKbVerifiedSource = (r) => Boolean(
  r
  && typeof r === 'object'
  && r.kb_verified_facts
  && typeof r.kb_verified_facts === 'object'
  && r.kb_verified_facts.freshness !== 'stale_unverified'
  && r.kb_verified_facts.patch_matched !== false,
);

/** Strip internal `[label](wiki:kind:target)` Markdown link markup down to readable labels. */
export const stripWikiLinkMarkup = (s) =>
  typeof s === 'string' ? s.replace(/\[([^\]]+)\]\(wiki:[a-z]+:[^)]+\)/g, '$1') : s;

/**
 * Pick only the glossary terms actually present in `payload` using longest-key-first masking
 * so shorter negated substrings (e.g. `会被破坏` inside `不会被破坏` or `不反弹` inside `不会反弹`)
 * NEVER false-match and invert meaning.
 */
export function selectGlossary(payload, glossary) {
  if (!glossary || typeof glossary !== 'object') return null;
  let remaining = typeof payload === 'string' ? payload : JSON.stringify(payload);
  if (!remaining) return null;
  const entries = Object.entries(glossary)
    .filter(([zh]) => typeof zh === 'string' && zh.length > 0)
    .sort((a, b) => b[0].length - a[0].length);
  const picked = {};
  let count = 0;
  for (const [zh, trans] of entries) {
    if (remaining.includes(zh)) {
      picked[zh] = trans;
      count += 1;
      remaining = remaining.split(zh).join('\0');
    }
  }
  return count ? picked : null;
}

/**
 * Decorate a wiki query payload for English, Russian, or Spanish consumers:
 * - Strips raw `[label](wiki:...)` markup from `body`
 * - Attaches selective `en_glossary` (for `en`, `ru`, `es`), `ru_glossary` (for `ru`), and `es_glossary` (for `es`)
 */
export function decorateWikiForLang(payload, lang, opts = {}) {
  if (!payload || typeof payload !== 'object') return payload;
  const normalizedLang = typeof lang === 'string' ? lang.trim().toLowerCase() : '';
  if (normalizedLang !== 'en' && normalizedLang !== 'ru' && normalizedLang !== 'es') return payload;

  const out = { ...payload };
  if (typeof out.body === 'string') out.body = stripWikiLinkMarkup(out.body);

  if (normalizedLang === 'ru') {
    const ruGlossary = selectGlossary(out, wikiRuGlossary());
    const enGlossary = selectGlossary(out, wikiGlossary(opts));
    if (ruGlossary) out.ru_glossary = ruGlossary;
    if (enGlossary) out.en_glossary = enGlossary;
  } else if (normalizedLang === 'es') {
    const esGlossary = selectGlossary(out, wikiEsGlossary());
    const enGlossary = selectGlossary(out, wikiGlossary(opts));
    if (esGlossary) out.es_glossary = esGlossary;
    if (enGlossary) out.en_glossary = enGlossary;
  } else {
    const enGlossary = selectGlossary(out, wikiGlossary(opts));
    if (enGlossary) out.en_glossary = enGlossary;
  }
  return out;
}

function parseBoolFlag(v) {
  return v === true || v === 'true' || v === '1' || v === 1;
}

function parseStrList(v) {
  if (Array.isArray(v)) {
    const out = v.map((x) => String(x ?? '').trim()).filter(Boolean);
    return out.length ? out : null;
  }
  if (typeof v === 'string' && v.trim()) {
    const out = v.split(/[,，;]+/).map((s) => s.trim()).filter(Boolean);
    return out.length ? out : null;
  }
  return null;
}

function countTableEntries(tbl) {
  if (!tbl || typeof tbl !== 'object') return 0;
  if (Number.isFinite(Number(tbl.total_entries))) return Number(tbl.total_entries);
  if (!Array.isArray(tbl.rows)) return 0;
  let n = 0;
  for (const r of tbl.rows) {
    n += Array.isArray(r?.entries) ? r.entries.length : 1;
  }
  return n;
}

function filterHeroByMechanic(heroSlug, query, opts) {
  const heroFull = wikiHero({ hero: heroSlug, detail: 'full' }, opts);
  if (!heroFull || heroFull.error) return null;

  const interact = wikiInteract({ heroes: [heroFull.hero], topics: query }, opts);
  const hasInteract = Boolean(interact && !interact.error);
  const mech = wikiMechanic({ name: query, maxChars: 1200 }, opts);
  const hasMech = Boolean(mech && !mech.error);

  const needles = new Set([query.trim().toLowerCase()]);
  if (hasMech && mech.name) needles.add(mech.name.toLowerCase());
  if (hasMech && mech.redirected_from) needles.add(mech.redirected_from.toLowerCase());

  const interactAbilityKeys = new Set();
  if (hasInteract) {
    for (const entries of Object.values(interact.interactions ?? {})) {
      for (const e of entries) {
        if (e?.ability) interactAbilityKeys.add(e.ability);
      }
    }
  }

  const matchingAbilities = [];
  for (const a of heroFull.abilities ?? []) {
    const textBlob = JSON.stringify({
      detail_tags: a.detail_tags,
      mechanisms: a.mechanisms,
      effects: a.effects,
      notes: a.notes,
    }).toLowerCase();
    const matched = interactAbilityKeys.has(a.key)
      || [...needles].some((n) => n.length >= 2 && textBlob.includes(n));
    if (matched) {
      matchingAbilities.push({
        key: a.key,
        zh: a.zh,
        ...(a.en ? { en: a.en } : {}),
        ...(a.detail_tags?.length ? { detail_tags: a.detail_tags } : {}),
        ...(a.mechanisms?.length ? { mechanisms: a.mechanisms } : {}),
        ...(a.notes?.length ? { notes_preview: a.notes.slice(0, 3) } : {}),
      });
    }
  }

  if (!hasInteract && !hasMech && !matchingAbilities.length) return null;

  return {
    kind: 'hero_mechanic_filter',
    hero: heroFull.hero,
    zh: heroFull.zh,
    en: heroFull.en,
    url: heroFull.url,
    wiki_patch: heroFull.wiki_patch,
    source_origin: heroFull.source_origin,
    query,
    ...(hasMech
      ? {
          mechanic_summary: {
            name: mech.name,
            ...(mech.redirected_from ? { redirected_from: mech.redirected_from } : {}),
            section: mech.section,
            ...(mech.desc ? { desc: mech.desc } : {}),
            body_preview: (mech.body ?? '').slice(0, 600),
          },
        }
      : {}),
    matching_abilities: matchingAbilities,
    ...(hasInteract ? { interact: interact.interactions } : {}),
  };
}

/**
 * Shared transport-agnostic wiki dispatcher for `/api/agent/wiki`, MCP `wiki_lookup`,
 * and DSH `dota2ai_wiki_lookup`.
 */
export function dispatchWikiQuery(args = {}, opts = {}) {
  const rawMode = args.mode != null ? String(args.mode).trim() : '';
  const mode = rawMode.toLowerCase();
  if (mode && !VALID_MODES.includes(mode)) {
    return { error: 'invalid_mode', mode: rawMode, valid_modes: [...VALID_MODES] };
  }

  const query = typeof args.query === 'string' ? args.query.trim() : typeof args.q === 'string' ? args.q.trim() : '';
  const hero = args.hero != null && String(args.hero).trim() ? String(args.hero).trim() : null;
  const heroes = parseStrList(args.heroes);
  const ability = args.ability != null && String(args.ability).trim() ? String(args.ability).trim() : null;
  const item = args.item != null && String(args.item).trim() ? String(args.item).trim() : null;
  const items = parseStrList(args.items);
  const topics = args.topics != null && (Array.isArray(args.topics) ? args.topics.length : String(args.topics).trim())
    ? args.topics
    : null;
  const table = args.table != null && String(args.table).trim()
    ? String(args.table).trim()
    : args.id != null && String(args.id).trim() && mode === 'table' ? String(args.id).trim() : null;
  const limit = args.limit != null ? Number(args.limit) : undefined;
  const offset = args.offset != null ? Number(args.offset) : undefined;
  const type = typeof args.type === 'string' && VALID_SEARCH_TYPES.includes(args.type) ? args.type : 'all';
  const includeTables = parseBoolFlag(args.tables);
  const includeItems = parseBoolFlag(args.includeItems ?? args.include_items);
  const section = typeof args.section === 'string' && args.section.trim() ? args.section.trim() : '';
  const lang = typeof args.lang === 'string' ? args.lang.trim().toLowerCase() : null;

  const finalize = (res) => {
    if (!res || res.error) return res;
    if (lang === 'en' || lang === 'ru' || lang === 'es') return decorateWikiForLang(res, lang, opts);
    return res;
  };

  if (mode === 'list') {
    const scope = typeof args.scope === 'string' && VALID_LIST_SCOPES.includes(args.scope) ? args.scope : 'categories';
    return finalize(wikiList({ scope }, opts));
  }

  if (mode === 'interact') {
    const targetHeroes = heroes ?? (hero && hero.toLowerCase() !== 'all' ? [hero] : null);
    const targetItems = items ?? (item ? [item] : null);
    const targetTopics = topics ?? (query && query.toLowerCase() !== 'match_interactions' ? query : null);
    return finalize(wikiInteract({ heroes: targetHeroes, items: targetItems, topics: targetTopics, includeItems }, opts));
  }

  if (mode === 'table' || (!mode && table)) {
    return finalize(wikiTable({
      id: table,
      hero: hero && hero.toLowerCase() !== 'all' ? hero : null,
      heroes,
      ability: ability ?? (query || null),
      offset,
      limit,
    }, opts));
  }

  if (mode === 'hero') {
    if (!hero) return { error: 'hero_required' };
    return finalize(wikiHero({ hero, ability, detail: args.detail === 'full' ? 'full' : null }, opts));
  }

  if (mode === 'item') {
    if (!item) return { error: 'item_required' };
    return finalize(wikiItem({ item }, opts));
  }

  if (mode === 'mechanic' || (!mode && section && !hero && !item && !table)) {
    const targetName = query || (typeof args.name === 'string' ? args.name.trim() : '');
    if (!targetName) return { error: 'query_required' };
    return finalize(wikiMechanic({
      name: targetName,
      includeTables,
      maxChars: args.maxChars,
      offset,
      ...(section ? { section } : {}),
    }, opts));
  }

  if (mode === 'search') {
    return finalize(wikiSearch({ query, type, limit }, opts));
  }

  // Auto-dispatch when `mode` is omitted (used by review agent's `reference_lookup({ kind: 'wiki', ... })`)
  if (hero && ability) {
    return finalize(wikiHero({ hero, ability, detail: args.detail === 'full' ? 'full' : null }, opts));
  }

  if (hero && query && !ability && !item) {
    const abRes = wikiHero({ hero, ability: query }, opts);
    if (!abRes.error) return finalize(abRes);
    if (abRes.error === 'ability_not_found') {
      const filtered = filterHeroByMechanic(abRes.hero, query, opts);
      if (filtered) return finalize(filtered);
    }
    return abRes;
  }

  if (hero && item && !query) {
    const itemRes = wikiItem({ item }, opts);
    if (itemRes.error) return itemRes;
    const heroRes = wikiHero({ hero }, opts);
    if (!heroRes || heroRes.error) return finalize(itemRes);
    const heroContext = {
      hero: heroRes.hero,
      zh: heroRes.zh,
      en: heroRes.en,
      ...(heroRes.hero === 'arc_warden' && typeof itemRes.tempest_clonable === 'boolean'
        ? { tempest_clonable: itemRes.tempest_clonable }
        : {}),
    };
    const hi = wikiInteract({ heroes: [heroRes.hero], items: [itemRes.key] }, opts);
    const hasHi = Boolean(hi && !hi.error && Object.keys(hi.interactions ?? {}).length);
    return finalize({
      ...itemRes,
      hero_context: heroContext,
      ...(hasHi ? { hero_interact: hi.interactions } : {}),
    });
  }

  if (item && query) {
    const itemRes = wikiItem({ item }, opts);
    if (itemRes.error) return itemRes;
    const mech = wikiMechanic({ name: query, maxChars: 1200 }, opts);
    if (mech && !mech.error) {
      return finalize({
        ...itemRes,
        related_mechanic: {
          name: mech.name,
          ...(mech.redirected_from ? { redirected_from: mech.redirected_from } : {}),
          section: mech.section,
          ...(mech.desc ? { desc: mech.desc } : {}),
          body_preview: (mech.body ?? '').slice(0, 800),
        },
      });
    }
    return finalize(itemRes);
  }

  if (hero && !query && !item) {
    return finalize(wikiHero({ hero, ability, detail: args.detail === 'full' ? 'full' : null }, opts));
  }

  if (item && !query) {
    return finalize(wikiItem({ item }, opts));
  }

  if (query) {
    if (query.toLowerCase() === 'match_interactions') {
      return finalize(wikiInteract({ heroes, items, topics, includeItems }, opts));
    }
    const mech = wikiMechanic({ name: query, includeTables, maxChars: args.maxChars ?? 22000, offset }, opts);
    if (!mech.error) return finalize(mech);
    return finalize(wikiSearch({ query, type, limit: limit ?? 10 }, opts));
  }

  return finalize(wikiList({ scope: 'categories' }, opts));
}

/**
 * Review & chat agent handler for `reference_lookup({ kind: 'wiki', ... })`.
 */
export function wikiLookup(trace, args = {}, ctx = {}) {
  const lang = ctx.lang === 'zh' ? 'zh' : ctx.lang === 'ru' ? 'ru' : ctx.lang === 'es' ? 'es' : 'en';
  const pg = trace ? patchForGame(trace.match_id, ctx.match) : { exact: false, name: null, reason: 'no_match_context' };
  const gamePatch = pg.exact ? pg.name : null;

  const mode = args.mode != null ? String(args.mode).trim().toLowerCase() : '';
  const query = typeof args.query === 'string' ? args.query.trim() : '';
  const section = typeof args.section === 'string' && args.section.trim() ? args.section.trim() : '';
  const tableId = args.table != null && String(args.table).trim()
    ? String(args.table).trim()
    : mode === 'table' && args.id != null && String(args.id).trim()
      ? String(args.id).trim()
      : null;
  const rawOffset = args.offset != null ? Number(args.offset) : 0;
  const offset = Number.isFinite(rawOffset) && rawOffset >= 0 ? Math.floor(rawOffset) : 0;

  const traceHeroes = Array.isArray(trace?.heroes) ? trace.heroes : [];
  const matchHeroes = traceHeroes.map((h) => h?.key).filter(Boolean);
  const myTeam = ctx.myTeam
    ?? (ctx.perspective ? traceHeroes.find((h) => h?.key === ctx.perspective)?.team : null)
    ?? null;
  const myTeamHeroes = myTeam != null
    ? traceHeroes.filter((h) => h?.team === myTeam).map((h) => h.key).filter(Boolean)
    : null;
  const enemyHeroes = myTeam != null
    ? traceHeroes.filter((h) => h?.team !== myTeam).map((h) => h.key).filter(Boolean)
    : null;

  const wantAll = typeof args.hero === 'string' && args.hero.trim().toLowerCase() === 'all';
  const isInteractMode = mode === 'interact' || (!mode && !section && query.toLowerCase() === 'match_interactions');
  let interactHasExplicitTopics = false;
  let raw;

  if (isInteractMode) {
    const callerHeroes = parseStrList(args.heroes) ?? (args.hero && !wantAll ? [String(args.hero).trim()] : null);
    const autoScoped = !callerHeroes && !wantAll && matchHeroes.length > 0;
    const targetHeroes = callerHeroes ?? (autoScoped ? matchHeroes : null);
    const targetItems = parseStrList(args.items) ?? (args.item ? [String(args.item).trim()] : null);
    const targetTopics = args.topics ?? (query && query.toLowerCase() !== 'match_interactions' ? query : null);
    interactHasExplicitTopics = Boolean(
      targetTopics != null && (Array.isArray(targetTopics) ? targetTopics.length > 0 : String(targetTopics).trim().length > 0),
    );
    raw = wikiInteract(
      {
        heroes: targetHeroes,
        items: targetItems,
        topics: targetTopics,
        includeItems: parseBoolFlag(args.includeItems ?? args.include_items),
      },
      ctx.wikiOpts,
    );
    if (raw && !raw.error) {
      const myTeamSet = autoScoped && myTeamHeroes && enemyHeroes ? new Set(myTeamHeroes) : null;
      const slimmed = {};
      for (const [bucket, entries] of Object.entries(raw.interactions ?? {})) {
        slimmed[bucket] = Array.isArray(entries)
          ? entries.map((e) => {
              if (!e || typeof e !== 'object') return e;
              const { hero_zh: _hz, ability_zh: _az, ability_en: _ae, ...rest } = e;
              if (myTeamSet && rest.hero) {
                const side = rest.hero === ctx.perspective ? 'me' : myTeamSet.has(rest.hero) ? 'ally' : 'enemy';
                return { ...rest, side };
              }
              return rest;
            })
          : entries;
      }

      const omittedBuckets = [];
      const addOmitted = (b) => { if (!omittedBuckets.includes(b)) omittedBuckets.push(b); };
      if (autoScoped && !interactHasExplicitTopics) {
        const matchHeroSet = new Set(Array.isArray(raw.heroes) ? raw.heroes : matchHeroes);
        const conditionalBuckets = [
          ['rubick', 'stealable_by_rubick'],
          ['grimstroke', 'shared_by_soulbind'],
          ['arc_warden', 'tempest_clonable_false'],
        ];
        for (const [heroSlug, bucketName] of conditionalBuckets) {
          if (!matchHeroSet.has(heroSlug)) {
            delete slimmed[bucketName];
            addOmitted(bucketName);
          }
        }
      }

      raw = {
        ...raw,
        ...(autoScoped ? { match_scoped: true } : {}),
        ...(myTeamSet ? { teams: { my_team: myTeamHeroes, enemy: enemyHeroes } } : {}),
        ...(Array.isArray(raw.topics) && omittedBuckets.length
          ? { topics: raw.topics.filter((t) => !omittedBuckets.includes(t)) }
          : {}),
        interactions: slimmed,
        ...(omittedBuckets.length ? { omitted_buckets: omittedBuckets } : {}),
      };
    }
  } else if (tableId || mode === 'table') {
    const abilityFilter = args.ability ?? (query || null);
    if (tableId && !args.hero && !args.heroes && matchHeroes.length) {
      const fullProbe = wikiTable({ id: tableId, limit: 200 }, ctx.wikiOpts);
      const unfilteredEntries = countTableEntries(fullProbe);
      if (!fullProbe.error && ((fullProbe.total_rows ?? 0) > 30 || unfilteredEntries > 30)) {
        raw = wikiTable({ id: tableId, heroes: matchHeroes, ability: abilityFilter, offset, limit: 60 }, ctx.wikiOpts);
        raw.match_filtered = true;
        raw.unfiltered_total_rows = fullProbe.total_rows;
        raw.unfiltered_total_entries = unfilteredEntries;
        raw.filter_hint = 'Filtered to the 10 heroes in this match; pass hero="all" for the complete table.';
      } else {
        raw = wikiTable({ id: tableId, ability: abilityFilter, offset, limit: 60 }, ctx.wikiOpts);
      }
    } else {
      raw = wikiTable({
        id: tableId ?? '',
        hero: wantAll ? null : args.hero ?? null,
        heroes: parseStrList(args.heroes),
        ability: abilityFilter,
        offset,
        limit: 60,
      }, ctx.wikiOpts);
    }
  } else {
    raw = dispatchWikiQuery({
      mode: args.mode,
      query: args.query,
      hero: args.hero,
      heroes: args.heroes,
      ability: args.ability,
      item: args.item,
      items: args.items,
      topics: args.topics,
      type: args.type,
      scope: args.scope,
      detail: args.detail,
      tables: args.tables,
      ...(section ? { section } : {}),
      limit: args.limit,
      offset,
    }, ctx.wikiOpts);
  }

  const resolvedTableId = raw?.kind === 'table' && raw.id != null ? String(raw.id) : tableId;

  // Strip raw DB ids & wiki:mechanic: markup so agent prose never triggers key/number noise.
  const sanitized = { ...raw };
  delete sanitized.id;
  if (Array.isArray(sanitized.abilities)) {
    sanitized.abilities = sanitized.abilities.map((a) => {
      if (!a || typeof a !== 'object') return a;
      const { id: _id, ...rest } = a;
      return rest;
    });
  }
  if (sanitized.ability && typeof sanitized.ability === 'object' && 'id' in sanitized.ability) {
    const { id: _id, ...rest } = sanitized.ability;
    sanitized.ability = rest;
  }
  if (typeof sanitized.body === 'string') sanitized.body = stripWikiLinkMarkup(sanitized.body);
  if (typeof sanitized.drill_down_hint === 'string') {
    sanitized.drill_down_hint = 'Call reference_lookup({ kind: "wiki", hero, ability }) to read full skill_notes and effect tags.';
  }

  const wikiPatch = sanitized.wiki_patch ?? null;
  const gaps = Array.isArray(sanitized.gaps) ? [...sanitized.gaps] : [];

  let nextLookup = null;
  let tableHint = null;
  if (sanitized.kind === 'mechanic' || typeof sanitized.updated === 'string') {
    const freshness = kbArticleFreshness(sanitized.updated, null, { mechanism: sanitized.name ?? null, opts: ctx.kbOpts });
    sanitized.freshness = freshness;
    if (freshness === 'stale_unverified') {
      gaps.push({
        topic: 'wiki_freshness',
        reason: 'wiki_article_predates_patch',
        ...(sanitized.updated ? { article_updated: sanitized.updated } : {}),
      });
      const overridden = (kbMeta(ctx.kbOpts)?.conflicts_overridden ?? []).some((c) => c?.mechanism === sanitized.name);
      if (overridden) {
        sanitized.kb_override_hint = 'This wiki article has known pre-patch contradictions; query reference_lookup({ kind: "kb", mode: "rule", query }) for patch-verified constants.';
      }
    }
  }
  if (sanitized.upstream_empty === true) {
    gaps.push({ topic: 'wiki_table', reason: 'upstream_wiki_table_empty_unknown_not_none' });
  }
  if (sanitized.incomplete_upstream === true) {
    const replacementTopics = resolvedTableId ? INCOMPLETE_TABLE_INTERACT_TOPICS[resolvedTableId] : null;
    if (replacementTopics) {
      gaps.push({ topic: 'wiki_table', reason: 'upstream_wiki_table_incomplete_use_interact' });
      nextLookup = {
        tool: 'reference_lookup',
        args: {
          kind: 'wiki',
          mode: 'interact',
          query: replacementTopics.join(','),
          include_items: true,
        },
        topics: [...replacementTopics],
      };
      tableHint = `Upstream table is incomplete (hero abilities only); call reference_lookup({ kind: "wiki", mode: "interact", query: "${replacementTopics.join(',')}", include_items: true }) for complete hero+item coverage.`;
    } else {
      gaps.push({ topic: 'wiki_table', reason: 'upstream_wiki_table_incomplete' });
    }
  }

  if (!wikiPatch) {
    gaps.push({
      topic: 'wiki_patch',
      reason: 'wiki snapshot patch is unknown; verify patch-specific stats via reference_lookup (abilities/item)',
    });
  } else if (!gamePatch) {
    const majorNote = pg.how && pg.major ? `major ${pg.major}, ` : '';
    gaps.push({
      topic: 'wiki_patch',
      reason: `this game's patch is not established (${majorNote}${pg.reason ?? 'unknown'}); wiki rules are of ${wikiPatch} — verify patch-specific stats via reference_lookup (abilities/item)`,
    });
  } else if (gamePatch !== wikiPatch) {
    gaps.push({
      topic: 'wiki_patch',
      reason: `wiki rules are of ${wikiPatch} while this game was on ${gamePatch}${pg.hotfix ? ` (hotfix ${pg.hotfix})` : ''}; verify patch-specific numbers and recipes via reference_lookup (abilities/item)`,
    });
  } else if (pg.hotfix) {
    gaps.push({
      topic: 'wiki_patch',
      reason: `this game was on ${gamePatch} hotfix ${pg.hotfix} while wiki rules are labeled ${wikiPatch} without hotfix granularity; verify hotfix-specific numbers via reference_lookup (abilities/item)`,
    });
  }

  const baseNote = lang === 'zh'
    ? '刀塔百科机制参考（非本局录像数据，不可作为录像证据 ref 引用；具体数值与合成以本局版本的 reference_lookup abilities/item 为准）。'
    : lang === 'ru'
      ? 'Справочник механик Dota 2 Wiki (только фон; не цитировать как ref реплея и не выдавать числа из вики за факты матча). Переводите китайский текст механик на естественный русский язык, опираясь на ru_glossary и en_glossary — НИКОГДА не вставляйте китайские иероглифы в русский разбор. Проверяйте значения конкретного патча через reference_lookup (abilities/item).'
      : lang === 'es'
        ? 'Referencia de mecánicas de Dota 2 Wiki (solo contexto; nunca citar como ref de repetición ni usar números de la wiki como hechos de la partida). Traduce el texto de mecánicas en chino a español natural usando es_glossary y en_glossary — NUNCA incluyas caracteres chinos en tu análisis en español. Verifica valores del parche con reference_lookup (abilities/item).'
        : 'Dota 2 Wiki mechanics reference (background only; never cite as a replay ref and never quote wiki numbers as match facts). Translate Chinese mechanics text into natural English using en_glossary — NEVER include Chinese characters in your English review. Verify patch-specific stats via reference_lookup (abilities/item).';
  const note = sanitized.note ? `${sanitized.note} ${baseNote}` : baseNote;

  const buildOut = (payload) => {
    const enGlossary = lang === 'zh' ? null : selectGlossary(payload, wikiGlossary(ctx.wikiOpts));
    const ruGlossary = lang === 'ru' ? selectGlossary(payload, wikiRuGlossary()) : null;
    const esGlossary = lang === 'es' ? selectGlossary(payload, wikiEsGlossary()) : null;
    return {
      ...payload,
      background_only: true,
      source: payload.url ?? 'https://wiki.dota2.com.cn',
      game_patch: gamePatch,
      ...(pg.hotfix && pg.exact ? { game_patch_hotfix: pg.hotfix } : {}),
      ...(gaps.length ? { gaps } : {}),
      ...(nextLookup ? { next_lookup: nextLookup } : {}),
      ...(tableHint && !payload.hint ? { hint: tableHint } : {}),
      ...(ruGlossary ? { ru_glossary: ruGlossary } : {}),
      ...(esGlossary ? { es_glossary: esGlossary } : {}),
      ...(enGlossary ? { en_glossary: enGlossary } : {}),
      note,
    };
  };

  let out = buildOut(sanitized);

  if (isInteractMode && !sanitized.error && JSON.stringify(out).length > INTERACT_MAX_CHARS) {
    const work = {
      ...sanitized,
      interactions: Object.fromEntries(
        Object.entries(sanitized.interactions ?? {}).map(([k, v]) => [k, Array.isArray(v) ? [...v] : v]),
      ),
    };
    const omitted = Array.isArray(work.omitted_buckets) ? [...work.omitted_buckets] : [];
    const markOmitted = (b) => { if (!omitted.includes(b)) omitted.push(b); };
    const interactHint = 'Interact output exceeded the tool budget and was trimmed; pass query/topics (e.g. "bkb", "break", "dispel", "linkens", "lotus") or specific heroes/items for full entries.';
    const refresh = () => {
      if (omitted.length) work.omitted_buckets = [...omitted];
      if (Array.isArray(work.topics)) {
        work.topics = work.topics.filter((t) => !omitted.includes(t));
      }
      work.truncated = true;
      work.hint = interactHint;
      return buildOut(work);
    };

    // 1. Shed low-priority buckets in deterministic order when caller did not filter topics.
    if (!interactHasExplicitTopics) {
      for (const b of INTERACT_DROP_ORDER) {
        if (Object.hasOwn(work.interactions, b)) {
          delete work.interactions[b];
          markOmitted(b);
          out = refresh();
          if (JSON.stringify(out).length <= INTERACT_MAX_CHARS) break;
        }
      }
    }

    // 2. If still over budget, compact item entries across buckets into a per-bucket count summary (`item_interactions`).
    if (JSON.stringify(out).length > INTERACT_MAX_CHARS) {
      const itemCounts = {};
      let compacted = false;
      for (const [b, entries] of Object.entries(work.interactions)) {
        if (!Array.isArray(entries)) continue;
        const heroOnly = [];
        let itemCount = 0;
        for (const e of entries) {
          if (e && typeof e === 'object' && e.item && !e.hero) itemCount += 1;
          else heroOnly.push(e);
        }
        if (itemCount > 0) {
          compacted = true;
          itemCounts[b] = itemCount;
          if (heroOnly.length) work.interactions[b] = heroOnly;
          else delete work.interactions[b];
        }
      }
      if (compacted) {
        work.item_interactions = itemCounts;
        out = refresh();
      }
    }

    // 3. Last-resort fallback (e.g. hero="all" across 127 heroes): drop largest remaining buckets if untargeted,
    //    or trim largest buckets in place until strictly <= INTERACT_MAX_CHARS.
    if (JSON.stringify(out).length > INTERACT_MAX_CHARS && !interactHasExplicitTopics) {
      const remaining = Object.entries(work.interactions)
        .map(([b, arr]) => [b, JSON.stringify(arr).length])
        .sort((a, b) => b[1] - a[1]);
      for (const [b] of remaining) {
        delete work.interactions[b];
        markOmitted(b);
        out = refresh();
        if (JSON.stringify(out).length <= INTERACT_MAX_CHARS) break;
      }
    }

    if (JSON.stringify(out).length > INTERACT_MAX_CHARS) {
      const truncatedBuckets = {};
      while (JSON.stringify(out).length > INTERACT_MAX_CHARS) {
        const largest = Object.entries(work.interactions)
          .filter(([, arr]) => Array.isArray(arr) && arr.length > 0)
          .sort((a, b) => JSON.stringify(b[1]).length - JSON.stringify(a[1]).length)[0];
        if (!largest) break;
        const [bucketName, arr] = largest;
        if (!truncatedBuckets[bucketName]) truncatedBuckets[bucketName] = arr.length;
        const nextLen = Math.floor(arr.length / 2);
        if (nextLen === 0) {
          delete work.interactions[bucketName];
          markOmitted(bucketName);
        } else {
          work.interactions[bucketName] = arr.slice(0, nextLen);
        }
        work.truncated_buckets = { ...truncatedBuckets };
        out = refresh();
      }
    }
  }

  return out;
}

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
const ABILITY_VAL_RATE_RE = /(?:per[_\s]+(?:sec(?:ond)?|tick)|\/\s*sec(?:ond)?|\b(?:dps|regen)\b)/i;
const ABILITY_VAL_DURATION_MOD_RE = /\b(?:cooldown\s+(?:reduction|progression|slow|acceleration)|duration\s+(?:reduction|bonus|amp(?:lification)?|multiplier))\b|(?:cooldown_reduction|duration_bonus_pct|duration_pct)/i;
const ABILITY_VAL_DURATION_LABEL_RE = /\b(?:duration|cooldown|delay|interval|linger|time|(?:min(?:imum)?|max(?:imum)?)\s+stun|stun\s+(?:min|max))\b/i;
const ABILITY_VAL_DURATION_KEY_RE = /(?:^|_)(?:duration|cooldown|delay|interval|linger|cast_point|fade_time|channel_time|restore_time)(?:$|_)/i;
const ABILITY_VAL_PERCENT_LABEL_RE = /\b(?:percent|chance|evasion|lifesteal|move(?:ment)?\s+(?:speed\s+)?slow|status\s+resist(?:ance)?|magic\s+resist(?:ance)?|slow\s+resist(?:ance)?|spell\s+amp(?:lification)?)\b|^slow$/i;
const ABILITY_VAL_PERCENT_KEY_RE = /(?:^|_)(?:pct|percent|percentage|chance|evasion|lifesteal|status_resistance|magic_resistance|slow_resist|slow_resistance|spell_amp|crit_multiplier)(?:$|_)/i;
// Legacy Valve Dota 2 keys (e.g. `attack_speed_bonus_pct`, `slow_attack_speed_pct`, `attack_slow_pct`)
// represent flat attack-speed points unless an explicit `%` appears on the value or label.
const ABILITY_VAL_FLAT_NON_PCT_RE = /\b(?:width|range|radius|distance|attack\s+(?:speed|slow))\b|(?:^|_)(?:attack_?speed|attack_?slow|cleave_distance|cleave_starting_width|cleave_ending_width)(?:$|_)/i;

/**
 * Classify a Valve release-snapshot ability value (`{ key, label, value }`) by its actual numeric unit so
 * per-second rates (`DAMAGE PER SECOND`) never enter `durations`, duration fields (`SLOW DURATION`) never
 * enter `percentages`, and explicit percentage keys (`mana_per_hit_pct`, `percent_damage_per_burn`) enter
 * `percentages` even when the label omits `%`.
 * @returns {'percentage' | 'duration' | 'constant'}
 */
function classifyAbilityValUnit(key, label, rawStr) {
  const s = String(rawStr ?? '').trim();
  const k = String(key ?? '').trim();
  const l = String(label ?? '').trim();
  const kl = `${k} ${l}`;
  if (s.endsWith('%') || l.includes('%')) return 'percentage';

  if (!ABILITY_VAL_DURATION_MOD_RE.test(kl)) {
    const labelHasDur = ABILITY_VAL_DURATION_LABEL_RE.test(l);
    const rateNoDur = ABILITY_VAL_RATE_RE.test(kl) && !/\bduration\b/i.test(l);
    if (labelHasDur && !rateNoDur) return 'duration';
    if (ABILITY_VAL_DURATION_KEY_RE.test(k) && !rateNoDur && !/\bdamage\b/i.test(k)) return 'duration';
  }

  if (
    !ABILITY_VAL_RATE_RE.test(kl)
    && !ABILITY_VAL_FLAT_NON_PCT_RE.test(kl)
    && (ABILITY_VAL_PERCENT_LABEL_RE.test(l) || ABILITY_VAL_PERCENT_KEY_RE.test(k))
  ) {
    return 'percentage';
  }

  return 'constant';
}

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
 * so EN/RU/ES reviews never leak CJK characters into `cjk_in_non_zh`.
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

function extractAbilityVerifiedFacts(raw, pg, gamePatch) {
  if (!pg?.exact || typeof pg.heroAbilities !== 'function' || !raw?.hero || !raw?.ability?.key) return null;
  const heroMeta = heroByKey(raw.hero);
  if (!heroMeta?.id) return null;
  const abList = pg.heroAbilities(heroMeta.id);
  if (!Array.isArray(abList)) return null;
  const aliasSet = new Set([raw.ability.key, ...(Array.isArray(raw.ability.aliases) ? raw.ability.aliases : [])]);
  const releaseAb = abList.find((a) => aliasSet.has(a?.id));
  if (!releaseAb) return null;

  const constants = new Set();
  const percentages = new Set();
  const durations = new Set();
  const addNum = (set, val) => {
    const n = Number(val);
    if (Number.isFinite(n) && n > 0) set.add(Math.abs(n));
  };

  for (const c of Array.isArray(releaseAb.cd) ? releaseAb.cd : []) addNum(durations, c);
  for (const m of Array.isArray(releaseAb.mc) ? releaseAb.mc : []) addNum(constants, m);
  for (const v of Array.isArray(releaseAb.vals) ? releaseAb.vals : []) {
    if (!v || typeof v !== 'object') continue;
    const nums = Array.isArray(v.value) ? v.value : [v.value];
    for (const rawVal of nums) {
      const n = Number(String(rawVal ?? '').replace(/%$/, '').trim());
      if (!Number.isFinite(n) || n === 0) continue;
      const abs = Math.abs(n);
      const unit = classifyAbilityValUnit(v.key, v.label, rawVal);
      if (unit === 'percentage') percentages.add(abs);
      else if (unit === 'duration') durations.add(abs);
      else constants.add(abs);
    }
  }

  if (!constants.size && !percentages.size && !durations.size) return null;
  return {
    releaseAb,
    facts: {
      verified_patch: gamePatch,
      freshness: 'fresh',
      constants: [...constants],
      percentages: [...percentages],
      durations: [...durations],
      map_clocks: [],
    },
  };
}

/**
 * Review & chat agent handler for `reference_lookup({ kind: 'kb', ... })` —
 * queries the compiled 2-Layer Structured Dota 2 Knowledge Base (`lib/data/kb/query.js`).
 *
 * Always sets `background_only: true` so prose numbers never enter `replayFacts`, and emits
 * `kb_verified_facts` ONLY when the matched KB record is fresh/timeless-verified AND patch-matched
 * to this game's established release.
 */
export function kbLookup(trace, args = {}, ctx = {}) {
  const lang = ctx.lang === 'zh' ? 'zh' : ctx.lang === 'ru' ? 'ru' : ctx.lang === 'es' ? 'es' : 'en';
  const meta = kbMeta(ctx.kbOpts);
  const kbPatch = meta?.target_patch ?? null;
  const pg = trace ? patchForGame(trace.match_id, ctx.match) : { exact: false, name: ctx.patch ?? null, reason: 'no_match_context' };
  const gamePatch = pg.exact ? pg.name : (typeof ctx.patch === 'string' && ctx.patch.trim() ? ctx.patch.trim() : null);

  const rawMode = args.mode != null ? String(args.mode).trim().toLowerCase() : '';
  if (rawMode && !VALID_KB_MODES.includes(rawMode)) {
    return { error: 'invalid_kb_mode', mode: rawMode, valid_modes: [...VALID_KB_MODES], background_only: true };
  }

  const traceHeroes = Array.isArray(trace?.heroes) ? trace.heroes : [];
  const matchHeroes = traceHeroes.map((h) => h?.key).filter(Boolean);
  const myTeam = ctx.myTeam
    ?? (ctx.perspective ? traceHeroes.find((h) => h?.key === ctx.perspective)?.team : null)
    ?? null;
  const sideOf = (slug) => {
    if (myTeam == null) return null;
    if (slug === ctx.perspective) return 'me';
    const seat = traceHeroes.find((h) => h?.key === slug);
    if (!seat) return null;
    return seat.team === myTeam ? 'ally' : 'enemy';
  };

  const wantAll = typeof args.hero === 'string' && args.hero.trim().toLowerCase() === 'all';
  if (wantAll && matchHeroes.length > 0) {
    return {
      error: 'hero_all_disallowed_in_match_context',
      background_only: true,
      hint: 'In a match, omit hero/heroes in mode="interact" to auto-scope to the 10 match heroes, or pass a specific hero key.',
    };
  }

  const query = typeof args.query === 'string' ? args.query.trim() : '';
  let raw;

  if (rawMode === 'rule') {
    raw = kbRule(query || 'all', ctx.kbOpts);
  } else if (rawMode === 'hero') {
    if (args.ability) {
      const abilityOpts = args.hero && !wantAll ? { ...(ctx.kbOpts ?? {}), hero: args.hero } : ctx.kbOpts;
      raw = kbAbility(args.ability, abilityOpts) ?? { error: 'kb_ability_not_found', ability: args.ability, target_patch: kbPatch };
    } else {
      if (!args.hero && !query) return { error: 'hero_required', background_only: true };
      raw = kbHero(args.hero ?? query, ctx.kbOpts);
    }
  } else if (rawMode === 'item') {
    if (!args.item && !query) return { error: 'item_required', background_only: true };
    raw = kbItem(args.item ?? query, ctx.kbOpts);
  } else if (rawMode === 'counters') {
    if (!args.hero && !query) return { error: 'hero_required', background_only: true };
    raw = kbCountersForHero(args.hero ?? query, ctx.kbOpts);
  } else if (rawMode === 'macro') {
    raw = kbMacroBenchmark({
      role: args.role ?? args.scope ?? null,
      bracket: args.bracket ?? null,
      topic: query || args.type || 'all',
    }, ctx.kbOpts);
  } else if (rawMode === 'units') {
    raw = kbUnits(query || 'all', ctx.kbOpts);
  } else if (rawMode === 'interact') {
    const callerHeroes = parseStrList(args.heroes) ?? (args.hero && !wantAll ? [String(args.hero).trim()] : null);
    const list = (callerHeroes ?? matchHeroes).map((k) => ({ key: k, side: sideOf(k) }));
    const targetItems = parseStrList(args.items) ?? (args.item ? [String(args.item).trim()] : null);
    const targetTopics = Array.isArray(args.topics) && args.topics.length ? args.topics : null;
    raw = kbInteract(list, { topics: targetTopics, items: targetItems, compact: args.detail !== 'full' }, ctx.kbOpts);
  } else {
    // Auto-dispatch when `mode` is omitted
    const parsedHeroes = parseStrList(args.heroes);
    if (args.ability) {
      const abilityOpts = args.hero && !wantAll ? { ...(ctx.kbOpts ?? {}), hero: args.hero } : ctx.kbOpts;
      raw = kbAbility(args.ability, abilityOpts) ?? { error: 'kb_ability_not_found', ability: args.ability, target_patch: kbPatch };
    } else if (parsedHeroes) {
      const list = parsedHeroes.map((k) => ({ key: k, side: sideOf(k) }));
      raw = kbInteract(list, { topics: Array.isArray(args.topics) ? args.topics : null, items: parseStrList(args.items), compact: args.detail !== 'full' }, ctx.kbOpts);
    } else if (args.hero && !args.item && !query) {
      raw = kbHero(args.hero, ctx.kbOpts);
    } else if (args.item && !query) {
      raw = kbItem(args.item, ctx.kbOpts);
    } else if (query) {
      const exactRule = kbRule(query, { ...(ctx.kbOpts ?? {}), exactOnly: true });
      if (!exactRule.error) {
        raw = exactRule;
      } else {
        const h = kbHero(query, ctx.kbOpts);
        if (!h.error) raw = h;
        else {
          const it = kbItem(query, ctx.kbOpts);
          if (!it.error) raw = it;
          else {
            const abilityOpts = args.hero && !wantAll ? { ...(ctx.kbOpts ?? {}), hero: args.hero } : ctx.kbOpts;
            const ab = kbAbility(query, abilityOpts);
            if (ab && !ab.error) raw = ab;
            else {
              const r = kbRule(query, ctx.kbOpts);
              raw = !r.error ? r : kbUnits(query, ctx.kbOpts);
            }
          }
        }
      }
    } else if (matchHeroes.length) {
      const list = matchHeroes.map((k) => ({ key: k, side: sideOf(k) }));
      raw = kbInteract(list, { compact: args.detail !== 'full' }, ctx.kbOpts);
    } else {
      raw = kbRule('all', ctx.kbOpts);
    }
  }

  if (!raw || raw.error) {
    return { ...(raw ?? { error: 'kb_lookup_failed' }), background_only: true, kb_patch: kbPatch, game_patch: gamePatch };
  }

  const kbHotfix = typeof meta?.target_hotfix === 'string' && meta.target_hotfix.trim() ? meta.target_hotfix.trim() : null;
  const gameHotfix = typeof pg.hotfix === 'string' && pg.hotfix.trim() ? pg.hotfix.trim() : null;
  const majorOf = (p) => (typeof p === 'string' ? p.trim().toLowerCase().replace(/[a-z]+$/i, '') : null);
  const sameRelease = Boolean(kbPatch && gamePatch && gamePatch.toLowerCase() === kbPatch.toLowerCase());
  const sameHotfix = sameRelease && gameHotfix === kbHotfix;
  const majorPatchMatch = Boolean(kbPatch && gamePatch && majorOf(gamePatch) === majorOf(kbPatch));

  // For `kb_item` on the same major patch (different hotfix OR letter release like 7.42 vs 7.42a),
  // compare the exact item record between the game's resolved snapshot and the KB's compiled snapshot
  // so unchanged items stay `patch_matched: true` while modified items are rejected with a clear gap.
  let itemChangedByPatch = false;
  let itemExactMatch = sameHotfix;
  if (raw.kind === 'kb_item' && !sameHotfix && (sameRelease || (pg.exact && majorPatchMatch))) {
    const itemKey = raw.item?.key ?? null;
    if (raw.historical) {
      itemExactMatch = true;
    } else if (itemKey) {
      const gameItems = pg.items ?? patchData(gamePatch, { hotfix: gameHotfix })?.items ?? null;
      const kbSnap = patchData(kbPatch, { hotfix: kbHotfix });
      const gameItem = gameItems?.[itemKey] ?? null;
      const kbItemSnap = kbSnap?.items?.[itemKey] ?? null;
      if (gameItem && kbItemSnap && JSON.stringify(gameItem) === JSON.stringify(kbItemSnap)) {
        itemExactMatch = true;
      } else {
        itemChangedByPatch = true;
      }
    } else {
      itemChangedByPatch = true;
    }
  }

  // Item costs/recipes require exact item-record match within same major release;
  // abilities and global engine formulas match same exact major release.
  const patchMatched = raw.kind === 'kb_item'
    ? itemExactMatch
    : (sameRelease || (pg.exact && majorPatchMatch));

  const fmtPatch = (p, hx) => (hx ? `${p}@${String(hx).slice(0, 16)}` : p);
  const kbLabel = fmtPatch(kbPatch, kbHotfix);
  const gameLabel = fmtPatch(gamePatch, gameHotfix);

  const gaps = Array.isArray(raw.gaps) ? [...raw.gaps] : [];
  if (!kbPatch || !gamePatch) {
    gaps.push({ topic: 'kb_patch', reason: `game_patch_unknown_kb_compiled_for_${kbPatch ?? 'unknown'}` });
  } else if (!patchMatched) {
    if (itemChangedByPatch) {
      gaps.push({ topic: 'kb_patch', reason: `kb_compiled_for_${kbLabel}_item_${raw.item?.key ?? 'unknown'}_changed_in_${gameLabel}` });
    } else {
      gaps.push({ topic: 'kb_patch', reason: `kb_compiled_for_${kbLabel}_does_not_match_game_patch_${gameLabel}` });
    }
  } else if (sameRelease && !sameHotfix && raw.kind !== 'kb_item') {
    gaps.push({ topic: 'kb_patch', reason: `kb_compiled_for_${kbLabel}_game_on_${gameLabel}_verify_hotfix_diffs` });
  } else if (!sameRelease && gamePatch !== kbPatch && raw.kind !== 'kb_item') {
    gaps.push({ topic: 'kb_patch', reason: `kb_compiled_for_${kbPatch}_game_on_${gamePatch}_verify_letter_patch_diffs` });
  }

  let { kb_verified_facts: rawVerified, ...rest } = raw;
  if (raw.kind === 'kb_item' && patchMatched && !sameRelease && rawVerified && raw.item?.key) {
    // Release snapshots compare cost/components/attrib/text across letter patches, not cd/mc.
    // Only keep cd/mc in cross-letter kb_verified_facts when confirmed by exact-release constants (e.g. 7.42).
    const cItem = gamePatch === CONST_META?.patch ? CONST_ITEMS?.[raw.item.key] ?? null : null;
    const verifiedConstants = [];
    const verifiedDurations = [];
    if (Number.isFinite(raw.item.cost) && raw.item.cost > 0) verifiedConstants.push(raw.item.cost);
    if (Number.isFinite(raw.item.recipe_cost) && raw.item.recipe_cost > 0) verifiedConstants.push(raw.item.recipe_cost);
    if (Number.isFinite(raw.item.mc) && raw.item.mc > 0 && cItem?.mc === raw.item.mc) verifiedConstants.push(raw.item.mc);
    if (Number.isFinite(raw.item.cd) && raw.item.cd > 0 && cItem?.cd === raw.item.cd) verifiedDurations.push(raw.item.cd);
    rawVerified = {
      ...rawVerified,
      verified_patch: gamePatch,
      constants: verifiedConstants,
      durations: verifiedDurations,
    };
  }
  if (raw.kind === 'kb_ability' && patchMatched) {
    if (pg.hasManaCost === false) {
      gaps.push({ topic: 'ability_mana_cost', reason: `mana_cost_not_in_release_snapshot_for_${gamePatch}` });
    }
    const abFacts = extractAbilityVerifiedFacts(raw, pg, gamePatch);
    if (abFacts) {
      rawVerified = abFacts.facts;
      const { releaseAb } = abFacts;
      rest = {
        ...rest,
        ability: {
          ...rest.ability,
          ...(Array.isArray(releaseAb.cd) && releaseAb.cd.some((c) => c > 0) ? { cd: releaseAb.cd } : {}),
          ...(Array.isArray(releaseAb.mc) && releaseAb.mc.some((m) => m > 0) ? { mc: releaseAb.mc } : {}),
        },
      };
    }
  }

  const admitVerified = Boolean(
    rawVerified
    && raw.freshness !== 'stale_unverified'
    && rawVerified.freshness !== 'stale_unverified'
    && patchMatched,
  );
  const kbVerifiedFacts = admitVerified
    ? { ...rawVerified, patch_matched: true }
    : null;

  const localizedRest = lang === 'zh' ? rest : sanitizeKbPayloadForLang(rest, lang);

  const note = lang === 'zh'
    ? '结构化 Dota 2 知识库（2 层编译数据，非本局录像 ref）：当前版本已校验规则与机制常量可在正文分析中引用，录像证据 evidence.fact 仍须严格来自本局录像工具。'
    : lang === 'ru'
      ? 'Структурированная база знаний Dota 2 (KB v1, не является ref реплея): проверенные константы и правила патча можно цитировать в анализе, но evidence.fact должен опираться исключительно на инструменты реплея.'
      : lang === 'es'
        ? 'Base de conocimiento estructurada de Dota 2 (KB compilada, no es un ref de repetición): las reglas y constantes verificadas para el parche pueden citarse en el análisis, mientras que evidence.fact sigue basándose solo en la repetición.'
        : 'Structured Dota 2 Knowledge Base (compiled KB, not a replay ref): patch-verified rules and constants returned here may be cited in prose analysis, while evidence.fact remains strictly replay-only.';

  return {
    ...localizedRest,
    background_only: true,
    source: 'dota2.ai/kb@1',
    kb_patch: kbPatch,
    game_patch: gamePatch,
    patch_matched: patchMatched,
    ...(kbVerifiedFacts ? { kb_verified_facts: kbVerifiedFacts } : {}),
    ...(gaps.length ? { gaps } : {}),
    note,
  };
}
