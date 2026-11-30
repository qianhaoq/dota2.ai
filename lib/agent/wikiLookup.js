/**
 * Review & chat agent adapter for DOTA2 刀塔百科 (`lib/data/wiki/query.js`).
 *
 * Exposes progressive Dota 2 mechanics, transcribed formulas, embedded interaction tables,
 * and hero/item edge-case notes via `reference_lookup({ kind: 'wiki', ... })` — and shared
 * `dispatchWikiQuery` for HTTP `/api/agent/wiki`, MCP `wiki_lookup`, and DSH `dota2ai_wiki_lookup`.
 *
 * Safety invariants:
 * - Always sets `background_only: true` so `isWikiReferenceResult(r)` excludes wiki text and
 *   example numbers from `verifyReview`'s replay fact/number pool (preventing #295 collisions).
 * - Never returns a citable replay `ref`.
 * - Explicitly compares `wiki_patch` against this match's established patch (`gaps` on mismatch).
 * - Strips `[label](wiki:mechanic:...)` Markdown link tokens in agent output and attaches a
 *   selective `en_glossary` + translation note when `lang !== 'zh'` so English reviews never
 *   leak CJK characters into `verify.js`'s `tongue()` check.
 */
import { patchForGame } from './patchData.js';
import {
  wikiGlossary,
  wikiHero,
  wikiItem,
  wikiList,
  wikiMechanic,
  wikiSearch,
  wikiTable,
} from '../data/wiki/query.js';

/** True for wiki background-reference tool answers that must not pollute replay fact checks. */
export const isWikiReferenceResult = (r) => r?.background_only === true || r?.tool === 'wiki_lookup';

const stripWikiLinkMarkup = (s) =>
  typeof s === 'string' ? s.replace(/\[([^\]]+)\]\(wiki:[a-z]+:[^)]+\)/g, '$1') : s;

/** Pick only the CN->EN glossary terms actually present in `payload` so EN responses stay compact. */
function selectGlossary(payload, glossary) {
  if (!glossary || typeof glossary !== 'object') return null;
  const hay = JSON.stringify(payload);
  const picked = {};
  let count = 0;
  for (const [zh, en] of Object.entries(glossary)) {
    if (hay.includes(zh)) {
      picked[zh] = en;
      count += 1;
    }
  }
  return count ? picked : null;
}

/**
 * Shared transport-agnostic wiki dispatcher for `/api/agent/wiki`, MCP `wiki_lookup`,
 * and DSH `dota2ai_wiki_lookup`.
 */
export function dispatchWikiQuery(args = {}, opts = {}) {
  const mode = String(args.mode ?? '').trim().toLowerCase();
  const query = typeof args.query === 'string' ? args.query.trim() : typeof args.q === 'string' ? args.q.trim() : '';
  const hero = args.hero != null && String(args.hero).trim() ? String(args.hero).trim() : null;
  const ability = args.ability != null && String(args.ability).trim() ? String(args.ability).trim() : null;
  const item = args.item != null && String(args.item).trim() ? String(args.item).trim() : null;
  const table = args.table != null && String(args.table).trim()
    ? String(args.table).trim()
    : args.id != null && String(args.id).trim() && mode === 'table' ? String(args.id).trim() : null;
  const limit = args.limit != null ? Number(args.limit) : undefined;
  const offset = args.offset != null ? Number(args.offset) : undefined;
  const type = typeof args.type === 'string' && ['all', 'mechanic', 'hero', 'item'].includes(args.type) ? args.type : 'all';

  if (mode === 'list') {
    const scope = typeof args.scope === 'string' && ['categories', 'mechanisms', 'heroes', 'items'].includes(args.scope) ? args.scope : 'categories';
    return wikiList({ scope }, opts);
  }
  if (mode === 'table' || (!mode && table)) {
    return wikiTable({
      id: table,
      hero: hero && hero.toLowerCase() !== 'all' ? hero : null,
      heroes: Array.isArray(args.heroes) ? args.heroes : null,
      ability,
      offset,
      limit,
    }, opts);
  }
  if (mode === 'hero' || (!mode && hero && !query && !item)) {
    return wikiHero({ hero, ability, detail: args.detail === 'full' ? 'full' : null }, opts);
  }
  if (mode === 'item' || (!mode && item && !query)) {
    return wikiItem({ item }, opts);
  }
  if (mode === 'mechanic') {
    return wikiMechanic({ name: query || args.name, includeTables: Boolean(args.tables), maxChars: args.maxChars, offset }, opts);
  }
  if (mode === 'search') {
    return wikiSearch({ query, type, limit }, opts);
  }
  // Auto-dispatch when `mode` is omitted (used by review agent's `reference_lookup({ kind: 'wiki', ... })`):
  // Try exact mechanic first; if not found, return L1 progressive search hits across mechanics/heroes/items.
  if (query) {
    const mech = wikiMechanic({ name: query, maxChars: 22000, offset }, opts);
    if (!mech.error) return mech;
    return wikiSearch({ query, type: 'all', limit: 10 }, opts);
  }
  return wikiList({ scope: 'categories' }, opts);
}

/**
 * Review & chat agent handler for `reference_lookup({ kind: 'wiki', ... })`.
 */
export function wikiLookup(trace, args = {}, ctx = {}) {
  const lang = ctx.lang === 'zh' ? 'zh' : ctx.lang === 'ru' ? 'ru' : 'en';
  const pg = trace ? patchForGame(trace.match_id, ctx.match) : { exact: false, name: null, reason: 'no_match_context' };
  const gamePatch = pg.exact ? pg.name : null;

  // For table queries in a match review without an explicit hero filter, narrow large tables
  // (>30 rows) to the 10 heroes of THIS match unless the caller passes `hero: "all"`.
  const tableId = args.table != null && String(args.table).trim() ? String(args.table).trim() : null;
  const rawOffset = args.offset != null ? Number(args.offset) : 0;
  const offset = Number.isFinite(rawOffset) && rawOffset >= 0 ? Math.floor(rawOffset) : 0;
  let raw;
  if (tableId) {
    const matchHeroes = Array.isArray(trace?.heroes) ? trace.heroes.map((h) => h.key).filter(Boolean) : [];
    const wantAll = typeof args.hero === 'string' && args.hero.trim().toLowerCase() === 'all';
    if (!args.hero && matchHeroes.length) {
      const fullProbe = wikiTable({ id: tableId, limit: 1 }, ctx.wikiOpts);
      if (!fullProbe.error && (fullProbe.total_rows ?? 0) > 30) {
        raw = wikiTable({ id: tableId, heroes: matchHeroes, ability: args.ability ?? null, offset, limit: 60 }, ctx.wikiOpts);
        raw.match_filtered = true;
        raw.filter_hint = 'Filtered to the 10 heroes in this match; pass hero="all" for the complete table.';
      } else {
        raw = wikiTable({ id: tableId, ability: args.ability ?? null, offset, limit: 60 }, ctx.wikiOpts);
      }
    } else {
      raw = wikiTable({
        id: tableId,
        hero: wantAll ? null : args.hero ?? null,
        ability: args.ability ?? null,
        offset,
        limit: 60,
      }, ctx.wikiOpts);
    }
  } else {
    raw = dispatchWikiQuery({
      query: args.hero && args.query && !args.ability ? undefined : args.query,
      hero: args.hero,
      ability: args.ability ?? (args.hero && args.query ? args.query : null),
      item: args.item,
      offset,
    }, ctx.wikiOpts);
  }

  // Strip raw DB ids & wiki:mechanic: markup so agent prose never triggers key/number noise.
  const sanitized = { ...raw };
  delete sanitized.id;
  if (typeof sanitized.body === 'string') sanitized.body = stripWikiLinkMarkup(sanitized.body);

  const wikiPatch = sanitized.wiki_patch ?? null;
  const gaps = [];
  if (!gamePatch) {
    gaps.push({
      topic: 'wiki_patch',
      reason: `this game's patch is not established (${pg.reason ?? 'unknown'}); wiki rules are of ${wikiPatch ?? 'unknown'} — verify patch-specific stats via reference_lookup (abilities/item)`,
    });
  } else if (wikiPatch && gamePatch !== wikiPatch) {
    gaps.push({
      topic: 'wiki_patch',
      reason: `wiki rules are of ${wikiPatch} while this game was on ${gamePatch}; verify patch-specific numbers and recipes via reference_lookup (abilities/item)`,
    });
  }

  const glossary = lang === 'zh' ? null : selectGlossary(sanitized, wikiGlossary(ctx.wikiOpts));
  return {
    ...sanitized,
    background_only: true,
    source: sanitized.url ?? 'https://wiki.dota2.com.cn',
    game_patch: gamePatch,
    ...(gaps.length ? { gaps } : {}),
    ...(glossary ? { en_glossary: glossary } : {}),
    note: lang === 'zh'
      ? '刀塔百科机制参考（非本局录像数据，不可作为录像证据 ref 引用；具体数值与合成以本局版本的 reference_lookup abilities/item 为准）。'
      : lang === 'ru'
        ? 'Справочник механик Dota 2 Wiki (только фон; не цитировать как ref реплея и не выдавать числа из вики за факты матча). Переводите китайский текст механик на естественный русский язык, опираясь на en_glossary — НИКОГДА не вставляйте китайские иероглифы в русский разбор. Проверяйте значения конкретного патча через reference_lookup (abilities/item).'
        : 'Dota 2 Wiki mechanics reference (background only; never cite as a replay ref and never quote wiki numbers as match facts). Translate Chinese mechanics text into natural English using en_glossary — NEVER include Chinese characters in your English review. Verify patch-specific stats via reference_lookup (abilities/item).',
  };
}
