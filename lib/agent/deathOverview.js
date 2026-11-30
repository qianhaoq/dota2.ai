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

/** How many of the largest damage sources a row lists. */
const TOP_DAMAGE = 3;
const DEATH_REF_HERO_RE = /^death:([a-z0-9_]+):/;

const has = (v) => v !== undefined;
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => has(o?.[k])).map((k) => [k, o[k]]));

/**
 * Digit-free wiki cast-constraint flags (`blocked_by_root`, `castable_while_stunned`) for hero
 * abilities that appear in `ready_not_cast`. Placed under `wiki_cast_constraints` (excluded from
 * `verify.js` `collectFacts` via `IGNORED_FACT_KEYS`) so root-blocked mobility spells are not
 * falsely blamed and stun-castable saves are not falsely excused.
 */
function castConstraintsForDeath(d, heroSlug = null) {
  if (!d || typeof d !== 'object') return null;
  const ready = Array.isArray(d.ready_not_cast) ? d.ready_not_cast : [];
  if (!ready.length) return null;
  const slug = heroSlug ?? (typeof d.ref === 'string' ? DEATH_REF_HERO_RE.exec(d.ref)?.[1] ?? null : null);
  if (!slug) return null;
  const wikiMech = wikiHeroAbilityMechanics(slug);
  if (!wikiMech?.abilities) return null;
  const constraints = {};
  let count = 0;
  for (const ab of ready) {
    if (typeof ab !== 'string') continue;
    const wm = wikiMech.abilities[ab];
    if (!wm) continue;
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
        wiki_patch: wikiMech.wiki_patch,
      };
      count += 1;
    }
  }
  return count ? constraints : null;
}

/** One death's decision row from its full record. */
export function deathRow(d, heroSlug = null) {
  if (!d || typeof d !== 'object') return d;
  // `t` too: verify takes a ref's evidence clock from its numeric time, not `clock` (#541 review).
  const row = pick(d, ['ref', 'n', 't', 'clock', 'killer', 'killer_kind', 'level']);
  if (typeof d.at?.region === 'string') row.place = d.at.region;
  if (typeof d.snapshots?.[0]?.me?.doing === 'string') row.doing_at_window_start = d.snapshots[0].me.doing;
  const me = pick(d, ['health_share_at_window_start', 'most_mana_in_window', 'ready_not_cast', 'off_cooldown_without_the_mana', 'moved_toward_own_fountain']);
  if (Object.keys(me).length) row.me = me;
  const enemies = pick(d, ['enemy_heroes_dealing_damage', 'first_hero_damage_dt']);
  if (Array.isArray(d.enemy_context_at_window_start)) enemies.near_at_window_start = d.enemy_context_at_window_start.map((e) => e.hero);
  if (Array.isArray(d.attackers_arrived_after_window_start)) enemies.arrived_after_window_start = d.attackers_arrived_after_window_start.map((e) => e?.hero ?? e);
  if (Array.isArray(d.enemy_active_buffs_in_window?.smokes) && d.enemy_active_buffs_in_window.smokes.length > 0) {
    enemies.smoked_in_window = d.enemy_active_buffs_in_window.smokes.map((s) => pick(s, ['hero', 'from', 'until']));
  }
  if (Array.isArray(d.enemy_ultimates_absorbed)) enemies.ultimates_absorbed = d.enemy_ultimates_absorbed.map((u) => u.ability);
  if (Array.isArray(d.attackers_casts_not_on_me) && d.killer) enemies.killer_casts_not_on_me = d.attackers_casts_not_on_me.filter((c) => c.by === d.killer).map((c) => ({ ability: c.ability, dt: c.dt }));
  else if (d.attackers_casts_not_on_me === null) enemies.killer_casts_not_on_me = null;
  if (Object.keys(enemies).length) row.enemies = enemies;
  if (Array.isArray(d.damage_taken)) row.damage_top = d.damage_taken.slice(0, TOP_DAMAGE);
  if (Array.isArray(d.my_casts) && d.my_casts.length > 0) {
    const castAbilities = [...new Set(d.my_casts.map((c) => c?.ability).filter((a) => typeof a === 'string'))];
    if (castAbilities.length > 0) row.my_cast_abilities = castAbilities;
  }
  const controls = pick(d, [
    'spell_blocked_seconds_in_window',
    'seconds_before_first_disable',
    'continuous_spell_block_to_death_seconds',
    'unblocked_seconds_from_first_damage',
    'spell_blocked_at_first_damage',
  ]);
  if (Object.keys(controls).length) row.controls = controls;
  const around = pick(d, ['in_a_fight', 'nearby_objective', 'traded_within_15s', 'bought_back', 'non_hero_death_without_enemy_hero_damage']);
  if (d.observers_within_1600 != null) around.observers_within_1600 = d.observers_within_1600;
  if (d.nearest_own_observer != null) around.nearest_own_observer = d.nearest_own_observer;
  if (d.nearby_fight && typeof d.nearby_fight === 'object') around.nearby_fight = pick(d.nearby_fight, ['ref', 'clock', 'relation', 'my_team_deaths', 'enemy_deaths']);
  else if (has(d.nearby_fight)) around.nearby_fight = d.nearby_fight;
  if (Array.isArray(d.other_deaths)) around.other_deaths = { allies: d.other_deaths.filter((o) => o.side === 'ally').length, enemies: d.other_deaths.filter((o) => o.side === 'enemy').length };
  if (Object.keys(around).length) row.around = around;
  const constraints = castConstraintsForDeath(d, heroSlug);
  if (constraints) row.wiki_cast_constraints = constraints;
  return row;
}

/**
 * Attach `wiki_cast_constraints` onto full single-death records (`death_context { hero, index }`)
 * without mutating the underlying trace query result.
 */
export function attachDeathCastConstraints(full) {
  if (!full || typeof full !== 'object' || full.error || !Array.isArray(full.deaths)) return full;
  const heroSlug = typeof full.hero === 'string' ? full.hero : null;
  return {
    ...full,
    deaths: full.deaths.map((d) => {
      const constraints = castConstraintsForDeath(d, heroSlug);
      return constraints ? { ...d, wiki_cast_constraints: constraints } : d;
    }),
  };
}

/**
 * The review model's death_context without `index`: the summary whole and each death as its decision row, with how
 * to open one in full. Anything that is not the death list (summary, gaps, resurrections) is kept as it is.
 */
export function deathOverview(full) {
  if (!full || typeof full !== 'object' || full.error || !Array.isArray(full.deaths)) return full;
  const heroSlug = typeof full.hero === 'string' ? full.hero : null;
  return {
    ...full,
    deaths: full.deaths.map((d) => deathRow(d, heroSlug)),
    open_one_in_full: 'death_context { hero, index: n } — snapshots, each enemy near, every cast, control chains',
  };
}
