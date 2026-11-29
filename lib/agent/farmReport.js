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
import { matchOverview, netWorthGraph, traceClock, traceRegion } from '../../packages/review-engine/src/trace/index.js';
import { windowReport } from './windowReport.js';
import { goldBySource, goldDifference, hasReplayXp, xpGainForRange } from './goldSources.js';

const STRETCH = 10;
const NEAR = 2200;
export const IDLE_MIN_SEC = 25;
const IDLE_START_SEC = 600;
const MAX_IDLE_LISTED = 3;
/** Buildings that are objectives: towers, barracks, the Ancient. */
const OBJECTIVE = /_(tower\d|melee_rax|range_rax|fort)(_(top|mid|bot))?$/;
const BY_ID = new Map(Object.values(STATIC_HEROES).map((h) => [h.id, h]));
const slugOf = (hero) => String(hero ?? '').trim().toLowerCase().replace(/^npc_dota_hero_/, '').replace(/[\s-]+/g, '_');
const inOwnBase = (x, y, team) => (team === 2 ? (x < -4600 && y < -4200) : (x > 4200 && y > 3800));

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
    for (const g of trace.gold) if (g[1] === seats[i] && g[0] >= 0 && g[0] <= last && g[2] !== 6 && g[3] > 0) perMinute[g[0]] += g[3];
    // Value at minute m: earned before m:00 (as a per-minute series is read at whole minutes).
    const cum = [0]; for (let m = 1; m <= last; m += 1) cum.push(cum[m - 1] + perMinute[m - 1]);
    series.set(h.key, cum);
    if (countsKnown) {
      const rows = trace.creep_kills.filter((r) => r[1] === seats[i]);
      if (rows.length && !rows.some((r) => Number.isInteger(r[3]))) countsKnown = false;
      // At each minute: the last running count before it; 0 with no kill row yet; null when there were kill rows and
      // none of them carried the count (a count not seen yet is not 0).
      const lh = []; let v = 0; let k = 0; let seen = false; let counted = false;
      for (let m = 0; m <= last; m += 1) { while (k < rows.length && rows[k][0] < m * 60) { seen = true; if (Number.isInteger(rows[k][3])) { v = rows[k][3]; counted = true; } k += 1; } lh.push(seen && !counted ? null : v); }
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
        ...(hasXpNoMoney ? [{ topic: 'experience_by_source', reason: 'total_xp_sampled_not_split_by_creep_vs_kill_source' }] : []),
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
          { topic: 'experience_by_source', reason: 'total_xp_sampled_not_split_by_creep_vs_kill_source' },
          ...(missingXpSamples ? [{ topic: 'experience_samples', reason: 'missing_xp_samples_for_some_heroes_or_minutes' }] : []),
        ]
        : [{ topic: 'experience_by_source', reason: 'not_in_replay_data' }]),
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
