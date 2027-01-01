#!/usr/bin/env node
/**
 * Score stored deep reviews without a model (lib/agent/evalReview.js).
 *
 *   node scripts/eval-review.mjs <dir of *.review.json> [--rubrics evals/reviews] [--all-versions]
 *                                [--json out.json] [--baseline data/eval-baseline.v1.json]
 *
 * The reviews are the files the site stores (`<match>.<hero>.<lang>.p<version>[.plan-<plan>].review.json`):
 *   gcloud storage cp 'gs://<agent bucket>/agent/*.review.json' <dir>
 * or the ones scripts/eval-run.mjs writes (the same name with `.r<n>` before `.review.json`: the n-th review of
 * that game written in one run).
 *
 * By default each game is scored by its review of the newest prompt version — by each of them when a run wrote
 * several; --all-versions scores every file and adds one row per prompt version. Stability is always read over every version of a game (a plan's
 * reviews apart): three or more reviews of one game, hero and language.
 *
 * A game with a rubric (evals/reviews/<match>.<hero>.json) is also scored against it; draft rubrics and
 * approved ones are reported apart.
 *
 * --baseline compares the summary with a kept one and exits 1 when a judged number got worse.
 * With both summaries carrying their per-review spread, a change inside it is "can't tell" (not "no change"), and a
 * rubric's `hard` must_not broken once is worse whatever the sample.
 * Exit status: 0 scored (nothing worse, no drop left untold) · 1 worse than the baseline · 2 usage · 3 nothing
 * readable or incomplete --judge run · 4 a drop the sample cannot tell from noise: judge it or run more.
 */
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import OpenAI from 'openai';
import { RUBRIC_SCHEMA, checkJudgeFloors, compareSummaries, scoreReview, stabilityOf, summarize } from '../lib/agent/evalReview.js';
import { DEFAULT_JUDGE_BUDGET, DEFAULT_JUDGE_FLOOR, JUDGE_COST_ESTIMATE, JUDGE_REQUEST_TIMEOUT_MS, runJudgeBatch } from '../lib/agent/evalJudge.js';
import { EVAL_PROVIDERS, evalProvider } from '../lib/agent/evalProviders.js';
import { openAiCompatible } from '../lib/agent/loop.js';
import { estimatedBalance, hasBalanceEndpoint, readBalance } from '../lib/agent/modelBalance.js';

const USAGE = 'Usage: node scripts/eval-review.mjs <dir of *.review.json> [--rubrics <dir>] [--all-versions] [--json <file>] [--baseline <file>] [--judge] [--judge-all] [--judge-provider deepseek|glm] [--budget <n>] [--floor <n>] [--judge-min-hit-rate <0..1>] [--judge-min-clarity <1..5>] [--judge-min-insight <1..5>] [--judge-min-depth <1..5>] [--judge-max-must-not <n>] [--dry-run]';
const NAME = /^(\d+)\.([a-z_]+)(?:\.(en|zh|ru|es))?\.p(\d+)(?:\.plan-([a-z_-]+))?(?:\.m-[a-z0-9._-]+?)?(?:\.r([1-9]\d?))?\.review\.json$/;

export function parseArgs(argv) {
  const o = { dir: null, rubrics: 'evals/reviews', allVersions: false, json: null, baseline: null };
  let hasJudgeOpts = false;
  const j = { judge: false, judgeAll: false, judgeProvider: 'deepseek', budget: DEFAULT_JUDGE_BUDGET, floor: DEFAULT_JUDGE_FLOOR, dryRun: false };
  const judgeFloors = {};
  let hasJudgeFloors = false;
  const rest = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--all-versions') o.allVersions = true;
    else if (a === '--judge') { hasJudgeOpts = true; j.judge = true; }
    else if (a === '--judge-all') { hasJudgeOpts = true; j.judge = true; j.judgeAll = true; }
    else if (a === '--dry-run') { hasJudgeOpts = true; j.dryRun = true; }
    // Which model judges. Another one than wrote the reviews does not share that model's blind spots.
    else if (a === '--judge-provider') {
      const v = argv[i += 1];
      if (!EVAL_PROVIDERS.includes(v)) return null;
      hasJudgeOpts = true;
      j.judgeProvider = v;
    }
    else if (['--rubrics', '--json', '--baseline'].includes(a)) {
      const v = argv[i += 1];
      if (!v || v.startsWith('--')) return null;
      o[a.slice(2)] = v;
    } else if (a === '--budget' || a === '--floor') {
      const v = Number(argv[i += 1]);
      if (!Number.isFinite(v) || v < 0) return null;
      hasJudgeOpts = true;
      j[a.slice(2)] = v;
    } else if (a === '--judge-min-hit-rate') {
      const raw = argv[i += 1];
      const v = raw != null && raw.trim() !== '' && !raw.startsWith('--') ? Number(raw) : NaN;
      if (!Number.isFinite(v) || v < 0 || v > 1) return null;
      hasJudgeOpts = true; j.judge = true; hasJudgeFloors = true;
      judgeFloors.minHitRate = v;
    } else if (a === '--judge-min-clarity' || a === '--judge-min-insight' || a === '--judge-min-depth') {
      const raw = argv[i += 1];
      const v = raw != null && raw.trim() !== '' && !raw.startsWith('--') ? Number(raw) : NaN;
      if (!Number.isFinite(v) || v < 1 || v > 5) return null;
      hasJudgeOpts = true; j.judge = true; hasJudgeFloors = true;
      const key = a === '--judge-min-clarity' ? 'minClarity' : a === '--judge-min-insight' ? 'minInsight' : 'minDepth';
      judgeFloors[key] = v;
    } else if (a === '--judge-max-must-not') {
      const raw = argv[i += 1];
      const v = raw != null && raw.trim() !== '' && !raw.startsWith('--') ? Number(raw) : NaN;
      if (!Number.isInteger(v) || v < 0) return null;
      hasJudgeOpts = true; j.judge = true; hasJudgeFloors = true;
      judgeFloors.maxMustNot = v;
    } else if (a.startsWith('--')) return null;
    else rest.push(a);
  }
  if (rest.length !== 1) return null;
  return { ...o, dir: rest[0], ...(hasJudgeOpts ? j : {}), ...(hasJudgeFloors ? { judgeFloors } : {}) };
}

/** Which game, hero, language, prompt version and plan a stored review's file name says it is; null for another file. */
export function parseName(file) {
  const m = NAME.exec(file);
  return m ? { file, match_id: Number(m[1]), hero: m[2], lang: m[3] ?? null, version: Number(m[4]), plan: m[5] ?? null, run: m[6] ? Number(m[6]) : null } : null;
}

/** Expand a stored single-language review or trilingual bundle into scorable per-language entries. */
export function expandStoredEntries(meta, stored) {
  if (!stored || typeof stored !== 'object') return [];
  if (stored.reviews && typeof stored.reviews === 'object') {
    const out = [];
    for (const [lang, rev] of Object.entries(stored.reviews)) {
      if (rev && Array.isArray(rev.findings)) out.push({ ...meta, lang, stored: { ...stored, review: rev } });
    }
    if (out.length) return out;
  }
  if ((stored.review ?? stored).findings) {
    const lang = meta.lang ?? (stored.review ?? stored).lang ?? 'en';
    return [{ ...meta, lang, stored }];
  }
  return [];
}

async function readJson(file) { try { return JSON.parse(await readFile(file, 'utf8')); } catch { return null; } }

/** Best-effort for scoring stored reviews. A coverage gate must account for every JSON file. */
export async function loadRubrics(dir, { strict = false } = {}) {
  const out = new Map();
  let names = [];
  try { names = await readdir(dir); } catch (error) { if (strict) throw error; return out; }
  for (const n of names.filter((x) => x.endsWith('.json'))) {
    const r = await readJson(join(dir, n));
    if (r?.schema !== RUBRIC_SCHEMA || !Number.isInteger(r.match_id) || typeof r.hero !== 'string') {
      if (strict) throw new Error(`${n}: invalid review rubric`);
      continue;
    }
    const key = `${r.match_id}.${r.hero}`;
    if (strict && out.has(key)) throw new Error(`${n}: duplicate rubric for ${key}`);
    out.set(key, r);
  }
  return out;
}

/**
 * Score every review in `entries` ({ ...parseName, stored }): `latest` is the summary over each game's newest
 * version (with the stability numbers added), `by_version` one summary per prompt version (only when asked),
 * `stability` the games reviewed three times or more, `games` one row per scored game.
 */
export function evaluate(entries, rubrics, { allVersions = false } = {}) {
  const groupKey = (e) => `${e.match_id}.${e.hero}.${e.lang}.${e.plan ?? ''}`;
  const groups = new Map();
  for (const e of entries) groups.set(groupKey(e), [...(groups.get(groupKey(e)) ?? []), e]);
  const score = (e) => ({ ...e, stored: undefined, score: scoreReview(e.stored, rubrics.get(`${e.match_id}.${e.hero}`) ?? null) });
  // A game's newest version: one stored review, or every review a run wrote of it.
  const latest = [...groups.values()].flatMap((list) => { const newest = Math.max(...list.map((e) => e.version)); return list.filter((e) => e.version === newest); }).map(score);
  /** @type {Record<string, ReturnType<typeof summarize>> | null} */
  let byVersion = null;
  if (allVersions) {
    byVersion = {};
    for (const v of [...new Set(entries.map((e) => e.version))].sort((a, b) => a - b)) byVersion[`p${v}`] = summarize(entries.filter((e) => e.version === v).map((e) => score(e).score));
  }
  // Stability: a game reviewed three times or more, a plan's reviews apart.
  const stable = [...groups.entries()].filter(([, list]) => list.length >= 3).map(([game, list]) => ({ game, ...stabilityOf(list.map((e) => e.stored)) }));
  const meanOf = (k) => { const v = stable.map((s) => s[k]).filter((x) => x != null); return v.length ? Math.round((v.reduce((a, n) => a + n, 0) / v.length) * 100) / 100 : null; };
  const stability = { games: stable.length, main_reason_agreement: meanOf('main_reason_agreement'), first_finding_overlap: meanOf('first_finding_overlap'), by_game: stable };
  return {
    latest: (() => {
      const sum = summarize(latest.map((x) => x.score));
      // Agreement is per game (three reviews or more of it): its spread is over the games.
      const per = (k) => stable.map((g) => g[k]).filter((x) => Number.isFinite(x));
      const sp = (xs) => { if (xs.length < 2) return null; const m = xs.reduce((a, n) => a + n, 0) / xs.length; return { n: xs.length, mean: m, sd: Math.sqrt(xs.reduce((a, n) => a + (n - m) ** 2, 0) / (xs.length - 1)) }; };
      const extra = Object.fromEntries(['main_reason_agreement', 'first_finding_overlap'].map((k) => [k, sp(per(k))]).filter(([, v]) => v));
      return { ...sum, noise: { ...sum.noise, ...extra }, main_reason_agreement: stability.main_reason_agreement, first_finding_overlap: stability.first_finding_overlap };
    })(),
    by_version: byVersion,
    stability,
    games: latest.map(({ file, match_id, hero, lang, version, plan, score: s }) => ({ file, match_id, hero, lang, version, plan, verdict_chars: s.style.verdict_chars, top_dense: `${s.style.top.dense}/${s.style.top.sentences}`, english_words: s.style.english?.words ?? null, thin_rules: s.logic.thin_rules, matchup_both_ways: Boolean(s.logic.matchup_both_ways), rubric: s.rubric })),
  };
}

const fmt = (v) => (v == null ? '–' : typeof v === 'number' ? String(v) : JSON.stringify(v));

const EFFICIENCY_COMPARISON_METRICS = [
  ['tokens_per_review', 'int'],
  ['input_uncached_mean', 'int'],
  ['cache_read_mean', 'int'],
  ['cache_hit_rate', 'pct'],
  ['output_tokens_mean', 'int'],
  ['tokens_per_step_mean', 'int'],
  ['repair_token_share', 'pct'],
  ['steps_mean', 'num'],
  ['tool_calls_mean', 'num'],
  ['duplicate_tool_calls_mean', 'num'],
  ['latency_ms_mean', 'ms'],
  ['tool_error_count', 'int'],
];

/**
 * Format a read-only efficiency & cache delta block between baseline and current summaries.
 * Returns empty string when every tracked metric is null/absent on both sides.
 * @param {Record<string, any> | null | undefined} before
 * @param {Record<string, any> | null | undefined} after
 * @returns {string}
 */
export function formatEfficiencyComparison(before, after) {
  const fmtMetric = (v, kind) => {
    if (!Number.isFinite(v)) return '–';
    if (kind === 'pct') return `${Math.round(v * 100)}%`;
    if (kind === 'ms') return `${Math.round(v)}ms`;
    if (kind === 'int') return String(Math.round(v));
    return String(v);
  };
  const fmtDelta = (a, b, kind) => {
    if (!Number.isFinite(a) || !Number.isFinite(b)) return '';
    const diff = b - a;
    if (kind === 'pct') {
      const pp = Math.round(diff * 100);
      return ` (${pp >= 0 ? '+' : ''}${pp}pp)`;
    }
    if (kind === 'ms') {
      const d = Math.round(diff);
      return ` (${d >= 0 ? '+' : ''}${d}ms)`;
    }
    if (kind === 'int') {
      const d = Math.round(diff);
      const pct = a > 0 ? `, ${d >= 0 ? '+' : ''}${Math.round((d / a) * 100)}%` : '';
      return ` (${d >= 0 ? '+' : ''}${d}${pct})`;
    }
    const d = Math.round(diff * 100) / 100;
    return ` (${d >= 0 ? '+' : ''}${d})`;
  };
  const rows = [];
  for (const [key, kind] of EFFICIENCY_COMPARISON_METRICS) {
    const a = before?.[key];
    const b = after?.[key];
    if (!Number.isFinite(a) && !Number.isFinite(b)) continue;
    rows.push(`  ${key}: ${fmtMetric(a, kind)} → ${fmtMetric(b, kind)}${fmtDelta(a, b, kind)}`);
  }
  if (!rows.length) return '';
  return `Efficiency & cache (read-only, not judged):\n${rows.join('\n')}`;
}

/**
 * CLI exit status for a `--judge` batch result.
 * Returns 0 only for no judge run, `--dry-run`, or a complete `done` batch with zero failures and empty `not_run`.
 */
export function judgeExitCode(judgeOut) {
  if (!judgeOut || judgeOut.reason === 'dry_run') return 0;
  if (!judgeOut.started) return 3;
  const failed = judgeOut.summary?.failed ?? 0;
  const notRunCount = Array.isArray(judgeOut.not_run) ? judgeOut.not_run.length : 0;
  if (failed > 0 || notRunCount > 0 || judgeOut.reason !== 'done') return 3;
  return 0;
}

/**
 * CLI entry point. Optional `deps` lets offline tests inject `{ complete, balance, env }`.
 * @param {string[]} argv
 * @param {{ complete?: Function, balance?: Function, env?: Record<string, string | undefined> }} [deps]
 */
export async function main(argv, deps = {}) {
  const o = parseArgs(argv);
  if (!o) { console.error(USAGE); return 2; }
  let names;
  try { names = await readdir(o.dir); } catch { console.error(`Cannot read ${o.dir}`); return 3; }
  const entries = [];
  for (const n of names) {
    const meta = parseName(n);
    if (!meta) continue;
    const stored = await readJson(join(o.dir, n));
    entries.push(...expandStoredEntries(meta, stored));
  }
  if (!entries.length) { console.error(`No stored reviews (*.review.json) in ${o.dir}`); return 3; }
  const rubrics = await loadRubrics(o.rubrics);
  const out = evaluate(entries, rubrics, { allVersions: o.allVersions });

  console.log(`${entries.length} stored reviews, ${out.games.length} scored (each game by its newest version: ${new Set(out.games.map((g) => `${g.match_id}.${g.hero}.${g.lang}.${g.plan ?? ''}`)).size} game(s)), ${rubrics.size} rubric(s)\n`);
  console.log('| number | value |\n|---|---|');
  for (const [k, v] of Object.entries(out.latest)) if (v == null || typeof v !== 'object') console.log(`| ${k} | ${fmt(v)} |`);
  for (const k of ['rubric_approved', 'rubric_draft']) if (out.latest[k]) for (const [kk, v] of Object.entries(out.latest[k])) console.log(`| ${k}.${kk} | ${fmt(v)} |`);
  if (out.latest.cut_by_tool && Object.keys(out.latest.cut_by_tool).length) {
    console.log(`\nCut tool answers (> maxToolChars): ${Object.entries(out.latest.cut_by_tool).map(([t, n]) => `${t} ${n}`).join(', ')}`);
  }
  if (out.latest.tool_errors_by_name && Object.keys(out.latest.tool_errors_by_name).length) {
    console.log(`\nTool errors (ok=false): ${Object.entries(out.latest.tool_errors_by_name).map(([t, n]) => `${t} ${n}`).join(', ')}`);
  }
  console.log(`\nStability over ${out.stability.games} game(s) reviewed three times or more:`);
  for (const s of out.stability.by_game) console.log(`  ${s.game}  reviews=${s.reviews}  main_reason=${JSON.stringify(s.main_reason)} agreement=${fmt(s.main_reason_agreement)}  first_finding_overlap=${fmt(s.first_finding_overlap)}`);
  const scored = out.games.filter((g) => g.rubric);
  if (scored.length) {
    console.log('\nAgainst rubrics:');
    for (const g of scored) console.log(`  ${g.file}  [${g.rubric.status}]  hit ${g.rubric.hit_weight}/${g.rubric.weight}  ${g.rubric.must_hit.map((p) => `${p.hit ? '✓' : '✗'} ${p.id}${p.finding ? `(#${p.finding})` : ''}`).join('  ')}${g.rubric.must_praise ? `  praise ${g.rubric.praise_hit_weight}/${g.rubric.praise_weight}  ${g.rubric.must_praise.map((p) => `${p.hit ? '✓' : '✗'} ${p.id}${p.item ? `(#${p.item})` : ''}`).join('  ')}` : ''}${g.rubric.findings_within_max != null ? `  max_findings≤${g.rubric.max_findings}:${g.rubric.findings_within_max ? '✓' : '✗'}` : ''}  lead ${g.rubric.lead_ok == null ? '–' : g.rubric.lead_ok ? `✓ ${g.rubric.lead}` : '✗'}  turning fight ${fmt(g.rubric.turning_fight_covered)}${g.rubric.key_deaths ? `  key_deaths:${g.rubric.key_deaths_examined == null ? '–' : g.rubric.key_deaths_examined ? '✓' : '✗'}` : ''}  main reason ${fmt(g.rubric.main_reason_ok)}${g.rubric.must_not.length ? `  MUST-NOT: ${g.rubric.must_not.map((x) => x.id).join(', ')}` : ''}`);
  }
  if (out.by_version) {
    console.log('\nBy prompt version (reviews, dense top sentences, English words per Chinese review, thin rules):');
    for (const [v, s] of Object.entries(out.by_version)) console.log(`  ${v.padEnd(4)} n=${String(s.reviews).padEnd(3)} dense=${fmt(s.top_dense_sentences)}  english=${fmt(s.english_words_per_chinese_review)}  thin_rules=${fmt(s.thin_rules)}`);
  }

  let judgeOut = null;
  if (o.judge) {
    const rawEnv = deps.env ?? process.env;
    const env = { ...rawEnv, ...(rawEnv.EVAL_DEEPSEEK_API_KEY ? { DEEPSEEK_API_KEY: rawEnv.EVAL_DEEPSEEK_API_KEY } : {}) };
    const judgeProvider = o.judgeProvider ?? 'deepseek';
    const cfg = (!deps.complete || !deps.balance) ? evalProvider(judgeProvider, env) : null;
    if (cfg && !cfg.ok) {
      console.error(judgeProvider === 'deepseek' ? 'Cannot run --judge: set EVAL_DEEPSEEK_API_KEY or DEEPSEEK_API_KEY.' : `Cannot run --judge: set ${cfg.needs ?? 'the key of this provider'}.`);
      return 3;
    }
    // An account with no balance to read (and not the site's) is held to the budget by the run's own count.
    const meter = cfg && !hasBalanceEndpoint(cfg.provider) ? estimatedBalance({ budget: o.budget, floor: o.floor }) : null;
    const latestKeys = new Set(out.games.map((g) => `${g.file}:${g.lang}`));
    const judgeItems = entries
      .filter((e) => latestKeys.has(`${e.file}:${e.lang}`))
      .map((e) => ({ ...e, rubric: rubrics.get(`${e.match_id}.${e.hero}`) ?? null }))
      .filter((e) => e.rubric && (o.judgeAll || e.rubric.status === 'approved'));
    const call = deps.complete ?? openAiCompatible({
      client: new OpenAI({ baseURL: cfg.baseURL, apiKey: cfg.apiKey }),
      model: cfg.model,
      extraBody: cfg.extraBody,
      requestTimeoutMs: JUDGE_REQUEST_TIMEOUT_MS,
    });
    const complete = meter ? async (req) => { try { return await call(req); } finally { meter.charge(JUDGE_COST_ESTIMATE); } } : call;
    const balance = deps.balance ?? (meter ? meter.read : () => readBalance({ provider: cfg.provider, apiKey: cfg.apiKey }));
    console.log(`\nSemantic --judge (${cfg && cfg.provider !== 'deepseek' ? `${cfg.model}, ${cfg.provider.toUpperCase()}_API_KEY — not the site's account${meter ? '; budget kept by estimate' : ''}` : rawEnv.EVAL_DEEPSEEK_API_KEY ? 'EVAL_DEEPSEEK_API_KEY' : 'DEEPSEEK_API_KEY — production account'}):`);
    judgeOut = await runJudgeBatch({
      items: judgeItems,
      complete,
      balance,
      budget: o.budget,
      floor: o.floor,
      dryRun: o.dryRun,
      log: (line) => console.log(`  ${line}`),
    });
    if (judgeOut.summary) {
      const depthPart = judgeOut.summary.coaching_depth_mean != null ? ` depth=${fmt(judgeOut.summary.coaching_depth_mean)}/5` : '';
      console.log(`  Judged ${judgeOut.summary.judged} (failed ${judgeOut.summary.failed}): semantic_hit_rate=${fmt(judgeOut.summary.semantic_hit_rate_mean)} clarity=${fmt(judgeOut.summary.coaching_clarity_mean)}/5 insight=${fmt(judgeOut.summary.coaching_insight_mean)}/5${depthPart} must_not=${judgeOut.summary.must_not_violations_total}`);
    }
  }

  if (o.json) await writeFile(o.json, `${JSON.stringify({ schema: 'dota2.ai/review-eval@1', reviews: entries.length, ...out, ...(judgeOut ? { judge: judgeOut } : {}) }, null, 1)}\n`);
  const judgeCode = judgeExitCode(judgeOut);
  if (judgeCode !== 0) {
    if (!judgeOut.started) console.error(`Judge not started: ${judgeOut.reason}`);
    else console.error(`Judge incomplete: reason=${judgeOut.reason}, failed=${judgeOut.summary?.failed ?? 0}, not_run=${judgeOut.not_run?.length ?? 0}`);
    return judgeCode;
  }
  if (o.baseline) {
    const base = await readJson(o.baseline);
    if (!base?.latest) { console.error(`Cannot read the baseline ${o.baseline}`); return 3; }
    const activeJudge = judgeOut && judgeOut.reason !== 'dry_run' ? judgeOut : null;
    const activeFloors = !o.dryRun && o.judgeFloors ? o.judgeFloors : null;
    const { worse, better, within_noise: noise = [] } = compareSummaries(base.latest, out.latest, {
      beforeJudge: base.judge ?? null,
      afterJudge: activeJudge,
      judgeFloors: activeFloors,
    });
    console.log(`\nAgainst ${o.baseline}: ${worse.length} worse, ${better.length} better${noise.length ? `, ${noise.length} within noise` : ''}`);
    for (const w of worse) console.log(`  WORSE  ${w.key}: ${w.before} → ${w.after}`);
    for (const b of better) console.log(`  better ${b.key}: ${b.before} → ${b.after}`);
    // Moved, but within the per-review spread of both runs: the sample cannot tell — not "no change".
    for (const n of noise) console.log(`  can't tell (${n.direction}, sample too small)  ${n.key}: ${n.before} → ${n.after}`);
    const tracked = out.latest?.rubric_approved?.tracked;
    if (tracked) console.log(`  tracked (not judged): ${Object.entries(tracked).map(([k, v]) => `${k} ${v} (was ${base.latest?.rubric_approved?.tracked?.[k] ?? '–'})`).join(', ')}`);
    const effBlock = formatEfficiencyComparison(base.latest, out.latest);
    if (effBlock) console.log(`\n${effBlock}`);
    if (worse.length) return 1;
    // A drop the sample cannot tell from noise is not a pass: it needs a judgment, or more runs of the games it is in.
    if (noise.some((n) => n.direction === 'down')) { console.log('  → drops the sample cannot tell: judge them (read the reviews) or run those games again.'); return 4; }
  } else if (!o.dryRun && o.judgeFloors) {
    const floorFails = checkJudgeFloors(judgeOut, o.judgeFloors);
    if (floorFails.length) {
      console.log(`\nJudge floor check: ${floorFails.length} failed`);
      for (const f of floorFails) console.log(`  FAIL  ${f.key}: required ${f.before}, got ${fmt(f.after)}`);
      return 1;
    }
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
