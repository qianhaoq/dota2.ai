/**
 * The lookup tools for one player's game, shared by the deep review and the chat, and the names the
 * reader is given for the engine's keys.
 */
import { createRequire } from 'node:module';
import { heroByKey } from '../../../packages/review-engine/src/staticHeroes.js';
import { normalizeUiLang } from '../../aiLanguage.js';
import { AGENT_TOOLS, LEGACY_AGENT_TOOL_NAMES, runAgentLookup } from '../consolidatedTools.js';
import { RELEASES, patchForGame } from '../patchData.js';
import { placeNames } from '../places.js';
import { ultimateOf, ultimatesOf } from '../ultimates.js';
import { PLAN_TEXTS } from './schema.js';
import { stripHandles } from './verify.js';
import { WEB_SEARCH_TOOL, webSearchFromEnv } from '../webSearch.js';

const ABILITY_DATA = createRequire(import.meta.url)('../../data/reference/data/abilities.json');

/**
 * Concise Chinese glossary for common English enum values returned by tools.
 * Attached selectively (only keys actually appearing in a tool output) when `lang === 'zh'`
 * so the model writes natural Chinese without copying raw English enum strings that trigger
 * `english` repair rounds. Contains zero numbers or clocks (never pollutes `collectFacts`).
 */
const ZH_ENUM_TERMS = {
  'won big': '大优',
  won: '优势',
  even: '均势',
  lost: '劣势',
  'lost badly': '大劣',
  typical: '常规',
  favoured: '优势对位',
  unfavoured: '劣势对位',
  shorter_games: '偏短局',
  longer_games: '偏长局',
  neither: '无明显偏向/未拿建筑或肉山',
  in_it: '在团里',
  not_in_it: '未参战',
  took_part: '参战',
  dead: '阵亡中',
  elsewhere: '在别处',
  farming: '刷钱',
  hitting_enemy_buildings: '推塔/打建筑',
  trading_damage_with_enemy_heroes: '与敌方英雄交手',
  in_own_base: '在己方基地',
  took_a_building: '拆掉建筑',
  took_roshan: '打掉肉山',
  pushed_and_took_nothing: '推了但没拆掉',
  took_another_building: '继续拆掉建筑',
  before_fight: '开团前',
  in_fight: '团战中',
  during_fight: '团战期间',
  after_fight: '团战后',
  physical: '物理',
  magical: '魔法',
  pure: '纯粹',
  strength: '力量',
  agility: '敏捷',
  intelligence: '智力',
  universal: '全才',
  melee: '近战',
  ranged: '远程',
  core: '核心',
  support: '辅助',
  roaming: '游走',
  my_team_half: '己方半场',
  enemy_half: '敌方半场',
  river: '河道附近',
};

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
      next.child_ref_hint = `Summary ref covers top-level totals only; cite child refs like ${childPat} for individual events.`;
      changed = true;
    }
  }
  return changed ? next : value;
}

/**
 * The lookup tools for one player's game: their schemas, how to run them
 * (told from that player's side), and the context the model starts from.
 * Shared by the deep review and the chat. Null when the hero is not in the trace.
 */
export function reviewToolkit({ trace, hero, lang, match = null, webSearch = webSearchFromEnv() }) {
  const language = normalizeUiLang(lang);
  const seat = trace.heroes.find((h) => h.key === String(hero).trim().toLowerCase().replace(/^npc_dota_hero_/, '').replace(/[\s-]+/g, '_'));
  if (!seat) return null;
  // This game's patch and when it went live: a web page is set against it (webSearch.js), and item_timeline reads this release's component recipes.
  const pd = patchForGame(trace.match_id, match);
  const ctx = { match, perspective: seat.key, lang: language, ultimateOf, ultimatesOf, patchItems: pd.items };
  const gamePatch = pd.exact || /hotfix/.test(pd.reason ?? '')
    ? { name: pd.name, released: RELEASES.find((r) => r.name === pd.name)?.rollout_by ?? null }
    : { name: null, released: null, reason: pd.reason ?? 'patch_not_established' };
  const names = heroNames(trace, language);
  return {
    seat, language, ctx,
    tools: AGENT_TOOLS.map(({ name, description, input_schema }) => ({ name, description, input_schema })),
    legacyTools: LEGACY_AGENT_TOOL_NAMES,
    /** Count n web searches already made (a resumed review's): the limit is per review, not per restart. */
    spendSearches: (n) => webSearch?.spend?.(n),
    runTool: (name, args) => (
      name === WEB_SEARCH_TOOL.name
        ? webSearch(args ?? {}, { patch: gamePatch })
        : shortenForModel(withHeroNames(withChildRefHints(roshanGapPointsToTool(runAgentLookup(trace, name, args, ctx), trace)), names, language))
    ),
    patch: (({ name, hotfix, exact, how, reason }) => ({ name, ...(hotfix ? { hotfix } : {}), exact, ...(how ? { known_from: how } : {}), ...(exact ? {} : { reason }) }))(pd),
    context: { match_id: trace.match_id, player_hero: seat.key, hero_names: names, place_names: placeNames(language), ...(scoreboard(match, seat.key) ? { scoreboard: scoreboard(match, seat.key) } : {}) },
  };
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

/** Every ability's name by its key: each hero's own, then those from Aghanim's Shard or Scepter and the innate ones. */
const ABILITY_NAMES = new Map([
  ...Object.values(ABILITY_DATA.heroes ?? {}).flat().filter((a) => a?.id).map((a) => [a.id, { en: a.en, zh: a.zh, ru: a.en }]),
  ...Object.entries(ABILITY_DATA.granted ?? {}).map(([k, a]) => [k, { en: a.en, zh: a.zh, ru: a.en, by: a.by }]),
]);

/** A tool answer longer than this is given with its records shortened (the model reads 40 000 characters: loop.js). */
export const SHORTEN_AT = 32_000;
/** In a shortened record: a string longer than this, or a list of more than this many values, is left out. */
const BRIEF_STRING = 160;
const BRIEF_LIST = 10;
/**
 * A tool answer the model could not read whole (death_context with every death, economy_and_tempo with every stretch)
 * comes back whole at the top and with each record under it shortened to what it holds itself: its ref, its numbers,
 * times, names and flags, short lists of them — nested detail left out. Any one record is read in full with
 * replay_query { mode: "ref", ref }: the record an evidence card opens (evidence.js resolveRef). Top-level fields —
 * the counts and lists the waiting screen, goals and rubrics read (deaths_total, killed_by, deaths_where…) — are never
 * shortened. Under SHORTEN_AT the answer is left as it is.
 */
export function shortenForModel(result, limit = SHORTEN_AT) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return result;
  if (JSON.stringify(result).length <= limit) return result;
  let shortened = 0;
  const briefValue = (v) => {
    if (v == null || typeof v === 'number' || typeof v === 'boolean') return { keep: true, v };
    if (typeof v === 'string') return { keep: v.length <= BRIEF_STRING, v };
    if (Array.isArray(v)) return { keep: v.length <= BRIEF_LIST && v.every((x) => x == null || ['number', 'string', 'boolean'].includes(typeof x)), v };
    if (typeof v === 'object' && typeof v.ref === 'string') return { keep: true, v: { ref: v.ref } };
    return { keep: false };
  };
  const brief = (o) => {
    shortened += 1;
    const out = {};
    for (const [k, v] of Object.entries(o)) { const b = briefValue(v); if (b.keep) out[k] = b.v; }
    return out;
  };
  const isRecordList = (v) => Array.isArray(v) && v.length > 0 && v.every((x) => x && typeof x === 'object' && !Array.isArray(x) && typeof x.ref === 'string');
  const walk = (v, depth) => {
    if (isRecordList(v)) return v.map(brief);
    if (depth >= 3 || !v || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map((x) => walk(x, depth + 1));
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, depth + 1)]));
  };
  const out = Object.fromEntries(Object.entries(result).map(([k, v]) => [k, walk(v, 1)]));
  if (!shortened) return result;
  return { ...out, shortened: { records: shortened, read_one_in_full: 'replay_query { mode: "ref", ref: "<its ref>" }' } };
}

const ROSHAN_GAP = 'no Roshan kill event in the trace: roshan_report reads each Roshan from the Aegis pickup (a Roshan whose Aegis nobody picked up is not seen)';
const ROSHAN_GAP_WITH_KILLS = 'roshan_report reads each Roshan from its kill and its Aegis pickup; not seen: a Roshan whose last hit was not a hero\'s and whose Aegis nobody picked up, and who could see an attempt';
function roshanGapPointsToTool(result, trace) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return result;
  if (!Array.isArray(result?.gaps) || result.tool === 'roshan_report') return result;
  const reason = Array.isArray(trace?.roshan_kills) ? ROSHAN_GAP_WITH_KILLS : ROSHAN_GAP;
  return { ...result, gaps: result.gaps.map((g) => (g?.topic === 'roshan' ? { ...g, reason } : g)) };
}

/** The scoreboard facts the model starts from, when the match JSON is at hand. Names and account ids never go in. */
function scoreboard(match, heroKey) {
  const id = heroByKey(heroKey)?.id;
  const p = id == null ? null : (match?.players ?? []).find((x) => x && x.hero_id === id);
  return p ? { kills: p.kills, deaths: p.deaths, assists: p.assists, net_worth: p.net_worth, gold_per_min: p.gold_per_min, last_hits: p.last_hits } : null;
}

/** What to call each hero of this match in the reader's language (the tools use engine keys such as "necrolyte"). */
export function heroNames(trace, lang) {
  return Object.fromEntries(trace.heroes.map((h) => { const hero = heroByKey(h.key); return [h.key, (hero ? (lang === 'zh' ? hero.nameZh : hero.nameEn) : null) ?? h.key]; }));
}

/**
 * Replace engine hero keys the model let through ("skywrath_mage", "sven")
 * with the reader's names. Whole identifiers only, longest first; `refs` are
 * handles and are never touched.
 */
export function nameHeroes(review, names, places = {}) {
  names = { ...places, ...names };
  const keys = Object.keys(names).filter((k) => names[k] && names[k] !== k).sort((a, b) => b.length - a.length);
  if (!keys.length) return review;
  const re = new RegExp(`(?<![A-Za-z0-9_:])(${keys.join('|')})(?![A-Za-z0-9_:])`, 'g');
  const cjkNames = [...new Set(Object.values(places).filter((n) => /^[\u3400-\u9fff]+$/.test(n)))].sort((a, b) => b.length - a.length).map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const C = '[\\u3400-\\u9fff\\uff00-\\uffef\\u3000-\\u303f]';
  const tight = cjkNames.length ? new RegExp(`(?:(${C}) +)?(${cjkNames.join('|')})(?: +(?=${C}))?`, 'g') : /$^/g;
  const fix = (v) => (typeof v === 'string' ? stripHandles(v).replace(re, (k) => names[k]).replace(tight, (m, before, name) => `${before ?? ''}${name}`) : v);
  const list = (v) => (Array.isArray(v) ? v : []);
  const fixEv = (ev) => list(ev).map((e) => (e && typeof e === 'object' ? { ...e, fact: fix(e.fact) } : e));
  return {
    ...review,
    verdict: fix(review.verdict),
    ...(Array.isArray(review.highlights) ? { highlights: review.highlights.map((h) => (h && typeof h === 'object' ? { ...h, title: fix(h.title), detail: fix(h.detail), ...(Array.isArray(h.evidence) ? { evidence: fixEv(h.evidence) } : {}) } : h)) } : {}),
    ...(Array.isArray(review.chapters) ? { chapters: review.chapters.map((c) => (c && typeof c === 'object' ? { ...c, title: fix(c.title), analysis: fix(c.analysis), evidence: fixEv(c.evidence) } : c)) } : {}),
    blind_spots: list(review.blind_spots).map(fix),
    findings: list(review.findings).map((f) => (f && typeof f === 'object' ? { ...f, title: fix(f.title), claim: fix(f.claim), fix: fix(f.fix), evidence: fixEv(f.evidence) } : f)),
    ...(review.game_plan && typeof review.game_plan === 'object' && !Array.isArray(review.game_plan) ? { game_plan: { ...Object.fromEntries(Object.entries(review.game_plan).map(([k, v]) => [k, PLAN_TEXTS.includes(k) ? fix(v) : v])), evidence: fixEv(review.game_plan.evidence) } } : {}),
  };
}
