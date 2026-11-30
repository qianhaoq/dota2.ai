/**
 * Bilateral death context tool (`death_context`), fountain inference, control-chain
 * analysis, and death pattern summaries.
 */
import { heroByKey } from '../../staticHeroes.js';
import {
  heroStateAt, observersNear, boughtBackAfter, classifyDeath, realDeaths, resurrections, reincarnationAtDeath, fightParticipation, sieges,
} from '../state.js';
import {
  abilityLevel, clock, cooldownLeft, dist, heldAt, heroIndex, heroOfName, manaCost, mostMana, nameId, nameOf, nearby, ownerHeroOfName, region, stateAt, unit,
} from '../query.js';
import {
  TEAM, OBJECTIVE, AUTO_TRIGGERED_ACTIVE_ABILITIES, GENERIC_MAP_ABILITIES, isNonCombatAbility, KEY_COMBAT_ITEMS,
  fail, gapsFor, where, viewer, buildingTeam, needHero, castable, refresherTimes, cooldownActivations,
  fights, deathRow, heroNearKnown,
} from './shared.js';

/** Killer categories that indicate a non-hero/environment kill (never a player-controlled summon). */
const NON_HERO_SUICIDE_KINDS = new Set(['neutral', 'roshan', 'tormentor', 'tower_or_fountain', 'lane_creep']);
/** Enemy heroes that can take control of neutral or lane creeps (HotD/HotO checked separately via items/purchases). */
const CREEP_CONTROL_HEROES = new Set(['chen', 'enchantress', 'life_stealer', 'rubick', 'morphling']);
const CREEP_CONTROL_ITEMS = new Set(['item_helm_of_the_dominator', 'item_helm_of_the_overlord']);
/** Known ultimate modifier names that do not share a substring with their ability key. */
const ULT_MODIFIER_ALIASES = {
  dark_willow_terrorize: ['modifier_dark_willow_debuff_fear'],
  beastmaster_primal_roar: ['modifier_beastmaster_prima_roar_push'],
  puck_dream_coil: ['modifier_puck_coil_break_stun', 'modifier_puck_coiled'],
  phoenix_supernova: ['modifier_phoenix_sun_debuff', 'modifier_phoenix_supernova'],
  ringmaster_wheel: ['modifier_ringmaster_wheel_mesmerize'],
  kunkka_ghostship: ['modifier_kunkka_ghost_ship'],
};
/** Item-applied debuff modifiers that cannot be an enemy hero's ultimate. */
const KNOWN_ITEM_MODIFIER = /^modifier_(?:item_|eul_|sheepstick_|orchid_|bloodthorn_|rod_of_atos_|gungnir_|abyssal_|shivas_|skadi_|desolator_|nullifier_|diffusal_|sange_|blight_stone_|orb_of_|urn_|spirit_vessel_|medallion_|solar_crest_|heavens?_halberd_|cyclone$|witch_blade|parasma|disperser|gleipnir|harpoon|mage_slayer|silver_edge|echo_sabre|eye_of_skadi|wind_waker|bashed$)/;

function killerKind(trace, killerId, victimHeroIdx, victimNpc) {
  const kh = heroOfName(trace, killerId);
  if (kh >= 0) return killerId === victimNpc ? 'self' : trace.heroes[kh].team === trace.heroes[victimHeroIdx].team ? 'ally_hero' : 'enemy_hero';
  const name = trace.names?.[killerId];
  if (typeof name !== 'string' || !name) return null;
  if (/^npc_dota_neutral_/.test(name)) return 'neutral';
  if (name === 'npc_dota_roshan') return 'roshan';
  if (name === 'npc_dota_miniboss') return 'tormentor';
  if (OBJECTIVE.test(name) || name === 'dota_fountain') return 'tower_or_fountain';
  if (/^npc_dota_(?:creep_(?:goodguys|badguys)_|(?:goodguys|badguys)_siege)/.test(name)) return 'lane_creep';
  return 'other_unit';
}

/**
 * Sampled unit-state flags (`trace.controls[h]`) that prevent casting abilities.
 * Excludes `rooted` (blocks movement/blinks/TP, not most spells), `muted` (blocks items only),
 * `out_of_game` (includes fountain spawn invulnerability and self-banishes), and `debuff_immune` (buff).
 */
const SPELL_BLOCKING_CONTROLS = ['stunned', 'hexed', 'silenced', 'taunted', 'feared', 'slept', 'nightmared', 'command_restricted'];
const SPELL_BLOCKING_SET = new Set(SPELL_BLOCKING_CONTROLS);
/** Non-spell-blocking control flags kept in `control_intervals` with `blocks_spells: false`. */
const OTHER_TRACKED_CONTROLS = ['rooted', 'muted'];
const TRACKED_CONTROLS = [...SPELL_BLOCKING_CONTROLS, ...OTHER_TRACKED_CONTROLS];
/** 4 Hz state sampling tolerance (`trace.controls` intervals are tracked from 0.25 s hero state samples). */
const CONTROL_SAMPLE_TOLERANCE = 0.25;
/** The sampled states in which a hero cannot act freely (all spell-blocking controls + rooted). */
const DISABLED = [...SPELL_BLOCKING_CONTROLS, 'rooted'];

const round1 = (x) => {
  const v = Math.round(x * 10) / 10;
  return Object.is(v, -0) ? 0 : v;
};

function mergeSpans(spans) {
  if (!spans.length) return [];
  const sorted = [...spans].sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  const out = [[sorted[0][0], sorted[0][1]]];
  for (let i = 1; i < sorted.length; i += 1) {
    const [a, b] = sorted[i];
    const last = out[out.length - 1];
    if (a <= last[1] + 1e-6) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

function mergeTaggedSpans(spans) {
  if (!spans.length) return [];
  const sorted = [...spans].sort((x, y) => x.from - y.from || x.to - y.to);
  const out = [{ from: sorted[0].from, to: sorted[0].to, kinds: new Set([sorted[0].kind]) }];
  for (let i = 1; i < sorted.length; i += 1) {
    const cur = sorted[i];
    const last = out[out.length - 1];
    if (cur.from <= last.to + 1e-6) {
      last.to = Math.max(last.to, cur.to);
      last.kinds.add(cur.kind);
    } else {
      out.push({ from: cur.from, to: cur.to, kinds: new Set([cur.kind]) });
    }
  }
  return out.map((x) => ({ from: x.from, to: x.to, kinds: [...x.kinds] }));
}

function mergedKindsSeconds(controlsForHero, kinds, from, to) {
  if (!controlsForHero || typeof controlsForHero !== 'object') return null;
  const spans = [];
  for (const kind of kinds) {
    for (const [a, b] of controlsForHero[kind] ?? []) {
      if (b > from && a < to) spans.push([Math.max(a, from), Math.min(b, to)]);
    }
  }
  const merged = mergeSpans(spans);
  if (!merged.length) return 0;
  const total = merged.reduce((sum, [a, b]) => sum + (b - a), 0);
  return round1(total);
}

function mergedDisableSeconds(controlsForHero, from, to) {
  return mergedKindsSeconds(controlsForHero, DISABLED, from, to);
}

/**
 * Control-chain intervals and spell-cast opportunity facts inside `[from, t]`, derived purely from
 * 4 Hz `trace.controls[h]` intervals and whole-second (`Math.floor`) enemy hero damage buckets.
 * Call only when `windowSampled` is true; otherwise all returned fields must remain `null`.
 */
function controlChainInWindow(controlsForHero, from, t, firstEnemyHero, lifeStart, lastPriorDeathT, lastDeadSec = null) {
  if (!controlsForHero || typeof controlsForHero !== 'object' || Array.isArray(controlsForHero)) {
    return {
      control_intervals: null,
      spell_blocked_intervals: null,
      continuous_spell_block_to_death_seconds: null,
      unblocked_seconds_from_first_damage: null,
      spell_blocked_at_first_damage: null,
    };
  }
  const rawPerKind = [];
  const rawBlockedAll = [];
  for (const kind of TRACKED_CONTROLS) {
    const list = controlsForHero[kind];
    if (!Array.isArray(list)) continue;
    const blocksSpells = SPELL_BLOCKING_SET.has(kind);
    const clipped = [];
    for (const span of list) {
      if (!Array.isArray(span) || span.length < 2) continue;
      const [a, b] = span;
      if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) continue;
      if (blocksSpells) rawBlockedAll.push([a, b]);
      if (b <= from || a >= t) continue;
      const cFrom = Math.max(a, from);
      const cTo = Math.min(b, t);
      if (cTo > cFrom) clipped.push([cFrom, cTo]);
    }
    for (const [a, b] of mergeSpans(clipped)) {
      rawPerKind.push({ kind, blocks_spells: blocksSpells, from: a, to: b });
    }
  }
  rawPerKind.sort((x, y) => x.from - y.from || x.to - y.to || TRACKED_CONTROLS.indexOf(x.kind) - TRACKED_CONTROLS.indexOf(y.kind));

  const control_intervals = rawPerKind.map((x) => ({
    kind: x.kind,
    blocks_spells: x.blocks_spells,
    from_dt: round1(x.from - t),
    to_dt: round1(x.to - t),
    seconds: round1(x.to - x.from),
  }));

  const mergedBlocked = mergeTaggedSpans(rawPerKind.filter((x) => x.blocks_spells));
  const spell_blocked_intervals = mergedBlocked.map((x) => ({
    from_dt: round1(x.from - t),
    to_dt: round1(x.to - t),
    seconds: round1(x.to - x.from),
    kinds: x.kinds,
  }));

  const lastBlocked = mergedBlocked.at(-1) ?? null;
  let continuous_spell_block_to_death_seconds = 0;
  if (lastBlocked && t - lastBlocked.to <= CONTROL_SAMPLE_TOLERANCE) {
    if (lifeStart == null) {
      continuous_spell_block_to_death_seconds = lastPriorDeathT != null && lastBlocked.from <= lastPriorDeathT
        ? null
        : round1(lastBlocked.to - lastBlocked.from);
    } else if (lastDeadSec != null) {
      // A control starting strictly after the last dead sample (plus 4 Hz tolerance) and any prior death
      // belongs unambiguously to the current life; one overlapping the dead sample has unknown start in this life.
      const crossesDeadSample = lastBlocked.from <= lastDeadSec + CONTROL_SAMPLE_TOLERANCE
        || (lastPriorDeathT != null && lastBlocked.from <= lastPriorDeathT);
      continuous_spell_block_to_death_seconds = crossesDeadSample
        ? null
        : round1(lastBlocked.to - lastBlocked.from);
    } else {
      continuous_spell_block_to_death_seconds = round1(lastBlocked.to - lastBlocked.from);
    }
  }

  let unblocked_seconds_from_first_damage = null;
  let spell_blocked_at_first_damage = null;
  if (firstEnemyHero != null && lifeStart != null) {
    // Damage timestamps are floored to whole seconds (`Math.floor(e.t)`), so a hit logged at `firstEnemyHero`
    // could have landed anywhere in `[dmgBucketMin, dmgBucketMax]`. Preserve that uncertainty with exact
    // `[min, max]` bounds for unblocked time and `null` whenever spell-blocked status is ambiguous in the bucket.
    const dmgBucketMin = lifeStart > from ? Math.max(firstEnemyHero, lifeStart) : firstEnemyHero;
    const dmgBucketMax = Math.min(firstEnemyHero + 1, t);
    const winMinStart = Math.max(dmgBucketMin, from);
    const winMaxStart = Math.max(dmgBucketMax, winMinStart);
    if (winMinStart <= t) {
      const unblockedFrom = (start) => {
        let blocked = 0;
        for (const iv of mergedBlocked) {
          const ovFrom = Math.max(iv.from, start);
          const ovTo = Math.min(iv.to, t);
          if (ovTo > ovFrom) blocked += ovTo - ovFrom;
        }
        return round1(Math.max(0, (t - start) - blocked));
      };
      unblocked_seconds_from_first_damage = {
        min: unblockedFrom(winMaxStart),
        max: unblockedFrom(winMinStart),
      };

      const rawMergedBlocked = mergeSpans(rawBlockedAll);
      // Account for both the 1 s damage bucket and 4 Hz (0.25 s) control sampling boundary:
      // - `true` only when one continuous spell-block span covers the whole bucket (plus end-sample tolerance if < t).
      // - `false` only when no spell-block span overlaps the bucket (plus start-sample tolerance).
      // - `null` otherwise (ambiguous whether the hit landed before or after the control transition).
      const checkEnd = Math.min(t, dmgBucketMax + CONTROL_SAMPLE_TOLERANCE);
      const checkStart = dmgBucketMin === t ? Math.max(from, t - CONTROL_SAMPLE_TOLERANCE) : dmgBucketMin;
      const alwaysBlocked = rawMergedBlocked.some(([a, b]) => a <= dmgBucketMin && b >= checkEnd);
      const anyOverlap = rawMergedBlocked.some(([a, b]) => (
        checkStart === checkEnd
          ? (a <= checkEnd && b >= checkStart)
          : (b > checkStart && a <= checkEnd)
      ));
      spell_blocked_at_first_damage = alwaysBlocked ? true : !anyOverlap ? false : null;
    }
  }

  return {
    control_intervals,
    spell_blocked_intervals,
    continuous_spell_block_to_death_seconds,
    unblocked_seconds_from_first_damage,
    spell_blocked_at_first_damage,
  };
}

/**
 * Pure control-chain summary for one death `d` of hero `h` over `[t - window, t]`.
 * Shared between `death_context` and `ability_audit` so both report identical spell-block and
 * post-contact unblocked-window facts (always `null` when controls or state samples are missing).
 */
export function deathControlSummary(trace, h, npc, d, myRawDeaths, enemyDamageSecs = null, window = 12) {
  const t = d[0];
  const from = t - window;
  const hasDamageLog = Array.isArray(trace.damage);
  const stH = trace.states?.[h];
  const heroControls = Array.isArray(trace.controls) && trace.controls[h] && typeof trace.controls[h] === 'object' && !Array.isArray(trace.controls[h])
    ? trace.controls[h]
    : null;
  let windowSampled = Boolean(heroControls && stH?.alive);
  let lastDeadSec = null;
  for (let sec = Math.floor(from); windowSampled && sec <= Math.floor(t); sec += 1) {
    const k = sec - trace.t0;
    if (k < 0 || k >= trace.n || stH.alive[k] == null || (stH.alive[k] === 1 && (stH.x?.[k] == null || stH.y?.[k] == null || stH.hp?.[k] == null))) {
      windowSampled = false;
    } else if (sec < Math.floor(t) && stH.alive[k] === 0) {
      lastDeadSec = sec;
    }
  }
  const disableSec = windowSampled ? mergedDisableSeconds(heroControls, from, t) : null;
  const spellBlockedSec = windowSampled ? mergedKindsSeconds(heroControls, SPELL_BLOCKING_CONTROLS, from, t) : null;
  const rootSec = windowSampled ? mergedKindsSeconds(heroControls, ['rooted'], from, t) : null;
  let dmgSecs = enemyDamageSecs;
  if (dmgSecs == null) {
    dmgSecs = [];
    if (hasDamageLog && npc >= 0) {
      for (const [sec, a, target] of trace.damage) {
        if (target !== npc || sec < Math.floor(from) || sec > t) continue;
        const aOwn = ownerHeroOfName(trace, a);
        const ah = aOwn ? aOwn.hero : -1;
        if (ah >= 0 && trace.heroes[ah].team !== trace.heroes[h].team) dmgSecs.push(sec);
      }
    }
  }
  let lifeStart = from;
  let lastPriorDeathT = null;
  if (windowSampled) {
    if (lastDeadSec != null) lifeStart = Math.max(from, lastDeadSec + 1);
    for (const o of myRawDeaths ?? []) {
      if (o === d || o[0] >= t) continue;
      const rev = classifyDeath(trace, o).revived_at;
      if (rev != null && rev >= from && rev <= t) {
        if (lastPriorDeathT == null || o[0] > lastPriorDeathT) lastPriorDeathT = o[0];
        if (lifeStart != null && rev > lifeStart) lifeStart = rev;
      } else if (o[0] >= from) {
        if (lastPriorDeathT == null || o[0] > lastPriorDeathT) lastPriorDeathT = o[0];
        if (lastDeadSec == null || lastDeadSec < Math.floor(o[0])) lifeStart = null;
      }
    }
    if (lifeStart != null && lastPriorDeathT != null && lifeStart <= lastPriorDeathT) lifeStart = null;
  }
  const respawnDamageAmbiguous = windowSampled && hasDamageLog && dmgSecs.length > 0 && (
    lifeStart == null
    || (lastDeadSec != null && dmgSecs.some((sec) => sec === lastDeadSec || sec === lastDeadSec - 1))
  );
  let firstEnemyHero = null;
  if (hasDamageLog && lifeStart != null && !respawnDamageAmbiguous) {
    const minSec = Math.floor(lifeStart);
    for (const sec of dmgSecs) {
      if (sec >= minSec && (firstEnemyHero == null || sec < firstEnemyHero)) firstEnemyHero = sec;
    }
  }
  const controlChain = windowSampled
    ? controlChainInWindow(heroControls, from, t, firstEnemyHero, lifeStart, lastPriorDeathT, lastDeadSec)
    : {
        control_intervals: null,
        spell_blocked_intervals: null,
        continuous_spell_block_to_death_seconds: null,
        unblocked_seconds_from_first_damage: null,
        spell_blocked_at_first_damage: null,
      };
  return {
    windowSampled,
    disableSec,
    spellBlockedSec,
    rootSec,
    controlChain,
    respawnDamageAmbiguous,
  };
}

function enemyCouldControlCreep(trace, myTeam, t) {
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

function matchesAbilityModifier(mn, ability, slugPrefix, internalPrefix) {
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

function enemyUltimatesAbsorbed(trace, h, npc, from, t, ultimatesOf, ultimateOf) {
  const listFor = typeof ultimatesOf === 'function'
    ? (k) => { const res = ultimatesOf(k); return Array.isArray(res) ? res.filter(Boolean) : res ? [res] : []; }
    : typeof ultimateOf === 'function'
      ? (k) => { const res = ultimateOf(k); return Array.isArray(res) ? res.filter(Boolean) : res ? [res] : []; }
      : null;
  if (!listFor || !Array.isArray(trace.casts) || !Array.isArray(trace.damage) || !Array.isArray(trace.modifiers)) return null;
  const myTeam = trace.heroes[h].team;
  const debuffsOnMe = trace.modifiers.filter((m) => m[1] === npc && m[4] === 1 && m[6] !== 'i' && m[0] >= from && m[0] <= t + 0.05);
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

function nearbyFightFor(trace, h, d, t, atPos, fightInfos, inAFight, traceEnd) {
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
  const candidates = fightInfos.filter((fi) => fi !== own && t >= fi.part.engaged_at - 30 && t <= fi.f.to + 15);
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

function nearbyObjectiveFor(trace, h, t, atPos, allSieges, traceEnd) {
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
function enemyContextAtWindowStart(trace, h, from, snap0) {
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
        keyItems.push({ item: short, ready: cdLeft === 0, ...(cdLeft > 0 ? { cooldown_left: cdLeft } : {}) });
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
function attackerArrivedInWindow(trace, h, ai, from, t) {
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
function attackersArrivedAfterWindowStart(trace, h, from, t, snap0, attackers, hasDamageLog) {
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
function enemyActiveBuffsInWindow(trace, from, t, attackers, hasDamageLog) {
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

const share = (me) => (me?.max_hp ? Math.round((me.hp / me.max_hp) * 100) / 100 : null);

const fountainCache = new WeakMap();
/** A hero back within this distance of where they fell came back in place (the Aegis), not in the fountain. */
const IN_PLACE = 1500;
/**
 * Where hero h's fountain is, from the trace itself: the first position sampled alive after one of the hero's
 * deaths (a hero respawns in their fountain). The trace has no building or fountain positions; null when no
 * respawn was sampled (unknown, not anywhere).
 */
export function ownFountain(trace, h, npc = nameId(trace, trace.heroes[h].npc)) {
  let byHero = fountainCache.get(trace);
  if (!byHero) fountainCache.set(trace, (byHero = new Map()));
  if (byHero.has(h)) return byHero.get(h);
  const s = trace.states[h];
  const own = trace.heroes[h].team === 2 ? 'radiant_base' : 'dire_base';
  let at = null;
  for (const d of trace.deaths.filter((x) => x[1] === npc).sort((a, b) => a[0] - b[0])) {
    let i = Math.max(0, Math.ceil(d[0]) - trace.t0 + 1);
    // Only a respawn the samples show: dead one second, alive the next, with a position. A gap in the samples
    // (neither dead nor alive known) leaves this death out — the first alive sample after a gap may already be
    // in a lane (Codex P1 on #415) — and the next death is tried.
    while (i < trace.n && s.alive[i] === 0) i += 1;
    if (!(i < trace.n && i > 0 && s.alive[i] === 1 && s.alive[i - 1] === 0 && s.x[i] != null && s.y[i] != null)) continue;
    const back = { x: s.x[i], y: s.y[i] };
    // In the hero's own base, and not where they fell: the Aegis brings a hero back where they died (Codex P1 on
    // #415), and that is no fountain. Unknown death position: not established, the next death is tried.
    const fell = stateAt(trace, h, d[0] - 1);
    if (region(back.x, back.y) !== own || !fell || dist(fell, back) < IN_PLACE) continue;
    at = back; break;
  }
  byHero.set(h, at);
  return at;
}

/** Each side's observers within 1600 of the hero at a death, told as my_team / enemy; null when unknown. */
function wardsAt(trace, h, atDeath, t) {
  const near = observersNear(trace, atDeath?.me ? { x: atDeath.me.x, y: atDeath.me.y } : null, t);
  if (!near) return null;
  const team = trace.heroes[h].team;
  return { my_team: near[team], enemy: near[team === 2 ? 3 : 2] };
}

/**
 * Standing friendly observer count on the map at second `t` and nearest standing friendly observer
 * relative to where the hero died (`atDeath.me`). Location/distance only — never vision.
 * Returns `null` for any field when `trace.wards` is missing, hero coordinates are missing, or a standing
 * friendly observer lacks coordinates (`unknown is not false`).
 */
function ownObserverContext(trace, h, atDeath, t) {
  if (!Array.isArray(trace?.wards)) {
    return { own_observers_standing_on_map: null, nearest_own_observer: null };
  }
  const team = trace.heroes[h].team;
  const standing = [];
  for (const [from, to, wTeam, kind, x, y] of trace.wards) {
    if (kind !== 'o' || wTeam !== team) continue;
    if ((from != null && from > t) || (to != null && to <= t)) continue;
    standing.push({ from, x, y });
  }
  const standingCount = standing.length;
  if (standingCount === 0) {
    return { own_observers_standing_on_map: 0, nearest_own_observer: null };
  }
  const mePos = atDeath?.me && atDeath.me.x != null && atDeath.me.y != null ? { x: atDeath.me.x, y: atDeath.me.y } : null;
  if (!mePos || standing.some((w) => w.x == null || w.y == null)) {
    return { own_observers_standing_on_map: standingCount, nearest_own_observer: null };
  }
  let best = null;
  let bestDist = Infinity;
  for (const w of standing) {
    const d = Math.hypot(w.x - mePos.x, w.y - mePos.y);
    if (d < bestDist) {
      bestDist = d;
      best = w;
    }
  }
  return {
    own_observers_standing_on_map: standingCount,
    nearest_own_observer: best
      ? {
          dist: Math.round(bestDist),
          place: region(best.x, best.y),
          placed_at: best.from == null ? null : clock(best.from),
        }
      : null,
  };
}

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
function deathPatterns(trace, deaths, { allSources = false, includeLegacyHabitCounts = false } = {}) {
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
      three_or_more_enemy_heroes_dealing_damage: of((d) => d.enemy_heroes_dealing_damage >= 3),
      // In a fight (one of three or more hero deaths close together in time, with an ally within 2200 before it)
      // or not. Dying low or to several enemies in a fight is what fights are; outside one it is where the hero
      // chose to be. Hence the two lists after. A death whose position was not sampled is in neither list.
      in_a_fight: of((d) => d.in_a_fight === true),
      outside_fights: of((d) => d.in_a_fight === false),
      ...(includeLegacyHabitCounts ? { health_below_half_at_window_start_outside_fights: of((d) => d.below_half_health_at_window_start === true && d.in_a_fight === false) } : {}),
      three_or_more_enemy_heroes_dealing_damage_outside_fights: of((d) => d.enemy_heroes_dealing_damage >= 3 && d.in_a_fight === false),
      nothing_cast_and_no_item_used: of((d) => d.my_casts.length === 0 && d.my_item_uses.length === 0),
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
    },
    // Deaths a list above could not be decided for (health or position not sampled): a count over the game is only as sure as these are few.
    deaths_not_known: {
      health_at_window_start: deaths.filter((d) => d.below_half_health_at_window_start == null).length,
      // Whether a death was in a fight is unknown where the hero's position was not sampled.
      in_a_fight: deaths.filter((d) => d.in_a_fight == null).length,
      // For each outside-fights list, the deaths it can neither include nor rule out: neither in a fight for sure
      // nor outside one with the condition for sure. A count over the next game is only as sure as these are few.
      ...(includeLegacyHabitCounts ? { health_below_half_at_window_start_outside_fights: deaths.filter((d) => d.in_a_fight !== true && d.below_half_health_at_window_start !== false && !(d.in_a_fight === false && d.below_half_health_at_window_start === true)).length } : {}),
      three_or_more_enemy_heroes_dealing_damage_outside_fights: deaths.filter((d) => d.in_a_fight == null && d.enemy_heroes_dealing_damage >= 3).length,
      before_a_nearby_fight_within_30s: deaths.filter((d) => d.nearby_fight === null).length,
      non_hero_without_enemy_hero_damage: deaths.filter((d) => d.non_hero_death_without_enemy_hero_damage == null).length,
      absorbed_enemy_ultimate: deaths.filter((d) => d.enemy_ultimates_absorbed == null).length,
    },
    damage_in_death_windows_total: total,
    damage_in_death_windows: Object.fromEntries(top),
    damage_share_in_death_windows: Object.fromEntries(top.map(([k, v]) => [k, total ? Math.round((v / total) * 100) / 100 : null])),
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

export function deathContext(trace, args = {}, ctx = {}) {
  const view = viewer(trace, ctx);
  const { h, npc, err } = needHero(trace, args.hero);
  if (err) return err;
  const includeLegacyHabitCounts = args.include_legacy_habit_counts === true;
  // Whole seconds: the window is part of the records' refs, and a ref has to resolve to the same window.
  const window = Math.round(Math.min(30, Math.max(4, Number(args.window) || 12)));
  const real = realDeaths(trace);
  const all = real.filter((d) => d[1] === npc).sort((a, b) => a[0] - b[0]);
  const myRawDeaths = (trace.deaths ?? []).filter((d) => d[1] === npc);
  const hasReincarnation = trace.heroes[h].key === 'skeleton_king' || Boolean(trace.abilities?.[h]?.skeleton_king_reincarnation);
  if (args.index != null && !all[args.index - 1]) return fail('no_such_death', { deaths: all.length });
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
  const fightInfos = allFights.map((f, fi) => ({ ref: `fight:${fi + 1}`, f, part: fightParticipation(trace, f) }));
  const allSieges = Array.isArray(trace.damage) ? sieges(trace) : [];
  // Where the hero respawns: each snapshot says how far from it the hero stood, so the window shows whether they
  // were heading home or away from it. Null when the trace never sampled a respawn.
  const fountain = ownFountain(trace, h, npc);
  const hasDamageLog = Array.isArray(trace.damage);
  const out = pick.map(([d, n]) => {
    const t = d[0]; const from = t - window;
    // Allies near are read here only to tell a fight from a pick-off (in_a_fight); they are not told (owner, 2026-11-27:
    // who was near says nothing about the decision).
    const snaps = [...new Set([window, 8, 4, 1].filter((x) => x <= window))].map((back) => {
      const { me, allies, enemies } = nearby(trace, h, t - back, 2200);
      // What the replay shows the hero doing then (state.js): farming, trading damage with enemy heroes, hitting an
      // enemy building, in their own base — or none of these, when only the place is known.
      const doing = me ? heroStateAt(trace, h, t - back).doing ?? null : null;
      // A dead hero's position is the body or the fountain: no distance is measured from it.
      return { dt: -back, me: me ? { hp: me.hp, max_hp: me.max_hp, mana: me.mana, ...where(me), doing, to_own_fountain: fountain && me.alive ? dist(me, fountain) : null } : null, allies, enemies };
    });
    const snapshots = snaps.map(({ allies: _allies, ...rest }) => rest);
    const atDeath = nearby(trace, h, t, 2200);
    const atPos = stateAt(trace, h, t - 1);
    // Every second of the window and the death itself, not only the snapshots: an ally who came and went between two of them was there.
    let mostAllies = atDeath.me && snaps.every((x) => x.me) ? Math.max(atDeath.allies.length, ...snaps.map((x) => x.allies.length)) : null;
    for (let sec = Math.floor(from); mostAllies != null && sec < t; sec += 1) { const at = nearby(trace, h, sec, 2200); mostAllies = at.me ? Math.max(mostAllies, at.allies.length) : null; }
    const abilities = Object.entries(trace.abilities[h]).filter(([k, e]) => can.has(k) && !isNonCombatAbility(k) && abilityLevel(e, from) > 0)
      .map(([k, e]) => ({
        ability: k,
        level: abilityLevel(e, from),
        cooldown_left: AUTO_TRIGGERED_ACTIVE_ABILITIES.has(k) && !Array.isArray(e?.cd) ? null : cooldownLeft(e, from),
        mana_cost: manaCost(e, from, t),
      }));
    // Ready is not castable: with less mana all window long than it costs, it was never an option.
    const mana = mostMana(trace, h, from, t);
    const noMana = (a) => a.mana_cost != null && mana != null && mana < a.mana_cost;
    const hasItems = Array.isArray(trace.items) && trace.items[h] != null && typeof trace.items[h] === 'object' && !Array.isArray(trace.items[h]);
    const items = hasItems
      ? Object.entries(trace.items[h]).filter(([, e]) => heldAt(e, from))
        .map(([k, e]) => ({ item: k.replace(/^item_/, ''), ...(e.cd.length ? { cooldown_left: cooldownLeft(e, from) } : {}) }))
      : null;
    const dmg = new Map(); const sources = new Map(); let firstHero = null; const enemyDamageSecs = []; const attackers = new Set(); let otherUnitDamage = false; let unknownDamageSource = false; let neutralOrCreepDamage = false; let ownSideCreepDamage = false;
    const myCreepSide = trace.heroes[h].team === 2 ? /goodguys/ : /badguys/;
    for (const [sec, a, target, infl, value] of trace.damage ?? []) {
      if (target !== npc || sec < Math.floor(from) || sec > t) continue;
      const key = `${a}|${infl}`;
      dmg.set(key, (dmg.get(key) ?? 0) + value);
      const src = `${nameOf(trace, a) ?? 'unknown'}: ${infl >= 0 ? 'abilities and items' : 'attacks'}`;
      sources.set(src, (sources.get(src) ?? 0) + value);
      const aOwn = ownerHeroOfName(trace, a);
      const ah = aOwn ? aOwn.hero : -1;
      if (ah >= 0 && (aOwn.kind === 'hero' || trace.heroes[ah].team !== trace.heroes[h].team) && (firstHero == null || sec < firstHero)) firstHero = sec;
      if (ah >= 0 && trace.heroes[ah].team !== trace.heroes[h].team) {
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
    for (const m of trace.modifiers) if (m[1] === npc && m[4] === 1 && m[6] !== 'i' && inWindow(m[0]) && (disabledAt == null || m[0] < disabledAt)) disabledAt = m[0];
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
      disableSec,
      spellBlockedSec,
      rootSec,
      controlChain,
      respawnDamageAmbiguous,
    } = deathControlSummary(trace, h, npc, d, myRawDeaths, enemyDamageSecs, window);
    const enemyUlts = enemyUltimatesAbsorbed(trace, h, npc, from, t, ctx?.ultimatesOf, ctx?.ultimateOf);
    const inAFight = !fought.has(d) ? false : mostAllies == null ? null : mostAllies >= 1;
    const nearFight = nearbyFightFor(trace, h, d, t, atPos, fightInfos, inAFight, traceEnd);
    const nearObj = nearbyObjectiveFor(trace, h, t, atPos, allSieges, traceEnd);
    const enemyCtx = enemyContextAtWindowStart(trace, h, from, snapshots[0]);
    const attackersArrived = attackersArrivedAfterWindowStart(trace, h, from, t, snapshots[0], attackers, hasDamageLog);
    const enemyBuffs = enemyActiveBuffsInWindow(trace, from, t, attackers, hasDamageLog);
    return {
      // The window is part of what the record says (its damage, its snapshots): a non-default one is in the ref.
      ref: `death:${trace.heroes[h].key}:${n}${window === 12 ? '' : `:w${window}`}`, n, t, clock: clock(t), killer: nameOf(trace, d[2]), killer_kind: kKind, row: d[3],
      at: where(atPos),
      level: atPos?.level ?? null,
      snapshots,
      at_window_start: { abilities, items },
      enemy_context_at_window_start: enemyCtx,
      attackers_arrived_after_window_start: attackersArrived,
      enemy_active_buffs_in_window: enemyBuffs,
      most_mana_in_window: mana,
      ready_not_cast: abilities.filter((a) => a.cooldown_left === 0 && !castNames.has(a.ability) && !triggeredNames.has(a.ability) && !noMana(a)).map((a) => a.ability),
      off_cooldown_without_the_mana: abilities.filter((a) => a.cooldown_left === 0 && !castNames.has(a.ability) && !triggeredNames.has(a.ability) && noMana(a)).map((a) => a.ability),
      ...(autoTriggered.length ? { auto_triggered: autoTriggered } : {}),
      health_share_at_window_start: share(snapshots[0]?.me),
      // How much closer to their own fountain the hero was at the last snapshot than at the window's start: positive
      // heading home, negative heading away from it. Null when either distance is unknown. Over 1089 deaths outside
      // fights in 32 games (scripts/calibrate.mjs), the 101 heading home by 1500 or more were traded 13% of the time,
      // the fewest of any; 240 began farming (17%). An escape that came too late buys nothing.
      // Both ends alive and in this life: a window that reaches back past the hero's previous death or gravestone
      // (a respawn, buyback or in-place revival less than a window ago) has no heading (Codex P1 on #415).
      moved_toward_own_fountain: snapshots[0]?.me?.to_own_fountain != null && snapshots.at(-1)?.me?.to_own_fountain != null && !myRawDeaths.some((o) => o !== d && o[0] < t && (classifyDeath(trace, o).revived_at ?? o[0]) >= from) ? snapshots[0].me.to_own_fountain - snapshots.at(-1).me.to_own_fountain : null,
      // From the health itself, not the rounded share: 495 of 1000 is below half.
      below_half_health_at_window_start: snapshots[0]?.me?.max_hp ? snapshots[0].me.hp * 2 < snapshots[0].me.max_hp : null,
      // Null where the hero's position was not sampled: whether an ally was near is then unknown.
      in_a_fight: inAFight,
      // Fight within [-30 s before engaged_at, +15 s after end] and 3000 units: distinguishes pre-fight picks from isolated farm deaths.
      nearby_fight: nearFight,
      // Objective building or Roshan activity within [-10 s, +20 s] and 2500 units.
      nearby_objective: nearObj,
      // Killed by neutral/tower/Roshan/Tormentor/lane creep with zero enemy hero or summon damage in the window.
      non_hero_death_without_enemy_hero_damage: nonHeroNoEnemy,
      first_hero_damage_dt: firstHero == null ? null : Math.round(firstHero - t),
      // Counted over every damage row of the window, not over the ten largest listed below.
      enemy_heroes_dealing_damage: attackers.size,
      seconds_before_first_disable: disabledAt == null ? null : Math.max(0, Math.round((disabledAt - from) * 10) / 10),
      disable_seconds_in_window: disableSec,
      spell_blocked_seconds_in_window: spellBlockedSec,
      root_seconds_in_window: rootSec,
      control_intervals: controlChain.control_intervals,
      spell_blocked_intervals: controlChain.spell_blocked_intervals,
      continuous_spell_block_to_death_seconds: controlChain.continuous_spell_block_to_death_seconds,
      unblocked_seconds_from_first_damage: controlChain.unblocked_seconds_from_first_damage,
      spell_blocked_at_first_damage: controlChain.spell_blocked_at_first_damage,
      enemy_ultimates_absorbed: enemyUlts,
      damage_taken: [...dmg].map(([k, v]) => { const [a, i] = k.split('|').map(Number); return { from: nameOf(trace, a), by: i >= 0 ? trace.names[i].replace(/^item_/, '') : 'attack', value: v }; }).sort((x, y) => y.value - x.value).slice(0, 10),
      controls_on_me: trace.modifiers.filter((m) => m[1] === npc && m[4] === 1 && m[6] !== 'i' && inWindow(m[0]))
        .map((m) => ({ dt: dt(m[0]), modifier: trace.names[m[2]], from: nameOf(trace, m[3]), kind: { t: 'stun', r: 'root', s: 'silence' }[m[6]], ...(m[5] ? { duration: m[5] } : {}) })),
      my_casts: myCasts.map((c) => ({ dt: dt(c[0]), ability: trace.names[c[2]], target: nameOf(trace, c[3]), row: c[4] })),
      my_item_uses: trace.item_uses.filter((u) => u[1] === npc && inWindow(u[0])).map((u) => ({ dt: dt(u[0]), item: trace.names[u[2]].replace(/^item_/, ''), row: u[3] })),
      enemy_casts_on_me: trace.casts.filter((c) => c[3] === npc && c[1] !== npc && inWindow(c[0]) && heroOfName(trace, c[1]) >= 0 && trace.heroes[heroOfName(trace, c[1])].team !== trace.heroes[h].team)
        .map((c) => ({ dt: dt(c[0]), by: nameOf(trace, c[1]), ability: trace.names[c[2]], row: c[4] })),
      // What the enemies who damaged the player cast in the window on anything but the player: their own buffs
      // (Overpower, Enrage: `target: "self"` or `"none"`) and spells on others. enemy_casts_on_me holds only those aimed
      // at the player, so a killer's self-buff was never seen (#508).
      // Null without a damage log: who the attackers were cannot be told, so neither can their casts (#510 review).
      attackers_casts_not_on_me: !hasDamageLog ? null : trace.casts.filter((c) => c[3] !== npc && inWindow(c[0]) && attackers.has(heroOfName(trace, c[1])))
        .map((c) => ({ dt: dt(c[0]), by: nameOf(trace, c[1]), ability: trace.names[c[2]], target: c[3] === c[1] ? 'self' : c[3] < 0 ? 'none' : nameOf(trace, c[3]), row: c[4] })),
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
  const hasHeroItems = Array.isArray(trace.items) && trace.items[h] != null && typeof trace.items[h] === 'object' && !Array.isArray(trace.items[h]);
  const shownDeaths = args.index == null ? out : [out[args.index - 1]];
  const incompleteControlWindow = hasControls && shownDeaths.some((x) => x.spell_blocked_intervals === null);
  const anyRespawnDamageAmbiguous = shownDeaths.some((x) => x._respawn_damage_ambiguous);
  for (const x of out) delete x._respawn_damage_ambiguous;
  // The counts below are over this window: a non-default one is in the summary's ref, as in each death's.
  return {
    ref: `deaths:${heroKey}${window === 12 ? '' : `:w${window}`}`, ref_scope: 'summary', hero: heroKey, team: TEAM[trace.heroes[h].team], window, deaths_total: all.length, killed_by: killers,
    ...(myRes.length ? { resurrections_total: myRes.length, resurrections_at: myRes.map((r) => r.clock) } : {}),
    ...deathPatterns(trace, out, { allSources: args.all_damage_sources === true, includeLegacyHabitCounts }), ...leftUnused(out, heroKey),
    deaths: shownDeaths,
    ...(myRes.length ? { resurrections: myRes } : {}),
    note: 'Controls come from 4 Hz (0.25 s) samples; damage is whole-second (`Math.floor`). `unblocked_seconds_from_first_damage` gives `{ min, max }` post-contact cast time (`seconds_before_first_disable` starts at `t - window`, NOT reaction time); `spell_blocked_at_first_damage` is `null` if ambiguous. Spell-blocking excludes `rooted`/`muted`. `enemy_active_buffs_in_window.smokes` tracks Smoke approaches (bypasses observers); ward fields give locations only, never vision. Unblocked time alone does not prove castability.',
    gaps: [
      ...gapsFor(trace, ['vision', 'creeps', 'unused_free_abilities']),
      ...(!hasHeroItems ? [{ topic: 'items', reason: 'items_missing_in_trace' }] : []),
      ...(autoCooldownMissing ? [{ topic: 'ability_casts', reason: 'auto_triggered_cooldowns_missing_in_trace' }] : []),
      ...(!hasControls
        ? [{ topic: 'control_intervals', reason: 'controls_missing_in_trace' }]
        : incompleteControlWindow
          ? [{ topic: 'control_intervals', reason: 'hero_state_samples_incomplete_in_death_window' }]
          : []),
      ...(anyRespawnDamageAmbiguous ? [{ topic: 'first_damage_after_revival', reason: 'revival_between_1hz_samples_makes_first_current_life_damage_bucket_ambiguous' }] : []),
      { topic: 'cast_opportunity', reason: 'controls_sampled_at_4hz_0.25s_damage_bucketed_to_1s_and_cast_point_channeling_target_range_not_checked' },
    ],
  };
}
