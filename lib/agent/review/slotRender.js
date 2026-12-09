/**
 * Deterministic structured slot rendering for `evidence[]` and card `headline`s
 * (Phase C / PR-C1 — structured slot rendering pilot).
 *
 * Instead of asking the LLM to transcribe numeric/clock figures by hand into every
 * evidence line or card headline, a submission may reference `{ ref, path, format? }`
 * against tool records actually returned in the same run. This module resolves each
 * slot strictly from the run's trusted tool records, formats it deterministically for
 * `en`/`zh`/`ru`/`es`, and flags any unresolvable/null/un-cited slot as a verification
 * problem (honoring "Unknown is not false" and "A review states only what the tools returned").
 *
 * 100% backwards-compatible: plain-string `evidence[].fact` and `{ value, label }`
 * headlines continue to pass through untouched.
 */
import { MAX_HEADLINE_VALUE, MAX_REFS } from './schema.js';
import { normalizeUiLang } from '../../aiLanguage.js';
import { truncateToolResult } from '../loop.js';

export const SLOT_FORMATS = Object.freeze(['raw', 'clock', 'gold', 'percent', 'share', 'count', 'ratio']);
const SLOT_FORMAT_SET = new Set(SLOT_FORMATS);
const FORBIDDEN_PATH_SEGS = new Set(['__proto__', 'constructor', 'prototype']);
const PATH_SEG_RE = /^[A-Za-z0-9_-]{1,64}$/;
const SLOT_KEY_RE = /^[A-Za-z0-9_-]{1,24}$/;
const PLACEHOLDER_RE = /\{\{([A-Za-z0-9_.-]+)\}\}/g;
const CLOCK_RE = /^-?\d{1,3}:[0-5]\d$/;
const MAX_PATH_DEPTH = 6;
const MAX_SLOTS_PER_EVIDENCE = 6;
const MAX_RAW_SLOT_CHARS = 40;

export const STRUCTURED_SLOT_PROMPT_ADDENDUM = `
STRUCTURED SLOT PILOT (optional, zero-hallucination rendering):
- On \`highlights[].headline\` / \`findings[].headline\`, you may submit \`{ ref, path, format?, label }\` (where \`ref\` is cited in that card's \`evidence[].refs\` and \`path\` is a dot-path to a non-null primitive field in that record, e.g. \`{ ref: "deaths:axe", path: "deaths_total", format: "count", label: "deaths" }\`) so the server renders \`value\` deterministically.
- On \`evidence[]\`, you may optionally add \`slots: [{ key, ref, path, format? }]\` and reference \`{{key}}\` inside \`fact\` (e.g. \`fact: "At {{at}}, gold lead was {{lead}}"\`). Every slot \`ref\` MUST be in \`evidence.refs\` and resolve to a non-null value.
- Use \`format: "percent"\` ONLY for 0-100 percentage-point fields (e.g. \`hp_pct: 1\` -> \`1%\`) and \`format: "share"\` ONLY for 0-1 fractional shares (e.g. \`0.514\` -> \`51.4%\`).`;

/**
 * Resolve opt-in structured-slot prompt toggle (default `false`; opt-in via explicit option or `AGENT_STRUCTURED_SLOTS=1`).
 * Note: even when the prompt addendum is off, `materializeReviewSlots` still resolves any slots a model emits.
 * @param {{ structuredSlots?: boolean | null, env?: Record<string, string | undefined> }} [opts]
 */
export function shouldUseStructuredSlots({ structuredSlots = undefined, env = process.env } = {}) {
  if (typeof structuredSlots === 'boolean') return structuredSlots;
  const raw = String(env?.AGENT_STRUCTURED_SLOTS ?? '').trim().toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'yes' || raw === 'on';
}

function fmtClockSec(sec) {
  const s = Math.trunc(sec);
  const abs = Math.abs(s);
  return `${s < 0 ? '-' : ''}${Math.floor(abs / 60)}:${String(abs % 60).padStart(2, '0')}`;
}

/**
 * Index every tool record carrying a `ref` string returned in `sources`.
 * Retains ALL non-error projections sharing a `ref` so tool-call order never hides fields
 * exposed by a different tool sharing the same ref (e.g. `windowReport` vs `itemTimeline`).
 * Uses ONLY trusted tool outputs from the current run (never model text).
 * @param {any[]} sources
 * @returns {Map<string, Record<string, any>[]>}
 */
export function indexToolRecords(sources, { maxToolChars = null } = {}) {
  const map = new Map();
  const seen = new Set();
  const walk = (v) => {
    if (!v || typeof v !== 'object' || seen.has(v)) return;
    seen.add(v);
    if (Array.isArray(v)) {
      for (const x of v) walk(x);
      return;
    }
    if (typeof v.ref === 'string' && v.ref && !v.error) {
      let bucket = map.get(v.ref);
      if (!bucket) {
        bucket = [];
        map.set(v.ref, bucket);
      }
      bucket.push(v);
    }
    for (const val of Object.values(v)) walk(val);
  };
  for (const raw of Array.isArray(sources) ? sources : [sources]) {
    const s = maxToolChars && raw && typeof raw === 'object' ? truncateToolResult(raw, maxToolChars) : raw;
    walk(s);
  }
  return map;
}

/**
 * Resolve a dot-path across every returned projection sharing the same `ref`.
 * @param {Record<string, any>[] | undefined} records
 * @param {string} path
 */
function resolveSlotFromRecords(records, path) {
  if (!Array.isArray(records) || records.length === 0) return { ok: false, reason: 'no_record' };
  let lastFail = { ok: false, reason: 'missing_or_null' };
  for (const rec of records) {
    const res = resolveSlotPath(rec, path);
    if (res.ok) return res;
    if (res.reason === 'invalid_path') return res;
    if (res.reason !== 'missing_or_null') lastFail = res;
  }
  return lastFail;
}

/**
 * Safely resolve a dot-separated field path on a tool record.
 * Unknown/missing/null values return `{ ok: false, reason: 'missing_or_null' }` (never coerced to 0/false).
 * @param {any} record
 * @param {string} path
 * @returns {{ ok: true, value: string | number | boolean } | { ok: false, reason: string }}
 */
export function resolveSlotPath(record, path) {
  if (!record || typeof record !== 'object') return { ok: false, reason: 'no_record' };
  if (typeof path !== 'string' || !path.trim()) return { ok: false, reason: 'invalid_path' };
  const segs = path.trim().split('.');
  if (segs.length === 0 || segs.length > MAX_PATH_DEPTH) return { ok: false, reason: 'invalid_path' };
  let cur = record;
  for (const seg of segs) {
    if (!PATH_SEG_RE.test(seg) || FORBIDDEN_PATH_SEGS.has(seg)) {
      return { ok: false, reason: 'invalid_path' };
    }
    if (cur == null || typeof cur !== 'object') return { ok: false, reason: 'missing_or_null' };
    if (Array.isArray(cur)) {
      if (!/^\d+$/.test(seg)) return { ok: false, reason: 'missing_or_null' };
      const idx = Number(seg);
      if (idx < 0 || idx >= cur.length) return { ok: false, reason: 'missing_or_null' };
      cur = cur[idx];
    } else {
      if (!Object.hasOwn(cur, seg)) return { ok: false, reason: 'missing_or_null' };
      cur = cur[seg];
    }
  }
  if (cur === null || cur === undefined) return { ok: false, reason: 'missing_or_null' };
  if (typeof cur === 'number') {
    return Number.isFinite(cur) ? { ok: true, value: cur } : { ok: false, reason: 'non_finite' };
  }
  if (typeof cur === 'string') {
    const trimmed = cur.trim();
    return trimmed ? { ok: true, value: trimmed } : { ok: false, reason: 'missing_or_null' };
  }
  if (typeof cur === 'boolean') return { ok: true, value: cur };
  return { ok: false, reason: 'non_primitive' };
}

/**
 * Format a resolved primitive value deterministically for display.
 * @param {string | number | boolean} raw
 * @param {string} [format='raw']
 * @param {string} [lang='en']
 * @returns {{ ok: true, text: string } | { ok: false, reason: string }}
 */
export function formatSlotValue(raw, format = 'raw', lang = 'en') {
  const fmt = typeof format === 'string' && format.trim() ? format.trim().toLowerCase() : 'raw';
  if (!SLOT_FORMAT_SET.has(fmt)) return { ok: false, reason: `unknown_format:${fmt}` };
  const L = normalizeUiLang(lang);

  if (fmt === 'clock') {
    if (typeof raw === 'string' && CLOCK_RE.test(raw)) return { ok: true, text: raw };
    if (typeof raw === 'number' && Number.isFinite(raw)) return { ok: true, text: fmtClockSec(raw) };
    return { ok: false, reason: 'not_a_clock' };
  }
  if (fmt === 'gold') {
    if (typeof raw !== 'number' || !Number.isFinite(raw)) return { ok: false, reason: 'not_a_number' };
    const rounded = Math.round(raw);
    const formatted = Math.abs(rounded).toLocaleString('en-US');
    return { ok: true, text: rounded < 0 ? `-${formatted}` : formatted };
  }
  if (fmt === 'percent') {
    // Explicit percentage-point scale (e.g. hp_pct: 1 -> "1%", lane_share_pct: 51.4 -> "51.4%"). Never rescales by 100.
    if (typeof raw !== 'number' || !Number.isFinite(raw)) return { ok: false, reason: 'not_a_number' };
    const rounded = Math.round(raw * 10) / 10;
    const strVal = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
    return { ok: true, text: `${strVal}%` };
  }
  if (fmt === 'share') {
    // Explicit 0..1 fractional ratio (e.g. 0.514 -> "51.4%", 1 -> "100%"). Rejects values outside [0, 1].
    if (typeof raw !== 'number' || !Number.isFinite(raw)) return { ok: false, reason: 'not_a_number' };
    if (raw < 0 || raw > 1) return { ok: false, reason: 'out_of_range' };
    const rounded = Math.round(raw * 1000) / 10;
    const strVal = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
    return { ok: true, text: `${strVal}%` };
  }
  if (fmt === 'count') {
    if (typeof raw !== 'number' || !Number.isFinite(raw)) return { ok: false, reason: 'not_a_number' };
    return { ok: true, text: String(Math.round(raw)) };
  }
  if (fmt === 'ratio') {
    if (typeof raw === 'string' && raw.length <= MAX_RAW_SLOT_CHARS) return { ok: true, text: raw };
    if (typeof raw === 'number' && Number.isFinite(raw)) return { ok: true, text: String(Math.round(raw * 100) / 100) };
    return { ok: false, reason: 'invalid_ratio' };
  }
  // 'raw'
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return { ok: false, reason: 'not_a_number' };
    const rounded = Number.isInteger(raw) ? raw : Math.round(raw * 100) / 100;
    return { ok: true, text: String(rounded) };
  }
  if (typeof raw === 'boolean') {
    const boolWord = L === 'zh' ? (raw ? '是' : '否')
      : L === 'ru' ? (raw ? 'да' : 'нет')
        : L === 'es' ? (raw ? 'sí' : 'no')
          : (raw ? 'yes' : 'no');
    return { ok: true, text: boolWord };
  }
  const s = String(raw).trim();
  if (!s || s.length > MAX_RAW_SLOT_CHARS) return { ok: false, reason: 'too_long' };
  return { ok: true, text: s };
}

function normalizeSlotSpec(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const ref = typeof raw.ref === 'string' ? raw.ref.trim() : '';
  const path = typeof raw.path === 'string' ? raw.path.trim() : '';
  const format = typeof raw.format === 'string' && raw.format.trim() ? raw.format.trim().toLowerCase() : undefined;
  if (!ref || !path) return null;
  return { ref, path, ...(format ? { format } : {}) };
}

function materializeEvidenceList(list, { where, cardIndex, refMap, lang, problems, stats }) {
  if (!Array.isArray(list)) return list;
  let changed = false;
  const next = list.map((item, j) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
    const rawSlots = Array.isArray(item.slots) ? item.slots : null;
    const factStr = typeof item.fact === 'string' ? item.fact : '';
    const hasPlaceholders = PLACEHOLDER_RE.test(factStr);
    PLACEHOLDER_RE.lastIndex = 0;
    if (!rawSlots?.length && !hasPlaceholders) return item;

    const itemRefs = Array.isArray(item.refs) ? item.refs.filter((r) => typeof r === 'string').slice(0, MAX_REFS) : [];
    const allowedRefs = new Set(itemRefs);
    const resolvedByKey = new Map();
    const renderedSlots = [];

    const pushSlotProblem = (text) => {
      if (where === 'plan_evidence') problems.push({ where, index: j, kind: 'slot', text });
      else problems.push({ where, index: cardIndex, item: j, kind: 'slot', text });
    };

    if (rawSlots && rawSlots.length > MAX_SLOTS_PER_EVIDENCE) {
      stats.failed += 1;
      pushSlotProblem(`too_many_slots (${rawSlots.length} > ${MAX_SLOTS_PER_EVIDENCE})`);
    }

    for (const s of (rawSlots ?? []).slice(0, MAX_SLOTS_PER_EVIDENCE)) {
      stats.attempted += 1;
      const key = typeof s?.key === 'string' ? s.key.trim() : '';
      const spec = normalizeSlotSpec(s);
      if (!key || !SLOT_KEY_RE.test(key) || !spec) {
        stats.failed += 1;
        pushSlotProblem(`invalid_slot (${key || 'unnamed'})`);
        continue;
      }
      if (!allowedRefs.has(spec.ref)) {
        stats.failed += 1;
        pushSlotProblem(`${key}: ref ${spec.ref} not in evidence.refs`);
        continue;
      }
      const recs = refMap.get(spec.ref);
      if (!recs?.length) {
        stats.failed += 1;
        pushSlotProblem(`${key}: unknown ref ${spec.ref}`);
        continue;
      }
      const val = resolveSlotFromRecords(recs, spec.path);
      if (!val.ok) {
        stats.failed += 1;
        pushSlotProblem(`${key}: ${spec.ref}.${spec.path} (${val.reason})`);
        continue;
      }
      const formatted = formatSlotValue(val.value, spec.format ?? 'raw', lang);
      if (!formatted.ok) {
        stats.failed += 1;
        pushSlotProblem(`${key}: ${spec.ref}.${spec.path} (${formatted.reason})`);
        continue;
      }
      stats.resolved += 1;
      resolvedByKey.set(key, formatted.text);
      renderedSlots.push({ key, ref: spec.ref, path: spec.path, ...(spec.format ? { format: spec.format } : {}), value: formatted.text });
    }

    let renderedFact = factStr;
    const missingKeys = new Set();
    renderedFact = renderedFact.replace(PLACEHOLDER_RE, (_m, k) => {
      if (resolvedByKey.has(k)) return resolvedByKey.get(k);
      missingKeys.add(k);
      return _m;
    });
    for (const mk of missingKeys) {
      stats.attempted += 1;
      stats.failed += 1;
      pushSlotProblem(`unresolved_placeholder {{${mk}}}`);
    }
    changed = true;
    const { slots: _rawSlots, ...rest } = item;
    return {
      ...rest,
      fact: renderedFact,
      ...(renderedSlots.length ? { rendered_slots: renderedSlots } : {}),
    };
  });
  return changed ? next : list;
}

function materializeHeadline(headline, { where, index, cardRefs, refMap, lang, problems, stats }) {
  if (!headline || typeof headline !== 'object' || Array.isArray(headline)) return headline;
  const spec = normalizeSlotSpec(headline.slot ?? (headline.ref || headline.path ? headline : null));
  if (!spec) return headline;

  stats.attempted += 1;
  const label = typeof headline.label === 'string' ? headline.label.trim() : '';
  if (!label) {
    stats.failed += 1;
    problems.push({ where, index, kind: 'slot', text: 'headline slot missing label', soft: true });
    return null;
  }
  const allowedRefs = new Set(cardRefs);
  if (!allowedRefs.has(spec.ref)) {
    stats.failed += 1;
    problems.push({ where, index, kind: 'slot', text: `headline ref ${spec.ref} not cited by card evidence`, soft: true });
    return null;
  }
  const recs = refMap.get(spec.ref);
  if (!recs?.length) {
    stats.failed += 1;
    problems.push({ where, index, kind: 'slot', text: `headline unknown ref ${spec.ref}`, soft: true });
    return null;
  }
  const val = resolveSlotFromRecords(recs, spec.path);
  if (!val.ok) {
    stats.failed += 1;
    problems.push({ where, index, kind: 'slot', text: `headline ${spec.ref}.${spec.path} (${val.reason})`, soft: true });
    return null;
  }
  const formatted = formatSlotValue(val.value, spec.format ?? 'raw', lang);
  if (!formatted.ok) {
    stats.failed += 1;
    problems.push({ where, index, kind: 'slot', text: `headline ${spec.ref}.${spec.path} (${formatted.reason})`, soft: true });
    return null;
  }
  if (formatted.text.length > MAX_HEADLINE_VALUE) {
    stats.failed += 1;
    problems.push({ where, index, kind: 'slot', text: `headline value too long (${formatted.text})`, soft: true });
    return null;
  }
  stats.resolved += 1;
  return {
    value: formatted.text,
    label,
    slot: spec,
  };
}

/**
 * Deterministically materialize all structured slots in a submitted review using ONLY
 * trusted tool records returned in `sources`. Returns a shallow-cloned review with rendered
 * strings + slot problems + telemetry stats.
 *
 * @param {any} review
 * @param {any[]} sources
 * @param {{ lang?: string }} [opts]
 */
export function materializeReviewSlots(review, sources, { lang = 'en', maxToolChars = null } = {}) {
  const stats = { attempted: 0, resolved: 0, failed: 0 };
  const problems = [];
  if (!review || typeof review !== 'object' || Array.isArray(review)) {
    return { review, problems, stats };
  }
  const refMap = indexToolRecords(sources, { maxToolChars });
  const L = normalizeUiLang(lang);
  let rootChanged = false;
  const out = { ...review };

  const collectRefs = (evList) => (
    Array.isArray(evList)
      ? evList.flatMap((e) => (Array.isArray(e?.refs) ? e.refs.filter((r) => typeof r === 'string').slice(0, MAX_REFS) : []))
      : []
  );

  if (Array.isArray(review.findings)) {
    let fChanged = false;
    const nextFindings = review.findings.map((f, i) => {
      if (!f || typeof f !== 'object' || Array.isArray(f)) return f;
      const nextEv = materializeEvidenceList(f.evidence, { where: 'finding_evidence', cardIndex: i, refMap, lang: L, problems, stats });
      const nextHeadline = materializeHeadline(f.headline, {
        where: 'finding_headline',
        index: i,
        cardRefs: collectRefs(nextEv),
        refMap,
        lang: L,
        problems,
        stats,
      });
      if (nextEv !== f.evidence || nextHeadline !== f.headline) {
        fChanged = true;
        const copy = { ...f, evidence: nextEv };
        if (nextHeadline == null) delete copy.headline;
        else copy.headline = nextHeadline;
        return copy;
      }
      return f;
    });
    if (fChanged) { out.findings = nextFindings; rootChanged = true; }
  }

  if (Array.isArray(review.highlights)) {
    let hChanged = false;
    const nextHighlights = review.highlights.map((h, i) => {
      if (!h || typeof h !== 'object' || Array.isArray(h)) return h;
      const nextEv = materializeEvidenceList(h.evidence, { where: 'highlight_evidence', cardIndex: i, refMap, lang: L, problems, stats });
      const nextHeadline = materializeHeadline(h.headline, {
        where: 'highlight_headline',
        index: i,
        cardRefs: collectRefs(nextEv),
        refMap,
        lang: L,
        problems,
        stats,
      });
      if (nextEv !== h.evidence || nextHeadline !== h.headline) {
        hChanged = true;
        const copy = { ...h, ...(nextEv !== undefined ? { evidence: nextEv } : {}) };
        if (nextHeadline == null) delete copy.headline;
        else copy.headline = nextHeadline;
        return copy;
      }
      return h;
    });
    if (hChanged) { out.highlights = nextHighlights; rootChanged = true; }
  }

  if (Array.isArray(review.story)) {
    let sChanged = false;
    const nextStory = review.story.map((beat, i) => {
      if (!beat || typeof beat !== 'object' || Array.isArray(beat) || !Array.isArray(beat.evidence)) return beat;
      const nextEv = materializeEvidenceList(beat.evidence, { where: 'story_evidence', cardIndex: i, refMap, lang: L, problems, stats });
      if (nextEv !== beat.evidence) {
        sChanged = true;
        return { ...beat, evidence: nextEv };
      }
      return beat;
    });
    if (sChanged) { out.story = nextStory; rootChanged = true; }
  }

  if (review.game_plan && typeof review.game_plan === 'object' && !Array.isArray(review.game_plan)) {
    let gpNext = review.game_plan;
    if (Array.isArray(review.game_plan.evidence)) {
      const nextEv = materializeEvidenceList(review.game_plan.evidence, { where: 'plan_evidence', cardIndex: 0, refMap, lang: L, problems, stats });
      if (nextEv !== review.game_plan.evidence) gpNext = { ...gpNext, evidence: nextEv };
    }
    if (Array.isArray(review.game_plan.tempo_check)) {
      let tChanged = false;
      const nextTempo = review.game_plan.tempo_check.map((row, ti) => {
        if (!row || typeof row !== 'object' || Array.isArray(row) || !Array.isArray(row.evidence)) return row;
        const nextEv = materializeEvidenceList(row.evidence, { where: 'plan_tempo_evidence', cardIndex: ti, refMap, lang: L, problems, stats });
        if (nextEv !== row.evidence) {
          tChanged = true;
          return { ...row, evidence: nextEv };
        }
        return row;
      });
      if (tChanged) gpNext = { ...gpNext, tempo_check: nextTempo };
    }
    if (gpNext !== review.game_plan) {
      out.game_plan = gpNext;
      rootChanged = true;
    }
  }

  return { review: rootChanged ? out : review, problems, stats };
}
