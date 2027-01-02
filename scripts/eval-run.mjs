#!/usr/bin/env node
/**
 * Review the rubric games again, so a change to the prompt or to a tool can be scored before and after.
 * This is the part of the eval that costs money (lib/agent/evalRun.js): it reads the account's balance first,
 * says what it expects to spend, and stops when the budget is spent or the account nears its floor.
 *
 *   node scripts/eval-run.mjs --traces <dir of <match>.trace.json.gz> --out <dir>
 *                             [--matches <dir of <match>.json>] [--rubrics evals/reviews]
 *                             [--games 9100904020.beastmaster,9091400302.tidehunter]
 *                             [--runs 3] [--lang zh] [--provider deepseek|glm] [--budget 5] [--floor 10] [--dry-run]
 *
 * Games: every rubric in --rubrics, or the ones --games names. --matches: an OpenDota-shaped match record per
 * game, as production gives the review (scoreboard, gold curve); a game without one is reviewed from the replay
 * alone, and the plan printed first says which. --runs: reviews per game, written one after another.
 * --budget / --floor: in the account's currency. --dry-run prints the plan and the balance and writes nothing.
 * --out must hold no review yet: a run's files are scored together, so two runs do not share a directory.
 *
 * Then score them, and compare two runs:
 *   node scripts/eval-review.mjs <out of the run on main> --json before.json
 *   node scripts/eval-review.mjs <out of the run on the branch> --baseline before.json
 *
 * Models (--provider):
 * - deepseek (default): DeepSeek through EVAL_DEEPSEEK_API_KEY, else DEEPSEEK_API_KEY (the account
 *   production bills, and the run says so).
 * - glm: GLM-5.3 Flash (GLM_API_KEY, lib/agent/evalProviders.js), for comparing another OpenAI-compatible model;
 *   files carry its name and its budget is kept by the per-review estimate.
 * Exit status: 0 every planned review written · 1 some were not (stopped, or the model gave no verifiable
 * review) · 2 usage · 3 not started (no key, no balance, over budget, under the floor, nothing to run, or --out
 * already holds reviews).
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';
import OpenAI from 'openai';
import { evalProvider } from '../lib/agent/evalProviders.js';
import { claimSupportOf } from '../lib/agent/evalReview.js';
import { openAiCompatible } from '../lib/agent/loop.js';
import { DEEP_REVIEW_PROMPT_VERSION, runDeepReview } from '../lib/agent/deepReview.js';
import { failedFileName, parseRunArgs, planRuns, resolveEvalExperimentFlags, reviewCostEstimate, reviewsAlreadyIn, runAll, serializeEvalReview, serializeFailedRun } from '../lib/agent/evalRun.js';
import { estimatedBalance, hasBalanceEndpoint, readBalance } from '../lib/agent/modelBalance.js';
import { webSearchFromEnv } from '../lib/agent/webSearch.js';
import { linkHeroNames } from '../packages/review-engine/src/trace/build.js';
import { loadRubrics } from './eval-review.mjs';
import { promptHash } from './review-pin.mjs';

const USAGE = 'Usage: node scripts/eval-run.mjs --traces <dir> --out <dir> [--matches <dir>] [--rubrics <dir>] [--games <match>.<hero>,…] [--runs N] [--first-run N] [--concurrency N] [--lang en|zh] [--provider deepseek|glm] [--budget N] [--floor N] [--compact-repair] [--structured-slots] [--dry-run]';
const readJson = async (file) => { const b = await readFile(file); return JSON.parse((b[0] === 0x1f && b[1] === 0x8b ? gunzipSync(b) : b).toString('utf8')); };
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
/** The code a run was made with: the commit, and whether the checkout had changes on top of it. Null when that cannot be told (no git). */
function codeState() {
  const git = (...args) => execFileSync('git', args, { cwd: new URL('..', import.meta.url), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  try { return { commit: git('rev-parse', 'HEAD'), dirty: git('status', '--porcelain', '--untracked-files=no') !== '' }; } catch { return null; }
}
const said = (b) => (b.known ? `${b.currency} ${b.total.toFixed(2)}` : `not known (${b.reason})`);

export function makeEvalProvenance({ traceOf, rubrics, cfg, searching, experiments }) {
  // Where each review comes from: enough to tell later which code, trace, rubric and settings a stored result belongs to.
  const code = codeState();
  const promptSha256 = promptHash();
  const traceHash = new Map();
  return async (job) => {
    if (!traceHash.has(job.match_id)) traceHash.set(job.match_id, sha256(await readFile(traceOf(job.match_id))));
    const rubric = rubrics.get(`${job.match_id}.${job.hero}`) ?? null;
    return {
      at: new Date().toISOString(),
      prompt_version: DEEP_REVIEW_PROMPT_VERSION,
      prompt_sha256: promptSha256,
      commit: code?.commit ?? null,
      dirty: code?.dirty ?? null,
      provider: cfg.provider,
      model: cfg.model,
      thinking: cfg.thinking,
      compact_repair: experiments.compactRepair,
      structured_slots: experiments.structuredSlots,
      web_search: searching,
      match_record: job.match_record,
      trace_sha256: traceHash.get(job.match_id),
      rubric_sha256: rubric ? sha256(JSON.stringify(rubric)) : null,
    };
  };
}

async function main(argv) {
  const o = parseRunArgs(argv);
  if (!o) { console.error(USAGE); return 2; }
  const env = { ...process.env, ...(process.env.EVAL_DEEPSEEK_API_KEY ? { DEEPSEEK_API_KEY: process.env.EVAL_DEEPSEEK_API_KEY } : {}) };
  // An earlier run's files in the same directory would be scored with this one's as a single experiment.
  const stale = reviewsAlreadyIn(await readdir(o.out).catch(() => []));
  if (stale.length) { console.error(`Not started: ${o.out} already holds ${stale.length} review(s) (${stale[0]}${stale.length > 1 ? ', …' : ''}). Give a directory of its own to each run.`); return 3; }
  const cfg = evalProvider(o.provider, env);
  if (!cfg.ok) {
    console.error(o.provider === 'deepseek' ? 'No key: set EVAL_DEEPSEEK_API_KEY (an account of its own) or DEEPSEEK_API_KEY.' : `No key: set ${cfg.needs ?? 'the key of this provider'}.`);
    return 3;
  }
  // Models other than DeepSeek carry their model name in the filename so runs across models stay distinct (#644).
  const otherModel = o.provider === 'deepseek' ? null : cfg.model;
  const cost = reviewCostEstimate(cfg.provider, cfg.model);
  const rubrics = await loadRubrics(o.rubrics);
  const games = o.games ?? [...rubrics.values()].map((r) => ({ match_id: r.match_id, hero: r.hero }));
  const traceOf = (id) => join(o.traces, `${id}.trace.json.gz`);
  const matchOf = (id) => (o.matches ? join(o.matches, `${id}.json`) : null);
  const plan = planRuns({ games, runs: o.runs, firstRun: o.firstRun, lang: o.lang, version: DEEP_REVIEW_PROMPT_VERSION, model: otherModel, cost, hasTrace: (id) => existsSync(traceOf(id)), hasMatch: (id) => Boolean(matchOf(id) && existsSync(matchOf(id))) });

  // Only explicitly isolated non-production accounts without a balance endpoint (GLM_API_KEY)
  // use the synthetic estimatedBalance meter; production-billed accounts require a real balance read (modelBalance.js).
  const isolatedAccount = o.provider === 'glm';
  const meter = !hasBalanceEndpoint(cfg.provider) && isolatedAccount ? estimatedBalance({ budget: o.budget, floor: o.floor }) : null;
  const balance = meter ? meter.read : () => readBalance({ provider: cfg.provider, apiKey: cfg.apiKey });
  const before = await balance();
  const keyNote = meter
    ? `Key: ${o.provider.toUpperCase()}_API_KEY — not the site's account; no balance to read, so the budget is kept by an estimate of ${cost} a review.`
    : process.env.EVAL_DEEPSEEK_API_KEY
      ? 'Key: EVAL_DEEPSEEK_API_KEY.'
      : 'Key: DEEPSEEK_API_KEY — the account production bills.';
  console.log(`Prompt version p${DEEP_REVIEW_PROMPT_VERSION}, model ${cfg.model}, thinking ${cfg.thinking}. ${keyNote}`);
  console.log(`To write: ${plan.jobs.length} review(s) — ${o.runs} of each of ${new Set(plan.jobs.map((j) => `${j.match_id}.${j.hero}`)).size} game(s), in ${o.lang}, into ${o.out}`);
  for (const g of new Map(plan.jobs.map((j) => [`${j.match_id}.${j.hero}`, j])).values()) console.log(`  ${g.match_id} ${g.hero}: ${g.match_record ? 'with its match record' : 'from the replay alone (no match record given)'}`);
  for (const m of plan.missing) console.log(`  ${m.match_id} ${m.hero}: NO TRACE in ${o.traces} — not reviewed`);
  console.log(`Expected spend: ${plan.estimate.toFixed(2)} (${cost} a review). Budget ${o.budget}. Balance ${said(before)}; floor ${o.floor}.`);
  if (o.dryRun) { console.log('Dry run: nothing written.'); return 0; }

  const client = new OpenAI({ baseURL: cfg.baseURL, apiKey: cfg.apiKey });
  const complete = openAiCompatible({ client, model: cfg.model, extraBody: cfg.extraBody });
  const searching = o.provider === 'deepseek' && env.AGENT_WEB_SEARCH !== '0' && Boolean(env.DEEPSEEK_API_KEY);
  const experiments = resolveEvalExperimentFlags(o, env);
  const provenanceOf = makeEvalProvenance({ traceOf, rubrics, cfg, searching, experiments });
  const generate = async (job) => {
    const trace = linkHeroNames(await readJson(traceOf(job.match_id)));
    const match = job.match_record ? await readJson(matchOf(job.match_id)) : null;
    const started = Date.now();
    // The eval scores the review in the language it was written in: the other languages (#393) are not written —
    // they double a run's time and spend and change no score.
    // The search bills the same account as the model: the run's balance check covers both.
    // The search is DeepSeek's and bills the DeepSeek account: a run on another provider's account does not use it.
    let r;
    try {
      r = await runDeepReview({ complete, trace, match, hero: job.hero, lang: job.lang, translate: false, measureClaims: claimSupportOf, compactRepair: experiments.compactRepair, structuredSlots: experiments.structuredSlots, webSearch: o.provider === 'deepseek' ? webSearchFromEnv(env) : null });
    } finally { meter?.charge(cost); }
    return { ...r, seconds: Math.round((Date.now() - started) / 1000) };
  };
  // The shape the site stores (review, verification, model, tool_calls), with what the run cost beside it.
  // The directory is made with the first review written: a run that does not start leaves nothing behind.
  const write = async (job, r) => { await mkdir(o.out, { recursive: true }); await writeFile(join(o.out, job.file), `${JSON.stringify(serializeEvalReview({ job, result: r, model: cfg.model, provenance: await provenanceOf(job) }), null, 1)}\n`); };
  // A run that gave no verifiable review is kept too (<name>.failed.json): it is a result of the change being measured.
  const writeFailed = async (job, r) => { await mkdir(o.out, { recursive: true }); await writeFile(join(o.out, failedFileName(job.file)), `${JSON.stringify(serializeFailedRun({ job, result: r, model: cfg.model, provenance: await provenanceOf(job) }), null, 1)}\n`); };
  const out = await runAll({ jobs: plan.jobs, floor: o.floor, budget: o.budget, balance, generate, write, writeFailed, log: (line) => console.log(line), concurrency: o.concurrency, cost });

  if (!out.started) { console.error(`Not started: ${out.reason}.`); return 3; }
  console.log(`\nWritten ${out.written.length}, no verifiable review ${out.failed.length}, not run ${out.not_run.length}${out.reason === 'done' ? '' : ` (stopped: ${out.reason})`}.`);
  for (const f of out.failed) console.log(`  no review: ${f.file} (${f.status}) — kept as ${failedFileName(f.file)}`);
  for (const f of out.not_run) console.log(`  not run: ${f}`);
  console.log(`Balance ${said(out.before)} → ${out.after ? said(out.after) : 'not read'}${out.spent != null ? `: ${out.spent.toFixed(2)} less (${meter ? 'counted by the estimate, not read from the account' : 'production spends from the same account, so this is at most what the run cost'})` : ''}.`);
  console.log(`Score them: node scripts/eval-review.mjs ${o.out}`);
  return out.failed.length || out.not_run.length || plan.missing.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
