/**
 * Unified hero & item entity resolver (ADR-007).
 *
 * Single canonical resolution path across review tools, patch advisor, KB, Wiki,
 * CLI, MCP, and DSH:
 * - Hero resolution delegates to `@dota2ai/review-engine`'s `heroByInput` / `heroByKey`
 *   (numeric/string IDs, `npc_dota_hero_*`, internal slugs, replay keys, EN/ZH/RU/ES names,
 *   and curated nicknames), with optional Valve `constants/heroes.json` legacy alias fallback.
 * - Item resolution resolves item keys, `item_*`, `ITEM_SHORT_ALIASES` (EN/ZH/RU nicknames),
 *   Valve `names.json` EN/ZH names, and caller-provided item tables (`dname` / `name.en` / `name.zh`).
 */
import { createRequire } from 'node:module';
import { heroByInput, heroByKey } from '../../packages/review-engine/src/staticHeroes.js';
import { ITEM_SHORT_ALIASES } from './wiki/query.js';

const require = createRequire(import.meta.url);
let cachedNames = null;
let cachedHeroesConst = null;

function loadNames() {
  if (!cachedNames) cachedNames = require('./reference/data/names.json');
  return cachedNames;
}

function loadHeroesConst() {
  if (!cachedHeroesConst) cachedHeroesConst = require('./constants/heroes.json');
  return cachedHeroesConst;
}

const normText = (s) => String(s ?? '').trim().toLowerCase();
const normSlug = (s) => normText(s).replace(/^npc_dota_hero_/, '').replace(/^item_/, '').replace(/[\s'-]+/g, '_');
const normCompact = (s) => normText(s).replace(/^npc_dota_hero_/, '').replace(/^item_/, '').replace(/[\s_'’.-]+/g, '');

/**
 * Resolve any hero identifier (slug, `npc_dota_hero_*`, replay key, EN/ZH/RU name, curated nickname,
 * or numeric hero ID) to a `StaticHero`.
 *
 * @param {string | number | null | undefined} input
 * @param {{ allowNumericId?: boolean, allowLegacyAliases?: boolean }} [opts]
 */
export function resolveHeroEntity(input, { allowNumericId = true, allowLegacyAliases = false } = {}) {
  if (input == null || input === '') return null;
  if (typeof input === 'number') return allowNumericId ? heroByInput(input) : null;
  const raw = String(input).trim();
  if (!raw) return null;
  const isDigits = /^\d{1,4}$/.test(raw);
  if (isDigits && !allowNumericId) return null;

  const direct = heroByInput(raw) ?? heroByKey(normSlug(raw));
  if (direct) return direct;

  if (allowLegacyAliases) {
    const n = normText(raw);
    const heroesConst = loadHeroesConst();
    for (const h of Object.values(heroesConst)) {
      const key = String(h?.name ?? '').replace(/^npc_dota_hero_/, '');
      const s = heroByKey(key);
      if (s && (normText(h?.localized_name) === n || normText(s.nameZh) === n || (h?.aliases ?? []).some((a) => normText(a) === n))) {
        return s;
      }
    }
  }
  return null;
}

/**
 * Resolve any item identifier (item key, `item_*`, EN/ZH/RU nickname in `ITEM_SHORT_ALIASES`,
 * official EN/ZH display name from `names.json`, or entry in `itemsMap`) to its canonical key
 * present in `itemsMap` (or canonical alias key when `itemsMap` is omitted).
 *
 * @param {string | null | undefined} input
 * @param {Record<string, any> | null} [itemsMap]
 */
export function resolveItemKey(input, itemsMap = null) {
  if (input == null || input === '') return null;
  const raw = String(input).trim();
  if (!raw) return null;
  const k = normSlug(raw);
  const n = normText(raw);
  const compact = normCompact(raw);
  const itemNames = loadNames()?.items ?? {};
  const hasKey = (key) => Boolean(
    key && (itemsMap
      ? Object.prototype.hasOwnProperty.call(itemsMap, key)
      : Object.prototype.hasOwnProperty.call(itemNames, key)),
  );

  if (hasKey(k)) return k;

  const aliasHit = ITEM_SHORT_ALIASES[n] ?? ITEM_SHORT_ALIASES[k] ?? ITEM_SHORT_ALIASES[compact] ?? null;
  if (aliasHit && hasKey(aliasHit)) return aliasHit;

  if (itemsMap) {
    for (const [key, it] of Object.entries(itemsMap)) {
      if (
        normCompact(key) === compact
        || normText(it?.dname) === n
        || normCompact(it?.dname) === compact
        || normText(it?.name?.en) === n
        || normCompact(it?.name?.en) === compact
        || normText(it?.name?.zh) === n
        || normText(itemNames[key]?.en) === n
        || normCompact(itemNames[key]?.en) === compact
        || normText(itemNames[key]?.zh) === n
      ) {
        return key;
      }
    }
    return null;
  }

  for (const [key, entry] of Object.entries(itemNames)) {
    if (normCompact(key) === compact || normText(entry?.en) === n || normCompact(entry?.en) === compact || normText(entry?.zh) === n) {
      return key;
    }
  }
  return null;
}
