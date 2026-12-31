/**
 * The coach chat: one question about one player's game, answered by the
 * agent with the same lookup tools as the deep review. Unlike the old
 * follow-up ("answer only from the report"), it can go and look.
 *
 * The answer is checked like a review's prose (verifyText): times and
 * numbers must be in what the tools returned this turn or in the verified
 * review (client-supplied conversation history is context only, never a
 * trusted fact source). One repair round; what is still unsupported is
 * reported with the answer, never hidden.
 */
import { replayCopy } from './toolDescriptions.js';
import { deepseekLanguageLock, normalizeUiLang } from '../aiLanguage.js';
import { coachPersonaPromptAddendum, parseCoachId } from './coachPersonaCore.js';
import { collectFacts } from './review/verify.js';
import { BLUEPRINT_TEXTS, reviewToolkit, verifyText, nameHeroes } from './deepReview.js';
import { isWebSearchResult } from './webSearch.js';
import { isKbVerifiedSource, isWikiReferenceResult } from './wikiLookup.js';
import { DEGRADED_SOURCE_MODE, createDegradedToolkit, degradedSystemAddendum } from './matchJsonAdapter.js';
import { AGENT_DEFAULTS, truncateToolResult } from './loop.js';
import {
  MAX_MANIFEST_TOKEN_CHARS,
  NON_REPLAYABLE_CHAT_TOOLS,
  collectReplayCallsFromHistory,
  signTurnManifest,
} from './chatManifest.js';
import {
  runVerifiedTextAgent,
  stripExternalUrls,
  stripSightSentences,
  visibleResultsOf,
} from './verifiedRunner.js';

export { stripExternalUrls, stripSightSentences };

export const CHAT_PROMPT_VERSION = 3;
export const CHAT_MAX_QUESTION = 500;
export const CHAT_MAX_HISTORY = 6;
const HISTORY_ANSWER_CHARS = 1500;
export const CHAT_BUDGET = { maxSteps: 10, maxToolCalls: 10 };

/**
 * The part of a saved review that was checked against the replay when it was
 * built (verifyReview): verdict, highlights, each finding's title,
 * claim and evidence, the game plan's rationale, tempo check and evidence,
 * and `draft_blueprint` prose/role jobs.
 * `actions`, `main_reason` and `blind_spots` are advice/judgment/gaps and back nothing in a later answer.
 */
export function checkedPart(review) {
  if (!review || typeof review !== 'object' || Array.isArray(review)) return null;
  const list = (v) => (Array.isArray(v) ? v : []);
  const mapEv = (ev) => list(ev).map((e) => ({ clock: e?.clock, fact: e?.fact }));
  const highlights = list(review.highlights).filter((h) => h && typeof h === 'object');
  const story = list(review.story).filter((b) => b && typeof b === 'object');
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
    const steps = list(bp.teamfight_steps).filter((s) => typeof s === 'string' && s.trim());
    if (steps.length) out.teamfight_steps = steps;
    return Object.keys(out).length ? out : null;
  })() : null;
  return {
    verdict: review.verdict,
    ...(story.length ? {
      story: story.map((b) => ({
        ...(typeof b.clock === 'string' && b.clock.trim() ? { clock: b.clock } : {}),
        title: b.title,
        detail: b.detail,
        ...(Array.isArray(b.evidence) && b.evidence.length ? { evidence: mapEv(b.evidence) } : {}),
      })),
    } : {}),
    ...(highlights.length ? {
      highlights: highlights.map((h) => ({
        title: h.title, detail: h.detail,
        ...(Array.isArray(h.evidence) && h.evidence.length ? { evidence: mapEv(h.evidence) } : {}),
      })),
    } : {}),
    findings: list(review.findings).map((f) => ({ title: f?.title, claim: f?.claim, evidence: mapEv(f?.evidence) })),
    ...(bpChecked ? { draft_blueprint: bpChecked } : {}),
    // The game plan's prose and evidence were checked; main_reason is a judgment and backs nothing.
    ...(gp ? {
      game_plan: {
        ...(typeof gp.why === 'string' ? { why: gp.why } : {}),
        ...(Array.isArray(gp.tempo_check) && gp.tempo_check.length ? {
          tempo_check: gp.tempo_check
            .filter((t) => t && typeof t === 'object')
            .map((t) => ({
              phase: t.phase,
              ...(typeof t.actual === 'string' ? { actual: t.actual } : {}),
              ...(Array.isArray(t.evidence) && t.evidence.length ? { evidence: mapEv(t.evidence) } : {}),
            })),
        } : {}),
        evidence: mapEv(gp.evidence),
      },
    } : {}),
  };
}

/**
 * @param {string} [lang]
 * @param {string | null} [coach]
 * @param {{ matchHeroKey?: string | null, matchHeroName?: string | null, surface?: 'pvp' | 'pve' | 'player' }} [ctx]
 */
export function chatSystem(lang, coach = null, ctx = undefined) {
  const base = `${deepseekLanguageLock(lang)}\n\n${replayCopy.chat.join('\n')}`;
  const persona = coachPersonaPromptAddendum(coach, lang, { ...ctx, surface: 'pvp' });
  return persona ? `${base}${persona}` : base;
}

/** Validate a chat request body.
 * @returns {{error:string,history?:never,model?:never,coach?:never,question?:never,hero?:never,lang?:never,playhead?:never} |
 *   {error?:never,question:string, hero:string,lang:string,history:any[],model?:string|false,coach?:string,
 *    playhead?:{time:number,focus:string}}}
 */
export function parseChatBody(body) {
  const question = typeof body?.question === 'string' ? body.question.trim() : '';
  if (!question) return { error: 'empty_question' };
  if (question.length > CHAT_MAX_QUESTION) return { error: 'question_too_long' };
  const hero = typeof body?.hero === 'string' ? body.hero.trim().slice(0, 40) : '';
  if (!hero) return { error: 'invalid_hero' };
  const history = Array.isArray(body?.history) ? body.history.slice(-CHAT_MAX_HISTORY)
    .filter((h) => typeof h?.q === 'string' && typeof h?.a === 'string')
    // Client-supplied history prose is conversational context only: never trust an untrusted caller's `clean` flag.
    // Optional server-signed `turn_manifest` tokens are verified by HMAC and replayed deterministically in `runChat`.
    .map((h) => {
      const manifest = typeof h.turn_manifest === 'string' && h.turn_manifest.trim().length > 0 && h.turn_manifest.trim().length <= MAX_MANIFEST_TOKEN_CHARS
        ? h.turn_manifest.trim()
        : null;
      return {
        q: h.q.trim().slice(0, CHAT_MAX_QUESTION),
        a: h.a.trim().slice(0, HISTORY_ANSWER_CHARS),
        clean: false,
        ...(manifest ? { turn_manifest: manifest } : {}),
      };
    })
    .filter((h) => h.q && h.a) : [];
  // The model that wrote the review on the page, as the page names it: whether it is offered here is the router's to say.
  const model = body?.model == null || body.model === '' ? undefined : typeof body.model === 'string' ? body.model.slice(0, 64) : false;
  const coach = parseCoachId(body?.coach) ?? undefined;
  const cursor = body?.playhead;
  if (cursor != null && (!Number.isFinite(cursor.time) || cursor.time < 0 || cursor.time > 86400 ||
    typeof cursor.focus !== 'string' || !/^[a-z][a-z0-9_]{0,50}$/.test(cursor.focus))) return { error: 'invalid_playhead' };
  const request = { question, hero, lang: normalizeUiLang(body?.lang), history, model, coach };
  if (cursor) request.playhead = { time: cursor.time, focus: cursor.focus };
  return request;
}

/**
 * @param {{ complete: Function, trace?: any, degradedMatch?: any, matchId?: string | number | null, hero: string, lang?: string, coach?: string | null, match?: any, review?: any, question: string, playhead?: { time: number, focus: string } | null, resolveReplayTime?: boolean, history?: { q: string, a: string, clean?: boolean, turn_manifest?: string | null }[], manifestSecret?: string, signal?: AbortSignal, onEvent?: (e: object) => void, webSearch?: (args: any) => Promise<object> }} o
 * @returns {Promise<{ status: 'ok' | 'unknown_hero' | 'no_answer', source_mode?: string, text?: string, unverified?: { kind: string, text: string }[], turn_manifest?: string, replay_time?: number, replayed_tool_calls?: number, tool_calls?: object[], tool_details?: object[], repair_rounds?: number, usage?: object }>}
 */
export async function runChat({ complete, trace = null, degradedMatch = null, matchId = null, hero, lang, coach = null, match = null, review = null, question, playhead = null, resolveReplayTime = false, history = [], manifestSecret = undefined, signal, onEvent, webSearch }) {
  const isDegraded = Boolean(!trace && degradedMatch);
  const kit = isDegraded
    ? createDegradedToolkit(degradedMatch, hero, { lang, webSearch })
    : reviewToolkit({ trace, hero, lang, match, webSearch });
  if (!kit) return { status: 'unknown_hero' };
  const resolvedMatchId = matchId ?? (isDegraded ? kit.matchId : (trace?.match_id ?? match?.match_id ?? null));
  const sourceMode = isDegraded ? DEGRADED_SOURCE_MODE : 'replay';
  const allowedReplayTools = new Set(
    kit.tools.map((t) => t.name).filter((name) => !NON_REPLAYABLE_CHAT_TOOLS.has(name)),
  );
  // Zero-PII multi-turn deterministic replay verification (ADR-003, PR-C2):
  // verify server-signed HMAC turn_manifest tokens from history and deterministically replay
  // allowlisted read-only tools on this exact match & hero to reconstruct prior-turn facts.
  const replayCalls = resolvedMatchId != null
    ? collectReplayCallsFromHistory(history, {
        matchId: resolvedMatchId,
        hero: kit.seat.key,
        sourceMode,
        allowedTools: allowedReplayTools,
        secret: manifestSecret,
      })
    : [];
  const replayedTranscript = [];
  const replayMaxToolChars = CHAT_BUDGET.maxToolChars ?? AGENT_DEFAULTS.maxToolChars;
  for (const call of replayCalls) {
    if (signal?.aborted) break;
    try {
      const result = await kit.runTool(call.name, call.args);
      if (result && typeof result === 'object' && !result.error) {
        replayedTranscript.push({ name: call.name, args: call.args, result, model_result: truncateToolResult(result, replayMaxToolChars).value });
      }
    } catch {
      // Ignore individual replay errors; current turn can still fetch fresh facts.
    }
  }
  const replayedVisible = visibleResultsOf(replayedTranscript);

  const matchBrief = typeof kit.matchBrief === 'function' ? kit.matchBrief() : null;
  // The playhead is a pointer, never evidence. Supply ONLY recomputed records on
  // this trace. Following another unit does not switch the player's perspective.
  const cursor = playhead && trace && playhead.time >= trace.t0 && playhead.time < trace.t0 + trace.n
    && trace.heroes.some(h=>h.key === playhead.focus) ? playhead : null;
  const scene = [];
  if (cursor) {
    const at = Math.floor(cursor.time);
    for (const [name,args] of [
      // Keep an exact sample distinct from the surrounding activity
      // window. Both are recomputed from this game, never from the client.
      ['game_state', { hero: kit.seat.key, at, focus: cursor.focus }],
      ['game_state', { hero: kit.seat.key, at }],
      ['replay_query', { mode: 'log', from: Math.max(trace.t0,at-3), to: at+3,
        kinds: ['cast','death','item_use','effect','building','roshan_kill'] }],
    ]) {
      if (signal?.aborted) break;
      const data = await kit.runTool(name, args, { signal });
      if (data && !data.error) scene.push(truncateToolResult(data, replayMaxToolChars).value);
    }
  }
  const openingContext = { ...kit.context, ...(matchBrief ? { match_brief: matchBrief } : {}),
    ...(cursor ? { player_points_here: cursor, replay_records: scene } : {}) };
  // Align opening review context with `checkedPart(review)` so the model never quotes unchecked advice fields
  // (`actions`, `main_reason`, `blind_spots`) as verified match facts.
  const checked = checkedPart(review);
  const first = `${JSON.stringify(openingContext)}\n\nReview of this game: ${checked ? JSON.stringify(checked) : 'none yet'}`;
  const messages = [{ role: 'user', content: first }, { role: 'assistant', content: 'Understood.' }];
  for (const h of history) messages.push({ role: 'user', content: h.q }, { role: 'assistant', content: h.a });
  messages.push({ role: 'user', content: question });
  const personaCtx = { matchHeroKey: kit.seat.key, matchHeroName: kit.context?.hero_names?.[kit.seat.key] ?? null };
  const baseSys = chatSystem(kit.language, coach, personaCtx);
  const system = isDegraded ? `${baseSys}${degradedSystemAddendum(kit.language)}` : baseSys;
  // Only server-verified sources back a chat answer: this turn's model-visible tool outputs,
  // deterministically replayed prior-turn signed manifests, and the verified part of the stored/signed review.
  // Untrusted client-supplied history prose is never admitted as a factual verification source.
  const accepted = checked ? [JSON.stringify(checked)] : [];
  let answerClock;
  const res = await runVerifiedTextAgent({
    complete,
    system,
    messages,
    tools: kit.tools,
    runTool: kit.runTool,
    budget: CHAT_BUDGET,
    signal,
    onEvent,
    lang: kit.language,
    extraResult: {
      prompt_version: CHAT_PROMPT_VERSION,
      ...(isDegraded ? { source_mode: DEGRADED_SOURCE_MODE } : {}),
      ...(replayedTranscript.length ? { replayed_tool_calls: replayedTranscript.length } : {}),
    },
    verify: (text, transcript, maxToolChars) => {
      const visible = [...replayedVisible, ...visibleResultsOf(transcript)];
      // A web page is reading for the model, never a fact the answer may state (webSearch.js).
      const sources = [kit.context, ...scene, ...(matchBrief ? [matchBrief] : []), checked, ...visible.filter((r) => !isWebSearchResult(r) && !isWikiReferenceResult(r))];
      const kbSources = visible.filter((r) => isKbVerifiedSource(r));
      const check = verifyText(text, sources, accepted, { lang: kit.language, kbSources, maxToolChars });
      answerClock = undefined;
      // A checked answer can *point* to a replay record. Text alone, a time
      // from the player, patch knowledge and nearby-but-different times cannot.
      if (check.ok && !isDegraded && (!cursor || resolveReplayTime) && /\d:[0-5]\d/.test(text)) {
        const refs = collectFacts([...scene, ...visible.filter(r=>!isWebSearchResult(r) && !isWikiReferenceResult(r) && !isKbVerifiedSource(r))], { maxToolChars }).refs;
        const times = new Set([...refs.values()].flatMap(r => r.scope !== 'summary' && Number.isFinite(r.at) ? [r.at] : []));
        for (const hit of text.matchAll(/(?:^|[^\d:-])(\d{1,3}):([0-5]\d)(\.\d+)?(?!\d)/g)) {
          const t = Number(hit[1])*60+Number(hit[2])+Number(hit[3]??0);
          if (![...times].some(at=>hit[3] ? at===t : Math.floor(at)===t)) continue;
          // A second link should take the reader somewhere different. The
          // playhead stays attached to the original question on the client.
          if (cursor && (hit[3] ? cursor.time === t : Math.floor(cursor.time) === t)) continue;
          answerClock = t;
          break;
        }
      }
      return check;
    },
    buildRepairMessage: (problems) => {
      const langRepair = problems.some((p) => p.kind === 'language')
        ? (kit.language === 'zh'
          ? ' Write the entire reply in Simplified Chinese (简体中文) without raw untranslated English sentences.'
          : ` Translate any leaked Chinese characters and replace all Chinese punctuation cleanly into natural ${kit.language === 'ru' ? 'Russian' : kit.language === 'es' ? 'Spanish' : 'English'} so zero Chinese characters or Chinese punctuation remain.`)
        : '';
      return `These are not in any tool result or in the review: ${problems.map((p) => p.text).join(', ')}. Look them up with a tool or rewrite the answer without them.${problems.some((p) => p.kind === 'sight') ? ' The replay data has no vision: never say who could see whom; give the distance or position a tool returned instead.' : ''}${langRepair} Reply with the full corrected answer only.`;
    },
    postProcess: (answerText) => nameHeroes({ verdict: answerText }, kit.context.hero_names, kit.context.place_names).verdict,
  });
  if (res.status === 'ok' && resolvedMatchId != null) {
    const manifest = signTurnManifest({
      matchId: resolvedMatchId,
      hero: kit.seat.key,
      sourceMode,
      calls: res.tool_calls,
      allowedTools: allowedReplayTools,
      secret: manifestSecret,
    });
    return { ...res, ...(manifest ? { turn_manifest: manifest } : {}),
      ...(answerClock != null && !res.unverified?.length ? { replay_time: answerClock } : {}) };
  }
  return res;
}
