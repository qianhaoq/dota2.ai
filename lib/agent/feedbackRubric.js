/**
 * Feedback-to-Rubric flywheel (PR-14 / Phase 5):
 * Groups high-signal negative `dota2.ai/finding-feedback@1` records by `(match_id, hero)`
 * and emits `status: "draft"` `dota2.ai/review-rubric@1` skeleton objects for human verification,
 * plus structured JSON and Markdown triage reports.
 *
 * Pure & deterministic: no filesystem IO here; CLI wrappers live in
 * `scripts/feedback-to-rubric.mjs` and `scripts/feedback-flywheel.mjs`.
 */
import { FEEDBACK_SCHEMA, RATINGS, REVIEW_FLAG_SCHEMA } from './feedback.js';
import { RUBRIC_SCHEMA, reviewOf } from './evalReview.js';

export const DEFAULT_NEGATIVE_REASONS = [
  'wrong:fact',
  'wrong:judgment',
  'wrong:not_mine',
  'useless:minor',
];

export const TRIAGE_REPORT_SCHEMA = 'dota2.ai/feedback-triage@1';

const slugId = (s, fallback) => {
  const ascii = String(s ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 36);
  return ascii || fallback;
};

function reviewPromptVersion(stored) {
  const rv = stored?.review?.prompt_version;
  if (Number.isInteger(rv) && rv > 0) return rv;
  const dv = stored?.raw?.prompt_version;
  if (Number.isInteger(dv) && dv > 0) return dv;
  return null;
}

function candidateStoredReviews(reviewsByKey, matchId, hero, lang, promptVersions = []) {
  if (!reviewsByKey) return [];
  const get = (k) => (reviewsByKey instanceof Map ? reviewsByKey.get(k) : reviewsByKey[k]) ?? null;
  const vers = [...promptVersions].filter((v) => Number.isInteger(v) && v > 0).sort((a, b) => b - a);
  const seen = new Set();
  const out = [];
  const push = (raw) => {
    if (!raw || typeof raw !== 'object' || seen.has(raw)) return;
    seen.add(raw);
    out.push({ raw, review: reviewOf(raw) });
  };
  for (const v of vers) {
    if (lang) push(get(`${matchId}.${hero}.${lang}.p${v}`));
    push(get(`${matchId}.${hero}.p${v}`));
  }
  if (lang) push(get(`${matchId}.${hero}.${lang}`));
  push(get(`${matchId}.${hero}`));
  return out;
}

function lookupStoredReview(reviewsByKey, matchId, hero, lang, promptVersions = []) {
  return candidateStoredReviews(reviewsByKey, matchId, hero, lang, promptVersions)[0] ?? null;
}

function matchFindingContext(review, title) {
  const findings = Array.isArray(review?.findings) ? review.findings : [];
  if (!findings.length) return null;
  const norm = String(title ?? '').trim();
  if (!norm) return null;
  // Match strictly by finding title — never fall back to `findings[index]`, which can copy an
  // unrelated finding from a newer or regenerated review into an older complaint's draft rubric.
  const f = findings.find((item) => typeof item?.title === 'string' && item.title.trim() === norm);
  if (!f || typeof f !== 'object') return null;
  const claim = typeof f.claim === 'string' && f.claim.trim() ? f.claim.trim().slice(0, 240) : null;
  const fix = typeof f.fix === 'string' && f.fix.trim() ? f.fix.trim().slice(0, 240) : null;
  const actions = Array.isArray(f.actions)
    ? f.actions
      .slice(0, 3)
      .filter((a) => a && typeof a === 'object' && !Array.isArray(a))
      .map((a) => {
        const when = typeof a.when === 'string' && a.when.trim() ? a.when.trim().slice(0, 200) : null;
        const doText = typeof a.do === 'string' && a.do.trim() ? a.do.trim().slice(0, 240) : null;
        const why = typeof a.why === 'string' && a.why.trim() ? a.why.trim().slice(0, 240) : null;
        const items = Array.isArray(a.items)
          ? a.items.filter((k) => typeof k === 'string' && k.trim()).map((k) => k.trim()).slice(0, 4)
          : [];
        if (!when && !doText && !why && !items.length) return null;
        return {
          ...(when ? { when } : {}),
          ...(doText ? { do: doText } : {}),
          ...(why ? { why } : {}),
          ...(items.length ? { items } : {}),
        };
      })
      .filter(Boolean)
    : [];
  const refs = [];
  for (const ev of Array.isArray(f.evidence) ? f.evidence : []) {
    for (const r of Array.isArray(ev?.refs) ? ev.refs : []) {
      if (typeof r === 'string' && r.trim() && !refs.includes(r.trim())) refs.push(r.trim());
    }
  }
  return { claim, fix, actions, refs };
}

/**
 * Group valid negative feedback records into draft rubric skeletons keyed by `<match_id>.<hero>`.
 * Excludes `internal: true` records by default unless `includeInternal` is true.
 * When `minFactVotes` is provided (e.g. `minCount: 2, minFactVotes: 1`), a cluster qualifies if
 * either its total negative votes `>= minCount` OR its `wrong:fact` votes `>= minFactVotes`.
 *
 * @param {any[]} records
 * @param {{
 *   minCount?: number,
 *   minFactVotes?: number | null,
 *   includeReasons?: string[],
 *   includeInternal?: boolean,
 *   reviewsByKey?: Map<string, any> | Record<string, any> | null,
 *   today?: string,
 * }} [opts]
 */
export function buildDraftRubricsFromFeedback(records, {
  minCount = 1,
  minFactVotes = null,
  includeReasons = DEFAULT_NEGATIVE_REASONS,
  includeInternal = false,
  reviewsByKey = null,
  today = new Date().toISOString().slice(0, 10),
} = {}) {
  const allowed = new Set(includeReasons);
  const groups = new Map();
  const reasonTotals = {};
  let scanned = 0;
  let skipped = 0;
  let internalExcluded = 0;
  let matched = 0;

  for (const r of Array.isArray(records) ? records : []) {
    scanned += 1;
    if (
      r?.schema !== FEEDBACK_SCHEMA
      || !RATINGS.includes(r.rating)
      || !Number.isInteger(r.match_id)
      || r.match_id <= 0
      || typeof r.hero !== 'string'
      || !/^[a-z][a-z0-9_]{1,39}$/.test(r.hero)
      || !r.finding
      || typeof r.finding.title !== 'string'
    ) {
      skipped += 1;
      continue;
    }
    if (r.internal === true && !includeInternal) {
      internalExcluded += 1;
      continue;
    }
    const tag = `${r.rating}:${r.reason ?? 'unspecified'}`;
    if (!allowed.has(tag)) continue;
    matched += 1;
    reasonTotals[tag] = (reasonTotals[tag] ?? 0) + 1;
    const key = `${r.match_id}.${r.hero}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ ...r, _tag: tag });
  }

  const drafts = [];
  let belowThreshold = 0;
  for (const [key, list] of [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const factVotes = list.filter((x) => x._tag === 'wrong:fact').length;
    const meetsVotes = list.length >= minCount;
    const meetsFact = Number.isInteger(minFactVotes) && minFactVotes >= 1 && factVotes >= minFactVotes;
    if (!meetsVotes && !meetsFact) {
      belowThreshold += 1;
      continue;
    }
    const { match_id: matchId, hero } = list[0];
    const primaryLang = typeof list[0].lang === 'string' ? list[0].lang : null;
    const versions = [...new Set(list.map((x) => x.prompt_version).filter(Number.isInteger))].sort((a, b) => a - b);
    const storedMatch = lookupStoredReview(reviewsByKey, matchId, hero, primaryLang, versions);
    const reasonCounts = {};
    for (const item of list) reasonCounts[item._tag] = (reasonCounts[item._tag] ?? 0) + 1;

    // Group repeated complaints about the same finding title into draft must_not candidates.
    const byTitle = new Map();
    for (const item of list) {
      const title = item.finding.title.trim();
      const prev = byTitle.get(title) ?? {
        title,
        count: 0,
        tags: new Set(),
        refs: new Set(),
        comments: new Set(),
        versions: new Set(),
        lang: typeof item.lang === 'string' ? item.lang : primaryLang,
      };
      prev.count += 1;
      prev.tags.add(item._tag);
      if (Number.isInteger(item.prompt_version)) prev.versions.add(item.prompt_version);
      for (const ref of Array.isArray(item.finding.refs) ? item.finding.refs : []) {
        if (typeof ref === 'string' && ref.trim()) prev.refs.add(ref.trim());
      }
      if (typeof item.comment === 'string' && item.comment.trim()) {
        prev.comments.add(item.comment.trim());
      }
      byTitle.set(title, prev);
    }

    let matchedAnyFinding = false;
    const mustNot = [...byTitle.values()]
      .sort((a, b) => b.count - a.count || a.title.localeCompare(b.title))
      .map((entry, idx) => {
        const candidates = candidateStoredReviews(reviewsByKey, matchId, hero, entry.lang, [...entry.versions]);
        let ctx = null;
        for (const cand of candidates) {
          ctx = cand?.review ? matchFindingContext(cand.review, entry.title) : null;
          if (ctx) break;
        }
        if (ctx) matchedAnyFinding = true;
        if (ctx?.refs?.length) {
          for (const r of ctx.refs) entry.refs.add(r);
        }
        return {
          id: `feedback_${idx + 1}_${slugId(entry.title, `finding_${idx + 1}`)}`,
          says: `DRAFT from ${entry.count} reader report(s) [${[...entry.tags].sort().join(', ')}]: verify against replay before approving — "${entry.title}"`,
          terms: { en: [], zh: [] },
          evidence_refs: [...entry.refs].slice(0, 8),
          feedback_count: entry.count,
          reasons: [...entry.tags].sort(),
          ...(entry.comments.size > 0 ? { reader_notes: [...entry.comments].slice(0, 8) } : {}),
          ...(ctx?.claim ? { review_claim: ctx.claim } : {}),
          ...(ctx?.fix ? { review_fix: ctx.fix } : {}),
          ...(ctx?.actions?.length ? { review_actions: ctx.actions } : {}),
        };
      });

    const storedVersion = reviewPromptVersion(storedMatch);
    const provenanceMatches = Boolean(storedMatch)
      && (storedVersion == null || versions.length === 0 || versions.includes(storedVersion) || matchedAnyFinding);
    const reviewVerdict = provenanceMatches && typeof storedMatch?.review?.verdict === 'string' && storedMatch.review.verdict.trim()
      ? storedMatch.review.verdict.trim().slice(0, 240)
      : null;
    const reviewSourceMode = provenanceMatches ? (storedMatch?.raw?.source_mode ?? storedMatch?.review?.source_mode ?? null) : null;

    drafts.push({
      key,
      file: `${key}.json`,
      rubric: {
        schema: RUBRIC_SCHEMA,
        match_id: matchId,
        hero,
        status: 'draft',
        written: today,
        source: `Auto-generated draft from ${list.length} negative finding-feedback record(s) (${Object.entries(reasonCounts).map(([k, v]) => `${k}=${v}`).join(', ')}; prompt versions: ${versions.map((v) => `p${v}`).join(', ') || 'unknown'}). Verify every point against replay tool outputs before promoting status to "approved".`,
        must_hit: [],
        must_not: mustNot,
        feedback_provenance: {
          total_negative: list.length,
          by_reason: reasonCounts,
          prompt_versions: versions,
          ...(reviewVerdict ? { review_verdict: reviewVerdict } : {}),
          ...(typeof reviewSourceMode === 'string' && reviewSourceMode ? { source_mode: reviewSourceMode } : {}),
        },
      },
    });
  }

  return {
    scanned,
    skipped,
    internal_excluded: internalExcluded,
    matched,
    below_threshold: belowThreshold,
    reason_totals: reasonTotals,
    drafts,
  };
}

/**
 * Build a structured JSON triage report summarizing feedback clusters and file actions.
 */
export function buildFeedbackTriageReport(built, outcome, {
  generatedAt = new Date().toISOString(),
  minVotes = 2,
  minFactVotes = 1,
  reviewFlags = [],
} = {}) {
  const writtenSet = new Set(outcome?.written ?? []);
  const approvedSet = new Set(outcome?.skipped_approved ?? []);
  const existingSet = new Set(outcome?.skipped_existing ?? []);
  const dryRun = Boolean(outcome?.dry_run);
  const flaggedReviews = (Array.isArray(reviewFlags) ? reviewFlags : [])
    .filter((f) => f?.schema === REVIEW_FLAG_SCHEMA && f.needs_recheck === true && Number.isInteger(f.wrong_fact_count) && f.wrong_fact_count > 0)
    .map((f) => ({
      match_id: f.match_id,
      hero: f.hero,
      lang: f.lang ?? null,
      prompt_version: f.prompt_version ?? null,
      wrong_fact_count: f.wrong_fact_count,
      finding_titles: Array.isArray(f.finding_titles) ? f.finding_titles : [],
      refs: Array.isArray(f.refs) ? f.refs : [],
      latest_flagged_at: f.latest_flagged_at ?? null,
    }))
    .sort((a, b) => b.wrong_fact_count - a.wrong_fact_count || String(b.latest_flagged_at ?? '').localeCompare(String(a.latest_flagged_at ?? '')) || a.match_id - b.match_id);

  const clusters = (built?.drafts ?? []).map((item) => {
    const prov = item.rubric?.feedback_provenance ?? {};
    const action = approvedSet.has(item.file)
      ? 'skipped_approved'
      : existingSet.has(item.file)
        ? 'skipped_existing'
        : writtenSet.has(item.file)
          ? (dryRun ? 'would_write' : 'written')
          : 'none';
    return {
      key: item.key,
      file: item.file,
      match_id: item.rubric.match_id,
      hero: item.rubric.hero,
      total_negative: prov.total_negative ?? 0,
      wrong_fact_count: prov.by_reason?.['wrong:fact'] ?? 0,
      by_reason: prov.by_reason ?? {},
      prompt_versions: prov.prompt_versions ?? [],
      action,
      top_findings: (item.rubric.must_not ?? []).slice(0, 3).map((m) => ({
        id: m.id,
        count: m.feedback_count,
        reasons: m.reasons,
        says: m.says,
        evidence_refs: m.evidence_refs,
      })),
      ...(prov.review_verdict ? { review_verdict: prov.review_verdict } : {}),
      ...(prov.source_mode ? { source_mode: prov.source_mode } : {}),
    };
  }).sort((a, b) => b.wrong_fact_count - a.wrong_fact_count || b.total_negative - a.total_negative || a.key.localeCompare(b.key));

  return {
    schema: TRIAGE_REPORT_SCHEMA,
    generated_at: generatedAt,
    dry_run: dryRun,
    thresholds: {
      min_votes: minVotes,
      min_fact_votes: minFactVotes,
    },
    totals: {
      scanned: built?.scanned ?? 0,
      skipped_invalid: built?.skipped ?? 0,
      internal_excluded: built?.internal_excluded ?? 0,
      negative_matched: built?.matched ?? 0,
      clusters_promoted: clusters.length,
      clusters_below_threshold: built?.below_threshold ?? 0,
      written: writtenSet.size,
      skipped_approved: approvedSet.size,
      skipped_existing: existingSet.size,
      flagged_reviews_needing_recheck: flaggedReviews.length,
    },
    by_reason: built?.reason_totals ?? {},
    clusters,
    ...(flaggedReviews.length ? { flagged_reviews: flaggedReviews } : {}),
  };
}

/**
 * Format a feedback triage report into a human-reviewable Markdown summary.
 */
export function formatFeedbackTriageMarkdown(report) {
  const t = report?.totals ?? {};
  const lines = [
    '# Feedback → Draft Rubric Triage Report',
    '',
    `- Generated: ${report?.generated_at ?? 'unknown'}${report?.dry_run ? ' (dry-run)' : ''}`,
    `- Thresholds: \`min_votes >= ${report?.thresholds?.min_votes ?? 2}\` or \`wrong:fact >= ${report?.thresholds?.min_fact_votes ?? 1}\``,
    `- Feedback scanned: **${t.scanned ?? 0}** (matched negative: **${t.negative_matched ?? 0}**, invalid/skipped: ${t.skipped_invalid ?? 0})`,
    `- Clusters promoted: **${t.clusters_promoted ?? 0}** (below threshold: ${t.clusters_below_threshold ?? 0})`,
    `- Draft files: ${report?.dry_run ? 'would write' : 'wrote'} **${t.written ?? 0}**, protected approved: **${t.skipped_approved ?? 0}**, kept existing drafts: ${t.skipped_existing ?? 0}`,
    '',
  ];

  const reasons = Object.entries(report?.by_reason ?? {}).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  if (reasons.length) {
    lines.push('## Negative Signal Breakdown', '', '| Reason | Count |', '|---|---:|');
    for (const [k, n] of reasons) lines.push(`| \`${k}\` | ${n} |`);
    lines.push('');
  }

  lines.push('## Promoted Clusters (sorted by `wrong:fact`, then total votes)', '');
  if (!report?.clusters?.length) {
    lines.push('_No `(match_id, hero)` clusters met the configured thresholds._', '');
  } else {
    lines.push('| Match & Hero | Votes | `wrong:fact` | Reasons | Action | Top Complaint / Refs |');
    lines.push('|---|---:|---:|---|---|---|');
    for (const c of report.clusters) {
      const reasonStr = Object.entries(c.by_reason ?? {}).map(([k, v]) => `${k}:${v}`).join(', ');
      const top = c.top_findings?.[0];
      const refs = top?.evidence_refs?.length ? ` (${top.evidence_refs.slice(0, 3).join(', ')})` : '';
      const desc = top ? `${String(top.says).replace(/\|/g, '\\|').slice(0, 90)}${refs}` : '—';
      lines.push(`| \`${c.key}\` | ${c.total_negative} | ${c.wrong_fact_count} | ${reasonStr} | \`${c.action}\` | ${desc} |`);
    }
    lines.push('');
  }

  if (Array.isArray(report?.flagged_reviews) && report.flagged_reviews.length > 0) {
    lines.push('## Live Flagged Stored Reviews Needing Recheck', '');
    lines.push('| Match & Hero | Lang / Prompt | `wrong:fact` | Flagged Findings | Latest |');
    lines.push('|---|---|---:|---|---|');
    for (const f of report.flagged_reviews) {
      const titles = (f.finding_titles ?? []).map((s) => String(s).replace(/\|/g, '\\|')).slice(0, 2).join('; ') || '—';
      lines.push(`| \`${f.match_id}.${f.hero}\` | ${f.lang ?? '?'} / p${f.prompt_version ?? '?'} | ${f.wrong_fact_count} | ${titles} | ${String(f.latest_flagged_at ?? '—').slice(0, 16)} |`);
    }
    lines.push('');
  }
  return `${lines.join('\n')}\n`;
}
