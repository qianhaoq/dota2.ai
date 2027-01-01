/**
 * The state of the game at a second, and who took part in a fight — pure, no IO.
 *
 * The other tools list events (a death, a cast, a building). A coach reads a
 * moment differently: where was everyone, what were they doing, what did each
 * of them have ready. This module answers that for any second of the trace,
 * from the same samples the other tools read:
 *
 * - `doing` is what the replay shows, never a guess: dead, in their own base,
 *   trading damage with an enemy hero, hitting an enemy building, or none of
 *   these (then only the place is known: the trace has no creeps, so a hero
 *   in a jungle is not thereby farming it);
 * - an ability or item is ready when it is held/learned, off cooldown and,
 *   for an ability, its cost is within the hero's mana. Unknown stays null.
 *
 * A fight's participants are the heroes that dealt or took damage from an
 * enemy hero in it — measured, not inferred from distance (a hero standing
 * near a fight is not thereby in it, and the heroes who died in a fight are
 * by definition near it, which biases any distance rule toward the losers).
 */
import { abilityLevel, cooldownLeft, dist, hasHealthSample, heldAt, heroOfName, manaCost, ownerHeroOfName, region, stateAt } from './query.js';

/** Seconds around t in which damage counts as "now" for `doing`. */
export const STATE_NEAR = 3;
/**
 * "Farming": the hero killed a lane creep or a neutral within this many seconds of t (the trace's creep_kills).
 * Of the 416 alive heroes not in a fight on the 32-game corpus, the state now calls 235 farming; none_of_these, which
 * says nothing but the place, fell from 318 to 84 (scripts/calibrate.mjs → not_in_a_fight). Trading damage and hitting
 * buildings come first: 70% of the 416 had a creep or neutral kill within 10 s of the fight's start.
 */
export const FARM_NEAR = 10;
const FARM_KINDS = new Set(['l', 'n', 'u']);
const farmIndex = new WeakMap();
/** Each hero's creep and neutral kill times, by seat; null when the trace does not keep creep kills (unknown, not none). */
function farmTimes(trace) {
  if (!Array.isArray(trace.creep_kills)) return null;
  let ix = farmIndex.get(trace);
  if (!ix) {
    const seat = new Map(trace.heroes.map((h, i) => [trace.names.indexOf(h.npc), i]));
    ix = trace.heroes.map(() => []);
    for (const r of trace.creep_kills) { const i = seat.get(r[1]); if (i != null && FARM_KINDS.has(r[2])) ix[i].push(r[0]); }
    farmIndex.set(trace, ix);
  }
  return ix;
}
/** Seconds before a fight's first death that its hero damage is looked for. */
export const ENGAGE_LEAD = 15;
/** A damage exchange belongs to a fight only with both heroes this close to where one of its heroes died. */
export const ENGAGE_RADIUS = 3000;
const TP_ITEMS = ['item_tpscroll', 'item_travel_boots', 'item_travel_boots_2'];
const BUILDING = /_(tower\d|fort|melee_rax|range_rax)/;
const teamOfBuilding = (name) => (/goodguys/.test(name) ? 2 : /badguys/.test(name) ? 3 : null);
const AEGIS_DURATION = 300;
const IN_PLACE_REVIVE_DIST = 400;

/** Source tag for extractor-verified 1 Hz enemy-visibility observations (`states[h].visible_enemy`). */
export const VERIFIED_VISIBILITY_SOURCE = 'replay_verified_visibility_flag';

/**
 * True ONLY when the trace's extractor explicitly verified `visible_enemy` (`source.visibility_verified === true`)
 * and hero `h` carries a `states[h].visible_enemy` array. Unverified and older traces ALWAYS return `false`.
 */
export function hasVerifiedEnemyVisibility(trace, h) {
  return trace?.source?.visibility_verified === true && Array.isArray(trace?.states?.[h]?.visible_enemy);
}

/**
 * Verified enemy exposure for hero `h` at exact whole second `Math.round(t)` (`true` = exposed to enemy team,
 * `false` = not exposed to enemy team, `null` = unknown / unverified / unsampled). Never interpolates across seconds.
 */
export function exposedToEnemyAt(trace, h, t) {
  if (!hasVerifiedEnemyVisibility(trace, h) || !Number.isFinite(t) || !Number.isFinite(trace.t0)) return null;
  const arr = trace.states[h].visible_enemy;
  const k = Math.round(t) - trace.t0;
  if (k < 0 || k >= arr.length) return null;
  const v = arr[k];
  return v === 1 ? true : v === 0 ? false : null;
}

/**
 * Game second at which hero h came back to life right after falling at t (within 10 s and before `nextDeathT`),
 * or null when no contiguous dead-to-alive transition was sampled before the hero's next death.
 */
function revivedAt(trace, h, t, nextDeathT = Infinity) {
  const alive = trace?.states?.[h]?.alive;
  if (!Array.isArray(alive)) return null;
  let i = Math.max(0, Math.ceil(t) - trace.t0 + 1);
  while (i < trace.n && i + trace.t0 < nextDeathT && alive[i] === 0) i += 1;
  if (!(i < trace.n && i > 0 && i + trace.t0 < nextDeathT && alive[i] === 1 && alive[i - 1] === 0)) return null;
  const sec = i + trace.t0;
  return sec - t <= 10 ? sec : null;
}

/**
 * True when `alive` samples show hero `h` stayed continuously dead (`0`) for `seconds` after `t` with no
 * subsequent death row in that span — ruling out an ~3–5 s revival (including one killed again between 1 Hz samples).
 * Missing (`null`) samples return false.
 */
function stayedDeadSingleLife(trace, d, h, t, seconds = 8) {
  if ((trace?.deaths ?? []).some((o) => o !== d && o[1] === d[1] && o[0] > t && o[0] <= t + seconds)) return false;
  const alive = trace?.states?.[h]?.alive;
  if (!Array.isArray(alive)) return false;
  const i0 = Math.max(0, Math.ceil(t) - trace.t0 + 1);
  const i1 = Math.floor(t) + seconds - trace.t0;
  if (i1 >= trace.n || i1 < i0) return false;
  for (let i = i0; i <= i1; i += 1) if (alive[i] !== 0) return false;
  return true;
}

function revivedInPlace(trace, h, t, rev, { allowBase = false } = {}) {
  if (rev == null || rev - t < 2 || rev - t > 7) return false;
  const s = trace.states?.[h];
  const bi = rev - trace.t0;
  const back = s?.x?.[bi] != null && s?.y?.[bi] != null ? { x: s.x[bi], y: s.y[bi] } : null;
  const fell = stateAt(trace, h, t - 1);
  if (!back || !fell?.alive || dist(fell, back) >= IN_PLACE_REVIVE_DIST) return false;
  if (!allowBase) {
    const backRegion = region(back.x, back.y);
    if (backRegion === 'radiant_base' || backRegion === 'dire_base') return false;
  }
  return true;
}

/**
 * Whether a combat-log death row `d = [t, victimName, killerName, row]` is a real death or an in-place
 * resurrection (Wraith King's Reincarnation, Aegis of the Immortal, or a reincarnation talent).
 * Unknown samples stay unknown: the fallback requires recorded buybacks and never guesses across unsampled seconds or inside a base.
 */
export function classifyDeath(trace, d) {
  const h = heroOfName(trace, d[1]);
  if (h < 0) return { real: true };
  const t = d[0];
  const nextDeathT = (trace.deaths ?? []).filter((o) => o !== d && o[1] === d[1] && o[0] > t).reduce((m, o) => Math.min(m, o[0]), Infinity);
  const rev = revivedAt(trace, h, t, nextDeathT);
  const reincCd = trace.abilities?.[h]?.skeleton_king_reincarnation?.cd ?? [];
  if (reincCd.some(([from, to, init]) => from >= t - 0.5 && from <= t + 1 && (init ?? (to - from)) >= 50)) {
    return { real: false, by: 'reincarnation', revived_at: rev };
  }
  // Undying's Ceaseless Dirge is a real death on the scoreboard with instant fountain respawn (never an in-place resurrection).
  const dirgeCd = trace.abilities?.[h]?.undying_ceaseless_dirge?.cd ?? [];
  if (dirgeCd.some(([from, to, init]) => from >= t - 0.5 && from <= t + 1 && (init ?? (to - from)) >= 300)) {
    return { real: true };
  }
  const hasBuybacks = Array.isArray(trace?.buybacks);
  const boughtBack = hasBuybacks && trace.buybacks.some(([bt, i]) => i === h && bt >= t && bt < nextDeathT && bt <= (rev != null ? Math.max(rev + 1, t + 8) : t + 8));
  const diedAgainAfterAegis = hasBuybacks && !boughtBack && nextDeathT >= t + 4 && nextDeathT <= t + 7.5;
  const ownBase = trace.heroes?.[h]?.team === 2 ? 'radiant_base' : 'dire_base';
  const aegisHeld = trace.items?.[h]?.item_aegis?.held ?? [];
  const aegisUsed = !boughtBack && !stayedDeadSingleLife(trace, d, h, t, 8) && aegisHeld.some(([from, to]) => {
    if (Math.abs(t - to) > 2) return false;
    // Near the 300 s expiry mark, require `t <= to + 0.1` plus either a sampled in-place revival (in own base only
    // when buybacks are recorded and absent) or a second death 4–7.5 s later with recorded buybacks ruling out buyback.
    if (to - from >= AEGIS_DURATION - 5) {
      const sampledAegisRevive = rev != null && rev - t >= 3 && revivedInPlace(trace, h, t, rev, { allowBase: true })
        && (hasBuybacks || region(trace.states[h].x[rev - trace.t0], trace.states[h].y[rev - trace.t0]) !== ownBase);
      return t <= to + 0.1 && (sampledAegisRevive || diedAgainAfterAegis);
    }
    return true;
  });
  if (aegisUsed) {
    return { real: false, by: 'aegis', revived_at: rev };
  }
  // Fallback for talent-based reincarnation: requires recorded buybacks so legacy traces without `buybacks` never misclassify a buyback.
  if (hasBuybacks && !boughtBack && revivedInPlace(trace, h, t, rev, { allowBase: false })) {
    return { real: false, by: 'reincarnation', revived_at: rev };
  }
  // Clone deaths (Arc Warden Tempest Double): combat log names `npc_dota_hero_arc_warden` while the real
  // hero stays continuously `alive === 1` across [t-1, t+2] without dying or jumping to fountain.
  if (trace.heroes?.[h]?.key === 'arc_warden' && !boughtBack && rev == null) {
    const s = trace.states?.[h];
    const alive = s?.alive;
    if (Array.isArray(alive) && Number.isFinite(trace.t0)) {
      const k0 = Math.floor(t) - trace.t0;
      const samples = [k0 - 1, k0, k0 + 1, k0 + 2].map((k) => (k >= 0 && k < alive.length ? alive[k] : null));
      if (samples.every((v) => v === 1)) {
        const before = stateAt(trace, h, t - 1);
        const after = stateAt(trace, h, t + 1);
        const stayedNear = before && after && before.x != null && after.x != null && dist(before, after) < IN_PLACE_REVIVE_DIST;
        const inOwnBase = after && after.x != null && after.y != null && region(after.x, after.y) === ownBase;
        if (stayedNear && (hasBuybacks || !inOwnBase)) {
          return { real: false, by: 'clone', revived_at: null };
        }
      }
    }
  }
  return { real: true };
}

const deathSplitCache = new WeakMap();
function splitDeaths(trace) {
  if (!trace || typeof trace !== 'object') return { real: [], res: [] };
  let out = deathSplitCache.get(trace);
  if (out) return out;
  const real = [];
  const res = [];
  for (const d of trace.deaths ?? []) {
    const c = classifyDeath(trace, d);
    if (c.real) real.push(d);
    else if (c.by !== 'clone') res.push({ t: d[0], victim: d[1], killer: d[2], row: d[3], heroIndex: heroOfName(trace, d[1]), by: c.by, revived_at: c.revived_at });
  }
  res.sort((a, b) => a.t - b.t || (a.row ?? 0) - (b.row ?? 0));
  out = { real, res };
  deathSplitCache.set(trace, out);
  return out;
}

/** Hero death rows excluding in-place resurrections (Reincarnation, Aegis). `trace.deaths` itself is untouched. */
export const realDeaths = (trace) => splitDeaths(trace).real;
/** In-place resurrections (Reincarnation, Aegis) extracted from `trace.deaths`, in chronological order. */
export const resurrections = (trace) => splitDeaths(trace).res;

/**
 * Why Wraith King's Reincarnation did not trigger on a real death at second `t`:
 * `not_learned`, `on_cooldown` (excluding the ~4.5 s innate Wraith-Form lock), `insufficient_mana`
 * (checked at the lethal blow before Wraith Form began, not over the whole 12 s window), or `unknown`.
 * Null when the trace has no ability samples for the hero.
 */
export function reincarnationAtDeath(trace, h, t) {
  const abilities = trace?.abilities?.[h];
  if (!abilities || Object.keys(abilities).length === 0) return null;
  const entry = abilities.skeleton_king_reincarnation;
  if (!entry || abilityLevel(entry, t) <= 0) return { state: 'not_learned' };
  const realCd = (entry.cd ?? []).find(([a, b, init]) => a <= t - 0.5 && t - 0.5 < b && (init ?? (b - a)) >= 15);
  if (realCd) {
    const left = typeof realCd[2] === 'number' ? realCd[2] - (t - realCd[0]) : realCd[1] - t;
    return { state: 'on_cooldown', cooldown_left: Math.max(0.1, Math.round(left * 10) / 10) };
  }
  const wraithLock = (entry.cd ?? []).find(([a, b, init]) => a >= t - 8 && a <= t + 0.5 && (init ?? (b - a)) < 15);
  const lethalT = wraithLock ? wraithLock[0] : t;
  const cost = manaCost(entry, lethalT - 1, lethalT);
  const manaArr = trace.states?.[h]?.mana;
  const sampleMana = (sec) => { const i = sec - trace.t0; return Array.isArray(manaArr) && i >= 0 && i < trace.n ? manaArr[i] : null; };
  const m0 = sampleMana(Math.floor(lethalT));
  const m1 = sampleMana(Math.ceil(lethalT));
  const mana = m0 != null && m1 != null ? Math.min(m0, m1) : (m0 ?? m1);
  if (cost != null && cost > 0 && mana != null && mana < cost) {
    return { state: 'insufficient_mana', mana: Math.round(mana), mana_cost: cost };
  }
  return { state: 'unknown' };
}

const cache = new WeakMap();
/** Per second: the hero pairs that traded damage (including deterministic summons/illusions), and the heroes that hit an enemy building. Built once per trace. */
function index(trace) {
  let ix = cache.get(trace);
  if (ix) return ix;
  const heroes = new Map(); const buildings = new Map();
  const add = (m, sec, v) => { let l = m.get(sec); if (!l) m.set(sec, (l = [])); l.push(v); };
  for (const [sec, a, target] of trace.damage ?? []) {
    const aOwn = ownerHeroOfName(trace, a);
    if (!aOwn) continue;
    const ah = aOwn.hero;
    const th = heroOfName(trace, target);
    if (th >= 0) { if (trace.heroes[ah].team !== trace.heroes[th].team) add(heroes, sec, [ah, th, aOwn.kind]); continue; }
    const name = trace.names[target];
    if (name && BUILDING.test(name) && teamOfBuilding(name) && teamOfBuilding(name) !== trace.heroes[ah].team) add(buildings, sec, ah);
  }
  ix = { heroes, buildings };
  cache.set(trace, ix);
  return ix;
}

/** Seconds until hero h is alive again after t, or null when the trace does not show it. */
function respawnIn(trace, h, t) {
  const alive = trace.states[h].alive;
  for (let i = Math.max(0, Math.round(t) - trace.t0); i < trace.n; i += 1) if (alive[i] === 1) return i + trace.t0 - Math.round(t);
  return null;
}

/**
 * Whether an ability entry was ready at t: { ready, seconds_left?, why? }. `ready` is null when the trace
 * cannot say (no cost known while the hero's mana is below the highest one) or the ability has no cooldown.
 */
function abilityReady(entry, mana, t, { passive = false } = {}) {
  if (!Array.isArray(entry?.levels)) return { ready: null, why: 'not_in_trace' };
  if (abilityLevel(entry, t) <= 0) return { ready: false, why: 'not_learned' };
  if (passive) return { ready: null, why: 'no_cooldown' };
  const left = cooldownLeft(entry, t);
  if (left == null) return { ready: null, why: 'not_in_trace' };
  if (left > 0) return { ready: false, why: 'cooldown', seconds_left: Math.max(1, Math.round(left)) };
  // A trace without the cost over time knows only the game's highest cost (`mana`): enough mana for that is enough.
  const cost = manaCost(entry, t) ?? (mana != null && typeof entry.mana === 'number' && mana >= entry.mana ? entry.mana : null);
  if (cost == null) return { ready: null, why: 'mana_cost_unknown' };
  if (mana == null && cost > 0) return { ready: null, why: 'not_in_trace' };
  if (mana != null && mana < cost) return { ready: false, why: 'mana', mana: Math.round(mana), cost };
  return { ready: true };
}

/**
 * Hero h at second t: where, doing what, and what they had ready.
 * @param {any} trace
 * @param {number} h hero index
 * @param {number} t game second
 * @param {{ ultimate?: string | null, passiveUltimate?: boolean, from?: { x: number, y: number } }} [o]
 *   `ultimate` is the hero's ultimate key (the caller's data); `from` a point to measure the distance to.
 */
export function heroStateAt(trace, h, t, o = {}) {
  const s = stateAt(trace, h, t);
  const hero = trace.heroes[h];
  if (!s) return { hero: hero.key, known: false };
  const ix = index(trace);
  let trading = false; let hitting = false;
  for (let sec = Math.floor(t) - STATE_NEAR; sec <= Math.floor(t) + STATE_NEAR; sec += 1) {
    if ((ix.heroes.get(sec) ?? []).some(([a, b]) => a === h || b === h)) trading = true;
    if ((ix.buildings.get(sec) ?? []).includes(h)) hitting = true;
  }
  const place = region(s.x, s.y);
  const own = hero.team === 2 ? 'radiant_base' : 'dire_base';
  const farm = farmTimes(trace);
  const farming = farm ? farm[h].some((k) => Math.abs(k - t) <= FARM_NEAR) : false;
  const doing = !s.alive ? 'dead' : trading ? 'trading_damage_with_enemy_heroes' : hitting ? 'hitting_enemy_buildings' : farming ? 'farming' : place === own ? 'in_own_base' : 'none_of_these';
  const items = trace.items?.[h] ?? {};
  // Boots of Travel upgrade the Town Portal Scroll (Valve's item text): with the scroll held, its cooldown is the
  // teleport's. The boots' own cooldown is read only when no scroll is held.
  const scroll = heldAt(items.item_tpscroll, t);
  const tp = scroll ? ['item_tpscroll'] : TP_ITEMS.filter((k) => heldAt(items[k], t));
  const timers = tp.map((k) => cooldownLeft(items[k], t));
  const bkb = heldAt(items.item_black_king_bar, t) ? cooldownLeft(items.item_black_king_bar, t) : null;
  const ult = o.ultimate ? abilityReady(trace.abilities?.[h]?.[o.ultimate], s.mana, t, { passive: o.passiveUltimate }) : null;
  return {
    hero: hero.key,
    known: true,
    alive: s.alive,
    // A dead hero's position is where the body or the fountain is: no place, no distance.
    ...(s.alive ? { place } : { respawn_in: respawnIn(trace, h, t) }),
    doing,
    ...(o.from && s.alive ? { distance: dist(s, o.from) } : {}),
    level: s.level,
    hp_pct: hasHealthSample(s) ? Math.round((s.hp / s.max_hp) * 100) : null,
    mana: s.mana == null ? null : Math.round(s.mana),
    ...(ult ? { ultimate: { ability: o.ultimate, ...ult } } : {}),
    // A missing timer is not an observed cooldown or a ready item.
    tp_ready: timers.includes(0) ? true : !timers.length || timers.includes(null) ? null : false,
    black_king_bar_ready: bkb == null ? null : bkb === 0,
    ...(s.alive && hasVerifiedEnemyVisibility(trace, h) ? { exposed_to_enemy: exposedToEnemyAt(trace, h, t) } : {}),
  };
}

/** Consumable/utility item uses on allies that do not by themselves establish fight participation. */
const NON_COMBAT_ITEM = /^item_(?:tango|clarity|flask|faerie_fire|branches|ward_|enchanted_mango|famango|great_famango|bottle|quelling_blade|madstone|tpscroll$)/;

/**
 * Who took part in a fight (a match_overview fight: { from, to, deaths }). From ENGAGE_LEAD seconds before its
 * first death to its last, the heroes that died in it, every hero joined to them by enemy hero damage (including
 * deterministic hero summons/illusions) within ENGAGE_RADIUS of where one of the fight's heroes died, and nearby
 * heroes who cast abilities/combat items on fight participants or applied control debuffs to enemy participants
 * inside `[engaged_at - 3, fight.to]`. Damage traded elsewhere on the map at the same time is another encounter,
 * not this fight. `engaged_at` is the second of the first damage exchange in it; `at` the middle of where the
 * dead were, a second before.
 */
export function fightParticipation(trace, fight) {
  const ix = index(trace);
  const victims = [];
  const spots = [];
  let hasMissingSpots = false;
  for (const d of fight.deaths) {
    const v = heroOfName(trace, d[1]);
    if (v < 0) { hasMissingSpots = true; continue; }
    victims.push(v);
    const p = stateAt(trace, v, d[0] - 1);
    if (p) spots.push(p);
    else hasMissingSpots = true;
  }
  const near = (h, sec) => { const s = stateAt(trace, h, sec); return !!s && spots.some((p) => dist(s, p) <= ENGAGE_RADIUS); };
  const maybeNear = (h, sec) => {
    if (hasMissingSpots) return true;
    const s = stateAt(trace, h, sec);
    return !s || spots.some((p) => dist(s, p) <= ENGAGE_RADIUS);
  };
  const edges = [];
  const optimisticEdges = [];
  let hasUncertainEdge = false;
  // Damage timestamps name the start of the recorded second. The bucket
  // starting after a fractional last death is entirely outside this fight.
  for (let sec = Math.floor(fight.from - ENGAGE_LEAD); sec <= fight.to; sec += 1) {
    for (const [a, b, aKind] of ix.heroes.get(sec) ?? []) {
      const kind = aKind === 'hero' ? 'damage' : 'summon_or_illusion';
      const exact = aKind === 'hero'
        ? (near(a, sec) && near(b, sec))
        // Summons/illusions: target must be at the fight, and owner either within ENGAGE_RADIUS or hidden/unsampled (e.g. Primal Split).
        : (near(b, sec) && (near(a, sec) || !stateAt(trace, a, sec)));
      if (exact) {
        const edge = [sec, a, b, kind];
        edges.push(edge);
        optimisticEdges.push(edge);
      } else if (maybeNear(a, sec) && maybeNear(b, sec)) {
        optimisticEdges.push([sec, a, b, kind]);
        hasUncertainEdge = true;
      }
    }
  }
  const took = new Set(victims);
  const via = new Map(victims.map((v) => [v, 'victim']));
  let heroEngagedAt = null;
  let summonEngagedAt = null;
  for (let grew = true; grew;) {
    grew = false;
    for (const [sec, a, b, kind] of edges) {
      if (!took.has(a) && !took.has(b)) continue;
      if (kind === 'damage') {
        if (heroEngagedAt == null || sec < heroEngagedAt) heroEngagedAt = sec;
      } else if (summonEngagedAt == null || sec < summonEngagedAt) {
        summonEngagedAt = sec;
      }
      for (const x of [a, b]) {
        if (!took.has(x)) {
          took.add(x);
          via.set(x, x === a ? kind : 'damage');
          grew = true;
        }
      }
    }
  }
  const engagedAt = heroEngagedAt ?? summonEngagedAt;
  const earliestExchange = heroEngagedAt != null && summonEngagedAt != null
    ? Math.min(heroEngagedAt, summonEngagedAt)
    : engagedAt;
  // Backline supports and zero-damage controllers: casts/combat items on fight participants or debuffs on enemy participants.
  const supportFrom = Math.max(fight.from - ENGAGE_LEAD, (earliestExchange ?? Math.floor(fight.from)) - 3);
  // Optimistic first closure when missing position samples dropped candidate damage edges: finds the earliest
  // possible `supportFrom` so downstream casts/items/control debuffs whose window depended on those edges are kept.
  let optTook = null;
  let optSupportFrom = supportFrom;
  if (hasUncertainEdge) {
    optTook = new Set(victims);
    let optEarliest = null;
    for (let grew = true; grew;) {
      grew = false;
      for (const [sec, a, b] of optimisticEdges) {
        if (!optTook.has(a) && !optTook.has(b)) continue;
        if (optEarliest == null || sec < optEarliest) optEarliest = sec;
        for (const x of [a, b]) {
          if (!optTook.has(x)) { optTook.add(x); grew = true; }
        }
      }
    }
    const candidateSupportFrom = Math.max(fight.from - ENGAGE_LEAD, (optEarliest ?? Math.floor(fight.from)) - 3);
    optSupportFrom = Math.min(supportFrom, candidateSupportFrom);
  }
  const supportLinks = [];
  const optimisticSupportLinks = [];
  let hasUncertainSupport = false;
  const recordSupport = (t, actor, target, linkVia) => {
    if (t >= supportFrom && near(actor, t)) {
      const link = { actor, target, via: linkVia };
      supportLinks.push(link);
      optimisticSupportLinks.push(link);
    } else if (t >= optSupportFrom && maybeNear(actor, t)) {
      optimisticSupportLinks.push({ actor, target, via: linkVia });
      hasUncertainSupport = true;
    }
  };
  for (const c of trace.casts ?? []) {
    const ct = c[0];
    if (ct < optSupportFrom || ct > fight.to) continue;
    const ch = heroOfName(trace, c[1]);
    const th = heroOfName(trace, c[3]);
    if (ch < 0 || th < 0 || ch === th) continue;
    const sameTeam = trace.heroes[ch].team === trace.heroes[th].team;
    recordSupport(ct, ch, th, sameTeam ? 'ally_cast_or_item' : 'enemy_control');
  }
  for (const u of trace.item_uses ?? []) {
    const ut = u[0];
    if (ut < optSupportFrom || ut > fight.to || u[4] == null) continue;
    const itemName = trace.names?.[u[2]];
    if (typeof itemName === 'string' && NON_COMBAT_ITEM.test(itemName)) continue;
    const uh = heroOfName(trace, u[1]);
    const th = heroOfName(trace, u[4]);
    if (uh < 0 || th < 0 || uh === th) continue;
    const sameTeam = trace.heroes[uh].team === trace.heroes[th].team;
    recordSupport(ut, uh, th, sameTeam ? 'ally_cast_or_item' : 'enemy_control');
  }
  for (const m of trace.modifiers ?? []) {
    const mt = m[0];
    if (m[4] !== 1 || !(m[6] === 't' || m[6] === 'r' || m[6] === 's') || mt < optSupportFrom || mt > fight.to) continue;
    const th = heroOfName(trace, m[1]);
    const ch = heroOfName(trace, m[3]);
    if (ch < 0 || th < 0 || ch === th || trace.heroes[ch].team === trace.heroes[th].team) continue;
    recordSupport(mt, ch, th, 'enemy_control');
  }
  for (let grew = true; grew;) {
    grew = false;
    for (const link of supportLinks) {
      if (took.has(link.target) && !took.has(link.actor)) {
        took.add(link.actor);
        via.set(link.actor, link.via);
        grew = true;
      }
    }
    for (const [sec, a, b, kind] of edges) {
      if (!took.has(a) && !took.has(b)) continue;
      for (const x of [a, b]) {
        if (!took.has(x)) {
          took.add(x);
          via.set(x, x === a ? kind : 'damage');
          grew = true;
        }
      }
    }
  }
  const uncertain = new Set();
  if (hasUncertainEdge || hasUncertainSupport) {
    if (!optTook) optTook = new Set(took);
    for (const x of took) optTook.add(x);
    for (let grew = true; grew;) {
      grew = false;
      for (const link of optimisticSupportLinks) {
        if (optTook.has(link.target) && !optTook.has(link.actor)) {
          optTook.add(link.actor);
          grew = true;
        }
      }
      for (const [, a, b] of optimisticEdges) {
        if (!optTook.has(a) && !optTook.has(b)) continue;
        for (const x of [a, b]) {
          if (!optTook.has(x)) { optTook.add(x); grew = true; }
        }
      }
    }
    for (const x of optTook) if (!took.has(x)) uncertain.add(x);
  }
  const at = spots.length ? { x: Math.round(spots.reduce((n, p) => n + p.x, 0) / spots.length), y: Math.round(spots.reduce((n, p) => n + p.y, 0) / spots.length) } : null;
  const participation_via = Object.fromEntries([...via.entries()].map(([hi, v]) => [trace.heroes[hi].key, v]));
  return {
    took_part: took,
    engaged_at: engagedAt ?? Math.floor(fight.from),
    at,
    victims,
    spots,
    participation_via,
    uncertain,
    has_missing_spots: hasMissingSpots,
  };
}

/** Observer wards this close count as "near" a spot (an observer's day vision is 1600: near is a distance, not a claim of sight). */
export const WARD_NEAR = 1600;

/**
 * Observer wards standing at second t within WARD_NEAR of a spot, per team: { 2: n, 3: n }. Null when the trace has
 * no ward list (built before wards were read, or from an extract without them): unknown, not none.
 */
export function observersNear(trace, at, t) {
  if (!Array.isArray(trace?.wards) || !at) return null;
  const out = { 2: 0, 3: 0 };
  for (const [from, to, team, kind, x, y] of trace.wards) {
    if (kind !== 'o' || (from != null && from > t) || (to != null && to <= t)) continue;
    if (Math.hypot(x - at.x, y - at.y) <= WARD_NEAR) out[team] += 1;
  }
  return out;
}

/**
 * Whether hero h bought back while dead after a death at second t: the buyback's clock, false, or null when the trace
 * does not record buybacks (built before they were read).
 */
export function boughtBackAfter(trace, h, t) {
  if (!Array.isArray(trace?.buybacks)) return null;
  const alive = trace.states?.[h]?.alive;
  let back = null;
  if (Array.isArray(alive)) {
    for (let i = Math.max(0, Math.ceil(t) - trace.t0 + 1); i < trace.n; i += 1) if (alive[i] === 1) { back = i + trace.t0; break; }
  }
  // Never past the hero's next real death: a buyback after it belongs to that death (review of #305).
  const next = realDeaths(trace).filter((d) => heroOfName(trace, d[1]) === h && d[0] > t).reduce((m, d) => Math.min(m, d[0]), Infinity);
  const b = trace.buybacks.find(([bt, i]) => i === h && bt >= t && bt < next && (back == null || bt <= back + 1));
  return b ? b[0] : false;
}

/** Hits on one building more than this many seconds apart are two pushes. */
export const SIEGE_GAP = 30;
/** A push is at least this many hero-seconds of damage to the building. */
export const SIEGE_MIN_HITS = 3;
/** The owners' heroes this close to where the hitters stood are counted as near the building. */
export const SIEGE_NEAR = 1800;
const OBJECTIVE = /_(tower\d|melee_rax|range_rax|fort)(_(top|mid|bot))?$/;

/**
 * Every push on a building: enemy heroes damaging it, hits no more than SIEGE_GAP seconds apart, at least
 * SIEGE_MIN_HITS hero-seconds (a hero's attack and spell in one second are one). For each: { building (name id),
 * owner team, from, to, hitters (hero indexes), near (owners' heroes alive within SIEGE_NEAR of a hitter at a second
 * that hitter hit), unknown_near (not observed near and some hit seconds missing),
 * spot (the middle of where the hitters stood), fell_at }.
 * `fell_at` is the building's death when it came during the push or within 15 s after; null when it stood.
 * Two towers beside each Ancient share one name: their damage cannot be told apart (`same_name`).
 */
export function sieges(trace, { includeUnplaced = false } = {}) {
  const by = new Map();
  for (const [sec, a, target] of trace.damage ?? []) {
    const name = trace.names[target];
    if (!name || !OBJECTIVE.test(name)) continue;
    const owner = teamOfBuilding(name); const aOwn = ownerHeroOfName(trace, a); const ah = aOwn ? aOwn.hero : -1;
    if (!owner || !aOwn || ah < 0 || trace.heroes[ah].team === owner) continue;
    const isHeroHit = aOwn.kind === 'hero';
    // Keyed by (second, hero): track whether a direct hero hit occurred so remote summon hits credit
    // ownership (`hitters`) without using the remote hero's position for siege `spot` or defender `near`.
    let l = by.get(target); if (!l) by.set(target, (l = new Map()));
    const k = `${sec}|${ah}`;
    const prev = l.get(k);
    if (!prev || (isHeroHit && !prev[2])) l.set(k, [sec, ah, isHeroHit]);
  }
  const life = (i, sec) => trace.states?.[i]?.alive?.[sec - trace.t0];
  // The ordinal in a stored sieges:<hero>:n reference was assigned when
  // stateAt accepted any non-null X sample within two seconds. Preserve
  // exactly that inclusion rule independently of today's position checks.
  const indexed = ([sec, h]) => {
    const x = trace.states?.[h]?.x;
    const at = Math.round(sec) - trace.t0;
    for (let i = Math.max(0, at - 2); i < trace.n && i <= at + 2; i++) {
      if (x?.[i] != null) return true;
    }
    return false;
  };
  const out = [];
  for (const [target, seen] of by) {
    const hits = [...seen.values()];
    const name = trace.names[target]; const owner = teamOfBuilding(name);
    const deaths = (trace.buildings ?? []).filter((b) => b[1] === target).map((b) => b[0]);
    hits.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
    const runs = [];
    for (const h of hits) { const l = runs.at(-1); if (l && h[0] - l.to <= SIEGE_GAP) { l.to = h[0]; l.hits.push(h); } else runs.push({ from: h[0], to: h[0], hits: [h] }); }
    for (const r of runs) {
      if (r.hits.length < SIEGE_MIN_HITS) continue;
      // Only direct hero hits provide reliable building-side coordinates; remote summons do not place the hero at the tower.
      const heroHits = r.hits.filter(([, , isHero]) => isHero);
      if (!includeUnplaced && !heroHits.some(indexed)) continue;
      const direct = heroHits.map(([sec, h]) => ({ sec, at: stateAt(trace, h, sec) }));
      const placed = direct.filter(x => x.at?.t === x.sec);
      // The middle of where the direct hero hitters stood: what the others' distances are measured from (null when unplaced / summon-only).
      const spot = placed.length
        ? { x: Math.round(placed.reduce((n, p) => n + (p.at ? p.at.x : 0), 0) / placed.length), y: Math.round(placed.reduce((n, p) => n + (p.at ? p.at.y : 0), 0) / placed.length) }
        : null;
      // An owner is near when alive within SIEGE_NEAR of a direct hero hitter, both at the second that hitter hit.
      const near = new Set(), unknown = new Set();
      const owners = trace.heroes.flatMap((h, i) => h.team === owner ? [i] : []);
      for (const { sec, at } of direct) {
        for (const i of owners) {
          if (near.has(i) || life(i, sec) === 0) continue;
          const st = stateAt(trace, i, sec);
          if (!at || !st || at.t !== sec || st.t !== sec) unknown.add(i);
          else if (st.alive && dist(st, at) <= SIEGE_NEAR) {
            near.add(i);
            unknown.delete(i);
          }
        }
      }
      const fell = deaths.find((d) => d >= r.from - 1 && d <= r.to + 15);
      const start = owners.map(i => life(i, r.from));
      const deadAtStart = start.every(v => v === 0 || v === 1) ? start.filter(v => v === 0).length : null;
      // hits: every [second, hero] of it, for a caller that needs who hit within part of it.
      out.push({ building: target, name, owner, from: r.from, to: r.to, hitters: [...new Set(r.hits.map((h) => h[1]))], hits: r.hits.map(([sec, h]) => [sec, h]), near: [...near], unknown_near: direct.length ? [...unknown] : owners, dead_owners_at_start: deadAtStart, spot, fell_at: fell ?? null, same_name: /_tower4$/.test(name) });
    }
  }
  return out.sort((x, y) => x.from - y.from);
}
