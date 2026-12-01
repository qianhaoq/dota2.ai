/**
 * Feedback-to-Rubric flywheel (PR-14):
 * Groups high-signal negative `dota2.ai/finding-feedback@1` records by `(match_id, hero)`
 * and emits `status: "draft"` `dota2.ai/review-rubric@1` skeleton objects for human verification.
 *
 * Pure & deterministic: no filesystem IO here; CLI wrapper lives in `scripts/feedback-to-rubric.mjs`.
 */
import { FEEDBACK_SCHEMA, RATINGS } from './feedback.js';
import { RUBRIC_SCHEMA } from './evalReview.js';

export const DEFAULT_NEGATIVE_REASONS = [
  'wrong:fact',
  'wrong:judgment',
  'wrong:not_mine',
  'useless:minor',
];

const slugId = (s, fallback) => {
  const ascii = String(s ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 36);
  return ascii || fallback;
};

/**
 * Group valid negative feedback records into draft rubric skeletons keyed by `<match_id>.<hero>`.
 * Excludes `internal: true` records by default unless `includeInternal` is true.
 * @param {any[]} records
 * @param {{ minCount?: number, includeReasons?: string[], includeInternal?: boolean, today?: string }} [opts]
 */
export function buildDraftRubricsFromFeedback(records, {
  minCount = 1,
  includeReasons = DEFAULT_NEGATIVE_REASONS,
  includeInternal = false,
  today = new Date().toISOString().slice(0, 10),
} = {}) {
  const allowed = new Set(includeReasons);
  const groups = new Map();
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
    const key = `${r.match_id}.${r.hero}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ ...r, _tag: tag });
  }

  const drafts = [];
  for (const [key, list] of [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (list.length < minCount) continue;
    const { match_id: matchId, hero } = list[0];
    const versions = [...new Set(list.map((x) => x.prompt_version).filter(Number.isInteger))].sort((a, b) => a - b);
    const reasonCounts = {};
    for (const item of list) reasonCounts[item._tag] = (reasonCounts[item._tag] ?? 0) + 1;

    // Group repeated complaints about the same finding title into draft must_not candidates.
    const byTitle = new Map();
    for (const item of list) {
      const title = item.finding.title.trim();
      const prev = byTitle.get(title) ?? { title, count: 0, tags: new Set(), refs: new Set(), comments: new Set() };
      prev.count += 1;
      prev.tags.add(item._tag);
      for (const ref of Array.isArray(item.finding.refs) ? item.finding.refs : []) {
        if (typeof ref === 'string' && ref.trim()) prev.refs.add(ref.trim());
      }
      if (typeof item.comment === 'string' && item.comment.trim()) {
        prev.comments.add(item.comment.trim());
      }
      byTitle.set(title, prev);
    }

    const mustNot = [...byTitle.values()]
      .sort((a, b) => b.count - a.count || a.title.localeCompare(b.title))
      .map((entry, idx) => ({
        id: `feedback_${idx + 1}_${slugId(entry.title, `finding_${idx + 1}`)}`,
        says: `DRAFT from ${entry.count} reader report(s) [${[...entry.tags].sort().join(', ')}]: verify against replay before approving — "${entry.title}"`,
        terms: { en: [], zh: [] },
        evidence_refs: [...entry.refs].slice(0, 8),
        feedback_count: entry.count,
        reasons: [...entry.tags].sort(),
        ...(entry.comments.size > 0 ? { reader_notes: [...entry.comments].slice(0, 8) } : {}),
      }));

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
        },
      },
    });
  }

  return { scanned, skipped, internal_excluded: internalExcluded, matched, drafts };
}
