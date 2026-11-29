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
  tempoReport,
} from '../../packages/review-engine/src/trace/index.js';
import { laneReport } from './knowledgeTools.js';
import { buildCheck } from './situationTools.js';
import { farmReport } from './farmReport.js';
import { windowReport } from './windowReport.js';
import { fightReport } from './fightReport.js';
import { wardReport } from './wardReport.js';
import { macroReport } from './macroReport.js';
import { decisionPoints } from './decisionPoints.js';
import { roshanReport } from './roshanReport.js';
import { FOCUS_DOMAINS, MAX_REFS } from './review/schema.js';
import { collectFacts, isMechanicalQuota, sightClaims, str, verifyText } from './review/verify.js';
import { heroNames, nameHeroes } from './review/toolkit.js';
import { parseTranslationJson } from './review/translate.js';
import { placeNames } from './places.js';
import { createUsageAccumulator } from './usage.js';

export const FOCUS_CHECK_SCHEMA = 'dota2.ai/focus-check@1';
export const FOCUS_VERDICTS = ['practiced', 'needs_work', 'not_triggered'];

const MAX_TITLE = 160;
const MAX_FIELD = 320;
const MAX_CANDIDATE_REFS = 24;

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
  if ([title, cue, action, why].some((s) => sightClaims(s).length > 0)) return { error: 'invalid_focus' };
  const model = typeof raw.model === 'string' && raw.model.trim() ? raw.model.trim() : null;
  return {
    hero,
    lang: normalizeUiLang(raw.lang),
    model,
    focus: { title, cue, action, why, check_domain: domain },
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

/**
 * Deterministically extract ONLY the 1–2 relevant tool outputs for a Focus Card's `check_domain`.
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
  const ctx = { lang: language, match, perspective: seat.key };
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
  const build = () => (Array.isArray(trace.deaths) && Array.isArray(trace.items)
    ? safeRun(() => buildCheck(trace, { hero: seat.key }, ctx))
    : null);
  const items = () => (Array.isArray(trace.items) ? safeRun(() => itemTimeline(trace, { hero: seat.key })) : null);
  const wards = () => safeRun(() => wardReport(trace, { hero: seat.key }));
  const macro = () => safeRun(() => macroReport(trace, { hero: seat.key }));
  const decisions = () => (hasCoreMatch && Array.isArray(trace.items) && Array.isArray(trace.states)
    ? safeRun(() => decisionPoints(trace, { hero: seat.key }, ctx))
    : null);
  const roshan = () => (Array.isArray(trace.roshan_kills) || Array.isArray(trace.items)
    ? safeRun(() => roshanReport(trace, { hero: seat.key }))
    : null);

  switch (domain) {
    case 'laning_trading':
      tools.lane_report = lane();
      tools.match_overview = overview();
      break;
    case 'early_rotation':
      tools.lane_report = lane();
      tools.tempo_report = tempo();
      break;
    case 'midgame_farm_tempo':
      tools.farm_report = farm();
      tools.window_report = win();
      break;
    case 'fight_positioning_and_spells':
      tools.fight_report = fight();
      tools.match_overview = overview();
      break;
    case 'item_timing_and_answer':
      tools.build_check = build();
      tools.item_timeline = items();
      break;
    case 'warding_and_smokes':
      tools.ward_report = wards();
      tools.macro_report = macro();
      break;
    case 'post_fight_objectives':
      tools.decision_points = decisions();
      tools.roshan_report = roshan();
      break;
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
  const candidateRefs = [...validRefs].slice(0, MAX_CANDIDATE_REFS);

  return {
    hero: seat.key,
    lang: language,
    meta,
    tools,
    sources,
    validRefs,
    candidateRefs,
    heroNames: hNames,
    placeNames: pNames,
  };
}

function focusCheckSystem(lang) {
  return `${deepseekLanguageLock(lang)}

You are a candid Dota 2 coach evaluating whether a player applied ONE non-mechanical Focus Card in a follow-up match.
You receive the Focus Card (\`title\`, \`cue\`, \`action\`, \`why\`, \`check_domain\`) and pre-extracted factual replay tool outputs for that domain.

OUTPUT: return ONLY one JSON object (no markdown fences, no extra text):
{
  "verdict": "practiced" | "needs_work" | "not_triggered",
  "commentary": "1-2 direct factual sentences in the requested language grounded ONLY in the provided tool outputs",
  "refs": ["exact_ref_1", "exact_ref_2"]
}

RULES:
- \`practiced\`: the cue situation clearly appeared in this match and the replay facts show the player applied the focus action.
- \`needs_work\`: the cue situation clearly appeared in this match and the replay facts show the player missed the cue or repeated the old habit.
- \`not_triggered\`: this match did not clearly trigger the cue situation, OR required replay fields for this domain are missing/null (\`gaps\`). Unknown is never "needs_work".
- Every clock time (m:ss) and number in \`commentary\` MUST appear verbatim in the provided tool outputs.
- Replays have NO fog of war / vision data: NEVER state who saw whom or "had no vision".
- \`refs\`: 0–${MAX_REFS} exact ref strings copied from \`candidate_refs\` (prefer specific child refs when referencing a moment).
- Use the provided \`hero_names\` and \`place_names\` (never raw hero/tool keys).`;
}

/** Drop any sentence that carries a vision claim or fails verifyText, preserving clean sentences. */
function cleanSentences(text, sources) {
  if (typeof text !== 'string' || !text.trim()) return '';
  const parts = text.split(/(?<=[。！？!?])|(?<=\.)\s+/).map((s) => s.trim()).filter(Boolean);
  const kept = parts.filter((s) => sightClaims(s).length === 0 && verifyText(s, sources).ok);
  return kept.join(' ').trim();
}

/**
 * Evaluate a saved Focus Card against a match trace in one lightweight tool-free LLM call (at most 1 repair).
 * @param {{ complete: Function, trace: any, hero: string, lang?: string, focus: { title: string, cue: string, action: string, why?: string, check_domain: string }, match?: any, signal?: AbortSignal }} o
 */
export async function runFocusCheck({ complete, trace, hero, lang = 'en', focus, match = null, signal }) {
  const extracted = extractFocusContext(trace, hero, focus?.check_domain, { match, lang });
  if (!extracted) return { status: 'unknown_hero' };

  const usageAcc = createUsageAccumulator();
  const payload = {
    focus: {
      title: focus.title,
      cue: focus.cue,
      action: focus.action,
      ...(focus.why ? { why: focus.why } : {}),
      check_domain: focus.check_domain,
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
  let check = verifyText(commentary, extracted.sources);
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
      check = verifyText(commentary, extracted.sources);
    }
  }

  if (!check.ok) {
    // Hard invariant: never pass unverified claims or vision sentences through unchecked.
    commentary = cleanSentences(commentary, extracted.sources);
    if (!commentary) verdict = 'not_triggered';
  }

  const refs = [...new Set(rawRefs.filter((r) => typeof r === 'string' && extracted.validRefs.has(r)))].slice(0, MAX_REFS);
  const named = commentary
    ? nameHeroes({ verdict: commentary }, extracted.heroNames, extracted.placeNames).verdict
    : '';
  const usage = usageAcc.snapshot();

  return {
    status: 'ok',
    schema: FOCUS_CHECK_SCHEMA,
    match_id: trace.match_id ?? null,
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
