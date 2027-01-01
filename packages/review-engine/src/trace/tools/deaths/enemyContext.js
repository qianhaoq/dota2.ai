/**
 * Enemy context around a death: ultimates absorbed, nearby fights/objectives, attacker arrival,
 * active buffs/smokes/runes, unused defensive items, and attacker item uses.
 */
import { heroByKey } from "../../../staticHeroes.js";
import { ENGAGE_LEAD } from "../../state.js";
import { abilityLevel, clock, cooldownLeft, dist, heldAt, heroIndex, heroOfName, manaCost, nameId, nameOf, region, stateAt, unit } from "../../query.js";
import { GENERIC_MAP_ABILITIES, KEY_COMBAT_ITEMS, NOISE_ITEMS, OBJECTIVE, buildingTeam, castable, heroNearKnown } from "../shared.js";
import {
  BLINK_ITEMS,
  CREEP_CONTROL_HEROES,
  CREEP_CONTROL_ITEMS,
  DEFENSIVE_OR_MOBILITY_ITEMS,
  KNOWN_ITEM_MODIFIER,
  ULT_MODIFIER_ALIASES,
  round1,
} from "./controlChain.js";
import { heroAlivePosAt } from "./movement.js";

export function enemyCouldControlCreep(trace, myTeam, t) {
  if (!Array.isArray(trace.items)) return true;
  for (let eh = 0; eh < trace.heroes.length; eh += 1) {
    if (trace.heroes[eh].team === myTeam) continue;
    const key = trace.heroes[eh].key;
    if (CREEP_CONTROL_HEROES.has(key)) return true;
    const inv = trace.items[eh];
    if (!inv || typeof inv !== 'object') return true;
    // Lone Druid's Spirit Bear can carry Dominator; require purchases array to rule it out when enemy has Lone Druid.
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
  }
  return false;
}

export function matchesAbilityModifier(mn, ability, slugPrefix, internalPrefix) {
  if (typeof mn !== 'string') return false;
  const shortAb = ability.startsWith(slugPrefix) ? ability.slice(slugPrefix.length) : ability.startsWith(internalPrefix) ? ability.slice(internalPrefix.length) : ability;
  if (mn.includes(ability) || (shortAb.length >= 5 && mn.includes(shortAb))) return true;
  const normMn = mn.replace(/_/g, '');
  const normAb = ability.replace(/_/g, '');
  const normShort = shortAb.replace(/_/g, '');
  if (normMn.includes(normAb) || (normShort.length >= 5 && normMn.includes(normShort))) return true;
  const aliases = ULT_MODIFIER_ALIASES[ability];
  return Array.isArray(aliases) && aliases.some((a) => mn.includes(a));
}

export function enemyUltimatesAbsorbed(trace, h, npc, from, t, ultimatesOf, ultimateOf) {
  const listFor = typeof ultimatesOf === 'function'
    ? (k) => { const res = ultimatesOf(k); return Array.isArray(res) ? res.filter(Boolean) : res ? [res] : []; }
    : typeof ultimateOf === 'function'
      ? (k) => { const res = ultimateOf(k); return Array.isArray(res) ? res.filter(Boolean) : res ? [res] : []; }
      : null;
  if (!listFor || !Array.isArray(trace.casts) || !Array.isArray(trace.damage) || !Array.isArray(trace.modifiers)) return null;
  const myTeam = trace.heroes[h].team;
  const debuffsOnMe = trace.modifiers.filter((m) => m[1] === npc && m[4] === 1 && (m[6] === 't' || m[6] === 'r' || m[6] === 's') && m[0] >= from && m[0] <= t + 0.05);
  const out = [];
  let unknown = false;
  const accountedMods = new Set();
  const enemyInfos = [];
  const allMatchUlts = new Map();
  for (const hr of trace.heroes) {
    const k = hr.key;
    for (const u of listFor(k)) {
      if (!allMatchUlts.has(u)) {
        allMatchUlts.set(u, { slugPrefix: `${k}_`, internalPrefix: `${heroByKey(k)?.internalSlug ?? k}_` });
      }
    }
  }
  for (let eh = 0; eh < trace.heroes.length; eh += 1) {
    if (trace.heroes[eh].team === myTeam) continue;
    const key = trace.heroes[eh].key;
    const baseUlts = listFor(key);
    const enpc = nameId(trace, trace.heroes[eh].npc);
    const abMap = trace.abilities?.[eh];
    const extraUlts = [];
    if (key === 'rubick' || key === 'morphling') {
      for (const cand of allMatchUlts.keys()) {
        if (baseUlts.includes(cand)) continue;
        const cid = nameId(trace, cand);
        const inMap = Boolean(abMap?.[cand]);
        const castByEnemy = cid >= 0 && trace.casts.some((c) => c[1] === enpc && c[2] === cid);
        if (inMap || castByEnemy) extraUlts.push(cand);
      }
    }
    const ults = [...baseUlts, ...extraUlts];
    if (!ults.length) continue;
    const slugPrefix = `${key}_`;
    const internalPrefix = `${heroByKey(key)?.internalSlug ?? key}_`;
    const matchedUlts = new Set();
    let anyUnmatchedUltActive = false;
    const abilityStateMissing = !abMap || Object.keys(abMap).length === 0;
    for (const ult of ults) {
      const prefixes = allMatchUlts.get(ult) ?? { slugPrefix, internalPrefix };
      const ultId = nameId(trace, ult);
      const hitByCast = ultId >= 0 && trace.casts.some((c) => c[1] === enpc && c[2] === ultId && c[3] === npc && c[0] >= from && c[0] <= t + 0.05);
      const hitByDmg = !hitByCast && ultId >= 0 && trace.damage.some((r) => r[1] === enpc && r[2] === npc && r[3] === ultId && r[0] >= Math.floor(from) && r[0] <= t);
      const matchingMods = debuffsOnMe.filter((m) => {
        const casterHero = heroOfName(trace, m[3]);
        if (casterHero >= 0 && m[3] !== enpc) return false;
        return matchesAbilityModifier(trace.names?.[m[2]], ult, prefixes.slugPrefix, prefixes.internalPrefix);
      });
      for (const m of matchingMods) accountedMods.add(m);
      if (hitByCast || hitByDmg || matchingMods.length > 0) {
        out.push({ hero: key, ability: ult });
        matchedUlts.add(ult);
      } else {
        const castRecently = ultId >= 0 && trace.casts.some((c) => c[1] === enpc && c[2] === ultId && c[0] >= from - 15 && c[0] <= t + 0.05);
        const cdRecently = Boolean(abMap?.[ult]?.cd?.some(([a]) => a >= from - 15 && a <= t + 0.05));
        if (castRecently || cdRecently || abilityStateMissing) anyUnmatchedUltActive = true;
      }
    }
    const nonUlts = new Set(Object.keys(abMap ?? {}).filter((a) => !ults.includes(a)));
    for (const c of trace.casts) {
      if (c[1] === enpc) {
        const cn = trace.names?.[c[2]];
        if (typeof cn === 'string' && !ults.includes(cn)) nonUlts.add(cn);
      }
    }
    enemyInfos.push({ eh, key, enpc, ults, matchedUlts, anyUnmatchedUltActive, nonUlts: [...nonUlts], slugPrefix, internalPrefix });
  }
  // Preserve uncertainty when an enemy's unmatched ultimate was cast/went on cooldown (or ability state is absent)
  // and a debuff modifier on the player cannot be exhaustively classified as a non-ultimate or item (Codex P1 on #464).
  for (const info of enemyInfos) {
    if (!info.anyUnmatchedUltActive) continue;
    for (const m of debuffsOnMe) {
      if (accountedMods.has(m) || m[3] !== info.enpc) continue;
      const mn = trace.names?.[m[2]];
      if (typeof mn !== 'string') { unknown = true; continue; }
      if (KNOWN_ITEM_MODIFIER.test(mn)) continue;
      if (info.nonUlts.some((ab) => matchesAbilityModifier(mn, ab, info.slugPrefix, info.internalPrefix))) continue;
      unknown = true;
    }
  }
  // Also preserve uncertainty if an enemy cast/triggered an unmatched ultimate and an unclassified non-hero/unknown-caster debuff landed.
  if (!unknown && enemyInfos.some((info) => info.anyUnmatchedUltActive)) {
    for (const m of debuffsOnMe) {
      if (accountedMods.has(m) || heroOfName(trace, m[3]) >= 0) continue;
      const casterName = trace.names?.[m[3]];
      if (typeof casterName === 'string' && /^npc_dota_neutral_/.test(casterName)) continue;
      const mn = trace.names?.[m[2]];
      if (typeof mn === 'string' && KNOWN_ITEM_MODIFIER.test(mn)) continue;
      const knownNonUlt = typeof mn === 'string' && enemyInfos.some((info) => info.nonUlts.some((ab) => matchesAbilityModifier(mn, ab, info.slugPrefix, info.internalPrefix)));
      if (!knownNonUlt) { unknown = true; break; }
    }
  }
  return unknown ? null : out;
}

export function nearbyFightFor(trace, h, d, t, atPos, fightInfos, inAFight, traceEnd) {
  const myTeam = trace.heroes[h].team;
  const format = (fi, relation, distance) => {
    let myLost = 0; let enemyLost = 0;
    for (const fd of fi.f.deaths) {
      const v = heroOfName(trace, fd[1]);
      if (v >= 0) { if (trace.heroes[v].team === myTeam) myLost += 1; else enemyLost += 1; }
    }
    return {
      ref: fi.ref,
      clock: `${clock(fi.f.from)}–${clock(fi.f.to)}`,
      engaged_at: clock(fi.part.engaged_at),
      relation,
      seconds_to_engaged: Math.round((fi.part.engaged_at - t) * 10) / 10,
      distance,
      my_team_deaths: myLost,
      enemy_deaths: enemyLost,
    };
  };
  // Measure proximity against actual death positions of a fight (never its averaged centroid, which can land in
  // empty map center when two distant skirmishes happen in the same 15 s window; Codex P1 on #464).
  const closestDeathDist = (fi, exclude) => {
    const spots = fi.f.deaths.filter((o) => o !== exclude).map((o) => {
      const v = heroOfName(trace, o[1]);
      return v >= 0 ? stateAt(trace, v, o[0] - 1) : null;
    });
    const known = spots.filter(Boolean);
    return {
      min: known.length ? Math.min(...known.map((p) => dist(atPos, p))) : null,
      anyMissing: spots.some((p) => !p),
    };
  };
  const own = fightInfos.find((fi) => fi.f.deaths.includes(d));
  if (own) {
    if (!atPos) return null;
    const { min, anyMissing } = closestDeathDist(own, d);
    if (min != null && min <= 3000) {
      return format(own, inAFight === true ? 'in_fight' : 'during_fight', min);
    }
    if (anyMissing) return null;
    // Far (>3000) from every other death in this temporal group: not near this fight.
  }
  // No engagement can predate the first damage bucket fightParticipation reads.
  const candidates = fightInfos.filter((fi) => fi !== own && t <= fi.f.to + 15
    && t >= Math.floor(fi.f.from - ENGAGE_LEAD) - 30 && t >= fi.part.engaged_at - 30);
  if (!candidates.length) return traceEnd == null || t + 30 > traceEnd ? null : false;
  if (!atPos) return null;
  let anyMissing = false;
  const near = [];
  for (const fi of candidates) {
    const { min, anyMissing: miss } = closestDeathDist(fi, null);
    if (min != null && min <= 3000) near.push({ fi, min });
    else if (miss) anyMissing = true;
  }
  near.sort((a, b) => Math.abs(a.fi.part.engaged_at - t) - Math.abs(b.fi.part.engaged_at - t));
  if (near.length) {
    const { fi: best, min } = near[0];
    const rel = t < best.part.engaged_at ? 'before_fight' : t <= best.f.to ? 'during_fight' : 'after_fight';
    return format(best, rel, min);
  }
  if (anyMissing || traceEnd == null || t + 30 > traceEnd) return null;
  return false;
}

export function nearbyObjectiveFor(trace, h, t, atPos, allSieges, traceEnd) {
  let unknown = false;
  const myTeam = trace.heroes[h].team;
  // Roshan activity within [-10, +20] s and 2500 units. Older traces without Roshan logs cannot rule out Roshan
  // (Codex P1 on #464): mark unknown so absence of a building match returns null rather than false.
  const hasRoshanKills = Array.isArray(trace.roshan_kills);
  const hasRoshanDamage = Array.isArray(trace.roshan_damage);
  if (!hasRoshanKills && !hasRoshanDamage) unknown = true;
  const roshKills = hasRoshanKills ? trace.roshan_kills.filter((r) => r[0] >= t - 10 && r[0] <= t + 20) : [];
  const roshDmg = hasRoshanDamage ? trace.roshan_damage.filter((r) => r[0] >= Math.floor(t - 10) && r[0] <= Math.ceil(t + 20)) : [];
  if (roshKills.length || roshDmg.length) {
    if (!atPos) unknown = true;
    else {
      const hitNear = roshDmg.find((r) => {
        const ah = heroOfName(trace, r[1]);
        const pos = ah >= 0 ? stateAt(trace, ah, r[0]) : null;
        if (ah >= 0 && !pos) unknown = true;
        return pos && dist(atPos, pos) <= 2500;
      });
      const killNear = roshKills.find((r) => {
        const ah = heroOfName(trace, r[1]);
        const pos = ah >= 0 ? stateAt(trace, ah, r[0]) : null;
        if (ah >= 0 && !pos) unknown = true;
        return pos && dist(atPos, pos) <= 2500;
      });
      if (killNear || hitNear) {
        const refT = killNear ? killNear[0] : hitNear[0];
        return { kind: 'roshan', ...(killNear ? { killed_at: clock(killNear[0]) } : {}), dt: Math.round((refT - t) * 10) / 10 };
      }
    }
  }
  // Objective building activity (sieges or building damage) within [-10, +20] s and 2500 units.
  if (!Array.isArray(trace.damage)) return null;
  const candSieges = allSieges.filter((s) => s.from <= t + 20 && (s.fell_at ?? s.to) >= t - 10);
  for (const s of candSieges) {
    if (!atPos || !s.spot) { unknown = true; continue; }
    if (dist(atPos, s.spot) <= 2500) {
      return {
        kind: 'building',
        building: unit(s.name),
        side: s.owner === myTeam ? 'my_team' : 'enemy',
        ...(s.fell_at != null ? { fell_at: clock(s.fell_at), dt: Math.round((s.fell_at - t) * 10) / 10 } : { dt: Math.round((s.from - t) * 10) / 10 }),
      };
    }
  }
  // Single/few hero hits on an objective building in [-10, +20] s (not big enough for a siege).
  for (const [sec, a, target] of trace.damage) {
    if (sec < Math.floor(t - 10) || sec > Math.ceil(t + 20)) continue;
    const bName = trace.names?.[target];
    if (!bName || !OBJECTIVE.test(bName)) continue;
    const owner = buildingTeam(bName);
    const ah = heroOfName(trace, a);
    if (!owner || ah < 0 || trace.heroes[ah].team === owner) continue;
    if (!atPos) { unknown = true; continue; }
    const hPos = stateAt(trace, ah, sec);
    if (!hPos) { unknown = true; continue; }
    if (dist(atPos, hPos) <= 2500) {
      const fell = (trace.buildings ?? []).find((b) => b[1] === target && b[0] >= t - 10 && b[0] <= t + 20);
      return {
        kind: 'building',
        building: unit(bName),
        side: owner === myTeam ? 'my_team' : 'enemy',
        ...(fell ? { fell_at: clock(fell[0]), dt: Math.round((fell[0] - t) * 10) / 10 } : { dt: Math.round((sec - t) * 10) / 10 }),
      };
    }
  }
  // If fewer than 20 s of trace remain after the death, absence of an observed objective cannot establish false (Codex P1 on #464).
  return unknown || traceEnd == null || t + 20 > traceEnd ? null : false;
}

/**
 * Status of enemy heroes alive within 2200 at the start of a death window (`from`):
 * their HP%, mana, level, ready / no-mana / on-cooldown castable hero abilities, and held key combat items.
 * Returns null when the player's own position is unknown at `from` or any enemy hero's position is unknown at `from`.
 */
export function enemyContextAtWindowStart(trace, h, from, snap0) {
  if (snap0?.me == null || !heroNearKnown(trace, h, from)) return null;
  const myTeam = trace.heroes[h].team;
  const allEnemiesKnown = trace.heroes.every((o, j) => o.team === myTeam || heroNearKnown(trace, j, from));
  if (!allEnemiesKnown) return null;
  return (snap0.enemies ?? []).map((en) => {
    const ei = heroIndex(trace, en.hero);
    const enpc = ei >= 0 ? nameId(trace, trace.heroes[ei].npc) : -1;
    const abMap = ei >= 0 ? trace.abilities?.[ei] : null;
    let readyAbilities = null;
    let noManaAbilities = null;
    let onCooldownAbilities = null;
    const unknownManaAbilities = [];
    if (abMap && typeof abMap === 'object' && Object.keys(abMap).length > 0) {
      const canEnemy = castable(trace, ei, enpc);
      readyAbilities = [];
      noManaAbilities = [];
      onCooldownAbilities = [];
      let abilityDataIncomplete = false;
      for (const [k, e] of Object.entries(abMap)) {
        if (!canEnemy.has(k) || GENERIC_MAP_ABILITIES.has(k) || k.startsWith('plus_') || k.startsWith('seasonal_')) continue;
        // Missing level or cooldown arrays leave readiness unknown — never treat missing cd as 0 (ready).
        if (!Array.isArray(e?.levels)) { abilityDataIncomplete = true; break; }
        if (abilityLevel(e, from) <= 0) continue;
        if (!Array.isArray(e?.cd)) { abilityDataIncomplete = true; break; }
        const cdLeft = cooldownLeft(e, from);
        if (cdLeft == null) { abilityDataIncomplete = true; break; }
        if (cdLeft > 0) {
          onCooldownAbilities.push({ ability: k, cooldown_left: cdLeft });
        } else {
          const rawCost = manaCost(e, from);
          const cost = rawCost ?? (en.mana != null && typeof e.mana === 'number' && en.mana >= e.mana ? e.mana : null);
          if (cost === 0) {
            readyAbilities.push(k);
          } else if (cost != null && en.mana != null) {
            if (en.mana >= cost) readyAbilities.push(k);
            else noManaAbilities.push(k);
          } else {
            unknownManaAbilities.push(k);
          }
        }
      }
      if (abilityDataIncomplete) {
        readyAbilities = null;
        noManaAbilities = null;
        onCooldownAbilities = null;
        unknownManaAbilities.length = 0;
      }
    }
    const inv = ei >= 0 ? trace.items?.[ei] : null;
    let keyItems = null;
    if (inv && typeof inv === 'object') {
      keyItems = [];
      let itemHeldIncomplete = false;
      for (const [k, e] of Object.entries(inv)) {
        const short = k.replace(/^item_/, '');
        if (!KEY_COMBAT_ITEMS.has(short)) continue;
        if (!Array.isArray(e?.held)) { itemHeldIncomplete = true; break; }
        if (!heldAt(e, from)) continue;
        if (!Array.isArray(e?.cd)) {
          keyItems.push({ item: short, ready: null });
          continue;
        }
        const cdLeft = cooldownLeft(e, from);
        keyItems.push({ item: short, ready: cdLeft == null ? null : cdLeft === 0, ...(cdLeft != null && cdLeft > 0 ? { cooldown_left: cdLeft } : {}) });
      }
      if (itemHeldIncomplete) keyItems = null;
    }
    return {
      hero: en.hero,
      dist: en.dist,
      hp_pct: en.hp_pct,
      mana: en.mana,
      level: en.level,
      ready_abilities: readyAbilities,
      no_mana_abilities: noManaAbilities,
      on_cooldown_abilities: onCooldownAbilities,
      ...(unknownManaAbilities.length ? { unknown_mana_abilities: unknownManaAbilities } : {}),
      key_items: keyItems,
    };
  });
}

/**
 * Whether enemy attacker `ai` (absent or dead at `from`) has an observed living arrival within 2200 of `me`
 * during `(from, t]`. Returns `'arrived'`, `'never_arrived'` (e.g. lingering DoT while dead, or remote global
 * spell without approaching), or `null` when missing samples prevent ruling out arrival.
 */
export function attackerArrivedInWindow(trace, h, ai, from, t) {
  const startSec = Math.floor(from) + 1;
  const endSec = Math.floor(t);
  let sawUnknown = false;
  for (let sec = startSec; sec <= endSec; sec += 1) {
    const k = sec - trace.t0;
    if (k < 0 || k >= trace.n) { sawUnknown = true; continue; }
    const myAlive = trace.states?.[h]?.alive?.[k];
    const attAlive = trace.states?.[ai]?.alive?.[k];
    if (myAlive == null || attAlive == null) { sawUnknown = true; continue; }
    if (myAlive === 0 || attAlive === 0) continue;
    const mx = trace.states[h].x?.[k]; const my = trace.states[h].y?.[k];
    const ax = trace.states[ai].x?.[k]; const ay = trace.states[ai].y?.[k];
    if (mx == null || my == null || ax == null || ay == null) { sawUnknown = true; continue; }
    if (dist({ x: mx, y: my }, { x: ax, y: ay }) <= 2200) return 'arrived';
  }
  return sawUnknown ? null : 'never_arrived';
}

/**
 * Enemy attackers who dealt hero damage during `[from, t]`, were NOT alive within 2200 of `me` at `from`,
 * and actually arrived within 2200 of `me` while alive during `(from, t]`.
 * Excludes dead lingering-DoT sources and remote global spells that never approached.
 * Returns null if damage log is missing, `me`'s position at `from` is unknown, any attacker's state at `from`
 * is unknown, or missing mid-window samples prevent ruling out arrival.
 */
export function attackersArrivedAfterWindowStart(trace, h, from, t, snap0, attackers, hasDamageLog) {
  if (!hasDamageLog || snap0?.me == null || !heroNearKnown(trace, h, from)) return null;
  const meStart = stateAt(trace, h, from);
  if (!meStart) return null;
  const nearKeys = new Set((snap0.enemies ?? []).map((e) => e.hero));
  const arrived = [];
  for (const ai of [...attackers].sort((a, b) => a - b)) {
    // Check raw alive/position validity via heroNearKnown: stateAt maps null alive to false,
    // which must stay unknown (null) rather than being reported as dead at window start.
    if (!heroNearKnown(trace, ai, from)) return null;
    const heroKey = trace.heroes[ai].key;
    if (nearKeys.has(heroKey)) continue;
    const st = stateAt(trace, ai, from);
    const rawAlive = st
      ? trace.states?.[ai]?.alive?.[st.t - trace.t0]
      : trace.states?.[ai]?.alive?.[Math.round(from) - trace.t0];
    let entry = null;
    if (rawAlive === 0) {
      entry = { hero: heroKey, alive_at_window_start: false };
    } else if (rawAlive === 1 && st && st.x != null && st.y != null) {
      const d = dist(meStart, st);
      if (d > 2200) entry = { hero: heroKey, dist_at_window_start: d, place_at_window_start: region(st.x, st.y) };
    } else {
      return null;
    }
    if (!entry) continue;
    const status = attackerArrivedInWindow(trace, h, ai, from, t);
    if (status === null) return null;
    if (status === 'arrived') arrived.push(entry);
  }
  return arrived;
}

/**
 * Smokes of Deceit and power runes active on enemy attackers overlapping `[from, t]`.
 * Returns null if damage log is missing or neither `trace.smokes` nor `trace.runes` is in the trace.
 */
export function enemyActiveBuffsInWindow(trace, from, t, attackers, hasDamageLog) {
  if (!hasDamageLog) return null;
  const hasSmokes = Array.isArray(trace.smokes);
  const hasRunes = Array.isArray(trace.runes);
  if (!hasSmokes && !hasRunes) return null;
  const smokes = hasSmokes
    ? trace.smokes
      .filter((s) => attackers.has(heroOfName(trace, s[1])) && s[0] <= t && (s[3] == null || s[3] >= from))
      .map((s) => ({ hero: nameOf(trace, s[1]), by: nameOf(trace, s[2]), from: clock(s[0]), until: s[3] == null ? null : clock(s[3]) }))
    : null;
  const runes = hasRunes
    ? trace.runes
      .filter((r) => attackers.has(heroOfName(trace, r[1])) && r[0] <= t && (r[3] == null || r[3] >= from))
      .map((r) => ({ hero: nameOf(trace, r[1]), rune: r[2], from: clock(r[0]), until: r[3] == null ? null : clock(r[3]) }))
    : null;
  return { smokes, runes };
}

/**
 * Manually activatable defensive / save / mobility items held by hero `h` at `from` with
 * `cooldown_left === 0` and not used in `[from, t]`. Returns `null` when inventory or `item_uses`
 * is missing or any tracked item lacks `held`/`cd` arrays (`unknown is not false`).
 * Blink variants include `damage_disabled_possible: true` whenever enemy hero damage occurred (or is unknown).
 */
export function readyDefensiveItemsNotUsed(trace, h, from, hasItems, myItemUses, hasDamageLog, enemyDamageSecs) {
  if (!hasItems || !Array.isArray(trace.item_uses) || !Array.isArray(myItemUses)) return null;
  const used = new Set(myItemUses.map((u) => u.item));
  const tookEnemyDamage = !hasDamageLog || enemyDamageSecs.length > 0;
  const out = [];
  for (const [k, e] of Object.entries(trace.items[h])) {
    const short = k.replace(/^item_/, '');
    if (!DEFENSIVE_OR_MOBILITY_ITEMS.has(short)) continue;
    if (!Array.isArray(e?.held) || !Array.isArray(e?.cd)) return null;
    if (!heldAt(e, from)) continue;
    if (cooldownLeft(e, from) !== 0) continue;
    if (used.has(short)) continue;
    out.push({
      item: short,
      ...(BLINK_ITEMS.has(short) && tookEnemyDamage ? { damage_disabled_possible: true } : {}),
    });
  }
  out.sort((a, b) => a.item.localeCompare(b.item));
  return out;
}

/**
 * Non-noise items used by involved enemy heroes during `[from, t]` from `trace.item_uses`.
 * Returns `null` when damage log or `trace.item_uses` is missing.
 */
export function attackersItemUsesInWindow(trace, from, t, involvedEnemies, hasDamageLog) {
  if (!hasDamageLog || !Array.isArray(trace.item_uses)) return null;
  const rows = [];
  for (const u of trace.item_uses) {
    if (u[0] < from || u[0] > t + 0.05) continue;
    const hi = heroOfName(trace, u[1]);
    if (hi < 0 || !involvedEnemies.has(hi)) continue;
    const raw = trace.names?.[u[2]];
    if (typeof raw !== 'string' || !raw || NOISE_ITEMS.test(raw)) continue;
    const hasTargetCol = u.length >= 5;
    const targetId = hasTargetCol && u[4] != null && u[4] >= 0 ? u[4] : null;
    const targetHi = targetId != null ? heroOfName(trace, targetId) : -1;
    rows.push({
      dt: round1(u[0] - t),
      by: nameOf(trace, u[1]),
      item: raw.replace(/^item_/, ''),
      ...(targetId != null ? { to_hero: nameOf(trace, targetId) } : {}),
      row: u[3],
      _t: u[0],
      _hi: hi,
      _hasTargetCol: hasTargetCol,
      _targetHi: targetHi >= 0 ? targetHi : null,
    });
  }
  rows.sort((a, b) => a._t - b._t || a.row - b.row);
  return rows;
}
