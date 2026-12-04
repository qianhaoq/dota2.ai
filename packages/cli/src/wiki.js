/**
 * Local-first, progressive Dota 2 Wiki CLI (`dota2ai wiki ...`) & offline MCP dispatcher:
 *
 *   dota2ai wiki search   <query>             [--type all|mechanic|hero|item|table|formula] [--limit N] [--lang en|zh|ru|es] [--json]
 *   dota2ai wiki mechanic <name|id>           [--section <heading>] [--tables] [--links] [--offset N] [--live] [--lang en|zh|ru|es] [--json]
 *   dota2ai wiki hero     <hero>              [--ability <name>] [--full] [--live] [--lang en|zh|ru|es] [--json]
 *   dota2ai wiki item     <item>              [--live] [--lang en|zh|ru|es] [--json]
 *   dota2ai wiki table    <tableId>           [--hero <hero>] [--heroes a,b] [--ability <name>] [--offset N] [--limit N] [--lang en|zh|ru|es] [--json]
 *   dota2ai wiki interact <hero1,hero2,...>   [--items i1,i2] [--include-items] [--topics bkb,break,dispel,...] [--lang en|zh|ru|es] [--json]
 *   dota2ai wiki list     [categories|mechanisms|heroes|items] [--lang en|zh|ru|es] [--json]
 *   dota2ai wiki sync                         [--out <dir>] [--force] [--lang en|zh|ru|es] [--json]
 *
 * Reads the newest valid local snapshot (`~/.dota2ai/wiki-cache/` or bundled `data/wiki/`)
 * offline in <5 ms with zero network calls. Pass `--live` for a single-entry real-time fetch
 * (with automatic fallback to local snapshot) or run `dota2ai wiki sync` to refresh the cache.
 *
 * Exit codes: 0 ok, 2 invalid input, 3 not found, 4 upstream/sync error.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseFlags } from './agent.js';
import { apiError, EXIT } from './coachApi.js';

const VALID_MODES = Object.freeze(['search', 'mechanic', 'hero', 'item', 'table', 'list', 'interact']);
const VALID_SEARCH_TYPES = Object.freeze(['all', 'mechanic', 'hero', 'item', 'table', 'formula']);
const VALID_LIST_SCOPES = Object.freeze(['categories', 'mechanisms', 'heroes', 'items']);

export const WIKI_HELP = `dota2ai wiki — offline-first Dota 2 Wiki (wiki.dota2.com.cn) progressive lookup

  dota2ai wiki search   <query>             [--type all|mechanic|hero|item|table|formula] [--limit N] [--lang en|zh|ru|es] [--json]
  dota2ai wiki mechanic <name|id>           [--section <heading>] [--tables] [--links] [--offset N] [--live] [--lang en|zh|ru|es] [--json]
  dota2ai wiki hero     <hero>              [--ability <name>] [--full] [--live] [--lang en|zh|ru|es] [--json]
  dota2ai wiki item     <item>              [--live] [--lang en|zh|ru|es] [--json]
  dota2ai wiki table    <tableId>           [--hero <hero>] [--heroes a,b] [--ability <name>] [--offset N] [--limit N] [--lang en|zh|ru|es] [--json]
  dota2ai wiki interact <hero1,hero2,...>   [--items i1,i2] [--include-items] [--topics bkb,break,dispel,...] [--lang en|zh|ru|es] [--json]
  dota2ai wiki list     [categories|mechanisms|heroes|items] [--lang en|zh|ru|es] [--json]
  dota2ai wiki sync                         [--out <dir>] [--force] [--lang en|zh|ru|es] [--json]

Reads bundled/cached snapshot offline (<5ms). Use --live for real-time lookup or \`sync\` to refresh cache.`;

const COPY = {
  en: {
    searchHead: (q, patch, n, src) => `Wiki search "${q}" (patch ${patch}, ${n} matches, ${src}):`,
    noMatches: '  (no matches)',
    redirected: (from) => ` (redirected from ${from})`,
    section: 'Section',
    selectedSection: 'Selected section',
    tocHead: (n) => `Table of contents (${n}):`,
    charsUnit: 'chars',
    sectionNotFound: (name, sec) => `Section not found in ${name}: ${sec}`,
    availableSections: 'Available sections',
    patch: 'Patch',
    source: 'Source',
    updated: 'Updated',
    category: 'Category',
    relatedLinks: (n) => `Related jump links (${n}):`,
    embeddedTables: (n) => `Embedded tables (${n}):`,
    upstreamEmptyTag: 'upstream empty',
    rowsTag: (n) => `${n} rows`,
    liveFallback: (err) => `[note] --live failed (${err}); fell back to local snapshot.`,
    scepter: 'Scepter',
    shard: 'Shard',
    tags: 'Tags',
    effects: 'Effects:',
    mechanisms: 'Mechanisms:',
    notes: (n) => `Notes (${n}):`,
    facets: 'Facets:',
    abilities: (n) => `Abilities (${n}):`,
    stats: 'Stats',
    components: 'Components',
    recipe: (g) => `(+recipe ${g}g)`,
    buildsInto: 'Builds into',
    itemNotes: 'Item notes:',
    extra: 'Extra',
    abilityHead: 'Ability',
    tableHead: (id, name, n) => `## Table #${id}: ${name} (${n} rows)`,
    tableUpstreamEmpty: '  (upstream wiki table is empty — unknown, not none)',
    tableIncomplete: '  [note] upstream wiki table is incomplete and covers hero abilities only; use `dota2ai wiki interact` for full hero+item coverage.',
    tableMore: (rem, next) => `  … (${rem} more rows; pass --offset ${next})`,
    interactHead: (patch, src) => `Dota 2 Wiki interaction matrix (patch ${patch}, ${src})`,
    heroesLabel: 'Heroes',
    itemsLabel: 'Items',
    unresolvedHeroes: 'Unresolved heroes',
    unresolvedItems: 'Unresolved items',
    noInteractions: '  (no matching interactions)',
    listHead: (scope, patch) => `Dota 2 Wiki (${scope}, patch ${patch})`,
    totalLabel: 'Total',
    synced: (changed, patch, dir) => `Wiki cache synced (${changed ? 'updated' : 'up to date'}, patch ${patch}) -> ${dir}`,
    mechNotFound: (name) => `Mechanic not found: ${name}`,
    heroNotFound: (hero) => `Hero not found: ${hero}`,
    abilityNotFound: (hero, ability) => `Ability not found for ${hero}: ${ability}`,
    availableAbilities: 'Available abilities',
    itemNotFound: (item) => `Item not found: ${item}`,
    tableNotFound: (id) => `Table not found: ${id}`,
    tryHint: 'try',
  },
  zh: {
    searchHead: (q, patch, n, src) => `刀塔百科搜索「${q}」（版本 ${patch}，共 ${n} 条匹配，来源 ${src}）：`,
    noMatches: '  （无匹配结果）',
    redirected: (from) => `（自动跳转自 ${from}）`,
    section: '分类',
    selectedSection: '当前章节',
    tocHead: (n) => `章节目录（${n}）：`,
    charsUnit: '字符',
    sectionNotFound: (name, sec) => `词条「${name}」中未找到章节：${sec}`,
    availableSections: '可选章节',
    patch: '版本',
    source: '来源',
    updated: '更新',
    category: '类别',
    relatedLinks: (n) => `相关跳转链接（${n}）：`,
    embeddedTables: (n) => `内嵌交互表（${n}）：`,
    upstreamEmptyTag: '上游空表',
    rowsTag: (n) => `${n} 行`,
    liveFallback: (err) => `[提示] --live 在线抓取失败（${err}），已回退到本地快照。`,
    scepter: '阿哈利姆神杖',
    shard: '阿哈利姆魔晶',
    tags: '标签',
    effects: '效果：',
    mechanisms: '机制说明：',
    notes: (n) => `技能细节（${n}）：`,
    facets: '命石：',
    abilities: (n) => `技能列表（${n}）：`,
    stats: '属性',
    components: '合成配件',
    recipe: (g) => `（+卷轴 ${g}g）`,
    buildsInto: '可合成',
    itemNotes: '物品说明：',
    extra: '附加说明',
    abilityHead: '物品技能',
    tableHead: (id, name, n) => `## 表 #${id}：${name}（${n} 行）`,
    tableUpstreamEmpty: '  （上游百科该表当前为空——未知，不代表没有）',
    tableIncomplete: '  [提示] 上游该表条目不全且仅含英雄技能；如需完整英雄+物品覆盖请使用 `dota2ai wiki interact`。',
    tableMore: (rem, next) => `  …（还有 ${rem} 行；传入 --offset ${next} 续读）`,
    interactHead: (patch, src) => `刀塔百科交互矩阵（版本 ${patch}，来源 ${src}）`,
    heroesLabel: '英雄',
    itemsLabel: '物品',
    unresolvedHeroes: '未识别英雄',
    unresolvedItems: '未识别物品',
    noInteractions: '  （无匹配交互）',
    listHead: (scope, patch) => `刀塔百科目录（${scope}，版本 ${patch}）`,
    totalLabel: '总计',
    synced: (changed, patch, dir) => `刀塔百科缓存同步完成（${changed ? '已更新' : '已是最新'}，版本 ${patch}）-> ${dir}`,
    mechNotFound: (name) => `未找到机制词条：${name}`,
    heroNotFound: (hero) => `未找到英雄：${hero}`,
    abilityNotFound: (hero, ability) => `英雄 ${hero} 下未找到技能：${ability}`,
    availableAbilities: '可选技能',
    itemNotFound: (item) => `未找到物品：${item}`,
    tableNotFound: (id) => `未找到交互表：${id}`,
    tryHint: '建议尝试',
  },
  ru: {
    searchHead: (q, patch, n, src) => `Поиск по Dota 2 Вики «${q}» (патч ${patch}, совпадений: ${n}, источник: ${src}):`,
    noMatches: '  (совпадений не найдено)',
    redirected: (from) => ` (перенаправлено с ${from})`,
    section: 'Раздел',
    selectedSection: 'Выбранный подраздел',
    tocHead: (n) => `Оглавление (${n}):`,
    charsUnit: 'симв.',
    sectionNotFound: (name, sec) => `Подраздел не найден в ${name}: ${sec}`,
    availableSections: 'Доступные подразделы',
    patch: 'Патч',
    source: 'Источник',
    updated: 'Обновлено',
    category: 'Категория',
    relatedLinks: (n) => `Связанные статьи (${n}):`,
    embeddedTables: (n) => `Встроенные таблицы (${n}):`,
    upstreamEmptyTag: 'пустая таблица источника',
    rowsTag: (n) => `строк: ${n}`,
    liveFallback: (err) => `[примечание] запрос --live не удался (${err}); использован локальный снимок.`,
    scepter: 'Скипетр',
    shard: 'Осколок',
    tags: 'Теги',
    effects: 'Эффекты:',
    mechanisms: 'Механики:',
    notes: (n) => `Примечания (${n}):`,
    facets: 'Аспекты:',
    abilities: (n) => `Способности (${n}):`,
    stats: 'Характеристики',
    components: 'Компоненты',
    recipe: (g) => `(+рецепт ${g}g)`,
    buildsInto: 'Собирается в',
    itemNotes: 'Примечания предмета:',
    extra: 'Дополнительно',
    abilityHead: 'Способность',
    tableHead: (id, name, n) => `## Таблица #${id}: ${name} (строк: ${n})`,
    tableUpstreamEmpty: '  (таблица в источнике пуста — неизвестно, не означает «нет»)',
    tableIncomplete: '  [примечание] таблица источника неполна и охватывает только способности героев; используйте `dota2ai wiki interact`.',
    tableMore: (rem, next) => `  … (ещё строк: ${rem}; передайте --offset ${next})`,
    interactHead: (patch, src) => `Матрица взаимодействий Dota 2 Вики (патч ${patch}, источник: ${src})`,
    heroesLabel: 'Герои',
    itemsLabel: 'Предметы',
    unresolvedHeroes: 'Нераспознанные герои',
    unresolvedItems: 'Нераспознанные предметы',
    noInteractions: '  (совпадающих взаимодействий нет)',
    listHead: (scope, patch) => `Каталог Dota 2 Вики (${scope}, патч ${patch})`,
    totalLabel: 'Всего',
    synced: (changed, patch, dir) => `Кэш вики синхронизирован (${changed ? 'обновлён' : 'актуален'}, патч ${patch}) -> ${dir}`,
    mechNotFound: (name) => `Механика не найдена: ${name}`,
    heroNotFound: (hero) => `Герой не найден: ${hero}`,
    abilityNotFound: (hero, ability) => `Способность не найдена у ${hero}: ${ability}`,
    availableAbilities: 'Доступные способности',
    itemNotFound: (item) => `Предмет не найден: ${item}`,
    tableNotFound: (id) => `Таблица не найдена: ${id}`,
    tryHint: 'попробуйте',
  },
  es: {
    searchHead: (q, patch, n, src) => `Búsqueda en Dota 2 Wiki «${q}» (parche ${patch}, ${n} resultados, fuente: ${src}):`,
    noMatches: '  (sin resultados)',
    redirected: (from) => ` (redirigido desde ${from})`,
    section: 'Sección',
    selectedSection: 'Subsección seleccionada',
    tocHead: (n) => `Índice (${n}):`,
    charsUnit: 'caract.',
    sectionNotFound: (name, sec) => `Subsección no encontrada en ${name}: ${sec}`,
    availableSections: 'Subsecciones disponibles',
    patch: 'Parche',
    source: 'Fuente',
    updated: 'Actualizado',
    category: 'Categoría',
    relatedLinks: (n) => `Artículos relacionados (${n}):`,
    embeddedTables: (n) => `Tablas integradas (${n}):`,
    upstreamEmptyTag: 'tabla de origen vacía',
    rowsTag: (n) => `${n} filas`,
    liveFallback: (err) => `[nota] falló --live (${err}); se usó la copia local.`,
    scepter: 'Cetro',
    shard: 'Fragmento',
    tags: 'Etiquetas',
    effects: 'Efectos:',
    mechanisms: 'Mecánicas:',
    notes: (n) => `Notas (${n}):`,
    facets: 'Facetas:',
    abilities: (n) => `Habilidades (${n}):`,
    stats: 'Estadísticas',
    components: 'Componentes',
    recipe: (g) => `(+receta ${g}g)`,
    buildsInto: 'Se mejora en',
    itemNotes: 'Notas del objeto:',
    extra: 'Extra',
    abilityHead: 'Habilidad',
    tableHead: (id, name, n) => `## Tabla #${id}: ${name} (${n} filas)`,
    tableUpstreamEmpty: '  (tabla de origen vacía — desconocido, no significa «ninguno»)',
    tableIncomplete: '  [nota] la tabla de origen está incompleta (solo habilidades de héroes); usa `dota2ai wiki interact`.',
    tableMore: (rem, next) => `  … (${rem} filas más; pasa --offset ${next})`,
    interactHead: (patch, src) => `Matriz de interacciones de Dota 2 Wiki (parche ${patch}, fuente: ${src})`,
    heroesLabel: 'Héroes',
    itemsLabel: 'Objetos',
    unresolvedHeroes: 'Héroes no reconocidos',
    unresolvedItems: 'Objetos no reconocidos',
    noInteractions: '  (sin interacciones coincidentes)',
    listHead: (scope, patch) => `Catálogo de Dota 2 Wiki (${scope}, parche ${patch})`,
    totalLabel: 'Total',
    synced: (changed, patch, dir) => `Caché de wiki sincronizada (${changed ? 'actualizada' : 'al día'}, parche ${patch}) -> ${dir}`,
    mechNotFound: (name) => `Mecánica no encontrada: ${name}`,
    heroNotFound: (hero) => `Héroe no encontrado: ${hero}`,
    abilityNotFound: (hero, ability) => `Habilidad no encontrada en ${hero}: ${ability}`,
    availableAbilities: 'Habilidades disponibles',
    itemNotFound: (item) => `Objeto no encontrado: ${item}`,
    tableNotFound: (id) => `Tabla no encontrada: ${id}`,
    tryHint: 'prueba',
  },
};

const copyOf = (lang) => COPY[lang] ?? COPY.en;

async function loadWikiModule(file) {
  for (const rel of [`./vendor/wiki/${file}`, `../../../lib/data/wiki/${file}`]) {
    const url = new URL(rel, import.meta.url);
    if (existsSync(url)) return import(url.href);
  }
  return null;
}

const stripWikiLinkMarkup = (s) =>
  typeof s === 'string' ? s.replace(/\[([^\]]+)\]\(wiki:[a-z]+:[^)]+\)/g, '$1') : s;

function selectGlossary(payload, glossary) {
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

function decorateForLang(payload, lang, queryMod, opts = {}) {
  if (!payload || typeof payload !== 'object' || payload.error) return payload;
  const normLang = typeof lang === 'string' ? lang.trim().toLowerCase() : '';
  if (normLang !== 'en' && normLang !== 'ru' && normLang !== 'es') return payload;

  const out = { ...payload };
  if (typeof out.body === 'string') out.body = stripWikiLinkMarkup(out.body);

  if (normLang === 'ru' && typeof queryMod.wikiRuGlossary === 'function') {
    const ruGlossary = selectGlossary(out, queryMod.wikiRuGlossary());
    if (ruGlossary) out.ru_glossary = ruGlossary;
  }
  if (normLang === 'es' && typeof queryMod.wikiEsGlossary === 'function') {
    const esGlossary = selectGlossary(out, queryMod.wikiEsGlossary());
    if (esGlossary) out.es_glossary = esGlossary;
  }
  if (typeof queryMod.wikiGlossary === 'function') {
    const enGlossary = selectGlossary(out, queryMod.wikiGlossary(opts));
    if (enGlossary) out.en_glossary = enGlossary;
  }
  return out;
}

function parseStrList(v) {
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

function parseBoolFlag(v) {
  return v === true || v === 'true' || v === '1' || v === 1;
}

function parseLimit(raw, defaultVal) {
  if (raw === undefined || raw === null) return defaultVal;
  const s = String(raw).trim();
  if (!/^\d{1,3}$/.test(s)) {
    throw apiError('INVALID_INPUT', `Invalid --limit value: ${raw} (expected integer 1-200)`);
  }
  const n = Number(s);
  if (n < 1 || n > 200) {
    throw apiError('INVALID_INPUT', `Invalid --limit value: ${raw} (expected integer 1-200)`);
  }
  return n;
}

function parseOffset(raw, defaultVal = 0) {
  if (raw === undefined || raw === null) return defaultVal;
  const s = String(raw).trim();
  if (!/^\d{1,6}$/.test(s)) {
    throw apiError('INVALID_INPUT', `Invalid --offset value: ${raw} (expected non-negative integer)`);
  }
  return Number(s);
}

function parseSearchType(raw) {
  if (raw === undefined || raw === null) return 'all';
  const s = String(raw).trim().toLowerCase();
  if (!VALID_SEARCH_TYPES.includes(s)) {
    throw apiError('INVALID_INPUT', `Invalid --type value: ${raw} (expected ${VALID_SEARCH_TYPES.join('|')})`);
  }
  return s;
}

function filterHeroByMechanicLocal(queryMod, heroSlug, query, opts) {
  const heroFull = queryMod.wikiHero({ hero: heroSlug, detail: 'full' }, opts);
  if (!heroFull || heroFull.error) return null;

  const interact = typeof queryMod.wikiInteract === 'function'
    ? queryMod.wikiInteract({ heroes: [heroFull.hero], topics: query }, opts)
    : null;
  const hasInteract = Boolean(interact && !interact.error);
  const mech = typeof queryMod.wikiMechanic === 'function'
    ? queryMod.wikiMechanic({ name: query, maxChars: 1200 }, opts)
    : null;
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
 * Offline-first local wiki dispatcher for stdio MCP (`packages/cli/src/handlers.js`).
 * Works both inside repository checkouts and inside packed CLI tarballs without
 * importing `lib/agent/*`.
 */
export async function dispatchLocalWiki(args = {}, { env = process.env } = {}) {
  const queryMod = await loadWikiModule('query.js');
  if (!queryMod) return { error: 'wiki_module_missing' };
  const opts = { env };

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
    if (lang === 'en' || lang === 'ru' || lang === 'es') return decorateForLang(res, lang, queryMod, opts);
    return res;
  };

  if (mode === 'list') {
    const scope = typeof args.scope === 'string' && VALID_LIST_SCOPES.includes(args.scope) ? args.scope : 'categories';
    return finalize(queryMod.wikiList({ scope }, opts));
  }

  if (mode === 'interact') {
    const targetHeroes = heroes ?? (hero && hero.toLowerCase() !== 'all' ? [hero] : null);
    const targetItems = items ?? (item ? [item] : null);
    const targetTopics = topics ?? (query && query.toLowerCase() !== 'match_interactions' ? query : null);
    return finalize(queryMod.wikiInteract({ heroes: targetHeroes, items: targetItems, topics: targetTopics, includeItems }, opts));
  }

  if (mode === 'table' || (!mode && table)) {
    return finalize(queryMod.wikiTable({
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
    return finalize(queryMod.wikiHero({ hero, ability, detail: args.detail === 'full' ? 'full' : null }, opts));
  }

  if (mode === 'item') {
    if (!item) return { error: 'item_required' };
    return finalize(queryMod.wikiItem({ item }, opts));
  }

  if (mode === 'mechanic' || (!mode && section && !hero && !item && !table)) {
    const targetName = query || (typeof args.name === 'string' ? args.name.trim() : '');
    if (!targetName) return { error: 'query_required' };
    return finalize(queryMod.wikiMechanic({
      name: targetName,
      includeTables,
      maxChars: args.maxChars,
      offset,
      ...(section ? { section } : {}),
    }, opts));
  }

  if (mode === 'search') {
    return finalize(queryMod.wikiSearch({ query, type, limit }, opts));
  }

  // Auto-dispatch when `mode` is omitted
  if (hero && ability) {
    return finalize(queryMod.wikiHero({ hero, ability, detail: args.detail === 'full' ? 'full' : null }, opts));
  }

  if (hero && query && !ability && !item) {
    const abRes = queryMod.wikiHero({ hero, ability: query }, opts);
    if (!abRes.error) return finalize(abRes);
    if (abRes.error === 'ability_not_found') {
      const filtered = filterHeroByMechanicLocal(queryMod, abRes.hero, query, opts);
      if (filtered) return finalize(filtered);
    }
    return abRes;
  }

  if (hero && item && !query) {
    const itemRes = queryMod.wikiItem({ item }, opts);
    if (itemRes.error) return itemRes;
    const heroRes = queryMod.wikiHero({ hero }, opts);
    if (!heroRes || heroRes.error) return finalize(itemRes);
    const heroContext = {
      hero: heroRes.hero,
      zh: heroRes.zh,
      en: heroRes.en,
      ...(heroRes.hero === 'arc_warden' && typeof itemRes.tempest_clonable === 'boolean'
        ? { tempest_clonable: itemRes.tempest_clonable }
        : {}),
    };
    const hi = typeof queryMod.wikiInteract === 'function'
      ? queryMod.wikiInteract({ heroes: [heroRes.hero], items: [itemRes.key] }, opts)
      : null;
    const hasHi = Boolean(hi && !hi.error && Object.keys(hi.interactions ?? {}).length);
    return finalize({
      ...itemRes,
      hero_context: heroContext,
      ...(hasHi ? { hero_interact: hi.interactions } : {}),
    });
  }

  if (item && query) {
    const itemRes = queryMod.wikiItem({ item }, opts);
    if (itemRes.error) return itemRes;
    const mech = queryMod.wikiMechanic({ name: query, maxChars: 1200 }, opts);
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
    return finalize(queryMod.wikiHero({ hero, ability, detail: args.detail === 'full' ? 'full' : null }, opts));
  }

  if (item && !query) {
    return finalize(queryMod.wikiItem({ item }, opts));
  }

  if (query) {
    if (query.toLowerCase() === 'match_interactions' && typeof queryMod.wikiInteract === 'function') {
      return finalize(queryMod.wikiInteract({ heroes, items, topics, includeItems }, opts));
    }
    const mech = queryMod.wikiMechanic({ name: query, includeTables, maxChars: args.maxChars ?? 22000, offset }, opts);
    if (!mech.error) return finalize(mech);
    return finalize(queryMod.wikiSearch({ query, type, limit: limit ?? 10 }, opts));
  }

  return finalize(queryMod.wikiList({ scope: 'categories' }, opts));
}

function renderSearch(res, lang = 'en') {
  const c = copyOf(lang);
  const lines = [c.searchHead(res.query, res.wiki_patch ?? '?', res.total_matches, res.source_origin)];
  for (const r of res.results ?? []) {
    if (r.kind === 'mechanic') {
      lines.push(`  [mechanic] ${r.name} (${r.section})${r.tables_count ? ` · ${r.tables_count} tables` : ''}${r.links_count ? ` · ${r.links_count} links` : ''}${r.desc ? ` — ${r.desc}` : ''}`);
    } else if (r.kind === 'hero') {
      lines.push(`  [hero] ${r.zh} / ${r.en} (${r.hero})${r.matched_ability ? ` · ability: ${r.matched_ability}` : ''}`);
    } else if (r.kind === 'item') {
      lines.push(`  [item] ${r.zh} / ${r.en} (${r.item})${r.cost != null ? ` · ${r.cost}g` : ''}${r.cate?.length ? ` · ${r.cate.join('/')}` : ''}`);
    } else if (r.kind === 'table') {
      lines.push(`  [table] #${r.id} ${r.name} (${r.upstream_empty ? c.upstreamEmptyTag : c.rowsTag(r.rows ?? 0)})${r.mechanisms?.length ? ` · ${r.mechanisms.join('/')}` : ''}`);
    } else if (r.kind === 'formula') {
      lines.push(`  [formula] ${r.mechanism}${r.title ? ` · ${r.title}` : ''}${r.preview ? ` — ${r.preview}` : ''}`);
    }
  }
  if (!res.results?.length) lines.push(c.noMatches);
  return lines.join('\n');
}

function renderMechanic(res, { linksOnly = false, lang = 'en' } = {}) {
  const c = copyOf(lang);
  const lines = [
    `# ${res.name}${res.redirected_from ? c.redirected(res.redirected_from) : ''}`,
    `${c.section}: ${res.section ?? '—'} | ${c.patch}: ${res.wiki_patch ?? '?'} | ${c.source}: ${res.source_origin}${res.updated ? ` | ${c.updated}: ${res.updated}` : ''}`,
    `URL: ${res.url}`,
  ];
  if (res.selected_section) {
    lines.push(`${c.selectedSection}: ${res.selected_section}`);
  }
  if (res.toc?.length) {
    lines.push('', c.tocHead(res.toc.length));
    for (const s of res.toc) {
      const indent = '  '.repeat(Math.max(1, (s.level ?? 2) - 1));
      lines.push(`${indent}- ${s.title} (${s.chars} ${c.charsUnit})`);
    }
  }
  if (!linksOnly && res.body) lines.push('', res.body);
  if (res.related_links?.length) {
    lines.push('', `${c.relatedLinks(res.related_links.length)} ${res.related_links.join(' · ')}`);
  }
  if (res.tables?.length) {
    lines.push('', c.embeddedTables(res.tables.length));
    for (const t of res.tables) {
      lines.push(`  #${t.id}  ${t.name}${t.upstream_empty ? ` (${c.upstreamEmptyTag})` : t.rows != null ? ` (${c.rowsTag(t.rows)})` : ''}`);
    }
  }
  if (res.expanded_tables?.length) {
    for (const t of res.expanded_tables) {
      lines.push('', renderTable(t, lang));
    }
  }
  if (res.live_fallback) lines.push('', c.liveFallback(res.live_error));
  return lines.join('\n');
}

function renderHero(res, lang = 'en') {
  const c = copyOf(lang);
  if (res.kind === 'hero_ability') {
    const a = res.ability;
    const lines = [
      `# ${res.zh} (${res.en}) — ${a.zh ?? a.key}${a.en ? ` / ${a.en}` : ''}`,
      `${c.patch}: ${res.wiki_patch ?? '?'} | ${c.source}: ${res.source_origin} | URL: ${res.url}`,
    ];
    if (a.desc) lines.push('', a.desc);
    if (a.scepter) lines.push(`${c.scepter}: ${a.scepter}`);
    if (a.shard) lines.push(`${c.shard}: ${a.shard}`);
    if (a.detail_tags?.length) lines.push(`${c.tags}: ${a.detail_tags.join(', ')}`);
    if (a.effects?.length) {
      lines.push('', c.effects);
      for (const e of a.effects) lines.push(`  - ${e.name}: ${(e.tags ?? []).join(', ')}`);
    }
    if (a.mechanisms?.length) {
      lines.push('', c.mechanisms);
      for (const m of a.mechanisms) lines.push(`  - [${m.tag ?? '机制'}] ${m.text}`);
    }
    if (a.notes?.length) {
      lines.push('', c.notes(a.notes.length));
      for (const n of a.notes) lines.push(`  - ${n}`);
    }
    if (res.live_fallback) lines.push('', c.liveFallback(res.live_error));
    return lines.join('\n');
  }
  const lines = [
    `# ${res.zh} / ${res.en} (${res.hero}) [${res.attr ?? '?'}]`,
    `${c.patch}: ${res.wiki_patch ?? '?'} | ${c.source}: ${res.source_origin} | URL: ${res.url}`,
  ];
  if (res.facets?.length) {
    lines.push('', c.facets);
    for (const f of res.facets) lines.push(`  - ${f.name}: ${f.desc}`);
  }
  lines.push('', c.abilities(res.abilities?.length ?? 0));
  for (const a of res.abilities ?? []) {
    const flags = [a.innate ? 'innate' : '', a.granted_by ?? ''].filter(Boolean).join(',');
    lines.push(`  - ${a.zh ?? a.key}${a.en ? ` (${a.en})` : ''} [${a.key}]${flags ? ` {${flags}}` : ''} · ${a.notes?.length ?? a.notes_count ?? 0} notes`);
    for (const m of a.mechanisms ?? []) lines.push(`      [${m.tag ?? '机制'}] ${m.text}`);
    for (const n of a.notes ?? a.notes_preview ?? []) lines.push(`      · ${n}`);
  }
  if (res.drill_down_hint) lines.push('', res.drill_down_hint);
  if (res.live_fallback) lines.push('', c.liveFallback(res.live_error));
  return lines.join('\n');
}

function renderItem(res, lang = 'en') {
  const c = copyOf(lang);
  const lines = [
    `# ${res.zh} / ${res.en} (${res.key})${res.cost != null ? ` — ${res.cost}g` : ''}`,
    `${c.category}: ${(res.cate ?? []).join(' / ') || '—'} | ${c.patch}: ${res.wiki_patch ?? '?'} | ${c.source}: ${res.source_origin}`,
    `URL: ${res.url}`,
  ];
  if (res.stats?.length) lines.push(`${c.stats}: ${res.stats.join(' · ')}`);
  if (res.components?.length) lines.push(`${c.components}: ${res.components.join(' + ')}${res.recipe_cost ? ` ${c.recipe(res.recipe_cost)}` : ''}`);
  if (res.builds_into?.length) lines.push(`${c.buildsInto}: ${res.builds_into.join(', ')}`);
  const metaFlags = [
    res.cooldown ? `CD: ${res.cooldown}` : '',
    res.mana_cost ? `Mana: ${res.mana_cost}` : '',
    res.shareability ?? '',
    res.disassemble ?? '',
    typeof res.tempest_clonable === 'boolean' ? `Tempest Double: ${res.tempest_clonable ? 'yes' : 'no'}` : '',
  ].filter(Boolean);
  if (metaFlags.length) lines.push(metaFlags.join(' | '));
  if (res.desc) lines.push('', res.desc);
  if (res.notes?.length) {
    lines.push('', c.itemNotes);
    for (const n of res.notes) lines.push(`  - ${n}`);
  }
  if (res.extra) lines.push('', `${c.extra}: ${res.extra}`);
  for (const ab of res.abilities ?? []) {
    lines.push('', `## ${c.abilityHead}: ${ab.zh ?? ab.key ?? ab.id}`);
    if (ab.desc) lines.push(ab.desc);
    for (const m of ab.mechanisms ?? []) lines.push(`  - [${m.tag ?? '机制'}] ${m.text}`);
    for (const n of ab.notes ?? []) lines.push(`  - ${n}`);
  }
  if (res.live_fallback) lines.push('', c.liveFallback(res.live_error));
  return lines.join('\n');
}

function renderTable(res, lang = 'en') {
  const c = copyOf(lang);
  const lines = [c.tableHead(res.id, res.name, res.total_rows ?? res.rows?.length ?? 0)];
  if (res.upstream_empty) {
    lines.push(c.tableUpstreamEmpty);
    return lines.join('\n');
  }
  if (res.incomplete_upstream) {
    lines.push(c.tableIncomplete);
  }
  for (const r of res.rows ?? []) {
    if (Array.isArray(r.entries)) {
      const lhs = r.entries.map((e) => `${e.hero_zh ?? e.hero ?? ''}${e.ability_zh ? `·${e.ability_zh}` : ''}${e.tag ? `[${e.tag}]` : ''}`).join(', ');
      lines.push(`  - ${lhs}${r.desc ? ` => ${r.desc}` : ''}`);
    } else {
      const vals = (r.values ?? []).join(' | ');
      lines.push(`  - ${r.hero_zh ?? r.hero ?? '?'} / ${r.ability_zh ?? r.ability ?? '?'}${r.tag ? ` [${r.tag}]` : ''}${vals ? ` — ${vals}` : ''}`);
    }
  }
  if (res.truncated) lines.push(c.tableMore(res.total_rows - (res.offset ?? 0) - res.rows.length, res.next_offset));
  return lines.join('\n');
}

function renderInteract(res, lang = 'en') {
  const c = copyOf(lang);
  const lines = [c.interactHead(res.wiki_patch ?? '?', res.source_origin ?? '?')];
  if (res.heroes?.length) lines.push(`${c.heroesLabel}: ${res.heroes.join(', ')}`);
  if (res.items?.length) lines.push(`${c.itemsLabel}: ${res.items.join(', ')}`);
  if (res.unresolved_heroes?.length) lines.push(`${c.unresolvedHeroes}: ${res.unresolved_heroes.join(', ')}`);
  if (res.unresolved_items?.length) lines.push(`${c.unresolvedItems}: ${res.unresolved_items.join(', ')}`);

  const entriesByBucket = Object.entries(res.interactions ?? {}).filter(([, arr]) => Array.isArray(arr) && arr.length > 0);
  if (!entriesByBucket.length) {
    lines.push(c.noInteractions);
    return lines.join('\n');
  }
  for (const [bucket, entries] of entriesByBucket) {
    lines.push('', `[${bucket}] (${entries.length}):`);
    for (const e of entries) {
      const partialEffects = Array.isArray(e.piercing_effects) && e.piercing_effects.length
        ? e.piercing_effects
        : Array.isArray(e.effects) && e.effects.length
          ? e.effects
          : null;
      const partialDetail = e.note === 'partial' && partialEffects
        ? ` [partial: ${partialEffects.join(', ')}]`
        : e.note
          ? ` [${e.note}]`
          : '';
      if (e.hero) {
        const abLabel = [e.ability_zh, e.ability_en].filter(Boolean).join(' / ') || e.ability || '';
        lines.push(`  - ${e.hero_zh ?? e.hero} (${e.hero})${abLabel ? ` · ${abLabel}` : ''}${partialDetail}`);
      } else if (e.item) {
        const itLabel = [e.item_zh, e.item_en].filter(Boolean).join(' / ') || e.item;
        lines.push(`  - ${itLabel} (${e.item})${e.ability ? ` · ${e.ability}` : ''}${partialDetail}`);
      }
    }
  }
  return lines.join('\n');
}

function renderList(res, lang = 'en') {
  const c = copyOf(lang);
  const lines = [c.listHead(res.scope, res.wiki_patch ?? '?')];
  if (res.scope === 'categories') {
    for (const cat of res.categories ?? []) {
      const names = (cat.items ?? []).map((x) => x.title).join(' · ');
      lines.push(`- ${cat.title}: ${names}`);
    }
  } else if (res.scope === 'mechanisms') {
    for (const [sec, arr] of Object.entries(res.sections ?? {})) {
      lines.push(`\n[${sec}] (${arr.length}): ${arr.map((x) => x.name).join(' · ')}`);
    }
  } else if (res.scope === 'heroes') {
    lines.push(`${c.totalLabel}: ${res.total}`);
    for (const h of res.heroes ?? []) lines.push(`  ${h.slug.padEnd(22)} ${h.zh} (${h.en}) [${h.attr ?? '?'}]`);
  } else if (res.scope === 'items') {
    lines.push(`${c.totalLabel}: ${res.total}`);
    for (const [cate, arr] of Object.entries(res.categories ?? {})) {
      lines.push(`\n[${cate}] (${arr.length}): ${arr.map((x) => `${x.zh}(${x.key})`).join(' · ')}`);
    }
  }
  return lines.join('\n');
}

export async function runWiki(args, { stdout = process.stdout, stderr = process.stderr, env = process.env } = {}) {
  const sub = args[1];
  if (!sub || sub === 'help' || sub === '--help' || sub === '-h') {
    stdout.write(`${WIKI_HELP}\n`);
    return 0;
  }

  try {
    const queryMod = await loadWikiModule('query.js');
    if (!queryMod) throw apiError('UPSTREAM', 'Local wiki query module is not installed.');
    const opts = { env };

    if (sub === 'sync') {
      const { flags } = parseFlags(args.slice(2), { values: ['--out', '--lang'], booleans: ['--json', '--force'] });
      const uiLang = flags.lang ?? 'en';
      const liveMod = await loadWikiModule('live.js');
      if (!liveMod) throw apiError('UPSTREAM', 'Wiki sync module is not available.');
      const res = await liveMod.syncWikiCache({
        outDir: flags.out ? resolve(flags.out) : null,
        force: Boolean(flags.force),
        env,
        log: flags.json ? () => {} : (m) => stderr.write(`${m}\n`),
      });
      if (flags.json) stdout.write(`${JSON.stringify(res)}\n`);
      else stdout.write(`${copyOf(uiLang).synced(Boolean(res.changed), res.meta?.wiki_patch ?? '?', res.cache_dir)}\n`);
      return 0;
    }

    if (sub === 'search') {
      const { pos, flags } = parseFlags(args.slice(2), { values: ['--type', '--limit', '--lang'], booleans: ['--json'] });
      const q = pos.join(' ').trim();
      if (!q) throw apiError('INVALID_INPUT', 'Usage: dota2ai wiki search <query> [--type all|mechanic|hero|item|table|formula] [--limit N] [--lang en|zh|ru|es] [--json]');
      const type = parseSearchType(flags.type);
      const limit = parseLimit(flags.limit, 10);
      const uiLang = flags.lang ?? 'en';
      const rawRes = queryMod.wikiSearch({ query: q, type, limit }, opts);
      if (rawRes.error) throw apiError(rawRes.error.includes('missing') ? 'UPSTREAM' : 'INVALID_INPUT', rawRes.error);
      const res = decorateForLang(rawRes, uiLang, queryMod, opts);
      if (flags.json) stdout.write(`${JSON.stringify(res)}\n`);
      else stdout.write(`${renderSearch(res, uiLang)}\n`);
      return 0;
    }

    if (sub === 'mechanic') {
      const { pos, flags } = parseFlags(args.slice(2), { values: ['--lang', '--offset', '--section'], booleans: ['--json', '--tables', '--links', '--live'] });
      const name = pos.join(' ').trim();
      if (!name) throw apiError('INVALID_INPUT', 'Usage: dota2ai wiki mechanic <name|id> [--section <heading>] [--tables] [--links] [--offset N] [--live] [--lang en|zh|ru|es] [--json]');
      const offset = parseOffset(flags.offset, 0);
      const section = typeof flags.section === 'string' ? flags.section.trim() : '';
      const uiLang = flags.lang ?? 'en';
      const includeTables = Boolean(flags.tables);
      let rawRes;
      if (flags.live) {
        const liveMod = await loadWikiModule('live.js');
        rawRes = liveMod
          ? await liveMod.fetchLiveWikiEntry({ mode: 'mechanic', name, includeTables, offset, ...(section ? { section } : {}), env, opts })
          : queryMod.wikiMechanic({ name, includeTables, offset, ...(section ? { section } : {}) }, opts);
      } else {
        rawRes = queryMod.wikiMechanic({ name, includeTables, offset, ...(section ? { section } : {}) }, opts);
      }
      if (rawRes.error) {
        if (rawRes.error.includes('missing')) throw apiError('UPSTREAM', rawRes.error);
        if (flags.json) stdout.write(`${JSON.stringify(rawRes)}\n`);
        else {
          const c = copyOf(uiLang);
          if (rawRes.error === 'section_not_found') {
            const avail = (rawRes.toc ?? []).map((s) => s.title).join(', ');
            stderr.write(`${c.sectionNotFound(rawRes.name ?? name, rawRes.section ?? section)}${avail ? `\n${c.availableSections}: ${avail}` : ''}\n`);
          } else {
            stderr.write(`${c.mechNotFound(name)}${rawRes.suggestions?.length ? ` (${c.tryHint}: ${rawRes.suggestions.map((s) => s.name).join(', ')})` : ''}\n`);
          }
        }
        return EXIT.NOT_FOUND;
      }
      const trimmed = flags.links && flags.json
        ? (() => { const { body: _body, ...rest } = rawRes; return rest; })()
        : rawRes;
      const res = decorateForLang(trimmed, uiLang, queryMod, opts);
      if (flags.json) stdout.write(`${JSON.stringify(res)}\n`);
      else stdout.write(`${renderMechanic(res, { linksOnly: Boolean(flags.links), lang: uiLang })}\n`);
      return 0;
    }

    if (sub === 'hero') {
      const { pos, flags } = parseFlags(args.slice(2), { values: ['--ability', '--lang'], booleans: ['--json', '--full', '--live'] });
      const hero = pos.join(' ').trim();
      if (!hero) throw apiError('INVALID_INPUT', 'Usage: dota2ai wiki hero <hero> [--ability <name>] [--full] [--live] [--lang en|zh|ru|es] [--json]');
      const uiLang = flags.lang ?? 'en';
      const detail = flags.full ? 'full' : null;
      let rawRes;
      if (flags.live) {
        const liveMod = await loadWikiModule('live.js');
        rawRes = liveMod
          ? await liveMod.fetchLiveWikiEntry({ mode: 'hero', hero, ability: flags.ability ?? null, detail, env, opts })
          : queryMod.wikiHero({ hero, ability: flags.ability ?? null, detail }, opts);
      } else {
        rawRes = queryMod.wikiHero({ hero, ability: flags.ability ?? null, detail }, opts);
      }
      if (rawRes.error) {
        if (rawRes.error.includes('missing')) throw apiError('UPSTREAM', rawRes.error);
        if (flags.json) stdout.write(`${JSON.stringify(rawRes)}\n`);
        else {
          const c = copyOf(uiLang);
          if (rawRes.error === 'ability_not_found') {
            const avail = (rawRes.available_abilities ?? [])
              .map((a) => `${a.zh ?? a.key}${a.en ? `/${a.en}` : ''} (${a.key})`)
              .join(', ');
            stderr.write(`${c.abilityNotFound(rawRes.hero ?? hero, flags.ability ?? rawRes.query ?? '')}${avail ? `\n${c.availableAbilities}: ${avail}` : ''}\n`);
          } else {
            const sugg = (rawRes.suggestions ?? [])
              .map((s) => `${s.zh ?? s.hero}${s.en ? `/${s.en}` : ''} (${s.hero})`)
              .join(', ');
            stderr.write(`${c.heroNotFound(hero)}${sugg ? ` (${c.tryHint}: ${sugg})` : ''}\n`);
          }
        }
        return EXIT.NOT_FOUND;
      }
      const res = decorateForLang(rawRes, uiLang, queryMod, opts);
      if (flags.json) stdout.write(`${JSON.stringify(res)}\n`);
      else stdout.write(`${renderHero(res, uiLang)}\n`);
      return 0;
    }

    if (sub === 'item') {
      const { pos, flags } = parseFlags(args.slice(2), { values: ['--lang'], booleans: ['--json', '--live'] });
      const item = pos.join(' ').trim();
      if (!item) throw apiError('INVALID_INPUT', 'Usage: dota2ai wiki item <item> [--live] [--lang en|zh|ru|es] [--json]');
      const uiLang = flags.lang ?? 'en';
      let rawRes;
      if (flags.live) {
        const liveMod = await loadWikiModule('live.js');
        rawRes = liveMod
          ? await liveMod.fetchLiveWikiEntry({ mode: 'item', item, env, opts })
          : queryMod.wikiItem({ item }, opts);
      } else {
        rawRes = queryMod.wikiItem({ item }, opts);
      }
      if (rawRes.error) {
        if (rawRes.error.includes('missing')) throw apiError('UPSTREAM', rawRes.error);
        if (flags.json) stdout.write(`${JSON.stringify(rawRes)}\n`);
        else {
          const c = copyOf(uiLang);
          stderr.write(`${c.itemNotFound(item)}${rawRes.suggestions?.length ? ` (${c.tryHint}: ${rawRes.suggestions.map((s) => `${s.zh}/${s.item}`).join(', ')})` : ''}\n`);
        }
        return EXIT.NOT_FOUND;
      }
      const res = decorateForLang(rawRes, uiLang, queryMod, opts);
      if (flags.json) stdout.write(`${JSON.stringify(res)}\n`);
      else stdout.write(`${renderItem(res, uiLang)}\n`);
      return 0;
    }

    if (sub === 'table') {
      const { pos, flags } = parseFlags(args.slice(2), { values: ['--hero', '--heroes', '--ability', '--offset', '--limit', '--lang'], booleans: ['--json'] });
      const id = pos[0];
      if (!id) throw apiError('INVALID_INPUT', 'Usage: dota2ai wiki table <tableId> [--hero <hero>] [--heroes a,b] [--ability <name>] [--offset N] [--limit N] [--lang en|zh|ru|es] [--json]');
      const offset = parseOffset(flags.offset, 0);
      const limit = parseLimit(flags.limit, 60);
      const heroes = parseStrList(flags.heroes);
      const uiLang = flags.lang ?? 'en';
      const rawRes = queryMod.wikiTable({
        id,
        hero: flags.hero ?? null,
        heroes,
        ability: flags.ability ?? null,
        offset,
        limit,
      }, opts);
      if (rawRes.error) {
        if (rawRes.error.includes('missing')) throw apiError('UPSTREAM', rawRes.error);
        if (flags.json) stdout.write(`${JSON.stringify(rawRes)}\n`);
        else stderr.write(`${copyOf(uiLang).tableNotFound(id)}\n`);
        return EXIT.NOT_FOUND;
      }
      const res = decorateForLang(rawRes, uiLang, queryMod, opts);
      if (flags.json) stdout.write(`${JSON.stringify(res)}\n`);
      else stdout.write(`${renderTable(res, uiLang)}\n`);
      return 0;
    }

    if (sub === 'interact') {
      const { pos, flags } = parseFlags(args.slice(2), {
        values: ['--heroes', '--items', '--topics', '--lang'],
        booleans: ['--json', '--include-items'],
      });
      const heroes = parseStrList([...pos, ...(flags.heroes ? [flags.heroes] : [])]);
      const items = parseStrList(flags.items);
      const topics = parseStrList(flags.topics);
      if (!heroes && !items && !topics) {
        throw apiError('INVALID_INPUT', 'Usage: dota2ai wiki interact <hero1,hero2,...> [--items i1,i2] [--include-items] [--topics bkb,break,dispel,...] [--lang en|zh|ru|es] [--json]');
      }
      const uiLang = flags.lang ?? 'en';
      const rawRes = queryMod.wikiInteract({
        heroes,
        items,
        topics,
        includeItems: Boolean(flags['include-items']),
      }, opts);
      if (rawRes.error) {
        if (rawRes.error.includes('missing')) throw apiError('UPSTREAM', rawRes.error);
        throw apiError('INVALID_INPUT', rawRes.error === 'invalid_topics'
          ? `Invalid topics: ${(rawRes.topics ?? []).join(', ')} (try: ${(rawRes.topic_aliases ?? []).slice(0, 10).join(', ')})`
          : rawRes.error);
      }
      const res = decorateForLang(rawRes, uiLang, queryMod, opts);
      if (flags.json) stdout.write(`${JSON.stringify(res)}\n`);
      else stdout.write(`${renderInteract(res, uiLang)}\n`);
      return 0;
    }

    if (sub === 'list') {
      const { pos, flags } = parseFlags(args.slice(2), { values: ['--lang'], booleans: ['--json'] });
      const scope = pos[0] ?? 'categories';
      if (!VALID_LIST_SCOPES.includes(scope)) {
        throw apiError('INVALID_INPUT', `Unknown list scope: ${scope} (expected ${VALID_LIST_SCOPES.join('|')})`);
      }
      const uiLang = flags.lang ?? 'en';
      const rawRes = queryMod.wikiList({ scope }, opts);
      if (rawRes.error) throw apiError('UPSTREAM', rawRes.error);
      const res = decorateForLang(rawRes, uiLang, queryMod, opts);
      if (flags.json) stdout.write(`${JSON.stringify(res)}\n`);
      else stdout.write(`${renderList(res, uiLang)}\n`);
      return 0;
    }

    throw apiError('INVALID_INPUT', `Unknown wiki subcommand: ${sub}\nRun "dota2ai wiki help" to see available subcommands.`);
  } catch (e) {
    stderr.write(`${e.message}\n`);
    return EXIT[e.code] ?? 4;
  }
}
