/**
 * Situation tools for the review agent: what the player was up against, and
 * what their own choices answered — so the review reads the game before it
 * judges it, and its advice names an item or a moment instead of a virtue.
 *
 * - build_check: where the damage in the player's deaths came from (whose
 *   attacks, whose spells), what each big item the player bought is for
 *   (the site's curated answer lists plus the stats Valve lists for it —
 *   never "offensive" or "defensive" from memory), the gold put into each
 *   purpose, for the enemies who killed them most what their abilities do
 *   (Valve's text) and what pros build against them, and the hero's most-built professional items next
 *   to when the player had them and when the enemies had their gap closers.
 *
 * - power_spikes: when each side became strong — the levels 6 / 12 / 18 and
 *   the big items of the player and of every enemy, the levels at 10:00,
 *   20:00 and 30:00, how often each enemy killed the player before and after
 *   each of that enemy's items, and how the player's hero usually fares
 *   against each enemy hero (public games of the bracket, professional games).
 *
 * Both are pure functions of the replay trace and the repository's data
 * snapshots. What the data does not say is left out or listed under gaps:
 * an item the lists do not classify has no purpose here, not a guessed one.
 */
import { createRequire } from 'node:module';
import { HEROES_BY_KEY } from '../../packages/review-engine/src/staticHeroes.js';
import { deathContext, itemTimeline, netWorthGraph, realDeaths, traceClock } from '../../packages/review-engine/src/trace/index.js';
import { stateAt, ownerHeroOfName } from '../../packages/review-engine/src/trace/query.js';
import { normalizeUiLang } from '../aiLanguage.js';
import { buildScoreboard, gameModeOf, heroInfo as coachHeroInfo } from './scoreboard.js';
import { ALWAYS_KEY_ITEMS, ANSWERS, ANSWER_SINCE, ANSWER_UNTIL, GAP_CLOSERS, KEY_ITEM_MIN_COST, THREAT_TAGS, archetypeOf } from '../data/reference/knowledge.js';
import { roleFromReplay } from './roleFromReplay.js';
import { isBigItemIn, patchData, patchForGame } from './patchData.js';
import { MIN_FEW_GAMES, proItemsFor } from './proItems.js';
import { ITEM_VS_SOURCE, MATCHUP_SOURCE, heroVs, itemLifts } from '../data/reference/matchups.js';
import { BRACKET_LABEL, RANK_SOURCE, heroVsRank, reviewBracket } from '../data/reference/matchupsRank.js';
import { ROLE_GROUP_LABEL, bracketItemsFor } from '../data/reference/bracketItems.js';
import { wikiHeroAbilityMechanics, wikiHeroDispellableSelfBuffs } from '../data/wiki/query.js';
import { briefItemImpact, itemImpact } from './itemImpact.js';
import { kbCountersForHero, kbHero, kbItem, kbMeta, kbPatchCompatibility } from '../data/kb/query.js';

const require = createRequire(import.meta.url);
const ITEM_NAMES = require('../data/reference/data/names.json').items;
// Valve's description of each ability, from the current table: a release's snapshot keeps the flags, not the text.
const ABILITY_TEXT = require('../data/constants/abilities.json');
// OpenDota's hero constants by hero id: how each hero attacks (attack_type, attack_range).
const HERO_CONST = require('../data/constants/heroes.json');
// OpenDota's item constants: whom an item's active is cast on (target_team), which a release's snapshot does not keep.
const ITEM_CONST = require('../data/constants/items.json');
// What abilities and items did in archived replays (scripts/observe-effects.mjs, #508): where their modifiers landed
// and the engine's state of a hero under each. Absent → nothing observed is said.
const OBSERVED = (() => { try { return require('../data/reference/data/observed-effects.json'); } catch { return null; } })();
const DMG_WORD = { P: 'physical', M: 'magical', U: 'pure' };
/** How many of the enemies who did the most to the player's deaths get their own answers. */
const TOP_KILLERS = 2;

// By the key a replay uses for the hero, which is not always the internal slug ("queen_of_pain" for queenofpain).
const BY_SLUG = HEROES_BY_KEY;
const slugOf = (hero) => String(hero ?? '').trim().toLowerCase().replace(/^npc_dota_hero_/, '').replace(/[\s-]+/g, '_');
const r2 = (n) => Math.round(n * 100) / 100;
const itemName = (key, lang) => ITEM_NAMES[key]?.[lang] ?? ITEM_NAMES[key]?.en ?? key;
const GAP = new Set(GAP_CLOSERS);

/** What an item answers, from the curated lists (either role's): "magic", "physical", "disable"… */
const ANSWER_TAGS = (() => {
  const out = new Map();
  for (const [tag, byRole] of Object.entries(ANSWERS)) for (const key of [...byRole.core, ...byRole.support]) out.set(key, (out.get(key) ?? new Set()).add(tag));
  return out;
})();
const PURPOSE_OF_TAG = {
  magic: 'answer_to_spell_damage', physical: 'answer_to_attack_damage', disable: 'answer_to_disables', silence: 'answer_to_silences',
  evasion: 'answer_to_evasion', invisibility: 'answer_to_invisibility', illusions: 'answer_to_illusions', healing: 'answer_to_healing',
};
/** Valve's item stats that say what an item protects against or adds, in words. Anything else is not read. */
const STAT_WORDS = {
  bonus_magical_armor: 'magic_resistance_percent', bonus_spell_resist: 'magic_resistance_percent', magic_resistance: 'magic_resistance_percent',
  bonus_armor: 'armor', bonus_evasion: 'evasion_percent', bonus_health: 'health', bonus_damage: 'attack_damage', bonus_attack_speed: 'attack_speed',
  bonus_strength: 'strength', bonus_all_stats: 'all_attributes', spell_amp: 'spell_amplification_percent', bonus_movement_speed: 'movement_speed',
  bonus_agility: 'agility', bonus_intellect: 'intelligence', bonus_mana: 'mana', bonus_mana_regen: 'mana_regen', bonus_health_regen: 'health_regen',
};
/** OpenDota's primary attribute words. */
const ATTR_WORD = { str: 'strength', agi: 'agility', int: 'intelligence', all: 'universal' };
/** What Valve's data lists for an item: its cost, the stats above, and its active or passive in Valve's own words. */
/** `items`: the item data of the game's patch (patchData). */
function itemFacts(key, items) {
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
function purposesOf(key, items, patchId = null) {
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

const ATTACK_WAYS = [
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
function dispelOf(text) {
  if (/strong dispel/i.test(text)) return 'strong';
  if (/basic dispel|dispels? the target/i.test(text)) return 'basic';
  return null;
}
/**
 * On whom an item's dispel lands: 'an_enemy_target' (OpenDota's target_team Enemy or Both, or Valve's "can only be
 * cast on enemy units or yourself" — Eul's), 'self_or_allies' (no target, or Friendly), or null when neither says.
 */
function dispelTarget(key, text) {
  const team = ITEM_CONST[key]?.target_team;
  const teams = (Array.isArray(team) ? team : [team]).filter(Boolean);
  if (teams.includes('Enemy') || teams.includes('Both') || /can (?:only )?be cast on[^.]*enemy units|dispels the target/i.test(text)) return 'an_enemy_target';
  const beh = ITEM_CONST[key]?.behavior;
  if (teams.includes('Friendly') || (Array.isArray(beh) ? beh : [beh]).includes('No Target') || /applies a (basic|strong) dispel|is applied and you/i.test(text)) return 'self_or_allies';
  return null;
}
const DISPEL_WAY = ['applies_a_dispel', (it, text) => dispelOf(text) != null];
ATTACK_WAYS.push(DISPEL_WAY);
const PHYSICAL_SPELL_WAYS = [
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
const SPELL_WAYS = [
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
const PURE_WAYS = [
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
const TEAM_AURA_UTILITY_ITEMS = new Set([
  'pipe', 'crimson_guard', 'assault', 'vladmir', 'guardian_greaves', 'mekansm',
  'shivas_guard', 'spirit_vessel', 'desolator', 'radiance', 'boots_of_bearing',
  'force_staff', 'caduceus', 'glimmer_cape', 'lotus_orb', 'solar_crest', 'pavise',
  'heavens_halberd', 'skypiercer',
]);
const MAX_OTHER_ANSWERS = 36;
function stat(it, key) { const a = (it?.attrib ?? []).find((x) => x?.key === key); const v = parseFloat(String(a?.value ?? '')); return Number.isFinite(v) ? v : null; }
function waysOf(it, ways) {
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
const STOPPING_WAYS = new Set([
  'target_cannot_act',
  'disarms_target',
  'physical_immunity',
  'makes_a_unit_invulnerable',
  'removes_their_buffs',
  'spell_immunity',
]);
const KIT_COUNTER_BASE_WAYS = new Set([
  'prevents_burst_damage',
  'magic_damage_barrier',
  'physical_damage_barrier',
  'blocks_attack_damage',
  'returns_attack_damage',
]);
const ALL_ACTIVE_COUNTER_WAYS = new Set([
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
function lastsSeconds(it, how) {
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
function enemyAbilityDamageSplit(trace, seatIndex, enemyKey, kitList) {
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
const MAX_ITEMS_ON_THEIR_DAMAGE = 18;

/**
 * The player's role and how the hero is played in this game:
 * 1. OpenDota parsed lanes (`match_record_lanes`) when the match record has full 1–5 lane roles;
 * 2. Replay-based 1–5 inference (`roleFromReplay`: lanes from 1:00–10:00 positions + 0–10m farm, or
 *    replay lanes + scoreboard on legacy traces without creep_kills/gold);
 * 3. Unparsed scoreboard GPM rank (`scoreboard_farm`) only when replay positions are missing;
 * 4. Null (unknown, with `gaps`) when neither match nor replay can settle it.
 */
function roleOf(match, hero, trace = null, seatKey = null) {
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
function economyOf(trace, seatIndex, hero, match) {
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
const dataPatch = (pd) => ({ data_patch: pd.name, ...(pd.hotfix ? { data_hotfix: pd.hotfix.slice(0, 10) } : {}), ...(pd.how ? { patch_known_from: pd.how } : {}) });
const patchGap = (pd) => (pd.exact ? [] : [{ topic: 'item_and_ability_data_of_this_game_patch', reason: `${pd.reason}; ${pd.name} data used` }]);
const curatedTraits = (slug) => Object.entries(THREAT_TAGS).filter(([, list]) => list.includes(slug)).map(([tag]) => tag);

const partsOf = (key, items, seen = new Set()) => { for (const c of items[key]?.components ?? []) if (!seen.has(c)) { seen.add(c); partsOf(c, items, seen); } return seen; };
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

export function buildCheck(trace, args = {}, ctx = {}) {
  const slug = slugOf(args.hero);
  const seatIndex = trace.heroes.findIndex((h) => h.key === slug);
  const seat = seatIndex >= 0 ? trace.heroes[seatIndex] : null;
  const hero = BY_SLUG.get(slug);
  if (!seat || !hero) return { error: 'unknown_hero', heroes: trace.heroes.map((h) => h.key) };
  const briefMode = args.detail === 'brief';
  const lang = normalizeUiLang(ctx.lang);
  const enemies = trace.heroes.filter((h) => h.team !== seat.team);
  let requestedKiller = null;
  if (args.killer != null) {
    requestedKiller = slugOf(args.killer);
    if (!enemies.some((e) => e.key === requestedKiller)) {
      return { error: 'unknown_enemy_hero', killer: args.killer, enemies: enemies.map((e) => e.key) };
    }
  }
  const role = roleOf(ctx.match, hero, trace, slug);
  const economy = economyOf(trace, seatIndex, hero, ctx.match);
  // Prices, recipes and what an item does, as they were in this game's patch.
  const pd = patchForGame(trace.match_id, ctx.match);
  const kbTargetPatch = kbMeta(ctx.kbOpts)?.target_patch ?? null;
  const kbScope = kbPatchCompatibility(pd, kbTargetPatch);
  const kbSnap = kbScope.usable && kbTargetPatch ? patchData(kbTargetPatch) : null;
  const kbSnapItems = kbSnap?.items ?? null;
  const big = (k) => isBigItemIn(pd, k, { minCost: KEY_ITEM_MIN_COST, always: ALWAYS_KEY_ITEMS });

  // Where the damage in the deaths came from: the death tool's own shares, regrouped by enemy.
  // Every source, not the six largest the death tool shows: the two sums below are over all of it.
  const deaths = Array.isArray(trace.deaths) ? deathContext(trace, { hero: slug, all_damage_sources: true }) : { error: 'no_deaths_in_trace' };
  const hasDamageData = !deaths.error && deaths.damage_in_death_windows != null && deaths.damage_in_death_windows_total != null;
  const rawKills = deaths.error ? {} : deaths.killed_by ?? {};
  // Credit owned enemy summons/wards (e.g. Lone Druid Spirit Bear, Witch Doctor Death Ward) to their owning enemy hero
  // while keeping illusions separate in by_illusion_copy (ownerHeroOfName returns null for illusions).
  const enemyKeySet = new Set(enemies.map((e) => e.key));
  const ownerEnemyKeyOfUnit = (unitKey) => {
    if (enemyKeySet.has(unitKey)) return unitKey;
    if (!Array.isArray(trace.names)) return null;
    const idx = trace.names.indexOf(`npc_dota_${unitKey}`);
    if (idx < 0) return null;
    const own = ownerHeroOfName(trace, idx);
    if (!own) return null;
    const ownerKey = trace.heroes[own.hero]?.key;
    return enemyKeySet.has(ownerKey) ? ownerKey : null;
  };
  const kills = {};
  for (const [k, cnt] of Object.entries(rawKills)) {
    const targetKey = ownerEnemyKeyOfUnit(k) ?? k;
    kills[targetKey] = (kills[targetKey] ?? 0) + cnt;
  }
  // Summed from the amounts, not from the rounded shares, and over the enemy heroes (plus owned summons) only:
  // a tower's or a creep's damage is in the total but in neither sum.
  const amounts = hasDamageData ? deaths.damage_in_death_windows : {};
  const total = hasDamageData ? deaths.damage_in_death_windows_total : 0;
  const attackAmtByEnemy = new Map();
  const spellAmtByEnemy = new Map();
  for (const [k, amt] of Object.entries(amounts)) {
    if (!(amt > 0)) continue;
    const m = k.match(/^([^:]+): (attacks|abilities and items)$/);
    if (!m) continue;
    const ownerKey = ownerEnemyKeyOfUnit(m[1]);
    if (!ownerKey) continue;
    if (m[2] === 'attacks') attackAmtByEnemy.set(ownerKey, (attackAmtByEnemy.get(ownerKey) ?? 0) + amt);
    else spellAmtByEnemy.set(ownerKey, (spellAmtByEnemy.get(ownerKey) ?? 0) + amt);
  }
  const fromAttacks = total ? r2(enemies.reduce((a, e) => a + (attackAmtByEnemy.get(e.key) ?? 0), 0) / total) : 0;
  const fromSpells = total ? r2(enemies.reduce((a, e) => a + (spellAmtByEnemy.get(e.key) ?? 0), 0) / total) : 0;
  const enemyShare = (map, key) => (total && map.has(key) ? r2(map.get(key) / total) : 0);
  const byEnemy = enemies.map((e) => ({
    enemy: e.key, kills_of_me: kills[e.key] ?? 0,
    share_from_their_attacks: enemyShare(attackAmtByEnemy, e.key),
    share_from_their_abilities_and_items: enemyShare(spellAmtByEnemy, e.key),
    ...(curatedTraits(e.key).length ? { known_for: curatedTraits(e.key) } : {}),
  })).filter((e) => e.kills_of_me || e.share_from_their_attacks || e.share_from_their_abilities_and_items)
    .sort((a, b) => (b.share_from_their_attacks + b.share_from_their_abilities_and_items) - (a.share_from_their_attacks + a.share_from_their_abilities_and_items));
  // Illusions in the trace name only the copied hero (`illusion:<hero>`), never the controller
  // (e.g. Shadow Demon Disruption, Dark Seer Wall of Replica, Grimstroke Dark Portrait can copy any hero).
  // Preserve copied-unit identity separately from controller ownership rather than attributing it to the copied hero.
  const illusionMap = new Map();
  for (const [k, amt] of Object.entries(amounts)) {
    const m = k.match(/^illusion:([^:]+): (attacks|abilities and items)$/);
    if (!m || !(amt > 0)) continue;
    const [, copiedHero, kind] = m;
    const row = illusionMap.get(copiedHero) ?? { copied_hero: copiedHero, attacks: 0, abilities: 0 };
    if (kind === 'attacks') row.attacks += amt;
    else row.abilities += amt;
    illusionMap.set(copiedHero, row);
  }
  const byIllusionCopy = [...illusionMap.values()]
    .map((x) => ({
      copied_hero: x.copied_hero,
      share_from_attacks: total ? r2(x.attacks / total) : 0,
      share_from_abilities_and_items: total ? r2(x.abilities / total) : 0,
    }))
    .sort((a, b) => (b.share_from_attacks + b.share_from_abilities_and_items) - (a.share_from_attacks + a.share_from_abilities_and_items));
  const fromIllusions = total
    ? r2([...illusionMap.values()].reduce((s, x) => s + x.attacks + x.abilities, 0) / total)
    : 0;

  // The player's big items in the order they were first held, each with purchase vs delivery timing and what the data says it is for.
  const myAghs = typeof pd.aghsUpgrades === 'function' ? pd.aghsUpgrades(hero.id, lang) : null;
  const heroAghsNote = (key) => {
    if ((key === 'ultimate_scepter' || key === 'ultimate_scepter_2') && myAghs?.scepter?.length) return { for_this_hero: myAghs.scepter };
    if (key === 'aghanims_shard' && myAghs?.shard?.length) return { for_this_hero: myAghs.shard };
    return {};
  };
  const timelineRes = itemTimeline(trace, { hero: slug }, { ...ctx, perspective: slug, patchItems: pd.items });
  const timeline = timelineRes.items ?? [];
  const firstHeld = new Map(timeline.map((i) => [i.item, i.first_held]));
  const mine = timeline.filter((i) => big(i.item)).sort((a, b) => a.first_held.t - b.first_held.t)
    // No ref of their own: cost, purpose and Valve's text are this record's, cited as build:<hero>.
    .map((i) => ({
      item: i.item,
      name: itemName(i.item, lang),
      first_held: i.first_held.clock,
      first_purchased: i.first_purchased?.clock ?? null,
      ...(i.delivery_delay_seconds != null && i.delivery_delay_seconds > 0 ? { delivery_delay_seconds: i.delivery_delay_seconds } : {}),
      ...(i.delivery_delay_seconds != null && i.delivery_delay_seconds > 0
        ? {
          my_team_courier_deaths_during_delivery: i.my_team_courier_deaths_during_delivery == null
            ? null
            : i.my_team_courier_deaths_during_delivery.map(({ clock, killed_by }) => ({ clock, killed_by })),
        }
        : {}),
      ...itemFacts(i.item, pd.items),
      ...heroAghsNote(i.item),
      built_for: purposesOf(i.item, pd.items, pd.id),
    }));
  // An item built from a big item the player already held (Blink Dagger into Arcane Blink) cost only the rest:
  // the part is not paid for twice. Also attach deterministic economic opportunity-cost fields when GPM / 20m gold
  // are known (omitted when unknown, never 0) so the model can cite exact counterfactual farm time.
  const onTop = goldOnTop(mine.map((i) => i.item), pd.items);
  const myGpm = Number.isFinite(economy?.gold_per_min) && economy.gold_per_min > 0 ? economy.gold_per_min : null;
  const myGold20 = Number.isFinite(economy?.gold_at_20_00) && economy.gold_at_20_00 > 0 ? economy.gold_at_20_00 : null;
  mine.forEach((i, n) => {
    if (onTop[n] != null) i.gold_on_top_of_items_already_held = onTop[n];
    if (myGpm != null && Number.isFinite(i.cost) && i.cost > 0) {
      i.gold_cost_in_farm_minutes = Number((i.cost / myGpm).toFixed(1));
    }
    if (myGold20 != null && Number.isFinite(i.cost) && i.cost > 0) {
      i.share_of_20m_gold_pct = Number(((i.cost / myGold20) * 100).toFixed(1));
    }
  });
  const goldBy = {};
  for (const i of mine) for (const p of (i.built_for.length ? i.built_for : ['not_classified'])) { goldBy[p] ??= { gold: 0, items: [], first_at: i.first_held }; goldBy[p].gold += i.gold_on_top_of_items_already_held ?? i.cost ?? 0; goldBy[p].items.push(i.name); }

  // The enemies who killed the player most, one by one: what each one's abilities do (Valve's words), the shop's items
  // whose Valve data acts on that kind of damage, and the items pros on this hero build clearly more often against that
  // hero. There is no curated list of "items that answer attack (or spell) damage" here: cut to a role, it hid Eul's
  // Scepter, the item pros on Tidehunter build against Ursa, and put Shiva's Guard in front of the model (owner,
  // 2026-11-27). What Valve's data says each item does is not cut to a role (#495). The model weighs the items itself.
  const killers = requestedKiller
    ? [
      byEnemy.find((e) => e.enemy === requestedKiller) ?? {
        enemy: requestedKiller,
        kills_of_me: kills[requestedKiller] ?? 0,
        share_from_their_attacks: enemyShare(attackAmtByEnemy, requestedKiller),
        share_from_their_abilities_and_items: enemyShare(spellAmtByEnemy, requestedKiller),
        ...(curatedTraits(requestedKiller).length ? { known_for: curatedTraits(requestedKiller) } : {}),
      },
    ]
    : [...byEnemy].sort((a, b) => b.kills_of_me - a.kills_of_me
      || (b.share_from_their_attacks + b.share_from_their_abilities_and_items) - (a.share_from_their_attacks + a.share_from_their_abilities_and_items))
      .filter((e) => e.kills_of_me > 0).slice(0, TOP_KILLERS);
  const itemEntry = (k) => {
    const facts = itemFacts(k, pd.items);
    const farmMin = economy?.gold_per_min > 0 && Number.isFinite(facts.cost) ? Math.round((facts.cost / economy.gold_per_min) * 10) / 10 : null;
    return { item: k, name: itemName(k, lang), ...facts, ...(farmMin != null ? { estimated_minutes_of_my_farm: farmMin } : {}), player_first_held: firstHeld.get(k)?.clock ?? null };
  };
  const shopBig = Object.keys(pd.items).filter((k) => pd.has(k) && big(k));
  const releaseAbilityContext = (enemySlug) => {
    const enemyHero = BY_SLUG.get(enemySlug);
    const allAbs = enemyHero && typeof pd.heroAllAbilities === 'function' ? pd.heroAllAbilities(enemyHero.id) : null;
    const allIds = Array.isArray(allAbs)
      ? new Set(allAbs.map((a) => a.id))
      : (enemyHero && typeof pd.heroAllAbilityIds === 'function' ? pd.heroAllAbilityIds(enemyHero.id) : null);
    const releaseAbs = Array.isArray(allAbs)
      ? allAbs
      : (enemyHero && typeof pd.heroAbilities === 'function' ? pd.heroAbilities(enemyHero.id) : null);
    const releaseById = Array.isArray(releaseAbs) ? new Map(releaseAbs.map((a) => [a.id, a])) : null;
    const kbAbs = enemyHero && typeof kbSnap?.heroAllAbilities === 'function' ? kbSnap.heroAllAbilities(enemyHero.id) : null;
    const kbReleaseById = Array.isArray(kbAbs) ? new Map(kbAbs.map((a) => [a.id, a])) : null;
    return { allIds, releaseById, kbReleaseById };
  };
  const abilityInRelease = (abKey, aliases, isInnate, { allIds, releaseById }) => {
    const keys = [abKey, ...(Array.isArray(aliases) ? aliases : [])];
    if (allIds instanceof Set) return keys.some((k) => allIds.has(k));
    if (releaseById instanceof Map) return isInnate === true || keys.some((k) => releaseById.has(k));
    return true;
  };
  const releaseAbFor = (abKey, aliases, releaseById) => {
    if (!(releaseById instanceof Map)) return null;
    if (releaseById.has(abKey)) return releaseById.get(abKey);
    for (const k of Array.isArray(aliases) ? aliases : []) if (releaseById.has(k)) return releaseById.get(k);
    return null;
  };
  const applyReleaseFlagOverrides = (obj, rel, kbRel) => {
    if (!rel) return obj;
    const out = { ...obj };
    if (rel.pierces === false && (out.pierces_bkb === true || (out.pierces_bkb && kbRel?.pierces === true))) {
      delete out.pierces_bkb;
    }
    if (rel.dispel === 'no') {
      const unconditionalDispel = out.dispelled_by === 'basic' || out.dispelled_by === 'strong';
      const crossPatchDispelFlip = Boolean(out.dispelled_by && out.dispelled_by !== 'death_only' && out.dispelled_by !== 'undispellable' && kbRel?.dispel && kbRel.dispel !== 'no');
      if (unconditionalDispel || crossPatchDispelFlip) out.dispelled_by = 'death_only';
    } else if ((rel.dispel === 'basic' || rel.dispel === 'strong') && kbRel?.dispel === 'no' && out.dispelled_by === 'death_only') {
      out.dispelled_by = rel.dispel;
    }
    return out;
  };
  const kbHeroCache = new Map();
  const getKbHero = (enemySlug) => {
    if (ctx.wikiOpts || !kbScope.usable) return null;
    if (!kbHeroCache.has(enemySlug)) {
      const h = kbHero(enemySlug, ctx.kbOpts);
      if (!h || h.error || !h.hero) {
        kbHeroCache.set(enemySlug, null);
      } else {
        const relCtx = releaseAbilityContext(enemySlug);
        const filteredAbilities = (h.hero.abilities ?? [])
          .filter((ab) => abilityInRelease(ab.key, ab.aliases, ab.innate, relCtx))
          .map((ab) => applyReleaseFlagOverrides(
            ab,
            releaseAbFor(ab.key, ab.aliases, relCtx.releaseById),
            releaseAbFor(ab.key, ab.aliases, relCtx.kbReleaseById),
          ));
        kbHeroCache.set(enemySlug, { ...h, hero: { ...h.hero, abilities: filteredAbilities } });
      }
    }
    return kbHeroCache.get(enemySlug);
  };
  const kbCountersCache = new Map();
  const getKbCounters = (enemySlug) => {
    if (ctx.wikiOpts || !kbScope.usable) return null;
    if (!kbCountersCache.has(enemySlug)) {
      const c = kbCountersForHero(enemySlug, ctx.kbOpts);
      if (!c || c.error) {
        kbCountersCache.set(enemySlug, null);
      } else {
        const relCtx = releaseAbilityContext(enemySlug);
        const kbH = getKbHero(enemySlug);
        const aliasMap = new Map((kbH?.hero?.abilities ?? []).map((ab) => [ab.key, ab.aliases]));
        const innateSet = new Set((kbH?.hero?.abilities ?? []).filter((ab) => ab.innate).map((ab) => ab.key));
        const filteredFlags = {};
        for (const [abKey, flags] of Object.entries(c.ability_flags ?? {})) {
          if (!abilityInRelease(abKey, aliasMap.get(abKey), innateSet.has(abKey), relCtx)) continue;
          const next = applyReleaseFlagOverrides(
            flags,
            releaseAbFor(abKey, aliasMap.get(abKey), relCtx.releaseById),
            releaseAbFor(abKey, aliasMap.get(abKey), relCtx.kbReleaseById),
          );
          if (Object.keys(next).length) filteredFlags[abKey] = next;
        }
        const filteredArchetypes = (c.threat_archetypes ?? []).map((a) => ({
          ...a,
          recommended_items: (Array.isArray(a.recommended_items) ? a.recommended_items : []).filter((k) => pd.has(k)),
        }));
        const filteredByTag = {};
        for (const [tag, list] of Object.entries(c.counter_items_by_tag ?? {})) {
          const kept = (Array.isArray(list) ? list : []).filter((it) => pd.has(it.key));
          if (kept.length) filteredByTag[tag] = kept;
        }
        kbCountersCache.set(enemySlug, {
          ...c,
          ability_flags: filteredFlags,
          threat_archetypes: filteredArchetypes,
          counter_items_by_tag: filteredByTag,
        });
      }
    }
    return kbCountersCache.get(enemySlug);
  };
  const activeMechanicsCache = new Map();
  const activeMechanicsFor = (itemKey) => {
    if (ctx.wikiOpts || !kbScope.usable || !pd.has(itemKey)) return null;
    if (!activeMechanicsCache.has(itemKey)) {
      const it = kbItem(itemKey, ctx.kbOpts)?.item ?? null;
      const mech = typeof it?.active_mechanics === 'string' && it.active_mechanics.trim() ? it.active_mechanics.trim() : null;
      let resolved = null;
      if (mech) {
        if (pd.exact && pd.name === kbTargetPatch) {
          resolved = mech;
        } else {
          const gameAb = pd.items?.[itemKey]?.abilities ?? null;
          const kbAb = kbSnapItems?.[itemKey]?.abilities ?? null;
          if (gameAb && kbAb && JSON.stringify(gameAb) === JSON.stringify(kbAb)) {
            resolved = mech;
          } else if (!/\d/.test(mech) && gameAb?.[0]?.title && gameAb[0].title === kbAb?.[0]?.title) {
            resolved = mech;
          }
        }
      }
      activeMechanicsCache.set(itemKey, resolved);
    }
    return activeMechanicsCache.get(itemKey);
  };
  const allies = trace.heroes
    .map((h, idx) => ({ h, idx }))
    .filter(({ h }) => h.team === seat.team && h.key !== slug);
  const hasHeroInventory = (idx) => Array.isArray(trace.items) && trace.items[idx] != null && typeof trace.items[idx] === 'object' && !Array.isArray(trace.items[idx]);
  const missingAllyInventories = Array.isArray(trace.items)
    ? allies.filter(({ idx }) => !hasHeroInventory(idx)).map(({ h }) => h.key)
    : [];
  const allyAuraUtility = !Array.isArray(trace.items) || missingAllyInventories.length > 0
    ? null
    : allies
      .flatMap(({ h: ally }) => (itemTimeline(trace, { hero: ally.key }).items ?? [])
        .filter((i) => TEAM_AURA_UTILITY_ITEMS.has(i.item))
        .map((i) => ({ hero: ally.key, item: i.item, name: itemName(i.item, lang), first_held: i.first_held.clock, _t: i.first_held.t })))
      .sort((a, b) => a._t - b._t)
      .map(({ _t: _, ...rest }) => rest);
  const allyBuiltByItem = allyAuraUtility == null
    ? null
    : allyAuraUtility.reduce((m, row) => {
      const list = m.get(row.item) ?? [];
      list.push(`${row.hero} ${row.first_held}`);
      m.set(row.item, list);
      return m;
    }, new Map());
  const alliesAlreadyBuiltFor = (itemKey) => {
    const list = allyBuiltByItem?.get(itemKey);
    return list && list.length ? list : null;
  };
  const theirBigItems = (enemy) => (itemTimeline(trace, { hero: enemy }).items ?? [])
    .filter((i) => big(i.item)).sort((x, y) => x.first_held.t - y.first_held.t)
    .map((i) => ({ item: i.item, name: itemName(i.item, lang), first_held: i.first_held.clock }));
  /**
   * Kit-relevant active counter ways for one killer, derived deterministically from their
   * compiled KB abilities, threat archetypes, Valve flags, and held items in this match.
   */
  const kitRelevantCounterWays = (enemySlug, against, kitList, enemyHeldItems) => {
    const active = new Set(KIT_COUNTER_BASE_WAYS);
    const kbC = getKbCounters(enemySlug);
    const kbH = getKbHero(enemySlug);
    const archIds = new Set((kbC?.threat_archetypes ?? []).map((x) => x.id));
    const kbAbilities = kbH?.hero?.abilities ?? [];
    const traits = curatedTraits(enemySlug);
    const heldSet = new Set((enemyHeldItems ?? []).map((x) => x.item));

    if (
      archIds.has('evasion_core')
      || traits.includes('evasion')
      || heldSet.has('butterfly')
      || heldSet.has('radiance')
      || heldSet.has('skypiercer')
    ) {
      active.add('true_strike');
    }
    if (archIds.has('break_vulnerable_passive')) {
      active.add('breaks_passives');
    }
    if (
      archIds.has('high_regen_tank')
      || archIds.has('ally_save_support')
      || traits.includes('healing')
    ) {
      active.add('reduces_healing');
    }
    if (
      archIds.has('root_dependent_catch')
      || kbAbilities.some((ab) => ab.blocked_by_root === true && !ab.granted_by)
    ) {
      active.add('roots_target');
    }
    if (
      against === 'abilities'
      || archIds.has('root_dependent_catch')
      || archIds.has('ally_save_support')
      || archIds.has('magic_burst')
      || archIds.has('mana_shield_or_drain_sensitive')
    ) {
      active.add('silences_target');
    }
    // Linken's/Lotus are promoted when the killer has a single-target ultimate or hard control
    // (e.g. Reaper's Scythe, Duel, Primal Roar, Fiend's Grip, Hex), not spam low-CD slows like Dagger.
    const kitById = new Map((Array.isArray(kitList) ? kitList : []).map((a) => [a.id, a]));
    if (
      kbAbilities.some((ab) => (
        !ab.granted_by
        && (
          ab.linkens === 'blocked'
          || ab.linkens === 'primary_only'
          || ab.lotus === 'reflected'
          || ab.lotus === 'primary_only'
        )
        && (ab.is_control === true || kitById.get(ab.key)?.ult === true)
      ))
    ) {
      active.add('reflects_or_blocks_targeted_spells');
    }
    if (against === 'attacks' && !archIds.has('undispellable_attack_stacker')) {
      active.add('lowers_enemy_attack_speed');
    }
    if (against !== 'attacks' && !archIds.has('magic_burst') && !archIds.has('ranged_backline_artillery')) {
      active.delete('returns_attack_damage');
    }
    const selfBuffs = kbScope.usable
      ? (wikiHeroDispellableSelfBuffs(enemySlug, ctx.wikiOpts)?.abilities ?? {})
      : {};
    const kbAbByKey = new Map(kbAbilities.map((ab) => [ab.key, ab]));
    const BASIC_DISPELLABLE_CONTROL_TYPES = new Set(['silence', 'root', 'disarm', 'mute', 'fear', 'hex', 'sleep']);
    const STRONG_DISPELLABLE_CONTROL_TYPES = new Set(['stun', ...BASIC_DISPELLABLE_CONTROL_TYPES]);
    // Preserve required dispel tier (`basic` vs `strong`) so basic-dispel items (Manta, Guardian Greaves,
    // Lotus Orb) are never promoted via `applies_a_dispel` against strong-dispel-only killers (e.g. Lion).
    let wantsBasicSelfDispel = false;
    let wantsStrongSelfDispel = false;
    for (const ab of Array.isArray(kitList) ? kitList : []) {
      if (ab.granted_by || (ab.dispel !== 'basic' && ab.dispel !== 'strong')) continue;
      if (selfBuffs[ab.id] || observedPlacement(ab.id)?.sits === 'on_them') continue;
      const kbAb = kbAbByKey.get(ab.id);
      const isCtrl = Array.isArray(kbAb?.control_types) && kbAb.control_types.some((c) => (
        ab.dispel === 'strong' ? STRONG_DISPELLABLE_CONTROL_TYPES.has(c) : BASIC_DISPELLABLE_CONTROL_TYPES.has(c)
      ));
      const isSpellThreat = against !== 'attacks' && (ab.dmg === 'M' || ab.dmg === 'U');
      if (!isCtrl && !isSpellThreat) continue;
      if (ab.dispel === 'basic') wantsBasicSelfDispel = true;
      else if (ab.dispel === 'strong') wantsStrongSelfDispel = true;
    }
    return { activeWays: active, wantsBasicSelfDispel, wantsStrongSelfDispel };
  };
  const itemsActingOn = (e, theirCasts = null, enemyHeldItems = []) => {
    const a = e.share_from_their_attacks; const b = e.share_from_their_abilities_and_items;
    if (!Number.isFinite(a) || !Number.isFinite(b) || a + b <= 0) return null;
    const against = a >= b ? 'attacks' : 'abilities';
    const other0 = BY_SLUG.get(e.enemy);
    const kitList = other0 ? pd.heroAbilities(other0.id) : null;
    const abSplit = against === 'abilities' ? enemyAbilityDamageSplit(trace, seatIndex, e.enemy, kitList) : null;
    const ways = against === 'attacks'
      ? ATTACK_WAYS
      : abSplit?.dominant === 'physical'
        ? PHYSICAL_SPELL_WAYS
        : abSplit?.dominant === 'pure'
          ? PURE_WAYS
          : SPELL_WAYS;
    const removedBy = (k, on, dispel) => effectsRemovedBy(k, on, dispel, kitList, lang);
    const relation = (k) => {
      const it = pd.items[k];
      const text = (it?.abilities ?? []).map((x) => `${x?.title ?? ''}: ${x?.description ?? ''}`).join(' ');
      const dispel = dispelOf(text);
      const on = dispel ? dispelTarget(k, text) : null;
      const pierces = /pierces debuff immunity/i.test(text);
      const dispellableBuffs = dispel && on === 'an_enemy_target'
        ? dispellableEnemyBuffsBy(e.enemy, on, dispel, kitList, theirCasts, lang, ctx.wikiOpts, pierces)
        : undefined;
      const disarm = { melee: stat(it, 'disarm_melee'), ranged: stat(it, 'disarm_range') };
      return {
        // `dispel_lands_on`: an enemy it is cast on (removes what sits on that enemy), or the player and allies
        // (removes what sits on them); null when the data does not say. `their_effects_it_removes`: see removedBy.
        // `dispellable_enemy_buffs`: Valve + Wiki self/ally buffs removable by an enemy-targeted dispel (null if unknown).
        ...(dispel ? {
          applies_dispel: dispel,
          dispel_lands_on: on,
          their_effects_it_removes: removedBy(k, on, dispel),
          ...(on === 'an_enemy_target' ? { dispellable_enemy_buffs: dispellableBuffs } : {}),
        } : {}),
        // What the engine showed its target to be while it was on: Eul's → stunned, invulnerable (observed).
        ...(observedTargetState(k) ? { observed_on_its_target: observedTargetState(k) } : {}),
        ...(disarm.melee != null || disarm.ranged != null ? { disarm_seconds: Object.fromEntries(Object.entries(disarm).filter(([, v]) => v != null)) } : {}),
        ...(pierces ? { goes_through_debuff_immunity: true } : {}),
      };
    };
    // An item whose effect lasts set against how long this enemy's kills of the player took: of the runs with a known
    // length, how many were over before it would have run out (arithmetic on the two numbers above, nothing more).
    const runs = (contactBeforeDeaths(trace, seatIndex, e.enemy) ?? []).map((r) => r.contact_seconds).filter((x) => Number.isFinite(x));
    const within = (lasts) => (runs.length ? { their_kills_that_took_no_longer: runs.filter((x) => x <= lasts).length, of_their_kills_timed: runs.length } : {});
    // Evaluate Valve ways AND observed replay ways BEFORE filtering or capping, then group stop_it vs other_answers
    // so late-game >5000g items (Hex, Ethereal Blade, Abyssal, Wind Waker, Disperser, Satanic, AC, Skadi) are never truncated away.
    const candidates = [];
    for (const k of shopBig) {
      const baseHow = waysOf(pd.items[k], ways);
      const rel = relation(k);
      const obs = observedWays(rel).filter((w) => w !== 'disarms_target' || against === 'attacks');
      const extraStop = [
        ...((baseHow.includes('hexes_target') || baseHow.includes('stuns_target')) ? ['target_cannot_act'] : []),
        ...(rel.dispel_lands_on === 'an_enemy_target' && Array.isArray(rel.dispellable_enemy_buffs) && rel.dispellable_enemy_buffs.length > 0 ? ['removes_their_buffs'] : []),
      ];
      const all = [...new Set([...baseHow, ...obs, ...extraStop])];
      if (!all.length) continue;
      candidates.push({ k, cost: pd.items[k].cost ?? 0, how: all, rel });
    }
    candidates.sort((x, y) => x.cost - y.cost || x.k.localeCompare(y.k));
    const built = candidates.map(({ k, how, rel }) => {
      const lasts = lastsSeconds(pd.items[k], how);
      const activeMech = activeMechanicsFor(k);
      const allyBuilt = alliesAlreadyBuiltFor(k);
      return {
        ...itemEntry(k),
        how,
        ...(activeMech ? { active_mechanics: activeMech } : {}),
        ...(allyBuilt ? { allies_already_built: allyBuilt } : {}),
        ...(lasts != null ? { lasts_seconds: lasts, ...within(lasts) } : {}),
        ...rel,
      };
    });
    const stops = (i) => i.how.some((w) => STOPPING_WAYS.has(w));
    // other_answers carries only what tells the items apart (name, cost, how, when the player had it): the full entries of
    // every item would cut the answer at the model's 40 000 characters (loop.js maxToolChars).
    const brief = ({ item, name, cost, how, player_first_held, applies_dispel, dispel_lands_on, their_effects_it_removes }) => ({
      item, name, cost, how, player_first_held,
      ...(applies_dispel ? { applies_dispel, dispel_lands_on, their_effects_it_removes } : {}),
    });
    const stopIt = built.filter(stops);
    const otherAll = built.filter((i) => !stops(i)).map(brief);
    const otherAnswers = otherAll.length <= MAX_OTHER_ANSWERS
      ? otherAll
      : [...otherAll.slice(0, 16), ...otherAll.slice(-(MAX_OTHER_ANSWERS - 16))];
    return {
      against_their: against,
      ...(abSplit ? { ability_damage_type: abSplit.dominant, ability_damage_split: abSplit.shares } : {}),
      stop_it: stopIt,
      other_answers: otherAnswers,
    };
  };
  const kitList0 = (enemy) => { const o = BY_SLUG.get(enemy); const l = o ? pd.heroAbilities(o.id) : null; return Array.isArray(l) ? l : null; };
  /** How the enemy attacks and the big items they held, with when: what an answer meets. */
  const theirAttack = (other) => attackOf(other?.id);
  const MAX_KILLER_WIKI_BYTES = 700;
  const ARCHETYPE_ORDER = {
    undispellable_attack_stacker: 0,
    root_dependent_catch: 0,
    ally_save_support: 0,
    ranged_backline_artillery: 0,
    channel_ult_piercing_bkb: 1,
    illusion_army: 1,
    mana_shield_or_drain_sensitive: 1,
    evasion_core: 2,
    high_regen_tank: 2,
    dispellable_save_or_buff: 3,
    magic_burst: 3,
    invis_initiator: 4,
    break_vulnerable_passive: 5,
  };
  const archetypePriority = (id) => ARCHETYPE_ORDER[id] ?? 6;
  const killerCounterMechanics = (enemySlug) => {
    const kb = getKbCounters(enemySlug);
    if (!kb || !Array.isArray(kb.threat_archetypes) || !kb.threat_archetypes.length) return null;
    const sorted = [...kb.threat_archetypes].sort((a, b) => archetypePriority(a.id) - archetypePriority(b.id));
    const chosen = sorted.slice(0, 4);
    const out = chosen.map((a) => {
      const items = (Array.isArray(a.recommended_items) ? a.recommended_items : [])
        .filter((k) => pd.has(k))
        .slice(0, 5)
        .map((k) => itemName(k, lang));
      const why = lang === 'zh' ? (a.zh || a.en) : (a.en || a.zh);
      return {
        id: a.id,
        ...(why ? { why } : {}),
        ...(items.length ? { recommended_items: items } : {}),
        ...(Array.isArray(a.anti_patterns) && a.anti_patterns.length ? { anti_patterns: a.anti_patterns } : {}),
      };
    });
    return out.length ? out : null;
  };
  const killerWikiMechanics = (enemySlug, abilitiesList) => {
    const kb = getKbCounters(enemySlug);
    const useKb = Boolean(kb && !kb.error && (Object.keys(kb.ability_flags ?? {}).length || (kb.threat_archetypes ?? []).length));
    const wikiFallback = useKb || (!kbScope.usable && !ctx.wikiOpts) ? null : wikiHeroAbilityMechanics(enemySlug, ctx.wikiOpts);
    if (!useKb && !wikiFallback?.abilities) return null;

    const listedSet = new Set(Array.isArray(abilitiesList) ? abilitiesList.map((a) => a?.id).filter(Boolean) : []);
    const patch = useKb ? kb.target_patch : wikiFallback.wiki_patch;
    const archetypes = useKb
      ? (kb.threat_archetypes ?? []).map((a) => ({
        id: a.id,
        counter_tags: a.counter_tags,
        ...(a.anti_patterns?.length ? { anti_patterns: a.anti_patterns } : {}),
      }))
      : [];

    const brk = {};
    const app = {};
    const dsp = {};
    const dspDeathOnly = [];
    const pierces = {};
    const rootBlk = [];
    const stunCast = {};
    const linkens = {};
    const lotus = {};

    const sourceAbilities = useKb ? (kb.ability_flags ?? {}) : (wikiFallback.abilities ?? {});
    for (const [k, v] of Object.entries(sourceAbilities)) {
      const brkVal = useKb ? v.break_interaction : v.break;
      if (brkVal) brk[k] = brkVal;
      if (v.dispel_applied) app[k] = v.dispel_applied;
      if (v.pierces_bkb) pierces[k] = v.pierces_bkb;
      if (v.blocked_by_root === true) rootBlk.push(k);
      if (v.castable_while_stunned) stunCast[k] = v.castable_while_stunned;
      if (v.linkens === 'blocked' || v.linkens === 'primary_only') linkens[k] = v.linkens;
      if (v.lotus === 'reflected' || v.lotus === 'primary_only') lotus[k] = v.lotus;
      if (v.dispelled_by && (!listedSet.size || listedSet.has(k) || brkVal || v.dispel_applied)) {
        if (v.dispelled_by === 'basic' || v.dispelled_by === 'strong' || (typeof v.dispelled_by === 'string' && v.dispelled_by.startsWith('mixed('))) {
          dsp[k] = v.dispelled_by;
        } else if (v.dispelled_by === 'death_only' || v.dispelled_by === 'undispellable') {
          dspDeathOnly.push([k, v.dispelled_by]);
        }
      }
    }

    const build = () => ({
      wiki_patch: patch,
      ...(archetypes.length ? { threat_archetypes: archetypes } : {}),
      ...(Object.keys(brk).length ? { break: brk } : {}),
      ...(Object.keys(pierces).length ? { pierces_bkb: pierces } : {}),
      ...(Object.keys(app).length ? { dispel_applied: app } : {}),
      ...(Object.keys(dsp).length ? { dispelled_by: dsp } : {}),
      ...(rootBlk.length ? { blocked_by_root: rootBlk } : {}),
      ...(Object.keys(stunCast).length ? { castable_while_stunned: stunCast } : {}),
      ...(Object.keys(linkens).length ? { linkens } : {}),
      ...(Object.keys(lotus).length ? { lotus } : {}),
    });

    const byteLen = () => Buffer.byteLength(JSON.stringify(build()), 'utf8');
    for (const [k, tier] of dspDeathOnly) {
      dsp[k] = tier;
      if (byteLen() > MAX_KILLER_WIKI_BYTES) delete dsp[k];
    }

    const trimMap = (obj) => {
      const keys = Object.keys(obj);
      while (keys.length && byteLen() > MAX_KILLER_WIKI_BYTES) {
        delete obj[keys.pop()];
      }
    };
    trimMap(lotus);
    trimMap(linkens);
    trimMap(stunCast);
    while (rootBlk.length && byteLen() > MAX_KILLER_WIKI_BYTES) rootBlk.pop();
    trimMap(dsp);
    trimMap(app);
    trimMap(pierces);
    while (archetypes.length > 1 && byteLen() > MAX_KILLER_WIKI_BYTES) archetypes.pop();
    trimMap(brk);

    const out = build();
    return Object.keys(out).length > 1 ? out : null;
  };
  const answersToTopKillers = deaths.error ? [] : killers.map((e) => {
    const other = BY_SLUG.get(e.enemy);
    const abilities = other ? pd.heroAbilities(other.id) : null;
    const pro = other ? itemLifts(hero.id, other.id).filter((x) => pd.has(x.key)) : [];
    const tags = curatedTraits(e.enemy);
    const killerWiki = killerWikiMechanics(e.enemy, abilities);
    const counterMechs = killerCounterMechanics(e.enemy);
    const leveledAbilities = Array.isArray(abilities)
      ? abilities.filter((a) => Array.isArray(a.vals) && a.vals.some((v) => Array.isArray(v.value))).map((a) => a.id)
      : [];
    const howKilled = contactBeforeDeaths(trace, seatIndex, e.enemy, leveledAbilities);
    const theirCasts = castsInKills(howKilled, kitList0(e.enemy), lang);
    const enemyHeldItems = theirBigItems(e.enemy);
    const enemySeatIdx = trace.heroes.findIndex((h) => h.key === e.enemy);
    const enemyInvKnown = enemySeatIdx >= 0 && hasHeroInventory(enemySeatIdx) && Object.keys(trace.items[enemySeatIdx]).length > 0;
    const enemyBkb = enemyHeldItems.find((i) => i.item === 'black_king_bar') ?? null;
    const killerBuiltBkb = !enemyInvKnown ? null : (enemyBkb ? enemyBkb.first_held : false);
    const acting = itemsActingOn(e, theirCasts, enemyHeldItems);
    const kbH = getKbHero(e.enemy);
    const kbAbMap = new Map();
    for (const ab of kbH?.hero?.abilities ?? []) {
      kbAbMap.set(ab.key, ab);
      for (const alias of Array.isArray(ab.aliases) ? ab.aliases : []) if (!kbAbMap.has(alias)) kbAbMap.set(alias, ab);
    }
    const actingByItem = new Map([
      ...(acting?.stop_it ?? []),
      ...(acting?.other_answers ?? []),
    ].map((i) => [i.item, i]));
    const attachActing = (itemKey) => {
      const m = actingByItem.get(itemKey);
      if (!m) return {};
      return {
        how: m.how,
        ...(m.lasts_seconds != null ? {
          lasts_seconds: m.lasts_seconds,
          ...(m.their_kills_that_took_no_longer != null ? { their_kills_that_took_no_longer: m.their_kills_that_took_no_longer } : {}),
          ...(m.of_their_kills_timed != null ? { of_their_kills_timed: m.of_their_kills_timed } : {}),
        } : {}),
        ...(m.applies_dispel ? {
          applies_dispel: m.applies_dispel,
          dispel_lands_on: m.dispel_lands_on,
          their_effects_it_removes: m.their_effects_it_removes,
          ...(m.dispel_lands_on === 'an_enemy_target' && m.dispellable_enemy_buffs !== undefined ? { dispellable_enemy_buffs: m.dispellable_enemy_buffs } : {}),
        } : {}),
      };
    };
    return {
      killer: e.enemy, kills_of_me: e.kills_of_me,
      share_from_their_attacks: e.share_from_their_attacks, share_from_their_abilities_and_items: e.share_from_their_abilities_and_items,
      their_abilities: Array.isArray(abilities) ? abilities.map((a) => {
        const text = ABILITY_TEXT[a.id]?.desc;
        const kbAb = kbAbMap.get(a.id) ?? null;
        return {
          ability: a.id, name: a[lang] ?? a.en, ...(a.ult ? { ultimate: true } : {}),
          ...(a.granted_by ? { granted_by: a.granted_by } : {}),
          ...(a.dmg ? { damage_type: DMG_WORD[a.dmg] } : {}),
          // Absent means Valve's data does not say; it is not "no".
          ...(typeof a.pierces === 'boolean' ? { goes_through_spell_immunity: a.pierces } : {}),
          ...(a.dispel ? { dispelled_by: a.dispel } : {}),
          ...(Array.isArray(kbAb?.control_types) && kbAb.control_types.length ? { control_types: kbAb.control_types } : {}),
          ...(Array.isArray(kbAb?.save_defense_types) && kbAb.save_defense_types.length ? { save_defense_types: kbAb.save_defense_types } : {}),
          // Where this ability's modifiers were seen land in archived replays — on the hero itself or its allies
          // (`them`), or on enemy heroes — with how often: a fact of its own, not which modifier dispelled_by is about.
          ...(observedPlacement(a.id) ? { observed_on: observedPlacement(a.id).sits === 'on_them' ? 'them' : 'enemy_heroes', observed_times: observedPlacement(a.id).seen } : {}),
          // How it is cast, in OpenDota's words ("No Target", "Passive", "Unit Target"); absent when not listed.
          ...(ABILITY_TEXT[a.id]?.behavior ? { cast: ABILITY_TEXT[a.id].behavior } : {}),
          ...(text ? { valve_text: String(text).replace(/\s+/g, ' ').slice(0, 320) } : {}),
          // This release's numbers from its game files (Fury Swipes: damage per attack 12/20/28/36 by level);
          // the level each was at in each kill is in how_they_killed_me (their_levels).
          ...(Array.isArray(a.vals) ? { values: a.vals } : {}),
        };
      }) : null,
      ...(killerWiki ? { wiki_mechanics: killerWiki } : {}),
      ...(counterMechs ? { counter_mechanics: counterMechs } : {}),
      // Null when the constants do not say: unknown, not "ranged" or "melee".
      their_attack: theirAttack(other),
      // Death by death: how long their last unbroken run of damage on the player lasted, and what it was made of.
      how_they_killed_me: howKilled,
      // Over those kills: in how many each of their abilities was cast in the 15 s before (Overpower in 7 of Ursa's 8),
      // by its name — the buffs an item that removes them would have met. Null without casts in the trace.
      their_casts_in_their_kills: theirCasts,
      their_big_items: enemyHeldItems,
      killer_built_bkb: killerBuiltBkb,
      // The shop's big items whose Valve data acts on the kind of damage this enemy did in the player's deaths, cheapest
      // first, each with what it does: every one, whatever the player's role. The model weighs them (cost, timing, this
      // hero's kit); no item is picked here. Null when the split of the damage is not known.
      items_acting_on_their_damage: acting,
      // Null, not [], when no item stood out: too few pro games of the pair, or none built clearly more often.
      pro_items_against_this_killer: pro.length ? pro.map((x) => {
        const liftRatio = Number.isFinite(x.rate) && Number.isFinite(x.base) && x.base > 0
          ? Math.round((x.rate / x.base) * 10) / 10
          : null;
        const activeMech = activeMechanicsFor(x.key);
        const allyBuilt = alliesAlreadyBuiltFor(x.key);
        return {
          ...itemEntry(x.key),
          share_of_pro_games_against_this_hero: x.rate,
          share_usually: x.base,
          lift_ratio: liftRatio,
          pro_games: x.n,
          ...(activeMech ? { active_mechanics: activeMech } : {}),
          ...(allyBuilt ? { allies_already_built: allyBuilt } : {}),
          ...attachActing(x.key),
        };
      }) : null,
      ...(tags.length ? { known_for: tags } : {}),
    };
  });

  // The hero's most-built professional items, next to when the player had them, and when the gap closers arrived.
  // From pro games of this game's own release (never a later one). A patch days old with only a handful of games of the
  // hero: the patch before, said so — what pros built then is not what they build now, so it is not the first advice.
  const sample = proItemsFor(hero.id, pd);
  const fromBefore = Boolean(sample?.few_games && sample.games < MIN_FEW_GAMES);
  const row = fromBefore ? sample.before_this_patch ?? null : sample;
  // Items that did not exist in this game's patch are not offered as what pros build.
  const core = row ? row.items.filter(([k]) => pd.has(k)).slice(0, 3).map(([k, n]) => ({ item: k, name: itemName(k, lang), share_of_pro_games_with_it_by_24_59: r2(n / row.games), player_first_held: firstHeld.get(k)?.clock ?? null, ...(firstHeld.has(k) ? { player_had_it_by_24_59: firstHeld.get(k).t < 1500 } : {}), built_for: purposesOf(k, pd.items, pd.id) })) : [];
  const pub = bracketItemsFor(hero.id, { bracket: role.bracket, pos: role.pos, kind: role.kind, hasMatch: Boolean(ctx.match) }, pd, ctx.bracketData);
  const bracketCore = pub.result ? {
    bracket: pub.result.bracket,
    bracket_name: BRACKET_LABEL[pub.result.bracket]?.[lang] ?? BRACKET_LABEL[pub.result.bracket]?.en ?? pub.result.bracket,
    role: pub.result.role_group,
    role_name: ROLE_GROUP_LABEL[pub.result.role_group]?.[lang] ?? ROLE_GROUP_LABEL[pub.result.role_group]?.en ?? pub.result.role_group,
    ...(pub.result.position != null ? { position: pub.result.position } : {}),
    public_games: pub.result.public_games,
    patch: pub.result.patch,
    weeks: pub.result.weeks,
    ...(pub.result.from_another_patch ? { from_another_patch: true } : {}),
    window: pub.result.window,
    source: 'STRATZ',
    items: pub.result.items.slice(0, 3).map((x) => ({
      item: x.item,
      name: itemName(x.item, lang),
      share_of_public_games_with_it_by_24_59: x.share_of_public_games,
      win_rate: x.win_rate,
      ...(x.median_minute != null ? { median_minute: x.median_minute } : {}),
      player_first_held: firstHeld.get(x.item)?.clock ?? null,
      ...(firstHeld.has(x.item) ? { player_had_it_by_24_59: firstHeld.get(x.item).t < 1500 } : {}),
      built_for: purposesOf(x.item, pd.items, pd.id),
    })),
  } : null;
  const heldFor = (...purposes) => mine
    .filter((i) => i.built_for.some((p) => purposes.includes(p)))
    .map((i) => ({ item: i.item, name: i.name, first_held: i.first_held, matched_purposes: i.built_for.filter((p) => purposes.includes(p)) }));
  const gapOf = (key) => (itemTimeline(trace, { hero: key }).items ?? []).filter((i) => GAP.has(i.item)).sort((a, b) => a.first_held.t - b.first_held.t)[0] ?? null;
  const myGap = gapOf(slug);
  const theirGaps = enemies.map((e) => ({ e, g: gapOf(e.key) })).filter((x) => x.g).sort((a, b) => a.g.first_held.t - b.g.first_held.t)
    .map(({ e, g }) => ({ enemy: e.key, item: g.item, name: itemName(g.item, lang), first_held: g.first_held.clock, ...(myGap ? { before_my_first_gap_closer: g.first_held.t < myGap.first_held.t } : {}) }));

  const enemySeats = trace.heroes
    .map((h, idx) => ({ h, idx }))
    .filter(({ h }) => h.team !== seat.team);
  const missingEnemyInventories = Array.isArray(trace.items)
    ? enemySeats.filter(({ idx }) => !hasHeroInventory(idx)).map(({ h }) => h.key)
    : [];
  const enemyCoreBigItems = !Array.isArray(trace.items) || missingEnemyInventories.length > 0
    ? null
    : enemySeats
      .map(({ h: enemy }) => ({ enemy: enemy.key, items: theirBigItems(enemy.key) }))
      .filter((x) => x.items.length > 0);
  // Compact 5-enemy mechanics map (digit-free) covering ALL 5 enemies — including non-killers,
  // ally-save supports, backline cores, and 0-death games — so itemization and fight execution
  // weigh both defensive survival AND offensive win-condition counters.
  // Patch-scoped: within 1 major patch of the KB (`kbScope.usable`), every hero ability is filtered
  // strictly against the game release's snapshot (`pd.heroAllAbilityIds` / `pd.heroAbilities`) so no
  // newer-patch ability (e.g. 7.42 Zombie Bite or Lycan Pack Hunter on a 7.41f match) leaks in, while
  // unknown or >1-major-old patches stay `null` + explicit gap (`Unknown != false`).
  const enemyKitMechanicsRows = [];
  let enemyKitMissing = 0;
  if (kbScope.usable) {
    for (const e of enemies) {
      const kbH = getKbHero(e.key);
      const kbC = getKbCounters(e.key);
      if (!kbH?.hero) {
        enemyKitMissing += 1;
        continue;
      }
      const enemyHero = BY_SLUG.get(e.key);
      const relCtx = releaseAbilityContext(e.key);
      const abs = kbH.hero.abilities ?? [];
      const abByKey = new Map(abs.map((ab) => [ab.key, ab]));
      const shortAb = (abKey) => (abKey.startsWith(`${e.key}_`) ? abKey.slice(e.key.length + 1) : abKey);
      const grantTag = (ab) => (ab?.granted_by === 'shard' ? 'with_shard' : ab?.granted_by === 'scepter' ? 'with_scepter' : null);
      const fmtAb = (ab, tags = []) => {
        const g = grantTag(ab);
        const all = [...tags, ...(g ? [g] : [])];
        return all.length ? `${shortAb(ab.key)}(${all.join(',')})` : shortAb(ab.key);
      };
      const baseFirst = (list) => [...list.filter((ab) => !grantTag(ab)), ...list.filter((ab) => grantTag(ab))];
      const hardControlKeys = new Set(
        abs.filter((ab) => Array.isArray(ab.control_types) && ab.control_types.length > 0).map((ab) => ab.key),
      );
      const bkbPiercing = baseFirst(abs.filter((ab) => ab.pierces_bkb === true && !hardControlKeys.has(ab.key)))
        .map((ab) => fmtAb(ab));
      const hardControls = baseFirst(abs.filter((ab) => Array.isArray(ab.control_types) && ab.control_types.length > 0))
        .map((ab) => fmtAb(ab, [ab.control_types.join('/'), ...(ab.pierces_bkb === true ? ['bkb'] : [])]));
      const saves = baseFirst(abs.filter((ab) => Array.isArray(ab.save_defense_types) && ab.save_defense_types.length > 0))
        .map((ab) => fmtAb(ab, [ab.save_defense_types.join('/')]));
      const dispellableBuffs = Object.keys(wikiHeroDispellableSelfBuffs(e.key, ctx.wikiOpts)?.abilities ?? {})
        .filter((abKey) => {
          const abObj = abByKey.get(abKey);
          if (!abilityInRelease(abKey, abObj?.aliases, abObj?.innate, relCtx)) return false;
          const rel = releaseAbFor(abKey, abObj?.aliases, relCtx.releaseById);
          return rel?.dispel !== 'no';
        })
        .map((abKey) => fmtAb(abByKey.get(abKey) ?? { key: abKey }));
      const breakablePassives = baseFirst(abs.filter(
        (ab) => (ab.break_interaction === 'disabled' && !ab.innate) || (e.key === 'shredder' && ab.key === 'shredder_reactive_armor'),
      )).map((ab) => fmtAb(ab));
      const linkensLotus = baseFirst(abs.filter(
        (ab) => ab.linkens === 'blocked' || ab.linkens === 'primary_only' || ab.lotus === 'reflected' || ab.lotus === 'primary_only',
      )).map((ab) => fmtAb(ab)).slice(0, 3);
      const archetypes = [...(kbC?.threat_archetypes ?? [])]
        .sort((a, b) => archetypePriority(a.id) - archetypePriority(b.id))
        .slice(0, 3)
        .map((a) => a.id);
      const atk = attackOf(enemyHero?.id);
      enemyKitMechanicsRows.push({
        enemy: e.key,
        ...(atk ? { attack: atk.type } : {}),
        ...(bkbPiercing.length ? { bkb_piercing: bkbPiercing } : {}),
        ...(hardControls.length ? { hard_controls: hardControls } : {}),
        ...(saves.length ? { saves_and_defense: saves } : {}),
        ...(dispellableBuffs.length ? { dispellable_buffs: dispellableBuffs } : {}),
        ...(breakablePassives.length ? { breakable_passives: breakablePassives } : {}),
        ...(linkensLotus.length ? { linkens_lotus_targets: linkensLotus } : {}),
        ...(archetypes.length ? { counter_archetypes: archetypes } : {}),
      });
    }
  }
  const enemyKitMechanics = !kbScope.usable || (enemies.length > 0 && enemyKitMissing === enemies.length)
    ? null
    : enemyKitMechanicsRows;
  const enemyKitMechanicsGap = !enemies.length
    ? []
    : !kbTargetPatch
      ? [{ topic: 'enemy_kit_mechanics', reason: 'kb_mechanics_unavailable' }]
      : !kbScope.usable
        ? [{ topic: 'enemy_kit_mechanics', reason: kbScope.reason }]
        : enemyKitMechanics == null
          ? [{ topic: 'enemy_kit_mechanics', reason: 'kb_mechanics_unavailable' }]
          : kbScope.reason
            ? [{ topic: 'enemy_kit_mechanics', reason: kbScope.reason }]
            : [];
  const missingKillerBkb = answersToTopKillers.filter((k) => k.killer_built_bkb === null).map((k) => k.killer);

  // The brief carries the replay's facts and Valve's, not the site's purpose labels: built_for, the gold per purpose and
  // the items held per purpose sorted damage kinds onto stats ("attack damage or armor"), and reviews of 9091400302
  // repeated it as "attacks → buy armor" against Ursa, whose kills the brief shows Halberd and Eul's outlasting. They
  // stay in mode "killer_detail".
  const mineOut = briefMode
    ? mine.map(({ gives: _g, does: _d, built_for: _b, ...rest }) => rest)
    : mine;
  const seenBriefMechanics = new Set();
  const takeBriefMechanics = (itemKey, mech, allow = true) => {
    if (!allow || !mech || seenBriefMechanics.has(itemKey)) return null;
    seenBriefMechanics.add(itemKey);
    return mech;
  };
  const answersOut = deaths.error
    ? null
    : briefMode
      ? answersToTopKillers.map((k) => {
        const proItems = (() => {
          if (!k.pro_items_against_this_killer) return null;
          const stopIds = new Set((k.items_acting_on_their_damage?.stop_it ?? []).map((x) => x.item));
          return k.pro_items_against_this_killer.map(({
            item, name, cost, estimated_minutes_of_my_farm, share_of_pro_games_against_this_hero, share_usually, lift_ratio, pro_games, player_first_held,
            active_mechanics, allies_already_built,
            how, lasts_seconds, their_kills_that_took_no_longer, of_their_kills_timed,
            applies_dispel, dispel_lands_on, their_effects_it_removes, dispellable_enemy_buffs,
          }) => {
            const briefMech = takeBriefMechanics(item, active_mechanics, true);
            return {
              item, name, cost, ...(estimated_minutes_of_my_farm != null ? { farm_min: estimated_minutes_of_my_farm } : {}), share_of_pro_games_against_this_hero, share_usually, lift_ratio, pro_games, player_first_held,
              ...(briefMech ? { active_mechanics: briefMech } : {}),
              ...(allies_already_built ? { allies_already_built } : {}),
              ...(Array.isArray(how) ? { how: stopIds.has(item) ? how.filter((w) => STOPPING_WAYS.has(w) || w === 'applies_a_dispel') : how } : {}),
              ...(lasts_seconds != null ? {
                lasts_seconds,
                ...(their_kills_that_took_no_longer != null ? { their_kills_that_took_no_longer } : {}),
                ...(of_their_kills_timed != null ? { of_their_kills_timed } : {}),
              } : {}),
              ...(applies_dispel ? {
                applies_dispel, dispel_lands_on, their_effects_it_removes,
                ...(dispel_lands_on === 'an_enemy_target' && dispellable_enemy_buffs !== undefined ? { dispellable_enemy_buffs } : {}),
              } : {}),
            };
          });
        })();
        return {
        killer: k.killer,
        kills_of_me: k.kills_of_me,
        share_from_their_attacks: k.share_from_their_attacks,
        share_from_their_abilities_and_items: k.share_from_their_abilities_and_items,
        their_attack: k.their_attack,
        their_casts_in_their_kills: k.their_casts_in_their_kills,
        their_big_items: k.their_big_items,
        killer_built_bkb: k.killer_built_bkb,
        // What makes this enemy's damage, in Valve's words (a passive that stacks on their attacks, a buff that adds
        // attack speed): without it the brief read "physical attacks" as "buy armor" (9091400302, Ursa's Fury Swipes).
        their_abilities: Array.isArray(k.their_abilities)
          // Numbers as one line each ("DAMAGE PER ATTACK 12/20/28/36": one value per level, or one for all), those
          // against heroes (not Roshan's or creeps'); the detail has them all with Valve's keys.
          ? k.their_abilities.map(({ ability, name, ultimate, granted_by, damage_type, goes_through_spell_immunity, cast, dispelled_by, control_types, save_defense_types, valve_text, values }) => ({
            ability,
            name,
            ...(ultimate ? { ultimate } : {}),
            ...(granted_by ? { granted_by } : {}),
            ...(damage_type ? { damage_type } : {}),
            ...(typeof goes_through_spell_immunity === 'boolean' ? { goes_through_spell_immunity } : {}),
            cast,
            dispelled_by,
            ...(control_types ? { control_types } : {}),
            ...(save_defense_types ? { save_defense_types } : {}),
            valve_text,
            ...(values ? { values: values.filter((v) => !/roshan|creep/i.test(v.key)).map((v) => `${v.label ?? v.key} ${Array.isArray(v.value) ? v.value.join('/') : v.value}`) } : {}),
          }))
          : k.their_abilities ?? null,
        // Death by death, how their kills of the player went (the run of damage, its length, health when it began,
        // their attack damage each second): what an item's lasts_seconds is set against.
        // Their casts before each kill are counted in their_casts_in_their_kills; killer_detail lists them per death.
        how_they_killed_me: Array.isArray(k.how_they_killed_me) ? k.how_they_killed_me.map(({ their_casts_in_the_15s_before: _c, ...run }) => run) : k.how_they_killed_me ?? null,
        stop_it_items: k.items_acting_on_their_damage
          ? {
            against_their: k.items_acting_on_their_damage.against_their,
            ...(k.items_acting_on_their_damage.ability_damage_type ? { ability_damage_type: k.items_acting_on_their_damage.ability_damage_type } : {}),
            // lasts_seconds against how long their kills took: stopping the damage for longer than a kill takes.
            // `how` here is how each stops them (not stats like armor or evasion, which stay in killer_detail).
            items: k.items_acting_on_their_damage.stop_it.map(({ item, name, cost, estimated_minutes_of_my_farm, how, active_mechanics, allies_already_built, player_first_held, lasts_seconds, their_kills_that_took_no_longer, of_their_kills_timed, applies_dispel, dispel_lands_on, their_effects_it_removes, dispellable_enemy_buffs }, idx) => {
              const briefMech = takeBriefMechanics(item, active_mechanics, idx < 3 || player_first_held != null);
              return {
                item, name, cost, ...(estimated_minutes_of_my_farm != null ? { farm_min: estimated_minutes_of_my_farm } : {}), how: how.filter((w) => STOPPING_WAYS.has(w) || w === 'applies_a_dispel'), ...(player_first_held != null ? { player_first_held } : {}),
                ...(briefMech ? { active_mechanics: briefMech } : {}),
                ...(allies_already_built ? { allies_already_built } : {}),
                ...(lasts_seconds != null ? { lasts_seconds, their_kills_that_took_no_longer, of_their_kills_timed } : {}),
                ...(applies_dispel ? {
                  applies_dispel, dispel_lands_on, their_effects_it_removes,
                  ...(dispel_lands_on === 'an_enemy_target' && dispellable_enemy_buffs !== undefined ? { dispellable_enemy_buffs } : {}),
                } : {}),
              };
            }),
          }
          : null,
        ...(() => {
          const acting = k.items_acting_on_their_damage;
          if (!acting || !Array.isArray(acting.other_answers) || !acting.other_answers.length) return {};
          const { activeWays, wantsBasicSelfDispel, wantsStrongSelfDispel } = kitRelevantCounterWays(k.killer, acting.against_their, kitList0(k.killer), k.their_big_items);
          const itemMatchesSelfDispel = (i) => (
            i.item !== 'satanic'
            && i.how.includes('applies_a_dispel')
            && i.dispel_lands_on === 'self_or_allies'
            && (
              (i.applies_dispel === 'strong' && (wantsStrongSelfDispel || wantsBasicSelfDispel))
              || (i.applies_dispel === 'basic' && wantsBasicSelfDispel)
            )
          );
          const matched = acting.other_answers
            .filter((i) => Array.isArray(i.how) && (
              i.how.some((w) => activeWays.has(w))
              || itemMatchesSelfDispel(i)
            ))
            .map((i) => {
              const { item, name, cost, how, player_first_held } = i;
              const dispelRelevant = itemMatchesSelfDispel(i);
              const allyBuilt = alliesAlreadyBuiltFor(item);
              return {
                item,
                name,
                cost,
                ...(economy?.gold_per_min > 0 && cost > 0 ? { farm_min: Math.round((cost / economy.gold_per_min) * 10) / 10 } : {}),
                how: how.filter((w) => activeWays.has(w) || (w === 'applies_a_dispel' && dispelRelevant)),
                ...(allyBuilt ? { allies_already_built: allyBuilt } : {}),
                ...(player_first_held != null ? { player_first_held } : {}),
              };
            });
          // Select up to 8 distinct high-signal kit counters: keep every held item + cheapest universal item per counter way
          // first (preferring universal Break like Silver Edge over spell-gated Khanda), then fill remaining slots by cost.
          const picked = [];
          const pickedSet = new Set();
          const coveredWays = new Set();
          const take = (it) => {
            if (pickedSet.has(it.item)) return;
            pickedSet.add(it.item);
            picked.push(it);
            for (const w of it.how) coveredWays.add(w);
          };
          const universalFirst = [...matched].sort((a, b) => Number(a.item === 'angels_demise') - Number(b.item === 'angels_demise') || a.cost - b.cost);
          for (const it of universalFirst) if (it.player_first_held != null) take(it);
          for (const it of universalFirst) if (it.how.some((w) => !coveredWays.has(w))) take(it);
          for (const it of universalFirst) {
            if (picked.length >= 8) break;
            take(it);
          }
          picked.sort((a, b) => a.cost - b.cost || a.item.localeCompare(b.item));
          const compactPicked = picked.map((it, idx) => {
            const briefMech = takeBriefMechanics(it.item, activeMechanicsFor(it.item), idx < 1);
            return briefMech ? { ...it, active_mechanics: briefMech } : it;
          });
          return compactPicked.length ? { kit_counter_items: compactPicked } : {};
        })(),
        ...(() => {
          const repos = (k.items_acting_on_their_damage?.other_answers ?? [])
            .filter((x) => Array.isArray(x.how) && x.how.includes('moves_a_unit'))
            .slice(0, 3)
            .map(({ item, name, cost, player_first_held }, idx) => {
              const briefMech = takeBriefMechanics(item, activeMechanicsFor(item), idx < 1 || player_first_held != null);
              const allyBuilt = alliesAlreadyBuiltFor(item);
              return {
                item, name, cost,
                ...(economy?.gold_per_min > 0 && cost > 0 ? { farm_min: Math.round((cost / economy.gold_per_min) * 10) / 10 } : {}),
                ...(briefMech ? { active_mechanics: briefMech } : {}),
                ...(allyBuilt ? { allies_already_built: allyBuilt } : {}),
                player_first_held,
              };
            });
          return repos.length ? { reposition_items: repos } : {};
        })(),
        pro_items_against_this_killer: proItems,
        ...(k.counter_mechanics ? { counter_mechanics: k.counter_mechanics } : {}),
        detail_available: true,
        };
      })
      : answersToTopKillers;
  const activeItemImpact = briefItemImpact(itemImpact(trace, { hero: slug }, { match: ctx.match, lang, patchData: pd, wikiOpts: ctx.wikiOpts }));
  const briefNote = 'Brief build summary (#512). enemy_kit_mechanics covers all 5 enemies. Per top killer: their_abilities, how_they_killed_me, killer_built_bkb, counter_mechanics, stop_it_items, kit_counter_items, reposition_items, pro_items_against_this_killer (lift_ratio, active_mechanics, allies_already_built). Full: mode="killer_detail".';

  const isTurbo = gameModeOf(ctx.match).is_turbo === true;

  return {
    ref: requestedKiller ? `build:${slug}:${requestedKiller}` : `build:${slug}`, hero: slug, ...(briefMode ? { detail: 'brief' } : {}), ...(requestedKiller ? { killer_filter: requestedKiller } : {}), ...(isTurbo ? { is_turbo: true } : {}), ...dataPatch(pd),
    ...(role.kind ? { my_role: role.kind } : {}), ...(role.pos != null ? { my_position: role.pos } : {}), ...(role.source ? { role_source: role.source } : {}), ...(role.archetype ? { played_as: role.archetype } : {}),
    my_economy: economy,
    // What the player's own hero brings to an item choice: its primary attribute and attack (OpenDota's constants), and
    // how often a death came with one of its spells off cooldown but short of mana (death_context's
    // off_cooldown_without_the_mana) — facts an item's stats (`gives`) can be read against. Null when not known.
    my_hero: myHeroFacts(hero.id, deaths),
    deaths_total: deaths.error ? null : deaths.deaths_total ?? 0,
    // The death tool's own count, here too: a sentence that states it may cite this record.
    killed_by: deaths.error ? null : kills,
    damage_in_my_deaths: !hasDamageData ? null : {
      share_from_enemy_attacks: fromAttacks,
      share_from_enemy_abilities_and_items: fromSpells,
      ...(byIllusionCopy.length ? { share_from_illusions_controller_unknown: fromIllusions, by_illusion_copy: byIllusionCopy } : {}),
      by_enemy: briefMode ? byEnemy.map(({ known_for: _k, ...e }) => e) : byEnemy,
    },
    my_big_items_in_order: mineOut,
    my_active_item_impact: activeItemImpact,
    my_team_aura_and_utility_items: allyAuraUtility,
    enemy_core_big_items: enemyCoreBigItems,
    enemy_kit_mechanics: enemyKitMechanics,
    my_team_courier_deaths: timelineRes.my_team_courier_deaths ?? null,
    ...(briefMode ? {} : {
      gold_in_big_items_by_purpose: Object.fromEntries(Object.entries(goldBy).map(([p, v]) => [p, { gold: v.gold, items: v.items, first_at: v.first_at }])),
      player_already_held_for_this_purpose: {
        attack_damage_or_armor: heldFor('answer_to_attack_damage', 'armor'),
        spell_damage_or_magic_resistance: heldFor('answer_to_spell_damage', 'magic_resistance'),
        disables_or_silences: heldFor('answer_to_disables', 'answer_to_silences'),
        initiation_or_gap_closer: heldFor('initiation_or_gap_closer'),
      },
    }),
    // Null when the deaths could not be read: no deaths known is not "nobody killed me".
    answers_to_top_killers: answersOut,
    most_built_in_this_bracket: bracketCore,
    most_built_by_pros_on_this_hero: core.length ? { pro_games: row.games, played_on_releases: row.releases, ...(fromBefore ? { from_the_patch_before_this_game: true } : sample.few_games ? { few_games: true } : {}), window: 'finished between 10:00 and 24:59', items: briefMode ? core.map(({ built_for: _b, ...i }) => i) : core } : null,
    gap_closers: { mine: myGap ? { item: myGap.item, name: itemName(myGap.item, lang), first_held: myGap.first_held.clock } : null, enemies: theirGaps },
    note: briefMode ? briefNote : 'One way to read answers_to_top_killers: what makes this enemy\'s damage (a passive that stacks on their attacks, a buff that adds attack speed or damage reduction — their_abilities, with dispelled_by), how their kills went (how_they_killed_me), what each item does to exactly that (stops their attacks for lasts_seconds, removes a buff with a dispel cast on them, moves them away, or only reduces the damage), and how it sits with the player\'s own hero (my_hero, the item\'s gives) — the weighing is yours. answers_to_top_killers is per enemy who killed the player most: Valve\'s text of that hero\'s abilities (valve_text is the current release\'s wording; the flags are this game\'s release), the shop\'s big items whose Valve data acts on the kind of damage that enemy did in the deaths (items_acting_on_their_damage: against_their attacks or abilities; stop_it — items that keep that damage off for a time (the enemy cannot act or attack, the player cannot be hit, a buff of theirs comes off) — and other_answers — every other item that acts on it (reduces each hit, moves a unit, reflects a spell…), in brief (name, cost, how, player_first_held, and its dispel fields) —, each cheapest first, `how` each acts on it, read off this patch\'s item data — plus what the archived replays showed it do to an enemy hero it was put on (target_cannot_act: stunned or hexed; disarms_target; removes_their_buffs: took this enemy\'s own effects off them or matches dispellable_enemy_buffs) —, whatever the role — a list to weigh, not a pick; with an item\'s dispel: applies_dispel, dispel_lands_on an enemy it is cast on or on self_or_allies, their_effects_it_removes — that enemy\'s abilities Valve marks removable by this dispel whose modifiers this item was also seen removing as it landed, on that side, in archived replays (removed, games; both facts required; [] = this item was seen removing modifiers in them and none of these; null = not known — the item was never seen removing anything there, or the data is missing) — and, for enemy-targeted dispels, dispellable_enemy_buffs — enemy self/ally buffs confirmed dispellable by both this patch\'s Valve dispel flag and Dota 2 Chinese Wiki per-modifier BUFF+dispel tags (with cast_in_kills/of_kills when kill casts are known; null when Wiki or Valve data is unavailable); for the rest, each of their_abilities has dispelled_by (Valve, per ability) and observed_on — where its modifiers were seen land (them, or enemy heroes) — two facts, not one; observed_on_its_target — the engine\'s state of a hero while the item\'s effect was on it in archived replays (Eul\'s: stunned, i.e. cannot move, attack or cast, and invulnerable), with samples and games; disarm_seconds; goes_through_debuff_immunity), their_attack (melee or ranged, range), their_casts_in_their_kills (in how many of those kills each of their abilities was cast in the 15 s before, by name, of_kills), how_they_killed_me (death by death, numbered as death_context numbers the deaths: what they cast in the 15 s before it — their own buffs included (their_casts_in_the_15s_before, target self/none/me) —, when their last unbroken run of damage on the player began, contact_seconds to the death, their attack and ability damage in it, the player\'s health when it began — from the damage log, summed per second), lasts_seconds on an item whose effect has a duration (disarm, cyclone, ghost form) with their_kills_that_took_no_longer (of_their_kills_timed: how many of that enemy\'s timed kills of the player were over within that many seconds), and their_big_items (with when each was first held), the items pros on this hero build clearly more often against it (association, not proof; matching counter-mechanism fields from items_acting_on_their_damage are attached alongside the pro rate); known_for is the site\'s curated threat tags of that hero. built_for is what the site\'s curated lists and Valve\'s item stats say an item is for; an empty list means "not classified", not "offensive". On my_big_items_in_order, first_purchased is when the player finished buying the item (direct buy or last required component/recipe, null if absent/ambiguous), first_held is when it first sat in a usable inventory slot (not stash, backpack, or courier), delivery_delay_seconds is first_held minus first_purchased when positive, and my_team_courier_deaths_during_delivery lists hero-killed team couriers in [first_purchased, first_held] (a factual lead, not proof of courier owner or cargo). estimated_minutes_of_my_farm = item cost / my_economy.gold_per_min when that is known; "gives" and "does" are Valve\'s data. player_already_held_for_this_purpose groups big items the player already finished by the threats they cover. Shares of damage are over the 12 seconds before each death, of all damage taken in them (the two sums count enemy heroes only). An item built from a big item already held counts only the gold on top of it (gold_on_top_of_items_already_held). Pro shares are professional games, not this bracket; most_built_in_this_bracket (when present) is public games of this bracket and role (STRATZ).',
    gaps: [
      ...(isTurbo ? [{ topic: 'turbo_mode_baselines', reason: 'pro_and_bracket_item_timings_are_from_standard_non_turbo_games' }] : []),
      ...(deaths.error ? [{ topic: 'deaths', reason: deaths.error }] : !hasDamageData ? [{ topic: 'damage', reason: 'no_damage_rows_in_trace' }] : []),
      ...(role.kind ? [] : [{ topic: 'role', reason: ctx.match ? (role.gaps[0] ?? 'role_not_established') : 'no_match_data_for_this_game' }]),
      ...(economy ? [
        ...(economy.source === 'replay_gold_log' || economy.gold_at_20_00_source === 'replay_gold_log' ? [{ topic: 'economy', reason: 'passive_gold_not_in_replay_gold_log' }] : []),
        ...(economy.gold_per_min == null ? [{ topic: 'economy_gpm', reason: 'net_worth_only_not_income_rate' }] : []),
      ] : [{ topic: 'economy', reason: 'no_gold_or_scoreboard_in_trace' }]),
      ...(row ? [] : [{ topic: 'pro_mid_game_items', reason: sample ? `too_few_pro_games_of_this_hero_in_${pd.name}` : 'no_pro_sample_for_hero_in_this_release' }]),
      ...(row && sample.few_games ? [{ topic: 'pro_mid_game_items', reason: `only_${sample.games}_pro_games_of_this_hero_in_${pd.major}_up_to_${pd.name}: shares are from ${row.releases.join(', ')}` }] : []),
      ...pub.gaps,
      ...patchGap(pd),
      ...answersToTopKillers.filter((k) => !k.pro_items_against_this_killer).map((k) => ({ topic: `pro_items_against_${k.killer}`, reason: `no_item_built_clearly_more_often_or_too_few_pro_games_since_${ITEM_VS_SOURCE.since}` })),
      ...(answersToTopKillers.some((k) => k.pro_items_against_this_killer) ? [{ topic: 'pro_items_against_killers', reason: `professional_matches_since_${ITEM_VS_SOURCE.since}_all_releases_together` }] : []),
      // Without the observed-effects data nothing observed is said: every their_effects_it_removes is null, not [].
      ...(OBSERVED?.removals ? [] : [{ topic: 'observed_effects', reason: 'no_observed_effects_data' }]),
      ...(answersToTopKillers.length && !pd.exact ? [{ topic: 'killer_ability_data_of_this_game_patch', reason: `${pd.reason}; ${pd.name} data used` }] : []),
      { topic: 'damage_type_of_abilities', reason: 'top_level_share_combines_ability_damage_types_and_items_without_valve_dmg_flag_stay_unknown' },
      { topic: 'gold_spent_on_small_items', reason: 'only_big_items_are_counted' },
      ...(byIllusionCopy.length ? [{ topic: 'illusion_controller', reason: 'trace_records_copied_hero_of_illusions_not_controller' }] : []),
      ...(!Array.isArray(trace.items)
        ? [{ topic: 'my_team_aura_and_utility_items', reason: 'no_items_in_trace' }]
        : missingAllyInventories.length > 0
          ? [{ topic: 'my_team_aura_and_utility_items', reason: `ally_inventories_missing_in_trace: ${missingAllyInventories.join(', ')}` }]
          : []),
      ...(!Array.isArray(trace.items)
        ? [{ topic: 'enemy_core_big_items', reason: 'no_items_in_trace' }]
        : missingEnemyInventories.length > 0
          ? [{ topic: 'enemy_core_big_items', reason: `enemy_inventories_missing_in_trace: ${missingEnemyInventories.join(', ')}` }]
          : []),
      ...(missingKillerBkb.length > 0
        ? [{ topic: 'killer_built_bkb', reason: `enemy_inventory_not_established_in_trace: ${missingKillerBkb.join(', ')}` }]
        : []),
      ...enemyKitMechanicsGap,
      ...(timelineRes.gaps ?? []),
    ],
  };
}

const LEVELS = [6, 12, 18];
const MARKS = [600, 1200, 1800];
/** When a hero first had each of `LEVELS`, and its level at each of `MARKS`, from the per-second samples. */
function levelsOf(trace, h) {
  const lv = trace.states?.[h]?.level;
  if (!Array.isArray(lv)) return { reached: {}, at: {} };
  const reached = {};
  let next = 0;
  for (let i = 0; i < lv.length && next < LEVELS.length; i += 1) while (next < LEVELS.length && lv[i] != null && lv[i] >= LEVELS[next]) { reached[`level_${LEVELS[next]}`] = traceClock(i + trace.t0); next += 1; }
  const at = {};
  for (const m of MARKS) { const i = m - trace.t0; if (i >= 0 && i < lv.length && lv[i] != null) at[traceClock(m)] = lv[i]; }
  return { reached, at };
}

export function powerSpikes(trace, args = {}, ctx = {}) {
  const slug = slugOf(args.hero);
  const seatIndex = trace.heroes.findIndex((h) => h.key === slug);
  const hero = BY_SLUG.get(slug);
  if (seatIndex < 0 || !hero) return { error: 'unknown_hero', heroes: trace.heroes.map((h) => h.key) };
  const lang = normalizeUiLang(ctx.lang);
  const seat = trace.heroes[seatIndex];
  const role = roleOf(ctx.match, hero, trace, slug);
  const gm = gameModeOf(ctx.match);
  const isTurbo = gm.is_turbo === true;
  const pd = patchForGame(trace.match_id, ctx.match);
  const bigItems = (key) => (itemTimeline(trace, { hero: key }).items ?? []).filter((i) => isBigItemIn(pd, i.item, { minCost: KEY_ITEM_MIN_COST, always: ALWAYS_KEY_ITEMS })).sort((a, b) => a.first_held.t - b.first_held.t);
  const npc = trace.names.indexOf(seat.npc);
  const hasDeaths = Array.isArray(trace.deaths);
  const myDeaths = hasDeaths
    ? realDeaths(trace).filter((d) => d[1] === npc).map((d) => {
      const own = ownerHeroOfName(trace, d[2]);
      return { t: d[0], killer: own ? trace.heroes[own.hero]?.key ?? null : null };
    })
    : null;

  const mine = levelsOf(trace, seatIndex);
  // The ultimate's cooldown as it was in this game's patch.
  const ult = pd.ultimate(hero.id);
  // One entry per mark, the time as a value: a sentence that says "at 20:00" is then one this record holds.
  const levelAt = Object.entries(mine.at).map(([clock, level]) => ({ at: clock, me: level }));

  const enemies = trace.heroes.map((h, i) => ({ h, i })).filter(({ h }) => h.team !== seat.team).map(({ h, i }) => {
    const lv = levelsOf(trace, i);
    for (const [clock, level] of Object.entries(lv.at)) { const row = levelAt.find((x) => x.at === clock); if (row) row[h.key] = level; }
    const kills = myDeaths ? myDeaths.filter((d) => d.killer === h.key) : null;
    const other = BY_SLUG.get(h.key);
    const pub = other && role.bracket ? heroVsRank(hero.id, other.id, role.bracket) : null;
    const pro = other ? heroVs(hero.id, other.id) : null;
    return {
      enemy: h.key, kills_of_me_total: kills ? kills.length : null, reached: lv.reached,
      // No ref of their own: the kill counts beside them are this player's, and belong to this record's ref alone.
      big_items: bigItems(h.key).map((it) => ({
        item: it.item, name: itemName(it.item, lang), first_held: it.first_held.clock,
        ...(GAP.has(it.item) ? { gap_closer: true } : {}),
        // Only for an enemy who killed the player at all: how the kills fall around this item.
        ...(kills?.length ? { kills_of_me_before: kills.filter((d) => d.t < it.first_held.t).length, kills_of_me_from_then_on: kills.filter((d) => d.t >= it.first_held.t).length } : {}),
      })),
      // How the player's hero usually fares with this enemy hero on the other team. "even" is no measurable difference.
      ...(pub ? { my_hero_against_them_in_public_games: { bracket: pub.bracket, games: pub.n, win_rate: r2(pub.wr), my_hero_usually: r2(pub.base), matchup: pub.verdict } } : {}),
      ...(pro ? { my_hero_against_them_in_pro_games: { games: pro.n, win_rate: r2(pro.wr), my_hero_usually: r2(pro.base), matchup: pro.verdict } } : {}),
    };
  }).sort((a, b) => (b.kills_of_me_total ?? -1) - (a.kills_of_me_total ?? -1));

  // The same counts as flat maps ("<enemy>: <item>"), like the death tool's shares: a tool's own counts, which a sentence may quote.
  const before = hasDeaths ? {} : null;
  const after = hasDeaths ? {} : null;
  if (hasDeaths) {
    for (const e of enemies) for (const it of e.big_items) if (typeof it.kills_of_me_before === 'number') { before[`${e.enemy}: ${it.item}`] = it.kills_of_me_before; after[`${e.enemy}: ${it.item}`] = it.kills_of_me_from_then_on; }
  }
  const hasFullNetWorth = Array.isArray(trace?.net_worth)
    && trace.net_worth.length === trace.heroes.length
    && trace.net_worth.every((a) => Array.isArray(a) && a.length > 0);
  const hasAnyNetWorth = Array.isArray(trace?.net_worth)
    && trace.net_worth.some((a) => Array.isArray(a) && a.length > 0);
  return {
    ref: `spikes:${slug}`, hero: slug, ...(gm.game_mode != null ? { game_mode: gm.game_mode, is_turbo: gm.is_turbo } : {}), ...dataPatch(pd),
    kills_of_me: hasDeaths ? Object.fromEntries(enemies.filter((e) => e.kills_of_me_total).map((e) => [e.enemy, e.kills_of_me_total])) : null,
    kills_of_me_before_their_item: before,
    kills_of_me_from_their_item_on: after,
    me: {
      reached: mine.reached,
      ...(ult?.key ? { ultimate: { ability: ult.key, name: ult[lang] ?? ult.en ?? ult.key, ...(Array.isArray(ult.cd) ? { cooldown_by_level: ult.cd } : {}) } } : {}),
      big_items: bigItems(slug).map((it) => ({ item: it.item, name: itemName(it.item, lang), first_held: it.first_held.clock, ...(GAP.has(it.item) ? { gap_closer: true } : {}) })),
    },
    enemies,
    level_at: levelAt,
    ...(role.bracket ? { public_source: { bracket: role.bracket, bracket_name: BRACKET_LABEL[role.bracket]?.[lang] ?? BRACKET_LABEL[role.bracket]?.en ?? role.bracket, source: 'STRATZ', patch: RANK_SOURCE.patch } } : {}),
    pro_source: { since: MATCHUP_SOURCE.since, games: MATCHUP_SOURCE.games },
    note: 'A level or an item is when a hero could do more, not proof that it did. kills_of_me_before / from_then_on count this hero\'s kills of the player around the moment the item was first held. A matchup is how the two heroes fare on opposite teams over many games (the win rate of the player\'s hero with that enemy against it, next to its usual one), not what should have happened here; "even" means no measurable difference.',
    gaps: [
      ...(hasDeaths ? [] : [{ topic: 'deaths', reason: 'no_deaths_in_trace' }]),
      ...(isTurbo ? [{ topic: 'turbo_mode_baselines', reason: 'public_and_pro_matchups_are_from_standard_non_turbo_games' }] : []),
      ...(role.bracket ? [] : [{ topic: 'public_matchups', reason: ctx.match ? 'bracket_unknown_for_this_game' : 'no_match_data_for_this_game' }]),
      ...patchGap(pd),
      { topic: 'ability_levels_of_enemies', reason: 'only_hero_levels_are_read_here' },
      ...(hasFullNetWorth ? [] : [{ topic: 'net_worth_over_time', reason: hasAnyNetWorth ? 'incomplete_in_the_replay_trace' : 'not_in_the_replay_trace' }]),
    ],
  };
}

const HERO = { type: 'string', description: 'Hero key as in match_overview, e.g. "beastmaster". Use the player\'s hero.' };
export const SITUATION_TOOLS = [
  {
    name: 'build_check',
    description: 'The player\'s build against what killed them. Gives their role and 1–5 position (from parsed match lanes or inferred from the replay), their economy (`my_economy`: GPM, net worth / 20:00 gold when known), where the damage in their deaths came from (which enemy, attacks or abilities), each big item they bought in order with its purchase vs delivery timing (`first_purchased`, `first_held`, positive `delivery_delay_seconds`, and any `my_team_courier_deaths_during_delivery`, alongside match-wide `my_team_courier_deaths`), its cost, what Valve lists for it and what it is for (built_for: an answer to attack damage, to spell damage, to disables, a gap closer, magic resistance, armor — empty means not classified), the gold put into each purpose, which big items the player already held for each purpose (player_already_held_for_this_purpose), for each of the (up to two) enemies who killed them most what that hero\'s abilities do in Valve\'s words, how that enemy attacks (melee or ranged), how each of their kills of the player went (what they cast in the 15 s before it, their own buffs included; how many seconds their last run of damage lasted, attack vs ability damage, the player\'s health when it began), the big items they held with when, the shop\'s big items whose Valve data acts on that enemy\'s kind of damage (disarm, push, physical immunity, damage block or return, lowered attack speed, armor, a dispel, on whom it lands and which of that enemy\'s effects it was seen removing there; where each of their abilities\' effects was seen land (observed_on); what the item\'s effect made its target in archived replays (observed_on_its_target, e.g. stunned); or spell immunity, magic barrier, magic resistance) with their cost, and the items pros on this hero build clearly more often against that hero (answers_to_top_killers), each with what it does, `estimated_minutes_of_my_farm` (item cost divided by the player\'s GPM) and whether the player held it, what players of this bracket and role build on the hero in public games (most_built_in_this_bracket, when known), the hero\'s most-built professional items with when the player had them, and when each side got its first gap closer (Blink Dagger and the like). Use it before saying anything about what an item is, what the player\'s build answered, or what to buy.',
    input_schema: { type: 'object', properties: { hero: HERO }, required: ['hero'], additionalProperties: false },
    run: buildCheck,
  },
  {
    name: 'power_spikes',
    description: 'When each side became strong. For the player and every enemy: when they reached level 6, 12 and 18, their big items with the time of each, everyone\'s level at 10:00, 20:00 and 30:00; for each enemy how often they killed the player before and after each of their items; and how the player\'s hero usually fares against each enemy hero in public games of this bracket and in professional games. Use it to say from when an enemy was the problem, whether the player\'s own timing came before or after it, and which enemies the hero is weak or strong against.',
    input_schema: { type: 'object', properties: { hero: HERO }, required: ['hero'], additionalProperties: false },
    run: powerSpikes,
  },
];
