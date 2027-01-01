/**
 * Match-scoped Chinese hero misname normalization (Issue #3 / wiki.dota2.com.cn alignment).
 *
 * Maps high-confidence LLM phonetic transliterations and machine translations (e.g. 乌萨 → 熊战士)
 * to the match's canonical official Chinese hero name (from `wiki.dota2.com.cn` / `static-heroes.json`).
 *
 * Intentionally EXCLUDES:
 * - Natural Chinese player shorthands and traditional old translations
 *   (e.g. 拍拍熊, 剑圣, 潮汐, 蓝猫, 火猫, 剃刀, 先知, 德鲁伊, 死灵法师, 小牛, 黑贤, 白虎, 蚂蚁).
 * - Four-char single-character edit-distance typo fixtures handled separately by `wordingProblems`
 *   (e.g. 幻影剌客, 天赋法师).
 *
 * Only activates for heroes actually present in the current match's `hero_names` map (with a CJK name).
 */
import { heroByKey } from '../../../packages/review-engine/src/staticHeroes.js';
import { replayCopy } from '../toolDescriptions.js';

const HAS_CJK = /[\u3400-\u9fff]/;

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The same standalone engine keys are replaced in the displayed text and
// when checking relationships between heroes. Never rewrite a ref or skill.
export function readerKeyPattern(names, ignoreCase = false, includeDisplayNames = false) {
  const keys = Object.keys(names).filter(k => k && names[k] && (includeDisplayNames || names[k] !== k)).sort((a,b) => b.length - a.length);
  return keys.length ? new RegExp(`(?<![A-Za-z0-9_:])(${keys.map(escapeRe).join('|')})(?![A-Za-z0-9_:])`, ignoreCase ? 'gi' : 'g') : null;
}

/**
 * Curated high-confidence phonetic transliterations / machine mistranslations keyed by `internalSlug`.
 * Every entry is >= 2 CJK chars and verified to have zero exact or substring collisions with
 * `KNOWN_ZH_NAMES` (all official hero, ability, and item names).
 * @type {Readonly<Record<string, readonly string[]>>}
 */
export const ZH_HERO_MISNAMES = Object.freeze(replayCopy.heroMisnames);
for (const list of Object.values(ZH_HERO_MISNAMES)) Object.freeze(list);

/**
 * Active misname entries for the heroes present in `heroNamesMap` (only when mapped to a CJK name).
 * Sorted longest-first so longer variants match before shorter prefixes.
 * @param {Record<string, string> | null | undefined} heroNamesMap
 * @returns {{ bad: string, canonical: string, slug: string }[]}
 */
export function matchHeroMisnames(heroNamesMap) {
  if (!heroNamesMap || typeof heroNamesMap !== 'object') return [];
  const entries = [];
  const seenBad = new Set();
  for (const [key, canonical] of Object.entries(heroNamesMap)) {
    if (typeof canonical !== 'string' || !HAS_CJK.test(canonical)) continue;
    const slug = heroByKey(key)?.internalSlug ?? key;
    const list = Object.hasOwn(ZH_HERO_MISNAMES, slug) ? ZH_HERO_MISNAMES[slug] : null;
    if (!list) continue;
    for (const bad of list) {
      if (!bad || bad === canonical || seenBad.has(bad)) continue;
      seenBad.add(bad);
      entries.push({ bad, canonical, slug });
    }
  }
  entries.sort((a, b) => b.bad.length - a.bad.length);
  return entries;
}

/**
 * Find any match-scoped Chinese hero misnames occurring in `text`.
 * Uses a single longest-first regex so a longer misname is never double-counted by a shorter one.
 * @param {string} text
 * @param {Record<string, string> | null | undefined} heroNamesMap
 * @returns {{ bad: string, canonical: string, slug: string }[]}
 */
export function findZhHeroMisnames(text, heroNamesMap) {
  if (typeof text !== 'string' || !text || !HAS_CJK.test(text)) return [];
  const entries = matchHeroMisnames(heroNamesMap);
  if (!entries.length) return [];
  const byBad = new Map(entries.map((e) => [e.bad, e]));
  const re = new RegExp(entries.map((e) => escapeRe(e.bad)).join('|'), 'g');
  const found = new Map();
  for (const m of text.matchAll(re)) {
    const entry = byBad.get(m[0]);
    if (entry && !found.has(entry.bad)) found.set(entry.bad, entry);
  }
  return [...found.values()];
}

/**
 * Deterministically replace match-scoped Chinese hero phonetic transliterations / mistranslations
 * with the match's canonical Chinese hero names. Preserves all natural player shorthands.
 * @param {string} text
 * @param {Record<string, string> | null | undefined} heroNamesMap
 * @returns {string}
 */
export function normalizeZhHeroMisnames(text, heroNamesMap) {
  if (typeof text !== 'string' || !text || !HAS_CJK.test(text)) return text;
  const entries = matchHeroMisnames(heroNamesMap);
  if (!entries.length) return text;
  const byBad = new Map(entries.map((e) => [e.bad, e.canonical]));
  const re = new RegExp(entries.map((e) => escapeRe(e.bad)).join('|'), 'g');
  return text.replace(re, (m) => byBad.get(m) ?? m);
}
