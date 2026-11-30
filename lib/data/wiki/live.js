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
  normalizeWikiAbility,
  WIKI_ORIGIN,
} from './sync.js';
import { clearWikiCache, defaultUserCacheDir, resolveWikiDataDir, wikiHero, wikiItem, wikiMechanic } from './query.js';

/**
 * Sync the latest wiki snapshot from wiki.dota2.com.cn into the local user cache directory
 * (`~/.dota2ai/wiki-cache/` or `--out`), preserving bundled formula transcriptions.
 */
export async function syncWikiCache({ outDir = null, force = false, log = () => {} } = {}) {
  const targetDir = outDir || defaultUserCacheDir();
  if (!targetDir) throw new Error('Unable to determine local wiki cache directory');
  const resolved = resolveWikiDataDir();
  const bundledFormulas = resolved ? join(resolved.dir, 'formulas.json') : null;
  try {
    const res = await buildWikiSnapshot({
      outDir: targetDir,
      formulasPath: bundledFormulas && existsSync(bundledFormulas) ? bundledFormulas : null,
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
 */
export async function fetchLiveWikiEntry({ mode, name, hero, ability, item, opts = {} } = {}) {
  const fallback = () => {
    if (mode === 'mechanic') return wikiMechanic({ name }, opts);
    if (mode === 'hero') return wikiHero({ hero, ability }, opts);
    if (mode === 'item') return wikiItem({ item }, opts);
    return { error: 'unsupported_live_mode', mode };
  };

  try {
    const resolved = resolveWikiDataDir(opts);
    const formulasPath = resolved ? join(resolved.dir, 'formulas.json') : null;
    const formulasOverlay = formulasPath && existsSync(formulasPath)
      ? JSON.parse(readFileSync(formulasPath, 'utf8')).images ?? {}
      : {};
    const [{ tagMap, iconToTag }, cfgResp] = await Promise.all([
      fetchAllTags(),
      fetchJson(`${WIKI_ORIGIN}/apg/config/list`, { timeoutMs: 5000, retries: 2 }),
    ]);
    const wikiPatch = String((cfgResp?.data ?? []).find((x) => x.key === 'DOTA2最新版本' || x.id === 1)?.val ?? '').trim() || null;

    if (mode === 'mechanic') {
      const local = wikiMechanic({ name }, opts);
      const targetName = local?.name ?? name;
      const listResp = await fetchJson(`${WIKI_ORIGIN}/apg/real/mechanism/list?page=1&page_size=500`, { timeoutMs: 6000, retries: 2 });
      const hit = (listResp?.data?.list ?? []).find((m) => String(m.name ?? '').trim() === targetName);
      if (!hit) return { ...local, live_fallback: true, live_error: 'not_found_upstream' };
      const { body, links, tableIds } = htmlToLosslessMarkdown(hit.content, { tagMap, formulasOverlay, iconToTag });
      return {
        kind: 'mechanic',
        id: hit.id,
        name: hit.name,
        url: `${WIKI_ORIGIN}/%E6%9C%BA%E5%88%B6/${encodeURIComponent(hit.name)}`,
        wiki_patch: wikiPatch,
        source_origin: 'live',
        updated: hit.update_time ? new Date(Number(hit.update_time) * 1000).toISOString().slice(0, 10) : null,
        body,
        related_links: links,
        tables: tableIds.map((id) => ({ id })),
      };
    }

    if (mode === 'item') {
      const local = wikiItem({ item }, opts);
      const targetKey = local?.key ?? item;
      const itResp = await fetchJson(`${WIKI_ORIGIN}/apg/item/info?name_en=${encodeURIComponent(targetKey)}`, { timeoutMs: 5000, retries: 2 });
      const it = itResp?.data;
      if (!it || !it.name_en) return { ...local, live_fallback: true, live_error: 'not_found_upstream' };
      const abIds = String(it.ability_map ?? '').split(',').map((s) => s.trim()).filter(Boolean);
      const abilities = abIds.length
        ? ((await fetchJson(`${WIKI_ORIGIN}/apg/item/abilities?ability_ids=${abIds.join(',')}`, { timeoutMs: 5000, retries: 2 }))?.data ?? [])
            .map((ab) => normalizeWikiAbility(ab, tagMap, iconToTag))
        : [];
      return {
        ...local,
        wiki_patch: wikiPatch,
        source_origin: 'live',
        cost: Number.isFinite(Number(it.item_cost)) ? Number(it.item_cost) : local?.cost,
        ...(abilities.length ? { abilities } : {}),
      };
    }

    if (mode === 'hero') {
      const local = wikiHero({ hero, ability }, opts);
      const heroId = local?.id ?? (local?.hero ? resolveWikiDataDir(opts) && wikiHero({ hero }, opts)?.id : null);
      if (!heroId) return { ...local, live_fallback: true, live_error: 'hero_id_unknown' };
      const df = await fetchJson(`${DATAFEED_ORIGIN}/datafeed/hero?hero_id=${heroId}`, { timeoutMs: 6000, retries: 2 });
      const h = df?.result?.heroes;
      const abIds = (h?.abilities ?? []).map((a) => a?.id).filter(Boolean);
      if (!abIds.length) return { ...local, live_fallback: true, live_error: 'no_abilities_upstream' };
      const abResp = await fetchJson(`${WIKI_ORIGIN}/apg/hero/abilities?ability_ids=${abIds.join(',')}`, { timeoutMs: 6000, retries: 2 });
      const abilities = (abResp?.data ?? []).map((ab) => normalizeWikiAbility(ab, tagMap, iconToTag));
      if (ability) {
        const key = local?.ability?.key;
        const matched = abilities.find((a) => a.key === key) ?? abilities.find((a) => a.zh === ability);
        return matched
          ? { ...local, wiki_patch: wikiPatch, source_origin: 'live', ability: matched }
          : { ...local, live_fallback: true, live_error: 'ability_not_found_upstream' };
      }
      return { ...local, wiki_patch: wikiPatch, source_origin: 'live', abilities };
    }

    return fallback();
  } catch (err) {
    return { ...fallback(), live_fallback: true, live_error: err.message };
  } finally {
    destroyWikiAgent();
  }
}
