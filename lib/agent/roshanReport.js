/**
 * roshan_report: every Roshan the replay shows, from the player's side — who took it, who was there, what
 * became of the Aegis, and what each side did in the five minutes the Aegis lasts.
 *
 * Two things in a trace show a Roshan:
 * - every item a hero held: the Aegis of the Immortal appears in the inventory of the hero who picked it up and
 *   leaves it when the holder dies (it brings them back: used) or after 300 s (expired). Every trace has this;
 * - since 2026-11-25, the kill itself (`roshan_kills`: the death row of Roshan when a hero landed the last hit) and
 *   every second a hero damaged Roshan (`roshan_damage`). A trace built before that has neither: unknown, not none.
 *
 * With kills, a take is the kill: who landed it, which heroes hit Roshan in the attempt and for how long, whether
 * the other side hit it too, and where each hero of the other side stood when the attempt began. The Aegis pickup
 * within 30 s is joined to it — by the killing side, else by the other (a steal: still that kill, `aegis_stolen`).
 * Over the 32 parsed games: 50 kills and 51 pickups; 47 kills have their killing side's pickup and 3 a stolen one;
 * 1 pickup has no kill row (2026-11-26; before steals were joined, those 3 read as a kill with no pickup plus a
 * second take for the stealers); the attempt (hits no more than 10 s apart, back from the kill) lasted 16 / 24 / 31 s
 * at the quartiles; 1 to 5 heroes of the killing side hit it (4 / 7 / 9 / 19 / 11 kills); the other side hit it
 * in 8. A pickup with no kill row (the last hit was a summon's or a creep's) is still a take, as before.
 * Without kills, a take is the pickup alone. A Roshan whose Aegis nobody picked up is then not seen.
 *
 * Who could see the attempt is not in the replay data: where the other side stood is where they stood.
 *
 * Why: over 56 Aegis takes in 34 parsed games (data/calibration.v1.json, scripts/calibrate.mjs), the team with it took 147 buildings in
 * the next 300 s and lost 21, and only 9 takes were followed by no building. A take that bought nothing is
 * worth naming.
 */
import { classifyDeath, matchFights, sieges, traceClock, traceHeroIndex } from '../../packages/review-engine/src/trace/index.js';
import { heroOfName, region, stateAt, dist } from '../../packages/review-engine/src/trace/query.js';
import { heroNearKnown } from '../../packages/review-engine/src/trace/tools/shared.js';
import { gapsOf } from './fightReport.js';
import { ROSHAN_PITS } from './mapBounds.js';

export { ROSHAN_PITS };

/** The Aegis lasts this long once picked up. */
export const AEGIS_SECONDS = 300;
/** A pickup by the killing side this soon after a kill is that Roshan's Aegis. */
export const PICKUP_WITHIN = 30;
/** Hits on Roshan no further apart than this, back from the kill, are one attempt. */
export const ATTEMPT_GAP = 10;

/**
 * Where Roshan dies: the two pits, measured on the 32 parsed games of the corpus (2026-11-26) as the middle of
 * where the hero credited with the kill stood — 23 kills at the first, 27 at the second; the farthest any of them
 * stood from the nearer pit was 960.
 * The kill row credits a hero with what their illusion did, and the trace has only the real hero's position: a
 * killer standing farther than PIT_NEAR from both pits is not where Roshan died, and then where Roshan was — and
 * so who was near it — is not known.
 */
export const PIT_NEAR = 1200;
/** The pit a position is at, or null. */
export const pitAt = (s) => (s ? ROSHAN_PITS.map(([x, y]) => ({ x, y, d: Math.hypot(s.x - x, s.y - y) })).filter((p) => p.d <= PIT_NEAR).sort((a, b) => a.d - b.d)[0] ?? null : null);
/** Other things a later Roshan drops; held within this many seconds of the Aegis pickup they came with it. */
const DROPS = ['item_cheese', 'item_refresher_shard', 'item_roshans_banner'];
const DROP_SECONDS = 15;
const OBJECTIVE = /_(tower\d|melee_rax|range_rax|fort)(_(top|mid|bot))?$/;
const teamOfBuilding = (name) => (/goodguys/.test(name) ? 2 : /badguys/.test(name) ? 3 : null);
const fail = (error, extra = {}) => ({ error, ...extra });

/** Every Aegis pickup in the trace: { holder, from, to, ended, ended_at }, in order. */
export function aegisTakes(trace) {
  const end = trace.t0 + trace.n - 1;
  const out = [];
  (trace.items ?? []).forEach((items, i) => {
    for (const [from, to] of items?.item_aegis?.held ?? []) {
      const died = (trace.deaths ?? []).some((d) => heroOfName(trace, d[1]) === i && Math.abs(d[0] - to) <= 2 && classifyDeath(trace, d).by === 'aegis');
      const ended = died ? 'used' : to - from >= AEGIS_SECONDS - 5 ? 'expired' : to >= end - 2 ? 'game_ended' : 'unknown';
      out.push({ holder: i, from, to, ended });
    }
  });
  return out.sort((a, b) => a.from - b.from);
}

/**
 * Lightweight Roshan take & attempt summary for cross-tool consumers (e.g. `macroReport` late-death context)
 * without running full fight/siege scans. Preserves exact unknown vs empty semantics.
 */
export function roshanTakesSummary(trace) {
  const knowsKills = Array.isArray(trace?.roshan_kills);
  const knowsItems = Array.isArray(trace?.items);
  const knowsHits = Array.isArray(trace?.roshan_damage);
  const pickups = knowsItems ? aegisTakes(trace) : [];
  const joined = new Set();
  const kills = (knowsKills ? trace.roshan_kills : []).map((row) => {
    const killer = heroOfName(trace, row[1]);
    const side = row[2] === 2 || row[2] === 3 ? row[2] : killer >= 0 ? trace.heroes[killer].team : null;
    return { t: row[0], killer, side };
  }).sort((x, y) => x.t - y.t);
  const events = kills.map((k) => {
    const near = (a, j) => !joined.has(j) && a.from >= k.t - 2 && a.from <= k.t + PICKUP_WITHIN;
    let ai = k.side != null ? pickups.findIndex((a, j) => near(a, j) && trace.heroes[a.holder].team === k.side) : -1;
    if (ai < 0) ai = pickups.findIndex((a, j) => near(a, j));
    if (ai >= 0) joined.add(ai);
    return { k, a: ai >= 0 ? pickups[ai] : null, t: k.t };
  }).concat(
    pickups
      .map((a, j) => ({ a, j }))
      .filter(({ j }) => !joined.has(j))
      .map(({ a }) => ({ k: null, a, t: a.from })),
  ).sort((x, y) => x.t - y.t);
  const hits = (knowsHits ? trace.roshan_damage : [])
    .map(([sec, who, dmg]) => [sec, heroOfName(trace, who), dmg])
    .filter((x) => x[1] >= 0);
  const takes = events.map(({ k, a }) => {
    const holderTeam = a ? trace.heroes[a.holder].team : null;
    const side = k ? k.side : holderTeam;
    let attemptStartT = null;
    if (k && knowsHits && side != null) {
      const back = hits.filter((x) => x[0] <= k.t + 1).sort((x, y) => y[0] - x[0]);
      let start = Math.floor(k.t);
      let hitCount = 0;
      for (const [sec] of back) {
        if (start - sec > ATTEMPT_GAP) break;
        start = Math.min(start, sec);
        hitCount += 1;
      }
      if (hitCount > 0) attemptStartT = start;
    }
    return {
      side,
      killedT: k ? k.t : null,
      attemptStartT,
      aegisPickupT: a ? a.from : null,
    };
  });
  return { knowsKills, knowsItems, knowsHits, takes };
}

export function roshanReport(trace, args = {}) {
  const h = traceHeroIndex(trace, args.hero);
  if (h < 0) return fail('unknown_hero', { heroes: trace.heroes.map((x) => x.key) });
  const key = trace.heroes[h].key; const team = trace.heroes[h].team;
  const fights = matchFights(trace); const pushes = sieges(trace);
  // The kills, when the trace kept them, each joined to the Aegis pickup that followed it; then the pickups no
  // kill accounts for. `a`: the pickup (or null), `k`: the kill (or null). One of the two is always there.
  const knowsKills = Array.isArray(trace.roshan_kills);
  const knowsItems = Array.isArray(trace.items);
  const knowsBuildings = Array.isArray(trace.buildings);
  const pickups = aegisTakes(trace); const joined = new Set();
  const kills = (knowsKills ? trace.roshan_kills : []).map((row) => {
    const killer = heroOfName(trace, row[1]);
    const side = row[2] === 2 || row[2] === 3 ? row[2] : killer >= 0 ? trace.heroes[killer].team : null;
    return { t: row[0], killer, side };
  }).sort((x, y) => x.t - y.t);
  const events = kills.map((k) => {
    // The Aegis that followed, whoever picked it up: one Roshan, one Aegis — a stolen one is still this kill's.
    // The killing side's own pickup is preferred when both appear in the window.
    const near = (a, j) => !joined.has(j) && a.from >= k.t - 2 && a.from <= k.t + PICKUP_WITHIN;
    let ai = k.side != null ? pickups.findIndex((a, j) => near(a, j) && trace.heroes[a.holder].team === k.side) : -1;
    if (ai < 0) ai = pickups.findIndex((a, j) => near(a, j));
    if (ai >= 0) joined.add(ai);
    return { k, a: ai >= 0 ? pickups[ai] : null, t: k.t };
  }).concat(pickups.map((a, j) => ({ a, j })).filter(({ j }) => !joined.has(j)).map(({ a }) => ({ k: null, a, t: a.from }))).sort((x, y) => x.t - y.t);
  /** Roshan's damage rows as [second, hero index, damage], heroes only. */
  // Without damage rows the attempt is not known — not "nobody hit it" (a trace can keep the kill and not the hits).
  const knowsHits = Array.isArray(trace.roshan_damage);
  const hits = (knowsHits ? trace.roshan_damage : []).map(([sec, who, dmg]) => [sec, heroOfName(trace, who), dmg]).filter((x) => x[1] >= 0);
  let anyPositionUnknown = false;
  const takes = events.map(({ k, a }, i) => {
    // Preserve k.side as unknown (null) when a kill row exists without a known killer or team:
    // an Aegis pickup can be stolen, so a holder's team never establishes who killed Roshan.
    const holderTeam = a ? trace.heroes[a.holder].team : null;
    const side = k ? k.side : holderTeam;
    const mine = side == null ? null : side === team;
    const other = side == null ? null : (side === 2 ? 3 : 2);
    const holderSide = holderTeam == null ? null : holderTeam === team ? 'my_team' : 'enemy';
    // The 300 s that follow are the Aegis's: from its pickup when there is one, else from the kill.
    const from = a ? a.from : k.t; const until = from + AEGIS_SECONDS;
    // Where it happened: the pit the killer stood at as Roshan died, else the pit the holder stood at on the pickup.
    // A killer at no pit was credited with an illusion's hit (or was not sampled): where Roshan was is not known.
    const anchor = k && k.killer >= 0 ? k.killer : a ? a.holder : -1;
    const when = k ? k.t : a.from;
    const pit = anchor >= 0 ? pitAt(stateAt(trace, anchor, when)) : null;
    const at = pit ? { x: pit.x, y: pit.y } : null;
    // The attempt: the hits back from the kill with no gap longer than ATTEMPT_GAP.
    let attempt = null;
    if (k && knowsHits && side != null && other != null) {
      const back = hits.filter((x) => x[0] <= k.t + 1).sort((x, y) => y[0] - x[0]);
      let start = Math.floor(k.t); const dealt = new Map();
      for (const [sec, who, dmg] of back) { if (start - sec > ATTEMPT_GAP) break; start = Math.min(start, sec); dealt.set(who, (dealt.get(who) ?? 0) + dmg); }
      const list = (tm) => [...dealt].filter(([who]) => trace.heroes[who].team === tm).sort((x, y) => y[1] - x[1]).map(([who, damage]) => ({ hero: trace.heroes[who].key, damage: Math.round(damage) }));
      // Each hero of the other side when the attempt began: where, how far from where Roshan died, or dead. Null: no position then.
      const elsewhere = trace.heroes.map((x, j) => j).filter((j) => trace.heroes[j].team === other).map((j) => {
        const s0 = stateAt(trace, j, start);
        return !s0 ? { hero: trace.heroes[j].key, place: null } : !s0.alive ? { hero: trace.heroes[j].key, dead: true } : { hero: trace.heroes[j].key, place: region(s0.x, s0.y), ...(at ? { distance: Math.round(dist(s0, at)) } : {}) };
      });
      attempt = { started: traceClock(start), seconds: Math.max(0, Math.round(k.t - start)), heroes_hitting: list(side), other_side_hitting: list(other), other_side_when_it_began: elsewhere, i_hit_it: dealt.has(h) };
    }
    const near = (tm) => {
      if (!at || tm == null) return null;
      const teamIdxs = trace.heroes.map((x, j) => j).filter((j) => j !== anchor && trace.heroes[j].team === tm);
      if (teamIdxs.some((j) => !heroNearKnown(trace, j, when))) {
        anyPositionUnknown = true;
        return null;
      }
      return teamIdxs
        .filter((j) => { const s = stateAt(trace, j, when); return s?.alive && dist(s, at) <= 2200; })
        .map((j) => trace.heroes[j].key);
    };
    const buildings = knowsBuildings
      ? trace.buildings.filter((b) => b[0] >= from && b[0] <= until && OBJECTIVE.test(trace.names[b[1]] ?? '')).map((b) => ({ clock: traceClock(b[0]), building: trace.names[b[1]].replace(/^npc_dota_/, ''), owner: teamOfBuilding(trace.names[b[1]]) }))
      : null;
    const took = (tm) => (buildings && tm != null ? buildings.filter((b) => b.owner && b.owner !== tm) : null);
    const inWindow = fights.map((f, fi) => ({ f, fi })).filter(({ f }) => f.from >= from && f.from <= until).map(({ f, fi }) => {
      const lost = { 2: 0, 3: 0 };
      for (const d of f.deaths) { const v = heroOfName(trace, d[1]); if (v >= 0) lost[trace.heroes[v].team] += 1; }
      // The Aegis side is whoever held it: after a steal or unknown killer, use the holder's known team.
      const held = holderTeam ?? side;
      return { fight: `fight:${fi + 1}`, clock: traceClock(f.from), aegis_side_deaths: held != null ? lost[held] : null, other_side_deaths: held != null ? lost[held === 2 ? 3 : 2] : null };
    });
    const theirPushes = side != null ? pushes.filter((p) => p.from >= from && p.from <= until && p.owner !== side) : null;
    const drops = [];
    (trace.items ?? []).forEach((items, j) => { for (const dk of DROPS) for (const [f0] of items?.[dk]?.held ?? []) if (Math.abs(f0 - from) <= DROP_SECONDS) drops.push({ item: dk.replace(/^item_/, ''), hero: trace.heroes[j].key }); });
    const holderNear = near(side); const otherNear = near(other);
    const myKnown = at ? heroNearKnown(trace, h, when) : false;
    const myState = myKnown ? stateAt(trace, h, when) : null;
    const meStatus = a && a.holder === h
      ? 'holder'
      : at && anchor === h
        ? 'there'
        : !at || !myKnown
          ? null
          : myState?.alive && dist(myState, at) <= 2200
            ? 'there'
            : 'not_there';
    if (at && !myKnown && !(a && a.holder === h) && anchor !== h) anyPositionUnknown = true;
    const tookBySide = took(side);
    const tookByOther = took(other);
    const tookByHolder = took(holderTeam);
    return {
      ref: `roshan:${key}:${i + 1}`,
      // When Roshan died, when the kill is in the trace; else when the Aegis was picked up.
      clock: traceClock(when),
      taken_by: mine == null ? null : mine ? 'my_team' : 'enemy',
      // What this take is read from: the kill row (and its pickup, when one followed), or the pickup alone.
      seen_by: k ? (a ? 'kill_and_aegis_pickup' : 'kill') : 'aegis_pickup',
      ...(k ? { killed_by: k.killer >= 0 ? trace.heroes[k.killer].key : null, ...(attempt ? { attempt } : { attempt_not_known: knowsHits ? 'roshan_taking_side_unknown' : 'no_roshan_damage_in_trace' }) } : {}),
      ...(a ? { aegis_holder: trace.heroes[a.holder].key, aegis_holder_side: holderSide, ...(k ? { aegis_picked_up_at: traceClock(a.from) } : {}), ...(k && side != null && holderTeam !== side ? { aegis_stolen: true } : {}) } : {}),
      ...(at ? { place: region(at.x, at.y) } : {}),
      // Who stood within 2200 of the killer as Roshan died (of the holder at the pickup, without a kill): who was at
      // the Roshan. Null: that hero's position was not sampled.
      taking_side_near: holderNear,
      other_side_near: otherNear,
      me: meStatus,
      // Where Roshan was could not be told (the killer stood at neither pit: an illusion's last hit): no one is said to be near or far.
      ...(at ? {} : { where_not_known: true }),
      ...(drops.length ? { also_dropped: drops } : {}),
      // The kill with no pickup by the killing side within 30 s: the Aegis was not seen picked up — not "wasted".
      aegis: a ? a.ended : knowsItems ? 'no_pickup_seen_within_30s' : null,
      ...(a?.ended === 'used' ? { aegis_used_at: traceClock(a.to) } : a?.ended === 'expired' ? { aegis_expired_at: traceClock(a.to) } : {}),
      // In the 300 s the Aegis lasts from the pickup (from the kill, without one), whatever became of it.
      buildings_taking_side_took_in_the_next_300s: tookBySide ? tookBySide.map((b) => ({ clock: b.clock, building: b.building })) : null,
      buildings_other_side_took_in_the_next_300s: tookByOther ? tookByOther.map((b) => ({ clock: b.clock, building: b.building })) : null,
      buildings_taking_side_took_count: tookBySide ? tookBySide.length : null,
      fights_in_the_next_300s: inWindow,
      taking_side_pushes_in_the_next_300s: theirPushes ? { pushes: theirPushes.length, took_it: theirPushes.filter((p) => p.fell_at != null).length } : null,
      _aegisHolderBuildingsCount: tookByHolder ? tookByHolder.length : null,
    };
  });
  const by = (who) => takes.filter((x) => x.taken_by === who);
  const anyTakeOwnerUnknown = takes.some((x) => x.taken_by == null);
  const knowsRoshanEvents = knowsKills || knowsItems;
  /** Did my team hold this take's Aegis? Tracked directly from the known holder's side, independent of whether the kill row's side was known. */
  const heldByMine = (x) => x.aegis_holder_side === 'my_team';
  const heldByEnemy = (x) => x.aegis_holder_side === 'enemy';
  /** Buildings the Aegis holder's side took in the 300 s, independent of whether the killing side was known. */
  const aegisSideTook = (x) => x._aegisHolderBuildingsCount ?? 0;
  const publicTakes = takes.map(({ _aegisHolderBuildingsCount: _drop, ...rest }) => rest);
  // The Tormentors a hero landed the last hit on, when the trace kept them (same death rows as Roshan's).
  // Trace v6 optionally enriches each kill with `tormentor_damage` (attempt hitters) and `tormentor_shards` (verified Shard recipient).
  const knowsTormentorHits = Array.isArray(trace.tormentor_damage);
  const tormentorHits = (knowsTormentorHits ? trace.tormentor_damage : [])
    .map(([sec, who, dmg]) => [sec, heroOfName(trace, who), dmg])
    .filter((x) => x[1] >= 0);
  const knowsTormentorShards = Array.isArray(trace.tormentor_shards);
  const tormentorShards = knowsTormentorShards ? trace.tormentor_shards : null;
  const tormentorKillsRaw = Array.isArray(trace.tormentor_kills) ? trace.tormentor_kills : null;
  const tormentors = tormentorKillsRaw ? tormentorKillsRaw.map((row, ti) => {
    const t = row[0];
    const killer = heroOfName(trace, row[1]);
    const side = row[2] === 2 || row[2] === 3 ? row[2] : killer >= 0 ? trace.heroes[killer].team : null;
    const other = side == null ? null : (side === 2 ? 3 : 2);
    // Because both Tormentors share `npc_dota_miniboss` in the combat log without entity IDs,
    // concurrent or closely spaced Tormentor kills (within 60 s) cannot separate per-Tormentor damage cleanly.
    const hasNearbyOtherKill = tormentorKillsRaw.some((o, oi) => oi !== ti && Math.abs(o[0] - t) <= 60);
    const prevKillT = tormentorKillsRaw.reduce((best, o, oi) => (oi !== ti && o[0] < t && o[0] > best ? o[0] : best), -Infinity);
    let attempt = null;
    if (knowsTormentorHits && side != null && other != null && !hasNearbyOtherKill) {
      const back = tormentorHits.filter((x) => x[0] > prevKillT && x[0] <= t + 1).sort((x, y) => y[0] - x[0]);
      let start = Math.floor(t);
      const dealt = new Map();
      for (const [sec, who, dmg] of back) {
        if (start - sec > ATTEMPT_GAP) break;
        start = Math.min(start, sec);
        dealt.set(who, (dealt.get(who) ?? 0) + dmg);
      }
      if (dealt.size > 0) {
        const list = (tm) => [...dealt]
          .filter(([who]) => trace.heroes[who].team === tm)
          .sort((x, y) => y[1] - x[1])
          .map(([who, damage]) => ({ hero: trace.heroes[who].key, damage: Math.round(damage) }));
        attempt = {
          started: traceClock(start),
          seconds: Math.max(0, Math.round(t - start)),
          heroes_hitting: list(side),
          other_side_hitting: list(other),
          i_hit_it: dealt.has(h),
        };
      }
    }
    const shardRow = tormentorShards
      ? (tormentorShards[ti] && Math.abs(tormentorShards[ti].t - t) <= 1
        ? tormentorShards[ti]
        : tormentorShards.find((s) => s && Math.abs(s.t - t) <= 1) ?? null)
      : null;
    // Each kill has its own ref, so a review can cite one and the reader can open it.
    return {
      ref: `roshan:${key}:t${ti + 1}`,
      clock: traceClock(t),
      taken_by: side == null ? null : side === team ? 'my_team' : 'enemy',
      killed_by: killer >= 0 ? trace.heroes[killer].key : null,
      ...(attempt ? { attempt } : knowsTormentorHits && hasNearbyOtherKill ? { attempt_not_known: 'concurrent_tormentor_kills_ambiguous' } : {}),
      ...(knowsTormentorShards ? {
        shard_recipient: shardRow?.shard_recipient ?? null,
        ...(shardRow?.shard_source ? { shard_source: shardRow.shard_source } : {}),
      } : {}),
    };
  }) : null;
  const anyTormentorOwnerUnknown = Boolean(tormentors && tormentors.some((x) => x.taken_by == null));
  const withKill = takes.filter((x) => x.attempt);
  return {
    ref: `roshan:${key}`, ref_scope: 'summary',
    hero: key,
    // How the Roshans below were found. null counts: this trace was built before kills were kept — unknown, not none.
    read_from: knowsKills ? 'roshan_kills_and_aegis_pickups' : knowsItems ? 'aegis_pickups_only' : 'none',
    roshan_kills_in_the_trace: knowsKills ? kills.length : null,
    // Counted only when every take they are about has its attempt: a take seen only by its pickup (a summon's last
    // hit) or a kill whose hits were not kept may be one the player hit — then the count is not known.
    my_team_roshans_i_hit: knowsKills && knowsHits && !anyTakeOwnerUnknown && by('my_team').every((x) => x.attempt) ? by('my_team').filter((x) => x.attempt.i_hit_it).length : null,
    roshans_the_other_side_also_hit: knowsKills && knowsHits && takes.every((x) => x.attempt) ? withKill.filter((x) => x.attempt.other_side_hitting.length > 0).length : null,
    tormentors_my_team_took: tormentors && !anyTormentorOwnerUnknown ? tormentors.filter((x) => x.taken_by === 'my_team').length : null,
    tormentors_enemy_took: tormentors && !anyTormentorOwnerUnknown ? tormentors.filter((x) => x.taken_by === 'enemy').length : null,
    ...(tormentors ? { tormentors } : {}),
    roshans_my_team_took: knowsRoshanEvents && !anyTakeOwnerUnknown ? by('my_team').length : null,
    roshans_enemy_took: knowsRoshanEvents && !anyTakeOwnerUnknown ? by('enemy').length : null,
    // The Aegis is counted for the side that held it (independent of whether the kill row's side was known).
    my_team_aegis_used: knowsItems ? takes.filter((x) => heldByMine(x) && x.aegis === 'used').length : null,
    my_team_aegis_expired: knowsItems ? takes.filter((x) => heldByMine(x) && x.aegis === 'expired').length : null,
    // Only takes whose Aegis a hero of that side was seen holding: a kill with no pickup is not "with the Aegis".
    // By the side that held the Aegis: after a steal or unknown killer, the buildings the holder's side took.
    buildings_my_team_took_with_aegis: knowsItems && knowsBuildings ? takes.filter((x) => heldByMine(x)).reduce((n, x) => n + aegisSideTook(x), 0) : null,
    buildings_enemy_took_with_aegis: knowsItems && knowsBuildings ? takes.filter((x) => heldByEnemy(x)).reduce((n, x) => n + aegisSideTook(x), 0) : null,
    my_team_roshans_with_no_building_after: knowsRoshanEvents && knowsBuildings && !anyTakeOwnerUnknown ? by('my_team').filter((x) => x.buildings_taking_side_took_count === 0).length : null,
    roshans_i_was_at: knowsRoshanEvents && takes.every((x) => x.me != null) ? takes.filter((x) => x.me === 'holder' || x.me === 'there').length : null,
    takes: publicTakes,
    rule: knowsKills
      ? `a Roshan here is its kill by a hero, joined to the Aegis pickup within ${PICKUP_WITHIN} s (by the killing side, else by the other: aegis_stolen, and that Aegis counts for the side that held it); a pickup with no kill row (the last hit was not a hero's) is a take too. attempt = the hits on Roshan back from the kill with no gap over ${ATTEMPT_GAP} s; other_side_when_it_began = where each hero of the other side stood then, and how far from the pit Roshan died at; attempt_not_known = the trace kept the kill but not the hits, so who hit it and for how long is not known; where_not_known = the killer stood at neither pit (an illusion's last hit is the hero's), so nobody is placed near it or far from it; used = the holder died while holding the Aegis; expired = held 300 s; near = within 2200 of the killer at the kill; what followed = the 300 s from the pickup (from the kill, without one)`
      : 'a Roshan here is an Aegis pickup (this trace has no Roshan kill rows): taken at the second a hero first held the Aegis; used = the holder died while holding it; expired = held 300 s; near = within 2200 of the pit the holder stood at on the pickup; what followed = the 300 s from the pickup',
    gaps: [...gapsOf(trace).filter((g) => g?.topic !== 'roshan'), knowsKills
      ? { topic: 'roshan', reason: 'a Roshan whose last hit was not a hero\'s is seen only by its Aegis pickup, and not at all when nobody picked the Aegis up; who could see an attempt is not in the replay data' }
      : { topic: 'roshan', reason: 'no Roshan kill in this trace (built before kills were kept): a take is an Aegis pickup; a Roshan whose Aegis was denied or left is not seen, nor an Aegis carried in the backpack; who hit Roshan, for how long, and the Tormentors are not known' },
      ...(!knowsItems ? [{ topic: 'items', reason: 'no_items_in_trace' }] : []),
      ...(!knowsBuildings ? [{ topic: 'buildings', reason: 'no_buildings_in_trace' }] : []),
      ...(anyPositionUnknown ? [{ topic: 'roshan_positions', reason: 'hero_position_samples_missing_at_roshan' }] : []),
      ...(anyTakeOwnerUnknown ? [{ topic: 'roshan_owner', reason: 'roshan_taking_side_unknown_for_some_kills' }] : []),
      ...(anyTormentorOwnerUnknown ? [{ topic: 'tormentors', reason: 'tormentor_taking_side_unknown_for_some_kills' }] : []),
    ],
  };
}

export const ROSHAN_TOOL = {
  name: 'roshan_report',
  description: "Every Roshan the replay shows, from the player's side: when, which side took it, who held the Aegis, who of each side stood near it, where the player was (holder / there / not_there), what else dropped (Cheese, Refresher Shard, Roshan's Banner) and who got it, whether the Aegis was used (its holder died and came back) or expired, and in the 300 s after: the buildings each side took, the fights and who lost fewer, and the taking side's pushes. When the replay kept the kill: who landed it, which heroes hit Roshan in the attempt, how long it took, whether the other side hit it too, and where each hero of the other side stood when it began. Totals per side, the player's team's Roshans with no building after, and the Tormentors each side took. Use it for \"what did we do with Roshan / was their Roshan contested / why did their Roshan win them the game\".",
  input_schema: { type: 'object', properties: { hero: { type: 'string', description: 'Hero key as in match_overview, e.g. "beastmaster". The report is told from this hero\'s side: use the player.' } }, required: ['hero'], additionalProperties: false },
  run: roshanReport,
};
