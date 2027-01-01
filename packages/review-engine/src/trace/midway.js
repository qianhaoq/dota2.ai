/**
 * Pure Dark Carnival / Midway of Madness replay trace builder & query helpers.
 *
 * Consumes `trace/midway.jsonl`, `trace/events.jsonl`, and `trace/states.jsonl`
 * emitted by `dota-extract` and compacts them into `dota2.ai/midway-trace@1`.
 *
 * Invariants:
 * - Unknown is never false or zero: missing difficulty, missing socket arrays,
 *   unattributed relics, and deaths without a nearby pre-death state sample
 *   stay `null` (and surface explicit `gaps`).
 * - Pure ESM, zero Node I/O dependencies.
 */

export const MIDWAY_TRACE_SCHEMA = 'dota2.ai/midway-trace@1';
// 2: deaths the scoreboard does not count (the squad's own contest, a removal with no killer) are kept apart.
export const MIDWAY_TRACE_BUILD_VERSION = 2;

export const MIDWAY_BOSS_UNITS = Object.freeze({
  npc_dota_pugna_automaton: 'pugna',
  npc_dota_tidehunter_automaton: 'tidehunter',
  npc_dota_life_stealer_automaton: 'life_stealer',
  npc_dota_sven_automaton: 'sven',
  npc_dota_lich_automaton: 'lich',
  npc_dota_morphling_automaton: 'morphling',
  npc_dota_boss_cogliacci: 'cogliacci',
});

export const MIDWAY_SAVE_ITEMS = Object.freeze(new Set([
  'black_king_bar',
  'cyclone',
  'wind_waker',
  'blink',
  'arcane_blink',
  'overwhelming_blink',
  'swift_blink',
  'force_staff',
  'hurricane_pike',
  'force_boots',
  'dc_force_boots',
  'dc_minotaur_horn',
]));

const READY_SAVE_ITEMS = Object.freeze(new Set([
  ...MIDWAY_SAVE_ITEMS,
  'aeon_disk',
  'satanic',
  'manta',
  'glimmer_cape',
  'ghost',
  'ethereal_blade',
  'dc_trickster_cloak',
]));

const DAMAGE_TYPE_NAMES = Object.freeze({
  1: 'physical',
  2: 'magical',
  4: 'pure',
});

/**
 * Dota's custom teams (DOTA_TEAM_CUSTOM_1..8). The squad plays the event on a standard team. In the event's
 * contest between the squad's own heroes each hero is moved to a custom team of its own, and they kill one
 * another: the combat log records those as hero deaths, the scoreboard does not count them.
 */
const FIRST_CUSTOM_TEAM = 6;
const LAST_CUSTOM_TEAM = 13;

/**
 * Why a hero-death row of the combat log is not a death of the run, or null when it is one.
 *
 * Measured on three N4/N5 replays against their scoreboards (2026-12-19, 12 heroes, 174 rows): the rows left
 * after these two cases equal the scoreboard's deaths for every hero; with them the trace over-counted 8 of
 * the 12 (13 for a hero whose scoreboard says 8).
 *  - `squad_contest`: the hero was on a custom team when it died (26 rows) — the squad's heroes fighting
 *    one another.
 *  - `no_killer`: nothing killed it — attacker unknown, on no team (12 rows): the game removed the hero.
 * A row that does not say the target's team is counted as before; the trace says how many there were.
 * @param {Record<string, any>} row
 * @param {string} attacker
 * @returns {'squad_contest' | 'no_killer' | null}
 */
function offScoreboardDeath(row, attacker) {
  const team = row.target_team;
  if (Number.isInteger(team) && team >= FIRST_CUSTOM_TEAM && team <= LAST_CUSTOM_TEAM) return 'squad_contest';
  if ((!attacker || attacker === 'dota_unknown') && row.attacker_team === 0) return 'no_killer';
  return null;
}

const PRE_DEATH_STATE_MAX_GAP_SEC = 2.0;
const DEATH_DAMAGE_LOOKBACK_SEC = 5.0;
const LETHAL_DAMAGE_MAX_GAP_SEC = 0.5;
const SAVE_ACTIVATION_JITTER_SEC = 0.15;
const MAX_COGLIACCI_CASTS = 4;

/** @param {unknown} v */
const finiteNum = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
/** @param {unknown} v */
const posInt = (v) => (typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : null);
/** @param {unknown} v */
const nonNegInt = (v) => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null);
/** @param {number} n */
const round2 = (n) => Math.round(n * 100) / 100;

/** @param {unknown} unit */
export function midwayBossOfUnit(unit) {
  if (typeof unit !== 'string' || !unit) return null;
  return Object.hasOwn(MIDWAY_BOSS_UNITS, unit) ? MIDWAY_BOSS_UNITS[/** @type {keyof typeof MIDWAY_BOSS_UNITS} */ (unit)] : null;
}

/** @param {unknown} name */
export function normalizeMidwayHeroName(name) {
  if (typeof name !== 'string' || !name) return null;
  const s = name.trim().toLowerCase();
  if (s.startsWith('npc_dota_hero_')) return s.slice('npc_dota_hero_'.length);
  if (s.startsWith('cdota_unit_hero_')) return s.slice('cdota_unit_hero_'.length);
  return s;
}

/** @param {unknown} name */
export function stripItemPrefix(name) {
  if (typeof name !== 'string' || !name) return '';
  return name.startsWith('item_') ? name.slice(5) : name;
}

/** @param {unknown} trace */
export function isMidwayTrace(trace) {
  return Boolean(trace && typeof trace === 'object' && /** @type {any} */ (trace).schema === MIDWAY_TRACE_SCHEMA);
}

/**
 * Resolve a numeric difficulty from `m_nCustomGameDifficulty` into its label (`N1`..`N5`).
 * Unknown stays `null`.
 * @param {unknown} difficulty
 * @returns {string | null}
 */
export function midwayDifficultyLabel(difficulty) {
  const n = posInt(difficulty);
  return n != null && n <= 10 ? `N${n}` : null;
}

/**
 * Normalize a socket snapshot row from `midway.jsonl`.
 * Preserves `null` array (no manager entry / failed validation) vs `null` element (empty socket).
 * @param {unknown} rawSockets
 */
function normalizeSockets(rawSockets) {
  if (!Array.isArray(rawSockets)) return null;
  return rawSockets.map((s) => {
    if (s == null || typeof s !== 'object') return null;
    const obj = /** @type {Record<string, any>} */ (s);
    const key = typeof obj.key === 'string' && obj.key ? obj.key : null;
    const entity = typeof obj.entity === 'string' && obj.entity ? obj.entity : null;
    if (!key && !entity) return null;
    return {
      key,
      entity,
      rank: posInt(obj.rank),
      penalty: posInt(obj.penalty),
    };
  });
}

/** @param {unknown} rawItems */
function normalizeItems(rawItems) {
  if (!Array.isArray(rawItems)) return null;
  /** @type {Array<{ slot: number, key: string, sockets: Array<{ key: string | null, entity: string | null, rank: number | null, penalty: number | null } | null> | null }>} */
  const out = [];
  for (const raw of rawItems) {
    if (!raw || typeof raw !== 'object') continue;
    const obj = /** @type {Record<string, any>} */ (raw);
    const key = stripItemPrefix(obj.key);
    if (!key || key === 'dark_carnival_souvenir_activator') continue;
    const slot = nonNegInt(obj.slot) ?? out.length;
    out.push({
      slot,
      key,
      sockets: normalizeSockets(obj.sockets),
    });
  }
  return out;
}

/**
 * Compact stateful builder for `dota2.ai/midway-trace@1`.
 */
export function createMidwayTraceBuilder() {
  /** @type {Record<string, any> | null} */
  let metaRow = null;
  /** @type {Array<Record<string, any>>} */
  const bossContactRows = [];
  /** @type {Map<string, Record<string, any>>} */
  const bossWindowRows = new Map();
  /** @type {Array<Record<string, any>>} */
  const relicRows = [];
  /** @type {Record<string, any> | null} */
  let endKitRow = null;

  // Per-hero compact state snapshots (0.5s-thinned, keeping only fields needed for pre-death audits).
  // `ready_saves` is `null` whenever inventory (`items`) is missing or a save item lacks a numeric
  // cooldown and no other save was positively observed ready (unknown is never 0 / []).
  /** @type {Map<string, Array<{ t: number, hp: number | null, max_hp: number | null, controls: Record<string, boolean> | null, ready_saves: string[] | null, ready_saves_incomplete: boolean }>>} */
  const heroStates = new Map();

  // Event accumulators
  /** @type {Array<{ t: number, hero: string, attacker: string, inflictor: string | null, amount: number, damage_type: number | null }>} */
  const incomingHeroDamage = [];
  /** @type {Array<{ t: number, hero: string, killer: string, inflictor: string | null }>} */
  const heroDeathEvents = [];
  /** @type {Array<{ t: number, hero: string, why: 'squad_contest' | 'no_killer' }>} hero-death rows that are not deaths of the run */
  const offScoreboardDeaths = [];
  /** Counted deaths whose row did not say which team the hero was on: a contest death among them would not be seen. */
  let deathsWithoutTeam = 0;
  /** @type {Map<string, Map<string, Map<string, number>>>} boss -> hero -> source -> dmg */
  const heroToBossDmg = new Map();
  /** @type {Map<string, Map<string, Map<string, { amount: number, types: Set<number> }>>>} boss -> hero -> source -> {amount, types} */
  const bossToHeroDmg = new Map();
  /** @type {Map<string, Array<{ time: number, item: string }>>} hero -> defensive item uses */
  const itemUseEvents = new Map();
  /** @type {Map<string, Array<{ t: number, item: string }>>} hero -> exact-timestamp ready-save activations */
  const readySaveUseEvents = new Map();
  /** @type {Map<string, Array<{ time: number, key: string }>>} hero -> item purchases */
  const purchaseEvents = new Map();
  /** @type {Map<string, Array<{ time: number, ability: string }>>} hero -> ability casts */
  const abilityCastEvents = new Map();
  /** @type {Map<string, number>} hero -> box damage */
  const boxDamageByHero = new Map();
  /** @type {Map<string, number>} hero -> clown damage */
  const clownDamageByHero = new Map();
  /** @type {Map<string, { first: number, last: number, deaths: number[] }>} fallback boss windows from combat log */
  const fallbackBossWindows = new Map();
  let combatEventsCount = 0;

  /** @param {Record<string, any>} row */
  function addMidwayRow(row) {
    if (!row || typeof row !== 'object') return;
    switch (row.type) {
      case 'meta':
        metaRow = row;
        break;
      case 'boss_contact':
        if (typeof row.boss === 'string' && row.boss) bossContactRows.push(row);
        break;
      case 'boss_window':
        if (typeof row.boss === 'string' && row.boss) bossWindowRows.set(row.boss, row);
        break;
      case 'relic':
        if (typeof row.key === 'string' && row.key) relicRows.push(row);
        break;
      case 'end_kit':
        endKitRow = row;
        break;
      default:
        break;
    }
  }

  /** @param {Record<string, any>} row */
  function addState(row) {
    if (!row || typeof row !== 'object') return;
    const t = finiteNum(row.t);
    const hero = normalizeMidwayHeroName(row.hero);
    if (t == null || !hero) return;
    if (row.entity_kind && row.entity_kind !== 'real_hero') return;
    // Exclude dead / dying hero state samples (Source 2 life_state: 0 = alive; 1 = dying; 2 = dead)
    // so corpse snapshots at the death timestamp never replace live pre-death HP/controls/saves.
    const lifeState = nonNegInt(row.life_state);
    const hp = finiteNum(row.hp);
    if ((lifeState != null && lifeState !== 0) || (lifeState == null && hp === 0)) return;
    let list = heroStates.get(hero);
    if (!list) {
      list = [];
      heroStates.set(hero, list);
    }
    // Keep ~0.5s granularity to stay compact while preserving pre-death accuracy within 2s.
    if (list.length > 0 && t - list[list.length - 1].t < 0.45) return;
    /** @type {string[] | null} */
    let readySaves = null;
    let readySavesIncomplete = false;
    if (Array.isArray(row.items)) {
      /** @type {string[]} */
      const found = [];
      for (const it of row.items) {
        if (!it || typeof it !== 'object') {
          readySavesIncomplete = true;
          continue;
        }
        const slot = nonNegInt(it.slot);
        if (slot != null && slot > 5) continue;
        const key = stripItemPrefix(it.name ?? it.key);
        if (!READY_SAVE_ITEMS.has(key)) continue;
        const cd = finiteNum(it.cooldown);
        if (cd == null) {
          readySavesIncomplete = true;
          continue;
        }
        if (cd <= 0.05 && !found.includes(key)) {
          found.push(key);
        }
      }
      // Preserve `null` when a save item's cooldown was missing and nothing else was observed ready,
      // so missing telemetry never becomes a verified 0 / [].
      readySaves = readySavesIncomplete && found.length === 0 ? null : found;
    } else {
      readySaves = null;
      readySavesIncomplete = true;
    }
    const controls = row.controls && typeof row.controls === 'object' ? /** @type {Record<string, boolean>} */ (row.controls) : null;
    list.push({
      t: round2(t),
      hp,
      max_hp: finiteNum(row.max_hp),
      controls,
      ready_saves: readySaves,
      ready_saves_incomplete: readySavesIncomplete,
    });
  }

  /** @param {Record<string, any>} row */
  function addEvent(row) {
    if (!row || typeof row !== 'object') return;
    const t = finiteNum(row.t);
    const type = typeof row.type === 'string' ? row.type : '';
    if (t == null || !type) return;
    combatEventsCount += 1;

    const attacker = typeof row.attacker === 'string' ? row.attacker : '';
    const target = typeof row.target === 'string' ? row.target : '';
    const inflictor = typeof row.inflictor === 'string' && row.inflictor ? row.inflictor : null;
    const val = finiteNum(row.value);
    const dmgType = posInt(row.damage_type);

    if (type === 'DOTA_COMBATLOG_DAMAGE' && val != null && val > 0) {
      const attackerHero = row.attacker_hero === true && row.attacker_illusion !== true ? normalizeMidwayHeroName(attacker) : null;
      const targetHero = row.target_hero === true && row.target_illusion !== true ? normalizeMidwayHeroName(target) : null;
      const targetBoss = midwayBossOfUnit(target);
      const attackerBoss = midwayBossOfUnit(attacker);

      if (attackerHero && targetBoss) {
        let byHero = heroToBossDmg.get(targetBoss);
        if (!byHero) { byHero = new Map(); heroToBossDmg.set(targetBoss, byHero); }
        let bySource = byHero.get(attackerHero);
        if (!bySource) { bySource = new Map(); byHero.set(attackerHero, bySource); }
        const srcKey = inflictor ?? '__unspecified__';
        bySource.set(srcKey, (bySource.get(srcKey) ?? 0) + val);

        const fb = fallbackBossWindows.get(targetBoss) ?? { first: t, last: t, deaths: [] };
        if (t < fb.first) fb.first = t;
        if (t > fb.last) fb.last = t;
        fallbackBossWindows.set(targetBoss, fb);
      }

      if (attackerHero && target === 'npc_dota_cogliacci_summon_box') {
        boxDamageByHero.set(attackerHero, (boxDamageByHero.get(attackerHero) ?? 0) + val);
      }
      if (attackerHero && target === 'npc_dota_cogliacci_box_clown') {
        clownDamageByHero.set(attackerHero, (clownDamageByHero.get(attackerHero) ?? 0) + val);
      }

      if (targetHero) {
        incomingHeroDamage.push({
          t: round2(t),
          hero: targetHero,
          attacker,
          inflictor,
          amount: Math.round(val),
          damage_type: dmgType,
        });
        if (attackerBoss) {
          let byHero = bossToHeroDmg.get(attackerBoss);
          if (!byHero) { byHero = new Map(); bossToHeroDmg.set(attackerBoss, byHero); }
          let bySource = byHero.get(targetHero);
          if (!bySource) { bySource = new Map(); byHero.set(targetHero, bySource); }
          const srcKey = inflictor ?? '__unspecified__';
          const prev = bySource.get(srcKey) ?? { amount: 0, types: new Set() };
          prev.amount += val;
          if (dmgType != null) prev.types.add(dmgType);
          bySource.set(srcKey, prev);

          const fb = fallbackBossWindows.get(attackerBoss) ?? { first: t, last: t, deaths: [] };
          if (t < fb.first) fb.first = t;
          if (t > fb.last) fb.last = t;
          fallbackBossWindows.set(attackerBoss, fb);
        }
      }
      return;
    }

    if (type === 'DOTA_COMBATLOG_DEATH') {
      const targetBoss = midwayBossOfUnit(target);
      if (targetBoss) {
        const fb = fallbackBossWindows.get(targetBoss) ?? { first: t, last: t, deaths: [] };
        fb.deaths.push(round2(t));
        if (t > fb.last) fb.last = t;
        fallbackBossWindows.set(targetBoss, fb);
      }
      if (row.target_hero === true && row.target_illusion !== true) {
        const targetHero = normalizeMidwayHeroName(target);
        const why = targetHero ? offScoreboardDeath(row, attacker) : null;
        if (targetHero && why) {
          offScoreboardDeaths.push({ t: round2(t), hero: targetHero, why });
        } else if (targetHero) {
          if (!Number.isInteger(row.target_team)) deathsWithoutTeam += 1;
          heroDeathEvents.push({
            t: round2(t),
            hero: targetHero,
            killer: attacker,
            inflictor,
          });
        }
      }
      return;
    }

    if (type === 'DOTA_COMBATLOG_ITEM' && row.attacker_hero === true && row.attacker_illusion !== true) {
      const hero = normalizeMidwayHeroName(attacker);
      const itemKey = stripItemPrefix(inflictor ?? row.value_name ?? '');
      if (hero && READY_SAVE_ITEMS.has(itemKey)) {
        let preciseList = readySaveUseEvents.get(hero);
        if (!preciseList) { preciseList = []; readySaveUseEvents.set(hero, preciseList); }
        preciseList.push({ t: round2(t), item: itemKey });
      }
      if (hero && MIDWAY_SAVE_ITEMS.has(itemKey)) {
        let list = itemUseEvents.get(hero);
        if (!list) { list = []; itemUseEvents.set(hero, list); }
        list.push({ time: Math.round(t), item: itemKey });
      }
      return;
    }

    if (type === 'DOTA_COMBATLOG_PURCHASE') {
      const hero = normalizeMidwayHeroName(target || attacker);
      const itemKey = stripItemPrefix(row.value_name ?? '');
      if (hero && itemKey && !itemKey.startsWith('recipe_') && !itemKey.startsWith('dark_carnival_')) {
        let list = purchaseEvents.get(hero);
        if (!list) { list = []; purchaseEvents.set(hero, list); }
        list.push({ time: Math.round(t), key: itemKey });
      }
      return;
    }

    if (type === 'DOTA_COMBATLOG_ABILITY' && row.attacker_hero === true && row.attacker_illusion !== true && inflictor) {
      const hero = normalizeMidwayHeroName(attacker);
      if (hero) {
        let list = abilityCastEvents.get(hero);
        if (!list) { list = []; abilityCastEvents.set(hero, list); }
        list.push({ time: Math.round(t), ability: inflictor });
      }
    }
  }

  /**
   * Find the nearest state sample at or immediately before `deathT` (within PRE_DEATH_STATE_MAX_GAP_SEC).
   * @param {string} hero
   * @param {number} deathT
   */
  function preDeathStateOf(hero, deathT) {
    const list = heroStates.get(hero);
    if (!list || list.length === 0) return null;
    // Binary search for largest index with list[i].t <= deathT
    let lo = 0;
    let hi = list.length - 1;
    let best = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid].t <= deathT) {
        best = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    if (best < 0) return null;
    const sample = list[best];
    const gap = round2(deathT - sample.t);
    if (gap > PRE_DEATH_STATE_MAX_GAP_SEC) return null;
    return { sample, gap };
  }

  /** @param {{ match_id?: number | null, extractor?: Record<string, any> | null, has_combat_events?: boolean }} [meta] */
  function finish(meta = {}) {
    const hasCombatEvents = meta?.has_combat_events === false ? false : combatEventsCount > 0;
    const matchId = posInt(metaRow?.match_id) ?? posInt(meta?.match_id);
    const difficulty = posInt(metaRow?.difficulty);
    const gameMode = nonNegInt(metaRow?.game_mode);
    const gameWinner = posInt(metaRow?.game_winner);
    const win = gameWinner === 2 ? true : gameWinner === 3 ? false : null;

    /** @type {Array<{ slot: number, hero: string, hero_unit: string | null }>} */
    const heroes = Array.isArray(metaRow?.heroes)
      ? metaRow.heroes
        .filter((/** @type {any} */ h) => h && typeof h.hero === 'string' && h.hero)
        .map((/** @type {any} */ h) => ({
          slot: nonNegInt(h.slot) ?? 0,
          hero: String(h.hero),
          hero_unit: typeof h.hero_unit === 'string' ? h.hero_unit : null,
        }))
        .sort((/** @type {{ slot: number }} */ a, /** @type {{ slot: number }} */ b) => a.slot - b.slot)
      : [];

    const slotByHero = new Map(heroes.map((h) => [h.hero, h.slot]));

    // Determine ordered boss keys from bossContactRows + bossWindowRows + fallbackBossWindows
    /** @type {string[]} */
    const bossKeys = [];
    const addBossKey = (/** @type {string} */ k) => { if (k && !bossKeys.includes(k)) bossKeys.push(k); };
    for (const c of bossContactRows) addBossKey(c.boss);
    for (const k of bossWindowRows.keys()) addBossKey(k);
    for (const k of fallbackBossWindows.keys()) addBossKey(k);

    const contactByBoss = new Map(bossContactRows.map((c) => [c.boss, c]));

    const bossFights = bossKeys.map((boss) => {
      const contact = contactByBoss.get(boss) ?? null;
      const winRow = bossWindowRows.get(boss) ?? null;
      const fb = fallbackBossWindows.get(boss) ?? null;
      const contactT = finiteNum(contact?.t) ?? finiteNum(winRow?.first_damage_t) ?? (fb ? round2(fb.first) : null);
      const endT = finiteNum(winRow?.last_damage_t) ?? finiteNum(winRow?.death_t) ?? (fb ? round2(fb.last) : contactT);
      const deathsT = Array.isArray(winRow?.deaths_t)
        ? winRow.deaths_t.map(finiteNum).filter((/** @type {number | null} */ v) => v != null)
        : (fb ? fb.deaths : []);
      const deathT = finiteNum(winRow?.death_t) ?? (deathsT.length ? deathsT[deathsT.length - 1] : null);
      const killed = typeof winRow?.killed === 'boolean' ? winRow.killed : deathsT.length > 0;
      const durationSec = contactT != null && endT != null && endT >= contactT ? round2(endT - contactT) : null;

      const contactHeroMap = new Map(
        (Array.isArray(contact?.heroes) ? contact.heroes : []).map((/** @type {any} */ h) => [String(h.hero), h]),
      );
      const fightHeroKeys = heroes.length
        ? heroes.map((h) => h.hero)
        : [...new Set([...contactHeroMap.keys(), ...(heroToBossDmg.get(boss)?.keys() ?? []), ...(bossToHeroDmg.get(boss)?.keys() ?? [])])];

      const fightHeroes = fightHeroKeys.map((heroKey) => {
        const snap = contactHeroMap.get(heroKey) ?? null;
        const dealtMap = heroToBossDmg.get(boss)?.get(heroKey) ?? null;
        const dealtSources = dealtMap && dealtMap.size > 0
          ? [...dealtMap.entries()]
            .map(([src, amt]) => ({ source: src === '__unspecified__' ? null : src, amount: Math.round(amt) }))
            .sort((a, b) => b.amount - a.amount)
          : null;
        const dealtTotal = dealtSources ? dealtSources.reduce((s, r) => s + r.amount, 0) : null;

        const takenMap = bossToHeroDmg.get(boss)?.get(heroKey) ?? null;
        const takenSources = takenMap && takenMap.size > 0
          ? [...takenMap.entries()]
            .map(([src, rec]) => ({
              source: src === '__unspecified__' ? null : src,
              amount: Math.round(rec.amount),
              damage_types: [...rec.types].sort((a, b) => a - b).map((dt) => DAMAGE_TYPE_NAMES[/** @type {1|2|4} */ (dt)] ?? String(dt)),
            }))
            .sort((a, b) => b.amount - a.amount)
          : null;
        const takenTotal = takenSources ? takenSources.reduce((s, r) => s + r.amount, 0) : null;

        // Defensive item activations strictly inside [contactT, endT]
        let defensiveUses = null;
        if (contactT != null && endT != null && combatEventsCount > 0) {
          const uses = (itemUseEvents.get(heroKey) ?? []).filter((u) => u.time >= Math.floor(contactT) && u.time <= Math.ceil(endT));
          defensiveUses = uses.length > 0 ? uses : null;
        }

        const deathsInFight = hasCombatEvents && contactT != null && endT != null
          ? heroDeathEvents.filter((d) => d.hero === heroKey && d.t >= contactT - 1 && d.t <= endT + 1).length
          : null;

        return {
          slot: nonNegInt(snap?.slot) ?? slotByHero.get(heroKey) ?? null,
          hero: heroKey,
          hp: finiteNum(snap?.hp),
          max_hp: finiteNum(snap?.max_hp),
          level: posInt(snap?.level),
          items: snap ? normalizeItems(snap.items) : null,
          damage_dealt_total: dealtTotal,
          damage_dealt_by_source: dealtSources,
          damage_taken_total: takenTotal,
          damage_taken_by_source: takenSources,
          defensive_uses: defensiveUses,
          deaths_in_fight: deathsInFight,
        };
      });

      return {
        boss,
        boss_unit: typeof contact?.boss_unit === 'string' ? contact.boss_unit : (typeof winRow?.boss_unit === 'string' ? winRow.boss_unit : null),
        contact_t: contactT,
        end_t: endT,
        death_t: deathT,
        deaths_t: deathsT,
        killed,
        duration_sec: durationSec,
        heroes: fightHeroes,
      };
    });

    // Map boss summons (e.g. Cogliacci box/clown) and in-window deaths to their encounter boss
    // without polluting direct boss-body damage totals.
    const bossOfDeathUnit = (/** @type {unknown} */ unit) => {
      const direct = midwayBossOfUnit(unit);
      if (direct) return direct;
      if (typeof unit === 'string' && unit.startsWith('npc_dota_cogliacci_')) return 'cogliacci';
      return null;
    };
    const bossWindowForTime = (/** @type {number} */ deathT) => {
      const hit = bossFights.find(
        (bf) => bf.contact_t != null && bf.end_t != null && deathT >= bf.contact_t - 1 && deathT <= bf.end_t + 1,
      );
      return hit?.boss ?? null;
    };

    // Build per-death diagnostics with strictly correlated lethal damage + pre-death state reconciled
    // against any defensive item activations observed between the state sample and death.
    const deaths = heroDeathEvents.map((d) => {
      const recent = incomingHeroDamage
        .filter((e) => e.hero === d.hero && e.t <= d.t + 0.1 && e.t >= d.t - DEATH_DAMAGE_LOOKBACK_SEC)
        .slice(-8);
      // Only treat an incoming hit as the lethal blow when it is close to the death tick AND
      // consistent with the recorded death's killer and inflictor. Otherwise leave lethal_damage
      // and damage_type null rather than misattributing an earlier unrelated hit.
      const lethalCandidates = recent.filter((e) => {
        if (d.t - e.t > LETHAL_DAMAGE_MAX_GAP_SEC) return false;
        if (d.killer && e.attacker && e.attacker !== d.killer) return false;
        if (d.inflictor && e.inflictor !== d.inflictor) return false;
        return true;
      });
      const lethal = lethalCandidates.length > 0 ? lethalCandidates[lethalCandidates.length - 1] : null;
      const bossKey = bossOfDeathUnit(d.killer)
        ?? (lethal ? bossOfDeathUnit(lethal.attacker) : null)
        ?? bossWindowForTime(d.t);
      const pre = preDeathStateOf(d.hero, d.t);
      let readyDefensiveItems = pre ? pre.sample.ready_saves : null;
      const readyDefensiveIncomplete = pre ? pre.sample.ready_saves_incomplete : true;
      if (pre && Array.isArray(readyDefensiveItems) && readyDefensiveItems.length > 0) {
        const heroActivations = readySaveUseEvents.get(d.hero) ?? [];
        const activatedBetween = new Set(
          heroActivations
            .filter((u) => u.t >= pre.sample.t - SAVE_ACTIVATION_JITTER_SEC && u.t <= d.t + SAVE_ACTIVATION_JITTER_SEC)
            .map((u) => u.item),
        );
        if (activatedBetween.size > 0) {
          const remaining = readyDefensiveItems.filter((k) => !activatedBetween.has(k));
          readyDefensiveItems = readyDefensiveIncomplete && remaining.length === 0 ? null : remaining;
        }
      }
      return {
        t: d.t,
        hero: d.hero,
        slot: slotByHero.get(d.hero) ?? null,
        killer: d.killer || null,
        boss: bossKey,
        fatal_ability: d.inflictor ?? lethal?.inflictor ?? null,
        lethal_damage: lethal?.amount ?? null,
        damage_type: lethal?.damage_type != null ? (DAMAGE_TYPE_NAMES[/** @type {1|2|4} */ (lethal.damage_type)] ?? String(lethal.damage_type)) : null,
        recent_damage: recent.map((e) => ({
          t: e.t,
          attacker: e.attacker || null,
          inflictor: e.inflictor,
          amount: e.amount,
          damage_type: e.damage_type != null ? (DAMAGE_TYPE_NAMES[/** @type {1|2|4} */ (e.damage_type)] ?? String(e.damage_type)) : null,
        })),
        pre_death_hp: pre?.sample.hp ?? null,
        pre_death_max_hp: pre?.sample.max_hp ?? null,
        pre_death_controls: pre?.sample.controls ?? null,
        ready_defensive_items: readyDefensiveItems,
        ready_defensive_incomplete: readyDefensiveIncomplete,
        state_sample_gap_sec: pre ? pre.gap : null,
      };
    });

    // Cogliacci opening ability casts (first 4 identifiable casts from first Cogliacci contact)
    const cogliacciFight = bossFights.find((b) => b.boss === 'cogliacci');
    /** @type {Record<string, Array<{ time: number, ability: string }>>} */
    const cogliacciCasts = {};
    const cogliacciContact = cogliacciFight?.contact_t ?? null;
    if (cogliacciContact != null) {
      for (const [heroKey, casts] of abilityCastEvents.entries()) {
        const picked = casts
          .filter((c) => c.time >= Math.floor(cogliacciContact))
          .slice(0, MAX_COGLIACCI_CASTS);
        if (picked.length > 0) cogliacciCasts[heroKey] = picked;
      }
    }

    /** @type {Record<string, Array<{ time: number, key: string }>>} */
    const purchases = {};
    for (const [heroKey, list] of purchaseEvents.entries()) {
      purchases[heroKey] = list.slice(0, 40);
    }

    /** @type {Record<string, number | null>} */
    const boxDamage = {};
    /** @type {Record<string, number | null>} */
    const clownDamage = {};
    for (const h of heroes) {
      boxDamage[h.hero] = boxDamageByHero.has(h.hero) ? Math.round(boxDamageByHero.get(h.hero) ?? 0) : null;
      clownDamage[h.hero] = clownDamageByHero.has(h.hero) ? Math.round(clownDamageByHero.get(h.hero) ?? 0) : null;
    }

    const relics = relicRows.map((r) => ({
      key: String(r.key),
      t: finiteNum(r.t),
      owner_slot: r.attributable === true ? nonNegInt(r.owner_slot) : null,
      owner_hero: r.attributable === true && typeof r.owner_hero === 'string' ? r.owner_hero : null,
      attributable: r.attributable === true,
    }));

    const endKit = endKitRow && Array.isArray(endKitRow.heroes)
      ? {
        t: finiteNum(endKitRow.t),
        heroes: endKitRow.heroes.map((/** @type {any} */ h) => ({
          slot: nonNegInt(h.slot),
          hero: typeof h.hero === 'string' ? h.hero : null,
          items: normalizeItems(h.items),
        })),
      }
      : null;

    const cogliacciDeath = cogliacciFight?.death_t ?? null;
    const playbackSec = finiteNum(metaRow?.playback_time);
    const durationSec = cogliacciDeath != null
      ? Math.round(cogliacciDeath)
      : (endKit?.t != null ? Math.round(endKit.t) : (playbackSec != null ? Math.round(playbackSec) : null));

    return {
      schema: MIDWAY_TRACE_SCHEMA,
      build: MIDWAY_TRACE_BUILD_VERSION,
      match_id: matchId,
      game_mode: gameMode,
      game_winner: gameWinner,
      win,
      difficulty,
      difficulty_label: midwayDifficultyLabel(difficulty),
      cogliacci_ability_level: posInt(metaRow?.cogliacci_ability_level),
      cogliacci_ability_count: nonNegInt(metaRow?.cogliacci_ability_count) ?? 0,
      duration_sec: durationSec,
      game_start_source: typeof metaRow?.game_start_source === 'string' ? metaRow.game_start_source : null,
      affix_manager_seen: metaRow?.affix_manager_seen === true,
      has_combat_events: hasCombatEvents,
      warnings: Array.isArray(metaRow?.warnings) ? metaRow.warnings.map(String) : [],
      heroes,
      relics,
      boss_fights: bossFights,
      deaths: hasCombatEvents ? deaths : null,
      // Hero-death rows the scoreboard does not count: never in `deaths`, never in a fight's `deaths_in_fight`.
      deaths_off_scoreboard: hasCombatEvents ? offScoreboardDeaths : null,
      deaths_without_team: hasCombatEvents ? deathsWithoutTeam : null,
      purchases,
      cogliacci_casts: cogliacciCasts,
      box_damage: boxDamage,
      clown_damage: clownDamage,
      end_kit: endKit,
      extractor: meta?.extractor ?? null,
    };
  }

  return { addMidwayRow, addState, addEvent, finish };
}

/**
 * Query a parsed Midway trace for one hero's boss-fight audit (items, sockets,
 * eldritch penalties, direct boss damage dealt & taken, defensive item uses, deaths).
 *
 * @param {any} trace
 * @param {{ hero: string, boss?: string | null }} opts
 */
export function midwayBossAudit(trace, { hero, boss = null }) {
  if (!isMidwayTrace(trace)) return null;
  const heroKey = normalizeMidwayHeroName(hero);
  if (!heroKey) return null;
  const fights = Array.isArray(trace.boss_fights) ? trace.boss_fights : [];
  const filtered = boss ? fights.filter((/** @type {any} */ f) => f.boss === boss) : fights;
  const gaps = [];
  const hasCombatEvents = trace.has_combat_events !== false;
  if (!hasCombatEvents) gaps.push('combat_events_missing_damage_and_deaths_unknown');
  if (fights.length === 0) gaps.push('no_boss_fights_recorded_in_trace');
  if (trace.difficulty == null) gaps.push('difficulty_not_in_replay_rules');
  if (!trace.affix_manager_seen) gaps.push('affix_manager_not_observed_sockets_unknown');
  if (Array.isArray(trace.warnings) && trace.warnings.length > 0) {
    for (const w of trace.warnings) gaps.push(`extractor_warning:${w}`);
  }
  gaps.push('direct_boss_damage_may_omit_summons');
  gaps.push('defensive_item_use_does_not_prove_avoidance');

  const rows = filtered.map((/** @type {any} */ f) => {
    const h = Array.isArray(f.heroes) ? f.heroes.find((/** @type {any} */ x) => x.hero === heroKey) ?? null : null;
    if (!h || h.items === null) {
      if (!gaps.includes('some_boss_contacts_missing_inventory_snapshot')) gaps.push('some_boss_contacts_missing_inventory_snapshot');
    } else if (h.items.some((/** @type {any} */ it) => it.sockets === null)) {
      if (!gaps.includes('some_items_missing_socket_records')) gaps.push('some_items_missing_socket_records');
    }
    return {
      boss: f.boss,
      contact_t: f.contact_t ?? null,
      end_t: f.end_t ?? null,
      death_t: f.death_t ?? null,
      killed: f.killed === true,
      duration_sec: f.duration_sec ?? null,
      hp_at_contact: h?.hp ?? null,
      max_hp_at_contact: h?.max_hp ?? null,
      level_at_contact: h?.level ?? null,
      items: h?.items ?? null,
      damage_dealt_total: hasCombatEvents ? (h?.damage_dealt_total ?? null) : null,
      damage_dealt_by_source: hasCombatEvents ? (h?.damage_dealt_by_source ?? null) : null,
      damage_taken_total: hasCombatEvents ? (h?.damage_taken_total ?? null) : null,
      damage_taken_by_source: hasCombatEvents ? (h?.damage_taken_by_source ?? null) : null,
      defensive_uses: hasCombatEvents ? (h?.defensive_uses ?? null) : null,
      deaths_in_fight: hasCombatEvents ? (h?.deaths_in_fight ?? null) : null,
      ...(f.boss === 'cogliacci' ? {
        box_damage: trace.box_damage?.[heroKey] ?? null,
        clown_damage: trace.clown_damage?.[heroKey] ?? null,
        opening_casts: trace.cogliacci_casts?.[heroKey] ?? null,
      } : {}),
    };
  });

  if (rows.length === 0) gaps.push(boss ? `boss_${boss}_not_observed_in_replay` : 'no_boss_fights_observed_in_replay');

  return {
    verified_difficulty: trace.difficulty_label ?? null,
    difficulty_number: trace.difficulty ?? null,
    win: trace.win ?? null,
    duration_sec: trace.duration_sec ?? null,
    hero: heroKey,
    boss_fights: rows,
    gaps,
  };
}

/**
 * Query a parsed Midway trace for one hero's death audit (lethal ability,
 * incoming damage burst, pre-death HP/controls, ready-unused defensive saves).
 *
 * @param {any} trace
 * @param {{ hero: string, boss?: string | null }} opts
 */
export function midwayDeathAudit(trace, { hero, boss = null }) {
  if (!isMidwayTrace(trace)) return null;
  const heroKey = normalizeMidwayHeroName(hero);
  if (!heroKey) return null;
  if (trace.has_combat_events === false || !Array.isArray(trace.deaths)) {
    return {
      verified_difficulty: trace.difficulty_label ?? null,
      hero: heroKey,
      total_deaths: null,
      deaths_with_pre_death_state: null,
      deaths_with_ready_unused_save: null,
      not_counted_as_deaths: null,
      deaths: null,
      gaps: ['combat_events_missing_deaths_unknown'],
    };
  }
  const all = trace.deaths.filter((/** @type {any} */ d) => d.hero === heroKey);
  const filtered = boss ? all.filter((/** @type {any} */ d) => d.boss === boss) : all;
  const gaps = [];
  // What the combat log calls a hero death and the scoreboard does not: the whole run's, whatever boss was asked for.
  const off = Array.isArray(trace.deaths_off_scoreboard)
    ? trace.deaths_off_scoreboard.filter((/** @type {any} */ d) => d.hero === heroKey)
    : null;
  const notCounted = off
    ? {
        in_squad_contest: off.filter((/** @type {any} */ d) => d.why === 'squad_contest').length,
        removed_with_no_killer: off.filter((/** @type {any} */ d) => d.why === 'no_killer').length,
      }
    : null;
  if (!off) {
    // A trace from before these were told apart: its deaths may include them.
    gaps.push('trace_predates_scoreboard_death_filter_total_may_include_squad_contest_deaths');
  } else if (Number.isInteger(trace.deaths_without_team) && trace.deaths_without_team > 0) {
    gaps.push('some_death_rows_lack_team_squad_contest_deaths_may_be_counted');
  }
  if (filtered.some((/** @type {any} */ d) => d.state_sample_gap_sec == null)) {
    gaps.push('some_deaths_lack_pre_death_state_sample_ready_saves_unknown');
  }
  if (filtered.some((/** @type {any} */ d) => d.state_sample_gap_sec != null && (d.ready_defensive_items === null || d.ready_defensive_incomplete === true))) {
    gaps.push('some_deaths_lack_complete_item_cooldown_telemetry');
  }
  if (filtered.some((/** @type {any} */ d) => d.lethal_damage == null)) {
    gaps.push('some_deaths_lack_correlated_lethal_damage_event');
  }
  gaps.push('ready_defensive_item_does_not_prove_cast_was_possible_if_instant_kill_or_locked');

  let unusedSaveDeathCount = 0;
  let knownStateDeathCount = 0;
  for (const d of filtered) {
    if (Array.isArray(d.ready_defensive_items)) {
      if (d.ready_defensive_items.length > 0) {
        knownStateDeathCount += 1;
        unusedSaveDeathCount += 1;
      } else if (d.ready_defensive_incomplete !== true) {
        knownStateDeathCount += 1;
      }
    }
  }

  return {
    verified_difficulty: trace.difficulty_label ?? null,
    hero: heroKey,
    total_deaths: filtered.length,
    deaths_with_pre_death_state: knownStateDeathCount,
    deaths_with_ready_unused_save: knownStateDeathCount > 0 ? unusedSaveDeathCount : null,
    not_counted_as_deaths: notCounted,
    deaths: filtered,
    gaps,
  };
}

/**
 * Select the latest boss fight in a Midway trace using the canonical `end_t ?? death_t ?? contact_t`
 * timestamp priority. If multiple fights exist and any lacks a finite timestamp, ordering is unknown
 * (`latestFight: null, orderUnknown: true`) rather than guessing.
 *
 * @param {any[]} fights
 * @returns {{ latestFight: any | null, orderUnknown: boolean }}
 */
export function selectLatestMidwayBossFight(fights) {
  if (!Array.isArray(fights) || fights.length === 0) {
    return { latestFight: null, orderUnknown: false };
  }
  if (fights.length === 1) {
    return { latestFight: fights[0], orderUnknown: false };
  }
  const fightTimestamp = (/** @type {any} */ f) => finiteNum(f?.end_t) ?? finiteNum(f?.death_t) ?? finiteNum(f?.contact_t);
  const timed = fights.map((/** @type {any} */ f) => ({ f, ts: fightTimestamp(f) }));
  if (timed.every((x) => x.ts != null)) {
    timed.sort((a, b) => /** @type {number} */ (a.ts) - /** @type {number} */ (b.ts));
    return { latestFight: timed[timed.length - 1].f, orderUnknown: false };
  }
  return { latestFight: null, orderUnknown: true };
}

/**
 * Full 4-player live `.dem` squad audit across every hero and boss fight in the trace:
 * boss progression, direct boss damage share, total deaths, ready-unused defensive saves,
 * defensive activations, Cogliacci box/clown damage, and latest boss-contact socket/penalty health.
 *
 * Strictly preserves `null` + `gaps` whenever combat events, pre-death states, or boss-contact
 * inventories are missing.
 *
 * @param {any} trace
 */
export function midwayTeamAudit(trace) {
  if (!isMidwayTrace(trace)) return null;
  const hasCombatEvents = trace.has_combat_events !== false;
  const fights = Array.isArray(trace.boss_fights) ? trace.boss_fights : [];
  const heroesList = Array.isArray(trace.heroes) ? trace.heroes : [];
  const gaps = [];
  // A partial extract still supports individual observations. Its subtotal
  // cannot be used as the denominator of a four-player damage share.
  const roster = new Set(heroesList.map(h => normalizeMidwayHeroName(h?.hero)).filter(Boolean));
  const completeRoster = heroesList.length === 4 && roster.size === 4;
  if (!completeRoster) gaps.push('incomplete_squad_roster');
  if (!hasCombatEvents) gaps.push('combat_events_missing_damage_and_deaths_unknown');
  if (fights.length === 0) gaps.push('no_boss_fights_recorded_in_trace');
  if (trace.difficulty == null) gaps.push('difficulty_not_in_replay_rules');
  if (!trace.affix_manager_seen) gaps.push('affix_manager_not_observed_sockets_unknown');
  if (Array.isArray(trace.warnings) && trace.warnings.length > 0) {
    for (const w of trace.warnings) gaps.push(`extractor_warning:${w}`);
  }
  gaps.push('direct_boss_damage_may_omit_summons');
  gaps.push('box_and_clown_damage_totals_do_not_prove_successful_rescues_or_item_returns');

  const bossProgression = fights.map((/** @type {any} */ f) => {
    const fHeroes = Array.isArray(f.heroes) ? f.heroes : [];
    let teamDeaths = null;
    const present = new Set(fHeroes.map(h => normalizeMidwayHeroName(h?.hero)).filter(key => roster.has(key)));
    if (hasCombatEvents && completeRoster && present.size === 4 && fHeroes.length === 4) {
      const counts = fHeroes.map((/** @type {any} */ h) => h?.deaths_in_fight).filter((/** @type {any} */ n) => typeof n === 'number');
      if (counts.length === fHeroes.length) {
        teamDeaths = counts.reduce((a, b) => a + b, 0);
      } else if (!gaps.includes('some_boss_fights_missing_hero_death_counts')) {
        gaps.push('some_boss_fights_missing_hero_death_counts');
      }
    }
    return {
      boss: f.boss,
      contact_t: f.contact_t ?? null,
      end_t: f.end_t ?? null,
      death_t: f.death_t ?? null,
      killed: f.killed === true,
      duration_sec: f.duration_sec ?? null,
      team_deaths: teamDeaths,
    };
  });

  const { latestFight, orderUnknown } = selectLatestMidwayBossFight(fights);
  if (orderUnknown && !gaps.includes('boss_fight_order_unknown_missing_timestamps')) {
    gaps.push('boss_fight_order_unknown_missing_timestamps');
  }
  const rawRows = heroesList.map((/** @type {any} */ h) => {
    const heroKey = normalizeMidwayHeroName(h.hero) ?? String(h.hero);
    const deathAudit = midwayDeathAudit(trace, { hero: heroKey });
    for (const g of deathAudit?.gaps ?? []) {
      if (!gaps.includes(g)) gaps.push(g);
    }
    const totalDeaths = deathAudit?.total_deaths ?? null;
    const knownStateDeaths = deathAudit?.deaths_with_pre_death_state ?? null;
    const readySavesComplete = totalDeaths != null && knownStateDeaths != null && knownStateDeaths === totalDeaths;
    const observedUnusedSaves = deathAudit?.deaths_with_ready_unused_save ?? null;
    let dealtSum = 0;
    let dealtFightsCount = 0;
    let takenSum = 0;
    let takenFightsCount = 0;
    let defUses = 0;
    let defUsesFightsCount = 0;

    for (const f of fights) {
      const fh = Array.isArray(f.heroes) ? f.heroes.find((/** @type {any} */ x) => x.hero === heroKey) : null;
      if (!fh) continue;
      if (hasCombatEvents) {
        if (typeof fh.damage_dealt_total === 'number') {
          dealtSum += fh.damage_dealt_total;
          dealtFightsCount += 1;
        }
        if (typeof fh.damage_taken_total === 'number') {
          takenSum += fh.damage_taken_total;
          takenFightsCount += 1;
        }
        if (Array.isArray(fh.defensive_uses)) {
          defUses += fh.defensive_uses.length;
          defUsesFightsCount += 1;
        } else if (f.contact_t != null && f.end_t != null) {
          defUsesFightsCount += 1;
        }
      }
    }

    const damageDealtComplete = hasCombatEvents && fights.length > 0 && dealtFightsCount === fights.length;
    const damageTakenComplete = hasCombatEvents && fights.length > 0 && takenFightsCount === fights.length;
    const defUsesComplete = hasCombatEvents && fights.length > 0 && defUsesFightsCount === fights.length;
    if (hasCombatEvents && fights.length > 0 && (!damageDealtComplete || !damageTakenComplete)) {
      if (!gaps.includes('partial_boss_damage_telemetry_some_fights_or_heroes_unrecorded')) {
        gaps.push('partial_boss_damage_telemetry_some_fights_or_heroes_unrecorded');
      }
    }

    // Strictly evaluate the latest boss contact only — never fall back to an earlier boss snapshot and label it as the latest boss.
    const latestFh = latestFight && Array.isArray(latestFight.heroes)
      ? latestFight.heroes.find((/** @type {any} */ x) => x.hero === heroKey) ?? null
      : null;
    const latestBossWithItems = latestFh && Array.isArray(latestFh.items)
      ? { boss: latestFight.boss, items: latestFh.items }
      : null;

    let latestBossSockets = null;
    let hasDefensiveSave = null;
    let heldDefensiveSaves = null;
    if (latestBossWithItems) {
      let totalSockets = 0;
      let emptySockets = 0;
      let itemsMissingSockets = 0;
      /** @type {number[]} */
      const penalties = [];
      /** @type {string[]} */
      const savesHeld = [];
      for (const it of latestBossWithItems.items) {
        if (it?.key && READY_SAVE_ITEMS.has(it.key) && !savesHeld.includes(it.key)) {
          savesHeld.push(it.key);
        }
        if (it?.sockets === null) {
          itemsMissingSockets += 1;
          continue;
        }
        if (Array.isArray(it?.sockets)) {
          totalSockets += it.sockets.length;
          for (const s of it.sockets) {
            if (!s) {
              emptySockets += 1;
            } else if (posInt(s.penalty) != null) {
              penalties.push(s.penalty);
            }
          }
        }
      }
      if (itemsMissingSockets > 0 && !gaps.includes('some_items_missing_socket_records')) {
        gaps.push('some_items_missing_socket_records');
      }
      const socketsComplete = trace.affix_manager_seen === true && itemsMissingSockets === 0;
      const anySocketsObserved = trace.affix_manager_seen === true && itemsMissingSockets < latestBossWithItems.items.length;
      hasDefensiveSave = savesHeld.length > 0;
      heldDefensiveSaves = savesHeld;
      latestBossSockets = {
        boss: latestBossWithItems.boss,
        total_items: latestBossWithItems.items.length,
        sockets_complete: socketsComplete,
        total_sockets: socketsComplete ? totalSockets : null,
        empty_sockets: socketsComplete ? emptySockets : null,
        observed_empty_sockets: anySocketsObserved ? emptySockets : null,
        penalty_ids: socketsComplete ? penalties : null,
        observed_penalty_ids: anySocketsObserved && penalties.length > 0 ? penalties : null,
        items_missing_sockets: itemsMissingSockets,
      };
    } else if (fights.length > 0 && !gaps.includes('some_heroes_missing_latest_boss_contact_inventory')) {
      gaps.push('some_heroes_missing_latest_boss_contact_inventory');
    }

    return {
      slot: nonNegInt(h.slot),
      hero: heroKey,
      total_boss_damage_dealt: damageDealtComplete ? dealtSum : null,
      observed_boss_damage_dealt: hasCombatEvents && dealtFightsCount > 0 ? dealtSum : null,
      boss_damage_fights_observed: hasCombatEvents ? dealtFightsCount : null,
      boss_fights_total: fights.length,
      total_boss_damage_taken: damageTakenComplete ? takenSum : null,
      observed_boss_damage_taken: hasCombatEvents && takenFightsCount > 0 ? takenSum : null,
      total_deaths: totalDeaths,
      deaths_with_pre_death_state: knownStateDeaths,
      ready_saves_telemetry_complete: totalDeaths != null ? readySavesComplete : null,
      deaths_with_ready_unused_save: readySavesComplete ? observedUnusedSaves : null,
      observed_deaths_with_ready_unused_save: observedUnusedSaves,
      defensive_activations: defUsesComplete ? defUses : null,
      observed_defensive_activations: hasCombatEvents && defUsesFightsCount > 0 ? defUses : null,
      box_damage: hasCombatEvents ? (trace.box_damage?.[heroKey] ?? null) : null,
      clown_damage: hasCombatEvents ? (trace.clown_damage?.[heroKey] ?? null) : null,
      has_defensive_save_at_latest_boss: hasDefensiveSave,
      held_defensive_saves_at_latest_boss: heldDefensiveSaves,
      latest_boss_sockets: latestBossSockets,
    };
  });

  const allHeroesDealtComplete = completeRoster && rawRows.every((r) => typeof r.total_boss_damage_dealt === 'number');
  const teamBossDamageDealt = allHeroesDealtComplete
    ? rawRows.reduce((s, r) => s + /** @type {number} */ (r.total_boss_damage_dealt), 0)
    : null;
  const observedDealtRows = rawRows.filter((r) => typeof r.observed_boss_damage_dealt === 'number');
  const observedTeamBossDamageDealt = observedDealtRows.length > 0
    ? observedDealtRows.reduce((s, r) => s + /** @type {number} */ (r.observed_boss_damage_dealt), 0)
    : null;

  const heroesOut = rawRows.map((r) => ({
    ...r,
    boss_damage_share_pct: teamBossDamageDealt != null && teamBossDamageDealt > 0 && typeof r.total_boss_damage_dealt === 'number'
      ? Math.round((r.total_boss_damage_dealt / teamBossDamageDealt) * 1000) / 10
      : null,
  }));

  return {
    verified_difficulty: trace.difficulty_label ?? null,
    difficulty_number: trace.difficulty ?? null,
    win: trace.win ?? null,
    duration_sec: trace.duration_sec ?? null,
    complete_roster: completeRoster,
    team_boss_damage_dealt: teamBossDamageDealt,
    observed_team_boss_damage_dealt: observedTeamBossDamageDealt,
    boss_progression: bossProgression,
    heroes: heroesOut,
    gaps,
  };
}
