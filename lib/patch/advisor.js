/**
 * The patch advisor: one question about the current patch, answered by the
 * agent with the lookup tools of ./tools.js — what Valve's notes changed, and
 * how public win rates and pick rates moved since.
 *
 * Like the coach chat (lib/agent/chat.js) the answer is checked before it is
 * shown (verifyText): every time and number must come from what the tools
 * returned this turn (client-supplied history is conversational context only,
 * never a trusted fact source). One repair round; what is still unsupported is
 * returned with the answer, never hidden.
 */
import { createRequire } from 'node:module';
import { deepseekLanguageLock, normalizeUiLang } from '../aiLanguage.js';
import { nameHeroes, urlClaims, verifyText } from '../agent/deepReview.js';
import { stripExternalUrls, stripSightSentences } from '../agent/chat.js';
import { runAgent } from '../agent/loop.js';
import { mergeUsages } from '../agent/usage.js';
import { META_SOURCE, PATCH, findHero, findNotedItem } from './data.js';
import { PATCH_TOOLS, runPatchTool } from './tools.js';

const NAMES = createRequire(import.meta.url)('../data/reference/data/names.json');
const NORM_KEY = (s) => String(s ?? '').toLowerCase().replace(/[\s_'’.-]/g, '');
const ALL_ITEMS = Object.entries(NAMES.items ?? {}).map(([key, it]) => ({ key, en: it.en, zh: it.zh }));
const RAW_ENGINE_KEY = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/;

function findItemName(query, nameLang) {
  if (query == null || query === '') return null;
  const noted = findNotedItem(query);
  if (noted) return noted.name[nameLang] ?? noted.name.en ?? null;
  const trimmed = String(query).trim();
  const q = NORM_KEY(trimmed.replace(/^item_/, ''));
  const hit = ALL_ITEMS.find((it) => NORM_KEY(it.key) === q || NORM_KEY(it.en) === q || it.zh === trimmed);
  return hit ? (hit[nameLang] ?? hit.en ?? null) : null;
}

function safeWikiQueryLabel(raw, nameLang) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (RAW_ENGINE_KEY.test(trimmed)) {
    return findHero(trimmed)?.[nameLang] ?? findItemName(trimmed, nameLang) ?? null;
  }
  return trimmed.slice(0, 60);
}

/** What a lookup is about, in the reader's words: a hero's or item's name, or the words searched for. */
export function aboutOf(tool, args, lang) {
  const nameLang = lang === 'zh' ? 'zh' : 'en';
  if (tool === 'hero_patch') return findHero(args?.hero)?.[nameLang] ?? null;
  if (tool === 'item_patch') return findNotedItem(args?.item)?.name[nameLang] ?? null;
  if (tool === 'search_notes') return typeof args?.query === 'string' && args.query.trim() ? args.query.trim().slice(0, 60) : null;
  if (tool === 'wiki_lookup') {
    const mode = typeof args?.mode === 'string' ? args.mode.trim().toLowerCase() : '';
    const tableId = args?.table != null && String(args.table).trim() ? String(args.table).trim() : null;
    if (mode === 'table' || (!mode && tableId)) {
      if (!tableId || RAW_ENGINE_KEY.test(tableId)) return null;
      return `table #${tableId.slice(0, 24)}`;
    }
    if (mode === 'interact') {
      const heroNames = Array.isArray(args?.heroes)
        ? [...new Set(args.heroes.map((h) => findHero(h)?.[nameLang]).filter(Boolean))]
        : [];
      if (heroNames.length) return heroNames.slice(0, 3).join(' / ');
      const oneHero = findHero(args?.hero)?.[nameLang];
      if (oneHero) return oneHero;
      const oneItem = findItemName(args?.item, nameLang);
      if (oneItem) return oneItem;
      const q = safeWikiQueryLabel(args?.query, nameLang);
      return q ?? 'interact';
    }
    if (mode === 'hero') return findHero(args?.hero)?.[nameLang] ?? null;
    if (mode === 'item') return findItemName(args?.item, nameLang);
    if (mode === 'mechanic' || mode === 'search') return safeWikiQueryLabel(args?.query, nameLang);
    if (mode === 'list') return null;
    const itemName = findItemName(args?.item, nameLang);
    const heroName = findHero(args?.hero)?.[nameLang];
    if (heroName && itemName) return `${heroName} / ${itemName}`;
    if (itemName) return itemName;
    if (heroName) return heroName;
    return safeWikiQueryLabel(args?.query, nameLang);
  }
  return null;
}

export const ADVISOR_MAX_QUESTION = 500;
export const ADVISOR_MAX_HISTORY = 6;
const HISTORY_ANSWER_CHARS = 1500;
export const ADVISOR_BUDGET = { maxSteps: 10, maxToolCalls: 8 };

/** The tools' verdicts in the reader's words. */
const VERDICT_WORDS = {
  zh: { rose: '上升', fell: '下降', about_the_same: '基本不变' },
  en: { rose: 'rose', fell: 'fell', about_the_same: 'about the same' },
  ru: { rose: 'вырос', fell: 'снизился', about_the_same: 'почти не изменился' },
  es: { rose: 'subió', fell: 'bajó', about_the_same: 'se mantuvo igual' },
};
/**
 * A verdict copied into the answer as the tools spell it — "fell", “rose”, `about_the_same` (quoted or in
 * code), or about_the_same bare — is put in the reader's words. In Chinese a quoted English verdict is
 * replaced, and the gloss the model may have put after it ("（下降）") is not repeated. Plain English words
 * in an English answer are left alone: "rose" is a word there, not a key.
 */
export function plainVerdicts(text, lang) {
  if (typeof text !== 'string' || !text) return text;
  const words = VERDICT_WORDS[normalizeUiLang(lang)];
  const key = '(rose|fell|about_the_same)';
  let out = text.replace(new RegExp(`["“'‘\`]${key}["”'’\`](\\s*[（(](?:上升|下降|基本不变|持平|涨|跌)[)）])?`, 'g'), (_, k) => words[k]);
  out = out.replace(/(?<![A-Za-z_])about_the_same(?![A-Za-z_])/g, words.about_the_same);
  return out;
}

export function advisorSystem(lang) {
  const L = normalizeUiLang(lang);
  return `${deepseekLanguageLock(L)}

You are a Dota 2 analyst answering questions about patch ${PATCH.version}: what it changed, how heroes are doing since, and how underlying game mechanics work. You help a player decide what to pick, what to expect and what to stop doing.

You have tools over three factual sources, and nothing else:
- Valve's patch notes, line by line (hero_patch, item_patch, general_changes, search_notes): ${PATCH.releases.map((r) => r.version).join(' and then ')}.${PATCH.releases.length > 1 ? ` A part, section or line marked with \`patch\` (or listed under \`updates\`) comes from that letter update; where it contradicts an earlier line it replaces it, so give the newest value and say which update set it.` : ''} Authoritative for patch diffs.
- Public win rates and pick rates of every hero in the days before the patch and since (STRATZ; patch_overview, hero_patch, meta_movers), over all brackets and per rank bracket. The windows are around patch ${META_SOURCE.patch}.${META_SOURCE.patch === PATCH.major ? '' : ` The notes are already ${PATCH.major}'s and the numbers are not yet: whenever you use a number, say it is from before and after ${META_SOURCE.patch}, and never present it as how heroes are doing in ${PATCH.major}.`} Authoritative for win rates and pick rates.
- Dota 2 Wiki (wiki_lookup): underlying Dota 2 mechanics, formulas, dispel/BKB (Debuff Immunity)/Break/illusion/damage-order rules, new and changed item interaction details, and cross-hero mode "interact" checks. Keep Valve notes authoritative for patch diffs and STRATZ authoritative for win/pick rates.
Look things up before you answer. Do not answer from memory: what you remember of this game may be from another patch.

RULES
- A change you state must be a line the tools returned. Quote its numbers exactly ("600/725/850 to 570/685/800"); do not round them, add them up or turn them into percentages of your own.
- A win rate or pick rate must be one a tool returned. Say which days it covers when you first give one (the tools return the two windows), and that it is public matches. pick_rate is the share of matches the hero was in; pick_rate_times is how many times what it was (1.5 = half again as often).
- Use wiki_lookup when asked how a mechanic, formula, dispel, BKB, Break, illusion, barrier, Item Potency, item interaction, or hero interaction works. If wiki_lookup reports a wiki_patch gap or background_only, do not state stale wiki numbers as current-patch values.
- ${L === 'zh' ? '所有机制与交互说明须用自然、准确的简体中文表述，不保留生硬的内部字段名或英文原始键。' : `When reading Chinese mechanics text from wiki_lookup, translate every term cleanly into natural ${L === 'ru' ? 'Russian' : L === 'es' ? 'Spanish' : 'English'} using ${L === 'ru' ? 'ru_glossary and en_glossary' : L === 'es' ? 'es_glossary and en_glossary' : 'en_glossary'} — NEVER leave any Chinese characters or Chinese punctuation in your reply.`}
- "rose", "fell" and "about_the_same" are the tools' verdicts by a stated rule. Do not call a change the rule calls "about_the_same" a rise or a fall, and say "too few games" when a rate is null.
- After is not because. A win rate that moved since the patch moved while every hero, the items and the map changed too. You may set the hero's own notes next to its numbers and say they point the same way, or do not; never state that one line caused the change. When a hero's numbers moved and the notes do not change the hero at all, say exactly that — it is the most useful thing to know.
- The numbers are few days of a new patch: say so when the answer rests on them, and that they will move.
- What the tools list under "gaps" is unknown, not false: no item win or purchase rates, no professional matches, no reasons. If the data cannot answer the question, say so plainly.
- Asked what to pick or who is strong: answer for the asker's bracket if they named one (meta_movers and hero_patch take a bracket), else over all brackets and say so. A high win rate with a tiny pick rate is a small sample of specialists: give both numbers.
- The tools' verdicts (rose, fell, about_the_same) are keys: say them in the reader's language ("rose" is 上升 in Chinese), never in quotes or as the key itself.
- Call a rank bracket by the name the tools give for it (bracket_name, bracket_names): never translate a medal's name yourself, and never show a bracket's key (hg, la).
- Call heroes, abilities and items by the names the tools give. Never show a tool or field name (win_rate_change_in_points) or an engine key (skeleton_king).
- Only Dota and this patch. For anything else, say you can only help with patch ${PATCH.version}. For a question about one of the asker's own games, say the match review on this site does that.
- Answer the question first, in a few short paragraphs or a short list. No preamble, no recap of the question.`;
}

/** Validate an advisor request body. */
export function parseAdvisorBody(body) {
  const question = typeof body?.question === 'string' ? body.question.trim() : '';
  if (!question) return { error: 'empty_question' };
  if (question.length > ADVISOR_MAX_QUESTION) return { error: 'question_too_long' };
  const history = Array.isArray(body?.history) ? body.history.slice(-ADVISOR_MAX_HISTORY)
    .filter((h) => typeof h?.q === 'string' && typeof h?.a === 'string')
    // Client-supplied history is conversational context only: never trust an untrusted caller's `clean` flag to whitelist facts.
    .map((h) => ({ q: h.q.trim().slice(0, ADVISOR_MAX_QUESTION), a: h.a.trim().slice(0, HISTORY_ANSWER_CHARS), clean: false }))
    .filter((h) => h.q && h.a) : [];
  return { question, lang: normalizeUiLang(body?.lang), history };
}

/** What every answer may state without looking it up: the patch, its date and the days the numbers cover. */
export function advisorContext(lang) {
  const language = normalizeUiLang(lang);
  return {
    patch: PATCH.version, major_patch: PATCH.major, releases: PATCH.releases, released: PATCH.released, notes: PATCH.url,
    numbers: { source: META_SOURCE.source, patch: META_SOURCE.patch, before_the_patch: META_SOURCE.before, since_the_patch: META_SOURCE.after, fetched: META_SOURCE.fetched },
    language,
  };
}

/** Compact per-call telemetry for chat logs (inlined so lib/patch never imports lib/chatLog.js). */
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
 * @param {{ complete: Function, lang?: string, question: string, history?: { q: string, a: string, clean?: boolean }[], signal?: AbortSignal, onEvent?: (e: object) => void }} o
 * @returns {Promise<{ status: 'ok' | 'no_answer', text?: string, unverified?: { kind: string, text: string }[], streamed?: boolean, stream_matches?: boolean, tool_calls?: object[], tool_details?: object[], repair_rounds?: number, truncation_retries?: number, usage_source?: string | null, usage?: object }>}
 */
export async function runAdvisor({ complete, lang, question, history = [], signal, onEvent }) {
  const context = advisorContext(lang);
  const ctx = { lang: context.language };
  const tools = PATCH_TOOLS.map(({ name, description, input_schema }) => ({ name, description, input_schema }));
  const messages = [{ role: 'user', content: JSON.stringify(context) }, { role: 'assistant', content: 'Understood.' }];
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
  const base = { complete, system: advisorSystem(context.language), tools, runTool: (name, args) => runPatchTool(name, args, ctx), signal, onEvent: trackEvent, ...ADVISOR_BUDGET };
  let repairRounds = 0;
  let run = await runAgent({ ...base, streamText: Boolean(onEvent), messages });
  const stageUsages = [run.usage];
  let truncationRetries = run.truncation_retries ?? 0;
  if (run.status !== 'answered' || !run.text.trim()) {
    const usage = mergeUsages(stageUsages);
    const failedTranscript = Array.isArray(run.transcript) ? run.transcript : [];
    return {
      status: 'no_answer',
      tool_calls: failedTranscript.map((t) => ({ name: t.name, args: t.args })),
      tool_details: compactToolDetails(failedTranscript),
      repair_rounds: repairRounds,
      truncation_retries: truncationRetries,
      usage_source: usage.source,
      usage,
    };
  }
  let transcript = run.transcript;
  let telemetryTranscript = [...transcript];
  const firstUsedCalls = transcript.length + (run.duplicate_tool_calls ?? 0);
  const clean = history.filter((h) => h.clean).map((h) => h.a);
  const sources = () => [context, clean, ...transcript.map((t) => t.result).filter((r) => r?.background_only !== true)];
  let check = verifyText(run.text, sources(), clean, { lang: context.language });
  if (!check.ok) {
    // The repair runs on what is left of the turn's budget (including deduplicated calls), without streaming intermediate drafts.
    repairRounds = 1;
    const left = { maxToolCalls: Math.max(0, ADVISOR_BUDGET.maxToolCalls - firstUsedCalls), maxSteps: Math.max(1, ADVISOR_BUDGET.maxSteps - run.steps) };
    const factProblems = check.problems.filter((p) => p.kind !== 'language' && p.kind !== 'sight' && p.kind !== 'url');
    const langProblems = check.problems.filter((p) => p.kind === 'language');
    const hasSight = check.problems.some((p) => p.kind === 'sight');
    const hasUrl = check.problems.some((p) => p.kind === 'url');
    const repairParts = [];
    if (factProblems.length) {
      repairParts.push(`These are not in any tool result: ${factProblems.map((p) => p.text).join(', ')}. Look them up with a tool or rewrite the answer without them. Quote numbers exactly as the tools give them.`);
    }
    if (hasSight) {
      repairParts.push('Never claim who could see whom or fog-of-war vision without tool backing; remove any vision claims.');
    }
    if (hasUrl) {
      repairParts.push('Do not include external http(s) URLs or links in the answer.');
    }
    if (langProblems.length) {
      repairParts.push(
        context.language === 'zh'
          ? 'Your reply must be written entirely in Simplified Chinese (简体中文); rewrite any untranslated foreign-language prose in natural Chinese.'
          : `Your reply leaked Chinese characters or Chinese punctuation (${langProblems.map((p) => p.text).join(', ')}). Translate every Chinese term cleanly into natural ${context.language === 'ru' ? 'Russian' : context.language === 'es' ? 'Spanish' : 'English'} and remove all Chinese punctuation so zero Chinese characters or Chinese punctuation remain.`,
      );
    }
    repairParts.push('Reply with the full corrected answer only.');
    const again = await runAgent({ ...base, streamText: false, ...left, messages: [...run.messages, { role: 'user', content: repairParts.join(' ') }] });
    stageUsages.push(again.usage);
    truncationRetries += again.truncation_retries ?? 0;
    const repairTranscript = Array.isArray(again.transcript) ? again.transcript : [];
    telemetryTranscript = [...telemetryTranscript, ...repairTranscript];
    if (again.status === 'answered' && again.text.trim()) { run = again; transcript = [...transcript, ...repairTranscript]; check = verifyText(run.text, sources(), clean, { lang: context.language }); }
  }
  let answerText = run.text;
  let stripped = false;
  if (check.problems.some((p) => p.kind === 'sight')) {
    // Hard invariant: unverified vision claims must never ship in `status: 'ok'` answers.
    // Never substitute the replay-specific NO_VISION_FALLBACK on the patch advisor; empty text -> `no_answer`.
    answerText = stripSightSentences(answerText, context.language, { fallback: '' });
    stripped = true;
  }
  if (check.problems.some((p) => p.kind === 'url') || urlClaims(answerText).length > 0) {
    // Hard invariant: external URLs must never ship in `status: 'ok'` advisor replies.
    answerText = stripExternalUrls(answerText);
    stripped = true;
  }
  if (stripped) {
    if (!answerText.trim()) {
      const usage = mergeUsages(stageUsages);
      return {
        status: 'no_answer',
        tool_calls: telemetryTranscript.map((t) => ({ name: t.name, args: t.args })),
        tool_details: compactToolDetails(telemetryTranscript),
        repair_rounds: repairRounds,
        truncation_retries: truncationRetries,
        usage_source: usage.source,
        usage,
      };
    }
    check = verifyText(answerText, sources(), clean, { lang: context.language });
  }
  const usage = mergeUsages(stageUsages);
  // An engine key the model let through is replaced with the hero's name, as in a review.
  const names = Object.fromEntries(Object.values(NAMES.heroes).map((h) => [h.slug, h[context.language] ?? h.en]));
  const finalText = plainVerdicts(nameHeroes({ verdict: answerText }, names).verdict, context.language);
  const streamed = streamedText.length > 0;
  const streamMatches = streamed && streamedText === finalText && check.problems.length === 0;
  return {
    status: 'ok',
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
