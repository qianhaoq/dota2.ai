/**
 * Death control-chain analysis, disable/block interval merging, and killer classification.
 */
import { classifyDeath } from "../../state.js";
import { heroOfName, nameOf, ownerHeroOfName } from "../../query.js";
import { OBJECTIVE } from "../shared.js";

/** Killer categories that indicate a non-hero/environment kill (never a player-controlled summon). */
export const NON_HERO_SUICIDE_KINDS = new Set(['neutral', 'roshan', 'tormentor', 'tower_or_fountain', 'lane_creep']);
/** Enemy heroes that can take control of neutral or lane creeps (HotD/HotO checked separately via items/purchases). */
export const CREEP_CONTROL_HEROES = new Set(['chen', 'enchantress', 'life_stealer', 'rubick', 'morphling']);
export const CREEP_CONTROL_ITEMS = new Set(['item_helm_of_the_dominator', 'item_helm_of_the_overlord']);
/** Known ultimate modifier names that do not share a substring with their ability key. */
export const ULT_MODIFIER_ALIASES = {
  dark_willow_terrorize: ['modifier_dark_willow_debuff_fear'],
  beastmaster_primal_roar: ['modifier_beastmaster_prima_roar_push'],
  puck_dream_coil: ['modifier_puck_coil_break_stun', 'modifier_puck_coiled'],
  phoenix_supernova: ['modifier_phoenix_sun_debuff', 'modifier_phoenix_supernova'],
  ringmaster_wheel: ['modifier_ringmaster_wheel_mesmerize'],
  kunkka_ghostship: ['modifier_kunkka_ghost_ship'],
};
/** Item-applied debuff modifiers that cannot be an enemy hero's ultimate. */
export const KNOWN_ITEM_MODIFIER = /^modifier_(?:item_|eul_|sheepstick_|orchid_|bloodthorn_|rod_of_atos_|gungnir_|abyssal_|shivas_|skadi_|desolator_|nullifier_|diffusal_|sange_|blight_stone_|orb_of_|urn_|spirit_vessel_|medallion_|solar_crest_|heavens?_halberd_|cyclone$|witch_blade|parasma|disperser|gleipnir|harpoon|mage_slayer|silver_edge|echo_sabre|eye_of_skadi|wind_waker|bashed$)/;

export function killerKind(trace, killerId, victimHeroIdx, victimNpc) {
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
export const SPELL_BLOCKING_CONTROLS = ['stunned', 'hexed', 'silenced', 'taunted', 'feared', 'slept', 'nightmared', 'command_restricted'];
export const SPELL_BLOCKING_SET = new Set(SPELL_BLOCKING_CONTROLS);
/**
 * Sampled unit-state flags (`trace.controls[h]`) that prevent activating items (BKB, Manta, Force, Blink, etc.).
 * Excludes `silenced` (does not block active items) and `rooted` (blocks movement/Blink/TP, not BKB/Manta/Force).
 */
export const ITEM_BLOCKING_CONTROLS = ['stunned', 'hexed', 'taunted', 'feared', 'slept', 'nightmared', 'command_restricted', 'muted'];
export const ITEM_BLOCKING_SET = new Set(ITEM_BLOCKING_CONTROLS);
/** Non-spell-blocking control flags kept in `control_intervals` with `blocks_spells: false`. */
export const OTHER_TRACKED_CONTROLS = ['rooted', 'muted'];
export const TRACKED_CONTROLS = [...SPELL_BLOCKING_CONTROLS, ...OTHER_TRACKED_CONTROLS];
/** Trace v5 unit-state bitmask flags (`trace.unit_states[h]`). */
export const UNIT_STATE_KINDS = ['disarmed', 'attack_immune', 'invisible', 'invulnerable'];
/** 4 Hz state sampling tolerance (`trace.controls` intervals are tracked from 0.25 s hero state samples). */
export const CONTROL_SAMPLE_TOLERANCE = 0.25;
/** The sampled states in which a hero cannot act freely (all spell-blocking controls + rooted). */
export const DISABLED = [...SPELL_BLOCKING_CONTROLS, 'rooted'];

/** Manually activatable defensive / save / mobility / survival items tracked in `ready_items_not_used` (excludes passive Aeon Disk and charge-unknown Stick/Wand). */
export const DEFENSIVE_OR_MOBILITY_ITEMS = new Set([
  'black_king_bar', 'minotaur_horn', 'manta',
  'blink', 'overwhelming_blink', 'swift_blink', 'arcane_blink',
  'force_staff', 'hurricane_pike', 'glimmer_cape', 'cyclone', 'wind_waker',
  'ghost', 'ethereal_blade', 'satanic', 'lotus_orb', 'crimson_guard', 'pipe',
  'blade_mail', 'shivas_guard', 'faerie_fire', 'cheese', 'disperser',
  'shadow_amulet', 'invis_sword', 'silver_edge',
]);
/** Key defensive, survival, mobility, or charge items surfaced when sitting in backpack during a death window. */
export const BACKPACK_KEY_ITEMS = new Set([
  ...DEFENSIVE_OR_MOBILITY_ITEMS,
  'aegis', 'magic_wand', 'magic_stick', 'holy_locket', 'aeon_disk', 'refresher',
  'bottle', 'urn_of_shadows', 'spirit_vessel', 'sphere', 'tpscroll', 'travel_boots', 'travel_boots_2',
]);
export const BLINK_ITEMS = new Set(['blink', 'overwhelming_blink', 'swift_blink', 'arcane_blink']);
/** Enemy mobility / initiation items surfaced in `initiation_gap_closers` (only when movement shows an approach onto `me`). */
export const INITIATION_ITEMS = new Set([
  'blink', 'overwhelming_blink', 'swift_blink', 'arcane_blink',
  'harpoon', 'force_staff', 'hurricane_pike', 'silver_edge', 'invis_sword',
]);
/** Stealth approach items whose gap-closing occurs over multiple seconds rather than an instantaneous jump. */
export const STEALTH_INITIATION_ITEMS = new Set(['silver_edge', 'invis_sword']);
/** Unit-targeted push items whose displaced hero must be resolved from the recorded item target. */
export const FORCE_DISPLACEMENT_ITEMS = new Set(['force_staff', 'hurricane_pike']);
export const TELEPORT_ITEMS = new Set(['item_tpscroll', 'item_travel_boots', 'item_travel_boots_2']);
/**
 * Verified unconditional hero-displacement / blink / leap / dash / charge / teleport abilities that can
 * explain a `>= 700` unit 1-second closing jump in `initiation_gap_closers`. Any other contemporaneous cast
 * (e.g. Lion Impale cast right after arriving via TP/Force/Toss) is NOT attributed to the jump; the event
 * falls through to TP lookup or retains `via: 'distance_jump'`.
 */
export const MOBILITY_GAP_CLOSER_ABILITIES = new Set([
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
export const GAP_CLOSER_JUMP_UNITS = 700;
/** Maximum 1-second walking step counted in `my_path_distance` (filters TP/fountain teleports). */
export const MAX_WALK_STEP_UNITS = 2500;

export const round1 = (x) => {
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

export function mergedDisableSeconds(controlsForHero, from, to) {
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
export function lethalDropStartSec(stH, traceT0, traceN, from, t, lifeStart, lastDeadSec) {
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

/**
 * Trace v5 unit-state intervals (`disarmed`, `attack_immune`, `invisible`, `invulnerable`) for hero `h` over `[from, t]`.
 * @param {any} trace
 * @param {number} h
 * @param {number} from
 * @param {number} t
 * @param {boolean | null} [windowSampled]
 */
export function unitStatesInWindow(trace, h, from, t, windowSampled = null) {
  const heroStates = Array.isArray(trace.unit_states) && trace.unit_states[h] && typeof trace.unit_states[h] === 'object' && !Array.isArray(trace.unit_states[h])
    ? trace.unit_states[h]
    : null;
  if (!heroStates) return { available: false, incomplete: false, unobserved: false, value: null };
  if (!Array.isArray(trace.unit_states_unobserved)) return { available: true, incomplete: true, unobserved: false, value: null };
  const heroUnobserved = trace.unit_states_unobserved[h];
  if (!Array.isArray(heroUnobserved)) return { available: false, incomplete: false, unobserved: false, value: null };
  let covered = windowSampled;
  if (covered == null) {
    const stH = trace.states?.[h];
    covered = Boolean(stH?.alive && Number.isFinite(trace.t0) && Number.isFinite(trace.n));
    for (let sec = Math.floor(from); covered && sec <= Math.floor(t); sec += 1) {
      const k = sec - trace.t0;
      if (k < 0 || k >= trace.n || stH.alive[k] == null || (stH.alive[k] === 1 && (stH.x?.[k] == null || stH.y?.[k] == null || stH.hp?.[k] == null))) covered = false;
    }
  }
  if (!covered) return { available: true, incomplete: true, unobserved: false, value: null };
  if (heroUnobserved.some((sp) => Array.isArray(sp) && sp.length >= 2 && Number.isFinite(sp[0]) && Number.isFinite(sp[1]) && sp[0] <= t && sp[1] >= Math.floor(from) - 0.5)) {
    return { available: true, incomplete: true, unobserved: false, value: null };
  }
  const out = {};
  for (const kind of UNIT_STATE_KINDS) {
    const list = heroStates[kind];
    if (!Array.isArray(list)) continue;
    const clipped = [];
    for (const span of list) {
      if (!Array.isArray(span) || span.length < 2) continue;
      const [a, b, tag] = span;
      if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) continue;
      if (b <= from || a >= t) continue;
      if (!hasObservedControlEnd(trace, h, a, b, tag)) {
        return { available: true, incomplete: false, unobserved: true, value: null };
      }
      const cFrom = Math.max(a, from);
      const cTo = Math.min(b, t);
      if (cTo > cFrom) clipped.push([cFrom, cTo]);
    }
    if (!clipped.length) continue;
    const merged = mergeSpans(clipped);
    const total = merged.reduce((sum, [a, b]) => sum + (b - a), 0);
    out[kind] = {
      seconds: round1(total),
      intervals: merged.map(([a, b]) => [round1(a - t), round1(b - t)]),
    };
  }
  return { available: true, incomplete: false, unobserved: false, value: out };
}
