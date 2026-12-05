/**
 * Lightweight scenario Focus Check (PR-13):
 * Given a saved non-mechanical Focus Card (`next_game_focus`) and a parsed match trace,
 * deterministically extracts ONLY the 1–2 relevant domain tool outputs, runs a single
 * tool-free LLM judgment (`practiced` | `needs_work` | `not_triggered`) with verified
 * commentary and valid refs, and strictly enforces every fact & no-vision invariant.
 */
import { deepseekLanguageLock, normalizeUiLang } from '../aiLanguage.js';
import {
  itemTimeline,
  linkHeroNames,
  matchOverview,
  runTraceTool,
  tempoReport,
} from '../../packages/review-engine/src/trace/index.js';
import { laneReport } from './knowledgeTools.js';
import { buildCheck } from './situationTools.js';
import { draftReport } from './draftReport.js';
import { farmReport } from './farmReport.js';
import { windowReport } from './windowReport.js';
import { fightReport } from './fightReport.js';
import { wardReport } from './wardReport.js';
import { macroReport } from './macroReport.js';
import { saveReport } from './saveReport.js';
import { decisionPoints } from './decisionPoints.js';
import { roshanReport } from './roshanReport.js';
import { economyOverview } from './economyOverview.js';
import { fightOverview } from './fightOverview.js';
import { deathOverview } from './deathOverview.js';
import { decisionOverview } from './decisionOverview.js';
import { patchForGame } from './patchData.js';
import { ultimateOf, ultimatesOf } from './ultimates.js';
import { FOCUS_DOMAINS, MAX_REFS } from './review/schema.js';
import { collectFacts, isMechanicalQuota, pastSightClaims, sightClaims, str, verifyText } from './review/verify.js';
import { heroNames, nameHeroes } from './review/toolkit.js';
import { parseTranslationJson } from './review/translate.js';
import { placeNames } from './places.js';
import { createUsageAccumulator } from './usage.js';
import { DEGRADED_SOURCE_MODE, createDegradedToolkit } from './matchJsonAdapter.js';

export const FOCUS_CHECK_SCHEMA = 'dota2.ai/focus-check@1';
export const FOCUS_VERDICTS = ['practiced', 'needs_work', 'not_triggered'];

export const DEGRADED_SUPPORTED_FOCUS_DOMAINS = new Set([
  'laning_trading',
  'midgame_farm_tempo',
  'item_timing_and_answer',
  'warding_and_smokes',
  'post_fight_objectives',
  'buyback_discipline',
]);

export const DEGRADED_UNSUPPORTED_FOCUS_DOMAINS = new Set([
  'early_rotation',
  'fight_positioning_and_spells',
]);

const MAX_TITLE = 160;
const MAX_FIELD = 320;
const MAX_META = 40;
const MAX_CANDIDATE_REFS = 24;

const NO_DATA_COMMENTARY = {
  en: 'This replay lacks the required data for this focus domain, so it cannot be evaluated.',
  zh: '本局录像缺少该练习维度所需的数据，暂无法判断。',
  ru: 'В записи этого матча нет нужных данных для оценки этого фокуса.',
  es: 'A esta repetición le faltan los datos necesarios para este objetivo, por lo que no se puede evaluar.',
};

const EXPIRED_1HZ_COMMENTARY = {
  en: 'Valve\'s .dem replay for this match has expired, so 1 Hz positioning, rotations, and spell cast timings are unavailable in OpenDota parsed data alone.',
  zh: '本局 Valve .dem 录像已过期，仅凭 OpenDota 解析数据缺少 1 Hz 站位、游走与技能施放时机，无法评估该维度。',
  ru: 'Реплей Valve (.dem) для этого матча истёк, поэтому посекундные позиции, ротации и тайминги способностей недоступны по одним данным OpenDota.',
  es: 'La repetición .dem de Valve para esta partida ha caducado, así que las posiciones a 1 Hz, rotaciones y tiempos de habilidades no están disponibles solo con OpenDota.',
};

/**
 * Parse and validate the POST `/api/agent/:matchId/focus-check` request body.
 * @param {any} raw
 */
export function parseFocusCheckBody(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'invalid_input' };
  const hero = typeof raw.hero === 'string' ? raw.hero.trim() : '';
  if (!hero) return { error: 'invalid_hero' };
  const f = raw.focus;
  if (!f || typeof f !== 'object' || Array.isArray(f)) return { error: 'invalid_focus' };
  const domain = typeof f.check_domain === 'string' ? f.check_domain.trim() : '';
  if (!FOCUS_DOMAINS.includes(domain)) return { error: 'invalid_focus' };
  const title = str(f.title)?.slice(0, MAX_TITLE) ?? null;
  const cue = str(f.cue)?.slice(0, MAX_FIELD) ?? null;
  const action = str(f.action)?.slice(0, MAX_FIELD) ?? null;
  const why = str(f.why)?.slice(0, MAX_FIELD) ?? '';
  if (!title || !cue || !action) return { error: 'invalid_focus' };
  if ([title, cue, action, why].some(isMechanicalQuota)) return { error: 'invalid_focus' };
  if ([title, cue, action].some((s) => pastSightClaims(s).length > 0) || (why && sightClaims(why).length > 0)) {
    return { error: 'invalid_focus' };
  }
  const sourceHeroRaw = str(f.source_hero ?? raw.source_hero)?.slice(0, MAX_META) ?? null;
  const sourceRoleRaw = str(f.source_role ?? raw.source_role)?.slice(0, MAX_META) ?? null;
  if ([sourceHeroRaw, sourceRoleRaw].some((s) => s && (isMechanicalQuota(s) || sightClaims(s).length > 0))) {
    return { error: 'invalid_focus' };
  }
  const model = typeof raw.model === 'string' && raw.model.trim() ? raw.model.trim() : null;
  return {
    hero,
    lang: normalizeUiLang(raw.lang),
    model,
    focus: {
      title,
      cue,
      action,
      why,
      check_domain: domain,
      ...(sourceHeroRaw ? { source_hero: sourceHeroRaw } : {}),
      ...(sourceRoleRaw ? { source_role: sourceRoleRaw } : {}),
    },
  };
}

/**
 * Safely invoke a tool function; never throw on incomplete/blanked traces.
 */
function safeRun(fn) {
  try {
    const out = fn();
    return out && typeof out === 'object' ? out : null;
  } catch {
    return null;
  }
}

/** Round-robin candidate refs across non-null tools so one verbose tool never crowds out others. */
function sampleBalancedRefs(nonNullTools, limit = MAX_CANDIDATE_REFS) {
  const buckets = nonNullTools
    .map((t) => [...collectFacts([t]).refs.keys()])
    .filter((list) => list.length > 0);
  const out = [];
  const seen = new Set();
  let round = 0;
  while (out.length < limit) {
    let progressed = false;
    for (const bucket of buckets) {
      if (round < bucket.length) {
        progressed = true;
        const ref = bucket[round];
        if (!seen.has(ref)) {
          seen.add(ref);
          out.push(ref);
          if (out.length >= limit) break;
        }
      }
    }
    if (!progressed) break;
    round += 1;
  }
  return out;
}

/** Whether at least one extracted domain tool contains usable replay facts for this focus domain. */
function hasUsableToolData(tools, domain) {
  for (const [key, val] of Object.entries(tools)) {
    if (!val || typeof val !== 'object' || val.error || val.read === false) continue;
    if (key === 'macro_report') {
      if (domain === 'warding_and_smokes') {
        if (val.smokes != null || val.runes != null) return true;
        continue;
      }
      if (domain === 'buyback_discipline') {
        if (val.buybacks != null || val.my_late_deaths_after_30_00 != null) return true;
        continue;
      }
      if (val.smokes != null || val.buybacks != null || val.runes != null || val.my_late_deaths_after_30_00 != null) return true;
      continue;
    }
    return true;
  }
  return false;
}

/**
 * Deterministically extract ONLY the relevant domain tool outputs for a Focus Card's `check_domain`.
 * Unknown/missing trace fields stay `null` or `gaps` (never fabricated as `0` or `false`).
 */
export function extractFocusContext(rawTrace, heroKey, domain, { match = null, lang = 'en' } = {}) {
  if (!rawTrace || typeof rawTrace !== 'object' || !Array.isArray(rawTrace.heroes)) return null;
  if (!FOCUS_DOMAINS.includes(domain)) return null;
  const trace = linkHeroNames(rawTrace);
  const normHero = String(heroKey ?? '').trim().toLowerCase().replace(/^npc_dota_hero_/, '').replace(/[\s-]+/g, '_');
  const seat = trace.heroes.find((h) => h.key === normHero);
  if (!seat) return null;

  const language = normalizeUiLang(lang);
  const pd = patchForGame(trace.match_id, match);
  const gamePatch = pd.exact ? pd.name : null;
  const ctx = {
    lang: language,
    match,
    perspective: seat.key,
    ultimateOf,
    ultimatesOf,
    patchItems: pd.items,
  };
  const hasCoreMatch = Array.isArray(trace.buildings) && Array.isArray(trace.deaths);
  const tools = {};

  const overview = () => (hasCoreMatch ? safeRun(() => matchOverview(trace, {}, { perspective: seat.key, match })) : null);
  const lane = () => {
    const out = safeRun(() => laneReport(trace, { hero: seat.key }, ctx));
    if (!out || Array.isArray(trace.deaths)) return out;
    // Unknown is not false: when trace.deaths is absent, never expose fabricated 0 / [] death counts.
    const next = {
      ...out,
      my_deaths_before_10_00_total: null,
      my_deaths_before_10_00: null,
      gaps: [
        ...(Array.isArray(out.gaps) ? out.gaps : []),
        { topic: 'deaths', reason: 'no_deaths_in_trace' },
      ],
    };
    if (next.lane_visit_counts && typeof next.lane_visit_counts === 'object') {
      next.lane_visit_counts = {
        ...next.lane_visit_counts,
        my_team_deaths_in_enemy_visits: null,
        enemy_deaths_in_enemy_visits: null,
        my_team_deaths_in_my_team_visits: null,
        enemy_deaths_in_my_team_visits: null,
      };
    }
    if (next.how_the_lane_went && typeof next.how_the_lane_went === 'object') {
      next.how_the_lane_went = {
        ...next.how_the_lane_went,
        ...(next.how_the_lane_went.enemy_visits && typeof next.how_the_lane_went.enemy_visits === 'object'
          ? { enemy_visits: { ...next.how_the_lane_went.enemy_visits, my_team_deaths_in_them: null, enemy_deaths_in_them: null } }
          : {}),
        ...(next.how_the_lane_went.my_team_visits && typeof next.how_the_lane_went.my_team_visits === 'object'
          ? { my_team_visits: { ...next.how_the_lane_went.my_team_visits, my_team_deaths_in_them: null, enemy_deaths_in_them: null } }
          : {}),
      };
    }
    return next;
  };
  const tempo = () => (hasCoreMatch ? safeRun(() => tempoReport(trace, { hero: seat.key }, ctx)) : null);
  const farm = () => (hasCoreMatch ? safeRun(() => farmReport(trace, { hero: seat.key }, ctx)) : null);
  const win = () => (hasCoreMatch ? safeRun(() => windowReport(trace, { hero: seat.key }, ctx)) : null);
  const fight = () => (Array.isArray(trace.deaths) && Array.isArray(trace.states) && Array.isArray(trace.damage)
    ? safeRun(() => fightReport(trace, { hero: seat.key }, ctx))
    : null);
  const death = () => (Array.isArray(trace.deaths) && Array.isArray(trace.states)
    ? safeRun(() => runTraceTool(trace, 'death_context', { hero: seat.key }, ctx))
    : null);
  const saves = () => (Array.isArray(trace.deaths) && Array.isArray(trace.damage) && (Array.isArray(trace.casts) || Array.isArray(trace.item_uses))
    ? safeRun(() => saveReport(trace, { hero: seat.key }))
    : null);
  const build = () => (Array.isArray(trace.deaths) && Array.isArray(trace.items)
    ? safeRun(() => buildCheck(trace, { hero: seat.key, detail: 'brief' }, ctx))
    : null);
  const items = () => (Array.isArray(trace.items) ? safeRun(() => itemTimeline(trace, { hero: seat.key }, ctx)) : null);
  const compactDraft = () => {
    const d = safeRun(() => draftReport(trace, { hero: seat.key }, ctx));
    if (!d || d.error) return null;
    return {
      ref: d.ref,
      hero: d.hero,
      lineups: {
        my_team: (d.lineups?.my_team ?? []).map((x) => ({ hero: x.hero, inferred_position: x.inferred_position })),
        enemy: (d.lineups?.enemy ?? []).map((x) => ({ hero: x.hero, inferred_position: x.inferred_position })),
      },
      team_structure: d.team_structure ?? null,
    };
  };
  const wards = () => safeRun(() => wardReport(trace, { hero: seat.key }));
  const macro = () => safeRun(() => macroReport(trace, { hero: seat.key }));
  const decisions = () => (hasCoreMatch && Array.isArray(trace.items) && Array.isArray(trace.states)
    ? safeRun(() => decisionPoints(trace, { hero: seat.key }, ctx))
    : null);
  const roshan = () => (Array.isArray(trace.roshan_kills) || Array.isArray(trace.items)
    ? safeRun(() => roshanReport(trace, { hero: seat.key }))
    : null);

  const stripOpenHint = (x) => (x && typeof x === 'object' && !Array.isArray(x) && 'open_one_in_full' in x
    ? (({ open_one_in_full: _o, ...rest }) => rest)(x)
    : x);
  const focusFightReport = (full) => {
    if (!full || typeof full !== 'object' || full.error || !Array.isArray(full.fights)) return full;
    const ov = stripOpenHint(fightOverview(full));
    const enrichSide = (briefSide, fullSide) => {
      if (!briefSide || typeof briefSide !== 'object' || !fullSide || typeof fullSide !== 'object') return briefSide;
      return {
        ...briefSide,
        ...(fullSide.ultimates_ready !== undefined ? { ultimates_ready: fullSide.ultimates_ready } : {}),
        ...(fullSide.ultimates_not_ready !== undefined ? { ultimates_not_ready: fullSide.ultimates_not_ready } : {}),
      };
    };
    return {
      ...ov,
      fights: ov.fights.map((row, idx) => {
        const src = full.fights[idx];
        if (!row || typeof row !== 'object' || !src || typeof src !== 'object') return row;
        return {
          ...row,
          ...(row.my_team ? { my_team: enrichSide(row.my_team, src.my_team) } : {}),
          ...(row.enemy ? { enemy: enrichSide(row.enemy, src.enemy) } : {}),
        };
      }),
    };
  };

  switch (domain) {
    case 'laning_trading':
      tools.lane_report = lane();
      tools.match_overview = overview();
      break;
    case 'early_rotation':
      tools.lane_report = lane();
      tools.tempo_report = tempo();
      break;
    case 'midgame_farm_tempo': {
      const f = farm();
      const w = win();
      const eco = economyOverview({ ...(f ? { farm: f } : {}), ...(w ? { windows: w } : {}) }, seat.key);
      tools.farm_report = f ? stripOpenHint(eco.farm) : null;
      tools.window_report = w ? stripOpenHint(eco.windows) : null;
      break;
    }
    case 'fight_positioning_and_spells': {
      const f = fight();
      const d = death();
      tools.fight_report = f ? focusFightReport(f) : null;
      tools.death_context = d ? stripOpenHint(deathOverview(d, { gamePatch })) : null;
      tools.save_report = saves();
      tools.match_overview = overview();
      break;
    }
    case 'item_timing_and_answer': {
      const b = build();
      const it = items();
      tools.build_check = b;
      tools.item_timeline = it;
      tools.draft_summary = (b || it) ? compactDraft() : null;
      break;
    }
    case 'warding_and_smokes':
      tools.ward_report = wards();
      tools.macro_report = macro();
      break;
    case 'post_fight_objectives': {
      const dec = decisions();
      tools.decision_points = dec ? stripOpenHint(decisionOverview(dec)) : null;
      tools.roshan_report = roshan();
      break;
    }
    case 'buyback_discipline':
      tools.macro_report = macro();
      tools.match_overview = overview();
      break;
    default:
      return null;
  }

  const hNames = heroNames(trace, language);
  const pNames = placeNames(language);
  const meta = {
    match_id: trace.match_id ?? null,
    player_hero: seat.key,
    domain,
    hero_names: hNames,
    place_names: pNames,
  };
  const nonNullTools = Object.values(tools).filter(Boolean);
  const sources = [meta, ...nonNullTools];
  const known = collectFacts(sources);
  const validRefs = new Set(known.refs.keys());
  const candidateRefs = sampleBalancedRefs(nonNullTools, MAX_CANDIDATE_REFS);
  const hasUsableData = hasUsableToolData(tools, domain);

  return {
    hero: seat.key,
    lang: language,
    meta,
    tools,
    sources,
    validRefs,
    candidateRefs,
    hasUsableData,
    heroNames: hNames,
    placeNames: pNames,
  };
}

function focusCheckSystem(lang) {
  return `${deepseekLanguageLock(lang)}

You are a candid Dota 2 coach evaluating whether a player applied ONE non-mechanical Focus Card in a follow-up match.
You receive the Focus Card (\`title\`, \`cue\`, \`action\`, \`why\`, \`check_domain\`, and optional \`source_hero\`/\`source_role\`) and pre-extracted factual replay tool outputs for that domain.

OUTPUT: return ONLY one JSON object (no markdown fences, no extra text):
{
  "verdict": "practiced" | "needs_work" | "not_triggered",
  "commentary": "1-2 direct factual sentences in the requested language grounded ONLY in the provided tool outputs",
  "refs": ["exact_ref_1", "exact_ref_2"]
}

RULES:
- \`practiced\`: the cue situation clearly appeared in this match and the replay facts show the player applied the focus action.
- \`needs_work\`: the cue situation clearly appeared in this match and the replay facts show the player missed the cue or repeated the old habit.
- \`not_triggered\`: this match did not clearly trigger the cue situation, OR required replay fields for this domain are missing/null (\`gaps\`), OR \`focus.source_hero\`/\`focus.source_role\` differs from this match's hero/role such that the cue does not apply here. Unknown is never "needs_work".
- Every clock time (m:ss) and number in \`commentary\` MUST appear verbatim in the provided tool outputs.
- Replays have NO fog of war / vision data: NEVER state who saw whom or "had no vision".
- \`refs\`: 0–${MAX_REFS} exact ref strings copied from \`candidate_refs\` (prefer specific child refs when referencing a moment).
- Use the provided \`hero_names\` and \`place_names\` (never raw hero/tool keys).`;
}

/** Drop any sentence that carries a vision claim or fails verifyText, preserving clean sentences. */
function cleanSentences(text, sources, lang) {
  if (typeof text !== 'string' || !text.trim()) return { text: '', dropped: 0 };
  const parts = text.split(/(?<=[。！？!?])|(?<=\.)\s+/).map((s) => s.trim()).filter(Boolean);
  const kept = parts.filter((s) => sightClaims(s).length === 0 && verifyText(s, sources, [], { lang }).ok);
  return { text: kept.join(' ').trim(), dropped: parts.length - kept.length };
}

/**
 * Deterministically extract domain tool outputs from an OpenDota parsed match JSON
 * for degraded-mode Focus Checks (supported domains only; 1 Hz micro domains stay unsupported).
 */
export function extractDegradedFocusContext(degradedMatch, heroKey, domain, { lang = 'en' } = {}) {
  if (!FOCUS_DOMAINS.includes(domain)) return null;
  const kit = createDegradedToolkit(degradedMatch, heroKey, { lang });
  if (!kit) return null;
  const hero = kit.seat.key;
  const language = kit.language;
  const hNames = kit.context.hero_names;
  const pNames = kit.context.place_names;
  if (DEGRADED_UNSUPPORTED_FOCUS_DOMAINS.has(domain)) {
    return {
      hero,
      lang: language,
      unsupportedExpired1Hz: true,
      meta: { match_id: kit.matchId, player_hero: hero, domain, source_mode: DEGRADED_SOURCE_MODE, hero_names: hNames, place_names: pNames },
      tools: {},
      sources: [],
      validRefs: new Set(),
      candidateRefs: [],
      hasUsableData: false,
      heroNames: hNames,
      placeNames: pNames,
    };
  }
  const tools = {};
  const run = (name, args) => safeRun(() => kit.runTool(name, args));
  switch (domain) {
    case 'laning_trading':
      tools.lane_report = run('lane_report', { hero });
      tools.match_overview = run('match_overview', {});
      break;
    case 'midgame_farm_tempo':
      tools.economy_and_tempo = run('economy_and_tempo', { hero });
      break;
    case 'item_timing_and_answer':
      tools.item_analysis = run('item_analysis', { hero });
      tools.draft_and_timing = run('draft_and_timing', { hero });
      break;
    case 'warding_and_smokes':
      tools.ward_report = run('ward_report', { hero });
      tools.macro_report = run('macro_report', { hero });
      break;
    case 'post_fight_objectives':
      tools.match_overview = run('match_overview', {});
      tools.roshan_report = run('roshan_report', { hero });
      break;
    case 'buyback_discipline':
      tools.macro_report = run('macro_report', { hero });
      tools.match_overview = run('match_overview', {});
      break;
    default:
      return null;
  }
  const meta = {
    match_id: kit.matchId,
    player_hero: hero,
    domain,
    source_mode: DEGRADED_SOURCE_MODE,
    hero_names: hNames,
    place_names: pNames,
  };
  const nonNullTools = Object.values(tools).filter(Boolean);
  const sources = [meta, ...nonNullTools];
  const known = collectFacts(sources);
  const validRefs = new Set(known.refs.keys());
  const candidateRefs = sampleBalancedRefs(nonNullTools, MAX_CANDIDATE_REFS);
  const hasUsableData = hasUsableToolData(tools, domain);
  return {
    hero,
    lang: language,
    unsupportedExpired1Hz: false,
    meta,
    tools,
    sources,
    validRefs,
    candidateRefs,
    hasUsableData,
    heroNames: hNames,
    placeNames: pNames,
  };
}

/**
 * Evaluate a saved Focus Card against a match trace (or OpenDota parsed degraded match)
 * in one lightweight tool-free LLM call (at most 1 repair).
 * @param {{ complete: Function, trace?: any, degradedMatch?: any, hero: string, lang?: string, focus: { title: string, cue: string, action: string, why?: string, check_domain: string, source_hero?: string, source_role?: string }, match?: any, signal?: AbortSignal }} o
 */
export async function runFocusCheck({ complete, trace = null, degradedMatch = null, hero, lang = 'en', focus, match = null, signal }) {
  const isDegraded = Boolean(!trace && degradedMatch);
  const extracted = isDegraded
    ? extractDegradedFocusContext(degradedMatch, hero, focus?.check_domain, { lang })
    : extractFocusContext(trace, hero, focus?.check_domain, { match, lang });
  if (!extracted) return { status: 'unknown_hero' };

  const resolvedMatchId = isDegraded ? (Number(degradedMatch?.match_id) || null) : (trace.match_id ?? null);
  const usageAcc = createUsageAccumulator();
  if (extracted.unsupportedExpired1Hz || !extracted.hasUsableData) {
    const usage = usageAcc.snapshot();
    const copy = extracted.unsupportedExpired1Hz ? EXPIRED_1HZ_COMMENTARY : NO_DATA_COMMENTARY;
    return {
      status: 'ok',
      schema: FOCUS_CHECK_SCHEMA,
      ...(isDegraded ? { source_mode: DEGRADED_SOURCE_MODE } : {}),
      match_id: resolvedMatchId,
      hero: extracted.hero,
      lang: extracted.lang,
      check_domain: focus.check_domain,
      verdict: 'not_triggered',
      commentary: copy[extracted.lang] ?? copy.en,
      refs: [],
      repaired: false,
      unverified: [],
      usage,
      usage_source: usage.source,
    };
  }

  const payload = {
    ...(isDegraded ? { source_mode: DEGRADED_SOURCE_MODE } : {}),
    focus: {
      title: focus.title,
      cue: focus.cue,
      action: focus.action,
      ...(focus.why ? { why: focus.why } : {}),
      check_domain: focus.check_domain,
      ...(focus.source_hero ? { source_hero: focus.source_hero } : {}),
      ...(focus.source_role ? { source_role: focus.source_role } : {}),
    },
    player_hero: extracted.hero,
    hero_names: extracted.heroNames,
    place_names: extracted.placeNames,
    candidate_refs: extracted.candidateRefs,
    tool_outputs: extracted.tools,
  };

  const messages = [{ role: 'user', content: JSON.stringify(payload) }];
  const system = focusCheckSystem(extracted.lang);

  const ask = async (msgs) => {
    const res = await complete({ system, messages: msgs, tools: [], signal });
    usageAcc.add(res?.usage);
    const raw = typeof res?.text === 'string' ? res.text : '';
    const parsed = parseTranslationJson(raw);
    return { raw, parsed };
  };

  const first = await ask(messages);
  let parsed = first.parsed;
  if (!parsed || !FOCUS_VERDICTS.includes(parsed.verdict) || !str(parsed.commentary)) {
    const usage = usageAcc.snapshot();
    return { status: 'failed', reason: 'invalid_response', usage, usage_source: usage.source };
  }

  let verdict = parsed.verdict;
  let commentary = str(parsed.commentary) ?? '';
  let rawRefs = Array.isArray(parsed.refs) ? parsed.refs : [];
  let check = verifyText(commentary, extracted.sources, [], { lang: extracted.lang });
  let repaired = false;

  if (!check.ok && !signal?.aborted) {
    repaired = true;
    const repairMsg = `These items in commentary are unsupported or violate replay rules: ${check.problems.map((p) => `${p.kind}:${p.text}`).join(', ')}. Rewrite ONLY the JSON object with the same schema, keeping every clock/number strictly from tool_outputs and removing any vision claims.`;
    const second = await ask([
      ...messages,
      { role: 'assistant', content: first.raw || JSON.stringify(parsed) },
      { role: 'user', content: repairMsg },
    ]);
    if (second.parsed && FOCUS_VERDICTS.includes(second.parsed.verdict) && str(second.parsed.commentary)) {
      verdict = second.parsed.verdict;
      commentary = str(second.parsed.commentary) ?? '';
      if (Array.isArray(second.parsed.refs)) rawRefs = second.parsed.refs;
      check = verifyText(commentary, extracted.sources, [], { lang: extracted.lang });
    }
  }

  const refs = [...new Set(rawRefs.filter((r) => typeof r === 'string' && extracted.validRefs.has(r)))].slice(0, MAX_REFS);
  if (!check.ok) {
    // Hard invariant: never pass unverified claims or vision sentences through unchecked.
    const cleaned = cleanSentences(commentary, extracted.sources, extracted.lang);
    commentary = cleaned.text;
    const hasGroundedSignal = /\d/.test(commentary) || refs.length > 0;
    if (!commentary || (cleaned.dropped > 0 && !hasGroundedSignal && verdict !== 'not_triggered')) {
      verdict = 'not_triggered';
    }
  }

  const named = commentary
    ? nameHeroes({ verdict: commentary }, extracted.heroNames, extracted.placeNames).verdict
    : '';
  const usage = usageAcc.snapshot();

  return {
    status: 'ok',
    schema: FOCUS_CHECK_SCHEMA,
    ...(isDegraded ? { source_mode: DEGRADED_SOURCE_MODE } : {}),
    match_id: resolvedMatchId,
    hero: extracted.hero,
    lang: extracted.lang,
    check_domain: focus.check_domain,
    verdict,
    commentary: named,
    refs,
    repaired,
    unverified: check.problems,
    usage,
    usage_source: usage.source,
  };
}
