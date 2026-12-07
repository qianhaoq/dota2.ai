/**
 * Stateless runner for Player-Level Cross-Match Coach (`mode: 'diagnosis' | 'ask'`).
 *
 * Uses `runVerifiedJsonRound` for structured diagnosis (at most 1 repair round) and
 * verified text round with mandatory vision/URL stripping for follow-up Q&A.
 * Never persists account PII or answers to disk/GCS (ADR-003).
 */
import { normalizeUiLang } from '../../aiLanguage.js';
import { parseTranslationJson } from '../review/translate.js';
import { sightClaims } from '../review/verify.js';
import { createUsageAccumulator } from '../usage.js';
import { runVerifiedJsonRound, stripExternalUrls, stripSightSentences } from '../verifiedRunner.js';
import { playerCoachAskSystem, playerCoachSystem } from './prompt.js';
import { PLAYER_COACH_PROMPT_VERSION, PLAYER_COACH_SCHEMA } from './schema.js';
import { collectDossierFacts, inspectPlayerDiagnosis, inspectPlayerProse, sanitizePlayerDiagnosis } from './verify.js';

function compactDossierForPrompt(dossier) {
  // Strip `account_id` from LLM prompt context per ADR-003 (zero account PII sent to LLM!).
  const { account_id: _omitted, local_history, ...safe } = dossier ?? {};
  if (local_history && typeof local_history === 'object') {
    const { account_id: _lhOmitted, ...safeLh } = local_history;
    return { ...safe, local_history: safeLh };
  }
  return safe;
}

function buildDiagnosisRepairMessage(problems, lang) {
  const sample = problems.slice(0, 8).map((p) => `- [${p.kind}] ${p.text}`).join('\n');
  return `Fix these verification issues using ONLY facts, numbers, refs in dossier.valid_refs, and match_ids in dossier.matches, in language=${lang}, and return valid JSON only:\n${sample}`;
}

function buildAskRepairMessage(problems, lang) {
  const sample = problems.slice(0, 6).map((p) => `- [${p.kind}] ${p.text}`).join('\n');
  return `Revise your answer in language=${lang} to fix these factual issues using ONLY the provided player dossier (no invented match IDs, numbers, percentages, vision claims, or URLs):\n${sample}`;
}

/**
 * Run Player-Level Cross-Match Coach on a precompiled deterministic `dossier`.
 *
 * @param {{
 *   complete: Function,
 *   dossier: object,
 *   mode?: 'diagnosis' | 'ask',
 *   lang?: string,
 *   question?: string,
 *   history?: { q: string, a: string }[],
 *   signal?: AbortSignal,
 * }} o
 */
export async function runPlayerCoach({
  complete,
  dossier,
  mode = 'diagnosis',
  lang = 'en',
  question = '',
  history = [],
  signal = undefined,
}) {
  if (typeof complete !== 'function') return { status: 'unavailable', reason: 'model_not_configured' };
  const L = normalizeUiLang(lang);
  const safeDossier = compactDossierForPrompt(dossier);
  const dossierJson = JSON.stringify(safeDossier);

  if (!Array.isArray(dossier?.matches) || dossier.matches.length === 0) {
    return { status: 'no_standard_matches', reason: 'no_standard_pvp_matches' };
  }

  if (mode === 'ask') {
    const usageAcc = createUsageAccumulator();
    const system = playerCoachAskSystem(L);
    const messages = [
      { role: 'user', content: `PLAYER_DOSSIER_JSON:\n${dossierJson}` },
      ...history.flatMap((h) => [
        { role: 'user', content: h.q },
        { role: 'assistant', content: h.a },
      ]),
      { role: 'user', content: question },
    ];
    const facts = collectDossierFacts(dossier);
    const first = await complete({ system, messages, tools: [], signal });
    usageAcc.add(first?.usage);
    let text = typeof first?.text === 'string' ? first.text.trim() : '';
    if (!text) {
      const usage = usageAcc.snapshot();
      return { status: 'failed', reason: 'empty_response', usage, usage_source: usage.source };
    }
    let problems = inspectPlayerProse(text, facts, { lang: L });
    let repaired = false;
    if (problems.length > 0 && !signal?.aborted) {
      repaired = true;
      const second = await complete({
        system,
        messages: [
          ...messages,
          { role: 'assistant', content: text },
          { role: 'user', content: buildAskRepairMessage(problems, L) },
        ],
        tools: [],
        signal,
      });
      usageAcc.add(second?.usage);
      if (typeof second?.text === 'string' && second.text.trim()) {
        text = second.text.trim();
        problems = inspectPlayerProse(text, facts, { lang: L });
      }
    }
    text = stripExternalUrls(text);
    if (sightClaims(text).length > 0 || problems.some((p) => p.kind === 'sight')) {
      text = stripSightSentences(text, L);
    }
    const finalProblems = inspectPlayerProse(text, facts, { lang: L });
    const usage = usageAcc.snapshot();
    return {
      status: 'ok',
      mode: 'ask',
      text,
      unverified: finalProblems,
      repaired,
      usage,
      usage_source: usage.source,
    };
  }

  // Structured diagnosis (`mode: 'diagnosis'`)
  const system = playerCoachSystem(L);
  const focusNote = question ? `\n\nPLAYER_QUESTION: ${question}` : '';
  const messages = [
    { role: 'user', content: `PLAYER_DOSSIER_JSON:\n${dossierJson}${focusNote}` },
  ];

  const round = await runVerifiedJsonRound({
    complete,
    system,
    messages,
    parse: (raw) => parseTranslationJson(raw),
    inspect: (parsed) => inspectPlayerDiagnosis(parsed, dossier, L),
    buildRepairMessage: (problems) => buildDiagnosisRepairMessage(problems, L),
    signal,
  });

  if (round.status !== 'ok') {
    return {
      status: 'failed',
      reason: round.reason ?? 'invalid_response',
      usage: round.usage,
      usage_source: round.usage_source,
    };
  }

  const sanitized = sanitizePlayerDiagnosis(round.parsed, dossier, L);
  if (!sanitized.verdict || sanitized.patterns.length === 0) {
    return {
      status: 'failed',
      reason: 'unverified',
      verification: {
        repaired: round.repaired,
        dropped: sanitized.dropped,
        remaining_problems: round.problems.length,
      },
      usage: round.usage,
      usage_source: round.usage_source,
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
      verdict: sanitized.verdict,
      patterns: sanitized.patterns,
      positives: sanitized.positives,
      next_session_plan: sanitized.next_session_plan,
      priority_matches: sanitized.priority_matches,
      blind_spots: sanitized.blind_spots,
    },
    verification: {
      repaired: round.repaired,
      dropped: sanitized.dropped,
      remaining_problems: round.problems.length,
    },
    usage: round.usage,
    usage_source: round.usage_source,
  };
}
