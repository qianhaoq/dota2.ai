#!/usr/bin/env node
/**
 * Automated Feedback → Draft Rubric Flywheel (Phase 5).
 *
 * Reads a local directory of downloaded `agent/feedback/*.json` (and extensionless feedback keys)
 * plus optional stored reviews (`*.review.json`), clusters recurring negative signals
 * (`wrong:fact`, `wrong:judgment`, `wrong:not_mine`, `useless:minor`) by `(matchId, hero)`
 * above `--min-votes` (default 2, or `--min-fact-votes` default 1 for `wrong:fact`), writes
 * `status: "draft"` rubric skeletons into `--out <dir>` WITHOUT EVER overwriting any existing
 * `status: "approved"` rubric, and emits a Markdown/JSON triage report.
 *
 *   node scripts/feedback-flywheel.mjs <feedback-dir> [--reviews <reviews-dir>] [--out evals/reviews]
 *                                      [--min-votes 2] [--min-fact-votes 1]
 *                                      [--reasons wrong:fact,wrong:judgment,wrong:not_mine,useless:minor]
 *                                      [--overwrite-drafts] [--dry-run]
 *                                      [--report-md <triage.md>] [--report-json <triage.json>] [--json]
 */
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_NEGATIVE_REASONS,
  buildDraftRubricsFromFeedback,
  buildFeedbackTriageReport,
  formatFeedbackTriageMarkdown,
} from '../lib/agent/feedbackRubric.js';
import { FEEDBACK_SCHEMA, REVIEW_FLAG_SCHEMA } from '../lib/agent/feedback.js';
import { reviewOf } from '../lib/agent/evalReview.js';

const USAGE = 'Usage: node scripts/feedback-flywheel.mjs <feedback-dir> [--reviews <dir>] [--out <dir>] [--min-votes <n>] [--min-fact-votes <n>] [--reasons <csv>] [--include-internal] [--overwrite-drafts] [--dry-run] [--report-md <file>] [--report-json <file>] [--json]';

export function parseFlywheelArgs(argv) {
  const o = {
    dir: null,
    reviewsDir: null,
    out: 'evals/reviews',
    minVotes: 2,
    minFactVotes: 1,
    reasons: DEFAULT_NEGATIVE_REASONS,
    includeInternal: false,
    overwriteDrafts: false,
    dryRun: false,
    reportMd: null,
    reportJson: null,
    jsonStdout: false,
  };
  const rest = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--overwrite-drafts') o.overwriteDrafts = true;
    else if (a === '--include-internal') o.includeInternal = true;
    else if (a === '--dry-run') o.dryRun = true;
    else if (a === '--json') o.jsonStdout = true;
    else if (a === '--reviews') {
      const v = argv[i += 1];
      if (!v || v.startsWith('--')) return null;
      o.reviewsDir = v;
    } else if (a === '--out') {
      const v = argv[i += 1];
      if (!v || v.startsWith('--')) return null;
      o.out = v;
    } else if (a === '--min-votes' || a === '--min-count') {
      const n = Number(argv[i += 1]);
      if (!Number.isInteger(n) || n < 1) return null;
      o.minVotes = n;
    } else if (a === '--min-fact-votes') {
      const n = Number(argv[i += 1]);
      if (!Number.isInteger(n) || n < 1) return null;
      o.minFactVotes = n;
    } else if (a === '--reasons') {
      const v = argv[i += 1];
      if (!v || v.startsWith('--')) return null;
      o.reasons = v.split(',').map((s) => s.trim()).filter(Boolean);
      if (!o.reasons.length) return null;
    } else if (a === '--report-md') {
      const v = argv[i += 1];
      if (!v || v.startsWith('--')) return null;
      o.reportMd = v;
    } else if (a === '--report-json') {
      const v = argv[i += 1];
      if (!v || v.startsWith('--')) return null;
      o.reportJson = v;
    } else if (a.startsWith('--')) return null;
    else rest.push(a);
  }
  if (rest.length !== 1) return null;
  return { ...o, dir: rest[0] };
}

async function readJsonSafe(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

function indexReviewRecord(reviewsByKey, doc) {
  const rev = reviewOf(doc);
  if (!rev || typeof rev !== 'object' || rev.schema !== 'dota2.ai/deep-review@1') return;
  const matchId = rev.match_id;
  const hero = typeof rev.hero === 'string' ? rev.hero.trim().toLowerCase() : '';
  if (!Number.isInteger(matchId) || matchId <= 0 || !hero) return;
  const lang = typeof rev.lang === 'string' && rev.lang.trim() ? rev.lang.trim().toLowerCase() : null;
  const ver = Number.isInteger(rev.prompt_version) ? rev.prompt_version : (Number.isInteger(doc?.prompt_version) ? doc.prompt_version : 0);

  const upsert = (k) => {
    const prev = reviewsByKey.get(k);
    const prevVer = prev ? (Number.isInteger(reviewOf(prev)?.prompt_version) ? reviewOf(prev).prompt_version : 0) : -1;
    if (ver >= prevVer) reviewsByKey.set(k, doc);
  };
  upsert(`${matchId}.${hero}`);
  if (lang) upsert(`${matchId}.${hero}.${lang}`);
  if (ver > 0) {
    upsert(`${matchId}.${hero}.p${ver}`);
    if (lang) upsert(`${matchId}.${hero}.${lang}.p${ver}`);
  }
}

async function scanDirectoryJson(dirPath) {
  const entries = await readdir(dirPath, { withFileTypes: true });
  const docs = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isFile() || entry.name.startsWith('.')) continue;
    const parsed = await readJsonSafe(join(dirPath, entry.name));
    if (parsed) docs.push({ name: entry.name, doc: parsed });
  }
  return docs;
}

/**
 * Run the Feedback → Draft Rubric flywheel over local downloaded feedback and optional stored reviews.
 * Safety invariant: NEVER overwrites an existing rubric whose `status === "approved"`, even with `overwriteDrafts: true`.
 * @param {{
 *   dir: string,
 *   reviewsDir?: string | null,
 *   out?: string,
 *   minVotes?: number,
 *   minFactVotes?: number,
 *   reasons?: string[],
 *   overwriteDrafts?: boolean,
 *   dryRun?: boolean,
 *   reportMd?: string | null,
 *   reportJson?: string | null,
 *   today?: string,
 *   generatedAt?: string,
 * }} o
 */
export async function runFeedbackFlywheel({
  dir,
  reviewsDir = null,
  out = 'evals/reviews',
  minVotes = 2,
  minFactVotes = 1,
  reasons = DEFAULT_NEGATIVE_REASONS,
  includeInternal = false,
  overwriteDrafts = false,
  dryRun = false,
  reportMd = null,
  reportJson = null,
  today = undefined,
  generatedAt = undefined,
}) {
  const feedbackRecords = [];
  const reviewFlags = [];
  const reviewsByKey = new Map();

  const rootDocs = await scanDirectoryJson(dir);
  for (const { doc } of rootDocs) {
    if (doc?.schema === FEEDBACK_SCHEMA) feedbackRecords.push(doc);
    else if (doc?.schema === REVIEW_FLAG_SCHEMA) reviewFlags.push(doc);
    else if (reviewOf(doc)?.schema === 'dota2.ai/deep-review@1') indexReviewRecord(reviewsByKey, doc);
    else feedbackRecords.push(doc);
  }

  // Also support passing a downloaded `agent/` root containing a `feedback/` subdirectory.
  const nestedFb = join(dir, 'feedback');
  if (existsSync(nestedFb)) {
    try {
      const subDocs = await scanDirectoryJson(nestedFb);
      for (const { doc } of subDocs) {
        if (doc?.schema === REVIEW_FLAG_SCHEMA) reviewFlags.push(doc);
        else feedbackRecords.push(doc);
      }
    } catch { /* ignore non-directory */ }
  }

  if (reviewsDir) {
    const revDocs = await scanDirectoryJson(reviewsDir);
    for (const { doc } of revDocs) {
      if (doc?.schema === REVIEW_FLAG_SCHEMA) reviewFlags.push(doc);
      else indexReviewRecord(reviewsByKey, doc);
    }
  }

  const built = buildDraftRubricsFromFeedback(feedbackRecords, {
    minCount: minVotes,
    minFactVotes,
    includeReasons: reasons,
    includeInternal,
    reviewsByKey,
    today,
  });

  const written = [];
  const skippedApproved = [];
  const skippedExisting = [];

  if (!dryRun && built.drafts.length > 0) {
    await mkdir(out, { recursive: true });
  }

  for (const item of built.drafts) {
    const target = join(out, item.file);
    if (existsSync(target)) {
      const existing = await readJsonSafe(target);
      if (existing?.status === 'approved') {
        skippedApproved.push(item.file);
        continue;
      }
      if (!existing || !overwriteDrafts) {
        skippedExisting.push(item.file);
        continue;
      }
    }
    if (!dryRun) {
      await writeFile(target, `${JSON.stringify(item.rubric, null, 2)}\n`, 'utf8');
    }
    written.push(item.file);
  }

  const outcome = {
    scanned: built.scanned,
    skipped: built.skipped,
    internal_excluded: built.internal_excluded,
    matched: built.matched,
    below_threshold: built.below_threshold,
    drafts: built.drafts.length,
    reviews_indexed: reviewsByKey.size,
    flagged_reviews: reviewFlags.filter((f) => f.needs_recheck === true && f.wrong_fact_count > 0).length,
    written,
    skipped_approved: skippedApproved,
    skipped_existing: skippedExisting,
    dry_run: dryRun,
  };

  const report = buildFeedbackTriageReport(built, outcome, {
    ...(generatedAt ? { generatedAt } : {}),
    minVotes,
    minFactVotes,
    reviewFlags,
  });
  const markdown = formatFeedbackTriageMarkdown(report);

  if (reportMd) {
    await mkdir(dirname(resolve(reportMd)), { recursive: true });
    await writeFile(reportMd, markdown, 'utf8');
  }
  if (reportJson) {
    await mkdir(dirname(resolve(reportJson)), { recursive: true });
    await writeFile(reportJson, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  }

  return { ...outcome, report, markdown };
}

async function main(argv) {
  const o = parseFlywheelArgs(argv);
  if (!o) {
    console.error(USAGE);
    return 2;
  }
  let res;
  try {
    res = await runFeedbackFlywheel(o);
  } catch (err) {
    console.error(`Feedback flywheel failed: ${err?.message ?? err}`);
    return 3;
  }
  if (o.jsonStdout) {
    process.stdout.write(`${JSON.stringify(res.report, null, 2)}\n`);
  } else {
    process.stdout.write(res.markdown);
  }
  return 0;
}

const isMain = Boolean(process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url));
if (isMain) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
