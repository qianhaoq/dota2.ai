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
export const ZH_HERO_MISNAMES = Object.freeze({
  ursa: Object.freeze(['乌尔萨', '厄尔萨', '乌萨', '厄萨']),
  riki: Object.freeze(['里基', '瑞基']),
  pudge: Object.freeze(['帕奇', '普奇']),
  puck: Object.freeze(['普克']),
  lina: Object.freeze(['丽娜', '琳娜']),
  lion: Object.freeze(['利昂', '里昂']),
  mirana: Object.freeze(['米兰娜', '米拉纳']),
  luna: Object.freeze(['卢娜', '鲁娜']),
  pugna: Object.freeze(['普格纳', '帕古纳']),
  dazzle: Object.freeze(['达泽尔', '戴泽尔', '达兹尔']),
  leshrac: Object.freeze(['莱什拉克', '拉什拉克', '列什拉克']),
  clinkz: Object.freeze(['克林兹', '克林克斯']),
  huskar: Object.freeze(['胡斯卡', '哈斯卡尔']),
  jakiro: Object.freeze(['雅奇洛', '贾奇洛', '杰基洛']),
  rubick: Object.freeze(['鲁比克', '卢比克']),
  wisp: Object.freeze(['伊奥', '伊欧']),
  visage: Object.freeze(['维萨奇', '维萨格']),
  slark: Object.freeze(['斯莱克']),
  slardar: Object.freeze(['斯拉达尔']),
  magnataur: Object.freeze(['马格努斯', '玛格纳斯']),
  abaddon: Object.freeze(['阿巴顿']),
  mars: Object.freeze(['马尔斯']),
  marci: Object.freeze(['马尔西', '马西']),
  hoodwink: Object.freeze(['胡德温克', '霍德温克']),
  pangolier: Object.freeze(['潘戈利尔']),
  grimstroke: Object.freeze(['格林斯特罗克']),
  faceless_void: Object.freeze(['无面虚空']),
  obsidian_destroyer: Object.freeze(['黑曜石毁灭者', '外域毁灭者', '外域吞噬者']),
  bristleback: Object.freeze(['刚背兽']),
  naga_siren: Object.freeze(['纳迦海妖', '娜迦塞壬']),
  arc_warden: Object.freeze(['弧光守望者', '电弧守望者']),
  winter_wyvern: Object.freeze(['冰霜飞龙', '冬日飞龙']),
  elder_titan: Object.freeze(['长老泰坦', '上古泰坦']),
  terrorblade: Object.freeze(['恐惧利刃']),
  medusa: Object.freeze(['梅杜莎']),
  phoenix: Object.freeze(['菲尼克斯']),
  oracle: Object.freeze(['奥拉克尔']),
  lycan: Object.freeze(['莱坎', '利坎']),
  tusk: Object.freeze(['塔斯克']),
  enigma: Object.freeze(['恩尼格玛', '伊尼格玛']),
  silencer: Object.freeze(['赛伦瑟']),
  invoker: Object.freeze(['因沃克']),
  disruptor: Object.freeze(['迪斯拉普特']),
  nyx_assassin: Object.freeze(['尼克斯刺客']),
  primal_beast: Object.freeze(['原始野兽', '远古巨兽']),
  ringmaster: Object.freeze(['马戏团团长']),
  muerta: Object.freeze(['穆埃尔塔', '穆尔塔', '梅尔塔']),
  kez: Object.freeze(['凯斯', '凯兹']),
  largo: Object.freeze(['拉尔戈', '拉戈']),
});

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
