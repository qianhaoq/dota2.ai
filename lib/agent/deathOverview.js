/**
 * death_context without `index`, as the review model gets it (#537): progressive, not cut. The full answer runs to
 * 85 000–127 000 characters on a game of 12 deaths and the model reads 40 000, so the later deaths were never seen.
 *
 * Level 0 — the summary, whole: deaths_total, killed_by, deaths_where, deaths_not_known… (what the waiting screen,
 * goals and rubrics read).
 * Level 1 — every death as one brief decision row, built from its full record: the facts a death is judged on,
 * flattened (the player's state, the enemies, the damage, the controls, the fight around it). Same shape on every game.
 * Level 2 — one death in full: death_context { hero, index } (snapshots, enemy context per hero, every cast, control
 * chains) — the record its `death:<hero>:<n>` evidence card opens.
 *
 * Every value in a row is copied from that death's full record, never computed anew, so what a row states is what the
 * record holds. A field the record lacks stays absent (unknown), never 0 or [].
 */

import { wikiHeroAbilityMechanics } from '../data/wiki/query.js';
import { kbAbility } from '../data/kb/query.js';

/** How many of the largest damage sources a row lists. */
const TOP_DAMAGE = 3;
const DEATH_REF_HERO_RE = /^death:([a-z0-9_]+):/;

const has = (v) => v !== undefined;
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => has(o?.[k])).map((k) => [k, o[k]]));

/**
 * Resolve cast-constraint metadata for one ability key: first on the dying hero, then across all
 * heroes in the match (for Rubick Spell Steal / Morphling Morph stolen abilities, matching
 * `teamAudit.js`), and finally via the compiled KB's cross-hero `ability_to_hero` index.
 */
function lookupAbilityConstraint(ab, heroSlug, matchHeroSlugs, heroCache, wikiOpts) {
  const getWiki = (slug) => {
    if (!slug) return null;
    if (heroCache.has(slug)) return heroCache.get(slug);
    const mech = wikiHeroAbilityMechanics(slug, wikiOpts);
    heroCache.set(slug, mech);
    return mech;
  };

  const own = getWiki(heroSlug);
  if (own?.abilities?.[ab]) {
    return { wm: own.abilities[ab], patch: own.wiki_patch };
  }
  if (Array.isArray(matchHeroSlugs)) {
    for (const other of matchHeroSlugs) {
      if (!other || other === heroSlug) continue;
      const mech = getWiki(other);
      if (mech?.abilities?.[ab]) {
        return { wm: mech.abilities[ab], patch: mech.wiki_patch };
      }
    }
  }
  const hit = kbAbility(ab);
  if (hit?.ability) {
    return { wm: hit.ability, patch: hit.target_patch };
  }
  return null;
}

function normalizeDeathOpts(optsOrSlugs) {
  if (Array.isArray(optsOrSlugs)) {
    return { gamePatch: null, wikiOpts: undefined, matchHeroSlugs: optsOrSlugs };
  }
  if (optsOrSlugs && typeof optsOrSlugs === 'object') {
    return {
      gamePatch: optsOrSlugs.gamePatch ?? null,
      wikiOpts: optsOrSlugs.wikiOpts,
      matchHeroSlugs: Array.isArray(optsOrSlugs.matchHeroSlugs) ? optsOrSlugs.matchHeroSlugs : null,
    };
  }
  return { gamePatch: null, wikiOpts: undefined, matchHeroSlugs: null };
}

/**
 * Digit-free wiki cast-constraint flags (`blocked_by_root`, `castable_while_stunned`) for hero
 * abilities that appear in `ready_not_cast`. Placed under `wiki_cast_constraints` (excluded from
 * `verify.js` `collectFacts` via `IGNORED_FACT_KEYS`) so root-blocked mobility spells are not
 * falsely blamed and stun-castable saves are not falsely excused.
 */
function castConstraintsForDeath(d, heroSlug = null, optsOrSlugs = null) {
  if (!d || typeof d !== 'object') return null;
  const ready = Array.isArray(d.ready_not_cast) ? d.ready_not_cast : [];
  if (!ready.length) return null;
  const { gamePatch, wikiOpts, matchHeroSlugs } = normalizeDeathOpts(optsOrSlugs);
  const slug = heroSlug ?? (typeof d.ref === 'string' ? DEATH_REF_HERO_RE.exec(d.ref)?.[1] ?? null : null);
  if (!slug && !(Array.isArray(matchHeroSlugs) && matchHeroSlugs.length)) return null;
  const heroCache = new Map();
  const constraints = {};
  let count = 0;
  let resolvedWikiPatch = null;
  for (const ab of ready) {
    if (typeof ab !== 'string') continue;
    const found = lookupAbilityConstraint(ab, slug, matchHeroSlugs, heroCache, wikiOpts);
    if (!found) continue;
    const { wm, patch } = found;
    if (!resolvedWikiPatch && typeof patch === 'string' && patch.trim()) resolvedWikiPatch = patch.trim();
    const stunVal = wm.castable_while_stunned;
    const hasStunConstraint = stunVal === true || typeof stunVal === 'string';
    if (wm.blocked_by_root === true || hasStunConstraint) {
      constraints[ab] = {
        ...(wm.blocked_by_root === true ? { blocked_by_root: true } : {}),
        // Only emit `true` when the ability is unconditionally stun-castable; upgrade- or
        // state-gated saves keep their explicit requirement (`with_shard`, `with_scepter`,
        // `with_talent`, `with_facet`, `conditional`) so death reviews never blame a stunned
        // player for an unconfirmed upgrade.
        ...(hasStunConstraint ? { castable_while_stunned: stunVal } : {}),
        wiki_patch: patch,
      };
      count += 1;
    }
  }
  if (!count) return null;
  const normGamePatch = typeof gamePatch === 'string' && gamePatch.trim() ? gamePatch.trim() : null;
  const ownWikiPatch = slug ? heroCache.get(slug)?.wiki_patch : null;
  const wikiPatch = (typeof ownWikiPatch === 'string' && ownWikiPatch.trim() ? ownWikiPatch.trim() : null) ?? resolvedWikiPatch;
  if (normGamePatch && wikiPatch && normGamePatch !== wikiPatch) {
    constraints.game_patch = normGamePatch;
    constraints.wiki_patch_mismatch = true;
    constraints.wiki_patch_note = `wiki cast constraints are from ${wikiPatch} while this game was on ${normGamePatch}`;
  }
  return constraints;
}

/**
 * One death's decision row from its full record.
 * @param {any} d
 * @param {string | null} [heroSlug]
 * @param {{ gamePatch?: string | null, wikiOpts?: object, matchHeroSlugs?: string[] | null } | string[] | null} [opts]
 */
export function deathRow(d, heroSlug = null, opts = null) {
  if (!d || typeof d !== 'object') return d;
  // `t` too: verify takes a ref's evidence clock from its numeric time, not `clock` (#541 review).
  const row = pick(d, ['ref', 'n', 't', 'clock', 'killer', 'level', 'window_includes_prior_deaths',
    'charge_item_cooldowns', 'after_last_cast', 'last_creep_credit_in_window']);
  if (d.opening_sample?.ultimates?.some(u => u.cooldown_left > 0)) {
    row.opening_sample = pick(d.opening_sample, ['clock', 'ultimates']);
  }
  if (d.killer_kind != null && d.killer_kind !== 'enemy_hero') row.killer_kind = d.killer_kind;
  if (typeof d.at?.region === 'string') row.place = d.at.region;
  if (typeof d.snapshots?.[0]?.me?.doing === 'string') row.doing_at_window_start = d.snapshots[0].me.doing;
  const me = pick(d, ['health_share_at_window_start', 'ready_not_cast', 'moved_toward_own_fountain']);
  const hasUnused = (Array.isArray(d.ready_not_cast) && d.ready_not_cast.length > 0)
    || (Array.isArray(d.off_cooldown_without_the_mana) && d.off_cooldown_without_the_mana.length > 0)
    || (Array.isArray(d.ready_items_not_used) && d.ready_items_not_used.length > 0);
  if (hasUnused && d.most_mana_in_window != null) me.most_mana_in_window = d.most_mana_in_window;
  if (Array.isArray(d.off_cooldown_without_the_mana) && d.off_cooldown_without_the_mana.length > 0) me.off_cooldown_without_the_mana = d.off_cooldown_without_the_mana;
  if (d.ready_items_not_used === null || (Array.isArray(d.ready_items_not_used) && d.ready_items_not_used.length > 0)) {
    me.ready_items_not_used = d.ready_items_not_used;
  }
  if (Array.isArray(d.charge_items_at_death) && d.charge_items_at_death.length > 0) {
    me.charge_items_at_death = d.charge_items_at_death;
  }
  if (Array.isArray(d.defensive_modifiers_in_window) && d.defensive_modifiers_in_window.length > 0) {
    me.defensive_modifiers = d.defensive_modifiers_in_window.map((m) => m.modifier);
  }
  if (Array.isArray(d.break_modifiers_in_window) && d.break_modifiers_in_window.length > 0) {
    me.break_modifiers = d.break_modifiers_in_window.map((m) => m.modifier);
  }
  if (d.unit_states_in_window === null) {
    me.unit_states = null;
  } else if (d.unit_states_in_window && typeof d.unit_states_in_window === 'object' && Object.keys(d.unit_states_in_window).length > 0) {
    me.unit_states = Object.fromEntries(Object.entries(d.unit_states_in_window).map(([k, v]) => [k, v.seconds]));
  }
  if (Array.isArray(d.backpack_key_items_at_death) && d.backpack_key_items_at_death.length > 0) {
    me.backpack_key_items = d.backpack_key_items_at_death.map((x) => ({
      item: x.item,
      at_window_start: x.at_window_start,
      at_death: x.at_death,
    }));
  }
  if (Object.keys(me).length) row.me = me;
  const enemies = pick(d, ['enemy_heroes_dealing_damage', 'first_hero_damage_dt']);
  if (Array.isArray(d.enemy_context_at_window_start)) enemies.near_at_window_start = d.enemy_context_at_window_start.map((e) => e.hero);
  if (Array.isArray(d.attackers_arrived_after_window_start) && d.attackers_arrived_after_window_start.length > 0) {
    enemies.arrived_after_window_start = d.attackers_arrived_after_window_start.map((e) => e?.hero ?? e);
  }
  if (Array.isArray(d.enemy_active_buffs_in_window?.smokes) && d.enemy_active_buffs_in_window.smokes.length > 0) {
    enemies.smoked_in_window = d.enemy_active_buffs_in_window.smokes.map((s) => pick(s, ['hero', 'from', 'until']));
  }
  if (d.initiation_gap_closers === null) {
    enemies.gap_closers = null;
  } else if (Array.isArray(d.initiation_gap_closers) && d.initiation_gap_closers.length > 0) {
    enemies.gap_closers = d.initiation_gap_closers.map((g) => pick(g, ['by', 'target', 'dt', 'via', 'from_dist', 'to_dist']));
  }
  if (Array.isArray(d.enemy_ultimates_absorbed) && d.enemy_ultimates_absorbed.length > 0) {
    enemies.ultimates_absorbed = d.enemy_ultimates_absorbed.map((u) => u.ability);
  }
  if (Array.isArray(d.attackers_casts_not_on_me) && d.killer) {
    const kc = d.attackers_casts_not_on_me.filter((c) => c.by === d.killer).map((c) => ({ ability: c.ability, dt: c.dt }));
    if (kc.length > 0) enemies.killer_casts_not_on_me = kc;
  } else if (d.attackers_casts_not_on_me === null) enemies.killer_casts_not_on_me = null;
  if (Object.keys(enemies).length) row.enemies = enemies;
  if (Array.isArray(d.damage_taken)) row.damage_top = d.damage_taken.slice(0, TOP_DAMAGE);
  if (Array.isArray(d.my_casts) && d.my_casts.length > 0) {
    const castAbilities = [...new Set(d.my_casts.map((c) => c?.ability).filter((a) => typeof a === 'string'))];
    if (castAbilities.length > 0) row.my_cast_abilities = castAbilities;
  }
  const controls = pick(d, ['spell_blocked_seconds_in_window', 'unblocked_seconds_from_first_damage']);
  // The sampled states and the applied modifiers may describe the same
  // disable. Keep distinct kinds here, exact intervals and sources on open.
  if (Array.isArray(d.control_intervals) && d.control_intervals.length) {
    row.observed_controls = [...new Set(d.control_intervals.map(c => c.kind))];
  } else if (d.control_intervals === null) row.observed_controls = null;
  if (d.continuous_spell_block_to_death_seconds === null || (typeof d.continuous_spell_block_to_death_seconds === 'number' && (d.continuous_spell_block_to_death_seconds > 0 || d.spell_blocked_seconds_in_window > 0))) {
    controls.continuous_spell_block_to_death_seconds = d.continuous_spell_block_to_death_seconds;
  }
  if (d.spell_blocked_at_first_damage === true) controls.spell_blocked_at_first_damage = true;
  if (d.hp_pct_at_final_spell_block_start != null) controls.hp_pct_at_final_spell_block_start = d.hp_pct_at_final_spell_block_start;
  if (d.max_unblocked_gap_after_first_spell_block != null && (d.continuous_spell_block_to_death_seconds > 0 || (Array.isArray(d.spell_blocked_intervals) && d.spell_blocked_intervals.length >= 2))) {
    controls.max_unblocked_gap_after_first_spell_block = d.max_unblocked_gap_after_first_spell_block;
  }
  if (d.continuous_item_block_to_death_seconds != null && (d.continuous_item_block_to_death_seconds !== d.continuous_spell_block_to_death_seconds || (Array.isArray(d.ready_items_not_used) && d.ready_items_not_used.length > 0))) {
    controls.continuous_item_block_to_death_seconds = d.continuous_item_block_to_death_seconds;
  }
  if (d.lethal_drop != null) {
    const uDmg = d.unblocked_seconds_from_first_damage;
    const uSp = d.lethal_drop.unblocked_spell_seconds;
    const uIt = d.lethal_drop.unblocked_item_seconds;
    const differsFromFirstDmg = !uDmg || !uSp || Math.abs(uSp.max - uDmg.max) >= 0.5 || Math.abs(uSp.min - uDmg.min) >= 0.5;
    const itemDiffersFromSpell = uSp && uIt && (uIt.min !== uSp.min || uIt.max !== uSp.max);
    if (differsFromFirstDmg || itemDiffersFromSpell) controls.lethal_drop = d.lethal_drop;
  }
  if (Object.keys(controls).length) row.controls = controls;
  if (d.movement_context === null) {
    row.movement = null;
  } else if (d.movement_context && typeof d.movement_context === 'object') {
    const mc = d.movement_context;
    const movement = {};
    if (has(mc.my_closing_toward_attackers)) movement.my_closing_toward_attackers = mc.my_closing_toward_attackers;
    if (has(mc.closest_attacker_dist?.at_contact)) movement.closest_attacker_dist = mc.closest_attacker_dist.at_contact;
    if (has(mc.nearest_ally_dist?.at_contact)) movement.nearest_ally_dist = mc.nearest_ally_dist.at_contact;
    if (has(mc.contact_sample_clock)) row.movement_sample_clock = mc.contact_sample_clock;
    if (Object.keys(movement).length) row.movement = movement;
  }
  const around = pick(d, ['in_a_fight', 'traded_within_15s']);
  if (typeof d.bought_back === 'string') around.bought_back = d.bought_back;
  if (d.non_hero_death_without_enemy_hero_damage === true || d.non_hero_death_without_enemy_hero_damage === null) {
    around.non_hero_death_without_enemy_hero_damage = d.non_hero_death_without_enemy_hero_damage;
  }
  if (d.nearby_objective && typeof d.nearby_objective === 'object') around.nearby_objective = d.nearby_objective;
  if (d.observers_within_1600 != null) around.observers_within_1600 = d.observers_within_1600;
  if (d.nearest_own_observer != null) around.nearest_own_observer = d.nearest_own_observer;
  if (d.exposed_to_enemy && typeof d.exposed_to_enemy === 'object') around.exposed_to_enemy = d.exposed_to_enemy;
  if (d.nearby_fight && typeof d.nearby_fight === 'object') around.nearby_fight = pick(d.nearby_fight, ['ref', 'clock', 'relation', 'my_team_deaths', 'enemy_deaths']);
  else if (d.nearby_fight === null) around.nearby_fight = null;
  if (Array.isArray(d.other_deaths)) {
    const allies = d.other_deaths.filter((o) => o.side === 'ally').length;
    const enemiesDead = d.other_deaths.filter((o) => o.side === 'enemy').length;
    if (allies > 0 || enemiesDead > 0) around.other_deaths = { allies, enemies: enemiesDead };
  }
  if (Object.keys(around).length) row.around = around;
  const constraints = castConstraintsForDeath(d, heroSlug, opts);
  if (constraints) row.wiki_cast_constraints = constraints;
  return row;
}

/**
 * Attach `wiki_cast_constraints` onto full single-death records (`death_context { hero, index }`)
 * without mutating the underlying trace query result.
 * @param {any} full
 * @param {{ gamePatch?: string | null, wikiOpts?: object, matchHeroSlugs?: string[] | null } | string[] | null} [opts]
 */
export function attachDeathCastConstraints(full, opts = null) {
  if (!full || typeof full !== 'object' || full.error || !Array.isArray(full.deaths)) return full;
  const heroSlug = typeof full.hero === 'string' ? full.hero : null;
  return {
    ...full,
    deaths: full.deaths.map((d) => {
      const constraints = castConstraintsForDeath(d, heroSlug, opts);
      return constraints ? { ...d, wiki_cast_constraints: constraints } : d;
    }),
  };
}

/** Max death rows kept in Level-1 death_context overview so extreme 20+ death matches stay strictly < maxToolChars. */
export const MAX_DEATH_ROWS_OVERVIEW = 20;
/** Max entries kept in Level-1 most_left_unused (already ranked worst-first in deaths.js). */
export const MAX_MOST_LEFT_UNUSED_OVERVIEW = 6;

function compactDeathRowForManyDeaths(row) {
  if (!row || typeof row !== 'object') return row;
  const out = { ...row };
  delete out.my_cast_abilities;
  if (out.me && typeof out.me === 'object') {
    const { charge_items_at_death: _c, defensive_modifiers: _dm, break_modifiers: _bm, unit_states: _us, ...meRest } = out.me;
    out.me = meRest;
  }
  if (out.enemies && typeof out.enemies === 'object') {
    const { killer_casts_not_on_me: _kc, gap_closers: _gc, smoked_in_window: _sw, ...enRest } = out.enemies;
    out.enemies = enRest;
  }
  if (out.controls && typeof out.controls === 'object') {
    const { lethal_drop: _ld, max_unblocked_gap_after_first_spell_block: _ug, ...ctrlRest } = out.controls;
    out.controls = ctrlRest;
  }
  if (Array.isArray(out.damage_top) && out.damage_top.length > 2) {
    out.damage_top = out.damage_top.slice(0, 2);
  }
  return out;
}

function deathOverviewPriority(d) {
  let score = 0;
  if (Array.isArray(d?.ready_not_cast) && d.ready_not_cast.length > 0) score += 6 + d.ready_not_cast.length * 2;
  if (Array.isArray(d?.ready_items_not_used) && d.ready_items_not_used.length > 0) score += 5 + d.ready_items_not_used.length;
  if (Number.isFinite(d?.t) && d.t >= 1800) score += 5;
  if (d?.in_a_fight === false) score += 3;
  if (d?.traded_within_15s === false) score += 2;
  if (typeof d?.bought_back === 'string') score += 4;
  return score;
}

/**
 * The review model's death_context without `index`: the summary whole and each death as its decision row, with how
 * to open one in full. Anything that is not the death list (summary, gaps, resurrections) is kept as it is.
 * On extreme matches (> MAX_DEATH_ROWS_OVERVIEW deaths), retains the highest-signal deaths in chronological order
 * while keeping every summary total exact and pointing to `death_context { hero, index: n }` for omitted indices.
 * @param {any} full
 * @param {{ gamePatch?: string | null, wikiOpts?: object, matchHeroSlugs?: string[] | null } | string[] | null} [opts]
 */
export function deathOverview(full, opts = null) {
  if (!full || typeof full !== 'object' || full.error || !Array.isArray(full.deaths)) return full;
  const heroSlug = typeof full.hero === 'string' ? full.hero : null;
  let picked = full.deaths;
  const truncatedList = [];
  if (full.deaths.length > MAX_DEATH_ROWS_OVERVIEW) {
    picked = full.deaths
      .map((d, idx) => ({ d, idx, score: deathOverviewPriority(d) }))
      .sort((a, b) => b.score - a.score || b.idx - a.idx)
      .slice(0, MAX_DEATH_ROWS_OVERVIEW)
      .sort((a, b) => a.idx - b.idx)
      .map((x) => x.d);
    truncatedList.push({
      field: 'deaths',
      kept: picked.length,
      total: full.deaths.length,
    });
  }
  const unused = Array.isArray(full.most_left_unused) && full.most_left_unused.length > MAX_MOST_LEFT_UNUSED_OVERVIEW
    ? full.most_left_unused.slice(0, MAX_MOST_LEFT_UNUSED_OVERVIEW)
    : full.most_left_unused;
  if (unused !== full.most_left_unused) {
    truncatedList.push({
      field: 'most_left_unused',
      kept: unused.length,
      total: full.most_left_unused.length,
    });
  }
  const compactRows = full.deaths.length > 15;
  return {
    ...full,
    sample_rule: 'opening_sample only shows observed cooldowns. movement distances belong to movement_sample_clock. damage_top sums sources across the window.',
    ...(unused !== full.most_left_unused ? { most_left_unused: unused } : {}),
    deaths: picked.map((d) => {
      const row = deathRow(d, heroSlug, opts);
      return compactRows ? compactDeathRowForManyDeaths(row) : row;
    }),
    ...(truncatedList.length ? { truncated_list: truncatedList.length === 1 ? truncatedList[0] : truncatedList } : {}),
    open_one_in_full: 'death_context { hero, index: n } — snapshots, each enemy near, every cast, control chains',
  };
}
