#!/usr/bin/env node
/**
 * Compile `lib/data/reference/data/benchmarks.json` (`dota2.ai/hero-role-benchmarks@1`)
 * from committed measured STRATZ public match snapshots (`lib/data/reference/data/bracket-items.json`),
 * calibration metadata (`data/calibration.v1.json`), and an optional parsed replay-corpus benchmark
 * snapshot (`--corpus <file>`). Zero network calls, zero fabricated numbers.
 *
 *   node scripts/compile-benchmarks.mjs [--out lib/data/reference/data/benchmarks.json] [--corpus <file>] [--min-sample 30]
 *
 * Honesty invariants (AGENTS.md):
 * - Every percentile (`p25`, `p50`, `p75`) and sample count (`n`) comes strictly from measured data.
 * - Per-hero×position cohorts (`scope: 'hero_position'`) require `n >= min_sample` (30).
 * - Position×bracket fallback tiers (`role_bracket_cohorts`, `scope: 'role_bracket'`) are kept
 *   explicitly separate so callers always know whether a band is hero+position specific or role+bracket.
 * - Metrics that lack a measured source with `n >= min_sample` stay omitted (never guessed).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { BENCHMARKS_SCHEMA, MIN_BENCHMARK_SAMPLE } from '../lib/agent/benchmarks.js';
import { ALWAYS_KEY_ITEMS, KEY_ITEM_MIN_COST } from '../lib/data/reference/knowledge.js';
import { STATIC_HEROES } from '../packages/review-engine/src/staticHeroes.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_OUT = join(ROOT, 'lib/data/reference/data/benchmarks.json');
const BRACKET_ITEMS_PATH = join(ROOT, 'lib/data/reference/data/bracket-items.json');
const NAMES_PATH = join(ROOT, 'lib/data/reference/data/names.json');
const CALIBRATION_PATH = join(ROOT, 'data/calibration.v1.json');

/** Map STRATZ bracket codes into `benchmarks.js` bracket groups. */
const STRATZ_TO_GROUP = Object.freeze({
  hg: 'under_40',
  ca: 'from_40_to_59',
  la: 'from_60',
  di: 'from_60',
});
const POSITIONS = ['1', '2', '3', '4', '5'];
const round1 = (n) => Math.round(n * 10) / 10;

/**
 * Weighted quantile over `[value, weight]` pairs sorted ascending by `value`.
 * Returns `null` when total weight is non-positive.
 */
export function weightedQuantile(pairs, q) {
  if (!Array.isArray(pairs) || !pairs.length) return null;
  const sorted = pairs.slice().sort((a, b) => a[0] - b[0]);
  const total = sorted.reduce((s, [, w]) => s + w, 0);
  if (!(total > 0)) return null;
  const target = total * q;
  let acc = 0;
  for (const [val, w] of sorted) {
    acc += w;
    if (acc >= target) return val;
  }
  return sorted[sorted.length - 1][0];
}

const ALWAYS_KEY_SET = new Set(ALWAYS_KEY_ITEMS);

function isBigItem(itemKey, itemNames) {
  if (ALWAYS_KEY_SET.has(itemKey)) return true;
  const cost = itemNames?.[itemKey]?.cost;
  return Number.isFinite(cost) && cost >= KEY_ITEM_MIN_COST;
}

/**
 * Compile a measured `dota2.ai/hero-role-benchmarks@1` snapshot from STRATZ `bracket-items.json`,
 * calibration provenance, and optional parsed replay corpus benchmarks.
 * @param {{ bracketItems: any, names: any, calibration?: any, corpusSnapshot?: any, minSample?: number, generated?: string }} opts
 */
export function compileBenchmarks({
  bracketItems,
  names,
  calibration = null,
  corpusSnapshot = null,
  minSample = MIN_BENCHMARK_SAMPLE,
  generated = new Date().toISOString().slice(0, 10),
}) {
  if (!bracketItems?.heroes || typeof bracketItems.heroes !== 'object') {
    throw new Error('bracket-items.json is missing heroes map');
  }
  const itemNames = names?.items ?? {};
  const heroSlugById = new Map();
  for (const h of Object.values(STATIC_HEROES)) {
    if (h?.id != null && typeof h.internalSlug === 'string' && h.internalSlug) {
      heroSlugById.set(String(h.id), h.internalSlug);
    }
  }
  for (const [id, info] of Object.entries(names?.heroes ?? {})) {
    if (!heroSlugById.has(id) && typeof info?.slug === 'string' && info.slug) {
      heroSlugById.set(id, info.slug);
    }
  }

  /** @type {Map<string, { hero: string, position: number, games: number, weighted: [number, number][] }>} */
  const heroPosAgg = new Map();
  /** @type {Map<string, { position: number, bracket: string, games: number, weighted: [number, number][] }>} */
  const roleBracketAgg = new Map();

  for (const [stratzBracket, byHero] of Object.entries(bracketItems.heroes)) {
    const group = STRATZ_TO_GROUP[stratzBracket];
    if (!group || !byHero || typeof byHero !== 'object') continue;
    for (const [heroId, roles] of Object.entries(byHero)) {
      const slug = heroSlugById.get(heroId);
      if (!slug || !roles || typeof roles !== 'object') continue;
      for (const posStr of POSITIONS) {
        const cell = roles[posStr];
        if (!cell || !Number.isInteger(cell.games) || cell.games < minSample) continue;
        const pos = Number(posStr);
        const bigs = (Array.isArray(cell.items) ? cell.items : [])
          .filter((row) => Array.isArray(row) && typeof row[0] === 'string' && Number.isInteger(row[1]) && row[1] >= 25 && Number.isInteger(row[3]) && isBigItem(row[0], itemNames));
        if (!bigs.length) continue;

        // Primary mid-game big items (>= 15% buy rate in this bracket+position, else top 2 by buy count).
        const primary = bigs.filter(([, buys]) => buys / cell.games >= 0.15);
        const pick = primary.length ? primary : bigs.slice(0, 2);

        const hpKey = `${slug}:pos${pos}`;
        let hp = heroPosAgg.get(hpKey);
        if (!hp) {
          hp = { hero: slug, position: pos, games: 0, weighted: [] };
          heroPosAgg.set(hpKey, hp);
        }
        hp.games += cell.games;
        for (const [, buys, , medMin] of pick) hp.weighted.push([medMin, buys]);

        // For role_bracket fallback tiers: earliest primary big item median per hero×position×bracket weighted by games.
        const earliest = pick.reduce((best, cur) => (cur[3] < best[3] || (cur[3] === best[3] && cur[1] > best[1]) ? cur : best));
        for (const br of [group, 'all']) {
          const rbKey = `pos${pos}:${br}`;
          let rb = roleBracketAgg.get(rbKey);
          if (!rb) {
            rb = { position: pos, bracket: br, games: 0, weighted: [] };
            roleBracketAgg.set(rbKey, rb);
          }
          rb.games += cell.games;
          rb.weighted.push([earliest[3], cell.games]);
        }
      }
    }
  }

  /** @type {Record<string, any>} */
  const cohorts = {};
  for (const key of [...heroPosAgg.keys()].sort()) {
    const entry = heroPosAgg.get(key);
    if (entry.games < minSample || !entry.weighted.length) continue;
    const p25 = round1(weightedQuantile(entry.weighted, 0.25));
    const p50 = round1(weightedQuantile(entry.weighted, 0.5));
    const p75 = round1(weightedQuantile(entry.weighted, 0.75));
    cohorts[key] = {
      hero: entry.hero,
      position: entry.position,
      scope: 'hero_position',
      source: 'stratz_bracket_items',
      games: entry.games,
      metrics: {
        first_big_item_min: { n: entry.games, p25, p50, p75, source: 'stratz_bracket_items' },
      },
    };
  }

  // Merge optional real parsed replay-corpus cohorts on top (replay corpus wins per metric when n >= minSample).
  if (corpusSnapshot?.schema === BENCHMARKS_SCHEMA && corpusSnapshot.cohorts && typeof corpusSnapshot.cohorts === 'object') {
    for (const [key, c] of Object.entries(corpusSnapshot.cohorts)) {
      if (!c?.metrics || typeof c.metrics !== 'object') continue;
      const validCorpusMetrics = {};
      for (const [mk, mv] of Object.entries(c.metrics)) {
        if (mv && Number.isInteger(mv.n) && mv.n >= minSample && Number.isFinite(mv.p25) && Number.isFinite(mv.p50) && Number.isFinite(mv.p75) && mv.p25 <= mv.p50 && mv.p50 <= mv.p75) {
          validCorpusMetrics[mk] = { n: mv.n, p25: mv.p25, p50: mv.p50, p75: mv.p75, source: 'replay_corpus' };
        }
      }
      if (!Object.keys(validCorpusMetrics).length) continue;
      const prev = cohorts[key];
      cohorts[key] = prev
        ? {
          ...prev,
          source: 'replay_corpus+stratz_bracket_items',
          replay_games: Number.isInteger(c.games) ? c.games : prev.replay_games,
          metrics: { ...prev.metrics, ...validCorpusMetrics },
        }
        : {
          hero: c.hero,
          position: c.position,
          scope: 'hero_position',
          source: 'replay_corpus',
          games: c.games,
          metrics: validCorpusMetrics,
        };
    }
  }

  /** @type {Record<string, any>} */
  const roleBracketCohorts = {};
  for (const key of [...roleBracketAgg.keys()].sort()) {
    const entry = roleBracketAgg.get(key);
    if (entry.games < minSample || !entry.weighted.length) continue;
    const p25 = round1(weightedQuantile(entry.weighted, 0.25));
    const p50 = round1(weightedQuantile(entry.weighted, 0.5));
    const p75 = round1(weightedQuantile(entry.weighted, 0.75));
    roleBracketCohorts[key] = {
      position: entry.position,
      bracket: entry.bracket,
      scope: 'role_bracket',
      source: 'stratz_bracket_items',
      games: entry.games,
      metrics: {
        first_big_item_min: { n: entry.games, p25, p50, p75, source: 'stratz_bracket_items' },
      },
    };
  }

  const totalStratzGames = Object.values(bracketItems.games ?? {})
    .filter((v) => Number.isInteger(v) && v > 0)
    .reduce((a, b) => a + b, 0);

  return {
    schema: BENCHMARKS_SCHEMA,
    source: corpusSnapshot
      ? 'STRATZ public item timings (lib/data/reference/data/bracket-items.json) + parsed replay corpus'
      : 'STRATZ public item timings (lib/data/reference/data/bracket-items.json); hero_position & role_bracket fallback tiers',
    attribution: bracketItems.attribution ?? { en: 'Data: STRATZ', url: 'https://stratz.com' },
    patch: bracketItems.patch ?? null,
    weeks: bracketItems.weeks ?? null,
    bracket: 'all',
    min_sample: minSample,
    generated,
    games_scanned: totalStratzGames || null,
    cohorts_emitted: Object.keys(cohorts).length,
    role_bracket_cohorts_emitted: Object.keys(roleBracketCohorts).length,
    ...(calibration && Number.isInteger(calibration.games) ? {
      calibration_reference: {
        source: 'data/calibration.v1.json',
        games: calibration.games,
        fights_with_a_winner: calibration.fights_with_a_winner ?? null,
        games_with_wards: calibration.wards?.games_with_wards ?? null,
      },
    } : {}),
    cohorts,
    role_bracket_cohorts: roleBracketCohorts,
  };
}

function parseArgs(argv) {
  const o = { out: DEFAULT_OUT, corpus: null, minSample: MIN_BENCHMARK_SAMPLE, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--json') o.json = true;
    else if (a === '--out') o.out = argv[i += 1];
    else if (a === '--corpus') o.corpus = argv[i += 1];
    else if (a === '--min-sample') o.minSample = Number(argv[i += 1]);
  }
  return o;
}

function main(argv) {
  const o = parseArgs(argv);
  const bracketItems = JSON.parse(readFileSync(BRACKET_ITEMS_PATH, 'utf8'));
  const names = JSON.parse(readFileSync(NAMES_PATH, 'utf8'));
  const calibration = existsSync(CALIBRATION_PATH) ? JSON.parse(readFileSync(CALIBRATION_PATH, 'utf8')) : null;
  const corpusSnapshot = o.corpus && existsSync(o.corpus) ? JSON.parse(readFileSync(o.corpus, 'utf8')) : null;
  const doc = compileBenchmarks({ bracketItems, names, calibration, corpusSnapshot, minSample: o.minSample });
  if (o.json) {
    console.log(JSON.stringify(doc, null, 2));
  } else {
    mkdirSync(dirname(o.out), { recursive: true });
    writeFileSync(o.out, `${JSON.stringify(doc)}\n`, 'utf8');
    console.log(`Compiled ${doc.cohorts_emitted} hero×pos cohorts + ${doc.role_bracket_cohorts_emitted} role×bracket tiers (${doc.games_scanned} STRATZ games, patch ${doc.patch}) -> ${o.out}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2));
}
