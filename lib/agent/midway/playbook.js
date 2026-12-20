import { nameOf } from './guide.js';

export const ARCHETYPES = ['solo_carry', 'hybrid_carry', 'team_enabler'];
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

const CARRY_BOOTS_ORDER = [
  'berserkers_sabatons',
  'treads_of_ermacor',
  'slippers_of_the_abyss',
  'dc_force_boots',
  'guardian_greaves',
  'dc_boots_of_bearing',
];

const RANGED_BOOTS_ORDER = [
  'treads_of_ermacor',
  'slippers_of_the_abyss',
  'berserkers_sabatons',
  'dc_force_boots',
  'guardian_greaves',
  'dc_boots_of_bearing',
];

const ENABLER_BOOTS_ORDER = [
  'guardian_greaves',
  'dc_force_boots',
  'dc_boots_of_bearing',
  'treads_of_ermacor',
  'berserkers_sabatons',
  'slippers_of_the_abyss',
];

const PHYS_CORE_ORDER = [
  'greater_crit',
  'watchers_gaze',
  'satanic',
  'harpoon',
  'dc_ballista',
  'hydras_breath',
  'bloodthorn',
  'dc_vindicators_axe',
  'dc_paladin_sword',
  'devastator',
  'butterfly',
  'monkey_king_bar',
  'ultimate_scepter',
  'octarine_core',
  'dc_spell_prism',
];

const ENABLER_CORE_ORDER = [
  'ristuls_devotion',
  'dc_arcanists_armor',
  'ultimate_scepter',
  'dc_spell_prism',
  'octarine_core',
  'guardian_greaves',
  'shivas_guard',
  'assault',
  'dc_timeless_relic',
  'bloodstone',
  'dc_telescope',
];

const SAVE_ORDER = [
  'black_king_bar',
  'wind_waker',
  'wand_of_the_brine',
  'hurricane_pike',
  'dc_force_boots',
  'swift_blink',
  'overwhelming_blink',
  'arcane_blink',
  'dc_minotaur_horn',
  'dc_trickster_cloak',
];

const LIFESTEAL_ORDER = [
  'satanic',
  'ristuls_devotion',
  'dc_paladin_sword',
  'slippers_of_the_abyss',
  'dc_vindicators_axe',
];

const SPELL_LIFESTEAL_ORDER = [
  'bloodstone',
  'ristuls_devotion',
  'dc_paladin_sword',
];

const LUXURY_ORDER = [
  'dc_trident',
  'dc_apex',
  'moon_shard',
  'refresher',
  'starforge',
];

const SOCKET_ANCHOR_CARRY = [
  'greater_crit',
  'dc_trident',
  'satanic',
  'watchers_gaze',
  'dc_ballista',
  'harpoon',
  'treads_of_ermacor',
  'berserkers_sabatons',
  'ultimate_scepter',
  'octarine_core',
  'dc_spell_prism',
];

const SOCKET_ANCHOR_ENABLER = [
  'octarine_core',
  'dc_spell_prism',
  'ristuls_devotion',
  'dc_arcanists_armor',
  'ultimate_scepter',
  'wind_waker',
  'guardian_greaves',
  'dc_trident',
  'dc_timeless_relic',
];

/**
 * Pure, zero-I/O Midway N5 Playbook & Hero Lifecycle module shared by the browser UI and AI coach.
 * Every store/antique item recommendation is verified directly against `catalog.roster[hero]`,
 * and every Cogliacci damage figure is measured directly from `battles.json` (only computing
 * team damage shares when all 4 teammates in `clears.json` have recorded Cogliacci damage).
 */
export function createPlaybook(catalog, plans, notes, battles, clears, data) {
  // Measure verified N5 Cogliacci direct damage per hero from `battles.json`.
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
    // Team damage share requires complete teammate damage coverage across all 4 players in the clear.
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

  const itemEntry = (key, pool, lang, opts = {}) => {
    const rec = catalog.items[key] ?? catalog.parts[key];
    if (!rec) return null;
    const isAntique = pool.antiques.includes(key);
    const isStore = pool.store.includes(key);
    const source = opts.shopPart ? 'shop_part' : isAntique ? 'antique' : isStore ? 'store' : null;
    if (!source) return null;
    const parts = isAntique && Array.isArray(rec.parts)
      ? rec.parts.map((pk) => nameOf(catalog.items[pk] ?? catalog.parts[pk], lang))
      : null;
    return {
      key,
      name: nameOf(rec, lang),
      source,
      ...(parts?.length ? { parts } : {}),
      ...(opts.sellAfterAct3 ? { sell_after_act3: true } : {}),
    };
  };

  const pickFromPool = (keys, pool, lang, limit = 10) => {
    const out = [];
    for (const key of keys) {
      if (out.length >= limit) break;
      const entry = itemEntry(key, pool, lang);
      if (entry) out.push(entry);
    }
    return out;
  };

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
      cogliacci_verified_hp: data.cogliacci_verified_hp,
      cogliacci_hp_sample_n: data.cogliacci_hp_sample_n,
      verified_clears_sample_n: data.verified_clears_sample_n,
    };
  }

  function heroMeta(heroKey, lang) {
    const entry = data.heroes?.[heroKey];
    const pool = catalog.roster?.[heroKey];
    if (!entry || !pool) return null;
    const arch = data.archetypes[entry.archetype];
    const isEnabler = entry.archetype === 'team_enabler';
    const isRanged = entry.attack === 'ranged';
    const hasPhysPool = pool.store.includes('greater_crit') || pool.antiques.includes('dc_ballista');

    // Wave-clear bridge (Act I-III): verified strictly against pool + shop_part for ranged physical.
    const bridge = [];
    const pushBridge = (key, opts) => {
      const entry = itemEntry(key, pool, lang, opts);
      if (entry) bridge.push(entry);
    };
    if (pool.store.includes('bfury')) {
      pushBridge('bfury', { sellAfterAct3: true });
    }
    if (isRanged && !isEnabler && hasPhysPool && catalog.parts?.specialists_array) {
      pushBridge('specialists_array', { shopPart: true, sellAfterAct3: true });
    }
    if (pool.store.includes('mjollnir')) {
      pushBridge('mjollnir');
    }
    if (isRanged && pool.store.includes('hydras_breath') && bridge.length < 3) {
      pushBridge('hydras_breath');
    }

    const bootsOrder = isEnabler ? ENABLER_BOOTS_ORDER : isRanged ? RANGED_BOOTS_ORDER : CARRY_BOOTS_ORDER;
    const boots = pickFromPool(bootsOrder, pool, lang, 3);

    // Core 6-slot options: carriers prioritize physical/hybrid boss DPS; enablers prioritize team aura + CDR.
    const coreOrder = isEnabler
      ? ENABLER_CORE_ORDER
      : (hasPhysPool ? PHYS_CORE_ORDER : ENABLER_CORE_ORDER);
    const core = pickFromPool(coreOrder, pool, lang, 6);
    const auras = pickFromPool(TEAM_AURA_KEYS, pool, lang, 6);
    const saves = pickFromPool(SAVE_ORDER, pool, lang, 5);
    const lifesteal = pickFromPool(LIFESTEAL_ORDER, pool, lang, 5);
    const spellLifesteal = pickFromPool(SPELL_LIFESTEAL_ORDER, pool, lang, 4);
    const luxury = pickFromPool(LUXURY_ORDER, pool, lang, 4);
    const socketAnchors = pickFromPool(
      isEnabler || !hasPhysPool ? SOCKET_ANCHOR_ENABLER : SOCKET_ANCHOR_CARRY,
      pool,
      lang,
      4,
    );

    return {
      hero_key: heroKey,
      archetype: entry.archetype,
      archetype_label: nameOf(arch.label, lang),
      archetype_summary: nameOf(arch.summary, lang),
      attack: entry.attack,
      solo: entry.solo,
      solo_label: nameOf(data.solo_labels[entry.solo], lang),
      win_plan: nameOf(entry.win, lang),
      pitfall: nameOf(entry.pitfall, lang),
      has_daedalus_in_pool: pool.store.includes('greater_crit'),
      has_satanic_in_pool: pool.store.includes('satanic'),
      has_attack_lifesteal_in_pool: lifesteal.length > 0,
      has_spell_lifesteal_in_pool: spellLifesteal.length > 0,
      has_any_lifesteal_in_pool: lifesteal.length > 0 || spellLifesteal.length > 0,
      lifecycle: {
        bridge,
        boots,
        core,
        auras,
        saves,
        lifesteal,
        spell_lifesteal: spellLifesteal,
        luxury,
        socket_anchors: socketAnchors,
      },
      verified_cogliacci_sample: cogliacciSampleFor(heroKey),
    };
  }

  function archetypeOf(heroKey) {
    return data.heroes?.[heroKey]?.archetype ?? null;
  }

  function heroesByArchetype(archetype, lang) {
    const keys = Object.keys(catalog.roster).filter((hk) => !archetype || archetype === 'all' || data.heroes[hk]?.archetype === archetype);
    return keys.map((hk) => {
      const h = catalog.roster[hk];
      const entry = data.heroes[hk];
      const sample = cogliacciSampleFor(hk);
      return {
        key: hk,
        hero: nameOf(h, lang),
        archetype: entry.archetype,
        archetype_label: nameOf(data.archetypes[entry.archetype].label, lang),
        solo: entry.solo,
        solo_label: nameOf(data.solo_labels[entry.solo], lang),
        execution_tier: notes[hk]?.tier ?? null,
        role: plans[hk]?.role ?? null,
        has_daedalus: h.store.includes('greater_crit'),
        has_satanic: h.store.includes('satanic'),
        verified_cogliacci_max_damage: sample?.max_damage ?? null,
        verified_cogliacci_max_share_pct: sample?.max_share_pct ?? null,
      };
    });
  }

  function universalSummary(lang) {
    const u = data.universal;
    return {
      cogliacci_verified_hp: data.cogliacci_verified_hp,
      cogliacci_hp_sample_n: data.cogliacci_hp_sample_n,
      verified_clears_sample_n: data.verified_clears_sample_n,
      win_condition: {
        title: nameOf(u.win_condition.title, lang),
        body: nameOf(u.win_condition.body, lang),
      },
      physical_carry: {
        title: nameOf(u.physical_carry.title, lang),
        steps: nameOf(u.physical_carry.steps, lang),
      },
      team_enabler: {
        title: nameOf(u.team_enabler.title, lang),
        steps: nameOf(u.team_enabler.steps, lang),
      },
      sockets_and_exchange: {
        title: nameOf(u.sockets_and_exchange.title, lang),
        steps: nameOf(u.sockets_and_exchange.steps, lang),
      },
      archetypes: Object.fromEntries(
        ARCHETYPES.map((k) => [k, {
          key: k,
          label: nameOf(data.archetypes[k].label, lang),
          summary: nameOf(data.archetypes[k].summary, lang),
        }]),
      ),
    };
  }

  return { heroMeta, archetypeOf, heroesByArchetype, universalSummary, cogliacciSampleFor };
}
