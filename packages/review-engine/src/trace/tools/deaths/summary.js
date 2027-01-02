/**
 * Bilateral death context tool (`death_context`) and death pattern summaries.
 */
import { ANTI_HEAL_MODIFIER, BREAK_MODIFIER } from "../../build.js";
import { decisionSample, sampledTimer } from "../decisionSample.js";
import { afterLastCast, chargeCooldowns } from "./resources.js";
import {
  heroStateAt, boughtBackAfter, classifyDeath, realDeaths, resurrections, reincarnationAtDeath, fightParticipation, sieges,
  VERIFIED_VISIBILITY_SOURCE, hasVerifiedEnemyVisibility, exposedToEnemyAt,
} from "../../state.js";
import {
  abilityLevel, clock, cooldownLeft, dist, hasHealthSample, heldAt, heroOfName, manaCost, mostMana, nameId, nameOf, nearby, ownerHeroOfName, stateAt, unit,
} from "../../query.js";
import {
  TEAM, AUTO_TRIGGERED_ACTIVE_ABILITIES, GENERIC_MAP_ABILITIES, isNonCombatAbility, KEY_COMBAT_ITEMS, NOISE_ITEMS,
  fail, gapsFor, where, viewer, sideOf, needHero, castable, refresherTimes, cooldownActivations,
  fights, deathRow, heroNearKnown,
} from "../shared.js";
import {
  BACKPACK_KEY_ITEMS,
  DISABLED,
  FORCE_DISPLACEMENT_ITEMS,
  NON_HERO_SUICIDE_KINDS,
  deathControlSummary,
  killerKind,
  round1,
  unitStatesInWindow,
} from "./controlChain.js";
import {
  attackersArrivedAfterWindowStart,
  attackersItemUsesInWindow,
  enemyActiveBuffsInWindow,
  enemyContextAtWindowStart,
  enemyCouldControlCreep,
  enemyUltimatesAbsorbed,
  nearbyFightFor,
  nearbyObjectiveFor,
  readyDefensiveItemsNotUsed,
} from "./enemyContext.js";
import {
  deathMovementContext,
  initiationGapClosers,
  ownFountain,
  ownObserverContext,
  wardsAt,
} from "./movement.js";

const share = (me) => (hasHealthSample(me) ? Math.round((me.hp / me.max_hp) * 100) / 100 : null);
const belowHalf = (me) => (hasHealthSample(me) ? me.hp * 2 < me.max_hp : null);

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
function deathPatterns(trace, deaths, { allSources = false, includeLegacyHabitCounts = false, hasDamageLog = true, hasVerifiedVisibility = false } = {}) {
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
      ...(hasVerifiedVisibility ? { exposed_to_enemy_at_window_start: of((d) => d.exposed_to_enemy?.at_window_start === true) } : {}),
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
      ...(hasVerifiedVisibility ? { exposed_to_enemy_at_window_start: deaths.filter((d) => d.exposed_to_enemy?.at_window_start == null).length } : {}),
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

// The lane preview needs the same opening as an evidence card, before the
// player (or the model) chooses a death. Keep one definition of the sample,
// including the previous-life guard, credit ties and signed movement.
function openingReader(trace, h, npc, myRawDeaths, window, ctx) {
  // Where the hero respawns: each snapshot says how far from it the hero stood, so the window shows whether they
  // were heading home or away from it. Null when the trace never sampled a respawn.
  const fountain = ownFountain(trace, h, npc);
  const ultimates = typeof ctx.ultimatesOf === 'function' ? ctx.ultimatesOf(trace.heroes[h].key) : null;
  return (d) => {
    const t = d[0], from = t - window;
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
    const previous = myRawDeaths.filter((o) => o !== d && o[0] < t && (classifyDeath(trace, o).revived_at ?? o[0]) >= Math.floor(from));
    const crossesPriorDeath = previous.length > 0;
    const opening = crossesPriorDeath ? null : decisionSample(trace, h, from, ultimates);
    // The combat log credits a seat. A summon may have earned the hit.
    // Never turn a nearby hit into evidence of the player's click or intent.
    let creepCredit = null;
    if (opening && t >= 0 && t < 600 && Array.isArray(trace.creep_kills)) {
      for (const r of trace.creep_kills) {
        if (!Array.isArray(r) || r[1] !== npc || !Number.isFinite(r[0]) ||
            r[0] < from || r[0] >= t || (creepCredit && r[0] < creepCredit.t)) continue;
        const kind = r[2] === 'd' ? 'deny' : r[2] === 'n' ? 'neutral' : r[2] === 'l' ? 'lane' : null;
        if (kind) creepCredit = { t:r[0], clock:clock(r[0]), kind, seconds_before:Math.round((t-r[0])*10)/10 };
      }
    }
    const firstFountainDist = snapshots[0]?.me?.to_own_fountain;
    const lastFountainDist = snapshots.at(-1)?.me?.to_own_fountain;
    const heading = {
      health_share_at_window_start: share(snapshots[0]?.me),
      // How much closer to their own fountain the hero was at the last snapshot than at the window's start: positive
      // heading home, negative heading away from it. Null when either distance is unknown. Over 1089 deaths outside
      // fights in 32 games (scripts/calibrate.mjs), the 101 heading home by 1500 or more were traded 13% of the time,
      // the fewest of any; 240 began farming (17%). An escape that came too late buys nothing.
      // Both ends alive and in this life: a window that reaches back past the hero's previous death or gravestone
      // (a respawn, buyback or in-place revival less than a window ago) has no heading (Codex P1 on #415).
      moved_toward_own_fountain: firstFountainDist != null && lastFountainDist != null && !crossesPriorDeath ? firstFountainDist - lastFountainDist : null,
    };
    return { snaps, snapshots, opening, previous, crossesPriorDeath, creepCredit, heading };
  };
}

const DEFAULT_WINDOW = 12;

/** Navigation input only. Never publish this projection as a tool record. */
export function laneDeathSamples(trace, hero, ctx = {}) {
  if (trace?.schema !== 'dota2.ai/match-trace@1' || !Array.isArray(trace.deaths)) return null;
  const { h, npc, err } = needHero(trace, hero);
  if (err) return null;
  const deaths = realDeaths(trace).filter(d => d[1] === npc).sort((a,b) => a[0]-b[0]);
  const raw = trace.deaths.filter(d => d[1] === npc);
  const observe = openingReader(trace, h, npc, raw, DEFAULT_WINDOW, ctx);
  // Take the first four before dropping gaps to preserve the original
  // death ordinal, even if an opening cannot be sampled or crosses a life.
  return deaths.map((d, i) => [d, i+1]).filter(([d]) => d[0] < 600).slice(0, 4).flatMap(([d,n]) => {
    const { snapshots, opening, crossesPriorDeath, creepCredit, heading } = observe(d);
    if (!opening || crossesPriorDeath) return [];
    return [{
      n, clock:clock(d[0]), killer:nameOf(trace,d[2]), snapshots,
      opening_sample:opening, last_creep_credit_in_window:d[0] >= 0 ? creepCredit : null,
      ...heading,
    }];
  });
}

export function deathContext(trace, args = {}, ctx = {}) {
  const view = viewer(trace, ctx);
  const { h, npc, err } = needHero(trace, args.hero);
  if (err) return err;
  const includeLegacyHabitCounts = args.include_legacy_habit_counts === true;
  // Whole seconds: the window is part of the records' refs, and a ref has to resolve to the same window.
  const window = Math.round(Math.min(30, Math.max(4, Number(args.window) || DEFAULT_WINDOW)));
  const real = realDeaths(trace);
  const all = real.filter((d) => d[1] === npc).sort((a, b) => a[0] - b[0]);
  const myRawDeaths = (trace.deaths ?? []).filter((d) => d[1] === npc);
  const hasReincarnation = trace.heroes[h].key === 'skeleton_king' || Boolean(trace.abilities?.[h]?.skeleton_king_reincarnation);
  // Deaths are numbered from 1, as their refs are (`death:<hero>:1`): the refusal says which numbers exist (#766).
  if (args.index != null && !all[args.index - 1]) return fail('no_such_death', { deaths: all.length, ...(all.length ? { first_index: 1, last_index: all.length } : {}) });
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
  // Only nearby fights need participation. Compute it at most once per
  // lookup, without sharing mutable results between heroes or traces.
  const fightInfos = allFights.map((f, fi) => {
    let part;
    return { ref: `fight:${fi + 1}`, f, get part() { return part ??= fightParticipation(trace, f); } };
  });
  const allSieges = Array.isArray(trace.damage) ? sieges(trace) : [];
  const hasDamageLog = Array.isArray(trace.damage);
  // Keep the log's order (including ties), even on older unsorted traces.
  const incoming = hasDamageLog ? trace.damage.filter(row => row[2] === npc) : [];
  const observe = openingReader(trace, h, npc, myRawDeaths, window, ctx);
  const out = pick.map(([d, n]) => {
    const t = d[0]; const from = t - window;
    const { snaps, snapshots, opening, previous, crossesPriorDeath, creepCredit, heading } = observe(d);
    const atDeath = nearby(trace, h, t, 2200);
    const atPos = stateAt(trace, h, t - 1);
    // Every second of the window and the death itself, not only the snapshots: an ally who came and went between two of them was there.
    let mostAllies = atDeath.me && snaps.every((x) => x.me) ? Math.max(atDeath.allies.length, ...snaps.map((x) => x.allies.length)) : null;
    for (let sec = Math.floor(from); mostAllies != null && sec < t; sec += 1) { const at = nearby(trace, h, sec, 2200); mostAllies = at.me ? Math.max(mostAllies, at.allies.length) : null; }
    const abilities = Object.entries(trace.abilities[h]).filter(([k, e]) => can.has(k) && !isNonCombatAbility(k) && abilityLevel(e, from) > 0)
      .map(([k, e]) => ({
        ability: k,
        level: abilityLevel(e, from),
        cooldown_left: sampledTimer(e, from),
        mana_cost: manaCost(e, from, t),
      }));
    // Ready is not castable: with less mana all window long than it costs, it was never an option.
    const mana = mostMana(trace, h, from, t);
    const noMana = (a) => a.mana_cost != null && mana != null && mana < a.mana_cost;
    const hasItems = Array.isArray(trace.items) && trace.items[h] != null && typeof trace.items[h] === 'object' && !Array.isArray(trace.items[h]);
    const items = hasItems
      ? Object.entries(trace.items[h]).filter(([, e]) => heldAt(e, from))
        .map(([k, e]) => ({ item: k.replace(/^item_/, ''), ...(e.cd?.length === 0 ? {} : { cooldown_left: cooldownLeft(e, from) }) }))
      : null;
    const dmg = new Map(); const sources = new Map(); let firstHero = null; const enemyDamageSecs = []; const attackers = new Set(); let otherUnitDamage = false; let unknownDamageSource = false; let neutralOrCreepDamage = false; let ownSideCreepDamage = false;
    const myCreepSide = trace.heroes[h].team === 2 ? /goodguys/ : /badguys/;
    const buckets = new Map();
    for (const [sec, a, , infl, value] of incoming) {
      if (sec < Math.floor(from) || sec > t) continue;
      const key = `${a}|${infl}`;
      dmg.set(key, (dmg.get(key) ?? 0) + value);
      if (!buckets.has(key)) buckets.set(key, new Map());
      const bucket = buckets.get(key);
      bucket.set(sec, (bucket.get(sec) ?? 0) + value);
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
      lifeStart,
      lastDeadSec,
      lastPriorDeathT,
    } = deathControlSummary(trace, h, npc, d, myRawDeaths, enemyDamageSecs, window);
    const unitStatesRes = unitStatesInWindow(trace, h, from, t, windowSampled);
    const hasBackpackMap = Array.isArray(trace.backpack_items) && trace.backpack_items[h] != null && typeof trace.backpack_items[h] === 'object' && !Array.isArray(trace.backpack_items[h]);
    const backpackKeyItems = hasBackpackMap
      ? Object.entries(trace.backpack_items[h])
        .map(([k, spans]) => {
          const short = k.replace(/^item_/, '');
          if (!BACKPACK_KEY_ITEMS.has(short) || !Array.isArray(spans)) return null;
          const atStart = spans.some(([a, b]) => a <= from && from < b);
          const atEnd = spans.some(([a, b]) => a <= t && t < b);
          if (!atStart && !atEnd) return null;
          return { item: short, at_window_start: atStart, at_death: atEnd };
        })
        .filter(Boolean)
      : null;
    const verifiedVisibility = hasVerifiedEnemyVisibility(trace, h);
    let exposedToEnemy = null;
    if (verifiedVisibility) {
      const stH = trace.states?.[h];
      const crossesPrior = myRawDeaths.some((o) => o !== d && o[0] < t && (classifyDeath(trace, o).revived_at ?? o[0]) >= from);
      const fromIdx = Math.round(from) - trace.t0;
      const aliveAtStart = stH?.alive?.[fromIdx] === 1;
      const atStart = !crossesPrior && aliveAtStart ? exposedToEnemyAt(trace, h, from) : null;
      const scanStart = lastDeadSec != null ? Math.max(Math.ceil(from), lastDeadSec + 1) : Math.ceil(from);
      const endSec = Math.floor(t);
      let sampled = 0; let exposed = 0; let missing = 0;
      let preSampled = 0; let preExposed = 0; let preMissing = 0;
      const canCheckPre = firstHero != null && !respawnDamageAmbiguous && lifeStart != null;
      for (let sec = scanStart; sec <= endSec; sec += 1) {
        const k = sec - trace.t0;
        const al = stH?.alive?.[k];
        if (al === 0) continue;
        const vis = al === 1 ? exposedToEnemyAt(trace, h, sec) : null;
        if (vis == null) {
          missing += 1;
          if (canCheckPre && sec < firstHero) preMissing += 1;
        } else {
          sampled += 1;
          if (vis) exposed += 1;
          if (canCheckPre && sec < firstHero) {
            preSampled += 1;
            if (vis) preExposed += 1;
          }
        }
      }
      exposedToEnemy = {
        source: VERIFIED_VISIBILITY_SOURCE,
        at_window_start: atStart,
        seconds_exposed_in_window: missing === 0 && sampled > 0 ? exposed : null,
        seconds_exposed_before_first_damage: canCheckPre && preMissing === 0 && (preSampled > 0 || scanStart >= firstHero) ? preExposed : null,
        sampled_seconds: sampled,
      };
    }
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
    const breakOnMeRows = (trace.modifiers ?? []).filter((m) => m[1] === npc && m[4] === 1 && (m[6] === 'b' || BREAK_MODIFIER.has(trace.names?.[m[2]])) && inWindow(m[0]));
    const antiHealOnMeRows = (trace.modifiers ?? []).filter((m) => m[1] === npc && m[4] === 1 && (m[6] === 'h' || ANTI_HEAL_MODIFIER.has(trace.names?.[m[2]])) && inWindow(m[0]));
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
    const budget = crossesPriorDeath ? null : afterLastCast(trace, h, t, myCasts, abilities, triggeredNames);
    const timers = crossesPriorDeath ? null : chargeCooldowns(trace, h, t, chargeItemsAtDeath, myItemUsesList, d[3]);
    const movementContext = deathMovementContext(trace, h, from, t, window, involvedEnemies, hasDamageLog, controlChain.spell_blocked_intervals, controlChain.first_spell_block_dt, crossesPriorDeath);
    // Combat-log totals are per source and per whole second, potentially
    // including a clone with the same unit name. Never expose them as hits.
    const top = [...dmg].sort((a, b) => b[1] - a[1]).slice(0, 10);
    const damage = top.map(([key, value]) => {
      const [a, i] = key.split('|').map(Number);
      return { from: nameOf(trace, a), by: i >= 0 ? trace.names[i].replace(/^item_/, '') : 'attack', value };
    });
    return {
      // The window is part of what the record says (its damage, its snapshots): a non-default one is in the ref.
      ref: `death:${trace.heroes[h].key}:${n}${window === 12 ? '' : `:w${window}`}`, n, t, clock: clock(t), killer: nameOf(trace, d[2]), killer_kind: kKind, row: d[3],
      at: where(atPos),
      level: atPos?.level ?? null,
      snapshots,
      // Anchor a possible exit to the actual sampled second. The older
      // snapshots can use nearby samples. A prior life is not this decision.
      opening_sample: opening,
      ...(t >= 0 && t < 600 ? { last_creep_credit_in_window: creepCredit } : {}),
      ...(crossesPriorDeath ? { window_includes_prior_deaths: previous.map(o => clock(o[0])) } : {}),
      at_window_start: { abilities, items },
      enemy_context_at_window_start: enemyCtx,
      attackers_arrived_after_window_start: attackersArrived,
      enemy_active_buffs_in_window: enemyBuffs,
      most_mana_in_window: mana,
      ready_not_cast: abilities.filter((a) => a.cooldown_left === 0 && !castNames.has(a.ability) && !triggeredNames.has(a.ability) && !noMana(a)).map((a) => a.ability),
      ready_items_not_used: readyItemsNotUsed,
      off_cooldown_without_the_mana: abilities.filter((a) => a.cooldown_left === 0 && !castNames.has(a.ability) && !triggeredNames.has(a.ability) && noMana(a)).map((a) => a.ability),
      ...(autoTriggered.length ? { auto_triggered: autoTriggered } : {}),
      ...heading,
      movement_context: movementContext,
      // From the health itself, not the rounded share: 495 of 1000 is below half.
      below_half_health_at_window_start: belowHalf(snapshots[0]?.me),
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
      damage_taken: hasDamageLog ? damage : null,
      damage_by_second: hasDamageLog ? top.map(([key], j) => ({
        ...damage[j], buckets: [...buckets.get(key)].sort((a,b) => a[0]-b[0]).map(([sec, amount]) => ({ clock: clock(sec), amount })),
      })) : null,
      controls_on_me: controlsOnMeRows
        .map((m) => ({ dt: dt(m[0]), modifier: trace.names[m[2]], from: nameOf(trace, m[3]), kind: { t: 'stun', r: 'root', s: 'silence' }[m[6]], ...(m[5] ? { duration: m[5] } : {}) })),
      ...(defensiveOnMeRows.length ? { defensive_modifiers_in_window: defensiveOnMeRows.map((m) => ({ dt: dt(m[0]), modifier: trace.names[m[2]], from: nameOf(trace, m[3]) })) } : {}),
      ...(breakOnMeRows.length ? { break_modifiers_in_window: breakOnMeRows.map((m) => ({ dt: dt(m[0]), modifier: trace.names[m[2]], from: nameOf(trace, m[3]) })) } : {}),
      ...(antiHealOnMeRows.length ? { anti_heal_modifiers_in_window: antiHealOnMeRows.map((m) => ({ dt: dt(m[0]), modifier: trace.names[m[2]], from: nameOf(trace, m[3]) })) } : {}),
      ...(unitStatesRes.available ? { unit_states_in_window: unitStatesRes.value } : {}),
      ...(chargeItemsAtDeath?.length ? { charge_items_at_death: chargeItemsAtDeath } : {}),
      ...(timers ? { charge_item_cooldowns: timers } : {}),
      ...(budget ? { after_last_cast: budget } : {}),
      ...(backpackKeyItems?.length ? { backpack_key_items_at_death: backpackKeyItems } : {}),
      ...(verifiedVisibility ? { exposed_to_enemy: exposedToEnemy } : {}),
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
      _incomplete_unit_state_window: unitStatesRes.incomplete,
      _unobserved_unit_state_end: unitStatesRes.unobserved,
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
  const hasUnitStates = Array.isArray(trace.unit_states)
    && Boolean(trace.unit_states[h])
    && typeof trace.unit_states[h] === 'object'
    && !Array.isArray(trace.unit_states[h])
    && (!Array.isArray(trace.unit_states_unobserved) || Array.isArray(trace.unit_states_unobserved[h]));
  const hasBackpackItems = Array.isArray(trace.backpack_items) && Boolean(trace.backpack_items[h]) && typeof trace.backpack_items[h] === 'object' && !Array.isArray(trace.backpack_items[h]);
  const hasVerifiedVisibility = hasVerifiedEnemyVisibility(trace, h);
  const hasHeroItems = Array.isArray(trace.items) && trace.items[h] != null && typeof trace.items[h] === 'object' && !Array.isArray(trace.items[h]);
  const hasTraceItemUses = Array.isArray(trace.item_uses);
  const hasTraceSmokes = Array.isArray(trace.smokes);
  const shownDeaths = args.index == null ? out : [out[args.index - 1]];
  const incompleteControlWindow = hasControls && shownDeaths.some((x) => x._incomplete_control_window);
  const anyUnobservedControlEnd = hasControls && shownDeaths.some((x) => x._unobserved_control_end);
  const incompleteUnitStateWindow = hasUnitStates && shownDeaths.some((x) => x._incomplete_unit_state_window);
  const anyUnobservedUnitStateEnd = hasUnitStates && shownDeaths.some((x) => x._unobserved_unit_state_end);
  const anyUnverifiedDisplacementTarget = shownDeaths.some((x) => x._unverified_displacement_target);
  const anyRespawnDamageAmbiguous = shownDeaths.some((x) => x._respawn_damage_ambiguous);
  for (const x of out) {
    delete x._respawn_damage_ambiguous;
    delete x._incomplete_control_window;
    delete x._unobserved_control_end;
    delete x._incomplete_unit_state_window;
    delete x._unobserved_unit_state_end;
    delete x._unverified_displacement_target;
  }
  // The counts below are over this window: a non-default one is in the summary's ref, as in each death's.
  return {
    ref: `deaths:${heroKey}${window === 12 ? '' : `:w${window}`}`, ref_scope: 'summary', hero: heroKey, ...(view ? sideOf(view, trace, h) : { team: TEAM[trace.heroes[h].team] }), window, deaths_total: all.length, killed_by: killers,
    ...(myRes.length ? { resurrections_total: myRes.length, resurrections_at: myRes.map((r) => r.clock) } : {}),
    ...(hasVerifiedVisibility ? { visibility_source: VERIFIED_VISIBILITY_SOURCE } : {}),
    ...deathPatterns(trace, out, { allSources: args.all_damage_sources === true, includeLegacyHabitCounts, hasDamageLog, hasVerifiedVisibility }), ...leftUnused(out),
    deaths: shownDeaths,
    ...(myRes.length ? { resurrections: myRes } : {}),
    note: `4 Hz controls, 1 Hz pos/HP, 1 s floored damage. Post-contact cast time: \`unblocked_seconds_from_first_damage\` (NOT reaction time: \`seconds_before_first_disable\` starts at \`t - window\`) & \`lethal_drop\` (>=95% window peak HP, filters chip DoT). Spell-block excludes \`rooted\`/\`muted\`; item-block excludes \`silenced\`/\`rooted\`, includes \`muted\`. \`ready_items_not_used\` skips item mana cost; Blink marks \`damage_disabled_possible\`. \`initiation_gap_closers\` tracks mobility items, >=700 unit/s jumps & smokes; \`movement_context\` gives pre-contact closing & ally spacing. Wards are locations only, never vision.${hasVerifiedVisibility ? ' `exposed_to_enemy` (`source: replay_verified_visibility_flag`) records enemy visibility only, never which ward/hero saw you.' : ''}`,
    gaps: [
      ...gapsFor(trace, ['vision', 'creeps', 'unused_free_abilities']),
      ...(!hasDamageLog ? [{ topic: 'damage', reason: 'no_damage_rows_in_trace' }] : []),
      ...(!hasHeroItems ? [{ topic: 'items', reason: 'items_missing_in_trace' }] : []),
      ...(!hasBackpackItems ? [{ topic: 'backpack_items', reason: 'backpack_items_missing_in_trace' }] : []),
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
      ...(!hasUnitStates
        ? [{ topic: 'unit_states', reason: 'unit_states_missing_in_trace' }]
        : [
            ...(incompleteUnitStateWindow ? [{ topic: 'unit_states', reason: 'unit_state_samples_incomplete_in_death_window' }] : []),
            ...(anyUnobservedUnitStateEnd ? [{ topic: 'unit_states', reason: 'unobserved_unit_state_end_in_death_window' }] : []),
          ]),
      ...(anyRespawnDamageAmbiguous ? [{ topic: 'first_damage_after_revival', reason: 'revival_between_1hz_samples_makes_first_current_life_damage_bucket_ambiguous' }] : []),
      { topic: 'cast_opportunity', reason: 'controls_sampled_at_4hz_0.25s_damage_bucketed_to_1s_and_cast_point_channeling_target_range_not_checked' },
    ],
  };
}
