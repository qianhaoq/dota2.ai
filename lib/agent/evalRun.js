/**
 * Writing reviews again to score them: the part of the eval that costs money, and the guards on it.
 *
 * scripts/eval-review.mjs scores reviews without a model. To know whether a change to the prompt or to a tool
 * made reviews better, the same games have to be reviewed again, before and after — and each review is a few
 * hundred thousand tokens on the account production bills. On 2026-11-25 a probe run drained that account and a
 * visitor's review failed twice. So a run:
 *
 * - states what it will write and what that is expected to cost before the first call;
 * - reads the account's balance first and does not start when it cannot read it (unknown is not "enough"),
 *   when the expected spend is over the budget given, or when it would leave less than the floor;
 * - reads the balance again after every review and stops when it is under the floor or the budget is spent —
 *   production spends from the same account while the run goes on;
 * - writes one review at a time: never two model conversations at once;
 * - writes only into a directory that holds no review yet: two runs in one directory would be scored as one.
 *
 * The balance is read by lib/agent/modelBalance.js, the reader the probe run uses: one place knows the endpoint.
 * This file adds what a run of reviews needs on top of its floor: a budget, and the stop between reviews.
 *
 * Pure but for what is injected: the caller gives `balance`, `generate` and `write`.
 */
import { EVAL_PROVIDERS } from './evalProviders.js';
import { DEFAULT_BALANCE_FLOOR, balanceVerdict } from './modelBalance.js';
import { firstAsked, geminiAsked } from './providers.js';
import { compactToolCallLog } from './review/run.js';
import { shouldUseCompactRepair } from './review/compactRepair.js';
import { shouldUseStructuredSlots } from './review/slotRender.js';

/** What one deep review cost on 2026-11-25 with deepseek-flash, thinking on: 0.16 (five reviews, 0.82). Kept above it. */
export const REVIEW_COST_ESTIMATE = 0.25;
/** Providers `scripts/eval-run.mjs` accepts: the scripts' own list plus OpenAI & Gemini (isolated via EVAL_*_API_KEY). */
export const EVAL_RUN_PROVIDERS = Object.freeze([...EVAL_PROVIDERS, 'openai', 'gemini']);
/**
 * Measured per-review estimates in USD for OpenAI models (2026-12-02, 3 rubric games each: Sol ~$0.24, Terra ~$0.15,
 * Luna ~$0.017). OpenAI has no balance endpoint a key can read, so `eval-run` requires an explicitly isolated
 * `EVAL_OPENAI_API_KEY` (never the production `OPENAI_API_KEY`) and holds runs to `--budget` by these.
 */
export const OPENAI_COST_ESTIMATES = Object.freeze({
  'gpt-6.2-sol': 0.25,
  'gpt-6.1-terra': 0.15,
  'gpt-6-luna': 0.02,
});
/**
 * Measured per-review estimate in USD for Gemini models (`gemini-4-neon`, measured live 2026-12-07 on match
 * 9100904020 Beastmaster zh: 7 steps / 53 tool calls, 1.07M input with ~94% repair-stage implicit cache +
 * 30.9k output incl. thinking → ~$1.2–$1.5/review at $3/$0.15/$15 per 1M). Like OpenAI, Gemini has no balance
 * endpoint a key can read, so batch evals require an isolated `EVAL_GEMINI_API_KEY`.
 */
export const GEMINI_COST_ESTIMATES = Object.freeze({
  'gemini-4-neon': 1.5,
});
/**
 * Resolve OpenAI settings for batch evaluation runs (`scripts/eval-run.mjs --provider openai`).
 * OpenAI has no balance endpoint a key can read (`hasBalanceEndpoint('openai') === false`), so batch runs never
 * draw on the production `OPENAI_API_KEY` (`modelBalance.js`: estimatedBalance is only for accounts the site does
 * not bill). Requires an isolated `EVAL_OPENAI_API_KEY` distinct from `OPENAI_API_KEY`, plus `OPENAI_MODEL`.
 * @param {Record<string, string | undefined>} [env]
 */
export function evalOpenAiProvider(env = {}) {
  const evalKey = typeof env.EVAL_OPENAI_API_KEY === 'string' ? env.EVAL_OPENAI_API_KEY.trim() : '';
  if (!evalKey) return { ok: false, error: 'missing_key', needs: 'EVAL_OPENAI_API_KEY' };
  const prodKey = typeof env.OPENAI_API_KEY === 'string' ? env.OPENAI_API_KEY.trim() : '';
  if (prodKey && evalKey === prodKey) return { ok: false, error: 'same_as_prod_key', needs: 'EVAL_OPENAI_API_KEY' };
  return firstAsked({ ...env, OPENAI_API_KEY: evalKey });
}
/**
 * Resolve Gemini settings for batch evaluation runs (`scripts/eval-run.mjs --provider gemini`).
 * Gemini has no balance endpoint a key can read (`hasBalanceEndpoint('gemini') === false`), so batch runs never
 * draw on the production `GEMINI_API_KEY`. Requires an isolated `EVAL_GEMINI_API_KEY` distinct from `GEMINI_API_KEY`
 * (model defaults to `gemini-4-neon` unless `GEMINI_MODEL` overrides it).
 * @param {Record<string, string | undefined>} [env]
 */
export function evalGeminiProvider(env = {}) {
  const evalKey = typeof env.EVAL_GEMINI_API_KEY === 'string' ? env.EVAL_GEMINI_API_KEY.trim() : '';
  if (!evalKey) return { ok: false, error: 'missing_key', needs: 'EVAL_GEMINI_API_KEY' };
  const prodKey = typeof env.GEMINI_API_KEY === 'string' ? env.GEMINI_API_KEY.trim() : '';
  if (prodKey && evalKey === prodKey) return { ok: false, error: 'same_as_prod_key', needs: 'EVAL_GEMINI_API_KEY' };
  return geminiAsked({ ...env, GEMINI_API_KEY: evalKey });
}
/**
 * Per-review cost estimate in the provider's currency (CNY for DeepSeek, USD for OpenAI & Gemini, estimated units for GLM).
 * @param {string} provider
 * @param {string | null} [model]
 * @returns {number}
 */
export function reviewCostEstimate(provider, model = null) {
  if (provider === 'openai') {
    const m = typeof model === 'string' ? model.trim().toLowerCase() : '';
    for (const [prefix, cost] of Object.entries(OPENAI_COST_ESTIMATES)) {
      if (m === prefix || m.startsWith(`${prefix}-`)) return cost;
    }
    return REVIEW_COST_ESTIMATE;
  }
  if (provider === 'gemini') {
    const m = typeof model === 'string' ? model.trim().toLowerCase() : '';
    for (const [prefix, cost] of Object.entries(GEMINI_COST_ESTIMATES)) {
      if (m === prefix || m.startsWith(`${prefix}-`)) return cost;
    }
    return REVIEW_COST_ESTIMATE;
  }
  return REVIEW_COST_ESTIMATE;
}
/** A run does not start, or go on, when the account would hold less than this (in the account's currency): the probe run's floor. */
export const DEFAULT_FLOOR = DEFAULT_BALANCE_FLOOR;
/** The most a run may be expected to spend unless told otherwise. */
export const DEFAULT_BUDGET = 5;

const GAME = /^([1-9]\d{0,12})\.([a-z][a-z_]{0,39})$/;
const money = (v) => (typeof v === 'string' && /^\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : Number.isFinite(v) && v >= 0 ? v : null);

/**
 * @returns {{ traces: string, out: string, matches: string | null, rubrics: string, games: { match_id: number, hero: string }[] | null, runs: number, firstRun: number, concurrency: number, lang: 'en' | 'zh' | 'ru' | 'es', budget: number, floor: number, dryRun: boolean, compactRepair: boolean, structuredSlots: boolean, provider: string } | null}
 *   null for anything it cannot read: a run that spends money is not started on a guess.
 */
export function parseRunArgs(argv) {
  const o = { traces: null, out: null, matches: null, rubrics: 'evals/reviews', games: null, runs: 1, firstRun: 1, concurrency: 4, lang: 'zh', budget: DEFAULT_BUDGET, floor: DEFAULT_FLOOR, dryRun: false, compactRepair: false, structuredSlots: false, provider: 'deepseek' };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--dry-run') { o.dryRun = true; continue; }
    if (a === '--compact-repair') { o.compactRepair = true; continue; }
    if (a === '--structured-slots') { o.structuredSlots = true; continue; }
    if (!['--traces', '--out', '--matches', '--rubrics', '--games', '--runs', '--first-run', '--concurrency', '--lang', '--budget', '--floor', '--provider'].includes(a)) return null;
    const v = argv[i += 1];
    if (v == null || v.startsWith('--')) return null;
    if (a === '--games') {
      const list = v.split(',').map((g) => GAME.exec(g.trim()));
      if (!list.length || list.some((m) => !m)) return null;
      o.games = list.map((m) => ({ match_id: Number(m[1]), hero: m[2] }));
    } else if (a === '--runs') { if (!/^[1-9]\d?$/.test(v)) return null; o.runs = Number(v); }
    // More runs of the same games into another directory, numbered on (r4… after a run of three): scored together.
    else if (a === '--first-run') { if (!/^[1-9]\d?$/.test(v)) return null; o.firstRun = Number(v); }
    else if (a === '--concurrency') { if (!/^[1-9]$/.test(v)) return null; o.concurrency = Number(v); }
    else if (a === '--lang') { if (v !== 'en' && v !== 'zh' && v !== 'ru' && v !== 'es') return null; o.lang = v; }
    // Which model writes the reviews: deepseek (fallback/default), openai (first-asked in production), or glm (comparison).
    else if (a === '--provider') { if (!EVAL_RUN_PROVIDERS.includes(v)) return null; o.provider = v; }
    else if (a === '--budget' || a === '--floor') { const n = money(v); if (n == null) return null; o[a.slice(2)] = n; }
    else o[a.slice(2)] = v;
  }
  if (!o.traces || !o.out) return null;
  // The scorer reads run numbers r1–r99 (eval-review's NAME): a run past that would be paid for and never scored.
  if (o.firstRun + o.runs - 1 > 99) return null;
  return o;
}

/**
 * Resolve effective experiment flags for `scripts/eval-run.mjs`:
 * explicit CLI toggles (`--compact-repair`, `--structured-slots`) take precedence;
 * when omitted on the CLI, falls back to `AGENT_COMPACT_REPAIR` / `AGENT_STRUCTURED_SLOTS` in `env`.
 *
 * @param {{ compactRepair?: boolean, structuredSlots?: boolean } | null | undefined} parsed
 * @param {Record<string, string | undefined>} [env]
 * @returns {{ compactRepair: boolean, structuredSlots: boolean }}
 */
export function resolveEvalExperimentFlags(parsed, env = process.env) {
  return {
    compactRepair: parsed?.compactRepair === true || shouldUseCompactRepair(undefined, env),
    structuredSlots: parsed?.structuredSlots === true || shouldUseStructuredSlots({ structuredSlots: undefined, env }),
  };
}

/**
 * Reviews already in the directory a run would write to. A run numbers its files from r1 and writes only the
 * reviews it made: with an earlier run's files left there, the scorer would read both as one experiment (the r2
 * and r3 of a three-review run beside the r1 of a later one). So a run writes only into a directory that holds none.
 * @param {string[]} names  the directory's file names (none when it does not exist yet)
 */
export const reviewsAlreadyIn = (names) => (Array.isArray(names) ? names : []).filter((n) => typeof n === 'string' && n.endsWith('.review.json')).sort();

/**
 * The file a run's review is written to: the stored review's name, with which run it was — and which model wrote
 * it when that is not the site's (`model`: the name sent upstream, as the site's own stored reviews carry it).
 * @param {{ match_id: number, hero: string, lang: string, version: number, run: number, model?: string | null }} o
 */
export const runFileName = ({ match_id, hero, lang, version, run, model = null }) => `${match_id}.${hero}.${lang}.p${version}${model ? `.m-${String(model).toLowerCase().replace(/[^a-z0-9._-]/g, '-')}` : ''}.r${run}.review.json`;

/**
 * Shape written to disk by `scripts/eval-run.mjs` for one generated review.
 * Preserves numeric `tool_calls` and `tools` names for backwards compatibility while persisting
 * `#538` `tool_stats` and `usage_source` so offline evaluation can track truncation and token efficiency.
 * Also kept, so a run can be read again without paying for it: the first draft as submitted with what the check
 * said of it (`first_draft`), the repaired draft (`repair_draft`), and where the review came from (`provenance`:
 * the code, the trace, the rubric and the model settings it was written with).
 * @param {{ job: { match_record?: boolean }, result: any, model: string | null, provenance?: object | null }} o
 */
export function serializeEvalReview({ job, result: r, model, provenance = null }) {
  const hasCallList = Array.isArray(r?.tool_calls);
  const toolCallLog = compactToolCallLog(r?.tool_call_log);
  const nonNegInt = (v) => Number.isInteger(v) && v >= 0;
  return {
    review: r.review,
    verification: r.verification,
    model,
    tool_calls: hasCallList ? r.tool_calls.length : r.tool_calls ?? null,
    tools: hasCallList ? r.tool_calls.map((t) => t.name) : null,
    ...(r?.tool_stats ? { tool_stats: r.tool_stats } : {}),
    ...(toolCallLog ? { tool_call_log: toolCallLog } : {}),
    usage: r.usage ?? null,
    ...('usage_source' in (r ?? {}) ? { usage_source: r.usage_source } : {}),
    steps: r.steps ?? null,
    ...(nonNegInt(r?.repair_rounds) ? { repair_rounds: r.repair_rounds } : {}),
    ...(nonNegInt(r?.truncation_retries) ? { truncation_retries: r.truncation_retries } : {}),
    ...(nonNegInt(r?.duplicate_tool_calls) ? { duplicate_tool_calls: r.duplicate_tool_calls } : {}),
    seconds: r.seconds,
    match_record: job.match_record,
    ...(r?.first_draft ? { first_draft: r.first_draft } : {}),
    ...(r?.repair_draft ? { repair_draft: r.repair_draft } : {}),
    ...(provenance ? { provenance } : {}),
  };
}

/** The file a run that gave no verifiable review is written to: beside the reviews, never read as one. */
export const failedFileName = (reviewFile) => String(reviewFile).replace(/\.review\.json$/, '.failed.json');

/**
 * What is kept of a run that gave no verifiable review: its status and everything it did get to — the drafts, the
 * check's problems, the calls, the spend. A run that threw has only its status.
 * @param {{ job: { match_record?: boolean }, result: any, model: string | null, provenance?: object | null }} o
 */
export function serializeFailedRun({ job, result: r, model, provenance = null }) {
  const toolCallLog = compactToolCallLog(r?.tool_call_log);
  return {
    status: String(r?.status ?? 'no_result'),
    model,
    ...(r?.detail ? { detail: r.detail } : {}),
    ...(r?.verification ? { verification: r.verification } : {}),
    ...(r?.first_draft ? { first_draft: r.first_draft } : {}),
    ...(r?.repair_draft ? { repair_draft: r.repair_draft } : {}),
    ...(toolCallLog ? { tool_call_log: toolCallLog } : {}),
    ...(r?.tool_stats ? { tool_stats: r.tool_stats } : {}),
    usage: r?.usage ?? null,
    steps: r?.steps ?? null,
    seconds: r?.seconds ?? null,
    match_record: job.match_record,
    ...(provenance ? { provenance } : {}),
  };
}

/**
 * What a run will write: `runs` reviews of each game, one after another, game by game.
 * @param {{ games: { match_id: number, hero: string }[], runs: number, firstRun?: number, lang: string, version: number, hasTrace: (matchId: number) => boolean, hasMatch?: (matchId: number) => boolean, model?: string | null, cost?: number }} o
 *   `model`: the model writing the reviews when it is not the site's (named in each file); null for the site's.
 * @returns {{ jobs: { match_id: number, hero: string, lang: string, run: number, file: string, match_record: boolean }[], missing: { match_id: number, hero: string }[], estimate: number }}
 *   `missing`: games with no trace to review — said, not skipped silently.
 */
export function planRuns({ games, runs, lang, version, hasTrace, hasMatch = () => false, firstRun = 1, model = null, cost = REVIEW_COST_ESTIMATE }) {
  const jobs = []; const missing = [];
  const seen = new Set();
  for (const g of games) {
    const key = `${g.match_id}.${g.hero}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (!hasTrace(g.match_id)) { missing.push({ match_id: g.match_id, hero: g.hero }); continue; }
    for (let run = firstRun; run < firstRun + runs; run += 1) jobs.push({ match_id: g.match_id, hero: g.hero, lang, run, file: runFileName({ ...g, lang, version, run, model }), match_record: Boolean(hasMatch(g.match_id)) });
  }
  return { jobs, missing, estimate: Math.round(jobs.length * cost * 100) / 100 };
}

/**
 * May the run start (or go on)? `spent`: what the run has cost so far, by the balance (0 before it starts).
 * `balance`: what modelBalance.js's readBalance gave ({ known, available, total, currency } or { known: false, reason }).
 * @param {{ balance: { known: true, available: boolean, total: number, currency: string } | { known: false, reason: string }, estimate: number, floor: number, budget: number, spent?: number }} o
 * @returns {{ go: boolean, reason: string }}
 */
export function spendVerdict({ balance, estimate, floor, budget, spent = 0 }) {
  // Not known, closed for calls, or already under the floor: the probe run's own verdict, in its words.
  const now = balanceVerdict(balance, floor);
  if (!now.go) return { go: false, reason: now.reason };
  if (spent + estimate > budget + 1e-9) return { go: false, reason: `over the budget: ${Math.round((spent + estimate) * 100) / 100} against ${budget}` };
  if (balance.total - estimate < floor - 1e-9) return { go: false, reason: `it would leave less than the floor: ${balance.total} ${balance.currency} less ${estimate} against a floor of ${floor}` };
  return { go: true, reason: 'ok' };
}

/**
 * Write the planned reviews, `concurrency` at a time (default one), checking the account between them.
 * `writeFailed` keeps what a run that gave no verifiable review did get to (its drafts, the check's problems, the spend).
 * @param {{
 *   jobs: ReturnType<typeof planRuns>['jobs'], floor: number, budget: number,
 *   balance: () => Promise<{ known: true, available: boolean, total: number, currency: string } | { known: false, reason: string }>,
 *   generate: (job: object) => Promise<{ status: string, [k: string]: any }>,
 *   write: (job: object, result: object) => Promise<void>,
 *   writeFailed?: ((job: object, result: object) => Promise<void>) | null,
 *   log?: (line: string) => void,
 *   concurrency?: number,
 *   cost?: number,
 * }} o
 * @returns {Promise<{ started: boolean, reason: string, written: string[], failed: { file: string, status: string }[], not_run: string[], before: object, after: object | null, spent: number | null }>}
 */
export async function runAll({ jobs, floor, budget, balance, generate, write, writeFailed = null, log = () => {}, concurrency = 1, cost = REVIEW_COST_ESTIMATE }) {
  const before = await balance();
  const first = spendVerdict({ balance: before, estimate: Math.round(jobs.length * cost * 100) / 100, floor, budget });
  const out = { started: false, reason: first.reason, written: [], failed: [], not_run: jobs.map((j) => j.file), before, after: null, spent: null };
  if (!first.go || !jobs.length) return { ...out, reason: jobs.length ? first.reason : 'nothing_to_run' };
  out.started = true;
  let now = before;
  let inFlight = 0; let finished = 0;
  let stop = null;
  // Resolved each time a review's balance read is in: a worker that may not start one yet waits for it.
  let settled = null; let settle = () => {};
  const nextSettle = () => (settled ??= new Promise((r) => { settle = () => { settled = null; r(); }; }));
  const queue = [...jobs];
  // Several reviews at once (wall time, not spend): before each one starts, the spend so far plus every review still
  // running counts against the budget and the floor, so running in parallel cannot overshoot them.
  const worker = async () => {
    while (queue.length && !stop && now.known) {
      // What the account has lost since the start is the run's spend as far as it can be told (production spends there too).
      // A review still running is priced at what this run's reviews have cost so far (the estimate when that is
      // lower or not known yet): reviews dearer than the estimate cannot pile up past the budget.
      const sofar = Math.max(0, before.total - now.total);
      // Over the reviews whose own read is in (conservative: a pending one's spend may already be in `sofar`; the
      // refusal that causes is not final while reads are pending, below).
      const each = finished ? Math.max(cost, sofar / finished) : cost;
      const spent = sofar + inFlight * each;
      const next = spendVerdict({ balance: { ...now, total: now.total - inFlight * each }, estimate: cost, floor, budget, spent });
      if (!next.go) {
        // With reads still to come the accounting is not settled: wait for one, then ask again; only a refusal with
        // nothing pending stops the run.
        if (inFlight > 0) { await nextSettle(); continue; }
        stop = next.reason; break;
      }
      const job = queue.shift();
      inFlight += 1;
      log(`writing ${job.file}`);
      let result;
      try { result = await generate(job); } catch (err) { result = { status: `error:${String(err?.message ?? err).slice(0, 80)}` }; }
      out.not_run = out.not_run.filter((f) => f !== job.file);
      if (result?.status === 'ok') { await write(job, result); out.written.push(job.file); } else {
        out.failed.push({ file: job.file, status: String(result?.status ?? 'no_result') });
        // A failed run counts against the change that caused it: keep what it produced. Not being able to write it is no reason to stop the run.
        if (writeFailed) { try { await writeFailed(job, result ?? {}); } catch (err) { log(`could not keep the failed run of ${job.file}: ${String(err?.message ?? err).slice(0, 80)}`); } }
      }
      // The review stays reserved until a balance read taken after it ended is in (#556 review): released earlier, a
      // worker could start another one on a snapshot that does not yet show this spend.
      const read = await balance();
      inFlight -= 1; finished += 1;
      settle();
      // The balance cannot be read any more: stop rather than go on blind (and the spend is then not known either).
      if (!read.known) { stop = `the balance is not known: ${read.reason}`; now = read; break; }
      // Reads can come back out of order: the account only goes down during a run, so the lowest one is the latest.
      if (now.known && read.total <= now.total) now = read;
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, jobs.length)) }, worker));
  if (stop) out.reason = stop;
  out.after = now;
  out.spent = now.known ? Math.round(Math.max(0, before.total - now.total) * 100) / 100 : null;
  if (!out.not_run.length && out.reason === 'ok') out.reason = 'done';
  return out;
}
