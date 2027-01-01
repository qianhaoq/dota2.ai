/**
 * Stateless AI-native tool-calling runner for Player-Level Cross-Match Coach v2
 * (`mode: 'diagnosis' | 'ask'`, schema `dota2.ai/player-review@2`).
 *
 * Uses `runAgent` (`lib/agent/loop.js`) with cross-match replay drill-down, STRATZ/Wiki
 * hero playbooks, and compiled Dota 2 Mechanics KB / Wiki lookups, followed by dual-pool
 * strict verification (at most 1 repair round).
 * Never persists account PII or answers to disk/GCS (ADR-003).
 */
import { createHash } from 'node:crypto';
import { normalizeUiLang } from '../../aiLanguage.js';
import { coachPersonaPromptAddendum } from '../coachPersonaCore.js';
import { collectReplayCallsFromHistory, signTurnManifest } from '../chatManifest.js';
import { runAgent, truncateToolResult } from '../loop.js';
import { parseTranslationJson } from '../review/translate.js';
import { createUsageAccumulator } from '../usage.js';
import { INTERACTIVE_LLM_PROFILE } from '../verifiedRunner.js';
import { playerCoachAskSystem, playerCoachSystem } from './prompt.js';
import { PLAYER_COACH_PROMPT_VERSION, PLAYER_COACH_SCHEMA } from './schema.js';
import { SUBMIT_PLAYER_REVIEW_SCHEMA, createPlayerCoachTools } from './tools.js';
import {
  checkDiagnosisLanguage,
  collectDossierFacts,
  inspectPlayerDiagnosis,
  inspectPlayerProse,
  sanitizeAskAnswer,
  sanitizePlayerDiagnosis,
} from './verify.js';

const DIAGNOSIS_MAX_STEPS = 8;
const DIAGNOSIS_MAX_TOOL_CALLS = 10;
const DIAGNOSIS_MAX_TOOL_CHARS = 24_000;

const ASK_MAX_STEPS = 5;
const ASK_MAX_TOOL_CALLS = 6;
const ASK_MAX_TOOL_CHARS = 20_000;

export const PLAYER_COACH_EXTRA_BODY = INTERACTIVE_LLM_PROFILE.extraBody;
export const PLAYER_COACH_REASONING_EFFORT = INTERACTIVE_LLM_PROFILE.reasoningEffort;

/** Zero-PII deterministic fingerprint of a dossier's analyzed match set for `turn_manifest` binding (ADR-003). */
function dossierManifestKey(dossier) {
  const ids = (Array.isArray(dossier?.matches) ? dossier.matches : [])
    .map((m) => Number(m?.match_id))
    .filter((n) => Number.isSafeInteger(n) && n > 0)
    .sort((a, b) => a - b);
  return createHash('sha256').update(`${dossier?.scope ?? 'standard'}:${ids.join(',')}`).digest('hex').slice(0, 16);
}

function compactDossierForPrompt(dossier) {
  // Strip `account_id` from LLM prompt context per ADR-003 (zero account PII sent to LLM!).
  const { account_id: _omitted, local_history, ...safe } = dossier ?? {};
  if (local_history && typeof local_history === 'object') {
    const { account_id: _lhOmitted, ...safeLh } = local_history;
    return { ...safe, local_history: safeLh };
  }
  return safe;
}

function stripRun(t) {
  return { name: t.name, description: t.description, input_schema: t.input_schema };
}

function modelVisibleToolResults(transcript) {
  return (Array.isArray(transcript) ? transcript : [])
    .map((entry) => (entry?.truncated ? entry.model_result : entry?.result))
    .filter((v) => v != null);
}

function buildDiagnosisRepairMessage(problems, lang) {
  const sample = problems
    .slice(0, 20)
    .map((p) => `- [${p.where ?? 'review'}] [${p.kind}] ${p.text}`)
    .join('\n');
  return `Fix every verification issue below using ONLY facts, numbers, clocks, refs in dossier.valid_refs or your tool results, and match_ids in dossier.matches, in language=${lang}. Keep root_causes, win_playbook, and evidence concrete and grounded. Call submit_player_review now:\n${sample}`;
}

function buildAskRepairMessage(problems, lang) {
  const sample = problems.slice(0, 10).map((p) => `- [${p.kind}] ${p.text}`).join('\n');
  return `Revise your answer in language=${lang} to fix these factual issues using ONLY the provided player dossier and your tool results (no invented match IDs, numbers, clocks, percentages, vision claims, or URLs):\n${sample}`;
}

function appendPendingToolReplies(messages, submitReply) {
  const out = [...messages];
  const lastMsg = out[out.length - 1];
  if (lastMsg?.role === 'assistant' && Array.isArray(lastMsg.tool_calls) && lastMsg.tool_calls.length > 0) {
    // OpenAI / DeepSeek protocol requires a tool reply for every pending tool_call before continuing.
    for (const tc of lastMsg.tool_calls) {
      out.push({
        role: 'tool',
        tool_call_id: tc.id,
        content: tc.function?.name === 'submit_player_review'
          ? JSON.stringify(submitReply)
          : JSON.stringify({ skipped: true }),
      });
    }
  }
  return out;
}

function extractSubmittedReview(reply) {
  const submitCall = Array.isArray(reply?.toolCalls)
    ? reply.toolCalls.find((c) => c.name === 'submit_player_review' && !c.argsError && c.args && typeof c.args === 'object')
    : null;
  if (submitCall) return submitCall.args;
  return reply?.text ? parseTranslationJson(reply.text) : null;
}

function appendAssistantReply(messages, reply) {
  const out = [...messages];
  const toolCalls = Array.isArray(reply?.toolCalls) ? reply.toolCalls : [];
  if (toolCalls.length > 0) {
    out.push({
      role: 'assistant',
      content: reply?.text ?? '',
      ...(reply?.reasoning ? { reasoning_content: reply.reasoning } : {}),
      ...(reply?.providerState !== undefined ? { provider_state: reply.providerState } : {}),
      tool_calls: toolCalls.map((c) => ({
        id: c.id,
        type: 'function',
        function: { name: c.name, arguments: JSON.stringify(c.args ?? {}) },
      })),
    });
  } else if (typeof reply?.text === 'string' && reply.text.trim()) {
    out.push({ role: 'assistant', content: reply.text });
  }
  return out;
}

/**
 * Run Player-Level Cross-Match Coach v2 on a precompiled deterministic `dossier` + in-memory replay entries.
 *
 * @param {{
 *   complete: Function,
 *   dossier: object,
 *   replayEntries?: any[],
 *   detailEntries?: any[],
 *   replayMetaById?: Map<number, any> | null,
 *   loadTrace?: ((matchId: number) => Promise<any>) | null,
 *   mode?: 'diagnosis' | 'ask',
 *   lang?: string,
 *   coach?: string | null,
 *   question?: string,
 *   history?: { q: string, a: string, turn_manifest?: string }[],
 *   diagnosis?: object | null,
 *   manifestSecret?: string | Buffer | null,
 *   onStep?: (step: { tool: string, args?: object }) => void,
 *   signal?: AbortSignal,
 * }} o
 */
export async function runPlayerCoach({
  complete,
  dossier,
  replayEntries = [],
  detailEntries = [],
  replayMetaById = null,
  loadTrace = null,
  mode = 'diagnosis',
  lang = 'en',
  coach = null,
  question = '',
  history = [],
  diagnosis = null,
  manifestSecret = undefined,
  onStep = undefined,
  signal = undefined,
}) {
  if (typeof complete !== 'function') return { status: 'unavailable', reason: 'model_not_configured' };
  const L = normalizeUiLang(lang);
  const safeDossier = compactDossierForPrompt(dossier);
  const dossierJson = JSON.stringify(safeDossier);

  if (!Array.isArray(dossier?.matches) || dossier.matches.length === 0) {
    return { status: 'no_standard_matches', reason: 'no_standard_pvp_matches' };
  }

  const boundTools = createPlayerCoachTools({
    dossier,
    replayEntries,
    detailEntries,
    replayMetaById,
    loadTrace,
    lang: L,
    mode,
  });
  const toolSpecs = boundTools.map(stripRun);
  const toolByName = new Map(boundTools.map((t) => [t.name, t]));
  const runTool = (name, args) => {
    const t = toolByName.get(name);
    if (!t) return { error: 'unknown_tool' };
    return t.run(args ?? {});
  };
  const onEvent = typeof onStep === 'function'
    ? (ev) => {
        if (ev?.type === 'tool_start' && !ev.duplicate) {
          onStep({ tool: ev.name, args: ev.args ?? {} });
        }
      }
    : undefined;

  if (mode === 'ask') {
    const usageAcc = createUsageAccumulator();
    const persona = coachPersonaPromptAddendum(coach, L, { surface: 'pvp' });
    const system = persona ? `${playerCoachAskSystem(L)}${persona}` : playerCoachAskSystem(L);
    const allowedReplayTools = new Set(toolSpecs.map((t) => t.name).filter((n) => n !== 'submit_player_review'));
    const manifestScopeKey = dossierManifestKey(dossier);
    const replayCalls = collectReplayCallsFromHistory(history, {
      matchId: manifestScopeKey,
      hero: L,
      sourceMode: 'player_coach',
      allowedTools: allowedReplayTools,
      secret: manifestSecret,
    });
    const replayedTranscript = [];
    for (const call of replayCalls) {
      if (signal?.aborted) break;
      try {
        // A signed history token can re-read facts, never start work.
        const result = await runTool(call.name, call.name==='inspect_match_replay'
          ? { ...call.args, fetch_if_missing: false } : call.args);
        if (result && typeof result === 'object' && !result.error) {
          const projected = truncateToolResult(result, ASK_MAX_TOOL_CHARS);
          replayedTranscript.push({
            name: call.name,
            args: call.args,
            result,
            ...(projected.truncated ? { model_result: projected.value, truncated: true } : {}),
          });
        }
      } catch { /* ignore individual replay errors */ }
    }
    const diagnosisBlock = diagnosis && typeof diagnosis === 'object'
      ? `\n\nPRIOR_DIAGNOSIS_CONTEXT (conversational context only — what the player currently sees on screen; verify every number and match_id against PLAYER_DOSSIER_JSON or tool results):\n${JSON.stringify(diagnosis)}`
      : '';
    const baseMessages = [
      { role: 'user', content: `PLAYER_DOSSIER_JSON:\n${dossierJson}${diagnosisBlock}` },
      ...history.flatMap((h) => [
        { role: 'user', content: h.q },
        { role: 'assistant', content: h.a },
      ]),
      { role: 'user', content: question },
    ];

    const loopRes = await runAgent({
      complete,
      system,
      messages: baseMessages,
      tools: toolSpecs,
      runTool,
      maxSteps: ASK_MAX_STEPS,
      maxToolCalls: ASK_MAX_TOOL_CALLS,
      maxToolChars: ASK_MAX_TOOL_CHARS,
      extraBody: PLAYER_COACH_EXTRA_BODY,
      reasoningEffort: PLAYER_COACH_REASONING_EFFORT,
      signal,
      onEvent,
    });
    usageAcc.add(loopRes.usage);

    let text = typeof loopRes.text === 'string' ? loopRes.text.trim() : '';
    let convMessages = [...loopRes.messages];
    if (!text && !signal?.aborted) {
      const synthUser = { role: 'user', content: `Answer the player's question directly now in language=${L} using ONLY the dossier and tool results above.` };
      const synth = await complete({
        system,
        messages: [...convMessages, synthUser],
        tools: [],
        extraBody: PLAYER_COACH_EXTRA_BODY,
        reasoningEffort: PLAYER_COACH_REASONING_EFFORT,
        signal,
      });
      usageAcc.add(synth?.usage);
      text = typeof synth?.text === 'string' ? synth.text.trim() : '';
      if (text) convMessages = [...convMessages, synthUser, { role: 'assistant', content: text }];
    }
    if (!text) {
      const usage = usageAcc.snapshot();
      return { status: 'failed', reason: 'empty_response', usage, usage_source: usage.source };
    }

    const toolResults = modelVisibleToolResults([...replayedTranscript, ...loopRes.transcript]);
    const facts = collectDossierFacts(dossier, toolResults);
    let problems = inspectPlayerProse(text, facts, { lang: L, allowAdviceSentences: true, allowRefFacts: true });
    let repaired = false;
    if (problems.length > 0 && !signal?.aborted) {
      repaired = true;
      const lastMsg = convMessages[convMessages.length - 1];
      const withAssistant = lastMsg?.role === 'assistant'
        ? convMessages
        : [...convMessages, { role: 'assistant', content: text }];
      const second = await complete({
        system,
        messages: [
          ...withAssistant,
          { role: 'user', content: buildAskRepairMessage(problems, L) },
        ],
        tools: [],
        extraBody: PLAYER_COACH_EXTRA_BODY,
        reasoningEffort: PLAYER_COACH_REASONING_EFFORT,
        signal,
      });
      usageAcc.add(second?.usage);
      if (typeof second?.text === 'string' && second.text.trim()) {
        text = second.text.trim();
        problems = inspectPlayerProse(text, facts, { lang: L, allowAdviceSentences: true, allowRefFacts: true });
      }
    }

    const cleaned = sanitizeAskAnswer(text, facts, L);
    const usage = usageAcc.snapshot();
    if (!cleaned.ok) {
      return {
        status: 'failed',
        reason: cleaned.reason ?? 'unverified',
        unverified: cleaned.problems ?? [],
        repaired,
        steps: loopRes.steps,
        tool_calls: loopRes.transcript.length,
        usage,
        usage_source: usage.source,
      };
    }
    const turnManifest = signTurnManifest({
      matchId: manifestScopeKey,
      hero: L,
      sourceMode: 'player_coach',
      calls: loopRes.transcript.map((t) => ({ name: t.name, args: t.args })),
      allowedTools: allowedReplayTools,
      secret: manifestSecret,
    });
    return {
      status: 'ok',
      mode: 'ask',
      text: cleaned.text,
      unverified: [],
      ...(turnManifest ? { turn_manifest: turnManifest } : {}),
      ...(replayedTranscript.length ? { replayed_tool_calls: replayedTranscript.length } : {}),
      repaired,
      steps: loopRes.steps,
      tool_calls: loopRes.transcript.length,
      usage,
      usage_source: usage.source,
    };
  }

  // Structured AI-native diagnosis (`mode: 'diagnosis'`)
  const usageAcc = createUsageAccumulator();
  const persona = coachPersonaPromptAddendum(coach, L, { surface: 'pvp' });
  const system = persona ? `${playerCoachSystem(L)}${persona}` : playerCoachSystem(L);
  const focusNote = question ? `\n\nPLAYER_QUESTION: ${question}` : '';
  const initialMessages = [
    { role: 'user', content: `PLAYER_DOSSIER_JSON:\n${dossierJson}${focusNote}` },
  ];

  const loopRes = await runAgent({
    complete,
    system,
    messages: initialMessages,
    tools: toolSpecs,
    runTool,
    isFinal: (c) => c.name === 'submit_player_review',
    finalTools: ['submit_player_review'],
    repairableTools: ['submit_player_review'],
    maxSteps: DIAGNOSIS_MAX_STEPS,
    maxToolCalls: DIAGNOSIS_MAX_TOOL_CALLS,
    maxToolChars: DIAGNOSIS_MAX_TOOL_CHARS,
    extraBody: PLAYER_COACH_EXTRA_BODY,
    reasoningEffort: PLAYER_COACH_REASONING_EFFORT,
    signal,
    onEvent,
  });
  usageAcc.add(loopRes.usage);

  const toolResults = [...modelVisibleToolResults(loopRes.transcript)];
  let totalToolCalls = loopRes.transcript.length;
  let totalSteps = loopRes.steps;
  let convMessages = [...loopRes.messages];
  let submitted = loopRes.status === 'final'
    ? loopRes.final
    : (loopRes.text ? parseTranslationJson(loopRes.text) : null);

  if (!submitted && !signal?.aborted) {
    onStep?.({ tool: 'submit_player_review', args: { finalize: true } });
    const finalizePrompt = `Call submit_player_review now in language=${L} using ONLY facts, numbers, clocks, refs in dossier.valid_refs or your tool results, and match_ids in dossier.matches.`;
    const finMessages = [
      ...appendPendingToolReplies(convMessages, { status: 'finalize', instructions: finalizePrompt }),
      { role: 'user', content: finalizePrompt },
    ];
    const fin = await complete({
      system,
      messages: finMessages,
      tools: [stripRun(SUBMIT_PLAYER_REVIEW_SCHEMA)],
      repairableTools: ['submit_player_review'],
      extraBody: PLAYER_COACH_EXTRA_BODY,
      reasoningEffort: PLAYER_COACH_REASONING_EFFORT,
      signal,
    });
    usageAcc.add(fin?.usage);
    convMessages = appendAssistantReply(finMessages, fin);
    const candidate = extractSubmittedReview(fin);
    if (candidate) submitted = candidate;
  }

  let problems = submitted ? inspectPlayerDiagnosis(submitted, dossier, L, toolResults) : [{ kind: 'schema', where: 'review', text: 'submit_player_review was not called' }];
  let repaired = false;

  if (submitted && problems.length > 0 && !signal?.aborted) {
    repaired = true;
    onStep?.({ tool: 'submit_player_review', args: { repair: true } });
    const repairText = buildDiagnosisRepairMessage(problems, L);
    const repairMessages = [
      ...appendPendingToolReplies(convMessages, { status: 'needs_revision', instructions: repairText }),
      { role: 'user', content: repairText },
    ];
    // Allow up to 2 bounded lookup calls during diagnosis repair so missing facts can be verified rather than guessed.
    const rep = await runAgent({
      complete,
      system,
      messages: repairMessages,
      tools: toolSpecs,
      runTool,
      isFinal: (c) => c.name === 'submit_player_review',
      finalTools: ['submit_player_review'],
      repairableTools: ['submit_player_review'],
      maxSteps: 3,
      maxToolCalls: 2,
      maxToolChars: DIAGNOSIS_MAX_TOOL_CHARS,
      extraBody: PLAYER_COACH_EXTRA_BODY,
      reasoningEffort: PLAYER_COACH_REASONING_EFFORT,
      signal,
      onEvent,
    });
    usageAcc.add(rep?.usage);
    totalSteps += rep?.steps ?? 0;
    if (Array.isArray(rep?.transcript) && rep.transcript.length > 0) {
      toolResults.push(...modelVisibleToolResults(rep.transcript));
      totalToolCalls += rep.transcript.length;
    }
    const candidate = rep?.status === 'final'
      ? rep.final
      : (rep?.text ? parseTranslationJson(rep.text) : null);
    if (candidate) {
      submitted = candidate;
      problems = inspectPlayerDiagnosis(submitted, dossier, L, toolResults);
    }
  }

  const usage = usageAcc.snapshot();
  if (!submitted || typeof submitted !== 'object') {
    return {
      status: 'failed',
      reason: 'invalid_response',
      steps: totalSteps,
      tool_calls: totalToolCalls,
      usage,
      usage_source: usage.source,
    };
  }

  const sanitized = sanitizePlayerDiagnosis(submitted, dossier, L, toolResults);
  const langErr = checkDiagnosisLanguage(sanitized, L);
  if (langErr) {
    return {
      status: 'failed',
      reason: 'wrong_language',
      verification: {
        repaired,
        dropped: sanitized.dropped,
        remaining_problems: problems.length,
        language_error: langErr,
      },
      steps: totalSteps,
      tool_calls: totalToolCalls,
      usage,
      usage_source: usage.source,
    };
  }
  if (!sanitized.verdict || sanitized.root_causes.length === 0 || sanitized.win_playbook.length === 0) {
    return {
      status: 'failed',
      reason: 'unverified',
      verification: {
        repaired,
        dropped: sanitized.dropped,
        remaining_problems: problems.length,
      },
      steps: totalSteps,
      tool_calls: totalToolCalls,
      usage,
      usage_source: usage.source,
    };
  }

  return {
    status: 'ok',
    mode: 'diagnosis',
    review: {
      schema: PLAYER_COACH_SCHEMA,
      prompt_version: PLAYER_COACH_PROMPT_VERSION,
      scope: dossier.scope,
      lang: L,
      analyzed_games: dossier.overview?.analyzed_games ?? dossier.matches.length,
      data_depth: dossier.overview?.data_depth ?? 'summary_only',
      verdict: sanitized.verdict,
      root_causes: sanitized.root_causes,
      win_playbook: sanitized.win_playbook,
      working_strengths: sanitized.working_strengths,
      priority_matches: sanitized.priority_matches,
      blind_spots: sanitized.blind_spots,
    },
    verification: {
      repaired,
      dropped: sanitized.dropped,
      remaining_problems: problems.length,
    },
    steps: totalSteps,
    tool_calls: totalToolCalls,
    usage,
    usage_source: usage.source,
  };
}
