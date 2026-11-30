#!/usr/bin/env node
/**
 * A shared baseline per prompt version (#537 follow-up): main's reviews of the rubric games are written once per
 * DEEP_REVIEW_PROMPT_VERSION and kept in the bucket, so a branch's eval runs only its own side — half the spend —
 * and every session compares against the same sample.
 *
 *   node scripts/eval-baseline.mjs pull --out <dir> [--version N]   # the kept reviews of p<N> (default: this checkout's)
 *   node scripts/eval-baseline.mjs push --from <dir> [--version N]  # keep a run of main's (only its p<N> files)
 *
 * Kept under gs://aegis-assistant-488913-replay-facts-t348u/agent/eval-baselines/p<N>/ (the bucket the golden
 * replays are in, docs/AGENT_PIPELINE.md). A run of main: node scripts/eval-run.mjs … --out <dir> on main, then push.
 * More runs of the same version are added with eval-run --first-run (r4…), never over files already kept.
 * Exit status: 0 done · 1 nothing kept for that version (pull) / nothing of that version in the directory (push) · 2 usage.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync } from 'node:fs';
import { DEEP_REVIEW_PROMPT_VERSION } from '../lib/agent/deepReview.js';

const ROOT = 'gs://aegis-assistant-488913-replay-facts-t348u/agent/eval-baselines';
const arg = (name, dflt = null) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : dflt; };
const gcloud = (...a) => execFileSync('gcloud', ['storage', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

function main() {
  const cmd = process.argv[2];
  const version = Number(arg('version', DEEP_REVIEW_PROMPT_VERSION));
  const at = `${ROOT}/p${version}/`;
  if (cmd === 'pull') {
    const out = arg('out');
    if (!out || !Number.isInteger(version)) return 2;
    let listed = '';
    try { listed = gcloud('ls', at); } catch { listed = ''; }
    if (!listed.trim()) { console.error(`Nothing kept for p${version} (${at}). Run eval-run on main and push it.`); return 1; }
    mkdirSync(out, { recursive: true });
    gcloud('cp', `${at}*.review.json`, out);
    console.log(`p${version}: ${readdirSync(out).filter((f) => f.endsWith('.review.json')).length} review(s) in ${out}`);
    return 0;
  }
  if (cmd === 'push') {
    const from = arg('from');
    if (!from || !Number.isInteger(version)) return 2;
    const mine = readdirSync(from).filter((f) => f.endsWith('.review.json') && f.includes(`.p${version}.`));
    if (!mine.length) { console.error(`No p${version} review in ${from}.`); return 1; }
    // --no-clobber: a kept review is never replaced (more runs come numbered on, eval-run --first-run).
    gcloud('cp', '--no-clobber', ...mine.map((f) => `${from}/${f}`), at);
    console.log(`p${version}: kept ${mine.length} review(s) at ${at}`);
    return 0;
  }
  console.error('usage: node scripts/eval-baseline.mjs pull --out <dir> [--version N] | push --from <dir> [--version N]');
  return 2;
}

process.exitCode = main();
