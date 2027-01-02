/**
 * Match trace builder — pure, no IO, no clock.
 *
 * Turns the replay extractor's raw rows (`trace/states.jsonl`, 4 samples a
 * second per hero, and `trace/events.jsonl`, the full combat log; hundreds of
 * megabytes) into one compact `dota2.ai/match-trace@1` object the query tools
 * in ./tools.js read. Rows are fed one at a time, so the caller can stream
 * the files (scripts/build-trace.mjs).
 *
 * What is kept:
 * - hero state once a second (position, health, mana, level, alive);
 * - every ability/item cooldown as [from, to, seconds left at from] intervals
 *   (an interval can end before the cooldown would: the item left the
 *   inventory, the trace ended, the cooldown was reset — so the sampled value
 *   is kept, not inferred from `to`), ability levels as
 *   change points, held items and control states (stunned, silenced, …) as
 *   intervals — all from the 4 Hz samples, so times are within 0.25 s;
 * - the hero-relevant combat log: casts, item uses (with the hero an item went to), hero deaths, purchases,
 *   building kills, control / spell-immunity modifiers, and damage to heroes
 *   and buildings summed per second by (attacker, target, inflictor);
 * - each hero's net worth once a game minute, from the replay's match metadata
 *   (`trace/metadata.jsonl`, `graph_net_worth`). The graph stores net worth
 *   divided by ten: it is multiplied back only when its first point is a
 *   starting purse (NET_WORTH_START), else left out. A point is read as one
 *   game minute only when the graph is not denser than that: some replays'
 *   graphs hold about two points a minute (9080127650: 63 for 31:47), and
 *   then nothing is kept and `gaps` says why. Net worth, not gold earned;
 *   which second of a minute a point was taken is not recorded;
 * - everything that is not a hero and that a hero (or its illusion) killed, by kind — lane creep, deny, neutral,
 *   enemy ward, enemy courier, anything else — with the hero's running last-hit count and net worth as the log
 *   gives them on that row (`creep_kills`). A kill made by a hero's summons is not a row of its own (the log
 *   keeps only rows with a hero in them), but it is in the running count: on 9100904020 the count on each
 *   hero's last row was the scoreboard's last hits for nine heroes and one short for the tenth;
 * - gold each hero received or lost, summed per game minute and per reason code of the log (`gold`): 13 lane
 *   creeps, 14 neutrals, 12 hero kills and assists, 11 buildings, 15 Roshan and the Tormentor, 17 bounty runes, 20 wards,
 *   16 and 21 couriers, 6 selling, 1 dying (a loss), 0 the starting purse and what the log does not name —
 *   read off 9100904020 and 9102822299, where each code was matched against the deaths in the same instant.
 *   A code not listed here is kept as it is (23 on 9102822299: 160 gold, 49 times). The income every hero
 *   gets over time has no rows, so these do not add up to net worth. Only when the extract has gold rows;
 * - Smoke of Deceit and runes on heroes (`smokes`, `runes`): when each began and ended, and who used the smoke;
 * - Roshan: every kill a hero landed (`roshan_kills`) and the damage heroes dealt to Roshan per second
 *   (`roshan_damage`); and every Tormentor a hero killed (`tormentor_kills`). A kill whose last hit was not a
 *   hero's has no row in the log and is not seen. Its gold cannot stand in for it: reason 15 is paid for
 *   Roshan and for the Tormentor alike (9102345221: three of each, told apart only by their death rows).
 *
 * What the extractor does not have stays absent (see `gaps`): fog of war,
 * where the creeps stood. Nothing is estimated. (`gaps` still names creeps and Roshan as the tools tell them
 * to the model: the tools do not read the fields above yet.)
 */

import { frameRecorder } from './frames.js';

export const TRACE_SCHEMA = 'dota2.ai/match-trace@1';

/** Item slots a hero can use from: inventory 0–5, TP 15, neutral 16–17. Backpack (6–8) and stash (9–14) are tracked separately. */
const usableSlot = (slot) => (slot >= 0 && slot <= 5) || (slot >= 15 && slot <= 17);
const backpackSlot = (slot) => slot >= 6 && slot <= 8;
const stashSlot = (slot) => slot >= 9 && slot <= 14;
/** Neutral item artifact (slot 16) and neutral enchantment (slot 17) tracked separately in Trace v6 `neutral_items`. */
const neutralArtifactSlot = (slot) => slot === 16;
const neutralEnchantmentSlot = (slot) => slot === 17;
/** TP item names tracked for channel completion / interrupt telemetry in Trace v6 `tp_events`. */
const TP_ITEMS = new Set(['item_tpscroll', 'item_travel_boots', 'item_travel_boots_2']);
/** Key charge-based items whose charge count changes are recorded when `charges` is present in states.jsonl. */
const CHARGE_ITEMS = new Set([
  'item_magic_stick',
  'item_magic_wand',
  'item_holy_locket',
  'item_bottle',
  'item_urn_of_shadows',
  'item_spirit_vessel',
]);
/** Modifiers that make a hero spell immune. Items only: hero abilities are not covered (a stated gap). */
const IMMUNITY = /black_king_bar_immune|minotaur_horn_immune|magic_immune|debuff_immune|spell_immun/;
/** Key defensive / save / barrier modifiers tracked with tag `'d'` (both ADD and REMOVE). */
export const DEFENSIVE_MODIFIER = new Set([
  'modifier_item_glimmer_cape_fade',
  'modifier_ghost_state',
  'modifier_item_ethereal_blade_ethereal',
  'modifier_item_lotus_orb_active',
  'modifier_antimage_counterspell',
  'modifier_item_aeon_disk_buff',
  'modifier_eul_cyclone',
  'modifier_wind_waker',
  'modifier_item_sphere_target',
  'modifier_item_pipe_barrier',
  'modifier_item_crimson_guard_extra',
  // Trace v6 empirically verified item & hero save/barrier modifiers (observed-effects.json):
  'modifier_item_pavise_shield',
  'modifier_item_solar_crest_armor_addition',
  'modifier_item_blade_mail_reflect',
  'modifier_item_satanic_unholy',
  'modifier_dazzle_shallow_grave',
  'modifier_oracle_false_promise_timer',
  'modifier_winter_wyvern_cold_embrace',
  'modifier_abaddon_borrowed_time',
  'modifier_abaddon_aphotic_shield',
  'modifier_shadow_demon_disruption',
  'modifier_obsidian_destroyer_astral_imprisonment_prison',
  'modifier_omninight_guardian_angel',
  'modifier_omniknight_martyr',
  'modifier_troll_warlord_battle_trance',
  'modifier_troll_warlord_battle_trance_ally',
  'modifier_slark_shadow_dance',
  'modifier_slark_depth_shroud',
  'modifier_ursa_enrage',
  'modifier_lich_frost_shield',
]);
/** Defensive modifiers that can also be cast offensively as disables on enemies: only tagged `'d'` when self/ally-cast. */
const SELF_OR_ALLY_ONLY_DEFENSIVE = new Set([
  'modifier_eul_cyclone',
  'modifier_wind_waker',
  'modifier_shadow_demon_disruption',
  'modifier_obsidian_destroyer_astral_imprisonment_prison',
]);
/** Unconditional Break debuff modifiers verified across 7.40–7.42a tracked with tag `'b'` (both ADD and REMOVE). */
export const BREAK_MODIFIER = new Set([
  'modifier_silver_edge_debuff',
  'modifier_break',
  'modifier_hoodwink_sharpshooter_debuff',
  'modifier_nyx_assassin_vendetta_break',
]);
/** Unconditional anti-heal / health-restoration reduction debuff modifiers verified across 7.40–7.42a tracked with tag `'h'` (both ADD and REMOVE). */
export const ANTI_HEAL_MODIFIER = new Set([
  'modifier_ice_blast',
  'modifier_item_spirit_vessel_damage',
  'modifier_item_skadi_slow',
  'modifier_orb_of_frost_debuff',
  'modifier_orb_of_corrosion_debuff',
  'modifier_doom_bringer_doom',
  'modifier_doom_bringer_doom_aura_enemy',
  'modifier_abaddon_withering_mist_debuff',
  'modifier_drow_ranger_frost_arrows_hypothermia',
]);
/**
 * Key `unit_state` bit positions verified empirically against `scripts/observe-effects.mjs`
 * and `lib/data/reference/data/observed-effects.json` (MODIFIER_STATE enum order:
 * 0=rooted, 1=disarmed, 2=attack_immune, 3=silenced, 4=muted, 5=stunned, 6=hexed, 7=invisible, 8=invulnerable, 9=magic_immune).
 */
/** @type {Array<[string, bigint]>} */
const UNIT_STATE_BITS = [
  ['disarmed', 1n << 1n],
  ['attack_immune', 1n << 2n],
  ['invisible', 1n << 7n],
  ['invulnerable', 1n << 8n],
];
const MAX_HEAL_ROWS = 4000;
const MIN_HEAL_HP = 50;
function parseUnitState(raw) {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 && Number.isSafeInteger(raw)) return BigInt(raw);
  if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) {
    try { return BigInt(raw.trim()); } catch { return null; }
  }
  return null;
}
const BUILDING = /_(tower\d|fort|melee_rax|range_rax)/;
const ROSHAN = 'npc_dota_roshan';
const LANE_CREEP = /^npc_dota_(?:creep_(?:goodguys|badguys)_|(?:goodguys|badguys)_siege)/;
const NEUTRAL_CREEP = /^npc_dota_neutral_/;
const TORMENTOR = 'npc_dota_miniboss';
const side = (team) => (team === 2 || team === 3 ? team : 0);
/**
 * What a hero killed, when it is one of the things the trace keeps: 'l' a lane creep of the other side, 'd' one
 * of its own side (a deny), 'u' a lane creep when the log does not give both teams, 'n' a neutral creep,
 * 'o' / 's' an observer / sentry ward of the other side, 'c' a courier of the other side, and 'x' anything
 * else that is not a hero (a summon, an illusion, a building, a ward or courier whose side is not known to be
 * the other one): kept for the running numbers on its row, not as a thing to count.
 */
function killKind(e) {
  const name = typeof e.target === 'string' ? e.target : '';
  const mine = side(e.attacker_team); const theirs = side(e.target_team);
  if (LANE_CREEP.test(name)) return !mine || !theirs ? 'u' : mine === theirs ? 'd' : 'l';
  if (NEUTRAL_CREEP.test(name)) return 'n';
  const other = mine && theirs && mine !== theirs;
  if (name === 'npc_dota_observer_wards') return other ? 'o' : 'x';
  if (name === 'npc_dota_sentry_wards') return other ? 's' : 'x';
  if (name === 'npc_dota_courier') return other ? 'c' : 'x';
  return 'x';
}
/** The log's visibility flag as written: 1, 0, or null when the row has none (not shown to mean "not seen"). */
const flag = (v) => (v === true ? 1 : v === false ? 0 : null);
const r1 = (n) => Math.round(n * 10) / 10;
/**
 * The metadata graph's unit is ten gold. Its first point (0:00) is the starting purse, 600 in recent patches:
 * a first point this far from 60 means the unit is not what this builder knows, and nothing is kept.
 */
const NET_WORTH_SCALE = 10;
const NET_WORTH_START = [40, 80];

/**
 * Open/close [from, to] intervals for a boolean that is sampled over time.
 * `value` (optional) is kept from the sample that opened the interval, as a
 * third element: for a cooldown, the seconds it had left at `from`.
 */
function track(list, state, on, t, value) {
  if (on && state.from == null) { state.from = t; state.value = value; } else if (!on && state.from != null) {
    list.push(state.value == null ? [r1(state.from), r1(t)] : [r1(state.from), r1(t), r1(state.value)]);
    state.from = null; state.value = undefined;
  }
}

/**
 * The combat log's name for each hero. The states name some heroes differently from the combat log
 * (`queen_of_pain` there, `npc_dota_hero_queenofpain` here; also anti_mage, vengeful_spirit), and a hero's
 * casts, deaths and damage are only found through its `npc`. A hero whose `npc` is not among the logged
 * names takes the one logged name that is the same once underscores go. Also for traces stored before this
 * (they are read through it), so the hero's events are found without a re-parse. Returns the same trace.
 * @param {any} trace
 */
export function linkHeroNames(trace) {
  if (!Array.isArray(trace?.heroes) || !Array.isArray(trace?.names)) return trace;
  const logged = new Set(trace.names);
  const PREFIX = 'npc_dota_hero_';
  for (const h of trace.heroes) {
    if (typeof h?.key !== 'string' || logged.has(h.npc)) continue;
    const want = h.key.replace(/_/g, '');
    const found = trace.names.filter((n) => typeof n === 'string' && n.startsWith(PREFIX) && n.slice(PREFIX.length).replace(/_/g, '') === want);
    if (found.length === 1) h.npc = found[0];
  }
  return trace;
}

export function createTraceBuilder() {
  /** @type {Map<string, any>} */
  const heroes = new Map();
  const names = []; const nameIndex = new Map();
  const id = (s) => {
    const key = typeof s === 'string' && s && s !== 'dota_unknown' ? s : null;
    if (key == null) return -1;
    let i = nameIndex.get(key);
    if (i == null) { i = names.length; names.push(key); nameIndex.set(key, i); }
    return i;
  };
  const casts = []; const itemUses = []; const deaths = []; const purchases = []; const buildings = []; const modifiers = [];
  /** Buybacks as the log has them: [t, player slot]. The slot is the states' player_index, matched to a hero at finish. */
  const buybackRows = [];
  /** Trace v5 optional Fortification Glyph & Scan events: [t, team] and [t, team, x|null, y|null]. */
  const glyphs = [];
  const scans = [];
  /** @type {Map<string, { from: number | null, to: number | null, team: number, kind: string, x: number, y: number, dewarded: number | null }>} by entity id */
  const wards = new Map();
  let wardRows = 0;
  let hasWardHp = false;
  /** Trace v5 optional creep-wave fronts per lane: lane -> Map<sec, { off, rad: [x,y,c]|null, dire: [x,y,c]|null }>. */
  const waveSamples = { top: new Map(), mid: new Map(), bot: new Map() };
  let waveRows = 0;
  let validWaveSamples = 0;
  let hasXp = false;
  let hasReliableGold = false;
  let hasUnreliableGold = false;
  let hasVisibleEnemy = false;
  let hasBuybackCd = false;
  let hasUnitState = false;
  let hasItemCharges = false;
  let hasBackpackSlots = false;
  let hasStashSlots = false;
  let hasNeutralSlots = false;
  let hasCampsStacked = false;
  /** @type {Map<string, number>} */
  const damage = new Map();
  /** @type {Map<string, number>} `second|healer|target|inflictor` → healed HP (real heroes only, >= 50 HP kept at finish) */
  const healsMap = new Map();
  let healRows = 0;
  const creepKills = []; const creepKillLoc = []; const laneKills = []; const roshanDeaths = []; const tormentorDeaths = [];
  /** All enemy combat-log ward kills (including summons/towers, not only heroes): [t, 'o'|'s', attackerTeam|0, targetTeam|0]. */
  const wardKillEvents = [];
  /** Smoke of Deceit and runes on heroes: [from, hero, by (smoke) or rune kind, to or null while it lasted to the end]. */
  const smokes = []; const runes = [];
  /** Trace v6 `modifier_teleporting` intervals on real heroes: `[from, heroNameIdx, to|null]`. */
  const tpModifiers = [];
  /** Trace v6 `modifier_item_aghanims_shard` ADD events on real heroes: `[t, heroNameIdx]`. */
  const shardModifierAdds = [];
  /** Trace v6 exact-timestamp real-hero basic-attack damage events (`[t, heroNameIdx]`) for causal smoke-break checks. */
  const basicAttackTimes = [];
  /** @type {Map<string, number>} `minute|receiver|reason` → gold */
  const gold = new Map();
  /** @type {Map<string, number>} `minute|receiver|xp_reason` → XP */
  const xpSources = new Map();
  /** @type {Map<string, number>} `second|attacker` → damage to Roshan */
  const roshanDamage = new Map();
  /** @type {Map<string, number>} `second|attacker` → damage to Tormentor */
  const tormentorDamage = new Map();
  let goldRows = 0;
  let xpRows = 0;
  let stateRows = 0; let eventRows = 0; let lastT = -Infinity; let firstT = Infinity;
  /** @type {Map<string, number[]>} hero key without underscores → net worth per game minute */
  const netWorth = new Map();
  // The states name a hero `queen_of_pain`, the metadata `npc_dota_hero_queenofpain`: the same hero once the underscores go.
  const squash = (key) => key.replace(/_/g, '');
  /** @type {Map<string, number[]>} `team:player id` → graph, for a metadata player with no hero name (seen in 9016476539) */
  const netWorthBySlot = new Map();
  /** @type {Map<string, number>} hero key without underscores → camps_stacked from metadata.jsonl */
  const campsStacked = new Map();
  /** @type {Map<string, number>} `team:player id` → camps_stacked */
  const campsStackedBySlot = new Map();

  function hero(key, row) {
    let h = heroes.get(key);
    if (!h) {
      h = {
        key,
        team: row.team,
        player_index: row.player_index ?? null,
        facet: null,
        samples: new Map(),
        frames: frameRecorder(),
        peaks: new Map(),
        abilities: new Map(),
        talents: new Map(),
        items: new Map(),
        backpackItems: new Map(),
        stashItems: new Map(),
        neutralArtifacts: new Map(),
        neutralEnchantments: new Map(),
        itemCharges: new Map(),
        controls: new Map(),
        unitStates: new Map(),
        sawUnitState: false,
        unitStateGaps: [],
        unitStateGapState: { from: null, last: null },
      };
      heroes.set(key, h);
    }
    return h;
  }

  function cooldown(entry, cd, t) {
    const cooling = cd > 0;
    // While a cooldown runs, the next sample should be the last one minus the time between them. One that
    // is clearly higher is a new cast (refresh, charges); one clearly lower was cut by an effect. Either
    // way the countdown starts over from this sample, so the interval is closed and a new one opened.
    if (cooling && entry.cdState.from != null) {
      const expected = entry.lastCd - (t - (entry.lastT ?? t));
      if (cd > entry.lastCd + 1 || cd < expected - 1) track(entry.cd, entry.cdState, false, t);
    }
    track(entry.cd, entry.cdState, cooling, t, cd);
    entry.lastCd = cd; entry.lastT = t;
  }

  return {
    /** One row of states.jsonl. Rows without a game time or that are not a real hero are ignored. */
    addState(row) {
      stateRows += 1;
      if (!row || row.entity_kind !== 'real_hero' || !Number.isFinite(row.t) || typeof row.hero !== 'string') return;
      const t = row.t;
      const h = hero(row.hero, row);
      h.frames.push(row);
      if (t > lastT) lastT = t;
      if (t < firstT) firstT = t;
      const sec = Math.round(t);
      // The most mana seen in this second over every sample, not only the one kept: a peak between kept samples is mana the hero had.
      if (Number.isFinite(row.mana) && !(h.peaks.get(sec) >= row.mana)) h.peaks.set(sec, row.mana);
      const prev = h.samples.get(sec);
      const off = Math.abs(t - sec);
      const xp = Number.isFinite(row.xp) && row.xp >= 0 ? Math.round(row.xp) : null;
      const reliableGold = Number.isFinite(row.reliable_gold) && row.reliable_gold >= 0 ? Math.round(row.reliable_gold) : null;
      const unreliableGold = Number.isFinite(row.unreliable_gold) && row.unreliable_gold >= 0 ? Math.round(row.unreliable_gold) : null;
      const visibleEnemy = row.visible_enemy === true ? 1 : row.visible_enemy === false ? 0 : null;
      const rawBbCd = row.buyback_cd ?? row.buyback_cooldown;
      const buybackCd = Number.isFinite(rawBbCd) && rawBbCd >= 0 ? Math.round(rawBbCd) : null;
      const rawFacet = row.facet ?? row.selected_facet ?? row.hero_facet;
      if (h.facet == null) {
        if (Number.isInteger(rawFacet) && rawFacet > 0) h.facet = rawFacet;
        else if (typeof rawFacet === 'string' && rawFacet.trim()) h.facet = rawFacet.trim();
      }
      if (xp != null) hasXp = true;
      if (reliableGold != null) hasReliableGold = true;
      if (unreliableGold != null) hasUnreliableGold = true;
      if (visibleEnemy != null) hasVisibleEnemy = true;
      if (buybackCd != null) hasBuybackCd = true;
      if (!prev || off < prev.off) {
        h.samples.set(sec, {
          off,
          x: Number.isFinite(row.x) ? Math.round(row.x) : null,
          y: Number.isFinite(row.y) ? Math.round(row.y) : null,
          hp: row.hp,
          max_hp: row.max_hp,
          mana: Number.isFinite(row.mana) ? Math.round(row.mana) : null,
          level: row.level,
          alive: row.life_state === 0 ? 1 : 0,
          xp,
          reliable_gold: reliableGold,
          unreliable_gold: unreliableGold,
          visible_enemy: visibleEnemy,
          buyback_cd: buybackCd,
        });
      }
      for (const a of row.abilities ?? []) {
        if (typeof a?.name !== 'string') continue;
        if (a.name.startsWith('special_bonus')) {
          if (a.level > 0) {
            const rt = r1(t);
            const prevT = h.talents.get(a.name);
            if (prevT == null || rt < prevT) h.talents.set(a.name, rt);
          }
          continue;
        }
        let e = h.abilities.get(a.name);
        if (!e) { e = { levels: [], cd: [], cdState: { from: null }, lastCd: 0, level: 0, mana: 0, cost: null, costs: [] }; h.abilities.set(a.name, e); }
        if (a.mana_cost > e.mana) e.mana = a.mana_cost;
        // What it cost and from when, each time the sampled cost changed (a level, a talent, a facet): "ready" is not "could be cast" without the mana.
        if (a.level > 0 && Number.isFinite(a.mana_cost) && a.mana_cost !== e.cost) { e.cost = a.mana_cost; e.costs.push([r1(t), Math.round(a.mana_cost)]); }
        if (a.level !== e.level) { e.level = a.level; e.levels.push([r1(t), a.level]); }
        cooldown(e, Number(a.cooldown) || 0, t);
      }
      // An ability gone from the samples (a stolen spell lost, a form ended) is no longer available:
      // close it at level 0 rather than leave its last level standing.
      const present = new Set((row.abilities ?? []).map((a) => a?.name));
      for (const [name, e] of h.abilities) {
        if (present.has(name) || e.level === 0) continue;
        e.level = 0; e.levels.push([r1(t), 0]);
        track(e.cd, e.cdState, false, t);
      }
      const seen = new Set();
      const seenBackpack = new Set();
      const seenStash = new Set();
      const seenNeutralArtifacts = new Set();
      const seenNeutralEnchantments = new Set();
      const seenCharged = new Set();
      for (const i of row.items ?? []) {
        if (typeof i?.name !== 'string') continue;
        if (usableSlot(i.slot)) {
          seen.add(i.name);
          let e = h.items.get(i.name);
          if (!e) { e = { held: [], heldState: { from: null }, cd: [], cdState: { from: null }, lastCd: 0 }; h.items.set(i.name, e); }
          track(e.held, e.heldState, true, t);
          cooldown(e, Number(i.cooldown) || 0, t);
          if (neutralArtifactSlot(i.slot)) {
            hasNeutralSlots = true;
            seenNeutralArtifacts.add(i.name);
            let na = h.neutralArtifacts.get(i.name);
            if (!na) { na = { held: [], heldState: { from: null } }; h.neutralArtifacts.set(i.name, na); }
            track(na.held, na.heldState, true, t);
          } else if (neutralEnchantmentSlot(i.slot)) {
            hasNeutralSlots = true;
            seenNeutralEnchantments.add(i.name);
            let ne = h.neutralEnchantments.get(i.name);
            if (!ne) { ne = { held: [], heldState: { from: null } }; h.neutralEnchantments.set(i.name, ne); }
            track(ne.held, ne.heldState, true, t);
          }
          if (CHARGE_ITEMS.has(i.name) && Number.isInteger(i.charges) && i.charges >= 0) {
            hasItemCharges = true;
            seenCharged.add(i.name);
            let ce = h.itemCharges.get(i.name);
            if (!ce) { ce = { points: [], lastCharges: null }; h.itemCharges.set(i.name, ce); }
            if (ce.lastCharges !== i.charges) {
              ce.points.push([r1(t), i.charges]);
              ce.lastCharges = i.charges;
            }
          }
        } else if (backpackSlot(i.slot)) {
          hasBackpackSlots = true;
          seenBackpack.add(i.name);
          let be = h.backpackItems.get(i.name);
          if (!be) { be = { held: [], heldState: { from: null } }; h.backpackItems.set(i.name, be); }
          track(be.held, be.heldState, true, t);
        } else if (stashSlot(i.slot)) {
          hasStashSlots = true;
          seenStash.add(i.name);
          let se = h.stashItems.get(i.name);
          if (!se) { se = { held: [], heldState: { from: null } }; h.stashItems.set(i.name, se); }
          track(se.held, se.heldState, true, t);
        }
      }
      for (const [name, e] of h.items) {
        if (seen.has(name)) continue;
        track(e.held, e.heldState, false, t);
        track(e.cd, e.cdState, false, t);
      }
      for (const [name, na] of h.neutralArtifacts) {
        if (!seenNeutralArtifacts.has(name)) track(na.held, na.heldState, false, t);
      }
      for (const [name, ne] of h.neutralEnchantments) {
        if (!seenNeutralEnchantments.has(name)) track(ne.held, ne.heldState, false, t);
      }
      for (const [name, ce] of h.itemCharges) {
        if (!seenCharged.has(name) && ce.lastCharges !== null) {
          // Persist an explicit unknown marker whenever charge observations stop (including while still held)
          // so downstream death lookups return null instead of carrying an earlier charge count forward.
          ce.points.push([r1(t), null]);
          ce.lastCharges = null;
        }
      }
      for (const [name, be] of h.backpackItems) {
        if (!seenBackpack.has(name)) track(be.held, be.heldState, false, t);
      }
      for (const [name, se] of h.stashItems) {
        if (!seenStash.has(name)) track(se.held, se.heldState, false, t);
      }
      const ctrls = row.controls && typeof row.controls === 'object' ? row.controls : null;
      for (const [flag, e] of h.controls) {
        if (e.state.from != null && (!ctrls || typeof ctrls[flag] !== 'boolean')) e.state.unobserved = true;
      }
      for (const [flag, on] of Object.entries(ctrls ?? {})) {
        if (typeof on !== 'boolean') continue;
        let e = h.controls.get(flag);
        if (!e) { if (!on) continue; e = { list: [], state: { from: null, unobserved: false } }; h.controls.set(flag, e); }
        if (on) {
          if (e.state.from == null) { e.state.from = t; e.state.unobserved = false; }
        } else if (e.state.from != null) {
          e.list.push(e.state.unobserved ? [r1(e.state.from), r1(t), 'unobserved_end'] : [r1(e.state.from), r1(t)]);
          e.state.from = null; e.state.unobserved = false;
        }
      }
      const unitBits = parseUnitState(row.unit_state);
      if (unitBits == null) {
        if (h.unitStateGapState.from == null) h.unitStateGapState.from = t;
        h.unitStateGapState.last = t;
        for (const e of h.unitStates.values()) {
          if (e.state.from != null) e.state.unobserved = true;
        }
      } else {
        hasUnitState = true;
        h.sawUnitState = true;
        if (h.unitStateGapState.from != null) {
          h.unitStateGaps.push([r1(h.unitStateGapState.from), r1(h.unitStateGapState.last)]);
          h.unitStateGapState.from = null;
          h.unitStateGapState.last = null;
        }
        for (const [flagName, mask] of UNIT_STATE_BITS) {
          const on = (unitBits & mask) !== 0n;
          let e = h.unitStates.get(flagName);
          if (!e) { if (!on) continue; e = { list: [], state: { from: null, unobserved: false } }; h.unitStates.set(flagName, e); }
          if (on) {
            if (e.state.from == null) { e.state.from = t; e.state.unobserved = false; }
          } else if (e.state.from != null) {
            e.list.push(e.state.unobserved ? [r1(e.state.from), r1(t), 'unobserved_end'] : [r1(e.state.from), r1(t)]);
            e.state.from = null; e.state.unobserved = false;
          }
        }
      }
    },

    /** One row of events.jsonl; `row` is its line index (the evidence reference). */
    addEvent(e, row = eventRows) {
      eventRows += 1;
      if (!e || !Number.isFinite(e.t) || typeof e.type !== 'string') return;
      const t = r1(e.t);
      const realHero = (isHero, isIllusion) => isHero === true && isIllusion !== true;
      switch (e.type) {
        case 'DOTA_COMBATLOG_ABILITY':
          // A cast at an illusion keeps that: its target is not the real hero (no health, no immunity of theirs).
          if (realHero(e.attacker_hero, e.attacker_illusion)) {
            const target = e.target_illusion === true && typeof e.target === 'string' ? `illusion:${e.target}` : e.target;
            casts.push([t, id(e.attacker), id(e.inflictor), id(target), row]);
          }
          break;
        case 'DOTA_COMBATLOG_ITEM':
          // [t, hero, item, row, target]: the target only when it is a hero (a Force Staff or Glimmer Cape given to an
          // ally, a Lotus Orb on one, an Orchid on an enemy); null for none or anything else. A trace built before this
          // has no fifth column: who an item went to is then not known.
          if (realHero(e.attacker_hero, e.attacker_illusion)) itemUses.push([t, id(e.attacker), id(e.inflictor), row, e.target_hero === true && typeof e.target === 'string' ? id(e.target_illusion === true ? `illusion:${e.target}` : e.target) : null]);
          break;
        case 'DOTA_COMBATLOG_DEATH':
          if (realHero(e.target_hero, e.target_illusion)) deaths.push([t, id(e.target), id(e.attacker), row]);
          else if (e.target_hero !== true) {
            if (e.target === 'npc_dota_observer_wards' || e.target === 'npc_dota_sentry_wards') {
              const mine = side(e.attacker_team);
              const theirs = side(e.target_team);
              const hasRealAttacker = typeof e.attacker === 'string' && e.attacker.length > 0 && e.attacker !== 'dota_unknown' && e.attacker !== e.target;
              if (hasRealAttacker && (!mine || !theirs || mine !== theirs)) {
                wardKillEvents.push([t, e.target === 'npc_dota_observer_wards' ? 'o' : 's', mine, theirs]);
              }
            }
            if (e.attacker_hero === true && typeof e.attacker === 'string') {
              // A kill by a hero or by its illusion: the gold and the last hit are the hero's either way.
              if (e.target === ROSHAN) roshanDeaths.push([t, id(e.attacker), side(e.attacker_team), row, flag(e.visible_radiant), flag(e.visible_dire)]);
              else if (e.target === TORMENTOR) tormentorDeaths.push([t, id(e.attacker), side(e.attacker_team), row]);
              else {
                const kind = killKind(e);
                const attackerId = id(e.attacker);
                creepKills.push([t, attackerId, kind, Number.isInteger(e.last_hits) && e.last_hits >= 0 ? e.last_hits : null, Number.isFinite(e.networth) && e.networth >= 0 ? Math.round(e.networth) : null]);
                const hasExplicitLoc = Number.isFinite(e.location_x) && Number.isFinite(e.location_y) && !(e.location_x === 0 && e.location_y === 0);
                const directBasicAttack = e.attacker_illusion === false && (!e.inflictor || e.inflictor === 'dota_unknown');
                // Verified locality parallel to creep_kills (Trace v5):
                // [x, y] when combat log carried explicit non-zero coordinates; 1 when a confirmed non-illusion
                // direct basic attack guarantees hero-local coordinates; 0 when locality is unestablished
                // (illusion, unknown attacker_illusion, or spell/DoT without coordinates).
                creepKillLoc.push(hasExplicitLoc ? [Math.round(e.location_x), Math.round(e.location_y)] : directBasicAttack ? 1 : 0);
                // Verified-local lane-creep kills for observed wave-front proxy (Trace v4):
                // Keep explicit non-zero kill coordinates when present, or confirmed non-illusion direct
                // basic attacks (no spell/DoT inflictor) whose position is local to the real hero.
                // Illusion kills, unknown attacker_illusion, and spell/DoT kills without coordinates are omitted.
                if (kind === 'l' || kind === 'd' || kind === 'u') {
                  if (hasExplicitLoc) laneKills.push([t, attackerId, Math.round(e.location_x), Math.round(e.location_y)]);
                  else if (directBasicAttack) laneKills.push([t, attackerId]);
                }
              }
            }
          }
          break;
        case 'DOTA_COMBATLOG_GOLD': {
          if (typeof e.target !== 'string' || !e.target.startsWith('npc_dota_hero_') || !Number.isInteger(e.gold_reason) || !Number.isFinite(e.value)) break;
          goldRows += 1;
          // A loss is written as an unsigned 32-bit number: dying for 19 gold is 4294967277.
          const value = e.value > 0x7fffffff ? e.value - 0x100000000 : e.value;
          const key = `${Math.floor(e.t / 60)}|${id(e.target)}|${e.gold_reason}`;
          gold.set(key, (gold.get(key) ?? 0) + value);
          break;
        }
        case 'DOTA_COMBATLOG_XP': {
          const reason = Number.isInteger(e.xp_reason) ? e.xp_reason : Number.isInteger(e.reason) ? e.reason : null;
          if (typeof e.target !== 'string' || !e.target.startsWith('npc_dota_hero_') || reason == null || !Number.isFinite(e.value) || !(e.value > 0)) break;
          xpRows += 1;
          const key = `${Math.floor(e.t / 60)}|${id(e.target)}|${reason}`;
          xpSources.set(key, (xpSources.get(key) ?? 0) + e.value);
          break;
        }
        case 'DOTA_COMBATLOG_HEAL': {
          healRows += 1;
          if (!realHero(e.attacker_hero, e.attacker_illusion) || !realHero(e.target_hero, e.target_illusion)) break;
          if (!(e.value > 0)) break;
          const key = `${Math.floor(e.t)}|${id(e.attacker)}|${id(e.target)}|${id(e.inflictor)}`;
          healsMap.set(key, (healsMap.get(key) ?? 0) + e.value);
          break;
        }
        case 'DOTA_GLYPH': {
          const team = side(e.team ?? e.attacker_team ?? e.target_team);
          if (team) glyphs.push([t, team]);
          break;
        }
        case 'DOTA_RADAR_ALERT':
        case 'DOTA_SCAN': {
          const team = side(e.team ?? e.attacker_team ?? e.target_team);
          const sx = Number.isFinite(e.x) ? Math.round(e.x) : Number.isFinite(e.location_x) ? Math.round(e.location_x) : null;
          const sy = Number.isFinite(e.y) ? Math.round(e.y) : Number.isFinite(e.location_y) ? Math.round(e.location_y) : null;
          const hasXY = sx != null && sy != null;
          if (team) scans.push([t, team, hasXY ? sx : null, hasXY ? sy : null]);
          break;
        }
        case 'DOTA_COMBATLOG_PURCHASE':
          purchases.push([t, id(e.target), id(e.value_name || e.inflictor), row]);
          break;
        case 'DOTA_COMBATLOG_BUYBACK':
          // The log names no unit: `value` is the player slot (checked on 9102822299: slot 8 Legion Commander was
          // alive again at 51:28, the second of the buyback; slot 1 Queen of Pain at 53:08).
          if (Number.isInteger(e.value) && e.value >= 0 && e.value <= 23) buybackRows.push([t, e.value]);
          break;
        case 'DOTA_COMBATLOG_TEAM_BUILDING_KILL':
          // The log names the team that took the building, not a unit.
          buildings.push([t, id(e.target), e.attacker_team === 2 || e.attacker_team === 3 ? e.attacker_team : 0, row]);
          break;
        case 'DOTA_COMBATLOG_MODIFIER_ADD':
        case 'DOTA_COMBATLOG_MODIFIER_REMOVE': {
          if (!realHero(e.target_hero, e.target_illusion) || typeof e.inflictor !== 'string') break;
          const add = e.type.endsWith('ADD');
          // Smoke of Deceit and runes: when each hero had one, and (for smoke) who used it. The end is the log's
          // removal — expired or broken, the log does not say which.
          const smoke = e.inflictor === 'modifier_smoke_of_deceit';
          const rune = !smoke && e.inflictor.startsWith('modifier_rune_') ? e.inflictor.slice('modifier_rune_'.length) : null;
          if (smoke || rune) {
            const list = smoke ? smokes : runes; const what = smoke ? id(e.attacker) : rune; const who = id(e.target);
            if (add) list.push([t, who, what, null]);
            else { for (let i = list.length - 1; i >= 0; i -= 1) if (list[i][1] === who && list[i][2] === what && list[i][3] == null) { list[i][3] = t; break; } }
            break;
          }
          if (e.inflictor === 'modifier_teleporting') {
            const who = id(e.target);
            if (add) tpModifiers.push([t, who, null]);
            else {
              for (let i = tpModifiers.length - 1; i >= 0; i -= 1) {
                if (tpModifiers[i][1] === who && tpModifiers[i][2] == null) { tpModifiers[i][2] = t; break; }
              }
            }
            break;
          }
          if (e.inflictor === 'modifier_item_aghanims_shard') {
            if (add) shardModifierAdds.push([t, id(e.target)]);
            break;
          }
          const immune = IMMUNITY.test(e.inflictor);
          const stun = Number(e.stun_duration) > 0 ? r1(Number(e.stun_duration)) : 0;
          const control = add && (stun > 0 || e.silence === true || e.root === true);
          const isBreak = BREAK_MODIFIER.has(e.inflictor);
          const isAntiHeal = ANTI_HEAL_MODIFIER.has(e.inflictor);
          const defensive = DEFENSIVE_MODIFIER.has(e.inflictor);
          // Self- or ally-cast defensive saves (e.g. Eul's Scepter, Wind Waker, Disruption, Astral Imprisonment,
          // which carry stun_duration > 0 in the combat log) stay tagged 'd' rather than enemy control 't'.
          // Hostile casts of dual-use banishes/cyclones without control metadata are never tagged 'd'.
          const friendlyCast = Boolean(
            (typeof e.attacker === 'string' && e.attacker === e.target)
            || (side(e.attacker_team) && side(e.attacker_team) === side(e.target_team)),
          );
          const isFriendlyDefensive = defensive && (friendlyCast || !SELF_OR_ALLY_ONLY_DEFENSIVE.has(e.inflictor));
          if (!immune && !control && !isBreak && !isAntiHeal && !isFriendlyDefensive) break;
          const tag = immune
            ? 'i'
            : isFriendlyDefensive
              ? 'd'
              : control
                ? (e.root === true ? 'r' : e.silence === true ? 's' : 't')
                : isBreak
                  ? 'b'
                  : 'h';
          modifiers.push([t, id(e.target), id(e.inflictor), id(e.attacker), add ? 1 : 0, stun, tag, row]);
          break;
        }
        case 'DOTA_COMBATLOG_DAMAGE': {
          const toHero = realHero(e.target_hero, e.target_illusion);
          if (realHero(e.attacker_hero, e.attacker_illusion) && e.value > 0 && (!e.inflictor || e.inflictor === 'dota_unknown')) {
            basicAttackTimes.push([t, id(e.attacker)]);
          }
          if (e.target === ROSHAN) {
            // Who was hitting Roshan, second by second (a hero's illusions count as the hero).
            if (e.attacker_hero === true && typeof e.attacker === 'string' && e.value > 0) { const k = `${Math.floor(e.t)}|${id(e.attacker)}`; roshanDamage.set(k, (roshanDamage.get(k) ?? 0) + e.value); }
            break;
          }
          if (e.target === TORMENTOR) {
            // Who was hitting Tormentor, second by second (Trace v6; illusions count as the hero, matching Roshan).
            if (e.attacker_hero === true && typeof e.attacker === 'string' && e.value > 0) { const k = `${Math.floor(e.t)}|${id(e.attacker)}`; tormentorDamage.set(k, (tormentorDamage.get(k) ?? 0) + e.value); }
            break;
          }
          if (!toHero && !(typeof e.target === 'string' && BUILDING.test(e.target))) break;
          if (!(e.value > 0)) break;
          // An illusion's damage is its own line, not the real hero's.
          const attacker = e.attacker_illusion === true && typeof e.attacker === 'string' ? `illusion:${e.attacker}` : e.attacker;
          const key = `${Math.floor(e.t)}|${id(attacker)}|${id(e.target)}|${id(e.inflictor)}`;
          damage.set(key, (damage.get(key) ?? 0) + e.value);
          break;
        }
        default:
      }
    },

    /**
     * One row of the extractor's wards-native.jsonl: { entity_id, event: created | present | deleted, kind: observer |
     * sentry, team, t, x, y }. "present" is a ward already standing when the replay began (its placing is not seen).
     * A deletion is the ward's end: it expired or was destroyed, the file does not say which.
     */
    addWard(row) {
      wardRows += 1;
      if (!row || typeof row.entity_id !== 'string' || !Number.isFinite(row.t)) return;
      const t = r1(row.t);
      if (row.event === 'created' || row.event === 'present') {
        if (!(row.team === 2 || row.team === 3) || !(row.kind === 'observer' || row.kind === 'sentry') || !Number.isFinite(row.x) || !Number.isFinite(row.y)) return;
        wards.set(row.entity_id, { from: row.event === 'created' ? t : null, to: null, team: row.team, kind: row.kind, x: Math.round(row.x), y: Math.round(row.y), dewarded: null });
      } else if (row.event === 'deleted') {
        const w = wards.get(row.entity_id);
        if (w && w.to == null) {
          w.to = t;
          if (Number.isFinite(row.hp)) {
            hasWardHp = true;
            w.dewarded = row.hp === 0 ? 1 : row.hp > 0 ? 0 : null;
          }
        }
      }
    },

    /**
     * One row of metadata.jsonl (the replay's match metadata). A later row replaces an earlier one's graph:
     * the file can hold one row per metadata callback, and the last is the whole game.
     */
    addMetadata(row) {
      for (const p of Array.isArray(row?.players) ? row.players : []) {
        const key = typeof p?.hero_key === 'string' && p.hero_key ? p.hero_key.replace(/^npc_dota_hero_/, '') : null;
        // Without a hero name, the player's id and team: the same numbers as the states' player_index and team (checked on 9100904020).
        const slot = key == null && Number.isInteger(p?.game_player_id) && (p?.dota_team === 2 || p?.dota_team === 3) ? `${p.dota_team}:${p.game_player_id}` : null;
        if ((key || slot) && Number.isInteger(p?.camps_stacked) && p.camps_stacked >= 0) {
          hasCampsStacked = true;
          if (key) campsStacked.set(squash(key), p.camps_stacked);
          else if (slot) campsStackedBySlot.set(slot, p.camps_stacked);
        }
        const graph = Array.isArray(p?.graph_net_worth) ? p.graph_net_worth : null;
        if ((!key && !slot) || !graph?.length || !graph.every(Number.isFinite)) continue;
        if (!(graph[0] >= NET_WORTH_START[0] && graph[0] <= NET_WORTH_START[1])) continue;
        const gold = graph.map((v) => Math.round(v * NET_WORTH_SCALE));
        if (key) netWorth.set(squash(key), gold); else if (slot) netWorthBySlot.set(slot, gold);
      }
    },

    /**
     * One row of the optional Trace v5 `waves.jsonl`:
     * `{ t, lane: 'top'|'mid'|'bot', radiant?: { x, y, count }|{ count: 0 }|null, dire?: { x, y, count }|{ count: 0 }|null }`
     * (also accepts flat `radiant_x`, `radiant_y`, `radiant_count`, `dire_x`, `dire_y`, `dire_count`).
     * Explicitly empty sides (`count === 0`) are preserved as `0`; missing/invalid sides stay `null` (unknown, never `0`).
     */
    addWave(row) {
      waveRows += 1;
      if (!row || !Number.isFinite(row.t) || !(row.lane === 'top' || row.lane === 'mid' || row.lane === 'bot')) return;
      const t = row.t;
      const sec = Math.round(t);
      const parseSide = (nested, x, y, count) => {
        const sx = nested ? nested.x : x;
        const sy = nested ? nested.y : y;
        const sc = nested ? nested.count : count;
        if (sc === 0) return 0;
        if (!Number.isFinite(sx) || !Number.isFinite(sy) || !Number.isInteger(sc) || sc <= 0) return null;
        return [Math.round(sx), Math.round(sy), sc];
      };
      const rad = parseSide(row.radiant, row.radiant_x, row.radiant_y, row.radiant_count);
      const dire = parseSide(row.dire, row.dire_x, row.dire_y, row.dire_count);
      // Keep any observation with at least one established side (including explicit count: 0, e.g. [0, 0] empty lane).
      if (rad === null && dire === null) return;
      const laneMap = waveSamples[row.lane];
      const prev = laneMap.get(sec);
      const off = Math.abs(t - sec);
      if (!prev || off < prev.off) {
        if (!prev) validWaveSamples += 1;
        laneMap.set(sec, { off, rad, dire });
      }
    },

    /**
     * @param {{ match_id?: number | null, extractor?: object | null }} [meta]
     * @returns {any}
     */
    finish(meta = {}) {
      const list = [...heroes.values()].sort((a, b) => a.team - b.team || (a.player_index ?? 0) - (b.player_index ?? 0));
      const t0 = Number.isFinite(firstT) ? Math.round(firstT) : 0;
      const n = Number.isFinite(lastT) ? Math.round(lastT) - t0 + 1 : 0;
      const closeAll = (entries, t) => {
        for (const e of entries) {
          if (e.cdState) track(e.cd, e.cdState, false, t);
          if (e.heldState) track(e.held, e.heldState, false, t);
          if (e.state && e.state.from != null) {
            e.list.push([r1(e.state.from), r1(t), 'unobserved_end']);
            e.state.from = null; e.state.unobserved = false;
          }
        }
      };
      const sampleHas = (field) => list.some((h) => {
        for (const v of h.samples.values()) if (v[field] != null) return true;
        return false;
      });
      const keptXp = hasXp && sampleHas('xp');
      const keptReliableGold = hasReliableGold && sampleHas('reliable_gold');
      const keptUnreliableGold = hasUnreliableGold && sampleHas('unreliable_gold');
      const keptBuybackCd = hasBuybackCd && sampleHas('buyback_cd');
      const visibilityVerified = meta?.extractor?.visibility_verified === true && hasVisibleEnemy && sampleHas('visible_enemy');
      const cols = [
        'x', 'y', 'hp', 'max_hp', 'mana', 'level', 'alive',
        ...(keptXp ? ['xp'] : []),
        ...(keptReliableGold ? ['reliable_gold'] : []),
        ...(keptUnreliableGold ? ['unreliable_gold'] : []),
        ...(keptBuybackCd ? ['buyback_cd'] : []),
        ...(visibilityVerified ? ['visible_enemy'] : []),
      ];
      let placedWaveSamples = 0;
      const rawWaves = validWaveSamples > 0 && n > 0
        ? Object.fromEntries(['top', 'mid', 'bot'].map((lane) => {
          const arr = new Array(n).fill(null);
          for (const [sec, sample] of waveSamples[lane]) {
            const idx = sec - t0;
            if (idx >= 0 && idx < n) {
              arr[idx] = [sample.rad, sample.dire];
              placedWaveSamples += 1;
            }
          }
          return [lane, arr];
        }))
        : null;
      const hasWaves = placedWaveSamples > 0;
      const waves = hasWaves ? rawWaves : null;
      // One point a game minute at most (0:00 … the last full minute): a denser graph's points are not minutes.
      const minutes = Number.isFinite(lastT) && lastT > 0 ? Math.floor(lastT / 60) + 1 : 0;
      const graphs = [...netWorth.values(), ...netWorthBySlot.values()];
      const perMinute = graphs.length > 0 && graphs.every((g) => g.length <= minutes);
      const graphOf = (h) => netWorth.get(squash(h.key)) ?? (h.player_index == null ? null : netWorthBySlot.get(`${h.team}:${h.player_index}`)) ?? null;
      const campsOf = (h) => campsStacked.get(squash(h.key)) ?? (h.player_index == null ? null : campsStackedBySlot.get(`${h.team}:${h.player_index}`)) ?? null;
      const isV5Extractor = Number(meta?.extractor?.trace_version) >= 5;
      const isV6Extractor = Number(meta?.extractor?.trace_version) >= 6;
      let healsOut = null;
      let fullHeals = null;
      let healingTruncated = false;
      if (healRows > 0 || isV5Extractor) {
        fullHeals = [...healsMap]
          .map(([k, v]) => [...k.split('|').map(Number), Math.round(v)])
          .filter((r) => r[4] >= MIN_HEAL_HP);
        const detail = fullHeals.slice();
        if (detail.length > MAX_HEAL_ROWS) {
          healingTruncated = true;
          detail.sort((a, b) => b[4] - a[4] || a[0] - b[0]);
          detail.length = MAX_HEAL_ROWS;
        }
        detail.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
        healsOut = detail;
      }
      const out = {
        schema: TRACE_SCHEMA,
        match_id: meta.match_id ?? null,
        t0,
        n,
        frames: list.map(h => h.frames.finish()),
        heroes: list.map((h) => ({
          key: h.key,
          npc: `npc_dota_hero_${h.key}`,
          team: h.team,
          player_index: h.player_index,
          ...(h.facet != null ? { facet: h.facet } : {}),
        })),
        states: list.map((h) => {
          const s = Object.fromEntries(cols.map((c) => [c, new Array(n).fill(null)]));
          for (const [sec, v] of h.samples) { const i = sec - t0; if (i >= 0 && i < n) for (const c of cols) s[c][i] = v[c]; }
          s.mana_peak = new Array(n).fill(null);
          for (const [sec, v] of h.peaks) { const i = sec - t0; if (i >= 0 && i < n) s.mana_peak[i] = Math.round(v); }
          return s;
        }),
        abilities: list.map((h) => { closeAll(h.abilities.values(), lastT); return Object.fromEntries([...h.abilities].filter(([, e]) => e.levels.some(([, lv]) => lv > 0)).map(([k, e]) => [k, { levels: e.levels, cd: e.cd, ...(e.mana > 0 ? { mana: Math.round(e.mana) } : {}), ...(e.mana > 0 && e.costs.length ? { costs: e.costs } : {}) }])); }),
        // First-learned time for each learned talent per hero: [[t, abilityName], ...], sorted chronologically.
        // Absent on traces built before v4 (unknown, never "none").
        talents: list.map((h) => [...h.talents.entries()].map(([name, at]) => [at, name]).sort((a, b) => a[0] - b[0] || a[1].localeCompare(b[1]))),
        items: list.map((h) => { closeAll(h.items.values(), lastT); return Object.fromEntries([...h.items].map(([k, e]) => [k, { held: e.held, cd: e.cd }])); }),
        ...(hasBackpackSlots || isV5Extractor ? { backpack_items: list.map((h) => { closeAll(h.backpackItems.values(), lastT); return Object.fromEntries([...h.backpackItems].map(([k, e]) => [k, e.held])); }) } : {}),
        ...(hasStashSlots || isV5Extractor ? { stash_items: list.map((h) => { closeAll(h.stashItems.values(), lastT); return Object.fromEntries([...h.stashItems].map(([k, e]) => [k, e.held])); }) } : {}),
        ...(hasNeutralSlots || isV6Extractor ? {
          neutral_items: list.map((h) => {
            closeAll(h.neutralArtifacts.values(), lastT);
            closeAll(h.neutralEnchantments.values(), lastT);
            return {
              artifacts: Object.fromEntries([...h.neutralArtifacts].map(([k, e]) => [k, e.held])),
              enchantments: Object.fromEntries([...h.neutralEnchantments].map(([k, e]) => [k, e.held])),
            };
          }),
        } : {}),
        ...(hasItemCharges || isV5Extractor ? { item_charges: list.map((h) => Object.fromEntries([...h.itemCharges].filter(([, e]) => e.points.length).map(([k, e]) => [k, e.points]))) } : {}),
        controls: list.map((h) => { closeAll(h.controls.values(), lastT); return Object.fromEntries([...h.controls].filter(([, e]) => e.list.length).map(([k, e]) => [k, e.list])); }),
        ...(hasUnitState ? {
          unit_states: list.map((h) => {
            closeAll(h.unitStates.values(), lastT);
            return h.sawUnitState
              ? Object.fromEntries([...h.unitStates].filter(([, e]) => e.list.length).map(([k, e]) => [k, e.list]))
              : null;
          }),
          // Per-hero closed intervals [from, to] where state rows omitted `unit_state`, or null when the hero never had
          // a valid `unit_state` sample. Lets downstream tools distinguish observed-zero from missing `unit_state`.
          unit_states_unobserved: list.map((h) => {
            if (h.unitStateGapState.from != null) {
              h.unitStateGaps.push([r1(h.unitStateGapState.from), r1(h.unitStateGapState.last)]);
              h.unitStateGapState.from = null;
              h.unitStateGapState.last = null;
            }
            return h.sawUnitState ? h.unitStateGaps : null;
          }),
        } : {}),
        names,
        casts,
        item_uses: itemUses,
        deaths,
        purchases,
        buildings,
        modifiers,
        damage: [...damage].map(([k, v]) => [...k.split('|').map(Number), Math.round(v)]),
        ...(healsOut ? { heals: healsOut } : {}),
        // [t, hero (index into names), kind, the hero's last hits after this kill, its net worth then]; the kinds are
        // killKind's. The last two are the log's own running numbers, null when the row has none. A trace without
        // this field was built before it was kept: it does not know.
        creep_kills: creepKills,
        // Parallel locality per creep_kills row (Trace v5): [x, y] explicit kill coordinates, 1 confirmed non-illusion
        // direct basic attack (hero-local), or 0 unestablished locality (illusion / unknown / spell without coords).
        creep_kill_loc: creepKillLoc,
        // Verified-local lane-creep kills (Trace v4): [t, hero] for confirmed non-illusion basic-attack kills,
        // or [t, hero, x, y] when the combat log carried explicit non-zero coordinates. Absent on pre-v4 traces.
        lane_kills: laneKills,
        // [game minute (negative before the horn), hero, the log's reason code, gold] — a loss is negative.
        ...(goldRows ? { gold: [...gold].map(([k, v]) => [...k.split('|').map(Number), Math.round(v)]) } : {}),
        // [game minute, hero, EDOTA_XP_Reason (0=other,1=hero,2=creep,3=roshan,4=wisdom/tome,5=outpost), xp]. Absent when no XP rows exist.
        ...(xpRows || isV5Extractor ? { xp_sources: [...xpSources].map(([k, v]) => [...k.split('|').map(Number), Math.round(v)]) } : {}),
        // [t, killer, the side that took it (0: the row does not say), event row, visible to Radiant, visible to
        // Dire (the log's flags on the kill row: 1, 0 or null)]. Only kills a hero landed: see the header.
        // [from, hero, the hero who used the smoke, to]; [from, hero, rune kind (doubledamage, haste, invis, regen,
        // arcane, shield, …), to]. `to` null: still on when the log ended. Bounty and wisdom runes put nothing on a
        // hero: bounty is in `gold` (reason 17), wisdom is in `xp_sources` (reason 4) when logged.
        smokes, runes,
        roshan_kills: roshanDeaths,
        // [t, killer, the side that took it (0: the row does not say), event row].
        tormentor_kills: tormentorDeaths,
        // [second, hero, damage dealt to Roshan in that second].
        roshan_damage: [...roshanDamage].map(([k, v]) => [...k.split('|').map(Number), Math.round(v)]),
        // Trace v6 [second, hero, damage dealt to Tormentor in that second].
        ...(tormentorDamage.size > 0 || tormentorDeaths.length > 0 || isV6Extractor
          ? { tormentor_damage: [...tormentorDamage].map(([k, v]) => [...k.split('|').map(Number), Math.round(v)]) }
          : {}),
        // Per hero, in hero order: net worth at 0:00, 1:00, 2:00 … (null for a hero the metadata did not name).
        ...(perMinute ? { net_worth: list.map(graphOf) } : {}),
        // Per hero, in hero order: camps stacked from metadata.jsonl (null for a hero lacking it; absent when metadata lacks it).
        ...(hasCampsStacked ? { camps_stacked: list.map(campsOf) } : {}),
        // [t, hero index] for each buyback whose slot is a hero of this match. An empty list is "none" only when the
        // extract was read with this builder: a trace without the field does not know.
        buybacks: buybackRows.map(([bt, slot]) => [bt, list.findIndex((h) => h.player_index === slot)]).filter(([, i]) => i >= 0),
        // Optional Trace v5 Fortification Glyph `[t, team]` and Scan `[t, team, x|null, y|null]` events.
        ...(glyphs.length || isV5Extractor ? { glyphs } : {}),
        ...(scans.length || isV5Extractor ? { scans } : {}),
        // Every ward seen: [placed (null: standing when the replay began), ended (null: still up at the end), team,
        // 'o' observer / 's' sentry, x, y, dewarded? (1|0|null when deletion rows carry hp)]. Only when the extract had a ward file.
        // Valve's engine also sets hp === 0 when a ward expires naturally at 360 s (observer) / 420 s (sentry), so
        // full-lifespan hp===0 deletions require a matching combat-log kill (hero or summon/unit) within ±2.5 s to be
        // classified as dewarded (1); otherwise they stay unknown (null) rather than writing a false 0 or 1.
        ...(wardRows ? {
          wards: [...wards.values()]
            .map((w) => {
              const kindCode = w.kind === 'observer' ? 'o' : 's';
              let dewarded = w.dewarded;
              if (hasWardHp && dewarded === 1 && w.from != null && w.to != null) {
                const wTo = w.to;
                const life = wTo - w.from;
                const fullMin = kindCode === 'o' ? 350 : 410;
                if (life >= fullMin) {
                  const killed = wardKillEvents.some(([kt, kc, kTeam, tTeam]) => (
                    kc === kindCode
                    && Math.abs(kt - wTo) <= 2.5
                    && (kTeam === 0 || kTeam !== w.team)
                    && (tTeam === 0 || tTeam === w.team)
                  ));
                  dewarded = killed ? 1 : null;
                }
              }
              return hasWardHp
                ? [w.from, w.to, w.team, kindCode, w.x, w.y, dewarded]
                : [w.from, w.to, w.team, kindCode, w.x, w.y];
            })
            .sort((a, b) => Number(a[0] ?? -1e9) - Number(b[0] ?? -1e9)),
        } : {}),
        // Optional Trace v5 live creep-wave fronts per lane: { top, mid, bot }, each index = sec - t0, entry = [[rx,ry,rc]|null, [dx,dy,dc]|null] | null.
        ...(waves ? { waves } : {}),
        source: {
          state_rows: stateRows,
          event_rows: eventRows,
          ...(waveRows ? { wave_rows: waveRows } : {}),
          sample_hz: 1,
          extractor: meta.extractor ?? null,
          ...(visibilityVerified ? { visibility_verified: true } : {}),
          ...(wardRows && hasWardHp ? { ward_deward_verified: true } : {}),
          trace_v6_signals: true,
        },
        gaps: [
          {
            topic: 'vision',
            reason: visibilityVerified
              ? 'verified_enemy_visibility_sampled_not_full_fog_map'
              : wardRows ? 'ward_placements_only_not_what_each_side_saw' : 'no_fog_of_war_in_trace',
          },
          // Creep kills are kept (creep_kills); real wave positions are known only when trace.waves is populated.
          ...(!hasWaves ? [{ topic: 'creeps', reason: 'creep_kills_only_not_where_the_waves_stood' }] : []),
          { topic: 'roshan', reason: 'no_reliable_roshan_event' },
          { topic: 'ability_immunity', reason: 'only_item_spell_immunity_modifiers_tracked' },
          { topic: 'unused_free_abilities', reason: 'an_ability_never_cast_with_no_mana_cost_cannot_be_told_from_a_passive' },
          ...(graphs.length && !perMinute ? [{ topic: 'net_worth', reason: 'metadata_graph_denser_than_one_point_a_minute' }] : []),
        ],
      };
      const linked = linkHeroNames(out);
      if (fullHeals != null) {
        const seatOf = new Map(linked.heroes.map((h, i) => [linked.names.indexOf(h.npc), i]).filter(([ni]) => ni >= 0));
        /** @type {Record<string, { total_hp: number, events_count: number, by_ally: Record<string, number>, by_source: Record<string, number>, _top: Array<[number, string, string, number]> }>} */
        const totalsAcc = {};
        for (const r of fullHeals) {
          const fromSeat = seatOf.get(r[1]);
          const toSeat = seatOf.get(r[2]);
          if (fromSeat == null || toSeat == null || fromSeat === toSeat) continue;
          if (linked.heroes[fromSeat].team !== linked.heroes[toSeat].team) continue;
          const fromKey = linked.heroes[fromSeat].key;
          const toKey = linked.heroes[toSeat].key;
          const srcName = (r[3] >= 0 ? linked.names[r[3]] : null) ?? 'unknown';
          const srcShort = srcName.replace(/^item_/, '');
          const amt = r[4];
          let entry = totalsAcc[fromKey];
          if (!entry) {
            entry = { total_hp: 0, events_count: 0, by_ally: {}, by_source: {}, _top: [] };
            totalsAcc[fromKey] = entry;
          }
          entry.total_hp += amt;
          entry.events_count += 1;
          entry.by_ally[toKey] = (entry.by_ally[toKey] ?? 0) + amt;
          entry.by_source[srcShort] = (entry.by_source[srcShort] ?? 0) + amt;
          entry._top.push([r[0], toKey, srcShort, amt]);
        }
        /** @type {Record<string, { total_hp: number, events_count: number, by_ally: Record<string, number>, by_source: Record<string, number>, top_heals: Array<[number, string, string, number]> }>} */
        const healingTotals = {};
        for (const [hk, entry] of Object.entries(totalsAcc)) {
          entry._top.sort((a, b) => b[3] - a[3] || a[0] - b[0]);
          healingTotals[hk] = {
            total_hp: entry.total_hp,
            events_count: entry.events_count,
            by_ally: entry.by_ally,
            by_source: entry.by_source,
            top_heals: entry._top.slice(0, 10),
          };
        }
        linked.healing_totals = healingTotals;
        if (healingTruncated) linked.healing_truncated = true;
      }

      // --- Trace v6 post-link factual derivations (strict Unknown-is-not-false, zero vision guessing) ---
      const npcToSeat = new Map(linked.heroes.map((h, i) => [linked.names.indexOf(h.npc), i]).filter(([ni]) => ni >= 0));
      const seatSampleExact = (seat, sec) => {
        if (seat < 0 || !Number.isFinite(sec) || !linked.states?.[seat]) return null;
        const st = linked.states[seat];
        const idx = sec - t0;
        if (idx < 0 || idx >= n || st.alive[idx] == null) return null;
        return {
          x: st.x[idx],
          y: st.y[idx],
          alive: st.alive[idx],
        };
      };
      const xyOf = (s) => (s && Number.isFinite(s.x) && Number.isFinite(s.y) ? [s.x, s.y] : null);
      const distXY = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

      // 1) Tormentor Shard recipient attribution (only when a single unambiguous killing-team hero
      // received `modifier_item_aghanims_shard` or newly held `item_aghanims_shard` within [t-1, t+4]
      // and had no earlier or adjacent shop purchase of `item_aghanims_shard` up to t+4; strictly null otherwise).
      if (linked.tormentor_kills.length > 0 || isV6Extractor) {
        const shardItemIdx = linked.names.indexOf('item_aghanims_shard');
        const boughtShardUpTo = (seat, t) => {
          if (shardItemIdx < 0) return false;
          const npcIdx = linked.names.indexOf(linked.heroes[seat].npc);
          if (npcIdx < 0) return false;
          // Exclude any hero with a shop purchase at or before t+4 (covers earlier courier/stash deliveries
          // arriving near a Tormentor kill, since a hero can hold only one Aghanim's Shard per match).
          return linked.purchases.some((p) => p[1] === npcIdx && p[2] === shardItemIdx && p[0] <= t + 4);
        };
        linked.tormentor_shards = linked.tormentor_kills.map((row) => {
          const t = row[0];
          const killerSeat = npcToSeat.get(row[1]) ?? -1;
          const killTeam = row[2] === 2 || row[2] === 3 ? row[2] : killerSeat >= 0 ? linked.heroes[killerSeat].team : null;
          if (killTeam == null) return { t, team: null, shard_recipient: null, shard_source: null };
          const modCandidates = new Set();
          for (const [mt, targetNpc] of shardModifierAdds) {
            if (mt < t - 1 || mt > t + 4) continue;
            const seat = npcToSeat.get(targetNpc);
            if (seat == null || linked.heroes[seat].team !== killTeam) continue;
            if (boughtShardUpTo(seat, t)) continue;
            modCandidates.add(seat);
          }
          if (modCandidates.size === 1) {
            const seat = [...modCandidates][0];
            return { t, team: killTeam, shard_recipient: linked.heroes[seat].key, shard_source: 'modifier_item_aghanims_shard' };
          }
          if (modCandidates.size > 1) {
            return { t, team: killTeam, shard_recipient: null, shard_source: null };
          }
          const invCandidates = new Set();
          linked.heroes.forEach((h, seat) => {
            if (h.team !== killTeam) return;
            const held = linked.items?.[seat]?.item_aghanims_shard?.held;
            if (!Array.isArray(held) || !held.length) return;
            const heldBefore = held.some(([a]) => a < t - 1);
            const gainedNow = held.some(([a]) => a >= t - 1 && a <= t + 4);
            if (!heldBefore && gainedNow && !boughtShardUpTo(seat, t)) invCandidates.add(seat);
          });
          if (invCandidates.size === 1) {
            const seat = [...invCandidates][0];
            return { t, team: killTeam, shard_recipient: linked.heroes[seat].key, shard_source: 'item_aghanims_shard_inventory' };
          }
          return { t, team: killTeam, shard_recipient: null, shard_source: null };
        });
      }

      // 2) Smoke trajectory & factual end_cause (never claims fog/vision).
      // Per Valve patch constants (7.40–7.41f: 45s, 7.42+: 50s; visibility_radius: 1025), Smoke breaks on
      // basic attacks, moving within 1025 range of an enemy hero/tower, or death (casting spells does NOT break it).
      // Causal timing is enforced: deaths or attacks occurring after smoke removal never explain the earlier removal.
      if (linked.smokes.length > 0 && n > 0) {
        linked.smoke_events = linked.smokes.map((row) => {
          const [from, heroNpc, userNpc, to] = row;
          const seat = npcToSeat.get(heroNpc) ?? -1;
          const userSeat = npcToSeat.get(userNpc) ?? -1;
          const heroKey = seat >= 0 ? linked.heroes[seat].key : null;
          const userKey = userSeat >= 0 ? linked.heroes[userSeat].key : null;
          const startXy = seat >= 0 ? xyOf(seatSampleExact(seat, Math.round(from))) : null;
          const endXy = seat >= 0 && to != null ? xyOf(seatSampleExact(seat, Math.round(to))) : null;
          let endCause = null;
          if (seat >= 0 && to != null) {
            const toSec = Math.round(to);
            const myTeam = linked.heroes[seat].team;
            const enemies = linked.heroes.map((_, i) => i).filter((i) => linked.heroes[i].team !== myTeam);
            let allEnemiesSampled = endXy != null && enemies.length > 0;
            let nearEnemy = false;
            if (allEnemiesSampled) {
              for (const es of enemies) {
                const esSample = seatSampleExact(es, toSec);
                if (!esSample) { allEnemiesSampled = false; break; }
                if (esSample.alive === 1) {
                  const exy = xyOf(esSample);
                  if (!exy) { allEnemiesSampled = false; break; }
                  if (distXY(endXy, exy) <= 1050) nearEnemy = true;
                }
              }
            }
            // Causally compatible timing: exact event timestamps at or just before smoke removal (0.1 s same-tick slack).
            const diedAtRemoval = linked.deaths.some((d) => d[1] === heroNpc && d[0] >= to - 0.5 && d[0] <= to + 0.1);
            const heroAttackDmg = basicAttackTimes.some((ba) => ba[1] === heroNpc && ba[0] >= to - 0.5 && ba[0] <= to + 0.1);
            const creepAttackKill = linked.creep_kills.some((ck, idx) => (
              ck[1] === heroNpc && linked.creep_kill_loc[idx] === 1 && ck[0] >= to - 0.5 && ck[0] <= to + 0.1
            ));
            const dur = to - from;
            const matchesFullSmokeDuration = Math.abs(dur - 45) <= 1.0 || Math.abs(dur - 50) <= 1.0;
            if (allEnemiesSampled && nearEnemy) {
              // If both enemy proximity and death occurred on the exact same tick, preserve unknown (null).
              endCause = diedAtRemoval ? null : 'proximity_to_enemy_hero';
            } else if (diedAtRemoval) {
              // Only attribute to death when all enemy positions confirm no enemy stood within break range.
              endCause = allEnemiesSampled ? 'hero_died' : null;
            } else if (heroAttackDmg || creepAttackKill) {
              endCause = 'attack';
            } else if (allEnemiesSampled && !nearEnemy && heroNpc === userNpc && matchesFullSmokeDuration) {
              endCause = 'natural_expiry';
            }
          }
          return {
            from,
            to,
            hero: heroKey,
            user: userKey,
            start_xy: startXy,
            end_xy: endXy,
            end_cause: endCause,
          };
        });
      }

      // 3) TP channel completion & interrupt telemetry (`tp_events`).
      // In Dota 2, TP Scroll / Boots of Travel channeling is interrupted by Death, Stun/Hex/Fear/Taunt (`'t'`),
      // or Root (`'r'`) — NOT by Silence (`'s'`). Completion requires a channel-aligned teleport discontinuity,
      // and interrupt evidence is strictly bounded to the active channel interval (unknown stays `outcome: null`).
      if (n > 0 && (linked.item_uses.length > 0 || tpModifiers.length > 0 || isV6Extractor)) {
        const tpEvents = [];
        const matchedModIndices = new Set();
        const exactAliveXy = (seat, sec) => {
          const st = linked.states?.[seat];
          const idx = sec - t0;
          if (!st || idx < 0 || idx >= n || st.alive[idx] !== 1) return null;
          return Number.isFinite(st.x[idx]) && Number.isFinite(st.y[idx]) ? [st.x[idx], st.y[idx]] : null;
        };
        const classifyTp = (seat, heroNpc, startT, modEndT, itemName) => {
          const startSec = Math.floor(startT);
          const fromSample = seatSampleExact(seat, startSec) ?? seatSampleExact(seat, startSec - 1);
          const fromXy = xyOf(fromSample);
          const st = linked.states[seat];
          let completedAt = null;
          let toXy = null;
          let sawPostSample = false;
          let movedNearChannelEnd = false;

          if (st) {
            if (modEndT != null) {
              const channelDur = modEndT - startT;
              const checkFrom = Math.floor(modEndT);
              const checkUntil = Math.ceil(modEndT) + 1;
              for (let s = checkFrom; s <= checkUntil; s += 1) {
                const idx = s - t0;
                if (idx < 0 || idx >= n || st.alive[idx] == null) continue;
                sawPostSample = true;
                const curXy = exactAliveXy(seat, s);
                if (!curXy) continue;
                const prevXy = exactAliveXy(seat, s - 1) ?? fromXy;
                const stepDist = prevXy ? distXY(prevXy, curXy) : 0;
                const totalDist = fromXy ? distXY(fromXy, curXy) : stepDist;
                if (totalDist >= 500 || stepDist >= 500) movedNearChannelEnd = true;
                // Require both a plausible TP channel duration (>= 1.8 s) and a 1-second teleport discontinuity
                // aligned with `modEndT` so early cancels followed by normal walking are never marked completed.
                if (channelDur >= 1.8 && stepDist >= 1500 && totalDist >= 1500) {
                  completedAt = s;
                  toXy = curXy;
                  break;
                }
              }
            } else {
              const checkFrom = Math.ceil(startT) + 2;
              const checkUntil = Math.ceil(startT) + 6;
              for (let s = Math.ceil(startT) + 1; s <= checkUntil; s += 1) {
                const idx = s - t0;
                if (idx < 0 || idx >= n || st.alive[idx] == null) continue;
                sawPostSample = true;
                const curXy = exactAliveXy(seat, s);
                if (!curXy) continue;
                const prevXy = exactAliveXy(seat, s - 1);
                const stepDist = prevXy ? distXY(prevXy, curXy) : 0;
                const totalDist = fromXy ? distXY(fromXy, curXy) : 0;
                if (totalDist >= 500 || stepDist >= 500) movedNearChannelEnd = true;
                if (s >= checkFrom && prevXy && fromXy && stepDist >= 1800 && totalDist >= 1800) {
                  completedAt = s;
                  toXy = curXy;
                  break;
                }
              }
            }
          }

          if (completedAt != null) {
            return {
              t: startT,
              hero: linked.heroes[seat].key,
              item: itemName,
              from_xy: fromXy,
              to_xy: toXy,
              outcome: 'completed',
              completed_at: completedAt,
              interrupted_at: null,
              interrupted_by: null,
              interrupt_cause: null,
            };
          }

          // Strictly bound interrupt evidence to the actual channel interval (never post-channel combat,
          // and never mark a short-distance teleport relocation as interrupted).
          const winEnd = modEndT != null ? modEndT + 0.1 : startT + 2.9;
          const minInterruptT = modEndT != null ? Math.max(startT, modEndT - 0.8) : startT;
          const myTeam = linked.heroes[seat].team;
          const deathRow = linked.deaths.find((d) => d[1] === heroNpc && d[0] >= minInterruptT && d[0] <= winEnd);
          const disableMod = linked.modifiers.find((m) => {
            if (m[1] !== heroNpc || m[4] !== 1) return false;
            if (m[6] !== 't' && m[6] !== 'r') return false;
            if (m[0] < minInterruptT || m[0] > winEnd) return false;
            const attSeat = npcToSeat.get(m[3]);
            return attSeat == null || linked.heroes[attSeat].team !== myTeam;
          });
          let ctrlInterrupt = null;
          if (!deathRow && !disableMod) {
            const heroCtrls = linked.controls?.[seat] ?? {};
            for (const ctrlName of ['stunned', 'hexed', 'rooted']) {
              const hit = (heroCtrls[ctrlName] ?? []).find(([cs]) => cs >= minInterruptT && cs <= winEnd);
              if (hit) { ctrlInterrupt = { at: hit[0], cause: ctrlName }; break; }
            }
          }
          const canConfirmNoTeleport = !movedNearChannelEnd && (sawPostSample || (modEndT != null && (fromXy != null || deathRow != null)));
          if (canConfirmNoTeleport && (deathRow || disableMod || ctrlInterrupt)) {
            if (deathRow && (!disableMod || deathRow[0] <= disableMod[0])) {
              const killerSeat = npcToSeat.get(deathRow[2]);
              return {
                t: startT,
                hero: linked.heroes[seat].key,
                item: itemName,
                from_xy: fromXy,
                to_xy: null,
                outcome: 'interrupted',
                completed_at: null,
                interrupted_at: deathRow[0],
                interrupted_by: killerSeat != null ? linked.heroes[killerSeat].key : null,
                interrupt_cause: 'death',
              };
            }
            if (disableMod) {
              const attSeat = npcToSeat.get(disableMod[3]);
              return {
                t: startT,
                hero: linked.heroes[seat].key,
                item: itemName,
                from_xy: fromXy,
                to_xy: null,
                outcome: 'interrupted',
                completed_at: null,
                interrupted_at: disableMod[0],
                interrupted_by: attSeat != null ? linked.heroes[attSeat].key : null,
                interrupt_cause: disableMod[6] === 'r' ? 'root' : 'stun',
              };
            }
            if (ctrlInterrupt) {
              return {
                t: startT,
                hero: linked.heroes[seat].key,
                item: itemName,
                from_xy: fromXy,
                to_xy: null,
                outcome: 'interrupted',
                completed_at: null,
                interrupted_at: ctrlInterrupt.at,
                interrupted_by: null,
                interrupt_cause: ctrlInterrupt.cause,
              };
            }
          }
          return {
            t: startT,
            hero: linked.heroes[seat].key,
            item: itemName,
            from_xy: fromXy,
            to_xy: null,
            outcome: null,
            completed_at: null,
            interrupted_at: null,
            interrupted_by: null,
            interrupt_cause: null,
          };
        };

        for (const u of linked.item_uses) {
          const itemName = linked.names[u[2]];
          if (!TP_ITEMS.has(itemName)) continue;
          const seat = npcToSeat.get(u[1]);
          if (seat == null) continue;
          let matchedIdx = -1;
          for (let mi = 0; mi < tpModifiers.length; mi += 1) {
            if (matchedModIndices.has(mi)) continue;
            const tm = tpModifiers[mi];
            if (tm[1] === u[1] && Math.abs(tm[0] - u[0]) <= 1.0) { matchedIdx = mi; break; }
          }
          const modEndT = matchedIdx >= 0 ? tpModifiers[matchedIdx][2] : null;
          if (matchedIdx >= 0) matchedModIndices.add(matchedIdx);
          tpEvents.push(classifyTp(seat, u[1], u[0], modEndT, itemName));
        }
        // Any unmatched `modifier_teleporting` intervals (e.g. teleport channels without an item_use row):
        for (let mi = 0; mi < tpModifiers.length; mi += 1) {
          if (matchedModIndices.has(mi)) continue;
          const [startT, heroNpc, modEndT] = tpModifiers[mi];
          const seat = npcToSeat.get(heroNpc);
          if (seat == null) continue;
          tpEvents.push(classifyTp(seat, heroNpc, startT, modEndT, 'teleport'));
        }
        if (tpEvents.length > 0 || isV6Extractor) {
          tpEvents.sort((a, b) => a.t - b.t || a.hero.localeCompare(b.hero));
          linked.tp_events = tpEvents;
        }
      }
      return linked;
    },
  };
}
