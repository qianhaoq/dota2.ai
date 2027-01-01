/**
 * Shared helpers, constants, gold-lead calculators, fight grouping, and ability
 * cooldown/castability utilities for trace query tools.
 */
import { realDeaths } from '../state.js';
import {
  abilityLevel, clock, heroIndex, heroOfName, nameId, nameOf, region, stateAt,
} from '../query.js';

export const TEAM = { 2: 'radiant', 3: 'dire' };
/** Buildings that are objectives: towers, barracks, the Ancient. Not the filler buildings around a base. */
export const OBJECTIVE = /_(tower\d|melee_rax|range_rax|fort)(_(top|mid|bot))?$/;
/** Hero deaths closer together than this belong to one fight. */
export const FIGHT_GAP = 15;
export const FIGHT_MIN_DEATHS = 3;
/** Item uses that say nothing about a fight. */
export const NOISE_ITEMS = /^item_(tango|clarity|flask|faerie_fire|branches|ward_|enchanted_mango|famango|great_famango|bottle|quelling_blade|madstone|tpscroll$)/;
export const MAX_TIMELINE_ROWS = 150;
export const MAX_FIGHT_WINDOW = 180;

export const fail = (error, extra = {}) => ({ error, ...extra });
export const gapsFor = (trace, topics) => (trace.gaps ?? []).filter((g) => topics.includes(g.topic));
export const heroKeys = (trace) => trace.heroes.map((h) => h.key);
export const where = (s) => (s ? { x: s.x, y: s.y, region: region(s.x, s.y) } : null);

/**
 * Whose side the answer is told from: `ctx.perspective` is a hero of the
 * match. With it, heroes carry `side` (me / ally / enemy) and fights, gold
 * and buildings are stated as my team's and the enemy's, so a reader never
 * has to translate Radiant/Dire or the sign of a gold difference.
 */
export function viewer(trace, ctx) {
  const h = ctx?.perspective == null ? -1 : heroIndex(trace, ctx.perspective);
  return h < 0 ? null : { h, team: trace.heroes[h].team, key: trace.heroes[h].key };
}
export const sideOf = (v, trace, h) => (!v || h < 0 ? {} : { side: h === v.h ? 'me' : trace.heroes[h].team === v.team ? 'ally' : 'enemy' });
/** Team that owns a building, from its engine name (goodguys = Radiant). */
export const buildingTeam = (name) => (/goodguys/.test(name) ? 2 : /badguys/.test(name) ? 3 : 0);

/** The last second of the game: when the Ancient fell, else the last sample. An extract can run on into the post-game. */
export function gameEnd(trace) {
  const fort = Array.isArray(trace.buildings) ? trace.buildings.find((b) => /_fort$/.test(trace.names?.[b[1]] ?? '')) : null;
  return fort ? fort[0] : trace.t0 + trace.n - 1;
}

export function needHero(trace, hero) {
  const h = heroIndex(trace, hero);
  return h < 0 ? { err: fail('unknown_hero', { heroes: heroKeys(trace) }) } : { h, npc: nameId(trace, trace.heroes[h].npc) };
}

/**
 * Abilities this hero can cast: cast at least once, or costing mana (so an
 * active ability the player never pressed still counts as "ready, not
 * used"). Passive abilities that trigger automatically on death
 * (`skeleton_king_reincarnation`, `undying_ceaseless_dirge`) and attack
 * modifiers / passive procs whose uses are never logged as combat-log
 * `DOTA_COMBATLOG_ABILITY` events (`enchantress_impetus`,
 * `silencer_glaives_of_wisdom`, `drow_ranger_frost_arrows`, …) are excluded:
 * claiming "0 casts" or "ready, not cast" on them is false. Active abilities
 * that can also trigger automatically on death (e.g. Shadow Fiend's Requiem)
 * are NOT excluded merely because they have damage without manual casts
 * (Codex P2 on #464). A cooldown alone proves nothing: passives have them too
 * (Counter Helix). A never-cast ability that costs nothing cannot be told from
 * a passive in the replay: a stated gap, not a guess.
 */
export const DEATH_TRIGGERED_ABILITIES = new Set(['skeleton_king_reincarnation', 'undying_ceaseless_dirge']);
/**
 * Zero-mana active abilities that can also trigger automatically without emitting a combat-log
 * `DOTA_COMBATLOG_ABILITY` event. Borrowed Time triggers automatically below 400 HP while off
 * cooldown — starting a cooldown interval in `entry.cd` with no row in `trace.casts` (139 of 183
 * activations across 19 real replays).
 */
export const AUTO_TRIGGERED_ACTIVE_ABILITIES = new Set(['abaddon_borrowed_time']);
/** Generic map interaction abilities every hero carries: never combat spells or skill-build upgrades. */
export const GENERIC_MAP_ABILITIES = new Set([
  'ability_capture',
  'ability_lamp_use',
  'twin_gate_portal_warp',
  'ability_pluck_famango',
  'ability_pluck_lotus',
  'ability_lotus_pool',
  'ability_xp_fountain',
  'ability_launchpad',
  'ability_stone_of_recall',
  'stone_of_recall_teleport',
]);
export const isNonCombatAbility = (a) => typeof a === 'string' && (GENERIC_MAP_ABILITIES.has(a) || a.startsWith('plus_') || a.startsWith('seasonal_') || a.startsWith('special_bonus_'));
/** Key combat, initiation, control, save, and burst items tracked in bilateral death & fight context. */
export const KEY_COMBAT_ITEMS = new Set([
  'blink', 'overwhelming_blink', 'swift_blink', 'arcane_blink',
  'orchid', 'bloodthorn', 'rod_of_atos', 'gungir', 'gungnir', 'sheepstick',
  'cyclone', 'wind_waker', 'black_king_bar', 'minotaur_horn', 'blade_mail',
  'dagon', 'dagon_2', 'dagon_3', 'dagon_4', 'dagon_5',
  'ethereal_blade', 'nullifier', 'abyssal_blade', 'diffusal_blade', 'disperser',
  'silver_edge', 'invis_sword', 'force_staff', 'hurricane_pike',
  'glimmer_cape', 'lotus_orb', 'spirit_vessel', 'urn_of_shadows',
  'meteor_hammer', 'witch_blade', 'devastator', 'parasma', 'harpoon', 'manta',
  'shivas_guard', 'satanic', 'crimson_guard', 'pipe', 'veil_of_discord',
  'solar_crest', 'ghost', 'refresher',
]);
const NON_CAST_LOGGED_ABILITIES = new Set([
  'ancient_apparition_chilling_touch',
  'bounty_hunter_jinada',
  'clinkz_searing_arrows',
  'clinkz_tar_bomb',
  'doom_bringer_infernal_blade',
  'drow_ranger_frost_arrows',
  'enchantress_impetus',
  'huskar_burning_spear',
  'jakiro_liquid_fire',
  'jakiro_liquid_ice',
  'kez_kazurai_katana',
  'kunkka_tidebringer',
  'lycan_summon_wolves_hamstring',
  'mirana_celestial_quiver',
  'morphling_syntropy',
  'obsidian_destroyer_arcane_orb',
  'omniknight_hammer_of_purity',
  'silencer_glaives_of_wisdom',
  'slark_saltwater_shiv',
  'spawnlord_master_freeze',
  'spectre_dispersion',
  'storm_spirit_overload',
  'tusk_walrus_punch',
  'undying_bite',
  'viper_poison_attack',
  'weaver_geminate_attack',
  'weaver_time_lapse_ally',
  'zuus_lightning_hands',
]);

export function hasCastRow(trace, npc, abilityId) {
  return abilityId >= 0 && (trace.casts ?? []).some((c) => c[1] === npc && c[2] === abilityId);
}
export function isNonCastLogged(trace, npc, abilityKey) {
  const aid = nameId(trace, abilityKey);
  if (hasCastRow(trace, npc, aid)) return false;
  return NON_CAST_LOGGED_ABILITIES.has(abilityKey);
}
export function castable(trace, h, npc) {
  const set = new Set();
  for (const c of trace.casts ?? []) if (c[1] === npc) set.add(trace.names[c[2]]);
  for (const [k, e] of Object.entries(trace.abilities?.[h] ?? {})) {
    if ((e.mana > 0 || AUTO_TRIGGERED_ACTIVE_ABILITIES.has(k)) && !DEATH_TRIGGERED_ABILITIES.has(k) && !isNonCastLogged(trace, npc, k)) set.add(k);
  }
  return set;
}

/**
 * Cooldown-detected activations for an auto-triggerable active ability (`abaddon_borrowed_time`).
 * Returns `{ auto, allStarts }` or `null` when `entry.cd` is missing from the trace (unknown, not empty).
 * Distinguishes continuous mid-cooldown reduction splits from `build.js` (where `curr[0] === prev[1]` with
 * no zero-cooldown sample and no Refresher use) from true resets/re-triggers (e.g. level-up + Refresher),
 * and pairs manual combat-log casts 1-to-1 within ±2 s so manual casts are never double-counted as auto-triggers.
 */
const REFRESHER_ITEMS = new Set(['item_refresher', 'item_refresher_shard']);
export function refresherTimes(trace, npc) {
  const out = [];
  for (const u of trace?.item_uses ?? []) {
    if (u[1] === npc && REFRESHER_ITEMS.has(trace.names?.[u[2]])) out.push(u[0]);
  }
  return out;
}
export function cooldownActivations(entry, manualRows, refreshers = [], { checkLevel = true, excludeBackpackSwap = false } = {}) {
  if (!Array.isArray(entry?.cd)) return null;
  const sorted = [...entry.cd].sort((a, b) => a[0] - b[0]);
  const held = Array.isArray(entry.held) ? entry.held : [];
  const starts = [];
  let prev = null;
  for (let i = 0; i < sorted.length; i += 1) {
    const curr = sorted[i];
    const [from, to, init] = curr;
    if (checkLevel && abilityLevel(entry, from + 0.5) <= 0) continue;
    const atHeldStart = excludeBackpackSwap && held.some(([hf]) => Math.abs(from - hf) <= 1.5);
    const prevRem = prev != null && typeof prev[2] === 'number' ? Math.max(0, prev[2] - (from - prev[0])) : 0;
    const refreshed = refreshers.some((rt) => rt >= from - 2 && rt <= from + 0.5);
    // When an item leaves active inventory while cooling down (`prev[1]` at a `held` end) and returns later
    // (`from` at a `held` start), `build.js` closes and reopens the cooldown interval. While away, the cooldown
    // ticks at full speed (drop/stash) or half speed (backpack), so a resumed countdown has `init` within the
    // expected remaining window (or 6 s min backpack swap) and is not a second activation.
    const prevAtHeldEnd = excludeBackpackSwap && prev != null && held.some(([, he]) => Math.abs(prev[1] - he) <= 1.5);
    const remAtLeave = prev != null && typeof prev[2] === 'number' ? Math.max(0, prev[2] - (prev[1] - prev[0])) : 0;
    const awayGap = prev != null ? from - prev[1] : -1;
    const remHalf = Math.max(0, remAtLeave - Math.max(0, awayGap) / 2);
    const isResumed = atHeldStart && prevAtHeldEnd && !refreshed
      && typeof init === 'number' && remAtLeave > 0 && awayGap >= 0
      && init <= Math.max(remHalf + 0.75, 6.5);
    if (isResumed) {
      prev = curr;
      continue;
    }
    // Moving an off-CD item out of the backpack puts it on a 6 s swap cooldown right as a `held` interval begins.
    if (atHeldStart && typeof init === 'number' && init <= 6.5) {
      prev = null;
      continue;
    }
    // `build.js` closes and re-opens a shortened cooldown at the exact same timestamp (`from === prev[1]`).
    // Any positive gap (`from > prev[1]`) reflects an observed zero-cooldown sample (e.g. a reset), and a
    // Refresher Orb/Shard use in [from - 2, from + 0.5] likewise marks a reset rather than a cooldown cut.
    const isCut = prev != null && from === prev[1] && !refreshed
      && typeof prev[2] === 'number' && typeof init === 'number'
      && prevRem > 2 && init < prevRem - 0.5;
    prev = curr;
    if (isCut) continue;
    starts.push({ t: from, clock: clock(from), cooldown: typeof init === 'number' ? init : Math.round((to - from) * 10) / 10 });
  }
  const usedManual = new Set();
  const auto = [];
  for (const st of starts) {
    let bestIdx = -1; let bestDt = Infinity;
    for (let j = 0; j < manualRows.length; j += 1) {
      if (usedManual.has(j)) continue;
      const d = Math.abs(manualRows[j][0] - st.t);
      if (d <= 2 && d < bestDt) { bestDt = d; bestIdx = j; }
    }
    if (bestIdx >= 0) usedManual.add(bestIdx);
    else auto.push(st);
  }
  return { auto, allStarts: starts };
}

/** Hero deaths grouped into fights: [{ from, to, deaths: [[t, victimName, killerName, row]] }]. */
export function fights(trace) {
  const out = [];
  for (const d of [...realDeaths(trace)].sort((a, b) => a[0] - b[0])) {
    const last = out.at(-1);
    if (last && d[0] - last.to <= FIGHT_GAP) { last.to = d[0]; last.deaths.push(d); } else out.push({ from: d[0], to: d[0], deaths: [d] });
  }
  return out.filter((f) => f.deaths.length >= FIGHT_MIN_DEATHS);
}

/** The fights match_overview numbers ("fight:N" is the Nth): three or more hero deaths, each within FIGHT_GAP seconds of the last. */
export function matchFights(trace) {
  return fights(trace);
}

/** Use the seat key even when the raw NPC name has different underscores. */
export function combatantName(trace, npc) {
  const index = heroOfName(trace, npc);
  return trace.heroes[index]?.key ?? nameOf(trace, npc);
}

/**
 * Positive damage records, not assist credit. Damage is bucketed by the log's
 * whole second. Include the death bucket and nine preceding ones, excluding any
 * prior life (including the ambiguous bucket of a previous death). Direct hero
 * names only. A single source cannot exclude a save, disable or unowned unit.
 */
export function recentHeroHits(trace, death) {
  const victim = heroOfName(trace, death[1]);
  if (victim < 0 || !trace.damage?.length || !Array.isArray(trace.deaths)) return null;
  const end = Math.floor(death[0]);
  let start = end - 9;
  for (const [t, target] of trace.deaths) {
    if (target === death[1] && t < death[0] && t >= start) start = Math.floor(t) + 1;
  }
  const byHero = new Map();
  for (const [sec, npc, target, , value] of trace.damage) {
    if (target !== death[1] || sec < start || sec > end || !Number.isFinite(value) || value <= 0) continue;
    const attacker = heroOfName(trace, npc);
    if (attacker < 0 || trace.heroes[attacker].team === trace.heroes[victim].team) continue;
    const hero = combatantName(trace, npc);
    if (!hero || ![2, 3].includes(trace.heroes[attacker].team) || ![2, 3].includes(trace.heroes[victim].team)) continue;
    byHero.set(hero, (byHero.get(hero) ?? 0) + value);
  }
  if (!byHero.size) return null;
  return { from: clock(start), through: clock(end), by_hero: Object.fromEntries(byHero) };
}

/** @param {any} trace @param {any} d @param {number | null} [t0] @param {any} [view] */
export function deathRow(trace, d, t0 = null, view = null) {
  const v = heroOfName(trace, d[1]);
  return {
    t: d[0], clock: clock(d[0]), ...(t0 == null ? {} : { dt: Math.round((d[0] - t0) * 10) / 10 }),
    hero: combatantName(trace, d[1]), ...(view ? sideOf(view, trace, v) : { team: v >= 0 ? TEAM[trace.heroes[v].team] : null }),
    killer: combatantName(trace, d[2]), row: d[3], recent_damage_buckets: recentHeroHits(trace, d),
  };
}

/** The combat log's gold reason for what selling an item gave back: money moved, not money earned. */
const GOLD_SOLD = 6;
/**
 * A net worth graph is read as one point a minute when it is short of the game's minutes by no more than this:
 * three points, or 15% of the game if that is more. The 23 corpus graphs that are per minute are 0 to 3 short
 * (34 for 35 minutes … 63 for 66); the one that is not has 36 points for 74.
 */
const GRAPH_SHORT_POINTS = 3;
const GRAPH_SHORT_SHARE = 0.15;

/**
 * Radiant's lead in gold earned, per game minute, summed from the combat log's gold rows (the trace's `gold`):
 * at minute m, what Radiant's heroes had gained before m:00 less what Dire's had — every gain but an item sold.
 *
 * The passive income is not in the log. It is the same for all ten heroes (checked per hero on 9100904020: each
 * is short of the match record by the same 277 / 1152 / 2025 / 2897 gold at 10 / 20 / 30 / 40 minutes), so it
 * cancels in a lead. Against the match record's radiant_gold_adv over the 17 corpus games that have both: 223
 * gold a minute apart on average over 774 minutes, 15 of the games within 140. What it lacks is income only
 * one side has and the log does not list: an abandoned ally's share (one game, 160 a minute after the
 * abandon) and gold-per-minute items and talents (one game, about 240 a minute late on).
 *
 * Null for a trace built before the gold rows were kept: it does not know.
 */
function earnedLead(trace) {
  if (!Array.isArray(trace?.gold) || !trace.gold.length || !Array.isArray(trace.heroes)) return null;
  const last = Math.floor(gameEnd(trace) / 60);
  if (!(last >= 0)) return null;
  // step[m]: what was gained in the minute before m:00 (gold before the horn counts into minute 0's).
  const step = new Array(last + 1).fill(0);
  let gap = step.length;
  for (const row of trace.gold) {
    if (!Array.isArray(row)) return null;
    const [minute, who, reason, sum] = row;
    if (reason === GOLD_SOLD || Number.isFinite(sum) && sum <= 0) continue;
    if (!Number.isInteger(minute)) return null;
    const m = Math.max(0, minute + 1);
    if (m >= gap) continue;
    const h = heroOfName(trace, who);
    // A named unit outside the roster doesn't contribute hero income.
    if (Number.isInteger(who) && h < 0) continue;
    const side = h < 0 ? 0 : trace.heroes[h].team === 2 ? 1 : trace.heroes[h].team === 3 ? -1 : 0;
    // A partial credit can reverse the lead. Every later point is cumulative.
    if (!side || !Number.isInteger(who) || !Number.isInteger(reason) || !Number.isFinite(sum)) gap = m;
    else step[m] += side * sum;
  }
  let lead = 0;
  return step.map((v, m) => m < gap ? (lead += v) : null);
}

/**
 * The replay's net worth graph, per hero, when it can be read as one point a game minute: every hero has one,
 * and the shortest covers the game. Some replays' graphs are sparser (9099561801: 36 points for 73:37): read as
 * minutes they put minute 49's net worth at minute 24. The builder already leaves out a graph that is denser.
 * Null otherwise.
 */
export function netWorthGraph(trace) {
  const nw = Array.isArray(trace?.net_worth) ? trace.net_worth : null;
  if (!nw || !Array.isArray(trace.heroes) || nw.length !== trace.heroes.length || nw.some((g) => !Array.isArray(g) || !g.length)) return null;
  const minutes = Math.min(...nw.map((g) => g.length));
  const game = Math.floor(gameEnd(trace) / 60) + 1;
  if (game - minutes > Math.max(GRAPH_SHORT_POINTS, GRAPH_SHORT_SHARE * game)) return null;
  return nw;
}

/**
 * Radiant's lead per game minute and where it is from, best first:
 * - `match_record`: the match record's gold lead (OpenDota's radiant_gold_adv), when the caller has it;
 * - `replay_gold_log`: the same quantity — gold earned — summed from the replay's combat log (earnedLead);
 * - `replay_net_worth`: the replay's net worth graph summed by team. Another quantity (items and gold held, so
 *   a death or a buyback moves it), and which second of a minute a point was taken is not recorded: on the same
 *   17 games it is 2898 a minute away from the record on average.
 * Null when there is none of the three.
 * @returns {{ lead: (number|null)[], source: 'match_record' | 'replay_gold_log' | 'replay_net_worth' } | null}
 */
export function goldLead(trace, ctx = {}) {
  if (Array.isArray(ctx.match?.radiant_gold_adv) && ctx.match.radiant_gold_adv.length) return { lead: ctx.match.radiant_gold_adv, source: 'match_record' };
  const earned = earnedLead(trace);
  if (earned) return { lead: earned, source: 'replay_gold_log' };
  const nw = netWorthGraph(trace);
  if (!nw) return null;
  const minutes = Math.min(...nw.map((g) => g.length));
  // A missing player sample must not give the other team a spurious lead.
  const lead = Array.from({ length: minutes }, (_, m) => {
    let total = 0;
    for (let i = 0; i < nw.length; i++) {
      const side = trace.heroes[i]?.team;
      if (!Number.isFinite(nw[i][m]) || (side !== 2 && side !== 3)) return null;
      total += side === 2 ? nw[i][m] : -nw[i][m];
    }
    return total;
  });
  return { lead, source: 'replay_net_worth' };
}

/** Radiant's lead per game minute (goldLead), or null. */
export function goldAdvantage(trace, ctx = {}) {
  return goldLead(trace, ctx)?.lead ?? null;
}

/** What a tool says its gold lead was read from. */
export const GOLD_LEAD_SOURCE = { match_record: 'match_data_gold_lead', replay_gold_log: 'replay_gold_log_lead', replay_net_worth: 'replay_net_worth_lead' };

/** Whether hero `j` can be placed (or ruled out as dead) at `t`: unsampled alive or position leaves proximity unknown. */
export function heroNearKnown(trace, j, t) {
  const st = stateAt(trace, j, t);
  if (st) {
    const rawAlive = trace.states?.[j]?.alive?.[st.t - trace.t0];
    if (rawAlive === 0) return true;
    return rawAlive === 1 && st.x != null && st.y != null;
  }
  const k0 = Math.round(t) - trace.t0;
  return k0 >= 0 && k0 < trace.n && trace.states?.[j]?.alive?.[k0] === 0;
}

/** The ability key of hero h that `name` means: exact, with the hero prefix, or a unique suffix. */
export function resolveAbility(trace, h, name) {
  const keys = Object.keys(trace.abilities[h]);
  const k = String(name ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (!k) return null;
  return keys.find((x) => x === k) ?? keys.find((x) => x === `${trace.heroes[h].key}_${k}`) ?? (keys.filter((x) => x.endsWith(`_${k}`)).length === 1 ? keys.find((x) => x.endsWith(`_${k}`)) : null) ?? null;
}
