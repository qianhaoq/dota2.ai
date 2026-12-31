/**
 * fight_report and game_state: the state of the game around its fights, and at any second.
 *
 * Why: the other tools list what happened (deaths, casts, buildings). Whether
 * a fight could be won is decided before it starts — how many heroes each
 * side brought, what the others were doing, which ultimates and Black King
 * Bars were ready. Over 335 fights of 34 parsed games (data/calibration.v1.json), the side with more
 * heroes taking part lost fewer heroes in 74% of the fights where the counts
 * differed (137 of 184), more ultimates ready 59% (133 of 227; 75 vs 64 after a 2+ ult edge), the gold lead 66% (165 of 250) — and a
 * side behind in gold that brought more heroes still won 39 of 54 (72%)
 * (scripts/calibrate.mjs; docs/GAME_UNDERSTANDING.md).
 *
 * Told from one hero's side (the player): my_team / enemy. Facts only:
 * - a hero "took part" when they dealt or took damage from an enemy hero in
 *   the fight (or died in it); one who did neither was not in it — whether
 *   they should have been is the reader's judgment;
 * - what a hero not in it was doing is what the replay shows: dead (and for
 *   how long yet), in base, trading damage elsewhere, hitting a building, or
 *   only where they were (no creeps: never "farming");
 * - ready means learned/held, off cooldown and, for an ability, affordable.
 */
import { fightGold } from '../../packages/review-engine/src/trace/fightGold.js';
import { replayToolDescriptions } from './toolDescriptions.js';
import { decisionSample, positionsAt } from '../../packages/review-engine/src/trace/tools/decisionSample.js';
import { AUTO_TRIGGERED_ACTIVE_ABILITIES, DEATH_TRIGGERED_ABILITIES, ENGAGE_RADIUS, KEY_COMBAT_ITEMS, VERIFIED_VISIBILITY_SOURCE, WAVE_LOOKBACK_SEC, cooldownActivations, fightParticipation, goldLead, heroStateAt, matchFights, observedWaveFrontsAt, observersNear, refresherTimes, traceClock, traceHeroIndex, traceRegion, traceSeconds, waveFrontSourceOf } from '../../packages/review-engine/src/trace/index.js';
import { abilityLevel, cooldownLeft, dist, heldAt, heroOfName, nameId, ownerHeroOfName, stateAt } from '../../packages/review-engine/src/trace/query.js';
import { buildingTeam, combatantName, OBJECTIVE } from '../../packages/review-engine/src/trace/tools/shared.js';
import { decisionFrame } from './decisionFrame.js';
import { hasNoCooldown, ultimateOf, ultimatesOf } from './ultimates.js';

const fail = (error, extra = {}) => ({ error, ...extra });
/**
 * What this trace cannot show. A trace read with wards knows where they stood (not what each side saw); one read with
 * buybacks knows them. An older trace knows neither.
 */
export function gapsOf(trace) {
  return GAPS.flatMap((g) => {
    if (g.topic === 'buyback' && Array.isArray(trace?.buybacks)) return [];
    // Trace v5 carries live lane creep-wave fronts directly.
    if (g.topic === 'creeps' && waveFrontSourceOf(trace) === 'creep_waves') return [];
    // With creep kills in the trace, farming is shown (doing: farming); what is still not is where waves stood.
    if (g.topic === 'creeps' && Array.isArray(trace?.creep_kills)) return [{ topic: 'creeps', reason: CREEPS_WITH_KILLS }];
    if (g.topic === 'vision' && trace?.source?.visibility_verified === true) return [{ topic: 'vision', reason: 'verified_enemy_visibility_sampled_not_full_fog_map: exposed_to_enemy records whether the hero was visible to the enemy team at that 1 Hz sample (source: replay_verified_visibility_flag), not which ward/hero saw them or what the player could see' }];
    if (g.topic === 'vision' && Array.isArray(trace?.wards)) return [{ topic: 'vision', reason: 'ward placements are in the trace, not what each side saw: an observer near a spot is near it, it is not proof the spot was seen' }];
    return [g];
  });
}
/** The creeps gap when the trace keeps creep kills. */
export const CREEPS_WITH_KILLS = 'creep kills are in the trace: doing "farming" means the hero killed a lane creep or a neutral within 10 s. Where the waves stood, and a wave pushed by creeps alone, are not shown';
export const GAPS = [
  { topic: 'vision', reason: 'no fog of war in the replay trace: who could see whom is unknown' },
  { topic: 'creeps', reason: 'no creeps in the replay trace: a hero not in a fight may have been farming, pushing or defending a wave — not shown' },
  { topic: 'buyback', reason: 'buyback is not in the trace: a dead hero\'s respawn_in is the respawn, not whether they could buy back' },
];

function sideOf(trace, heroArg) {
  const h = traceHeroIndex(trace, heroArg);
  if (h < 0) return { err: fail('unknown_hero', { heroes: trace.heroes.map((x) => x.key) }) };
  return { h, team: trace.heroes[h].team };
}

/** Hero i at second t as the reports show it, with their ultimate (Valve's data) and the distance to `from`. */
export const stateOf = (trace, i, t, from) => heroStateAt(trace, i, t, { ultimate: ultimateOf(trace.heroes[i].key), passiveUltimate: hasNoCooldown(trace.heroes[i].key), from });

// Only the named second supports a labelled distance. Other state queries
// may intentionally search for a nearby sample when one is missing.
export function locatedState(trace, i, t, from) {
  const s = trace.states?.[i], k = Math.floor(t) - trace.t0;
  if (![0,1].includes(s?.alive?.[k]) || !Number.isFinite(s?.x?.[k]) || !Number.isFinite(s?.y?.[k])) {
    return { hero:trace.heroes[i].key, known:false };
  }
  return stateOf(trace, i, Math.floor(t), from);
}

/** Seconds after an ultimate edge within which a fight counts as following it. */
export const EDGE_FOLLOW_SECONDS = 90;
/**
 * Every 5 s from 10:00, the moments a side came to have two or more ultimates ready than the other (living heroes,
 * four or more of its own alive), at most once a minute; with the first fight that began within 90 s after — begun at
 * its first damage exchange (engaged_at), not its first death, so an edge made by the other side spending ultimates
 * in the opening exchange is not one that came before it (review of #310) — and how it went for that side:
 * [{ t, team, fight: n|null, engaged_at|null, result: 'fewer'|'more'|'even'|null }]. For the calibration.
 */
export function ultimateEdges(trace) {
  const fights = matchFights(trace).map((f, fi) => ({ f, fi, engaged: fightParticipation(trace, f).engaged_at }));
  const readyOf = (sec, team) => { let r = 0; let alive = 0; trace.heroes.forEach((h, i) => { if (h.team !== team) return; const st = stateOf(trace, i, sec); if (st?.alive === false) return; alive += 1; if (st?.ultimate?.ready === true) r += 1; }); return { r, alive }; };
  const prev = { 2: false, 3: false }; const last = { 2: -Infinity, 3: -Infinity };
  const out = [];
  for (let sec = 600; sec < trace.t0 + trace.n - EDGE_FOLLOW_SECONDS; sec += 5) {
    const by = { 2: readyOf(sec, 2), 3: readyOf(sec, 3) };
    for (const team of [2, 3]) {
      const o = team === 2 ? 3 : 2; const on = by[team].r - by[o].r >= 2 && by[team].alive >= 4;
      if (on && !prev[team] && sec - last[team] > 60) {
        const fg = fights.find((x) => x.engaged > sec && x.engaged <= sec + EDGE_FOLLOW_SECONDS);
        let result = null;
        if (fg) { const lost = { 2: 0, 3: 0 }; for (const v of fightParticipation(trace, fg.f).victims) lost[trace.heroes[v].team] += 1; result = lost[team] < lost[o] ? 'fewer' : lost[team] > lost[o] ? 'more' : 'even'; }
        out.push({ t: sec, team, fight: fg ? fg.fi + 1 : null, engaged_at: fg ? fg.engaged : null, result });
      }
      if (on) last[team] = sec;
      prev[team] = on;
    }
  }
  return out;
}

function readiness(states) {
  const ready = []; const notReady = [];
  for (const s of states) {
    if (!s.ultimate) continue;
    const u = s.ultimate;
    if (u.ready === true) ready.push({ hero: s.hero, ability: u.ability });
    else if (u.ready === false) notReady.push({ hero: s.hero, ability: u.ability, why: u.why, ...(u.seconds_left != null ? { seconds_left: u.seconds_left } : {}) });
  }
  return { ready, notReady };
}

/**
 * Passive retaliation / reflected damage / passive proximity aura sources that trigger automatically
 * without an active initiation cast, and therefore must not nominate a hero as a team's fight opener
 * or initiator (e.g. Chipped Vest neutral retaliation, Necrophos Heartstopper Aura, Radiance burn).
 */
const PASSIVE_OR_REFLECT_DAMAGE_SOURCES = new Set([
  'razor_storm_surge',
  'item_blade_mail',
  'blade_mail',
  'item_chipped_vest',
  'chipped_vest',
  'item_cloak_of_flames',
  'cloak_of_flames',
  'item_radiance',
  'radiance',
  'necrolyte_heartstopper_aura',
  'centaur_return',
  'spectre_dispersion',
  'axe_counter_helix',
  'nyx_assassin_spiked_carapace',
  'abaddon_aphotic_shield',
  'bristleback_bristleback',
  'tiny_craggy_exterior',
  'tidehunter_kraken_shell',
]);
const isPassiveOrReflectSource = (rawSrc) => Boolean(
  rawSrc && (PASSIVE_OR_REFLECT_DAMAGE_SOURCES.has(rawSrc) || PASSIVE_OR_REFLECT_DAMAGE_SOURCES.has(rawSrc.replace(/^item_/, ''))),
);
// Spiked Carapace negates and reflects incoming damage while above ground (so the triggering enemy hit may
// leave no positive damage row) and actively stuns nearby enemies while burrowed — keep opener/initiation
// ambiguous whenever it is among the earliest events and cannot be distinguished from an active burrowed cast.
const RETALIATORY_CONTROL_MODIFIERS = new Set([
  'modifier_nyx_assassin_spiked_carapace_stun',
  'modifier_nyx_assassin_spiked_carapace',
]);
const DAMAGE_NEGATING_RETALIATION_SOURCES = new Set([
  'nyx_assassin_spiked_carapace',
]);
const CONTROL_BEFORE_KINDS = ['stunned', 'hexed', 'silenced', 'taunted', 'feared', 'slept', 'nightmared', 'command_restricted', 'rooted'];

/**
 * Whether a `trace.controls[heroIdx]` interval `[a, b, tag?]` has an observed `false` end rather than
 * being auto-closed at trace end or after missing samples (`'unobserved_end'`, legacy 2-tuple reaching
 * `traceEnd`/`heroEnd`, or missing `alive` state samples across `[a, b]`).
 */
function hasObservedSpanEnd(trace, heroIdx, a, b, tag) {
  if (tag === 'unobserved_end') return false;
  const alive = trace.states?.[heroIdx]?.alive;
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
 * Classify whether a basic attack (`infl < 0`) in floored 1 s damage bucket `[sec, min(sec + 1, winTo))`
 * was forced by a taunt (`'forced'`), could not be distinguished from a forced attack (`'ambiguous'`),
 * or was clear of any taunt (`'none'`).
 * Missing `trace.controls` (or hero control record / state sample) and spans without an observed end
 * (`'unobserved_end'` or legacy auto-closed/gapped spans) stay `'ambiguous'` rather than assuming the
 * attack was voluntary or definitely forced ("Unknown is not false").
 */
function tauntedAttackState(trace, heroIdx, sec, winTo) {
  const ctrl = Array.isArray(trace.controls) ? trace.controls[heroIdx] : null;
  if (!ctrl || typeof ctrl !== 'object' || Array.isArray(ctrl)) return 'ambiguous';
  const stH = Array.isArray(trace.states) ? trace.states[heroIdx] : null;
  const k = sec - trace.t0;
  if (!stH?.alive || k < 0 || k >= trace.n || stH.alive[k] == null) return 'ambiguous';
  const spans = ctrl.taunted;
  if (!Array.isArray(spans) || !spans.length) return 'none';
  const bucketEnd = Math.min(sec + 1, winTo);
  if (!(bucketEnd > sec)) return 'none';
  const confirmed = [];
  let sawAmbiguous = false;
  for (const span of spans) {
    const a = span?.[0];
    const b = span?.[1];
    if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) continue;
    if (a < bucketEnd && b > sec) {
      if (!hasObservedSpanEnd(trace, heroIdx, a, b, span?.[2])) {
        sawAmbiguous = true;
      } else {
        confirmed.push([Math.max(a, sec), Math.min(b, bucketEnd)]);
      }
    }
  }
  if (!confirmed.length) return sawAmbiguous ? 'ambiguous' : 'none';
  confirmed.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  let covered = 0;
  let curA = confirmed[0][0];
  let curB = confirmed[0][1];
  for (let i = 1; i < confirmed.length; i += 1) {
    if (confirmed[i][0] <= curB) {
      if (confirmed[i][1] > curB) curB = confirmed[i][1];
    } else {
      covered += curB - curA;
      curA = confirmed[i][0];
      curB = confirmed[i][1];
    }
  }
  covered += curB - curA;
  return covered >= (bucketEnd - sec) - 1e-6 ? 'forced' : 'ambiguous';
}

const isUncertainEvent = (e, group) => Boolean(
  e.retaliatory
  || e.unresolvedUnit
  || (e.ambiguousTaunt && !group.some((c) => !c.ambiguousTaunt && !c.retaliatory && !c.unresolvedUnit && c.hero === e.hero && c.team === e.team)),
);

// Event `a` is guaranteed strictly earlier than `b` iff `a`'s upper bound precedes `b`'s lower bound
// (strictly `<` for exact modifier timestamps, `<=` for open-ended 1 s damage buckets `[sec, sec + 1)`).
const strictlyBefore = (a, b) => (a.exact ? a.hi < b.lo : a.hi <= b.lo);
const earliestEvents = (events) => events.filter((e) => !events.some((o) => strictlyBefore(o, e)));

const PRE_CONTACT_LOOKBACK = 10;

/**
 * Collect active cross-team offensive events (control modifiers and non-passive, non-taunted-attack
 * hero damage) by `team` onto opposing participants over `[from, fight.to]`.
 * - Spacing (`initiation_gap`) calls with `from = engaged_at - 3, participantsOnly = true, includeSummons = false`.
 * - Opener / `opened_fight` calls with `from = max(prevFightTo, engaged_at - 10), participantsOnly = false, includeSummons = true`
 *   so non-damaging opening disables (e.g. Nightmare >3 s before first damage) and deterministic owned summons
 *   (e.g. Lone Druid Spirit Bear) are captured; summon events check target proximity only and never consult owner hero controls.
 * Returns `null` when required trace arrays or any involved hero's position sample are missing.
 */
function teamOffensiveEvents(trace, team, inIt, exchange, part, { from = part.engaged_at - 3, participantsOnly = true, includeSummons = false } = {}) {
  const spots = Array.isArray(part.spots) ? part.spots : [];
  if (!spots.length || !Array.isArray(trace.states) || !Array.isArray(trace.damage) || !Array.isArray(trace.modifiers)) return null;
  const inItSet = new Set(inIt);
  const nearFight = (hi, sec) => {
    const st = stateAt(trace, hi, sec);
    return st && st.x != null && st.y != null ? spots.some((p) => dist(st, p) <= ENGAGE_RADIUS) : null;
  };
  const attackerOf = (att) => {
    if (includeSummons) return ownerHeroOfName(trace, att);
    const hi = heroOfName(trace, att);
    return hi >= 0 ? { hero: hi, kind: 'hero' } : null;
  };
  const inScope = (ah, th) => (participantsOnly
    ? (inItSet.has(ah) && part.took_part.has(th))
    : (part.took_part.has(ah) || part.took_part.has(th)));
  const winTo = exchange.to;
  /** @type {{ team: number, hero: number, target: number, lo: number, hi: number, exact: boolean, kind: 'control' | 'damage', by: string | null, retaliatory?: boolean, ambiguousTaunt?: boolean }[]} */
  const events = [];

  for (const m of trace.modifiers) {
    const [mt, tgt, mod, att, add, stun, kind] = m;
    if (add !== 1 || mt < from || mt > winTo) continue;
    if (!(kind === 't' || kind === 'r' || kind === 's' || stun > 0)) continue;
    const aOwn = attackerOf(att);
    const ah = aOwn ? aOwn.hero : -1;
    const isSummon = aOwn?.kind === 'summon';
    const th = heroOfName(trace, tgt);
    if (ah < 0 || th < 0 || trace.heroes[ah].team !== team || trace.heroes[th].team === team || !inScope(ah, th)) continue;
    const ahNear = isSummon ? true : nearFight(ah, mt);
    const thNear = nearFight(th, mt);
    if (ahNear === false || thNear === false) continue;
    if (ahNear === null || thNear === null) return null;
    const modName = trace.names?.[mod] ?? null;
    const retaliatory = Boolean(modName && RETALIATORY_CONTROL_MODIFIERS.has(modName));
    events.push({ team, hero: ah, target: th, lo: mt, hi: mt, exact: true, kind: 'control', by: modName, ...(retaliatory ? { retaliatory: true } : {}) });
  }
  for (const [sec, att, tgt, infl, val] of exchange.damage) {
    if (sec < Math.floor(from) || sec > winTo || !(val > 0)) continue;
    const aOwn = attackerOf(att);
    const ah = aOwn ? aOwn.hero : -1;
    const isSummon = aOwn?.kind === 'summon';
    const th = heroOfName(trace, tgt);
    if (ah < 0 || th < 0 || trace.heroes[ah].team !== team || trace.heroes[th].team === team || !inScope(ah, th)) continue;
    const rawSrc = infl >= 0 ? trace.names?.[infl] : null;
    if (isPassiveOrReflectSource(rawSrc)) {
      if (DAMAGE_NEGATING_RETALIATION_SOURCES.has(rawSrc)) {
        const ahNear = isSummon ? true : nearFight(ah, sec);
        const thNear = nearFight(th, sec);
        if (ahNear === false || thNear === false) continue;
        if (ahNear === null || thNear === null) return null;
        events.push({ team, hero: ah, target: th, lo: sec, hi: sec + 1, exact: false, kind: 'damage', by: rawSrc, retaliatory: true });
      }
      continue;
    }
    // trace.controls tracks hero states only, never summon unit states; never consult owner hero controls for a summon attack.
    const tauntState = !isSummon && infl < 0 ? tauntedAttackState(trace, ah, sec, winTo) : 'none';
    if (tauntState === 'forced') continue;
    const ahNear = isSummon ? true : nearFight(ah, sec);
    const thNear = nearFight(th, sec);
    if (ahNear === false || thNear === false) continue;
    if (ahNear === null || thNear === null) return null;
    const by = infl < 0 ? 'attack' : (rawSrc ? rawSrc.replace(/^item_/, '') : null);
    // trace.damage timestamps are floored to whole seconds ([sec, sec + 1)).
    events.push({ team, hero: ah, target: th, lo: sec, hi: sec + 1, exact: false, kind: 'damage', by, ...(tauntState === 'ambiguous' ? { ambiguousTaunt: true } : {}) });
  }
  return events;
}

const DIRECT_CREEP_CONTROL_HEROES = new Set(['chen', 'enchantress', 'life_stealer']);
const CREEP_CONTROL_ITEMS = new Set(['item_helm_of_the_dominator', 'item_helm_of_the_overlord']);
const STRUCTURE_OR_MAP_ENV = /_(?:tower\d|fort|melee_rax|range_rax)(?:_(?:top|mid|bot))?$|^npc_dota_(?:goodguys|badguys)_fillers/;
const LANE_CREEP_ENV = /^npc_dota_(?:creep_(?:goodguys|badguys)_|(?:goodguys|badguys)_siege)/;
const NEUTRAL_CREEP_ENV = /^npc_dota_neutral_|^npc_dota_dark_troll_warlord_skeleton_warrior$/;

/**
 * Whether an opposing hero relative to `targetTeam` could control a neutral creep by time `t`
 * (aligned with `death_context`'s `enemyCouldControlCreep`). Missing `trace.items` stays uncertain (`true`).
 */
function enemyCouldControlCreep(trace, targetTeam, t) {
  if (!Array.isArray(trace.items)) return true;
  const hasDirectCreepHero = trace.heroes.some((h) => DIRECT_CREEP_CONTROL_HEROES.has(h.key));
  for (let eh = 0; eh < trace.heroes.length; eh += 1) {
    if (trace.heroes[eh].team === targetTeam) continue;
    const key = trace.heroes[eh].key;
    if (DIRECT_CREEP_CONTROL_HEROES.has(key)) return true;
    if ((key === 'rubick' || key === 'morphling') && hasDirectCreepHero) return true;
    const inv = trace.items[eh];
    if (!inv || typeof inv !== 'object' || Array.isArray(inv)) return true;
    // Lone Druid's Spirit Bear can carry Dominator; require purchases array to rule it out.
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
    if (enpc >= 0 && Array.isArray(trace.item_uses)) {
      for (const u of trace.item_uses) {
        if (u[0] <= t && u[1] === enpc && CREEP_CONTROL_ITEMS.has(trace.names?.[u[2]])) return true;
      }
    }
  }
  return false;
}

/**
 * Positive exclusion for attackers where `ownerHeroOfName()` returned `null`: returns `true` ONLY when
 * the unit is positively identified as non-player-controlled environmental damage (Roshan, Tormentor,
 * buildings/fountain, proven-wild neutral creeps, or opposing lane creeps without enemy Lifestealer).
 * Missing attackers (`-1` / `dota_unknown`), illusions, ambiguous summons, own-side lane creeps, and
 * potentially dominated creeps return `false` so opener & hit-before scans preserve uncertainty (`null`).
 */
function isDefinitelyEnvironmentalAttacker(trace, att, targetTeam, t) {
  if (att == null || att < 0) return false;
  const name = trace.names?.[att];
  if (typeof name !== 'string' || !name) return false;
  if (name === 'npc_dota_roshan' || name === 'npc_dota_miniboss' || name === 'dota_fountain' || name === 'npc_dota_courier') return true;
  if (STRUCTURE_OR_MAP_ENV.test(name)) return true;
  if (NEUTRAL_CREEP_ENV.test(name)) return !enemyCouldControlCreep(trace, targetTeam, t);
  if (LANE_CREEP_ENV.test(name)) {
    const isGood = /goodguys/.test(name);
    // Own-side lane creep damaging a hero implies enemy domination or deny (player-controlled).
    if ((targetTeam === 2 && isGood) || (targetTeam === 3 && !isGood)) return false;
    // Opposing-side lane creeps can only be controlled by an opposing Lifestealer (Infest) or Rubick stealing Infest.
    const hasLifestealer = trace.heroes.some((h) => h.key === 'life_stealer');
    if (hasLifestealer && trace.heroes.some((h) => h.team !== targetTeam && (h.key === 'life_stealer' || h.key === 'rubick'))) return false;
    return true;
  }
  return false;
}

/**
 * Collect opener-window contacts whose team ownership cannot be resolved (`ownerHeroOfName` returns
 * `null` and `isDefinitelyEnvironmentalAttacker` is `false` — e.g. missing attacker `-1`, illusions,
 * Rubick/Morphling/dominated summons, or potentially player-controlled creeps) onto fight participants
 * within `ENGAGE_RADIUS`, preserving uncertainty in `opener` and `opened_fight`.
 */
function unresolvedOpenerEvents(trace, exchange, part, from) {
  const spots = Array.isArray(part.spots) ? part.spots : [];
  if (!spots.length || !Array.isArray(trace.states) || !Array.isArray(trace.damage) || !Array.isArray(trace.modifiers)) return null;
  const nearFight = (hi, sec) => {
    const st = stateAt(trace, hi, sec);
    return st && st.x != null && st.y != null ? spots.some((p) => dist(st, p) <= ENGAGE_RADIUS) : null;
  };
  const winTo = exchange.to;
  const events = [];
  for (const m of trace.modifiers) {
    const [mt, tgt, mod, att, add, stun, kind] = m;
    if (add !== 1 || mt < from || mt > winTo) continue;
    if (!(kind === 't' || kind === 'r' || kind === 's' || stun > 0)) continue;
    if (ownerHeroOfName(trace, att)) continue;
    const th = heroOfName(trace, tgt);
    if (th < 0 || !part.took_part.has(th)) continue;
    if (isDefinitelyEnvironmentalAttacker(trace, att, trace.heroes[th].team, mt)) continue;
    const thNear = nearFight(th, mt);
    if (thNear === false) continue;
    if (thNear === null) return null;
    const modName = trace.names?.[mod] ?? null;
    events.push({ team: null, hero: null, target: th, lo: mt, hi: mt, exact: true, kind: 'control', by: modName, unresolvedUnit: true });
  }
  for (const [sec, att, tgt, infl, val] of exchange.damage) {
    if (sec < Math.floor(from) || sec > winTo || !(val > 0)) continue;
    if (ownerHeroOfName(trace, att)) continue;
    const th = heroOfName(trace, tgt);
    if (th < 0 || !part.took_part.has(th)) continue;
    if (isDefinitelyEnvironmentalAttacker(trace, att, trace.heroes[th].team, sec)) continue;
    const rawSrc = infl >= 0 ? trace.names?.[infl] : null;
    if (rawSrc && PASSIVE_OR_REFLECT_DAMAGE_SOURCES.has(rawSrc) && !DAMAGE_NEGATING_RETALIATION_SOURCES.has(rawSrc)) continue;
    const thNear = nearFight(th, sec);
    if (thNear === false) continue;
    if (thNear === null) return null;
    const by = infl < 0 ? 'attack' : (rawSrc ? rawSrc.replace(/^item_/, '') : null);
    events.push({ team: null, hero: null, target: th, lo: sec, hi: sec + 1, exact: false, kind: 'damage', by, unresolvedUnit: true });
  }
  return events;
}

/**
 * Fight-level cross-team opener: earliest active cross-team control/damage event across both sides.
 * Stays `null` when either side's event scan had missing position samples or no active event occurred;
 * individual fields (`side`, `hero`, `target`, `by`) stay `null` when tied/ambiguous within a 1 s bucket,
 * when a damage-negating retaliatory ability (e.g. Spiked Carapace) is among the earliest events, when
 * an earliest basic-attack bucket partially overlaps a taunt interval, or when an unresolved illusion /
 * ambiguous-owner summon contacted a participant at or before the earliest confirmed hero event.
 */
function fightOpenerOf(trace, myTeam, myEvents, enemyEvents, unresolvedEvents = []) {
  if (myEvents === null || enemyEvents === null || unresolvedEvents === null) return null;
  const all = [...myEvents, ...enemyEvents, ...unresolvedEvents];
  if (!all.length) return null;
  const first = earliestEvents(all);
  if (!first.length) return null;
  const hasUncertain = first.some((e) => isUncertainEvent(e, first));
  const sides = hasUncertain ? null : new Set(first.map((e) => e.team));
  const heroes = hasUncertain ? null : new Set(first.map((e) => e.hero));
  const targets = hasUncertain ? null : new Set(first.map((e) => e.target));
  const bys = hasUncertain ? null : new Set(first.map((e) => e.by).filter(Boolean));
  const bestT = Math.min(...first.map((e) => e.lo));
  return {
    side: sides && sides.size === 1 ? ([...sides][0] === myTeam ? 'my_team' : 'enemy') : null,
    hero: heroes && heroes.size === 1 ? trace.heroes[[...heroes][0]].key : null,
    target: targets && targets.size === 1 ? trace.heroes[[...targets][0]].key : null,
    at: traceClock(bestT),
    kind: first.some((e) => e.kind === 'control') ? 'control' : 'damage',
    by: bys && bys.size === 1 ? [...bys][0] : null,
  };
}

// Same contact filter and uncertainty rules as the player's row, applied
// separately to each hero. A summon can connect before its owner is there.
// Roster order deliberately conveys no sub-second order between heroes.
function heroContacts(trace, team, ours, theirs) {
  if (!ours || !theirs) return null;
  const contacts = trace.heroes.flatMap((hero, i) => {
    const side = hero.team === team ? ours : theirs;
    const row = fightOpenerOf(trace, team, side.filter(e => e.hero === i), []);
    return row?.hero && row.hero === hero.key ? [row] : [];
  });
  return contacts.length ? contacts : null;
}

/** Whether an enemy hero (or deterministic enemy-owned summon) hit or applied control onto `heroIdx` before `firstEvents` within `[max(prevFightTo, engaged_at - 10), bestHi]`. */
function hitByEnemyBefore(trace, team, heroIdx, firstEvents, part, prevFightTo = null) {
  if (!Array.isArray(trace.damage) || !Array.isArray(trace.modifiers)) return null;
  const lookFrom = prevFightTo != null ? Math.max(prevFightTo, part.engaged_at - PRE_CONTACT_LOOKBACK) : part.engaged_at - PRE_CONTACT_LOOKBACK;
  const maxHi = Math.max(...firstEvents.map((e) => e.hi));
  const enemyHits = [];
  for (const m of trace.modifiers) {
    const [mt, tgt, mod, att, add, stun, kind] = m;
    if (add !== 1 || mt < lookFrom || mt > maxHi) continue;
    if (!(kind === 't' || kind === 'r' || kind === 's' || stun > 0)) continue;
    const th = heroOfName(trace, tgt);
    if (th !== heroIdx) continue;
    const aOwn = ownerHeroOfName(trace, att);
    if (aOwn) {
      if (trace.heroes[aOwn.hero].team === team) continue;
      const modName = trace.names?.[mod] ?? null;
      const retaliatory = Boolean(modName && RETALIATORY_CONTROL_MODIFIERS.has(modName));
      enemyHits.push({ lo: mt, hi: mt, exact: true, ...(retaliatory ? { retaliatory: true } : {}) });
    } else if (!isDefinitelyEnvironmentalAttacker(trace, att, team, mt)) {
      enemyHits.push({ lo: mt, hi: mt, exact: true, unresolvedUnit: true });
    }
  }
  for (const [sec, att, tgt, infl, val] of trace.damage) {
    if (sec < Math.floor(lookFrom) || sec > Math.ceil(maxHi) || !(val > 0)) continue;
    const th = heroOfName(trace, tgt);
    if (th !== heroIdx) continue;
    const rawSrc = infl >= 0 ? trace.names?.[infl] : null;
    if (rawSrc && PASSIVE_OR_REFLECT_DAMAGE_SOURCES.has(rawSrc)) continue;
    const aOwn = ownerHeroOfName(trace, att);
    if (aOwn) {
      if (trace.heroes[aOwn.hero].team === team) continue;
      enemyHits.push({ lo: sec, hi: sec + 1, exact: false });
    } else if (!isDefinitelyEnvironmentalAttacker(trace, att, team, sec)) {
      enemyHits.push({ lo: sec, hi: sec + 1, exact: false, unresolvedUnit: true });
    }
  }
  let sawAmbiguous = false;
  for (const eh of enemyHits) {
    if (eh.retaliatory || eh.unresolvedUnit) {
      if (!firstEvents.every((fe) => strictlyBefore(fe, eh))) sawAmbiguous = true;
      continue;
    }
    if (firstEvents.every((fe) => strictlyBefore(eh, fe))) return true;
    if (!firstEvents.every((fe) => strictlyBefore(fe, eh))) sawAmbiguous = true;
  }
  return sawAmbiguous ? null : false;
}

/** Whether `heroIdx` was under a spell-blocking or root control at or within 3 s before `firstEvents`. */
function controlledBefore(trace, heroIdx, firstEvents) {
  const ctrl = Array.isArray(trace.controls) ? trace.controls[heroIdx] : null;
  const stH = Array.isArray(trace.states) ? trace.states[heroIdx] : null;
  if (!ctrl || typeof ctrl !== 'object' || Array.isArray(ctrl) || !stH?.alive) return null;
  const minLo = Math.min(...firstEvents.map((e) => e.lo));
  const maxHi = Math.max(...firstEvents.map((e) => e.hi));
  const fromSec = Math.floor(minLo - 3);
  const toSec = Math.floor(maxHi > minLo ? Math.max(minLo, maxHi - 1e-6) : minLo);
  for (let sec = fromSec; sec <= toSec; sec += 1) {
    const k = sec - trace.t0;
    if (k < 0 || k >= trace.n || stH.alive[k] == null || (stH.alive[k] === 1 && (stH.x?.[k] == null || stH.y?.[k] == null || stH.hp?.[k] == null))) {
      return null;
    }
  }
  let sawAmbiguous = false;
  for (const kind of CONTROL_BEFORE_KINDS) {
    const spans = ctrl[kind];
    if (!Array.isArray(spans)) continue;
    for (const span of spans) {
      const a = span?.[0];
      const b = span?.[1];
      if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) continue;
      if (!hasObservedSpanEnd(trace, heroIdx, a, b, span?.[2])) {
        if (a >= minLo - 3 && a <= minLo) return true;
        if (b > minLo - 3 && a < maxHi) sawAmbiguous = true;
      } else {
        if (b > minLo - 3 && a <= minLo) return true;
        if (a > minLo && a < maxHi) sawAmbiguous = true;
      }
    }
  }
  return sawAmbiguous ? null : false;
}

/**
 * Whether `myOpenerEvents` strictly opened the fight ahead of `oppOpenerEvents` over the shared
 * pre-contact opener window (`true` / `false`), or `null` when either scan is missing, empty on both
 * sides, tied within a 1 s bucket, or obscured by uncertain (`ambiguousTaunt` / `retaliatory` /
 * `unresolvedUnit`) events.
 */
function sideOpenedFight(myOpenerEvents, oppOpenerEvents, unresolvedEvents = []) {
  if (!Array.isArray(myOpenerEvents) || !Array.isArray(oppOpenerEvents) || !Array.isArray(unresolvedEvents)) return null;
  const oppOrUnknown = unresolvedEvents.length ? [...oppOpenerEvents, ...unresolvedEvents] : oppOpenerEvents;
  const myOrUnknown = unresolvedEvents.length ? [...myOpenerEvents, ...unresolvedEvents] : myOpenerEvents;
  if (myOpenerEvents.some((m) => !m.retaliatory && !m.ambiguousTaunt && oppOrUnknown.every((o) => strictlyBefore(m, o)))) return true;
  if (oppOpenerEvents.some((o) => !o.retaliatory && !o.ambiguousTaunt && myOrUnknown.every((m) => strictlyBefore(o, m)))) return false;
  return null;
}

/**
 * Distance between a team's first active engaging hero (earliest control modifier or non-passive,
 * non-taunted-attack damage onto an enemy participant in `[engaged_at - 3, fight.to]`) and the team's
 * other living participants at that second, together with objective disambiguation against the opposing
 * side (`opened_fight` derived symmetrically from both sides' pre-contact opener scans,
 * `initiator_hit_by_enemy_before`, `initiator_controlled_before`, `first_action_by`).
 * Returns null when <2 allies participated, no ally action was observed, any living participant's
 * position sample is missing (never drops an unsampled ally), or a damage-negating retaliatory event
 * (e.g. Spiked Carapace) makes the team's true first active initiator ambiguous.
 */
function initiationGapOf(trace, team, inIt, f, part, events, myOpenerEvents, oppEvents, unresolvedEvents = [], prevFightTo = null) {
  if (inIt.length < 2 || !Array.isArray(events) || !events.length) return null;
  const firstEvents = earliestEvents(events);
  // If the team's earliest event is uncertain (a damage-negating retaliation like Spiked Carapace, or a basic
  // attack bucket that partially overlaps a taunt without a confirmed voluntary action by that hero) — or an
  // enemy's damage-negating retaliation occurred at or before our earliest logged event — stay unknown (null).
  if (firstEvents.some((e) => isUncertainEvent(e, firstEvents))) return null;
  if (Array.isArray(oppEvents) && oppEvents.some((o) => o.retaliatory && !firstEvents.every((fe) => strictlyBefore(fe, o)))) return null;
  const firstHeroes = new Set(firstEvents.map((e) => e.hero));
  // When two different allies could have acted first (same modifier timestamp or overlapping 1 s damage bucket),
  // stay unknown (null) rather than guessing which hero initiated.
  if (firstHeroes.size !== 1) return null;

  const initIdx = [...firstHeroes][0];
  const bestT = Math.min(...firstEvents.map((e) => e.lo));
  const initSec = Math.round(bestT);
  const initState = stateAt(trace, initIdx, initSec);
  if (!initState?.alive) return null;

  const initHpPct = Number.isFinite(initState.hp) && Number.isFinite(initState.max_hp) && initState.max_hp > 0
    ? Math.round((initState.hp / initState.max_hp) * 100)
    : null;

  const alliesAtInit = [];
  for (const ally of inIt) {
    if (ally === initIdx) continue;
    const st = stateAt(trace, ally, initSec);
    if (!st) return null; // Missing position sample for another participating ally -> stay unknown (null).
    if (!st.alive) continue;
    const d = dist(initState, st);
    const full = stateOf(trace, ally, initSec);
    const hpPct = Number.isFinite(st.hp) && Number.isFinite(st.max_hp) && st.max_hp > 0
      ? Math.round((st.hp / st.max_hp) * 100)
      : null;
    alliesAtInit.push({
      hero: trace.heroes[ally].key,
      dist: d,
      hp_pct: hpPct,
      ult_ready: full?.ultimate?.ready ?? null,
    });
  }
  if (!alliesAtInit.length) return null;
  alliesAtInit.sort((a, b) => a.dist - b.dist || a.hero.localeCompare(b.hero));
  const dists = alliesAtInit.map((a) => a.dist);

  const openedFight = sideOpenedFight(myOpenerEvents, oppEvents, unresolvedEvents);
  const hitBefore = hitByEnemyBefore(trace, team, initIdx, firstEvents, part, prevFightTo);
  const ctrlBefore = controlledBefore(trace, initIdx, firstEvents);
  const contactRole = openedFight === true && hitBefore === false && ctrlBefore === false
    ? 'side_opened'
    : (openedFight === false || hitBefore === true || ctrlBefore === true)
      ? 'caught_or_countered'
      : 'ambiguous';
  const bys = new Set(firstEvents.map((e) => e.by).filter(Boolean));
  return {
    initiator: trace.heroes[initIdx].key,
    at: traceClock(bestT),
    opened_fight: openedFight,
    contact_role: contactRole,
    initiator_hit_by_enemy_before: hitBefore,
    initiator_controlled_before: ctrlBefore,
    first_action_by: bys.size === 1 ? [...bys][0] : null,
    initiator_hp_pct: initHpPct,
    nearest_ally_dist: Math.min(...dists),
    furthest_ally_dist: Math.max(...dists),
    allies_within_1200: dists.filter((d) => d <= 1200).length,
    other_allies_in_fight: dists.length,
    allies_at_initiation: alliesAtInit,
  };
}

/**
 * Total overlapped stun/hex duration (seconds) applied by `team` heroes onto enemy participants during
 * [engaged_at - 3, fight.to], computed from `trace.modifiers` stun_duration rows clipped at both `fight.to`
 * and target death. Returns null when `trace.modifiers`, `trace.states`, or fight death spots are absent.
 */
function stunOverlapOf(trace, team, f, part) {
  const spots = Array.isArray(part.spots) ? part.spots : [];
  if (!Array.isArray(trace.modifiers) || !Array.isArray(trace.states) || !spots.length) return null;
  const winFrom = part.engaged_at - 3;
  const winTo = f.to;
  const nearFight = (hi, sec) => {
    const st = stateAt(trace, hi, sec);
    return st && st.x != null && st.y != null ? spots.some((p) => dist(st, p) <= ENGAGE_RADIUS) : null;
  };
  // Map enemy victim hero index -> sorted death times in this fight so each stun caps at the target's
  // next death after application (handling enemies who buy back and rejoin the same fight).
  const deathsByTarget = new Map();
  for (const d of f.deaths ?? []) {
    const v = heroOfName(trace, d[1]);
    if (v >= 0 && trace.heroes[v].team !== team) {
      const arr = deathsByTarget.get(v) ?? [];
      arr.push(d[0]);
      deathsByTarget.set(v, arr);
    }
  }
  for (const arr of deathsByTarget.values()) arr.sort((a, b) => a - b);
  /** @type {Map<number, { start: number, end: number, att: number, mod: number }[]>} */
  const byTarget = new Map();
  for (const m of trace.modifiers) {
    const [mt, tgt, mod, att, add, stun] = m;
    if (add !== 1 || !(stun > 0) || mt < winFrom || mt > winTo) continue;
    const ah = heroOfName(trace, att);
    const th = heroOfName(trace, tgt);
    if (ah < 0 || th < 0 || trace.heroes[ah].team !== team || trace.heroes[th].team === team || !part.took_part.has(th)) continue;
    const thNear = nearFight(th, mt);
    if (thNear === false) continue;
    if (thNear === null) return null;
    const cap = (deathsByTarget.get(th) ?? []).find((dt) => dt >= mt);
    const end = cap != null ? Math.min(mt + stun, winTo, cap) : Math.min(mt + stun, winTo);
    if (!(end > mt)) continue;
    const list = byTarget.get(th) ?? [];
    // Deduplicate identical (attacker, modifier) duplicate tick rows within 0.1 s.
    if (list.some((x) => x.att === att && x.mod === mod && Math.abs(x.start - mt) <= 0.1)) continue;
    list.push({ start: mt, end, att, mod });
    byTarget.set(th, list);
  }
  let overlapTotal = 0;
  for (const list of byTarget.values()) {
    if (list.length < 2) continue;
    list.sort((a, b) => a.start - b.start || a.end - b.end);
    const sumApplied = list.reduce((acc, x) => acc + (x.end - x.start), 0);
    let union = 0;
    let curStart = list[0].start;
    let curEnd = list[0].end;
    for (let i = 1; i < list.length; i += 1) {
      if (list[i].start <= curEnd) {
        if (list[i].end > curEnd) curEnd = list[i].end;
      } else {
        union += curEnd - curStart;
        curStart = list[i].start;
        curEnd = list[i].end;
      }
    }
    union += curEnd - curStart;
    overlapTotal += Math.max(0, sumApplied - union);
  }
  return Math.round(overlapTotal * 10) / 10;
}

/** One fight from a side: who took part, what the others were doing, and what was ready at its first damage. */
function sideRecord(trace, team, fight, part, spacingEvents, openerEvents, oppOpenerEvents, unresolvedEvents = [], prevFightTo = null) {
  const t = part.engaged_at;
  const members = trace.heroes.map((x, i) => i).filter((i) => trace.heroes[i].team === team);
  const inIt = members.filter((i) => part.took_part.has(i));
  const out = members.filter((i) => !part.took_part.has(i));
  const states = inIt.map((i) => stateOf(trace, i, t));
  const { ready, notReady } = readiness(states);
  const deaths = part.victims.filter((v) => trace.heroes[v].team === team).length;
  return {
    deaths,
    took_part_count: inIt.length,
    took_part: inIt.map((i) => trace.heroes[i].key),
    levels_of_those_in_it: states.every((s) => s.level != null) ? states.reduce((n, s) => n + s.level, 0) : null,
    ultimates_ready: ready,
    ultimates_not_ready: notReady,
    black_king_bars_ready: states.filter((s) => s.black_king_bar_ready === true).map((s) => s.hero),
    initiation_gap: initiationGapOf(trace, team, inIt, fight, part, spacingEvents, openerEvents, oppOpenerEvents, unresolvedEvents, prevFightTo),
    stun_overlap_seconds: stunOverlapOf(trace, team, fight, part),
    // Observer wards of this side standing within 1600 of where the fight's heroes died, when it began. Null: no ward list.
    observers_within_1600_of_the_fight: (() => { const n = observersNear(trace, part.at, t); return n ? n[team] : null; })(),
    not_in_it: out.map((i) => {
      const s = locatedState(trace, i, t, part.at ?? undefined);
      if (!s.known) return { hero: s.hero, known: false };
      return s.alive ? { hero: s.hero, doing: s.doing, place: s.place, ...(s.distance != null ? { distance: s.distance } : {}), tp_ready: s.tp_ready } : { hero: s.hero, doing: 'dead', respawn_in: s.respawn_in };
    }),
  };
}

/** Player's own factual contribution in a fight they took part in, over [part.engaged_at, fight.to]. */
function meInFightRecord(trace, h, team, key, f, part) {
  if (!part.took_part.has(h)) return null;
  const died = part.victims.includes(h);
  const myNpc = nameId(trace, trace.heroes[h].npc);
  const dmgFrom = Math.floor(part.engaged_at);
  const dmgTo = Math.floor(f.to);
  const spots = Array.isArray(part.spots) ? part.spots : [];
  const hasDamage = Array.isArray(trace.damage);
  const canFilterEncounter = hasDamage && spots.length > 0;
  // Tri-state proximity: true (within ENGAGE_RADIUS), false (outside), or null (missing spots or position sample).
  const nearFight = (heroIdx, sec) => {
    if (!spots.length) return null;
    const s = stateAt(trace, heroIdx, sec);
    if (!s || s.x == null || s.y == null) return null;
    return spots.some((p) => dist(s, p) <= ENGAGE_RADIUS);
  };
  const enemyVictimNpcs = new Set(
    f.deaths.filter((d) => { const v = heroOfName(trace, d[1]); return v >= 0 && trace.heroes[v].team !== team; }).map((d) => d[1]),
  );
  let heroDamageDealt = canFilterEncounter ? 0 : null;
  let heroDamageTaken = canFilterEncounter ? 0 : null;
  let firstEnemyDamageSec = null;
  let dealtUnknown = !canFilterEncounter;
  let takenUnknown = !canFilterEncounter;
  let enemyDeathsUnknown = !canFilterEncounter;
  const damagedTargets = new Set();
  if (canFilterEncounter && myNpc >= 0) {
    // Apply the exact same encounter & proximity filter as fightParticipation so separate
    // skirmishes elsewhere on the map during [engaged_at, f.to] are excluded, while missing
    // position samples preserve uncertainty (null) instead of silently dropping damage to 0.
    for (const [sec, a, target, , value] of trace.damage) {
      if (sec < dmgFrom || sec > dmgTo || !(value > 0)) continue;
      const attackerHero = ownerHeroOfName(trace, a)?.hero ?? -1;
      if (attackerHero === h) {
        const th = heroOfName(trace, target);
        if (th < 0 || trace.heroes[th].team === team) continue;
        const meNear = nearFight(h, sec);
        const otherNear = nearFight(th, sec);
        if (meNear === false || otherNear === false) continue;
        if (meNear == null || otherNear == null) {
          dealtUnknown = true;
          if (enemyVictimNpcs.has(target)) enemyDeathsUnknown = true;
          continue;
        }
        if (part.took_part.has(th)) {
          heroDamageDealt += value;
          damagedTargets.add(target);
        }
      } else if (target === myNpc) {
        const ah = attackerHero;
        if (ah < 0 || trace.heroes[ah].team === team) continue;
        const meNear = nearFight(h, sec);
        const otherNear = nearFight(ah, sec);
        if (meNear === false || otherNear === false) continue;
        if (meNear == null || otherNear == null) {
          takenUnknown = true;
          continue;
        }
        if (part.took_part.has(ah)) {
          heroDamageTaken += value;
          if (firstEnemyDamageSec == null || sec < firstEnemyDamageSec) firstEnemyDamageSec = sec;
        }
      }
    }
  }
  if (dealtUnknown) heroDamageDealt = null;
  if (takenUnknown) { heroDamageTaken = null; firstEnemyDamageSec = null; }
  const enemyDeathsIDamaged = enemyDeathsUnknown ? null : f.deaths.filter((d) => {
    const v = heroOfName(trace, d[1]);
    return v >= 0 && trace.heroes[v].team !== team && damagedTargets.has(d[1]);
  }).length;
  // Allow a brief encounter-associated initiation lead-in (e.g. Blink / BKB / initiating ult pressed
  // 1–3 s before the first damage exchange) when the hero is within ENGAGE_RADIUS of the fight's death spots.
  // Returns true (in encounter), false (outside), or null (pre-engagement action with unknown proximity).
  const INITIATE_LEAD = 3;
  const inActionWindow = (at) => {
    if (at > f.to + 0.5) return false;
    if (at >= part.engaged_at) return true;
    if (at >= part.engaged_at - INITIATE_LEAD) {
      if (!spots.length) return null;
      const n0 = nearFight(h, at);
      const n1 = nearFight(h, Math.min(f.to, at + 1));
      if (n0 === true || n1 === true) return true;
      if (n0 === false && n1 === false) return false;
      return null;
    }
    return false;
  };
  const ultKeys = ultimatesOf(key);
  const ultCast = (() => {
    if (!ultKeys.length || ultKeys.every((u) => DEATH_TRIGGERED_ABILITIES.has(u)) || !Array.isArray(trace.casts)) return null;
    const ultIds = new Set(ultKeys.map((u) => nameId(trace, u)).filter((id) => id >= 0));
    let ultWindowUnknown = false;
    if (myNpc >= 0) {
      for (const c of trace.casts) {
        if (c[1] !== myNpc || !ultIds.has(c[2])) continue;
        const w = inActionWindow(c[0]);
        if (w === true) return true;
        if (w === null) ultWindowUnknown = true;
      }
    }
    const autoUlts = ultKeys.filter((u) => AUTO_TRIGGERED_ACTIVE_ABILITIES.has(u));
    if (autoUlts.length) {
      const abMap = trace.abilities?.[h];
      if (!abMap || Object.keys(abMap).length === 0) return null;
      const myRefreshers = refresherTimes(trace, myNpc);
      let autoMissing = false;
      for (const u of autoUlts) {
        const entry = abMap[u];
        if (!entry) continue;
        const validLevels = Array.isArray(entry.levels) && entry.levels.every((row) => Array.isArray(row) && typeof row[0] === 'number' && typeof row[1] === 'number');
        if (!validLevels || !Array.isArray(entry.cd)) { autoMissing = true; continue; }
        if (abilityLevel(entry, f.to) <= 0) continue;
        const aid = nameId(trace, u);
        const manualRows = aid >= 0 ? trace.casts.filter((c) => c[1] === myNpc && c[2] === aid).sort((a, b) => a[0] - b[0]) : [];
        const info = cooldownActivations(entry, manualRows, myRefreshers);
        if (!info) { autoMissing = true; continue; }
        for (const st of info.allStarts) {
          const w = inActionWindow(st.t);
          if (w === true) return true;
          if (w === null) ultWindowUnknown = true;
        }
      }
      if (autoMissing) return null;
    }
    // Cooldownless active ultimates (Storm Spirit Ball Lightning, Void Spirit Astral Step) return true above when
    // cast in the fight window; when no cast is observed, cooldownless/passive ultimates stay null (never false).
    if (hasNoCooldown(key)) return null;
    return ultWindowUnknown ? null : false;
  })();
  const keyItemsUsed = (() => {
    if (!Array.isArray(trace.item_uses)) return null;
    if (myNpc < 0) return [];
    const candidates = trace.item_uses
      .filter((u) => u[1] === myNpc)
      .sort((a, b) => a[0] - b[0]);
    const seen = new Set();
    const used = [];
    for (const u of candidates) {
      const short = trace.names?.[u[2]]?.replace(/^item_/, '');
      if (!short || !KEY_COMBAT_ITEMS.has(short)) continue;
      const w = inActionWindow(u[0]);
      if (w === null) return null;
      if (w === true && !seen.has(short)) {
        seen.add(short);
        used.push(short);
      }
    }
    return used;
  })();
  const bkbEntry = trace.items?.[h]?.item_black_king_bar ?? null;
  const heldBkbInFight = Boolean(bkbEntry?.held?.some(([a, b]) => a <= f.to && b >= part.engaged_at - INITIATE_LEAD));
  const bkbTiming = (() => {
    if (!heldBkbInFight) return undefined;
    if (!Array.isArray(trace.item_uses)) return null;
    const bkbUseRows = myNpc >= 0
      ? trace.item_uses
        .filter((u) => u[1] === myNpc && trace.names?.[u[2]] === 'item_black_king_bar')
        .sort((a, b) => a[0] - b[0])
      : [];
    let firstBkbT = null;
    for (const u of bkbUseRows) {
      const w = inActionWindow(u[0]);
      if (w === null) return null;
      if (w === true) { firstBkbT = u[0]; break; }
    }
    if (firstBkbT != null) {
      const st = Array.isArray(trace.states) && trace.states[h] ? stateAt(trace, h, firstBkbT) : null;
      const hpPct = st && st.hp != null && st.max_hp > 0 ? Math.round((st.hp / st.max_hp) * 100) : null;
      // trace.damage timestamps are floored to whole seconds ([S, S + 1)), whereas item_uses keeps fractional
      // timestamps. Report exact [min, max] bounds and leave ordering null when both share a 1 s bucket.
      let delayS = null;
      let activatedAfterFirstDamage = null;
      if (!takenUnknown && firstEnemyDamageSec != null) {
        delayS = {
          min: Math.round((firstBkbT - (firstEnemyDamageSec + 1)) * 10) / 10,
          max: Math.round((firstBkbT - firstEnemyDamageSec) * 10) / 10,
        };
        activatedAfterFirstDamage = firstBkbT >= firstEnemyDamageSec + 1
          ? true
          : firstBkbT < firstEnemyDamageSec
            ? false
            : null;
      }
      return {
        held: true,
        activated: true,
        clock: traceClock(firstBkbT),
        hp_pct_at_bkb: hpPct,
        delay_from_first_enemy_damage_s: delayS,
        activated_after_first_damage: activatedAfterFirstDamage,
      };
    }
    const timer = heldAt(bkbEntry, part.engaged_at) ? cooldownLeft(bkbEntry, part.engaged_at) : null;
    return {
      held: true,
      activated: false,
      ready_at_start: timer == null ? null : timer === 0,
      died_without_using: died,
    };
  })();
  return {
    died,
    hero_damage_dealt: heroDamageDealt,
    hero_damage_taken: heroDamageTaken,
    enemy_deaths_i_damaged: enemyDeathsIDamaged,
    ult_cast: ultCast,
    key_items_used: keyItemsUsed,
    ...(heldBkbInFight ? { bkb_timing: bkbTiming } : {}),
  };
}

// A kill count can't tell which team advanced. Keep the next loss on *each*
// side from contact through the next two minutes (as in tempo_report). The
// connection is temporal only. A deny or a different push can also occur here.
function structuresNearFight(trace, team, start, end) {
  if (![2,3].includes(team) || !trace.buildings?.length || !Number.isFinite(start) || !Number.isFinite(end)) return null;
  const first = new Map();
  for (const [t, id, attacker] of trace.buildings) {
    const name = trace.names[id];
    const owner = buildingTeam(name);
    if (!owner || !OBJECTIVE.test(name) || t < start || t > end + 120) continue;
    if (first.has(owner) && first.get(owner).t <= t) continue;
    first.set(owner, {
      t, lost_by: owner === team ? 'my_team' : 'enemy', phase: t > end ? 'within_two_minutes_after' : 'during',
      structure: name.replace(/^npc_dota_(?:goodguys|badguys)_/, ''),
      denied: attacker === 2 || attacker === 3 ? owner === attacker : null,
    });
  }
  // Keep post-fight clocks on the building's own evidence. Otherwise the
  // verifier could wrongly back a timestamp after the last fight death.
  return [...first.values()].sort((a, b) => a.t - b.t).map(({ t, ...loss }) => loss);
}

// A later loss on the other side of the map says nothing about which
// towers could still be standing at contact. Do not add earlier clocks to
// this ref, or let an incomplete building log certify a tower as standing.
function earlierTowers(trace, team, start) {
  if (![2,3].includes(team) || !Number.isFinite(start) || !trace.buildings?.length) return null;
  const out = { my_team: [], enemy: [] };
  for (const [t, id] of trace.buildings) {
    if (!Number.isFinite(t) || t >= start) continue;
    const name = trace.names[id];
    const tower = /^npc_dota_(?:goodguys|badguys)_(tower[123]_(?:top|mid|bot))$/.exec(name)?.[1];
    const side = buildingTeam(name);
    if (!side || !tower) continue;
    const losses = side === team ? out.my_team : out.enemy;
    if (!losses.includes(tower)) losses.push(tower);
  }
  return out.my_team.length || out.enemy.length ? out : null;
}

// The first grouped death, the earlier engagement sample, and the command
// log have different clocks. Keep them separate, including across the map.
function fightMoments(trace, h, f, engaged) {
  const ultimates = ultimatesOf(trace.heroes[h].key);
  const casts = Array.isArray(trace.casts) ? trace.casts.flatMap(([t,npc,spell,target]) => {
    if (!Number.isFinite(t) || t < engaged || t > f.to) return [];
    const actor = trace.heroes[heroOfName(trace,npc)]?.key;
    const ability = trace.names[spell];
    if (!actor || !ability || !ultimatesOf(actor).includes(ability)) return [];
    return [{ t, clock: traceClock(t), actor, ability, target: trace.heroes[heroOfName(trace,target)]?.key ?? null }];
  }).sort((a,b) => a.t - b.t) : null;
  // These are commands, not a claim about immunity duration. Keep exact
  // fractions so a kill at :33.7 is distinguishable from a BKB at :34.7.
  const uses = Array.isArray(trace.item_uses) ? trace.item_uses.flatMap(([t,npc,item,row]) => {
    if (!Number.isFinite(t) || t < engaged || t > f.to || trace.names[item] !== 'item_black_king_bar') return [];
    const actor = trace.heroes[heroOfName(trace,npc)]?.key;
    return actor ? [{ t, clock: traceClock(t), actor, ...(Number.isSafeInteger(row) && row>=0 ? { row } : {}) }] : [];
  }).sort((a,b) => a.t - b.t) : null;
  return {
    at_engagement: decisionSample(trace, h, engaged, ultimates),
    positions_from_me_at_engagement: Number.isFinite(engaged) ? positionsAt(trace, h, engaged) : null,
    at_first_death: decisionSample(trace, h, f.from, ultimates),
    positions_from_me_at_first_death: positionsAt(trace, h, f.from),
    logged_ultimates_from_engagement: casts,
    logged_bkb_uses_from_engagement: uses,
  };
}

export function fightReport(trace, args = {}, ctx = {}) {
  const { h, team, err } = sideOf(trace, args.hero);
  if (err) return err;
  const key = trace.heroes[h].key; const other = team === 2 ? 3 : 2;
  const gold = goldLead(trace, ctx);
  const rawFights = matchFights(trace);
  const hasScans = Array.isArray(trace.scans);
  const hasGlyphs = Array.isArray(trace.glyphs);
  const fights = rawFights.map((f, fi) => {
    const prevFightTo = fi > 0 ? rawFights[fi - 1].to : null;
    const part = fightParticipation(trace, f);
    const preContactFrom = prevFightTo != null ? Math.max(prevFightTo, part.engaged_at - PRE_CONTACT_LOOKBACK) : part.engaged_at - PRE_CONTACT_LOOKBACK;
    const myInIt = trace.heroes.map((_, i) => i).filter((i) => trace.heroes[i].team === team && part.took_part.has(i));
    const enemyInIt = trace.heroes.map((_, i) => i).filter((i) => trace.heroes[i].team === other && part.took_part.has(i));
    // Both sides inspect the same fight five times. Narrow the damage rows
    // once, keeping all buckets either the spacing or opener pass can use.
    // Each pass still checks its own bounds, and ties keep their log order.
    const start = Math.floor(Math.min(preContactFrom, part.engaged_at - 3));
    const exchange = { to: f.to, damage: Array.isArray(trace.damage)
      ? trace.damage.filter(row => !(row[0] < start || row[0] > f.to)) : null };
    const mySpacingEvents = teamOffensiveEvents(trace, team, myInIt, exchange, part);
    const enemySpacingEvents = teamOffensiveEvents(trace, other, enemyInIt, exchange, part);
    const opener = { from: preContactFrom, participantsOnly: false, includeSummons: true };
    const myOpenerEvents = teamOffensiveEvents(trace, team, myInIt, exchange, part, opener);
    const enemyOpenerEvents = teamOffensiveEvents(trace, other, enemyInIt, exchange, part, opener);
    const unresolvedEvents = unresolvedOpenerEvents(trace, exchange, part, preContactFrom);
    const personal = fightOpenerOf(trace, team, myOpenerEvents?.filter(e => e.hero === h) ?? null, []);
    const mine = sideRecord(trace, team, f, part, mySpacingEvents, myOpenerEvents, enemyOpenerEvents, unresolvedEvents, prevFightTo);
    const theirs = sideRecord(trace, other, f, part, enemySpacingEvents, enemyOpenerEvents, myOpenerEvents, unresolvedEvents, prevFightTo);
    const lead = gold?.lead[Math.floor(part.engaged_at / 60)];
    const scansBeforeOrInFight = hasScans
      ? trace.scans
        .filter((s) => Array.isArray(s) && Number.isFinite(s[0]) && (s[1] === 2 || s[1] === 3) && s[0] >= part.engaged_at - 25 && s[0] <= f.to)
        .slice()
        .sort((a, b) => a[0] - b[0])
        .map((s) => {
          const hasXY = Number.isFinite(s[2]) && Number.isFinite(s[3]);
          const d = hasXY && part.at ? dist({ x: s[2], y: s[3] }, part.at) : null;
          if (d != null && d > 3000) return null;
          return { clock: traceClock(s[0]), side: s[1] === team ? 'my_team' : 'enemy', region: hasXY ? traceRegion(s[2], s[3]) : null, distance: d };
        })
        .filter(Boolean)
      : null;
    const glyphsInFight = hasGlyphs
      ? trace.glyphs
        .filter((g) => Array.isArray(g) && Number.isFinite(g[0]) && (g[1] === 2 || g[1] === 3) && g[0] >= part.engaged_at - 5 && g[0] <= f.to + 5)
        .slice()
        .sort((a, b) => a[0] - b[0])
        .map((g) => ({ clock: traceClock(g[0]), side: g[1] === team ? 'my_team' : 'enemy' }))
      : null;
    return {
      ref: `fights:${key}:${fi + 1}`,
      fight: `fight:${fi + 1}`,
      clock: traceClock(f.from),
      engaged_at: traceClock(part.engaged_at),
      player_samples: fightMoments(trace, h, f, part.engaged_at),
      opener: fightOpenerOf(trace, team, myOpenerEvents, enemyOpenerEvents, unresolvedEvents),
      // Match the same contact window and owner attribution as opener, including summons.
      my_first_logged_hit_or_control: personal?.hero === key ? personal : null,
      first_logged_contacts_by_hero: heroContacts(trace, team, myOpenerEvents, enemyOpenerEvents),
      deaths_in_order: f.deaths.map(([t, victim, killer, row]) => ({
        t, clock: traceClock(t), hero: combatantName(trace, victim), killer: combatantName(trace, killer),
        ...(Number.isSafeInteger(row) && row>=0 ? { row } : {}),
      })),
      logged_lane_towers_lost_before_engagement: earlierTowers(trace, team, part.engaged_at),
      first_structure_losses: structuresNearFight(trace, team, part.engaged_at, f.to),
      lost_fewer_heroes: mine.deaths === theirs.deaths ? 'even' : mine.deaths < theirs.deaths ? 'my_team' : 'enemy',
      more_heroes_took_part: mine.took_part_count === theirs.took_part_count ? 'even' : mine.took_part_count > theirs.took_part_count ? 'my_team' : 'enemy',
      me: part.took_part.has(h) ? 'took_part' : 'not_in_it',
      me_in_fight: meInFightRecord(trace, h, team, key, f, part),
      observed_wave_fronts: observedWaveFrontsAt(trace, part.engaged_at, { team }),
      scans_before_or_in_fight: scansBeforeOrInFight,
      glyphs_in_fight: glyphsInFight,
      ...fightGold(lead, gold?.source, part.engaged_at, team),
      my_team: mine,
      enemy: theirs,
    };
  });
  const count = (pred) => fights.filter(pred).length;
  const moreFights = fights.filter((f) => f.more_heroes_took_part !== 'even');
  return {
    ref: `fights:${key}`, ref_scope: 'summary',
    hero: key,
    gold_source_at_engaged_minute: gold?.source ?? null,
    fights_total: fights.length,
    fights_my_team_lost_fewer: count((f) => f.lost_fewer_heroes === 'my_team'),
    fights_enemy_lost_fewer: count((f) => f.lost_fewer_heroes === 'enemy'),
    fights_with_more_of_my_team: count((f) => f.more_heroes_took_part === 'my_team'),
    fights_with_more_of_the_enemy: count((f) => f.more_heroes_took_part === 'enemy'),
    // Of the fights one side brought more heroes to, how many that side lost fewer in.
    fights_the_side_with_more_heroes_lost_fewer: { fights_with_unequal_numbers: moreFights.length, the_side_with_more_lost_fewer: moreFights.filter((f) => f.more_heroes_took_part === f.lost_fewer_heroes).length },
    fights_i_took_part_in: count((f) => f.me === 'took_part'),
    fights_i_survived: count((f) => f.me === 'took_part' && f.me_in_fight?.died === false),
    my_deaths_in_fights: count((f) => f.me_in_fight?.died === true),
    fights_i_was_not_in: fights.filter((f) => f.me === 'not_in_it').map((f) => f.fight),
    // My team's heroes who were alive, not in a fight the team lost more heroes in, with a TP ready: [fight, hero].
    lost_fights_with_an_ally_alive_tp_ready_not_in_it: fights.filter((f) => f.lost_fewer_heroes === 'enemy')
      .flatMap((f) => f.my_team.not_in_it.filter((x) => x.tp_ready === true).map((x) => ({ fight: f.fight, clock: f.clock, hero: x.hero, place: x.place, distance: x.distance }))),
    fights,
    rule: `Part: death or trade with participant (-15s to end, ≤3000 from death). Ready at engaged_at. Opener: first hit/control except retaliation/taunted attacks. Contact includes summons. See hero_track. initiation_gap: side contact. Waves: lane kill ≤${WAVE_LOOKBACK_SEC}s ago (0 home–100 enemy, null unknown).`,
    gaps: gapsOf(trace),
  };
}

// Only report positive observations from this sample. A partial recording can
// establish a restriction without establishing that a hero was otherwise free.
function observedControls(trace, i, sec) {
  const ctrl = trace.controls?.[i];
  if (!ctrl || trace.states?.[i]?.alive?.[sec - trace.t0] !== 1) return null;
  const active = [];
  for (const kind of CONTROL_BEFORE_KINDS) {
    if (!Array.isArray(ctrl[kind])) continue;
    for (const span of ctrl[kind]) {
      if (!Array.isArray(span)) continue;
      const [from, until, tag] = span;
      if (!Number.isFinite(from) || !Number.isFinite(until) || from > sec || until <= sec) continue;
      if (hasObservedSpanEnd(trace, i, from, until, tag)) active.push({ kind, from, until });
    }
  }
  return active.length ? active : null;
}

export function gameState(trace, args = {}, ctx = {}) {
  const { h, team, err } = sideOf(trace, args.hero);
  if (err) return err;
  const t = traceSeconds(args.at);
  if (!Number.isFinite(t)) return fail('bad_time');
  const before = args.focus !== undefined;
  const sec = before ? Math.floor(t) : Math.round(t);
  if (sec < trace.t0 || sec >= trace.t0 + trace.n) return fail('time_outside_the_replay', { from: traceClock(trace.t0), to: traceClock(trace.t0 + trace.n - 1) });
  if (before) {
    const focus = typeof args.focus === 'string' ? traceHeroIndex(trace,args.focus) : -1;
    return focus < 0 ? fail('unknown_focus') : decisionFrame(trace,h,focus,sec,CONTROL_BEFORE_KINDS);
  }
  const key = trace.heroes[h].key;
  const side = (tm) => {
    const heroes = trace.heroes.map((x, i) => i).filter((i) => trace.heroes[i].team === tm).map((i) => {
      const s = trace.states?.[i], j = sec - trace.t0;
      const exact = Number.isFinite(s?.x?.[j]) && Number.isFinite(s?.y?.[j]) && [0,1].includes(s?.alive?.[j]);
      const state = exact ? stateOf(trace, i, sec) : { hero: trace.heroes[i].key, known: false };
      return { ...state, observed_controls: observedControls(trace, i, sec) };
    });
    const known = heroes.length && heroes.every(s => s.known);
    return {
      alive: known ? heroes.filter((s) => s.alive).length : null,
      trading_damage_with_enemy_heroes: known && Array.isArray(trace.damage) ? heroes.filter((s) => s.doing === 'trading_damage_with_enemy_heroes').length : null,
      ultimates_ready: known && heroes.every(s => s.ultimate?.ready != null) ? heroes.filter((s) => s.ultimate.ready).length : null,
      heroes: heroes.map(({ known, ...s }) => (known ? s : { ...s, known })),
    };
  };
  const gold = goldLead(trace, ctx);
  const lead = gold?.lead[Math.floor(sec / 60)];
  return {
    ref: `state:${key}:${sec}`,
    clock: traceClock(sec),
    positions_from_hero: positionsAt(trace, h, sec),
    ...(trace?.source?.visibility_verified === true ? { visibility_source: VERIFIED_VISIBILITY_SOURCE } : {}),
    ...fightGold(lead, gold?.source, sec, team),
    my_team: side(team),
    enemy: side(team === 2 ? 3 : 2),
    control_rule: 'observed_controls lists sampled restrictions at this second [from, until), not precise input windows. A ready ultimate may still be blocked. Null does not mean free to act. A taunted hero cannot choose a new target; silence alone does not prevent attacks.',
    doing_rule: 'doing is what the replay shows: dead; trading damage with an enemy hero or hitting an enemy building (within 3 s); farming (killed a lane creep or a neutral within 10 s — on replays that keep creep kills); in their own base; or none_of_these (then only the place is known)',
    gaps: gapsOf(trace),
  };
}

const HERO = { type: 'string', description: 'Hero key as in match_overview, e.g. "beastmaster". The report is told from this hero\'s side: use the player.' };
export const FIGHT_TOOLS = [
  {
    name: 'fight_report',
    get description() { return replayToolDescriptions.fight_report; },
    input_schema: { type: 'object', properties: { hero: HERO }, required: ['hero'], additionalProperties: false },
    run: fightReport,
  },
  {
    name: 'game_state',
    get description() { return replayToolDescriptions.game_state; },
    input_schema: { type: 'object', properties: { hero: HERO, focus: {type:'string'}, at: { type: ['number', 'string'], description: 'Game time: seconds, or "mm:ss".' } }, required: ['hero', 'at'], additionalProperties: false },
    run: gameState,
  },
];
