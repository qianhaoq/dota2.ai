/**
 * Bilateral death context tool (`death_context`), fountain inference, control-chain
 * analysis, and death pattern summaries.
 */
import { heroByKey } from '../../staticHeroes.js';
import {
  heroStateAt, observersNear, boughtBackAfter, classifyDeath, realDeaths, resurrections, reincarnationAtDeath, fightParticipation, sieges,
} from '../state.js';
import {
  abilityLevel, clock, cooldownLeft, dist, heldAt, heroIndex, heroOfName, manaCost, mostMana, nameId, nameOf, nearby, ownerHeroOfName, region, stateAt, unit,
} from '../query.js';
import {
  TEAM, OBJECTIVE, AUTO_TRIGGERED_ACTIVE_ABILITIES, GENERIC_MAP_ABILITIES, isNonCombatAbility, KEY_COMBAT_ITEMS, NOISE_ITEMS,
  fail, gapsFor, where, viewer, sideOf, buildingTeam, needHero, castable, refresherTimes, cooldownActivations,
  fights, deathRow, heroNearKnown,
} from './shared.js';

/** Killer categories that indicate a non-hero/environment kill (never a player-controlled summon). */
const NON_HERO_SUICIDE_KINDS = new Set(['neutral', 'roshan', 'tormentor', 'tower_or_fountain', 'lane_creep']);
/** Enemy heroes that can take control of neutral or lane creeps (HotD/HotO checked separately via items/purchases). */
const CREEP_CONTROL_HEROES = new Set(['chen', 'enchantress', 'life_stealer', 'rubick', 'morphling']);
const CREEP_CONTROL_ITEMS = new Set(['item_helm_of_the_dominator', 'item_helm_of_the_overlord']);
/** Known ultimate modifier names that do not share a substring with their ability key. */
const ULT_MODIFIER_ALIASES = {
  dark_willow_terrorize: ['modifier_dark_willow_debuff_fear'],
  beastmaster_primal_roar: ['modifier_beastmaster_prima_roar_push'],
  puck_dream_coil: ['modifier_puck_coil_break_stun', 'modifier_puck_coiled'],
  phoenix_supernova: ['modifier_phoenix_sun_debuff', 'modifier_phoenix_supernova'],
  ringmaster_wheel: ['modifier_ringmaster_wheel_mesmerize'],
  kunkka_ghostship: ['modifier_kunkka_ghost_ship'],
};
/** Item-applied debuff modifiers that cannot be an enemy hero's ultimate. */
const KNOWN_ITEM_MODIFIER = /^modifier_(?:item_|eul_|sheepstick_|orchid_|bloodthorn_|rod_of_atos_|gungnir_|abyssal_|shivas_|skadi_|desolator_|nullifier_|diffusal_|sange_|blight_stone_|orb_of_|urn_|spirit_vessel_|medallion_|solar_crest_|heavens?_halberd_|cyclone$|witch_blade|parasma|disperser|gleipnir|harpoon|mage_slayer|silver_edge|echo_sabre|eye_of_skadi|wind_waker|bashed$)/;

function killerKind(trace, killerId, victimHeroIdx, victimNpc) {
  const kh = heroOfName(trace, killerId);
  if (kh >= 0) return killerId === victimNpc ? 'self' : trace.heroes[kh].team === trace.heroes[victimHeroIdx].team ? 'ally_hero' : 'enemy_hero';
  const name = trace.names?.[killerId];
  if (typeof name !== 'string' || !name) return null;
  if (/^npc_dota_neutral_/.test(name)) return 'neutral';
  if (name === 'npc_dota_roshan') return 'roshan';
  if (name === 'npc_dota_miniboss') return 'tormentor';
  if (OBJECTIVE.test(name) || name === 'dota_fountain') return 'tower_or_fountain';
  if (/^npc_dota_(?:creep_(?:goodguys|badguys)_|(?:goodguys|badguys)_siege)/.test(name)) return 'lane_creep';
  return 'other_unit';
}

/**
 * Sampled unit-state flags (`trace.controls[h]`) that prevent casting abilities.
 * Excludes `rooted` (blocks movement/blinks/TP, not most spells), `muted` (blocks items only),
 * `out_of_game` (includes fountain spawn invulnerability and self-banishes), and `debuff_immune` (buff).
 */
const SPELL_BLOCKING_CONTROLS = ['stunned', 'hexed', 'silenced', 'taunted', 'feared', 'slept', 'nightmared', 'command_restricted'];
const SPELL_BLOCKING_SET = new Set(SPELL_BLOCKING_CONTROLS);
/**
 * Sampled unit-state flags (`trace.controls[h]`) that prevent activating items (BKB, Manta, Force, Blink, etc.).
 * Excludes `silenced` (does not block active items) and `rooted` (blocks movement/Blink/TP, not BKB/Manta/Force).
 */
const ITEM_BLOCKING_CONTROLS = ['stunned', 'hexed', 'taunted', 'feared', 'slept', 'nightmared', 'command_restricted', 'muted'];
const ITEM_BLOCKING_SET = new Set(ITEM_BLOCKING_CONTROLS);
/** Non-spell-blocking control flags kept in `control_intervals` with `blocks_spells: false`. */
const OTHER_TRACKED_CONTROLS = ['rooted', 'muted'];
const TRACKED_CONTROLS = [...SPELL_BLOCKING_CONTROLS, ...OTHER_TRACKED_CONTROLS];
/** 4 Hz state sampling tolerance (`trace.controls` intervals are tracked from 0.25 s hero state samples). */
const CONTROL_SAMPLE_TOLERANCE = 0.25;
/** The sampled states in which a hero cannot act freely (all spell-blocking controls + rooted). */
const DISABLED = [...SPELL_BLOCKING_CONTROLS, 'rooted'];

/** Manually activatable defensive / save / mobility / survival items tracked in `ready_items_not_used` (excludes passive Aeon Disk and charge-unknown Stick/Wand). */
const DEFENSIVE_OR_MOBILITY_ITEMS = new Set([
  'black_king_bar', 'minotaur_horn', 'manta',
  'blink', 'overwhelming_blink', 'swift_blink', 'arcane_blink',
  'force_staff', 'hurricane_pike', 'glimmer_cape', 'cyclone', 'wind_waker',
  'ghost', 'ethereal_blade', 'satanic', 'lotus_orb', 'crimson_guard', 'pipe',
  'blade_mail', 'shivas_guard', 'faerie_fire', 'cheese', 'disperser',
  'shadow_amulet', 'invis_sword', 'silver_edge',
]);
const BLINK_ITEMS = new Set(['blink', 'overwhelming_blink', 'swift_blink', 'arcane_blink']);
/** Enemy mobility / initiation items surfaced in `initiation_gap_closers` (only when movement shows an approach onto `me`). */
const INITIATION_ITEMS = new Set([
  'blink', 'overwhelming_blink', 'swift_blink', 'arcane_blink',
  'harpoon', 'force_staff', 'hurricane_pike', 'silver_edge', 'invis_sword',
]);
/** Stealth approach items whose gap-closing occurs over multiple seconds rather than an instantaneous jump. */
const STEALTH_INITIATION_ITEMS = new Set(['silver_edge', 'invis_sword']);
/** Unit-targeted push items whose displaced hero must be resolved from the recorded item target. */
const FORCE_DISPLACEMENT_ITEMS = new Set(['force_staff', 'hurricane_pike']);
const TELEPORT_ITEMS = new Set(['item_tpscroll', 'item_travel_boots', 'item_travel_boots_2']);
/**
 * Verified unconditional hero-displacement / blink / leap / dash / charge / teleport abilities that can
 * explain a `>= 700` unit 1-second closing jump in `initiation_gap_closers`. Any other contemporaneous cast
 * (e.g. Lion Impale cast right after arriving via TP/Force/Toss) is NOT attributed to the jump; the event
 * falls through to TP lookup or retains `via: 'distance_jump'`.
 */
const MOBILITY_GAP_CLOSER_ABILITIES = new Set([
  'antimage_blink', 'queenofpain_blink', 'phantom_assassin_phantom_strike', 'riki_blink_strike',
  'faceless_void_time_walk', 'void_spirit_astral_step', 'void_spirit_dissimilate',
  'puck_ethereal_jaunt', 'phantom_lancer_doppelwalk', 'templar_assassin_trap_teleport',
  'sandking_burrowstrike', 'magnataur_skewer', 'storm_spirit_ball_lightning', 'ember_spirit_activate_fire_remnant',
  'earth_spirit_rolling_boulder', 'spirit_breaker_charge_of_darkness', 'spirit_breaker_nether_strike',
  'pangolier_swashbuckle', 'monkey_king_tree_dance', 'monkey_king_primal_spring', 'slark_pounce', 'mirana_leap',
  'shredder_timber_chain', 'rattletrap_hookshot', 'tusk_snowball', 'phoenix_icarus_dive',
  'marci_companion_run', 'primal_beast_onslaught', 'huskar_life_break', 'chaos_knight_reality_rift',
  'morphling_waveform', 'techies_suicide', 'kez_grappling_claw', 'kez_falcon_rush',
  'juggernaut_omni_slash', 'juggernaut_swift_slash',
  'spectre_reality', 'furion_teleportation', 'dawnbreaker_converge', 'dawnbreaker_solar_guardian',
  'abyssal_underlord_portal_warp', 'wisp_relocate', 'meepo_poof', 'tinker_keen_teleport',
  'vengefulspirit_nether_swap', 'twin_gate_portal_warp',
]);
/** Minimum 1-second closing jump (units) by an attacker toward `me` to count as a geometric gap-closer. */
const GAP_CLOSER_JUMP_UNITS = 700;
/** Maximum 1-second walking step counted in `my_path_distance` (filters TP/fountain teleports). */
const MAX_WALK_STEP_UNITS = 2500;

const round1 = (x) => {
  const v = Math.round(x * 10) / 10;
  return Object.is(v, -0) ? 0 : v;
};

function mergeSpans(spans) {
  if (!spans.length) return [];
  const sorted = [...spans].sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  const out = [[sorted[0][0], sorted[0][1]]];
  for (let i = 1; i < sorted.length; i += 1) {
    const [a, b] = sorted[i];
    const last = out[out.length - 1];
    if (a <= last[1] + 1e-6) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

function mergeTaggedSpans(spans) {
  if (!spans.length) return [];
  const sorted = [...spans].sort((x, y) => x.from - y.from || x.to - y.to);
  const out = [{ from: sorted[0].from, to: sorted[0].to, kinds: new Set([sorted[0].kind]) }];
  for (let i = 1; i < sorted.length; i += 1) {
    const cur = sorted[i];
    const last = out[out.length - 1];
    if (cur.from <= last.to + 1e-6) {
      last.to = Math.max(last.to, cur.to);
      last.kinds.add(cur.kind);
    } else {
      out.push({ from: cur.from, to: cur.to, kinds: new Set([cur.kind]) });
    }
  }
  return out.map((x) => ({ from: x.from, to: x.to, kinds: [...x.kinds] }));
}

/**
 * Whether a `trace.controls[h]` interval `[a, b, tag?]` has an observed `false` end rather than
 * being auto-closed at trace end or after missing control/state samples (`'unobserved_end'`,
 * legacy 2-tuple reaching `traceEnd`/`heroEnd`, or missing `alive` state samples across `[a, b]`).
 */
function hasObservedControlEnd(trace, h, a, b, tag) {
  if (tag === 'unobserved_end') return false;
  const alive = trace.states?.[h]?.alive;
  if (!Array.isArray(alive) || !Number.isFinite(trace.t0) || !Number.isFinite(trace.n) || trace.n <= 0) return false;
  const traceEnd = trace.t0 + trace.n - 1;
  if (b >= traceEnd - 0.6) return false;
  let heroEnd = null;
  for (let k = Math.min(trace.n, alive.length) - 1; k >= 0; k -= 1) {
    if (alive[k] != null) { heroEnd = trace.t0 + k; break; }
  }
  if (heroEnd == null || b >= heroEnd - 0.6) return false;
  const fromSec = Math.ceil(a);
  const toSec = Math.ceil(b);
  for (let sec = fromSec; sec <= toSec; sec += 1) {
    const k = sec - trace.t0;
    if (k < 0 || k >= trace.n || alive[k] == null) return false;
  }
  return true;
}

/**
 * Whether any tracked control interval overlapping `[Math.floor(from), t]` lacks an observed end
 * (`'unobserved_end'`, legacy 2-tuple auto-closed at trace/hero end, or missing state samples across it).
 */
function hasUnobservedControlInWindow(trace, h, controlsForHero, from, t) {
  if (!controlsForHero || typeof controlsForHero !== 'object' || Array.isArray(controlsForHero)) return false;
  const winFloor = Math.floor(from);
  for (const kind of TRACKED_CONTROLS) {
    const list = controlsForHero[kind];
    if (!Array.isArray(list)) continue;
    for (const span of list) {
      if (!Array.isArray(span) || span.length < 2) continue;
      const [a, b, tag] = span;
      if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) continue;
      if (b <= winFloor || a > t) continue;
      if (!hasObservedControlEnd(trace, h, a, b, tag)) return true;
    }
  }
  return false;
}

function mergedKindsSeconds(controlsForHero, kinds, from, to) {
  if (!controlsForHero || typeof controlsForHero !== 'object') return null;
  const spans = [];
  for (const kind of kinds) {
    for (const span of controlsForHero[kind] ?? []) {
      if (!Array.isArray(span) || span.length < 2) continue;
      const [a, b, tag] = span;
      if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) continue;
      if (b > from && a < to) {
        if (tag === 'unobserved_end') return null;
        spans.push([Math.max(a, from), Math.min(b, to)]);
      }
    }
  }
  const merged = mergeSpans(spans);
  if (!merged.length) return 0;
  const total = merged.reduce((sum, [a, b]) => sum + (b - a), 0);
  return round1(total);
}

function mergedDisableSeconds(controlsForHero, from, to) {
  return mergedKindsSeconds(controlsForHero, DISABLED, from, to);
}

const EMPTY_CONTROL_CHAIN = {
  control_intervals: null,
  spell_blocked_intervals: null,
  continuous_spell_block_to_death_seconds: null,
  unblocked_seconds_from_first_damage: null,
  spell_blocked_at_first_damage: null,
  first_spell_block_dt: null,
  unblocked_gaps_after_first_spell_block: null,
  max_unblocked_gap_after_first_spell_block: null,
  hp_pct_at_first_spell_block: null,
  hp_pct_at_final_spell_block_start: null,
  item_blocked_intervals: null,
  continuous_item_block_to_death_seconds: null,
  max_item_unblocked_gap_after_first_item_block: null,
  lethal_drop: null,
};

/**
 * Find the latest 1 Hz alive sample in the current life `[scanStart, Math.floor(t)]` where the hero's
 * HP ratio was still `>= 0.95 * peakRatio` — filtering out trivial pre-engagement DoT/aura ticks
 * (e.g. 7 dmg/s Poison Sting while hovering at 98–100% HP) to locate when the lethal HP drop began.
 * Returns `{ sec, hpPct }` or `null` if HP/max_hp samples are incomplete or the life boundary is unknown.
 */
function lethalDropStartSec(stH, traceT0, traceN, from, t, lifeStart, lastDeadSec) {
  if (!stH?.alive || !stH?.hp || !stH?.max_hp || lifeStart == null) return null;
  const scanStart = lastDeadSec != null ? Math.max(Math.floor(from), lastDeadSec + 1) : Math.floor(from);
  const endSec = Math.floor(t);
  const samples = [];
  for (let sec = scanStart; sec <= endSec; sec += 1) {
    const k = sec - traceT0;
    if (k < 0 || k >= traceN) return null;
    const alive = stH.alive[k];
    if (alive == null) return null;
    if (alive === 0) {
      if (sec < endSec) return null;
      continue;
    }
    const hp = stH.hp[k];
    const maxHp = stH.max_hp[k];
    if (typeof hp !== 'number' || typeof maxHp !== 'number' || maxHp <= 0) return null;
    samples.push({ sec, ratio: hp / maxHp, hpPct: Math.round((hp / maxHp) * 100) });
  }
  if (!samples.length) return null;
  let peakRatio = 0;
  for (const s of samples) if (s.ratio > peakRatio) peakRatio = s.ratio;
  if (peakRatio <= 0) return null;
  const threshold = 0.95 * peakRatio;
  let chosen = samples[0];
  for (const s of samples) {
    if (s.ratio >= threshold) chosen = s;
  }
  return { sec: chosen.sec, hpPct: chosen.hpPct };
}

/**
 * Control-chain intervals and spell/item cast-opportunity facts inside `[from, t]`, derived purely from
 * 4 Hz `trace.controls[h]` intervals, 1 Hz `trace.states[h]` HP samples, and whole-second (`Math.floor`)
 * enemy hero damage buckets. Call only when `windowSampled` is true; otherwise all returned fields stay `null`.
 * @param {any} controlsForHero
 * @param {number} from
 * @param {number} t
 * @param {number | null} firstEnemyHero
 * @param {number | null} lifeStart
 * @param {number | null} lastPriorDeathT
 * @param {number | null} [lastDeadSec]
 * @param {any} [stH]
 * @param {number} [traceT0]
 * @param {number} [traceN]
 */
function controlChainInWindow(controlsForHero, from, t, firstEnemyHero, lifeStart, lastPriorDeathT, lastDeadSec = null, stH = null, traceT0 = 0, traceN = 0) {
  if (!controlsForHero || typeof controlsForHero !== 'object' || Array.isArray(controlsForHero)) {
    return { ...EMPTY_CONTROL_CHAIN };
  }
  const rawPerKind = [];
  const rawBlockedAll = [];
  for (const kind of TRACKED_CONTROLS) {
    const list = controlsForHero[kind];
    if (!Array.isArray(list)) continue;
    const blocksSpells = SPELL_BLOCKING_SET.has(kind);
    const blocksItems = ITEM_BLOCKING_SET.has(kind);
    const clipped = [];
    for (const span of list) {
      if (!Array.isArray(span) || span.length < 2) continue;
      const [a, b, tag] = span;
      if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) continue;
      if (tag === 'unobserved_end' && b > Math.floor(from) && a <= t) return { ...EMPTY_CONTROL_CHAIN };
      if (blocksSpells) rawBlockedAll.push([a, b]);
      if (b <= from || a >= t) continue;
      const cFrom = Math.max(a, from);
      const cTo = Math.min(b, t);
      if (cTo > cFrom) clipped.push([cFrom, cTo]);
    }
    for (const [a, b] of mergeSpans(clipped)) {
      rawPerKind.push({ kind, blocks_spells: blocksSpells, blocks_items: blocksItems, from: a, to: b });
    }
  }
  rawPerKind.sort((x, y) => x.from - y.from || x.to - y.to || TRACKED_CONTROLS.indexOf(x.kind) - TRACKED_CONTROLS.indexOf(y.kind));

  const control_intervals = rawPerKind.map((x) => ({
    kind: x.kind,
    blocks_spells: x.blocks_spells,
    from_dt: round1(x.from - t),
    to_dt: round1(x.to - t),
    seconds: round1(x.to - x.from),
  }));

  const mergedBlocked = mergeTaggedSpans(rawPerKind.filter((x) => x.blocks_spells));
  const spell_blocked_intervals = mergedBlocked.map((x) => ({
    from_dt: round1(x.from - t),
    to_dt: round1(x.to - t),
    seconds: round1(x.to - x.from),
    kinds: x.kinds,
  }));

  const mergedItemBlocked = mergeTaggedSpans(rawPerKind.filter((x) => x.blocks_items));
  const item_blocked_intervals = mergedItemBlocked.map((x) => ({
    from_dt: round1(x.from - t),
    to_dt: round1(x.to - t),
    seconds: round1(x.to - x.from),
    kinds: x.kinds,
  }));

  const continuousBlockToDeath = (merged) => {
    const last = merged.at(-1) ?? null;
    if (!last || t - last.to > CONTROL_SAMPLE_TOLERANCE) return 0;
    if (lifeStart == null) {
      return lastPriorDeathT != null && last.from <= lastPriorDeathT
        ? null
        : round1(last.to - last.from);
    }
    if (lastDeadSec != null) {
      // A control starting strictly after the last dead sample (plus 4 Hz tolerance) and any prior death
      // belongs unambiguously to the current life; one overlapping the dead sample has unknown start in this life.
      const crossesDeadSample = last.from <= lastDeadSec + CONTROL_SAMPLE_TOLERANCE
        || (lastPriorDeathT != null && last.from <= lastPriorDeathT);
      return crossesDeadSample
        ? null
        : round1(last.to - last.from);
    }
    return round1(last.to - last.from);
  };

  const continuous_spell_block_to_death_seconds = continuousBlockToDeath(mergedBlocked);
  const continuous_item_block_to_death_seconds = continuousBlockToDeath(mergedItemBlocked);

  const currentLifeIntervals = (merged) => {
    if (lifeStart == null) return null;
    const active = [];
    for (const iv of merged) {
      if (iv.to <= lifeStart + 1e-6) continue;
      if (lastDeadSec != null && iv.from <= lastDeadSec + CONTROL_SAMPLE_TOLERANCE) return null;
      if (lastPriorDeathT != null && iv.from <= lastPriorDeathT) return null;
      active.push({ from: Math.max(iv.from, lifeStart), to: iv.to, kinds: iv.kinds });
    }
    return active;
  };

  const gapsAfterFirst = (active) => {
    if (!active || !active.length) return { firstDt: null, gaps: null, maxGap: null };
    const gaps = [];
    for (let i = 0; i < active.length - 1; i += 1) {
      const gapSec = active[i + 1].from - active[i].to;
      if (gapSec > 1e-6) {
        gaps.push({
          from_dt: round1(active[i].to - t),
          to_dt: round1(active[i + 1].from - t),
          seconds: round1(gapSec),
        });
      }
    }
    const last = active[active.length - 1];
    if (t - last.to > CONTROL_SAMPLE_TOLERANCE) {
      gaps.push({
        from_dt: round1(last.to - t),
        to_dt: 0,
        seconds: round1(t - last.to),
      });
    }
    return {
      firstDt: round1(active[0].from - t),
      gaps,
      maxGap: gaps.length ? Math.max(...gaps.map((g) => g.seconds)) : 0,
    };
  };

  const activeSpell = currentLifeIntervals(mergedBlocked);
  const activeItem = currentLifeIntervals(mergedItemBlocked);
  const spellGaps = gapsAfterFirst(activeSpell);
  const itemGaps = gapsAfterFirst(activeItem);

  const hpPctAt = (ts) => {
    if (!stH || lifeStart == null) return null;
    const sec = Math.floor(ts);
    if (sec < Math.floor(lifeStart) || sec > Math.floor(t)) return null;
    const k = sec - traceT0;
    if (k < 0 || k >= traceN || stH.alive?.[k] !== 1) return null;
    const hp = stH.hp?.[k];
    const maxHp = stH.max_hp?.[k];
    if (typeof hp !== 'number' || typeof maxHp !== 'number' || maxHp <= 0) return null;
    return Math.round((hp / maxHp) * 100);
  };

  const hp_pct_at_first_spell_block = activeSpell?.length ? hpPctAt(activeSpell[0].from) : null;
  const hp_pct_at_final_spell_block_start = activeSpell?.length && continuous_spell_block_to_death_seconds != null && continuous_spell_block_to_death_seconds > 0
    ? hpPctAt(activeSpell[activeSpell.length - 1].from)
    : null;

  const unblockedFrom = (merged, start) => {
    let blocked = 0;
    for (const iv of merged) {
      const ovFrom = Math.max(iv.from, start);
      const ovTo = Math.min(iv.to, t);
      if (ovTo > ovFrom) blocked += ovTo - ovFrom;
    }
    return round1(Math.max(0, (t - start) - blocked));
  };

  let unblocked_seconds_from_first_damage = null;
  let spell_blocked_at_first_damage = null;
  if (firstEnemyHero != null && lifeStart != null) {
    // Damage timestamps are floored to whole seconds (`Math.floor(e.t)`), so a hit logged at `firstEnemyHero`
    // could have landed anywhere in `[dmgBucketMin, dmgBucketMax]`. Preserve that uncertainty with exact
    // `[min, max]` bounds for unblocked time and `null` whenever spell-blocked status is ambiguous in the bucket.
    const dmgBucketMin = lifeStart > from ? Math.max(firstEnemyHero, lifeStart) : firstEnemyHero;
    const dmgBucketMax = Math.min(firstEnemyHero + 1, t);
    const winMinStart = Math.max(dmgBucketMin, from);
    const winMaxStart = Math.max(dmgBucketMax, winMinStart);
    if (winMinStart <= t) {
      unblocked_seconds_from_first_damage = {
        min: unblockedFrom(mergedBlocked, winMaxStart),
        max: unblockedFrom(mergedBlocked, winMinStart),
      };

      const rawMergedBlocked = mergeSpans(rawBlockedAll);
      // Account for both the 1 s damage bucket and 4 Hz (0.25 s) control sampling boundary:
      // - `true` only when one continuous spell-block span covers the whole bucket (plus end-sample tolerance if < t).
      // - `false` only when no spell-block span overlaps the bucket (plus start-sample tolerance).
      // - `null` otherwise (ambiguous whether the hit landed before or after the control transition).
      const checkEnd = Math.min(t, dmgBucketMax + CONTROL_SAMPLE_TOLERANCE);
      const checkStart = dmgBucketMin === t ? Math.max(from, t - CONTROL_SAMPLE_TOLERANCE) : dmgBucketMin;
      const alwaysBlocked = rawMergedBlocked.some(([a, b]) => a <= dmgBucketMin && b >= checkEnd);
      const anyOverlap = rawMergedBlocked.some(([a, b]) => (
        checkStart === checkEnd
          ? (a <= checkEnd && b >= checkStart)
          : (b > checkStart && a <= checkEnd)
      ));
      spell_blocked_at_first_damage = alwaysBlocked ? true : !anyOverlap ? false : null;
    }
  }

  let lethal_drop = null;
  const dropStart = activeSpell != null && activeItem != null
    ? lethalDropStartSec(stH, traceT0, traceN, from, t, lifeStart, lastDeadSec)
    : null;
  if (dropStart != null && lifeStart != null) {
    const winMinStart = Math.max(dropStart.sec, lifeStart);
    const winMaxStart = Math.min(Math.max(dropStart.sec + 1, winMinStart), t);
    if (winMinStart <= t) {
      lethal_drop = {
        from_dt: round1(winMinStart - t),
        hp_pct_at_start: dropStart.hpPct,
        unblocked_spell_seconds: {
          min: unblockedFrom(mergedBlocked, winMaxStart),
          max: unblockedFrom(mergedBlocked, winMinStart),
        },
        unblocked_item_seconds: {
          min: unblockedFrom(mergedItemBlocked, winMaxStart),
          max: unblockedFrom(mergedItemBlocked, winMinStart),
        },
      };
    }
  }

  return {
    control_intervals,
    spell_blocked_intervals,
    continuous_spell_block_to_death_seconds,
    unblocked_seconds_from_first_damage,
    spell_blocked_at_first_damage,
    first_spell_block_dt: spellGaps.firstDt,
    unblocked_gaps_after_first_spell_block: spellGaps.gaps,
    max_unblocked_gap_after_first_spell_block: spellGaps.maxGap,
    hp_pct_at_first_spell_block,
    hp_pct_at_final_spell_block_start,
    item_blocked_intervals,
    continuous_item_block_to_death_seconds,
    max_item_unblocked_gap_after_first_item_block: itemGaps.maxGap,
    lethal_drop,
  };
}

/**
 * Pure control-chain summary for one death `d` of hero `h` over `[t - window, t]`.
 * Shared between `death_context` and `ability_audit` so both report identical spell-block and
 * post-contact unblocked-window facts (always `null` when controls or state samples are missing).
 * @param {any} trace
 * @param {number} h
 * @param {number} npc
 * @param {any} d
 * @param {any[]} myRawDeaths
 * @param {number[] | null} [enemyDamageSecs]
 * @param {number} [window]
 */
export function deathControlSummary(trace, h, npc, d, myRawDeaths, enemyDamageSecs = null, window = 12) {
  const t = d[0];
  const from = t - window;
  const hasDamageLog = Array.isArray(trace.damage);
  const stH = trace.states?.[h];
  const heroControls = Array.isArray(trace.controls) && trace.controls[h] && typeof trace.controls[h] === 'object' && !Array.isArray(trace.controls[h])
    ? trace.controls[h]
    : null;
  let windowSampled = Boolean(heroControls && stH?.alive);
  let lastDeadSec = null;
  for (let sec = Math.floor(from); windowSampled && sec <= Math.floor(t); sec += 1) {
    const k = sec - trace.t0;
    if (k < 0 || k >= trace.n || stH.alive[k] == null || (stH.alive[k] === 1 && (stH.x?.[k] == null || stH.y?.[k] == null || stH.hp?.[k] == null))) {
      windowSampled = false;
    } else if (sec < Math.floor(t) && stH.alive[k] === 0) {
      lastDeadSec = sec;
    }
  }
  const unobservedControlEnd = Boolean(heroControls && hasUnobservedControlInWindow(trace, h, heroControls, from, t));
  const controlsComplete = windowSampled && !unobservedControlEnd;
  const disableSec = controlsComplete ? mergedDisableSeconds(heroControls, from, t) : null;
  const spellBlockedSec = controlsComplete ? mergedKindsSeconds(heroControls, SPELL_BLOCKING_CONTROLS, from, t) : null;
  const itemBlockedSec = controlsComplete ? mergedKindsSeconds(heroControls, ITEM_BLOCKING_CONTROLS, from, t) : null;
  const rootSec = controlsComplete ? mergedKindsSeconds(heroControls, ['rooted'], from, t) : null;
  let dmgSecs = enemyDamageSecs;
  if (dmgSecs == null) {
    dmgSecs = [];
    if (hasDamageLog && npc >= 0) {
      for (const [sec, a, target] of trace.damage) {
        if (target !== npc || sec < Math.floor(from) || sec > t) continue;
        const aOwn = ownerHeroOfName(trace, a);
        const ah = aOwn ? aOwn.hero : -1;
        if (ah >= 0 && trace.heroes[ah].team !== trace.heroes[h].team) dmgSecs.push(sec);
      }
    }
  }
  /** @type {number | null} */
  let lifeStart = from;
  /** @type {number | null} */
  let lastPriorDeathT = null;
  if (windowSampled) {
    if (lastDeadSec != null) lifeStart = Math.max(from, lastDeadSec + 1);
    for (const o of myRawDeaths ?? []) {
      if (o === d || o[0] >= t) continue;
      const rev = classifyDeath(trace, o).revived_at;
      if (rev != null && rev >= from && rev <= t) {
        if (lastPriorDeathT == null || o[0] > lastPriorDeathT) lastPriorDeathT = o[0];
        if (lifeStart != null && rev > lifeStart) lifeStart = rev;
      } else if (o[0] >= from) {
        if (lastPriorDeathT == null || o[0] > lastPriorDeathT) lastPriorDeathT = o[0];
        if (lastDeadSec == null || lastDeadSec < Math.floor(o[0])) lifeStart = null;
      }
    }
    if (lifeStart != null && lastPriorDeathT != null && lifeStart <= lastPriorDeathT) lifeStart = null;
  }
  const respawnDamageAmbiguous = windowSampled && hasDamageLog && dmgSecs.length > 0 && (
    lifeStart == null
    || (lastDeadSec != null && dmgSecs.some((sec) => sec === lastDeadSec || sec === lastDeadSec - 1))
  );
  let firstEnemyHero = null;
  if (hasDamageLog && lifeStart != null && !respawnDamageAmbiguous) {
    const minSec = Math.floor(lifeStart);
    for (const sec of dmgSecs) {
      if (sec >= minSec && (firstEnemyHero == null || sec < firstEnemyHero)) firstEnemyHero = sec;
    }
  }
  const controlChain = controlsComplete
    ? controlChainInWindow(heroControls, from, t, firstEnemyHero, lifeStart, lastPriorDeathT, lastDeadSec, stH, trace.t0, trace.n)
    : { ...EMPTY_CONTROL_CHAIN };
  return {
    windowSampled,
    unobservedControlEnd,
    disableSec,
    spellBlockedSec,
    itemBlockedSec,
    rootSec,
    controlChain,
    respawnDamageAmbiguous,
    lifeStart,
    lastDeadSec,
    lastPriorDeathT,
  };
}

function enemyCouldControlCreep(trace, myTeam, t) {
  if (!Array.isArray(trace.items)) return true;
  for (let eh = 0; eh < trace.heroes.length; eh += 1) {
    if (trace.heroes[eh].team === myTeam) continue;
    const key = trace.heroes[eh].key;
    if (CREEP_CONTROL_HEROES.has(key)) return true;
    const inv = trace.items[eh];
    if (!inv || typeof inv !== 'object') return true;
    // Lone Druid's Spirit Bear can carry Dominator; require purchases array to rule it out when enemy has Lone Druid.
    if (key === 'lone_druid' && !Array.isArray(trace.purchases)) return true;
    for (const itemKey of CREEP_CONTROL_ITEMS) {
      const entry = inv[itemKey];
      if (entry && ((Array.isArray(entry.held) && entry.held.some((span) => span[0] <= t)) || (typeof entry.first === 'number' && entry.first <= t))) return true;
    }
    const enpc = nameId(trace, trace.heroes[eh].npc);
    if (enpc >= 0 && Array.isArray(trace.purchases)) {
      for (const p of trace.purchases) {
        if (p[0] <= t && p[1] === enpc && CREEP_CONTROL_ITEMS.has(trace.names?.[p[2]])) return true;
      }
    }
  }
  return false;
}

function matchesAbilityModifier(mn, ability, slugPrefix, internalPrefix) {
  if (typeof mn !== 'string') return false;
  const shortAb = ability.startsWith(slugPrefix) ? ability.slice(slugPrefix.length) : ability.startsWith(internalPrefix) ? ability.slice(internalPrefix.length) : ability;
  if (mn.includes(ability) || (shortAb.length >= 5 && mn.includes(shortAb))) return true;
  const normMn = mn.replace(/_/g, '');
  const normAb = ability.replace(/_/g, '');
  const normShort = shortAb.replace(/_/g, '');
  if (normMn.includes(normAb) || (normShort.length >= 5 && normMn.includes(normShort))) return true;
  const aliases = ULT_MODIFIER_ALIASES[ability];
  return Array.isArray(aliases) && aliases.some((a) => mn.includes(a));
}

function enemyUltimatesAbsorbed(trace, h, npc, from, t, ultimatesOf, ultimateOf) {
  const listFor = typeof ultimatesOf === 'function'
    ? (k) => { const res = ultimatesOf(k); return Array.isArray(res) ? res.filter(Boolean) : res ? [res] : []; }
    : typeof ultimateOf === 'function'
      ? (k) => { const res = ultimateOf(k); return Array.isArray(res) ? res.filter(Boolean) : res ? [res] : []; }
      : null;
  if (!listFor || !Array.isArray(trace.casts) || !Array.isArray(trace.damage) || !Array.isArray(trace.modifiers)) return null;
  const myTeam = trace.heroes[h].team;
  const debuffsOnMe = trace.modifiers.filter((m) => m[1] === npc && m[4] === 1 && (m[6] === 't' || m[6] === 'r' || m[6] === 's') && m[0] >= from && m[0] <= t + 0.05);
  const out = [];
  let unknown = false;
  const accountedMods = new Set();
  const enemyInfos = [];
  const allMatchUlts = new Map();
  for (const hr of trace.heroes) {
    const k = hr.key;
    for (const u of listFor(k)) {
      if (!allMatchUlts.has(u)) {
        allMatchUlts.set(u, { slugPrefix: `${k}_`, internalPrefix: `${heroByKey(k)?.internalSlug ?? k}_` });
      }
    }
  }
  for (let eh = 0; eh < trace.heroes.length; eh += 1) {
    if (trace.heroes[eh].team === myTeam) continue;
    const key = trace.heroes[eh].key;
    const baseUlts = listFor(key);
    const enpc = nameId(trace, trace.heroes[eh].npc);
    const abMap = trace.abilities?.[eh];
    const extraUlts = [];
    if (key === 'rubick' || key === 'morphling') {
      for (const cand of allMatchUlts.keys()) {
        if (baseUlts.includes(cand)) continue;
        const cid = nameId(trace, cand);
        const inMap = Boolean(abMap?.[cand]);
        const castByEnemy = cid >= 0 && trace.casts.some((c) => c[1] === enpc && c[2] === cid);
        if (inMap || castByEnemy) extraUlts.push(cand);
      }
    }
    const ults = [...baseUlts, ...extraUlts];
    if (!ults.length) continue;
    const slugPrefix = `${key}_`;
    const internalPrefix = `${heroByKey(key)?.internalSlug ?? key}_`;
    const matchedUlts = new Set();
    let anyUnmatchedUltActive = false;
    const abilityStateMissing = !abMap || Object.keys(abMap).length === 0;
    for (const ult of ults) {
      const prefixes = allMatchUlts.get(ult) ?? { slugPrefix, internalPrefix };
      const ultId = nameId(trace, ult);
      const hitByCast = ultId >= 0 && trace.casts.some((c) => c[1] === enpc && c[2] === ultId && c[3] === npc && c[0] >= from && c[0] <= t + 0.05);
      const hitByDmg = !hitByCast && ultId >= 0 && trace.damage.some((r) => r[1] === enpc && r[2] === npc && r[3] === ultId && r[0] >= Math.floor(from) && r[0] <= t);
      const matchingMods = debuffsOnMe.filter((m) => {
        const casterHero = heroOfName(trace, m[3]);
        if (casterHero >= 0 && m[3] !== enpc) return false;
        return matchesAbilityModifier(trace.names?.[m[2]], ult, prefixes.slugPrefix, prefixes.internalPrefix);
      });
      for (const m of matchingMods) accountedMods.add(m);
      if (hitByCast || hitByDmg || matchingMods.length > 0) {
        out.push({ hero: key, ability: ult });
        matchedUlts.add(ult);
      } else {
        const castRecently = ultId >= 0 && trace.casts.some((c) => c[1] === enpc && c[2] === ultId && c[0] >= from - 15 && c[0] <= t + 0.05);
        const cdRecently = Boolean(abMap?.[ult]?.cd?.some(([a]) => a >= from - 15 && a <= t + 0.05));
        if (castRecently || cdRecently || abilityStateMissing) anyUnmatchedUltActive = true;
      }
    }
    const nonUlts = new Set(Object.keys(abMap ?? {}).filter((a) => !ults.includes(a)));
    for (const c of trace.casts) {
      if (c[1] === enpc) {
        const cn = trace.names?.[c[2]];
        if (typeof cn === 'string' && !ults.includes(cn)) nonUlts.add(cn);
      }
    }
    enemyInfos.push({ eh, key, enpc, ults, matchedUlts, anyUnmatchedUltActive, nonUlts: [...nonUlts], slugPrefix, internalPrefix });
  }
  // Preserve uncertainty when an enemy's unmatched ultimate was cast/went on cooldown (or ability state is absent)
  // and a debuff modifier on the player cannot be exhaustively classified as a non-ultimate or item (Codex P1 on #464).
  for (const info of enemyInfos) {
    if (!info.anyUnmatchedUltActive) continue;
    for (const m of debuffsOnMe) {
      if (accountedMods.has(m) || m[3] !== info.enpc) continue;
      const mn = trace.names?.[m[2]];
      if (typeof mn !== 'string') { unknown = true; continue; }
      if (KNOWN_ITEM_MODIFIER.test(mn)) continue;
      if (info.nonUlts.some((ab) => matchesAbilityModifier(mn, ab, info.slugPrefix, info.internalPrefix))) continue;
      unknown = true;
    }
  }
  // Also preserve uncertainty if an enemy cast/triggered an unmatched ultimate and an unclassified non-hero/unknown-caster debuff landed.
  if (!unknown && enemyInfos.some((info) => info.anyUnmatchedUltActive)) {
    for (const m of debuffsOnMe) {
      if (accountedMods.has(m) || heroOfName(trace, m[3]) >= 0) continue;
      const casterName = trace.names?.[m[3]];
      if (typeof casterName === 'string' && /^npc_dota_neutral_/.test(casterName)) continue;
      const mn = trace.names?.[m[2]];
      if (typeof mn === 'string' && KNOWN_ITEM_MODIFIER.test(mn)) continue;
      const knownNonUlt = typeof mn === 'string' && enemyInfos.some((info) => info.nonUlts.some((ab) => matchesAbilityModifier(mn, ab, info.slugPrefix, info.internalPrefix)));
      if (!knownNonUlt) { unknown = true; break; }
    }
  }
  return unknown ? null : out;
}

function nearbyFightFor(trace, h, d, t, atPos, fightInfos, inAFight, traceEnd) {
  const myTeam = trace.heroes[h].team;
  const format = (fi, relation, distance) => {
    let myLost = 0; let enemyLost = 0;
    for (const fd of fi.f.deaths) {
      const v = heroOfName(trace, fd[1]);
      if (v >= 0) { if (trace.heroes[v].team === myTeam) myLost += 1; else enemyLost += 1; }
    }
    return {
      ref: fi.ref,
      clock: `${clock(fi.f.from)}–${clock(fi.f.to)}`,
      engaged_at: clock(fi.part.engaged_at),
      relation,
      seconds_to_engaged: Math.round((fi.part.engaged_at - t) * 10) / 10,
      distance,
      my_team_deaths: myLost,
      enemy_deaths: enemyLost,
    };
  };
  // Measure proximity against actual death positions of a fight (never its averaged centroid, which can land in
  // empty map center when two distant skirmishes happen in the same 15 s window; Codex P1 on #464).
  const closestDeathDist = (fi, exclude) => {
    const spots = fi.f.deaths.filter((o) => o !== exclude).map((o) => {
      const v = heroOfName(trace, o[1]);
      return v >= 0 ? stateAt(trace, v, o[0] - 1) : null;
    });
    const known = spots.filter(Boolean);
    return {
      min: known.length ? Math.min(...known.map((p) => dist(atPos, p))) : null,
      anyMissing: spots.some((p) => !p),
    };
  };
  const own = fightInfos.find((fi) => fi.f.deaths.includes(d));
  if (own) {
    if (!atPos) return null;
    const { min, anyMissing } = closestDeathDist(own, d);
    if (min != null && min <= 3000) {
      return format(own, inAFight === true ? 'in_fight' : 'during_fight', min);
    }
    if (anyMissing) return null;
    // Far (>3000) from every other death in this temporal group: not near this fight.
  }
  const candidates = fightInfos.filter((fi) => fi !== own && t >= fi.part.engaged_at - 30 && t <= fi.f.to + 15);
  if (!candidates.length) return traceEnd == null || t + 30 > traceEnd ? null : false;
  if (!atPos) return null;
  let anyMissing = false;
  const near = [];
  for (const fi of candidates) {
    const { min, anyMissing: miss } = closestDeathDist(fi, null);
    if (min != null && min <= 3000) near.push({ fi, min });
    else if (miss) anyMissing = true;
  }
  near.sort((a, b) => Math.abs(a.fi.part.engaged_at - t) - Math.abs(b.fi.part.engaged_at - t));
  if (near.length) {
    const { fi: best, min } = near[0];
    const rel = t < best.part.engaged_at ? 'before_fight' : t <= best.f.to ? 'during_fight' : 'after_fight';
    return format(best, rel, min);
  }
  if (anyMissing || traceEnd == null || t + 30 > traceEnd) return null;
  return false;
}

function nearbyObjectiveFor(trace, h, t, atPos, allSieges, traceEnd) {
  let unknown = false;
  const myTeam = trace.heroes[h].team;
  // Roshan activity within [-10, +20] s and 2500 units. Older traces without Roshan logs cannot rule out Roshan
  // (Codex P1 on #464): mark unknown so absence of a building match returns null rather than false.
  const hasRoshanKills = Array.isArray(trace.roshan_kills);
  const hasRoshanDamage = Array.isArray(trace.roshan_damage);
  if (!hasRoshanKills && !hasRoshanDamage) unknown = true;
  const roshKills = hasRoshanKills ? trace.roshan_kills.filter((r) => r[0] >= t - 10 && r[0] <= t + 20) : [];
  const roshDmg = hasRoshanDamage ? trace.roshan_damage.filter((r) => r[0] >= Math.floor(t - 10) && r[0] <= Math.ceil(t + 20)) : [];
  if (roshKills.length || roshDmg.length) {
    if (!atPos) unknown = true;
    else {
      const hitNear = roshDmg.find((r) => {
        const ah = heroOfName(trace, r[1]);
        const pos = ah >= 0 ? stateAt(trace, ah, r[0]) : null;
        if (ah >= 0 && !pos) unknown = true;
        return pos && dist(atPos, pos) <= 2500;
      });
      const killNear = roshKills.find((r) => {
        const ah = heroOfName(trace, r[1]);
        const pos = ah >= 0 ? stateAt(trace, ah, r[0]) : null;
        if (ah >= 0 && !pos) unknown = true;
        return pos && dist(atPos, pos) <= 2500;
      });
      if (killNear || hitNear) {
        const refT = killNear ? killNear[0] : hitNear[0];
        return { kind: 'roshan', ...(killNear ? { killed_at: clock(killNear[0]) } : {}), dt: Math.round((refT - t) * 10) / 10 };
      }
    }
  }
  // Objective building activity (sieges or building damage) within [-10, +20] s and 2500 units.
  if (!Array.isArray(trace.damage)) return null;
  const candSieges = allSieges.filter((s) => s.from <= t + 20 && (s.fell_at ?? s.to) >= t - 10);
  for (const s of candSieges) {
    if (!atPos || !s.spot) { unknown = true; continue; }
    if (dist(atPos, s.spot) <= 2500) {
      return {
        kind: 'building',
        building: unit(s.name),
        side: s.owner === myTeam ? 'my_team' : 'enemy',
        ...(s.fell_at != null ? { fell_at: clock(s.fell_at), dt: Math.round((s.fell_at - t) * 10) / 10 } : { dt: Math.round((s.from - t) * 10) / 10 }),
      };
    }
  }
  // Single/few hero hits on an objective building in [-10, +20] s (not big enough for a siege).
  for (const [sec, a, target] of trace.damage) {
    if (sec < Math.floor(t - 10) || sec > Math.ceil(t + 20)) continue;
    const bName = trace.names?.[target];
    if (!bName || !OBJECTIVE.test(bName)) continue;
    const owner = buildingTeam(bName);
    const ah = heroOfName(trace, a);
    if (!owner || ah < 0 || trace.heroes[ah].team === owner) continue;
    if (!atPos) { unknown = true; continue; }
    const hPos = stateAt(trace, ah, sec);
    if (!hPos) { unknown = true; continue; }
    if (dist(atPos, hPos) <= 2500) {
      const fell = (trace.buildings ?? []).find((b) => b[1] === target && b[0] >= t - 10 && b[0] <= t + 20);
      return {
        kind: 'building',
        building: unit(bName),
        side: owner === myTeam ? 'my_team' : 'enemy',
        ...(fell ? { fell_at: clock(fell[0]), dt: Math.round((fell[0] - t) * 10) / 10 } : { dt: Math.round((sec - t) * 10) / 10 }),
      };
    }
  }
  // If fewer than 20 s of trace remain after the death, absence of an observed objective cannot establish false (Codex P1 on #464).
  return unknown || traceEnd == null || t + 20 > traceEnd ? null : false;
}

/**
 * Status of enemy heroes alive within 2200 at the start of a death window (`from`):
 * their HP%, mana, level, ready / no-mana / on-cooldown castable hero abilities, and held key combat items.
 * Returns null when the player's own position is unknown at `from` or any enemy hero's position is unknown at `from`.
 */
function enemyContextAtWindowStart(trace, h, from, snap0) {
  if (snap0?.me == null || !heroNearKnown(trace, h, from)) return null;
  const myTeam = trace.heroes[h].team;
  const allEnemiesKnown = trace.heroes.every((o, j) => o.team === myTeam || heroNearKnown(trace, j, from));
  if (!allEnemiesKnown) return null;
  return (snap0.enemies ?? []).map((en) => {
    const ei = heroIndex(trace, en.hero);
    const enpc = ei >= 0 ? nameId(trace, trace.heroes[ei].npc) : -1;
    const abMap = ei >= 0 ? trace.abilities?.[ei] : null;
    let readyAbilities = null;
    let noManaAbilities = null;
    let onCooldownAbilities = null;
    const unknownManaAbilities = [];
    if (abMap && typeof abMap === 'object' && Object.keys(abMap).length > 0) {
      const canEnemy = castable(trace, ei, enpc);
      readyAbilities = [];
      noManaAbilities = [];
      onCooldownAbilities = [];
      let abilityDataIncomplete = false;
      for (const [k, e] of Object.entries(abMap)) {
        if (!canEnemy.has(k) || GENERIC_MAP_ABILITIES.has(k) || k.startsWith('plus_') || k.startsWith('seasonal_')) continue;
        // Missing level or cooldown arrays leave readiness unknown — never treat missing cd as 0 (ready).
        if (!Array.isArray(e?.levels)) { abilityDataIncomplete = true; break; }
        if (abilityLevel(e, from) <= 0) continue;
        if (!Array.isArray(e?.cd)) { abilityDataIncomplete = true; break; }
        const cdLeft = cooldownLeft(e, from);
        if (cdLeft > 0) {
          onCooldownAbilities.push({ ability: k, cooldown_left: cdLeft });
        } else {
          const rawCost = manaCost(e, from);
          const cost = rawCost ?? (en.mana != null && typeof e.mana === 'number' && en.mana >= e.mana ? e.mana : null);
          if (cost === 0) {
            readyAbilities.push(k);
          } else if (cost != null && en.mana != null) {
            if (en.mana >= cost) readyAbilities.push(k);
            else noManaAbilities.push(k);
          } else {
            unknownManaAbilities.push(k);
          }
        }
      }
      if (abilityDataIncomplete) {
        readyAbilities = null;
        noManaAbilities = null;
        onCooldownAbilities = null;
        unknownManaAbilities.length = 0;
      }
    }
    const inv = ei >= 0 ? trace.items?.[ei] : null;
    let keyItems = null;
    if (inv && typeof inv === 'object') {
      keyItems = [];
      let itemHeldIncomplete = false;
      for (const [k, e] of Object.entries(inv)) {
        const short = k.replace(/^item_/, '');
        if (!KEY_COMBAT_ITEMS.has(short)) continue;
        if (!Array.isArray(e?.held)) { itemHeldIncomplete = true; break; }
        if (!heldAt(e, from)) continue;
        if (!Array.isArray(e?.cd)) {
          keyItems.push({ item: short, ready: null });
          continue;
        }
        const cdLeft = cooldownLeft(e, from);
        keyItems.push({ item: short, ready: cdLeft === 0, ...(cdLeft > 0 ? { cooldown_left: cdLeft } : {}) });
      }
      if (itemHeldIncomplete) keyItems = null;
    }
    return {
      hero: en.hero,
      dist: en.dist,
      hp_pct: en.hp_pct,
      mana: en.mana,
      level: en.level,
      ready_abilities: readyAbilities,
      no_mana_abilities: noManaAbilities,
      on_cooldown_abilities: onCooldownAbilities,
      ...(unknownManaAbilities.length ? { unknown_mana_abilities: unknownManaAbilities } : {}),
      key_items: keyItems,
    };
  });
}

/**
 * Whether enemy attacker `ai` (absent or dead at `from`) has an observed living arrival within 2200 of `me`
 * during `(from, t]`. Returns `'arrived'`, `'never_arrived'` (e.g. lingering DoT while dead, or remote global
 * spell without approaching), or `null` when missing samples prevent ruling out arrival.
 */
function attackerArrivedInWindow(trace, h, ai, from, t) {
  const startSec = Math.floor(from) + 1;
  const endSec = Math.floor(t);
  let sawUnknown = false;
  for (let sec = startSec; sec <= endSec; sec += 1) {
    const k = sec - trace.t0;
    if (k < 0 || k >= trace.n) { sawUnknown = true; continue; }
    const myAlive = trace.states?.[h]?.alive?.[k];
    const attAlive = trace.states?.[ai]?.alive?.[k];
    if (myAlive == null || attAlive == null) { sawUnknown = true; continue; }
    if (myAlive === 0 || attAlive === 0) continue;
    const mx = trace.states[h].x?.[k]; const my = trace.states[h].y?.[k];
    const ax = trace.states[ai].x?.[k]; const ay = trace.states[ai].y?.[k];
    if (mx == null || my == null || ax == null || ay == null) { sawUnknown = true; continue; }
    if (dist({ x: mx, y: my }, { x: ax, y: ay }) <= 2200) return 'arrived';
  }
  return sawUnknown ? null : 'never_arrived';
}

/**
 * Enemy attackers who dealt hero damage during `[from, t]`, were NOT alive within 2200 of `me` at `from`,
 * and actually arrived within 2200 of `me` while alive during `(from, t]`.
 * Excludes dead lingering-DoT sources and remote global spells that never approached.
 * Returns null if damage log is missing, `me`'s position at `from` is unknown, any attacker's state at `from`
 * is unknown, or missing mid-window samples prevent ruling out arrival.
 */
function attackersArrivedAfterWindowStart(trace, h, from, t, snap0, attackers, hasDamageLog) {
  if (!hasDamageLog || snap0?.me == null || !heroNearKnown(trace, h, from)) return null;
  const meStart = stateAt(trace, h, from);
  if (!meStart) return null;
  const nearKeys = new Set((snap0.enemies ?? []).map((e) => e.hero));
  const arrived = [];
  for (const ai of [...attackers].sort((a, b) => a - b)) {
    // Check raw alive/position validity via heroNearKnown: stateAt maps null alive to false,
    // which must stay unknown (null) rather than being reported as dead at window start.
    if (!heroNearKnown(trace, ai, from)) return null;
    const heroKey = trace.heroes[ai].key;
    if (nearKeys.has(heroKey)) continue;
    const st = stateAt(trace, ai, from);
    const rawAlive = st
      ? trace.states?.[ai]?.alive?.[st.t - trace.t0]
      : trace.states?.[ai]?.alive?.[Math.round(from) - trace.t0];
    let entry = null;
    if (rawAlive === 0) {
      entry = { hero: heroKey, alive_at_window_start: false };
    } else if (rawAlive === 1 && st && st.x != null && st.y != null) {
      const d = dist(meStart, st);
      if (d > 2200) entry = { hero: heroKey, dist_at_window_start: d, place_at_window_start: region(st.x, st.y) };
    } else {
      return null;
    }
    if (!entry) continue;
    const status = attackerArrivedInWindow(trace, h, ai, from, t);
    if (status === null) return null;
    if (status === 'arrived') arrived.push(entry);
  }
  return arrived;
}

/**
 * Smokes of Deceit and power runes active on enemy attackers overlapping `[from, t]`.
 * Returns null if damage log is missing or neither `trace.smokes` nor `trace.runes` is in the trace.
 */
function enemyActiveBuffsInWindow(trace, from, t, attackers, hasDamageLog) {
  if (!hasDamageLog) return null;
  const hasSmokes = Array.isArray(trace.smokes);
  const hasRunes = Array.isArray(trace.runes);
  if (!hasSmokes && !hasRunes) return null;
  const smokes = hasSmokes
    ? trace.smokes
      .filter((s) => attackers.has(heroOfName(trace, s[1])) && s[0] <= t && (s[3] == null || s[3] >= from))
      .map((s) => ({ hero: nameOf(trace, s[1]), by: nameOf(trace, s[2]), from: clock(s[0]), until: s[3] == null ? null : clock(s[3]) }))
    : null;
  const runes = hasRunes
    ? trace.runes
      .filter((r) => attackers.has(heroOfName(trace, r[1])) && r[0] <= t && (r[3] == null || r[3] >= from))
      .map((r) => ({ hero: nameOf(trace, r[1]), rune: r[2], from: clock(r[0]), until: r[3] == null ? null : clock(r[3]) }))
    : null;
  return { smokes, runes };
}

/**
 * Sample hero `hi`'s 1 Hz alive/position state at exact second `sec`.
 * Returns `{ state: 'unknown' }` whenever out of bounds, unsampled, or alive without coordinates.
 */
function heroAlivePosAt(trace, hi, sec) {
  const st = trace.states?.[hi];
  const k = sec - trace.t0;
  if (!st || k < 0 || k >= trace.n) return { state: 'unknown' };
  const alive = st.alive?.[k];
  if (alive == null) return { state: 'unknown' };
  if (alive === 0) return { state: 'dead' };
  const x = st.x?.[k];
  const y = st.y?.[k];
  if (x == null || y == null) return { state: 'unknown' };
  return { state: 'alive', x, y };
}

/**
 * Manually activatable defensive / save / mobility items held by hero `h` at `from` with
 * `cooldown_left === 0` and not used in `[from, t]`. Returns `null` when inventory or `item_uses`
 * is missing or any tracked item lacks `held`/`cd` arrays (`unknown is not false`).
 * Blink variants include `damage_disabled_possible: true` whenever enemy hero damage occurred (or is unknown).
 */
function readyDefensiveItemsNotUsed(trace, h, from, hasItems, myItemUses, hasDamageLog, enemyDamageSecs) {
  if (!hasItems || !Array.isArray(trace.item_uses) || !Array.isArray(myItemUses)) return null;
  const used = new Set(myItemUses.map((u) => u.item));
  const tookEnemyDamage = !hasDamageLog || enemyDamageSecs.length > 0;
  const out = [];
  for (const [k, e] of Object.entries(trace.items[h])) {
    const short = k.replace(/^item_/, '');
    if (!DEFENSIVE_OR_MOBILITY_ITEMS.has(short)) continue;
    if (!Array.isArray(e?.held) || !Array.isArray(e?.cd)) return null;
    if (!heldAt(e, from)) continue;
    if (cooldownLeft(e, from) > 0) continue;
    if (used.has(short)) continue;
    out.push({
      item: short,
      ...(BLINK_ITEMS.has(short) && tookEnemyDamage ? { damage_disabled_possible: true } : {}),
    });
  }
  out.sort((a, b) => a.item.localeCompare(b.item));
  return out;
}

/**
 * Non-noise items used by involved enemy heroes during `[from, t]` from `trace.item_uses`.
 * Returns `null` when damage log or `trace.item_uses` is missing.
 */
function attackersItemUsesInWindow(trace, from, t, involvedEnemies, hasDamageLog) {
  if (!hasDamageLog || !Array.isArray(trace.item_uses)) return null;
  const rows = [];
  for (const u of trace.item_uses) {
    if (u[0] < from || u[0] > t + 0.05) continue;
    const hi = heroOfName(trace, u[1]);
    if (hi < 0 || !involvedEnemies.has(hi)) continue;
    const raw = trace.names?.[u[2]];
    if (typeof raw !== 'string' || !raw || NOISE_ITEMS.test(raw)) continue;
    const hasTargetCol = u.length >= 5;
    const targetId = hasTargetCol && u[4] != null && u[4] >= 0 ? u[4] : null;
    const targetHi = targetId != null ? heroOfName(trace, targetId) : -1;
    rows.push({
      dt: round1(u[0] - t),
      by: nameOf(trace, u[1]),
      item: raw.replace(/^item_/, ''),
      ...(targetId != null ? { to_hero: nameOf(trace, targetId) } : {}),
      row: u[3],
      _t: u[0],
      _hi: hi,
      _hasTargetCol: hasTargetCol,
      _targetHi: targetHi >= 0 ? targetHi : null,
    });
  }
  rows.sort((a, b) => a._t - b._t || a.row - b.row);
  return rows;
}

/**
 * Verified enemy initiation gap-closers in `[from, t]` combining:
 * 1. Mobility/initiation item uses by involved enemies (`blink`, `*_blink`, `harpoon`, `force_staff`, `hurricane_pike`, `silver_edge`, `invis_sword`),
 * 2. Geometric 1-second closing jumps (`>= 700` units closing + `>= 700` attacker displacement + `>= 500` pure attacker closing onto `me`, annotated with matching ability cast / TP item when logged),
 * 3. Enemy Smoke of Deceit overlapping the window (when `trace.smokes` is present).
 * Returns `null` when damage log, `item_uses`, or 1 Hz samples of `me` / involved enemies are missing (`unknown is not false`).
 */
function initiationGapClosers(trace, h, npc, from, t, involvedEnemies, hasDamageLog, attackerItemRows, lastDeadSec, lastPriorDeathT) {
  if (!hasDamageLog || !Array.isArray(trace.item_uses) || !Array.isArray(attackerItemRows)) return null;
  if (lastPriorDeathT != null && lastDeadSec == null) return null;
  const scanStart = lastDeadSec != null ? Math.max(Math.floor(from), lastDeadSec + 1) : Math.floor(from);
  const endSec = Math.floor(t);
  if (scanStart > endSec) return null;
  for (let sec = scanStart; sec <= endSec; sec += 1) {
    if (heroAlivePosAt(trace, h, sec).state === 'unknown') return null;
    for (const ai of involvedEnemies) {
      if (heroAlivePosAt(trace, ai, sec).state === 'unknown') return null;
    }
  }

  const events = [];
  // 1. Initiation / mobility items used by involved enemies — verify both the displaced target and
  //    target-appropriate closing displacement onto `me` so retreating blinks, Force Staffs on allies,
  //    or unrelated walking stay in `attackers_item_uses` only.
  for (const u of attackerItemRows) {
    if (!INITIATION_ITEMS.has(u.item)) continue;
    if (STEALTH_INITIATION_ITEMS.has(u.item)) {
      const s0 = Math.max(scanStart, Math.floor(u._t));
      const m0 = heroAlivePosAt(trace, h, s0);
      const a0 = heroAlivePosAt(trace, u._hi, s0);
      if (m0.state !== 'alive' || a0.state !== 'alive') continue;
      const dAtUse = dist(m0, a0);
      let minAfter = Infinity;
      let attackerApproached = false;
      for (let s = s0 + 1; s <= endSec; s += 1) {
        const ms = heroAlivePosAt(trace, h, s);
        const as = heroAlivePosAt(trace, u._hi, s);
        if (ms.state !== 'alive' || as.state !== 'alive') continue;
        const ds = dist(ms, as);
        if (ds < minAfter) minAfter = ds;
        if (ds <= dAtUse - 100 && dAtUse - dist(m0, as) >= 100) attackerApproached = true;
      }
      if (!attackerApproached || !Number.isFinite(minAfter)) continue;
      events.push({
        by: u.by,
        dt: u.dt,
        via: u.item,
        kind: 'item',
        from_dist: dAtUse,
        to_dist: minAfter,
        _t: u._t,
        _hi: u._hi,
      });
      continue;
    }
    if (FORCE_DISPLACEMENT_ITEMS.has(u.item)) {
      // Force Staff / Hurricane Pike can target self, teammates, or enemies: without the recorded 5th-column target,
      // who was pushed is unknown (never attribute caster walking to an unverified target).
      if (!u._hasTargetCol || u._targetHi == null) continue;
      const sStart = Math.max(scanStart, Math.floor(u._t));
      const sEnd = Math.min(endSec, Math.ceil(u._t + 0.45));
      if (sEnd <= sStart) continue;
      const m0 = heroAlivePosAt(trace, h, sStart);
      const m1 = heroAlivePosAt(trace, h, sEnd);
      if (m0.state !== 'alive' || m1.state !== 'alive') continue;
      const minForceStep = (sEnd - sStart) > 1 ? 550 : 450;
      const casterTeam = trace.heroes[u._hi].team;
      if (u._targetHi === u._hi) {
        // Self-cast Force Staff / Hurricane Pike pushing the caster onto `me` (600-unit push over 0.4 s).
        const a0 = heroAlivePosAt(trace, u._hi, sStart);
        const a1 = heroAlivePosAt(trace, u._hi, sEnd);
        if (a0.state !== 'alive' || a1.state !== 'alive') continue;
        const d0 = dist(m0, a0);
        const d1 = dist(m1, a1);
        const casterStep = dist(a0, a1);
        const casterClosed = d0 - dist(m0, a1);
        if (casterStep < minForceStep || d0 - d1 < 300 || casterClosed < 300) continue;
        events.push({
          by: u.by,
          dt: u.dt,
          via: u.item,
          kind: 'item',
          from_dist: d0,
          to_dist: d1,
          _t: u._t,
          _hi: u._hi,
        });
      } else if (u._targetHi === h) {
        // Enemy Force Staff pushing `me` toward the caster (Hurricane Pike on an enemy pushes apart — never a gap-closer).
        if (u.item !== 'force_staff') continue;
        const a0 = heroAlivePosAt(trace, u._hi, sStart);
        const a1 = heroAlivePosAt(trace, u._hi, sEnd);
        if (a0.state !== 'alive' || a1.state !== 'alive') continue;
        const d0 = dist(m0, a0);
        const d1 = dist(m1, a1);
        const meStep = dist(m0, m1);
        const meClosedTowardCaster = d0 - dist(m1, a0);
        if (meStep < minForceStep || d0 - d1 < 300 || meClosedTowardCaster < 300) continue;
        events.push({
          by: u.by,
          target: u.to_hero ?? trace.heroes[h].key,
          dt: u.dt,
          via: u.item,
          kind: 'item',
          from_dist: d0,
          to_dist: d1,
          _t: u._t,
          _hi: u._hi,
        });
      } else if (trace.heroes[u._targetHi]?.team === casterTeam) {
        // Enemy caster Force Staff / Hurricane Pike on an enemy teammate: verify THAT teammate was pushed onto `me`.
        const t0 = heroAlivePosAt(trace, u._targetHi, sStart);
        const t1 = heroAlivePosAt(trace, u._targetHi, sEnd);
        if (t0.state !== 'alive' || t1.state !== 'alive') continue;
        const d0 = dist(m0, t0);
        const d1 = dist(m1, t1);
        const targetStep = dist(t0, t1);
        const targetClosed = d0 - dist(m0, t1);
        if (targetStep < minForceStep || d0 - d1 < 300 || targetClosed < 300) continue;
        events.push({
          by: u.by,
          target: u.to_hero ?? trace.heroes[u._targetHi].key,
          dt: u.dt,
          via: u.item,
          kind: 'item',
          from_dist: d0,
          to_dist: d1,
          _t: u._t,
          _hi: u._targetHi,
        });
      }
      continue;
    }
    if (u.item === 'harpoon') {
      // Harpoon is unit-targeted onto an enemy hero and pulls both caster and target together.
      if (!u._hasTargetCol || u._targetHi !== h) continue;
      const sStart = Math.max(scanStart, Math.floor(u._t));
      const sEnd = Math.min(endSec, Math.ceil(u._t + 0.55));
      if (sEnd <= sStart) continue;
      const m0 = heroAlivePosAt(trace, h, sStart);
      const m1 = heroAlivePosAt(trace, h, sEnd);
      const a0 = heroAlivePosAt(trace, u._hi, sStart);
      const a1 = heroAlivePosAt(trace, u._hi, sEnd);
      if (m0.state !== 'alive' || m1.state !== 'alive' || a0.state !== 'alive' || a1.state !== 'alive') continue;
      const d0 = dist(m0, a0);
      const d1 = dist(m1, a1);
      const combinedStep = dist(a0, a1) + dist(m0, m1);
      const eitherClosed = (d0 - dist(m0, a1)) >= 100 || (d0 - dist(m1, a0)) >= 100;
      if (d0 - d1 < 150 || combinedStep < 250 || !eitherClosed) continue;
      events.push({
        by: u.by,
        target: u.to_hero ?? trace.heroes[h].key,
        dt: u.dt,
        via: u.item,
        kind: 'item',
        from_dist: d0,
        to_dist: d1,
        _t: u._t,
        _hi: u._hi,
      });
      continue;
    }
    // Self-only Blink items (`blink`, `*_blink`): inspect only the 1 s step(s) containing `u._t` (±0.15 s rounding tolerance).
    if (!BLINK_ITEMS.has(u.item)) continue;
    let bestClosing = null;
    let bestDrop = -Infinity;
    const sLo = Math.max(scanStart + 1, Math.floor(u._t - 0.15) + 1);
    const sHi = Math.min(endSec, Math.ceil(u._t + 0.15));
    for (let s = sLo; s <= sHi; s += 1) {
      const m0 = heroAlivePosAt(trace, h, s - 1);
      const m1 = heroAlivePosAt(trace, h, s);
      const a0 = heroAlivePosAt(trace, u._hi, s - 1);
      const a1 = heroAlivePosAt(trace, u._hi, s);
      if (m0.state !== 'alive' || m1.state !== 'alive' || a0.state !== 'alive' || a1.state !== 'alive') continue;
      const d0 = dist(m0, a0);
      const d1 = dist(m1, a1);
      const drop = d0 - d1;
      const aiStep = dist(a0, a1);
      const aiClosed = d0 - dist(m0, a1);
      // Require clear closing blink displacement onto `me` (excludes retreating/sideways Blinks and player-driven closing).
      if (aiStep < 250 || drop < 200 || aiClosed < 200) continue;
      if (drop > bestDrop) {
        bestDrop = drop;
        bestClosing = { fromDist: d0, toDist: d1 };
      }
    }
    if (!bestClosing) continue;
    events.push({
      by: u.by,
      dt: u.dt,
      via: u.item,
      kind: 'item',
      from_dist: bestClosing.fromDist,
      to_dist: bestClosing.toDist,
      _t: u._t,
      _hi: u._hi,
    });
  }

  // 2. Geometric 1-second closing jumps by involved enemies (excluding enemy death/respawn ticks).
  const enemyDeaths = new Map();
  for (const rawD of trace.deaths ?? []) {
    const vh = heroOfName(trace, rawD[1]);
    if (vh >= 0 && involvedEnemies.has(vh) && rawD[0] >= from - 1 && rawD[0] <= t + 1) {
      if (!enemyDeaths.has(vh)) enemyDeaths.set(vh, []);
      enemyDeaths.get(vh).push(rawD[0]);
    }
  }
  const hasCasts = Array.isArray(trace.casts);
  for (const ai of [...involvedEnemies].sort((a, b) => a - b)) {
    const deathsAi = enemyDeaths.get(ai) ?? [];
    for (let sec = scanStart + 1; sec <= endSec; sec += 1) {
      if (deathsAi.some((dt0) => dt0 >= sec - 1 && dt0 <= sec)) continue;
      const m0 = heroAlivePosAt(trace, h, sec - 1);
      const m1 = heroAlivePosAt(trace, h, sec);
      const a0 = heroAlivePosAt(trace, ai, sec - 1);
      const a1 = heroAlivePosAt(trace, ai, sec);
      if (m0.state !== 'alive' || m1.state !== 'alive' || a0.state !== 'alive' || a1.state !== 'alive') continue;
      const d0 = dist(m0, a0);
      const d1 = dist(m1, a1);
      const aiStep = dist(a0, a1);
      // Pure attacker displacement toward where `me` stood at `sec - 1`: prevents player's own blink into enemy from flagging as enemy gap-closer.
      const aiClosed = d0 - dist(m0, a1);
      if (d0 - d1 < GAP_CLOSER_JUMP_UNITS || aiStep < GAP_CLOSER_JUMP_UNITS || aiClosed < 500) continue;

      // Deduplicate against an already-recorded item gap-closer by the same hero within ±1.2 s.
      const matchedItem = events.find((ev) => ev.kind === 'item' && ev._hi === ai && (Math.abs(ev._t - (sec - 0.5)) <= 1.2 || Math.abs(ev._t - sec) <= 1.2));
      if (matchedItem) {
        if (matchedItem.from_dist == null || (d0 - d1) > (matchedItem.from_dist - matchedItem.to_dist)) {
          matchedItem.from_dist = d0;
          matchedItem.to_dist = d1;
        }
        continue;
      }

      // Match only verified mobility/teleport casts (preferring casts aimed at `me`) or TP/BoT arrival within the jump window;
      // never attribute a positional jump to a contemporaneous non-mobility spell (e.g. Lion Impale).
      let matchedCast = null;
      if (hasCasts) {
        const cands = trace.casts.filter((c) => heroOfName(trace, c[1]) === ai && c[0] >= sec - 1.5 && c[0] <= sec + 0.5 && MOBILITY_GAP_CLOSER_ABILITIES.has(trace.names?.[c[2]]));
        cands.sort((x, y) => ((y[3] === npc ? 1 : 0) - (x[3] === npc ? 1 : 0)) || (Math.abs(x[0] - (sec - 0.5)) - Math.abs(y[0] - (sec - 0.5))));
        matchedCast = cands[0] ?? null;
      }
      let matchedTp = null;
      if (!matchedCast && aiStep >= 1500) {
        matchedTp = trace.item_uses.find((u) => heroOfName(trace, u[1]) === ai && TELEPORT_ITEMS.has(trace.names?.[u[2]]) && u[0] >= sec - 4 && u[0] <= sec + 0.5) ?? null;
      }
      if (matchedCast) {
        events.push({
          by: trace.heroes[ai].key,
          dt: round1(matchedCast[0] - t),
          via: trace.names[matchedCast[2]],
          kind: 'ability',
          from_dist: d0,
          to_dist: d1,
          _t: matchedCast[0],
          _hi: ai,
        });
      } else if (matchedTp) {
        events.push({
          by: trace.heroes[ai].key,
          dt: round1(matchedTp[0] - t),
          via: trace.names[matchedTp[2]].replace(/^item_/, ''),
          kind: 'item',
          from_dist: d0,
          to_dist: d1,
          _t: matchedTp[0],
          _hi: ai,
        });
      } else {
        events.push({
          by: trace.heroes[ai].key,
          dt: round1(sec - t),
          via: 'distance_jump',
          kind: 'jump',
          from_dist: d0,
          to_dist: d1,
          _t: sec,
          _hi: ai,
        });
      }
    }
  }

  // 3. Enemy Smoke of Deceit overlapping the window (only when `trace.smokes` is present).
  if (Array.isArray(trace.smokes)) {
    const seenSmoke = new Set();
    for (const s of trace.smokes) {
      const sh = heroOfName(trace, s[1]);
      if (sh < 0 || !involvedEnemies.has(sh)) continue;
      if (s[0] > t || (s[3] != null && s[3] < from)) continue;
      const heroKey = nameOf(trace, s[1]);
      if (seenSmoke.has(heroKey)) continue;
      seenSmoke.add(heroKey);
      const startT = Math.max(s[0], from);
      events.push({
        by: heroKey,
        dt: round1(startT - t),
        via: 'smoke_of_deceit',
        kind: 'smoke',
        _t: startT,
        _hi: sh,
      });
    }
  }

  events.sort((a, b) => a._t - b._t || a.by.localeCompare(b.by) || a.via.localeCompare(b.via));
  return events.map(({ _t, _hi, ...rest }) => rest);
}

/**
 * Pre-contact movement trajectory and approach dynamics computed strictly from 1 Hz alive samples.
 * Separates player approach (`my_closing_toward_attackers > 0`) vs retreat (`< 0`), attacker approach
 * (`attackers_closing_toward_me`), closest attacker distance (including while unblocked), nearest living
 * ally spacing (numeric distance only — no ally hero names), and 2-second waypoints.
 * Returns `null` if the window crosses a prior death/revival or `me`'s 1 Hz samples are incomplete.
 */
function deathMovementContext(trace, h, from, t, window, involvedEnemies, hasDamageLog, spellBlockedIntervals, firstSpellBlockDt, crossesPriorDeath) {
  if (crossesPriorDeath) return null;
  const stH = trace.states?.[h];
  if (!stH?.alive) return null;
  const startSec = Math.floor(from);
  const endSec = Math.floor(t);
  if (startSec > endSec) return null;

  // Verify every second up to death has a valid alive state, and find last alive second (`endSec` or `endSec - 1`).
  for (let sec = startSec; sec <= endSec; sec += 1) {
    const k = sec - trace.t0;
    if (k < 0 || k >= trace.n || stH.alive[k] == null) return null;
  }
  const endPos = heroAlivePosAt(trace, h, endSec);
  const lastAliveSec = endPos.state === 'alive'
    ? endSec
    : (endSec - 1 >= startSec && heroAlivePosAt(trace, h, endSec - 1).state === 'alive' ? endSec - 1 : null);
  if (lastAliveSec == null) return null;

  const mePos = new Map();
  for (let sec = startSec; sec <= lastAliveSec; sec += 1) {
    const p = heroAlivePosAt(trace, h, sec);
    if (p.state !== 'alive') return null;
    mePos.set(sec, p);
  }

  // Establishing contact onset requires both complete 1 Hz HP/max_hp samples (for lethal HP drop onset)
  // and complete 4 Hz controls (so an earlier spell-block onset cannot be missed). When either is missing,
  // keep contact-dependent metrics strictly `null` while retaining independently known waypoints and endpoints.
  const dropStart = lethalDropStartSec(stH, trace.t0, trace.n, from, t, from, null);
  const contactKnown = dropStart != null && Array.isArray(spellBlockedIntervals);
  let contactT = null;
  let contactSec = null;
  if (contactKnown) {
    const candidates = [dropStart.sec];
    if (typeof firstSpellBlockDt === 'number') candidates.push(t + firstSpellBlockDt);
    contactT = Math.max(from, Math.min(t, Math.min(...candidates)));
    contactSec = Math.max(startSec, Math.min(lastAliveSec, Math.floor(contactT)));
  }

  let pathDist = null;
  if (contactSec != null) {
    pathDist = 0;
    for (let sec = startSec + 1; sec <= contactSec; sec += 1) {
      const step = dist(mePos.get(sec - 1), mePos.get(sec));
      if (step <= MAX_WALK_STEP_UNITS) pathDist += step;
    }
    pathDist = Math.round(pathDist);
  }

  const closestAttackerAt = (sec) => {
    if (!hasDamageLog || involvedEnemies.size === 0) return null;
    const mp = mePos.get(sec);
    if (!mp) return null;
    let best = Infinity;
    let foundAlive = false;
    for (const ai of involvedEnemies) {
      const ap = heroAlivePosAt(trace, ai, sec);
      if (ap.state === 'unknown') return null;
      if (ap.state === 'alive') {
        foundAlive = true;
        const d = dist(mp, ap);
        if (d < best) best = d;
      }
    }
    return foundAlive ? best : null;
  };

  const myTeam = trace.heroes[h].team;
  const nearestAllyAt = (sec) => {
    const mp = mePos.get(sec);
    if (!mp) return null;
    let best = Infinity;
    let foundAlive = false;
    for (let j = 0; j < trace.heroes.length; j += 1) {
      if (j === h || trace.heroes[j].team !== myTeam) continue;
      const ap = heroAlivePosAt(trace, j, sec);
      if (ap.state === 'unknown') return null;
      if (ap.state === 'alive') {
        foundAlive = true;
        const d = dist(mp, ap);
        if (d < best) best = d;
      }
    }
    return foundAlive ? best : null;
  };

  let myClosing = null;
  let attackersClosing = null;
  if (contactSec != null && hasDamageLog && involvedEnemies.size > 0) {
    let anyUnknown = false;
    const startPts = [];
    const contactPts = [];
    for (const ai of involvedEnemies) {
      const p0 = heroAlivePosAt(trace, ai, startSec);
      const p1 = heroAlivePosAt(trace, ai, contactSec);
      if (p0.state === 'unknown' || p1.state === 'unknown') { anyUnknown = true; break; }
      if (p0.state === 'alive' && p1.state === 'alive') {
        startPts.push(p0);
        contactPts.push(p1);
      }
    }
    if (!anyUnknown && startPts.length > 0) {
      const mStart = mePos.get(startSec);
      const mContact = mePos.get(contactSec);
      const nearestDist = (fromPt, pts) => Math.min(...pts.map((p) => dist(fromPt, p)));
      const dNearestAtStart = nearestDist(mStart, startPts);
      // Compare distance to the nearest involved attacker before vs after each side's movement
      // (never an averaged centroid, which distorts flanking and symmetric convergence).
      myClosing = dNearestAtStart - nearestDist(mContact, startPts);
      attackersClosing = dNearestAtStart - nearestDist(mStart, contactPts);
    }
  }

  let minWhileUnblocked = null;
  if (hasDamageLog && involvedEnemies.size > 0 && Array.isArray(spellBlockedIntervals)) {
    let best = Infinity;
    let unknownFound = false;
    let sawUnblocked = false;
    const lastIv = spellBlockedIntervals.at(-1) ?? null;
    for (let sec = startSec; sec <= lastAliveSec; sec += 1) {
      const dtSec = sec - t;
      // Control intervals in trace.controls are half-open `[start, end)` (`end` is the first unblocked sample),
      // except a final interval ending within 4 Hz tolerance of death extends through `dt = 0`.
      const blockedHere = spellBlockedIntervals.some((iv) => {
        if (iv === lastIv && iv.to_dt >= -CONTROL_SAMPLE_TOLERANCE) {
          return dtSec >= iv.from_dt - 1e-6 && dtSec <= 1e-6;
        }
        return dtSec >= iv.from_dt - 1e-6 && dtSec < iv.to_dt - 1e-6;
      });
      if (blockedHere) continue;
      const d = closestAttackerAt(sec);
      if (d == null) {
        // Check if an attacker had an unknown sample vs simply dead at this second.
        let anyUnk = false;
        for (const ai of involvedEnemies) if (heroAlivePosAt(trace, ai, sec).state === 'unknown') { anyUnk = true; break; }
        if (anyUnk) { unknownFound = true; break; }
        continue;
      }
      sawUnblocked = true;
      if (d < best) best = d;
    }
    minWhileUnblocked = !unknownFound && sawUnblocked ? best : null;
  }

  const offsets = [...new Set([window, 10, 8, 6, 4, 2, 1, 0].filter((x) => x <= window))];
  const seenSecs = new Set();
  const waypoints = [];
  for (const back of offsets) {
    const sec = Math.min(lastAliveSec, Math.max(startSec, Math.round(t - back)));
    if (seenSecs.has(sec)) continue;
    seenSecs.add(sec);
    const k = sec - trace.t0;
    const p = mePos.get(sec);
    const hp = stH.hp?.[k];
    const maxHp = stH.max_hp?.[k];
    const heroState = heroStateAt(trace, h, sec);
    waypoints.push({
      dt: round1(sec - t),
      place: region(p.x, p.y),
      hp_pct: typeof hp === 'number' && typeof maxHp === 'number' && maxHp > 0 ? Math.round((hp / maxHp) * 100) : null,
      closest_attacker_dist: closestAttackerAt(sec),
      nearest_ally_dist: nearestAllyAt(sec),
      doing: ('doing' in heroState ? heroState.doing : null) ?? null,
    });
  }
  waypoints.sort((a, b) => a.dt - b.dt);

  return {
    contact_dt: contactT != null ? round1(contactT - t) : null,
    my_path_distance: pathDist,
    my_closing_toward_attackers: myClosing,
    attackers_closing_toward_me: attackersClosing,
    closest_attacker_dist: {
      at_window_start: closestAttackerAt(startSec),
      at_contact: contactSec != null ? closestAttackerAt(contactSec) : null,
      min_while_unblocked: minWhileUnblocked,
    },
    nearest_ally_dist: {
      at_window_start: nearestAllyAt(startSec),
      at_contact: contactSec != null ? nearestAllyAt(contactSec) : null,
      at_death: nearestAllyAt(lastAliveSec),
    },
    waypoints,
  };
}

const share = (me) => (me?.max_hp ? Math.round((me.hp / me.max_hp) * 100) / 100 : null);

const fountainCache = new WeakMap();
/** A hero back within this distance of where they fell came back in place (the Aegis), not in the fountain. */
const IN_PLACE = 1500;
/**
 * Where hero h's fountain is, from the trace itself: the first position sampled alive after one of the hero's
 * deaths (a hero respawns in their fountain). The trace has no building or fountain positions; null when no
 * respawn was sampled (unknown, not anywhere).
 */
export function ownFountain(trace, h, npc = nameId(trace, trace.heroes[h].npc)) {
  let byHero = fountainCache.get(trace);
  if (!byHero) fountainCache.set(trace, (byHero = new Map()));
  if (byHero.has(h)) return byHero.get(h);
  const s = trace.states[h];
  const own = trace.heroes[h].team === 2 ? 'radiant_base' : 'dire_base';
  let at = null;
  for (const d of trace.deaths.filter((x) => x[1] === npc).sort((a, b) => a[0] - b[0])) {
    let i = Math.max(0, Math.ceil(d[0]) - trace.t0 + 1);
    // Only a respawn the samples show: dead one second, alive the next, with a position. A gap in the samples
    // (neither dead nor alive known) leaves this death out — the first alive sample after a gap may already be
    // in a lane (Codex P1 on #415) — and the next death is tried.
    while (i < trace.n && s.alive[i] === 0) i += 1;
    if (!(i < trace.n && i > 0 && s.alive[i] === 1 && s.alive[i - 1] === 0 && s.x[i] != null && s.y[i] != null)) continue;
    const back = { x: s.x[i], y: s.y[i] };
    // In the hero's own base, and not where they fell: the Aegis brings a hero back where they died (Codex P1 on
    // #415), and that is no fountain. Unknown death position: not established, the next death is tried.
    const fell = stateAt(trace, h, d[0] - 1);
    if (region(back.x, back.y) !== own || !fell || dist(fell, back) < IN_PLACE) continue;
    at = back; break;
  }
  byHero.set(h, at);
  return at;
}

/** Each side's observers within 1600 of the hero at a death, told as my_team / enemy; null when unknown. */
function wardsAt(trace, h, atDeath, t) {
  const near = observersNear(trace, atDeath?.me ? { x: atDeath.me.x, y: atDeath.me.y } : null, t);
  if (!near) return null;
  const team = trace.heroes[h].team;
  return { my_team: near[team], enemy: near[team === 2 ? 3 : 2] };
}

/**
 * Standing friendly observer count on the map at second `t` and nearest standing friendly observer
 * relative to where the hero died (`atDeath.me`). Location/distance only — never vision.
 * Returns `null` for any field when `trace.wards` is missing, hero coordinates are missing, or a standing
 * friendly observer lacks coordinates (`unknown is not false`).
 */
function ownObserverContext(trace, h, atDeath, t) {
  if (!Array.isArray(trace?.wards)) {
    return { own_observers_standing_on_map: null, nearest_own_observer: null };
  }
  const team = trace.heroes[h].team;
  const standing = [];
  for (const [from, to, wTeam, kind, x, y] of trace.wards) {
    if (kind !== 'o' || wTeam !== team) continue;
    if ((from != null && from > t) || (to != null && to <= t)) continue;
    standing.push({ from, x, y });
  }
  const standingCount = standing.length;
  if (standingCount === 0) {
    return { own_observers_standing_on_map: 0, nearest_own_observer: null };
  }
  const mePos = atDeath?.me && atDeath.me.x != null && atDeath.me.y != null ? { x: atDeath.me.x, y: atDeath.me.y } : null;
  if (!mePos || standing.some((w) => w.x == null || w.y == null)) {
    return { own_observers_standing_on_map: standingCount, nearest_own_observer: null };
  }
  let best = null;
  let bestDist = Infinity;
  for (const w of standing) {
    const d = Math.hypot(w.x - mePos.x, w.y - mePos.y);
    if (d < bestDist) {
      bestDist = d;
      best = w;
    }
  }
  return {
    own_observers_standing_on_map: standingCount,
    nearest_own_observer: best
      ? {
          dist: Math.round(bestDist),
          place: region(best.x, best.y),
          placed_at: best.from == null ? null : clock(best.from),
        }
      : null,
  };
}

/** A death is traded when an enemy hero dies this close to it in time. */
export const TRADE_SECONDS = 15;

/**
 * What the hero's deaths have in common, counted: each entry lists the deaths
 * (by game time) it is true of, so a habit shows as a count over the game and
 * not as one more anecdote. And where the damage in those windows came
 * from — one enemy's attacks, or many heroes' abilities — which is what an
 * item answer has to match. Facts only: unknown health or position leaves a
 * death out of a list, it does not put it in.
 */
function deathPatterns(trace, deaths, { allSources = false, includeLegacyHabitCounts = false, hasDamageLog = true } = {}) {
  // By game time, which is how a death is named to a player (and what a sentence citing this summary will state).
  const of = (test) => deaths.filter(test).map((d) => d.clock);
  const by = new Map(); let total = 0;
  for (const d of deaths) {
    // Over every damage row of each window, not the ten largest a record lists.
    for (const [key, value] of d.damage_sources) { by.set(key, (by.get(key) ?? 0) + value); total += value; }
    delete d.damage_sources;
  }
  // The six largest for a reader; every source for a caller that adds them up (all_damage_sources).
  const sorted = [...by].sort((a, b) => b[1] - a[1]);
  const top = allSources ? sorted : sorted.slice(0, 6);
  return {
    deaths_where: {
      ...(includeLegacyHabitCounts ? { health_below_half_at_window_start: of((d) => d.below_half_health_at_window_start === true) } : {}),
      // No count of deaths with no ally within 2200 (owner, 2026-11-27: meaningless): an offlaner alone in a lane, a
      // core farming a free lane, a support rotating are all "alone"; each death still says who was near.
      three_or_more_enemy_heroes_dealing_damage: hasDamageLog ? of((d) => d.enemy_heroes_dealing_damage >= 3) : null,
      // In a fight (one of three or more hero deaths close together in time, with an ally within 2200 before it)
      // or not. Dying low or to several enemies in a fight is what fights are; outside one it is where the hero
      // chose to be. Hence the two lists after. A death whose position was not sampled is in neither list.
      in_a_fight: of((d) => d.in_a_fight === true),
      outside_fights: of((d) => d.in_a_fight === false),
      ...(includeLegacyHabitCounts ? { health_below_half_at_window_start_outside_fights: of((d) => d.below_half_health_at_window_start === true && d.in_a_fight === false) } : {}),
      three_or_more_enemy_heroes_dealing_damage_outside_fights: hasDamageLog ? of((d) => d.enemy_heroes_dealing_damage >= 3 && d.in_a_fight === false) : null,
      nothing_cast_and_no_item_used: of((d) => d.my_casts.length === 0 && Array.isArray(d.my_item_uses) && d.my_item_uses.length === 0),
      // What the hero was doing when the window began, and where they were heading over it (each death's
      // snapshots): the decisions deaths share, beside the conditions above. Unknown doing or heading leaves a
      // death out of these lists, never in one.
      farming_at_window_start: of((d) => d.snapshots[0]?.me?.doing === 'farming'),
      heading_home_1500_or_more: of((d) => d.moved_toward_own_fountain != null && d.moved_toward_own_fountain >= 1500),
      heading_away_1500_or_more: of((d) => d.moved_toward_own_fountain != null && d.moved_toward_own_fountain <= -1500),
      // Whether the team got an enemy hero back within 15 s. A death not traded bought nothing.
      traded_within_15s: of((d) => d.traded_within_15s),
      not_traded_within_15s: of((d) => !d.traded_within_15s),
      // Only where the trace has wards (a death with no ward list is in neither).
      no_own_observer_within_1600: of((d) => d.observers_within_1600?.my_team === 0),
      enemy_observer_within_1600: of((d) => d.observers_within_1600?.enemy > 0),
      bought_back: of((d) => typeof d.bought_back === 'string'),
      before_a_nearby_fight_within_30s: of((d) => Boolean(d.nearby_fight && d.nearby_fight.relation === 'before_fight')),
      non_hero_without_enemy_hero_damage: of((d) => d.non_hero_death_without_enemy_hero_damage === true),
      absorbed_enemy_ultimate: of((d) => Array.isArray(d.enemy_ultimates_absorbed) && d.enemy_ultimates_absorbed.length > 0),
    },
    // Deaths a list above could not be decided for (health or position not sampled): a count over the game is only as sure as these are few.
    deaths_not_known: {
      health_at_window_start: deaths.filter((d) => d.below_half_health_at_window_start == null).length,
      // Whether a death was in a fight is unknown where the hero's position was not sampled.
      in_a_fight: deaths.filter((d) => d.in_a_fight == null).length,
      // For each outside-fights list, the deaths it can neither include nor rule out: neither in a fight for sure
      // nor outside one with the condition for sure. A count over the next game is only as sure as these are few.
      ...(includeLegacyHabitCounts ? { health_below_half_at_window_start_outside_fights: deaths.filter((d) => d.in_a_fight !== true && d.below_half_health_at_window_start !== false && !(d.in_a_fight === false && d.below_half_health_at_window_start === true)).length } : {}),
      three_or_more_enemy_heroes_dealing_damage_outside_fights: deaths.filter((d) => (d.in_a_fight == null && d.enemy_heroes_dealing_damage >= 3) || (d.in_a_fight !== true && d.enemy_heroes_dealing_damage == null)).length,
      before_a_nearby_fight_within_30s: deaths.filter((d) => d.nearby_fight === null).length,
      non_hero_without_enemy_hero_damage: deaths.filter((d) => d.non_hero_death_without_enemy_hero_damage == null).length,
      absorbed_enemy_ultimate: deaths.filter((d) => d.enemy_ultimates_absorbed == null).length,
    },
    damage_in_death_windows_total: hasDamageLog ? total : null,
    damage_in_death_windows: hasDamageLog ? Object.fromEntries(top) : null,
    damage_share_in_death_windows: hasDamageLog ? Object.fromEntries(top.map(([k, v]) => [k, total ? Math.round((v / total) * 100) / 100 : null])) : null,
  };
}

/**
 * The deaths in a fixed order of how much the hero still had when it began.
 * "Which death was the most avoidable" has no single right answer, but it
 * should not have a different one each time it is asked: the order is made
 * here, by a stated rule, from the facts of each record. It weighs only what
 * the hero had (not the state of the game, not what could be seen).
 */
const LEFT_UNUSED_RULE = 'most own abilities ready at the start of the window and never cast in it; then highest share of health at the start; then longest time before the first disable landed; then the earlier death';

function leftUnused(deaths) {
  const rows = deaths.map((d) => {
    const unused = d.ready_not_cast.filter((a) => !isNonCombatAbility(a));
    return {
      death: d.n, clock: d.clock, killer: d.killer,
      // Exclude generic map/cosmetic abilities while keeping stolen/morphed combat abilities (Rubick, Morphling).
      ready_not_cast: unused,
      health_share_at_window_start: d.health_share_at_window_start,
      seconds_before_first_disable: d.seconds_before_first_disable,
      ...(unused.length ? {
        spell_blocked_seconds_in_window: d.spell_blocked_seconds_in_window ?? null,
        unblocked_seconds_from_first_damage: d.unblocked_seconds_from_first_damage ?? null,
      } : {}),
      enemy_heroes_dealing_damage: d.enemy_heroes_dealing_damage,
    };
  });
  const free = (r) => r.seconds_before_first_disable ?? Infinity;
  rows.sort((a, b) => b.ready_not_cast.length - a.ready_not_cast.length || (b.health_share_at_window_start ?? 0) - (a.health_share_at_window_start ?? 0) || free(b) - free(a) || a.death - b.death);
  return { most_left_unused_rule: LEFT_UNUSED_RULE, most_left_unused: rows };
}

export function deathContext(trace, args = {}, ctx = {}) {
  const view = viewer(trace, ctx);
  const { h, npc, err } = needHero(trace, args.hero);
  if (err) return err;
  const includeLegacyHabitCounts = args.include_legacy_habit_counts === true;
  // Whole seconds: the window is part of the records' refs, and a ref has to resolve to the same window.
  const window = Math.round(Math.min(30, Math.max(4, Number(args.window) || 12)));
  const real = realDeaths(trace);
  const all = real.filter((d) => d[1] === npc).sort((a, b) => a[0] - b[0]);
  const myRawDeaths = (trace.deaths ?? []).filter((d) => d[1] === npc);
  const hasReincarnation = trace.heroes[h].key === 'skeleton_king' || Boolean(trace.abilities?.[h]?.skeleton_king_reincarnation);
  if (args.index != null && !all[args.index - 1]) return fail('no_such_death', { deaths: all.length });
  // Every death is worked out, also when one is asked for: the order below is over all of them.
  const pick = all.map((d, i) => [d, i + 1]);
  const can = castable(trace, h, npc);
  // Precompute cooldown-detected activations for auto-triggerable active abilities (e.g. Abaddon's Borrowed Time)
  // so auto-triggers inside a death window are recognized and never misreported under `ready_not_cast`.
  const autoByAbility = new Map();
  let autoCooldownMissing = false;
  const myRefreshers = refresherTimes(trace, npc);
  for (const [k, e] of Object.entries(trace.abilities?.[h] ?? {})) {
    if (!AUTO_TRIGGERED_ACTIVE_ABILITIES.has(k)) continue;
    const aid = nameId(trace, k);
    const manual = aid >= 0 ? trace.casts.filter((c) => c[1] === npc && c[2] === aid).sort((a, b) => a[0] - b[0]) : [];
    const info = cooldownActivations(e, manual, myRefreshers);
    if (!info && (e?.levels ?? []).some(([, lv]) => lv > 0)) autoCooldownMissing = true;
    autoByAbility.set(k, info);
  }
  // The fights of the game as match_overview groups them (three or more hero deaths, none more than 15 s after
  // the one before). That grouping is by time alone, over the whole map: a death counts as "in a fight" only if
  // it is one of them and an ally was within 2200 at some second before it — a hero picked off alone while a
  // fight went on elsewhere was not in it.
  const allFights = fights(trace);
  const fought = new Set(allFights.flatMap((f) => f.deaths));
  const fightInfos = allFights.map((f, fi) => ({ ref: `fight:${fi + 1}`, f, part: fightParticipation(trace, f) }));
  const allSieges = Array.isArray(trace.damage) ? sieges(trace) : [];
  // Where the hero respawns: each snapshot says how far from it the hero stood, so the window shows whether they
  // were heading home or away from it. Null when the trace never sampled a respawn.
  const fountain = ownFountain(trace, h, npc);
  const hasDamageLog = Array.isArray(trace.damage);
  const out = pick.map(([d, n]) => {
    const t = d[0]; const from = t - window;
    // Allies near are read here only to tell a fight from a pick-off (in_a_fight); they are not told (owner, 2026-11-27:
    // who was near says nothing about the decision).
    const snaps = [...new Set([window, 8, 4, 1].filter((x) => x <= window))].map((back) => {
      const { me, allies, enemies } = nearby(trace, h, t - back, 2200);
      // What the replay shows the hero doing then (state.js): farming, trading damage with enemy heroes, hitting an
      // enemy building, in their own base — or none of these, when only the place is known.
      const hs = me ? heroStateAt(trace, h, t - back) : null;
      const doing = hs && 'doing' in hs ? hs.doing ?? null : null;
      // A dead hero's position is the body or the fountain: no distance is measured from it.
      return { dt: -back, me: me ? { hp: me.hp, max_hp: me.max_hp, mana: me.mana, ...where(me), doing, to_own_fountain: fountain && me.alive ? dist(me, fountain) : null } : null, allies, enemies };
    });
    const snapshots = snaps.map(({ allies: _allies, ...rest }) => rest);
    const atDeath = nearby(trace, h, t, 2200);
    const atPos = stateAt(trace, h, t - 1);
    // Every second of the window and the death itself, not only the snapshots: an ally who came and went between two of them was there.
    let mostAllies = atDeath.me && snaps.every((x) => x.me) ? Math.max(atDeath.allies.length, ...snaps.map((x) => x.allies.length)) : null;
    for (let sec = Math.floor(from); mostAllies != null && sec < t; sec += 1) { const at = nearby(trace, h, sec, 2200); mostAllies = at.me ? Math.max(mostAllies, at.allies.length) : null; }
    const abilities = Object.entries(trace.abilities[h]).filter(([k, e]) => can.has(k) && !isNonCombatAbility(k) && abilityLevel(e, from) > 0)
      .map(([k, e]) => ({
        ability: k,
        level: abilityLevel(e, from),
        cooldown_left: AUTO_TRIGGERED_ACTIVE_ABILITIES.has(k) && !Array.isArray(e?.cd) ? null : cooldownLeft(e, from),
        mana_cost: manaCost(e, from, t),
      }));
    // Ready is not castable: with less mana all window long than it costs, it was never an option.
    const mana = mostMana(trace, h, from, t);
    const noMana = (a) => a.mana_cost != null && mana != null && mana < a.mana_cost;
    const hasItems = Array.isArray(trace.items) && trace.items[h] != null && typeof trace.items[h] === 'object' && !Array.isArray(trace.items[h]);
    const items = hasItems
      ? Object.entries(trace.items[h]).filter(([, e]) => heldAt(e, from))
        .map(([k, e]) => ({ item: k.replace(/^item_/, ''), ...(e.cd.length ? { cooldown_left: cooldownLeft(e, from) } : {}) }))
      : null;
    const dmg = new Map(); const sources = new Map(); let firstHero = null; const enemyDamageSecs = []; const attackers = new Set(); let otherUnitDamage = false; let unknownDamageSource = false; let neutralOrCreepDamage = false; let ownSideCreepDamage = false;
    const myCreepSide = trace.heroes[h].team === 2 ? /goodguys/ : /badguys/;
    for (const [sec, a, target, infl, value] of trace.damage ?? []) {
      if (target !== npc || sec < Math.floor(from) || sec > t) continue;
      const key = `${a}|${infl}`;
      dmg.set(key, (dmg.get(key) ?? 0) + value);
      const src = `${nameOf(trace, a) ?? 'unknown'}: ${infl >= 0 ? 'abilities and items' : 'attacks'}`;
      sources.set(src, (sources.get(src) ?? 0) + value);
      const aOwn = ownerHeroOfName(trace, a);
      const ah = aOwn ? aOwn.hero : -1;
      // Only enemy hero / enemy-owned summon damage counts as enemy contact (never self-damage like Pudge Rot / Armlet or ally Oracle Flames).
      if (ah >= 0 && trace.heroes[ah].team !== trace.heroes[h].team) {
        if (firstHero == null || sec < firstHero) firstHero = sec;
        attackers.add(ah);
        enemyDamageSecs.push(sec);
      }
      else if (ah < 0) {
        const ak = killerKind(trace, a, h, npc);
        if (ak === 'other_unit') otherUnitDamage = true;
        else if (ak == null) unknownDamageSource = true;
        else if (ak === 'neutral') neutralOrCreepDamage = true;
        else if (ak === 'lane_creep') {
          neutralOrCreepDamage = true;
          if (myCreepSide.test(trace.names?.[a] ?? '')) ownSideCreepDamage = true;
        }
      }
    }
    const inWindow = (x) => x >= from && x <= t + 0.05;
    const dt = (x) => Math.round((x - t) * 10) / 10;
    const myCasts = trace.casts.filter((c) => c[1] === npc && inWindow(c[0]));
    // The first moment in the window the hero could not act freely: a disable sampled as already on at its
    // start counts from 0, whether or not the log shows it being applied inside the window.
    let disabledAt = null;
    for (const kind of DISABLED) for (const [a, b] of trace.controls?.[h]?.[kind] ?? []) if (b > from && a <= t) { const at = Math.max(a, from); if (disabledAt == null || at < disabledAt) disabledAt = at; }
    for (const m of trace.modifiers) if (m[1] === npc && m[4] === 1 && (m[6] === 't' || m[6] === 'r' || m[6] === 's') && inWindow(m[0]) && (disabledAt == null || m[0] < disabledAt)) disabledAt = m[0];
    const castNames = new Set(myCasts.map((c) => trace.names[c[2]]));
    const autoTriggered = [];
    const triggeredNames = new Set();
    for (const [k, info] of autoByAbility) {
      if (!info) continue;
      for (const st of info.allStarts) {
        if (st.t >= from && st.t <= t + 0.5) triggeredNames.add(k);
      }
      for (const tr of info.auto) {
        if (tr.t >= from && tr.t <= t + 0.5) autoTriggered.push({ dt: dt(tr.t), clock: tr.clock, ability: k });
      }
    }
    autoTriggered.sort((a, b) => a.dt - b.dt);
    const kKind = killerKind(trace, d[2], h, npc);
    const killerOwnSideCreep = kKind === 'lane_creep' && myCreepSide.test(trace.names?.[d[2]] ?? '');
    const involvesDominatableCreep = kKind === 'neutral' || kKind === 'lane_creep' || neutralOrCreepDamage;
    // Trace damage/death rows store unit name without unit ownership: when an enemy hero or item could dominate
    // creeps (Chen, Enchantress, Lifestealer, Rubick, Morphling, Helm of the Dominator/Overlord) or inventory data
    // is missing, neutral/lane-creep involvement cannot establish an environmental death -> null (Codex P1 on #464).
    const possiblePlayerControlledCreep = ownSideCreepDamage || killerOwnSideCreep
      || (involvesDominatableCreep && enemyCouldControlCreep(trace, trace.heroes[h].team, t));
    // An unknown damage attacker (-1 / dota_unknown) could be an enemy hero or summon: keep null when it prevents
    // establishing that no enemy hero/summon damaged the player (Codex P1 on #464).
    const nonHeroNoEnemy = !hasDamageLog || kKind == null ? null
      : (!NON_HERO_SUICIDE_KINDS.has(kKind) || attackers.size > 0 || otherUnitDamage) ? false
      : (unknownDamageSource || possiblePlayerControlledCreep) ? null : true;
    const traceEnd = typeof trace.t0 === 'number' && typeof trace.n === 'number' ? trace.t0 + trace.n - 1 : null;
    const {
      windowSampled,
      unobservedControlEnd,
      disableSec,
      spellBlockedSec,
      itemBlockedSec,
      rootSec,
      controlChain,
      respawnDamageAmbiguous,
      lastDeadSec,
      lastPriorDeathT,
    } = deathControlSummary(trace, h, npc, d, myRawDeaths, enemyDamageSecs, window);
    const enemyUlts = enemyUltimatesAbsorbed(trace, h, npc, from, t, ctx?.ultimatesOf, ctx?.ultimateOf);
    const inAFight = !fought.has(d) ? false : mostAllies == null ? null : mostAllies >= 1;
    const nearFight = nearbyFightFor(trace, h, d, t, atPos, fightInfos, inAFight, traceEnd);
    const nearObj = nearbyObjectiveFor(trace, h, t, atPos, allSieges, traceEnd);
    const enemyCtx = enemyContextAtWindowStart(trace, h, from, snapshots[0]);
    const attackersArrived = attackersArrivedAfterWindowStart(trace, h, from, t, snapshots[0], attackers, hasDamageLog);
    const enemyBuffs = enemyActiveBuffsInWindow(trace, from, t, attackers, hasDamageLog);
    const hasItemUses = Array.isArray(trace.item_uses);
    const myItemUsesList = hasItemUses
      ? trace.item_uses.filter((u) => u[1] === npc && inWindow(u[0])).map((u) => ({ dt: dt(u[0]), item: trace.names[u[2]].replace(/^item_/, ''), row: u[3] }))
      : null;
    const enemyCastsOnMe = (trace.casts ?? []).filter((c) => c[3] === npc && c[1] !== npc && inWindow(c[0]) && heroOfName(trace, c[1]) >= 0 && trace.heroes[heroOfName(trace, c[1])].team !== trace.heroes[h].team);
    const controlsOnMeRows = (trace.modifiers ?? []).filter((m) => m[1] === npc && m[4] === 1 && (m[6] === 't' || m[6] === 'r' || m[6] === 's') && inWindow(m[0]));
    const defensiveOnMeRows = (trace.modifiers ?? []).filter((m) => m[1] === npc && m[4] === 1 && m[6] === 'd' && inWindow(m[0]));
    const breakOnMeRows = (trace.modifiers ?? []).filter((m) => m[1] === npc && m[4] === 1 && m[6] === 'b' && inWindow(m[0]));
    const heroChargesMap = Array.isArray(trace.item_charges) && trace.item_charges[h] && typeof trace.item_charges[h] === 'object' ? trace.item_charges[h] : null;
    const heldIntervalAt = (entry, ts) => (entry?.held ?? []).find(([a, b]) => a <= ts && ts < b) ?? null;
    const chargesWhileHeld = (entry, pts, ts) => {
      const iv = heldIntervalAt(entry, ts);
      if (!iv || !Array.isArray(pts) || !pts.length) return null;
      let val = null;
      for (const [ct, c] of pts) {
        if (ct > ts + 0.25) break;
        if (ct >= iv[0] - 0.25) val = Number.isInteger(c) && c >= 0 ? c : null;
      }
      return val;
    };
    const chargeItemsAtDeath = heroChargesMap && hasItems
      ? Object.entries(heroChargesMap)
        .filter(([k]) => heldAt(trace.items[h]?.[k], from) || heldAt(trace.items[h]?.[k], t))
        .map(([k, pts]) => ({
          item: k.replace(/^item_/, ''),
          charges_at_window_start: chargesWhileHeld(trace.items[h]?.[k], pts, from),
          charges_at_death: chargesWhileHeld(trace.items[h]?.[k], pts, t),
        }))
        .filter((x) => x.charges_at_window_start != null || x.charges_at_death != null)
      : null;
    // Involved enemies include damage dealers, enemy casters/disablers/killer, and enemy item users whose
    // recorded target connects them to `me` (e.g. Hex/Orchid/Harpoon/Force Staff on `me`) or displaces an
    // already-involved enemy teammate (e.g. a support Force Staffing an initiator onto `me`).
    const myTeam = trace.heroes[h].team;
    const involvedEnemies = new Set(attackers);
    for (const c of enemyCastsOnMe) { const eh = heroOfName(trace, c[1]); if (eh >= 0) involvedEnemies.add(eh); }
    for (const m of controlsOnMeRows) { const eh = heroOfName(trace, m[3]); if (eh >= 0 && trace.heroes[eh].team !== myTeam) involvedEnemies.add(eh); }
    { const kh = heroOfName(trace, d[2]); if (kh >= 0 && trace.heroes[kh].team !== myTeam) involvedEnemies.add(kh); }
    if (hasItemUses) {
      for (const u of trace.item_uses) {
        if (!inWindow(u[0]) || u.length < 5 || u[4] == null || u[4] < 0) continue;
        const uh = heroOfName(trace, u[1]);
        if (uh < 0 || trace.heroes[uh].team === myTeam) continue;
        if (heroOfName(trace, u[4]) === h) involvedEnemies.add(uh);
      }
      for (const u of trace.item_uses) {
        if (!inWindow(u[0]) || u.length < 5 || u[4] == null || u[4] < 0) continue;
        const uh = heroOfName(trace, u[1]);
        if (uh < 0 || trace.heroes[uh].team === myTeam || involvedEnemies.has(uh)) continue;
        const th = heroOfName(trace, u[4]);
        const itemShort = (trace.names?.[u[2]] ?? '').replace(/^item_/, '');
        if (th >= 0 && involvedEnemies.has(th) && FORCE_DISPLACEMENT_ITEMS.has(itemShort)) involvedEnemies.add(uh);
      }
    }
    const readyItemsNotUsed = readyDefensiveItemsNotUsed(trace, h, from, hasItems, myItemUsesList, hasDamageLog, enemyDamageSecs);
    const attackerItemRows = attackersItemUsesInWindow(trace, from, t, involvedEnemies, hasDamageLog);
    const hasUnverifiedDisplacementTarget = Array.isArray(attackerItemRows) && attackerItemRows.some(
      (u) => !u._hasTargetCol && (FORCE_DISPLACEMENT_ITEMS.has(u.item) || u.item === 'harpoon'),
    );
    const attackersItemUses = attackerItemRows ? attackerItemRows.map(({ _t, _hi, _hasTargetCol, _targetHi, ...rest }) => rest) : null;
    const gapClosers = initiationGapClosers(trace, h, npc, from, t, involvedEnemies, hasDamageLog, attackerItemRows, lastDeadSec, lastPriorDeathT);
    const crossesPriorDeath = myRawDeaths.some((o) => o !== d && o[0] < t && (classifyDeath(trace, o).revived_at ?? o[0]) >= from);
    const movementContext = deathMovementContext(trace, h, from, t, window, involvedEnemies, hasDamageLog, controlChain.spell_blocked_intervals, controlChain.first_spell_block_dt, crossesPriorDeath);
    const firstFountainDist = snapshots[0]?.me?.to_own_fountain;
    const lastFountainDist = snapshots.at(-1)?.me?.to_own_fountain;
    return {
      // The window is part of what the record says (its damage, its snapshots): a non-default one is in the ref.
      ref: `death:${trace.heroes[h].key}:${n}${window === 12 ? '' : `:w${window}`}`, n, t, clock: clock(t), killer: nameOf(trace, d[2]), killer_kind: kKind, row: d[3],
      at: where(atPos),
      level: atPos?.level ?? null,
      snapshots,
      at_window_start: { abilities, items },
      enemy_context_at_window_start: enemyCtx,
      attackers_arrived_after_window_start: attackersArrived,
      enemy_active_buffs_in_window: enemyBuffs,
      most_mana_in_window: mana,
      ready_not_cast: abilities.filter((a) => a.cooldown_left === 0 && !castNames.has(a.ability) && !triggeredNames.has(a.ability) && !noMana(a)).map((a) => a.ability),
      ready_items_not_used: readyItemsNotUsed,
      off_cooldown_without_the_mana: abilities.filter((a) => a.cooldown_left === 0 && !castNames.has(a.ability) && !triggeredNames.has(a.ability) && noMana(a)).map((a) => a.ability),
      ...(autoTriggered.length ? { auto_triggered: autoTriggered } : {}),
      health_share_at_window_start: share(snapshots[0]?.me),
      // How much closer to their own fountain the hero was at the last snapshot than at the window's start: positive
      // heading home, negative heading away from it. Null when either distance is unknown. Over 1089 deaths outside
      // fights in 32 games (scripts/calibrate.mjs), the 101 heading home by 1500 or more were traded 13% of the time,
      // the fewest of any; 240 began farming (17%). An escape that came too late buys nothing.
      // Both ends alive and in this life: a window that reaches back past the hero's previous death or gravestone
      // (a respawn, buyback or in-place revival less than a window ago) has no heading (Codex P1 on #415).
      moved_toward_own_fountain: firstFountainDist != null && lastFountainDist != null && !crossesPriorDeath ? firstFountainDist - lastFountainDist : null,
      movement_context: movementContext,
      // From the health itself, not the rounded share: 495 of 1000 is below half.
      below_half_health_at_window_start: snapshots[0]?.me?.max_hp ? snapshots[0].me.hp * 2 < snapshots[0].me.max_hp : null,
      // Null where the hero's position was not sampled: whether an ally was near is then unknown.
      in_a_fight: inAFight,
      // Fight within [-30 s before engaged_at, +15 s after end] and 3000 units: distinguishes pre-fight picks from isolated farm deaths.
      nearby_fight: nearFight,
      // Objective building or Roshan activity within [-10 s, +20 s] and 2500 units.
      nearby_objective: nearObj,
      // Killed by neutral/tower/Roshan/Tormentor/lane creep with zero enemy hero or summon damage in the window.
      non_hero_death_without_enemy_hero_damage: nonHeroNoEnemy,
      first_hero_damage_dt: firstHero == null ? null : Math.round(firstHero - t),
      // Counted over every damage row of the window, not over the ten largest listed below; null when the trace lacks damage rows.
      enemy_heroes_dealing_damage: hasDamageLog ? attackers.size : null,
      seconds_before_first_disable: unobservedControlEnd || disabledAt == null ? null : Math.max(0, Math.round((disabledAt - from) * 10) / 10),
      disable_seconds_in_window: disableSec,
      spell_blocked_seconds_in_window: spellBlockedSec,
      item_blocked_seconds_in_window: itemBlockedSec,
      root_seconds_in_window: rootSec,
      control_intervals: controlChain.control_intervals,
      spell_blocked_intervals: controlChain.spell_blocked_intervals,
      continuous_spell_block_to_death_seconds: controlChain.continuous_spell_block_to_death_seconds,
      unblocked_seconds_from_first_damage: controlChain.unblocked_seconds_from_first_damage,
      spell_blocked_at_first_damage: controlChain.spell_blocked_at_first_damage,
      first_spell_block_dt: controlChain.first_spell_block_dt,
      unblocked_gaps_after_first_spell_block: controlChain.unblocked_gaps_after_first_spell_block,
      max_unblocked_gap_after_first_spell_block: controlChain.max_unblocked_gap_after_first_spell_block,
      hp_pct_at_first_spell_block: controlChain.hp_pct_at_first_spell_block,
      hp_pct_at_final_spell_block_start: controlChain.hp_pct_at_final_spell_block_start,
      item_blocked_intervals: controlChain.item_blocked_intervals,
      continuous_item_block_to_death_seconds: controlChain.continuous_item_block_to_death_seconds,
      max_item_unblocked_gap_after_first_item_block: controlChain.max_item_unblocked_gap_after_first_item_block,
      lethal_drop: controlChain.lethal_drop,
      enemy_ultimates_absorbed: enemyUlts,
      damage_taken: hasDamageLog
        ? [...dmg].map(([k, v]) => { const [a, i] = k.split('|').map(Number); return { from: nameOf(trace, a), by: i >= 0 ? trace.names[i].replace(/^item_/, '') : 'attack', value: v }; }).sort((x, y) => y.value - x.value).slice(0, 10)
        : null,
      controls_on_me: controlsOnMeRows
        .map((m) => ({ dt: dt(m[0]), modifier: trace.names[m[2]], from: nameOf(trace, m[3]), kind: { t: 'stun', r: 'root', s: 'silence' }[m[6]], ...(m[5] ? { duration: m[5] } : {}) })),
      ...(defensiveOnMeRows.length ? { defensive_modifiers_in_window: defensiveOnMeRows.map((m) => ({ dt: dt(m[0]), modifier: trace.names[m[2]], from: nameOf(trace, m[3]) })) } : {}),
      ...(breakOnMeRows.length ? { break_modifiers_in_window: breakOnMeRows.map((m) => ({ dt: dt(m[0]), modifier: trace.names[m[2]], from: nameOf(trace, m[3]) })) } : {}),
      ...(chargeItemsAtDeath?.length ? { charge_items_at_death: chargeItemsAtDeath } : {}),
      my_casts: myCasts.map((c) => ({ dt: dt(c[0]), ability: trace.names[c[2]], target: nameOf(trace, c[3]), row: c[4] })),
      my_item_uses: myItemUsesList,
      enemy_casts_on_me: enemyCastsOnMe
        .map((c) => ({ dt: dt(c[0]), by: nameOf(trace, c[1]), ability: trace.names[c[2]], row: c[4] })),
      // What the enemies who damaged the player cast in the window on anything but the player: their own buffs
      // (Overpower, Enrage: `target: "self"` or `"none"`) and spells on others. enemy_casts_on_me holds only those aimed
      // at the player, so a killer's self-buff was never seen (#508).
      // Null without a damage log: who the attackers were cannot be told, so neither can their casts (#510 review).
      attackers_casts_not_on_me: !hasDamageLog ? null : trace.casts.filter((c) => c[3] !== npc && inWindow(c[0]) && attackers.has(heroOfName(trace, c[1])))
        .map((c) => ({ dt: dt(c[0]), by: nameOf(trace, c[1]), ability: trace.names[c[2]], target: c[3] === c[1] ? 'self' : c[3] < 0 ? 'none' : nameOf(trace, c[3]), row: c[4] })),
      attackers_item_uses: attackersItemUses,
      initiation_gap_closers: gapClosers,
      other_deaths: real.filter((o) => o !== d && Math.abs(o[0] - t) <= 20).map((o) => deathRow(trace, o, t, view)),
      // Whether the team got a hero back for it: an enemy hero died for real within TRADE_SECONDS of this death, before or after.
      traded_within_15s: real.some((o) => { const v = heroOfName(trace, o[1]); return v >= 0 && trace.heroes[v].team !== trace.heroes[h].team && Math.abs(o[0] - t) <= TRADE_SECONDS; }),
      // Observer wards standing within 1600 of where the hero died, each side's, plus standing friendly ward count and nearest friendly ward distance/place (location only, never vision). Null: the trace has no ward list.
      observers_within_1600: wardsAt(trace, h, atDeath, t),
      ...ownObserverContext(trace, h, atDeath, t),
      // The clock of a buyback after this death, false when none, null when the trace does not record buybacks.
      bought_back: (() => { const b = boughtBackAfter(trace, h, t); return b == null || b === false ? b : clock(b); })(),
      ...(hasReincarnation ? { reincarnation_at_death: reincarnationAtDeath(trace, h, t) } : {}),
      damage_sources: sources,
      _respawn_damage_ambiguous: respawnDamageAmbiguous,
      _incomplete_control_window: !windowSampled,
      _unobserved_control_end: unobservedControlEnd,
      _unverified_displacement_target: hasUnverifiedDisplacementTarget,
    };
  });
  const heroKey = trace.heroes[h].key;
  const myRes = resurrections(trace).filter((r) => r.heroIndex === h).map((r, i) => {
    const atRes = nearby(trace, h, r.t, 2200);
    const meKnown = Boolean(atRes.me && atRes.me.x != null && atRes.me.y != null);
    const enemiesKnown = meKnown && trace.heroes.every((o, j) => o.team === trace.heroes[h].team || heroNearKnown(trace, j, r.t));
    const nextIdx = all.findIndex((d) => d[0] > r.t);
    const nextReal = nextIdx >= 0 ? all[nextIdx] : null;
    const diedSoon = !nextReal ? false
      : r.revived_at != null ? (nextReal[0] - r.revived_at <= 20 ? { ref: `death:${heroKey}:${nextIdx + 1}`, clock: clock(nextReal[0]), killer: nameOf(trace, nextReal[2]), seconds_after_revive: Math.round((nextReal[0] - r.revived_at) * 10) / 10 } : false)
        : nextReal[0] - r.t <= 20 ? { ref: `death:${heroKey}:${nextIdx + 1}`, clock: clock(nextReal[0]), killer: nameOf(trace, nextReal[2]), seconds_after_revive: null }
          : nextReal[0] - r.t <= 27 ? null : false;
    return {
      ref: `resurrection:${heroKey}:${i + 1}`, hero: heroKey, n: i + 1, t: r.t, clock: clock(r.t), by: r.by, killer: nameOf(trace, r.killer), row: r.row,
      revived_at: r.revived_at == null ? null : clock(r.revived_at),
      at: meKnown ? where(atRes.me) : null,
      enemies_within_2200: enemiesKnown ? atRes.enemies.map((e) => e.hero) : null,
      died_for_real_within_20s: diedSoon,
    };
  });
  const killers = {};
  for (const d of all) { const k = nameOf(trace, d[2]) ?? 'unknown'; killers[k] = (killers[k] ?? 0) + 1; }
  const hasControls = Array.isArray(trace.controls) && Boolean(trace.controls[h]) && typeof trace.controls[h] === 'object' && !Array.isArray(trace.controls[h]);
  const hasHeroItems = Array.isArray(trace.items) && trace.items[h] != null && typeof trace.items[h] === 'object' && !Array.isArray(trace.items[h]);
  const hasTraceItemUses = Array.isArray(trace.item_uses);
  const hasTraceSmokes = Array.isArray(trace.smokes);
  const shownDeaths = args.index == null ? out : [out[args.index - 1]];
  const incompleteControlWindow = hasControls && shownDeaths.some((x) => x._incomplete_control_window);
  const anyUnobservedControlEnd = hasControls && shownDeaths.some((x) => x._unobserved_control_end);
  const anyUnverifiedDisplacementTarget = shownDeaths.some((x) => x._unverified_displacement_target);
  const anyRespawnDamageAmbiguous = shownDeaths.some((x) => x._respawn_damage_ambiguous);
  for (const x of out) {
    delete x._respawn_damage_ambiguous;
    delete x._incomplete_control_window;
    delete x._unobserved_control_end;
    delete x._unverified_displacement_target;
  }
  // The counts below are over this window: a non-default one is in the summary's ref, as in each death's.
  return {
    ref: `deaths:${heroKey}${window === 12 ? '' : `:w${window}`}`, ref_scope: 'summary', hero: heroKey, ...(view ? sideOf(view, trace, h) : { team: TEAM[trace.heroes[h].team] }), window, deaths_total: all.length, killed_by: killers,
    ...(myRes.length ? { resurrections_total: myRes.length, resurrections_at: myRes.map((r) => r.clock) } : {}),
    ...deathPatterns(trace, out, { allSources: args.all_damage_sources === true, includeLegacyHabitCounts, hasDamageLog }), ...leftUnused(out),
    deaths: shownDeaths,
    ...(myRes.length ? { resurrections: myRes } : {}),
    note: '4 Hz controls, 1 Hz pos/HP, 1 s floored damage. Post-contact cast time: `unblocked_seconds_from_first_damage` (NOT reaction time: `seconds_before_first_disable` starts at `t - window`) & `lethal_drop` (>=95% window peak HP, filters chip DoT). Spell-block excludes `rooted`/`muted`; item-block excludes `silenced`/`rooted`, includes `muted`. `ready_items_not_used` skips item mana cost; Blink marks `damage_disabled_possible`. `initiation_gap_closers` tracks mobility items, >=700 unit/s jumps & smokes; `movement_context` gives pre-contact closing & ally spacing. Wards are locations only, never vision.',
    gaps: [
      ...gapsFor(trace, ['vision', 'creeps', 'unused_free_abilities']),
      ...(!hasDamageLog ? [{ topic: 'damage', reason: 'no_damage_rows_in_trace' }] : []),
      ...(!hasHeroItems ? [{ topic: 'items', reason: 'items_missing_in_trace' }] : []),
      ...(!hasTraceItemUses ? [{ topic: 'item_uses', reason: 'item_uses_missing_in_trace' }] : []),
      ...(!hasTraceSmokes ? [{ topic: 'smokes', reason: 'smokes_missing_in_trace' }] : []),
      ...(anyUnverifiedDisplacementTarget ? [{ topic: 'initiation_gap_closers', reason: 'item_use_targets_missing_in_trace' }] : []),
      ...(autoCooldownMissing ? [{ topic: 'ability_casts', reason: 'auto_triggered_cooldowns_missing_in_trace' }] : []),
      ...(!hasControls
        ? [{ topic: 'control_intervals', reason: 'controls_missing_in_trace' }]
        : [
            ...(incompleteControlWindow ? [{ topic: 'control_intervals', reason: 'hero_state_samples_incomplete_in_death_window' }] : []),
            ...(anyUnobservedControlEnd ? [{ topic: 'control_intervals', reason: 'unobserved_control_end_in_death_window' }] : []),
          ]),
      ...(anyRespawnDamageAmbiguous ? [{ topic: 'first_damage_after_revival', reason: 'revival_between_1hz_samples_makes_first_current_life_damage_bucket_ambiguous' }] : []),
      { topic: 'cast_opportunity', reason: 'controls_sampled_at_4hz_0.25s_damage_bucketed_to_1s_and_cast_point_channeling_target_range_not_checked' },
    ],
  };
}
