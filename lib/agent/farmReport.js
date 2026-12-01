/**
 * farm_report: what the other side was doing — who on each team was getting
 * richer, stretch by stretch and inside each window one side was ahead, and
 * whether the enemy stood by the buildings the player's team took.
 *
 * Told from one hero's side (use the player). The money is, in this order:
 * - the match data's per-minute gold of each player (OpenDota `gold_t`,
 *   gold earned), with last hits (`lh_t`) when it has them;
 * - else the replay's per-minute net worth of each hero (`trace.net_worth`);
 * - else none, a stated gap. The answer says which it is, and the two are not
 *   mixed in one answer.
 *
 * Facts only: a hero who gained the most in a window was the richest-growing,
 * not proof the enemy "let them farm"; enemies near a building as it fell
 * were near, not proof they defended it.
 */
import { HEROES_BY_KEY, STATIC_HEROES } from '../../packages/review-engine/src/staticHeroes.js';
import {
  FARM_NEAR,
  STATE_NEAR,
  matchOverview,
  netWorthGraph,
  observedWaveFrontsAt,
  ownerHeroOfName,
  traceClock,
  traceRegion,
  waveFrontSourceOf,
} from '../../packages/review-engine/src/trace/index.js';
import { windowReport } from './windowReport.js';
import { roleFromReplay } from './roleFromReplay.js';
import { goldBySource, goldDifference, hasReplayXp, hasReplayXpSources, xpBySource, xpGainForRange } from './goldSources.js';

const STRETCH = 10;
const NEAR = 2200;
export const CORE_FARM_OVERLAP_DIST = 1400;
export const CORE_FARM_OVERLAP_FROM_SEC = 600;
export const CORE_FARM_OVERLAP_TO_SEC = 1500;
export const IDLE_MIN_SEC = 25;
const IDLE_START_SEC = 600;
const MAX_IDLE_LISTED = 3;
const FARM_KILL_KINDS = new Set(['l', 'n', 'u']);
/** Buildings that are objectives: towers, barracks, the Ancient. */
const OBJECTIVE = /_(tower\d|melee_rax|range_rax|fort)(_(top|mid|bot))?$/;
const BY_ID = new Map(Object.values(STATIC_HEROES).map((h) => [h.id, h]));
const slugOf = (hero) => String(hero ?? '').trim().toLowerCase().replace(/^npc_dota_hero_/, '').replace(/[\s-]+/g, '_');
const inOwnBase = (x, y, team) => (team === 2 ? (x < -4600 && y < -4200) : (x > 4200 && y > 3800));
const round1 = (n) => Math.round(n * 10) / 10;
const teamOfBuildingName = (name) => (/goodguys/.test(name) ? 2 : /badguys/.test(name) ? 3 : null);

function csPerMinBy5mOf(trace, seatIndex, seatKey, myNpc, money, match, endSec) {
  const endMin = Math.floor(endSec / 60);
  if (endMin < 5) {
    return { value: null, gap: { topic: 'cs_per_min_by_5m', reason: 'game_shorter_than_5m' } };
  }
  // Source 1: money.lastHits series (OpenDota lh_t or replay running LH count).
  let lhSeries = money?.lastHits?.get(seatKey) ?? null;
  if (!lhSeries && Array.isArray(match?.players)) {
    const heroId = trace.heroes.find((h) => h.key === seatKey)?.hero_id ?? HEROES_BY_KEY.get(seatKey)?.id ?? null;
    const mp = heroId != null ? match.players.find((p) => p?.hero_id === heroId) : null;
    if (Array.isArray(mp?.lh_t) && mp.lh_t.length >= 6) lhSeries = mp.lh_t;
  }
  // Source 2: hero state cumulative last_hits samples (when present in trace.states).
  if (!lhSeries) {
    const stateLh = trace.states?.[seatIndex]?.last_hits;
    if (Array.isArray(stateLh) && Number.isFinite(trace.t0)) {
      const derived = [];
      let anyFinite = false;
      for (let m = 0; m <= endMin; m += 1) {
        const idx = Math.min(stateLh.length - 1, m * 60 - trace.t0);
        let v = null;
        for (let k = idx; k >= Math.max(0, idx - 15); k -= 1) {
          if (k >= 0 && k < stateLh.length && Number.isFinite(stateLh[k]) && stateLh[k] >= 0) {
            v = stateLh[k];
            anyFinite = true;
            break;
          }
        }
        derived.push(v);
      }
      if (anyFinite && derived.length >= 6) lhSeries = derived;
    }
  }
  // Source 3: replay trace.creep_kills cumulative running last-hit column (r[3]), which includes summon kills.
  // Never fall back to counting direct-hero creep_kills rows because that silently omits summon farm.
  if (!lhSeries && Array.isArray(trace.creep_kills) && trace.creep_kills.length > 0 && myNpc >= 0) {
    const rows = trace.creep_kills
      .filter((r) => r[1] === myNpc && Number.isFinite(r[0]))
      .sort((a, b) => a[0] - b[0]);
    if (rows.length > 0 && rows.some((r) => Number.isInteger(r[3]))) {
      const firstCounted = rows.find((r) => Number.isInteger(r[3]));
      const derived = [];
      let v = null;
      let k = 0;
      let seen = false;
      let counted = false;
      for (let m = 0; m <= endMin; m += 1) {
        if (m === 0) {
          derived.push(0);
          continue;
        }
        const cutoff = m === endMin ? endSec + 0.5 : m * 60;
        while (k < rows.length && rows[k][0] < cutoff) {
          seen = true;
          if (Number.isInteger(rows[k][3])) {
            v = rows[k][3];
            counted = true;
          }
          k += 1;
        }
        if (counted) {
          derived.push(v);
        } else if (seen) {
          derived.push(null);
        } else {
          // With zero prior rows and >1 cumulative LH on the first counted row, unseen summon kills
          // cannot be split across earlier boundaries -> keep them unknown (null), matching benchmarks.js.
          derived.push(firstCounted && firstCounted[3] <= 1 ? 0 : null);
        }
      }
      lhSeries = derived;
    } else {
      return { value: null, gap: { topic: 'cs_per_min_by_5m', reason: 'cumulative_last_hits_not_in_trace' } };
    }
  }
  if (Array.isArray(lhSeries) && lhSeries.length >= 6) {
    const lastMin = Math.min(endMin, lhSeries.length - 1);
    const buckets = [];
    let anyUnknown = false;
    for (let a = 0; a < lastMin; a += 5) {
      const b = Math.min(a + 5, lastMin);
      if (b <= a) break;
      const startV = lhSeries[a];
      const endV = lhSeries[b];
      const cs = Number.isFinite(startV) && Number.isFinite(endV) ? Math.max(0, Math.round(endV - startV)) : null;
      if (cs == null) anyUnknown = true;
      buckets.push({
        clock: `${a}:00–${b}:00`,
        cs,
        cs_per_min: cs != null ? round1(cs / (b - a)) : null,
      });
    }
    return {
      value: buckets,
      gap: anyUnknown ? { topic: 'cs_per_min_by_5m', reason: 'cumulative_last_hit_boundaries_incomplete' } : null,
    };
  }
  return { value: null, gap: { topic: 'cs_per_min_by_5m', reason: 'no_last_hit_series_or_creep_kills' } };
}

function farmZonesAfter10Of(trace, seatIndex, myNpc, team, endSec) {
  if (endSec < IDLE_START_SEC) {
    return { value: null, gap: { topic: 'farm_zones_after_10_00', reason: 'game_shorter_than_10m' } };
  }
  if (!Array.isArray(trace.creep_kills)) {
    return { value: null, gap: { topic: 'farm_zones_after_10_00', reason: 'no_creep_kills_in_trace' } };
  }
  const locArr = Array.isArray(trace.creep_kill_loc) && trace.creep_kill_loc.length === trace.creep_kills.length
    ? trace.creep_kill_loc
    : null;
  if (!locArr) {
    return { value: null, gap: { topic: 'farm_zones_after_10_00', reason: 'creep_kill_locality_not_in_trace' } };
  }
  const st = trace.states?.[seatIndex];
  const hasHeroPos = Boolean(st && Array.isArray(st.x) && Array.isArray(st.y) && Number.isFinite(trace.t0));
  const hasAnyExplicitLoc = locArr.some((loc) => Array.isArray(loc) && Number.isFinite(loc[0]) && Number.isFinite(loc[1]) && !(loc[0] === 0 && loc[1] === 0));
  if (myNpc < 0 || (!hasHeroPos && !hasAnyExplicitLoc)) {
    return { value: null, gap: { topic: 'farm_zones_after_10_00', reason: 'no_hero_positions_in_trace' } };
  }
  let ownTriangle = 0;
  let ownJungle = 0;
  let riverAndLanes = 0;
  let enemyHalf = 0;
  let unknownZone = 0;
  let unverifiedLocality = 0;
  let missingPos = 0;
  for (let i = 0; i < trace.creep_kills.length; i += 1) {
    const r = trace.creep_kills[i];
    if (r[1] !== myNpc || !FARM_KILL_KINDS.has(r[2]) || !Number.isFinite(r[0]) || r[0] < IDLE_START_SEC) continue;
    const loc = locArr[i];
    let x = null;
    let y = null;
    if (Array.isArray(loc) && Number.isFinite(loc[0]) && Number.isFinite(loc[1]) && !(loc[0] === 0 && loc[1] === 0)) {
      x = loc[0];
      y = loc[1];
    } else if (loc === 1) {
      if (hasHeroPos) {
        const k = Math.round(r[0]) - trace.t0;
        x = k >= 0 && k < st.x.length ? st.x[k] : null;
        y = k >= 0 && k < st.y.length ? st.y[k] : null;
      }
      if (x == null || y == null) {
        unknownZone += 1;
        missingPos += 1;
        continue;
      }
    } else {
      // Illusion kill, unknown attacker_illusion, or spell/DoT kill without explicit coordinates:
      // locality is not established, so never assign it to the real hero's sampled position.
      unknownZone += 1;
      unverifiedLocality += 1;
      continue;
    }
    const reg = traceRegion(x, y);
    if (team === 2) {
      if (reg === 'radiant_top_jungle') ownTriangle += 1;
      else if (reg === 'radiant_bot_jungle') ownJungle += 1;
      else if (reg.startsWith('dire_')) enemyHalf += 1;
      else riverAndLanes += 1;
    } else if (team === 3) {
      if (reg === 'dire_bot_jungle') ownTriangle += 1;
      else if (reg === 'dire_top_jungle') ownJungle += 1;
      else if (reg.startsWith('radiant_')) enemyHalf += 1;
      else riverAndLanes += 1;
    } else {
      riverAndLanes += 1;
    }
  }
  const totalPlaced = ownTriangle + ownJungle + riverAndLanes + enemyHalf;
  if (totalPlaced === 0 && unknownZone > 0 && unverifiedLocality === 0) {
    return {
      value: null,
      gap: { topic: 'farm_zones_after_10_00', reason: 'hero_positions_missing_for_post_10m_creep_kills', unplaced_kills: missingPos },
    };
  }
  if (totalPlaced === 0 && unverifiedLocality > 0) {
    return {
      value: {
        own_triangle: 0,
        own_jungle: 0,
        river_and_lanes: 0,
        enemy_half: 0,
        unknown_zone: unknownZone,
        total_placed_kills: 0,
        safe_farm_pct: null,
        enemy_half_pct: null,
      },
      gap: {
        topic: 'farm_zones_after_10_00',
        reason: 'post_10m_creep_kills_lack_verified_locality',
        unknown_zone_kills: unknownZone,
        unverified_locality_kills: unverifiedLocality,
        ...(missingPos > 0 ? { missing_position_kills: missingPos } : {}),
      },
    };
  }
  return {
    value: {
      own_triangle: ownTriangle,
      own_jungle: ownJungle,
      river_and_lanes: riverAndLanes,
      enemy_half: enemyHalf,
      unknown_zone: unknownZone,
      total_placed_kills: totalPlaced,
      ...(missingPos > 0 ? { unplaced_kills: missingPos } : {}),
      safe_farm_pct: totalPlaced > 0 ? Math.round(((ownTriangle + ownJungle) / totalPlaced) * 100) : null,
      enemy_half_pct: totalPlaced > 0 ? Math.round((enemyHalf / totalPlaced) * 100) : null,
    },
    gap: unknownZone > 0
      ? {
        topic: 'farm_zones_after_10_00',
        reason: unverifiedLocality > 0
          ? 'some_post_10m_creep_kills_lack_verified_locality'
          : 'some_post_10m_creep_kills_unplaced',
        unknown_zone_kills: unknownZone,
        ...(unverifiedLocality > 0 ? { unverified_locality_kills: unverifiedLocality } : {}),
        ...(missingPos > 0 ? { missing_position_kills: missingPos } : {}),
      }
      : null,
  };
}

/**
 * 10:00–25:00 allied core farm overlap: seconds where the player and at least one allied core are
 * both `doing === 'farming'` (matching `heroStateAt` semantics) within `CORE_FARM_OVERLAP_DIST` (1,400 units).
 * Returns `null` + gap whenever roles, creep kills, damage logs, or hero positions are missing.
 */
function coreFarmOverlapOf(trace, seatIndex, team, endSec, match) {
  const endWin = Math.min(CORE_FARM_OVERLAP_TO_SEC, Math.floor(endSec));
  if (endWin < CORE_FARM_OVERLAP_FROM_SEC) {
    return { seconds: null, byAlly: null, gap: { topic: 'core_farm_overlap_seconds', reason: 'game_shorter_than_10m' } };
  }
  if (!Array.isArray(trace.creep_kills)) {
    return { seconds: null, byAlly: null, gap: { topic: 'core_farm_overlap_seconds', reason: 'no_creep_kills_in_trace' } };
  }
  const locArr = Array.isArray(trace.creep_kill_loc) && trace.creep_kill_loc.length === trace.creep_kills.length
    ? trace.creep_kill_loc
    : null;
  if (!locArr) {
    return { seconds: null, byAlly: null, gap: { topic: 'core_farm_overlap_seconds', reason: 'creep_kill_locality_not_in_trace' } };
  }
  if (!Array.isArray(trace.states) || !Array.isArray(trace.damage) || !Number.isFinite(trace.t0)) {
    return { seconds: null, byAlly: null, gap: { topic: 'core_farm_overlap_seconds', reason: 'missing_states_or_damage_in_trace' } };
  }
  const allies = trace.heroes
    .map((h, i) => ({ h, i }))
    .filter(({ h, i }) => h.team === team && i !== seatIndex);
  if (!allies.length) {
    return { seconds: null, byAlly: null, gap: { topic: 'core_farm_overlap_seconds', reason: 'no_allied_heroes_in_trace' } };
  }
  const allyRoles = allies.map((a) => ({ ...a, role: roleFromReplay(trace, a.h.key, match) }));
  if (allyRoles.some((a) => !a.role?.kind)) {
    return { seconds: null, byAlly: null, gap: { topic: 'core_farm_overlap_seconds', reason: 'allied_roles_not_established' } };
  }
  const alliedCores = allyRoles.filter((a) => a.role.kind === 'core');
  if (!alliedCores.length) {
    return { seconds: 0, byAlly: {}, gap: null };
  }

  const span = endWin - CORE_FARM_OVERLAP_FROM_SEC + 1;
  const watched = [seatIndex, ...alliedCores.map((a) => a.i)];
  const watchedSet = new Set(watched);
  const npcToSeat = new Map();
  for (let i = 0; i < trace.heroes.length; i += 1) {
    const ni = trace.names.indexOf(trace.heroes[i].npc);
    if (ni >= 0) npcToSeat.set(ni, i);
  }
  if (!watched.every((i) => trace.names.indexOf(trace.heroes[i].npc) >= 0 && trace.states[i])) {
    return { seconds: null, byAlly: null, gap: { topic: 'core_farm_overlap_seconds', reason: 'missing_hero_states_or_names' } };
  }

  const creepNear = new Map(watched.map((i) => [i, new Uint8Array(span)]));
  const busy = new Map(watched.map((i) => [i, new Uint8Array(span)]));
  let unverifiedLocalityKills = 0;

  for (let i = 0; i < trace.creep_kills.length; i += 1) {
    const r = trace.creep_kills[i];
    if (!FARM_KILL_KINDS.has(r[2]) || !Number.isFinite(r[0])) continue;
    const seat = npcToSeat.get(r[1]);
    if (seat == null || !watchedSet.has(seat)) continue;
    if (r[0] < CORE_FARM_OVERLAP_FROM_SEC - FARM_NEAR || r[0] > endWin + FARM_NEAR) continue;
    const loc = locArr[i];
    let isLocal = false;
    if (loc === 1) {
      isLocal = true;
    } else if (Array.isArray(loc) && Number.isFinite(loc[0]) && Number.isFinite(loc[1]) && !(loc[0] === 0 && loc[1] === 0)) {
      const st = trace.states[seat];
      const ki = Math.round(r[0]) - trace.t0;
      const hx = ki >= 0 && ki < trace.n ? st?.x?.[ki] : null;
      const hy = ki >= 0 && ki < trace.n ? st?.y?.[ki] : null;
      if (hx == null || hy == null) {
        unverifiedLocalityKills += 1;
        continue;
      }
      isLocal = Math.hypot(hx - loc[0], hy - loc[1]) <= CORE_FARM_OVERLAP_DIST;
    } else {
      // Illusion / spell / unknown-locality kill: cannot establish whether farm happened near the real hero.
      unverifiedLocalityKills += 1;
      continue;
    }
    if (!isLocal) continue;
    const lo = Math.max(CORE_FARM_OVERLAP_FROM_SEC, Math.ceil(r[0] - FARM_NEAR));
    const hi = Math.min(endWin, Math.floor(r[0] + FARM_NEAR));
    const mask = creepNear.get(seat);
    for (let s = lo; s <= hi; s += 1) mask[s - CORE_FARM_OVERLAP_FROM_SEC] = 1;
  }

  if (unverifiedLocalityKills > 0) {
    return {
      seconds: null,
      byAlly: null,
      gap: { topic: 'core_farm_overlap_seconds', reason: 'unverified_creep_kill_locality', count: unverifiedLocalityKills },
    };
  }

  for (const d of trace.damage) {
    const sec = d[0];
    if (!Number.isFinite(sec) || sec < CORE_FARM_OVERLAP_FROM_SEC - STATE_NEAR || sec > endWin + STATE_NEAR) continue;
    const attOwner = ownerHeroOfName(trace, d[1]);
    const tgtSeat = npcToSeat.get(d[2]);
    const tgtName = trace.names?.[d[2]] ?? '';
    const markBusy = (seat) => {
      if (!watchedSet.has(seat)) return;
      const mask = busy.get(seat);
      const lo = Math.max(CORE_FARM_OVERLAP_FROM_SEC, Math.floor(sec) - STATE_NEAR);
      const hi = Math.min(endWin, Math.ceil(sec) + STATE_NEAR);
      for (let s = lo; s <= hi; s += 1) mask[s - CORE_FARM_OVERLAP_FROM_SEC] = 1;
    };
    if (attOwner && tgtSeat != null && trace.heroes[attOwner.hero].team !== trace.heroes[tgtSeat].team) {
      markBusy(attOwner.hero);
      markBusy(tgtSeat);
    } else if (attOwner && OBJECTIVE.test(tgtName)) {
      const bTeam = teamOfBuildingName(tgtName);
      if (bTeam != null && bTeam !== trace.heroes[attOwner.hero].team) markBusy(attOwner.hero);
    }
  }

  let overlapSeconds = 0;
  let missingPosSecs = 0;
  const byAlly = {};
  const mySt = trace.states[seatIndex];
  const myCreep = creepNear.get(seatIndex);
  const myBusy = busy.get(seatIndex);

  for (let off = 0; off < span; off += 1) {
    const s = CORE_FARM_OVERLAP_FROM_SEC + off;
    const k = s - trace.t0;
    const myAlive = k >= 0 && k < trace.n ? mySt.alive?.[k] : null;
    const myX = k >= 0 && k < trace.n ? mySt.x?.[k] : null;
    const myY = k >= 0 && k < trace.n ? mySt.y?.[k] : null;
    if (myAlive == null || (myAlive === 1 && (myX == null || myY == null))) {
      missingPosSecs += 1;
      continue;
    }
    if (myAlive !== 1 || inOwnBase(myX, myY, team) || !myCreep[off] || myBusy[off]) continue;
    let anyClose = false;
    for (const a of alliedCores) {
      const aSt = trace.states[a.i];
      const aAlive = k >= 0 && k < trace.n ? aSt.alive?.[k] : null;
      const aX = k >= 0 && k < trace.n ? aSt.x?.[k] : null;
      const aY = k >= 0 && k < trace.n ? aSt.y?.[k] : null;
      if (aAlive == null || (aAlive === 1 && (aX == null || aY == null))) {
        missingPosSecs += 1;
        continue;
      }
      if (aAlive !== 1 || inOwnBase(aX, aY, team) || !creepNear.get(a.i)[off] || busy.get(a.i)[off]) continue;
      if (Math.hypot(myX - aX, myY - aY) <= CORE_FARM_OVERLAP_DIST) {
        anyClose = true;
        byAlly[a.h.key] = (byAlly[a.h.key] ?? 0) + 1;
      }
    }
    if (anyClose) overlapSeconds += 1;
  }

  if (missingPosSecs > 0) {
    return {
      seconds: null,
      byAlly: null,
      gap: { topic: 'core_farm_overlap_seconds', reason: 'position_samples_missing_in_10_25_window', missing_seconds: missingPosSecs },
    };
  }
  return { seconds: overlapSeconds, byAlly, gap: null };
}

function totalGoldLostOnDyingOf(trace, myNpc) {
  if (!Array.isArray(trace.gold) || myNpc < 0 || !trace.gold.some((g) => g[2] === 1)) return null;
  let sum = 0;
  for (const g of trace.gold) {
    if (g[1] === myNpc && g[2] === 1 && Number.isFinite(g[3])) sum += Math.abs(g[3]);
  }
  return Math.round(sum);
}

function wavePushPresenceAfter10Of(trace, team, endSec) {
  const src = waveFrontSourceOf(trace);
  if (!src) {
    return { value: null, gap: { topic: 'wave_push_presence_after_10_00', reason: 'no_wave_or_lane_kill_data_in_trace' } };
  }
  const endMin = Math.floor(endSec / 60);
  if (endMin < 11) {
    return { value: null, gap: { topic: 'wave_push_presence_after_10_00', reason: 'game_shorter_than_11m' } };
  }
  const lanes = {
    top: { observed_minutes: 0, enemy_half_minutes: 0, river_minutes: 0, my_team_half_minutes: 0 },
    mid: { observed_minutes: 0, enemy_half_minutes: 0, river_minutes: 0, my_team_half_minutes: 0 },
    bot: { observed_minutes: 0, enemy_half_minutes: 0, river_minutes: 0, my_team_half_minutes: 0 },
  };
  for (let m = 11; m <= endMin; m += 1) {
    const fronts = observedWaveFrontsAt(trace, m * 60, { team });
    if (!fronts) continue;
    for (const lane of ['top', 'mid', 'bot']) {
      const f = fronts[lane];
      if (!f) continue;
      lanes[lane].observed_minutes += 1;
      if (f.half === 'enemy_half') lanes[lane].enemy_half_minutes += 1;
      else if (f.half === 'river') lanes[lane].river_minutes += 1;
      else if (f.half === 'my_team_half') lanes[lane].my_team_half_minutes += 1;
    }
  }
  return {
    value: {
      source: src,
      minutes_sampled: endMin - 10,
      lanes,
    },
    gap: null,
  };
}

/**
 * Contiguous stretches >= IDLE_MIN_SEC after 10:00 where the player is alive outside their own base
 * with no recorded creep/ward/courier kill, hero/building/Roshan damage, cast, item use, or smoke.
 * Unknown stays null with explicit gaps whenever required activity logs or position samples are missing.
 */
function idleStretchesOf(trace, seatIndex, key, team, endSec) {
  const missingLogs = [];
  if (!Array.isArray(trace.states) || !trace.states[seatIndex]) missingLogs.push('states');
  if (!Array.isArray(trace.creep_kills)) missingLogs.push('creep_kills');
  if (!Array.isArray(trace.damage)) missingLogs.push('damage');
  if (!Array.isArray(trace.roshan_damage)) missingLogs.push('roshan_damage');
  if (!Array.isArray(trace.casts)) missingLogs.push('casts');
  if (!Array.isArray(trace.item_uses)) missingLogs.push('item_uses');
  if (!Array.isArray(trace.smokes)) missingLogs.push('smokes');
  if (missingLogs.length) {
    return {
      summary: null,
      runs: null,
      missingSecs: null,
      gap: { topic: 'idle_stretches', reason: 'missing_activity_logs_in_trace', missing: missingLogs },
    };
  }
  const myNpc = trace.names.indexOf(trace.heroes[seatIndex].npc);
  if (myNpc < 0) {
    return {
      summary: null,
      runs: null,
      missingSecs: null,
      gap: { topic: 'idle_stretches', reason: 'hero_not_in_combat_log_names' },
    };
  }
  const lastSec = Math.floor(endSec);
  if (lastSec < IDLE_START_SEC) {
    return { summary: null, runs: [], missingSecs: [], gap: null };
  }

  const active = new Set();
  const markTime = (t) => {
    if (!Number.isFinite(t)) return;
    active.add(Math.floor(t));
    active.add(Math.round(t));
  };
  for (const r of trace.creep_kills) if (r[1] === myNpc) markTime(r[0]);
  for (const r of trace.damage) if ((r[1] === myNpc || r[2] === myNpc) && r[4] > 0) active.add(r[0]);
  for (const r of trace.roshan_damage) if (r[1] === myNpc && r[2] > 0) active.add(r[0]);
  for (const r of trace.casts) if (r[1] === myNpc) markTime(r[0]);
  for (const r of trace.item_uses) if (r[1] === myNpc) markTime(r[0]);
  for (const r of trace.smokes) {
    if (r[1] !== myNpc || !Number.isFinite(r[0])) continue;
    const sFrom = Math.max(IDLE_START_SEC, Math.floor(r[0]));
    const sTo = Math.min(lastSec, Math.ceil(Number.isFinite(r[3]) ? r[3] : Math.min(lastSec, r[0] + 45)));
    for (let s = sFrom; s <= sTo; s += 1) active.add(s);
  }

  const st = trace.states[seatIndex];
  const runs = [];
  const missingSecs = [];
  let curFrom = -1;
  let curTo = -1;
  const flush = () => {
    if (curFrom >= 0) {
      const dur = curTo - curFrom + 1;
      if (dur >= IDLE_MIN_SEC) {
        const regCounts = new Map();
        for (let s = curFrom; s <= curTo; s += 1) {
          const k = s - trace.t0;
          const reg = traceRegion(st.x[k], st.y[k]);
          regCounts.set(reg, (regCounts.get(reg) ?? 0) + 1);
        }
        const dominantRegion = [...regCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
        runs.push({ fromSec: curFrom, toSec: curTo, duration_s: dur, dominant_region: dominantRegion });
      }
      curFrom = -1;
      curTo = -1;
    }
  };

  for (let s = IDLE_START_SEC; s <= lastSec; s += 1) {
    const k = s - trace.t0;
    const alive = k >= 0 && k < trace.n ? st.alive?.[k] : null;
    if (alive == null || (alive === 1 && (st.x?.[k] == null || st.y?.[k] == null))) {
      flush();
      missingSecs.push(s);
      continue;
    }
    if (alive === 0 || inOwnBase(st.x[k], st.y[k], team) || active.has(s)) {
      flush();
      continue;
    }
    if (curFrom < 0) curFrom = s;
    curTo = s;
  }
  flush();

  const totalIdleSec = runs.reduce((acc, r) => acc + r.duration_s, 0);
  const longest = runs
    .slice()
    .sort((a, b) => b.duration_s - a.duration_s || a.fromSec - b.fromSec)
    .slice(0, MAX_IDLE_LISTED)
    .map((r, idx) => ({
      ref: `farm:${key}:i${idx + 1}`,
      from: traceClock(r.fromSec),
      to: traceClock(r.toSec),
      t: r.fromSec,
      duration_s: r.duration_s,
      dominant_region: r.dominant_region,
    }));

  return {
    summary: {
      total_seconds: missingSecs.length === 0 ? totalIdleSec : null,
      stretches_count: missingSecs.length === 0 ? runs.length : null,
      ...(missingSecs.length > 0 ? { missing_position_seconds: missingSecs.length } : {}),
      longest_stretches: longest,
    },
    runs,
    missingSecs,
    gap: missingSecs.length > 0
      ? { topic: 'idle_stretches', reason: 'position_samples_missing_after_10_00', missing_seconds: missingSecs.length }
      : null,
  };
}

function farmGoldSplitOf(trace, myNpc, fromMin, toMin) {
  if (!Array.isArray(trace.gold) || myNpc < 0) return null;
  const s = goldBySource(trace, [myNpc], fromMin, toMin);
  if (!s) return null;
  const total = s.lane_creeps + s.neutrals;
  return {
    lane_creeps: s.lane_creeps,
    neutrals: s.neutrals,
    lane_share_pct: total > 0 ? Math.round((s.lane_creeps / total) * 100) : null,
    neutral_share_pct: total > 0 ? Math.round((s.neutrals / total) * 100) : null,
  };
}

/** Each hero's money by minute: { source, series: Map<heroKey, number[]>, lastHits: Map|null } or null. */
/**
 * `need`: the last minute of the game. A source whose every series reaches it is complete; the first complete
 * one is used. With none complete, the longest-reaching one is used and the minutes after it are unknown.
 */
export function moneyOf(trace, match, need) {
  const players = Array.isArray(match?.players) ? match.players : [];
  const keyOf = (id) => { const h = BY_ID.get(id); return h ? trace.heroes.find((x) => x.key === h.internalSlug || HEROES_BY_KEY.get(x.key)?.id === id)?.key ?? null : null; };
  const gold = new Map(); const lh = new Map();
  for (const p of players) {
    const key = keyOf(p?.hero_id);
    if (!key) continue;
    if (Array.isArray(p.gold_t) && p.gold_t.length) gold.set(key, p.gold_t);
    if (Array.isArray(p.lh_t) && p.lh_t.length) lh.set(key, p.lh_t);
  }
  // All ten or nothing: one hero missing would make the comparison a different one.
  const sources = [];
  if (gold.size === trace.heroes.length) sources.push({ source: 'match_data_gold_earned', series: gold, lastHits: lh.size === trace.heroes.length ? lh : null });
  // The replay's own gold log (trace.gold): what each hero earned, summed to each game minute — positive sums only
  // (a death's loss and selling are not earning). The income every hero gets over time is not in it; it is about the
  // same for every hero, so who gained more in a stretch reads the same. Last hits: the log's running count.
  const earned = replayEarned(trace);
  if (earned) sources.push(earned);
  // Only a graph that is one point a game minute (netWorthGraph): a sparser one would put the wrong minutes in a stretch.
  const nw = netWorthGraph(trace);
  if (nw) sources.push({ source: 'replay_net_worth', series: new Map(trace.heroes.map((h, i) => [h.key, nw[i]])), lastHits: null });
  // How far a source reaches: the last minute every one of its series has.
  const reach = (s) => Math.min(...[...s.series.values()].map((x) => x.length - 1));
  for (const s of sources) s.last = Math.min(reach(s), need);
  return sources.find((s) => s.last >= need) ?? sources.sort((a, b) => b.last - a.last)[0] ?? null;
}

/** Gold earned per the replay's log, cumulative to each game minute, and last hits from its running count; or null. */
export function replayEarned(trace) {
  if (!Array.isArray(trace.gold) || !trace.gold.length) return null;
  const last = Math.max(...trace.gold.map((g) => g[0]));
  if (!(last >= 1)) return null;
  const seats = trace.heroes.map((h) => trace.names.indexOf(h.npc));
  const series = new Map(); const lastHits = new Map(); let countsKnown = Array.isArray(trace.creep_kills);
  trace.heroes.forEach((h, i) => {
    const perMinute = new Array(last + 1).fill(0);
    // Include pre-horn non-starting-purse gold (e.g. first blood / bounty runes) in minute 0 while excluding 600g starting purse (reason=0, min<0).
    for (const g of trace.gold) {
      if (g[1] !== seats[i] || g[0] > last || g[2] === 6 || !(g[3] > 0)) continue;
      if (g[2] === 0 && g[0] < 0) continue;
      perMinute[Math.max(0, g[0])] += g[3];
    }
    // Value at minute m: earned before m:00 (as a per-minute series is read at whole minutes).
    const cum = [0]; for (let m = 1; m <= last; m += 1) cum.push(cum[m - 1] + perMinute[m - 1]);
    series.set(h.key, cum);
    if (countsKnown) {
      const rows = trace.creep_kills.filter((r) => r[1] === seats[i]).sort((a, b) => a[0] - b[0]);
      if (rows.length && !rows.some((r) => Number.isInteger(r[3]))) countsKnown = false;
      const firstCounted = rows.find((r) => Number.isInteger(r[3]));
      // At each minute: the last running count before it; null when prior summon kills cannot be placed
      // across earlier minute boundaries (first counted row > 1 before any direct hero kill row), or when
      // kill rows appeared without a running count.
      const lh = []; let v = 0; let k = 0; let seen = false; let counted = false;
      for (let m = 0; m <= last; m += 1) {
        if (m === 0) { lh.push(0); continue; }
        while (k < rows.length && rows[k][0] < m * 60) {
          seen = true;
          if (Number.isInteger(rows[k][3])) { v = rows[k][3]; counted = true; }
          k += 1;
        }
        if (counted) lh.push(v);
        else if (seen) lh.push(null);
        else lh.push(firstCounted && firstCounted[3] > 1 ? null : 0);
      }
      lastHits.set(h.key, lh);
    }
  });
  return { source: 'replay_gold_earned', series, lastHits: countsKnown ? lastHits : null };
}

export function farmReport(trace, args = {}, ctx = {}) {
  const slug = slugOf(args.hero);
  const seatIndex = trace.heroes.findIndex((h) => h.key === slug);
  const seat = seatIndex >= 0 ? trace.heroes[seatIndex] : null;
  if (!seat) return { error: 'unknown_hero', heroes: trace.heroes.map((h) => h.key) };
  const side = (team) => (team === seat.team ? 'my_team' : 'enemy');
  const overview = matchOverview(trace, {}, { perspective: seat.key, match: ctx.match ?? null });
  const end = overview.duration?.t ?? trace.t0 + trace.n - 1;
  const money = moneyOf(trace, ctx.match, Math.floor(end / 60));
  const myNpc = trace.names.indexOf(seat.npc);
  const idle = idleStretchesOf(trace, seatIndex, seat.key, seat.team, end);
  const csBy5m = csPerMinBy5mOf(trace, seatIndex, seat.key, myNpc, money, ctx.match ?? null, end);
  const farmZones = farmZonesAfter10Of(trace, seatIndex, myNpc, seat.team, end);
  const coreOverlap = coreFarmOverlapOf(trace, seatIndex, seat.team, end, ctx.match ?? null);
  const totalGoldLost = totalGoldLostOnDyingOf(trace, myNpc);
  const wavePush = wavePushPresenceAfter10Of(trace, seat.team, end);
  const hasXpSources = hasReplayXpSources(trace);
  const xpSourcesWhole = hasXpSources
    ? {
      me: myNpc >= 0 ? xpBySource(trace, [myNpc], -Infinity, Infinity) : null,
      my_team: xpBySource(trace, trace.heroes.filter((h) => side(h.team) === 'my_team').map((h) => trace.names.indexOf(h.npc)), -Infinity, Infinity),
      enemy: xpBySource(trace, trace.heroes.filter((h) => side(h.team) === 'enemy').map((h) => trace.names.indexOf(h.npc)), -Infinity, Infinity),
    }
    : null;
  const diagGaps = [
    ...(csBy5m.gap ? [csBy5m.gap] : []),
    ...(farmZones.gap ? [farmZones.gap] : []),
    ...(coreOverlap.gap ? [coreOverlap.gap] : []),
    ...(wavePush.gap ? [wavePush.gap] : []),
  ];

  // Buildings the player's team took, and which enemy heroes were alive and near as each fell.
  const at = (i, t) => { const s = trace.states[i]; const k = Math.round(t) - trace.t0; return k >= 0 && k < trace.n && s.x[k] != null ? { x: s.x[k], y: s.y[k], alive: s.alive[k] === 1 } : null; };
  const taken = overview.buildings.filter((b) => b.lost_by === 'enemy' && OBJECTIVE.test(b.building)).map((b, n) => {
    // The trace does not say where a building stands: "near" is near any living hero of the player's team.
    const team = trace.heroes.map((h, i) => ({ h, i })).filter(({ h }) => h.team === seat.team).map(({ i }) => at(i, b.t));
    const mine = team.filter((s) => s?.alive);
    const enemies = trace.heroes.map((h, i) => ({ h, i })).filter(({ h }) => h.team !== seat.team).map(({ h, i }) => ({ h, s: at(i, b.t) }));
    // Every hero of both sides sampled at that second, or nothing is concluded: an unsampled enemy may be alive
    // and near; an unsampled ally may have stood next to one.
    const enemiesKnown = enemies.every((e) => e.s);
    const known = enemiesKnown && team.every((s) => s) && mine.length > 0;
    const near = enemies.filter((e) => e.s?.alive && mine.some((m) => Math.hypot(m.x - e.s.x, m.y - e.s.y) <= NEAR)).map((e) => e.h.key);
    // Its own ref: a sentence about one building cites it, and the summary above stays the counts.
    return { ref: `farm:${seat.key}:b${n + 1}`, clock: b.clock, t: b.t, building: b.building, enemy_heroes_alive: enemiesKnown ? enemies.filter((e) => e.s.alive).length : null, ...(known ? { enemy_heroes_near_your_team: near } : { enemy_heroes_near_your_team: null }) };
  });

  const base = {
    ref: `farm:${seat.key}`, ref_scope: 'summary', hero: seat.key,
    told_from: { hero: seat.key, note: 'my_team is this hero\'s team' },
    my_idle_stretches_after_10_00: idle.summary,
    cs_per_min_by_5m: csBy5m.value,
    farm_zones_after_10_00: farmZones.value,
    core_farm_overlap_seconds: coreOverlap.seconds,
    ...(coreOverlap.byAlly && Object.keys(coreOverlap.byAlly).length ? { core_farm_overlap_by_ally: coreOverlap.byAlly } : {}),
    total_gold_lost_on_dying: totalGoldLost,
    wave_push_presence_after_10_00: wavePush.value,
    ...(xpSourcesWhole ? { xp_by_source_over_the_game: xpSourcesWhole } : {}),
    buildings_your_team_took_total: taken.length,
    // Of them, those with no enemy hero near any of the team's heroes as it fell (null where a position was not sampled).
    buildings_your_team_took_with_no_enemy_near: taken.filter((b) => Array.isArray(b.enemy_heroes_near_your_team) && b.enemy_heroes_near_your_team.length === 0).map((b) => b.clock),
    buildings_your_team_took: taken.map(({ t, ...b }) => b),
    near_rule: `an enemy hero is near when alive and within ${NEAR} of a living hero of the player's team at the second the building fell; the trace does not say where a building stands`,
  };
  if (!money) {
    const needNoMoney = Math.floor(end / 60);
    const hasXpNoMoney = hasReplayXp(trace);
    const wholeXp = hasXpNoMoney && needNoMoney > 0 ? xpGainForRange(trace, seat.team, 0, needNoMoney) : null;
    return {
      ...base,
      money: null,
      xp_gained_over_the_game: wholeXp ? wholeXp.xp_gained : null,
      gaps: [
        { topic: 'money_by_minute', reason: 'no_per_minute_gold_in_the_match_data_and_no_net_worth_in_the_replay' },
        { topic: 'gold_by_source', reason: 'no_gold_rows_in_trace' },
        ...(idle.gap ? [idle.gap] : []),
        ...(hasXpNoMoney && !hasXpSources ? [{ topic: 'experience_by_source', reason: 'total_xp_sampled_not_split_by_creep_vs_kill_source' }] : []),
        ...diagGaps,
      ],
    };
  }

  const need = Math.floor(end / 60);
  const { last } = money;
  // A gain over minutes the source does not reach is unknown — never the part it does reach, clamped.
  const gain = (key, a, b) => { if (b > last) return null; const s = money.series.get(key); const x = s[a]; const y = s[b]; return Number.isFinite(x) && Number.isFinite(y) ? y - x : null; };
  const lhGain = (key, a, b) => { if (b > last) return null; const s = money.lastHits?.get(key); if (!s) return null; const x = s[a]; const y = s[b]; return Number.isFinite(x) && Number.isFinite(y) ? y - x : null; };
  // The last game minute the replay's gold log has a row for (null without a log).
  const goldLast = Array.isArray(trace.gold) && trace.gold.length ? Math.max(...trace.gold.map((g) => g[0])) : null;
  const hasXp = hasReplayXp(trace);
  let missingXpSamples = false;
  const slice = (a, b) => {
    const gained = Object.fromEntries(trace.heroes.map((h) => [h.key, gain(h.key, a, b)]));
    // Who gained most needs every hero of that side's gain.
    const top = (who) => { const hs = trace.heroes.filter((h) => side(h.team) === who); return hs.every((h) => gained[h.key] != null) ? hs.sort((x, y) => gained[y.key] - gained[x.key])[0]?.key ?? null : null; };
    const sum = (who) => trace.heroes.filter((h) => side(h.team) === who).reduce((acc, h) => (acc == null || gained[h.key] == null ? null : acc + gained[h.key]), 0);
    // Where each side's gold came from in these minutes, from the replay's gold log (whatever `money` above is read
    // from): a stretch from 0:00 takes in what came before the horn, but not the starting purse.
    const bySource = (who) => goldBySource(trace, trace.heroes.filter((h) => side(h.team) === who).map((h) => trace.names.indexOf(h.npc)), a === 0 ? -Infinity : a, b);
    // Only over minutes the gold log reaches: past its last minute the sums would be zeros, not what happened.
    const covered = goldLast != null && b - 1 <= goldLast;
    const mine = covered ? bySource('my_team') : null; const theirs = covered ? bySource('enemy') : null;
    const earnedMost = (who) => trace.heroes.filter((h) => side(h.team) === who).map((h) => ({ h, s: goldBySource(trace, [trace.names.indexOf(h.npc)], a === 0 ? -Infinity : a, b) })).sort((x, y) => y.s.earned - x.s.earned)[0];
    const enemyTop = mine ? earnedMost('enemy') : null;
    const xp = hasXp ? xpGainForRange(trace, seat.team, a, b) : null;
    if (xp && (xp.xp_gained_total.my_team == null || xp.xp_gained_total.enemy == null)) missingXpSamples = true;
    return {
      ...(goldLast != null && !covered ? { gold_by_source: null, my_farm_gold_split: null } : {}),
      ...(mine ? {
        gold_by_source: {
          my_team: mine, enemy: theirs, my_team_minus_enemy: goldDifference(mine, theirs),
          enemy_hero_who_earned_most: { hero: enemyTop.h.key, ...enemyTop.s },
        },
        my_farm_gold_split: farmGoldSplitOf(trace, myNpc, a === 0 ? -Infinity : a, b),
      } : {}),
      // The source on every record: one opened alone must say what it measured.
      money: money.source,
      gained, ...(money.lastHits ? { last_hits: Object.fromEntries(trace.heroes.map((h) => [h.key, lhGain(h.key, a, b)])) } : {}),
      gained_total: { my_team: sum('my_team'), enemy: sum('enemy') },
      gained_most: { my_team: top('my_team'), enemy: top('enemy') },
      ...(xp ?? {}),
    };
  };

  const idleSecondsIn = (fromSec, toSec) => {
    if (!idle.runs || !idle.missingSecs || fromSec < IDLE_START_SEC) return null;
    if (idle.missingSecs.some((s) => s >= fromSec - IDLE_MIN_SEC && s < toSec + IDLE_MIN_SEC)) return null;
    let total = 0;
    for (const r of idle.runs) {
      const ovFrom = Math.max(fromSec, r.fromSec);
      const ovTo = Math.min(toSec - 1, r.toSec);
      if (ovTo >= ovFrom) total += ovTo - ovFrom + 1;
    }
    return total;
  };

  const stretches = [];
  for (let a = 0, n = 1; a < need; a += STRETCH, n += 1) {
    const b = Math.min(a + STRETCH, need);
    const stretchIdle = a >= 10 ? idleSecondsIn(a * 60, b * 60) : null;
    stretches.push({
      ref: `farm:${seat.key}:${n}`, t: a * 60, from: a * 60, to: b * 60, clock: `${traceClock(a * 60)}–${traceClock(b * 60)}`,
      ...slice(a, b),
      ...(a >= 10 ? { my_idle_seconds_25s_plus: stretchIdle } : {}),
      buildings_your_team_took: taken.filter((x) => x.t >= a * 60 && x.t < b * 60).map(({ t, ...x }) => x),
    });
  }
  const w = windowReport(trace, { hero: seat.key }, ctx);
  const windows = (w.windows ?? []).map((x, i) => {
    const a = Math.floor(x.from / 60); const b = Math.min(Math.ceil(x.to / 60), need);
    return { ref: `farm:${seat.key}:w${i + 1}`, window: x.ref, t: x.from, from: x.from, to: x.to, clock: x.clock, ahead: x.ahead, ...slice(a, b) };
  });
  const whole = slice(0, need);
  const finalGoldBucket = end > need * 60 ? need : need - 1;
  const myFarmSplitAfter10 = goldLast != null && finalGoldBucket >= 10 && goldLast >= finalGoldBucket
    ? farmGoldSplitOf(trace, myNpc, 10, finalGoldBucket + 1)
    : null;
  return {
    ...base,
    money: money.source,
    money_note: money.source === 'replay_gold_earned' ? 'gold earned, from the replay\'s own gold log (no parsed match record): positive income only, without the income every hero gets over time (about the same for everyone); last hits from the log\'s running count, at least these' : money.source === 'replay_net_worth' ? 'net worth (items and gold held) from the replay, not gold earned: what a hero gained in net worth over a stretch' : 'gold earned, from the match data',
    // One map per measure, keyed by hero: the tool's own numbers over the whole game.
    gained_over_the_game: whole.gained,
    gained_most_over_the_game: whole.gained_most,
    xp_gained_over_the_game: hasXp ? (whole.xp_gained ?? null) : null,
    my_farm_gold_split_after_10_00: myFarmSplitAfter10,
    stretches,
    windows,
    note: 'Who gained the most is who got richer, not proof of what anyone allowed. Windows are window_report\'s (same refs in `window`). gold_by_source is read from the replay\'s gold log whatever `money` is: income by source (lane creeps, neutrals, hero kills and assists, buildings, Roshan and the Tormentor, bounty runes, other) and lost_on_dying; the income every hero gets over time is in no source. my_idle_stretches_after_10_00 counts stretches >= 25 s after 10:00 where the player was alive outside their own base with no creep/ward kill, hero/building/Roshan damage, cast, item use, or smoke (null when activity logs or positions are missing).',
    gold_by_source_reference: GOLD_SOURCE_REFERENCE,
    gaps: [
      ...(last < need ? [{ topic: 'money_by_minute', reason: `ends_at_${last}:00; gains after it are unknown` }] : []),
      ...(money.lastHits ? [] : [{ topic: 'last_hits_by_minute', reason: 'not_in_the_data_for_this_game' }]),
      ...(w.windows ? [] : [{ topic: 'windows', reason: 'no_gold_lead_by_minute' }]),
      ...(Array.isArray(trace.gold) ? (trace.gold.some((g) => g[2] === 1) ? [] : [{ topic: 'lost_on_dying', reason: 'no_dying_rows_in_the_replay_s_gold_log' }]) : [{ topic: 'gold_by_source', reason: 'no_gold_rows_in_trace' }]),
      ...(goldLast != null && goldLast < need - 1 ? [{ topic: 'gold_by_source', reason: `gold_log_ends_at_${goldLast + 1}:00; stretches and windows after it are unknown` }] : []),
      ...(idle.gap ? [idle.gap] : []),
      ...(hasXp
        ? [
          ...(!hasXpSources ? [{ topic: 'experience_by_source', reason: 'total_xp_sampled_not_split_by_creep_vs_kill_source' }] : []),
          ...(missingXpSamples ? [{ topic: 'experience_samples', reason: 'missing_xp_samples_for_some_heroes_or_minutes' }] : []),
        ]
        : !hasXpSources ? [{ topic: 'experience_by_source', reason: 'not_in_replay_data' }] : []),
      ...diagGaps,
      { topic: 'where_buildings_stand', reason: 'not_in_trace' },
    ],
  };
}

export const FARM_TOOL = {
  name: 'farm_report',
  description: "What the other side was doing, told from a hero's side (use the player): each hero's gold earned (or net worth gained, the answer says which) and last hits when known, in each ten-minute stretch and inside each window one side was ahead (window_report's windows), with who on each team gained the most, and where each side's gold came from in it (gold_by_source: lane creeps, neutrals, hero kills and assists, buildings, Roshan, runes, and what dying cost, with the enemy hero who earned most and from what) next to what a losing side's gap is usually made of at that stage; and for each building the player's team took, how many enemy heroes were alive and which were near the team as it fell. Use it for why one side got ahead in gold — farm, kills or buildings — whether the enemy's cores farmed while the player's team had its chance, and whether the enemy stood by what the team took.",
  input_schema: { type: 'object', properties: { hero: { type: 'string', description: 'Hero key as in match_overview. Use the player\'s hero.' } }, required: ['hero'], additionalProperties: false },
  run: farmReport,
};
/**
 * Measured by scripts/calibrate-gold-sources.mjs on 209 parsed games with gold rows, 2026-11-27: the losing side's
 * gold income behind the winner, by source, as a share of all it was behind in each stretch.
 */
export const GOLD_SOURCE_REFERENCE = 'On 209 parsed games, where the side that lost the game fell behind in income, by stretch: 0:00–10:00 lane creeps 51%, hero kills and assists 41%; 10:00–20:00 lane creeps 31%, hero kills and assists 30%, buildings 18%, neutrals 9%; 20:00–30:00 hero kills and assists 31%, buildings 30%, lane creeps 20%; after 30:00 buildings 40%, hero kills and assists 32%, lane creeps 12%. A reference for what a losing side\'s gap is usually made of at each stage, not what happened here.';
