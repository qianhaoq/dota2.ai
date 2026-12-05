/**
 * Shared item/ability effect facts, Valve stat readers, archived replay effect observations,
 * role/economy helpers, and killer damage-split utilities for `build_check` & `power_spikes`.
 */
import { createRequire } from 'node:module';
import { HEROES_BY_KEY } from '../../../packages/review-engine/src/staticHeroes.js';
import { netWorthGraph, realDeaths, traceClock } from '../../../packages/review-engine/src/trace/index.js';
import { ownerHeroOfName, stateAt } from '../../../packages/review-engine/src/trace/query.js';
import { buildScoreboard, heroInfo as coachHeroInfo } from '../scoreboard.js';
import { ANSWERS, ANSWER_SINCE, ANSWER_UNTIL, GAP_CLOSERS, THREAT_TAGS, archetypeOf } from '../../data/reference/knowledge.js';
import { roleFromReplay } from '../roleFromReplay.js';
import { patchData } from '../patchData.js';
import { reviewBracket } from '../../data/reference/matchupsRank.js';
import { wikiHeroDispellableSelfBuffs } from '../../data/wiki/query.js';

const require = createRequire(import.meta.url);
export const ITEM_NAMES = require('../../data/reference/data/names.json').items;
// Valve's description of each ability, from the current table: a release's snapshot keeps the flags, not the text.
export const ABILITY_TEXT = require('../../data/constants/abilities.json');
// OpenDota's hero constants by hero id: how each hero attacks (attack_type, attack_range).
export const HERO_CONST = require('../../data/constants/heroes.json');
// OpenDota's item constants: whom an item's active is cast on (target_team), which a release's snapshot does not keep.
export const ITEM_CONST = require('../../data/constants/items.json');
// What abilities and items did in archived replays (scripts/observe-effects.mjs, #508): where their modifiers landed
// and the engine's state of a hero under each. Absent → nothing observed is said.
export const OBSERVED = (() => { try { return require('../../data/reference/data/observed-effects.json'); } catch { return null; } })();
export const DMG_WORD = { P: 'physical', M: 'magical', U: 'pure' };
/** How many of the enemies who did the most to the player's deaths get their own answers. */
export const TOP_KILLERS = 2;

// By the key a replay uses for the hero, which is not always the internal slug ("queen_of_pain" for queenofpain).
export const BY_SLUG = HEROES_BY_KEY;
export const slugOf = (hero) => String(hero ?? '').trim().toLowerCase().replace(/^npc_dota_hero_/, '').replace(/[\s-]+/g, '_');
export const r2 = (n) => Math.round(n * 100) / 100;
export const itemName = (key, lang) => ITEM_NAMES[key]?.[lang] ?? ITEM_NAMES[key]?.en ?? key;
export const GAP = new Set(GAP_CLOSERS);

/** What an item answers, from the curated lists (either role's): "magic", "physical", "disable"… */
export const ANSWER_TAGS = (() => {
  const out = new Map();
  for (const [tag, byRole] of Object.entries(ANSWERS)) for (const key of [...byRole.core, ...byRole.support]) out.set(key, (out.get(key) ?? new Set()).add(tag));
  return out;
})();
export const PURPOSE_OF_TAG = {
  magic: 'answer_to_spell_damage', physical: 'answer_to_attack_damage', disable: 'answer_to_disables', silence: 'answer_to_silences',
  evasion: 'answer_to_evasion', invisibility: 'answer_to_invisibility', illusions: 'answer_to_illusions', healing: 'answer_to_healing',
};
/** Valve's item stats that say what an item protects against or adds, in words. Anything else is not read. */
export const STAT_WORDS = {
  bonus_magical_armor: 'magic_resistance_percent', bonus_spell_resist: 'magic_resistance_percent', magic_resistance: 'magic_resistance_percent',
  bonus_armor: 'armor', bonus_evasion: 'evasion_percent', bonus_health: 'health', bonus_damage: 'attack_damage', bonus_attack_speed: 'attack_speed',
  bonus_strength: 'strength', bonus_all_stats: 'all_attributes', spell_amp: 'spell_amplification_percent', bonus_movement_speed: 'movement_speed',
  bonus_agility: 'agility', bonus_intellect: 'intelligence', bonus_mana: 'mana', bonus_mana_regen: 'mana_regen', bonus_health_regen: 'health_regen',
};
/** OpenDota's primary attribute words. */
export const ATTR_WORD = { str: 'strength', agi: 'agility', int: 'intelligence', all: 'universal' };
/** What Valve's data lists for an item: its cost, the stats above, and its active or passive in Valve's own words. */
/** `items`: the item data of the game's patch (patchData). */
export function itemFacts(key, items) {
  const it = items[key];
  if (!it) return {};
  const gives = {};
  for (const a of it.attrib ?? []) { const w = STAT_WORDS[a?.key]; const v = Number(a?.value); if (w && Number.isFinite(v) && v !== 0 && gives[w] === undefined) gives[w] = v; }
  const does = (it.abilities ?? []).filter((a) => a?.title && a?.description).slice(0, 2).map((a) => ({ kind: a.type, title: a.title, valve_text: String(a.description).replace(/\s+/g, ' ').slice(0, 320) }));
  return { ...(Number.isFinite(it.cost) ? { cost: it.cost } : {}), ...(Object.keys(gives).length ? { gives } : {}), ...(does.length ? { does } : {}) };
}
/**
 * What an item is for, as far as the data says: the curated answer lists (filtered by
 * ANSWER_SINCE / ANSWER_UNTIL for the game's patch, treating an unknown patch as current),
 * a gap closer, and — from Valve's stats — magic resistance or armor. Empty when the data
 * does not classify it: that is "not classified", not "offensive".
 */
export function purposesOf(key, items, patchId = null) {
  const out = new Set();
  if (GAP.has(key)) out.add('initiation_or_gap_closer');
  const since = ANSWER_SINCE[key];
  if (!since || !Number.isInteger(patchId) || patchId >= since.patch) {
    for (const tag of ANSWER_TAGS.get(key) ?? []) {
      const until = ANSWER_UNTIL[key]?.[tag];
      if (until && !(Number.isInteger(patchId) && patchId <= until.patch)) continue;
      out.add(PURPOSE_OF_TAG[tag]);
    }
  }
  const gives = itemFacts(key, items).gives ?? {};
  if (gives.magic_resistance_percent) out.add('magic_resistance');
  if (gives.armor >= 4) out.add('armor');
  return [...out];
}
/**
 * What an item does to attack damage or to spell damage, read off Valve's data for the game's patch (its stats and
 * its active's or passive's own words), never from a list of the site's: "disarms_target" (Heaven's Halberd: "Prevents a
 * target from attacking"), "moves_a_unit" (Force Staff), "physical_immunity" (Ghost Scepter)… Empty when Valve's data
 * says none of these. #495: build_check named only the items pros lift against a hero (Eul's Scepter against Ursa),
 * and the model reached past Halberd and Force Staff for Shiva's Guard, lifted against two other enemies.
 */
/** Armor on its own is named from this much on (Lotus Orb 10, Shiva's Guard 17); a few points ride on many items. */
const ARMOR_WORTH_NAMING = 8;
const DEFENSIVE_MOVE_WAY = ['moves_a_unit', (it, text) => stat(it, 'push_length') > 0 && !/pulls? .* closer|pulls? .* together/i.test(text)];
const BREAKS_PASSIVES_WAY = ['breaks_passives', (it, text) => /applies? break|disables? (?:their )?passive/i.test(text)];
const SILENCES_WAY = ['silences_target', (it, text) => /silences? (?:the |a )?target/i.test(text)];
const ROOTS_WAY = ['roots_target', (it, text) => /\broots? (?:the |a |all )?(?:target|enemies|enemy)\b/i.test(text)];
const TRUE_STRIKE_WAY = ['true_strike', (it, text) => /pierce through evasion|provides true strike for your attacks/i.test(text)];
const REFLECTS_OR_BLOCKS_WAY = ['reflects_or_blocks_targeted_spells', (it, text) => /re-casts most targeted spells|blocks most targeted spells/i.test(text)];
const RETURNS_DAMAGE_WAY = ['returns_attack_damage', (it) => (it.attrib ?? []).some((a) => /reflection/.test(a?.key ?? ''))];
const STUNS_WAY = ['stuns_target', (it, text) => /stuns? (?:a |the )?target/i.test(text) && stat(it, 'stun_duration') > 0];
const HEXES_WAY = ['hexes_target', (it, text) => /turns? a target unit into a harmless critter/i.test(text) || stat(it, 'sheep_duration') > 0];
const REDUCES_HEALING_WAY = ['reduces_healing', (it, text) => stat(it, 'restoration_reduction') > 0 || stat(it, 'restoration_reduction_enemy') > 0 || stat(it, 'heal_reduction') > 0 || /reduces? (?:hp |health )?(?:restoration|regeneration|healing|lifesteal)/i.test(text)];
const PREVENTS_BURST_WAY = ['prevents_burst_damage', (it, text) => stat(it, 'health_threshold_pct') > 0 || /combo breaker/i.test(text)];

export const ATTACK_WAYS = [
  ['disarms_target', (it, text) => /disarm|prevents a target from attacking/i.test(text)],
  ['physical_immunity', (it, text) => /immune to physical damage/i.test(text)],
  DEFENSIVE_MOVE_WAY,
  ['makes_a_unit_invulnerable', (it) => stat(it, 'cyclone_duration') > 0],
  ['lowers_enemy_attack_speed', (it) => (it.attrib ?? []).some((a) => /aura_attack_speed/.test(a?.key ?? '') && Number(a?.value) < 0)],
  RETURNS_DAMAGE_WAY,
  ['blocks_attack_damage', (it) => stat(it, 'block_damage_melee') > 0],
  ['physical_damage_barrier', (it, text) => /physical damage barrier/i.test(text)],
  ['evasion', (it) => stat(it, 'bonus_evasion') > 0 || stat(it, 'evasion') > 0],
  ['armor', (it) => stat(it, 'bonus_armor') >= ARMOR_WORTH_NAMING],
  TRUE_STRIKE_WAY,
  REFLECTS_OR_BLOCKS_WAY,
  PREVENTS_BURST_WAY,
  SILENCES_WAY,
  ROOTS_WAY,
  STUNS_WAY,
  HEXES_WAY,
  BREAKS_PASSIVES_WAY,
  REDUCES_HEALING_WAY,
];
/** The dispel an item applies, in Valve's words ("Dispel Type: Basic Dispel", "Applies a strong dispel"): 'strong', 'basic' or null. */
export function dispelOf(text) {
  if (/strong dispel/i.test(text)) return 'strong';
  if (/basic dispel|dispels? the target/i.test(text)) return 'basic';
  return null;
}
/**
 * On whom an item's dispel lands: 'an_enemy_target' (OpenDota's target_team Enemy or Both, or Valve's "can only be
 * cast on enemy units or yourself" — Eul's), 'self_or_allies' (no target, or Friendly), or null when neither says.
 */
export function dispelTarget(key, text) {
  const team = ITEM_CONST[key]?.target_team;
  const teams = (Array.isArray(team) ? team : [team]).filter(Boolean);
  if (teams.includes('Enemy') || teams.includes('Both') || /can (?:only )?be cast on[^.]*enemy units|dispels the target/i.test(text)) return 'an_enemy_target';
  const beh = ITEM_CONST[key]?.behavior;
  if (teams.includes('Friendly') || (Array.isArray(beh) ? beh : [beh]).includes('No Target') || /applies a (basic|strong) dispel|is applied and you/i.test(text)) return 'self_or_allies';
  return null;
}
const DISPEL_WAY = ['applies_a_dispel', (it, text) => dispelOf(text) != null];
ATTACK_WAYS.push(DISPEL_WAY);
export const PHYSICAL_SPELL_WAYS = [
  ['physical_immunity', (it, text) => /immune to physical damage/i.test(text)],
  DEFENSIVE_MOVE_WAY,
  ['makes_a_unit_invulnerable', (it) => stat(it, 'cyclone_duration') > 0],
  RETURNS_DAMAGE_WAY,
  ['physical_damage_barrier', (it, text) => /physical damage barrier/i.test(text)],
  ['armor', (it) => stat(it, 'bonus_armor') >= ARMOR_WORTH_NAMING],
  REFLECTS_OR_BLOCKS_WAY,
  DISPEL_WAY,
  PREVENTS_BURST_WAY,
  SILENCES_WAY,
  ROOTS_WAY,
  STUNS_WAY,
  HEXES_WAY,
  BREAKS_PASSIVES_WAY,
  REDUCES_HEALING_WAY,
];
export const SPELL_WAYS = [
  ['spell_immunity', (it, text) => /negative effect from enemy spells has no effect|debuff immunity to (yourself|you)/i.test(text)],
  ['magic_damage_barrier', (it, text) => /magic damage barrier/i.test(text)],
  REFLECTS_OR_BLOCKS_WAY,
  ['makes_a_unit_invulnerable', (it) => stat(it, 'cyclone_duration') > 0],
  ['magic_resistance', (it) => ['bonus_magical_armor', 'bonus_spell_resist', 'magic_resistance', 'spell_reduce'].some((k) => stat(it, k) > 0)],
  RETURNS_DAMAGE_WAY,
  DISPEL_WAY,
  DEFENSIVE_MOVE_WAY,
  PREVENTS_BURST_WAY,
  SILENCES_WAY,
  ROOTS_WAY,
  STUNS_WAY,
  HEXES_WAY,
  BREAKS_PASSIVES_WAY,
  REDUCES_HEALING_WAY,
];
export const PURE_WAYS = [
  ['spell_immunity', (it, text) => /negative effect from enemy spells has no effect|debuff immunity to (yourself|you)/i.test(text)],
  REFLECTS_OR_BLOCKS_WAY,
  ['makes_a_unit_invulnerable', (it) => stat(it, 'cyclone_duration') > 0],
  RETURNS_DAMAGE_WAY,
  DISPEL_WAY,
  DEFENSIVE_MOVE_WAY,
  PREVENTS_BURST_WAY,
  SILENCES_WAY,
  ROOTS_WAY,
  STUNS_WAY,
  HEXES_WAY,
  BREAKS_PASSIVES_WAY,
  REDUCES_HEALING_WAY,
];
export const TEAM_AURA_UTILITY_ITEMS = new Set([
  'pipe', 'crimson_guard', 'assault', 'vladmir', 'guardian_greaves', 'mekansm',
  'shivas_guard', 'spirit_vessel', 'desolator', 'radiance', 'boots_of_bearing',
  'force_staff', 'caduceus', 'glimmer_cape', 'lotus_orb', 'solar_crest', 'pavise',
  'heavens_halberd', 'skypiercer',
]);
export const MAX_OTHER_ANSWERS = 36;
export function stat(it, key) { const a = (it?.attrib ?? []).find((x) => x?.key === key); const v = parseFloat(String(a?.value ?? '')); return Number.isFinite(v) ? v : null; }
export function waysOf(it, ways) {
  const text = (it?.abilities ?? []).map((a) => `${a?.title ?? ''}: ${a?.description ?? ''}`).join(' ');
  return ways.filter(([, test]) => test(it, text)).map(([w]) => w);
}
/**
 * How a hero attacks, from OpenDota's hero constants: { type: 'melee' | 'ranged', range? }, or null when the
 * constants do not hold the hero or its attack type (unknown, never a guess).
 * @param {number | string | null | undefined} heroId
 * @param {Record<string, { attack_type?: string, attack_range?: number }>} [constants]
 */
export function attackOf(heroId, constants = HERO_CONST) {
  const h = heroId == null ? null : constants?.[String(heroId)];
  const type = typeof h?.attack_type === 'string' ? h.attack_type.toLowerCase() : null;
  if (type !== 'melee' && type !== 'ranged') return null;
  return { type, ...(Number.isFinite(h.attack_range) ? { range: h.attack_range } : {}) };
}
/** Seconds without damage that end a run of an enemy's damage to the player (the trace logs damage per second). */
const CONTACT_GAP = 2;
/** How far before a death the killer's damage must reach for the death to have a run at all. */
const CONTACT_LOOKBACK = 20;
/**
 * How an enemy killed the player, death by death, from the trace's damage log (summed per second): when their last
 * unbroken run of damage on the player began (no gap over CONTACT_GAP s), how many seconds it lasted to the death,
 * their attack and ability damage in it, and the player's health when it began. Each death they were the killer of,
 * numbered as death_context numbers the player's deaths (`death`). The run is followed back to its real gap however
 * long it lasted (#504 review: a cut at the look-back would have given a made-up start). Null without a damage log; a
 * death in which they did no damage in the last CONTACT_LOOKBACK s has `contact_seconds: null` (not 0).
 */
/** The level an ability of a hero (by seat) was at, at second t, from the replay's level steps; null when not known. */
function levelAt(trace, seat, ability, t) {
  const steps = trace?.abilities?.[seat]?.[ability]?.levels;
  if (!Array.isArray(steps)) return null;
  let lv = null;
  for (const [at, l] of steps) if (at <= t) lv = l;
  return lv;
}
export function contactBeforeDeaths(trace, h, enemyKey, levelled = []) {
  if (!Array.isArray(trace?.damage) || !Array.isArray(trace?.names)) return null;
  const me = trace.names.indexOf(trace.heroes[h]?.npc);
  const enemyIdx = trace.heroes.findIndex((x) => x.key === enemyKey);
  const enemy = enemyIdx >= 0 ? trace.heroes[enemyIdx] : null;
  const them = enemy ? trace.names.indexOf(enemy.npc) : -1;
  if (me < 0 || them < 0) return null;
  const mine = realDeaths(trace).filter((d) => d[1] === me);
  return mine.map((d, i) => ({ d, n: i + 1 })).filter(({ d }) => d[2] === them || ownerHeroOfName(trace, d[2])?.hero === enemyIdx).map(({ d, n }) => {
    const t = d[0];
    const bySec = new Map();
    for (const [sec, a, target, infl, value] of trace.damage) {
      if (target !== me || sec > t) continue;
      if (a !== them && ownerHeroOfName(trace, a)?.hero !== enemyIdx) continue;
      const x = bySec.get(sec) ?? { attacks: 0, abilities: 0 };
      if (infl >= 0) x.abilities += value; else x.attacks += value;
      bySec.set(sec, x);
    }
    const secs = [...bySec.keys()].sort((a, b) => a - b);
    // Damage of theirs only long before (an earlier fight): no run that ended in this death.
    if (!secs.length || secs[secs.length - 1] < Math.floor(t) - CONTACT_LOOKBACK) return { death: n, clock: traceClock(t), contact_seconds: null };
    let start = secs[secs.length - 1];
    for (let k = secs.length - 2; k >= 0 && start - secs[k] <= CONTACT_GAP; k -= 1) start = secs[k];
    let attacks = 0; let abilities = 0;
    for (const sec of secs) if (sec >= start) { attacks += bySec.get(sec).attacks; abilities += bySec.get(sec).abilities; }
    // Their attack damage to the player in each second of the run, first to last (0 for a second inside the run with
    // none): whether each second hurt more than the one before is the model's to read (a passive stacking per hit,
    // a buff adding attack speed) — the replay sums damage per second and does not hold the stacks.
    const attackBySecond = [];
    for (let sec = start; sec <= Math.floor(t); sec += 1) attackBySecond.push(Math.round(bySec.get(sec)?.attacks ?? 0));
    const s = stateAt(trace, h, start);
    // What they cast in the 15 s before it, on anything (their own buffs included: Overpower, Enrage).
    const theirCasts = Array.isArray(trace.casts) ? trace.casts.filter((c) => c[1] === them && c[0] >= t - 15 && c[0] <= t)
      .map((c) => ({ ability: trace.names[c[2]], dt: Math.round((c[0] - t) * 10) / 10, target: c[3] === them ? 'self' : c[3] < 0 ? 'none' : c[3] === me ? 'me' : trace.heroes.find((x) => x.npc === trace.names[c[3]])?.key ?? 'other' })) : null;
    return {
      death: n, clock: traceClock(t), began: traceClock(start),
      ...(theirCasts ? { their_casts_in_the_15s_before: theirCasts } : {}),
      contact_seconds: Math.max(1, Math.round((t - start) * 10) / 10),
      their_attack_damage: Math.round(attacks), their_ability_damage: Math.round(abilities),
      their_attack_damage_by_second: attackBySecond,
      // The level of each of their abilities whose numbers change by level, at the death (their_abilities.values).
      ...(() => {
        const seat = trace.heroes.findIndex((x) => x.key === enemyKey);
        const lv = Object.fromEntries(levelled.map((k) => [k, levelAt(trace, seat, k, t)]).filter(([, l]) => l != null && l > 0));
        return Object.keys(lv).length ? { their_levels: lv } : {};
      })(),
      ...(s && Number.isFinite(s.hp) ? { my_hp_when_it_began: s.hp, my_max_hp: s.max_hp } : {}),
    };
  });
}
/** A state counts as what a hero under a modifier is when at least this share of its samples had it (a sample can trail the engine by a tick at either end). */
const STATE_SHARE = 0.9;
/** Fewer state samples than this under a modifier say nothing about it. */
const MIN_STATE_SAMPLES = 8;
/**
 * The modifiers a source (`ability:<key>` or `item:<key>`) put on heroes in the observed replays, the main one first:
 * the one named exactly after it (`modifier_<key>`), else every one named after it.
 */
function observedModifiers(source, observed) {
  const mods = observed?.sources?.[source]?.modifiers;
  if (!mods) return [];
  const key = source.split(':')[1];
  const exact = mods[`modifier_${key}`];
  return exact ? [[`modifier_${key}`, exact]] : Object.entries(mods);
}
/**
 * Where an ability's effect sat in the observed replays: 'on_them' (only ever on the caster or the caster's allies),
 * 'on_the_player' (only ever on enemy heroes), with how many times and in how many games. Null when it was never seen
 * on a hero, or seen on both sides (Ghost Shroud: on Necrophos and, as an aura, on his enemies) — not placed.
 */
export function observedPlacement(abilityKey, observed = OBSERVED) {
  const mods = observedModifiers(`ability:${abilityKey}`, observed);
  let mine = 0; let theirs = 0; let games = 0;
  for (const [, m] of mods) { mine += (m.self ?? 0) + (m.ally_hero ?? 0); theirs += m.enemy_hero ?? 0; games = Math.max(games, m.games ?? 0); }
  if (mine > 0 && theirs === 0) return { sits: 'on_them', seen: mine, games };
  if (theirs > 0 && mine === 0) return { sits: 'on_the_player', seen: theirs, games };
  return null;
}
/**
 * The engine's state of a hero while an item's effect was on it, in the observed replays: each state at least
 * STATE_SHARE of the samples had (stunned, disarmed, invulnerable…), the samples (a debuff-immune target's are not
 * among them), games, and how often it was put on an enemy hero. Null without enough samples or with no such state.
 */
export function observedTargetState(itemKey, observed = OBSERVED) {
  const best = observedModifiers(`item:${itemKey}`, observed).filter(([, m]) => (m.target_state?.samples ?? 0) >= MIN_STATE_SAMPLES)
    .sort((a, b) => b[1].target_state.samples - a[1].target_state.samples)[0];
  if (!best) return null;
  const [modifier, m] = best;
  const n = m.target_state.samples;
  const states = Object.entries(m.target_state).filter(([k, v]) => k !== 'samples' && k !== 'samples_while_debuff_immune' && v / n >= STATE_SHARE).map(([k]) => k).sort();
  void modifier;
  // Nothing stood out (a slow, a mute the extract has no flag for): no states to say, so nothing is said.
  if (!states.length) return null;
  return { states, samples: n, games: m.games ?? null, ...(m.enemy_hero > 0 ? { on_enemy_heroes: m.enemy_hero } : {}) };
}
/**
 * How often an item's effect was seen taking an ability's modifier off a hero it landed on, landing on one of `sides`
 * (`enemy_hero`, or `self` / `ally_hero`), in the observed replays: { removed, games }, or null when never seen.
 */
export function observedRemoval(itemKey, abilityKey, sides, observed = OBSERVED) {
  const removals = observed?.removals?.[`item:${itemKey}`];
  const mods = observed?.sources?.[`ability:${abilityKey}`]?.modifiers;
  if (!removals || !mods) return null;
  // The data counts games per removed modifier, over every side: the games of this side alone are known only when all
  // of that modifier's removals were on it (#510 review: Plasma Field off an enemy once, games 2) — otherwise null.
  // Several of its modifiers removed: the games they were in may overlap, which the counts do not say — null.
  let removed = 0; let games = null; let contributing = 0; let gamesKnown = true;
  for (const name of Object.keys(mods)) {
    const r = removals[name];
    if (!r) continue;
    const n = sides.reduce((x, s) => x + (r.on?.[s] ?? 0), 0);
    if (n === 0) continue;
    removed += n; contributing += 1;
    if (n === r.removed && Number.isFinite(r.games)) games = r.games; else gamesKnown = false;
  }
  return removed > 0 ? { removed, games: gamesKnown && contributing === 1 ? games : null } : null;
}
/**
 * The enemy's abilities an item's dispel removes, as two facts both required: Valve marks the ability removable by that
 * dispel (`dispel`: basic, or strong too for a strong dispel), and the item was seen, in the observed replays, removing
 * that ability's modifier as it landed on that side (cast on an enemy, or on the player and allies). A removal at the
 * same instant alone can be an expiry or another effect (#510 review: Berserker's Call, which Valve marks
 * undispellable, "removed" by Black King Bar). [{ name, removed, games }]; [] when this item was seen removing
 * modifiers and none of these; null when that is not known.
 * @param {string} itemKey
 * @param {'an_enemy_target' | 'self_or_allies' | null} on
 * @param {'basic' | 'strong' | null} dispel
 * @param {{ id: string, en?: string, zh?: string, dispel?: string }[] | null} kit  the enemy's abilities (patchData heroAbilities)
 */
export function effectsRemovedBy(itemKey, on, dispel, kit, lang = 'en', observed = OBSERVED) {
  const side = on === 'an_enemy_target' ? ['enemy_hero'] : on === 'self_or_allies' ? ['self', 'ally_hero'] : null;
  // Unknown, not "none" (#510 review): no landing side, no dispel, no kit, no observations, or this item never seen
  // removing anything in them — null. [] only when this item's removals were seen and none is one of these abilities.
  if (!side || !dispel || !Array.isArray(kit) || !observed?.removals?.[`item:${itemKey}`]) return null;
  return kit.filter((a) => a.dispel === 'basic' || (dispel === 'strong' && a.dispel === 'strong'))
    .map((a) => ({ a, r: observedRemoval(itemKey, a.id, side, observed) })).filter(({ r }) => r)
    .map(({ a, r }) => ({ name: a[lang] ?? a.en, removed: r.removed, games: r.games }));
}
/**
 * Enemy self/ally buffs removable by an enemy-targeted dispel item, requiring BOTH:
 * - this game patch's Valve ability table (`kit`) marks the ability removable by `dispel`, AND
 * - `wiki.dota2.com.cn` per-modifier tags (`wikiHeroDispellableSelfBuffs`) mark a friendly/self BUFF
 *   of that ability as basic/strong dispellable (excluding enemy-only debuffs, death-only/undispellable
 *   buffs, and debuff-immunity buffs unless the item pierces debuff immunity).
 * Kept separate from strictly replay-observed `their_effects_it_removes` (#510).
 * Returns `null` when Wiki or Valve data is unavailable (`Unknown != false`), `[]` when known with no matches.
 * @param {string} heroSlug
 * @param {'an_enemy_target' | 'self_or_allies' | null} on
 * @param {'basic' | 'strong' | null} dispel
 * @param {{ id: string, en?: string, zh?: string, dispel?: string }[] | null} kit
 * @param {Record<string, number> | null} [castsMap]
 * @param {string} [lang]
 * @param {Record<string, any> | undefined} [wikiOpts]
 * @param {boolean} [piercesDebuffImmunity]
 */
export function dispellableEnemyBuffsBy(heroSlug, on, dispel, kit, castsMap = null, lang = 'en', wikiOpts = undefined, piercesDebuffImmunity = false) {
  if (on !== 'an_enemy_target' || (dispel !== 'basic' && dispel !== 'strong') || !Array.isArray(kit)) return null;
  const wiki = wikiHeroDispellableSelfBuffs(heroSlug, wikiOpts);
  if (!wiki?.abilities) return null;
  const ofKills = castsMap && typeof castsMap.of_kills === 'number' ? castsMap.of_kills : null;
  return kit
    .filter((a) => {
      const valveOk = a.dispel === 'basic' || (dispel === 'strong' && a.dispel === 'strong');
      if (!valveOk) return false;
      const wb = wiki.abilities[a.id];
      if (!wb) return false;
      if (wb.grants_debuff_immunity && !piercesDebuffImmunity) return false;
      return wb.dispelled_by === 'basic' || (dispel === 'strong' && wb.dispelled_by === 'strong');
    })
    .map((a) => {
      const name = a[lang] ?? a.en;
      const wb = wiki.abilities[a.id];
      const castCount = castsMap && typeof castsMap[name] === 'number' ? castsMap[name] : null;
      return {
        ability: a.id,
        name,
        dispelled_by: a.dispel === 'basic' && wb.dispelled_by === 'basic' ? 'basic' : 'strong',
        ...(castCount != null && ofKills != null ? { cast_in_kills: castCount, of_kills: ofKills } : {}),
      };
    });
}
/**
 * What the observed replays add to an item's `how`, beside what Valve's data says: put on enemy heroes, its target was
 * stunned or hexed (cannot move, attack or cast: `target_cannot_act`) or disarmed (`disarms_target`); and it was seen
 * removing this enemy's own effects (`removes_their_buffs`). A model reading `how` found Halberd's "disarms_target" and
 * skipped Eul's, whose Valve-derived ways were "makes_a_unit_invulnerable, applies_a_dispel" — a save, as it reads —
 * though Eul's on Ursa stuns him and took Overpower off him every time it was seen (#512 follow-up).
 */
export function observedWays(rel) {
  const out = [];
  const st = rel?.observed_on_its_target;
  if (st?.on_enemy_heroes > 0) {
    if (st.states.includes('stunned') || st.states.includes('hexed')) out.push('target_cannot_act');
    if (st.states.includes('disarmed')) out.push('disarms_target');
  }
  if (rel?.dispel_lands_on === 'an_enemy_target' && Array.isArray(rel.their_effects_it_removes) && rel.their_effects_it_removes.length) out.push('removes_their_buffs');
  return out;
}
/**
 * Pure damage-stopping ways (lockdown, disarm, physical/spell immunity, invulnerability, enemy buff dispel):
 * these belong in `stop_it`. Kit-specific active counters (barriers, Aeon Disk, Blade Mail, Crimson Guard,
 * Lotus/Linken's, Break, True Strike, Anti-Heal, Silence, Root, AS slow, self-dispel) remain in `other_answers`
 * in full mode and are promoted into brief `kit_counter_items` when relevant to the killer's compiled kit,
 * keeping raw passive stats (armor, evasion, magic_resistance) out of both brief counter lists.
 */
export const STOPPING_WAYS = new Set([
  'target_cannot_act',
  'disarms_target',
  'physical_immunity',
  'makes_a_unit_invulnerable',
  'removes_their_buffs',
  'spell_immunity',
]);
export const KIT_COUNTER_BASE_WAYS = new Set([
  'prevents_burst_damage',
  'magic_damage_barrier',
  'physical_damage_barrier',
  'blocks_attack_damage',
  'returns_attack_damage',
]);
export const ALL_ACTIVE_COUNTER_WAYS = new Set([
  ...STOPPING_WAYS,
  ...KIT_COUNTER_BASE_WAYS,
  'applies_a_dispel',
  'reflects_or_blocks_targeted_spells',
  'silences_target',
  'roots_target',
  'breaks_passives',
  'reduces_healing',
  'true_strike',
  'lowers_enemy_attack_speed',
]);
/**
 * Of an enemy's kills of the player (contactBeforeDeaths), in how many each of their abilities was cast in the 15 s
 * before: { name: count }, with `of_kills`. Null when the kills carry no cast list (no casts in the trace).
 */
export function castsInKills(kills, kit, lang = 'en') {
  if (!Array.isArray(kills) || !kills.length || kills.some((k) => !Array.isArray(k.their_casts_in_the_15s_before) && k.contact_seconds != null)) return null;
  const withCasts = kills.filter((k) => Array.isArray(k.their_casts_in_the_15s_before));
  if (!withCasts.length) return null;
  const nameOf = (id) => { const a = (kit ?? []).find((x) => x.id === id); return a ? a[lang] ?? a.en : id; };
  const count = {};
  for (const k of withCasts) for (const id of new Set(k.their_casts_in_the_15s_before.map((c) => c.ability))) count[nameOf(id)] = (count[nameOf(id)] ?? 0) + 1;
  return { ...Object.fromEntries(Object.entries(count).sort((a, b) => b[1] - a[1])), of_kills: withCasts.length };
}
/** How long an item's effect lasts, from Valve's stats: a disarm, a cyclone, ghost or ethereal form, or combo breaker. Null when not stated. */
export function lastsSeconds(it, how) {
  if (how.includes('disarms_target')) return stat(it, 'disarm_melee') ?? stat(it, 'disarm_range') ?? stat(it, 'duration');
  if (how.includes('makes_a_unit_invulnerable')) return stat(it, 'cyclone_duration');
  if (how.includes('target_cannot_act')) return stat(it, 'sheep_duration') ?? stat(it, 'stun_duration') ?? stat(it, 'duration');
  if (how.includes('physical_immunity')) return stat(it, 'duration');
  if (how.includes('prevents_burst_damage')) return stat(it, 'buff_duration');
  return null;
}

/**
 * Split one enemy hero's ability damage in the player's real death windows by Valve's `dmg` flag
 * (`P` physical / `M` magical / `U` pure; abilities/items lacking a flag stay `unknown`).
 */
export function enemyAbilityDamageSplit(trace, seatIndex, enemyKey, kitList) {
  if (!Array.isArray(trace?.damage) || !Array.isArray(trace?.names) || !Array.isArray(kitList)) return null;
  const me = trace.names.indexOf(trace.heroes[seatIndex]?.npc);
  const enemyIdx = trace.heroes.findIndex((x) => x.key === enemyKey);
  const enemy = enemyIdx >= 0 ? trace.heroes[enemyIdx] : null;
  const them = enemy ? trace.names.indexOf(enemy.npc) : -1;
  if (me < 0 || them < 0) return null;
  const dmgByAbility = new Map(kitList.map((a) => [a.id, a.dmg]));
  const mine = realDeaths(trace).filter((d) => d[1] === me);
  if (!mine.length) return null;
  const buckets = { physical: 0, magical: 0, pure: 0, unknown: 0 };
  for (const d of mine) {
    const t = d[0];
    const from = Math.floor(t - 12);
    for (const [sec, a, target, infl, value] of trace.damage) {
      if (target !== me || sec < from || sec > t || infl < 0) continue;
      if (a !== them && ownerHeroOfName(trace, a)?.hero !== enemyIdx) continue;
      const kind = dmgByAbility.get(trace.names[infl]);
      if (kind === 'P') buckets.physical += value;
      else if (kind === 'M') buckets.magical += value;
      else if (kind === 'U') buckets.pure += value;
      else buckets.unknown += value;
    }
  }
  const sum = buckets.physical + buckets.magical + buckets.pure + buckets.unknown;
  if (sum <= 0) return null;
  const knownSum = buckets.physical + buckets.magical + buckets.pure;
  let dominant = 'unknown';
  if (knownSum > 0) {
    if (buckets.physical >= buckets.magical && buckets.physical >= buckets.pure && buckets.physical / sum >= 0.5) dominant = 'physical';
    else if (buckets.pure >= buckets.magical && buckets.pure >= buckets.physical && buckets.pure / sum >= 0.5) dominant = 'pure';
    else if (buckets.magical >= buckets.physical && buckets.magical >= buckets.pure && buckets.magical / sum >= 0.5) dominant = 'magical';
    else dominant = 'mixed';
  }
  return {
    dominant,
    shares: {
      physical: r2(buckets.physical / sum),
      magical: r2(buckets.magical / sum),
      pure: r2(buckets.pure / sum),
      ...(buckets.unknown > 0 ? { unknown: r2(buckets.unknown / sum) } : {}),
    },
  };
}
/** The player's hero for an item choice: primary attribute, attack, and deaths with a spell off cooldown but no mana. */
export function myHeroFacts(heroId, deaths) {
  const h = HERO_CONST[String(heroId)];
  const attr = ATTR_WORD[h?.primary_attr] ?? null;
  // Only a death whose mana the trace shows (most_mana_in_window) can say it was short of it: an older trace without
  // mana samples is unknown (null), never "no death was short of mana" (#504 review).
  const list = Array.isArray(deaths?.deaths) ? deaths.deaths : [];
  const known = list.filter((d) => Number.isFinite(d?.most_mana_in_window));
  const short = known.filter((d) => Array.isArray(d.off_cooldown_without_the_mana) && d.off_cooldown_without_the_mana.length > 0);
  return {
    primary_attribute: attr, attack: attackOf(heroId),
    deaths_with_a_spell_off_cooldown_but_short_of_mana: known.length ? short.length : null,
    ...(known.length ? { of_deaths_with_mana_known: known.length } : {}),
    ...(short.length ? { at: short.map((d) => d.clock) } : {}),
  };
}
/** At most this many shop items per enemy, cheapest first. */
export const MAX_ITEMS_ON_THEIR_DAMAGE = 18;

/**
 * The player's role and how the hero is played in this game:
 * 1. OpenDota parsed lanes (`match_record_lanes`) when the match record has full 1–5 lane roles;
 * 2. Replay-based 1–5 inference (`roleFromReplay`: lanes from 1:00–10:00 positions + 0–10m farm, or
 *    replay lanes + scoreboard on legacy traces without creep_kills/gold);
 * 3. Unparsed scoreboard GPM rank (`scoreboard_farm`) only when replay positions are missing;
 * 4. Null (unknown, with `gaps`) when neither match nor replay can settle it.
 */
export function roleOf(match, hero, trace = null, seatKey = null) {
  let coachRole = null;
  let coachHero = null;
  let patch = Number.isInteger(match?.patch) ? match.patch : null;
  let bracket = null;
  if (match) {
    try {
      const board = buildScoreboard(match);
      const me = board.players.find((p) => p.hero?.id === hero.id);
      coachHero = me?.hero ?? null;
      coachRole = me?.role ?? null;
      bracket = me ? reviewBracket(board.players, me)?.key ?? null : null;
    } catch { /* fall through to replay inference */ }
  }
  if (coachRole?.source === 'lanes' && coachRole.kind) {
    return {
      kind: coachRole.kind,
      pos: Number.isInteger(coachRole.pos) ? coachRole.pos : null,
      archetype: coachHero ? archetypeOf(coachHero, coachRole) : archetypeOf(coachHeroInfo(hero.id), coachRole),
      patch,
      bracket,
      source: 'match_record_lanes',
      gaps: [],
    };
  }
  const rep = trace && seatKey ? roleFromReplay(trace, seatKey, match) : { pos: null, kind: null, source: null, gaps: [] };
  if (rep.kind) {
    const meta = coachHero ?? coachHeroInfo(hero.id);
    return {
      kind: rep.kind,
      pos: rep.pos,
      archetype: archetypeOf(meta, { kind: rep.kind, pos: rep.pos }),
      patch,
      bracket,
      source: rep.source,
      gaps: [],
    };
  }
  if (coachRole?.kind) {
    return {
      kind: coachRole.kind,
      pos: Number.isInteger(coachRole.pos) ? coachRole.pos : null,
      archetype: coachHero ? archetypeOf(coachHero, coachRole) : archetypeOf(coachHeroInfo(hero.id), coachRole),
      patch,
      bracket,
      source: 'scoreboard_farm',
      gaps: [],
    };
  }
  return { kind: null, pos: null, archetype: null, patch, bracket, source: null, gaps: rep.gaps };
}

/**
 * The player's economy in this game, from the match record or the replay trace (null when neither has it).
 * Used to give candidate items an honest `estimated_minutes_of_my_farm` so poor supports are not told to
 * buy core-priced items without seeing the gold cost in minutes of their own income.
 */
export function economyOf(trace, seatIndex, hero, match) {
  const fort = (trace.buildings ?? []).find((b) => /_fort$/.test(trace.names?.[b[1]] ?? ''));
  const durationSec = Number.isFinite(match?.duration) && match.duration > 0
    ? match.duration
    : fort ? fort[0] : (Number.isFinite(trace.t0) && trace.n > 0 ? trace.t0 + trace.n - 1 : null);
  const durationMin = durationSec && durationSec > 0 ? durationSec / 60 : null;
  const nx = trace.names?.indexOf(trace.heroes[seatIndex].npc) ?? -1;
  const logGoldBefore = (minLimit) => {
    if (!Array.isArray(trace.gold) || nx < 0) return null;
    let sum = 0;
    for (const g of trace.gold) if (g[1] === nx && g[0] < minLimit && g[2] !== 6 && !(g[2] === 0 && g[0] < 0) && g[3] > 0) sum += g[3];
    return sum;
  };
  const nwArr = Array.isArray(trace.net_worth?.[seatIndex]) && trace.net_worth[seatIndex].length ? trace.net_worth[seatIndex] : null;
  const nwGraph = netWorthGraph(trace);
  const nwAt20 = nwGraph && nwGraph[seatIndex].length > 20 && Number.isFinite(nwGraph[seatIndex][20]) ? Math.round(nwGraph[seatIndex][20]) : null;
  const p = Array.isArray(match?.players) ? match.players.find((x) => x && x.hero_id === hero.id) : null;
  if (p && Number.isFinite(p.gold_per_min) && p.gold_per_min > 0) {
    let gold20 = null;
    let gold20Source = null;
    if (Array.isArray(p.gold_t) && Number.isFinite(p.gold_t[20])) {
      gold20 = Math.round(p.gold_t[20]);
      gold20Source = 'match_record';
    } else if (durationMin && durationMin >= 20) {
      const log20 = logGoldBefore(20);
      if (log20 != null) {
        gold20 = Math.round(log20);
        gold20Source = 'replay_gold_log';
      }
    }
    return {
      source: 'match_record',
      gold_per_min: Math.round(p.gold_per_min),
      net_worth: Number.isFinite(p.net_worth) ? Math.round(p.net_worth) : null,
      gold_at_20_00: gold20,
      ...(gold20Source ? { gold_at_20_00_source: gold20Source } : {}),
      ...(gold20 == null && nwAt20 != null ? { net_worth_at_20_00: nwAt20 } : {}),
    };
  }
  if (Array.isArray(trace.gold) && durationMin && nx >= 0) {
    const earned = logGoldBefore(Infinity);
    if (earned != null && earned > 0) {
      const gold20 = durationMin >= 20 ? Math.round(logGoldBefore(20) ?? 0) : null;
      return {
        source: 'replay_gold_log',
        gold_per_min: Math.round(earned / durationMin),
        gold_earned_in_log: Math.round(earned),
        gold_at_20_00: gold20,
        ...(gold20 != null ? { gold_at_20_00_source: 'replay_gold_log' } : {}),
      };
    }
  }
  if (nwArr) {
    const endNw = nwArr.at(-1);
    if (Number.isFinite(endNw) && endNw > 0) {
      // Net worth is retained wealth, not total income: preserve it, but keep GPM and farm-time estimates unknown (Codex P1 on #465).
      return {
        source: 'replay_net_worth',
        gold_per_min: null,
        net_worth: Math.round(endNw),
        ...(nwAt20 != null ? { net_worth_at_20_00: nwAt20 } : {}),
      };
    }
  }
  return null;
}
/** Which patch the numbers are from, and — when that is not the game's own — why, for the gaps. */
export const dataPatch = (pd) => ({ data_patch: pd.name, ...(pd.hotfix ? { data_hotfix: pd.hotfix.slice(0, 10) } : {}), ...(pd.how ? { patch_known_from: pd.how } : {}) });
export const patchGap = (pd) => (pd.exact ? [] : [{ topic: 'item_and_ability_data_of_this_game_patch', reason: `${pd.reason}; ${pd.name} data used` }]);
export const curatedTraits = (slug) => Object.entries(THREAT_TAGS).filter(([, list]) => list.includes(slug)).map(([tag]) => tag);

export const partsOf = (key, items, seen = new Set()) => { for (const c of items[key]?.components ?? []) if (!seen.has(c)) { seen.add(c); partsOf(c, items, seen); } return seen; };
/**
 * For items in the order they were first held: what each cost on top of the listed items it was built from, or
 * null when it was built from none of them. A part is used up by the item built from it: Kaya, then Meteor
 * Hammer, then Starforge is the Starforge's price less the Meteor Hammer's (the Kaya went into the Meteor
 * Hammer), and a Soul Booster that went into a Bloodstone is not there to make an Octarine Core cheaper — the
 * timeline keeps one first-held time per item, so a second copy bought later is paid for in full here.
 * @param {string[]} keys
 * @returns {(number | null)[]}
 */
export function goldOnTop(keys, items = patchData(null).items) {
  const free = new Set();
  return keys.map((key) => {
    const cost = items[key]?.cost;
    const used = [...partsOf(key, items)].filter((k) => free.has(k));
    for (const k of used) free.delete(k);
    free.add(key);
    const already = used.reduce((a, k) => a + (items[k]?.cost ?? 0), 0);
    return already && Number.isFinite(cost) ? Math.max(0, cost - already) : null;
  });
}
