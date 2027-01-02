#!/usr/bin/env node
// Release metadata & notes generator for `@qianhaoq/dsh-dota2ai` (zero external dependencies).
//
// Usage:
//   node .github/scripts/dsh-release-meta.mjs version [--tag <ref>] [--pkg packages/dsh/package.json] [--allow-registry-fallback] [--require-bundled-changes] [--out-github-output <file>]
//   node .github/scripts/dsh-release-meta.mjs notes --version <v> [--prev-tag <t>] [--out <file>]
//   node .github/scripts/dsh-release-meta.mjs verify-delivery --version <v> --tarball <path>
//   node .github/scripts/dsh-release-meta.mjs verify-published --version <v> --tarball <path> [--pkg packages/dsh/package.json] [--registry <url>]
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DSH_PACKAGE_NAME as DEFAULT_PACKAGE_NAME } from '../../lib/dshRelease.js';
import { PIN_FILES, renderCommandPins } from '../../packages/dsh/scripts/commandPins.mjs';

const TAG_PREFIX = 'dsh-v';
const MAX_COMMITS = 30;
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

/**
 * Single source of truth for repo paths whose changes affect the packed `@qianhaoq/dsh-dota2ai`
 * plugin or its release pipeline. Kept in lockstep with `.github/workflows/dsh-release.yml`
 * `on.push.paths` and verified against esbuild bundle inputs in `src/utils/dshReleaseMeta.test.ts`.
 */
export const DSH_BUNDLED_PATH_PATTERNS = Object.freeze([
  'packages/dsh/**',
  'packages/review-engine/src/**',
  'packages/review-engine/data/**',
  'packages/cli/src/**',
  'lib/agent/**',
  'lib/patch/**',
  'lib/data/**',
  'lib/matchReview/**',
  'lib/dshRelease.js',
  'lib/aiLanguage.js',
  'lib/analyticsEvents.js',
  'lib/llmErrors.js',
  'lib/rateLimiter.js',
  'src/**',
  'package.json',
  'package-lock.json',
  'LICENSE',
  'NOTICE',
  '.github/workflows/dsh-release.yml',
  '.github/scripts/dsh-release-meta.mjs',
]);

// Preserve the historical compatibility checks when the adapter advances.
// Only verified stable/RC versions may be passed to the publishing runner.
export function additionalReleaseHost(policy, recommended) {
  const exact = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-rc\.(?:0|[1-9]\d*))?$/;
  const { baseline, baselineIntegrity } = policy;
  if (![baseline, recommended].every(v => typeof v === 'string' && exact.test(v))
      || !/^sha512-[A-Za-z0-9+/]{86}==$/.test(baselineIntegrity)) {
    throw new Error('Invalid DSH release host or integrity pin');
  }
  return ['0.2.2-rc.5', '0.3.0-rc.1', recommended].includes(baseline) ? '' : baseline;
}

/**
 * Return true if `filePath` matches a workflow path pattern (`dir/**` or exact path).
 * @param {string} filePath
 * @param {string} pattern
 */
export function matchesBundledPath(filePath, pattern) {
  if (typeof filePath !== 'string' || typeof pattern !== 'string') return false;
  const normalized = filePath.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!normalized) return false;
  if (pattern.endsWith('/**')) {
    return normalized.startsWith(pattern.slice(0, -2));
  }
  if (pattern.includes('*')) {
    throw new Error(`Unsupported wildcard pattern in DSH_BUNDLED_PATH_PATTERNS: ${pattern}`);
  }
  return normalized === pattern;
}

/**
 * Return true if any path in `changedFiles` matches one of `patterns`.
 * @param {string[]} changedFiles
 * @param {readonly string[]} [patterns]
 */
export function hasBundledChanges(changedFiles, patterns = DSH_BUNDLED_PATH_PATTERNS) {
  if (!Array.isArray(changedFiles) || changedFiles.length === 0) return false;
  return changedFiles.some((file) => patterns.some((pattern) => matchesBundledPath(file, pattern)));
}

/**
 * Parse a SemVer 2.0.0 version string (without build metadata).
 * Returns `null` if invalid.
 * @param {unknown} v
 */
export function parseSemver(v) {
  if (typeof v !== 'string') return null;
  const match = SEMVER_RE.exec(v);
  if (!match) return null;
  const prerelease = match[4] ? match[4].split('.') : [];
  for (const id of prerelease) {
    if (/^0\d+$/.test(id)) return null;
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease,
    raw: v,
  };
}

function coerceSemver(v) {
  if (
    v
    && typeof v === 'object'
    && Number.isInteger(v.major)
    && Number.isInteger(v.minor)
    && Number.isInteger(v.patch)
    && Array.isArray(v.prerelease)
  ) {
    return v;
  }
  const parsed = parseSemver(v);
  if (!parsed) {
    throw new Error(`Invalid semver: ${String(v)}`);
  }
  return parsed;
}

/**
 * Compare two SemVer versions (`-1`, `0`, `1`). Throws if either is invalid.
 * @param {string | { major: number, minor: number, patch: number, prerelease: string[] }} a
 * @param {string | { major: number, minor: number, patch: number, prerelease: string[] }} b
 */
export function compareSemver(a, b) {
  const pa = coerceSemver(a);
  const pb = coerceSemver(b);
  for (const key of ['major', 'minor', 'patch']) {
    if (pa[key] !== pb[key]) return pa[key] < pb[key] ? -1 : 1;
  }
  const aPre = pa.prerelease;
  const bPre = pb.prerelease;
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;
  const len = Math.min(aPre.length, bPre.length);
  for (let i = 0; i < len; i += 1) {
    const ai = aPre[i];
    const bi = bPre[i];
    if (ai === bi) continue;
    const aNum = /^\d+$/.test(ai);
    const bNum = /^\d+$/.test(bi);
    if (aNum && bNum) return Number(ai) < Number(bi) ? -1 : 1;
    if (aNum !== bNum) return aNum ? -1 : 1;
    return ai < bi ? -1 : 1;
  }
  if (aPre.length !== bPre.length) return aPre.length < bPre.length ? -1 : 1;
  return 0;
}

/**
 * Increment the patch segment and return a stable `major.minor.(patch+1)` string.
 * @param {string | { major: number, minor: number, patch: number, prerelease: string[] }} v
 */
export function bumpPatch(v) {
  const parsed = coerceSemver(v);
  return `${parsed.major}.${parsed.minor}.${parsed.patch + 1}`;
}

function stripTagPrefix(raw) {
  if (typeof raw !== 'string') return '';
  return raw.startsWith(TAG_PREFIX) ? raw.slice(TAG_PREFIX.length) : raw;
}

/**
 * Resolve the next release version and tag from `package.json`, existing `dsh-v*` git tags,
 * npm registry versions, and an optional forced tag (from a `push` tag event).
 * @param {{
 *   pkgVersion: string,
 *   tagVersions?: string[],
 *   npmVersions?: string[],
 *   forcedTag?: string | null,
 * }} opts
 */
export function resolveNextVersion({ pkgVersion, tagVersions = [], npmVersions = [], forcedTag = null }) {
  if (!parseSemver(pkgVersion)) {
    throw new Error(`Invalid package.json version: ${String(pkgVersion)}`);
  }

  const validNpm = [...new Set((Array.isArray(npmVersions) ? npmVersions : []).filter((v) => parseSemver(v) !== null))];
  const npmSet = new Set(validNpm);

  const tagMap = new Map();
  for (const raw of Array.isArray(tagVersions) ? tagVersions : []) {
    const ver = stripTagPrefix(raw);
    if (parseSemver(ver)) {
      tagMap.set(ver, `${TAG_PREFIX}${ver}`);
    }
  }
  const sortedTagVers = [...tagMap.keys()].sort(compareSemver);

  const normalizedForcedTag = typeof forcedTag === 'string' ? forcedTag.trim() : '';
  if (normalizedForcedTag) {
    const expectedTag = `${TAG_PREFIX}${pkgVersion}`;
    if (normalizedForcedTag !== expectedTag) {
      throw new Error(`Tag ${normalizedForcedTag} does not match package.json version (${expectedTag})`);
    }
    const olderTags = sortedTagVers.filter((ver) => compareSemver(ver, pkgVersion) < 0);
    const prevTag = olderTags.length > 0 ? tagMap.get(olderTags[olderTags.length - 1]) : null;
    return {
      version: pkgVersion,
      tag: normalizedForcedTag,
      alreadyPublished: npmSet.has(pkgVersion),
      prevTag,
    };
  }

  const allPublished = [...new Set([...sortedTagVers, ...validNpm])].sort(compareSemver);
  const highestPublished = allPublished.length > 0 ? allPublished[allPublished.length - 1] : null;
  const usedVersions = new Set(allPublished);
  const prevTag = sortedTagVers.length > 0 ? tagMap.get(sortedTagVers[sortedTagVers.length - 1]) : null;

  let version;
  if (!highestPublished || compareSemver(pkgVersion, highestPublished) > 0) {
    version = pkgVersion;
  } else {
    version = bumpPatch(highestPublished);
    while (usedVersions.has(version)) {
      version = bumpPatch(version);
    }
  }

  return {
    version,
    tag: `${TAG_PREFIX}${version}`,
    alreadyPublished: npmSet.has(version),
    prevTag,
  };
}

/**
 * Determine whether `HEAD` is stale relative to the latest existing `dsh-v*` tag, or whether
 * an incomplete release tagged at `HEAD` (not yet published to npm) should be resumed.
 * Prevents workflow reruns of older commits, already-published commits, or diverged
 * checkouts from allocating a newer version and overwriting newer releases.
 * @param {{
 *   headSha?: string | null,
 *   prevTag?: string | null,
 *   prevTagSha?: string | null,
 *   prevTagPublishedOnNpm?: boolean | null,
 *   headIsAncestorOfPrevTag?: boolean | null,
 *   prevTagIsAncestorOfHead?: boolean | null,
 * }} [opts]
 * @returns {{ stale: boolean, reason: string | null, resumeTag: string | null }}
 */
export function checkReleaseFreshness({
  headSha = null,
  prevTag = null,
  prevTagSha = null,
  prevTagPublishedOnNpm = null,
  headIsAncestorOfPrevTag = null,
  prevTagIsAncestorOfHead = null,
} = {}) {
  const cleanPrevTag = typeof prevTag === 'string' && prevTag.trim() ? prevTag.trim() : null;
  if (!cleanPrevTag) {
    return { stale: false, reason: null, resumeTag: null };
  }
  if (headSha && prevTagSha && headSha === prevTagSha) {
    if (prevTagPublishedOnNpm === false) {
      return { stale: false, reason: null, resumeTag: cleanPrevTag };
    }
    return { stale: true, reason: 'already_released_at_head', resumeTag: null };
  }
  if (headIsAncestorOfPrevTag === true) {
    return { stale: true, reason: 'older_than_latest_tag', resumeTag: null };
  }
  if (prevTagIsAncestorOfHead === false) {
    return { stale: true, reason: 'not_descendant_of_latest_tag', resumeTag: null };
  }
  return { stale: false, reason: null, resumeTag: null };
}

/**
 * Pure end-to-end release plan combining version selection with git freshness/resume checks
 * and optional bundled-path change gating (used on branch pushes and after Auto Merge).
 * When `HEAD` is already tagged with `prevTag` but that version is not yet on npm (and no
 * strictly newer version is already on npm), resumes `prevTag` at the same version instead of
 * bumping to a new version or skipping permanently.
 * @param {{
 *   pkgVersion: string,
 *   tagVersions?: string[],
 *   npmVersions?: string[],
 *   forcedTag?: string | null,
 *   headSha?: string | null,
 *   prevTagSha?: string | null,
 *   headIsAncestorOfPrevTag?: boolean | null,
 *   prevTagIsAncestorOfHead?: boolean | null,
 *   registryFallback?: boolean,
 *   requireBundledChanges?: boolean,
 *   changedFilesSincePrevTag?: string[] | null,
 *   bundledPatterns?: readonly string[],
 * }} opts
 */
export function resolveReleasePlan({
  pkgVersion,
  tagVersions = [],
  npmVersions = [],
  forcedTag = null,
  headSha = null,
  prevTagSha = null,
  headIsAncestorOfPrevTag = null,
  prevTagIsAncestorOfHead = null,
  registryFallback = false,
  requireBundledChanges = false,
  changedFilesSincePrevTag = null,
  bundledPatterns = DSH_BUNDLED_PATH_PATTERNS,
}) {
  const meta = resolveNextVersion({ pkgVersion, tagVersions, npmVersions, forcedTag });
  const isForcedTag = Boolean(typeof forcedTag === 'string' && forcedTag.trim());
  if (isForcedTag) {
    return {
      ...meta,
      stale: false,
      staleReason: null,
      resumeTag: null,
      bundledChanges: null,
    };
  }

  const validNpm = [...new Set((Array.isArray(npmVersions) ? npmVersions : []).filter((v) => parseSemver(v) !== null))];
  const npmSet = new Set(validNpm);
  const prevTagVer = meta.prevTag ? stripTagPrefix(meta.prevTag) : null;
  const prevTagPublishedOnNpm = (!prevTagVer || registryFallback) ? null : npmSet.has(prevTagVer);
  const newerOnNpm = Boolean(
    prevTagVer
    && !registryFallback
    && validNpm.some((v) => compareSemver(v, prevTagVer) > 0),
  );

  let freshness = checkReleaseFreshness({
    headSha,
    prevTag: meta.prevTag,
    prevTagSha,
    prevTagPublishedOnNpm,
    headIsAncestorOfPrevTag,
    prevTagIsAncestorOfHead,
  });

  if (freshness.resumeTag && newerOnNpm) {
    freshness = { stale: true, reason: 'older_than_latest_npm', resumeTag: null };
  }

  if (freshness.resumeTag) {
    const resumedVersion = stripTagPrefix(freshness.resumeTag);
    const tagMap = new Map();
    for (const raw of Array.isArray(tagVersions) ? tagVersions : []) {
      const ver = stripTagPrefix(raw);
      if (parseSemver(ver)) {
        tagMap.set(ver, `${TAG_PREFIX}${ver}`);
      }
    }
    const olderTags = [...tagMap.keys()]
      .filter((ver) => compareSemver(ver, resumedVersion) < 0)
      .sort(compareSemver);
    const priorTag = olderTags.length > 0 ? tagMap.get(olderTags[olderTags.length - 1]) : null;
    return {
      version: resumedVersion,
      tag: freshness.resumeTag,
      alreadyPublished: npmSet.has(resumedVersion),
      prevTag: priorTag,
      stale: false,
      staleReason: null,
      resumeTag: freshness.resumeTag,
      bundledChanges: null,
    };
  }

  if (!freshness.stale && requireBundledChanges) {
    if (!meta.prevTag) {
      return {
        ...meta,
        stale: false,
        staleReason: null,
        resumeTag: null,
        bundledChanges: true,
      };
    }
    const bundledChanges = Array.isArray(changedFilesSincePrevTag)
      ? hasBundledChanges(changedFilesSincePrevTag, bundledPatterns)
      : false;
    if (!bundledChanges) {
      return {
        ...meta,
        stale: true,
        staleReason: 'no_bundled_changes_since_last_tag',
        resumeTag: null,
        bundledChanges: false,
      };
    }
    return {
      ...meta,
      stale: false,
      staleReason: null,
      resumeTag: null,
      bundledChanges: true,
    };
  }

  return {
    ...meta,
    stale: freshness.stale,
    staleReason: freshness.reason,
    resumeTag: null,
    bundledChanges: null,
  };
}

/**
 * Generate concise bilingual (English + 简体中文) GitHub Release notes, or return `existingNotes`
 * unchanged when hand-written release notes already exist for the version.
 * @param {{
 *   version: string,
 *   prevTag?: string | null,
 *   commits?: string[],
 *   existingNotes?: string | null,
 * }} opts
 */
export function generateReleaseNotes({ version, prevTag = null, commits = [], existingNotes = null }) {
  if (typeof existingNotes === 'string' && existingNotes.trim().length > 0) {
    return existingNotes;
  }
  if (!parseSemver(version)) {
    throw new Error(`Invalid release version: ${String(version)}`);
  }

  const cleanPrev = typeof prevTag === 'string' && prevTag.trim() ? prevTag.trim() : null;
  const cleanCommits = (Array.isArray(commits) ? commits : [])
    .map((line) => (typeof line === 'string' ? line.trim() : ''))
    .filter(Boolean);
  const shown = cleanCommits.slice(0, MAX_COMMITS);
  const omitted = cleanCommits.length - shown.length;

  const changeHeading = cleanPrev
    ? `### Changes since \`${cleanPrev}\` / 自 \`${cleanPrev}\` 以来的变更`
    : '### Changes / 变更';

  const commitLines = shown.length > 0
    ? shown.map((subject) => `- ${subject}`)
    : ['- Maintenance release / 维护更新'];
  if (omitted > 0) {
    commitLines.push(`- …and ${omitted} more commits / 其余 ${omitted} 条提交`);
  }

  const tag = `${TAG_PREFIX}${version}`;
  const spec = `${DEFAULT_PACKAGE_NAME}@${version}`;
  return [
    `**dota2.ai for DSH v${version}** — automated release of \`@qianhaoq/dsh-dota2ai\` from \`main\`.`,
    '',
    `**dota2.ai DSH 插件 v${version}** — \`@qianhaoq/dsh-dota2ai\` 从 \`main\` 分支自动构建并发布。`,
    '',
    changeHeading,
    '',
    ...commitLines,
    '',
    '### Update & Install / 更新与安装',
    '',
    '**DeepSeek Harness Desktop / 桌面客户端**',
    `- Paste into chat: \`Install or update the Dota 2 replay coach in my active desktop profile using exactly ${spec}, then tell me how to open dota2.ai in the left sidebar.\``,
    `- 粘贴到聊天框：\`请在当前桌面端配置中安装或更新 Dota 2 复盘插件，指定版本为 ${spec}，完成后告诉我怎么从左侧栏打开 dota2.ai。\``,
    '',
    '**CLI (`dsh web`) / 命令行**',
    '',
    '```sh',
    '# Install or update / 安装或更新',
    `dsh plugin --profile web add ${spec}`,
    '```',
    '',
    `To verify the release archive directly, download \`qianhaoq-dsh-dota2ai-${version}.tgz\` and \`SHA256SUMS\` from release \`${tag}\` and run \`sha256sum -c SHA256SUMS\`.`,
    '',
  ].join('\n');
}

/**
 * Query the npm registry for published versions of the package.
 * - HTTP 404 is treated as unpublished (`versions: []`).
 * - Network/server errors fail closed unless `allowFallback` is true.
 * @param {{
 *   packageName?: string,
 *   registryUrl?: string,
 *   allowFallback?: boolean,
 *   fetchImpl?: (url: string, init?: RequestInit) => Promise<{ status: number, ok: boolean, json?: () => Promise<any> }>,
 *   warn?: (msg: string) => void,
 * }} [opts]
 */
export async function fetchNpmVersions({
  packageName = DEFAULT_PACKAGE_NAME,
  registryUrl = 'https://registry.npmjs.org',
  allowFallback = false,
  fetchImpl = globalThis.fetch,
  warn = (msg) => console.error(msg),
} = {}) {
  const encoded = packageName.startsWith('@')
    ? `@${packageName.slice(1).replace('/', '%2f')}`
    : encodeURIComponent(packageName);
  const baseUrl = registryUrl.replace(/\/+$/, '');
  const url = `${baseUrl}/${encoded}`;
  try {
    const res = await fetchImpl(url, {
      headers: {
        accept: 'application/json',
        'cache-control': 'no-cache',
        pragma: 'no-cache',
      },
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 404) {
      return { versions: [], latest: null, registryFallback: false };
    }
    if (!res.ok) {
      throw new Error(`npm registry returned HTTP ${res.status} for ${url}`);
    }
    const data = await res.json();
    const latest = typeof data?.['dist-tags']?.latest === 'string' ? data['dist-tags'].latest : null;
    const versions = Object.keys(data?.versions ?? {});
    if (latest && !versions.includes(latest)) {
      versions.push(latest);
    }
    return { versions, latest, registryFallback: false };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    if (!allowFallback) {
      throw new Error(`Failed to query npm registry for ${packageName}: ${detail}`);
    }
    warn(`[dsh-release-meta] Warning: npm registry query failed (${detail}); falling back to git tags only.`);
    return { versions: [], latest: null, registryFallback: true };
  }
}

/**
 * Probe the per-version npm registry endpoint (`/<pkg>/<version>`), which often propagates faster than
 * the full packument right after `npm publish` returns "Your package is being processed".
 * Returns `true` only when the registry explicitly serves that exact version with HTTP 200.
 * @param {{
 *   packageName?: string,
 *   version: string,
 *   registryUrl?: string,
 *   fetchImpl?: (url: string, init?: RequestInit) => Promise<{ status: number, ok: boolean, json?: () => Promise<any> }>,
 * }} opts
 */
export async function probeNpmVersionPublished({
  packageName = DEFAULT_PACKAGE_NAME,
  version,
  registryUrl = 'https://registry.npmjs.org',
  fetchImpl = globalThis.fetch,
}) {
  if (!parseSemver(version)) return false;
  const encoded = packageName.startsWith('@')
    ? `@${packageName.slice(1).replace('/', '%2f')}`
    : encodeURIComponent(packageName);
  const url = `${registryUrl.replace(/\/+$/, '')}/${encoded}/${encodeURIComponent(version)}`;
  try {
    const res = await fetchImpl(url, {
      headers: {
        accept: 'application/json',
        'cache-control': 'no-cache',
        pragma: 'no-cache',
      },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return false;
    const data = typeof res.json === 'function' ? await res.json() : null;
    return data == null || data.version === version;
  } catch {
    return false;
  }
}

const SHA1_HEX_RE = /^[0-9a-f]{40}$/;

/**
 * Compute the lowercase SHA-1 hex digest (`dist.shasum`) of a local `.tgz` tarball.
 * @param {string} tarballPath
 */
export function computeTarballShasum(tarballPath) {
  return createHash('sha1').update(readFileSync(tarballPath)).digest('hex');
}

const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const DEFAULT_VERIFY_MAX_ATTEMPTS = 4;
export const DEFAULT_VERIFY_DELAY_MS = 2_000;
export const STAGED_CONFLICT_VERIFY_MAX_ATTEMPTS = 60;
export const STAGED_CONFLICT_VERIFY_DELAY_MS = 15_000;

/**
 * Detect npm's transient HTTP 409 staged-publish conflict ("Cannot publish over previously
 * staged version \"X.Y.Z\"") that occurs when a duplicate release run publishes while the
 * first run's tarball is still being processed by npm before appearing in registry metadata (#765).
 * When `version` is provided and npm quotes a version string, requires an exact version match.
 * @param {string | null | undefined} logText
 * @param {string | null} [version]
 */
export function isNpmStagedConflict(logText, version = null) {
  if (typeof logText !== 'string' || !logText) return false;
  if (!/(?:\bE409\b|409\s+Conflict)/i.test(logText)) return false;
  const match = /cannot\s+publish\s+over\s+previously\s+staged\s+version(?:\s+["']([^"']+)["'])?/i.exec(logText);
  if (!match) return false;
  if (version && match[1] && match[1].trim() !== String(version).trim()) return false;
  return true;
}

/**
 * Choose retry budget for `verify-published`: stays fast (4 x 2s) on ordinary publish errors,
 * and extends to up to 15 minutes (60 x 15s) only when npm explicitly reports a staged-version
 * 409 conflict for the same version (#765) so `dist.shasum` can still be verified fail-closed.
 * @param {{ publishLog?: string | null, version?: string | null, maxAttempts?: number | null, delayMs?: number | null }} [opts]
 */
export function resolveVerifyPublishedRetry({
  publishLog = '',
  version = null,
  maxAttempts = null,
  delayMs = null,
} = {}) {
  const stagedConflict = isNpmStagedConflict(publishLog, version);
  const resolvedAttempts = Number.isInteger(maxAttempts) && maxAttempts >= 1 && maxAttempts <= 120
    ? maxAttempts
    : (stagedConflict ? STAGED_CONFLICT_VERIFY_MAX_ATTEMPTS : DEFAULT_VERIFY_MAX_ATTEMPTS);
  const resolvedDelay = Number.isInteger(delayMs) && delayMs >= 0 && delayMs <= 60_000
    ? delayMs
    : (stagedConflict ? STAGED_CONFLICT_VERIFY_DELAY_MS : DEFAULT_VERIFY_DELAY_MS);
  return { stagedConflict, maxAttempts: resolvedAttempts, delayMs: resolvedDelay };
}

/**
 * Verify whether a failed `npm publish` is an idempotent duplicate publish of the exact
 * same tarball by querying `/<pkg>/<version>` on the npm registry and comparing `dist.shasum`.
 *
 * Fails closed unless the registry serves that exact `version` with HTTP 200 and a
 * `dist.shasum` matching `tarballShasum`.
 *
 * @param {{
 *   packageName?: string,
 *   version: string,
 *   tarballShasum: string,
 *   registryUrl?: string,
 *   fetchImpl?: (url: string, init?: RequestInit) => Promise<{ status: number, ok: boolean, json?: () => Promise<any> }>,
 *   maxAttempts?: number,
 *   delayMs?: number,
 *   sleepImpl?: (ms: number) => Promise<void>,
 * }} opts
 * @returns {Promise<{ idempotent: boolean, reason: 'matching_shasum' | 'shasum_mismatch' | 'not_published' | 'registry_error' | 'invalid_input', publishedShasum: string | null, localShasum: string | null, status?: number }>}
 */
export async function verifyNpmPublishIdempotency({
  packageName = DEFAULT_PACKAGE_NAME,
  version,
  tarballShasum,
  registryUrl = 'https://registry.npmjs.org',
  fetchImpl = globalThis.fetch,
  maxAttempts = 4,
  delayMs = 2_000,
  sleepImpl = defaultSleep,
}) {
  const localShasum = typeof tarballShasum === 'string' ? tarballShasum.trim().toLowerCase() : '';
  if (!parseSemver(version) || !SHA1_HEX_RE.test(localShasum)) {
    return {
      idempotent: false,
      reason: 'invalid_input',
      publishedShasum: null,
      localShasum: localShasum || null,
    };
  }
  const encoded = packageName.startsWith('@')
    ? `@${packageName.slice(1).replace('/', '%2f')}`
    : encodeURIComponent(packageName);
  const url = `${registryUrl.replace(/\/+$/, '')}/${encoded}/${encodeURIComponent(version)}`;
  const attempts = Number.isInteger(maxAttempts) && maxAttempts > 0 ? maxAttempts : 1;
  let lastReason = 'not_published';
  let lastStatus;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const res = await fetchImpl(url, {
        headers: {
          accept: 'application/json',
          'cache-control': 'no-cache',
          pragma: 'no-cache',
        },
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) {
        const data = typeof res.json === 'function' ? await res.json() : null;
        if (!data || data.version !== version) {
          return {
            idempotent: false,
            reason: 'shasum_mismatch',
            publishedShasum: null,
            localShasum,
            status: res.status,
          };
        }
        const publishedShasum = typeof data?.dist?.shasum === 'string'
          ? data.dist.shasum.trim().toLowerCase()
          : '';
        if (SHA1_HEX_RE.test(publishedShasum) && publishedShasum === localShasum) {
          return {
            idempotent: true,
            reason: 'matching_shasum',
            publishedShasum,
            localShasum,
            status: res.status,
          };
        }
        return {
          idempotent: false,
          reason: 'shasum_mismatch',
          publishedShasum: publishedShasum || null,
          localShasum,
          status: res.status,
        };
      }
      lastStatus = res.status;
      lastReason = res.status === 404 ? 'not_published' : 'registry_error';
    } catch {
      lastStatus = undefined;
      lastReason = 'registry_error';
    }
    if (attempt < attempts && delayMs > 0) {
      await sleepImpl(delayMs);
    }
  }

  return {
    idempotent: false,
    reason: lastReason,
    publishedShasum: null,
    localShasum,
    ...(lastStatus != null ? { status: lastStatus } : {}),
  };
}

/**
 * @param {{
 *   version?: string,
 *   tag?: string,
 *   alreadyPublished?: boolean,
 *   prevTag?: string | null,
 *   stale?: boolean,
 *   staleReason?: string | null,
 *   targetSha?: string | null,
 *   bundledChanges?: boolean | null,
 * }} meta
 */
export function formatGithubOutput(meta) {
  const entries = [
    ['version', String(meta.version ?? '')],
    ['tag', String(meta.tag ?? '')],
    ['already_published', String(Boolean(meta.alreadyPublished))],
    ['prev_tag', String(meta.prevTag ?? '')],
    ['stale', String(Boolean(meta.stale))],
    ['stale_reason', String(meta.staleReason ?? '')],
    ['target_sha', String(meta.targetSha ?? '')],
    ['bundled_changes', meta.bundledChanges === null || meta.bundledChanges === undefined ? '' : String(Boolean(meta.bundledChanges))],
  ];
  for (const [k, v] of entries) {
    if (/[\r\n]/.test(v)) {
      throw new Error(`Refusing to write multiline GitHub output for ${k}`);
    }
  }
  return `${entries.map(([k, v]) => `${k}=${v}`).join('\n')}\n`;
}

function listLocalDshTags(cwd = process.cwd()) {
  const out = execFileSync('git', ['tag', '-l', `${TAG_PREFIX}*`], { cwd, encoding: 'utf8' });
  return out.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

function gitIsAncestor(ancestorRef, descendantRef, cwd = process.cwd()) {
  const res = spawnSync('git', ['merge-base', '--is-ancestor', ancestorRef, descendantRef], {
    cwd,
    encoding: 'utf8',
  });
  if (res.error) throw res.error;
  if (res.status === 0) return true;
  if (res.status === 1) return false;
  throw new Error(`git merge-base --is-ancestor ${ancestorRef} ${descendantRef} failed (${res.status}): ${(res.stderr || '').trim()}`);
}

function readHeadSha(cwd = process.cwd()) {
  return execFileSync('git', ['rev-parse', '--verify', 'HEAD'], { cwd, encoding: 'utf8' }).trim();
}

function readGitAncestry(prevTag, headSha, cwd = process.cwd()) {
  if (!prevTag) {
    return {
      headSha,
      prevTagSha: null,
      headIsAncestorOfPrevTag: null,
      prevTagIsAncestorOfHead: null,
    };
  }
  const prevTagSha = execFileSync('git', ['rev-parse', '--verify', `${prevTag}^{commit}`], { cwd, encoding: 'utf8' }).trim();
  const headIsAncestorOfPrevTag = gitIsAncestor(headSha, prevTagSha, cwd);
  const prevTagIsAncestorOfHead = gitIsAncestor(prevTagSha, headSha, cwd);
  return {
    headSha,
    prevTagSha,
    headIsAncestorOfPrevTag,
    prevTagIsAncestorOfHead,
  };
}

/**
 * List every file changed between `prevTag` and `HEAD`, with `--no-renames` so files moved
 * out of a bundled directory still report their source path as deleted.
 * @param {string | null} prevTag
 * @param {string} [cwd]
 * @returns {string[]}
 */
export function readChangedFilesSinceTag(prevTag, cwd = process.cwd()) {
  if (!prevTag) return [];
  const out = execFileSync(
    'git',
    ['diff', '--no-renames', '-z', '--name-only', `${prevTag}^{commit}..HEAD`],
    { cwd, encoding: 'utf8' },
  );
  return out.split('\0').filter(Boolean);
}

// Both a direct push and an Auto Merge sweep can see the generated pin commit.
// Ignore exactly the rendered change, never an entire path or commit subject.
export function releaseChangesSinceTag(prevTag, cwd = process.cwd()) {
  return readChangedFilesSinceTag(prevTag, cwd).filter(file => {
    if (!PIN_FILES.includes(file) || !hasBundledChanges([file])) return true;
    const normalized = ref => renderCommandPins(file, execFileSync(
      'git', ['show', `${ref}:${file}`], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    ), '0.0.0');
    try {
      return normalized(prevTag) !== normalized('HEAD');
    } catch {
      return true; // Added, deleted or no longer a recognized pin.
    }
  });
}

function readGitCommits(prevTag, cwd = process.cwd()) {
  const cleanPrev = typeof prevTag === 'string' ? prevTag.trim() : '';
  let args = ['log', '-n', '10', '--pretty=format:%s'];
  if (cleanPrev) {
    let tagExists = false;
    try {
      execFileSync('git', ['rev-parse', '--verify', '--quiet', `refs/tags/${cleanPrev}`], { cwd, stdio: 'ignore' });
      tagExists = true;
    } catch {
      tagExists = false;
    }
    if (tagExists) {
      args = ['log', `${cleanPrev}..HEAD`, '--pretty=format:%s'];
    }
  }
  const out = execFileSync('git', args, { cwd, encoding: 'utf8' });
  return out.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

function parseFlags(argv, valueFlags, boolFlags = new Set()) {
  const parsed = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) {
      throw new Error(`Unexpected positional argument: ${arg}`);
    }
    const eq = arg.indexOf('=');
    const key = eq >= 0 ? arg.slice(2, eq) : arg.slice(2);
    if (boolFlags.has(key)) {
      if (eq >= 0) throw new Error(`Flag --${key} does not take a value`);
      parsed[key] = true;
    } else if (valueFlags.has(key)) {
      let val;
      if (eq >= 0) {
        val = arg.slice(eq + 1);
      } else {
        if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) throw new Error(`Missing value for --${key}`);
        val = argv[i + 1];
        i += 1;
      }
      parsed[key] = val;
    } else {
      throw new Error(`Unknown flag: --${key}`);
    }
  }
  return parsed;
}

// npm may acknowledge a publish before its full index (used by DSH), the
// exact version and the tarball agree. Retry reads only, never the write.
export async function verifyDelivery(version, archive, {
  request = fetch, wait = ms => new Promise(resolve => setTimeout(resolve, ms)), attempts = 60,
} = {}) {
  if (!parseSemver(version)) throw new Error('Invalid delivery version');
  const name = DEFAULT_PACKAGE_NAME;
  const base = 'https://registry.npmjs.org/';
  const index = base + name.replace('/', '%2f');
  const url = `${base}${name}/-/dsh-dota2ai-${version}.tgz`;
  const hash = bytes => 'sha512-' + createHash('sha512').update(bytes).digest('base64');
  const integrity = hash(archive);
  async function read(target) {
    const result = await request(target, { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(30000) });
    if (!result.ok) throw new Error(`npm read HTTP ${result.status}`);
    return result;
  }
  for (let attempt = 1; ; attempt++) {
    let data, exact, latest, bytes;
    try {
      data = await (await read(index)).json();
      if (data['dist-tags']?.latest !== version || !data.versions?.[version]) {
        throw new Error('Waiting for npm package index');
      }
      exact = await (await read(`${index}/${version}`)).json();
      latest = await (await read(`${index}/latest`)).json();
      if (latest.version !== version) throw new Error('Waiting for npm latest');
      bytes = await (await read(url)).arrayBuffer();
    } catch (error) {
      if (attempt >= attempts) throw error;
      await wait(15000);
      continue;
    }
    for (const manifest of [data.versions[version], exact, latest]) {
      if (manifest.name !== name || manifest.version !== version ||
          manifest.dist?.tarball !== url || manifest.dist?.integrity !== integrity) {
        throw new Error('Unexpected npm identity or integrity');
      }
    }
    if (hash(new Uint8Array(bytes)) !== integrity) throw new Error('Published archive does not match build');
    return { name, version, integrity };
  }
}

async function runCli(argv) {
  const [subcommand, ...rest] = argv;
  if (subcommand === 'version') {
    const flags = parseFlags(
      rest,
      new Set(['tag', 'pkg', 'out-github-output']),
      new Set(['allow-registry-fallback', 'require-bundled-changes']),
    );
    const pkgPath = resolve(flags.pkg ?? 'packages/dsh/package.json');
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    const packageName = typeof pkg.name === 'string' && pkg.name ? pkg.name : DEFAULT_PACKAGE_NAME;
    const tagVersions = listLocalDshTags();
    const headSha = readHeadSha();
    const npmInfo = await fetchNpmVersions({
      packageName,
      allowFallback: Boolean(flags['allow-registry-fallback']),
    });
    const previewMeta = resolveNextVersion({
      pkgVersion: pkg.version,
      tagVersions,
      npmVersions: npmInfo.versions,
      forcedTag: flags.tag ?? null,
    });
    const isForcedTag = Boolean(typeof flags.tag === 'string' && flags.tag.trim());
    const ancestry = isForcedTag ? { headSha } : readGitAncestry(previewMeta.prevTag, headSha);
    const requireBundledChanges = Boolean(flags['require-bundled-changes']);
    const changedFilesSincePrevTag = (requireBundledChanges && !isForcedTag && previewMeta.prevTag)
      ? releaseChangesSinceTag(previewMeta.prevTag)
      : null;
    let plan = resolveReleasePlan({
      pkgVersion: pkg.version,
      tagVersions,
      npmVersions: npmInfo.versions,
      forcedTag: flags.tag ?? null,
      registryFallback: npmInfo.registryFallback,
      requireBundledChanges,
      changedFilesSincePrevTag,
      ...ancestry,
    });
    if (plan.resumeTag && !npmInfo.registryFallback) {
      const confirmedOnNpm = await probeNpmVersionPublished({
        packageName,
        version: plan.version,
      });
      if (confirmedOnNpm) {
        npmInfo.versions = [...new Set([...npmInfo.versions, plan.version])];
        plan = resolveReleasePlan({
          pkgVersion: pkg.version,
          tagVersions,
          npmVersions: npmInfo.versions,
          forcedTag: flags.tag ?? null,
          registryFallback: npmInfo.registryFallback,
          requireBundledChanges,
          changedFilesSincePrevTag,
          ...ancestry,
        });
      }
    }
    const result = {
      ...plan,
      targetSha: headSha,
      npmLatest: npmInfo.latest,
      registryFallback: npmInfo.registryFallback,
    };
    if (flags['out-github-output']) {
      appendFileSync(resolve(flags['out-github-output']), formatGithubOutput(result), 'utf8');
    }
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }

  if (subcommand === 'notes') {
    const flags = parseFlags(rest, new Set(['version', 'prev-tag', 'out', 'notes-dir']));
    const version = flags.version;
    if (!version) {
      throw new Error('Missing required flag: --version <semver>');
    }
    if (!parseSemver(version)) {
      throw new Error(`Invalid --version value: ${version}`);
    }
    const notesDir = resolve(flags['notes-dir'] ?? '.github/release-notes');
    const handWrittenPath = join(notesDir, `${TAG_PREFIX}${version}.md`);
    let existingNotes = null;
    if (existsSync(handWrittenPath)) {
      const content = readFileSync(handWrittenPath, 'utf8');
      if (content.trim().length > 0) {
        existingNotes = content;
      }
    }
    const commits = existingNotes ? [] : readGitCommits(flags['prev-tag'] ?? null);
    const notes = generateReleaseNotes({
      version,
      prevTag: flags['prev-tag'] ?? null,
      commits,
      existingNotes,
    });
    if (flags.out) {
      const outPath = resolve(flags.out);
      mkdirSync(dirname(outPath), { recursive: true });
      writeFileSync(outPath, notes, 'utf8');
    } else {
      process.stdout.write(notes);
    }
    return;
  }

  if (subcommand === 'verify-delivery') {
    const flags = parseFlags(rest, new Set(['version', 'tarball']));
    const result = await verifyDelivery(flags.version, readFileSync(flags.tarball));
    console.log('Verified npm latest, index and archive:', JSON.stringify(result));
    return;
  }

  if (subcommand === 'verify-published') {
    const flags = parseFlags(rest, new Set(['version', 'tarball', 'pkg', 'registry', 'publish-log', 'max-attempts', 'delay-ms']));
    const version = flags.version;
    const tarball = flags.tarball;
    if (!version) throw new Error('Missing required flag: --version <semver>');
    if (!parseSemver(version)) throw new Error(`Invalid --version value: ${version}`);
    if (!tarball) throw new Error('Missing required flag: --tarball <path>');
    const tarballPath = resolve(tarball);
    if (!existsSync(tarballPath)) throw new Error(`Tarball not found: ${tarballPath}`);
    const pkgPath = resolve(flags.pkg ?? 'packages/dsh/package.json');
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    const packageName = typeof pkg.name === 'string' && pkg.name ? pkg.name : DEFAULT_PACKAGE_NAME;
    const tarballShasum = computeTarballShasum(tarballPath);
    let publishLog = '';
    if (flags['publish-log']) {
      const logPath = resolve(flags['publish-log']);
      if (existsSync(logPath)) publishLog = readFileSync(logPath, 'utf8');
    }
    const explicitAttempts = flags['max-attempts'] != null ? Number(flags['max-attempts']) : null;
    const explicitDelay = flags['delay-ms'] != null ? Number(flags['delay-ms']) : null;
    if (explicitAttempts != null && (!Number.isInteger(explicitAttempts) || explicitAttempts < 1 || explicitAttempts > 120)) {
      throw new Error(`Invalid --max-attempts value: ${flags['max-attempts']}`);
    }
    if (explicitDelay != null && (!Number.isInteger(explicitDelay) || explicitDelay < 0 || explicitDelay > 60_000)) {
      throw new Error(`Invalid --delay-ms value: ${flags['delay-ms']}`);
    }
    const retry = resolveVerifyPublishedRetry({
      publishLog,
      version,
      maxAttempts: explicitAttempts,
      delayMs: explicitDelay,
    });
    if (retry.stagedConflict) {
      process.stderr.write(
        `Detected npm E409 staged-publish conflict for ${packageName}@${version}; waiting up to ${Math.round(((retry.maxAttempts - 1) * retry.delayMs) / 1000)}s for registry visibility and matching dist.shasum...\n`,
      );
    }
    const result = await verifyNpmPublishIdempotency({
      packageName,
      version,
      tarballShasum,
      maxAttempts: retry.maxAttempts,
      delayMs: retry.delayMs,
      ...(flags.registry ? { registryUrl: flags.registry } : {}),
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if (!result.idempotent) {
      process.exitCode = 1;
    }
    return;
  }

  throw new Error(`Unknown subcommand "${subcommand ?? ''}". Expected "version", "notes", "verify-delivery", or "verify-published".`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
