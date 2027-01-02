/**
 * Ability cast auditing (`ability_audit`) and spell-immunity windows (`immunity_windows`).
 */
import { realDeaths, resurrections } from '../state.js';
import { opposingCommands } from './opposingCommands.js';
import { positionsAt, uniqueUnit } from './decisionSample.js';
import {
  abilityLevel, clock, cooldownLeft, dist, heroIndex, heroOfName, immunityIntervals, mayCoverImmunity, manaCost, mostMana, nameId, nameOf, nearby, ownerHeroOfName, stateAt,
} from '../query.js';
import {
  TEAM, DEATH_TRIGGERED_ABILITIES, AUTO_TRIGGERED_ACTIVE_ABILITIES,
  fail, gapsFor, heroKeys, where, viewer, sideOf, gameEnd, needHero, isNonCastLogged, castable,
  refresherTimes, cooldownActivations, combatantName, deathRow, heroNearKnown, resolveAbility, netWorthGraph,
} from './shared.js';
import { deathControlSummary } from './deaths.js';

/**
 * Damage by an ability in this long after a cast (or until the second of its next cast) is counted to that cast: a wave
 * travels, a maze waits to be walked into, a plague ticks. What comes later is not seen, and the field says so.
 */
const HIT_WITHIN = 15;
/** A projectile takes time to arrive: a stun the caster applies up to this long after the cast is the cast's. */
const STUN_LANDS_WITHIN = 3;

/**
 * Seconds the target was stunned by THIS cast, or 0. A stun counts only when
 * the combat log shows the caster applying a stun to the target from the
 * cast until `until` (three seconds, or the caster's next cast of the same
 * ability if sooner): several abilities often land on one hero in the same
 * second, and another hero's stun must not be read as this ability working.
 * The length is the one measured from the state samples around the moment
 * the stun was applied, clipped to this application. The logged duration
 * and overlapping sampled timeline are separate from individual credit.
 */
const MOD_CONTROL_MAP = { t: 'stunned', r: 'rooted', s: 'silenced' };
/** Known Dota 2 engine modifier-name quirks where the modifier key differs from `modifier_<abilityKey>`. */
const ABILITY_MODIFIER_ALIASES = {
  beastmaster_primal_roar: ['modifier_beastmaster_prima_roar_push', 'modifier_beastmaster_primal_roar'],
  dark_willow_terrorize: ['modifier_dark_willow_debuff_fear'],
  puck_dream_coil: ['modifier_puck_coiled'],
  drow_ranger_wave_of_silence: ['modifier_drowranger_wave_of_silence_knockback', 'modifier_drow_ranger_wave_of_silence'],
  underlord_pit_of_malice: ['modifier_abyssal_underlord_pit_of_malice_ensare'],
};
function modifierMatchesAbility(modName, abilityKey) {
  if (typeof modName !== 'string' || !modName || typeof abilityKey !== 'string' || !abilityKey) return false;
  if (modName === `modifier_${abilityKey}` || modName.startsWith(`modifier_${abilityKey}_`)) return true;
  const aliases = ABILITY_MODIFIER_ALIASES[abilityKey];
  return Boolean(aliases && aliases.some((p) => modName === p || modName.startsWith(`${p}_`)));
}
/**
 * Hero abilities known from Dota 2 mechanics to apply sampled non-modifier-logged controls
 * (`taunted`, `feared`, `hexed`, `slept`, `nightmared`). Sampled controls are attributed to an
 * audited cast ONLY when the cast ability is known to apply that exact control kind and no other
 * hero cast a competing source of that same kind on the target in the sampling window.
 */
const ABILITY_SAMPLED_CONTROL_KIND = {
  legion_commander_duel: 'taunted',
  axe_berserkers_call: 'taunted',
  winter_wyvern_winters_curse: 'taunted',
  dark_willow_terrorize: 'feared',
  lone_druid_savage_roar: 'feared',
  nevermore_requiem: 'feared',
  muerta_dead_shot: 'feared',
  ringmaster_tame_the_beasts: 'feared',
  lion_voodoo: 'hexed',
  shadow_shaman_voodoo: 'hexed',
  elder_titan_echo_stomp: 'slept',
  naga_siren_song_of_the_siren: 'slept',
  bane_nightmare: 'nightmared',
};

/**
 * Control effect applied by THIS cast (a combat-log modifier explicitly matching the audited
 * `abilityKey` — never another spell or item such as Orchid/Atos/Gleipnir — or a sampled
 * taunt/fear/hex/sleep/nightmare explicitly backed by an ability known to apply that control
 * with no competing source on the target in the same window).
 * Returns `{ kind, seconds }` or null.
 */
function controlledByCast(trace, h, casterNpc, targetNpc, t, until, abilityKey) {
  const names = trace.names ?? [];
  const applied = (trace.modifiers ?? []).find((m) => m[4] === 1
    && (m[6] === 't' || m[6] === 'r' || m[6] === 's')
    && m[1] === targetNpc
    && m[3] === casterNpc
    && m[0] >= t - 0.2
    && m[0] <= until
    && modifierMatchesAbility(names[m[2]], abilityKey));
  if (applied) {
    const ctrlKey = MOD_CONTROL_MAP[applied[6]] ?? 'stunned';
    const iv = (trace.controls?.[h]?.[ctrlKey] ?? []).find(([a]) => a >= applied[0] - 0.5 && a <= applied[0] + 0.5);
    const ivObserved = Boolean(iv && iv[2] !== 'unobserved_end');
    const modDur = applied[5] > 0 ? applied[5] : null;
    const sampledSec = ivObserved ? Math.round((iv[1] - iv[0]) * 10) / 10 : null;
    // If another modifier of the same control kind landed during the sampled interval (e.g. Ancient Seal
    // followed by Orchid extending `silenced`), the sampled interval spans multiple sources: keep cast-attributed
    // `seconds` unknown (`null`) and report the merged interval separately as `combined_control_seconds`.
    const overlappingOther = Boolean(ivObserved && (trace.modifiers ?? []).some((m) => m !== applied
      && m[4] === 1
      && m[6] === applied[6]
      && m[1] === targetNpc
      && m[0] > applied[0] - 0.2
      && m[0] < iv[1] - 0.1));
    return {
      kind: ctrlKey,
      seconds: overlappingOther ? null : (sampledSec ?? modDur),
      ...(overlappingOther && sampledSec != null ? { combined_control_seconds: sampledSec } : {}),
    };
  }
  const expectedKind = ABILITY_SAMPLED_CONTROL_KIND[abilityKey];
  const ctrl = expectedKind ? trace.controls?.[h] : null;
  if (ctrl && typeof ctrl === 'object') {
    const sampleUntil = Math.min(until, t + 0.75);
    const iv = (ctrl[expectedKind] ?? []).find(([a]) => a >= t - 0.2 && a <= sampleUntil);
    if (iv) {
      // Reject attribution if another hero cast a competing source of the same control kind around this window.
      const names = trace.names ?? [];
      const competingCast = (trace.casts ?? []).some((c) => c[1] !== casterNpc
        && c[0] >= t - 0.75 && c[0] <= sampleUntil
        && ABILITY_SAMPLED_CONTROL_KIND[names[c[2]]] === expectedKind
        && (c[3] === targetNpc || c[3] < 0));
      const competingItem = expectedKind === 'hexed' && (trace.item_uses ?? []).some((u) => u[1] !== casterNpc
        && u[0] >= t - 0.75 && u[0] <= sampleUntil
        && names[u[2]] === 'item_sheepstick'
        && (u[4] === targetNpc || u[4] == null || u[4] < 0));
      if (!competingCast && !competingItem) {
        return { kind: expectedKind, seconds: iv[2] === 'unobserved_end' ? null : Math.round((iv[1] - iv[0]) * 10) / 10 };
      }
    }
  }
  return null;
}

function stunnedByCast(trace, h, cast, until, abilityKey) {
  const [t, casterNpc, , targetNpc] = cast;
  const names = trace.names ?? [];
  const applied = (trace.modifiers ?? []).find((m) => {
    if (m[4] !== 1 || m[6] !== 't' || m[1] !== targetNpc || m[3] !== casterNpc) return false;
    if (m[0] < t - 0.2 || m[0] > until) return false;
    const modName = names[m[2]];
    // Named modifiers must match the audited ability; generic `modifier_stunned` is used by Dota 2
    // for many hero stun spells (e.g. Storm Hammer, Primal Roar), whereas `modifier_bashed` / item stuns /
    // other abilities' modifiers are rejected.
    return modifierMatchesAbility(modName, abilityKey) || modName === 'modifier_stunned';
  });
  if (!applied) return { seconds: Array.isArray(trace.modifiers) ? 0 : null };
  // A generic modifier identifies a caster and victim, not an ability.
  // The same stun must not count for two different casts (e.g. a stolen
  // spell immediately after Rubick's own targeted cast).
  if (names[applied[2]] === 'modifier_stunned' && trace.casts.some(c =>
    c !== cast && c[1] === casterNpc && c[3] === targetNpc
    && c[0] - 0.2 <= applied[0] && applied[0] <= c[0] + STUN_LANDS_WITHIN)) return { seconds: null };
  const iv = trace.controls?.[h]?.stunned?.find(([a, b]) =>
    Number.isFinite(a) && Number.isFinite(b) && a <= applied[0] + 0.5 && b > applied[0]);
  const nominal = applied[5] > 0 ? applied[5] : null;
  // A duration in the modifier is not proof that the target stayed stunned for that long.
  if (!iv || iv[2] === 'unobserved_end') {
    return { seconds: null, bounds: null, observation: { applied_at: applied[0], logged_duration: nominal, sampled_seconds: null } };
  }
  // The target's continuous state can start under someone else's disable and/or
  // outlast this modifier. Only the intersection is observable for this hit.
  const start = Math.max(iv[0], applied[0]);
  const end = Math.min(iv[1], nominal == null ? Infinity : applied[0] + nominal);
  const overlap = iv[0] < applied[0] - 0.25 || (trace.modifiers ?? []).some(m =>
    m !== applied && m[4] === 1 && m[6] === 't' && m[1] === targetNpc &&
    m[0] >= iv[0] - 0.5 && m[0] < iv[1]);
  const seconds = end > start ? Math.round((end - start) * 10) / 10 : null;
  return {
    seconds,
    // Count inside only through the earlier end, after only from the later.
    ...(!overlap && seconds != null && seconds > 0 ? { bounds: [start, end, iv[1]] } : {}),
    ...(overlap ? { observation: {
      applied_at: applied[0], logged_duration: nominal, sampled_seconds: seconds,
      combined_from: iv[0], combined_to: iv[1], exclusive_seconds: null,
    } } : {}),
  };
}

// The combat log aggregates damage by whole second. A bucket straddling
// application or removal cannot be assigned to either side. Only include
// positive records against the very same victim during the same life.
function stunFollowUp(trace, caster, target, victim, t, bounds) {
  const [from, to, sampledEnd] = bounds;
  const side = trace.heroes[caster].team;
  const single = i => uniqueUnit(trace,i);
  if (!single(caster) || !single(target) || ![2, 3].includes(side)
    || trace.heroes[target].team !== 5 - side || !trace.damage?.length) return null;
  let until = t + 12;
  let since = -Infinity;
  for (const [at, npc] of trace.deaths) {
    if (npc !== victim) continue;
    if (!Number.isFinite(at)) return null;
    if (at < Math.min(t, from)) since = Math.max(since, Math.floor(at) + 1);
    else if (at < sampledEnd) return null; // includes Aegis and Reincarnation
    else until = Math.min(until, at);
  }
  // The exact sample for the cast second, never an interpolated or adjacent
  // position. A distance does not imply that a hero was able to hit.
  const pos = i => {
    const s = trace.states?.[i];
    const k = Math.floor(t) - trace.t0;
    const x = s?.x?.[k], y = s?.y?.[k];
    return s?.alive?.[k] === 1 && Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
  };
  const destination = pos(target);
  const hits = new Map();
  for (const [s, npc, unit, , amount] of trace.damage) {
    if (unit !== victim || !Number.isInteger(s) || s < since || s + 1 <= from || s + 1 > until
      || (s >= to && s < sampledEnd)
      || !Number.isFinite(amount) || amount <= 0) continue;
    const src = ownerHeroOfName(trace, npc);
    if (!src || !single(src.hero) || trace.heroes[src.hero].team !== side) continue;
    const id = src.kind + src.hero;
    if (!hits.has(id)) {
      const origin = src.kind === 'hero' && pos(src.hero);
      hits.set(id, { hero: trace.heroes[src.hero].key, source: src.kind,
        distance_at_cast_sample: origin && destination ? dist(origin, destination) : null });
    }
    const row = hits.get(id);
    if (s >= to) row.after = Math.min(row.after ?? Infinity, s);
    else {
      const key = s >= from && s + 1 <= to ? 'inside_damage' : 'boundary_damage';
      row[key] = (row[key] ?? 0) + amount;
    }
  }
  if (!hits.size) return null;
  return {
    from, to, sampled_end: sampledEnd, end_clock: clock(sampledEnd),
    hits: [...hits.values()].map(({ after, ...row }) => after == null ? row : { ...row, first_full_second_after: clock(after) }),
  };
}

// Each death can be in several unrelated totals. Join by the same
// observed row, never by two equal counts or by rounded clocks.
function unusedDeathsByKiller(trace, h, entry, rows) {
  if (!rows?.length || !uniqueUnit(trace, h) || !Number.isFinite(entry.mana)) return null;
  for (const { killer, t } of rows) {
    if (!killer || killer === 'none' || !Number.isFinite(t)) return null;
    const cost = manaCost(entry, t - 12, t);
    if (cost == null || (cost > 0 && mostMana(trace, h, t - 12, t) == null)) return null;
  }
  const counts = new Map();
  for (const {killer} of rows) counts.set(killer, (counts.get(killer) ?? 0) + 1);
  return Object.fromEntries(counts);
}

// Compare a targeted spell against the same opponent at distinct immunity
// windows. Preserve the existing watched refs so opening evidence recomputes
// that window independently. The record says nothing about intent or reach.
function immunityExamples(trace, h, key, casts, ctx) {
  const spell = trace.abilities[h][key];
  if (!uniqueUnit(trace,h) || !Array.isArray(spell?.cd) || !Array.isArray(spell?.levels)) return null;
  const targets = new Set(casts.filter(c => c.target_spell_immune === true &&
    (c.target_stunned_seconds > 0 || c.stun_observation?.applied_at != null)).map(c => c.target));
  const groups = [];
  let remaining = 8;
  for (const target of targets) {
    if (!remaining) break;
    const i = trace.heroes.findIndex(x => x.key === target);
    if (i < 0 || !uniqueUnit(trace,i) || trace.heroes[i].team === trace.heroes[h].team) continue;
    const all = immunityWindows(trace, {hero:target, watch_hero:trace.heroes[h].key, watch_ability:key}, ctx);
    if (!('windows' in all) || !all.watching) continue;
    const rows = [];
    for (const w of all.windows) {
      const x = w.watched;
      if (!x || x.state === 'unknown' || !Number.isFinite(w.from)) continue;
      const during = x.cast_on_this_hero_during;
      const prior = x.state === 'on_cooldown' && x.last_cast?.seconds_before > 0 && x.cooldown_left > 0;
      if (!during?.length && !prior) continue;
      rows.push({ref:w.ref, hero:w.hero, from:w.from, clock:w.clock, modifier:w.modifier,
        watched:{state:x.state, ...(prior ? {cooldown_left:x.cooldown_left, last_cast:x.last_cast}:{}),
          ...(during?.length ? {cast_on_this_hero_during:during} : {})}});
    }
    if (!rows.length) continue;
    // A watched window belongs to the immunity report. Its start and the
    // ability cast can share a clock without being interchangeable evidence.
    const examples = rows.sort((a,b) => a.from - b.from).slice(0, remaining);
    groups.push({ref:all.ref, ref_scope:'summary', watching:all.watching, examples});
    remaining -= examples.length;
  }
  return groups.length ? groups : null;
}

export function abilityAudit(trace, args = {}, ctx = {}) {
  const view = viewer(trace, ctx);
  const { h, npc, err } = needHero(trace, args.hero);
  if (err) return err;
  for (const log of ['casts', 'deaths', 'damage']) {
    if (!Array.isArray(trace[log])) return fail('missing_log', { gaps: [{ topic: log, reason: 'missing_from_trace' }] });
  }
  const can = [...castable(trace, h, npc)].filter((k) => trace.abilities[h][k]);
  const key = resolveAbility(trace, h, args.ability);
  if (!key) return fail('unknown_ability', { abilities: can });
  const entry = trace.abilities[h][key];
  const abilityId = nameId(trace, key);
  const immune = immunityIntervals(trace);
  const learned = entry.levels?.find(([, lv]) => lv > 0)?.[0] ?? null;
  const rows = abilityId >= 0 ? trace.casts.filter((c) => c[1] === npc && c[2] === abilityId).sort((a, b) => a[0] - b[0]) : [];
  const byTarget = {};
  const short = key.startsWith(`${trace.heroes[h].key}_`) ? key.slice(trace.heroes[h].key.length + 1) : key;
  // Whether this ability shows in the damage log at all: only then does "damaged nobody" mean something.
  // Guard `abilityId >= 0`: `-1` in trace.damage represents basic attacks, not an unlogged ability.
  const damaging = abilityId >= 0 && trace.damage.some((r) => r[1] === npc && r[3] === abilityId);
  const real = realDeaths(trace);
  // What the casts have in common, by game time (like deaths_where): a habit is a count over the game.
  const intoImmunity = []; const targetLived = []; const cameToLittle = []; let nearNotKnown = 0;
  const nwGraph = netWorthGraph(trace);
  const enemyHeroIdxs = trace.heroes.map((_, i) => i).filter((i) => trace.heroes[i].team !== trace.heroes[h].team);
  let realEnemyTargetedCasts = 0;
  let targetNwUnknownCount = 0;
  let richerPosUnknownCount = 0;
  const richerEnemyInRange = [];
  const enemyNetWorthContext = (targetIdx, atT, positions) => {
    const min = Math.floor(atT / 60);
    if (!nwGraph || min < 0 || enemyHeroIdxs.some((ei) => !Array.isArray(nwGraph[ei]) || min >= nwGraph[ei].length || !Number.isFinite(nwGraph[ei][min]))) {
      targetNwUnknownCount += 1;
      return { rank: null, richer: null };
    }
    const targetNw = nwGraph[targetIdx][min];
    const rank = 1 + enemyHeroIdxs.filter((ei) => nwGraph[ei][min] > targetNw).length;
    const richerIdxs = enemyHeroIdxs
      .filter((ei) => ei !== targetIdx && nwGraph[ei][min] > targetNw)
      .sort((a, b) => nwGraph[b][min] - nwGraph[a][min]);
    if (richerIdxs.length === 0) return { rank, richer: [] };
    if (!positions || richerIdxs.some(ri => !knownAt(positions, ri, atT))) {
      richerPosUnknownCount += 1;
      return { rank, richer: null };
    }
    const inRange = richerIdxs
      .filter(ri => (positions.distance[trace.heroes[ri].key] ?? Infinity) <= 1300)
      .map((ri) => trace.heroes[ri].key);
    if (inRange.length > 0) richerEnemyInRange.push(clock(atT));
    return { rank, richer: inRange };
  };
  const immunityEndAt = (heroIdx, atT) => {
    const hits = immune.filter((w) => w.hero === heroIdx && w.from <= atT && (w.to == null || atT < w.to));
    if (!hits.length) return null;
    let end = -Infinity;
    for (const w of hits) {
      if (w.to == null) return { to: null };
      if (w.to > end) end = w.to;
    }
    for (let grew = true; grew;) {
      grew = false;
      for (const w of immune) {
        if (w.hero !== heroIdx || w.from > end + 0.1) continue;
        if (w.to == null) return { to: null };
        if (w.to > end) { end = w.to; grew = true; }
      }
    }
    return { to: end };
  };
  let unknownImmunity = false;
  // The roster, the alternative targets and the distances must describe
  // the same second. stateAt may otherwise borrow a unit from after the cast.
  const knownAt = (p, i, t) => trace.states?.[i]?.alive?.[Math.floor(t) - trace.t0] === 0
    || p?.distance[trace.heroes[i].key] != null;
  const compare = opposingCommands(trace, h, key, ctx);
  const casts = rows.map((c, ci) => {
    const t = c[0]; const target = heroOfName(trace, c[3]);
    // Damage is kept per whole second: the second a recast falls in is counted to the recast, never to both casts.
    const hitUntil = Math.min(t + HIT_WITHIN, Math.floor(rows[ci + 1]?.[0] ?? Infinity) - 1);
    const hit = new Set();
    if (damaging) for (const r of trace.damage) { if (r[1] !== npc || r[3] !== abilityId || r[0] < Math.floor(t) || r[0] > hitUntil) continue; const th = heroOfName(trace, r[2]); if (th >= 0 && trace.heroes[th].team !== trace.heroes[h].team) hit.add(trace.heroes[th].key); }
    const positions = positionsAt(trace, h, t);
    const sideNear = allies => {
      if (!positions) return null;
      const side = trace.heroes.flatMap((o,i) => i !== h && (o.team === trace.heroes[h].team) === allies ? [i] : []);
      if (!side.length || !side.every(i => knownAt(positions, i, t))) return null;
      return side.map(i => trace.heroes[i].key).filter(key => (positions.distance[key] ?? Infinity) <= 1300);
    };
    const allies = sideNear(true), enemies = sideNear(false);
    const me = positions ? stateAt(trace, h, Math.floor(t)) : null;
    const rawTarget = target >= 0 && uniqueUnit(trace,target) ? stateAt(trace, target, Math.floor(t)) : null;
    const ts = rawTarget?.t === Math.floor(t) && rawTarget.alive ? rawTarget : null;
    const targetName = combatantName(trace, c[3]);
    if (targetName) byTarget[targetName] = (byTarget[targetName] ?? 0) + 1;
    const during = target >= 0 ? immunityEndAt(target, t) : null;
    const rawImmune = trace.controls?.[target]?.debuff_immune;
    // immunityIntervals skips open-ended or discontinuously sampled spans.
    // A discarded positive observation must never become a negative claim.
    const rejectedSpan = !during && Array.isArray(rawImmune) && rawImmune.some(
      ([a,b]) => mayCoverImmunity(trace, target, a, b, t));
    const hasImmunityData = !rejectedSpan && (Array.isArray(trace.modifiers) || Array.isArray(rawImmune));
    if (target >= 0 && !hasImmunityData) unknownImmunity = true;
    const soonAfter = target >= 0 && !during && hasImmunityData ? immune.find((w) => w.hero === target && w.from > t && w.from <= t + 3) : null;
    const ctrlUntil = Math.min(t + STUN_LANDS_WITHIN, (rows[ci + 1]?.[0] ?? Infinity) - 0.2);
    const stun = target >= 0 ? stunnedByCast(trace, target, c, ctrlUntil, key) : null;
    const stunned = stun?.seconds ?? null;
    const controlled = target >= 0 ? controlledByCast(trace, target, npc, c[3], t, ctrlUntil, key) : null;
    if (during && stunned === 0 && !controlled) intoImmunity.push(clock(t));
    // Aimed at an enemy hero (the hero itself, not an illusion of it) who did not die in the next 12 seconds.
    const isRealEnemyTarget = target >= 0 && trace.heroes[target].team !== trace.heroes[h].team && targetName === trace.heroes[target].key;
    if (isRealEnemyTarget && !real.some((d) => d[1] === c[3] && d[0] >= t && d[0] - t <= 12)) targetLived.push(clock(t));
    let nwCtx = null;
    if (isRealEnemyTarget) {
      realEnemyTargetedCasts += 1;
      nwCtx = enemyNetWorthContext(target, t, positions);
    }
    // Not aimed at a hero, used where an enemy hero was, and it came to little: its damage reached one enemy hero
    // or none, and no hero it damaged died in the next 12 seconds. A cast with no enemy hero within 1300 that
    // damaged none is travel or farming, not a miss; one whose single target died is a pick-off. Over the
    // ultimates of 32 parsed games, "at most one damaged" alone was 2001 casts: 1010 with nobody near, 348
    // pick-offs, and 643 that are counted here.
    const diedOfIt = [...hit].some((k) => real.some((d) => d[0] >= t && d[0] - t <= 12 && trace.heroes[heroOfName(trace, d[1])]?.key === k));
    // Whether an enemy hero was near is known when a sampled one is within 1300 or the cast damaged one. With
    // neither it is "no" only when the caster and every enemy hero have a position at that second; with a sample
    // missing it is not known, and the cast is counted apart instead of being read as travel or farming.
    const seenNear = positions && trace.heroes.some(o => o.team !== trace.heroes[h].team
      && (positions.distance[o.key] ?? Infinity) <= 1300);
    const near = seenNear || hit.size ? true : enemies == null ? null : false;
    if (damaging && target < 0 && hit.size <= 1 && !diedOfIt) { if (near) cameToLittle.push(clock(t)); else if (near == null) nearNotKnown += 1; }
    const opposing = compare(t);
    return {
      ref: `cast:${trace.heroes[h].key}:${short}:${ci + 1}`, t, clock: clock(t), row: c[4], target: targetName,
      ...(opposing ? { opposing_ult_or_bkb: opposing } : {}),
      target_hp: ts ? { hp: ts.hp, max_hp: ts.max_hp } : null,
      target_spell_immune: target >= 0 && hasImmunityData ? Boolean(during) : null,
      ...(during && during.to != null ? { target_immunity_remaining_s: Math.round(Math.max(0, during.to - t) * 10) / 10 } : {}),
      // What the replay shows this cast did (a stun the log attributes to the caster), whatever the ability is supposed to do.
      target_stunned_seconds: stunned,
      ...(isRealEnemyTarget && stunned !== 0 ? {
        target_follow_up: stun?.bounds ? stunFollowUp(trace, h, target, c[3], t, stun.bounds) : null,
        ...(stun?.bounds ? { positions_from_caster: positions } : {}),
      } : {}),
      ...(stun?.observation ? { stun_observation: stun.observation } : {}),
      ...(controlled ? { target_controlled: controlled } : {}),
      ...(damaging && target >= 0 ? { target_damaged_by_cast: hit.has(trace.heroes[target].key) } : {}),
      ...(soonAfter ? { target_became_immune_dt: Math.round((soonAfter.from - t) * 10) / 10 } : {}),
      me: me ? { hp: me.hp, max_hp: me.max_hp, ...where(me) } : null,
      ...(nwCtx ? { target_net_worth_rank_at_minute: nwCtx.rank, richer_enemies_within_1300: nwCtx.richer } : {}),
      allies_within_1300: allies, enemies_within_1300: enemies,
      ...(damaging ? { enemy_heroes_damaged_within_15s: [...hit] } : {}),
      deaths_within_12s: real.filter((d) => d[0] >= t && d[0] - t <= 12).map((d) => deathRow(trace, d, t, view)),
    };
  });
  let alive = 0; let idle = 0;
  if (learned != null) {
    // Up to the end of the game, not of the samples: post-game seconds are not time the ability sat unused.
    // Skip seconds where the ability is unlearned/dropped (level <= 0, e.g. Rubick stolen or Morphling morphed spells).
    for (let t = Math.max(0, Math.ceil(learned)); t <= gameEnd(trace); t += 1) {
      if (abilityLevel(entry, t) <= 0) continue;
      const s = stateAt(trace, h, t);
      if (!s?.alive) continue;
      alive += 1;
      if (cooldownLeft(entry, t) === 0) idle += 1;
    }
  }
  const myDeaths = real.filter((d) => d[1] === npc).sort((a, b) => a[0] - b[0]);
  const myRawDeaths = (trace.deaths ?? []).filter((d) => d[1] === npc);
  let anyUnobservedControlEnd = false;
  const unusedDeathRow = (d) => {
    const ctrl = deathControlSummary(trace, h, npc, d, myRawDeaths, null, 12);
    if (ctrl.unobservedControlEnd) anyUnobservedControlEnd = true;
    return {
      ref: `death:${trace.heroes[h].key}:${myDeaths.indexOf(d) + 1}`,
      t: d[0],
      clock: clock(d[0]),
      killer: nameOf(trace, d[2]),
      row: d[3],
      spell_blocked_seconds_in_window: ctrl.spellBlockedSec,
      continuous_spell_block_to_death_seconds: ctrl.controlChain.continuous_spell_block_to_death_seconds,
      unblocked_seconds_from_first_damage: ctrl.controlChain.unblocked_seconds_from_first_damage,
    };
  };
  // Peak mana and minimum cost need not occur together. Preserve the
  // historical filter and describe its observation, including unknown mana.
  const readyMeaning = 'deaths_with_it_ready_and_not_cast: off cooldown 0.5s before death, no cast in prior 12s. Unknown mana included. Castability is unconfirmed. Check mana and spell_blocked_seconds_in_window';
  const afford = (d) => { const cost = manaCost(entry, d[0] - 12, d[0]); const mana = mostMana(trace, h, d[0] - 12, d[0]); return cost == null || mana == null || mana >= cost; };
  const passiveOnDeath = DEATH_TRIGGERED_ABILITIES.has(key);
  const triggered = !passiveOnDeath ? null
    : key === 'undying_ceaseless_dirge'
      ? myDeaths.filter((d) => (entry.cd ?? []).some(([from, to, init]) => from >= d[0] - 0.5 && from <= d[0] + 1 && (init ?? (to - from)) >= 300)).map((d) => clock(d[0]))
      : resurrections(trace).filter((r) => r.heroIndex === h && r.by === 'reincarnation').map((r) => clock(r.t));
  const notCastLogged = !passiveOnDeath && rows.length === 0 && isNonCastLogged(trace, npc, key);
  if (notCastLogged) {
    let dmgTotal = 0; const dmgSecs = new Set();
    if (abilityId >= 0) {
      for (const r of trace.damage ?? []) {
        if (r[1] !== npc || r[3] !== abilityId) continue;
        const th = heroOfName(trace, r[2]);
        if (th >= 0 && trace.heroes[th].team !== trace.heroes[h].team) { dmgTotal += r[4]; dmgSecs.add(r[0]); }
      }
    }
    return {
      ref: `audit:${trace.heroes[h].key}:${short}`, ref_scope: 'summary',
      hero: trace.heroes[h].key, ability: key,
      learned_at: learned == null ? null : { t: learned, clock: clock(learned) },
      casts_logged: false,
      casts_total: null, by_target: null,
      casts_on_spell_immune_target: null,
      of_those_target_was_stunned: null,
      casts_where: null,
      seconds_alive_since_learned: alive, seconds_alive_and_ready: idle,
      deaths_with_it_ready_and_not_cast_total: null,
      deaths_with_it_ready_and_not_cast: null,
      damage_to_enemy_heroes_total: dmgTotal,
      damage_to_enemy_heroes_seconds: dmgSecs.size,
      casts: null,
      note: 'This ability is an attack modifier or passive whose uses are not recorded as ability casts in the replay combat log; casts_total and deaths_with_it_ready_and_not_cast are unknown (null), not zero. Use damage_to_enemy_heroes_total to see whether it dealt damage to enemy heroes.',
      gaps: [...gapsFor(trace, ['ability_immunity', 'vision']), { topic: 'ability_casts', reason: 'attack_modifier_or_passive_casts_not_logged_in_combat_log' }],
    };
  }
  const richerSummaryFields = realEnemyTargetedCasts > 0
    ? {
        casts_with_a_richer_enemy_within_1300_total:
          nwGraph && targetNwUnknownCount === 0 && richerPosUnknownCount === 0 ? richerEnemyInRange.length : null,
        ...(nwGraph && (targetNwUnknownCount > 0 || richerPosUnknownCount > 0)
          ? { casts_with_a_richer_enemy_within_1300_observed: richerEnemyInRange.length }
          : {}),
        ...(targetNwUnknownCount > 0 ? { casts_with_target_net_worth_unknown: targetNwUnknownCount } : {}),
        ...(richerPosUnknownCount > 0 ? { casts_with_richer_enemy_position_unknown: richerPosUnknownCount } : {}),
      }
    : {};
  const richerWhereFields = realEnemyTargetedCasts > 0 && nwGraph
    ? { richer_enemy_within_1300: richerEnemyInRange }
    : {};
  const richerGaps = [
    ...(realEnemyTargetedCasts > 0 && !nwGraph
      ? [{ topic: 'target_net_worth', reason: 'no_net_worth_graph_in_trace' }]
      : targetNwUnknownCount > 0
        ? [{ topic: 'target_net_worth', reason: 'net_worth_graph_missing_at_some_cast_minutes', count: targetNwUnknownCount }]
        : []),
    ...(richerPosUnknownCount > 0
      ? [{ topic: 'richer_enemy_positions', reason: 'position_samples_missing_for_some_richer_enemies', count: richerPosUnknownCount }]
      : []),
  ];
  const onImmune = casts.filter(c => c.target_spell_immune);
  const immunityTotals = {
    casts_on_spell_immune_target: unknownImmunity ? null : onImmune.length,
    of_those_target_was_stunned: unknownImmunity || onImmune.some(c =>
      c.target_stunned_seconds == null && !c.stun_observation) ? null
      : onImmune.filter(c => c.target_stunned_seconds > 0 || c.stun_observation?.applied_at != null).length,
  };
  const unstunned = immunityTotals.of_those_target_was_stunned == null ? null : intoImmunity;
  const autoActive = AUTO_TRIGGERED_ACTIVE_ABILITIES.has(key);
  if (autoActive) {
    const autoInfo = cooldownActivations(entry, rows, refresherTimes(trace, npc));
    if (!autoInfo) {
      return {
        ref: `audit:${trace.heroes[h].key}:${short}`, ref_scope: 'summary',
        hero: trace.heroes[h].key, ability: key,
        learned_at: learned == null ? null : { t: learned, clock: clock(learned) },
        casts_total: null,
        manual_casts_total: casts.length,
        auto_triggered_total: null,
        by_target: byTarget,
        ...immunityTotals,
        ...richerSummaryFields,
        casts_where: {
          target_spell_immune_and_not_stunned: unstunned,
          enemy_hero_target_alive_12s_later: targetLived,
          ...richerWhereFields,
          ...(damaging ? { no_hero_target_near_enemies_at_most_one_damaged_and_none_died: cameToLittle } : {}),
        },
        ...(damaging ? { casts_not_known: { enemy_heroes_near: nearNotKnown } } : {}),
        seconds_alive_since_learned: alive,
        seconds_alive_and_ready: null,
        deaths_with_it_ready_and_not_cast_total: null,
        deaths_with_it_ready_and_not_cast: null,
        casts: casts.map((c) => ({ ...c, trigger: 'manual' })),
        note: 'This ability can trigger automatically without emitting a combat-log cast event, and cooldown samples are missing in this trace; auto-triggered activations, total activations, ready time, and unused deaths are unknown (null).',
        gaps: [...gapsFor(trace, ['ability_immunity', 'vision']), ...richerGaps, { topic: 'ability_casts', reason: 'auto_triggered_cooldowns_missing_in_trace' }],
      };
    }
    const autoRows = autoInfo.auto.map((tr) => {
      const { me, allies, enemies } = nearby(trace, h, tr.t, 1300);
      const meKnown = Boolean(me && me.x != null && me.y != null);
      const alliesKnown = meKnown && trace.heroes.every((o, j) => j === h || o.team !== trace.heroes[h].team || heroNearKnown(trace, j, tr.t));
      const enemiesKnown = meKnown && trace.heroes.every((o, j) => o.team === trace.heroes[h].team || heroNearKnown(trace, j, tr.t));
      return {
        ref: '', t: tr.t, clock: tr.clock, row: null, trigger: 'auto',
        target: null, target_hp: null, target_spell_immune: null, target_stunned_seconds: null,
        me: me && meKnown ? { hp: me.hp, max_hp: me.max_hp, ...where(me) } : null,
        allies_within_1300: alliesKnown ? allies.map((a) => a.hero) : null,
        enemies_within_1300: enemiesKnown ? enemies.map((e) => e.hero) : null,
        deaths_within_12s: real.filter((d) => d[0] >= tr.t && d[0] - tr.t <= 12).map((d) => deathRow(trace, d, tr.t, view)),
      };
    });
    const autoProximityMissing = autoRows.some((r) => r.allies_within_1300 == null || r.enemies_within_1300 == null);
    const combined = [
      ...casts.map((c) => ({ ...c, trigger: 'manual' })),
      ...autoRows,
    ].sort((a, b) => a.t - b.t || (a.row ?? Infinity) - (b.row ?? Infinity))
      .map((c, idx) => ({ ...c, ref: `cast:${trace.heroes[h].key}:${short}:${idx + 1}` }));
    const unusedAuto = myDeaths.filter((d) => abilityLevel(entry, d[0]) > 0
      && cooldownLeft(entry, d[0] - 0.5) === 0
      && !combined.some((c) => c.t >= d[0] - 12 && c.t <= d[0] + 0.5)
      && !autoInfo.allStarts.some((st) => st.t >= d[0] - 12 && st.t <= d[0] + 0.5)).filter(afford);
    const unusedAutoRows = unusedAuto.map(unusedDeathRow);
    return {
      ref: `audit:${trace.heroes[h].key}:${short}`, ref_scope: 'summary',
      hero: trace.heroes[h].key, ability: key,
      learned_at: learned == null ? null : { t: learned, clock: clock(learned) },
      casts_total: combined.length,
      manual_casts_total: casts.length,
      auto_triggered_total: autoRows.length,
      by_target: byTarget,
      ...immunityTotals,
      ...richerSummaryFields,
      casts_where: {
        target_spell_immune_and_not_stunned: unstunned,
        enemy_hero_target_alive_12s_later: targetLived,
        ...richerWhereFields,
        ...(damaging ? { no_hero_target_near_enemies_at_most_one_damaged_and_none_died: cameToLittle } : {}),
      },
      ...(damaging ? { casts_not_known: { enemy_heroes_near: nearNotKnown } } : {}),
      seconds_alive_since_learned: alive, seconds_alive_and_ready: idle,
      deaths_with_it_ready_and_not_cast_total: unusedAutoRows.length,
      deaths_with_it_ready_and_not_cast: unusedAutoRows,
      casts: combined,
      note: 'Includes both manual casts (trigger: "manual", from combat log) and automatic activations (trigger: "auto", detected from ability cooldown starts, which emit no combat-log cast event). ' + readyMeaning + '.',
      gaps: [
        ...gapsFor(trace, ['ability_immunity', 'vision']),
        ...richerGaps,
        ...(autoProximityMissing ? [{ topic: 'hero_positions', reason: 'position_samples_missing_around_auto_trigger' }] : []),
        ...(anyUnobservedControlEnd ? [{ topic: 'control_intervals', reason: 'unobserved_control_end_in_death_window' }] : []),
      ],
    };
  }

  const readinessKnown = Array.isArray(entry.cd) && Array.isArray(entry.levels);
  const unused = passiveOnDeath || !readinessKnown ? [] : myDeaths.filter((d) => abilityLevel(entry, d[0]) > 0 && cooldownLeft(entry, d[0] - 0.5) === 0 && !rows.some((c) => d[0] - c[0] >= 0 && d[0] - c[0] <= 12)).filter(afford);
  const unusedRows = unused.map(unusedDeathRow);
  return {
    ref: `audit:${trace.heroes[h].key}:${short}`, ref_scope: 'summary',
    hero: trace.heroes[h].key, ability: key,
    learned_at: learned == null ? null : { t: learned, clock: clock(learned) },
    casts_total: casts.length, by_target: byTarget,
    ...(triggered ? { triggered_on_death_total: triggered.length, triggered_on_death: triggered } : {}),
    ...immunityTotals,
    ...richerSummaryFields,
    casts_where: {
      target_spell_immune_and_not_stunned: unstunned,
      enemy_hero_target_alive_12s_later: targetLived,
      ...richerWhereFields,
      // Only for an ability that shows in the damage log at all: otherwise "damaged nobody" says nothing.
      ...(damaging ? { no_hero_target_near_enemies_at_most_one_damaged_and_none_died: cameToLittle } : {}),
    },
    // Casts the list above could neither include nor rule out: no enemy hero damaged, and a position missing at
    // that second, so whether one was near is not known. The count is at least the list, at most the list plus these.
    ...(damaging ? { casts_not_known: { enemy_heroes_near: nearNotKnown } } : {}),
    seconds_alive_since_learned: Array.isArray(entry.levels) ? alive : null,
    seconds_alive_and_ready: readinessKnown ? idle : null,
    deaths_with_it_ready_and_not_cast_total: readinessKnown ? unusedRows.length : null,
    deaths_with_it_ready_and_not_cast: readinessKnown ? unusedRows : null,
    ready_unused_deaths_by_killer: readinessKnown ? unusedDeathsByKiller(trace, h, entry, unusedRows) : null,
    immunity_window_examples: immunityExamples(trace, h, key, onImmune, ctx),
    ...(casts.some(c => c.opposing_ult_or_bkb) ? { timing: 'Up to six closest opposing ultimate or BKB commands within 12s of each cast. Timing alone cannot show proximity, hits, immunity or cause. Missing comparisons are unknown.' } : {}),
    casts,
    note: 'casts_where lists neutral outcome filters, not mistake counts: peeling, zoning, forcing BKB, or stopping TP do not require killing the target within 12 s, and richer_enemy_within_1300 reports who was within 1300 by minute net-worth rank (not reachability or target priority). ' + readyMeaning + ' (e.g. stun chains or Legion Commander Duel).',
    gaps: [
      ...gapsFor(trace, ['ability_immunity', 'vision']),
      ...richerGaps,
      ...(!readinessKnown ? [{ topic: 'ability_readiness', reason: 'level_or_cooldown_samples_missing' }] : []),
      ...(anyUnobservedControlEnd ? [{ topic: 'control_intervals', reason: 'unobserved_control_end_in_death_window' }] : []),
    ],
  };
}

export function immunityWindows(trace, args = {}, ctx = {}) {
  const view = viewer(trace, ctx);
  const team = args.team === 'radiant' ? 2
    : args.team === 'dire' ? 3
      : view && args.team === 'my_team' ? view.team
        : view && args.team === 'enemy' ? (view.team === 2 ? 3 : 2)
          : null;
  const only = args.hero == null ? -1 : heroIndex(trace, args.hero);
  if (args.hero != null && only < 0) return fail('unknown_hero', { heroes: heroKeys(trace) });
  let watch = null;
  if (args.watch_hero != null) {
    const w = needHero(trace, args.watch_hero);
    if (w.err) return w.err;
    const key = resolveAbility(trace, w.h, args.watch_ability);
    if (!key) return fail('unknown_ability', { abilities: Object.keys(trace.abilities[w.h]) });
    watch = { ...w, key, entry: trace.abilities[w.h][key], id: nameId(trace, key) };
  }
  const nth = new Map();
  /** @type {any[]} */
  const windows = immunityIntervals(trace).map((w) => { const n = (nth.get(w.hero) ?? 0) + 1; nth.set(w.hero, n); return { ...w, n }; }).filter((w) => (only < 0 || w.hero === only) && (team == null || trace.heroes[w.hero].team === team)).map((w) => {
    // A window looked at while watching an ability says so in its ref (the watched state is part of the record).
    const watched = watch ? `:${trace.heroes[watch.h].key}-${watch.key.startsWith(`${trace.heroes[watch.h].key}_`) ? watch.key.slice(trace.heroes[watch.h].key.length + 1) : watch.key}` : '';
    const row = {
      ref: `immune:${trace.heroes[w.hero].key}:${w.n}${watched}`,
      hero: trace.heroes[w.hero].key,
      ...(view ? sideOf(view, trace, w.hero) : { team: TEAM[trace.heroes[w.hero].team] }),
      modifier: w.modifier.replace(/^modifier_/, ''),
      from: w.from,
      clock: clock(w.from),
      to: w.to,
      seconds: w.to == null ? null : Math.round((w.to - w.from) * 10) / 10,
    };
    if (!watch) return row;
    const s = stateAt(trace, watch.h, w.from);
    const left = cooldownLeft(watch.entry, w.from);
    // The window is [from, to): the same reading ability_audit uses, so a cast in the tenth of a second the
    // immunity was removed is after it in both. No logged removal: open until the game ends.
    const during = (t) => t >= w.from && (w.to == null ? t <= gameEnd(trace) : t < w.to);
    const target = nameId(trace, trace.heroes[w.hero].npc);
    const last = trace.casts.filter((c) => c[1] === watch.npc && c[2] === watch.id && c[0] <= w.from).at(-1);
    return {
      ...row,
      watched: {
        state: !Array.isArray(watch.entry?.levels) ? 'unknown' : abilityLevel(watch.entry, w.from) === 0 ? 'not_learned' : !s ? 'unknown' : !s.alive ? 'dead' : left == null ? 'unknown' : left > 0 ? 'on_cooldown' : 'ready',
        ...(left != null && left > 0 ? { cooldown_left: left } : {}),
        ...(last ? { last_cast: { t: last[0], clock: clock(last[0]), target: nameOf(trace, last[3]), seconds_before: Math.round((w.from - last[0]) * 10) / 10 } } : {}),
        // During means during: a cast seconds before the window opened was spent before the immunity, not into it.
        cast_on_this_hero_during: trace.casts.filter((c) => c[1] === watch.npc && c[2] === watch.id && c[3] === target && during(c[0])).map((c) => ({ t: c[0], clock: clock(c[0]), row: c[4] })),
        cast_on_this_hero_in_the_3s_before: trace.casts.filter((c) => c[1] === watch.npc && c[2] === watch.id && c[3] === target && c[0] >= w.from - 3 && c[0] < w.from).map((c) => ({ t: c[0], clock: clock(c[0]), seconds_before: Math.round((w.from - c[0]) * 10) / 10, row: c[4] })),
        distance: s && stateAt(trace, w.hero, w.from) ? dist(s, stateAt(trace, w.hero, w.from)) : null,
      },
    };
  });
  const states = {};
  if (watch) for (const w of windows) states[w.watched.state] = (states[w.watched.state] ?? 0) + 1;
  const refTeam = args.team === 'my_team' || args.team === 'enemy' || args.team === 'radiant' || args.team === 'dire'
    ? args.team
    : null;
  return {
    ...(watch ? { watching: { hero: trace.heroes[watch.h].key, ability: watch.key }, watched_state_when_window_opened: states, windows_with_a_cast_on_the_immune_hero: windows.filter((w) => w.watched.cast_on_this_hero_during.length).length } : {}),
    // What was watched is part of what the totals say: it is in the ref, so the same answer can be shown again.
    ref: `immunity:${only >= 0 ? trace.heroes[only].key : refTeam ?? 'all'}${watch ? `:${trace.heroes[watch.h].key}:${watch.key.startsWith(`${trace.heroes[watch.h].key}_`) ? watch.key.slice(trace.heroes[watch.h].key.length + 1) : watch.key}` : ''}`, ref_scope: 'summary',
    windows_total: windows.length, windows, gaps: gapsFor(trace, ['ability_immunity']),
  };
}
