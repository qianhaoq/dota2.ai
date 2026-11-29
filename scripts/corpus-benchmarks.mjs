#!/usr/bin/env node
/**
 * Build hero × position corpus benchmark percentiles (`dota2.ai/hero-role-benchmarks@1`)
 * from parsed replay traces (`*.trace.json.gz` or `*.trace.json`). Zero LLM calls, zero network.
 *
 *   node scripts/corpus-benchmarks.mjs <traces-dir> [--matches <dir>] [--out <file>]
 *                                      [--min-sample 30] [--bracket all|under_40|from_40_to_59|from_60]
 *                                      [--patch <name>] [--json]
 *
 * Safety invariant (#362, AGENTS.md): metrics with fewer than `--min-sample` (default 30) samples
 * are omitted rather than guessed. When `--bracket` is not `all`, matches with unknown rank are
 * excluded rather than bucketed into a known bracket.
 */
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import {
  BRACKET_GROUPS,
  MIN_BENCHMARK_SAMPLE,
  aggregateBenchmarks,
  bracketGroupOf,
  extractHeroBenchmarkSample,
} from '../lib/agent/benchmarks.js';
import { patchForGame } from '../lib/agent/patchData.js';
import { linkHeroNames } from '../packages/review-engine/src/trace/index.js';

const USAGE = 'Usage: node scripts/corpus-benchmarks.mjs <traces-dir> [--matches <dir>] [--out <file>] [--min-sample 30] [--bracket all|under_40|from_40_to_59|from_60] [--patch <name>] [--json]';
const ALLOWED_BRACKETS = new Set(['all', ...BRACKET_GROUPS.filter((b) => b !== 'unknown')]);

export function parseBenchmarkArgs(argv) {
  const o = {
    dir: null,
    matches: null,
    out: null,
    minSample: MIN_BENCHMARK_SAMPLE,
    bracket: 'all',
    patch: null,
    json: false,
  };
  const rest = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--json') o.json = true;
    else if (a === '--matches' || a === '--out' || a === '--patch') {
      const v = argv[i += 1];
      if (!v || v.startsWith('--')) return null;
      o[a.slice(2)] = v;
    } else if (a === '--min-sample') {
      const n = Number(argv[i += 1]);
      if (!Number.isInteger(n) || n < 1) return null;
      o.minSample = n;
    } else if (a === '--bracket') {
      const v = argv[i += 1];
      if (!v || !ALLOWED_BRACKETS.has(v)) return null;
      o.bracket = v;
    } else if (a.startsWith('--')) return null;
    else rest.push(a);
  }
  if (rest.length !== 1) return null;
  return { ...o, dir: rest[0] };
}

async function readMaybeGzJson(file) {
  try {
    const raw = await readFile(file);
    const buf = raw.length >= 2 && raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw) : raw;
    return JSON.parse(buf.toString('utf8'));
  } catch {
    return null;
  }
}

/**
 * Scan traces in `dir` (+ optional OpenDota match records in `matches`), aggregate hero×position benchmarks,
 * and optionally write the snapshot JSON to `out`.
 * @param {{ dir: string, matches?: string | null, out?: string | null, minSample?: number, bracket?: string, patch?: string | null, generated?: string }} o
 */
export async function runCorpusBenchmarks({
  dir,
  matches = null,
  out = null,
  minSample = MIN_BENCHMARK_SAMPLE,
  bracket = 'all',
  patch = null,
  generated = undefined,
}) {
  const names = (await readdir(dir))
    .filter((f) => f.endsWith('.trace.json.gz') || f.endsWith('.trace.json'))
    .sort();

  const samples = [];
  const seenMatchIds = new Set();
  let readableTraces = 0;
  let skippedDuplicate = 0;
  let skippedBracket = 0;
  let skippedPatch = 0;

  for (const name of names) {
    const rawTrace = await readMaybeGzJson(join(dir, name));
    if (!rawTrace || !Array.isArray(rawTrace.heroes)) continue;
    readableTraces += 1;
    const trace = linkHeroNames(rawTrace);
    const matchId = trace.match_id ?? name.replace(/\.trace\.json(?:\.gz)?$/, '');
    const matchKey = String(matchId);
    if (seenMatchIds.has(matchKey)) {
      skippedDuplicate += 1;
      continue;
    }
    seenMatchIds.add(matchKey);

    const match = matches ? await readMaybeGzJson(join(matches, `${matchId}.json`)) : null;
    const gameBracket = bracketGroupOf(match, trace);
    if (bracket !== 'all' && gameBracket !== bracket) {
      skippedBracket += 1;
      continue;
    }
    if (patch) {
      const pd = patchForGame(trace.match_id, match);
      if (!pd?.exact || pd.name !== patch) {
        skippedPatch += 1;
        continue;
      }
    }
    for (const hero of trace.heroes) {
      if (typeof hero?.key !== 'string') continue;
      const sample = extractHeroBenchmarkSample(trace, hero.key, { match });
      if (!sample.error) samples.push(sample);
    }
  }

  const snapshot = aggregateBenchmarks(samples, { minSample, patch, bracket, generated });
  if (out) {
    await mkdir(dirname(out), { recursive: true });
    await writeFile(out, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
  }
  return {
    readable_traces: readableTraces,
    skipped_duplicate: skippedDuplicate,
    skipped_bracket: skippedBracket,
    skipped_patch: skippedPatch,
    snapshot,
  };
}

async function main(argv) {
  const o = parseBenchmarkArgs(argv);
  if (!o) {
    console.error(USAGE);
    return 2;
  }
  let res;
  try {
    res = await runCorpusBenchmarks(o);
  } catch {
    console.error(`Cannot read traces directory: ${o.dir}`);
    return 3;
  }
  if (res.readable_traces === 0) {
    console.error(`No readable traces (*.trace.json.gz / *.trace.json) in ${o.dir}`);
    return 3;
  }
  if (o.json) {
    console.log(JSON.stringify(res.snapshot, null, 2));
  } else {
    const s = res.snapshot;
    console.log(
      `Scanned ${res.readable_traces} trace(s) (skipped_duplicate=${res.skipped_duplicate}, skipped_bracket=${res.skipped_bracket}, skipped_patch=${res.skipped_patch}), `
      + `${s.samples_with_position}/${s.samples_scanned} hero-games with known position -> `
      + `${s.cohorts_emitted} cohort(s) emitted (min_sample=${s.min_sample}, omitted=${s.omitted_below_min_sample}).`,
    );
    if (o.out) console.log(`Wrote ${o.out}`);
  }
  return 0;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
