/**
 * The lookup tools for one player's game, shared by the deep review and the chat, and the names the
 * reader is given for the engine's keys.
 */
import { heroByKey } from '../../../packages/review-engine/src/staticHeroes.js';
import { normalizeUiLang } from '../../aiLanguage.js';
import { AGENT_DEFAULTS } from '../loop.js';
import { isUltimate } from '../evidence.js';
import { AGENT_TOOLS, capAbilityAuditCasts, runAgentLookup } from '../consolidatedTools.js';
import { buildMatchBrief } from '../matchBrief.js';
import { RELEASES, patchForGame } from '../patchData.js';
import { placeNames } from '../places.js';
import { ultimateOf, ultimatesOf } from '../ultimates.js';
import { gameModeOf } from '../scoreboard.js';
import { attackOf } from '../situation/observedEffects.js';
import { BLUEPRINT_TEXTS, PLAN_TEXTS } from './schema.js';
import { withChildRefHints, withHeroNames } from './toolNames.js';
import { stripHandles } from './verify.js';
import { matchHeroMisnames, normalizeZhHeroMisnames, readerKeyPattern } from './zhHeroNames.js';
import { WEB_SEARCH_TOOL, webSearchFromEnv } from '../webSearch.js';

export { withChildRefHints, withHeroNames };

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
    isUltimate,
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
    matchBrief: () => buildMatchBrief(trace, seat.key, ctx),
    /** Count n web searches already made (a resumed review's): the limit is per review, not per restart. */
    spendSearches: (n) => webSearch?.spend?.(n),
    runTool: (name, args, runOpts = {}) => {
      if (name === WEB_SEARCH_TOOL.name) {
        return webSearch(args ?? {}, { patch: gamePatch, ...(runOpts?.signal ? { signal: runOpts.signal } : {}) });
      }
      const result = withHeroNames(withChildRefHints(roshanGapPointsToTool(runAgentLookup(trace, name, args, ctx), trace)), names, language);
      return name === 'ability_audit' ? fitAudit(result) : result;
    },
    patch: (({ name, hotfix, exact, how, reason }) => ({ name, ...(hotfix ? { hotfix } : {}), exact, ...(how ? { known_from: how } : {}), ...(exact ? {} : { reason }) }))(pd),
    context: {
      match_id: trace.match_id,
      player_hero: seat.key,
      // A hero-specific lookup may deliberately ask how it looked to the
      // opponent. Give both the model and verifier the same visible sides.
      hero_sides: Object.fromEntries(trace.heroes.map(h => [h.key,
        h.key === seat.key ? 'me' : [2, 3].includes(h.team) && [2, 3].includes(seat.team)
          ? (h.team === seat.team ? 'ally' : 'enemy') : null])),
      // Static attack classes from the draft data. An ability, a form or
      // the distance to a victim cannot establish a hero's base attack.
      base_attack_type: Object.fromEntries(trace.heroes.map(h => [
        h.key, attackOf(heroByKey(h.key)?.id)?.type ?? null,
      ])),
      hero_names: names,
      place_names: placeNames(language),
      ...(gm.game_mode != null ? { game_mode: gm.game_mode, is_turbo: gm.is_turbo } : {}),
      ...(scoreboard(match, seat.key) ? { scoreboard: scoreboard(match, seat.key) } : {}),
    },
  };
}

// Richer casts vary widely in size. Keep the existing priority order, totals
// and drill-down refs. Measure after localization, including translated names,
// so the loop never needs to cut a JSON row mid-command.
export function fitAudit(result, budget = AGENT_DEFAULTS.maxToolChars) {
  if (!result?.casts?.length || JSON.stringify(result).length < budget) return result;
  let lo = 0, hi = result.casts.length;
  while (hi - lo > 1) {
    const n = Math.floor((lo + hi) / 2);
    if (JSON.stringify(capAbilityAuditCasts(result, n)).length < budget) lo = n;
    else hi = n;
  }
  return capAbilityAuditCasts(result, lo);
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
  const heroOnly = names && typeof names === 'object' ? names : {};
  const merged = { ...places, ...heroOnly };
  const re = readerKeyPattern(merged);
  const hasMisnames = matchHeroMisnames(heroOnly).length > 0;
  if (!re && !hasMisnames) return review;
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
    ...(Array.isArray(review.story) ? { story: review.story.map((b) => (b && typeof b === 'object' ? { ...b, title: fix(b.title), detail: fix(b.detail), ...(Array.isArray(b.evidence) ? { evidence: fixEv(b.evidence) } : {}) } : b)) } : {}),
    ...(Array.isArray(review.highlights) ? { highlights: review.highlights.map((h) => (h && typeof h === 'object' ? { ...h, title: fix(h.title), detail: fix(h.detail), ...fixFigure(h), ...(Array.isArray(h.evidence) ? { evidence: fixEv(h.evidence) } : {}) } : h)) } : {}),
    blind_spots: list(review.blind_spots).map(fix),
    findings: list(review.findings).map((f) => (f && typeof f === 'object' ? {
      ...f,
      title: fix(f.title),
      claim: fix(f.claim),
      ...fixFigure(f),
      ...(Array.isArray(f.actions) ? {
        actions: f.actions.map((a) => (a && typeof a === 'object' ? { ...a, when: fix(a.when), do: fix(a.do), why: fix(a.why) } : a)),
      } : {}),
      evidence: fixEv(f.evidence),
    } : f)),
    ...(review.game_plan && typeof review.game_plan === 'object' && !Array.isArray(review.game_plan) ? {
      game_plan: {
        ...Object.fromEntries(Object.entries(review.game_plan).map(([k, v]) => [k, PLAN_TEXTS.includes(k) ? fix(v) : v])),
        ...(Array.isArray(review.game_plan.tempo_check) ? {
          tempo_check: review.game_plan.tempo_check.map((t) => (t && typeof t === 'object' ? {
            ...t,
            should: fix(t.should),
            actual: fix(t.actual),
            ...(Array.isArray(t.evidence) ? { evidence: fixEv(t.evidence) } : {}),
          } : t)),
        } : {}),
        evidence: fixEv(review.game_plan.evidence),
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
        ...(Array.isArray(review.draft_blueprint.teamfight_steps) ? {
          teamfight_steps: review.draft_blueprint.teamfight_steps.map(fix),
        } : {}),
      },
    } : {}),
  };
}
