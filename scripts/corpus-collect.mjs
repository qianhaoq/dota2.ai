#!/usr/bin/env node
/**
 * Rate-limited, resumable, zero-LLM pro + high-rank replay corpus collector (#362).
 *
 *   node scripts/corpus-collect.mjs --out <dir>
 *     [--source mixed|pro|public] [--max 30] [--days 14] [--min-rank 60]
 *     [--patch 7.42] [--reserve 400]
 *     [--extract ~/.local/opt/dota-extract/dota-extract]
 *     [--gcs gs://<bucket>/agent/corpus/7.42]
 *     [--dry-run] [--json]
 *
 * Security & honesty invariants (AGENTS.md):
 * - Replay URLs are resolved strictly via `replayUrl` + `replayUrlIsFor`: only Valve / Perfect World
 *   official replay hosts matching the exact `match_id`, fetched with `redirect: 'manual'` (3xx refused).
 * - Raw `.dem.bz2` / `.dem` and extract directories are always deleted in `finally` to bound disk usage.
 * - Match metadata written to `<out>/matches/<id>.json` retains only factual game/hero fields (no PII).
 * - OpenDota rate-limit headers are tracked on every response; collection stops cleanly when
 *   `x-rate-limit-remaining-day <= --reserve`, saving `manifest.json` progress first.
 * - `STRATZ_API_TOKEN` (optional prefilter for public matches) is read from env and never printed or logged.
 */
import { execFile } from 'node:child_process';
import { createWriteStream, existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { gzipSync } from 'node:zlib';
import { MIN_BENCHMARK_SAMPLE, rankTierOfMatch } from '../lib/agent/benchmarks.js';
import { PATCH_NAMES, gamePatch } from '../lib/agent/patchData.js';
import { buildTraceFromExtract } from '../lib/agent/traceBuild.js';
import { replayUrlIsFor } from '../lib/agent/tracePipeline.js';
import { REPLAY_MAX_DEMO_BYTES, REPLAY_MAX_DOWNLOAD_BYTES, REPLAY_MAX_OUTPUT_BYTES } from '../lib/matchReview/replayIngest/capacity.js';
import { replayUrl } from '../lib/matchReview/replayIngest/discovery.js';
import { runExtractor } from '../lib/matchReview/replayIngest/extractor.js';
import { getStaticHero } from '../packages/review-engine/src/staticHeroes.js';

const execFileAsync = promisify(execFile);

export const COLLECT_MANIFEST_SCHEMA = 'dota2.ai/corpus-manifest@1';
export const DEFAULT_SOURCE = 'mixed';
export const DEFAULT_MAX = 30;
export const DEFAULT_DAYS = 14;
export const DEFAULT_MIN_RANK = 60;
export const DEFAULT_RESERVE = 400;
export const DEFAULT_EXTRACT_BIN = join(homedir(), '.local/opt/dota-extract/dota-extract');

export const RANKED_LOBBY = 7;
export const RANKED_ALL_PICK = 22;
export const TURBO_GAME_MODE = 23;
export const MIN_DURATION_SEC = 900;

const OPENDOTA_API_BASE = 'https://api.opendota.com/api';
const STRATZ_GRAPHQL_URL = 'https://api.stratz.com/graphql';
const ALLOWED_SOURCES = new Set(['mixed', 'pro', 'public']);
const PATCH_RE = /^\d+\.\d+[a-z]?$/i;
const GCS_PREFIX_RE = /^gs:\/\/[a-z0-9][a-z0-9._-]{1,62}(?:\/[A-Za-z0-9._/@-]+)*\/?$/i;
const SAFE_STRATZ_LEAVER = new Set(['NONE', 'DISCONNECTED']);

const USAGE = [
  'Usage: node scripts/corpus-collect.mjs --out <dir>',
  '  [--source mixed|pro|public] [--max 30] [--days 14] [--min-rank 60]',
  '  [--patch <name>] [--reserve 400] [--extract <path>] [--gcs gs://...]',
  '  [--dry-run] [--json]',
].join(' ');

function parseStrictInt(raw) {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) ? n : null;
}

/**
 * Parse and validate CLI arguments for `corpus-collect.mjs`.
 * Returns `null` on missing required flags, unknown flags, or invalid values.
 * @param {string[]} argv
 */
export function parseCollectArgs(argv) {
  if (!Array.isArray(argv)) return null;
  const opts = {
    out: null,
    source: DEFAULT_SOURCE,
    max: DEFAULT_MAX,
    days: DEFAULT_DAYS,
    minRank: DEFAULT_MIN_RANK,
    patch: null,
    reserve: DEFAULT_RESERVE,
    extract: DEFAULT_EXTRACT_BIN,
    gcs: null,
    dryRun: false,
    json: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--dry-run') {
      opts.dryRun = true;
    } else if (a === '--json') {
      opts.json = true;
    } else if (a === '--out' || a === '--extract') {
      const v = argv[i += 1];
      if (!v || v.startsWith('--')) return null;
      opts[a.slice(2)] = v;
    } else if (a === '--source') {
      const v = argv[i += 1];
      if (!v || !ALLOWED_SOURCES.has(v)) return null;
      opts.source = v;
    } else if (a === '--max') {
      const n = parseStrictInt(argv[i += 1]);
      if (n == null || n < 1) return null;
      opts.max = n;
    } else if (a === '--days') {
      const n = parseStrictInt(argv[i += 1]);
      if (n == null || n < 1) return null;
      opts.days = n;
    } else if (a === '--min-rank') {
      const n = parseStrictInt(argv[i += 1]);
      if (n == null || n < 0 || n > 100) return null;
      opts.minRank = n;
    } else if (a === '--reserve') {
      const n = parseStrictInt(argv[i += 1]);
      if (n == null || n < 0) return null;
      opts.reserve = n;
    } else if (a === '--patch') {
      const v = argv[i += 1];
      if (!v || !PATCH_RE.test(v)) return null;
      opts.patch = v.toLowerCase();
    } else if (a === '--gcs') {
      const v = argv[i += 1];
      if (!v || !GCS_PREFIX_RE.test(v)) return null;
      opts.gcs = v.replace(/\/+$/, '');
    } else {
      return null;
    }
  }

  if (!opts.out) return null;
  return opts;
}

function parseHeaderInt(raw) {
  if (raw == null) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  const n = Number(trimmed);
  return Number.isFinite(n) ? Math.floor(n) : null;
}

function readHeaderCaseInsensitive(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === 'function') return headers.get(name);
  if (typeof headers === 'object') {
    const target = name.toLowerCase();
    for (const [k, v] of Object.entries(headers)) {
      if (k.toLowerCase() === target) return v;
    }
  }
  return null;
}

/**
 * Parse OpenDota rate-limit headers into `{ minute, day }`.
 * Absent or non-numeric headers stay `null`, never `0` ("Unknown is not false").
 * @param {Headers | Record<string, any> | null | undefined} headers
 */
export function parseRateLimitHeaders(headers) {
  return {
    minute: parseHeaderInt(readHeaderCaseInsensitive(headers, 'x-rate-limit-remaining-minute')),
    day: parseHeaderInt(readHeaderCaseInsensitive(headers, 'x-rate-limit-remaining-day')),
  };
}

function emptyManifest() {
  return {
    schema: COLLECT_MANIFEST_SCHEMA,
    updated_at: null,
    collected: {},
    skipped: {},
    hero_counts: {},
  };
}

function recomputeHeroCounts(collected) {
  /** @type {Record<string, number>} */
  const counts = {};
  for (const entry of Object.values(collected ?? {})) {
    if (!Array.isArray(entry?.heroes)) continue;
    for (const h of entry.heroes) {
      if (typeof h === 'string' && h) counts[h] = (counts[h] ?? 0) + 1;
    }
  }
  return counts;
}

/**
 * Read `<out>/manifest.json` if it exists; returns an empty manifest on ENOENT.
 * @param {string} filePath
 * @returns {Promise<{ schema: string, updated_at: string | null, collected: Record<string, any>, skipped: Record<string, any>, hero_counts: Record<string, number>, gcs_manifest_synced?: boolean }>}
 */
export async function readManifest(filePath) {
  let raw;
  try {
    raw = await readFile(filePath, 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT') return emptyManifest();
    throw err;
  }
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Invalid manifest JSON at ${filePath}`);
  }
  const collected = parsed.collected && typeof parsed.collected === 'object' && !Array.isArray(parsed.collected)
    ? { ...parsed.collected }
    : {};
  const skipped = parsed.skipped && typeof parsed.skipped === 'object' && !Array.isArray(parsed.skipped)
    ? { ...parsed.skipped }
    : {};
  const heroCounts = parsed.hero_counts && typeof parsed.hero_counts === 'object' && !Array.isArray(parsed.hero_counts) && Object.keys(parsed.hero_counts).length > 0
    ? { ...parsed.hero_counts }
    : recomputeHeroCounts(collected);
  return {
    schema: COLLECT_MANIFEST_SCHEMA,
    updated_at: typeof parsed.updated_at === 'string' ? parsed.updated_at : null,
    collected,
    skipped,
    hero_counts: heroCounts,
    ...(typeof parsed.gcs_manifest_synced === 'boolean' ? { gcs_manifest_synced: parsed.gcs_manifest_synced } : {}),
  };
}

async function writeFileAtomic(filePath, content) {
  await mkdir(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
  try {
    await writeFile(tmpPath, content);
    await rename(tmpPath, filePath);
  } catch (err) {
    await rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  }
}

/**
 * Atomically persist `<out>/manifest.json`.
 * @param {string} filePath
 * @param {any} manifest
 */
export async function writeManifest(filePath, manifest) {
  const normalized = {
    schema: COLLECT_MANIFEST_SCHEMA,
    updated_at: new Date().toISOString(),
    collected: manifest?.collected ?? {},
    skipped: manifest?.skipped ?? {},
    hero_counts: manifest?.hero_counts ?? recomputeHeroCounts(manifest?.collected),
    ...(typeof manifest?.gcs_manifest_synced === 'boolean' ? { gcs_manifest_synced: manifest.gcs_manifest_synced } : {}),
  };
  await writeFileAtomic(filePath, `${JSON.stringify(normalized, null, 2)}\n`);
  return normalized;
}

function isProcessedId(matchId, seenIds, manifest) {
  const key = String(matchId);
  const num = Number(matchId);
  if (seenIds) {
    if (seenIds instanceof Set) {
      if (seenIds.has(key) || seenIds.has(num)) return true;
    } else if (Array.isArray(seenIds)) {
      if (seenIds.some((id) => String(id) === key)) return true;
    } else if (typeof seenIds === 'object') {
      if (Object.hasOwn(seenIds.collected ?? {}, key) || Object.hasOwn(seenIds.skipped ?? {}, key)) return true;
      if (Object.hasOwn(seenIds, key)) return true;
    }
  }
  if (manifest && typeof manifest === 'object') {
    if (Object.hasOwn(manifest.collected ?? {}, key) || Object.hasOwn(manifest.skipped ?? {}, key)) return true;
  }
  return false;
}

function matchesPatchFilter(matchId, match, wantedPatch) {
  if (!wantedPatch) return { ok: true };
  const target = String(wantedPatch).trim().toLowerCase();
  const g = gamePatch(matchId, match);
  if (g.release == null && g.id == null) return { ok: false, reason: 'unknown_patch' };
  const wantsLetterRelease = /[a-z]$/i.test(target);
  if (wantsLetterRelease) {
    if (!g.exact || String(g.release ?? '').toLowerCase() !== target) {
      return { ok: false, reason: 'wrong_patch' };
    }
    return { ok: true };
  }
  const major = g.release
    ? String(g.release).replace(/[a-z]$/i, '').toLowerCase()
    : (g.id != null && PATCH_NAMES[g.id] ? PATCH_NAMES[g.id].toLowerCase() : null);
  if (!major) return { ok: false, reason: 'unknown_patch' };
  if (major !== target) return { ok: false, reason: 'wrong_patch' };
  return { ok: true };
}

/**
 * Filter one candidate match (from OpenDota discovery or full `/matches/{id}` payload).
 * Returns `{ ok: true }` or `{ ok: false, reason }`.
 *
 * @param {any} match
 * @param {{
 *   source?: 'pro' | 'public',
 *   days?: number,
 *   minRank?: number,
 *   patch?: string | null,
 *   nowSec?: number,
 *   seenIds?: Set<string | number> | Array<string | number> | Record<string, any> | null,
 *   manifest?: any,
 *   requireFullPlayers?: boolean,
 * }} [opts]
 */
export function filterCandidateMatch(match, opts = {}) {
  if (!match || typeof match !== 'object') return { ok: false, reason: 'invalid_match' };
  const matchId = Number(match.match_id);
  if (!Number.isSafeInteger(matchId) || matchId <= 0) return { ok: false, reason: 'invalid_match_id' };

  const source = opts.source ?? (match.source === 'pro' ? 'pro' : 'public');
  const days = Number.isInteger(opts.days) && opts.days > 0 ? opts.days : DEFAULT_DAYS;
  const minRank = Number.isInteger(opts.minRank) && opts.minRank >= 0 ? opts.minRank : DEFAULT_MIN_RANK;
  const patch = opts.patch ?? null;
  const nowSec = Number.isFinite(opts.nowSec) ? opts.nowSec : Math.floor(Date.now() / 1000);
  const requireFullPlayers = Boolean(opts.requireFullPlayers);

  if (isProcessedId(matchId, opts.seenIds, opts.manifest)) {
    return { ok: false, reason: 'already_processed' };
  }

  if (!Number.isFinite(match.start_time) || match.start_time <= 0) {
    return { ok: false, reason: 'missing_start_time' };
  }
  const cutoffSec = nowSec - days * 86_400;
  if (match.start_time < cutoffSec) {
    return { ok: false, reason: 'too_old' };
  }

  if (!Number.isFinite(match.duration) || match.duration < MIN_DURATION_SEC) {
    return { ok: false, reason: 'under_15_minutes' };
  }

  if (match.game_mode === TURBO_GAME_MODE) {
    return { ok: false, reason: 'turbo' };
  }

  if (source === 'public') {
    if (match.lobby_type !== RANKED_LOBBY) {
      return { ok: false, reason: 'not_ranked' };
    }
    if (match.game_mode !== RANKED_ALL_PICK) {
      return { ok: false, reason: 'not_ranked_all_pick' };
    }
    if (minRank > 0) {
      const rank = rankTierOfMatch(match);
      if (rank == null) return { ok: false, reason: 'unknown_rank' };
      if (rank < minRank) return { ok: false, reason: 'below_min_rank' };
    }
  }

  if (match.human_players != null && match.human_players !== 10) {
    return { ok: false, reason: 'not_ten_players' };
  }

  if (Array.isArray(match.players)) {
    if (match.players.length !== 10) {
      return { ok: false, reason: 'not_ten_players' };
    }
    if (match.players.some((p) => Number.isFinite(p?.leaver_status) && p.leaver_status > 1)) {
      return { ok: false, reason: 'has_leaver' };
    }
    if (requireFullPlayers && typeof match.radiant_win !== 'boolean') {
      return { ok: false, reason: 'no_result' };
    }
  } else if (requireFullPlayers) {
    return { ok: false, reason: 'not_ten_players' };
  }

  if (patch) {
    const patchCheck = matchesPatchFilter(matchId, match, patch);
    if (!patchCheck.ok) return patchCheck;
  }

  return { ok: true };
}

function parseHeroIdList(val) {
  if (Array.isArray(val)) return val.map(Number).filter((n) => Number.isInteger(n) && n > 0);
  if (typeof val === 'string' && val.trim()) {
    return val.split(',').map((s) => Number(s.trim())).filter((n) => Number.isInteger(n) && n > 0);
  }
  return [];
}

function heroKeysOfCandidate(cand) {
  const keys = [];
  const seen = new Set();
  const addId = (id) => {
    const slug = getStaticHero(id)?.internalSlug;
    if (slug && !seen.has(slug)) {
      seen.add(slug);
      keys.push(slug);
    }
  };
  for (const id of parseHeroIdList(cand?.hero_ids)) addId(id);
  for (const id of parseHeroIdList(cand?.radiant_team)) addId(id);
  for (const id of parseHeroIdList(cand?.dire_team)) addId(id);
  if (Array.isArray(cand?.players)) {
    for (const p of cand.players) if (Number.isInteger(p?.hero_id)) addId(p.hero_id);
  }
  if (Array.isArray(cand?.heroes)) {
    for (const h of cand.heroes) {
      const slug = typeof h === 'string' ? h : h?.key;
      if (typeof slug === 'string' && slug && !seen.has(slug)) {
        seen.add(slug);
        keys.push(slug);
      }
    }
  }
  return keys;
}

function heroCoverageDeficitScore(heroKeys, counts, minSample) {
  let score = 0;
  for (const h of heroKeys) {
    const have = counts[h] ?? 0;
    if (have < minSample) score += minSample - have;
  }
  return score;
}

/**
 * Select and order the next candidate matches to collect.
 * In `mixed` mode balances `pro` and `public` sources while favoring candidates whose heroes
 * are still below `MIN_BENCHMARK_SAMPLE` (30) in `heroCounts`.
 *
 * @param {any[]} candidates
 * @param {{
 *   max?: number,
 *   source?: 'mixed' | 'pro' | 'public',
 *   heroCounts?: Record<string, number>,
 *   minBenchmarkSample?: number,
 *   existingSourceCounts?: { pro?: number, public?: number },
 *   seenIds?: Set<string | number> | Array<string | number> | Record<string, any> | null,
 * }} [opts]
 */
export function pickNextCandidates(candidates, opts = {}) {
  const list = Array.isArray(candidates) ? candidates : [];
  const max = Number.isInteger(opts.max) && opts.max > 0 ? opts.max : DEFAULT_MAX;
  const sourceMode = ALLOWED_SOURCES.has(opts.source) ? opts.source : DEFAULT_SOURCE;
  const minSample = Number.isInteger(opts.minBenchmarkSample) && opts.minBenchmarkSample > 0
    ? opts.minBenchmarkSample
    : MIN_BENCHMARK_SAMPLE;
  const projectedCounts = { ...(opts.heroCounts ?? {}) };

  const dedup = new Map();
  for (const c of list) {
    const id = Number(c?.match_id);
    if (!Number.isSafeInteger(id) || id <= 0) continue;
    if (isProcessedId(id, opts.seenIds, null)) continue;
    const src = c.source === 'pro' ? 'pro' : 'public';
    if (sourceMode !== 'mixed' && src !== sourceMode) continue;
    const key = String(id);
    if (!dedup.has(key)) {
      dedup.set(key, {
        ...c,
        match_id: id,
        source: src,
        _heroKeys: heroKeysOfCandidate(c),
      });
    }
  }

  const pools = {
    pro: [],
    public: [],
  };
  for (const item of dedup.values()) pools[item.source].push(item);

  const sourceTotals = {
    pro: Number.isInteger(opts.existingSourceCounts?.pro) ? opts.existingSourceCounts.pro : 0,
    public: Number.isInteger(opts.existingSourceCounts?.public) ? opts.existingSourceCounts.public : 0,
  };

  const popBest = (pool) => {
    if (!pool.length) return null;
    let bestIdx = 0;
    let bestScore = -1;
    for (let i = 0; i < pool.length; i += 1) {
      const cand = pool[i];
      const score = heroCoverageDeficitScore(cand._heroKeys, projectedCounts, minSample);
      if (i === 0) {
        bestIdx = 0;
        bestScore = score;
        continue;
      }
      const best = pool[bestIdx];
      const better = score > bestScore
        || (score === bestScore && (cand.avg_rank_tier ?? -1) > (best.avg_rank_tier ?? -1))
        || (score === bestScore
          && (cand.avg_rank_tier ?? -1) === (best.avg_rank_tier ?? -1)
          && (cand.start_time ?? 0) > (best.start_time ?? 0))
        || (score === bestScore
          && (cand.avg_rank_tier ?? -1) === (best.avg_rank_tier ?? -1)
          && (cand.start_time ?? 0) === (best.start_time ?? 0)
          && cand.match_id > best.match_id);
      if (better) {
        bestIdx = i;
        bestScore = score;
      }
    }
    const [picked] = pool.splice(bestIdx, 1);
    for (const h of picked._heroKeys) projectedCounts[h] = (projectedCounts[h] ?? 0) + 1;
    sourceTotals[picked.source] += 1;
    const { _heroKeys, ...clean } = picked;
    return clean;
  };

  const selected = [];
  while (selected.length < max && (pools.pro.length > 0 || pools.public.length > 0)) {
    let nextPoolKey;
    if (sourceMode !== 'mixed') {
      nextPoolKey = sourceMode;
    } else if (pools.pro.length > 0 && pools.public.length > 0) {
      nextPoolKey = sourceTotals.pro <= sourceTotals.public ? 'pro' : 'public';
    } else {
      nextPoolKey = pools.pro.length > 0 ? 'pro' : 'public';
    }
    const picked = popBest(pools[nextPoolKey]);
    if (!picked) break;
    selected.push(picked);
  }
  return selected;
}

const posInt = (v) => (Number.isInteger(v) && v > 0 ? v : null);
const nonNegInt = (v) => (Number.isInteger(v) && v >= 0 ? v : null);
const intOrNull = (v) => (Number.isInteger(v) ? v : null);
const nonNegNum = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? (Object.is(v, -0) ? 0 : v) : null);
const numSeries = (v) => (Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'number' && Number.isFinite(x)) ? v : null);
const posIntSeries = (v) => (Array.isArray(v) && v.length > 0 && v.every((x) => Number.isInteger(x) && x > 0) ? v : null);
const bitFlag = (v) => (v === 1 || v === true ? 1 : v === 0 || v === false ? 0 : null);

function sanitizePicksBans(raw) {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const cleaned = [];
  for (const row of raw) {
    if (!row || typeof row !== 'object') continue;
    if (typeof row.is_pick !== 'boolean') continue;
    const heroId = posInt(row.hero_id);
    const team = nonNegInt(row.team);
    const order = nonNegInt(row.order);
    if (heroId == null || team == null || order == null) continue;
    cleaned.push({ is_pick: row.is_pick, hero_id: heroId, team, order });
  }
  return cleaned.length > 0 ? cleaned : null;
}

/**
 * Strip raw OpenDota match JSON down to compact factual metadata with ZERO PII.
 * Keeps match-level game/draft/advantage fields (`match_id`, `patch`, `start_time`, `duration`,
 * `radiant_win`, `avg_rank_tier`, `lobby_type`, `game_mode`, `source`, `radiant_gold_adv`,
 * `radiant_xp_adv`, `picks_bans`) and per-player objective hero/facet/laning/build/skill/macro
 * fields. Missing or unparsed fields always remain `null` (Unknown is not false), and all player
 * identity/chat fields (`account_id`, `personaname`, `name`, `chat`, etc.) are strictly omitted.
 *
 * @param {any} rawMatch
 * @param {'pro' | 'public' | null} [source]
 */
export function extractMatchMetadata(rawMatch, source = null) {
  const m = rawMatch && typeof rawMatch === 'object' ? rawMatch : {};
  const src = source === 'pro' || source === 'public'
    ? source
    : (m.source === 'pro' || m.source === 'public' ? m.source : null);
  const matchId = Number.isSafeInteger(Number(m.match_id)) && Number(m.match_id) > 0 ? Number(m.match_id) : null;
  const players = Array.isArray(m.players)
    ? m.players.map((p) => ({
      hero_id: posInt(p?.hero_id),
      player_slot: nonNegInt(p?.player_slot),
      hero_variant: posInt(p?.hero_variant),
      rank_tier: Number.isFinite(p?.rank_tier) && p.rank_tier > 0 ? p.rank_tier : null,
      lane: posInt(p?.lane),
      lane_role: posInt(p?.lane_role),
      is_roaming: typeof p?.is_roaming === 'boolean' ? p.is_roaming : null,
      lane_efficiency_pct: nonNegNum(p?.lane_efficiency_pct),
      lh_t: numSeries(p?.lh_t),
      dn_t: numSeries(p?.dn_t),
      gold_t: numSeries(p?.gold_t),
      xp_t: numSeries(p?.xp_t),
      ability_upgrades_arr: posIntSeries(p?.ability_upgrades_arr),
      item_0: nonNegInt(p?.item_0),
      item_1: nonNegInt(p?.item_1),
      item_2: nonNegInt(p?.item_2),
      item_3: nonNegInt(p?.item_3),
      item_4: nonNegInt(p?.item_4),
      item_5: nonNegInt(p?.item_5),
      backpack_0: nonNegInt(p?.backpack_0),
      backpack_1: nonNegInt(p?.backpack_1),
      backpack_2: nonNegInt(p?.backpack_2),
      item_neutral: nonNegInt(p?.item_neutral),
      item_neutral2: nonNegInt(p?.item_neutral2),
      aghanims_scepter: bitFlag(p?.aghanims_scepter),
      aghanims_shard: bitFlag(p?.aghanims_shard),
      moonshard: bitFlag(p?.moonshard),
      kills: nonNegInt(p?.kills),
      deaths: nonNegInt(p?.deaths),
      assists: nonNegInt(p?.assists),
      last_hits: nonNegInt(p?.last_hits),
      denies: nonNegInt(p?.denies),
      level: posInt(p?.level),
      net_worth: nonNegNum(p?.net_worth),
      gold_per_min: nonNegNum(p?.gold_per_min),
      xp_per_min: nonNegNum(p?.xp_per_min),
      hero_damage: nonNegNum(p?.hero_damage),
      tower_damage: nonNegNum(p?.tower_damage),
      hero_healing: nonNegNum(p?.hero_healing),
      stuns: nonNegNum(p?.stuns),
      camps_stacked: nonNegInt(p?.camps_stacked),
      obs_placed: nonNegInt(p?.obs_placed),
      sen_placed: nonNegInt(p?.sen_placed),
      observer_kills: nonNegInt(p?.observer_kills),
      sentry_kills: nonNegInt(p?.sentry_kills),
      rune_pickups: nonNegInt(p?.rune_pickups),
      courier_kills: nonNegInt(p?.courier_kills),
      neutral_kills: nonNegInt(p?.neutral_kills),
      ancient_kills: nonNegInt(p?.ancient_kills),
      teamfight_participation: nonNegNum(p?.teamfight_participation),
      purchase_tpscroll: nonNegInt(p?.purchase_tpscroll) ?? nonNegInt(p?.purchase?.tpscroll),
    }))
    : [];

  return {
    match_id: matchId,
    patch: intOrNull(m.patch),
    start_time: Number.isFinite(m.start_time) && m.start_time > 0 ? m.start_time : null,
    duration: Number.isFinite(m.duration) && m.duration >= 0 ? m.duration : null,
    radiant_win: typeof m.radiant_win === 'boolean' ? m.radiant_win : null,
    avg_rank_tier: rankTierOfMatch(m),
    lobby_type: intOrNull(m.lobby_type),
    game_mode: intOrNull(m.game_mode),
    source: src,
    radiant_gold_adv: numSeries(m.radiant_gold_adv),
    radiant_xp_adv: numSeries(m.radiant_xp_adv),
    picks_bans: sanitizePicksBans(m.picks_bans),
    players,
  };
}

/** Optional STRATZ GraphQL prefilter for public match IDs. Token is NEVER logged or persisted. */
async function prefilterPublicIdsWithStratz(ids, token, { fetchImpl, sleepImpl, signal }) {
  if (!token || !ids.length) return null;
  const keep = [];
  for (let i = 0; i < ids.length; i += 50) {
    const part = ids.slice(i, i + 50);
    const query = `{ ${part.map((id, k) => `m${k}: match(id: ${Number(id)}) { id lobbyType gameMode durationSeconds players { leaverStatus } }`).join(' ')} }`;
    let body = null;
    for (let attempt = 0; attempt < 3 && !body; attempt += 1) {
      try {
        const reqSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(40_000)]) : AbortSignal.timeout(40_000);
        const res = await fetchImpl(STRATZ_GRAPHQL_URL, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${token}`,
            'user-agent': 'STRATZ_API',
          },
          body: JSON.stringify({ query }),
          signal: reqSignal,
        });
        if (res.status === 401 || res.status === 403) return null;
        if (res.ok) body = await res.json();
        else await sleepImpl(2000 * (attempt + 1));
      } catch {
        await sleepImpl(2000 * (attempt + 1));
      }
    }
    if (!body?.data) return null;
    for (let k = 0; k < part.length; k += 1) {
      const id = Number(part[k]);
      const m = body.data[`m${k}`];
      // Unknown is not false: STRATZ indexing lag or partial GraphQL failure returns null aliases;
      // preserve candidates whose STRATZ metadata is unavailable so OpenDota can still validate them.
      if (!m) {
        keep.push(id);
        continue;
      }
      if (m.lobbyType != null && m.lobbyType !== 'RANKED') continue;
      if (m.gameMode != null && m.gameMode !== 'ALL_PICK_RANKED') continue;
      if (m.durationSeconds != null && !(m.durationSeconds >= MIN_DURATION_SEC)) continue;
      const players = Array.isArray(m.players) ? m.players : [];
      const hasLeaver = players.some((p) => p?.leaverStatus && !SAFE_STRATZ_LEAVER.has(String(p.leaverStatus).toUpperCase()));
      if (!hasLeaver) keep.push(Number(m.id ?? id));
    }
    if (i + 50 < ids.length) await sleepImpl(400);
  }
  return keep;
}

async function downloadReplayFile(url, destPath, { fetchImpl, maxDownloadBytes, signal }) {
  let res;
  try {
    const reqSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(180_000)]) : AbortSignal.timeout(180_000);
    res = await fetchImpl(url, { redirect: 'manual', signal: reqSignal });
  } catch (err) {
    return { ok: false, reason: 'download_failed', detail: err?.name ?? 'fetch_error' };
  }

  if (res.status >= 300 && res.status < 400) {
    await res.body?.cancel?.().catch(() => {});
    return { ok: false, reason: 'redirect_refused', detail: `http_${res.status}` };
  }
  if (res.status === 404 || res.status === 410) {
    await res.body?.cancel?.().catch(() => {});
    return { ok: false, reason: 'replay_expired', detail: `http_${res.status}` };
  }
  if (res.status !== 200) {
    await res.body?.cancel?.().catch(() => {});
    return { ok: false, reason: 'download_failed', detail: `http_${res.status}` };
  }

  try {
    let bytes = 0;
    if (res.body && typeof res.body.getReader === 'function') {
      const cap = new Transform({
        transform(chunk, _enc, cb) {
          bytes += chunk.length;
          if (bytes > maxDownloadBytes) {
            cb(Object.assign(new Error('too_large'), { code: 'too_large' }));
          } else {
            cb(null, chunk);
          }
        },
      });
      await pipeline(Readable.fromWeb(res.body), cap, createWriteStream(destPath), { signal });
    } else if (typeof res.arrayBuffer === 'function') {
      const buf = Buffer.from(await res.arrayBuffer());
      bytes = buf.length;
      if (bytes > maxDownloadBytes) return { ok: false, reason: 'too_large', detail: 'max_download_bytes' };
      await writeFile(destPath, buf);
    } else {
      return { ok: false, reason: 'download_failed', detail: 'no_response_body' };
    }

    if (bytes === 0) return { ok: false, reason: 'download_failed', detail: 'empty_body' };
    return { ok: true, bytes };
  } catch (err) {
    if (err?.code === 'too_large') return { ok: false, reason: 'too_large', detail: 'max_download_bytes' };
    return { ok: false, reason: 'download_failed', detail: err?.code ?? err?.name ?? 'stream_error' };
  }
}

async function defaultGcsCopy(localPath, remoteUrl) {
  await execFileAsync('gcloud', ['storage', 'cp', '-q', localPath, remoteUrl]);
}

/**
 * Run the corpus collector pipeline (or `--dry-run` candidate discovery).
 * All network/FS/process side effects are injectable via `deps` for pure offline unit testing.
 *
 * @param {{
 *   out: string,
 *   source?: 'mixed' | 'pro' | 'public',
 *   max?: number,
 *   days?: number,
 *   minRank?: number,
 *   patch?: string | null,
 *   reserve?: number,
 *   extract?: string,
 *   gcs?: string | null,
 *   dryRun?: boolean,
 *   json?: boolean,
 * }} options
 * @param {{
 *   fetchImpl?: typeof fetch,
 *   extractImpl?: (ctx: { demoPath: string, extractDir: string, matchId: number, extractBin: string, signal?: AbortSignal }) => Promise<any>,
 *   buildTraceImpl?: typeof buildTraceFromExtract,
 *   gcsCopyImpl?: (localPath: string, remoteUrl: string) => Promise<void>,
 *   sleepImpl?: (ms: number) => Promise<void>,
 *   now?: () => number,
 *   workRoot?: string,
 *   paceMs?: number,
 *   maxDiscoveryPages?: number,
 *   candidates?: any[],
 *   qualifySeats?: (ctx: { rawMatch: any, compactMatch: any, openDotaGet: Function, quota: object }) => Promise<boolean>,
 *   maxDownloadBytes?: number,
 *   stratzToken?: string | null,
 *   signal?: AbortSignal,
 *   log?: (msg: string) => void,
 * }} [deps]
 */
export async function runCorpusCollect(options, deps = {}) {
  const out = options.out;
  const source = options.source ?? DEFAULT_SOURCE;
  const max = options.max ?? DEFAULT_MAX;
  const days = options.days ?? DEFAULT_DAYS;
  const minRank = options.minRank ?? DEFAULT_MIN_RANK;
  const patch = options.patch ?? null;
  const reserve = options.reserve ?? DEFAULT_RESERVE;
  const extractBin = options.extract ?? DEFAULT_EXTRACT_BIN;
  const gcs = options.gcs ?? null;
  const dryRun = Boolean(options.dryRun);

  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  const sleepImpl = deps.sleepImpl ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const now = deps.now ?? (() => Date.now());
  const workRoot = deps.workRoot ?? tmpdir();
  const paceMs = Number.isFinite(deps.paceMs) && deps.paceMs >= 0 ? deps.paceMs : 1100;
  const maxDiscoveryPages = Number.isInteger(deps.maxDiscoveryPages) && deps.maxDiscoveryPages > 0
    ? deps.maxDiscoveryPages
    : (dryRun ? 2 : 5);
  const maxDownloadBytes = Number.isFinite(deps.maxDownloadBytes) && deps.maxDownloadBytes > 0
    ? deps.maxDownloadBytes
    : REPLAY_MAX_DOWNLOAD_BYTES;
  const stratzToken = deps.stratzToken !== undefined ? deps.stratzToken : (process.env.STRATZ_API_TOKEN || null);
  const signal = deps.signal;
  const log = deps.log ?? (() => {});
  const gcsCopyImpl = deps.gcsCopyImpl ?? defaultGcsCopy;
  const buildTraceImpl = deps.buildTraceImpl ?? buildTraceFromExtract;
  const extractImpl = deps.extractImpl ?? (({ demoPath, extractDir, extractBin: bin, signal: sig }) => (
    runExtractor(
      bin,
      [demoPath, extractDir, '--max-bytes', String(REPLAY_MAX_DEMO_BYTES), '--max-output-bytes', String(REPLAY_MAX_OUTPUT_BYTES), '--quiet'],
      sig ?? AbortSignal.timeout(360_000),
    )
  ));

  const manifestPath = join(out, 'manifest.json');
  const tracesDir = join(out, 'traces');
  const matchesDir = join(out, 'matches');
  const manifest = await readManifest(manifestPath);

  const nowSec = Math.floor(now() / 1000);
  const cutoffSec = nowSec - days * 86_400;
  /** @type {{ minute: number | null, day: number | null }} */
  const quota = { minute: null, day: null };
  /** @type {string | null} */
  let stoppedReason = null;

  const isQuotaLow = () => quota.day != null && quota.day <= reserve;

  const openDotaGet = async (apiPath) => {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      if (isQuotaLow()) {
        stoppedReason = 'quota_reserve';
        return { status: 'quota_reserve', data: null };
      }
      if (quota.minute != null && quota.minute <= 2) {
        await sleepImpl(20_000);
      }
      let res;
      try {
        const reqSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(40_000)]) : AbortSignal.timeout(40_000);
        res = await fetchImpl(`${OPENDOTA_API_BASE}${apiPath}`, {
          headers: { accept: 'application/json' },
          signal: reqSignal,
        });
      } catch {
        await sleepImpl(2000 * (attempt + 1));
        continue;
      }
      const rl = parseRateLimitHeaders(res.headers);
      if (rl.minute != null) quota.minute = rl.minute;
      if (rl.day != null) quota.day = rl.day;

      if (res.status === 429) {
        if (isQuotaLow()) {
          stoppedReason = 'quota_reserve';
          return { status: 'quota_reserve', data: null };
        }
        await sleepImpl(30_000);
        continue;
      }
      if (res.status === 404) return { status: 'not_found', data: null };
      if (!res.ok) {
        await sleepImpl(2000 * (attempt + 1));
        continue;
      }
      try {
        const data = await res.json();
        return { status: 'ok', data };
      } catch {
        return { status: 'bad_json', data: null };
      }
    }
    return { status: 'error', data: null };
  };

  const existingSourceCounts = { pro: 0, public: 0 };
  for (const entry of Object.values(manifest.collected)) {
    if (entry?.source === 'pro') existingSourceCounts.pro += 1;
    else if (entry?.source === 'public') existingSourceCounts.public += 1;
  }

  const seenIds = new Set([
    ...Object.keys(manifest.collected),
    ...Object.keys(manifest.skipped),
  ]);

  const discovered = [];
  /** @type {Record<string, number>} */
  const discoveryFilterCounts = {};
  const targetPoolPerSource = dryRun ? max : Math.max(max * 3, max + 10);

  const discoverFromEndpoint = async (srcKind) => {
    let cursor = null;
    let keptForSource = 0;
    for (let page = 0; page < maxDiscoveryPages; page += 1) {
      if (isQuotaLow()) {
        stoppedReason = 'quota_reserve';
        break;
      }
      const qs = new URLSearchParams();
      if (srcKind === 'public' && minRank > 0) qs.set('min_rank', String(minRank));
      if (cursor != null) qs.set('less_than_match_id', String(cursor));
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      const path = srcKind === 'pro' ? `/proMatches${suffix}` : `/publicMatches${suffix}`;
      const resp = await openDotaGet(path);
      if (resp.status === 'quota_reserve') break;
      if (resp.status !== 'ok' || !Array.isArray(resp.data) || resp.data.length === 0) break;

      let minId = Infinity;
      let allTooOld = true;
      for (const item of resp.data) {
        const id = Number(item?.match_id);
        if (Number.isSafeInteger(id) && id > 0 && id < minId) minId = id;
        if (Number.isFinite(item?.start_time) && item.start_time >= cutoffSec) allTooOld = false;
        const tagged = { ...item, source: srcKind };
        const check = filterCandidateMatch(tagged, {
          source: srcKind,
          days,
          minRank,
          patch,
          nowSec,
          seenIds,
        });
        if (check.ok) {
          discovered.push(tagged);
          keptForSource += 1;
        } else {
          discoveryFilterCounts[check.reason] = (discoveryFilterCounts[check.reason] ?? 0) + 1;
        }
      }

      if (isQuotaLow()) {
        stoppedReason = 'quota_reserve';
        break;
      }
      if (keptForSource >= targetPoolPerSource || allTooOld || !Number.isFinite(minId) || minId === cursor) break;
      cursor = minId;
    }
  };

  // A targeted offline study may have already selected match IDs from Explorer.
  // Treat these only as hints. Still resolve, check and download each match here.
  if (deps.candidates) {
    for (const row of deps.candidates) {
      if (!['public', 'pro'].includes(row?.source) || (source !== 'mixed' && row.source !== source)) continue;
      if (filterCandidateMatch(row, { source: row.source, days, minRank, patch, nowSec, seenIds }).ok) discovered.push(row);
    }
  } else {
    if (source === 'pro' || source === 'mixed') await discoverFromEndpoint('pro');
    if (!stoppedReason && (source === 'public' || source === 'mixed')) await discoverFromEndpoint('public');
  }

  // Optional STRATZ prefilter on public candidates (never logs or exposes token).
  let filteredDiscovered = discovered;
  if (stratzToken && !dryRun && !stoppedReason) {
    const publicCands = discovered.filter((c) => c.source === 'public');
    if (publicCands.length > 0) {
      const keepIds = await prefilterPublicIdsWithStratz(
        publicCands.map((c) => c.match_id),
        stratzToken,
        { fetchImpl, sleepImpl, signal },
      );
      if (Array.isArray(keepIds)) {
        const keepSet = new Set(keepIds);
        filteredDiscovered = discovered.filter((c) => {
          if (c.source !== 'public') return true;
          if (keepSet.has(Number(c.match_id))) return true;
          discoveryFilterCounts.stratz_prefilter_rejected = (discoveryFilterCounts.stratz_prefilter_rejected ?? 0) + 1;
          return false;
        });
      }
    }
  }

  const queueLimit = dryRun ? max : Math.max(max * 3, max + 10);
  const picked = pickNextCandidates(filteredDiscovered, {
    max: queueLimit,
    source,
    heroCounts: manifest.hero_counts,
    minBenchmarkSample: MIN_BENCHMARK_SAMPLE,
    existingSourceCounts,
    seenIds,
  });

  if (dryRun) {
    return {
      dry_run: /** @type {const} */ (true),
      out,
      source,
      max,
      days,
      min_rank: minRank,
      patch,
      reserve,
      quota,
      existing_collected: Object.keys(manifest.collected).length,
      existing_skipped: Object.keys(manifest.skipped).length,
      candidates_discovered: filteredDiscovered.length,
      candidates_selected: picked.length,
      discovery_filtered: discoveryFilterCounts,
      stopped_reason: stoppedReason,
      candidates: picked.map((c) => ({
        match_id: c.match_id,
        source: c.source,
        start_time: c.start_time ?? null,
        duration: c.duration ?? null,
        avg_rank_tier: rankTierOfMatch(c),
        heroes: heroKeysOfCandidate(c),
      })),
    };
  }

  // Real collection run
  await mkdir(tracesDir, { recursive: true });
  await mkdir(matchesDir, { recursive: true });

  /** @type {number[]} */
  const collectedIds = [];
  /** @type {Record<string, number>} */
  const skippedInRun = {};
  /** @type {Array<{ match_id: number | null, error: string }>} */
  const gcsErrors = [];
  let gcsResyncedCount = 0;
  let manifestDirty = false;

  // Retry GCS upload for any previously collected local entries whose remote upload had not completed.
  if (gcs) {
    for (const [key, entry] of Object.entries(manifest.collected)) {
      if (!entry || entry.gcs_synced === true) continue;
      const entryId = Number(entry.match_id ?? key);
      const traceRel = typeof entry.trace_file === 'string' && entry.trace_file ? entry.trace_file : `traces/${entryId}.trace.json.gz`;
      const matchRel = typeof entry.match_file === 'string' && entry.match_file ? entry.match_file : `matches/${entryId}.json`;
      const localTrace = join(out, traceRel);
      const localMatch = join(out, matchRel);
      if (!existsSync(localTrace) || !existsSync(localMatch)) {
        gcsErrors.push({ match_id: Number.isFinite(entryId) ? entryId : null, error: 'local_file_missing_for_resync' });
        continue;
      }
      try {
        await gcsCopyImpl(localTrace, `${gcs}/${traceRel}`);
        await gcsCopyImpl(localMatch, `${gcs}/${matchRel}`);
        entry.gcs_synced = true;
        gcsResyncedCount += 1;
        manifestDirty = true;
        await writeManifest(manifestPath, manifest);
      } catch (err) {
        gcsErrors.push({ match_id: Number.isFinite(entryId) ? entryId : null, error: err?.message ?? 'gcs_copy_failed' });
      }
    }
  }

  const recordSkip = async (matchId, srcKind, reason, detail = null) => {
    const key = String(matchId);
    manifest.skipped[key] = {
      match_id: matchId,
      source: srcKind,
      reason,
      ...(detail ? { detail } : {}),
      recorded_at: new Date(now()).toISOString(),
    };
    seenIds.add(key);
    skippedInRun[reason] = (skippedInRun[reason] ?? 0) + 1;
    manifestDirty = true;
    await writeManifest(manifestPath, manifest);
  };

  for (const cand of picked) {
    if (collectedIds.length >= max) break;
    if (isQuotaLow()) {
      stoppedReason = 'quota_reserve';
      break;
    }

    const matchId = Number(cand.match_id);
    if (seenIds.has(String(matchId))) continue;

    const detailResp = await openDotaGet(`/matches/${matchId}`);
    if (paceMs > 0 && !isQuotaLow()) await sleepImpl(paceMs);
    if (detailResp.status === 'quota_reserve') {
      stoppedReason = 'quota_reserve';
      break;
    }
    if (detailResp.status === 'not_found') {
      await recordSkip(matchId, cand.source, 'no_match');
      continue;
    }
    if (detailResp.status !== 'ok' || !detailResp.data) {
      // Transient fetch failure: do not permanently mark skipped so a rerun can retry.
      skippedInRun.transient_fetch_error = (skippedInRun.transient_fetch_error ?? 0) + 1;
      continue;
    }

    // Preserve discovery-time `avg_rank_tier` from `/publicMatches` when `/matches/{id}` omits it
    // (individual players often hide profile rank tiers while OpenDota still knows the lobby average).
    const rawMatch = {
      ...detailResp.data,
      ...(detailResp.data.avg_rank_tier == null && Number.isFinite(cand.avg_rank_tier) && cand.avg_rank_tier > 0
        ? { avg_rank_tier: cand.avg_rank_tier }
        : {}),
    };

    const fullCheck = filterCandidateMatch(rawMatch, {
      source: cand.source,
      days,
      minRank,
      patch,
      nowSec,
      seenIds: null,
      requireFullPlayers: true,
    });
    if (!fullCheck.ok) {
      await recordSkip(matchId, cand.source, fullCheck.reason);
      continue;
    }
    if (Number(rawMatch.match_id) !== matchId) {
      await recordSkip(matchId, cand.source, 'wrong_match');
      continue;
    }

    // STRICT security invariant: resolve via replayUrl + validate with replayUrlIsFor (Valve/PW host + exact match_id).
    const url = replayUrl(rawMatch);
    if (!url) {
      await recordSkip(matchId, cand.source, 'no_replay_url');
      continue;
    }
    if (!replayUrlIsFor(url, matchId)) {
      await recordSkip(matchId, cand.source, 'invalid_replay_url');
      continue;
    }

    // Project to anonymous evidence before persisting anything. Neither the
    // match response nor a player lookup is written to the corpus.
    const compactMatch = extractMatchMetadata(rawMatch, cand.source);
    if (deps.qualifySeats) {
      const ok = await deps.qualifySeats({ rawMatch, compactMatch, openDotaGet, quota });
      if (!ok) {
        skippedInRun.no_qualified_seats = (skippedInRun.no_qualified_seats ?? 0) + 1;
        continue;
      }
    }

    let workDir = null;
    try {
      workDir = await mkdtemp(join(workRoot, `corpus-${matchId}-`));
      const demoPath = join(workDir, `${matchId}.dem.bz2`);
      const extractDir = join(workDir, 'extract');

      const dl = await downloadReplayFile(url, demoPath, { fetchImpl, maxDownloadBytes, signal });
      if (!dl.ok) {
        if (dl.reason === 'download_failed') {
          // Transient timeout / reset / 5xx replay host failure: report for this run without permanently excluding the match.
          skippedInRun.transient_download_error = (skippedInRun.transient_download_error ?? 0) + 1;
        } else {
          await recordSkip(matchId, cand.source, dl.reason, dl.detail);
        }
        continue;
      }

      let summary;
      try {
        summary = await extractImpl({
          demoPath,
          extractDir,
          matchId,
          extractBin,
          signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(360_000)]) : AbortSignal.timeout(360_000),
        });
      } catch (err) {
        await recordSkip(matchId, cand.source, 'extract_failed', err?.message ? String(err.message).slice(0, 80) : null);
        continue;
      }

      if (summary?.match_id != null && Number(summary.match_id) !== matchId) {
        await recordSkip(matchId, cand.source, 'wrong_match');
        continue;
      }

      let trace;
      let traceGzip;
      try {
        trace = await buildTraceImpl(
          extractDir,
          { match_id: matchId, extractor: { trace_version: summary?.trace_version ?? null, clock: summary?.clock ?? null } },
          signal ? AbortSignal.any([signal, AbortSignal.timeout(120_000)]) : AbortSignal.timeout(120_000),
        );
        if (!Array.isArray(trace?.heroes) || trace.heroes.length !== 10 || !Number.isFinite(trace?.n) || trace.n < 60) {
          await recordSkip(matchId, cand.source, 'extract_failed', 'incomplete_trace');
          continue;
        }
        traceGzip = gzipSync(JSON.stringify(trace));
      } catch (err) {
        await recordSkip(matchId, cand.source, 'extract_failed', err?.name ?? 'build_failed');
        continue;
      }

      const traceFileName = `${matchId}.trace.json.gz`;
      const matchFileName = `${matchId}.json`;
      const traceOutPath = join(tracesDir, traceFileName);
      const matchOutPath = join(matchesDir, matchFileName);
      await writeFileAtomic(traceOutPath, traceGzip);
      await writeFileAtomic(matchOutPath, `${JSON.stringify(compactMatch, null, 2)}\n`);

      const heroes = trace.heroes
        .map((h) => (typeof h?.key === 'string' ? h.key : null))
        .filter(Boolean);
      for (const h of heroes) {
        manifest.hero_counts[h] = (manifest.hero_counts[h] ?? 0) + 1;
      }

      const matchPatchInfo = gamePatch(matchId, compactMatch);
      let gcsSynced = false;
      if (gcs) {
        try {
          await gcsCopyImpl(traceOutPath, `${gcs}/traces/${traceFileName}`);
          await gcsCopyImpl(matchOutPath, `${gcs}/matches/${matchFileName}`);
          gcsSynced = true;
        } catch (err) {
          gcsErrors.push({ match_id: matchId, error: err?.message ?? 'gcs_copy_failed' });
        }
      }

      manifest.collected[String(matchId)] = {
        match_id: matchId,
        source: cand.source,
        start_time: compactMatch.start_time,
        duration: compactMatch.duration,
        avg_rank_tier: compactMatch.avg_rank_tier,
        patch: matchPatchInfo.release ?? (compactMatch.patch != null ? PATCH_NAMES[compactMatch.patch] ?? null : null),
        heroes,
        trace_file: `traces/${traceFileName}`,
        match_file: `matches/${matchFileName}`,
        trace_bytes: traceGzip.length,
        collected_at: new Date(now()).toISOString(),
        ...(gcs ? { gcs_synced: gcsSynced } : {}),
      };
      seenIds.add(String(matchId));
      collectedIds.push(matchId);
      manifestDirty = true;
      await writeManifest(manifestPath, manifest);
      log(`collected match=${matchId} source=${cand.source} rank=${compactMatch.avg_rank_tier ?? 'unknown'} trace_bytes=${traceGzip.length} total=${collectedIds.length}/${max}`);
    } finally {
      if (workDir) await rm(workDir, { recursive: true, force: true }).catch(() => {});
    }

    if (isQuotaLow()) {
      stoppedReason = 'quota_reserve';
      break;
    }
  }

  const hasAnyRecords = Object.keys(manifest.collected).length > 0 || Object.keys(manifest.skipped).length > 0;
  if (manifestDirty || hasAnyRecords) {
    if (gcs && manifestDirty) manifest.gcs_manifest_synced = false;
    await writeManifest(manifestPath, manifest);
    const allCollectedSynced = Object.values(manifest.collected).every((e) => e && e.gcs_synced === true);
    const needsManifestUpload = Boolean(
      gcs && allCollectedSynced && hasAnyRecords && (manifestDirty || manifest.gcs_manifest_synced !== true),
    );
    if (needsManifestUpload) {
      try {
        manifest.gcs_manifest_synced = true;
        await writeManifest(manifestPath, manifest);
        await gcsCopyImpl(manifestPath, `${gcs}/manifest.json`);
      } catch (err) {
        manifest.gcs_manifest_synced = false;
        await writeManifest(manifestPath, manifest);
        gcsErrors.push({ match_id: null, error: err?.message ?? 'gcs_manifest_copy_failed' });
      }
    }
  }

  return {
    dry_run: /** @type {const} */ (false),
    out,
    source,
    max,
    days,
    min_rank: minRank,
    patch,
    reserve,
    quota,
    collected_count: collectedIds.length,
    collected_ids: collectedIds,
    total_collected: Object.keys(manifest.collected).length,
    total_skipped: Object.keys(manifest.skipped).length,
    skipped_in_run: skippedInRun,
    discovery_filtered: discoveryFilterCounts,
    stopped_reason: stoppedReason ?? (collectedIds.length >= max ? 'reached_max' : 'candidates_exhausted'),
    ...(gcs ? { gcs, gcs_resynced_count: gcsResyncedCount, gcs_errors: gcsErrors } : {}),
  };
}

async function main(argv) {
  const opts = parseCollectArgs(argv);
  if (!opts) {
    console.error(USAGE);
    return 2;
  }
  const summary = await runCorpusCollect(opts, {
    log: opts.json ? () => {} : (msg) => console.error(msg),
  });
  if (opts.json) {
    console.log(JSON.stringify(summary, null, 2));
  } else if (summary.dry_run) {
    console.log(
      `[dry-run] source=${summary.source} candidates=${summary.candidates_selected}/${summary.candidates_discovered} `
      + `existing_collected=${summary.existing_collected} quota_day=${summary.quota.day ?? 'unknown'} `
      + `quota_min=${summary.quota.minute ?? 'unknown'} reserve=${summary.reserve}`,
    );
    for (const c of summary.candidates) {
      console.log(`  ${c.match_id} (${c.source}, rank=${c.avg_rank_tier ?? 'unknown'}, dur=${c.duration ?? '?'}s)`);
    }
  } else {
    console.log(
      `Collected ${summary.collected_count}/${summary.max} match(es) (total=${summary.total_collected}, `
      + `skipped_total=${summary.total_skipped}, stopped=${summary.stopped_reason}, `
      + `quota_day=${summary.quota.day ?? 'unknown'}, reserve=${summary.reserve})`,
    );
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
