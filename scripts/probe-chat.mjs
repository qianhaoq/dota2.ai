#!/usr/bin/env node
/**
 * Ask the coach chat questions the replay settles, and grade each answer against the tools (lib/agent/probes.js).
 *
 *   node scripts/probe-chat.mjs <dir with *.trace.json.gz> [--lang en|zh] [--provider deepseek]
 *                               [--games N] [--kinds a,b] [--concurrency N] [--out <file.json>] [--dry]
 *                               [--regrade <earlier --out file>] [--only <probe id,…>]
 *                               [--min-balance <amount>] [--budget <amount>] [--no-balance-check] [--min-pass-rate <0..1>]
 *
 * The player of each game is the hero in the seat given by the match id's last digit, so a run is repeatable and
 * covers both sides. No review goes in: the chat must look things up. --dry prints the probes and their expected
 * answers without calling a model. --regrade grades the answers of an earlier run again with the probes built now
 * (after a grading fix), without calling a model; a probe whose question changed is left out. Keys are read from
 * the environment only (see scripts/deep-review.mjs).
 *
 * The model account is the site's: a key on this machine can bill the account production runs on. Before the
 * first question, and again every 20 questions sent, the run reads the account's balance (lib/agent/modelBalance.js) and
 * does not start, or stops, when it is under --min-balance (default 10, in the account's currency) or cannot be
 * read. Probes it did not reach are written as not_asked and are not scored. --no-balance-check turns this off:
 * only for an account nothing else depends on.
 * Exit status: 0 done · 1 below --min-pass-rate threshold · 2 usage · 3 no API key or no traces · 4 not started, or stopped early, for the balance.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';
import OpenAI from 'openai';
import { DEEP_REVIEW_PROVIDERS, deepReviewProvider } from '../lib/agent/providers.js';
import { openAiCompatible } from '../lib/agent/loop.js';
import { runChat } from '../lib/agent/chat.js';
import { reviewToolkit } from '../lib/agent/deepReview.js';
import { ALL_PROBE_KINDS, PROBE_KINDS, buildProbes, gradeProbe, scoreProbes } from '../lib/agent/probes.js';
import { runProbes } from '../lib/agent/probeRun.js';
import { readBalance, balanceVerdict, DEFAULT_BALANCE_FLOOR } from '../lib/agent/modelBalance.js';
import { linkHeroNames } from '../packages/review-engine/src/trace/build.js';

const USAGE = 'Usage: node scripts/probe-chat.mjs <dir> [--lang en|zh] [--provider deepseek] [--games N] [--players <match>.<hero>,…] [--repeat N] [--kinds a,b] [--concurrency N] [--out <file.json>] [--dry] [--regrade <file.json>] [--only <id,…>] [--min-balance <amount>] [--budget <amount>] [--no-balance-check] [--min-pass-rate <0..1>]';
/** Conservative per-probe spend estimate in provider currency for `--budget` pre-flight & runtime guards. */
export const PROBE_COST_ESTIMATE = 0.015;

export function parseArgs(argv) {
  const o = { lang: 'en', provider: 'deepseek', games: Infinity, kinds: PROBE_KINDS, concurrency: 3, out: null, dry: false, regrade: null, only: null, players: null, repeat: 1, 'min-balance': DEFAULT_BALANCE_FLOOR, minBalance: DEFAULT_BALANCE_FLOOR, budget: /** @type {number | null} */ (null), balanceCheck: true, 'min-pass-rate': null, minPassRate: /** @type {number | null} */ (null) }; const rest = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--dry') o.dry = true;
    else if (a === '--no-balance-check') o.balanceCheck = false;
    else if (['--lang', '--provider', '--games', '--kinds', '--concurrency', '--out', '--regrade', '--only', '--min-balance', '--budget', '--min-pass-rate', '--players', '--repeat'].includes(a)) { const v = argv[i += 1]; if (!v || v.trim() === '' || v.startsWith('--')) return null; o[a.slice(2)] = v; } else if (a.startsWith('--')) return null;
    else rest.push(a);
  }
  o.games = Number(o.games); o.concurrency = Number(o.concurrency); o.minBalance = Number(o['min-balance']);
  o.budget = o.budget == null ? null : Number(o.budget);
  o.minPassRate = o['min-pass-rate'] == null ? null : Number(o['min-pass-rate']);
  if (typeof o.kinds === 'string') o.kinds = o.kinds.split(',');
  // --players 9091400302.tidehunter,…: the player of those games (others keep the seat of the id's last digit).
  if (typeof o.players === 'string') o.players = new Map(o.players.split(',').map((x) => x.split('.')).filter((x) => x.length === 2).map(([m, h]) => [m, h]));
  // --repeat N: each probe asked N times (a cheap sample: one question, not a whole review).
  o.repeat = Number(o.repeat);
  if (typeof o.only === 'string') o.only = new Set(o.only.split(','));
  if (rest.length !== 1 || !['en', 'zh'].includes(o.lang) || !DEEP_REVIEW_PROVIDERS.includes(o.provider) || !(o.games > 0) || !(o.concurrency >= 1) || !(o.minBalance >= 0) || (o.budget != null && (!Number.isFinite(o.budget) || o.budget <= 0)) || (o.minPassRate != null && (!Number.isFinite(o.minPassRate) || o.minPassRate < 0 || o.minPassRate > 1)) || o.kinds.some((k) => !ALL_PROBE_KINDS.includes(k)) || !(Number.isInteger(o.repeat) && o.repeat >= 1)) return null;
  return { ...o, dir: rest[0] };
}

/**
 * Evaluate whether a probe run may proceed within an explicit `--budget` cap, using the larger of
 * measured provider balance drop and conservative per-probe estimated spend.
 * @param {{ budget: number | null, before?: any, current?: any, attempted?: number, planned?: number, remaining?: number | null, estimate?: number }} o
 */
export function probeBudgetVerdict({ budget, before = null, current = null, attempted = 0, planned = 0, remaining = null, estimate = PROBE_COST_ESTIMATE }) {
  if (budget == null) return { go: true, reason: 'no budget cap' };
  if (!Number.isFinite(budget) || budget <= 0) return { go: false, reason: `invalid probe budget (${budget})` };
  if (planned > 0 && attempted === 0) {
    const expected = Math.round(planned * estimate * 1000) / 1000;
    if (expected > budget + 1e-9) return { go: false, reason: `expected probe spend ${expected.toFixed(3)} exceeds --budget ${budget}` };
  }
  const realSpent = before?.known && current?.known && before.currency === current.currency
    ? Math.max(0, before.total - current.total)
    : 0;
  const estSpent = attempted * estimate;
  const spent = Math.max(realSpent, estSpent);
  // If every planned probe has already been asked, do not reserve another call or falsely mark the finished run stopped.
  if (remaining != null && remaining <= 0) return { go: true, reason: `finished (${spent.toFixed(3)} / ${budget})` };
  if (spent + estimate > budget + 1e-9) {
    return { go: false, reason: `probe spend ${spent.toFixed(3)} would exceed --budget ${budget}` };
  }
  return { go: true, reason: `spent ${spent.toFixed(3)} / ${budget}` };
}

export function probeExitCode({ stopped, summary, minPassRate }) {
  if (stopped) return 4;
  if (minPassRate != null) {
    // Compare exact unrounded passed/probes so display rounding (e.g. 1999/2000 -> 1.000) never masks a failure.
    const rate = summary?.probes > 0
      ? summary.passed / summary.probes
      : (typeof summary?.pass_rate === 'number' ? summary.pass_rate : null);
    if (rate == null || rate < minPassRate) return 1;
  }
  return 0;
}

async function main(argv) {
  const o = parseArgs(argv);
  if (!o) { console.error(USAGE); return 2; }
  const files = readdirSync(o.dir).filter((f) => f.endsWith('.trace.json.gz')).sort().slice(0, o.games);
  if (!files.length) { console.error('No traces in that directory.'); return 3; }
  let complete = null; let cfg = null;
  const earlier = o.regrade ? new Map(JSON.parse(readFileSync(o.regrade, 'utf8')).results.map((r) => [r.id, r])) : null;
  // A run made with --repeat N saved ids ending in #1…#N: a re-grade asks for as many, without --repeat given again.
  if (earlier) o.repeat = Math.max(o.repeat, ...[...earlier.keys()].map((id) => Number(/#(\d+)$/.exec(id)?.[1] ?? 1)));
  if (earlier) cfg = { provider: 'regrade', model: null, thinking: null };
  if (!o.dry && !earlier) {
    cfg = deepReviewProvider(o.provider, process.env);
    if (!cfg.ok) { console.error(`${cfg.needs ?? 'Provider'} is not set.`); return 3; }
    complete = openAiCompatible({ client: new OpenAI({ baseURL: cfg.baseURL, apiKey: cfg.apiKey }), model: cfg.model, extraBody: cfg.extraBody });
  }
  const jobs = [];
  for (const f of files) {
    // As the site reads a stored trace: hero names linked to the combat log's.
    const trace = linkHeroNames(JSON.parse(gunzipSync(readFileSync(join(o.dir, f))).toString('utf8')));
    const chosen = o.players?.get(String(trace.match_id));
    if (o.players && !chosen) continue;
    const hero = chosen ?? trace.heroes[Number(String(trace.match_id).slice(-1))]?.key ?? trace.heroes[0].key;
    const kit = reviewToolkit({ trace, hero, lang: o.lang });
    for (const probe of buildProbes(trace, hero, { lang: o.lang, kinds: o.kinds }) ?? []) {
      if (!o.kinds.includes(probe.kind)) continue;
      for (let k = 1; k <= o.repeat; k += 1) {
        const p = o.repeat > 1 ? { ...probe, id: `${probe.id}#${k}` } : probe;
        // --only names the ids as --dry and the results print them (…#2), or a base id for all its repetitions.
        if (o.only && !o.only.has(p.id) && !o.only.has(probe.id)) continue;
        jobs.push({ trace, hero, probe: p, names: { heroNames: kit.context.hero_names, placeNames: kit.context.place_names, lang: kit.language } });
      }
    }
  }
  if (o.dry) { console.log(JSON.stringify(jobs.map((j) => j.probe), null, 2)); return 0; }
  const asked = earlier ? jobs.filter((j) => earlier.get(j.probe.id)?.question === j.probe.question) : jobs;
  // The balance of the account this run spends from: read before the first question and as the run goes.
  const live = !earlier;
  const balance = () => readBalance({ provider: cfg.provider, apiKey: cfg.apiKey });
  const before = live && (o.balanceCheck || o.budget != null) ? await balance() : null;
  if (live && o.balanceCheck) {
    const v = balanceVerdict(before, o.minBalance);
    console.error(`Balance: ${v.reason}.`);
    if (!v.go) { console.error('Not started: this account is the one the site runs on. Top it up, lower --min-balance, or pass --no-balance-check for an account nothing else depends on.'); return 4; }
  } else if (live) console.error('Balance check is off (--no-balance-check).');
  if (live && o.budget != null) {
    const pre = probeBudgetVerdict({ budget: o.budget, before, current: before, attempted: 0, planned: asked.length });
    console.error(`Probe budget: ${pre.reason}.`);
    if (!pre.go) { console.error(`Not started: ${pre.reason}.`); return 4; }
  }
  let attemptedCount = 0;
  const guard = live && (o.balanceCheck || o.budget != null)
    ? async () => {
        const cur = await balance();
        if (o.balanceCheck) {
          const bv = balanceVerdict(cur, o.minBalance);
          if (!bv.go) return bv;
        }
        if (o.budget != null) {
          return probeBudgetVerdict({ budget: o.budget, before, current: cur, attempted: attemptedCount, remaining: asked.length - attemptedCount });
        }
        return { go: true, reason: 'ok' };
      }
    : null;
  const started = Date.now();
  const { rows: results, stopped } = await runProbes({
    jobs: asked,
    concurrency: o.budget != null ? 1 : o.concurrency,
    every: o.budget != null ? 1 : undefined,
    guard,
    live,
    // A re-grade answers from the earlier run's file; a row it did not get an answer for stays without one.
    ask: earlier
      ? async ({ probe }) => { const was = earlier.get(probe.id); return { status: was.status, error: was.error, text: was.answer, tool_calls: (was.tool_calls ?? []).map((name) => ({ name })), unverified: { length: was.unverified ?? 0 }, usage: was.usage }; }
      : async ({ trace, hero, probe }) => {
          attemptedCount += 1;
          return runChat({ complete, trace, hero, lang: o.lang, question: probe.question });
        },
    grade: ({ probe, names }, answer) => gradeProbe(probe, answer, names),
    onRow: (row) => console.error(row.pass == null ? `SKIP ${row.id} ${row.status}${row.error ? ` (${row.error})` : ''}` : `${row.pass ? 'PASS' : 'FAIL'} ${row.id}${row.pass ? '' : ` missing=${row.missing.join('|')} wrong=${row.wrong.join('|')}`}`),
  });
  if (stopped) console.error(`Stopped early: ${stopped}. Probes not reached are written as not_asked and are not scored.`);
  const after = live ? await balance() : null;
  const spent = before?.known && after?.known && before.currency === after.currency ? Math.round((before.total - after.total) * 100) / 100 : null;
  const usage = results.reduce((a, r) => ({ input: a.input + (r.usage?.input ?? 0), output: a.output + (r.usage?.output ?? 0) }), { input: 0, output: 0 });
  const count = (status) => results.filter((r) => r.status === status).length;
  const scored = scoreProbes(results);
  const passRate = scored.probes > 0 ? Math.round((scored.passed / scored.probes) * 1000) / 1000 : null;
  const summary = {
    ...scored, pass_rate: passRate, errors: count('error'), not_asked: count('not_asked'), stopped,
    ...(o.minPassRate != null ? { min_pass_rate: o.minPassRate } : {}),
    asked_source_tool: results.filter((r) => r.asked_source_tool).length, with_unverified: results.filter((r) => r.unverified > 0).length,
    // Reported, not graded: how often each tracked point was said (e.g. Eul's named against the top killer).
    ...(results.some((r) => r.tracked) ? { tracked: Object.fromEntries([...new Set(results.flatMap((r) => Object.keys(r.tracked ?? {})))].map((k) => [k, `${results.filter((r) => r.tracked?.[k] === true).length}/${results.filter((r) => r.tracked && k in r.tracked).length}`])) } : {}),
    games: files.length, lang: o.lang, provider: cfg.provider, model: cfg.model, thinking: cfg.thinking, usage,
    ...(live ? { balance: { before: before?.known ? before.total : null, after: after?.known ? after.total : null, currency: (after?.known ? after : before)?.currency ?? null, spent, floor: o.balanceCheck ? o.minBalance : null } } : {}),
    seconds: Math.round((Date.now() - started) / 1000),
  };
  const body = JSON.stringify({ summary, results }, null, 2);
  if (o.out) writeFileSync(o.out, `${body}\n`);
  console.log(JSON.stringify(summary, null, 2));
  const code = probeExitCode({ stopped, summary, minPassRate: o.minPassRate });
  if (code === 1) console.error(`Failed pass-rate gate: pass_rate=${summary.pass_rate ?? 'n/a'} < --min-pass-rate=${o.minPassRate}`);
  return code;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) process.exitCode = await main(process.argv.slice(2));
