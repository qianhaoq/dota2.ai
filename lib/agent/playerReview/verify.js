/**
 * Deterministic verification & sanitization for Player-Level Cross-Match Coach (`dota2.ai/player-review@1`).
 *
 * Enforces every repository invariant:
 * - Every cited `ref` exists in `dossier.valid_refs`.
 * - Every cited or prose-mentioned `match_id` exists in `dossier.matches`.
 * - Every percentage & large metric in prose is backed by numbers in the dossier (never fabricated).
 * - Zero fog-of-war / vision claims (`sightClaims`) and zero external URLs (`urlClaims`).
 * - Output language follows UI `lang` (`en` | `zh` | `ru` | `es`).
 */
import { sightClaims, urlClaims } from '../review/verify.js';
import { stripExternalUrls, stripSightSentences } from '../verifiedRunner.js';
import {
  MAX_BLIND_SPOTS,
  MAX_NEXT_PLAN,
  MAX_PATTERNS,
  MAX_POSITIVES,
  MAX_PRIORITY_MATCHES,
} from './schema.js';

const MATCH_ID_IN_TEXT_RE = /\b[1-9]\d{7,11}\b/g;
const PCT_IN_TEXT_RE = /(?<!\d)(\d{1,3}(?:\.\d{1,2})?)\s*%/g;
const LARGE_NUM_RE = /(?<!\d[.,:/-])\b(\d{3,6})(?:\.\d+)?\b(?![.,:/-]\d|\s*%)/g;

const DEFAULT_BLIND_SPOTS = {
  en: ['Match summaries do not record fog of war, ward vision, hero positioning, or team voice comms.'],
  zh: ['对局汇总不包含战争迷雾、视野信息、逐秒站位或队内语音沟通。'],
  ru: ['Сводка матчей не содержит туман войны, обзор, посекундные позиции и голосовой чат команды.'],
  es: ['Los resúmenes de partidas no registran la niebla de guerra, la visión, el posicionamiento ni el chat de voz.'],
};

const TRIVIAL_NUMBERS = new Set([100, 1000]);

const SKIP_FACT_KEYS = new Set([
  'start_time',
  'end_time',
  'started_at',
  'ended_at',
  'played_at',
  'account_id',
  'match_id',
  'hero_id',
  'hero_filter_id',
  'slot',
  'game_mode',
  'lobby_type',
  'lane_role',
  'leaver_status',
  'session_index',
  'unknown_duration_games',
  'missing_start_time_games',
]);

const HARD_PROSE_ERROR_KINDS = new Set([
  'unknown_match_id',
  'unsupported_pct',
  'unsupported_number',
  'unsupported_count',
]);

const ORDINAL_RE = /第\s*\d+\s*(?:场|局|个|把|名|位)|\b\d+(?:st|nd|rd|th)\b/gi;
const PROSPECTIVE_ADVICE_CUE_RE = /(?:^|[\s，,；;])(?:建议|推荐|固定|限定|尝试|下一轮|下次|如果|若|不要超过|控制在|至少休息|先休息|suggest|recommend|try\b|limit\b|stick to|cap\b|next session|if you\b|pause after|avoid queueing|советую|рекомендую|попробуй|следующ|огранич|recomiendo|sugiero|intenta|próxima sesión|limita)/i;
const PAST_FACTUAL_CUE_RE = /(?:你(?:近|最近|输了|赢了|场均|平均|当前|已经)|近\s*\d+|最近\s*\d+|场均|平均|连败|连胜|\d+\s*胜\s*[-–/ ]?\s*\d+\s*负|you (?:lost|won|played|averaged?|have)|your (?:last|recent)|averaged?|averaging|\b\d+\s*[Ww]\s*[-–/]\s*\d+\s*[Ll]\b|проиграл|выиграл|в среднем|серия|perdiste|ganaste|promedio|racha de)/i;

const RECORD_PAIR_PATTERNS = [
  /\b(\d{1,3})\s*[Ww]\s*[-–/]\s*(\d{1,3})\s*[Ll]\b/g,
  /(\d{1,3})\s*胜\s*[-–/ ]?\s*(\d{1,3})\s*负/g,
  /\b(\d{1,3})\s*В\s*[-–/]\s*(\d{1,3})\s*П\b/g,
  /\b(\d{1,3})\s*V\s*[-–/]\s*(\d{1,3})\s*D\b/g,
];
const KDA_TRIPLE_RE = /(?<!\d[.:-])\b(\d{1,2})\s*\/\s*(\d{1,2})\s*\/\s*(\d{1,2})\b(?![.:-]\d)/g;
const FACTUAL_SMALL_PATTERNS = [
  /\b(?:lost|won|played|averaged?|averaging|avg\.?|mean|median|delta(?:\s+of)?|difference(?:\s+of)?|streak(?:\s+of)?|last|recent|past)\s+(\d{1,3}(?:\.\d{1,2})?)\b/gi,
  /\b(\d{1,3}(?:\.\d{1,2})?)\s*(?:-?\s*game\s+(?:losing|loss|win|winning)\s+streak|losing\s+streak|win(?:ning)?\s+streak|wins?|losses?|defeats?|games?|matches?|sessions?|heroes?|kills?|deaths?|assists?|requeues?)\b/gi,
  /\bof\s+(?:your\s+)?(?:last\s+|recent\s+)?(\d{1,3})\s+(?:games?|matches?)\b/gi,
  /(?:连败|连胜|输了|赢了|胜局|败局|场均|平均|阵亡|击杀|助攻|差值(?:达|为)?|近|最近)\s*(\d{1,3}(?:\.\d{1,2})?)/g,
  /(\d{1,3}(?:\.\d{1,2})?)\s*(?:连败|连胜|胜|负|场|局|把|个英雄|次阵亡|次击杀|次助攻|次|人头)/g,
  /(?:серия\s+(?:из\s+)?|проиграл[иа]?\s+|выиграл[иа]?\s+|в\s+среднем\s+|последн(?:их|ие)\s+)(\d{1,3}(?:\.\d{1,2})?)/gi,
  /(\d{1,3}(?:\.\d{1,2})?)\s*(?:поражен\w*|побед\w*|матч\w*|игр\w*|смерт\w*|убийств\w*|геро\w*)/gi,
  /(?:racha\s+de\s+|perdiste\s+|ganaste\s+|promedio\s+de\s+|últimas?\s+)(\d{1,3}(?:\.\d{1,2})?)/gi,
  /(\d{1,3}(?:\.\d{1,2})?)\s*(?:derrotas?|victorias?|partidas?|juegos?|muertes?|asesinatos?|héroes?)/gi,
];

function smallNumSupported(val, numbers) {
  const tol = Number.isInteger(val) ? 0.1 : 0.15;
  for (const n of numbers) {
    if (Math.abs(val - n) <= tol) return true;
  }
  return false;
}

function splitSentencesForInspect(text) {
  const out = [];
  for (const line of text.split('\n')) {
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

function inspectSmallCountsInSentence(sentence, numbers) {
  const problems = [];
  const cleaned = sentence.replace(ORDINAL_RE, ' ');
  const checkVal = (rawNum, contextText) => {
    const val = Number(rawNum);
    if (!Number.isFinite(val) || val >= 200) return;
    if (!smallNumSupported(val, numbers)) {
      problems.push({ kind: 'unsupported_count', text: contextText.trim() });
    }
  };

  for (const re of RECORD_PAIR_PATTERNS) {
    re.lastIndex = 0;
    for (const m of cleaned.matchAll(re)) {
      checkVal(m[1], m[0]);
      checkVal(m[2], m[0]);
    }
  }
  for (const m of cleaned.matchAll(KDA_TRIPLE_RE)) {
    checkVal(m[1], m[0]);
    checkVal(m[2], m[0]);
    checkVal(m[3], m[0]);
  }
  for (const re of FACTUAL_SMALL_PATTERNS) {
    re.lastIndex = 0;
    for (const m of cleaned.matchAll(re)) {
      checkVal(m[1], m[0]);
    }
  }
  return problems;
}

/** Collect all numbers, percentages, refs, and match IDs present in the compiled player dossier. */
export function collectDossierFacts(dossier) {
  const validRefs = new Set(Array.isArray(dossier?.valid_refs) ? dossier.valid_refs : []);
  const validMatchIds = new Set(
    (Array.isArray(dossier?.matches) ? dossier.matches : [])
      .map((m) => Number(m?.match_id))
      .filter((n) => Number.isSafeInteger(n) && n > 0),
  );
  const matchById = new Map(
    (Array.isArray(dossier?.matches) ? dossier.matches : [])
      .filter((m) => Number.isSafeInteger(Number(m?.match_id)))
      .map((m) => [Number(m.match_id), m]),
  );

  const numbers = new Set();
  const pcts = new Set();

  const addNum = (n) => {
    if (typeof n !== 'number' || !Number.isFinite(n)) return;
    numbers.add(n);
    numbers.add(Math.abs(n));
    numbers.add(Math.round(Math.abs(n)));
  };
  const addPct = (p) => {
    if (typeof p !== 'number' || !Number.isFinite(p) || p < 0 || p > 100) return;
    pcts.add(p);
    pcts.add(Math.round(p));
    pcts.add(100 - p);
    pcts.add(100 - Math.round(p));
  };

  const WRAPPED_METRIC_KEYS = new Set(['value', 'earlier_avg', 'recent_avg', 'delta']);

  const walk = (v, key = '', parentKey = '') => {
    if (v == null) return;
    if (typeof v === 'number' && Number.isFinite(v)) {
      addNum(v);
      const effectiveKey = WRAPPED_METRIC_KEYS.has(key) && parentKey ? parentKey : key;
      const absV = Math.abs(v);
      if (/(?:^|_)(?:pct|percent)(?:$|_)/i.test(effectiveKey) && absV <= 100) {
        addPct(absV);
      } else if (/(?:^|_)(?:rate|share|ratio)(?:$|_)/i.test(effectiveKey) && absV <= 1) {
        addPct(Math.round(absV * 100));
        addPct(Math.round(absV * 1000) / 10);
      }
      return;
    }
    if (Array.isArray(v)) {
      for (const item of v) walk(item, key, parentKey);
      return;
    }
    if (typeof v === 'object') {
      // Derived win/loss percentages for any `{ wins, losses, decided }` record object.
      if (typeof v.wins === 'number' && typeof v.decided === 'number' && v.decided > 0) {
        addPct(Math.round((v.wins / v.decided) * 100));
      }
      if (typeof v.wins === 'number' && typeof v.losses === 'number' && v.wins + v.losses > 0) {
        addPct(Math.round((v.wins / (v.wins + v.losses)) * 100));
      }
      for (const [k, child] of Object.entries(v)) {
        if (SKIP_FACT_KEYS.has(k)) continue;
        walk(child, k, key);
      }
    }
  };
  walk(dossier);

  return { validRefs, validMatchIds, matchById, numbers, pcts };
}

function pctSupported(val, pcts) {
  for (const p of pcts) {
    if (Math.abs(val - p) <= 1.1) return true;
  }
  return false;
}

function largeNumSupported(val, numbers, validMatchIds) {
  if (TRIVIAL_NUMBERS.has(val) || validMatchIds.has(val)) return true;
  for (const n of numbers) {
    if (Math.abs(val - n) <= Math.max(2, Math.abs(n) * 0.015)) return true;
    // Also support rounded thousands (e.g. 24000 vs 24.0k)
    if (n >= 1000 && Math.abs(val - Math.round(n / 100) * 100) <= 50) return true;
  }
  return false;
}

export function checkLanguageScript(text, lang) {
  if (typeof text !== 'string' || text.trim().length < 16) return null;
  const han = (text.match(/[\u4e00-\u9fff]/g) ?? []).length;
  const cyr = (text.match(/[\u0400-\u04ff]/g) ?? []).length;
  const lat = (text.match(/[A-Za-z]/g) ?? []).length;
  if (lang === 'zh' && han < 4 && lat > 25) return 'expected_zh_language';
  if (lang === 'ru' && cyr < 4 && lat > 25) return 'expected_ru_language';
  if ((lang === 'en' || lang === 'es') && (han > 6 || cyr > 6)) return `unexpected_non_${lang}_script`;
  return null;
}

/** Check a free-text snippet against dossier facts, sight claims, external URLs, and match IDs. */
export function inspectPlayerProse(text, facts, { lang = null, isAdvice = false, allowAdviceSentences = false } = {}) {
  const problems = [];
  if (typeof text !== 'string' || !text.trim()) return problems;

  for (const s of sightClaims(text)) {
    problems.push({ kind: 'sight', text: s });
  }
  for (const u of urlClaims(text)) {
    problems.push({ kind: 'url', text: u });
  }
  for (const m of text.matchAll(MATCH_ID_IN_TEXT_RE)) {
    const id = Number(m[0]);
    if (!facts.validMatchIds.has(id)) {
      problems.push({ kind: 'unknown_match_id', text: m[0] });
    }
  }
  for (const m of text.matchAll(PCT_IN_TEXT_RE)) {
    const val = Number(m[1]);
    if (Number.isFinite(val) && !pctSupported(val, facts.pcts)) {
      problems.push({ kind: 'unsupported_pct', text: m[0] });
    }
  }
  for (const m of text.matchAll(LARGE_NUM_RE)) {
    const val = Number(m[1]);
    if (Number.isFinite(val) && val >= 200 && !largeNumSupported(val, facts.numbers, facts.validMatchIds)) {
      problems.push({ kind: 'unsupported_number', text: m[0] });
    }
  }
  if (!isAdvice) {
    const sentences = allowAdviceSentences ? splitSentencesForInspect(text) : [text];
    for (const sentence of sentences) {
      if (
        allowAdviceSentences
        && PROSPECTIVE_ADVICE_CUE_RE.test(sentence)
        && !PAST_FACTUAL_CUE_RE.test(sentence)
      ) {
        continue;
      }
      problems.push(...inspectSmallCountsInSentence(sentence, facts.numbers));
    }
  }
  if (lang) {
    const langErr = checkLanguageScript(text, lang);
    if (langErr) problems.push({ kind: 'language', text: langErr });
  }
  return problems;
}

/** Inspect structured player diagnosis JSON before optional repair. */
export function inspectPlayerDiagnosis(parsed, dossier, lang) {
  const facts = collectDossierFacts(dossier);
  const problems = [];
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return [{ kind: 'schema', text: 'response must be a JSON object' }];
  }
  if (typeof parsed.verdict !== 'string' || !parsed.verdict.trim()) {
    problems.push({ kind: 'schema', text: 'missing verdict' });
  } else {
    problems.push(...inspectPlayerProse(parsed.verdict, facts, { lang }));
  }

  const patterns = Array.isArray(parsed.patterns) ? parsed.patterns : [];
  if (patterns.length === 0) {
    problems.push({ kind: 'schema', text: 'patterns must contain at least 1 grounded pattern' });
  }
  for (const p of patterns.slice(0, MAX_PATTERNS)) {
    if (!p || typeof p !== 'object') continue;
    for (const field of [p.title, p.claim]) {
      problems.push(...inspectPlayerProse(field, facts, { lang }));
    }
    const evs = Array.isArray(p.evidence) ? p.evidence : [];
    if (evs.length === 0) problems.push({ kind: 'missing_evidence', text: String(p.title ?? 'pattern') });
    for (const ev of evs) {
      const refs = Array.isArray(ev?.refs) ? ev.refs : [];
      if (refs.length === 0) problems.push({ kind: 'missing_ref', text: String(ev?.fact ?? '') });
      for (const r of refs) {
        if (!facts.validRefs.has(r)) problems.push({ kind: 'unknown_ref', text: String(r) });
      }
      for (const mid of (Array.isArray(ev?.match_ids) ? ev.match_ids : [])) {
        if (!facts.validMatchIds.has(Number(mid))) problems.push({ kind: 'unknown_match_id', text: String(mid) });
      }
      problems.push(...inspectPlayerProse(ev?.fact, facts));
    }
    for (const a of (Array.isArray(p.actions) ? p.actions : [])) {
      for (const field of [a?.when, a?.do, a?.why]) {
        problems.push(...inspectPlayerProse(field, facts, { isAdvice: true }));
      }
    }
  }

  for (const pos of (Array.isArray(parsed.positives) ? parsed.positives : []).slice(0, MAX_POSITIVES)) {
    if (!pos || typeof pos !== 'object') continue;
    problems.push(...inspectPlayerProse(pos.title, facts, { lang }));
    problems.push(...inspectPlayerProse(pos.detail, facts, { lang }));
    for (const ev of (Array.isArray(pos.evidence) ? pos.evidence : [])) {
      for (const r of (Array.isArray(ev?.refs) ? ev.refs : [])) {
        if (!facts.validRefs.has(r)) problems.push({ kind: 'unknown_ref', text: String(r) });
      }
      for (const mid of (Array.isArray(ev?.match_ids) ? ev.match_ids : [])) {
        if (!facts.validMatchIds.has(Number(mid))) problems.push({ kind: 'unknown_match_id', text: String(mid) });
      }
      problems.push(...inspectPlayerProse(ev?.fact, facts));
    }
  }

  for (const step of (Array.isArray(parsed.next_session_plan) ? parsed.next_session_plan : []).slice(0, MAX_NEXT_PLAN)) {
    if (!step || typeof step !== 'object') continue;
    for (const field of [step.when, step.do, step.why]) {
      problems.push(...inspectPlayerProse(field, facts, { isAdvice: true }));
    }
  }

  for (const pm of (Array.isArray(parsed.priority_matches) ? parsed.priority_matches : []).slice(0, MAX_PRIORITY_MATCHES)) {
    const mid = Number(pm?.match_id);
    if (!facts.validMatchIds.has(mid)) {
      problems.push({ kind: 'unknown_match_id', text: String(pm?.match_id ?? '') });
    }
    problems.push(...inspectPlayerProse(pm?.why, facts));
  }

  return problems;
}

function cleanText(text, lang) {
  if (typeof text !== 'string') return '';
  let out = stripExternalUrls(text);
  if (sightClaims(out).length > 0) {
    out = stripSightSentences(out, lang, { fallback: '' });
  }
  return out.trim();
}

/**
 * Drop unsupported refs, hallucinated match IDs, vision claims, URLs, and ungrounded cards
 * so every shipped `dota2.ai/player-review@1` strictly reflects dossier facts.
 */
export function sanitizePlayerDiagnosis(parsed, dossier, lang) {
  const facts = collectDossierFacts(dossier);
  let dropped = 0;

  const cleanEvidenceList = (list) => {
    const out = [];
    for (const ev of (Array.isArray(list) ? list : [])) {
      if (!ev || typeof ev !== 'object') { dropped += 1; continue; }
      const refs = (Array.isArray(ev.refs) ? ev.refs : []).filter((r) => facts.validRefs.has(r));
      const matchIds = (Array.isArray(ev.match_ids) ? ev.match_ids : [])
        .map((n) => Number(n))
        .filter((n) => facts.validMatchIds.has(n));
      const fact = cleanText(ev.fact, lang);
      const factProbs = inspectPlayerProse(fact, facts);
      const hasHardErr = factProbs.some((p) => HARD_PROSE_ERROR_KINDS.has(p.kind));
      if (!refs.length || !fact || hasHardErr) {
        dropped += 1;
        continue;
      }
      out.push({
        refs: [...new Set(refs)].slice(0, 4),
        ...(matchIds.length ? { match_ids: [...new Set(matchIds)].slice(0, 5) } : {}),
        fact,
      });
    }
    return out;
  };

  const hasHardProseErr = (text, opts = {}) => inspectPlayerProse(text, facts, opts).some(
    (p) => HARD_PROSE_ERROR_KINDS.has(p.kind),
  );

  const cleanActions = (list, max) => {
    const out = [];
    for (const a of (Array.isArray(list) ? list : []).slice(0, max)) {
      const when = cleanText(a?.when, lang);
      const doAct = cleanText(a?.do, lang);
      const why = cleanText(a?.why, lang);
      if (!when || !doAct || !why || hasHardProseErr(`${when} ${doAct} ${why}`, { isAdvice: true })) {
        dropped += 1;
        continue;
      }
      out.push({ when, do: doAct, why });
    }
    return out;
  };

  const patterns = [];
  for (const p of (Array.isArray(parsed?.patterns) ? parsed.patterns : []).slice(0, MAX_PATTERNS)) {
    const title = cleanText(p?.title, lang);
    const claim = cleanText(p?.claim, lang);
    const evidence = cleanEvidenceList(p?.evidence);
    const actions = cleanActions(p?.actions, 2);
    if (!title || !claim || !evidence.length || hasHardProseErr(`${title} ${claim}`)) {
      dropped += 1;
      continue;
    }
    patterns.push({ title, claim, evidence, actions });
  }

  const positives = [];
  for (const pos of (Array.isArray(parsed?.positives) ? parsed.positives : []).slice(0, MAX_POSITIVES)) {
    const title = cleanText(pos?.title, lang);
    const detail = cleanText(pos?.detail, lang);
    const evidence = cleanEvidenceList(pos?.evidence);
    if (!title || !detail || !evidence.length || hasHardProseErr(`${title} ${detail}`)) {
      dropped += 1;
      continue;
    }
    positives.push({ title, detail, evidence });
  }

  const next_session_plan = cleanActions(parsed?.next_session_plan, MAX_NEXT_PLAN);

  const priority_matches = [];
  const seenPm = new Set();
  for (const pm of (Array.isArray(parsed?.priority_matches) ? parsed.priority_matches : []).slice(0, MAX_PRIORITY_MATCHES)) {
    const mid = Number(pm?.match_id);
    if (!facts.validMatchIds.has(mid) || seenPm.has(mid)) {
      dropped += 1;
      continue;
    }
    seenPm.add(mid);
    const row = facts.matchById.get(mid);
    const why = cleanText(pm?.why, lang);
    if (!why || hasHardProseErr(why)) { dropped += 1; continue; }
    priority_matches.push({
      match_id: mid,
      hero: (lang === 'zh' ? row?.zh : row?.en) ?? cleanText(pm?.hero, lang) ?? row?.hero ?? '',
      hero_slug: row?.hero ?? null,
      slot: row?.slot ?? null,
      won: row?.won ?? null,
      kda: row?.kda ?? null,
      why,
    });
  }

  const rawBlind = (Array.isArray(parsed?.blind_spots) ? parsed.blind_spots : [])
    .map((s) => cleanText(s, lang))
    .filter((s) => {
      if (!s || hasHardProseErr(s)) {
        if (s) dropped += 1;
        return false;
      }
      return true;
    })
    .slice(0, MAX_BLIND_SPOTS);
  const blind_spots = rawBlind.length ? rawBlind : (DEFAULT_BLIND_SPOTS[lang] ?? DEFAULT_BLIND_SPOTS.en);

  let verdict = cleanText(parsed?.verdict, lang);
  if (hasHardProseErr(verdict)) {
    dropped += 1;
    verdict = patterns[0]?.claim ?? '';
  }

  return {
    verdict,
    patterns,
    positives,
    next_session_plan,
    priority_matches,
    blind_spots,
    dropped,
  };
}

/** Verify sanitized diagnosis prose matches the requested UI language script. */
export function checkDiagnosisLanguage(sanitized, lang) {
  if (!sanitized || !lang) return null;
  const verdictErr = checkLanguageScript(sanitized.verdict, lang);
  if (verdictErr) return verdictErr;
  const chunks = [
    sanitized.verdict,
    ...(sanitized.patterns ?? []).flatMap((p) => [
      p.title,
      p.claim,
      ...(p.evidence ?? []).map((e) => e.fact),
      ...(p.actions ?? []).flatMap((a) => [a.when, a.do, a.why]),
    ]),
    ...(sanitized.positives ?? []).flatMap((p) => [p.title, p.detail]),
    ...(sanitized.next_session_plan ?? []).flatMap((a) => [a.when, a.do, a.why]),
    ...(sanitized.priority_matches ?? []).map((pm) => pm.why),
  ].filter((s) => typeof s === 'string' && s.trim());
  for (const chunk of chunks) {
    const err = checkLanguageScript(chunk, lang);
    if (err) return err;
  }
  return checkLanguageScript(chunks.join(' '), lang);
}

/**
 * Drop individual sentences containing factual/vision/URL errors from follow-up prose.
 * Returns `{ ok: true, text }` only if non-empty text survives with zero remaining problems
 * (including language check); otherwise returns `{ ok: false, problems }`.
 */
export function sanitizeAskAnswer(rawText, facts, lang) {
  let text = stripExternalUrls(typeof rawText === 'string' ? rawText : '');
  if (sightClaims(text).length > 0) {
    text = stripSightSentences(text, lang, { fallback: '' });
  }
  text = text.trim();
  if (!text) return { ok: false, reason: 'empty_response', problems: [] };

  const initialProblems = inspectPlayerProse(text, facts, { lang, allowAdviceSentences: true });
  if (initialProblems.length === 0) return { ok: true, text, droppedSentences: 0 };

  if (initialProblems.some((p) => p.kind === 'language')) {
    return { ok: false, reason: 'wrong_language', problems: initialProblems };
  }

  // Split into lines and sentences (preserving decimal numbers like 9.5 / 37.5%).
  const lines = text.split('\n');
  let droppedSentences = 0;
  const keptLines = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      if (keptLines.length && keptLines[keptLines.length - 1] !== '') keptLines.push('');
      continue;
    }
    const parts = trimmed.match(/[^。！？!?\n]+(?:[。！？!?]+|$)|[^.\n]+(?:\.(?!\d)|$)/g) ?? [trimmed];
    // Re-split English periods safely when not followed by digit
    const sentences = [];
    for (const part of parts) {
      const sub = part.split(/(?<=[.!?。！？])\s+(?=\S)/);
      for (const s of sub) if (s.trim()) sentences.push(s.trim());
    }
    const kept = [];
    for (const s of sentences) {
      if (inspectPlayerProse(s, facts, { allowAdviceSentences: true }).length === 0) kept.push(s);
      else droppedSentences += 1;
    }
    if (kept.length > 0) keptLines.push(kept.join(' '));
  }
  const cleaned = keptLines.join('\n').trim();
  if (!cleaned) {
    return { ok: false, reason: 'unverified', problems: initialProblems };
  }
  const remaining = inspectPlayerProse(cleaned, facts, { lang, allowAdviceSentences: true });
  if (remaining.length > 0) {
    return {
      ok: false,
      reason: remaining.some((p) => p.kind === 'language') ? 'wrong_language' : 'unverified',
      problems: remaining,
    };
  }
  return { ok: true, text: cleaned, droppedSentences };
}
