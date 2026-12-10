/**
 * macro_report: team Smokes of Deceit, power-rune activations, buybacks, and late-game buyback context
 * from the parsed replay trace (PR-05).
 *
 * Pure, deterministic, facts only.
 * - Unknown is not false: absent trace arrays (`smokes`, `runes`, `buybacks`, `deaths`, `net_worth`)
 *   produce `null` + explicit `gaps`, never `0` or `false`.
 * - Never claims who saw whom or whether a player held liquid/reliable gold (`net_worth` is total net
 *   worth, not unspent gold — explicitly noted in `gaps`).
 */
import { lazyDataJson } from '../data/jsonLoader.js';
import { boughtBackAfter, netWorthGraph, realDeaths, traceClock, traceHeroIndex, traceRegion } from '../../packages/review-engine/src/trace/index.js';
import { heroOfName } from '../../packages/review-engine/src/trace/query.js';
import { gameEnd } from '../../packages/review-engine/src/trace/tools/shared.js';
import { patchForGame } from './patchData.js';
import { roshanTakesSummary } from './roshanReport.js';

const ITEM_NAMES = lazyDataJson('reference/data/names.json', { pick: 'items' });

export const SMOKE_GROUP_SEC = 3;
export const SMOKE_MAX_DURATION_SEC = 50;
export const SMOKE_OUTCOME_SEC = 20;
export const BUYBACK_DEATH_WINDOW_SEC = 60;
export const BUYBACK_COOLDOWN_SEC = 480;
export const LATE_DEATH_MIN_SEC = 1800;
export const LATE_DEATH_POST_RESPAWN_WINDOW_SEC = 60;
export const PRE_DEATH_BB_DRAIN_MIN_SEC = 1500;
const OBJECTIVE_BUILDING_RE = /_(tower\d|melee_rax|range_rax|fort)(_(top|mid|bot))?$/;
const buildingOwnerTeam = (name) => (/goodguys/.test(name) ? 2 : /badguys/.test(name) ? 3 : null);
const shortBuildingKey = (name) => String(name ?? '').replace(/^npc_dota_(?:goodguys|badguys)_/, '').replace(/^npc_dota_/, '');

/**
 * Determine when `heroIndex` respawned after dying at `deathT` from 1 Hz `states[heroIndex].alive`.
 * Advances to the first observed `alive === 0` sample in `[floor(deathT), ceil(deathT) + 2]` before
 * scanning for the next `alive === 1` up to `matchEnd` (`gameEnd(trace)` — never past the Ancient
 * falling into post-game), so neither death-second `alive === 1` buckets nor post-game resurrections
 * / missing post-game samples corrupt respawn status.
 */
function lateDeathRespawn(trace, heroIndex, deathT, bbAfter = null, matchEnd = null) {
  const alive = trace?.states?.[heroIndex]?.alive;
  if (!Array.isArray(alive) || !Number.isFinite(trace?.t0) || !Number.isFinite(trace?.n)) {
    return { respawnT: null, secondsDead: null, deadAtGameEnd: null, known: false };
  }
  const traceEnd = trace.t0 + trace.n - 1;
  const endSec = Number.isFinite(matchEnd) ? Math.min(traceEnd, Math.floor(matchEnd)) : traceEnd;
  const scanStart = Math.max(trace.t0, Math.floor(deathT));
  const scanEnd = Math.min(traceEnd, Math.ceil(deathT) + 2);
  let deadAt = null;
  for (let s = scanStart; s <= scanEnd; s += 1) {
    const idx = s - trace.t0;
    if (idx >= 0 && idx < alive.length && alive[idx] === 0) {
      deadAt = s;
      break;
    }
  }
  if (deadAt == null) {
    // Sub-second / same-bucket buyback can stay `alive === 1` in 1 Hz samples.
    if (typeof bbAfter === 'number' && bbAfter >= deathT && bbAfter - deathT <= 2 && bbAfter <= endSec + 0.5) {
      const rT = Math.round(bbAfter);
      return {
        respawnT: rT,
        secondsDead: Math.max(0, Math.round(bbAfter - deathT)),
        deadAtGameEnd: false,
        known: true,
      };
    }
    return { respawnT: null, secondsDead: null, deadAtGameEnd: null, known: false };
  }
  if (deadAt >= endSec) {
    return { respawnT: null, secondsDead: null, deadAtGameEnd: true, known: true };
  }
  for (let s = deadAt + 1; s <= endSec; s += 1) {
    const idx = s - trace.t0;
    if (idx >= alive.length) return { respawnT: null, secondsDead: null, deadAtGameEnd: null, known: false };
    const v = alive[idx];
    if (v === 1) {
      return {
        respawnT: s,
        secondsDead: Math.max(0, Math.round(s - deathT)),
        deadAtGameEnd: false,
        known: true,
      };
    }
    if (v !== 0) {
      return { respawnT: null, secondsDead: null, deadAtGameEnd: null, known: false };
    }
  }
  return { respawnT: null, secondsDead: null, deadAtGameEnd: true, known: true };
}

/** Count alive heroes on each side at `sec` (bounded by `maxSec` when given), or `null` if unsampled. */
function aliveCountAt(trace, team, sec, maxSec = null) {
  if (!Array.isArray(trace?.states) || !Number.isFinite(trace?.t0) || !Number.isFinite(trace?.n)) return null;
  const targetSec = Math.round(sec);
  if (Number.isFinite(maxSec) && targetSec > maxSec) return null;
  const idx = targetSec - trace.t0;
  if (idx < 0 || idx >= trace.n) return null;
  let myTeam = 0;
  let enemy = 0;
  for (let i = 0; i < (trace.heroes?.length ?? 0); i += 1) {
    const a = trace.states[i]?.alive?.[idx];
    if (a !== 0 && a !== 1) return null;
    if (a === 1) {
      if (trace.heroes[i].team === team) myTeam += 1;
      else enemy += 1;
    }
  }
  return { my_team: myTeam, enemy };
}
export const PRE_DEATH_PURCHASE_WINDOW_SEC = 90;
const MIN_DRAIN_ITEM_COST = 200;
const ESSENTIAL_OR_CONSUMABLE_ITEMS = new Set([
  'tpscroll',
  'ward_observer',
  'ward_sentry',
  'ward_dispenser',
  'smoke_of_deceit',
  'dust',
  'tango',
  'flask',
  'clarity',
  'enchanted_mango',
  'faerie_fire',
  'blood_grenade',
  'cheese',
  'aegis',
  'refresher_shard',
]);

const MAX_RUNES_LISTED = 40;
const MAX_LATE_DEATHS_LISTED = 15;
const MAX_GLYPHS_LISTED = 30;
const MAX_SCANS_LISTED = 30;
const MAX_WISDOM_LISTED = 24;
const MAX_TP_INTERRUPTS_LISTED = 24;
const XP_REASON_WISDOM = 4;

/** Read Trace v5 1 Hz `states[heroIndex].buyback_cd` just before `t` (or null when unavailable). */
function buybackCdAt(trace, heroIndex, t) {
  const arr = trace?.states?.[heroIndex]?.buyback_cd;
  if (!Array.isArray(arr) || !Number.isFinite(trace?.t0) || !Number.isFinite(t)) return null;
  const center = Math.floor(t) - trace.t0;
  for (const dt of [0, -1, -2, 1]) {
    const idx = center + dt;
    if (idx >= 0 && idx < arr.length && Number.isFinite(arr[idx]) && arr[idx] >= 0) {
      return arr[idx];
    }
  }
  return null;
}

/** Dota 2 buyback cost formula: 200 + floor(net_worth / 13). Null when net worth is unavailable. */
export function estimatedBuybackCost(netWorth) {
  return Number.isFinite(netWorth) && netWorth >= 0 ? 200 + Math.floor(netWorth / 13) : null;
}

/**
 * Sample post-death, pre-buyback liquid gold (`reliable_gold + unreliable_gold`) from Trace v5 state arrays.
 * Because `createTraceBuilder.addState` rounds 4 Hz samples into 1 Hz integer buckets (`Math.round(t)`),
 * bucket `sec` covers `[sec - 0.5, sec + 0.5)`. To guarantee the sampled balance is strictly AFTER death-gold
 * loss and strictly BEFORE any buyback deduction, we only read buckets satisfying:
 *   - `sec - 0.5 > deathT` (`sec >= floor(deathT + 0.5) + 1`),
 *   - `sec + 0.5 < buybackT` whenever a subsequent buyback timestamp exists, and
 *   - `states[heroIndex].alive[idx] === 0` when `alive` samples exist (confirming the hero is dead in that bucket).
 * Returns `null` when no strictly post-death, pre-buyback bucket is available (never substitutes 0 or pre-death gold).
 * @param {any} trace
 * @param {number} heroIndex
 * @param {number} deathT
 * @param {number | null} [buybackT]
 */
export function liquidGoldAfterDeath(trace, heroIndex, deathT, buybackT = null) {
  const st = trace?.states?.[heroIndex];
  if (!st || !Array.isArray(st.reliable_gold) || !Array.isArray(st.unreliable_gold) || !Number.isFinite(trace.t0) || !Number.isFinite(deathT)) {
    return null;
  }
  // Smallest integer bucket `sec` whose entire rounded interval `[sec - 0.5, sec + 0.5)` is strictly > deathT.
  const minSec = Math.floor(deathT + 0.5) + 1;
  const hasBb = Number.isFinite(buybackT);
  const hasAlive = Array.isArray(st.alive);
  for (let dt = 0; dt <= 2; dt += 1) {
    const sec = minSec + dt;
    // Entire rounded interval `[sec - 0.5, sec + 0.5)` must also lie strictly before any buyback.
    if (hasBb && sec + 0.5 >= buybackT) break;
    const idx = sec - trace.t0;
    if (idx < 0 || idx >= st.reliable_gold.length || idx >= st.unreliable_gold.length) continue;
    if (hasAlive && st.alive[idx] !== 0) continue;
    const rel = st.reliable_gold[idx];
    const unrel = st.unreliable_gold[idx];
    if (Number.isFinite(rel) && rel >= 0 && Number.isFinite(unrel) && unrel >= 0) {
      return {
        reliable_gold: Math.round(rel),
        unreliable_gold: Math.round(unrel),
        liquid_gold: Math.round(rel + unrel),
        sampled_at: traceClock(sec),
      };
    }
  }
  return null;
}

function heroKeyAt(trace, heroIndex) {
  return heroIndex >= 0 && heroIndex < (trace.heroes?.length ?? 0) ? trace.heroes[heroIndex].key : null;
}

/**
 * Group raw `trace.smokes` modifier rows (`[from, heroNameIdx, userNameIdx, to]`) into team smoke events.
 * Associates delayed ally smoke recipients (who gain `modifier_smoke_of_deceit` from the same caster while
 * the caster's smoke is still active) with the originating smoke cast instead of creating duplicate smokes.
 */
export function groupSmokes(trace) {
  if (!Array.isArray(trace?.smokes)) return null;
  // Collect explicit item_smoke_of_deceit use timestamps per caster when available in trace.item_uses.
  const smokeUsesByHero = new Map();
  if (Array.isArray(trace.item_uses)) {
    for (const u of trace.item_uses) {
      if (!Array.isArray(u) || !Number.isFinite(u[0])) continue;
      if (trace.names?.[u[2]] !== 'item_smoke_of_deceit') continue;
      const hi = heroOfName(trace, u[1]);
      if (hi < 0) continue;
      const hk = trace.heroes[hi].key;
      const list = smokeUsesByHero.get(hk) ?? [];
      list.push(u[0]);
      smokeUsesByHero.set(hk, list);
    }
    for (const list of smokeUsesByHero.values()) list.sort((a, b) => a - b);
  }
  const hasNewSmokeUseBetween = (user, fromT, toT) => {
    const uses = user ? smokeUsesByHero.get(user) : null;
    if (!uses?.length) return false;
    return uses.some((ut) => ut > fromT + 0.5 && ut <= toT + 0.5);
  };

  const rows = trace.smokes
    .map((r) => {
      if (!Array.isArray(r) || !Number.isFinite(r[0])) return null;
      const hi = heroOfName(trace, r[1]);
      if (hi < 0) return null;
      const ui = heroOfName(trace, r[2]);
      return {
        from: r[0],
        to: Number.isFinite(r[3]) ? r[3] : null,
        heroIndex: hi,
        hero: trace.heroes[hi].key,
        team: trace.heroes[hi].team,
        user: ui >= 0 ? trace.heroes[ui].key : null,
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.from - b.from);

  const groups = [];
  for (const row of rows) {
    const prev = groups.findLast((g) => {
      if (g.team !== row.team) return false;
      const dt = row.from - g.from;
      if (dt < 0) return false;
      // Same-instant burst (within 3 s) with matching or unknown caster, unless a fresh item use occurred.
      if (dt <= SMOKE_GROUP_SEC) {
        if (row.user && g.used_by && row.user !== g.used_by) return false;
        if (row.user && hasNewSmokeUseBetween(row.user, g.from, row.from)) return false;
        return !g.heroes.includes(row.hero);
      }
      // Delayed ally acquiring smoke from the same caster while that smoke is still active (<= 45 s).
      if (!row.user || g.used_by !== row.user) return false;
      if (row.hero === row.user || g.heroes.includes(row.hero)) return false;
      if (dt > SMOKE_MAX_DURATION_SEC) return false;
      if (hasNewSmokeUseBetween(row.user, g.from, row.from)) return false;
      const activeUntil = g.casterOpen ? null : g.casterEnd != null ? g.casterEnd : (g.ends.length ? Math.max(...g.ends) : null);
      if (activeUntil != null && row.from > activeUntil + 0.5) return false;
      return true;
    });
    if (prev) {
      if (!prev.heroes.includes(row.hero)) prev.heroes.push(row.hero);
      if (!prev.used_by && row.user) prev.used_by = row.user;
      if (row.user && row.hero === row.user) {
        if (row.to != null) prev.casterEnd = row.to;
        else prev.casterOpen = true;
      }
      if (row.to != null) {
        prev.ends.push(row.to);
      } else {
        prev.hasOpenEnd = true;
      }
    } else {
      groups.push({
        from: row.from,
        team: row.team,
        used_by: row.user,
        casterEnd: row.user && row.hero === row.user && row.to != null ? row.to : null,
        casterOpen: Boolean(row.user && row.hero === row.user && row.to == null),
        heroes: [row.hero],
        ends: row.to != null ? [row.to] : [],
        hasOpenEnd: row.to == null,
      });
    }
  }
  return groups;
}

export function macroReport(trace, args = {}, ctx = {}) {
  const h = traceHeroIndex(trace, args.hero);
  if (h < 0) return { error: 'unknown_hero', heroes: (trace?.heroes ?? []).map((x) => x.key) };
  const key = trace.heroes[h].key;
  const team = trace.heroes[h].team;
  const myNpc = Array.isArray(trace.names) ? trace.names.indexOf(trace.heroes[h].npc) : -1;
  const pd = patchForGame(trace.match_id, ctx.match ?? null);
  const patchItems = pd?.items ?? null;
  const isCompositeItem = (short) => {
    const def = patchItems?.[short];
    if (!def || typeof def !== 'object') return false;
    if (Array.isArray(def.components) && def.components.some((c) => typeof c === 'string' && c.length > 0)) return true;
    if (Number(patchItems?.[`recipe_${short}`]?.cost) > 0) return true;
    if (def.created === true) return true;
    return false;
  };
  const itemCostOf = (rawName) => {
    const short = String(rawName ?? '').replace(/^item_/, '');
    if (!short) return null;
    const c = pd?.items?.[short]?.cost ?? ITEM_NAMES[short]?.cost ?? null;
    return Number.isFinite(c) && c >= 0 ? c : null;
  };
  const sideOf = (tm) => (tm === team ? 'my_team' : 'enemy');
  const traceEnd = Number.isFinite(trace.t0) && Number.isFinite(trace.n) ? trace.t0 + trace.n - 1 : null;
  const hasDeaths = Array.isArray(trace.deaths);
  const deaths = hasDeaths
    ? realDeaths(trace)
      .map((d) => {
        const vi = heroOfName(trace, d[1]);
        return vi >= 0 ? { t: d[0], heroIndex: vi, hero: trace.heroes[vi].key, team: trace.heroes[vi].team } : null;
      })
      .filter(Boolean)
    : null;
  const nwGraph = netWorthGraph(trace);
  const nwAt = (heroIndex, t) => {
    const arr = nwGraph?.[heroIndex];
    if (!Array.isArray(arr) || !arr.length) return null;
    const min = Math.floor(t / 60);
    if (min < 0 || min >= arr.length) return null;
    return Number.isFinite(arr[min]) ? arr[min] : null;
  };

  // --- 1. Team Smokes of Deceit ---
  const groupedSmokes = groupSmokes(trace);
  const hasSmokeEvents = Array.isArray(trace.smoke_events);
  const smokeEvents = hasSmokeEvents ? trace.smoke_events : null;
  let smokesList = null;
  let myTeamSmokesTotal = null;
  let enemySmokesTotal = null;
  let myTeamSmokesWithEnemyDeath = null;
  let enemySmokesWithMyDeath = null;
  let myTeamSmokesOutcomeUnknown = null;
  let enemySmokesOutcomeUnknown = null;
  if (groupedSmokes) {
    smokesList = groupedSmokes.map((g, idx) => {
      const side = sideOf(g.team);
      const breakT = g.ends.length ? Math.min(...g.ends) : null;
      const lastEndT = g.ends.length && !g.hasOpenEnd ? Math.max(...g.ends) : null;
      let outcome = null;
      if (deaths && breakT != null && (traceEnd == null || breakT + SMOKE_OUTCOME_SEC <= traceEnd)) {
        const winDeaths = deaths
          .filter((d) => d.t >= breakT && d.t <= breakT + SMOKE_OUTCOME_SEC)
          .sort((a, b) => a.t - b.t);
        const myD = winDeaths.filter((d) => d.team === team).length;
        const enD = winDeaths.filter((d) => d.team !== team).length;
        const firstSide = winDeaths.length ? sideOf(winDeaths[0].team) : null;
        const oppDeaths = side === 'my_team' ? enD : myD;
        outcome = {
          my_team_deaths: myD,
          enemy_deaths: enD,
          first_death_side: firstSide,
          smoke_side_got_kill: oppDeaths > 0,
        };
      }
      let smokeV6 = null;
      if (smokeEvents) {
        const members = smokeEvents.filter((ev) => (
          ev
          && typeof ev.hero === 'string'
          && g.heroes.includes(ev.hero)
          && Number.isFinite(ev.from)
          && ev.from >= g.from - 0.5
          && ev.from <= g.from + SMOKE_MAX_DURATION_SEC
          && (!g.used_by || !ev.user || ev.user === g.used_by)
        ));
        const originEv = (g.used_by ? members.find((m) => m.hero === g.used_by && Array.isArray(m.start_xy)) : null)
          ?? members.find((m) => Array.isArray(m.start_xy))
          ?? null;
        // Align strictly with the earliest break (<= 0.1 s same-tick slack) so later teammate removals
        // never overwrite the first break's cause; preserve null whenever simultaneous removals disagree.
        const earliestEndEvs = breakT != null
          ? members.filter((m) => Number.isFinite(m.to) && Math.abs(m.to - breakT) <= 0.1)
          : [];
        const endEv = earliestEndEvs.find((m) => Array.isArray(m.end_xy)) ?? null;
        const uniqueCauses = new Set(earliestEndEvs.map((m) => (typeof m.end_cause === 'string' && m.end_cause ? m.end_cause : null)));
        const endCause = uniqueCauses.size === 1 ? [...uniqueCauses][0] : null;
        smokeV6 = {
          start_place: originEv ? traceRegion(originEv.start_xy[0], originEv.start_xy[1]) : null,
          end_place: endEv ? traceRegion(endEv.end_xy[0], endEv.end_xy[1]) : null,
          end_cause: endCause,
        };
      }
      return {
        ref: `macro:${key}:smoke:${idx + 1}`,
        clock: traceClock(g.from),
        t: Math.round(g.from),
        side,
        used_by: g.used_by,
        heroes: g.heroes,
        heroes_count: g.heroes.length,
        i_was_smoked: g.heroes.includes(key),
        ended_at: breakT != null ? traceClock(breakT) : null,
        duration_s: breakT != null ? Math.max(0, Math.round(breakT - g.from)) : null,
        ...(lastEndT != null && lastEndT !== breakT ? { last_hero_unsmoked_at: traceClock(lastEndT) } : {}),
        ...(smokeV6 ? smokeV6 : {}),
        outcome_within_20s_of_break: outcome,
      };
    });
    const mine = smokesList.filter((s) => s.side === 'my_team');
    const theirs = smokesList.filter((s) => s.side === 'enemy');
    myTeamSmokesTotal = mine.length;
    enemySmokesTotal = theirs.length;
    myTeamSmokesOutcomeUnknown = mine.filter((s) => s.outcome_within_20s_of_break == null).length;
    enemySmokesOutcomeUnknown = theirs.filter((s) => s.outcome_within_20s_of_break == null).length;
    myTeamSmokesWithEnemyDeath = deaths && myTeamSmokesOutcomeUnknown === 0
      ? mine.filter((s) => s.outcome_within_20s_of_break.smoke_side_got_kill === true).length
      : null;
    enemySmokesWithMyDeath = deaths && enemySmokesOutcomeUnknown === 0
      ? theirs.filter((s) => s.outcome_within_20s_of_break.smoke_side_got_kill === true).length
      : null;
  }

  // --- 2. Power Rune Activations ---
  let runesList = null;
  let myTeamRunesTotal = null;
  let enemyRunesTotal = null;
  let myRunesTotal = null;
  let runesByKind = null;
  if (Array.isArray(trace.runes)) {
    const parsed = trace.runes
      .map((r) => {
        if (!Array.isArray(r) || !Number.isFinite(r[0]) || typeof r[2] !== 'string') return null;
        const hi = heroOfName(trace, r[1]);
        if (hi < 0) return null;
        return {
          clock: traceClock(r[0]),
          t: Math.round(r[0]),
          side: sideOf(trace.heroes[hi].team),
          hero: trace.heroes[hi].key,
          kind: r[2],
          duration_s: Number.isFinite(r[3]) ? Math.max(0, Math.round(r[3] - r[0])) : null,
        };
      })
      .filter(Boolean)
      .sort((a, b) => a.t - b.t);
    myTeamRunesTotal = parsed.filter((r) => r.side === 'my_team').length;
    enemyRunesTotal = parsed.filter((r) => r.side === 'enemy').length;
    myRunesTotal = parsed.filter((r) => r.hero === key).length;
    runesByKind = {};
    for (const r of parsed) {
      if (!runesByKind[r.kind]) runesByKind[r.kind] = { my_team: 0, enemy: 0 };
      runesByKind[r.kind][r.side] += 1;
    }
    runesList = parsed.slice(0, MAX_RUNES_LISTED).map((r, idx) => ({ ref: `macro:${key}:rune:${idx + 1}`, ...r }));
  }

  // --- 3. Buybacks & Late-Game (30:00+) Player Deaths ---
  let buybacksList = null;
  let myTeamBuybacksTotal = null;
  let enemyBuybacksTotal = null;
  let myBuybacksTotal = null;
  let diebackEventsTotal = null;
  let buybacksOutcomeUnknown = null;
  let myLateDeaths = null;
  let preDeathBuybackDrains = null;
  let unsampledDrainLiquidGold = 0;
  const hasLiquidGold = Array.isArray(trace?.states?.[h]?.reliable_gold) && Array.isArray(trace?.states?.[h]?.unreliable_gold);
  const hasPurchases = Array.isArray(trace.purchases);
  const hasBuildings = Array.isArray(trace.buildings);
  let unsampledLateDeathLiquidGold = 0;
  let unsampledLateDeathRespawn = 0;
  let unsampledLateDeathAlive5s = 0;
  let lateDeathRoshanDataMissing = false;
  let lateDeathRoshanDamageMissing = false;
  let lateDeathRoshanSideUnknown = false;
  let lateDeathBuildingsMissing = false;

  if (Array.isArray(trace.buybacks)) {
    const sortedBb = trace.buybacks
      .filter((b) => Array.isArray(b) && Number.isFinite(b[0]) && Number.isInteger(b[1]) && heroKeyAt(trace, b[1]))
      .slice()
      .sort((a, b) => a[0] - b[0]);

    buybacksList = sortedBb.map(([bt, hi], idx) => {
      const hKey = trace.heroes[hi].key;
      const nw = nwAt(hi, bt);
      let diedWithin60s = null;
      let diedDuringCd = null;
      if (deaths) {
        const nextDeath = deaths.find((d) => d.heroIndex === hi && d.t > bt);
        if (nextDeath && nextDeath.t <= bt + BUYBACK_DEATH_WINDOW_SEC) diedWithin60s = true;
        else if (traceEnd == null || bt + BUYBACK_DEATH_WINDOW_SEC <= traceEnd) diedWithin60s = false;
        if (nextDeath && nextDeath.t <= bt + BUYBACK_COOLDOWN_SEC) diedDuringCd = true;
        else if (traceEnd == null || bt + BUYBACK_COOLDOWN_SEC <= traceEnd) diedDuringCd = false;
      }
      return {
        ref: `macro:${key}:bb:${idx + 1}`,
        clock: traceClock(bt),
        t: Math.round(bt),
        side: sideOf(trace.heroes[hi].team),
        hero: hKey,
        died_within_60s_after_buyback: diedWithin60s,
        died_during_480s_cooldown: diedDuringCd,
        net_worth_at_minute: nw,
        estimated_buyback_cost: estimatedBuybackCost(nw),
      };
    });
    myTeamBuybacksTotal = buybacksList.filter((b) => b.side === 'my_team').length;
    enemyBuybacksTotal = buybacksList.filter((b) => b.side === 'enemy').length;
    myBuybacksTotal = buybacksList.filter((b) => b.hero === key).length;
    buybacksOutcomeUnknown = buybacksList.filter((b) => b.died_within_60s_after_buyback == null).length;
    diebackEventsTotal = deaths && buybacksOutcomeUnknown === 0
      ? buybacksList.filter((b) => b.died_within_60s_after_buyback === true).length
      : null;

    if (deaths) {
      const myBbs = sortedBb.filter(([, hi]) => hi === h).map(([bt]) => bt);
      const isOnBuybackCd = (t) => {
        const cdSample = buybackCdAt(trace, h, t);
        if (cdSample != null) return cdSample > 0;
        return myBbs.some((bt) => bt < t && t - bt < BUYBACK_COOLDOWN_SEC);
      };
      const myLateDeathRows = deaths
        .filter((d) => d.heroIndex === h && d.t >= LATE_DEATH_MIN_SEC)
        .slice(0, MAX_LATE_DEATHS_LISTED);
      const myAllDeathsSorted = deaths
        .filter((d) => d.heroIndex === h)
        .sort((a, b) => a.t - b.t);
      const roshanSummary = myLateDeathRows.length > 0 ? roshanTakesSummary(trace) : null;
      const knowsRoshan = Boolean(roshanSummary && (roshanSummary.knowsKills || roshanSummary.knowsItems));
      if (myLateDeathRows.length > 0) {
        if (!hasBuildings) lateDeathBuildingsMissing = true;
        if (!knowsRoshan) lateDeathRoshanDataMissing = true;
        else if (!roshanSummary.knowsHits) lateDeathRoshanDamageMissing = true;
      }

      const matchEnd = traceEnd != null ? Math.min(traceEnd, gameEnd(trace)) : null;
      const matchEndSec = matchEnd != null ? Math.floor(matchEnd) : null;

      myLateDeaths = myLateDeathRows.map((d, idx) => {
        const bbAfter = boughtBackAfter(trace, h, d.t);
        const onCd = isOnBuybackCd(d.t);
        const nw = nwAt(h, d.t);
        const bbCost = estimatedBuybackCost(nw);
        const lg = hasLiquidGold ? liquidGoldAfterDeath(trace, h, d.t, typeof bbAfter === 'number' ? bbAfter : null) : null;
        if (hasLiquidGold && !lg) unsampledLateDeathLiquidGold += 1;

        const resp = lateDeathRespawn(trace, h, d.t, typeof bbAfter === 'number' ? bbAfter : null, matchEnd);
        if (!resp.known) unsampledLateDeathRespawn += 1;
        const alive5s = aliveCountAt(trace, team, Math.round(d.t) + 5, matchEndSec);
        if (alive5s == null) unsampledLateDeathAlive5s += 1;

        const nextMyDeath = myAllDeathsSorted.find((x) => x.t > d.t + 1) ?? null;
        let windowEnd = null;
        if (typeof bbAfter === 'number') {
          const bbCap = resp.respawnT != null ? Math.min(resp.respawnT, Math.ceil(bbAfter) + 2) : bbAfter;
          windowEnd = matchEnd != null ? Math.min(bbCap, matchEnd) : bbCap;
        } else if (resp.known && resp.respawnT != null) {
          windowEnd = Math.min(
            resp.respawnT + LATE_DEATH_POST_RESPAWN_WINDOW_SEC,
            nextMyDeath ? nextMyDeath.t : Infinity,
            matchEnd ?? Infinity,
          );
        } else if (resp.deadAtGameEnd === true && matchEnd != null) {
          windowEnd = matchEnd;
        }

        let buildingsLost = null;
        if (hasBuildings && windowEnd != null) {
          buildingsLost = trace.buildings
            .filter((b) => {
              if (!Array.isArray(b) || !Number.isFinite(b[0]) || b[0] < d.t || b[0] > windowEnd) return false;
              const rawName = trace.names?.[b[1]];
              if (typeof rawName !== 'string' || !OBJECTIVE_BUILDING_RE.test(rawName)) return false;
              return buildingOwnerTeam(rawName) === team;
            })
            .sort((a, b) => a[0] - b[0])
            .map((b) => {
              const whileDead = resp.deadAtGameEnd === true
                ? true
                : resp.respawnT != null
                  ? b[0] < resp.respawnT
                  : null;
              const secAfterRespawn = whileDead === false && resp.respawnT != null
                ? Math.max(0, Math.floor(b[0]) - resp.respawnT)
                : null;
              return {
                building: shortBuildingKey(trace.names[b[1]]),
                clock: traceClock(b[0]),
                while_dead: whileDead,
                ...(secAfterRespawn != null ? { seconds_after_respawn: secAfterRespawn } : {}),
              };
            });
        }

        let enemyRoshan = null;
        if (knowsRoshan && windowEnd != null) {
          const overlapping = roshanSummary.takes.filter((tk) => {
            const endT = tk.killedT ?? tk.aegisPickupT;
            if (endT == null) return false;
            const startT = tk.attemptStartT ?? endT;
            return endT >= d.t && startT <= windowEnd;
          });
          if (overlapping.some((tk) => tk.side == null)) {
            lateDeathRoshanSideUnknown = true;
          }
          const enemyTake = overlapping.find((tk) => tk.side != null && tk.side !== team) ?? null;
          if (enemyTake) {
            const endT = enemyTake.killedT ?? enemyTake.aegisPickupT;
            const refT = enemyTake.attemptStartT ?? endT;
            const whileDead = resp.deadAtGameEnd === true
              ? true
              : resp.respawnT != null
                ? refT < resp.respawnT
                : null;
            const secAfterRespawn = whileDead === false && resp.respawnT != null
              ? Math.max(0, Math.floor(refT) - resp.respawnT)
              : null;
            enemyRoshan = {
              attempt_started: enemyTake.attemptStartT != null ? traceClock(enemyTake.attemptStartT) : null,
              killed_at: enemyTake.killedT != null ? traceClock(enemyTake.killedT) : null,
              ...(enemyTake.killedT == null && enemyTake.aegisPickupT != null
                ? { aegis_picked_up_at: traceClock(enemyTake.aegisPickupT) }
                : {}),
              while_dead: whileDead,
              ...(secAfterRespawn != null ? { seconds_after_respawn: secAfterRespawn } : {}),
            };
          }
        }

        return {
          ref: `macro:${key}:ld:${idx + 1}`,
          clock: traceClock(d.t),
          t: Math.round(d.t),
          bought_back: bbAfter === null ? null : typeof bbAfter === 'number' ? traceClock(bbAfter) : false,
          on_buyback_cooldown: onCd,
          net_worth_at_minute: nw,
          estimated_buyback_cost: bbCost,
          reliable_gold: lg ? lg.reliable_gold : null,
          unreliable_gold: lg ? lg.unreliable_gold : null,
          liquid_gold: lg ? lg.liquid_gold : null,
          had_liquid_gold_for_buyback: lg && bbCost != null ? lg.liquid_gold >= bbCost : null,
          respawned: resp.respawnT != null ? traceClock(resp.respawnT) : null,
          seconds_dead: resp.secondsDead,
          ...(resp.deadAtGameEnd === true ? { dead_at_game_end: true } : {}),
          alive_5s_after_death: alive5s,
          my_team_buildings_lost: buildingsLost,
          enemy_roshan: enemyRoshan,
        };
      });

      // Pre-death buyback drains (25:00+): non-essential purchases within 90 s prior to a death where
      // buyback was off cooldown yet liquid gold fell below `200 + floor(net_worth / 13)`.
      if (hasLiquidGold && nwGraph && hasPurchases && myNpc >= 0) {
        const drains = [];
        for (const d of deaths) {
          if (d.heroIndex !== h || d.t < PRE_DEATH_BB_DRAIN_MIN_SEC) continue;
          if (isOnBuybackCd(d.t)) continue;
          const bbAfter = boughtBackAfter(trace, h, d.t);
          const nw = nwAt(h, d.t);
          const bbCost = estimatedBuybackCost(nw);
          const lg = liquidGoldAfterDeath(trace, h, d.t, typeof bbAfter === 'number' ? bbAfter : null);
          if (!lg) {
            unsampledDrainLiquidGold += 1;
            continue;
          }
          if (bbCost == null || lg.liquid_gold >= bbCost) continue;
          const recent = [];
          let totalSpent = 0;
          for (const p of trace.purchases) {
            if (!Array.isArray(p) || p[1] !== myNpc || !Number.isFinite(p[0])) continue;
            if (p[0] < d.t - PRE_DEATH_PURCHASE_WINDOW_SEC || p[0] > d.t) continue;
            const rawItem = trace.names?.[p[2]];
            const short = typeof rawItem === 'string' ? rawItem.replace(/^item_/, '') : '';
            if (!short || ESSENTIAL_OR_CONSUMABLE_ITEMS.has(short) || isCompositeItem(short)) continue;
            const cost = itemCostOf(rawItem);
            if (cost == null || cost < MIN_DRAIN_ITEM_COST) continue;
            totalSpent += cost;
            recent.push({ clock: traceClock(p[0]), t: Math.round(p[0]), item: short, cost });
          }
          if (recent.length > 0 && lg.liquid_gold + totalSpent >= bbCost) {
            recent.sort((a, b) => a.t - b.t);
            drains.push({
              ref: `macro:${key}:bbdrain:${drains.length + 1}`,
              death_clock: traceClock(d.t),
              t: Math.round(d.t),
              estimated_buyback_cost: bbCost,
              liquid_gold_after_death: lg.liquid_gold,
              deficit: bbCost - lg.liquid_gold,
              total_spent_in_90s: totalSpent,
              purchases_in_90s_before: recent.map(({ t: _t, ...rest }) => rest),
            });
          }
        }
        preDeathBuybackDrains = drains.length === 0 && unsampledDrainLiquidGold > 0 ? null : drains;
      }
    }
  }

  // --- 4. Team Glyphs & Scans (Trace v5) ---
  let glyphsList = null;
  let myTeamGlyphsTotal = null;
  let enemyGlyphsTotal = null;
  if (Array.isArray(trace.glyphs)) {
    const parsed = trace.glyphs
      .filter((g) => Array.isArray(g) && Number.isFinite(g[0]) && (g[1] === 2 || g[1] === 3))
      .slice()
      .sort((a, b) => a[0] - b[0]);
    myTeamGlyphsTotal = parsed.filter((g) => g[1] === team).length;
    enemyGlyphsTotal = parsed.filter((g) => g[1] !== team).length;
    glyphsList = parsed.slice(0, MAX_GLYPHS_LISTED).map((g, idx) => ({
      ref: `macro:${key}:glyph:${idx + 1}`,
      clock: traceClock(g[0]),
      t: Math.round(g[0]),
      side: sideOf(g[1]),
    }));
  }

  let scansList = null;
  let myTeamScansTotal = null;
  let enemyScansTotal = null;
  if (Array.isArray(trace.scans)) {
    const parsed = trace.scans
      .filter((s) => Array.isArray(s) && Number.isFinite(s[0]) && (s[1] === 2 || s[1] === 3))
      .slice()
      .sort((a, b) => a[0] - b[0]);
    myTeamScansTotal = parsed.filter((s) => s[1] === team).length;
    enemyScansTotal = parsed.filter((s) => s[1] !== team).length;
    scansList = parsed.slice(0, MAX_SCANS_LISTED).map((s, idx) => ({
      ref: `macro:${key}:scan:${idx + 1}`,
      clock: traceClock(s[0]),
      t: Math.round(s[0]),
      side: sideOf(s[1]),
      region: Number.isFinite(s[2]) && Number.isFinite(s[3]) ? traceRegion(s[2], s[3]) : null,
    }));
  }

  // --- 5. Wisdom Shrine / Tome XP Grants (Trace v5 `xp_sources` reason 4) ---
  // Note: one Wisdom Shrine grants XP to both the activator and the lowest-XP ally (two recipient rows in
  // `xp_sources`), so this ledger tracks per-recipient XP grants and team XP totals — never distinct shrine activations.
  let wisdomGrantsList = null;
  let myTeamWisdomRecipientRows = null;
  let enemyWisdomRecipientRows = null;
  let myTeamWisdomXp = null;
  let enemyWisdomXp = null;
  if (Array.isArray(trace.xp_sources)) {
    const parsed = trace.xp_sources
      .map((r) => {
        if (!Array.isArray(r) || !Number.isFinite(r[0]) || r[2] !== XP_REASON_WISDOM || !Number.isFinite(r[3]) || !(r[3] > 0)) return null;
        const hi = heroOfName(trace, r[1]);
        if (hi < 0) return null;
        const minute = Math.trunc(r[0]);
        const from = minute * 60;
        const to = from + 59;
        return {
          minute,
          from,
          to,
          window: `${traceClock(from)}–${traceClock(to)}`,
          side: sideOf(trace.heroes[hi].team),
          hero: trace.heroes[hi].key,
          xp: Math.round(r[3]),
        };
      })
      .filter(Boolean)
      .sort((a, b) => a.minute - b.minute || a.hero.localeCompare(b.hero));
    const myW = parsed.filter((w) => w.side === 'my_team');
    const enW = parsed.filter((w) => w.side === 'enemy');
    myTeamWisdomRecipientRows = myW.length;
    enemyWisdomRecipientRows = enW.length;
    myTeamWisdomXp = myW.reduce((s, w) => s + w.xp, 0);
    enemyWisdomXp = enW.reduce((s, w) => s + w.xp, 0);
    wisdomGrantsList = parsed.slice(0, MAX_WISDOM_LISTED).map((w, idx) => ({
      ref: `macro:${key}:wisdom:${idx + 1}`,
      ...w,
    }));
  }

  // --- 6. TP Channel Completion & Interrupt Telemetry (Trace v6 `tp_events`) ---
  const hasTpEvents = Array.isArray(trace.tp_events);
  let tpSummary = null;
  if (hasTpEvents) {
    const heroTeamByKey = new Map((trace.heroes ?? []).map((heroRow) => [heroRow.key, heroRow.team]));
    const parsedTps = trace.tp_events
      .map((ev) => {
        if (!ev || !Number.isFinite(ev.t) || typeof ev.hero !== 'string') return null;
        const hTeam = heroTeamByKey.get(ev.hero);
        if (hTeam == null) return null;
        return {
          t: ev.t,
          hero: ev.hero,
          side: sideOf(hTeam),
          item: typeof ev.item === 'string' ? ev.item.replace(/^item_/, '') : 'tpscroll',
          from_place: Array.isArray(ev.from_xy) && ev.from_xy.length >= 2 ? traceRegion(ev.from_xy[0], ev.from_xy[1]) : null,
          outcome: ev.outcome === 'completed' || ev.outcome === 'interrupted' ? ev.outcome : null,
          interrupted_at: Number.isFinite(ev.interrupted_at) ? traceClock(ev.interrupted_at) : null,
          interrupted_by: typeof ev.interrupted_by === 'string' ? ev.interrupted_by : null,
          interrupt_cause: typeof ev.interrupt_cause === 'string' ? ev.interrupt_cause : null,
        };
      })
      .filter(Boolean)
      .sort((a, b) => a.t - b.t || a.hero.localeCompare(b.hero));
    const myTps = parsedTps.filter((x) => x.side === 'my_team');
    const enemyTps = parsedTps.filter((x) => x.side === 'enemy');
    const myUnknown = myTps.filter((x) => x.outcome == null).length;
    const enemyUnknown = enemyTps.filter((x) => x.outcome == null).length;
    const myInterrupted = myTps.filter((x) => x.outcome === 'interrupted');
    const enemyInterrupted = enemyTps.filter((x) => x.outcome === 'interrupted');
    const interruptedList = parsedTps
      .filter((x) => x.outcome === 'interrupted')
      .slice(0, MAX_TP_INTERRUPTS_LISTED)
      .map((x, idx) => ({
        ref: `macro:${key}:tp:${idx + 1}`,
        clock: traceClock(x.t),
        t: Math.round(x.t),
        hero: x.hero,
        side: x.side,
        item: x.item,
        from_place: x.from_place,
        interrupted_at: x.interrupted_at,
        interrupted_by: x.interrupted_by,
        interrupt_cause: x.interrupt_cause,
      }));
    tpSummary = {
      my_team_tps_total: myTps.length,
      enemy_tps_total: enemyTps.length,
      my_team_tps_interrupted: myUnknown === 0 ? myInterrupted.length : null,
      enemy_tps_interrupted: enemyUnknown === 0 ? enemyInterrupted.length : null,
      ...(myUnknown > 0 ? { my_team_tps_outcome_unknown: myUnknown } : {}),
      ...(enemyUnknown > 0 ? { enemy_tps_outcome_unknown: enemyUnknown } : {}),
      interrupted_tps: interruptedList,
    };
  }

  const gaps = [
    ...(groupedSmokes == null ? [{ topic: 'smokes', reason: 'no_smokes_in_trace' }] : []),
    ...(runesList == null
      ? [{ topic: 'runes', reason: 'no_runes_in_trace' }]
      : [{ topic: 'runes_unlogged', reason: wisdomGrantsList != null ? 'only_power_rune_activations_and_wisdom_recipient_xp_logged_not_bottled_runes' : 'only_power_rune_activations_logged_not_bottled_runes_or_wisdom_shrines' }]),
    ...(wisdomGrantsList == null
      ? [{ topic: 'wisdom_xp_grants', reason: 'no_xp_sources_in_trace' }]
      : [{ topic: 'wisdom_shrine_activations', reason: 'xp_sources_logs_per_recipient_shared_xp_grants_not_distinct_shrine_activation_count' }]),
    ...(buybacksList == null ? [{ topic: 'buybacks', reason: 'no_buybacks_in_trace' }] : []),
    ...(!hasDeaths ? [{ topic: 'deaths', reason: 'no_deaths_in_trace' }] : []),
    ...(!nwGraph ? [{ topic: 'buyback_cost', reason: 'no_net_worth_graph_in_trace' }] : []),
    ...(!hasLiquidGold
      ? [{ topic: 'liquid_gold', reason: 'net_worth_only_not_unspent_gold_or_reliable_gold' }]
      : unsampledLateDeathLiquidGold > 0
        ? [{ topic: 'liquid_gold', reason: 'liquid_gold_unsampled_for_some_late_deaths', count: unsampledLateDeathLiquidGold }]
        : []),
    ...(preDeathBuybackDrains == null
      ? [{
        topic: 'pre_death_buyback_drains',
        reason: !hasLiquidGold
          ? 'no_liquid_gold_in_trace'
          : !hasPurchases
            ? 'no_purchases_in_trace'
            : !nwGraph
              ? 'no_net_worth_graph_in_trace'
              : unsampledDrainLiquidGold > 0
                ? 'liquid_gold_unsampled_for_post_25m_deaths'
                : 'missing_buybacks_or_deaths_in_trace',
        ...(unsampledDrainLiquidGold > 0 ? { count: unsampledDrainLiquidGold } : {}),
      }]
      : unsampledDrainLiquidGold > 0
        ? [{ topic: 'pre_death_buyback_drains', reason: 'liquid_gold_unsampled_for_some_post_25m_deaths', count: unsampledDrainLiquidGold }]
        : []),
    ...(unsampledLateDeathRespawn > 0
      ? [{ topic: 'late_death_respawn', reason: 'alive_samples_missing_or_incomplete_for_some_late_deaths', count: unsampledLateDeathRespawn }]
      : []),
    ...(unsampledLateDeathAlive5s > 0
      ? [{ topic: 'late_death_alive_counts', reason: 'alive_samples_missing_5s_after_some_late_deaths', count: unsampledLateDeathAlive5s }]
      : []),
    ...(lateDeathBuildingsMissing ? [{ topic: 'late_death_buildings', reason: 'no_buildings_in_trace' }] : []),
    ...(lateDeathRoshanDataMissing ? [{ topic: 'late_death_roshan', reason: 'no_roshan_kills_or_items_in_trace' }] : []),
    ...(lateDeathRoshanDamageMissing ? [{ topic: 'late_death_roshan_attempt', reason: 'no_roshan_damage_in_trace' }] : []),
    ...(lateDeathRoshanSideUnknown ? [{ topic: 'late_death_roshan', reason: 'roshan_taking_side_unknown' }] : []),
    ...(glyphsList == null ? [{ topic: 'glyphs', reason: 'no_glyphs_in_trace' }] : []),
    ...(scansList == null ? [{ topic: 'scans', reason: 'no_scans_in_trace' }] : []),
  ];

  const firstAffordableUnusedBuyback = Array.isArray(myLateDeaths)
    ? (myLateDeaths.find(
      (d) => d
        && d.bought_back === false
        && d.on_buyback_cooldown === false
        && d.had_liquid_gold_for_buyback === true
        && typeof d.clock === 'string',
    ) ?? null)
    : null;

  return {
    ref: `macro:${key}`,
    ref_scope: 'summary',
    hero: key,
    my_team_smokes_total: myTeamSmokesTotal,
    enemy_smokes_total: enemySmokesTotal,
    my_team_smokes_with_enemy_death_within_20s: myTeamSmokesWithEnemyDeath,
    enemy_smokes_with_my_team_death_within_20s: enemySmokesWithMyDeath,
    ...(myTeamSmokesOutcomeUnknown ? { my_team_smokes_outcome_unknown: myTeamSmokesOutcomeUnknown } : {}),
    ...(enemySmokesOutcomeUnknown ? { enemy_smokes_outcome_unknown: enemySmokesOutcomeUnknown } : {}),
    smokes: smokesList,
    my_team_power_runes_total: myTeamRunesTotal,
    enemy_power_runes_total: enemyRunesTotal,
    my_power_runes_total: myRunesTotal,
    power_runes_by_kind: runesByKind,
    runes: runesList,
    my_team_buybacks_total: myTeamBuybacksTotal,
    enemy_buybacks_total: enemyBuybacksTotal,
    my_buybacks_total: myBuybacksTotal,
    diebacks_within_60s_total: diebackEventsTotal,
    ...(buybacksOutcomeUnknown ? { buybacks_60s_outcome_unknown: buybacksOutcomeUnknown } : {}),
    ...(firstAffordableUnusedBuyback ? {
      first_affordable_unused_buyback: {
        ref: firstAffordableUnusedBuyback.ref,
        clock: firstAffordableUnusedBuyback.clock,
        t: firstAffordableUnusedBuyback.t,
        liquid_gold: firstAffordableUnusedBuyback.liquid_gold,
        estimated_buyback_cost: firstAffordableUnusedBuyback.estimated_buyback_cost,
        respawned: firstAffordableUnusedBuyback.respawned,
        seconds_dead: firstAffordableUnusedBuyback.seconds_dead,
        ...(firstAffordableUnusedBuyback.dead_at_game_end === true ? { dead_at_game_end: true } : {}),
        alive_5s_after_death: firstAffordableUnusedBuyback.alive_5s_after_death,
        my_team_buildings_lost: firstAffordableUnusedBuyback.my_team_buildings_lost,
        enemy_roshan: firstAffordableUnusedBuyback.enemy_roshan,
      },
    } : {}),
    buybacks: buybacksList,
    my_late_deaths_after_30_00: myLateDeaths,
    pre_death_buyback_drains: preDeathBuybackDrains,
    my_team_glyphs_total: myTeamGlyphsTotal,
    enemy_glyphs_total: enemyGlyphsTotal,
    glyphs: glyphsList,
    my_team_scans_total: myTeamScansTotal,
    enemy_scans_total: enemyScansTotal,
    scans: scansList,
    my_team_wisdom_xp_recipients_total: myTeamWisdomRecipientRows,
    enemy_wisdom_xp_recipients_total: enemyWisdomRecipientRows,
    my_team_wisdom_xp_total: myTeamWisdomXp,
    enemy_wisdom_xp_total: enemyWisdomXp,
    wisdom_xp_grants: wisdomGrantsList,
    ...(tpSummary ? tpSummary : {}),
    rule: hasLiquidGold
      ? 'smokes associate modifier_smoke_of_deceit recipients (including allies who walk into the caster while the smoke is active) with the originating smoke cast and report deaths in the 20 s after earliest smoke removal (removal is broken or expired — the log does not distinguish); runes cover power-rune buff activations only (not bottled runes or wisdom shrines); buyback_cost_estimate = 200 + floor(net_worth / 13) and liquid_gold = reliable_gold + unreliable_gold sampled after death before any buyback; each 30:00+ death reports respawn timing from 1 Hz alive samples, 5 s post-death alive counts, and my-team objective buildings (excluding fillers) plus overlapping enemy Roshan takes in [death, respawn + 60 s] (capped at buyback time when bought back, or trace end if dead at game end); pre_death_buyback_drains flags deaths >= 25:00 off buyback CD where liquid_gold < buyback_cost and non-essential purchases (>= 200g) in the 90 s prior totaled at least the deficit'
      : 'smokes associate modifier_smoke_of_deceit recipients (including allies who walk into the caster while the smoke is active) with the originating smoke cast and report deaths in the 20 s after earliest smoke removal (removal is broken or expired — the log does not distinguish); runes cover power-rune buff activations only (not bottled runes or wisdom shrines); buyback_cost_estimate = 200 + floor(net_worth / 13) from net worth (unspent/reliable gold is unknown); each 30:00+ death reports respawn timing from 1 Hz alive samples, 5 s post-death alive counts, and my-team objective buildings (excluding fillers) plus overlapping enemy Roshan takes in [death, respawn + 60 s] (capped at buyback time when bought back, or trace end if dead at game end)',
    gaps,
  };
}

export const MACRO_TOOL = {
  name: 'macro_report',
  description: 'Team smokes (`macro:<hero>:smoke:<n>` + 20s post-break deaths), power-rune activations, buybacks (`macro:<hero>:bb:<n>`, 60s diebacks, 480s CD), and late-game 30:00+ death buyback cost context.',
  input_schema: {
    type: 'object',
    properties: { hero: { type: 'string', description: 'Hero key, e.g. "beastmaster".' } },
    required: ['hero'],
    additionalProperties: false,
  },
  run: macroReport,
};
