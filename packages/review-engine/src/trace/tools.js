/**
 * Query tools over a match trace — the questions a reviewer asks of a replay.
 * Pure and deterministic: (trace, args) → JSON. One registry (TRACE_TOOLS)
 * feeds the agent's function schema, the MCP server and the CLI.
 *
 * Every answer is a list of facts with their game time and, where one event
 * backs it, the row of trace/events.jsonl it came from. A record that
 * describes one moment (a death, a cast, a fight, an immunity window, an
 * item) carries a `ref`: a stable handle a review cites as its evidence, so
 * a reader — or a checker — can see exactly which record a sentence is about.
 * A tool's own counts and totals (deaths_total, by_target, …) belong to the
 * result's top-level `ref` with `ref_scope: 'summary'`: citing it covers those
 * numbers only, not everything nested below. Tools report; they do
 * not judge. What the trace cannot show is returned under `gaps`, never
 * guessed: an absent value is unknown, not false.
 */
import { fail } from './tools/shared.js';
import { matchOverview } from './tools/overview.js';
import { deathContext, ownFountain, TRADE_SECONDS } from './tools/deaths.js';
import { abilityAudit, immunityWindows } from './tools/abilities.js';
import { fightTimeline, itemTimeline, tempoReport } from './tools/timeline.js';

export {
  DEATH_TRIGGERED_ABILITIES,
  AUTO_TRIGGERED_ACTIVE_ABILITIES,
  GENERIC_MAP_ABILITIES,
  isNonCombatAbility,
  KEY_COMBAT_ITEMS,
  refresherTimes,
  cooldownActivations,
  matchFights,
  netWorthGraph,
  goldLead,
  goldAdvantage,
  GOLD_LEAD_SOURCE,
} from './tools/shared.js';
export { matchOverview } from './tools/overview.js';
export { deathContext, ownFountain, TRADE_SECONDS } from './tools/deaths.js';
export { abilityAudit, immunityWindows } from './tools/abilities.js';
export { fightTimeline, itemTimeline, tempoReport } from './tools/timeline.js';

const HERO = { type: 'string', description: 'Hero as in match_overview.heroes[].hero, e.g. "beastmaster".' };
const TIME = { type: ['number', 'string'], description: 'Game time: seconds, or "mm:ss".' };

/** @type {{ name: string, description: string, input_schema: object, run: (trace: any, args?: any, ctx?: any) => any }[]} */
export const TRACE_TOOLS = [
  {
    name: 'match_overview',
    description: 'The whole game at a glance, from the replay: both line-ups with deaths and final level, every fight (three or more hero deaths close together) with who lost fewer heroes, and when each building fell. For a lost game, told from one hero: `turning_fight` and `lanes` (`lost_from_the_lanes`) are pure gold-curve indicators, not draft or cause verdicts (scaling lineups can trail by >2000 gold at 10:00 without losing the game in lane). Start here to find the fights and moments worth a closer look.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
    run: matchOverview,
  },
  {
    name: 'death_context',
    description: "What led to a hero's real deaths, from both sides: for the seconds before each one, where the player was, which enemies were within 2200 units (with distance, `hp_pct`, `mana`, and `level`), player health/mana and ready abilities/items, bilateral enemy kill threat at window start (`enemy_context_at_window_start`: nearby enemies' ready, no-mana, and on-cooldown abilities plus held key combat items), attackers who arrived from outside 2200 or respawned after window start (`attackers_arrived_after_window_start`), active enemy smokes or runes overlapping the window (`enemy_active_buffs_in_window`), who dealt the damage, what the enemies who damaged the player cast in the window on anything but the player — their own buffs, target self or none (`attackers_casts_not_on_me`; `enemy_casts_on_me` holds those aimed at the player), the disables that landed (`disable_seconds_in_window`), chronological control intervals (`control_intervals`, distinguishing spell-blocking controls `blocks_spells: true` from `rooted`/`muted` with `blocks_spells: false`), merged spell-lock intervals (`spell_blocked_intervals`), continuous spell-lock right up to death (`continuous_spell_block_to_death_seconds`), unblocked cast-window bounds after first enemy hero damage (`unblocked_seconds_from_first_damage: { min, max }` over the 1 s damage bucket), whether guaranteed spell-blocked at first enemy hero damage (`spell_blocked_at_first_damage`, `null` when ambiguous within the 1 s damage bucket), enemy ultimates absorbed (`enemy_ultimates_absorbed`), what the player cast, nearby fights within [-30 s before engagement, +15 s after] (`nearby_fight`), nearby building/Roshan activity (`nearby_objective`), killer kind and whether it was a neutral/tower/Roshan/Tormentor/creep death with zero enemy hero damage (`non_hero_death_without_enemy_hero_damage`), and who else died around it. Without `index`, every real death. In-place revivals (Wraith King's Reincarnation, Aegis of the Immortal) are not counted as deaths; when the hero had any, they are listed apart under `resurrections` (`resurrection:<hero>:<n>`, with `died_for_real_within_20s` when the hero died again right after reviving), and for Wraith King each real death gives `reincarnation_at_death` (`not_learned`, `on_cooldown`, `insufficient_mana`). Auto-triggerable active abilities that fired automatically without a combat-log cast (e.g. Abaddon's Borrowed Time below 400 HP, detected from cooldown starts) are listed under `auto_triggered` and excluded from `ready_not_cast`. An ability off cooldown that the hero never had the mana for in the window is listed apart (`off_cooldown_without_the_mana`), not as ready; attack modifiers whose uses are not logged as ability casts are excluded from `ready_not_cast`. `deaths_where` lists, by game time, the deaths that share factual traits (three or more enemies, in/outside fights, traded/not traded, before a nearby fight within 30 s, non-hero without enemy hero damage, absorbed enemy ultimate) and `damage_share_in_death_windows` says where the damage came from. `most_left_unused` sorts the hero's deaths by unused ready own abilities at window start (rule in `most_left_unused_rule`) — a factual sort, not a verdict on avoidability; read `ready_not_cast` together with `control_intervals`, `spell_blocked_intervals`, `continuous_spell_block_to_death_seconds`, `unblocked_seconds_from_first_damage`, `spell_blocked_at_first_damage`, and `off_cooldown_without_the_mana` (plus cast point/channeling/target range) when judging cast opportunity.",
    input_schema: { type: 'object', properties: { hero: HERO, index: { type: 'integer', minimum: 1, description: 'Which death, counting from 1. Omit for all.' }, window: { type: 'number', minimum: 4, maximum: 30, description: 'Seconds before the death to look at (default 12).' } }, required: ['hero'], additionalProperties: false },
    run: deathContext,
  },
  {
    name: 'ability_audit',
    description: "Every cast of one ability by one hero: the target and its health, whether the target was spell immune at that moment, who was near, which enemy heroes it damaged in the 15 seconds after, or until its next cast (`enemy_heroes_damaged_within_15s`, for an ability that deals damage), and which heroes died in the next 12 seconds. `casts_where` are neutral outcome filters, not mistake counts (peeling, zoning, forcing BKB, or stopping TP do not require killing the target within 12 s). Also how long the ability sat ready while the hero was alive, and the hero's real deaths with it ready and not cast (for passive death-triggered abilities such as `skeleton_king_reincarnation` or `undying_ceaseless_dirge`, `triggered_on_death` lists when it triggered instead; for auto-triggerable active abilities such as `abaddon_borrowed_time`, `casts` includes both `trigger: \"manual\"` casts and `trigger: \"auto\"` cooldown-detected activations with `manual_casts_total` and `auto_triggered_total`; for attack modifiers or passives whose uses are not logged as ability casts, `casts_logged: false` with `casts_total: null` and `damage_to_enemy_heroes_total` instead of 0 casts).",
    input_schema: { type: 'object', properties: { hero: HERO, ability: { type: 'string', description: 'Ability key, with or without the hero prefix, e.g. "primal_roar".' } }, required: ['hero', 'ability'], additionalProperties: false },
    run: abilityAudit,
  },
  {
    name: 'immunity_windows',
    description: "When heroes were spell immune from an item (Black King Bar): start, end, length. With watch_hero + watch_ability, each window also says what that ability was doing when the window opened — ready, on cooldown (and the cast that put it there), its owner dead — and whether it was cast on the immune hero during the window.",
    input_schema: { type: 'object', properties: { hero: { ...HERO, description: 'Only this hero\'s windows.' }, team: { type: 'string', enum: ['radiant', 'dire'] }, watch_hero: HERO, watch_ability: { type: 'string' } }, additionalProperties: false },
    run: immunityWindows,
  },
  {
    name: 'fight_timeline',
    description: 'A stretch of the game second by second (at most 180 s): where all ten heroes stood at the start and at the first death, then every cast, auto-triggered ultimate (`auto_trigger`, e.g. Abaddon Borrowed Time), key item use, spell-immunity activation, death, in-place revival (`reincarnation`, `aegis`) and building kill in order, how many heroes each side lost in it (`hero_deaths_in_window`, real deaths only), and who dealt and took the damage.',
    input_schema: { type: 'object', properties: { from: TIME, to: TIME }, required: ['from', 'to'], additionalProperties: false },
    run: fightTimeline,
  },
  {
    name: 'item_timeline',
    description: "When a hero purchased (`first_purchased`, direct shop buy or last required component/recipe) and first held (`first_held`, in a usable slot — not stash, backpack, or on a courier) each item, in order, with `delivery_delay_seconds`, whether they still had it at the end, team courier deaths (`my_team_courier_deaths` / `enemy_team_courier_deaths`), and any team courier deaths during `[first_purchased, first_held]` (`*_courier_deaths_during_delivery`). Works for any hero of the match: use it for the player's build (distinguishing paid-but-undelivered items from slow farming) and for when an enemy finished a key item.",
    input_schema: { type: 'object', properties: { hero: HERO }, required: ['hero'], additionalProperties: false },
    run: itemTimeline,
  },
  {
    name: 'tempo_report',
    description: "What a hero's team did with the game, in stretches of ten minutes, and where the hero was meanwhile: buildings each side took, hero deaths, each fight with who lost fewer heroes, whether a building followed it within 120 seconds and whether the hero was there; and for the hero the share of their living time on each side of the map, alone or with allies near, and their damage to buildings next to their teammates'. `team` is that hero's team, `opponents` the other. Use it for how the game was played as a whole — who was taking the map and when, whether won fights turned into buildings, whether the hero was where their team was — not for one moment.",
    input_schema: { type: 'object', properties: { hero: HERO }, required: ['hero'], additionalProperties: false },
    run: tempoReport,
  },
];

/** Run a tool by name. Unknown names and thrown errors come back as `{ error }`, never an exception. */
export function runTraceTool(trace, name, args = {}, ctx = {}) {
  const tool = TRACE_TOOLS.find((t) => t.name === name);
  if (!tool) return fail('unknown_tool', { tools: TRACE_TOOLS.map((t) => t.name) });
  if (trace?.schema !== 'dota2.ai/match-trace@1') return fail('invalid_trace');
  try { return { tool: name, ...tool.run(trace, args ?? {}, ctx) }; } catch { return fail('tool_failed', { tool: name }); }
}
