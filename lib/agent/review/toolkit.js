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
import { gameModeOf } from '../scoreboard.js';
import { BLUEPRINT_TEXTS, PLAN_TEXTS } from './schema.js';
import { stripHandles } from './verify.js';
import { matchHeroMisnames, normalizeZhHeroMisnames } from './zhHeroNames.js';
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
  basic_dispel: '弱驱散',
  invulnerable: '无敌/吹风',
  debuff_immunity: '减益免疫',
  spell_block: '法术抵挡',
  spell_reflect: '法术反弹',
  target_cannot_act: '目标无法行动/攻击/施法',
  disarms_target: '缴械目标（无法普攻）',
  physical_immunity: '物理免疫（虚无形态）',
  makes_a_unit_invulnerable: '吹风无敌（限制输出或保命）',
  removes_their_buffs: '驱散敌方自身增益',
  applies_a_dispel: '附带驱散',
  an_enemy_target: '可对敌方目标施放',
  self_or_allies: '对自身或队友施放',
  spell_immunity: '减益免疫',
  moves_a_unit: '强制位移',
  breaks_passives: '破坏被动',
  silences_target: '沉默目标',
  stuns_target: '眩晕目标',
  hexes_target: '妖术变形',
  reduces_healing: '降低回复与吸血',
  prevents_burst_damage: '防爆发保命',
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
 * @param {{ trace: any, hero: string, lang?: string, match?: any, benchmarkTable?: any, webSearch?: any }} opts
 */
export function reviewToolkit({ trace, hero, lang, match = null, benchmarkTable = undefined, webSearch = webSearchFromEnv() }) {
  const language = normalizeUiLang(lang);
  const seat = trace.heroes.find((h) => h.key === String(hero).trim().toLowerCase().replace(/^npc_dota_hero_/, '').replace(/[\s-]+/g, '_'));
  if (!seat) return null;
  // This game's patch and when it went live: a web page is set against it (webSearch.js), and item_timeline reads this release's component recipes.
  const pd = patchForGame(trace.match_id, match);
  const ctx = {
    match,
    perspective: seat.key,
    lang: language,
    ultimateOf,
    ultimatesOf,
    patchItems: pd.items,
    ...(benchmarkTable !== undefined ? { benchmarkTable } : {}),
  };
  const gamePatch = pd.exact || /hotfix/.test(pd.reason ?? '')
    ? { name: pd.name, released: RELEASES.find((r) => r.name === pd.name)?.rollout_by ?? null }
    : { name: null, released: null, reason: pd.reason ?? 'patch_not_established' };
  const names = heroNames(trace, language);
  const gm = gameModeOf(match);
  return {
    seat, language, ctx,
    tools: AGENT_TOOLS.map(({ name, description, input_schema }) => ({ name, description, input_schema })),
    legacyTools: LEGACY_AGENT_TOOL_NAMES,
    /** Count n web searches already made (a resumed review's): the limit is per review, not per restart. */
    spendSearches: (n) => webSearch?.spend?.(n),
    runTool: (name, args, runOpts = {}) => (
      name === WEB_SEARCH_TOOL.name
        ? webSearch(args ?? {}, { patch: gamePatch, ...(runOpts?.signal ? { signal: runOpts.signal } : {}) })
        : withHeroNames(withChildRefHints(roshanGapPointsToTool(runAgentLookup(trace, name, args, ctx), trace)), names, language)
    ),
    patch: (({ name, hotfix, exact, how, reason }) => ({ name, ...(hotfix ? { hotfix } : {}), exact, ...(how ? { known_from: how } : {}), ...(exact ? {} : { reason }) }))(pd),
    context: {
      match_id: trace.match_id,
      player_hero: seat.key,
      hero_names: names,
      place_names: placeNames(language),
      ...(gm.game_mode != null ? { game_mode: gm.game_mode, is_turbo: gm.is_turbo } : {}),
      ...(scoreboard(match, seat.key) ? { scoreboard: scoreboard(match, seat.key) } : {}),
    },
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
  ...Object.values(ABILITY_DATA.heroes ?? {}).flat().filter((a) => a?.id).map((a) => [a.id, { en: a.en, zh: a.zh, ru: a.en, es: a.en }]),
  ...Object.entries(ABILITY_DATA.granted ?? {}).map(([k, a]) => [k, { en: a.en, zh: a.zh, ru: a.en, es: a.en, by: a.by }]),
]);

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
 * A stored review whose finding has "0" for its advice: written before nameHeroes stopped turning an empty
 * `fix` into "0" in reviews without Chinese place names. "0" was never advice; it is given back as empty, which
 * the page does not show. Nothing else is touched.
 */
export function withoutZeroFix(review) {
  if (!review || typeof review !== 'object' || !Array.isArray(review.findings)) return review;
  if (!review.findings.some((f) => f && typeof f === 'object' && f.fix === '0')) return review;
  return { ...review, findings: review.findings.map((f) => (f && typeof f === 'object' && f.fix === '0' ? { ...f, fix: '' } : f)) };
}

/**
 * Replace engine hero keys the model let through ("skywrath_mage", "sven")
 * with the reader's names. Whole identifiers only, longest first; `refs` are
 * handles and are never touched.
 */
export function nameHeroes(review, names, places = {}) {
  const heroOnly = names && typeof names === 'object' ? names : {};
  const merged = { ...places, ...heroOnly };
  const keys = Object.keys(merged).filter((k) => merged[k] && merged[k] !== k).sort((a, b) => b.length - a.length);
  const hasMisnames = matchHeroMisnames(heroOnly).length > 0;
  if (!keys.length && !hasMisnames) return review;
  const re = keys.length ? new RegExp(`(?<![A-Za-z0-9_:])(${keys.join('|')})(?![A-Za-z0-9_:])`, 'g') : null;
  const cjkNames = [...new Set(Object.values(places).filter((n) => /^[\u3400-\u9fff]+$/.test(n)))].sort((a, b) => b.length - a.length).map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const C = '[\\u3400-\\u9fff\\uff00-\\uffef\\u3000-\\u303f]';
  // No Chinese place name (every English and Russian review): nothing to tighten. A pattern meant to match
  // nothing must not stand in here — /$^/ matches the empty string, and the replacement then wrote its offset: "0".
  const tight = cjkNames.length ? new RegExp(`(?:(${C}) +)?(${cjkNames.join('|')})(?: +(?=${C}))?`, 'g') : null;
  const fix = (v) => {
    if (typeof v !== 'string' || !v) return v;
    let s = stripHandles(v);
    if (re) s = s.replace(re, (k) => merged[k]);
    if (tight) s = s.replace(tight, (m, before, name) => `${before ?? ''}${name}`);
    return hasMisnames ? normalizeZhHeroMisnames(s, heroOnly) : s;
  };
  const list = (v) => (Array.isArray(v) ? v : []);
  const fixEv = (ev) => list(ev).map((e) => (e && typeof e === 'object' ? { ...e, fact: fix(e.fact) } : e));
  const fixFigure = (card) => (card.headline && typeof card.headline === 'object' && !Array.isArray(card.headline) ? { headline: { ...card.headline, label: fix(card.headline.label) } } : {});
  return {
    ...review,
    verdict: fix(review.verdict),
    ...(Array.isArray(review.highlights) ? { highlights: review.highlights.map((h) => (h && typeof h === 'object' ? { ...h, title: fix(h.title), detail: fix(h.detail), ...fixFigure(h), ...(Array.isArray(h.evidence) ? { evidence: fixEv(h.evidence) } : {}) } : h)) } : {}),
    ...(Array.isArray(review.chapters) ? { chapters: review.chapters.map((c) => (c && typeof c === 'object' ? { ...c, title: fix(c.title), analysis: fix(c.analysis), evidence: fixEv(c.evidence) } : c)) } : {}),
    blind_spots: list(review.blind_spots).map(fix),
    findings: list(review.findings).map((f) => (f && typeof f === 'object' ? { ...f, title: fix(f.title), claim: fix(f.claim), ...fixFigure(f), fix: fix(f.fix), evidence: fixEv(f.evidence) } : f)),
    ...(review.game_plan && typeof review.game_plan === 'object' && !Array.isArray(review.game_plan) ? { game_plan: { ...Object.fromEntries(Object.entries(review.game_plan).map(([k, v]) => [k, PLAN_TEXTS.includes(k) ? fix(v) : v])), evidence: fixEv(review.game_plan.evidence) } } : {}),
    ...(review.next_game_focus && typeof review.next_game_focus === 'object' && !Array.isArray(review.next_game_focus) ? {
      next_game_focus: {
        ...review.next_game_focus,
        title: fix(review.next_game_focus.title),
        cue: fix(review.next_game_focus.cue),
        action: fix(review.next_game_focus.action),
        why: fix(review.next_game_focus.why),
      },
    } : {}),
    ...(review.draft_blueprint && typeof review.draft_blueprint === 'object' && !Array.isArray(review.draft_blueprint) ? {
      draft_blueprint: {
        ...review.draft_blueprint,
        ...Object.fromEntries(BLUEPRINT_TEXTS.filter((k) => typeof review.draft_blueprint[k] === 'string').map((k) => [k, fix(review.draft_blueprint[k])])),
        ...(Array.isArray(review.draft_blueprint.my_team_roles) ? {
          my_team_roles: review.draft_blueprint.my_team_roles.map((r) => (r && typeof r === 'object' ? { ...r, job: fix(r.job) } : r)),
        } : {}),
        ...(Array.isArray(review.draft_blueprint.enemy_roles) ? {
          enemy_roles: review.draft_blueprint.enemy_roles.map((r) => (r && typeof r === 'object' ? { ...r, job: fix(r.job) } : r)),
        } : {}),
      },
    } : {}),
  };
}
