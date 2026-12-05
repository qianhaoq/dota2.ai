/**
 * What a reader says about one finding of a review: right, wrong or not useful — and, for the last two, which
 * of a few fixed reasons.
 *
 * It is the only word we get on whether a review was right. The eval scores a review against a rubric somebody
 * wrote for a dozen games; this is every reader, on their own game.
 *
 * What is kept, and what is not:
 * - the game, the hero, the language, the prompt version and model the review was written by;
 * - which finding: its place, its title and the records it cites, copied from the stored review — so the word
 *   still means something after that review is written again;
 * - the rating and the reason, both from fixed lists, plus an optional short note (`comment`, up to 500 chars)
 *   for `wrong` / `useless` ratings so readers can say what was wrong. No address, no account, no browser id;
 * - only a word on the review as it is stored now: the request names the prompt version the reader saw, and
 *   one written under another version is refused, not filed under this one;
 * - one record per reader per finding: the page makes up an id for it, and a change of mind sent with the same
 *   id takes the earlier record's place.
 *
 * Pure: the caller gives the stored review and the time.
 */
import { MAX_FINDINGS } from './review/schema.js';
import { redactCredentials } from '../llmErrors.js';

export const FEEDBACK_SCHEMA = 'dota2.ai/finding-feedback@1';
export const REVIEW_FLAG_SCHEMA = 'dota2.ai/review-flag@1';
export const RATINGS = ['right', 'wrong', 'useless'];
/**
 * Why, for a rating that is not "right".
 * wrong — fact: a fact in it is wrong; judgment: the facts are right, the conclusion is not; not_mine: it was not the player's to change.
 * useless — knew: the player knew it already; vague: nothing to act on; minor: not what decided the game.
 */
export const REASONS = { wrong: ['fact', 'judgment', 'not_mine'], useless: ['knew', 'vague', 'minor'] };
/** A finding's title as the page sends it back: longer than any the schema allows, shorter than a paste. */
const TITLE_MAX = 300;
/** Optional short note explaining what was wrong or not useful. */
export const FEEDBACK_MAX_COMMENT = 500;
/** Bounded claim excerpt copied from the stored finding for offline triage. */
export const FEEDBACK_MAX_CLAIM_PREVIEW = 300;
// Strip ASCII control characters other than tab/newline.
// eslint-disable-next-line no-control-regex
const CTRL_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g;
const ID = /^[a-z0-9]{10,24}$/;
/** The records one finding cites, kept with the word on it. */
const REFS_MAX = 24;

function sanitizeFeedbackText(raw, maxLen = null) {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(CTRL_RE, '').trim();
  if (!cleaned) return null;
  const redacted = redactCredentials(cleaned);
  if (maxLen != null && redacted.length > maxLen) {
    return `${redacted.slice(0, maxLen - 1)}…`;
  }
  return redacted;
}

/**
 * The part of a request body that is the feedback itself (the route reads hero, lang, plan and model).
 * `version`: the prompt version of the review the reader was looking at (the page is told it with the review).
 * @returns {{ version: number, finding: number, title: string, rating: 'right' | 'wrong' | 'useless', reason: string | null, comment: string | null, id: string } | null}
 *   null for anything else: an unknown rating, a reason that does not belong to the rating, a reason or comment for "right".
 */
export function parseFeedback(body) {
  const b = body && typeof body === 'object' ? body : {};
  if (!Number.isInteger(b.version) || b.version < 1 || b.version > 1e6) return null;
  if (!Number.isInteger(b.finding) || b.finding < 0 || b.finding >= MAX_FINDINGS) return null;
  if (typeof b.title !== 'string' || !b.title || b.title.length > TITLE_MAX) return null;
  if (!RATINGS.includes(b.rating)) return null;
  const reason = b.reason == null || b.reason === '' ? null : b.reason;
  if (reason !== null && !(REASONS[b.rating] ?? []).includes(reason)) return null;
  let comment = null;
  if (b.comment != null && b.comment !== '') {
    if (typeof b.comment !== 'string') return null;
    const trimmed = b.comment.replace(CTRL_RE, '').trim();
    if (trimmed.length > FEEDBACK_MAX_COMMENT) return null;
    comment = trimmed ? redactCredentials(trimmed) : null;
  }
  if (b.rating === 'right' && comment !== null) return null;
  if (typeof b.id !== 'string' || !ID.test(b.id)) return null;
  return { version: b.version, finding: b.finding, title: b.title, rating: b.rating, reason, comment, id: b.id };
}

/**
 * The record to store, read against the review it is about.
 * @param {{ matchId: string | number, hero: string, lang: string, plan?: string | null, model?: string | null, focusFight?: string | null, internal?: boolean, promptVersion: number, review: any, value: NonNullable<ReturnType<typeof parseFeedback>>, at: number }} o
 * @returns {{ error: 'no_such_finding' | 'stale' } | { schema: string, at: string, match_id: number, hero: string, lang: string, prompt_version: number, plan: string | null, model: string | null, focus_fight: string | null, internal: boolean, finding: { index: number, of: number, title: string, claim_preview: string | null, refs: string[] }, rating: string, reason: string | null, comment: string | null }}
 *   stale: the finding in that place is not the one the reader saw (the review was written again since).
 */
export function feedbackRecord({ matchId, hero, lang, plan = null, model = null, focusFight = null, internal = false, promptVersion, review, value, at }) {
  const findings = Array.isArray(review?.findings) ? review.findings : [];
  const f = findings[value.finding];
  if (!f) return { error: 'no_such_finding' };
  if (f.title !== value.title) return { error: 'stale' };
  const refs = [...new Set((Array.isArray(f.evidence) ? f.evidence : []).flatMap((e) => (Array.isArray(e?.refs) ? e.refs : [])).filter((r) => typeof r === 'string'))].slice(0, REFS_MAX);
  const claimPreview = sanitizeFeedbackText(f.claim, FEEDBACK_MAX_CLAIM_PREVIEW);
  const comment = sanitizeFeedbackText(value.comment);
  return {
    schema: FEEDBACK_SCHEMA, at: new Date(at).toISOString(), match_id: Number(matchId), hero, lang, prompt_version: promptVersion, plan, model,
    focus_fight: typeof focusFight === 'string' && focusFight ? focusFight : null,
    internal: Boolean(internal),
    finding: { index: value.finding, of: findings.length, title: f.title, claim_preview: claimPreview, refs },
    rating: value.rating, reason: value.reason, comment,
  };
}

/** Where one reader's word on one finding is kept, under the review's own key: the same id again takes its place. */
export const feedbackKey = (reviewKey, value) => `${reviewKey}.f${value.finding}.${value.id}`;

/** Zero-PII sidecar flag key stored beside a review doc when readers report a factual error (`wrong:fact`). */
export const reviewFlagKey = (reviewKey) => `${reviewKey}.flagged.json`;

const MAX_FLAG_REPORTS = 50;
const MAX_FLAG_RETRACTIONS = 100;

/**
 * Pure reducer maintaining a zero-PII review factual-error flag sidecar (`dota2.ai/review-flag@1`).
 * - Idempotent per `(finding.index, reportId)`: submitting `wrong:fact` twice with the same token counts once.
 * - Supports retraction: if the same token switches away from `wrong:fact` (e.g. to `right`), removes it
 *   and drops `needs_recheck` to `false` once no active or overflow factual-error reports remain.
 * - Preserves unresolved overflow accounting (`overflow_count` / `overflow_truncated`) when > 50 distinct
 *   reports arrive so discarded reports are NEVER treated as absent (Unknown != false).
 * - Enforces monotonic per-entry timestamps (`retracted`) so a stale out-of-order `wrong:fact` update
 *   never overrides a newer retraction.
 * - Ignores `internal: true` feedback completely (returns `null` so no write is triggered).
 * - Never stores IP, account ID, browser ID, or raw user comments (ADR-003).
 *
 * @param {any} existing
 * @param {any} record  output of `feedbackRecord(...)`
 * @param {string} reportId  ephemeral per-finding client token (`value.id`)
 * @returns {any | null}  updated flag object to persist, or `null` if no persistence change is needed
 */
export function mergeReviewFlag(existing, record, reportId) {
  if (!record || record.schema !== FEEDBACK_SCHEMA || record.internal === true) return null;
  if (typeof reportId !== 'string' || !ID.test(reportId)) return null;
  const findingIndex = record.finding?.index;
  if (!Number.isInteger(findingIndex) || findingIndex < 0) return null;
  const entryKey = `f${findingIndex}:${reportId}`;
  const isWrongFact = record.rating === 'wrong' && record.reason === 'fact';
  const incomingAt = typeof record.at === 'string' && record.at ? record.at : new Date().toISOString();

  const hasExisting = existing?.schema === REVIEW_FLAG_SCHEMA;
  const priorReports = hasExisting && existing.reports && typeof existing.reports === 'object' && !Array.isArray(existing.reports)
    ? { ...existing.reports }
    : {};
  const priorRetracted = hasExisting && existing.retracted && typeof existing.retracted === 'object' && !Array.isArray(existing.retracted)
    ? { ...existing.retracted }
    : {};
  let overflowCount = hasExisting && Number.isInteger(existing.overflow_count) && existing.overflow_count > 0
    ? existing.overflow_count
    : 0;

  if (!isWrongFact && !Object.hasOwn(priorReports, entryKey)) {
    if (!hasExisting) return null;
    // Record retraction tombstone on an existing sidecar so a delayed out-of-order wrong:fact cannot resurrect it.
    if (typeof priorRetracted[entryKey] === 'string' && priorRetracted[entryKey] >= incomingAt) {
      return null;
    }
    priorRetracted[entryKey] = incomingAt;
  } else if (isWrongFact) {
    // Reject stale out-of-order wrong:fact older than or equal to a recorded retraction or newer active entry.
    if (typeof priorRetracted[entryKey] === 'string' && priorRetracted[entryKey] >= incomingAt) {
      return null;
    }
    if (typeof priorReports[entryKey]?.at === 'string' && priorReports[entryKey].at > incomingAt) {
      return null;
    }
    const refs = [...new Set((Array.isArray(record.finding?.refs) ? record.finding.refs : []).filter((r) => typeof r === 'string' && r))].slice(0, REFS_MAX);
    priorReports[entryKey] = {
      finding: findingIndex,
      title: typeof record.finding?.title === 'string' ? record.finding.title.slice(0, TITLE_MAX) : '',
      at: incomingAt,
      refs,
    };
    delete priorRetracted[entryKey];
  } else {
    // Retract an active entry only if the retraction is not older than the active report.
    if (typeof priorReports[entryKey]?.at === 'string' && priorReports[entryKey].at > incomingAt) {
      return null;
    }
    delete priorReports[entryKey];
    priorRetracted[entryKey] = incomingAt;
  }

  // Bound retained report entries deterministically (keep newest MAX_FLAG_REPORTS) while
  // accounting for any evicted unresolved reports in `overflow_count` (Unknown != false).
  const sortedEntries = Object.entries(priorReports)
    .sort((a, b) => String(b[1]?.at ?? '').localeCompare(String(a[1]?.at ?? '')) || a[0].localeCompare(b[0]));
  const retainedEntries = sortedEntries.slice(0, MAX_FLAG_REPORTS);
  const evictedCount = Math.max(0, sortedEntries.length - retainedEntries.length);
  overflowCount += evictedCount;

  const retractedEntries = Object.entries(priorRetracted)
    .filter(([, ts]) => typeof ts === 'string' && ts)
    .sort((a, b) => b[1].localeCompare(a[1]) || a[0].localeCompare(b[0]))
    .slice(0, MAX_FLAG_RETRACTIONS);

  const reports = Object.fromEntries(retainedEntries);
  const retracted = Object.fromEntries(retractedEntries);
  const values = retainedEntries.map(([, v]) => v);
  const totalCount = values.length + overflowCount;
  const timestamps = values.map((v) => v.at).filter((t) => typeof t === 'string' && t).sort();
  const findingIndices = [...new Set(values.map((v) => v.finding).filter(Number.isInteger))].sort((a, b) => a - b);
  const findingTitles = [...new Set(values.map((v) => v.title).filter((t) => typeof t === 'string' && t))];
  const allRefs = [...new Set(values.flatMap((v) => (Array.isArray(v.refs) ? v.refs : [])))].slice(0, REFS_MAX);

  return {
    schema: REVIEW_FLAG_SCHEMA,
    match_id: record.match_id,
    hero: record.hero,
    lang: record.lang,
    prompt_version: record.prompt_version,
    plan: record.plan ?? null,
    model: record.model ?? null,
    focus_fight: record.focus_fight ?? null,
    needs_recheck: totalCount > 0,
    wrong_fact_count: totalCount,
    ...(overflowCount > 0 ? { overflow_count: overflowCount, overflow_truncated: true } : {}),
    first_flagged_at: existing?.first_flagged_at && totalCount > 0 ? existing.first_flagged_at : (timestamps[0] ?? null),
    latest_flagged_at: timestamps.at(-1) ?? existing?.latest_flagged_at ?? null,
    finding_indices: findingIndices,
    finding_titles: findingTitles,
    refs: allRefs,
    reports,
    ...(retractedEntries.length > 0 ? { retracted } : {}),
  };
}

const tally = () => ({ n: 0, right: 0, wrong: 0, useless: 0, right_rate: null, reasons: {} });
const add = (t, r) => { t.n += 1; t[r.rating] += 1; if (r.reason) t.reasons[r.reason] = (t.reasons[r.reason] ?? 0) + 1; t.right_rate = Math.round((t.right / t.n) * 100) / 100; };

/**
 * Stored records, counted: overall, by prompt version, for the first finding alone (the one the page leads
 * with), and a `wrong_fact_audit` grouping `wrong:fact` records by `(prompt_version, finding.title, refs)`
 * for weekly factual-bug triage (#363).
 * Records of another schema, or with a rating this file does not know, are counted as skipped — never
 * as a rating. Internal runs (`internal: true`) are excluded by default unless `includeInternal` is true.
 * A rate is null where nothing was said.
 * @param {any[]} records
 * @param {{ includeInternal?: boolean }} [opts]
 */
export function summarizeFeedback(records, { includeInternal = false } = {}) {
  const all = tally(); const first = tally(); const byVersion = new Map(); const notRight = []; let skipped = 0; let internalExcluded = 0;
  /** @type {Map<string, any>} */
  const wrongFactGroups = new Map();
  for (const r of Array.isArray(records) ? records : []) {
    if (r?.schema !== FEEDBACK_SCHEMA || !RATINGS.includes(r.rating) || !Number.isInteger(r.finding?.index)) { skipped += 1; continue; }
    if (r.internal === true && !includeInternal) { internalExcluded += 1; continue; }
    add(all, r);
    if (r.finding.index === 0) add(first, r);
    const v = Number.isInteger(r.prompt_version) ? r.prompt_version : null;
    if (!byVersion.has(v)) byVersion.set(v, tally());
    add(byVersion.get(v), r);
    const refs = [...new Set((Array.isArray(r.finding.refs) ? r.finding.refs : []).filter((x) => typeof x === 'string'))].sort();
    const comment = typeof r.comment === 'string' && r.comment.trim() ? r.comment.trim() : null;
    const focusFight = typeof r.focus_fight === 'string' && r.focus_fight.trim() ? r.focus_fight.trim() : null;
    const claimPreview = typeof r.finding.claim_preview === 'string' && r.finding.claim_preview.trim() ? r.finding.claim_preview.trim() : null;
    if (r.rating !== 'right') {
      notRight.push({
        at: r.at, match_id: r.match_id, hero: r.hero, lang: r.lang, prompt_version: v, model: r.model ?? null,
        focus_fight: focusFight,
        finding: r.finding.index + 1, title: r.finding.title, claim_preview: claimPreview, refs,
        rating: r.rating, reason: r.reason ?? null, comment,
        internal: r.internal === true,
      });
    }
    if (r.rating === 'wrong' && r.reason === 'fact') {
      const title = typeof r.finding.title === 'string' ? r.finding.title : '';
      const key = JSON.stringify([v, title, refs]);
      let g = wrongFactGroups.get(key);
      if (!g) {
        g = {
          prompt_version: v,
          title,
          refs,
          count: 0,
          first_at: null,
          latest_at: null,
          heroes: new Set(),
          langs: new Set(),
          models: new Set(),
          match_ids: new Set(),
          comments: new Set(),
        };
        wrongFactGroups.set(key, g);
      }
      g.count += 1;
      const at = typeof r.at === 'string' ? r.at : null;
      if (at) {
        if (!g.first_at || at < g.first_at) g.first_at = at;
        if (!g.latest_at || at > g.latest_at) g.latest_at = at;
      }
      if (typeof r.hero === 'string' && r.hero) g.heroes.add(r.hero);
      if (typeof r.lang === 'string' && r.lang) g.langs.add(r.lang);
      if (typeof r.model === 'string' && r.model) g.models.add(r.model);
      if (Number.isInteger(r.match_id)) g.match_ids.add(r.match_id);
      if (comment) g.comments.add(comment);
    }
  }
  const wrong_fact_audit = [...wrongFactGroups.values()]
    .map((g) => ({
      prompt_version: g.prompt_version,
      title: g.title,
      refs: g.refs,
      count: g.count,
      first_at: g.first_at,
      latest_at: g.latest_at,
      heroes: [...g.heroes].sort(),
      langs: [...g.langs].sort(),
      models: [...g.models].sort(),
      match_ids: [...g.match_ids].sort((a, b) => a - b),
      ...(g.comments.size > 0 ? { comments: [...g.comments].slice(0, 20) } : {}),
    }))
    .sort((a, b) => b.count - a.count || String(b.latest_at ?? '').localeCompare(String(a.latest_at ?? '')) || a.title.localeCompare(b.title));
  return {
    all, first_finding: first, skipped, internal_excluded: internalExcluded,
    by_prompt_version: [...byVersion].sort((a, b) => (b[0] ?? -1) - (a[0] ?? -1)).map(([prompt_version, t]) => ({ prompt_version, ...t })),
    not_right: notRight.sort((a, b) => String(b.at).localeCompare(String(a.at))),
    wrong_fact_audit,
  };
}

const escCell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');

/**
 * Format a `summarizeFeedback` report as issue-ready GitHub-Flavored Markdown for weekly triage,
 * including the grouped `wrong:fact` audit table (#363).
 * @param {ReturnType<typeof summarizeFeedback>} s
 * @param {{ list?: number, files?: number | null, unreadable?: number }} [opts]
 */
export function formatFeedbackAuditMarkdown(s, { list = 20, files = null, unreadable = 0 } = {}) {
  const rate = (t) => (t.right_rate == null ? '–' : `${Math.round(t.right_rate * 100)}%`);
  const reasons = (t) => Object.entries(t.reasons).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', ') || '–';
  const row = (label, t) => `| ${label} | ${t.n} | ${t.right} | ${t.wrong} | ${t.useless} | ${rate(t)} | ${reasons(t)} |`;
  const internalNote = s.internal_excluded > 0 ? `, ${s.internal_excluded} internal excluded` : '';
  const lines = [
    '# Weekly Reader Feedback & `wrong:fact` Audit',
    '',
    files != null
      ? `Scanned **${files}** file(s): **${s.all.n}** feedback record(s), ${s.skipped} skipped${internalNote}, ${unreadable} unreadable.`
      : `Summarized **${s.all.n}** feedback record(s) (${s.skipped} skipped${internalNote}).`,
    '',
    '## Summary',
    '',
    '| Scope | Said | Right | Wrong | Not useful | Right rate | Reasons |',
    '|---|---:|---:|---:|---:|---:|---|',
    row('all findings', s.all),
    row('the first finding', s.first_finding),
    ...s.by_prompt_version.map((v) => row(v.prompt_version == null ? 'version not recorded' : `p${v.prompt_version}`, v)),
    '',
    '## `wrong:fact` Audit (Grouped by Prompt Version, Finding & Refs)',
    '',
  ];
  const groups = Array.isArray(s.wrong_fact_audit) ? s.wrong_fact_audit : [];
  if (!groups.length) {
    lines.push('_No `wrong:fact` reports in this set._');
  } else {
    lines.push('| Count | Prompt | Finding | Refs | Heroes | Matches | Latest |');
    lines.push('|---:|---|---|---|---|---|---|');
    for (const g of groups) {
      const p = g.prompt_version == null ? '?' : `p${g.prompt_version}`;
      const refsText = g.refs.length ? g.refs.map((r) => `\`${escCell(r)}\``).join(', ') : '–';
      const heroesText = g.heroes.length ? g.heroes.join(', ') : '–';
      const matchesText = g.match_ids.length ? g.match_ids.slice(0, 5).join(', ') + (g.match_ids.length > 5 ? ` (+${g.match_ids.length - 5})` : '') : '–';
      lines.push(`| ${g.count} | ${p} | ${escCell(g.title)} | ${refsText} | ${escCell(heroesText)} | ${matchesText} | ${String(g.latest_at ?? '–').slice(0, 16)} |`);
    }
  }
  if (list > 0 && Array.isArray(s.not_right) && s.not_right.length) {
    lines.push('', `## Latest Non-Right Ratings (${Math.min(list, s.not_right.length)} of ${s.not_right.length})`, '');
    for (const r of s.not_right.slice(0, list)) {
      const refsSuffix = Array.isArray(r.refs) && r.refs.length ? ` — refs: ${r.refs.map((x) => `\`${x}\``).join(', ')}` : '';
      const commentSuffix = typeof r.comment === 'string' && r.comment ? ` — note: "${escCell(r.comment)}"` : '';
      lines.push(`- \`${String(r.at ?? '').slice(0, 16)}\` match \`${r.match_id}\` (${r.hero}, ${r.lang}, p${r.prompt_version ?? '?'}${r.model ? `, ${r.model}` : ''}) #${r.finding} **${r.rating}${r.reason ? `:${r.reason}` : ''}** — ${r.title}${refsSuffix}${commentSuffix}`);
    }
  }
  return `${lines.join('\n')}\n`;
}
