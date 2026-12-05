/**
 * Shared transport-agnostic Dota 2 Wiki dispatcher (`lib/data/wiki/dispatch.js`).
 *
 * Single canonical implementation shared by:
 * - Review & chat agent (`lib/agent/wikiLookup.js`)
 * - Patch advisor (`lib/patch/tools.js`)
 * - HTTP `/api/agent/wiki` & remote MCP (`lib/agent/httpContract.js`, `lib/agent/router.js`)
 * - Offline CLI & stdio MCP (`packages/cli/src/wiki.js`, vendored into `src/vendor/wiki/dispatch.js`)
 * - DSH plugin (`packages/dsh/src/service.js`)
 */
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
} from './query.js';

export const VALID_WIKI_MODES = Object.freeze(['search', 'mechanic', 'hero', 'item', 'table', 'list', 'interact']);
export const VALID_SEARCH_TYPES = Object.freeze(['all', 'mechanic', 'hero', 'item', 'table', 'formula']);
export const VALID_LIST_SCOPES = Object.freeze(['categories', 'mechanisms', 'heroes', 'items']);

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
  if (!payload || typeof payload !== 'object' || payload.error) return payload;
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

export function parseBoolFlag(v) {
  return v === true || v === 'true' || v === '1' || v === 1;
}

export function parseStrList(v) {
  if (Array.isArray(v)) {
    const out = [];
    for (const entry of v) {
      for (const part of String(entry ?? '').split(/[,，;]+/)) {
        const clean = part.trim();
        if (clean) out.push(clean);
      }
    }
    return out.length ? out : null;
  }
  if (typeof v === 'string' && v.trim()) {
    const out = v.split(/[,，;]+/).map((s) => s.trim()).filter(Boolean);
    return out.length ? out : null;
  }
  return null;
}

export function filterHeroByMechanic(heroSlug, query, opts) {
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
 * Transport-agnostic Dota 2 Wiki dispatcher.
 */
export function dispatchWikiQuery(args = {}, opts = {}) {
  const rawMode = args.mode != null ? String(args.mode).trim() : '';
  const mode = rawMode.toLowerCase();
  if (mode && !VALID_WIKI_MODES.includes(mode)) {
    return { error: 'invalid_mode', mode: rawMode, valid_modes: [...VALID_WIKI_MODES] };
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

  // Auto-dispatch when `mode` is omitted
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
