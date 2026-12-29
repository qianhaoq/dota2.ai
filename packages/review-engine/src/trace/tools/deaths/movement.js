/**
 * Death movement geometry, initiation gap-closers, fountain inference, and observer ward placement context.
 */
import { heroStateAt, observersNear } from "../../state.js";
import { clock, dist, heroOfName, nameId, nameOf, region, stateAt } from "../../query.js";
import {
  BLINK_ITEMS,
  CONTROL_SAMPLE_TOLERANCE,
  FORCE_DISPLACEMENT_ITEMS,
  GAP_CLOSER_JUMP_UNITS,
  INITIATION_ITEMS,
  MAX_WALK_STEP_UNITS,
  MOBILITY_GAP_CLOSER_ABILITIES,
  STEALTH_INITIATION_ITEMS,
  TELEPORT_ITEMS,
  lethalDropStartSec,
  round1,
} from "./controlChain.js";

/**
 * Sample hero `hi`'s 1 Hz alive/position state at exact second `sec`.
 * Returns `{ state: 'unknown' }` whenever out of bounds, unsampled, or alive without coordinates.
 */
export function heroAlivePosAt(trace, hi, sec) {
  const st = trace.states?.[hi];
  const k = sec - trace.t0;
  if (!st || k < 0 || k >= trace.n) return { state: 'unknown' };
  const alive = st.alive?.[k];
  if (alive == null) return { state: 'unknown' };
  if (alive === 0) return { state: 'dead' };
  const x = st.x?.[k];
  const y = st.y?.[k];
  if (x == null || y == null) return { state: 'unknown' };
  return { state: 'alive', x, y };
}

/**
 * Verified enemy initiation gap-closers in `[from, t]` combining:
 * 1. Mobility/initiation item uses by involved enemies (`blink`, `*_blink`, `harpoon`, `force_staff`, `hurricane_pike`, `silver_edge`, `invis_sword`),
 * 2. Geometric 1-second closing jumps (`>= 700` units closing + `>= 700` attacker displacement + `>= 500` pure attacker closing onto `me`, annotated with matching ability cast / TP item when logged),
 * 3. Enemy Smoke of Deceit overlapping the window (when `trace.smokes` is present).
 * Returns `null` when damage log, `item_uses`, or 1 Hz samples of `me` / involved enemies are missing (`unknown is not false`).
 */
export function initiationGapClosers(trace, h, npc, from, t, involvedEnemies, hasDamageLog, attackerItemRows, lastDeadSec, lastPriorDeathT) {
  if (!hasDamageLog || !Array.isArray(trace.item_uses) || !Array.isArray(attackerItemRows)) return null;
  if (lastPriorDeathT != null && lastDeadSec == null) return null;
  const scanStart = lastDeadSec != null ? Math.max(Math.floor(from), lastDeadSec + 1) : Math.floor(from);
  const endSec = Math.floor(t);
  if (scanStart > endSec) return null;
  for (let sec = scanStart; sec <= endSec; sec += 1) {
    if (heroAlivePosAt(trace, h, sec).state === 'unknown') return null;
    for (const ai of involvedEnemies) {
      if (heroAlivePosAt(trace, ai, sec).state === 'unknown') return null;
    }
  }

  const events = [];
  // 1. Initiation / mobility items used by involved enemies — verify both the displaced target and
  //    target-appropriate closing displacement onto `me` so retreating blinks, Force Staffs on allies,
  //    or unrelated walking stay in `attackers_item_uses` only.
  for (const u of attackerItemRows) {
    if (!INITIATION_ITEMS.has(u.item)) continue;
    if (STEALTH_INITIATION_ITEMS.has(u.item)) {
      const s0 = Math.max(scanStart, Math.floor(u._t));
      const m0 = heroAlivePosAt(trace, h, s0);
      const a0 = heroAlivePosAt(trace, u._hi, s0);
      if (m0.state !== 'alive' || a0.state !== 'alive') continue;
      const dAtUse = dist(m0, a0);
      let minAfter = Infinity;
      let attackerApproached = false;
      for (let s = s0 + 1; s <= endSec; s += 1) {
        const ms = heroAlivePosAt(trace, h, s);
        const as = heroAlivePosAt(trace, u._hi, s);
        if (ms.state !== 'alive' || as.state !== 'alive') continue;
        const ds = dist(ms, as);
        if (ds < minAfter) minAfter = ds;
        if (ds <= dAtUse - 100 && dAtUse - dist(m0, as) >= 100) attackerApproached = true;
      }
      if (!attackerApproached || !Number.isFinite(minAfter)) continue;
      events.push({
        by: u.by,
        dt: u.dt,
        via: u.item,
        kind: 'item',
        from_dist: dAtUse,
        to_dist: minAfter,
        _t: u._t,
        _hi: u._hi,
      });
      continue;
    }
    if (FORCE_DISPLACEMENT_ITEMS.has(u.item)) {
      // Force Staff / Hurricane Pike can target self, teammates, or enemies: without the recorded 5th-column target,
      // who was pushed is unknown (never attribute caster walking to an unverified target).
      if (!u._hasTargetCol || u._targetHi == null) continue;
      const sStart = Math.max(scanStart, Math.floor(u._t));
      const sEnd = Math.min(endSec, Math.ceil(u._t + 0.45));
      if (sEnd <= sStart) continue;
      const m0 = heroAlivePosAt(trace, h, sStart);
      const m1 = heroAlivePosAt(trace, h, sEnd);
      if (m0.state !== 'alive' || m1.state !== 'alive') continue;
      const minForceStep = (sEnd - sStart) > 1 ? 550 : 450;
      const casterTeam = trace.heroes[u._hi].team;
      if (u._targetHi === u._hi) {
        // Self-cast Force Staff / Hurricane Pike pushing the caster onto `me` (600-unit push over 0.4 s).
        const a0 = heroAlivePosAt(trace, u._hi, sStart);
        const a1 = heroAlivePosAt(trace, u._hi, sEnd);
        if (a0.state !== 'alive' || a1.state !== 'alive') continue;
        const d0 = dist(m0, a0);
        const d1 = dist(m1, a1);
        const casterStep = dist(a0, a1);
        const casterClosed = d0 - dist(m0, a1);
        if (casterStep < minForceStep || d0 - d1 < 300 || casterClosed < 300) continue;
        events.push({
          by: u.by,
          dt: u.dt,
          via: u.item,
          kind: 'item',
          from_dist: d0,
          to_dist: d1,
          _t: u._t,
          _hi: u._hi,
        });
      } else if (u._targetHi === h) {
        // Enemy Force Staff pushing `me` toward the caster (Hurricane Pike on an enemy pushes apart — never a gap-closer).
        if (u.item !== 'force_staff') continue;
        const a0 = heroAlivePosAt(trace, u._hi, sStart);
        const a1 = heroAlivePosAt(trace, u._hi, sEnd);
        if (a0.state !== 'alive' || a1.state !== 'alive') continue;
        const d0 = dist(m0, a0);
        const d1 = dist(m1, a1);
        const meStep = dist(m0, m1);
        const meClosedTowardCaster = d0 - dist(m1, a0);
        if (meStep < minForceStep || d0 - d1 < 300 || meClosedTowardCaster < 300) continue;
        events.push({
          by: u.by,
          target: u.to_hero ?? trace.heroes[h].key,
          dt: u.dt,
          via: u.item,
          kind: 'item',
          from_dist: d0,
          to_dist: d1,
          _t: u._t,
          _hi: u._hi,
        });
      } else if (trace.heroes[u._targetHi]?.team === casterTeam) {
        // Enemy caster Force Staff / Hurricane Pike on an enemy teammate: verify THAT teammate was pushed onto `me`.
        const t0 = heroAlivePosAt(trace, u._targetHi, sStart);
        const t1 = heroAlivePosAt(trace, u._targetHi, sEnd);
        if (t0.state !== 'alive' || t1.state !== 'alive') continue;
        const d0 = dist(m0, t0);
        const d1 = dist(m1, t1);
        const targetStep = dist(t0, t1);
        const targetClosed = d0 - dist(m0, t1);
        if (targetStep < minForceStep || d0 - d1 < 300 || targetClosed < 300) continue;
        events.push({
          by: u.by,
          target: u.to_hero ?? trace.heroes[u._targetHi].key,
          dt: u.dt,
          via: u.item,
          kind: 'item',
          from_dist: d0,
          to_dist: d1,
          _t: u._t,
          _hi: u._targetHi,
        });
      }
      continue;
    }
    if (u.item === 'harpoon') {
      // Harpoon is unit-targeted onto an enemy hero and pulls both caster and target together.
      if (!u._hasTargetCol || u._targetHi !== h) continue;
      const sStart = Math.max(scanStart, Math.floor(u._t));
      const sEnd = Math.min(endSec, Math.ceil(u._t + 0.55));
      if (sEnd <= sStart) continue;
      const m0 = heroAlivePosAt(trace, h, sStart);
      const m1 = heroAlivePosAt(trace, h, sEnd);
      const a0 = heroAlivePosAt(trace, u._hi, sStart);
      const a1 = heroAlivePosAt(trace, u._hi, sEnd);
      if (m0.state !== 'alive' || m1.state !== 'alive' || a0.state !== 'alive' || a1.state !== 'alive') continue;
      const d0 = dist(m0, a0);
      const d1 = dist(m1, a1);
      const combinedStep = dist(a0, a1) + dist(m0, m1);
      const eitherClosed = (d0 - dist(m0, a1)) >= 100 || (d0 - dist(m1, a0)) >= 100;
      if (d0 - d1 < 150 || combinedStep < 250 || !eitherClosed) continue;
      events.push({
        by: u.by,
        target: u.to_hero ?? trace.heroes[h].key,
        dt: u.dt,
        via: u.item,
        kind: 'item',
        from_dist: d0,
        to_dist: d1,
        _t: u._t,
        _hi: u._hi,
      });
      continue;
    }
    // Self-only Blink items (`blink`, `*_blink`): inspect only the 1 s step(s) containing `u._t` (±0.15 s rounding tolerance).
    if (!BLINK_ITEMS.has(u.item)) continue;
    let bestClosing = null;
    let bestDrop = -Infinity;
    const sLo = Math.max(scanStart + 1, Math.floor(u._t - 0.15) + 1);
    const sHi = Math.min(endSec, Math.ceil(u._t + 0.15));
    for (let s = sLo; s <= sHi; s += 1) {
      const m0 = heroAlivePosAt(trace, h, s - 1);
      const m1 = heroAlivePosAt(trace, h, s);
      const a0 = heroAlivePosAt(trace, u._hi, s - 1);
      const a1 = heroAlivePosAt(trace, u._hi, s);
      if (m0.state !== 'alive' || m1.state !== 'alive' || a0.state !== 'alive' || a1.state !== 'alive') continue;
      const d0 = dist(m0, a0);
      const d1 = dist(m1, a1);
      const drop = d0 - d1;
      const aiStep = dist(a0, a1);
      const aiClosed = d0 - dist(m0, a1);
      // Require clear closing blink displacement onto `me` (excludes retreating/sideways Blinks and player-driven closing).
      if (aiStep < 250 || drop < 200 || aiClosed < 200) continue;
      if (drop > bestDrop) {
        bestDrop = drop;
        bestClosing = { fromDist: d0, toDist: d1 };
      }
    }
    if (!bestClosing) continue;
    events.push({
      by: u.by,
      dt: u.dt,
      via: u.item,
      kind: 'item',
      from_dist: bestClosing.fromDist,
      to_dist: bestClosing.toDist,
      _t: u._t,
      _hi: u._hi,
    });
  }

  // 2. Geometric 1-second closing jumps by involved enemies (excluding enemy death/respawn ticks).
  const enemyDeaths = new Map();
  for (const rawD of trace.deaths ?? []) {
    const vh = heroOfName(trace, rawD[1]);
    if (vh >= 0 && involvedEnemies.has(vh) && rawD[0] >= from - 1 && rawD[0] <= t + 1) {
      if (!enemyDeaths.has(vh)) enemyDeaths.set(vh, []);
      enemyDeaths.get(vh).push(rawD[0]);
    }
  }
  const hasCasts = Array.isArray(trace.casts);
  for (const ai of [...involvedEnemies].sort((a, b) => a - b)) {
    const deathsAi = enemyDeaths.get(ai) ?? [];
    for (let sec = scanStart + 1; sec <= endSec; sec += 1) {
      if (deathsAi.some((dt0) => dt0 >= sec - 1 && dt0 <= sec)) continue;
      const m0 = heroAlivePosAt(trace, h, sec - 1);
      const m1 = heroAlivePosAt(trace, h, sec);
      const a0 = heroAlivePosAt(trace, ai, sec - 1);
      const a1 = heroAlivePosAt(trace, ai, sec);
      if (m0.state !== 'alive' || m1.state !== 'alive' || a0.state !== 'alive' || a1.state !== 'alive') continue;
      const d0 = dist(m0, a0);
      const d1 = dist(m1, a1);
      const aiStep = dist(a0, a1);
      // Pure attacker displacement toward where `me` stood at `sec - 1`: prevents player's own blink into enemy from flagging as enemy gap-closer.
      const aiClosed = d0 - dist(m0, a1);
      if (d0 - d1 < GAP_CLOSER_JUMP_UNITS || aiStep < GAP_CLOSER_JUMP_UNITS || aiClosed < 500) continue;

      // Deduplicate against an already-recorded item gap-closer by the same hero within ±1.2 s.
      const matchedItem = events.find((ev) => ev.kind === 'item' && ev._hi === ai && (Math.abs(ev._t - (sec - 0.5)) <= 1.2 || Math.abs(ev._t - sec) <= 1.2));
      if (matchedItem) {
        if (matchedItem.from_dist == null || (d0 - d1) > (matchedItem.from_dist - matchedItem.to_dist)) {
          matchedItem.from_dist = d0;
          matchedItem.to_dist = d1;
        }
        continue;
      }

      // Match only verified mobility/teleport casts (preferring casts aimed at `me`) or TP/BoT arrival within the jump window;
      // never attribute a positional jump to a contemporaneous non-mobility spell (e.g. Lion Impale).
      let matchedCast = null;
      if (hasCasts) {
        const cands = trace.casts.filter((c) => heroOfName(trace, c[1]) === ai && c[0] >= sec - 1.5 && c[0] <= sec + 0.5 && MOBILITY_GAP_CLOSER_ABILITIES.has(trace.names?.[c[2]]));
        cands.sort((x, y) => ((y[3] === npc ? 1 : 0) - (x[3] === npc ? 1 : 0)) || (Math.abs(x[0] - (sec - 0.5)) - Math.abs(y[0] - (sec - 0.5))));
        matchedCast = cands[0] ?? null;
      }
      let matchedTp = null;
      if (!matchedCast && aiStep >= 1500) {
        matchedTp = trace.item_uses.find((u) => heroOfName(trace, u[1]) === ai && TELEPORT_ITEMS.has(trace.names?.[u[2]]) && u[0] >= sec - 4 && u[0] <= sec + 0.5) ?? null;
      }
      if (matchedCast) {
        events.push({
          by: trace.heroes[ai].key,
          dt: round1(matchedCast[0] - t),
          via: trace.names[matchedCast[2]],
          kind: 'ability',
          from_dist: d0,
          to_dist: d1,
          _t: matchedCast[0],
          _hi: ai,
        });
      } else if (matchedTp) {
        events.push({
          by: trace.heroes[ai].key,
          dt: round1(matchedTp[0] - t),
          via: trace.names[matchedTp[2]].replace(/^item_/, ''),
          kind: 'item',
          from_dist: d0,
          to_dist: d1,
          _t: matchedTp[0],
          _hi: ai,
        });
      } else {
        events.push({
          by: trace.heroes[ai].key,
          dt: round1(sec - t),
          via: 'distance_jump',
          kind: 'jump',
          from_dist: d0,
          to_dist: d1,
          _t: sec,
          _hi: ai,
        });
      }
    }
  }

  // 3. Enemy Smoke of Deceit overlapping the window (only when `trace.smokes` is present).
  if (Array.isArray(trace.smokes)) {
    const seenSmoke = new Set();
    for (const s of trace.smokes) {
      const sh = heroOfName(trace, s[1]);
      if (sh < 0 || !involvedEnemies.has(sh)) continue;
      if (s[0] > t || (s[3] != null && s[3] < from)) continue;
      const heroKey = nameOf(trace, s[1]);
      if (seenSmoke.has(heroKey)) continue;
      seenSmoke.add(heroKey);
      const startT = Math.max(s[0], from);
      events.push({
        by: heroKey,
        dt: round1(startT - t),
        via: 'smoke_of_deceit',
        kind: 'smoke',
        _t: startT,
        _hi: sh,
      });
    }
  }

  events.sort((a, b) => a._t - b._t || a.by.localeCompare(b.by) || a.via.localeCompare(b.via));
  return events.map(({ _t, _hi, ...rest }) => rest);
}

/**
 * Pre-contact movement trajectory and approach dynamics computed strictly from 1 Hz alive samples.
 * Separates player approach (`my_closing_toward_attackers > 0`) vs retreat (`< 0`), attacker approach
 * (`attackers_closing_toward_me`), closest attacker distance (including while unblocked), nearest living
 * ally spacing (numeric distance only — no ally hero names), and 2-second waypoints.
 * Returns `null` if the window crosses a prior death/revival or `me`'s 1 Hz samples are incomplete.
 */
export function deathMovementContext(trace, h, from, t, window, involvedEnemies, hasDamageLog, spellBlockedIntervals, firstSpellBlockDt, crossesPriorDeath) {
  if (crossesPriorDeath) return null;
  const stH = trace.states?.[h];
  if (!stH?.alive) return null;
  const startSec = Math.floor(from);
  const endSec = Math.floor(t);
  if (startSec > endSec) return null;

  // Verify every second up to death has a valid alive state, and find last alive second (`endSec` or `endSec - 1`).
  for (let sec = startSec; sec <= endSec; sec += 1) {
    const k = sec - trace.t0;
    if (k < 0 || k >= trace.n || stH.alive[k] == null) return null;
  }
  const endPos = heroAlivePosAt(trace, h, endSec);
  const lastAliveSec = endPos.state === 'alive'
    ? endSec
    : (endSec - 1 >= startSec && heroAlivePosAt(trace, h, endSec - 1).state === 'alive' ? endSec - 1 : null);
  if (lastAliveSec == null) return null;

  const mePos = new Map();
  for (let sec = startSec; sec <= lastAliveSec; sec += 1) {
    const p = heroAlivePosAt(trace, h, sec);
    if (p.state !== 'alive') return null;
    mePos.set(sec, p);
  }

  // Establishing contact onset requires both complete 1 Hz HP/max_hp samples (for lethal HP drop onset)
  // and complete 4 Hz controls (so an earlier spell-block onset cannot be missed). When either is missing,
  // keep contact-dependent metrics strictly `null` while retaining independently known waypoints and endpoints.
  const dropStart = lethalDropStartSec(stH, trace.t0, trace.n, from, t, from, null);
  const contactKnown = dropStart != null && Array.isArray(spellBlockedIntervals);
  let contactT = null;
  let contactSec = null;
  if (contactKnown) {
    const candidates = [dropStart.sec];
    if (typeof firstSpellBlockDt === 'number') candidates.push(t + firstSpellBlockDt);
    contactT = Math.max(from, Math.min(t, Math.min(...candidates)));
    contactSec = Math.max(startSec, Math.min(lastAliveSec, Math.floor(contactT)));
  }

  let pathDist = null;
  if (contactSec != null) {
    pathDist = 0;
    for (let sec = startSec + 1; sec <= contactSec; sec += 1) {
      const step = dist(mePos.get(sec - 1), mePos.get(sec));
      if (step <= MAX_WALK_STEP_UNITS) pathDist += step;
    }
    pathDist = Math.round(pathDist);
  }

  const closestAttackerAt = (sec) => {
    if (!hasDamageLog || involvedEnemies.size === 0) return null;
    const mp = mePos.get(sec);
    if (!mp) return null;
    let best = Infinity;
    let foundAlive = false;
    for (const ai of involvedEnemies) {
      const ap = heroAlivePosAt(trace, ai, sec);
      if (ap.state === 'unknown') return null;
      if (ap.state === 'alive') {
        foundAlive = true;
        const d = dist(mp, ap);
        if (d < best) best = d;
      }
    }
    return foundAlive ? best : null;
  };

  const myTeam = trace.heroes[h].team;
  const nearestAllyAt = (sec) => {
    const mp = mePos.get(sec);
    if (!mp) return null;
    let best = Infinity;
    let foundAlive = false;
    for (let j = 0; j < trace.heroes.length; j += 1) {
      if (j === h || trace.heroes[j].team !== myTeam) continue;
      const ap = heroAlivePosAt(trace, j, sec);
      if (ap.state === 'unknown') return null;
      if (ap.state === 'alive') {
        foundAlive = true;
        const d = dist(mp, ap);
        if (d < best) best = d;
      }
    }
    return foundAlive ? best : null;
  };

  let myClosing = null;
  let attackersClosing = null;
  if (contactSec != null && hasDamageLog && involvedEnemies.size > 0) {
    let anyUnknown = false;
    const startPts = [];
    const contactPts = [];
    for (const ai of involvedEnemies) {
      const p0 = heroAlivePosAt(trace, ai, startSec);
      const p1 = heroAlivePosAt(trace, ai, contactSec);
      if (p0.state === 'unknown' || p1.state === 'unknown') { anyUnknown = true; break; }
      if (p0.state === 'alive' && p1.state === 'alive') {
        startPts.push(p0);
        contactPts.push(p1);
      }
    }
    if (!anyUnknown && startPts.length > 0) {
      const mStart = mePos.get(startSec);
      const mContact = mePos.get(contactSec);
      const nearestDist = (fromPt, pts) => Math.min(...pts.map((p) => dist(fromPt, p)));
      const dNearestAtStart = nearestDist(mStart, startPts);
      // Compare distance to the nearest involved attacker before vs after each side's movement
      // (never an averaged centroid, which distorts flanking and symmetric convergence).
      myClosing = dNearestAtStart - nearestDist(mContact, startPts);
      attackersClosing = dNearestAtStart - nearestDist(mStart, contactPts);
    }
  }

  let minWhileUnblocked = null;
  if (hasDamageLog && involvedEnemies.size > 0 && Array.isArray(spellBlockedIntervals)) {
    let best = Infinity;
    let unknownFound = false;
    let sawUnblocked = false;
    const lastIv = spellBlockedIntervals.at(-1) ?? null;
    for (let sec = startSec; sec <= lastAliveSec; sec += 1) {
      const dtSec = sec - t;
      // Control intervals in trace.controls are half-open `[start, end)` (`end` is the first unblocked sample),
      // except a final interval ending within 4 Hz tolerance of death extends through `dt = 0`.
      const blockedHere = spellBlockedIntervals.some((iv) => {
        if (iv === lastIv && iv.to_dt >= -CONTROL_SAMPLE_TOLERANCE) {
          return dtSec >= iv.from_dt - 1e-6 && dtSec <= 1e-6;
        }
        return dtSec >= iv.from_dt - 1e-6 && dtSec < iv.to_dt - 1e-6;
      });
      if (blockedHere) continue;
      const d = closestAttackerAt(sec);
      if (d == null) {
        // Check if an attacker had an unknown sample vs simply dead at this second.
        let anyUnk = false;
        for (const ai of involvedEnemies) if (heroAlivePosAt(trace, ai, sec).state === 'unknown') { anyUnk = true; break; }
        if (anyUnk) { unknownFound = true; break; }
        continue;
      }
      sawUnblocked = true;
      if (d < best) best = d;
    }
    minWhileUnblocked = !unknownFound && sawUnblocked ? best : null;
  }

  const offsets = [...new Set([window, 10, 8, 6, 4, 2, 1, 0].filter((x) => x <= window))];
  const seenSecs = new Set();
  const waypoints = [];
  for (const back of offsets) {
    const sec = Math.min(lastAliveSec, Math.max(startSec, Math.round(t - back)));
    if (seenSecs.has(sec)) continue;
    seenSecs.add(sec);
    const k = sec - trace.t0;
    const p = mePos.get(sec);
    const hp = stH.hp?.[k];
    const maxHp = stH.max_hp?.[k];
    const heroState = heroStateAt(trace, h, sec);
    waypoints.push({
      dt: round1(sec - t),
      place: region(p.x, p.y),
      hp_pct: typeof hp === 'number' && typeof maxHp === 'number' && maxHp > 0 ? Math.round((hp / maxHp) * 100) : null,
      closest_attacker_dist: closestAttackerAt(sec),
      nearest_ally_dist: nearestAllyAt(sec),
      doing: ('doing' in heroState ? heroState.doing : null) ?? null,
    });
  }
  waypoints.sort((a, b) => a.dt - b.dt);

  return {
    contact_dt: contactT != null ? round1(contactT - t) : null,
    contact_sample_clock: contactSec == null ? null : clock(contactSec),
    last_alive_sample_clock: clock(lastAliveSec),
    my_path_distance: pathDist,
    my_closing_toward_attackers: myClosing,
    attackers_closing_toward_me: attackersClosing,
    closest_attacker_dist: {
      at_window_start: closestAttackerAt(startSec),
      at_contact: contactSec != null ? closestAttackerAt(contactSec) : null,
      min_while_unblocked: minWhileUnblocked,
    },
    nearest_ally_dist: {
      at_window_start: nearestAllyAt(startSec),
      at_contact: contactSec != null ? nearestAllyAt(contactSec) : null,
      at_death: nearestAllyAt(lastAliveSec),
    },
    waypoints,
  };
}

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
export function wardsAt(trace, h, atDeath, t) {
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
export function ownObserverContext(trace, h, atDeath, t) {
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
