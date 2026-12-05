/**
 * Per-(trace, match) WeakMap report memoization.
 *
 * Expensive full-match reports (`fight_report`, `death_context`, `match_overview`,
 * `farm_report`, `window_report`, `tempo_report`, `siege_report`, `decision_points`,
 * `draft_report`, `key_moments`, `item_timeline`, etc.) are often computed repeatedly
 * during a single review: once for `match_brief`, once for overview/progressive drill-downs,
 * and once per cited card in `evidence.js` (`resolveRef`).
 *
 * Keying on a nested `WeakMap<traceOrMatch, WeakMap<matchOrSentinel, Map<string, any>>>`
 * guarantees:
 * 1. Automatic garbage collection when a trace/match leaves memory (zero server leaks).
 * 2. Complete isolation between tests that reuse a shared trace with different `match` objects.
 * 3. Automatic bypass whenever `ctx` supplies custom test overrides (`kbOpts`, `wikiOpts`,
 *    `bracketData`, `benchmarkTable`, `constItems`, `notes`, `noMemo: true`).
 */

const NO_SECONDARY = Object.freeze({});
const ROOT = new WeakMap();

const OVERRIDE_KEYS = ['kbOpts', 'wikiOpts', 'bracketData', 'benchmarkTable', 'constItems', 'notes'];

function hasCustomOverride(ctx) {
  if (!ctx || typeof ctx !== 'object') return false;
  if (ctx.noMemo === true) return true;
  for (const k of OVERRIDE_KEYS) {
    if (ctx[k] !== undefined) return true;
  }
  return false;
}

function stableArgs(args) {
  if (!args || typeof args !== 'object') return '';
  const keys = Object.keys(args).filter((k) => args[k] !== undefined).sort();
  if (!keys.length) return '';
  return keys.map((k) => `${k}=${JSON.stringify(args[k])}`).join('&');
}

function cacheBucket(primary, secondary) {
  let bySecondary = ROOT.get(primary);
  if (!bySecondary) {
    bySecondary = new WeakMap();
    ROOT.set(primary, bySecondary);
  }
  const secKey = secondary && typeof secondary === 'object' ? secondary : NO_SECONDARY;
  let bucket = bySecondary.get(secKey);
  if (!bucket) {
    bucket = new Map();
    bySecondary.set(secKey, bucket);
  }
  return bucket;
}

/**
 * Memoize a deterministic pure report function keyed by `(primary, ctx.match, reportName, perspective, lang, args)`.
 * Never caches results with `.error` or when custom override hooks are present in `ctx`.
 *
 * @template T
 * @param {object | null | undefined} primary  `trace` (or `match` for degraded reports)
 * @param {string} reportName
 * @param {Record<string, any>} args
 * @param {Record<string, any>} ctx
 * @param {() => T} compute
 * @returns {T}
 */
export function memoizeReport(primary, reportName, args, ctx, compute) {
  if (!primary || typeof primary !== 'object' || hasCustomOverride(ctx)) {
    return compute();
  }
  const secondary = ctx?.match && ctx.match !== primary ? ctx.match : NO_SECONDARY;
  const bucket = cacheBucket(primary, secondary);
  const key = `${reportName}|p:${ctx?.perspective ?? ''}|l:${ctx?.lang ?? ''}|a:${stableArgs(args)}`;
  if (bucket.has(key)) return bucket.get(key);
  const value = compute();
  if (value && typeof value === 'object' && !value.error) {
    bucket.set(key, value);
  }
  return value;
}

/**
 * Inspect how many entries are cached for `(primary, secondary)` (useful in tests/diagnostics).
 * @param {object | null | undefined} primary
 * @param {object | null | undefined} [secondary]
 */
export function memoStats(primary, secondary = null) {
  if (!primary || typeof primary !== 'object') return { entries: 0 };
  const bySecondary = ROOT.get(primary);
  if (!bySecondary) return { entries: 0 };
  const secKey = secondary && typeof secondary === 'object' && secondary !== primary ? secondary : NO_SECONDARY;
  const bucket = bySecondary.get(secKey);
  return { entries: bucket ? bucket.size : 0 };
}
