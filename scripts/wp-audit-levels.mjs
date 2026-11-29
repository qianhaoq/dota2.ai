#!/usr/bin/env node
/**
 * Diagnostic auditor for #357 item 2: compares OpenDota per-minute `xp_t` (mapped via a caller-supplied
 * XP threshold table) against `trace.states[h].level` across clock offsets, and computes empirical
 * `(min_xp, max_xp)` ranges observed for each trace level.
 *
 *   node scripts/wp-audit-levels.mjs <traces-dir> <matches-dir> [--xp-table <thresholds.json>] [--json]
 *
 * Pure & data-driven: never hardcodes unverified Dota balance tables; pass `--xp-table` (a JSON array
 * of cumulative XP thresholds where index `L-1` is the XP for level `L`) to score table match rate.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { HEROES_BY_KEY } from '../packages/review-engine/src/staticHeroes.js';
import { linkHeroNames } from '../packages/review-engine/src/trace/index.js';

const USAGE = 'Usage: node scripts/wp-audit-levels.mjs <traces-dir> <matches-dir> [--xp-table <thresholds.json>] [--json]';
const DEFAULT_OFFSETS = [-60, -1, 0, 1, 60];
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/** Map cumulative XP to 1-based hero level using an ascending threshold array `thresholds[level - 1]`. */
export function levelFromXp(xp, thresholds) {
  if (!isNum(xp) || !Array.isArray(thresholds) || thresholds.length === 0) return null;
  let lvl = 1;
  for (let i = 1; i < thresholds.length; i += 1) {
    if (isNum(thresholds[i]) && xp >= thresholds[i]) lvl = i + 1;
    else break;
  }
  return lvl;
}

/**
 * Audit alignment between `match.players[].xp_t` and `trace.states[].level` across clock offsets.
 * @param {any} rawTrace
 * @param {any} match
 * @param {{ xpTable?: number[] | null, offsets?: number[] }} [opts]
 */
export function auditXpVsTraceLevels(rawTrace, match, { xpTable = null, offsets = DEFAULT_OFFSETS } = {}) {
  const trace = rawTrace ? linkHeroNames(rawTrace) : null;
  if (!trace || !Array.isArray(trace.heroes) || !Array.isArray(trace.states) || !Array.isArray(match?.players)) {
    return { pairs: 0, by_offset: {}, empirical_xp_by_level: {} };
  }
  const byOffset = Object.fromEntries(offsets.map((off) => [String(off), { pairs: 0, exact: 0, rate: null, mean_abs_diff: null, _absSum: 0 }]));
  /** @type {Record<string, { n: number, min_xp: number, max_xp: number }>} */
  const empirical = {};
  let zeroPairs = 0;

  for (let h = 0; h < trace.heroes.length; h += 1) {
    const hero = trace.heroes[h];
    const heroId = hero?.hero_id ?? HEROES_BY_KEY.get(hero?.key)?.id ?? null;
    const player = heroId != null ? match.players.find((p) => p?.hero_id === heroId) : null;
    const xpSeries = Array.isArray(player?.xp_t) ? player.xp_t : null;
    const lvSeries = Array.isArray(trace.states[h]?.level) ? trace.states[h].level : null;
    if (!xpSeries || !lvSeries || !isNum(trace.t0)) continue;

    for (let m = 1; m < xpSeries.length; m += 1) {
      const xp = xpSeries[m];
      if (!isNum(xp)) continue;
      const baseIdx = m * 60 - trace.t0;
      const baseLv = baseIdx >= 0 && baseIdx < lvSeries.length ? lvSeries[baseIdx] : null;
      if (Number.isInteger(baseLv) && baseLv > 0) {
        zeroPairs += 1;
        const k = String(baseLv);
        if (!empirical[k]) empirical[k] = { n: 0, min_xp: xp, max_xp: xp };
        empirical[k].n += 1;
        if (xp < empirical[k].min_xp) empirical[k].min_xp = xp;
        if (xp > empirical[k].max_xp) empirical[k].max_xp = xp;
      }
      if (Array.isArray(xpTable) && xpTable.length > 0) {
        const predLv = levelFromXp(xp, xpTable);
        if (predLv == null) continue;
        for (const off of offsets) {
          const idx = m * 60 + off - trace.t0;
          const actualLv = idx >= 0 && idx < lvSeries.length ? lvSeries[idx] : null;
          if (!Number.isInteger(actualLv) || actualLv <= 0) continue;
          const bucket = byOffset[String(off)];
          bucket.pairs += 1;
          if (predLv === actualLv) bucket.exact += 1;
          bucket._absSum += Math.abs(predLv - actualLv);
        }
      }
    }
  }

  /** @type {Record<string, { pairs: number, exact: number, rate: number | null, mean_abs_diff: number | null }>} */
  const cleanOffsets = {};
  for (const [k, b] of Object.entries(byOffset)) {
    cleanOffsets[k] = {
      pairs: b.pairs,
      exact: b.exact,
      rate: b.pairs ? Math.round((b.exact / b.pairs) * 1000) / 1000 : null,
      mean_abs_diff: b.pairs ? Math.round((b._absSum / b.pairs) * 1000) / 1000 : null,
    };
  }
  return { pairs: zeroPairs, by_offset: cleanOffsets, empirical_xp_by_level: empirical };
}

function readMaybeGz(file) {
  const raw = readFileSync(file);
  const buf = raw.length >= 2 && raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw) : raw;
  return JSON.parse(buf.toString('utf8'));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argv = process.argv.slice(2);
  const wantJson = argv.includes('--json');
  const tblIdx = argv.indexOf('--xp-table');
  const tblPath = tblIdx >= 0 ? argv[tblIdx + 1] ?? null : null;
  const pos = argv.filter((a, i) => !a.startsWith('--') && !(i > 0 && argv[i - 1] === '--xp-table'));
  if (pos.length !== 2 || (tblIdx >= 0 && (!tblPath || tblPath.startsWith('--')))) {
    console.error(USAGE);
    process.exit(2);
  }
  const [tracesDir, matchesDir] = pos;
  const xpTable = tblPath ? JSON.parse(readFileSync(tblPath, 'utf8')) : null;
  const files = readdirSync(tracesDir).filter((f) => f.endsWith('.trace.json.gz') || f.endsWith('.trace.json')).sort();
  const totalOffsets = Object.fromEntries(DEFAULT_OFFSETS.map((o) => [String(o), { pairs: 0, exact: 0, absSum: 0 }]));
  const totalEmpirical = {};
  let gamesAudited = 0;

  for (const f of files) {
    let trace; let match;
    try { trace = readMaybeGz(join(tracesDir, f)); } catch { continue; }
    const id = trace?.match_id ?? f.replace(/\.trace\.json(?:\.gz)?$/, '');
    try { match = JSON.parse(readFileSync(join(matchesDir, `${id}.json`), 'utf8')); } catch { continue; }
    const res = auditXpVsTraceLevels(trace, match, { xpTable });
    if (res.pairs === 0) continue;
    gamesAudited += 1;
    for (const [k, b] of Object.entries(res.by_offset)) {
      totalOffsets[k].pairs += b.pairs;
      totalOffsets[k].exact += b.exact;
      if (b.mean_abs_diff != null) totalOffsets[k].absSum += b.mean_abs_diff * b.pairs;
    }
    for (const [lv, e] of Object.entries(res.empirical_xp_by_level)) {
      if (!totalEmpirical[lv]) totalEmpirical[lv] = { ...e };
      else {
        totalEmpirical[lv].n += e.n;
        totalEmpirical[lv].min_xp = Math.min(totalEmpirical[lv].min_xp, e.min_xp);
        totalEmpirical[lv].max_xp = Math.max(totalEmpirical[lv].max_xp, e.max_xp);
      }
    }
  }

  const out = {
    games_audited: gamesAudited,
    by_offset: Object.fromEntries(Object.entries(totalOffsets).map(([k, b]) => [k, {
      pairs: b.pairs,
      exact: b.exact,
      rate: b.pairs ? Math.round((b.exact / b.pairs) * 1000) / 1000 : null,
      mean_abs_diff: b.pairs ? Math.round((b.absSum / b.pairs) * 1000) / 1000 : null,
    }])),
    empirical_xp_by_level: totalEmpirical,
  };
  if (wantJson) console.log(JSON.stringify(out, null, 2));
  else {
    console.log(`Audited ${gamesAudited} game(s):`);
    for (const [off, b] of Object.entries(out.by_offset)) {
      if (b.pairs) console.log(`  offset ${off.padStart(4)}s: exact ${b.exact}/${b.pairs} (${Math.round(b.rate * 1000) / 10}%)  mean_abs_diff=${b.mean_abs_diff}`);
    }
  }
}
