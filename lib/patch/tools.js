/**
 * Lookup tools of the patch advisor: what the current patch changed (Valve's
 * notes, quoted) and how every hero's public win rate and pick rate moved
 * (STRATZ, before and since the patch). Pure: (args, ctx) → JSON, from the
 * committed snapshots in ./data.js. `ctx.lang` picks the language of names
 * and of the quoted notes (Valve publishes both).
 *
 * Tools report; they do not judge. A number the data cannot give is null and
 * what the data does not cover is listed under `gaps` — unknown, not false.
 */
import {
  BRACKET_NAME, META_SOURCE, PATCH, PATCH_BRACKETS, allHeroMeta, bracketOf, creepNotes, findHero, findNotedItem, generalNotes, heroMeta, heroNotes, notedHeroes, notedItems, notesRevision,
} from './data.js';
import { decorateWikiForLang, dispatchWikiQuery, stripWikiLinkMarkup } from '../agent/wikiLookup.js';
import { kbArticleFreshness } from '../data/kb/query.js';
import { conflictsForWikiResult, sanitizeKbPayloadForLang } from '../data/kb/dispatch.js';
import { loadDataJson } from '../data/jsonLoader.js';

let _bySlug = null;
const bySlug = () => (_bySlug ??= new Map(
  Object.entries(loadDataJson('reference/data/names.json').heroes ?? {}).map(([id, h]) => [h.slug, { id: Number(id), ...h }]),
));

const L = (ctx) => (ctx?.lang === 'zh' ? 'zh' : ctx?.lang === 'ru' ? 'ru' : ctx?.lang === 'es' ? 'es' : 'en');
const NL = (lang) => (lang === 'zh' ? 'zh' : 'en');
const fail = (error, extra = {}) => ({ error, ...extra });
const MAX_MOVERS = 15;
const MAX_HITS = 40;
/** The numbers' windows, and which patch they are around: the committed STRATZ snapshot's, which can be older than the notes. */
const windows = () => ({ numbers_patch: META_SOURCE.patch, before_the_patch: META_SOURCE.before, since_the_patch: META_SOURCE.after });
const META_NOTE = 'Public matches, not filtered by game mode. pick_rate is the share of matches the hero was in. A change since the patch is not proof of a cause: every hero, the items and the map changed at once.';
const META_GAPS = [
  { topic: 'cause_of_a_change', reason: 'a_before_and_after_comparison_does_not_say_why' },
  { topic: 'item_win_rates_and_purchase_rates', reason: 'not_in_data' },
  { topic: 'professional_matches', reason: 'public_matches_only' },
];
/** META_GAPS, plus — when the notes have moved on to a newer major patch than the numbers — that the numbers are not this patch's. */
const metaGaps = () => (META_SOURCE.patch === PATCH.major ? META_GAPS : [{ topic: 'numbers_for_the_current_patch', reason: `the_numbers_are_from_patch_${META_SOURCE.patch}_not_${PATCH.major}` }, ...META_GAPS]);
const RULE = 'win_rate is "rose" or "fell" when the two windows are at least 1 point and two standard errors apart; pick_rate when it changed by at least 10% of what it was; a hero with under 1000 games in a window has no rate';

/** A hero's notes in one language: [{ about, ability?, name?, lines: [text] }]. */
function notesOf(slug, lang) {
  const nl = NL(lang);
  return (heroNotes(slug) ?? []).map((p) => ({
    about: p.unit && p.about === 'ability' ? 'ability_of_a_unit_of_the_hero' : p.about === 'unit' ? 'a_unit_of_the_hero' : p.about,
    ...(p.key ? { ability: p.key, name: p.name[nl] } : {}),
    ...(p.patch ? { patch: p.patch } : {}),
    lines: p.lines.map((x) => x[nl]),
  }));
}
const heroRow = (m, lang) => ({ hero: m.slug, name: bySlug().get(m.slug)?.[NL(lang)] ?? m.slug, win_rate_before: m.win_rate_before, win_rate_after: m.win_rate_after, win_rate_change_in_points: m.win_rate_change_in_points, pick_rate_before: m.pick_rate_before, pick_rate_after: m.pick_rate_after, pick_rate_times: m.pick_rate_times });

/** Heroes ordered by how far a rate moved, the ones the rule calls a move only. */
function movers(bracket, by, direction, limit) {
  const all = allHeroMeta(bracket);
  const verdict = by === 'pick_rate' ? 'pick_rate' : 'win_rate';
  const size = by === 'pick_rate' ? (m) => m.pick_rate_times : (m) => m.win_rate_change_in_points;
  const want = direction === 'down' ? 'fell' : 'rose';
  const hit = all.filter((m) => m[verdict] === want).sort((a, b) => (direction === 'down' ? size(a) - size(b) : size(b) - size(a)));
  return { total: hit.length, list: hit.slice(0, limit) };
}

export function patchOverview(_args = {}, ctx = {}) {
  const lang = L(ctx);
  const nl = NL(lang);
  const items = notedItems();
  const top = (by, direction) => movers('all', by, direction, 5).list.map((m) => heroRow(m, lang));
  return {
    ref: 'patch',
    patch: PATCH.version, major_patch: PATCH.major, released: PATCH.released, notes: PATCH.url,
    // The major patch and each letter update after it, oldest first: the notes are all of them.
    releases: PATCH.releases,
    general_sections: generalNotes().map((g) => ({ section: g.title[nl], ...(g.patch ? { patch: g.patch } : {}), changes: g.lines.filter((x) => !x.sub).length })),
    heroes_changed: notedHeroes().length,
    items_changed: items.filter((i) => !i.neutral).length, neutral_items_changed: items.filter((i) => i.neutral).length,
    // Valve's own label on the entry ("New Item", "Returning Item"), for the items of the shop.
    labelled_items: items.filter((i) => i.tag && !i.neutral).map((i) => ({ item: i.key, name: i.name[nl], label: i.tag[nl] })),
    neutral_creeps_changed: creepNotes().length,
    numbers: { source: META_SOURCE.source, bracket: BRACKET_NAME.all[lang], ...windows(), matches: { before_the_patch: META_SOURCE.games.all[0], since_the_patch: META_SOURCE.games.all[1] } },
    // The five largest moves each way over all brackets; meta_movers gives more, and per bracket.
    win_rate_rose_most: top('win_rate', 'up'), win_rate_fell_most: top('win_rate', 'down'),
    pick_rate_rose_most: top('pick_rate', 'up'), pick_rate_fell_most: top('pick_rate', 'down'),
    rule: RULE, note: META_NOTE, gaps: metaGaps(),
  };
}

export function heroPatch(args = {}, ctx = {}) {
  const lang = L(ctx);
  const nl = NL(lang);
  const hero = findHero(args.hero);
  if (!hero) return fail('unknown_hero');
  const bracket = args.bracket == null ? 'all' : bracketOf(args.bracket);
  if (!bracket) return fail('unknown_bracket', { brackets: PATCH_BRACKETS });
  const notes = notesOf(hero.slug, lang);
  const m = heroMeta(hero.id, bracket);
  // The same hero in every bracket, one map per measure: a change can be one bracket's only.
  const per = (f) => Object.fromEntries(PATCH_BRACKETS.map((b) => { const x = heroMeta(hero.id, b); return [b, x ? f(x) : null]; }));
  return {
    ref: `hero_patch:${hero.slug}${bracket === 'all' ? '' : `:${bracket}`}`,
    hero: hero.slug, name: hero[nl], patch: PATCH.version,
    // Valve's notes for the hero, quoted. An empty list means the patch notes do not list this hero.
    notes, notes_lines_total: notes.reduce((a, p) => a + p.lines.length, 0), notes_source: PATCH.notes_source,
    bracket, bracket_name: BRACKET_NAME[bracket][lang], ...windows(),
    ...(m ?? { games_before: null, games_after: null, win_rate: null, pick_rate: null }),
    // What to call each bracket of the maps below, in the reader's language: the keys are not names.
    bracket_names: Object.fromEntries(PATCH_BRACKETS.map((b) => [b, BRACKET_NAME[b][lang]])),
    win_rate_change_in_points_by_bracket: per((x) => x.win_rate_change_in_points),
    win_rate_after_by_bracket: per((x) => x.win_rate_after),
    pick_rate_after_by_bracket: per((x) => x.pick_rate_after),
    rule: RULE, numbers_source: META_SOURCE.source, note: META_NOTE,
    gaps: [...(m ? [] : [{ topic: 'hero_numbers', reason: 'hero_not_in_the_data' }]), ...(notes.length ? [] : [{ topic: 'hero_notes', reason: 'the_patch_notes_do_not_list_this_hero' }]), ...metaGaps()],
  };
}

export function metaMovers(args = {}, ctx = {}) {
  const lang = L(ctx);
  const by = args.by === 'pick_rate' ? 'pick_rate' : args.by == null || args.by === 'win_rate' ? 'win_rate' : null;
  const direction = args.direction === 'down' ? 'down' : args.direction == null || args.direction === 'up' ? 'up' : null;
  if (!by || !direction) return fail('invalid_arguments', { by: ['win_rate', 'pick_rate'], direction: ['up', 'down'] });
  const bracket = args.bracket == null ? 'all' : bracketOf(args.bracket);
  if (!bracket) return fail('unknown_bracket', { brackets: PATCH_BRACKETS });
  const limit = Math.min(MAX_MOVERS, Math.max(1, Math.round(Number(args.limit)) || 10));
  const { total, list } = movers(bracket, by, direction, limit);
  return {
    ref: `movers:${by}:${direction}:${bracket}`,
    patch: PATCH.version, by, direction, bracket, bracket_name: BRACKET_NAME[bracket][lang], ...windows(),
    // How many heroes the rule calls a move this way in this bracket; the list is the largest of them.
    heroes_total: total,
    heroes: list.map((m) => ({ ...heroRow(m, lang), games_after: m.games_after, changed_in_the_notes: (heroNotes(m.slug) ?? []).length > 0 })),
    rule: RULE, numbers_source: META_SOURCE.source, note: META_NOTE, gaps: metaGaps(),
  };
}

export function itemPatch(args = {}, ctx = {}) {
  const nl = NL(L(ctx));
  const item = findNotedItem(args.item);
  if (!item) return fail('item_not_in_the_patch_notes', { detail: 'Only items the notes of this patch mention can be looked up; search_notes finds lines by their words.' });
  return {
    ref: `item_patch:${item.key}`,
    item: item.key, name: item.name[nl], patch: PATCH.version,
    ...(item.tag ? { label: item.tag[nl] } : {}), ...(item.neutral ? { neutral_item: true } : {}),
    notes: item.lines.map((x) => x[nl]),
    // Letter updates after the major patch, in order: a later line replaces an earlier one it contradicts.
    ...(item.updates?.length ? { updates: item.updates.map((u) => ({ patch: u.patch, notes: u.lines.map((x) => x[nl]) })) } : {}),
    notes_source: PATCH.notes_source,
    gaps: [{ topic: 'item_win_rates_and_purchase_rates', reason: 'not_in_data' }],
  };
}

export function generalChanges(args = {}, ctx = {}) {
  const nl = NL(L(ctx));
  const q = typeof args.section === 'string' ? args.section.trim().toLowerCase() : '';
  const all = generalNotes();
  const picked = q ? all.filter((g) => g.title.en.toLowerCase().includes(q) || g.title.zh.includes(args.section.trim())) : all;
  if (!picked.length) return fail('unknown_section', { sections: all.map((g) => g.title[nl]) });
  return {
    ref: 'general_changes', patch: PATCH.version,
    // A line with `heading` opens a group inside its section; the others are changes, quoted.
    sections: picked.map((g) => ({ section: g.title[nl], ...(g.patch ? { patch: g.patch } : {}), lines: g.lines.map((x) => (x.sub ? { heading: x[nl] } : x[nl])) })),
    notes_source: PATCH.notes_source,
  };
}

/** Every line of the notes with where it stands, for searching. Built once per set of notes. */
let INDEX = null;
let INDEX_REV = -1;
function index() {
  if (INDEX && INDEX_REV === notesRevision()) return INDEX;
  const out = [];
  const from = (patch) => (patch ? { patch } : {});
  for (const g of generalNotes()) for (const x of g.lines) if (!x.sub) out.push({ in: 'general', where: g.title, ...from(g.patch), line: x });
  for (const slug of notedHeroes()) for (const p of heroNotes(slug)) for (const x of p.lines) out.push({ in: 'hero', hero: slug, ...(p.name ? { ability: p.name } : {}), ...from(p.patch), line: x });
  for (const i of notedItems()) {
    for (const x of i.lines) out.push({ in: i.neutral ? 'neutral_item' : 'item', item: i.key, where: i.name, line: x });
    for (const u of i.updates ?? []) for (const x of u.lines) out.push({ in: i.neutral ? 'neutral_item' : 'item', item: i.key, where: i.name, patch: u.patch, line: x });
  }
  for (const c of creepNotes()) for (const x of c.lines) out.push({ in: 'neutral_creep', where: c.name, ...from(c.patch), line: x });
  INDEX = out;
  INDEX_REV = notesRevision();
  return out;
}

export function searchNotes(args = {}, ctx = {}) {
  const nl = NL(L(ctx));
  const raw = typeof args.query === 'string' ? args.query.trim() : '';
  if (raw.length < 2) return fail('query_too_short');
  // Every word must be in the line, in either language: the notes are searched as Valve wrote them.
  const words = raw.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6);
  const scope = ['general', 'hero', 'item', 'neutral_item', 'neutral_creep'].includes(args.in) ? args.in : null;
  const hits = index().filter((r) => (!scope || r.in === scope) && words.every((w) => r.line.en.toLowerCase().includes(w) || r.line.zh.toLowerCase().includes(w)));
  return {
    ref: 'search', patch: PATCH.version, query: raw, ...(scope ? { in: scope } : {}),
    lines_total: hits.length,
    lines: hits.slice(0, MAX_HITS).map((r) => ({
      in: r.in,
      ...(r.hero ? { hero: r.hero, name: bySlug().get(r.hero)?.[nl] ?? r.hero } : {}),
      ...(r.ability ? { ability: r.ability[nl] } : {}),
      ...(r.item ? { item: r.item } : {}),
      ...(r.where ? { where: r.where[nl] } : {}),
      ...(r.patch ? { patch: r.patch } : {}),
      line: r.line[nl],
    })),
    ...(hits.length === 0
      ? {
          hint: scope
            ? `No lines matched in "${scope}". Retry without "in" to search all patch sections, use fewer or shorter Valve terms (every word must appear on the same line), or check hero_patch, item_patch, general_changes, or wiki_lookup.`
            : 'No lines matched. Every word in query must appear on the same patch-note line — retry with fewer or shorter Valve terms (English or Chinese), or check hero_patch, item_patch, general_changes, or wiki_lookup.',
        }
      : {}),
    ...(hits.length > MAX_HITS ? { truncated: `the first ${MAX_HITS} of ${hits.length}; narrow the query or set "in"` } : {}),
    notes_source: PATCH.notes_source,
  };
}

/** True only when the wiki snapshot patch exactly matches the active Patch Advisor release. */
function wikiMatchesCurrentPatch(wikiPatch, patch = PATCH) {
  if (typeof wikiPatch !== 'string' || !wikiPatch.trim()) return false;
  const wp = wikiPatch.trim().toLowerCase();
  const current = String(patch?.version ?? '').trim().toLowerCase();
  return Boolean(current && wp === current);
}

export function wikiPatchLookup(args = {}, ctx = {}) {
  const lang = L(ctx);
  const raw = dispatchWikiQuery({ ...args, lang }, ctx?.wikiOpts);
  if (!raw || raw.error) return raw ?? fail('wiki_lookup_failed');

  // Strip raw DB ids & wiki:mechanic: markup so advisor prose never triggers key/number noise.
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
  if (typeof sanitized.mechanic_summary?.body_preview === 'string') {
    sanitized.mechanic_summary = { ...sanitized.mechanic_summary, body_preview: stripWikiLinkMarkup(sanitized.mechanic_summary.body_preview) };
  }
  if (typeof sanitized.related_mechanic?.body_preview === 'string') {
    sanitized.related_mechanic = { ...sanitized.related_mechanic, body_preview: stripWikiLinkMarkup(sanitized.related_mechanic.body_preview) };
  }

  const decorated = (lang === 'en' || lang === 'ru' || lang === 'es') && !sanitized.en_glossary && !sanitized.ru_glossary && !sanitized.es_glossary
    ? decorateWikiForLang(sanitized, lang, ctx?.wikiOpts)
    : sanitized;

  const wikiPatch = decorated.wiki_patch ?? null;
  const patchMatched = wikiMatchesCurrentPatch(wikiPatch, PATCH);
  const gaps = Array.isArray(decorated.gaps) ? [...decorated.gaps] : [];

  const majorReleaseDate = PATCH.releases?.[0]?.released ?? PATCH.released ?? null;
  let articleFreshness = null;
  if (decorated.kind === 'mechanic' || typeof decorated.updated === 'string') {
    articleFreshness = kbArticleFreshness(decorated.updated, majorReleaseDate, { mechanism: decorated.name ?? null, opts: ctx?.kbOpts });
    if (articleFreshness === 'stale_unverified') {
      gaps.push({
        topic: 'wiki_freshness',
        reason: 'wiki_article_predates_patch',
        ...(decorated.updated ? { article_updated: decorated.updated } : {}),
      });
    }
  }

  const wikiConflicts = conflictsForWikiResult(decorated, ctx?.kbOpts);
  if (wikiConflicts.length) {
    gaps.push({
      topic: 'wiki_kb_conflict',
      reason: `wiki article has ${wikiConflicts.length} known pre-patch contradiction(s) overridden in patch-verified KB`,
    });
  }
  if (decorated.upstream_empty === true) {
    gaps.push({ topic: 'wiki_table', reason: 'upstream_wiki_table_empty_unknown_not_none' });
  }
  if (decorated.incomplete_upstream === true) {
    gaps.push({ topic: 'wiki_table', reason: 'upstream_wiki_table_incomplete_use_interact' });
  }
  if (!patchMatched) {
    gaps.push({
      topic: 'wiki_patch',
      reason: wikiPatch
        ? `wiki_snapshot_is_from_patch_${wikiPatch}_not_current_${PATCH.version}`
        : `wiki_snapshot_patch_unknown_for_current_${PATCH.version}`,
    });
  }

  const baseNote = lang === 'zh'
    ? '刀塔百科机制与公式参考：版本改动明细以 Valve 官方更新日志（hero_patch/item_patch/general_changes）为准，胜率与出场率以 STRATZ 数据（patch_overview/meta_movers）为准。'
    : lang === 'ru'
      ? 'Справочник механик и формул Dota 2 Wiki: официальные патчноуты Valve (hero_patch/item_patch/general_changes) имеют приоритет по изменениям патча, а статистика STRATZ (patch_overview/meta_movers) — по винрейту и пикрейту. Переводите китайский текст механик на естественный русский язык с опорой на ru_glossary/en_glossary — НИКОГДА не оставляйте китайские иероглифы или китайскую пунктуацию в ответе.'
      : lang === 'es'
        ? 'Referencia de mecánicas y fórmulas de Dota 2 Wiki: las notas oficiales de Valve (hero_patch/item_patch/general_changes) prevalecen para los cambios del parche, y las estadísticas de STRATZ (patch_overview/meta_movers) para tasas de victoria y selección. Traduce el texto de mecánicas en chino a español natural usando es_glossary/en_glossary — NUNCA dejes caracteres ni puntuación china en tu respuesta.'
        : 'Dota 2 Wiki mechanics and formula reference: Valve patch notes (hero_patch/item_patch/general_changes) take precedence for patch diffs, and STRATZ stats (patch_overview/meta_movers) take precedence for win/pick rates. Translate Chinese mechanics text cleanly into natural English using en_glossary — NEVER leave Chinese characters or Chinese punctuation in your reply.';
  const note = decorated.note ? `${decorated.note} ${baseNote}` : baseNote;
  const forceBackgroundOnly = !patchMatched || articleFreshness === 'stale_unverified' || wikiConflicts.length > 0;

  return {
    ...decorated,
    ...(articleFreshness ? { freshness: articleFreshness } : {}),
    ...(wikiConflicts.length ? { kb_conflicts: lang === 'zh' ? wikiConflicts : sanitizeKbPayloadForLang(wikiConflicts, lang) } : {}),
    source: decorated.url ?? 'https://wiki.dota2.com.cn',
    patch: PATCH.version,
    // Omit background_only only when wiki_patch matches the active release AND the article is not stale_unverified,
    // so stale 2024 wiki numbers never enter PatchAdvisor's verified pool.
    ...(forceBackgroundOnly ? { background_only: true } : {}),
    ...(gaps.length ? { gaps } : {}),
    note,
  };
}

const HERO = { type: 'string', description: 'A hero: engine key ("antimage"), English or Chinese name.' };
const BRACKET = { type: 'string', enum: [...PATCH_BRACKETS], description: 'Rank bracket: all (default), hg Herald–Guardian, ca Crusader–Archon, la Legend–Ancient, di Divine–Immortal.' };

/** @type {{ name: string, description: string, input_schema: object, run: (args?: any, ctx?: any) => any }[]} */
export const PATCH_TOOLS = [
  {
    name: 'patch_overview',
    description: 'The current patch at a glance: version and date, how many heroes and items the notes change, the items Valve labels new or returning, the days the numbers cover, and the five heroes whose public win rate and pick rate rose and fell most since the patch. Start here for "what changed" or "who is strong now".',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
    run: patchOverview,
  },
  {
    name: 'hero_patch',
    description: "One hero in this patch: Valve's notes for the hero, quoted line by line (stats, each ability, talents), next to the hero's public win rate and pick rate before and since the patch, in one bracket and across all of them. Look here before saying anything about a hero.",
    input_schema: { type: 'object', properties: { hero: HERO, bracket: BRACKET }, required: ['hero'], additionalProperties: false },
    run: heroPatch,
  },
  {
    name: 'meta_movers',
    description: 'The heroes whose public win rate or pick rate moved most since the patch, up or down, in one bracket: before and after, the change, and whether the notes change the hero at all. Up to 15.',
    input_schema: { type: 'object', properties: { by: { type: 'string', enum: ['win_rate', 'pick_rate'] }, direction: { type: 'string', enum: ['up', 'down'] }, bracket: BRACKET, limit: { type: 'integer', minimum: 1, maximum: MAX_MOVERS } }, additionalProperties: false },
    run: metaMovers,
  },
  {
    name: 'item_patch',
    description: "Valve's notes for one item in this patch, quoted: a new item's recipe and effects, or what changed on an existing one. Only items the notes mention. There are no win or purchase rates for items.",
    input_schema: { type: 'object', properties: { item: { type: 'string', description: 'An item: key ("skypiercer"), English or Chinese name.' } }, required: ['item'], additionalProperties: false },
    run: itemPatch,
  },
  {
    name: 'general_changes',
    description: "The patch's general changes, quoted: global mechanics (hero stats, gold and experience, damage rules), lane creeps, towers and bases, map objectives (Roshan, Tormentor), terrain. Without `section`, all of them.",
    input_schema: { type: 'object', properties: { section: { type: 'string', description: 'Part of a section title, e.g. "Map Objectives".' } }, additionalProperties: false },
    run: generalChanges,
  },
  {
    name: 'search_notes',
    description: 'Find lines of the patch notes by their words (every word must be in the line; English or Chinese): which heroes had a stun shortened, where "Spell Amplification" changed, every line that mentions Roshan. Returns the lines with the hero, ability or item they belong to. `in` narrows it to general, hero, item, neutral_item or neutral_creep.',
    input_schema: { type: 'object', properties: { query: { type: 'string' }, in: { type: 'string', enum: ['general', 'hero', 'item', 'neutral_item', 'neutral_creep'] } }, required: ['query'], additionalProperties: false },
    run: searchNotes,
  },
  {
    name: 'wiki_lookup',
    description: 'Dota 2 Wiki mechanics, formulas, dispel/BKB/Break/illusion/damage-order rules, item and hero edge cases, and cross-hero interaction matrices (including new/changed patch items like Skypiercer, Caduceus, Consecrated Wraps, Starforge, and Item Potency). Valve notes remain authoritative for patch diffs and STRATZ for win/pick rates.',
    input_schema: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['search', 'mechanic', 'hero', 'item', 'table', 'list', 'interact'], description: 'Query mode: search, mechanic, hero, item, table, list, or interact.' },
        query: { type: 'string', description: 'Mechanic name, search query, or interaction topic (English, Chinese, Russian, or Spanish).' },
        section: { type: 'string', description: 'Optional section heading (from a mechanic article\'s toc) to read one section.' },
        hero: HERO,
        heroes: { type: 'array', items: { type: 'string' }, description: 'Hero keys or names for mode="interact" or mode="table" filtering.' },
        ability: { type: 'string', description: 'Ability key or name (for mode="hero" drill-down or mode="table" filter).' },
        item: { type: 'string', description: 'An item: key ("consecrated_wraps"), English or Chinese name.' },
        include_items: { type: 'boolean', description: 'Include item interactions alongside hero filters in mode="interact".' },
        items: { type: 'array', items: { type: 'string' }, description: 'Item keys or names for mode="interact".' },
        topics: { type: 'array', items: { type: 'string' }, description: 'Interaction topic filters for mode="interact".' },
        table: { type: 'string', description: 'Embedded wiki table id (for mode="table").' },
        tables: { type: 'boolean', description: 'Include embedded tables in mode="mechanic".' },
        detail: { type: 'string', enum: ['brief', 'full'], description: 'Detail level for mode="hero" or mode="interact".' },
        type: { type: 'string', enum: ['all', 'mechanic', 'hero', 'item', 'table', 'formula'], description: 'Search filter for mode="search".' },
        scope: { type: 'string', enum: ['categories', 'mechanisms', 'heroes', 'items'], description: 'Browse scope for mode="list".' },
        limit: { type: 'integer', minimum: 1, maximum: 60, description: 'Maximum results or table rows.' },
        offset: { type: 'integer', minimum: 0, description: 'Pagination offset for long mechanics or tables.' },
      },
      additionalProperties: false,
    },
    run: wikiPatchLookup,
  },
];

/** Run a tool by name. Unknown names and thrown errors come back as `{ error }`, never an exception. */
export function runPatchTool(name, args = {}, ctx = {}) {
  const tool = PATCH_TOOLS.find((t) => t.name === name);
  if (!tool) return fail('unknown_tool', { tools: PATCH_TOOLS.map((t) => t.name) });
  try { return { tool: name, ...tool.run(args ?? {}, ctx) }; } catch { return fail('tool_failed', { tool: name }); }
}
