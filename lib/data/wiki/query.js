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

const ITEM_SHORT_ALIASES = Object.freeze({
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
  locket: 'holy_locket',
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
  sabatons: 'berserkers_sabatons',
  starforge: 'starforge',
  crozier: 'wizened_crozier',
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
  圣化: 'consecrated_wraps',
  胸针: 'revenants_brooch',
  英灵胸针: 'revenants_brooch',
  护足: 'berserkers_sabatons',
});

const fileCache = new Map();

/** Clear in-memory lazy file cache (for tests or after `syncWikiCache`). */
export function clearWikiCache() {
  fileCache.clear();
}

function readJsonFile(dir, name) {
  const full = join(dir, name);
  const key = `${dir}\0${name}`;
  let st;
  try {
    st = statSync(full, { bigint: true });
  } catch {
    fileCache.delete(key);
    return null;
  }
  const cached = fileCache.get(key);
  if (
    cached
    && cached.mtimeNs === st.mtimeNs
    && cached.ctimeNs === st.ctimeNs
    && cached.size === st.size
    && cached.ino === st.ino
  ) {
    return cached.data;
  }
  try {
    const data = JSON.parse(readFileSync(full, 'utf8'));
    fileCache.set(key, {
      mtimeNs: st.mtimeNs,
      ctimeNs: st.ctimeNs,
      size: st.size,
      ino: st.ino,
      data,
    });
    return data;
  } catch {
    fileCache.delete(key);
    return null;
  }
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

/**
 * Resolve the active wiki snapshot directory.
 * Prefers user cache only when it exists and is newer than the bundled snapshot (or explicitly passed).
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
  if (userDir && existsSync(join(userDir, 'meta.json')) && existsSync(join(userDir, 'index.json'))) {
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
  return { ...resolved, index };
}

function resolveMechanicName(input, index) {
  const raw = String(input ?? '').trim();
  if (!raw) return null;
  const q = norm(raw);
  const byName = new Map(index.mechanisms.map((m) => [m.name, m]));
  if (byName.has(raw)) return raw;
  const byId = index.mechanisms.find((m) => String(m.id) === raw);
  if (byId) return byId.name;
  const aliasTarget = index.en_aliases?.[q] ?? index.en_aliases?.[q.replace(/_/g, ' ')];
  if (aliasTarget && byName.has(aliasTarget)) return aliasTarget;
  const exactAlias = index.mechanisms.find((m) => (m.aliases ?? []).some((a) => norm(a) === q));
  if (exactAlias) return exactAlias.name;
  const sub = index.mechanisms
    .filter((m) => norm(m.name).includes(q) || q.includes(norm(m.name)))
    .sort((a, b) => a.name.length - b.name.length);
  if (sub.length === 1 || (sub.length > 1 && norm(sub[0].name).startsWith(q))) return sub[0].name;
  return null;
}

function resolveHeroSlug(input, index) {
  const raw = String(input ?? '').trim();
  if (!raw) return null;
  const bySlug = new Map(index.heroes.map((h) => [h.slug, h]));
  const k = normKey(raw);
  if (bySlug.has(k)) return k;
  const staticHit = heroByInput(raw);
  if (staticHit) {
    const s = staticHit.internalSlug ?? normKey(staticHit.internalName);
    if (bySlug.has(s)) return s;
    const byId = index.heroes.find((h) => h.id === staticHit.id);
    if (byId) return byId.slug;
  }
  const q = norm(raw);
  const hit = index.heroes.find(
    (h) => String(h.id) === raw || norm(h.zh) === q || norm(h.en) === q || norm(h.slug).replace(/_/g, '') === q.replace(/[\s_-]+/g, ''),
  );
  return hit ? hit.slug : null;
}

function resolveItemKey(input, index) {
  const raw = String(input ?? '').trim();
  if (!raw) return null;
  const byKey = new Map(index.items.map((it) => [it.key, it]));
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
  const list = Array.isArray(abilities) ? abilities : [];

  // 1. Exact ID, key, zh, en, or hero-prefix-stripped suffix
  const exact = list.find(
    (a) =>
      String(a.id) === raw
      || normKey(a.key) === ak
      || norm(a.zh) === aq
      || (a.en && (norm(a.en) === aq || normKey(a.en) === ak))
      || stripHeroPrefix(a.key, heroSlug) === strippedQuery,
  );
  if (exact) return exact;

  // 2. Prefix match on suffix / zh / en
  const pref = list.find(
    (a) =>
      norm(a.zh).startsWith(aq)
      || (a.en && (norm(a.en).startsWith(aq) || normKey(a.en).startsWith(ak)))
      || stripHeroPrefix(a.key, heroSlug).startsWith(strippedQuery),
  );
  if (pref) return pref;

  // 3. Substring match on suffix / zh / en (never on the hero-name prefix!)
  const subs = list
    .filter(
      (a) =>
        norm(a.zh).includes(aq)
        || (a.en && (norm(a.en).includes(aq) || normKey(a.en).includes(ak)))
        || stripHeroPrefix(a.key, heroSlug).includes(strippedQuery),
    )
    .sort((a, b) => stripHeroPrefix(a.key, heroSlug).length - stripHeroPrefix(b.key, heroSlug).length);
  return subs[0] ?? null;
}

/**
 * L1 progressive search across mechanisms, heroes (including ability names), and active items.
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
  const tokens = q.split(/\s+/).filter(Boolean);
  const cap = Math.max(1, Math.min(25, Number(limit) || 10));
  const results = [];
  const allow = (t) => type === 'all' || type === t;

  if (allow('mechanic')) {
    const aliasTarget = store.index.en_aliases?.[q] ?? store.index.en_aliases?.[q.replace(/_/g, ' ')];
    for (const m of store.index.mechanisms) {
      let score = 0;
      const nm = norm(m.name);
      const desc = norm(m.desc);
      const aliases = (m.aliases ?? []).map(norm);
      if (m.name === raw || m.name === aliasTarget || aliases.includes(q)) score = 100;
      else if (nm.startsWith(q) || aliases.some((a) => a.startsWith(q))) score = 80;
      else if (nm.includes(q) || aliases.some((a) => a.includes(q))) score = 65;
      else if (desc.includes(q)) score = 45;
      else if (tokens.length > 1 && tokens.every((t) => nm.includes(t) || desc.includes(t) || aliases.some((a) => a.includes(t)))) score = 55;
      if (score > 0) {
        results.push({
          kind: 'mechanic',
          name: m.name,
          section: m.section,
          ...(m.desc ? { desc: m.desc } : {}),
          ...(m.aliases?.length ? { aliases: m.aliases.slice(0, 4) } : {}),
          links_count: m.links?.length ?? 0,
          tables_count: m.tables ?? 0,
          ...(m.formulas ? { formulas_count: m.formulas } : {}),
          score,
        });
      }
    }
  }

  if (allow('hero')) {
    const resolvedHero = resolveHeroSlug(raw, store.index);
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
    const resolvedItem = resolveItemKey(raw, store.index);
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

  results.sort((a, b) => b.score - a.score);
  return {
    query: raw,
    wiki_patch: store.meta.wiki_patch,
    source_origin: store.origin,
    total_matches: results.length,
    results: results.slice(0, cap).map(({ score: _s, ...rest }) => rest),
  };
}

/**
 * L2 progressive read of one mechanism article, auto-following single-link redirect stubs
 * (e.g. `强驱散 -> 驱散`, `克敌机先 -> 命中`) to avoid wasted round-trips.
 * @param {{ name?: string, includeTables?: boolean, maxChars?: number, offset?: number }} [args]
 * @param {object} [opts]
 * @returns {any}
 */
export function wikiMechanic({ name = '', includeTables = false, maxChars = 22000, offset = 0 } = {}, opts = {}) {
  const store = ensureStore(opts);
  if (store.error) return store;
  const resolved = resolveMechanicName(name, store.index);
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
  const start = Number.isFinite(Number(offset)) && Number(offset) > 0 ? Math.floor(Number(offset)) : 0;
  const cap = Number.isFinite(Number(maxChars)) && Number(maxChars) > 0 ? Math.floor(Number(maxChars)) : 0;
  const end = cap > 0 ? start + cap : fullBody.length;
  let body = fullBody.slice(start, end);
  let truncated = false;
  let nextOffset = null;
  if (cap > 0 && end < fullBody.length) {
    truncated = true;
    nextOffset = end;
    body = `${body}\n…[truncated: ${fullBody.length - end} more chars; pass offset=${end} to continue]`;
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
    body,
    ...(truncated || start > 0 ? { offset: start, total_chars: fullBody.length } : {}),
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
  const slug = resolveHeroSlug(hero, store.index);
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
        available_abilities: (h.abilities ?? []).map((a) => ({ key: a.key, zh: a.zh, ...(a.en ? { en: a.en } : {}) })),
      };
    }
    return {
      kind: 'hero_ability',
      hero: h.slug,
      zh: h.zh,
      en: h.en,
      url: h.url,
      wiki_patch: store.meta.wiki_patch,
      source_origin: store.origin,
      ability: found,
    };
  }

  const mode = detail === 'full' ? 'full' : 'summary';
  const abilities = (h.abilities ?? []).map((a) => {
    if (mode === 'full') return a;
    return {
      id: a.id,
      key: a.key,
      zh: a.zh,
      ...(a.en ? { en: a.en } : {}),
      ...(a.innate ? { innate: true } : {}),
      ...(a.granted_by ? { granted_by: a.granted_by } : {}),
      ...(a.scepter ? { scepter: a.scepter } : {}),
      ...(a.shard ? { shard: a.shard } : {}),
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
  const key = resolveItemKey(item, store.index);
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
 * Supports hero/heroes filtering (with type-1 row `entries` pruning), ability filtering, and `offset` pagination.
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
    const slug = resolveHeroSlug(h, store.index);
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
  const matchesEntry = (e) => {
    const heroOk = !filterSlugs.size || (e.hero && filterSlugs.has(normKey(e.hero)));
    const abOk = !abFilter
      || (e.ability && normKey(e.ability).includes(abKeyFilter))
      || (e.ability_zh && norm(e.ability_zh).includes(abFilter));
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

  const start = Math.max(0, Number(offset) || 0);
  const cap = Math.max(1, Math.min(200, Number(limit) || 60));
  const total = rows.length;
  const sliced = rows.slice(start, start + cap);
  return {
    kind: 'table',
    id: tbl.id,
    name: tbl.name,
    type: tbl.type,
    ...(tbl.headers ? { headers: tbl.headers } : {}),
    wiki_patch: store.meta.wiki_patch,
    source_origin: store.origin,
    ...(tbl.upstream_empty || (tbl.rows?.length ?? 0) === 0
      ? { upstream_empty: true, note: 'This upstream wiki table currently has no populated rows (unknown, not none).' }
      : {}),
    ...(filterSlugs.size ? { filtered_heroes: [...filterSlugs] } : {}),
    ...(abFilter ? { filtered_ability: ability } : {}),
    total_rows: total,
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
    return { kind: 'list', scope, wiki_patch: store.meta.wiki_patch, meta: store.meta, sections: bySection };
  }
  if (scope === 'heroes') {
    return {
      kind: 'list',
      scope,
      wiki_patch: store.meta.wiki_patch,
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
    return { kind: 'list', scope, wiki_patch: store.meta.wiki_patch, total: store.index.items.length, categories: byCate };
  }
  return {
    kind: 'list',
    scope: 'categories',
    wiki_patch: store.meta.wiki_patch,
    meta: store.meta,
    categories: store.index.categories,
  };
}

export function wikiGlossary(opts = {}) {
  const store = ensureStore(opts);
  if (store.error) return {};
  return store.index.en_glossary ?? {};
}
