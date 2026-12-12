/**
 * Deterministic, zero-LLM offline triage report over locally mirrored GCS or AGENT_REVIEW_DIR artifacts:
 *   - `*.unverified.json` (verification problems & dropped findings)
 *   - `*.failed.json` (failure metadata & bounded redacted `detail`; NEVER dumps `messages`/`opening`)
 *   - `feedback/` (`dota2.ai/finding-feedback@1`, with and without `.json` extension)
 *   - `chat-logs/` (`dota2.ai/chat-log@1`)
 *   - `site-feedback/` (`dota2.ai/site-feedback@1`; NEVER outputs `contact` PII — only `has_contact`)
 *
 * Pure: no filesystem IO, no network, no model calls. CLI wrapper lives in `scripts/triage-report.mjs`.
 */
import { normalizeUiLang } from './aiLanguage.js';
import { redactCredentials } from './llmErrors.js';
import { FEEDBACK_SCHEMA, RATINGS, summarizeFeedback } from './agent/feedback.js';
import { CHAT_LOG_SCHEMA, summarizeChatLogs } from './chatLog.js';
import { SITE_FEEDBACK_CATEGORIES, SITE_FEEDBACK_SCHEMA } from './siteFeedback.js';

export const TRIAGE_REPORT_SCHEMA = 'dota2.ai/triage-report@1';

const FAILED_DETAIL_MAX = 200;
const SITE_MESSAGE_PREVIEW_MAX = 300;
const DAY_MS = 86_400_000;
// Strip ASCII control characters other than tab/newline.
// eslint-disable-next-line no-control-regex
const CTRL_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g;

const ARTIFACT_KIND_RE = /\.(unverified|failed|review|job|checkpoint)\.json$/;
const ARTIFACT_RUN_SUFFIX_RE = /\.r([1-9]\d?)$/;
const ARTIFACT_DEGRADED_SUFFIX_RE = /\.od$/;
const ARTIFACT_STEM_RE = /^(\d+)\.([a-z][a-z0-9_]*)(?:\.(en|zh|ru|es))?\.p(\d+)(?:\.plan-([a-z0-9_-]+))?(?:\.ff-(\d+))?(?:\.m-([a-z0-9._-]+))?$/;

const REF_DOMAIN_MAP = Object.freeze({
  death: 'death',
  deaths: 'death',
  resurrection: 'death',
  fight: 'fight',
  fights: 'fight',
  timeline: 'fight',
  cast: 'ability',
  audit: 'ability',
  immune: 'ability',
  immunity: 'ability',
  skill_build: 'ability',
  build: 'item',
  build_plan: 'item',
  item: 'item',
  item_impact: 'item',
  pro_items: 'item',
  spikes: 'item',
  lane: 'lane',
  farm: 'economy_tempo',
  window: 'economy_tempo',
  tempo: 'economy_tempo',
  phase: 'economy_tempo',
  benchmark: 'economy_tempo',
  wards: 'ward',
  macro: 'macro',
  roshan: 'roshan',
  sieges: 'objective',
  building: 'objective',
  decision: 'objective',
  draft: 'draft',
  lineup_timing: 'draft',
  saves: 'save',
  overview: 'overview',
  moments: 'overview',
  state: 'replay_query',
  track: 'replay_query',
  log: 'replay_query',
  abilities: 'reference',
  item_info: 'reference',
  hero_info: 'reference',
  matchup: 'reference',
  patch_notes: 'reference',
  wiki: 'reference',
});

/**
 * Parse an agent store filename (`*.unverified.json`, `*.failed.json`, `*.review.json`, `*.job.json`, `*.checkpoint.json`).
 * Returns `null` for non-matching files (such as traces or unrelated JSON).
 * @param {string} file
 */
export function parseAgentArtifactName(file) {
  if (typeof file !== 'string' || !file) return null;
  const base = file.split(/[\\/]/).pop() ?? '';
  const km = ARTIFACT_KIND_RE.exec(base);
  if (!km) return null;
  const kind = km[1];
  let stem = base.slice(0, km.index);

  // Strip optional trailing eval run (`.r<N>`) and degraded match-record-only (`.od` from
  // `degradedJobKeyOf`) suffixes BEFORE parsing `.m-<model>` so greedy model tokens never absorb them.
  let run = null;
  let degraded = false;
  const rmAfter = ARTIFACT_RUN_SUFFIX_RE.exec(stem);
  if (rmAfter) {
    run = Number(rmAfter[1]);
    stem = stem.slice(0, rmAfter.index);
  }
  const dm = ARTIFACT_DEGRADED_SUFFIX_RE.exec(stem);
  if (dm) {
    degraded = true;
    stem = stem.slice(0, dm.index);
  }
  if (run == null) {
    const rmBefore = ARTIFACT_RUN_SUFFIX_RE.exec(stem);
    if (rmBefore) {
      run = Number(rmBefore[1]);
      stem = stem.slice(0, rmBefore.index);
    }
  }

  const m = ARTIFACT_STEM_RE.exec(stem);
  if (!m) return null;
  return {
    file: base,
    kind,
    match_id: Number(m[1]),
    hero: m[2],
    lang: m[3] ?? null,
    prompt_version: Number(m[4]),
    plan: m[5] ?? null,
    focus_fight: m[6] ? `fight:${m[6]}` : null,
    model: m[7] ?? null,
    degraded,
    run,
  };
}

/**
 * Normalize an evidence ref (e.g. `death:axe:1`, `fights:beastmaster:11`, `build:razor`) into its triage domain.
 * Returns `null` for empty/non-string/invalid refs.
 * @param {unknown} ref
 * @returns {string | null}
 */
export function refDomainOf(ref) {
  if (typeof ref !== 'string') return null;
  const trimmed = ref.trim().toLowerCase();
  if (!trimmed) return null;
  const prefix = trimmed.split(':')[0];
  if (!/^[a-z][a-z0-9_]*$/.test(prefix)) return null;
  return REF_DOMAIN_MAP[prefix] ?? prefix;
}

function sanitizeExcerpt(raw, maxLen) {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(CTRL_RE, '').trim();
  if (!cleaned) return null;
  const redacted = redactCredentials(cleaned);
  return redacted.length > maxLen ? `${redacted.slice(0, maxLen - 1)}…` : redacted;
}

function parseTimestampMs(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value > 1e11 ? Math.round(value) : Math.round(value * 1000);
  }
  if (typeof value === 'string' && value.trim()) {
    const ms = Date.parse(value);
    if (Number.isFinite(ms)) return ms;
  }
  return null;
}

function sortCountMap(obj) {
  return Object.fromEntries(
    Object.entries(obj).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
  );
}

function nonNegInt(v) {
  return Number.isInteger(v) && v >= 0 ? v : null;
}

/**
 * Build a deterministic, zero-LLM offline triage report from in-memory artifact collections.
 *
 * Security / privacy invariants:
 * - `*.failed.json` NEVER dumps `messages`, `opening`, or raw checkpoint state; only metadata + redacted `detail` (<= 200 chars).
 * - `site-feedback/` NEVER outputs `contact` PII anywhere; only `has_contact: Boolean(r.contact)`.
 *
 * @param {{
 *   unverified?: Array<{ file?: string, meta?: ReturnType<typeof parseAgentArtifactName>, data?: any, mtimeMs?: number | null }>,
 *   failed?: Array<{ file?: string, meta?: ReturnType<typeof parseAgentArtifactName>, data?: any, mtimeMs?: number | null }>,
 *   feedback?: any[],
 *   chatLogs?: any[],
 *   siteFeedback?: any[],
 *   unreadable?: { unverified?: number, failed?: number, feedback?: number, chat_logs?: number, site_feedback?: number },
 * }} [inputs]
 * @param {{
 *   days?: number,
 *   promptVersion?: number | null,
 *   includeInternal?: boolean,
 *   now?: number,
 * }} [opts]
 */
export function buildTriageReport(inputs = {}, opts = {}) {
  const days = Number.isInteger(opts.days) && opts.days >= 0 ? opts.days : 7;
  const nowMs = Number.isFinite(opts.now) ? Math.round(opts.now) : Date.now();
  const cutoffMs = days > 0 ? nowMs - days * DAY_MS : null;
  const promptVersion = Number.isInteger(opts.promptVersion) && opts.promptVersion > 0 ? opts.promptVersion : null;
  const includeInternal = Boolean(opts.includeInternal);
  const inWindow = (atMs) => cutoffMs == null || atMs == null || atMs >= cutoffMs;

  // 1) *.unverified.json
  const unvByStatus = {};
  const unvByVersion = {};
  const unvByKind = {};
  const unvByWhereKind = {};
  const unvItems = [];
  let unvOutsideWindow = 0;
  let unvFilteredVersion = 0;
  let unvSkipped = 0;
  let droppedFindingsTotal = 0;

  for (const entry of Array.isArray(inputs.unverified) ? inputs.unverified : []) {
    const data = entry?.data;
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      unvSkipped += 1;
      continue;
    }
    const meta = entry.meta ?? (typeof entry.file === 'string' ? parseAgentArtifactName(entry.file) : null);
    const pv = meta?.prompt_version ?? nonNegInt(data.prompt_version);
    if (promptVersion != null && pv !== promptVersion) {
      unvFilteredVersion += 1;
      continue;
    }
    const atMs = parseTimestampMs(data.at) ?? parseTimestampMs(entry.mtimeMs);
    if (!inWindow(atMs)) {
      unvOutsideWindow += 1;
      continue;
    }
    const status = typeof data.status === 'string' && data.status.trim() ? data.status.trim().slice(0, 40) : 'unknown';
    const problems = Array.isArray(data.problems) ? data.problems.filter((p) => p && typeof p === 'object') : [];
    const dropped = Array.isArray(data.dropped_findings) ? data.dropped_findings : [];
    droppedFindingsTotal += dropped.length;
    unvByStatus[status] = (unvByStatus[status] ?? 0) + 1;
    const vKey = pv != null ? `p${pv}` : 'unknown';
    unvByVersion[vKey] = (unvByVersion[vKey] ?? 0) + 1;
    const kinds = new Set();
    for (const p of problems) {
      const k = typeof p.kind === 'string' && p.kind.trim() ? p.kind.trim().slice(0, 40) : 'unknown';
      const w = typeof p.where === 'string' && p.where.trim() ? p.where.trim().slice(0, 40) : 'unknown';
      kinds.add(k);
      unvByKind[k] = (unvByKind[k] ?? 0) + 1;
      const wk = `${w}:${k}`;
      unvByWhereKind[wk] = (unvByWhereKind[wk] ?? 0) + 1;
    }
    unvItems.push({
      file: meta?.file ?? (typeof entry.file === 'string' ? entry.file.split(/[\\/]/).pop() : null),
      at: atMs != null ? new Date(atMs).toISOString() : null,
      match_id: meta?.match_id ?? null,
      hero: meta?.hero ?? null,
      lang: meta?.lang ?? null,
      prompt_version: pv,
      plan: meta?.plan ?? null,
      focus_fight: meta?.focus_fight ?? null,
      model: meta?.model ?? null,
      degraded: meta ? Boolean(meta.degraded) : null,
      status,
      problem_count: problems.length,
      problem_kinds: [...kinds].sort(),
      dropped_findings_count: dropped.length,
    });
  }
  unvItems.sort((a, b) => String(b.at ?? '').localeCompare(String(a.at ?? '')) || String(a.file ?? '').localeCompare(String(b.file ?? '')));

  // 2) *.failed.json (NEVER dump messages / opening / raw checkpoint payloads)
  const failedByReason = {};
  const failedByVersion = {};
  const failedByModel = {};
  const failedItems = [];
  let failedOutsideWindow = 0;
  let failedFilteredVersion = 0;
  let failedSkipped = 0;

  for (const entry of Array.isArray(inputs.failed) ? inputs.failed : []) {
    const data = entry?.data;
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      failedSkipped += 1;
      continue;
    }
    const meta = entry.meta ?? (typeof entry.file === 'string' ? parseAgentArtifactName(entry.file) : null);
    const pv = meta?.prompt_version ?? nonNegInt(data.prompt_version);
    if (promptVersion != null && pv !== promptVersion) {
      failedFilteredVersion += 1;
      continue;
    }
    const atMs = parseTimestampMs(data.failed_at) ?? parseTimestampMs(data.at) ?? parseTimestampMs(entry.mtimeMs);
    if (!inWindow(atMs)) {
      failedOutsideWindow += 1;
      continue;
    }
    const reason = typeof data.reason === 'string' && data.reason.trim() ? data.reason.trim().slice(0, 80) : 'unknown';
    const model = meta?.model ?? (typeof data.model === 'string' && data.model.trim() ? data.model.trim().slice(0, 64) : null);
    const topSteps = nonNegInt(data.steps);
    const firstSteps = nonNegInt(data.first?.steps);
    const runSteps = nonNegInt(data.run?.steps);
    const steps = topSteps != null
      ? topSteps
      : (firstSteps != null || runSteps != null ? (firstSteps ?? 0) + (runSteps ?? 0) : null);
    const repairRounds = nonNegInt(data.repair_rounds);
    const truncationRetries = nonNegInt(data.truncation_retries);
    const usageSource = 'usage_source' in data
      ? (typeof data.usage_source === 'string' ? data.usage_source : null)
      : (data.usage && typeof data.usage === 'object' && typeof data.usage.source === 'string' ? data.usage.source : null);
    const detail = sanitizeExcerpt(data.detail, FAILED_DETAIL_MAX);

    failedByReason[reason] = (failedByReason[reason] ?? 0) + 1;
    const vKey = pv != null ? `p${pv}` : 'unknown';
    failedByVersion[vKey] = (failedByVersion[vKey] ?? 0) + 1;
    const mKey = model ?? 'unknown';
    failedByModel[mKey] = (failedByModel[mKey] ?? 0) + 1;

    failedItems.push({
      file: meta?.file ?? (typeof entry.file === 'string' ? entry.file.split(/[\\/]/).pop() : null),
      at: atMs != null ? new Date(atMs).toISOString() : null,
      match_id: meta?.match_id ?? null,
      hero: meta?.hero ?? (typeof data.hero === 'string' ? data.hero : null),
      lang: meta?.lang ?? (typeof data.lang === 'string' ? data.lang : null),
      prompt_version: pv,
      plan: meta?.plan ?? null,
      focus_fight: meta?.focus_fight ?? null,
      model,
      degraded: meta ? Boolean(meta.degraded) : null,
      reason,
      steps,
      repair_rounds: repairRounds,
      truncation_retries: truncationRetries,
      usage_source: usageSource,
      detail,
    });
  }
  failedItems.sort((a, b) => String(b.at ?? '').localeCompare(String(a.at ?? '')) || String(a.file ?? '').localeCompare(String(b.file ?? '')));

  // 3) feedback/
  const fbInScope = [];
  let fbOutsideWindow = 0;
  let fbFilteredVersion = 0;
  for (const r of Array.isArray(inputs.feedback) ? inputs.feedback : []) {
    if (r?.schema === FEEDBACK_SCHEMA && RATINGS.includes(r.rating) && Number.isInteger(r.finding?.index)) {
      const pv = Number.isInteger(r.prompt_version) ? r.prompt_version : null;
      if (promptVersion != null && pv !== promptVersion) {
        fbFilteredVersion += 1;
        continue;
      }
      const atMs = parseTimestampMs(r.at);
      if (!inWindow(atMs)) {
        fbOutsideWindow += 1;
        continue;
      }
    }
    fbInScope.push(r);
  }
  const feedbackSummary = summarizeFeedback(fbInScope, { includeInternal });
  const clusterMap = new Map();
  for (const r of fbInScope) {
    if (r?.schema !== FEEDBACK_SCHEMA || !RATINGS.includes(r.rating) || !Number.isInteger(r.finding?.index)) continue;
    if (r.internal === true && !includeInternal) continue;
    if (r.rating === 'right') continue;
    const pv = Number.isInteger(r.prompt_version) ? r.prompt_version : null;
    const reason = typeof r.reason === 'string' && r.reason.trim() ? r.reason.trim() : null;
    const tag = `${r.rating}:${reason ?? 'unspecified'}`;
    const domains = [...new Set(
      (Array.isArray(r.finding?.refs) ? r.finding.refs : [])
        .map(refDomainOf)
        .filter(Boolean),
    )].sort();
    const effectiveDomains = domains.length ? domains : ['none'];
    const title = typeof r.finding?.title === 'string' ? sanitizeExcerpt(r.finding.title, 160) : null;
    const comment = sanitizeExcerpt(r.comment, 200);
    const atIso = typeof r.at === 'string' ? r.at : null;

    for (const domain of effectiveDomains) {
      const key = JSON.stringify([pv, tag, domain]);
      let g = clusterMap.get(key);
      if (!g) {
        g = {
          prompt_version: pv,
          tag,
          rating: r.rating,
          reason,
          ref_domain: domain,
          count: 0,
          latest_at: null,
          match_ids: new Set(),
          heroes: new Set(),
          titles: new Set(),
          comments: new Set(),
        };
        clusterMap.set(key, g);
      }
      g.count += 1;
      if (atIso && (!g.latest_at || atIso > g.latest_at)) g.latest_at = atIso;
      if (Number.isInteger(r.match_id)) g.match_ids.add(r.match_id);
      if (typeof r.hero === 'string' && r.hero) g.heroes.add(r.hero);
      if (title) g.titles.add(title);
      if (comment) g.comments.add(comment);
    }
  }
  const negativeClusters = [...clusterMap.values()]
    .map((g) => ({
      prompt_version: g.prompt_version,
      tag: g.tag,
      rating: g.rating,
      reason: g.reason,
      ref_domain: g.ref_domain,
      count: g.count,
      latest_at: g.latest_at,
      match_ids: [...g.match_ids].sort((a, b) => a - b),
      heroes: [...g.heroes].sort(),
      titles: [...g.titles].slice(0, 5),
      ...(g.comments.size > 0 ? { comments: [...g.comments].slice(0, 5) } : {}),
    }))
    .sort((a, b) => b.count - a.count || String(b.latest_at ?? '').localeCompare(String(a.latest_at ?? '')) || a.tag.localeCompare(b.tag) || a.ref_domain.localeCompare(b.ref_domain));

  // 4) chat-logs/
  const chatInScope = [];
  let chatOutsideWindow = 0;
  for (const r of Array.isArray(inputs.chatLogs) ? inputs.chatLogs : []) {
    if (r && typeof r === 'object' && r.schema === CHAT_LOG_SCHEMA && typeof r.question === 'string' && r.question.trim()) {
      const atMs = parseTimestampMs(r.at);
      if (!inWindow(atMs)) {
        chatOutsideWindow += 1;
        continue;
      }
    }
    chatInScope.push(r);
  }
  const chatSummary = summarizeChatLogs(chatInScope, { includeInternal });

  // 5) site-feedback/ (NEVER emit `contact` PII; only `has_contact`)
  const siteByCategory = {};
  const siteByLang = {};
  const siteItems = [];
  let siteSkipped = 0;
  let siteInternalExcluded = 0;
  let siteOutsideWindow = 0;
  let siteWithContact = 0;

  for (const r of Array.isArray(inputs.siteFeedback) ? inputs.siteFeedback : []) {
    if (!r || typeof r !== 'object' || Array.isArray(r) || r.schema !== SITE_FEEDBACK_SCHEMA || typeof r.message !== 'string' || !r.message.trim()) {
      siteSkipped += 1;
      continue;
    }
    if (r.internal === true && !includeInternal) {
      siteInternalExcluded += 1;
      continue;
    }
    const atMs = parseTimestampMs(r.at);
    if (!inWindow(atMs)) {
      siteOutsideWindow += 1;
      continue;
    }
    const category = SITE_FEEDBACK_CATEGORIES.includes(r.category) ? r.category : 'other';
    const lang = normalizeUiLang(r.lang);
    const hasContact = typeof r.contact === 'string' ? r.contact.trim().length > 0 : Boolean(r.contact);
    if (hasContact) siteWithContact += 1;
    siteByCategory[category] = (siteByCategory[category] ?? 0) + 1;
    siteByLang[lang] = (siteByLang[lang] ?? 0) + 1;
    siteItems.push({
      id: typeof r.id === 'string' && r.id.trim() ? r.id.trim().slice(0, 64) : null,
      at: atMs != null ? new Date(atMs).toISOString() : null,
      category,
      lang,
      has_contact: hasContact,
      message_preview: sanitizeExcerpt(r.message, SITE_MESSAGE_PREVIEW_MAX),
    });
  }
  siteItems.sort((a, b) => String(b.at ?? '').localeCompare(String(a.at ?? '')));

  const unreadable = {
    unverified: nonNegInt(inputs.unreadable?.unverified) ?? 0,
    failed: nonNegInt(inputs.unreadable?.failed) ?? 0,
    feedback: nonNegInt(inputs.unreadable?.feedback) ?? 0,
    chat_logs: nonNegInt(inputs.unreadable?.chat_logs) ?? 0,
    site_feedback: nonNegInt(inputs.unreadable?.site_feedback) ?? 0,
  };

  return {
    schema: TRIAGE_REPORT_SCHEMA,
    generated_at: new Date(nowMs).toISOString(),
    window: {
      days,
      since: cutoffMs != null ? new Date(cutoffMs).toISOString() : null,
      until: new Date(nowMs).toISOString(),
      prompt_version: promptVersion,
      include_internal: includeInternal,
    },
    counts: {
      unverified: unvItems.length,
      failed: failedItems.length,
      feedback: feedbackSummary.all.n,
      feedback_not_right: feedbackSummary.not_right.length,
      chat_turns: chatSummary.total,
      chat_issues: chatSummary.issues.length,
      site_feedback: siteItems.length,
      unreadable,
    },
    unverified: {
      total: unvItems.length,
      skipped: unvSkipped,
      outside_window: unvOutsideWindow,
      filtered_prompt_version: unvFilteredVersion,
      dropped_findings_total: droppedFindingsTotal,
      by_status: sortCountMap(unvByStatus),
      by_prompt_version: sortCountMap(unvByVersion),
      by_problem_kind: sortCountMap(unvByKind),
      by_where_kind: sortCountMap(unvByWhereKind),
      items: unvItems,
    },
    failed: {
      total: failedItems.length,
      skipped: failedSkipped,
      outside_window: failedOutsideWindow,
      filtered_prompt_version: failedFilteredVersion,
      by_reason: sortCountMap(failedByReason),
      by_prompt_version: sortCountMap(failedByVersion),
      by_model: sortCountMap(failedByModel),
      items: failedItems,
    },
    feedback: {
      ...feedbackSummary,
      outside_window: fbOutsideWindow,
      filtered_prompt_version: fbFilteredVersion,
      negative_clusters: negativeClusters,
    },
    chat: {
      ...chatSummary,
      outside_window: chatOutsideWindow,
    },
    site_feedback: {
      total: siteItems.length,
      skipped: siteSkipped,
      internal_excluded: siteInternalExcluded,
      outside_window: siteOutsideWindow,
      by_category: sortCountMap(siteByCategory),
      by_lang: sortCountMap(siteByLang),
      with_contact: siteWithContact,
      items: siteItems,
    },
  };
}

const escCell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
const fmtMap = (obj) => Object.entries(obj ?? {}).map(([k, n]) => `\`${escCell(k)}\`: ${n}`).join(', ') || '–';

/**
 * Format a `buildTriageReport` result into concise GitHub-Flavored Markdown for offline triage.
 * @param {ReturnType<typeof buildTriageReport>} report
 * @param {{ list?: number }} [opts]
 * @returns {string}
 */
export function formatTriageMarkdown(report, { list = 20 } = {}) {
  const cap = Number.isInteger(list) && list >= 0 ? list : 20;
  const w = report.window;
  const windowLabel = w.days > 0 ? `last ${w.days} day(s) (since \`${String(w.since).slice(0, 16)}\`)` : 'all time';
  const pvLabel = w.prompt_version != null ? `p${w.prompt_version}` : 'all';
  const lines = [
    '# Offline Triage Report',
    '',
    `- **Window:** ${windowLabel}`,
    `- **Prompt version filter:** ${pvLabel} _(applies to failed/unverified/feedback; chat & site-feedback carry no prompt version)_`,
    `- **Internal runs:** ${w.include_internal ? 'included' : 'excluded'}`,
    '',
    '## Overview',
    '',
    '| Bucket | Count | Notes |',
    '|---|---:|---|',
    `| Failed reviews | ${report.failed.total} | reasons: ${fmtMap(report.failed.by_reason)} |`,
    `| Unverified / dropped | ${report.unverified.total} | dropped findings: ${report.unverified.dropped_findings_total}; kinds: ${fmtMap(report.unverified.by_problem_kind)} |`,
    `| Reader feedback | ${report.feedback.all.n} | right=${report.feedback.all.right}, wrong=${report.feedback.all.wrong}, useless=${report.feedback.all.useless}${report.feedback.internal_excluded ? `, internal_excluded=${report.feedback.internal_excluded}` : ''} |`,
    `| Chat turns | ${report.chat.total} | issues=${report.chat.issues.length}, unverified=${report.chat.unverified_turns}, non_ok=${report.chat.non_ok_turns}, repair_rate=${report.chat.repair_rate == null ? '–' : `${Math.round(report.chat.repair_rate * 100)}%`} |`,
    `| Site feedback | ${report.site_feedback.total} | categories: ${fmtMap(report.site_feedback.by_category)}; with_contact=${report.site_feedback.with_contact} |`,
    '',
  ];

  // Failed reviews
  lines.push('## Failed Reviews', '');
  if (!report.failed.items.length) {
    lines.push('_No failed review artifacts in window._', '');
  } else {
    lines.push(`By reason: ${fmtMap(report.failed.by_reason)} · By version: ${fmtMap(report.failed.by_prompt_version)}`, '');
    if (cap > 0) {
      lines.push('| At | Match / Hero | Lang / Prompt | Reason | Steps | Detail |');
      lines.push('|---|---|---|---|---:|---|');
      for (const f of report.failed.items.slice(0, cap)) {
        lines.push(`| ${String(f.at ?? '–').slice(0, 16)} | \`${f.match_id ?? '?'}\` ${escCell(f.hero ?? '?')}${f.degraded ? ' [od]' : ''} | ${escCell(f.lang ?? '?')} / p${f.prompt_version ?? '?'} | \`${escCell(f.reason)}\` | ${f.steps ?? '–'} | ${escCell(f.detail ?? '–')} |`);
      }
      lines.push('');
    }
  }

  // Unverified reviews
  lines.push('## Unverified Reviews & Dropped Findings', '');
  if (!report.unverified.items.length) {
    lines.push('_No unverified artifacts in window._', '');
  } else {
    lines.push(`By status: ${fmtMap(report.unverified.by_status)} · By where:kind: ${fmtMap(report.unverified.by_where_kind)}`, '');
    if (cap > 0) {
      lines.push('| At | Match / Hero | Lang / Prompt | Status | Problems | Dropped | Kinds |');
      lines.push('|---|---|---|---|---:|---:|---|');
      for (const u of report.unverified.items.slice(0, cap)) {
        lines.push(`| ${String(u.at ?? '–').slice(0, 16)} | \`${u.match_id ?? '?'}\` ${escCell(u.hero ?? '?')}${u.degraded ? ' [od]' : ''} | ${escCell(u.lang ?? '?')} / p${u.prompt_version ?? '?'} | \`${escCell(u.status)}\` | ${u.problem_count} | ${u.dropped_findings_count} | ${u.problem_kinds.map((k) => `\`${escCell(k)}\``).join(', ') || '–'} |`);
      }
      lines.push('');
    }
  }

  // Negative feedback clusters
  lines.push('## Negative Feedback Clusters (`prompt_version`, `rating:reason`, `ref_domain`)', '');
  if (!report.feedback.negative_clusters.length) {
    lines.push('_No negative finding feedback in window._', '');
  } else {
    lines.push('| Count | Prompt | Rating:Reason | Ref Domain | Matches | Sample Titles |');
    lines.push('|---:|---|---|---|---|---|');
    for (const c of report.feedback.negative_clusters.slice(0, cap || 20)) {
      const p = c.prompt_version == null ? '?' : `p${c.prompt_version}`;
      const matches = c.match_ids.slice(0, 5).join(', ') + (c.match_ids.length > 5 ? ` (+${c.match_ids.length - 5})` : '');
      const titles = c.titles.slice(0, 2).map(escCell).join('; ') || '–';
      lines.push(`| ${c.count} | ${p} | \`${escCell(c.tag)}\` | \`${escCell(c.ref_domain)}\` | ${matches || '–'} | ${titles} |`);
    }
    lines.push('');
  }

  // Chat issues
  lines.push('## Chat Logs & Issues', '');
  const chatToolErrorsText = report.chat.tool_errors == null
    ? 'unknown'
    : (Object.keys(report.chat.tool_errors).length ? fmtMap(report.chat.tool_errors) : 'none');
  lines.push(`Turns: **${report.chat.total}** · Unverified turns: **${report.chat.unverified_turns}** (${fmtMap(report.chat.unverified_by_kind)}) · Repairs: ${report.chat.repair_known_turns > 0 ? `${report.chat.repaired_turns}/${report.chat.repair_known_turns} (${Math.round((report.chat.repair_rate ?? 0) * 100)}%)` : 'unknown'} · Tool errors: ${chatToolErrorsText}`, '');
  if (!report.chat.issues.length) {
    lines.push('_No chat issues (`status !== ok` or `unverified_count > 0`) in window._', '');
  } else if (cap > 0) {
    lines.push(`### Latest Chat Issues (${Math.min(cap, report.chat.issues.length)} of ${report.chat.issues.length})`, '');
    for (const r of report.chat.issues.slice(0, cap)) {
      const surfacePrefix = r.surface === 'mcp_grok_ask' ? 'grok:' : r.surface === 'mcp_ask' ? 'mcp:' : '';
      const where = r.surface === 'patch_chat' ? 'patch' : `${surfacePrefix}${r.match_id ?? '?'} ${r.hero ?? '?'}`;
      const unv = r.unverified_count > 0 ? ` unverified=${r.unverified_count}${r.unverified_kinds.length ? `(${r.unverified_kinds.join(',')})` : ''}` : '';
      lines.push(`- \`${String(r.at ?? '').slice(0, 16)}\` ${escCell(where)} (${r.lang} #${r.turn} \`${escCell(r.status)}\`${unv}) — ${escCell(r.question)}`);
    }
    lines.push('');
  }

  // Site feedback (zero PII)
  lines.push('## Site Feedback', '');
  if (!report.site_feedback.items.length) {
    lines.push('_No site feedback in window._', '');
  } else {
    lines.push(`Total: **${report.site_feedback.total}** · Categories: ${fmtMap(report.site_feedback.by_category)} · With contact: ${report.site_feedback.with_contact} _(contact details omitted)_`, '');
    if (cap > 0) {
      for (const s of report.site_feedback.items.slice(0, cap)) {
        const contactBadge = s.has_contact ? ' [has_contact]' : '';
        lines.push(`- \`${String(s.at ?? '').slice(0, 16)}\` \`${escCell(s.category)}\` (${s.lang})${contactBadge} — ${escCell(s.message_preview ?? '')}`);
      }
      lines.push('');
    }
  }

  return `${lines.join('\n').trimEnd()}\n`;
}
