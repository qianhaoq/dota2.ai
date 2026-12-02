#!/usr/bin/env node
/**
 * Convert stored high-signal negative `dota2.ai/finding-feedback@1` JSON records into
 * `status: "draft"` `dota2.ai/review-rubric@1` skeletons for human review (PR-14).
 *
 *   node scripts/feedback-to-rubric.mjs <feedback-dir> [--out evals/reviews]
 *                                       [--min-count 1] [--reasons wrong:fact,wrong:judgment,wrong:not_mine,useless:minor]
 *                                       [--include-internal] [--overwrite-drafts] [--dry-run]
 *
 * Safety invariant: NEVER overwrites an existing rubric with `status === "approved"`,
 * even when `--overwrite-drafts` is passed.
 */
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DEFAULT_NEGATIVE_REASONS, buildDraftRubricsFromFeedback } from '../lib/agent/feedbackRubric.js';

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

async function readJsonSafe(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Load feedback files from `dir`, group into draft rubrics, and write safe skeletons to `out`.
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
  const entries = await readdir(dir, { withFileTypes: true });
  const records = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isFile() || entry.name.startsWith('.')) continue;
    const parsed = await readJsonSafe(join(dir, entry.name));
    if (parsed) records.push(parsed);
  }
  const built = buildDraftRubricsFromFeedback(records, { minCount, includeReasons: reasons, includeInternal, today });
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

  return {
    scanned: built.scanned,
    skipped: built.skipped,
    internal_excluded: built.internal_excluded,
    matched: built.matched,
    drafts: built.drafts.length,
    written,
    skipped_approved: skippedApproved,
    skipped_existing: skippedExisting,
    dry_run: dryRun,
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
