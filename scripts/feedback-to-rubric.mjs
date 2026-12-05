#!/usr/bin/env node
/**
 * Backward-compatible wrapper around `scripts/feedback-flywheel.mjs` (consolidated in Phase C / PR-C4).
 *
 * Prefer running `node scripts/feedback-flywheel.mjs` directly for full review-enrichment,
 * live-flagged review triage, and Markdown/JSON reporting.
 *
 *   node scripts/feedback-to-rubric.mjs <feedback-dir> [--out evals/reviews]
 *                                       [--min-count 1] [--reasons wrong:fact,wrong:judgment,wrong:not_mine,useless:minor]
 *                                       [--include-internal] [--overwrite-drafts] [--dry-run]
 *
 * Safety invariant: NEVER overwrites an existing rubric with `status === "approved"`,
 * even when `--overwrite-drafts` is passed.
 */
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DEFAULT_NEGATIVE_REASONS } from '../lib/agent/feedbackRubric.js';
import { runFeedbackFlywheel } from './feedback-flywheel.mjs';

const USAGE = 'Usage: node scripts/feedback-to-rubric.mjs <feedback-dir> [--out <dir>] [--min-count <n>] [--reasons <csv>] [--include-internal] [--overwrite-drafts] [--dry-run]';

export function parseFeedbackRubricArgs(argv) {
  const o = {
    dir: null,
    out: 'evals/reviews',
    minCount: 1,
    reasons: DEFAULT_NEGATIVE_REASONS,
    includeInternal: false,
    overwriteDrafts: false,
    dryRun: false,
  };
  const rest = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--overwrite-drafts') o.overwriteDrafts = true;
    else if (a === '--include-internal') o.includeInternal = true;
    else if (a === '--dry-run') o.dryRun = true;
    else if (a === '--out') {
      const v = argv[i += 1];
      if (!v || v.startsWith('--')) return null;
      o.out = v;
    } else if (a === '--min-count') {
      const n = Number(argv[i += 1]);
      if (!Number.isInteger(n) || n < 1) return null;
      o.minCount = n;
    } else if (a === '--reasons') {
      const v = argv[i += 1];
      if (!v || v.startsWith('--')) return null;
      o.reasons = v.split(',').map((s) => s.trim()).filter(Boolean);
      if (!o.reasons.length) return null;
    } else if (a.startsWith('--')) return null;
    else rest.push(a);
  }
  if (rest.length !== 1) return null;
  return { ...o, dir: rest[0] };
}

/**
 * Load feedback files from `dir`, group into draft rubrics, and write safe skeletons to `out`.
 * Delegates all scanning, grouping, and approved-rubric protection to `runFeedbackFlywheel`.
 * @param {{ dir: string, out?: string, minCount?: number, reasons?: string[], includeInternal?: boolean, overwriteDrafts?: boolean, dryRun?: boolean, today?: string }} o
 */
export async function runFeedbackToRubric({
  dir,
  out = 'evals/reviews',
  minCount = 1,
  reasons = DEFAULT_NEGATIVE_REASONS,
  includeInternal = false,
  overwriteDrafts = false,
  dryRun = false,
  today = undefined,
}) {
  const res = await runFeedbackFlywheel({
    dir,
    out,
    minVotes: minCount,
    minFactVotes: null,
    reasons,
    includeInternal,
    overwriteDrafts,
    dryRun,
    today,
  });
  return {
    scanned: res.scanned,
    skipped: res.skipped,
    internal_excluded: res.internal_excluded,
    matched: res.matched,
    drafts: res.drafts,
    written: res.written,
    skipped_approved: res.skipped_approved,
    skipped_existing: res.skipped_existing,
    dry_run: res.dry_run,
  };
}

async function main(argv) {
  const o = parseFeedbackRubricArgs(argv);
  if (!o) {
    console.error(USAGE);
    return 2;
  }
  let res;
  try {
    res = await runFeedbackToRubric(o);
  } catch {
    console.error(`Cannot read feedback directory: ${o.dir}`);
    return 3;
  }
  console.log(
    `Scanned ${res.scanned} feedback file(s) (matched=${res.matched}, internal_excluded=${res.internal_excluded}, skipped_invalid=${res.skipped}) -> ${res.drafts} draft rubric(s): `
    + `${res.dry_run ? 'would write' : 'wrote'} ${res.written.length}, skipped_approved=${res.skipped_approved.length}, skipped_existing=${res.skipped_existing.length}.`,
  );
  for (const f of res.written) console.log(`  ${res.dry_run ? '[dry-run] ' : ''}${join(o.out, f)}`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
