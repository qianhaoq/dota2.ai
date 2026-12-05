/**
 * The coach chat: one question about one player's game, answered by the
 * agent with the same lookup tools as the deep review. Unlike the old
 * follow-up ("answer only from the report"), it can go and look.
 *
 * The answer is checked like a review's prose (verifyText): times and
 * numbers must be in what the tools returned this turn, in the review, or in
 * the earlier answers of this conversation that came back clean. One repair round; what is still
 * unsupported is reported with the answer, never hidden.
 */
import { deepseekLanguageLock, normalizeUiLang } from '../aiLanguage.js';
import { BLUEPRINT_TEXTS, reviewToolkit, verifyText, nameHeroes, sightClaims, urlClaims } from './deepReview.js';
import { runAgent } from './loop.js';
import { focusFightKey, planByKey, planKey } from './plans.js';
import { activeFocusKey } from './activeFocusKey.js';
import { mergeUsages } from './usage.js';
import { isWebSearchResult } from './webSearch.js';
import { isKbVerifiedSource, isWikiReferenceResult } from './wikiLookup.js';
import { DEGRADED_SOURCE_MODE, createDegradedToolkit, degradedSystemAddendum } from './matchJsonAdapter.js';

export const CHAT_MAX_QUESTION = 500;
export const CHAT_MAX_HISTORY = 6;
const HISTORY_ANSWER_CHARS = 1500;
export const CHAT_BUDGET = { maxSteps: 10, maxToolCalls: 10 };

const NO_VISION_FALLBACK = {
  zh: '录像数据不包含战争迷雾与视野信息，无法判断双方视野；如需了解某一时刻各英雄的具体位置或距离，可以告诉我具体时间点继续查询。',
  en: 'Replay data does not record fog of war or vision, so it cannot tell who could see whom. Ask about a specific clock time for exact hero positions and distances.',
  ru: 'Данные реплея не содержат туман войны и обзор, поэтому нельзя определить, кто кого видел. Укажите время на таймере, чтобы проверить точные позиции и дистанции героев.',
  es: 'Los datos de la repetición no registran la niebla de guerra ni la visión, así que no es posible saber quién veía a quién. Pregunta por un minuto concreto para ver posiciones y distancias exactas.',
};

/** Remove any sentences containing vision/fog claims so unverified sight claims never ship in `status: 'ok'`. */
export function stripSightSentences(text, lang, { fallback } = {}) {
  if (typeof text !== 'string' || !text.trim()) return '';
  const kept = text
    .split(/(?<=[。！？!?\n])|(?<=\.)\s+/)
    .map((s) => s.trim())
    .filter((s) => s && sightClaims(s).length === 0);
  if (kept.length) return kept.join(' ').trim();
  return fallback !== undefined ? fallback : (NO_VISION_FALLBACK[lang] ?? NO_VISION_FALLBACK.en);
}

/** Strip external http(s) URLs (and markdown link wrappers around them) so external links never ship in chat replies. */
export function stripExternalUrls(text) {
  if (typeof text !== 'string' || !text) return '';
  return text
    .replace(/\[([^\]]+)\]\(\s*https?:\/\/[^)\s]+\s*\)/gi, '$1')
    .replace(/\(\s*https?:\/\/[^\s)]+\s*\)/gi, '')
    .replace(/https?:\/\/[^\s，。；：！？（）【】《》「」『』、]+/gi, '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

/**
 * The part of a saved review that was checked against the replay when it was
 * built (verifyReview): verdict, highlights, chapters, each finding's title,
 * claim and evidence, the game plan's rationale and evidence, `draft_blueprint`
 * prose/role jobs, and `next_game_focus.why`.
 * `fix`, `main_reason` and `blind_spots` are advice/judgment/gaps and back nothing in a later answer.
 */
export function checkedPart(review) {
  if (!review || typeof review !== 'object' || Array.isArray(review)) return null;
  const list = (v) => (Array.isArray(v) ? v : []);
  const mapEv = (ev) => list(ev).map((e) => ({ clock: e?.clock, fact: e?.fact }));
  const highlights = list(review.highlights).filter((h) => h && typeof h === 'object');
  const chapters = list(review.chapters).filter((c) => c && typeof c === 'object');
  const gp = review.game_plan && typeof review.game_plan === 'object' && !Array.isArray(review.game_plan) ? review.game_plan : null;
  const bp = review.draft_blueprint && typeof review.draft_blueprint === 'object' && !Array.isArray(review.draft_blueprint) ? review.draft_blueprint : null;
  const bpChecked = bp ? (() => {
    const out = {};
    for (const k of BLUEPRINT_TEXTS) {
      if (typeof bp[k] === 'string') out[k] = bp[k];
    }
    const myRoles = list(bp.my_team_roles)
      .filter((r) => r && typeof r === 'object' && typeof r.job === 'string')
      .map((r) => ({ ...(typeof r.hero === 'string' ? { hero: r.hero } : {}), job: r.job }));
    const enemyRoles = list(bp.enemy_roles)
      .filter((r) => r && typeof r === 'object' && typeof r.job === 'string')
      .map((r) => ({ ...(typeof r.hero === 'string' ? { hero: r.hero } : {}), job: r.job }));
    if (myRoles.length) out.my_team_roles = myRoles;
    if (enemyRoles.length) out.enemy_roles = enemyRoles;
    return Object.keys(out).length ? out : null;
  })() : null;
  const focusWhy = review.next_game_focus && typeof review.next_game_focus === 'object' && typeof review.next_game_focus.why === 'string'
    ? review.next_game_focus.why
    : null;
  return {
    verdict: review.verdict,
    ...(highlights.length ? {
      highlights: highlights.map((h) => ({
        title: h.title, detail: h.detail,
        ...(Array.isArray(h.evidence) && h.evidence.length ? { evidence: mapEv(h.evidence) } : {}),
      })),
    } : {}),
    ...(chapters.length ? {
      chapters: chapters.map((c) => ({
        topic: c.topic, title: c.title, analysis: c.analysis,
        evidence: mapEv(c.evidence),
      })),
    } : {}),
    findings: list(review.findings).map((f) => ({ title: f?.title, claim: f?.claim, evidence: mapEv(f?.evidence) })),
    ...(bpChecked ? { draft_blueprint: bpChecked } : {}),
    // The game plan's prose and evidence were checked; main_reason is a judgment and backs nothing.
    ...(gp ? {
      game_plan: {
        ...(typeof gp.against_your_plan === 'string' ? { against_your_plan: gp.against_your_plan } : {}),
        ...(typeof gp.why === 'string' ? { why: gp.why } : {}),
        evidence: mapEv(gp.evidence),
      },
    } : {}),
    ...(focusWhy ? { next_game_focus: { why: focusWhy } } : {}),
  };
}

export function chatSystem(lang) {
  return `${deepseekLanguageLock(lang)}

You are a Dota 2 coach answering a player's question about one of their games. Speak naturally like a strong human coach: explain what actually happened in the replay, why it mattered, and what concretely to adjust next game.

You have consolidated lookup tools over the parsed replay and patch-accurate Dota 2 data. The review of this game (if one exists) is in the first message. Look moments up in the replay before answering; do not rely on the review alone when a tool can check the question directly.

READING THE TOOLS
- Everything is told from the player's side: "me" is the player, "ally"/"my_team" their team, "enemy" the other. my_team_gold_lead is negative when the player's team is behind.
- Call heroes by the names in hero_names and places by the names in place_names. Never leave an engine key such as "dire_top_lane", or half of one, in the answer.

RULES
- Every time (m:ss) and every number you state about the game must come from a tool result in this conversation or from the review. Quote; do not compute new numbers. For counts, use the counts a tool states.
- Never state what an ability or item does from memory: use reference_lookup with kind "kb" first for patch-verified mechanics, formulas, dispel/BKB/Break/illusion/damage-order rules, item/hero interactions, counters, macro benchmarks, and neutral/unit stats (modes "rule", "hero", "item", "interact", "counters", "macro", "units"), use kind "abilities", "item", or "hero" for patch-exact numeric stats, costs, and cooldowns (plus "matchup" or "patch" for lane baselines and patch notes), use kind "wiki" for deeper Dota 2 Wiki mechanics and tables when KB does not cover the detail, and use ability_audit for what happened in this game. Never quote wiki numbers as match facts, and in English, Russian, or Spanish replies translate any Chinese wiki text cleanly using en_glossary/ru_glossary/es_glossary with zero Chinese characters or Chinese punctuation.
- Asked about the lane or the first ten minutes: call lane_report first (5:00/10:00 last hits, gold and XP, deaths before 10:00, rotations, and how the matchup usually goes). Weigh matchup baselines alongside how_the_lane_went (ganks, deaths, trades) rather than blaming the player or draft blindly.
- Asked about the game plan, strategy, tempo, objectives, or whether an approach fit this line-up: call economy_and_tempo (window_report for the player first, then tempo_report and farm_report; pass ref for full detail on one record) plus draft_and_timing (draft + lineup_timing). In tempo_report "team" is the team of the hero asked about and "opponents" the other.
- When the player says what they were trying to do ("my plan was to take towers early"), take that as their plan — it is theirs to say, the replay cannot show it — and answer three things in this order. One: did what they did fit it, from their own numbers — their items (item_analysis with that plan, or mode "plan"), where they were, the fights they were at, the buildings they damaged. Two: does the public data on these ten heroes support it (draft_and_timing / lineup_timing); when it shows no lean, say the data does not settle it. Three: where it broke — their own play, the team's (they were there and the team still took nothing, or had a window and took little in it), or what the enemy did (their fights turned into buildings; what they had finished by the time the window ended, from economy_and_tempo; who on their side got richest while the team was ahead, and whether they stood by the buildings the team took). An item finished before a window ended is listed beside it, not proven to have ended it: say when it came, not that it closed the window. Name what the numbers point to, and say so plainly when it was not the player's doing. Never tell the player what they "intended" when they have not said it.
- Say a hero was "farming" only when a tool reports doing: "farming" (backed by replay creep kills); otherwise give their location or observed action (and say "pushing" only with building damage). lineup_timing measures each hero alone: say "public games", name the heroes, and do not call a mean of five heroes the line-up's win rate.
- When context shows is_turbo: true (Turbo mode), gold, XP, couriers, and towers are accelerated: evaluate farm and item timings against the other 9 heroes in this match rather than standard-mode GPM or minute baselines.
- Asked about a fight, why it was lost, or where everyone was at a moment: call fight_report for the player (pass fight: n for full detail: participation, ready ultimates/BKBs, what absent heroes were doing and whether TP was ready), fight_timeline, or game_state at that second. A hero not in a fight dealt and took no damage from enemy heroes in it: report what the replay shows them doing, never that they refused.
- Asked about a death (including which death mattered most, or whether you were jumped and chain-locked vs had a cast or positioning mistake): call death_context for the player (then death_context { hero, index: n } for full snapshots, movement_context approach/ally spacing/waypoints, initiation_gap_closers, lethal_drop, hp_pct_at_final_spell_block_start, max_unblocked_gap_after_first_spell_block, spell vs item_blocked_intervals, ready_items_not_used, enemy_context_at_window_start ready/cooldown abilities and key items, attackers_arrived_after_window_start, enemy_active_buffs_in_window, disables landed, enemy ultimates absorbed, nearby fights/objectives; use replay_query mode "track" if you need 1 Hz steps/distances/controls beyond the death window).
- Asked about skill build, ability leveling order, or ultimate timings: call skill_build for that hero.
- Asked about items or builds: call item_analysis (mode "full" for a brief build summary with my_active_item_impact, mode "item_impact" for full active-item use counts, 5 s enemy counter responses, and enemy dispel/BKB/Linken's timing windows, mode "killer_detail" with optional killer for full enemy counter mechanics, mode "timeline" for enemies).
- Asked about wards or vision: call ward_report, death_context (with index for observers_within_1600 at a specific death) and fight_report (each side's observers near each fight). A ward near a spot is not proof the spot was seen; null means this trace has no ward list.
- Asked about smokes, power runes, or buybacks: call macro_report for the player (team smoke timings and 20 s post-break deaths, power-rune activations — never bottled runes or wisdom shrines — buybacks, diebacks, and late-game buyback cost context; liquid gold is known only when the trace records it, else net worth context only).
- Asked why fights were won but the game was not, or what to do after a won fight: call decision_points for the player (pass index for full detail: after each won fight, the enemies still dead and for how long, whether their richest hero was one of them, and whether the winners took a building, Roshan, pushed for nothing, or took nothing; and after_a_tower_fell and fight_after_a_big_item points).
- Asked about Roshan, the Aegis or a Tormentor: call roshan_report for the player (attempt hitters, where the other side stood when it began — position, not vision — Aegis outcome, 300 s buildings/fights). With read_from "aegis_pickups_only", no Aegis in it is not proof no Roshan died.
- Asked why a tower fell, why a push failed, or about objectives: call siege_report for the player (pass push for full detail: hitters, owners near, outcome, where everyone else was when the push began). Being near a building is not defending it. The places it lists are from the push's start: never give them as where a hero was when the building fell. For that second, me_when_it_fell says where the player was, and game_state at fell_at where anyone else was.
- What the tools list under "gaps" is unknown, not false. If the data cannot answer the question (vision, unrecorded wave positions, a Roshan whose Aegis nobody picked up, what teammates said), say so plainly instead of guessing; Roshan is known from roshan_report.
- Never state that a hero was or was not in anyone's vision, or what anyone could see: give the distance or position a tool returned instead.
- Give concrete, replay-grounded coaching advice in natural prose — point to the real in-game cue and decision rather than generic advice ("be more careful", "position better") or rigid boilerplate.
- "It was ready and not pressed" is not a reason on its own: check enemy kill threat, control chains, and whether the spell or item could actually change the outcome before advising its use. An ability under off_cooldown_without_the_mana could not be cast.
- Write for a player, not a programmer: never show tool or field names or raw engine keys. Use the game's names for heroes, abilities and items.
- Speak to the player as "you" throughout, never "he" or "the player".
- Only Dota and this game. For anything else, say you can only help with this review.
- Answer the question first, concisely. No preamble, no recap of the question.`;
}

/** Validate a chat request body. */
export function parseChatBody(body) {
  const question = typeof body?.question === 'string' ? body.question.trim() : '';
  if (!question) return { error: 'empty_question' };
  if (question.length > CHAT_MAX_QUESTION) return { error: 'question_too_long' };
  const hero = typeof body?.hero === 'string' ? body.hero.trim().slice(0, 40) : '';
  if (!hero) return { error: 'invalid_hero' };
  const history = Array.isArray(body?.history) ? body.history.slice(-CHAT_MAX_HISTORY)
    .filter((h) => typeof h?.q === 'string' && typeof h?.a === 'string')
    // Client-supplied history is conversational context only: never trust an untrusted caller's `clean` flag to whitelist facts.
    .map((h) => ({ q: h.q.trim().slice(0, CHAT_MAX_QUESTION), a: h.a.trim().slice(0, HISTORY_ANSWER_CHARS), clean: false }))
    .filter((h) => h.q && h.a) : [];
  // The plan, optional focus_fight, and optional focus_key the review on the page was made for.
  const plan = planKey(body?.plan);
  const focusFight = focusFightKey(body?.focus_fight);
  const rawFocusKey = body?.focus_key;
  const focusKey = rawFocusKey == null || rawFocusKey === '' ? undefined : activeFocusKey(rawFocusKey);
  if (rawFocusKey != null && rawFocusKey !== '' && !focusKey) return { error: 'invalid_focus_key' };
  // The model that wrote the review on the page, as the page names it: whether it is offered here is the router's to say.
  const model = body?.model == null || body.model === '' ? undefined : typeof body.model === 'string' ? body.model.slice(0, 64) : false;
  return { question, hero, lang: normalizeUiLang(body?.lang), history, plan: plan ?? undefined, focusFight: focusFight ?? undefined, focusKey, model };
}

/** Compact per-call telemetry for chat logs (inlined so lib/agent never imports lib/chatLog.js). */
function compactToolDetails(transcript) {
  return (Array.isArray(transcript) ? transcript : [])
    .filter((t) => typeof t?.name === 'string' && t.name.trim())
    .map((t) => {
      const args = t.args && typeof t.args === 'object' && !Array.isArray(t.args) ? t.args : {};
      const kind = typeof args.kind === 'string' && args.kind.trim() ? args.kind.trim().slice(0, 32) : null;
      const mode = typeof args.mode === 'string' && args.mode.trim() ? args.mode.trim().slice(0, 32) : null;
      const res = t.result;
      const hasObjRes = Boolean(res && typeof res === 'object' && !Array.isArray(res));
      const ok = hasObjRes && !res.error;
      const had_gaps = hasObjRes ? (Array.isArray(res.gaps) && res.gaps.length > 0) : undefined;
      return {
        name: t.name.trim().slice(0, 64),
        ...(kind ? { kind } : {}),
        ...(mode ? { mode } : {}),
        ok,
        ...(hasObjRes ? { had_gaps } : {}),
      };
    });
}

/**
 * @param {{ complete: Function, trace?: any, degradedMatch?: any, hero: string, lang?: string, plan?: string | null, focusFight?: string | null, match?: any, review?: any, question: string, history?: { q: string, a: string, clean?: boolean }[], signal?: AbortSignal, onEvent?: (e: object) => void, webSearch?: (args: any) => Promise<object> }} o
 * @returns {Promise<{ status: 'ok' | 'unknown_hero' | 'no_answer', source_mode?: string, text?: string, unverified?: { kind: string, text: string }[], tool_calls?: object[], tool_details?: object[], repair_rounds?: number, usage?: object }>}
 */
export async function runChat({ complete, trace = null, degradedMatch = null, hero, lang, plan = null, focusFight = null, match = null, review = null, question, history = [], signal, onEvent, webSearch }) {
  const isDegraded = Boolean(!trace && degradedMatch);
  const kit = isDegraded
    ? createDegradedToolkit(degradedMatch, hero, { lang, webSearch })
    : reviewToolkit({ trace, hero, lang, match, webSearch });
  if (!kit) return { status: 'unknown_hero' };
  // The plan and optional focus fight the player named for this game, if they did.
  const stated = planByKey(planKey(plan));
  const ffKey = isDegraded ? null : focusFightKey(focusFight);
  const first = `${JSON.stringify(kit.context)}${stated ? `\n\nThe player says their plan this game was to ${stated.for_the_model} (in their words: "${stated.said[kit.language] ?? stated.said.en}").` : ''}${ffKey ? `\n\nThe player tagged ${ffKey} as their suspected turning-point fight.` : ''}\n\nReview of this game: ${review ? JSON.stringify(review) : 'none yet'}`;
  const messages = [{ role: 'user', content: first }, { role: 'assistant', content: 'Understood.' }];
  for (const h of history) messages.push({ role: 'user', content: h.q }, { role: 'assistant', content: h.a });
  messages.push({ role: 'user', content: question });
  let streamedText = '';
  const trackEvent = onEvent
    ? (e) => {
        if (e?.type === 'text_delta' && typeof e.delta === 'string') streamedText += e.delta;
        else if (e?.type === 'text_reset') streamedText = '';
        onEvent(e);
      }
    : undefined;
  const system = isDegraded ? `${chatSystem(kit.language)}${degradedSystemAddendum(kit.language)}` : chatSystem(kit.language);
  const base = { complete, system, tools: kit.tools, extraKnownTools: kit.legacyTools, runTool: kit.runTool, signal, onEvent: trackEvent, ...CHAT_BUDGET };
  let run = await runAgent({ ...base, streamText: Boolean(onEvent), messages });
  const stageUsages = [run.usage];
  let truncationRetries = run.truncation_retries ?? 0;
  let repairRounds = 0;
  if (run.status !== 'answered' || !run.text.trim()) {
    const usage = mergeUsages(stageUsages);
    const failedTranscript = Array.isArray(run.transcript) ? run.transcript : [];
    return {
      status: 'no_answer',
      tool_calls: failedTranscript.map((t) => ({ name: t.name, args: t.args })),
      tool_details: compactToolDetails(failedTranscript),
      usage,
      usage_source: usage.source,
      repair_rounds: repairRounds,
      truncation_retries: truncationRetries,
    };
  }
  let transcript = run.transcript;
  let telemetryTranscript = [...transcript];
  const firstUsedCalls = transcript.length + (run.duplicate_tool_calls ?? 0);
  // Only server-verified sources back a chat answer: this turn's tool outputs and the verified part of the
  // stored review. Client-supplied `history` is never admitted as a factual verification source.
  const checked = checkedPart(review);
  // A web page is reading for the model, never a fact the answer may state (webSearch.js).
  const sources = () => [kit.context, checked, ...transcript.map((t) => t.result).filter((r) => !isWebSearchResult(r) && !isWikiReferenceResult(r))];
  const kbSources = () => transcript.map((t) => t.result).filter((r) => isKbVerifiedSource(r));
  // Counts the verified review already stated may be repeated without looking them up again.
  const accepted = checked ? [JSON.stringify(checked)] : [];
  let check = verifyText(run.text, sources(), accepted, { lang: kit.language, kbSources: kbSources() });
  if (!check.ok) {
    // The repair runs on what is left of the turn's budget, not on a fresh one, without streaming intermediate drafts.
    repairRounds = 1;
    const left = { maxToolCalls: Math.max(0, CHAT_BUDGET.maxToolCalls - firstUsedCalls), maxSteps: Math.max(1, CHAT_BUDGET.maxSteps - run.steps) };
    const langRepair = check.problems.some((p) => p.kind === 'language')
      ? (kit.language === 'zh'
        ? ' Write the entire reply in Simplified Chinese (简体中文) without raw untranslated English sentences.'
        : ` Translate any leaked Chinese characters and replace all Chinese punctuation cleanly into natural ${kit.language === 'ru' ? 'Russian' : kit.language === 'es' ? 'Spanish' : 'English'} so zero Chinese characters or Chinese punctuation remain.`)
      : '';
    const again = await runAgent({ ...base, streamText: false, ...left, messages: [...run.messages, { role: 'user', content: `These are not in any tool result or in the review: ${check.problems.map((p) => p.text).join(', ')}. Look them up with a tool or rewrite the answer without them.${check.problems.some((p) => p.kind === 'sight') ? ' The replay data has no vision: never say who could see whom; give the distance or position a tool returned instead.' : ''}${langRepair} Reply with the full corrected answer only.` }] });
    stageUsages.push(again.usage);
    truncationRetries += again.truncation_retries ?? 0;
    const repairTranscript = Array.isArray(again.transcript) ? again.transcript : [];
    telemetryTranscript = [...telemetryTranscript, ...repairTranscript];
    if (again.status === 'answered' && again.text.trim()) { run = again; transcript = [...transcript, ...repairTranscript]; check = verifyText(run.text, sources(), accepted, { lang: kit.language, kbSources: kbSources() }); }
  }
  let answerText = run.text;
  let stripped = false;
  if (check.problems.some((p) => p.kind === 'sight')) {
    // Hard invariant (A.3): vision claims must never ship in `status: 'ok'` answers or MCP responses.
    answerText = stripSightSentences(answerText, kit.language);
    stripped = true;
  }
  if (check.problems.some((p) => p.kind === 'url') || urlClaims(answerText).length > 0) {
    // Hard invariant: external URLs must never ship in `status: 'ok'` chat replies.
    answerText = stripExternalUrls(answerText);
    stripped = true;
  }
  if (stripped) {
    check = verifyText(answerText, sources(), accepted, { lang: kit.language, kbSources: kbSources() });
  }
  const usage = mergeUsages(stageUsages);
  const finalText = nameHeroes({ verdict: answerText }, kit.context.hero_names, kit.context.place_names).verdict;
  const streamed = streamedText.length > 0;
  const streamMatches = streamed && streamedText === finalText && check.problems.length === 0;
  return {
    status: 'ok',
    ...(isDegraded ? { source_mode: DEGRADED_SOURCE_MODE } : {}),
    text: finalText,
    unverified: check.problems,
    streamed,
    stream_matches: streamMatches,
    tool_calls: telemetryTranscript.map((t) => ({ name: t.name, args: t.args })),
    tool_details: compactToolDetails(telemetryTranscript),
    repair_rounds: repairRounds,
    truncation_retries: truncationRetries,
    usage_source: usage.source,
    usage,
  };
}
