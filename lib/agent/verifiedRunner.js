/**
 * Shared Verified Agent Runner (Verification v2, ADR-004).
 *
 * Unifies the common lifecycle across Deep Review, Match Chat, Patch Advisor, and Party Recap:
 *  - Pre-call circuit breaker & balance-monitor availability check (`checkEngineAvailability`)
 *  - Single-pass `runAgent` + verification + at most 1 budget-bounded repair round
 *  - Mandatory hard safety stripping (`stripSightSentences`, `stripExternalUrls`) with re-verification
 *  - Unified usage accumulation (`mergeUsages`) & compact tool telemetry (`compactToolDetails`)
 */
import { AGENT_DEFAULTS, runAgent } from './loop.js';
import { createUsageAccumulator, mergeUsages } from './usage.js';
import { sightClaims, urlClaims } from './review/verify.js';

/**
 * Shared low-latency profile for interactive HTTP/SSE surfaces (Match Chat, Patch Advisor,
 * Player Coach, Party Match Recap): disables DeepSeek's slow chain-of-thought per call and
 * requests `'low'` reasoning effort on Gemini 4 Neon / OpenAI Responses API while leaving
 * offline Deep Review (`lib/agent/review/run.js`) reasoning untouched.
 */
export const INTERACTIVE_LLM_PROFILE = Object.freeze({
  extraBody: Object.freeze({ thinking: { type: 'disabled' } }),
  reasoningEffort: 'low',
});

const UNVERIFIED_OMITTED_FALLBACK = {
  zh: '当前查到的工具与录像数据不足以核实上述具体数字，已省略未核实的数值；你可以换个更具体的时间点、英雄或装备继续查询。',
  en: 'Some specific figures could not be verified against the available data and were omitted. Ask about a specific moment, hero, or item for verified details.',
  ru: 'Некоторые цифры не удалось подтвердить по доступным данным, поэтому они опущены. Уточните конкретный момент, героя или предмет для проверенных фактов.',
  es: 'Algunas cifras no pudieron verificarse con los datos disponibles y fueron omitidas. Pregunta por un momento, héroe o ítem concreto para ver datos verificados.',
};

const HARD_FACT_PROBLEM_KINDS = new Set([
  'number',
  'time',
  'count',
  'mechanics',
  'play',
  'item_order',
  'bracket_scope',
  'malformed',
]);

const UNVERIFIED_PLAY = {
  zh: '这段录像还不足以支持这个判断。',
  en: 'The replay does not establish that conclusion.',
  ru: 'По этому моменту в записи нельзя сделать такой вывод.',
  es: 'La repetición no permite sacar esa conclusión.',
};

function splitTextSentences(text) {
  const out = [];
  for (const line of String(text ?? '').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.match(/[^。！？!?\n]+(?:[。！？!?]+|$)|[^.\n]+(?:\.(?!\d)|$)/g) ?? [trimmed];
    for (const part of parts) {
      for (const s of part.split(/(?<=[.!?。！？])\s+(?=\S)/)) {
        if (s.trim()) out.push(s.trim());
      }
    }
  }
  return out;
}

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

/** Strip external http(s) URLs (and markdown link wrappers around them) so external links never ship in replies. */
export function stripExternalUrls(text) {
  if (typeof text !== 'string' || !text) return '';
  return text
    .replace(/\[([^\]]+)\]\(\s*https?:\/\/[^)\s]+\s*\)/gi, '$1')
    .replace(/\(\s*https?:\/\/[^\s)]+\s*\)/gi, '')
    .replace(/https?:\/\/[^\s，。；：！？（）【】《》「」『』、]+/gi, '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

/** Compact per-call telemetry for chat/advisor logs (never imports lib/chatLog.js). */
export function compactToolDetails(transcript) {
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
 * Unified pre-check for `balanceMonitor` and `modelDown` circuit breaker across review, chat, and team audit.
 * Returns `null` when the model is available, or `{ status: 'unavailable', reason, retry_in_sec }` when paused.
 *
 * @param {{ modelKey: string, engine: any, modelDown?: Map<string, any> | null, balanceMonitor?: { down?: Function, healthySince?: Function } | null, now?: () => number }} o
 */
export function checkEngineAvailability({ modelKey, engine, modelDown = null, balanceMonitor = null, now = () => Date.now() }) {
  const monitorDown = balanceMonitor?.down?.(modelKey) ?? null;
  if (monitorDown) {
    return { status: 'unavailable', reason: monitorDown.reason, retry_in_sec: monitorDown.retry_in_sec };
  }
  const down = modelDown?.get?.(modelKey);
  if (!down) return null;
  // Of several failover providers, one can recover before the pause window ends: then the model is usable again.
  if (engine?.usable?.() === true) {
    modelDown.delete(modelKey);
    return null;
  }
  if (down.reason === 'model_out_of_credit' && balanceMonitor?.healthySince?.(modelKey, down.at ?? Infinity)) {
    modelDown.delete(modelKey);
    return null;
  }
  if (now() < down.until) {
    return { status: 'unavailable', reason: down.reason, retry_in_sec: Math.ceil((down.until - now()) / 1000) };
  }
  return null;
}

/**
 * Extract the model-visible tool results from a runAgent transcript (falling back to raw `result`
 * when a call was not truncated).
 */
export function visibleResultsOf(transcript) {
  return (Array.isArray(transcript) ? transcript : []).map(t => {
    // Earlier checkpoints retained sliced JSON strings as model_result.
    if (typeof t?.result === 'object' && typeof t?.model_result === 'string') return null;
    return t?.model_result !== undefined ? t.model_result : t?.result;
  });
}

/**
 * Run a tool-calling free-text agent (Match Chat / Patch Advisor) with verification, at most 1
 * remaining-budget repair round, mandatory vision/URL stripping, and normalized telemetry.
 *
 * @param {{
 *   complete: Function,
 *   system: string,
 *   messages: object[],
 *   tools: object[],
 *   runTool: Function,
 *   budget: { maxSteps: number, maxToolCalls: number, maxToolChars?: number },
 *   signal?: AbortSignal,
 *   onEvent?: (e: object) => void,
 *   verify: (text: string, transcript: any[], maxToolChars: number) => { ok: boolean, problems: { kind: string, text: string }[] },
 *   buildRepairMessage: (problems: { kind: string, text: string }[]) => string,
 *   postProcess?: (text: string) => string,
 *   lang: string,
 *   sightFallback?: string,
 *   extraResult?: object,
 * }} o
 */
export async function runVerifiedTextAgent({
  complete,
  system,
  messages,
  tools,
  runTool,
  budget,
  signal,
  onEvent,
  verify,
  buildRepairMessage,
  postProcess = (t) => t,
  lang,
  sightFallback,
  extraResult = {},
  interactive = true,
  extraBody = undefined,
  reasoningEffort = undefined,
}) {
  const maxToolChars = budget.maxToolChars ?? AGENT_DEFAULTS.maxToolChars;
  const effectiveExtraBody = extraBody !== undefined ? extraBody : (interactive ? INTERACTIVE_LLM_PROFILE.extraBody : undefined);
  const effectiveReasoningEffort = reasoningEffort !== undefined ? reasoningEffort : (interactive ? INTERACTIVE_LLM_PROFILE.reasoningEffort : undefined);
  let streamedText = '';
  const trackEvent = onEvent
    ? (e) => {
        if (e?.type === 'text_delta' && typeof e.delta === 'string') streamedText += e.delta;
        else if (e?.type === 'text_reset') streamedText = '';
        onEvent(e);
      }
    : undefined;
  const base = {
    complete,
    system,
    tools,
    runTool,
    signal,
    onEvent: trackEvent,
    ...budget,
    maxToolChars,
    ...(effectiveExtraBody ? { extraBody: effectiveExtraBody } : {}),
    ...(effectiveReasoningEffort ? { reasoningEffort: effectiveReasoningEffort } : {}),
  };
  let run = await runAgent({ ...base, streamText: Boolean(onEvent), messages });
  const stageUsages = [run.usage];
  let truncationRetries = run.truncation_retries ?? 0;
  let repairRounds = 0;

  const noAnswerOf = (tx) => {
    const usage = mergeUsages(stageUsages);
    const list = Array.isArray(tx) ? tx : [];
    return {
      status: 'no_answer',
      tool_calls: list.map((t) => ({ name: t.name, args: t.args })),
      tool_details: compactToolDetails(list),
      repair_rounds: repairRounds,
      truncation_retries: truncationRetries,
      usage_source: usage.source,
      usage,
    };
  };

  if (run.status !== 'answered' || !run.text.trim()) {
    return noAnswerOf(run.transcript);
  }

  let transcript = run.transcript;
  let telemetryTranscript = [...transcript];
  const firstUsedCalls = transcript.length + (run.duplicate_tool_calls ?? 0);
  let check = verify(run.text, transcript, maxToolChars);

  if (!check.ok) {
    repairRounds = 1;
    const left = {
      maxToolCalls: Math.max(0, budget.maxToolCalls - firstUsedCalls),
      maxSteps: Math.max(1, budget.maxSteps - run.steps),
    };
    const repairPrompt = buildRepairMessage(check.problems);
    const again = await runAgent({
      ...base,
      streamText: false,
      ...left,
      messages: [...run.messages, { role: 'user', content: repairPrompt }],
    });
    stageUsages.push(again.usage);
    truncationRetries += again.truncation_retries ?? 0;
    const repairTranscript = Array.isArray(again.transcript) ? again.transcript : [];
    telemetryTranscript = [...telemetryTranscript, ...repairTranscript];
    if (again.status === 'answered' && again.text.trim()) {
      run = again;
      transcript = [...transcript, ...repairTranscript];
      check = verify(run.text, transcript, maxToolChars);
    }
  }

  let answerText = run.text;
  let stripped = false;
  if (check.problems.some((p) => p.kind === 'sight')) {
    answerText = sightFallback !== undefined
      ? stripSightSentences(answerText, lang, { fallback: sightFallback })
      : stripSightSentences(answerText, lang);
    stripped = true;
  }
  if (check.problems.some((p) => p.kind === 'url') || urlClaims(answerText).length > 0) {
    answerText = stripExternalUrls(answerText);
    stripped = true;
  }
  if (stripped) {
    if (!answerText.trim()) return noAnswerOf(telemetryTranscript);
    check = verify(answerText, transcript, maxToolChars);
  }

  // Deterministic sentence-level stripping of residual hard factual errors after repair:
  // never ship hallucinated numbers/clocks inside `text`, while preserving `reportedUnverified`
  // so telemetry (`chatLog`) and the UI disclosure banner remain transparent.
  const reportedUnverified = [...check.problems];
  let omittedUnverified = false;
  if (reportedUnverified.some((p) => HARD_FACT_PROBLEM_KINDS.has(p.kind))) {
    const sentences = splitTextSentences(answerText);
    const kept = sentences.filter((s) => !verify(s, transcript, maxToolChars).problems.some((p) => HARD_FACT_PROBLEM_KINDS.has(p.kind)));
    const candidate = kept.length > 0 && kept.length < sentences.length ? kept.join(' ').trim() : '';
    const candidateClean = Boolean(
      candidate && !verify(candidate, transcript, maxToolChars).problems.some((p) => HARD_FACT_PROBLEM_KINDS.has(p.kind)),
    );
    const fallback = reportedUnverified.some(p => p.kind === 'play') ? UNVERIFIED_PLAY : UNVERIFIED_OMITTED_FALLBACK;
    answerText = candidateClean ? candidate : (fallback[lang] ?? fallback.en);
    omittedUnverified = true;
  }

  const usage = mergeUsages(stageUsages);
  const finalText = postProcess(answerText);
  const streamed = streamedText.length > 0;
  const streamMatches = streamed && streamedText === finalText && reportedUnverified.length === 0 && !omittedUnverified;
  return {
    status: 'ok',
    ...extraResult,
    text: finalText,
    unverified: reportedUnverified,
    ...(omittedUnverified ? { omitted_unverified: true } : {}),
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

/**
 * Run a single structured-JSON LLM call with deterministic inspection and at most 1 repair round
 * (used by Party Match Recap / `teamAudit.js`).
 *
 * @param {{
 *   complete: Function,
 *   system: string,
 *   messages: object[],
 *   parse: (raw: string) => any,
 *   inspect: (parsed: any) => any[],
 *   buildRepairMessage: (problems: any[]) => string,
 *   signal?: AbortSignal,
 *   interactive?: boolean,
 *   extraBody?: object | null,
 *   reasoningEffort?: string | null,
 * }} o
 */
export async function runVerifiedJsonRound({
  complete,
  system,
  messages,
  parse,
  inspect,
  buildRepairMessage,
  signal,
  interactive = true,
  extraBody = undefined,
  reasoningEffort = undefined,
}) {
  const effectiveExtraBody = extraBody !== undefined ? extraBody : (interactive ? INTERACTIVE_LLM_PROFILE.extraBody : undefined);
  const effectiveReasoningEffort = reasoningEffort !== undefined ? reasoningEffort : (interactive ? INTERACTIVE_LLM_PROFILE.reasoningEffort : undefined);
  const usageAcc = createUsageAccumulator();
  const ask = async (msgs) => {
    const res = await complete({
      system,
      messages: msgs,
      tools: [],
      signal,
      ...(effectiveExtraBody ? { extraBody: effectiveExtraBody } : {}),
      ...(effectiveReasoningEffort ? { reasoningEffort: effectiveReasoningEffort } : {}),
    });
    usageAcc.add(res?.usage);
    const raw = typeof res?.text === 'string' ? res.text : '';
    return { raw, parsed: parse(raw) };
  };

  const first = await ask(messages);
  let parsed = first.parsed;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    const usage = usageAcc.snapshot();
    return { status: 'failed', reason: 'invalid_response', usage, usage_source: usage.source };
  }

  let problems = inspect(parsed);
  let repaired = false;
  if (problems.length > 0 && !signal?.aborted) {
    repaired = true;
    const second = await ask([
      ...messages,
      { role: 'assistant', content: first.raw || JSON.stringify(parsed) },
      { role: 'user', content: buildRepairMessage(problems) },
    ]);
    if (second.parsed && typeof second.parsed === 'object' && !Array.isArray(second.parsed)) {
      parsed = second.parsed;
      problems = inspect(parsed);
    }
  }

  const usage = usageAcc.snapshot();
  return {
    status: 'ok',
    parsed,
    problems,
    repaired,
    usage,
    usage_source: usage.source,
  };
}
