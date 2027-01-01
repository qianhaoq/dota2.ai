/**
 * Pure leaf helpers attaching localized hero/ability names, Chinese enum glosses,
 * and digit-free `child_ref_hint` guidance to tool outputs. Shared by both the full
 * replay toolkit (`toolkit.js`) and the OpenDota degraded adapter (`matchJsonAdapter.js`)
 * with zero circular imports.
 */
import { lazyDataJson } from '../../data/jsonLoader.js';

const ABILITY_DATA = lazyDataJson('reference/data/abilities.json');

/**
 * Concise Chinese glossary for common English enum values returned by tools.
 * Attached selectively (only keys actually appearing in a tool output) when `lang === 'zh'`
 * so the model writes natural Chinese without copying raw English enum strings that trigger
 * `english` repair rounds. Contains zero numbers or clocks (never pollutes `collectFacts`).
 */
const ZH_ENUM_TERMS = lazyDataJson('reference/data/replay-coach.json', { pick:'zhTerms' });

/** Every ability's name by its key: each hero's own, then those from Aghanim's Shard or Scepter and the innate ones. */
const ABILITY_NAMES = new Map([
  ...Object.values(ABILITY_DATA.heroes ?? {}).flat().filter((a) => a?.id).map((a) => [a.id, { en: a.en, zh: a.zh, ru: a.en, es: a.en }]),
  ...Object.entries(ABILITY_DATA.granted ?? {}).map(([k, a]) => [k, { en: a.en, zh: a.zh, ru: a.en, es: a.en, by: a.by }]),
]);

/**
 * Find the first child record `ref` nested inside a `ref_scope: 'summary'` object and format it
 * as a digit-free pattern (`death:beastmaster:<n>`) so `child_ref_hint` guides citation accuracy
 * without introducing any digits into `collectFacts`.
 */
function firstChildRefTemplate(obj) {
  const parentRef = obj.ref;
  const stack = Object.values(obj);
  while (stack.length) {
    const v = stack.pop();
    if (Array.isArray(v)) {
      for (let i = v.length - 1; i >= 0; i -= 1) stack.push(v[i]);
    } else if (v && typeof v === 'object') {
      if (typeof v.ref === 'string' && v.ref !== parentRef && v.ref_scope !== 'summary') {
        return v.ref.replace(/\d+/g, '<n>');
      }
      for (const x of Object.values(v)) if (x && typeof x === 'object') stack.push(x);
    }
  }
  return null;
}

/**
 * Recursively annotate any object carrying `ref_scope: 'summary'` with a digit-free `child_ref_hint`
 * pointing to its child ref format (e.g. `death:beastmaster:<n>`). Never weakens `verifyReview`.
 */
export function withChildRefHints(value) {
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(withChildRefHints);
  let changed = false;
  const next = {};
  for (const [k, v] of Object.entries(value)) {
    const mapped = v && typeof v === 'object' ? withChildRefHints(v) : v;
    if (mapped !== v) changed = true;
    next[k] = mapped;
  }
  if (next.ref_scope === 'summary' && typeof next.ref === 'string' && !next.child_ref_hint) {
    const childPat = firstChildRefTemplate(next);
    if (childPat) {
      next.child_ref_hint = next.ref.startsWith('fights:') && next.open_one_in_full
        ? `Totals only. Cite ${childPat} per fight.`
        : `Summary ref covers top-level totals only; cite child refs like ${childPat} for individual events.`;
      changed = true;
    }
  }
  return changed ? next : value;
}

/**
 * Every tool answer says, beside the keys it speaks in, what to call the heroes and abilities it names
 * (plus, in Chinese, concise Chinese glosses for any English enum terms present in that answer).
 */
export function withHeroNames(result, names, lang = 'en') {
  if (!result || typeof result !== 'object' || Array.isArray(result) || !names) return result;
  const seen = new Set(); const abilities = new Set(); const zhTerms = new Set();
  const isZh = lang === 'zh';
  const note = (s, isVal = false) => {
    if (Object.hasOwn(names, s)) seen.add(s);
    else if (ABILITY_NAMES.has(s)) abilities.add(s);
    else if (isZh && isVal && Object.hasOwn(ZH_ENUM_TERMS, s)) zhTerms.add(s);
  };
  const walk = (v) => {
    if (typeof v === 'string') { note(v, true); return; }
    if (Array.isArray(v)) { for (const x of v) walk(x); return; }
    if (v && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) {
        if (k === 'hero_names' || k === 'ability_names' || k === 'zh_terms') continue;
        note(k, false);
        walk(x);
      }
    }
  };
  walk(result);
  const named = [...seen].filter((k) => names[k] && names[k] !== k).sort();
  const abilityNamed = [...abilities].sort().map((k) => [k, ABILITY_NAMES.get(k)?.[lang] ?? ABILITY_NAMES.get(k)?.en]).filter(([, n]) => n);
  const termEntries = isZh ? [...zhTerms].sort().map((k) => [k, ZH_ENUM_TERMS[k]]) : [];
  return named.length || abilityNamed.length || termEntries.length ? {
    ...result,
    ...(named.length ? { hero_names: Object.fromEntries(named.map((k) => [k, names[k]])) } : {}),
    ...(abilityNamed.length ? { ability_names: Object.fromEntries(abilityNamed) } : {}),
    ...(termEntries.length ? { zh_terms: Object.fromEntries(termEntries) } : {}),
  } : result;
}
