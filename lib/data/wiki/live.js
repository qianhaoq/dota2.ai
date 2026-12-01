/**
 * Optional live-refresh & single-entry real-time lookup helpers for CLI (`dota2ai wiki sync`
 * and `--live`) and optional background SWR cache warming.
 *
 * NEVER called synchronously inside the review agent loop — the review agent always reads
 * deterministic local snapshots via `lib/data/wiki/query.js`.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildWikiSnapshot,
  DATAFEED_ORIGIN,
  destroyWikiAgent,
  fetchAllTags,
  fetchJson,
  htmlToLosslessMarkdown,
  loadEnglishAbilityNames,
  normalizeWikiAbility,
  normalizeWikiItem,
  WIKI_ORIGIN,
} from './sync.js';
import { clearWikiCache, defaultUserCacheDir, matchMarkdownSection, parseMarkdownSections, resolveWikiDataDir, wikiHero, wikiItem, wikiMechanic } from './query.js';

/**
 * Sync the latest wiki snapshot from wiki.dota2.com.cn into the local user cache directory
 * (`~/.dota2ai/wiki-cache/` or `--out`), preserving bundled formula transcriptions.
 */
export async function syncWikiCache({ outDir = null, force = false, log = () => {}, env = process.env } = {}) {
  const targetDir = outDir || defaultUserCacheDir(env);
  if (!targetDir) throw new Error('Unable to determine local wiki cache directory');
  const resolved = resolveWikiDataDir({ env });
  const bundledFormulas = resolved ? join(resolved.dir, 'formulas.json') : null;
  try {
    const res = await buildWikiSnapshot({
      outDir: targetDir,
      formulasPath: bundledFormulas && existsSync(bundledFormulas) ? bundledFormulas : null,
      extraAbilityDirs: resolved ? [resolved.dir] : [],
      force,
      log,
    });
    clearWikiCache();
    return { ...res, cache_dir: targetDir };
  } finally {
    destroyWikiAgent();
  }
}

/**
 * Single-entry live lookup for CLI `--live` mode (short timeout, automatic fallback to local snapshot).
 * Does NOT destroy the shared keep-alive agent so concurrent live requests are never aborted.
 *
 * @param {{
 *   mode?: string,
 *   name?: string | null,
 *   hero?: string | number | null,
 *   ability?: string | null,
 *   item?: string | null,
 *   includeTables?: boolean,
 *   detail?: string | null,
 *   offset?: number,
 *   maxChars?: number,
 *   section?: string | null,
 *   env?: NodeJS.ProcessEnv,
 *   opts?: object,
 *   fetchJsonImpl?: (url: string, opts?: object) => Promise<any>,
 * }} [params]
 */
export async function fetchLiveWikiEntry({
  mode,
  name,
  hero,
  ability,
  item,
  includeTables = false,
  detail = null,
  offset = 0,
  maxChars = 22000,
  section = '',
  env = process.env,
  opts = {},
  fetchJsonImpl = fetchJson,
} = {}) {
  const effectiveOpts = { env, ...opts };
  const sectionQuery = typeof section === 'string' ? section.trim() : '';
  const fallback = () => {
    if (mode === 'mechanic') return wikiMechanic({ name, includeTables, offset, maxChars, section: sectionQuery }, effectiveOpts);
    if (mode === 'hero') return wikiHero({ hero, ability, detail }, effectiveOpts);
    if (mode === 'item') return wikiItem({ item }, effectiveOpts);
    return { error: 'unsupported_live_mode', mode };
  };

  try {
    const resolved = resolveWikiDataDir(effectiveOpts);
    const formulasPath = resolved ? join(resolved.dir, 'formulas.json') : null;
    const formulasOverlay = formulasPath && existsSync(formulasPath)
      ? JSON.parse(readFileSync(formulasPath, 'utf8')).images ?? {}
      : {};
    const [{ tagMap, iconToTag }, cfgResp] = await Promise.all([
      fetchAllTags({ fetchJsonImpl }),
      fetchJsonImpl(`${WIKI_ORIGIN}/apg/config/list`, { timeoutMs: 5000, retries: 2 }),
    ]);
    const wikiPatch = String((cfgResp?.data ?? []).find((x) => x.key === 'DOTA2最新版本' || x.id === 1)?.val ?? '').trim() || null;

    if (mode === 'mechanic') {
      const local = wikiMechanic({ name, includeTables, offset, maxChars, section: sectionQuery }, effectiveOpts);
      const targetName = local?.name ? local.name : name;
      const listResp = await fetchJsonImpl(`${WIKI_ORIGIN}/apg/real/mechanism/list?page=1&page_size=500`, { timeoutMs: 6000, retries: 2 });
      const hit = (listResp?.data?.list ?? []).find((m) => String(m.name ?? '').trim() === targetName);
      if (!hit) return { ...local, live_fallback: true, live_error: 'not_found_upstream' };

      const localTablesPath = resolved ? join(resolved.dir, 'tables.json') : null;
      let localTables = {};
      if (localTablesPath && existsSync(localTablesPath)) {
        try {
          localTables = JSON.parse(readFileSync(localTablesPath, 'utf8')) ?? {};
        } catch {
          localTables = {};
        }
      }
      const tableMeta = new Map(
        Object.entries(localTables).map(([tid, t]) => [
          tid,
          { name: t?.name ?? `表#${tid}`, rows: Array.isArray(t?.rows) ? t.rows.length : 0 },
        ]),
      );

      const { body: fullBody, links, tableIds } = htmlToLosslessMarkdown(hit.content, { tagMap, tableMeta, formulasOverlay, iconToTag });
      const sections = parseMarkdownSections(fullBody);
      const toc = sections.length
        ? sections.map(({ level, title, chars }) => ({ level, title, chars }))
        : null;
      let selectedSection = null;
      let targetBody = fullBody;
      if (sectionQuery) {
        const matched = matchMarkdownSection(sections, sectionQuery);
        if (!matched) {
          return {
            error: 'section_not_found',
            kind: 'mechanic',
            name: hit.name,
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
      const tables = tableIds.map((id) => {
        const tm = tableMeta.get(id);
        return {
          id,
          name: tm?.name ?? `表#${id}`,
          ...(tm ? { rows: tm.rows, ...(tm.rows === 0 ? { upstream_empty: true } : {}) } : {}),
        };
      });
      const expandedTables = includeTables && tableIds.length
        ? tableIds.map((id) => localTables[id]).filter(Boolean)
        : null;
      return {
        kind: 'mechanic',
        id: hit.id,
        name: hit.name,
        url: `${WIKI_ORIGIN}/%E6%9C%BA%E5%88%B6/${encodeURIComponent(hit.name)}`,
        wiki_patch: wikiPatch,
        source_origin: 'live',
        updated: hit.update_time ? new Date(Number(hit.update_time) * 1000).toISOString().slice(0, 10) : null,
        ...(toc ? { toc } : {}),
        ...(selectedSection ? { selected_section: selectedSection } : {}),
        body,
        ...(truncated || start > 0 ? { offset: start, total_chars: targetBody.length } : {}),
        ...(truncated ? { truncated: true, next_offset: nextOffset } : {}),
        related_links: links,
        tables,
        ...(expandedTables?.length ? { expanded_tables: expandedTables } : {}),
      };
    }

    if (mode === 'item') {
      const local = wikiItem({ item }, effectiveOpts);
      const hasLocal = Boolean(local && !local.error);
      const targetKey = hasLocal
        ? local.key
        : String(item ?? '').trim().toLowerCase().replace(/^item_/, '').replace(/[\s-]+/g, '_');
      const itResp = await fetchJsonImpl(`${WIKI_ORIGIN}/apg/item/info?name_en=${encodeURIComponent(targetKey)}`, { timeoutMs: 5000, retries: 2 });
      const it = itResp?.data;
      if (!it || !it.name_en) return { ...local, live_fallback: true, live_error: 'not_found_upstream' };
      const abIds = String(it.ability_map ?? '').split(',').map((s) => s.trim()).filter((s) => /^\d+$/.test(s));
      const enNameByKey = loadEnglishAbilityNames({ extraDirs: resolved ? [resolved.dir] : [] });
      const abilities = abIds.length
        ? ((await fetchJsonImpl(`${WIKI_ORIGIN}/apg/item/abilities?ability_ids=${abIds.join(',')}`, { timeoutMs: 5000, retries: 2 }))?.data ?? [])
            .map((ab) => normalizeWikiAbility(ab, tagMap, iconToTag, enNameByKey))
        : [];
      const normalized = normalizeWikiItem(it, {
        tagMap,
        iconToTag,
        abilities,
        recipeCost: hasLocal ? local.recipe_cost ?? null : null,
      });
      return {
        kind: 'item',
        ...normalized,
        wiki_patch: wikiPatch,
        source_origin: 'live',
      };
    }

    if (mode === 'hero') {
      const local = wikiHero({ hero, ability, detail }, effectiveOpts);
      const heroBase = !local?.error && local?.id ? local : wikiHero({ hero, detail }, effectiveOpts);
      const heroId = heroBase && !heroBase.error ? heroBase.id : null;
      if (!heroId) return { ...local, live_fallback: true, live_error: 'hero_id_unknown' };
      const df = await fetchJsonImpl(`${DATAFEED_ORIGIN}/datafeed/hero?hero_id=${heroId}`, { timeoutMs: 6000, retries: 2 });
      const h = df?.result?.heroes;
      const abIds = (h?.abilities ?? []).map((a) => a?.id).filter(Boolean);
      if (!abIds.length) return { ...local, live_fallback: true, live_error: 'no_abilities_upstream' };
      const abResp = await fetchJsonImpl(`${WIKI_ORIGIN}/apg/hero/abilities?ability_ids=${abIds.join(',')}`, { timeoutMs: 6000, retries: 2 });
      const enNameByKey = loadEnglishAbilityNames({ extraDirs: resolved ? [resolved.dir] : [] });
      const fullAbilities = (abResp?.data ?? []).map((ab) => normalizeWikiAbility(ab, tagMap, iconToTag, enNameByKey));
      if (ability) {
        const key = !local?.error ? local?.ability?.key : null;
        const rawAb = String(ability).trim().toLowerCase();
        const normAb = rawAb.replace(/['’]/g, '').replace(/[\s-]+/g, '_');
        const matched = (key && fullAbilities.find((a) => a.key === key))
          ?? fullAbilities.find((a) => a.zh === ability || (a.en && a.en.toLowerCase() === rawAb) || a.key === normAb)
          ?? fullAbilities.find((a) => a.key?.endsWith(`_${normAb}`));
        return matched
          ? {
              kind: 'hero_ability',
              id: heroBase.id,
              hero: heroBase.hero,
              zh: heroBase.zh,
              en: heroBase.en,
              attr: heroBase.attr,
              url: heroBase.url,
              wiki_patch: wikiPatch,
              source_origin: 'live',
              ability: matched,
            }
          : { ...local, live_fallback: true, live_error: 'ability_not_found_upstream' };
      }
      const outAbilities = detail === 'full'
        ? fullAbilities
        : fullAbilities.map((a) => ({
            id: a.id,
            key: a.key,
            zh: a.zh,
            ...(a.en ? { en: a.en } : {}),
            ...(a.scepter ? { scepter: a.scepter } : {}),
            ...(a.shard ? { shard: a.shard } : {}),
            ...(a.detail_tags?.length ? { detail_tags: a.detail_tags } : {}),
            ...(a.mechanisms?.length ? { mechanisms: a.mechanisms } : {}),
            notes_count: a.notes?.length ?? 0,
            ...(a.notes?.length ? { notes_preview: a.notes.slice(0, 3) } : {}),
          }));
      return {
        kind: 'hero',
        id: heroBase.id,
        hero: heroBase.hero,
        zh: heroBase.zh,
        en: heroBase.en,
        attr: heroBase.attr,
        url: heroBase.url,
        ...(heroBase.facets ? { facets: heroBase.facets } : {}),
        wiki_patch: wikiPatch,
        source_origin: 'live',
        abilities: outAbilities,
        ...(detail !== 'full' ? { drill_down_hint: 'Pass `ability` (key, English or Chinese name) to read full skill_notes and effect tags.' } : {}),
      };
    }

    return fallback();
  } catch (err) {
    return { ...fallback(), live_fallback: true, live_error: err.message };
  }
}
