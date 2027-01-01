#!/usr/bin/env node
/**
 * Generate the dated, Valve-pool-checked N5-only player telemetry snapshot
 * (`lib/data/midway/n5_meta.json`) from Midway Stats (`/data/levels/5/heroes.json`
 * and `/data/levels/5/heroes/<id>.json`) across all 31 Midway heroes.
 *
 * Every figure kept is a measured count or rate from pure Difficulty 5 (Puppet King N5)
 * matches, cross-checked against our pinned Valve `catalog.json` and `augments.json`.
 *
 *   node scripts/midway-n5-meta.mjs
 */
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { N5_MIN_RUNS, rankN5Heroes, rateSide } from '../lib/agent/midway/n5.js';

const ROOT = resolve(import.meta.dirname, '..');
const readJson = async (rel) => JSON.parse(await readFile(resolve(ROOT, rel), 'utf8'));

const SHARD_ITEM_ID = 609;
const SCEPTER_ITEM_ID = 108;

/**
 * The 4 active Valve item-level affixes (`AffixPool: "Item"` in `npc_items_affixes.txt`;
 * `support_adjacent` is disabled via `AffixDropDisabled: 1`). Always extracted across the full
 * augment list so they are never clipped by the top-8 skill-augment cap.
 */
export const ITEM_AUGMENT_KEYS = Object.freeze([
  'support_all',
  'item_stat_bonus',
  'item_active_bonus',
  'item_extra_charge',
]);
const ITEM_AUGMENT_SET = new Set(ITEM_AUGMENT_KEYS);

/**
 * Hero-aware skill layout rules for non-standard heroes whose telemetry ability list is not
 * three basic abilities followed by one ultimate.
 * - invoker: only 3 orbs (Quas/Wex/Exort), no ultimate slot in the leveling table.
 * - kez: Katana + Sai dual-stance list (1501 Raptor Dance & 1506 Raven's Veil are shared ultimates;
 *   1502/1503/1504 Sai-stance skills co-level automatically with Katana-stance 1498/1499/1500).
 * - troll_warlord: 5512 Battle Trance is ultimate; 5510 Whirling Axes (Melee) shares level with 5509 (Ranged).
 */
export const HERO_SKILL_RULES = Object.freeze({
  invoker: Object.freeze({ ultimates: [], aliasTo: {}, skipInMaxOrder: [] }),
  kez: Object.freeze({
    ultimates: [1501, 1506],
    aliasTo: { 1502: 1498, 1503: 1499, 1504: 1500 },
    skipInMaxOrder: [1502, 1503, 1504],
  }),
  troll_warlord: Object.freeze({
    ultimates: [5512],
    aliasTo: { 5510: 5509 },
    skipInMaxOrder: [5510],
  }),
});

const pct1 = (v) => Math.round(v * 1000) / 10;

/**
 * Scan every final-item row so Shard and Scepter are never missed when they appear past rank 10,
 * while capping `finalItems` to the top 10 legal ordinary items.
 */
export function extractFinalItems(rawFinal, itemsTotal, roster, legalItems, resolveItemKey) {
  let shardStat = null;
  let scepterStat = null;
  const finalItems = [];
  const seenFinal = new Set();
  for (const row of rawFinal ?? []) {
    if (!Number.isSafeInteger(row.runs) || row.runs < N5_MIN_RUNS) continue;
    if (row.item_id === SHARD_ITEM_ID || row.name === "Aghanim's Shard") {
      shardStat = { runs: row.runs, pick_pct: pct1(row.pick_rate ?? row.runs / itemsTotal), win_pct: pct1(row.win_rate) };
      continue;
    }
    const ik = resolveItemKey(row);
    if (row.item_id === SCEPTER_ITEM_ID || ik === 'ultimate_scepter') {
      scepterStat = { runs: row.runs, pick_pct: pct1(row.pick_rate ?? row.runs / itemsTotal), win_pct: pct1(row.win_rate) };
    }
    if (finalItems.length >= 10 || !ik || seenFinal.has(ik) || !legalItems.has(ik)) continue;
    seenFinal.add(ik);
    finalItems.push({
      key: ik,
      runs: row.runs,
      pick_pct: pct1(row.pick_rate ?? row.runs / itemsTotal),
      win_pct: pct1(row.win_rate),
      is_antique: (roster.antiques ?? []).includes(ik),
    });
  }
  return { finalItems, shardStat, scepterStat };
}

/**
 * Derive upgradeable basic-ability maxing priority using hero-aware metadata (plus Lv 6+ gating for
 * standard 4-ability heroes) instead of blindly dropping the last array element.
 */
export function computeMaxOrder(heroKey, abilities, levels) {
  const rule = Object.hasOwn(HERO_SKILL_RULES, heroKey) ? HERO_SKILL_RULES[heroKey] : null;
  const pre6Ids = new Set(levels.filter((lv) => lv.level < 6).map((lv) => lv.id));
  const atUltLvIds = new Set(levels.filter((lv) => lv.level === 6 || lv.level === 12 || lv.level === 15).map((lv) => lv.id));

  const ultIds = new Set();
  if (rule) {
    for (const id of rule.ultimates) ultIds.add(id);
  } else {
    for (const ab of abilities) {
      if (!pre6Ids.has(ab.id) && atUltLvIds.has(ab.id)) ultIds.add(ab.id);
    }
    if (ultIds.size === 0 && abilities.length === 4) {
      const slot3 = abilities[3]?.id;
      if (slot3 != null && !pre6Ids.has(slot3)) ultIds.add(slot3);
    }
  }

  const skipIds = new Set(rule?.skipInMaxOrder ?? []);
  const aliasTo = rule?.aliasTo ?? {};
  const basicCounts = new Map();
  const earliestLv = new Map();
  const firstMaxed = [];

  for (const lv of levels) {
    if (ultIds.has(lv.id)) continue;
    const id = aliasTo[lv.id] ?? lv.id;
    if (ultIds.has(id) || skipIds.has(id)) continue;
    const c = (basicCounts.get(id) ?? 0) + 1;
    basicCounts.set(id, c);
    if (!earliestLv.has(id)) earliestLv.set(id, lv.level);
    if (c === 4 && !firstMaxed.includes(id)) firstMaxed.push(id);
  }

  const remaining = abilities
    .map((ab) => ab.id)
    .filter((id) => !ultIds.has(id) && !skipIds.has(id) && !firstMaxed.includes(id))
    .sort((a, b) => (basicCounts.get(b) ?? 0) - (basicCounts.get(a) ?? 0) || (earliestLv.get(a) ?? 99) - (earliestLv.get(b) ?? 99));

  return [...firstMaxed, ...remaining];
}

/**
 * Extract all active item-level augments across the full augment table (never truncated by the top-8 cap).
 */
export function extractItemAugments(rawRows, augTotal, affixIdByKey) {
  const seen = new Set();
  const out = [];
  for (const row of rawRows ?? []) {
    if (!Number.isSafeInteger(row.runs) || row.runs < N5_MIN_RUNS) continue;
    const rawKey = String(row.key ?? '').replace(/^item_dark_carnival_affix_/, '');
    if (!ITEM_AUGMENT_SET.has(rawKey) || seen.has(rawKey)) continue;
    seen.add(rawKey);
    out.push({
      key: rawKey,
      id: affixIdByKey.get(rawKey) ?? null,
      en: row.name,
      runs: row.runs,
      pick_pct: pct1(row.pick_rate ?? row.runs / augTotal),
      win_pct: pct1(row.win_rate),
      avg_level: typeof row.level === 'number' ? Math.round(row.level * 10) / 10 : null,
    });
  }
  out.sort((a, b) => b.pick_pct - a.pick_pct || b.runs - a.runs);
  return out;
}
const roundInt = (n, rate) => {
  if (!Number.isSafeInteger(n) || n < 1 || typeof rate !== 'number' || !(rate >= 0 && rate <= 1)) return null;
  const exact = n * rate;
  const w = Math.round(exact);
  return Math.abs(exact - w) < 0.05 ? w : w;
};

async function fetchJson(url) {
  const res = await fetch(url, {
    redirect: 'error',
    headers: { Accept: 'application/json', 'User-Agent': 'dota2.ai Midway N5 meta snapshot' },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.json();
}

async function main() {
  const [catalog, augments, names] = await Promise.all([
    readJson('lib/data/midway/catalog.json'),
    readJson('lib/data/midway/augments.json'),
    readJson('lib/data/midway/names.json'),
  ]);

  // Build reverse lookup maps from Valve catalog + augments.
  const itemKeyById = new Map();
  for (const [k, v] of Object.entries(catalog.items ?? {})) {
    if (Number.isSafeInteger(v?.id)) itemKeyById.set(v.id, k);
  }
  for (const [k, v] of Object.entries(catalog.parts ?? {})) {
    if (Number.isSafeInteger(v?.id) && !itemKeyById.has(v.id)) itemKeyById.set(v.id, k);
  }
  const itemKeyByEn = new Map();
  for (const [k, v] of Object.entries(catalog.items ?? {})) {
    if (v?.en) itemKeyByEn.set(v.en.toLowerCase(), k);
  }
  for (const [k, v] of Object.entries(catalog.parts ?? {})) {
    if (v?.en && !itemKeyByEn.has(v.en.toLowerCase())) itemKeyByEn.set(v.en.toLowerCase(), k);
  }
  const affixIdByKey = new Map();
  for (const [id, opt] of Object.entries(augments.options ?? {})) {
    if (typeof opt?.key === 'string' && opt.key) affixIdByKey.set(opt.key, Number(id));
  }

  const all = await fetchJson('https://midwaystats.com/data/levels/5/heroes.json');
  if (all?.level !== 5 || !Array.isArray(all.heroes)) throw new Error('Unexpected heroes.json payload');

  const rosterKeys = Object.keys(catalog.roster).sort();
  const byId = new Map(rosterKeys.map((k) => [catalog.roster[k].id, k]));

  const heroMapForRank = {};
  for (const row of all.heroes) {
    const hk = byId.get(row.hero_id);
    if (hk && Number.isSafeInteger(row.runs) && row.runs >= N5_MIN_RUNS && Number.isSafeInteger(row.wins)) {
      heroMapForRank[hk] = { runs: row.runs, wins: row.wins };
    }
  }
  const ranked = new Map(rankN5Heroes(heroMapForRank).map((r) => [r.key, r.rank]));

  const heroesOut = {};
  for (const hk of rosterKeys) {
    const roster = catalog.roster[hk];
    const d = await fetchJson(`https://midwaystats.com/data/levels/5/heroes/${roster.id}.json`);
    if (d?.level !== 5 || d?.hero_id !== roster.id) throw new Error(`Invalid hero payload for ${hk}`);

    const heroRuns = d.runs;
    const heroWins = d.wins;
    const openingPool = new Set(roster.opening ?? []);
    const flexPool = new Set(roster.flex ?? []);
    const legalItems = new Set([...(roster.store ?? []), ...(roster.antiques ?? [])]);

    // 1. Opening souvenirs (no survivor bias: chosen at minute 0 before outcome exists)
    const startTotal = d.souvenirs?.runs ?? heroRuns;
    const openingSouvenirs = [];
    for (const row of d.souvenirs?.starting ?? []) {
      const sk = String(row.key ?? '').replace(/^item_dark_carnival_relic_/, '');
      if (!openingPool.has(sk) || !Number.isSafeInteger(row.runs) || row.runs < N5_MIN_RUNS) continue;
      const wins = roundInt(row.runs, row.win_rate);
      if (wins == null) continue;
      openingSouvenirs.push({
        key: sk,
        runs: row.runs,
        wins,
        pick_pct: pct1(row.runs / startTotal),
        win_pct: pct1(row.win_rate),
        vs_hero_rate: rateSide(wins, row.runs, heroWins, heroRuns),
      });
    }
    openingSouvenirs.sort((a, b) => b.win_pct - a.win_pct || b.runs - a.runs);

    // 2. Later / Act II–III flex souvenirs (survivor-biased)
    const laterTotal = d.souvenirs?.later_runs ?? startTotal;
    const laterSouvenirs = [];
    for (const row of d.souvenirs?.later ?? []) {
      const sk = String(row.key ?? '').replace(/^item_dark_carnival_relic_/, '');
      if ((!flexPool.has(sk) && !openingPool.has(sk)) || !Number.isSafeInteger(row.runs) || row.runs < N5_MIN_RUNS) continue;
      laterSouvenirs.push({
        key: sk,
        runs: row.runs,
        pick_pct: pct1(row.runs / laterTotal),
        win_pct: pct1(row.win_rate),
      });
    }
    laterSouvenirs.sort((a, b) => b.runs - a.runs);

    // Helper to resolve Midway Stats item row -> Valve catalog key
    const resolveItemKey = (row) => {
      if (Number.isSafeInteger(row?.item_id) && itemKeyById.has(row.item_id)) return itemKeyById.get(row.item_id);
      const fromImg = String(row?.img ?? '').match(/\/items\/([a-z0-9_]+)\.(?:png|webp)/i)?.[1];
      if (fromImg && (catalog.items[fromImg] || catalog.parts[fromImg])) return fromImg;
      if (typeof row?.name === 'string') {
        const hit = itemKeyByEn.get(row.name.toLowerCase());
        if (hit) return hit;
      }
      return null;
    };

    // 3. Final endgame items + explicit Aghanim's Shard / Scepter stats (always scan beyond rank 10)
    const itemsTotal = d.items?.runs ?? heroRuns;
    const { finalItems, shardStat, scepterStat } = extractFinalItems(
      d.items?.final,
      itemsTotal,
      roster,
      legalItems,
      resolveItemKey,
    );

    // 4. Early/mid shop components actually bought
    const earlyBuys = [];
    const seenBought = new Set();
    for (const row of d.items?.bought ?? []) {
      if (!Number.isSafeInteger(row.runs) || row.runs < N5_MIN_RUNS) continue;
      const ik = resolveItemKey(row);
      if (!ik || seenBought.has(ik)) continue;
      seenBought.add(ik);
      earlyBuys.push({
        key: ik,
        runs: row.runs,
        pick_pct: pct1(row.pick_rate ?? row.runs / itemsTotal),
        win_pct: pct1(row.win_rate),
      });
      if (earlyBuys.length >= 6) break;
    }

    // 5. Top forged antiques
    const artifacts = [];
    const seenArt = new Set();
    for (const row of d.items?.artifacts ?? []) {
      if (!Number.isSafeInteger(row.runs) || row.runs < N5_MIN_RUNS) continue;
      const ik = resolveItemKey(row);
      if (!ik || seenArt.has(ik) || !(roster.antiques ?? []).includes(ik)) continue;
      seenArt.add(ik);
      artifacts.push({
        key: ik,
        runs: row.runs,
        pick_pct: pct1(row.pick_rate ?? row.runs / itemsTotal),
        win_pct: pct1(row.win_rate),
      });
      if (artifacts.length >= 6) break;
    }

    // 6. Real N5 level-by-level skill order (Lv 1..15)
    const abilities = (d.skills?.abilities ?? []).map((ab, idx) => ({
      id: ab.ability_id,
      slot: idx,
      en: ab.name,
    }));
    const levels = [];
    for (let i = 0; i < Math.min(15, (d.skills?.points ?? []).length); i++) {
      const dist = d.skills.points[i];
      if (!dist || typeof dist !== 'object') continue;
      const entries = Object.entries(dist)
        .map(([id, share]) => ({ id: Number(id), pct: pct1(Number(share)) }))
        .filter((e) => Number.isSafeInteger(e.id) && e.pct > 0)
        .sort((a, b) => b.pct - a.pct);
      if (entries.length) {
        levels.push({ level: i + 1, id: entries[0].id, pick_pct: entries[0].pct });
      }
    }
    // Derive real basic-ability maxing priority using hero-aware metadata (not blindly dropping last entry)
    const firstMaxed = computeMaxOrder(hk, abilities, levels);

    // 7. Real N5 top socketed augments + all 4 item-level augments (scanned across all rows)
    const augTotal = d.augments?.runs ?? heroRuns;
    const topAugments = [];
    for (const row of d.augments?.rows ?? []) {
      if (!Number.isSafeInteger(row.runs) || row.runs < N5_MIN_RUNS) continue;
      const rawKey = String(row.key ?? '').replace(/^item_dark_carnival_affix_/, '');
      const augId = affixIdByKey.get(rawKey) ?? null;
      topAugments.push({
        key: rawKey,
        id: augId,
        en: row.name,
        runs: row.runs,
        pick_pct: pct1(row.pick_rate ?? row.runs / augTotal),
        win_pct: pct1(row.win_rate),
        avg_level: typeof row.level === 'number' ? Math.round(row.level * 10) / 10 : null,
      });
      if (topAugments.length >= 8) break;
    }
    const itemAugments = extractItemAugments(d.augments?.rows, augTotal, affixIdByKey);

    heroesOut[hk] = {
      runs: heroRuns,
      wins: heroWins,
      win_rate_pct: pct1(heroWins / heroRuns),
      rank: ranked.get(hk) ?? null,
      opening_total: startTotal,
      opening_souvenirs: openingSouvenirs,
      later_souvenirs: laterSouvenirs.slice(0, 6),
      items_total: itemsTotal,
      final_items: finalItems,
      shard: shardStat,
      scepter: scepterStat,
      early_buys: earlyBuys,
      artifacts,
      skills: {
        abilities,
        levels,
        max_order: firstMaxed,
      },
      augments_total: augTotal,
      top_augments: topAugments,
      item_augments: itemAugments,
    };
  }

  const out = {
    source: 'Midway Stats',
    level: 5,
    since: String(all.since).slice(0, 10),
    updated: String(all.updated),
    total_runs: all.runs,
    heroes_count: Object.keys(heroesOut).length,
    heroes: heroesOut,
  };

  const outPath = resolve(ROOT, 'lib/data/midway/n5_meta.json');
  await writeFile(outPath, JSON.stringify(out, null, 2) + '\n', 'utf8');
  console.log(`Wrote ${outPath} (${out.heroes_count} heroes, ${out.total_runs} N5 runs, ${out.since}–${out.updated.slice(0, 10)})`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
