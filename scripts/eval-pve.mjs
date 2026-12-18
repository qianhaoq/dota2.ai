#!/usr/bin/env node
/**
 * Midway of Madness (PvE) Coach Evaluation CLI.
 *
 * Modes:
 *   node scripts/eval-pve.mjs                     Tier-0 deterministic fact-exposure + verifier mutations ($0 cost)
 *   node scripts/eval-pve.mjs --json              Same, JSON output
 *   node scripts/eval-pve.mjs --live --budget 2   Live LLM rubric run (requires DEEPSEEK_API_KEY or EVAL_DEEPSEEK_API_KEY;
 *                                                 checks balance & caps spend strictly per AGENTS.md)
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMidwayService } from '../lib/agent/midway/service.js';
import { evaluateMidwayTier0, runMidwayVerifierMutations, scoreMidwayLiveReply } from '../lib/agent/midway/eval.js';
import { deepReviewProvider } from '../lib/agent/providers.js';
import { readBalance } from '../lib/agent/modelBalance.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const casesPath = resolve(root, 'evals/pve/cases.json');

function parseArgs(argv) {
  const opts = { live: false, json: false, budget: 2, floor: 10, limit: 0, filter: '' };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--live') opts.live = true;
    else if (a === '--json') opts.json = true;
    else if (a === '--budget') opts.budget = Number(argv[++i] ?? 2);
    else if (a === '--floor') opts.floor = Number(argv[++i] ?? 10);
    else if (a === '--limit') opts.limit = Number(argv[++i] ?? 0);
    else if (a === '--filter') opts.filter = String(argv[++i] ?? '');
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const payload = JSON.parse(readFileSync(casesPath, 'utf8'));
  let cases = payload.cases ?? [];
  if (opts.filter) {
    cases = cases.filter((c) => c.id.includes(opts.filter) || c.category === opts.filter || c.lang === opts.filter);
  }
  if (opts.limit > 0) cases = cases.slice(0, opts.limit);

  const tier0 = evaluateMidwayTier0(cases);
  const mutations = runMidwayVerifierMutations();

  if (!opts.live) {
    if (opts.json) {
      console.log(JSON.stringify({ tier0, mutations }, null, 2));
    } else {
      console.log(`Midway PvE Tier-0 Fact Exposure: ${tier0.passed}/${tier0.total}`);
      for (const r of tier0.results.filter((x) => !x.ok)) {
        console.log(`  FAIL ${r.id}: ${r.failures.join('; ')}`);
      }
      console.log(`Midway PvE Verifier Mutations:   ${mutations.passed}/${mutations.total}`);
      for (const r of mutations.results.filter((x) => !x.ok)) {
        console.log(`  FAIL ${r.id}: expect_catch=${r.expect_catch} caught=${r.caught} problems=${JSON.stringify(r.problems)}`);
      }
    }
    if (!tier0.ok || !mutations.ok) process.exitCode = 1;
    return;
  }

  if (!tier0.ok || !mutations.ok) {
    console.error('Tier-0 or mutation checks failed; aborting before spending any model tokens.');
    process.exitCode = 1;
    return;
  }

  const key = (process.env.EVAL_DEEPSEEK_API_KEY || process.env.DEEPSEEK_API_KEY || '').trim();
  if (!key) {
    console.error('Set EVAL_DEEPSEEK_API_KEY (preferred) or DEEPSEEK_API_KEY to run --live.');
    process.exitCode = 2;
    return;
  }
  const bal = await readBalance({ provider: 'deepseek', apiKey: key });
  const startBalance = bal?.known && bal?.available && typeof bal.total === 'number' && Number.isFinite(bal.total)
    ? bal.total
    : null;
  if (startBalance == null || startBalance < opts.floor) {
    console.error(`Balance unavailable or below floor (${startBalance} < ${opts.floor}${bal?.reason ? `: ${bal.reason}` : ''}); refusing to run.`);
    process.exitCode = 4;
    return;
  }
  const estPerCase = 0.01;
  console.log(`Starting live PvE eval (${cases.length} cases, est ~${(cases.length * estPerCase).toFixed(2)} ${bal.currency ?? ''}, balance=${startBalance}, budget=${opts.budget}, floor=${opts.floor})`);

  const provider = deepReviewProvider('deepseek', { ...process.env, DEEPSEEK_API_KEY: key });
  const scores = [];
  for (const c of cases) {
    const curBal = await readBalance({ provider: 'deepseek', apiKey: key });
    const curTotal = curBal?.known && curBal?.available && typeof curBal.total === 'number' && Number.isFinite(curBal.total)
      ? curBal.total
      : null;
    if (curTotal == null || curTotal < opts.floor || (startBalance - curTotal) >= opts.budget) {
      console.warn('Stopping early due to balance floor or budget ceiling.');
      break;
    }
    const svc = createMidwayService({
      getMatchDetail: async (id) => (c.mock_match && Number(c.mock_match.match_id) === Number(id) ? c.mock_match : null),
      readTrace: async (id) => (c.mock_trace && String(c.mock_trace.match_id) === String(id) ? c.mock_trace : null),
      live: false,
    });
    const parsed = svc.parse(c.body);
    const t0 = Date.now();
    const out = await svc.answer({ body: parsed, complete: provider.complete, signal: AbortSignal.timeout(90_000) });
    const scored = { ...scoreMidwayLiveReply(c, out), ms: Date.now() - t0 };
    scores.push(scored);
    if (!opts.json) {
      console.log(`  [${scored.ok ? 'PASS' : 'FAIL'}] ${scored.id} (${scored.ms}ms, tools=${scored.tool_calls}, repair=${scored.repair_rounds}, in=${scored.usage?.input ?? 0})`);
    }
  }
  const passed = scores.filter((s) => s.ok).length;
  const firstPass = scores.filter((s) => s.clean_first_pass).length;
  const summary = { total: scores.length, passed, first_pass_clean: firstPass, scores };
  if (opts.json) console.log(JSON.stringify(summary, null, 2));
  else console.log(`\nLive PvE Eval Summary: ${passed}/${scores.length} passed, ${firstPass}/${scores.length} clean first-pass`);
  if (passed < scores.length) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err?.message || err);
  process.exitCode = 1;
});
