#!/usr/bin/env node
/**
 * Operator CLI: list archived `.dem.bin` replays (GCS `replays/` or local dir) and
 * re-extract / rebuild `.trace.json.gz` files locally or via the private trace-worker.
 *
 * Usage:
 *   node scripts/reparse-from-archive.mjs --bucket <name> [--prefix replays/] [--out <traceDir> | --trace-bucket <name>] [--extract <bin>]
 *   node scripts/reparse-from-archive.mjs --dir <replayDir> --out <traceDir> --extract <bin>
 *   node scripts/reparse-from-archive.mjs --bucket <name> --worker <url> [--audience <url>]
 *
 * Options:
 *   --bucket <name>       GCS bucket containing archived `.dem.bin` replays (default REPLAY_ARCHIVE_BUCKET || AGENT_BUCKET)
 *   --prefix <prefix>     GCS object prefix (default replays/)
 *   --dir <path>          Local replay archive directory (alternative to --bucket)
 *   --out <dir>           Output trace directory (default AGENT_TRACE_DIR when not writing to GCS)
 *   --trace-bucket <name> GCS bucket to store rebuilt traces under agent/ (default AGENT_BUCKET)
 *   --extract <bin>       Path to dota-extract binary (default DOTA_EXTRACT_BIN)
 *   --worker <url>        Remote trace-worker base URL (sends POST /run { match_id, source: 'archive' })
 *   --audience <url>      OIDC ID token audience for --worker (default TRACE_WORKER_AUDIENCE || --worker)
 *   --match <id[,id...]>  Specific match ID(s) to reparse (repeatable)
 *   --only-outdated       Skip matches whose stored trace is already at TRACE_BUILD_VERSION
 *   --limit <N>           Max matches to process
 *   --dry-run             List targets without reparsing
 *   --json                Emit machine-readable JSON summary
 */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGcsBucket } from '../lib/matchReview/replayIngest/gcs.js';
import { createDirReplayArchive, createGcsReplayArchive, DEFAULT_ARCHIVE_PREFIX } from '../lib/agent/replayArchive.js';
import { createBucketStore, createFileStore, createTraceStore } from '../lib/agent/stores.js';
import { traceIsOutdated, TRACE_BUILD_VERSION } from '../lib/agent/traceBuild.js';
import { createTracePipeline } from '../lib/agent/tracePipeline.js';
import { createIdTokenProvider } from '../lib/upstream/odotaParser.js';

const MATCH_ID_RE = /^[1-9]\d{0,14}$/;

export function parseReparseArgs(argv = [], env = process.env) {
  const opts = {
    bucket: String(env.REPLAY_ARCHIVE_BUCKET || env.AGENT_BUCKET || '').trim(),
    prefix: String(env.REPLAY_ARCHIVE_PREFIX || DEFAULT_ARCHIVE_PREFIX).trim() || DEFAULT_ARCHIVE_PREFIX,
    dir: String(env.AGENT_REPLAY_DIR || '').trim(),
    out: String(env.AGENT_TRACE_DIR || '').trim(),
    traceBucket: String(env.AGENT_BUCKET || '').trim(),
    extract: String(env.DOTA_EXTRACT_BIN || '').trim(),
    worker: String(env.TRACE_WORKER_URL || '').trim(),
    audience: String(env.TRACE_WORKER_AUDIENCE || '').trim(),
    matches: [],
    onlyOutdated: false,
    limit: null,
    dryRun: false,
    json: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const nextVal = () => {
      const v = argv[++i];
      if (v == null || v.startsWith('--')) throw new Error(`Missing value for ${a}`);
      return v;
    };
    if (a === '--help' || a === '-h') opts.help = true;
    else if (a === '--bucket') opts.bucket = nextVal().trim();
    else if (a === '--prefix') opts.prefix = nextVal().trim();
    else if (a === '--dir') opts.dir = nextVal().trim();
    else if (a === '--out') opts.out = nextVal().trim();
    else if (a === '--trace-bucket') opts.traceBucket = nextVal().trim();
    else if (a === '--extract') opts.extract = nextVal().trim();
    else if (a === '--worker') opts.worker = nextVal().trim();
    else if (a === '--audience') opts.audience = nextVal().trim();
    else if (a === '--match') {
      for (const part of nextVal().split(',')) {
        const s = part.trim();
        if (!MATCH_ID_RE.test(s)) throw new Error(`Invalid match ID: ${s}`);
        opts.matches.push(s);
      }
    } else if (a === '--only-outdated') opts.onlyOutdated = true;
    else if (a === '--limit') {
      const n = Number(nextVal());
      if (!Number.isSafeInteger(n) || n < 1) throw new Error('--limit must be a positive integer');
      opts.limit = n;
    } else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--json') opts.json = true;
    else throw new Error(`Unknown option: ${a}`);
  }
  return opts;
}

export async function runReparseFromArchive(opts, deps = {}) {
  const log = deps.log ?? (() => {});
  const fetchImpl = deps.fetchImpl ?? fetch;
  const archive = deps.archive ?? (opts.dir
    ? createDirReplayArchive({ dir: opts.dir, log })
    : opts.bucket
      ? createGcsReplayArchive({ bucket: (deps.createBucket ?? createGcsBucket)(opts.bucket), prefix: opts.prefix, log })
      : null);
  if (!archive) throw new Error('Configure --bucket <name> or --dir <replayDir>');

  const traceStore = deps.traceStore ?? (opts.out
    ? createTraceStore(createFileStore(opts.out))
    : opts.traceBucket
      ? createTraceStore(createBucketStore((deps.createBucket ?? createGcsBucket)(opts.traceBucket), 'agent/'))
      : null);

  let targets = opts.matches.length ? [...new Set(opts.matches)] : await archive.list();
  if (opts.onlyOutdated && traceStore) {
    const filtered = [];
    for (const id of targets) {
      const existing = await traceStore.get(id);
      if (!existing || traceIsOutdated(existing)) filtered.push(id);
    }
    targets = filtered;
  }
  if (opts.limit != null) targets = targets.slice(0, opts.limit);

  if (opts.dryRun) {
    return {
      dry_run: true,
      target_build_version: TRACE_BUILD_VERSION,
      count: targets.length,
      matches: targets,
    };
  }

  const results = [];
  if (opts.worker) {
    const endpoint = new URL('/run', opts.worker).toString();
    const auth = deps.auth ?? (opts.audience || opts.worker ? createIdTokenProvider({ audience: opts.audience || opts.worker }) : null);
    for (const id of targets) {
      const headers = { 'Content-Type': 'application/json', ...(auth ? { Authorization: await auth() } : {}) };
      try {
        const res = await fetchImpl(endpoint, {
          method: 'POST',
          headers,
          body: JSON.stringify({ match_id: Number(id), source: 'archive' }),
          signal: AbortSignal.timeout(840_000),
        });
        const body = await res.json().catch(() => ({ ok: false, reason: `http_${res.status}` }));
        results.push({ match_id: id, ok: Boolean(body?.ok), ...(body?.ok ? { bytes: body.bytes ?? null } : { reason: body?.reason ?? `http_${res.status}` }) });
      } catch (err) {
        results.push({ match_id: id, ok: false, reason: err?.name ?? 'worker_failed' });
      }
    }
  } else {
    if (!opts.extract) throw new Error('Local reparse requires --extract <dota-extract> (or pass --worker <url>)');
    if (!traceStore) throw new Error('Local reparse requires --out <traceDir> or --trace-bucket <name>');
    const pipeline = deps.pipeline ?? createTracePipeline({
      getMatchDetail: async () => null,
      extractorBin: opts.extract,
      store: traceStore,
      archive,
      log,
    });
    for (const id of targets) {
      const r = await pipeline.run(id, { archiveOnly: true });
      results.push({ match_id: id, ...r });
    }
  }

  const okCount = results.filter((r) => r.ok).length;
  return {
    dry_run: false,
    target_build_version: TRACE_BUILD_VERSION,
    total: results.length,
    succeeded: okCount,
    failed: results.length - okCount,
    results,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const opts = parseReparseArgs(process.argv.slice(2), process.env);
    if (opts.help) {
      console.log('Usage: node scripts/reparse-from-archive.mjs [--bucket <name> | --dir <replayDir>] [--out <traceDir> | --trace-bucket <name>] [--extract <bin> | --worker <url>] [--match <id,...>] [--only-outdated] [--limit <N>] [--dry-run] [--json]');
      process.exit(0);
    }
    const summary = await runReparseFromArchive(opts, { log: (m) => console.warn(`[reparse] ${m}`) });
    if (opts.json) {
      console.log(JSON.stringify(summary, null, 2));
    } else if (summary.dry_run) {
      console.log(`Dry run: ${summary.count} archived match(es) queued for trace build v${summary.target_build_version}`);
      for (const id of summary.matches) console.log(`  ${id}`);
    } else {
      console.log(`Reparsed ${summary.succeeded}/${summary.total} archived match(es) (failed=${summary.failed})`);
      for (const r of summary.results) {
        console.log(`  ${r.match_id}: ${r.ok ? `ok (${r.bytes ?? 0} B)` : `failed (${r.reason ?? 'error'})`}`);
      }
    }
    process.exit(summary.failed > 0 ? 1 : 0);
  } catch (err) {
    console.error(err?.message ?? String(err));
    process.exit(2);
  }
}
