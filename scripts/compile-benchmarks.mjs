#!/usr/bin/env node
/**
 * Compile `lib/data/reference/data/benchmarks.json` (`dota2.ai/hero-role-benchmarks@1`)
 * from committed measured STRATZ public item-timing snapshots (`lib/data/reference/data/bracket-items.json`),
 * calibration metadata (`data/calibration.v1.json`), and an optional parsed replay-corpus benchmark
 * snapshot (`--corpus <file>`). Zero network calls, zero fabricated numbers.
 *
 *   node scripts/compile-benchmarks.mjs [--out lib/data/reference/data/benchmarks.json] [--corpus <file>] [--min-sample 30]
 *
 * Honesty invariants (AGENTS.md):
 * - Every percentile (`p25`, `p50`, `p75`) and sample count (`n`) in `cohorts` and `role_bracket_cohorts`
 *   comes STRICTLY from genuine match-level observations (`replay_corpus`, `observation_unit: 'match'`).
 * - Aggregated per-item completion medians from STRATZ (`bracket-items.json`, 10:00–24:59 window) are NEVER
 *   treated as match-level observations and NEVER used to synthesize `first_big_item_min` quartiles.
 *   Instead, they are stored separately under `item_median_refs` (`key_item_medians`) for reference only.
 * - Per-hero×position cohorts (`scope: 'hero_position'`) require `n >= min_sample` (30).
 * - Metrics that lack a measured match-level source with `n >= min_sample` stay omitted (never guessed).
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

const NON_MATCH_LEVEL_SOURCES = new Set(['stratz_bracket_items', 'aggregate_item_medians']);

function extractMatchLevelMetrics(rawMetrics, minSample) {
  if (!rawMetrics || typeof rawMetrics !== 'object' || Array.isArray(rawMetrics)) return {};
  const valid = {};
  for (const [mk, mv] of Object.entries(rawMetrics)) {
    if (!mv || typeof mv !== 'object') continue;
    if (typeof mv.source === 'string' && NON_MATCH_LEVEL_SOURCES.has(mv.source)) continue;
    if (mv.observation_unit != null && mv.observation_unit !== 'match') continue;
    if (
      Number.isInteger(mv.n)
      && mv.n >= minSample
      && Number.isFinite(mv.p25)
      && Number.isFinite(mv.p50)
      && Number.isFinite(mv.p75)
      && mv.p25 <= mv.p50
      && mv.p50 <= mv.p75
    ) {
      valid[mk] = {
        n: mv.n,
        p25: mv.p25,
        p50: mv.p50,
        p75: mv.p75,
        source: 'replay_corpus',
        observation_unit: 'match',
      };
    }
  }
  return valid;
}

/**
 * Compile a measured `dota2.ai/hero-role-benchmarks@1` snapshot from STRATZ `bracket-items.json`
 * (stored separately under `item_median_refs`, never as match-level quartiles), calibration provenance,
 * and optional match-level parsed replay corpus benchmarks (`cohorts` / `role_bracket_cohorts`).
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

  /** @type {Map<string, { hero: string, position: number, games: number, items: Map<string, { item: string, buys: number, by_bracket: Record<string, { buys: number, median_minute: number }> }> }>} */
  const itemRefAgg = new Map();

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
        let hp = itemRefAgg.get(hpKey);
        if (!hp) {
          hp = { hero: slug, position: pos, games: 0, items: new Map() };
          itemRefAgg.set(hpKey, hp);
        }
        hp.games += cell.games;
        for (const [itemKey, buys, , medMin] of pick) {
          let it = hp.items.get(itemKey);
          if (!it) {
            it = { item: itemKey, buys: 0, by_bracket: {} };
            hp.items.set(itemKey, it);
          }
          it.buys += buys;
          it.by_bracket[stratzBracket] = { buys, median_minute: medMin };
        }
      }
    }
  }

  /** @type {Record<string, any>} */
  const itemMedianRefs = {};
  for (const key of [...itemRefAgg.keys()].sort()) {
    const entry = itemRefAgg.get(key);
    if (entry.games < minSample || !entry.items.size) continue;
    const keyItemMedians = [...entry.items.values()]
      .sort((a, b) => b.buys - a.buys || a.item.localeCompare(b.item))
      .map(({ item, buys, by_bracket }) => {
        const meds = Object.values(by_bracket).map((x) => x.median_minute);
        const minMed = Math.min(...meds);
        const maxMed = Math.max(...meds);
        return {
          item,
          buys,
          ...(minMed === maxMed ? { median_minute: minMed } : { median_minute_range: [minMed, maxMed] }),
          by_bracket,
        };
      });
    itemMedianRefs[key] = {
      hero: entry.hero,
      position: entry.position,
      scope: 'hero_position',
      source: 'stratz_bracket_items',
      window: bracketItems.window ?? '10:00-24:59',
      games: entry.games,
      key_item_medians: keyItemMedians,
    };
  }

  // Match-level percentile cohorts come STRICTLY from genuine per-match replay corpus observations.
  /** @type {Record<string, any>} */
  const cohorts = {};
  if (corpusSnapshot?.schema === BENCHMARKS_SCHEMA && corpusSnapshot.cohorts && typeof corpusSnapshot.cohorts === 'object') {
    for (const [key, c] of Object.entries(corpusSnapshot.cohorts)) {
      if (!c || typeof c !== 'object') continue;
      if (c.observation_unit != null && c.observation_unit !== 'match') continue;
      const validCorpusMetrics = extractMatchLevelMetrics(c.metrics, minSample);
      if (!Object.keys(validCorpusMetrics).length) continue;
      cohorts[key] = {
        hero: c.hero,
        position: c.position,
        scope: 'hero_position',
        source: 'replay_corpus',
        observation_unit: 'match',
        games: c.games,
        metrics: validCorpusMetrics,
      };
    }
  }

  /** @type {Record<string, any>} */
  const roleBracketCohorts = {};
  if (corpusSnapshot?.schema === BENCHMARKS_SCHEMA && corpusSnapshot.role_bracket_cohorts && typeof corpusSnapshot.role_bracket_cohorts === 'object') {
    for (const [key, c] of Object.entries(corpusSnapshot.role_bracket_cohorts)) {
      if (!c || typeof c !== 'object') continue;
      if (c.observation_unit != null && c.observation_unit !== 'match') continue;
      const validCorpusMetrics = extractMatchLevelMetrics(c.metrics, minSample);
      if (!Object.keys(validCorpusMetrics).length) continue;
      roleBracketCohorts[key] = {
        position: c.position,
        bracket: c.bracket,
        scope: 'role_bracket',
        source: 'replay_corpus',
        observation_unit: 'match',
        games: c.games,
        metrics: validCorpusMetrics,
      };
    }
  }

  const totalStratzGames = Object.values(bracketItems.games ?? {})
    .filter((v) => Number.isInteger(v) && v > 0)
    .reduce((a, b) => a + b, 0);
  const corpusGamesScanned = Number.isInteger(corpusSnapshot?.games_scanned) && corpusSnapshot.games_scanned >= 0
    ? corpusSnapshot.games_scanned
    : 0;

  const hasCorpusCohorts = Object.keys(cohorts).length > 0 || Object.keys(roleBracketCohorts).length > 0;
  const resolvedPatch = hasCorpusCohorts
    ? (typeof corpusSnapshot?.patch === 'string' && corpusSnapshot.patch.trim() ? corpusSnapshot.patch.trim() : null)
    : (bracketItems.patch ?? null);
  const resolvedBracket = hasCorpusCohorts
    ? (typeof corpusSnapshot?.bracket === 'string' && corpusSnapshot.bracket.trim() ? corpusSnapshot.bracket.trim() : null)
    : 'all';

  return {
    schema: BENCHMARKS_SCHEMA,
    source: hasCorpusCohorts
      ? 'Parsed replay corpus match-level percentiles + STRATZ public item-timing medians (lib/data/reference/data/bracket-items.json; aggregate per-item medians kept separate under item_median_refs)'
      : 'STRATZ public item-timing medians (lib/data/reference/data/bracket-items.json; aggregate per-item medians under item_median_refs — no match-level quartiles without parsed replay corpus)',
    attribution: bracketItems.attribution ?? { en: 'Data: STRATZ', url: 'https://stratz.com' },
    patch: resolvedPatch,
    weeks: hasCorpusCohorts ? (corpusSnapshot?.weeks ?? null) : (bracketItems.weeks ?? null),
    bracket: resolvedBracket,
    stratz_item_refs_meta: {
      source: 'STRATZ public item-timing medians (lib/data/reference/data/bracket-items.json)',
      patch: bracketItems.patch ?? null,
      weeks: bracketItems.weeks ?? null,
      games_scanned: totalStratzGames || null,
    },
    min_sample: minSample,
    generated,
    games_scanned: corpusGamesScanned,
    stratz_games_scanned: totalStratzGames || null,
    cohorts_emitted: Object.keys(cohorts).length,
    role_bracket_cohorts_emitted: Object.keys(roleBracketCohorts).length,
    item_median_refs_emitted: Object.keys(itemMedianRefs).length,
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
    item_median_refs: itemMedianRefs,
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
    console.log(`Compiled ${doc.cohorts_emitted} hero×pos cohorts + ${doc.role_bracket_cohorts_emitted} role×bracket tiers + ${doc.item_median_refs_emitted} STRATZ item-median refs (${doc.stratz_games_scanned ?? 0} STRATZ games, patch ${doc.patch}) -> ${o.out}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2));
}
