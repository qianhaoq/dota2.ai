#!/usr/bin/env node
/**
 * Build hero × position corpus benchmark percentiles (`dota2.ai/hero-role-benchmarks@1`)
 * from parsed replay traces (`*.trace.json.gz` or `*.trace.json`). Zero LLM calls, zero network.
 *
 *   node scripts/corpus-benchmarks.mjs <traces-dir> [--matches <dir>] [--out <file>]
 *                                      [--out-dir <dir>] [--manifest <file>]
 *                                      [--min-sample 30] [--bracket all|under_40|from_40_to_59|from_60]
 *                                      [--patch <name>] [--coverage] [--json]
 *
 * Safety invariant (#362, AGENTS.md): metrics with fewer than `--min-sample` (default 30) samples
 * are omitted rather than guessed. When `--bracket` is not `all`, matches with unknown rank are
 * excluded rather than bucketed into a known bracket.
 */
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';
import {
  BRACKET_GROUPS,
  MIN_BENCHMARK_SAMPLE,
  aggregateBenchmarks,
  benchmarkSampleExclusion,
  bracketGroupOf,
  collectCohortSampleCounts,
  extractHeroBenchmarkSample,
  summarizeBenchmarkCoverage,
} from '../lib/agent/benchmarks.js';
import { PATCH_NAMES, gamePatch } from '../lib/agent/patchData.js';
import { linkHeroNames } from '../packages/review-engine/src/trace/index.js';

export const COVERAGE_SCHEMA = 'dota2.ai/hero-role-benchmarks-coverage@1';

const USAGE = 'Usage: node scripts/corpus-benchmarks.mjs <traces-dir> [--matches <dir>] [--out <file>] [--out-dir <dir>] [--manifest <file>] [--min-sample 30] [--bracket all|under_40|from_40_to_59|from_60] [--patch <name>] [--coverage] [--json]';
const ALLOWED_BRACKETS = new Set(['all', ...BRACKET_GROUPS.filter((b) => b !== 'unknown')]);
const PATCH_RE = /^\d+\.\d+[a-z]?$/i;

/**
 * Determine whether a game matches `--patch <target>` without guessing across uncertain boundaries:
 * - Letter release (e.g. `7.42a`): requires that exact letter release (hotfix-only ambiguity within
 *   the same letter release still qualifies; rollout or unindexed release ambiguity is excluded).
 * - Major patch (e.g. `7.42`): matches any letter release within that major (`7.42`, `7.42a`, …) or
 *   authoritative `match.patch` major ID; excludes cross-major rollout ambiguity (`7.41f -> 7.42`)
 *   and unindexed future releases when `match.patch` is absent.
 */
export function matchesBenchmarkPatch(matchId, match, wantedPatch) {
  if (!wantedPatch) return true;
  const target = String(wantedPatch).trim().toLowerCase();
  if (!target) return true;
  const g = gamePatch(matchId, match);
  const hotfixOnlyUncertainty = typeof g.reason === 'string' && /_hotfix_/.test(g.reason);
  const releaseExact = Boolean(g.release) && (Boolean(g.exact) || hotfixOnlyUncertainty);
  const wantsLetterRelease = /[a-z]$/i.test(target);
  if (wantsLetterRelease) {
    return releaseExact && String(g.release).toLowerCase() === target;
  }
  if (Number.isInteger(match?.patch)) {
    const knownMajor = PATCH_NAMES[match.patch];
    return typeof knownMajor === 'string' && knownMajor.toLowerCase() === target;
  }
  if (!g.release) return false;
  const major = String(g.release).replace(/[a-z]$/i, '').toLowerCase();
  if (major !== target) return false;
  if (releaseExact) return true;
  // A letter-release rollout (e.g. 7.42 -> 7.42a) stays strictly within the same major patch;
  // a major-patch rollout (e.g. 7.41f -> 7.42) or unindexed future release stays unknown -> false.
  return typeof g.reason === 'string' && g.reason.startsWith('started_while_') && /[a-z]$/i.test(g.release);
}

export function parseBenchmarkArgs(argv) {
  const o = {
    dir: null,
    matches: null,
    out: null,
    outDir: null,
    manifest: null,
    minSample: MIN_BENCHMARK_SAMPLE,
    bracket: 'all',
    patch: null,
    coverage: false,
    json: false,
  };
  const rest = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--json') o.json = true;
    else if (a === '--coverage') o.coverage = true;
    else if (a === '--matches' || a === '--out' || a === '--manifest') {
      const v = argv[i += 1];
      if (!v || v.startsWith('--')) return null;
      o[a.slice(2)] = v;
    } else if (a === '--patch') {
      const v = argv[i += 1];
      if (!v || !PATCH_RE.test(v)) return null;
      o.patch = v.toLowerCase();
    } else if (a === '--out-dir') {
      const v = argv[i += 1];
      if (!v || v.startsWith('--')) return null;
      o.outDir = v;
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

function normalizeSourceTag(value) {
  return value === 'pro' || value === 'public' ? value : null;
}

async function readManifestSourceMap(manifestFile) {
  let raw;
  try {
    raw = await readFile(manifestFile, 'utf8');
  } catch (err) {
    throw Object.assign(new Error(`Cannot read manifest: ${manifestFile}`), { code: 'MANIFEST_READ_FAILED', cause: err });
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw Object.assign(new Error(`Invalid manifest JSON: ${manifestFile}`), { code: 'MANIFEST_READ_FAILED', cause: err });
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw Object.assign(new Error(`Invalid manifest JSON: ${manifestFile}`), { code: 'MANIFEST_READ_FAILED' });
  }
  /** @type {Map<string, 'pro' | 'public'>} */
  const map = new Map();
  if (parsed.collected && typeof parsed.collected === 'object' && !Array.isArray(parsed.collected)) {
    for (const [id, entry] of Object.entries(parsed.collected)) {
      const src = normalizeSourceTag(entry?.source);
      if (src) map.set(String(entry?.match_id ?? id), src);
    }
  }
  if (Array.isArray(parsed.games)) {
    for (const entry of parsed.games) {
      const src = normalizeSourceTag(entry?.source);
      if (src && entry?.match_id != null) map.set(String(entry.match_id), src);
    }
  }
  return map;
}

function summarizeSources(sourcesByMatch, forceEmit) {
  const sourceList = [...sourcesByMatch.values()];
  const hasKnown = sourceList.some((s) => s === 'pro' || s === 'public');
  if (!forceEmit && !hasKnown) return null;
  let pro = 0;
  let pub = 0;
  let unknown = 0;
  for (const s of sourceList) {
    if (s === 'pro') pro += 1;
    else if (s === 'public') pub += 1;
    else unknown += 1;
  }
  return { pro, public: pub, unknown };
}

/**
 * Scan traces in `dir` (+ optional OpenDota match records in `matches` and optional collector `manifest`),
 * aggregate hero×position benchmarks + coverage progress, and optionally write snapshot JSON(s).
 * @param {{
 *   dir: string,
 *   matches?: string | null,
 *   out?: string | null,
 *   outDir?: string | null,
 *   manifest?: string | null,
 *   minSample?: number,
 *   bracket?: string,
 *   patch?: string | null,
 *   coverage?: boolean,
 *   generated?: string,
 * }} o
 */
export async function runCorpusBenchmarks({
  dir,
  matches = null,
  out = null,
  outDir = null,
  manifest = null,
  minSample = MIN_BENCHMARK_SAMPLE,
  bracket = 'all',
  patch = null,
  generated = undefined,
}) {
  const manifestSources = manifest ? await readManifestSourceMap(manifest) : null;

  const names = (await readdir(dir))
    .filter((f) => f.endsWith('.trace.json.gz') || f.endsWith('.trace.json'))
    .sort();

  const samples = [];
  const matchSources = new Map();
  const from60Samples = [];
  const from60MatchSources = new Map();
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
    const inPrimary = bracket === 'all' || gameBracket === bracket;
    const inFrom60 = Boolean(outDir) && gameBracket === 'from_60';
    if (!inPrimary) {
      skippedBracket += 1;
      if (!inFrom60) continue;
    }
    if (patch && !matchesBenchmarkPatch(trace.match_id, match, patch)) {
      if (inPrimary) skippedPatch += 1;
      continue;
    }

    const matchSource = manifestSources?.get(matchKey) ?? normalizeSourceTag(match?.source);
    const extracted = [];
    for (const hero of trace.heroes) {
      if (typeof hero?.key !== 'string') continue;
      const sample = extractHeroBenchmarkSample(trace, hero.key, { match });
      if (!sample.error) extracted.push(sample);
    }

    // games_scanned counts distinct eligible match IDs, even if position is unknown.
    // Keep excluded samples in the input so each snapshot can report why they were skipped.
    const countedId = extracted.find((s) => s.match_id != null && !benchmarkSampleExclusion(s))?.match_id;
    if (inPrimary) {
      if (countedId != null && !matchSources.has(countedId)) matchSources.set(countedId, matchSource);
      samples.push(...extracted);
    }
    if (inFrom60) {
      if (countedId != null && !from60MatchSources.has(countedId)) from60MatchSources.set(countedId, matchSource);
      from60Samples.push(...extracted);
    }
  }

  const sourceBreakdown = summarizeSources(matchSources, Boolean(manifestSources));
  const snapshot = aggregateBenchmarks(samples, { minSample, patch, bracket, generated, sourceBreakdown });
  const sampleCounts = collectCohortSampleCounts(samples);
  const coverage = summarizeBenchmarkCoverage(snapshot, {
    minSample,
    sampleCountsByCohort: sampleCounts,
    sourceBreakdown,
  });

  const writtenFiles = [];
  if (out) {
    await mkdir(dirname(out), { recursive: true });
    await writeFile(out, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
    writtenFiles.push(out);
  }

  let from60Snapshot = null;
  let from60Coverage = null;
  if (outDir) {
    if (bracket === 'from_60') {
      from60Snapshot = snapshot;
      from60Coverage = coverage;
    } else {
      const from60SourceBreakdown = summarizeSources(from60MatchSources, Boolean(manifestSources));
      from60Snapshot = aggregateBenchmarks(from60Samples, {
        minSample,
        patch,
        bracket: 'from_60',
        generated: snapshot.generated,
        sourceBreakdown: from60SourceBreakdown,
      });
      from60Coverage = summarizeBenchmarkCoverage(from60Snapshot, {
        minSample,
        sampleCountsByCohort: collectCohortSampleCounts(from60Samples),
        sourceBreakdown: from60SourceBreakdown,
      });
    }

    await mkdir(outDir, { recursive: true });
    const mainFile = join(outDir, 'benchmarks.json');
    const from60File = join(outDir, 'benchmarks.from_60.json');
    const coverageFile = join(outDir, 'coverage.json');
    const coverageDoc = {
      schema: COVERAGE_SCHEMA,
      patch,
      bracket,
      generated: snapshot.generated,
      ...coverage,
      from_60: from60Coverage,
    };
    await writeFile(mainFile, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
    await writeFile(from60File, `${JSON.stringify(from60Snapshot, null, 2)}\n`, 'utf8');
    await writeFile(coverageFile, `${JSON.stringify(coverageDoc, null, 2)}\n`, 'utf8');
    writtenFiles.push(mainFile, from60File, coverageFile);
  }

  return {
    readable_traces: readableTraces,
    skipped_duplicate: skippedDuplicate,
    skipped_bracket: skippedBracket,
    skipped_patch: skippedPatch,
    snapshot,
    coverage,
    ...(from60Snapshot ? { from_60_snapshot: from60Snapshot, from_60_coverage: from60Coverage } : {}),
    ...(writtenFiles.length ? { files_written: writtenFiles } : {}),
  };
}

function formatCoverageReport(cov) {
  const lines = [];
  const src = cov.source_breakdown
    ? ` | sources: pro=${cov.source_breakdown.pro ?? '?'} public=${cov.source_breakdown.public ?? '?'} unknown=${cov.source_breakdown.unknown ?? '?'}`
    : '';
  lines.push(
    `Coverage: games=${cov.games_scanned ?? '?'}, cohorts_ready=${cov.cohorts_ready ?? '?'}, `
    + `top_heroes=${cov.top_heroes_ready ?? '?'}/${cov.top_heroes_target} ready (min_sample=${cov.min_sample})${src}`,
  );
  const pending = (cov.top_heroes_progress ?? []).filter((h) => !h.ready).slice(0, 10);
  if (pending.length) {
    lines.push(
      `Next hero gaps: ${pending.map((h) => `${h.hero}:pos${h.primary_position}(${h.samples ?? '?'}/${cov.min_sample})`).join(', ')}`,
    );
  }
  return lines.join('\n');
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
  } catch (err) {
    console.error(err?.code === 'MANIFEST_READ_FAILED'
      ? err.message
      : `Cannot read traces directory: ${o.dir}`);
    return 3;
  }
  if (res.readable_traces === 0) {
    console.error(`No readable traces (*.trace.json.gz / *.trace.json) in ${o.dir}`);
    return 3;
  }
  if (o.json) {
    const outPayload = o.coverage ? { ...res.snapshot, coverage: res.coverage } : res.snapshot;
    console.log(JSON.stringify(outPayload, null, 2));
  } else {
    const s = res.snapshot;
    console.log(
      `Scanned ${res.readable_traces} trace(s) (skipped_duplicate=${res.skipped_duplicate}, skipped_bracket=${res.skipped_bracket}, skipped_patch=${res.skipped_patch}), `
      + `${s.samples_with_position}/${s.samples_scanned} hero-games with known position -> `
      + `${s.cohorts_emitted} cohort(s) emitted (min_sample=${s.min_sample}, omitted=${s.omitted_below_min_sample}).`,
    );
    for (const file of res.files_written ?? []) console.log(`Wrote ${file}`);
    if (o.coverage) console.error(formatCoverageReport(res.coverage));
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
