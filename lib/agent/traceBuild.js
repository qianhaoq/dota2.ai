/**
 * Extract directory → match trace. Streams trace/states.jsonl and
 * trace/events.jsonl through the pure builder, so memory stays small
 * whatever their size; trace/metadata.jsonl (the net worth graph) is read
 * when the extractor wrote it.
 */
import { createReadStream, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { createMidwayTraceBuilder, isMidwayTrace, MIDWAY_TRACE_BUILD_VERSION } from '../../packages/review-engine/src/trace/midway.js';

/**
 * Incremented when `packages/review-engine/src/trace/build.js` or `buildTraceFromExtract` gains fields that stored
 * traces built earlier lack (#365: `creep_kills`, `roshan_kills`, `tormentor_kills`, `roshan_damage`, `buybacks`;
 * 3, #405: `smokes`, `runes`; 4, PR-06: `talents`, `lane_kills`; 5, Phase 3.2: `xp_sources`, `heals`, defensive/break
 * modifiers, `unit_states`, `item_charges`, `backpack_items`, `stash_items`, `camps_stacked`, `buyback_cd`, `facet`,
 * `glyphs`, `scans`, and ward deletion `hp`/dewarded flag).
 */
// 6 retains timed motion samples and inventory slots independently of the
// extractor's version. Rebuild old traces only if the original is available.
export const TRACE_BUILD_VERSION = 6;

/**
 * The builds a parse marker is written under: the match trace's and the event trace's. They move apart, so a
 * marker carries both.
 */
export const PARSE_MARKER_BUILDS = Object.freeze({ trace_version: TRACE_BUILD_VERSION, midway_trace_version: MIDWAY_TRACE_BUILD_VERSION });

/**
 * Whether a parse marker was written under the build that makes traces of this trace's kind today.
 *
 * An event (Midway) trace has a build number of its own. A marker that says "done under the match trace's
 * build" says nothing about it: read that way, a stored event trace was never parsed again when the event
 * build went up (#804 raised it and nothing happened: #805). A marker from before it carried the event build is
 * not current for an event trace.
 * @param {any} marker
 * @param {any} trace the stored trace the marker is read for
 */
export function parseMarkerIsCurrentFor(marker, trace) {
  return isMidwayTrace(trace)
    ? marker?.midway_trace_version === MIDWAY_TRACE_BUILD_VERSION
    : marker?.trace_version === TRACE_BUILD_VERSION;
}

/**
 * Whether a stored trace was built before the current trace builder's fields existed (#365).
 * Older traces lack `creep_kills`, `roshan_kills`, `tormentor_kills`, `buybacks`, `smokes`, `runes`,
 * `talents` or `lane_kills` (or carry an older `build` number).
 */
export function traceIsOutdated(trace) {
  if (!trace || typeof trace !== 'object') return false;
  if (isMidwayTrace(trace)) {
    return !Number.isInteger(trace.build) || trace.build < MIDWAY_TRACE_BUILD_VERSION;
  }
  if (Number.isInteger(trace.build) && trace.build >= TRACE_BUILD_VERSION) return false;
  if (Number.isInteger(trace.build) && trace.build < TRACE_BUILD_VERSION) return true;
  return !Array.isArray(trace.creep_kills)
    || !Array.isArray(trace.creep_kill_loc)
    || !Array.isArray(trace.roshan_kills)
    || !Array.isArray(trace.tormentor_kills)
    || !Array.isArray(trace.buybacks)
    || !Array.isArray(trace.smokes)
    || !Array.isArray(trace.runes)
    || !Array.isArray(trace.talents)
    || !Array.isArray(trace.lane_kills)
    || (Array.isArray(trace.item_uses) && trace.item_uses.length > 0 && trace.item_uses[0].length < 5);
}

async function eachRow(path, fn, signal) {
  const input = createReadStream(path, { signal });
  const lines = createInterface({ input, crlfDelay: Infinity });
  let index = 0;
  try {
    for await (const line of lines) { if (line) fn(JSON.parse(line), index); index += 1; }
  } finally { lines.close(); input.destroy(); }
  return index;
}

function readExtractorSummary(extractDir) {
  for (const p of [join(extractDir, 'trace', 'summary.json'), join(extractDir, 'summary.json')]) {
    if (!existsSync(p)) continue;
    try {
      const parsed = JSON.parse(readFileSync(p, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Build a Dark Carnival / Midway of Madness trace (`dota2.ai/midway-trace@1`)
 * from an extractor output directory containing `trace/midway.jsonl`.
 * @param {string} extractDir
 * @param {{ match_id?: number | null, extractor?: object | null }} [meta]
 * @param {AbortSignal} [signal]
 */
export async function buildMidwayTraceFromExtract(extractDir, meta = {}, signal) {
  const builder = createMidwayTraceBuilder();
  const dir = join(extractDir, 'trace');
  await eachRow(join(dir, 'midway.jsonl'), (row) => builder.addMidwayRow(row), signal);
  // Require combat-log events (matching PvP buildTraceFromExtract) so an incomplete extract
  // never produces a cached trace with missing combat telemetry / false zero deaths.
  await eachRow(join(dir, 'events.jsonl'), (row) => builder.addEvent(row), signal);
  if (existsSync(join(dir, 'states.jsonl'))) {
    await eachRow(join(dir, 'states.jsonl'), (row) => builder.addState(row), signal);
  }
  const summary = readExtractorSummary(extractDir);
  const extraExtractor = {};
  if (Number.isInteger(summary?.trace_version) && meta?.extractor?.trace_version === undefined) {
    extraExtractor.trace_version = summary.trace_version;
  }
  if (summary?.midway && typeof summary.midway === 'object') {
    extraExtractor.midway_schema = summary.midway.schema ?? null;
  }
  const mergedMeta = Object.keys(extraExtractor).length > 0
    ? { ...meta, extractor: { ...(meta?.extractor ?? {}), ...extraExtractor } }
    : meta;
  return builder.finish(mergedMeta);
}

/** @param {string} extractDir  the extractor's output directory @param {{ match_id?: number | null, extractor?: object | null }} [meta] @param {AbortSignal} [signal] */
export async function buildTraceFromExtract(extractDir, meta = {}, signal) {
  const dir = join(extractDir, 'trace');
  if (existsSync(join(dir, 'midway.jsonl'))) {
    return buildMidwayTraceFromExtract(extractDir, meta, signal);
  }
  // Parsing needs the full frame assembler. Existing-trace queries, chat and
  // CLI tools don't. The worker and the DSH build both ship this sibling.
  const file = './traceAssembler.js';
  const { createTraceBuilder } = await import(file);
  const builder = createTraceBuilder();
  await eachRow(join(dir, 'states.jsonl'), (row) => builder.addState(row), signal);
  await eachRow(join(dir, 'events.jsonl'), (row, index) => builder.addEvent(row, index), signal);
  if (existsSync(join(dir, 'metadata.jsonl'))) await eachRow(join(dir, 'metadata.jsonl'), (row) => builder.addMetadata(row), signal);
  // Ward placements and removals (the extractor's own ward entity log): an extract without it leaves the trace without wards.
  if (existsSync(join(dir, 'wards-native.jsonl'))) await eachRow(join(dir, 'wards-native.jsonl'), (row) => builder.addWard(row), signal);
  // Optional Trace v5 live lane creep-wave fronts (`trace/waves.jsonl`): absent on v4 extracts.
  if (existsSync(join(dir, 'waves.jsonl'))) await eachRow(join(dir, 'waves.jsonl'), (row) => builder.addWave(row), signal);
  const summary = readExtractorSummary(extractDir);
  const extraExtractor = {};
  if (summary?.visibility_verified === true && meta?.extractor?.visibility_verified === undefined) {
    extraExtractor.visibility_verified = true;
  }
  if (Number.isInteger(summary?.trace_version) && meta?.extractor?.trace_version === undefined) {
    extraExtractor.trace_version = summary.trace_version;
  }
  const mergedMeta = Object.keys(extraExtractor).length > 0
    ? {
      ...meta,
      extractor: {
        ...(meta?.extractor ?? {}),
        ...extraExtractor,
      },
    }
    : meta;
  const trace = builder.finish(mergedMeta);
  // Keep unusually long games readable under the existing 32 MiB store limit.
  if (trace.frames && Buffer.byteLength(JSON.stringify(trace)) > 31 * 1024 * 1024) {
    for (const frame of trace.frames) frame.samples = null;
    if (Buffer.byteLength(JSON.stringify(trace)) > 31 * 1024 * 1024) delete trace.frames;
  }
  trace.build = TRACE_BUILD_VERSION;
  return trace;
}
