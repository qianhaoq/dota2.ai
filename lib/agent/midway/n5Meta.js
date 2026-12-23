/**
 * Pure, zero-I/O N5-only player telemetry engine (`lib/data/midway/n5_meta.json`)
 * shared by BOTH the `/pve` UI and the AI PvE Coach.
 *
 * Replaces all legacy hand-written build guesses with measured pure-Difficulty-5
 * player data across 25,000+ real N5 runs (Midway Stats) cross-checked against
 * Valve's pinned `catalog.json`, `augments.json`, and 13 verified N5 replays.
 */
import { nameOf, roles } from './guide.js';

export const COGLIACCI_VERIFIED_HP = 248997;
export const COGLIACCI_HP_SAMPLE_N = 6;
export const VERIFIED_CLEARS_SAMPLE_N = 13;

export const FARM_BRIDGE_SELL_KEYS = Object.freeze(['bfury', 'specialists_array']);
export const TEAM_AURA_KEYS = Object.freeze([
  'ristuls_devotion',
  'dc_arcanists_armor',
  'guardian_greaves',
  'assault',
  'shivas_guard',
  'dc_boots_of_bearing',
  'dc_telescope',
  'vladmir',
]);

const ATTACK_LIFESTEAL_KEYS = ['satanic', 'ristuls_devotion', 'dc_paladin_sword', 'slippers_of_the_abyss', 'dc_vindicators_axe'];
const SPELL_LIFESTEAL_KEYS = ['bloodstone', 'ristuls_devotion', 'dc_paladin_sword'];

/** @type {Record<number, string>} */
const ITEM_AUGMENT_ID_TO_KEY = {
  12877: 'support_all',
  12873: 'item_stat_bonus',
  12874: 'item_active_bonus',
  12875: 'item_extra_charge',
};

// Valve-verified active items with cooldowns (`items.txt` / `npc_items_custom.txt`) eligible for both
// `item_extra_charge` (Legendary +1 charge) and `item_active_bonus` (`m_bRequiresActiveItem = true`).
const ACTIVE_COOLDOWN_ITEM_KEYS = new Set([
  'wind_waker', 'black_king_bar', 'satanic', 'guardian_greaves', 'bloodstone', 'shivas_guard',
  'dc_arcanists_armor', 'dc_boots_of_bearing', 'dc_force_boots', 'dc_trickster_cloak',
  'dc_vermillion_robe', 'dc_vindicators_axe', 'dc_apex', 'dc_havoc_hammer', 'dc_minotaur_horn',
  'slippers_of_the_abyss', 'watchers_gaze', 'wand_of_the_brine', 'bloodthorn', 'mjollnir',
  'hurricane_pike', 'force_staff', 'cyclone', 'blink', 'arcane_blink', 'swift_blink',
  'overwhelming_blink', 'manta', 'harpoon', 'ethereal_blade', 'gungir', 'refresher', 'necronomicon_4',
]);

// Toggle active items eligible for `item_active_bonus` (not charge-based).
const ACTIVE_TOGGLE_ITEM_KEYS = new Set(['berserkers_sabatons']);

// Endgame stat anchors where `item_stat_bonus` (+25%..+100%) scales core base stats directly.
const STAT_ANCHOR_ITEM_KEYS = new Set([
  'greater_crit', 'octarine_core', 'dc_trident', 'satanic', 'butterfly', 'skadi',
  'ultimate_scepter', 'treads_of_ermacor', 'dc_ballista', 'dc_timeless_relic', 'dc_giants_ring',
  'dc_spell_prism', 'dc_paladin_sword', 'dc_penta_edged_sword', 'dc_princes_knife',
  'hydras_breath', 'assault', 'sange_and_yasha', 'kaya_and_sange', 'yasha_and_kaya',
  'bloodstone', 'ristuls_devotion', 'berserkers_sabatons', 'devastator', 'watchers_gaze',
  'slippers_of_the_abyss', 'dc_arcanists_armor',
]);

/**
 * @typedef {{ key: string, name: string }} PoolItemRef
 * @typedef {{ key: string, name: string, sockets: number | null }} HostItemRef
 * @typedef {{ id: number, key: string, name: string, count: number }} ReplayItemAugmentHit
 * @typedef {{ key: string, name: string, runs: number, wins: number, pick_pct: number, win_pct: number, vs_hero_rate: string | null, early_unlock: string | null }} N5OpeningRow
 * @typedef {{ key: string, name: string, runs: number, pick_pct: number, win_pct: number }} N5StatRow
 * @typedef {{ key: string, name: string, runs: number, pick_pct: number, win_pct: number, is_antique: boolean, parts: string[] | null, sockets: number | null, replay_item_augments: ReplayItemAugmentHit[] | null }} N5FinalItemRow
 * @typedef {{ key: string, name: string, runs: number, pick_pct: number, win_pct: number, parts: string[] | null, sockets: number | null, replay_item_augments: ReplayItemAugmentHit[] | null }} N5ArtifactRow
 * @typedef {{ id: number, slot: number | null, name: string }} N5AbilityRef
 * @typedef {{ level: number, id: number, slot: number | null, name: string, pick_pct: number }} N5LevelRow
 * @typedef {{ rarity: string | null, value: string }} N5RarityValue
 * @typedef {{ key: string, id: number | null, label: string, skill: string | null, perk: string, runs: number, pick_pct: number, win_pct: number, avg_level: number, rarity_values: N5RarityValue[] | null }} N5AugmentRow
 * @typedef {{ id: number, key: string, name: string, tiers: Record<string, number> | null, tiers_display: string | null, trap: string | null, placement: string | null, runs: number | null, pick_pct: number | null, win_pct: number | null, avg_level: number | null, suggested_hosts: HostItemRef[] }} N5ItemAugmentRow
 * @typedef {{ key: string, name: string, sockets: number, pick_pct: number, win_pct: number }} N5HighSocketItem
 * @typedef {{ runs: number, pick_pct: number, win_pct: number }} N5UpgradeStat
 * @typedef {{ has_daedalus_in_pool: boolean, has_satanic_in_pool: boolean, has_attack_lifesteal_in_pool: boolean, has_spell_lifesteal_in_pool: boolean, has_any_lifesteal_in_pool: boolean, pool_lifesteal: PoolItemRef[], pool_spell_lifesteal: PoolItemRef[], pool_auras: PoolItemRef[] }} N5PoolChecks
 * @typedef {{
 *   hero_key: string, hero: string, role_key: string, role: string, core_track: string,
 *   runs: number, wins: number, win_rate_pct: number, rank: number, window: string, total_n5_runs: number,
 *   opening_total: number, opening_souvenirs: N5OpeningRow[], later_souvenirs: N5StatRow[],
 *   items_total: number, final_items: N5FinalItemRow[], shard: N5UpgradeStat | null, scepter: N5UpgradeStat | null,
 *   early_buys: N5StatRow[], artifacts: N5ArtifactRow[],
 *   high_socket_items: N5HighSocketItem[], item_augments: N5ItemAugmentRow[],
 *   skills: { abilities: N5AbilityRef[], levels: N5LevelRow[], max_order: N5AbilityRef[] },
 *   augments_total: number, top_augments: N5AugmentRow[],
 *   pool_checks: N5PoolChecks | null,
 *   verified_cogliacci_sample: { n: number, share_sample_n: number, min_damage: number, max_damage: number, max_damage_share_pct: number | null, max_share_pct: number | null, cogliacci_verified_hp: number, cogliacci_hp_sample_n: number, verified_clears_sample_n: number } | null
 * }} N5HeroSummary
 */

/**
 * @param {any} catalog
 * @param {any} augments
 * @param {any} kit
 * @param {any} battles
 * @param {any} clears
 * @param {any} n5MetaData
 * @param {any} rosterMeta
 * @param {any} [combat]
 * @param {any} [inrun]
 * @param {any} [defense]
 */
export function createN5Meta(catalog, augments, kit, battles, clears, n5MetaData, rosterMeta, combat = null, inrun = null, defense = null) {
  // Measure verified N5 Cogliacci direct damage per hero from 13 parsed N5 clears (`battles.json`).
  /** @type {Map<string, Array<{ matchId: string, damage: number, sharePct: number | null }>>} */
  const cogliacciByHero = new Map();
  for (const [matchId, byHero] of Object.entries(battles ?? {})) {
    const expectedPlayers = Object.keys(clears?.[matchId]?.players ?? {});
    const rows = [];
    let sum = 0;
    for (const [hk, fights] of Object.entries(byHero ?? {})) {
      const f = Array.isArray(fights) ? fights.find((x) => x.boss === 'cogliacci') : null;
      const dmg = Array.isArray(f?.damage) ? f.damage.reduce((acc, d) => acc + (d.amount ?? 0), 0) : null;
      if (dmg != null && dmg > 0) {
        rows.push({ hk, dmg });
        sum += dmg;
      }
    }
    const completeSquadDamage = expectedPlayers.length === 4
      && rows.length === expectedPlayers.length
      && expectedPlayers.every((hk) => rows.some((r) => r.hk === hk));
    for (const { hk, dmg } of rows) {
      let list = cogliacciByHero.get(hk);
      if (!list) { list = []; cogliacciByHero.set(hk, list); }
      list.push({
        matchId,
        damage: dmg,
        sharePct: completeSquadDamage && sum > 0 ? Math.round((dmg * 100) / sum) : null,
      });
    }
  }

  // Measure verified N5 item socket counts & latest-boss item-level augment placements from 13 parsed N5 clears (`battles.json`).
  /** @type {Map<string, { socketCounts: Set<number>, latestInstances: number, augCounts: Map<number, number> }>} */
  const itemSocketMap = new Map();
  for (const byHero of Object.values(battles ?? {})) {
    for (const fights of Object.values(byHero ?? {})) {
      if (!Array.isArray(fights) || !fights.length) continue;
      for (const f of fights) {
        for (const it of f?.items ?? []) {
          if (!it?.key || !Array.isArray(it.sockets) || !it.sockets.length) continue;
          let rec = itemSocketMap.get(it.key);
          if (!rec) { rec = { socketCounts: new Set(), latestInstances: 0, augCounts: new Map() }; itemSocketMap.set(it.key, rec); }
          rec.socketCounts.add(it.sockets.length);
        }
      }
      // Count item-level augment placements once per (match, hero) at their latest boss contact to avoid double-counting.
      const latest = fights[fights.length - 1];
      for (const it of latest?.items ?? []) {
        if (!it?.key || !Array.isArray(it.sockets) || !it.sockets.length) continue;
        const rec = itemSocketMap.get(it.key);
        if (!rec) continue;
        rec.latestInstances += 1;
        for (const s of it.sockets) {
          if (s && Object.hasOwn(ITEM_AUGMENT_ID_TO_KEY, s.id)) {
            // Skip invalid active-only affixes on passive items (e.g. stray drop in a passive slot)
            const k = ITEM_AUGMENT_ID_TO_KEY[s.id];
            if (k === 'item_extra_charge' && !ACTIVE_COOLDOWN_ITEM_KEYS.has(it.key)) continue;
            if (k === 'item_active_bonus' && !ACTIVE_COOLDOWN_ITEM_KEYS.has(it.key) && !ACTIVE_TOGGLE_ITEM_KEYS.has(it.key)) continue;
            rec.augCounts.set(s.id, (rec.augCounts.get(s.id) ?? 0) + 1);
          }
        }
      }
    }
  }

  function itemSocketsOf(itemKey, lang) {
    if (typeof itemKey !== 'string') return { sockets: null, replay_instances: null, replay_item_augments: null };
    const rec = itemSocketMap.get(itemKey);
    if (!rec) return { sockets: null, replay_instances: null, replay_item_augments: null };
    const sockets = rec.socketCounts.size === 1 ? [...rec.socketCounts][0] : null;
    const hits = [...rec.augCounts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0] - b[0])
      .map(([id, count]) => {
        const g = kit?.gem ? kit.gem(id, lang) : null;
        return {
          id,
          key: ITEM_AUGMENT_ID_TO_KEY[id],
          name: g && !g.unknown ? g.label : ITEM_AUGMENT_ID_TO_KEY[id],
          count,
        };
      });
    return {
      sockets,
      replay_instances: rec.latestInstances > 0 ? rec.latestInstances : null,
      replay_item_augments: hits.length ? hits : null,
    };
  }

  function cogliacciSampleFor(heroKey) {
    const list = cogliacciByHero.get(heroKey);
    if (!list || !list.length) return null;
    const damages = list.map((r) => r.damage);
    const completeRows = list.filter((r) => r.sharePct != null);
    const shares = completeRows.map((r) => r.sharePct);
    const maxRow = list.reduce((best, r) => (r.damage > best.damage ? r : best), list[0]);
    return {
      n: list.length,
      share_sample_n: completeRows.length,
      min_damage: Math.min(...damages),
      max_damage: maxRow.damage,
      max_damage_share_pct: maxRow.sharePct,
      max_share_pct: shares.length ? Math.max(...shares) : null,
      cogliacci_verified_hp: COGLIACCI_VERIFIED_HP,
      cogliacci_hp_sample_n: COGLIACCI_HP_SAMPLE_N,
      verified_clears_sample_n: VERIFIED_CLEARS_SAMPLE_N,
    };
  }

  const itemName = (key, lang) => {
    const rec = catalog.items?.[key] ?? catalog.parts?.[key];
    return rec ? nameOf(rec, lang) : key;
  };

  const partsOf = (key, lang) => {
    const rec = catalog.items?.[key];
    return Array.isArray(rec?.parts) ? rec.parts.map((pk) => itemName(pk, lang)) : null;
  };

  const skillName = (id, fallbackEn, lang) => {
    const rec = catalog.skills?.[String(id)];
    return rec ? nameOf(rec, lang) : fallbackEn;
  };

  function snapshotInfo() {
    const since = n5MetaData.since;
    const updatedDay = String(n5MetaData.updated ?? '').slice(0, 10);
    return {
      source: n5MetaData.source,
      level: n5MetaData.level,
      since,
      updated: n5MetaData.updated,
      window: `${since} – ${updatedDay}`,
      total_runs: n5MetaData.total_runs,
      heroes_count: n5MetaData.heroes_count,
    };
  }

  function poolChecks(heroKey, lang) {
    if (typeof heroKey !== 'string' || !Object.hasOwn(catalog.roster, heroKey)) return null;
    const pool = catalog.roster[heroKey];
    const all = new Set([...(pool.store ?? []), ...(pool.antiques ?? [])]);
    const listOf = (keys) => keys.filter((k) => all.has(k)).map((k) => ({ key: k, name: itemName(k, lang) }));
    const poolLifesteal = listOf(ATTACK_LIFESTEAL_KEYS);
    const poolSpellLifesteal = listOf(SPELL_LIFESTEAL_KEYS);
    const poolAuras = listOf(TEAM_AURA_KEYS);
    return {
      has_daedalus_in_pool: all.has('greater_crit'),
      has_satanic_in_pool: all.has('satanic'),
      has_attack_lifesteal_in_pool: poolLifesteal.length > 0,
      has_spell_lifesteal_in_pool: poolSpellLifesteal.length > 0,
      has_any_lifesteal_in_pool: poolLifesteal.length > 0 || poolSpellLifesteal.length > 0,
      pool_lifesteal: poolLifesteal,
      pool_spell_lifesteal: poolSpellLifesteal,
      pool_auras: poolAuras,
    };
  }

  function localizeAugment(row, lang) {
    if (row.id != null && augments?.options?.[String(row.id)]) {
      const g = kit.gem(row.id, lang);
      const raw = augments.options[String(row.id)];
      // Preserve exact rarity indices (0=Common, 1=Uncommon, 2=Rare, 3=Legendary) so null lower tiers never shift values down.
      const rarityValues = Array.isArray(raw?.values)
        ? raw.values
            .map((v, i) => (v != null && v !== ''
              ? { rarity: combat?.rarity?.[i] ? nameOf(combat.rarity[i], lang) : null, value: String(v) }
              : null))
            .filter(Boolean)
        : null;
      return {
        key: row.key,
        id: row.id,
        label: g && !g.unknown ? g.label : row.en,
        skill: g && !g.unknown ? g.skill : null,
        perk: g && !g.unknown ? g.perk : row.en,
        runs: row.runs,
        pick_pct: row.pick_pct,
        win_pct: row.win_pct,
        avg_level: row.avg_level,
        rarity_values: rarityValues?.length ? rarityValues : null,
      };
    }
    return {
      key: row.key,
      id: null,
      label: row.en,
      skill: null,
      perk: row.en,
      runs: row.runs,
      pick_pct: row.pick_pct,
      win_pct: row.win_pct,
      avg_level: row.avg_level,
      rarity_values: null,
    };
  }

  /** @param {string} heroKey @param {string} lang @returns {N5HeroSummary | null} */
  function heroSummary(heroKey, lang) {
    if (typeof heroKey !== 'string' || !Object.hasOwn(n5MetaData.heroes, heroKey) || !Object.hasOwn(catalog.roster, heroKey) || !Object.hasOwn(rosterMeta, heroKey)) {
      return null;
    }
    const raw = n5MetaData.heroes[heroKey];
    const roster = catalog.roster[heroKey];
    const meta = rosterMeta[heroKey];

    const info = snapshotInfo();
    const abilityById = new Map();
    const abilities = (raw.skills?.abilities ?? []).map((ab) => {
      const entry = { id: ab.id, slot: ab.slot, name: skillName(ab.id, ab.en, lang) };
      abilityById.set(ab.id, entry);
      return entry;
    });
    const levels = (raw.skills?.levels ?? []).map((lv) => {
      const ab = abilityById.get(lv.id);
      return {
        level: lv.level,
        id: lv.id,
        slot: ab?.slot ?? null,
        name: ab?.name ?? skillName(lv.id, String(lv.id), lang),
        pick_pct: lv.pick_pct,
      };
    });
    const maxOrder = (raw.skills?.max_order ?? []).map((id) => {
      const ab = abilityById.get(id);
      return { id, slot: ab?.slot ?? null, name: ab?.name ?? skillName(id, String(id), lang) };
    });

    return {
      hero_key: heroKey,
      hero: nameOf(roster, lang),
      role_key: meta.role,
      role: nameOf(roles[meta.role], lang),
      core_track: meta.core,
      runs: raw.runs,
      wins: raw.wins,
      win_rate_pct: raw.win_rate_pct,
      rank: raw.rank,
      window: info.window,
      total_n5_runs: info.total_runs,
      opening_total: raw.opening_total,
      opening_souvenirs: (raw.opening_souvenirs ?? []).map((s) => ({
        key: s.key,
        name: catalog.souvenirs?.[s.key] ? nameOf(catalog.souvenirs[s.key], lang) : s.key,
        runs: s.runs,
        wins: s.wins,
        pick_pct: s.pick_pct,
        win_pct: s.win_pct,
        vs_hero_rate: s.vs_hero_rate,
        early_unlock: catalog.early?.[s.key] ? nameOf(catalog.early[s.key], lang) : null,
      })),
      later_souvenirs: (raw.later_souvenirs ?? []).map((s) => ({
        key: s.key,
        name: catalog.souvenirs?.[s.key] ? nameOf(catalog.souvenirs[s.key], lang) : s.key,
        runs: s.runs,
        pick_pct: s.pick_pct,
        win_pct: s.win_pct,
      })),
      items_total: raw.items_total,
      final_items: (raw.final_items ?? []).map((it) => {
        const sk = itemSocketsOf(it.key, lang);
        return {
          key: it.key,
          name: itemName(it.key, lang),
          runs: it.runs,
          pick_pct: it.pick_pct,
          win_pct: it.win_pct,
          is_antique: Boolean(it.is_antique),
          parts: it.is_antique ? partsOf(it.key, lang) : null,
          sockets: sk.sockets,
          replay_item_augments: sk.replay_item_augments,
        };
      }),
      shard: raw.shard ?? null,
      scepter: raw.scepter ?? null,
      early_buys: (raw.early_buys ?? []).map((it) => ({
        key: it.key,
        name: itemName(it.key, lang),
        runs: it.runs,
        pick_pct: it.pick_pct,
        win_pct: it.win_pct,
      })),
      artifacts: (raw.artifacts ?? []).map((it) => {
        const sk = itemSocketsOf(it.key, lang);
        return {
          key: it.key,
          name: itemName(it.key, lang),
          runs: it.runs,
          pick_pct: it.pick_pct,
          win_pct: it.win_pct,
          parts: partsOf(it.key, lang),
          sockets: sk.sockets,
          replay_item_augments: sk.replay_item_augments,
        };
      }),
      ...(() => {
        const combinedItems = [];
        const seenKeys = new Set();
        for (const it of [...(raw.final_items ?? []), ...(raw.artifacts ?? [])]) {
          if (!it?.key || seenKeys.has(it.key)) continue;
          seenKeys.add(it.key);
          const sk = itemSocketsOf(it.key, lang);
          combinedItems.push({
            key: it.key,
            name: itemName(it.key, lang),
            sockets: sk.sockets,
            replay_item_augments: sk.replay_item_augments,
            pick_pct: it.pick_pct,
            win_pct: it.win_pct,
          });
        }
        const highSocketItems = combinedItems
          .filter((it) => it.sockets != null && it.sockets >= 5)
          .sort((a, b) => (b.sockets ?? 0) - (a.sockets ?? 0) || b.pick_pct - a.pick_pct)
          .slice(0, 6)
          .map(({ key, name, sockets, pick_pct, win_pct }) => ({ key, name, sockets: /** @type {number} */ (sockets), pick_pct, win_pct }));

        const replayHitCount = (it, augKey) => it.replay_item_augments?.find((h) => h.key === augKey)?.count ?? 0;
        const saveKey = defense?.[heroKey]?.tool ?? null;
        const hostsFor = (augKey) => {
          /** @type {HostItemRef[]} */
          let list = [];
          if (augKey === 'support_all') {
            list = highSocketItems.slice(0, 4).map(({ key, name, sockets }) => ({ key, name, sockets }));
          } else if (augKey === 'item_stat_bonus') {
            list = combinedItems
              .filter((it) => STAT_ANCHOR_ITEM_KEYS.has(it.key) || replayHitCount(it, 'item_stat_bonus') > 0)
              .sort((a, b) => replayHitCount(b, 'item_stat_bonus') - replayHitCount(a, 'item_stat_bonus') || b.pick_pct - a.pick_pct)
              .slice(0, 4)
              .map(({ key, name, sockets }) => ({ key, name, sockets }));
          } else if (augKey === 'item_extra_charge') {
            const cands = combinedItems.filter((it) => ACTIVE_COOLDOWN_ITEM_KEYS.has(it.key));
            const sorted = [...cands].sort((a, b) => replayHitCount(b, 'item_extra_charge') - replayHitCount(a, 'item_extra_charge') || b.pick_pct - a.pick_pct);
            list = sorted.slice(0, 4).map(({ key, name, sockets }) => ({ key, name, sockets }));
            if (saveKey && ACTIVE_COOLDOWN_ITEM_KEYS.has(saveKey) && !list.some((x) => x.key === saveKey)) {
              list = [{ key: saveKey, name: itemName(saveKey, lang), sockets: itemSocketsOf(saveKey, lang).sockets }, ...list].slice(0, 4);
            }
          } else if (augKey === 'item_active_bonus') {
            const cands = combinedItems.filter((it) => ACTIVE_COOLDOWN_ITEM_KEYS.has(it.key) || ACTIVE_TOGGLE_ITEM_KEYS.has(it.key));
            const sorted = [...cands].sort((a, b) => replayHitCount(b, 'item_active_bonus') - replayHitCount(a, 'item_active_bonus') || b.pick_pct - a.pick_pct);
            list = sorted.slice(0, 4).map(({ key, name, sockets }) => ({ key, name, sockets }));
            if (saveKey && ACTIVE_COOLDOWN_ITEM_KEYS.has(saveKey) && !list.some((x) => x.key === saveKey)) {
              list = [...list, { key: saveKey, name: itemName(saveKey, lang), sockets: itemSocketsOf(saveKey, lang).sockets }].slice(0, 4);
            }
          }
          return list;
        };

        const rawByKey = new Map((raw.item_augments ?? []).map((a) => [a.key, a]));
        const specs = typeof inrun?.itemAugments === 'function' ? inrun.itemAugments(lang) : null;
        /** @type {N5ItemAugmentRow[]} */
        const itemAugments = specs
          ? specs.map((spec) => {
              const stat = rawByKey.get(spec.key) ?? null;
              return {
                id: spec.id,
                key: spec.key,
                name: spec.name,
                tiers: spec.tiers,
                tiers_display: spec.tiers_display,
                trap: spec.trap,
                placement: spec.placement,
                runs: stat?.runs ?? null,
                pick_pct: stat?.pick_pct ?? null,
                win_pct: stat?.win_pct ?? null,
                avg_level: stat?.avg_level ?? null,
                suggested_hosts: hostsFor(spec.key),
              };
            })
          : (raw.item_augments ?? []).map((stat) => {
              const g = stat.id != null && kit?.gem ? kit.gem(stat.id, lang) : null;
              return {
                id: stat.id ?? 0,
                key: stat.key,
                name: g && !g.unknown ? g.label : stat.en,
                tiers: null,
                tiers_display: null,
                trap: null,
                placement: null,
                runs: stat.runs ?? null,
                pick_pct: stat.pick_pct ?? null,
                win_pct: stat.win_pct ?? null,
                avg_level: stat.avg_level ?? null,
                suggested_hosts: hostsFor(stat.key),
              };
            });
        itemAugments.sort((a, b) => (b.pick_pct ?? -1) - (a.pick_pct ?? -1) || (b.runs ?? -1) - (a.runs ?? -1));
        return { high_socket_items: highSocketItems, item_augments: itemAugments };
      })(),
      skills: {
        abilities,
        levels,
        max_order: maxOrder,
      },
      augments_total: raw.augments_total,
      top_augments: (raw.top_augments ?? []).map((a) => localizeAugment(a, lang)),
      pool_checks: poolChecks(heroKey, lang),
      verified_cogliacci_sample: cogliacciSampleFor(heroKey),
    };
  }

  function leaderboard(lang) {
    return Object.keys(catalog.roster)
      .map((hk) => {
        const raw = n5MetaData.heroes?.[hk];
        const roster = catalog.roster[hk];
        const meta = rosterMeta[hk];
        const sample = cogliacciSampleFor(hk);
        const pc = poolChecks(hk, lang);
        const topSv = raw?.opening_souvenirs?.[0] ?? null;
        return {
          key: hk,
          hero: nameOf(roster, lang),
          role_key: meta.role,
          role: nameOf(roles[meta.role], lang),
          runs: raw?.runs ?? null,
          wins: raw?.wins ?? null,
          win_rate_pct: raw?.win_rate_pct ?? null,
          rank: raw?.rank ?? 99,
          top_opening: topSv ? {
            key: topSv.key,
            name: catalog.souvenirs?.[topSv.key] ? nameOf(catalog.souvenirs[topSv.key], lang) : topSv.key,
            win_pct: topSv.win_pct,
            runs: topSv.runs,
          } : null,
          top_items: (raw?.final_items ?? []).slice(0, 3).map((it) => ({
            key: it.key,
            name: itemName(it.key, lang),
            pick_pct: it.pick_pct,
            win_pct: it.win_pct,
          })),
          shard_pick_pct: raw?.shard?.pick_pct ?? null,
          scepter_pick_pct: raw?.scepter?.pick_pct ?? null,
          has_any_lifesteal_in_pool: pc?.has_any_lifesteal_in_pool ?? null,
          has_satanic_in_pool: pc?.has_satanic_in_pool ?? null,
          verified_cogliacci_max_damage: sample?.max_damage ?? null,
          verified_cogliacci_max_share_pct: sample?.max_share_pct ?? null,
        };
      })
      .sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99) || a.key.localeCompare(b.key));
  }

  return { snapshotInfo, heroSummary, leaderboard, poolChecks, cogliacciSampleFor, itemSocketsOf };
}
