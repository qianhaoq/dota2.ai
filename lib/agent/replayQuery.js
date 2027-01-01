/**
 * Replay queries the model can use to check a fact for itself (#405, B), instead of waiting for a report built for
 * that question.
 *
 * - combat_log: the trace's own rows in a window, filtered by hero and kind — casts, item uses (with the hero an
 *   item went to), hero deaths, purchases, damage between heroes and to buildings (summed per second by attacker,
 *   target and source), control and spell-immunity effects put on heroes, buildings destroyed, creep kills, gold by
 *   reason (per minute), Smoke of Deceit and runes on heroes, Roshan and Tormentor kills. Each row has its own ref (`log:<kind>:<n>`, n its place in the
 *   trace), so a sentence about one can cite it.
 * - hero_track: one hero second by second over a window: alive, where, what the replay shows them doing, health,
 *   mana, level.
 *
 * Nothing is inferred: a row says what the log wrote. A kind the trace was built without is a gap, never "none".
 */
import { modifierImpact } from '../../packages/review-engine/src/trace/modifierImpact.js';
import { VERIFIED_VISIBILITY_SOURCE, classifyDeath, exposedToEnemyAt, hasVerifiedEnemyVisibility, heroStateAt, traceClock, traceRegion, traceSeconds } from '../../packages/review-engine/src/trace/index.js';
import { goldBySource, goldDifference } from './goldSources.js';
import { dist, heroOfName, nameOf } from '../../packages/review-engine/src/trace/query.js';

export const LOG_WINDOW = 180;
export const LOG_ROWS = 200;
export const TRACK_WINDOW = 120;

const TRACK_CONTROLS = ['stunned', 'hexed', 'silenced', 'taunted', 'feared', 'slept', 'nightmared', 'command_restricted', 'rooted', 'muted'];
const TRACK_UNIT_STATES = ['disarmed', 'attack_immune', 'invisible', 'invulnerable'];

const fail = (error, extra = {}) => ({ error, ...extra });
const KILL = { l: 'lane_creep', d: 'deny', n: 'neutral', o: 'enemy_observer_ward', s: 'enemy_sentry_ward', c: 'enemy_courier', u: 'lane_creep_side_not_known', x: 'other' };
const GOLD = { 0: 'other', 1: 'death', 6: 'selling', 11: 'building', 12: 'hero_kill_or_assist', 13: 'lane_creep', 14: 'neutral', 15: 'roshan_or_tormentor', 16: 'courier', 17: 'bounty_rune', 20: 'ward', 21: 'courier' };
const XP_REASON = { 0: 'other', 1: 'hero', 2: 'creep', 3: 'roshan', 4: 'wisdom_shrine_or_tome', 5: 'outpost' };
const CONTROL = { i: 'spell_immune', r: 'rooted', s: 'silenced', t: 'other', d: 'defensive', b: 'break' };

// A combat-log duration also occurs on fears, saves and other states.
export function modifierKind(effect, tag) {
  if (tag === 'd' || tag === 'i' || tag === 'b') return CONTROL[tag];
  const impact = modifierImpact(effect);
  if (impact === 'taunted') return 'taunt';
  if (impact === 'silenced') return 'silenced';
  if (impact === 'feared' || /^modifier_fear(?:ed)?$/.test(effect)) return 'fear';
  if (/(?:^|_)(?:stun(?:ned)?|bashed|bash)(?:_|$)/.test(effect)) return 'stun';
  return CONTROL[tag] ?? 'other';
}

const sideOrTeam = (teamId, viewTeam) => (
  viewTeam
    ? { side: teamId === viewTeam ? 'my_team' : 'enemy' }
    : { team: teamId === 2 ? 'radiant' : teamId === 3 ? 'dire' : 'unknown' }
);
const viewTeamOf = (trace, ctx) => {
  const persp = typeof ctx?.perspective === 'string' ? ctx.perspective : typeof ctx?.hero === 'string' ? ctx.hero : null;
  if (!persp || !Array.isArray(trace?.heroes)) return null;
  const h = trace.heroes.find((x) => x.key === persp);
  return h?.team === 2 || h?.team === 3 ? h.team : null;
};

/**
 * Each kind: the trace field, the row's time, the heroes it involves (indexes into trace.names, or `whoHeroIndex`
 * for hero-index arrays like `buybacks`), and the row as the model reads it. `minute`: the row's time is a game minute, not a second.
 */
const KINDS = {
  cast: { field: 'casts', t: (r) => r[0], who: (r) => [r[1], r[3]], row: (tr, r) => ({ by: nameOf(tr, r[1]), ability: nameOf(tr, r[2]), target: r[3] >= 0 ? nameOf(tr, r[3]) : null }) },
  item_use: { field: 'item_uses', t: (r) => r[0], who: (r) => [r[1], r.length >= 5 ? r[4] ?? -1 : -1], row: (tr, r) => ({ by: nameOf(tr, r[1]), item: nameOf(tr, r[2]), ...(r.length >= 5 ? { to_hero: r[4] != null && r[4] >= 0 ? nameOf(tr, r[4]) : null } : {}) }) },
  death: { field: 'deaths', t: (r) => r[0], who: (r) => [r[1], r[2]], row: (tr, r) => { const c = classifyDeath(tr, r); return { hero: nameOf(tr, r[1]), killer: r[2] >= 0 ? nameOf(tr, r[2]) : null, ...(c.real ? {} : { resurrected_by: c.by }) }; } },
  purchase: { field: 'purchases', t: (r) => r[0], who: (r) => [r[1]], row: (tr, r) => ({ by: nameOf(tr, r[1]), item: nameOf(tr, r[2]) }) },
  damage: { field: 'damage', t: (r) => r[0], who: (r) => [r[1], r[2]], row: (tr, r) => ({ from: nameOf(tr, r[1]), to: nameOf(tr, r[2]), source: r[3] >= 0 ? nameOf(tr, r[3]) : 'attack', amount: r[4] }) },
  heal: { field: 'heals', t: (r) => r[0], who: (r) => [r[1], r[2]], row: (tr, r) => ({ by: nameOf(tr, r[1]), to: nameOf(tr, r[2]), source: r[3] >= 0 ? nameOf(tr, r[3]) : 'unknown', amount: r[4] }) },
  effect: { field: 'modifiers', t: (r) => r[0], who: (r) => [r[1], r[3]], keep: (r) => r[4] === 1, row: (tr, r) => ({ on: nameOf(tr, r[1]), effect: nameOf(tr, r[2]), by: r[3] >= 0 ? nameOf(tr, r[3]) : null, effect_kind: modifierKind(nameOf(tr, r[2]), r[6]), duration_in_log: Number.isFinite(r[5]) && r[5] > 0 ? r[5] : null }) },
  building: { field: 'buildings', t: (r) => r[0], who: () => [], row: (tr, r) => ({ building: nameOf(tr, r[1]) }) },
  creep_kill: { field: 'creep_kills', t: (r) => r[0], who: (r) => [r[1]], row: (tr, r) => ({ by: nameOf(tr, r[1]), what: KILL[r[2]] ?? 'other', last_hits_then: r[3] ?? null }) },
  // A minute's gold/XP: `from` and `to` are that minute's first and last second, so a sentence giving the minute as clock times is backed.
  gold: { field: 'gold', minute: true, t: (r) => r[0] * 60, who: (r) => [r[1]], row: (tr, r) => ({ hero: nameOf(tr, r[1]), minute: r[0], from: r[0] * 60, to: r[0] * 60 + 59, reason: GOLD[r[2]] ?? `code_${r[2]}`, gold: r[3] }) },
  xp: { field: 'xp_sources', minute: true, t: (r) => r[0] * 60, who: (r) => [r[1]], row: (tr, r) => ({ hero: nameOf(tr, r[1]), minute: r[0], from: r[0] * 60, to: r[0] * 60 + 59, reason: XP_REASON[r[2]] ?? `code_${r[2]}`, xp: r[3] }) },
  smoke: { field: 'smokes', t: (r) => r[0], who: (r) => [r[1], r[2]], row: (tr, r) => ({ hero: nameOf(tr, r[1]), used_by: nameOf(tr, r[2]), until: r[3] == null ? null : traceClock(r[3]) }) },
  rune: { field: 'runes', t: (r) => r[0], who: (r) => [r[1]], row: (tr, r) => ({ hero: nameOf(tr, r[1]), rune: r[2], until: r[3] == null ? null : traceClock(r[3]) }) },
  buyback: { field: 'buybacks', t: (r) => r[0], who: () => [], whoHeroIndex: (r) => [r[1]], row: (tr, r) => ({ hero: tr.heroes?.[r[1]]?.key ?? null }) },
  glyph: { field: 'glyphs', t: (r) => r[0], who: () => [], row: (_tr, r, viewTeam) => ({ ...sideOrTeam(r[1], viewTeam) }) },
  scan: { field: 'scans', t: (r) => r[0], who: () => [], row: (_tr, r, viewTeam) => ({ ...sideOrTeam(r[1], viewTeam), region: Number.isFinite(r[2]) && Number.isFinite(r[3]) ? traceRegion(r[2], r[3]) : null }) },
  roshan_kill: { field: 'roshan_kills', t: (r) => r[0], who: (r) => [r[1]], row: (tr, r) => ({ last_hit: r[1] >= 0 ? nameOf(tr, r[1]) : null }) },
  tormentor_kill: { field: 'tormentor_kills', t: (r) => r[0], who: (r) => [r[1]], row: (tr, r) => ({ last_hit: r[1] >= 0 ? nameOf(tr, r[1]) : null }) },
};
export const LOG_KINDS = Object.keys(KINDS);

/** One row of the log as the model reads it, by its ref (`log:<kind>:<n>`), or null. */
export function logRow(trace, kind, n, ctx = {}) {
  const k = Object.hasOwn(KINDS, kind) ? KINDS[kind] : null;
  const r = k && Number.isInteger(n) && n >= 0 ? trace[k.field]?.[n] : null;
  if (!Array.isArray(r) || (k.keep && !k.keep(r))) return null;
  const viewTeam = viewTeamOf(trace, ctx);
  return { ref: `log:${kind}:${n}`, ...(k.minute ? {} : { t: Math.round(k.t(r) * 10) / 10, clock: traceClock(k.t(r)) }), kind, ...k.row(trace, r, viewTeam) };
}

export function combatLog(trace, args = {}, ctx = {}) {
  const from = traceSeconds(args.from); const to = traceSeconds(args.to);
  if (from == null || to == null || to < from) return fail('bad_window', { hint: 'from and to as seconds or "m:ss", from before to' });
  if (to - from > LOG_WINDOW) return fail('window_too_long', { max_seconds: LOG_WINDOW });
  const kinds = Array.isArray(args.kinds) && args.kinds.length ? args.kinds : LOG_KINDS;
  const unknown = kinds.filter((k) => !Object.hasOwn(KINDS, k));
  if (unknown.length) return fail('unknown_kind', { kinds: LOG_KINDS });
  let heroName = null;
  if (args.hero != null) {
    const h = trace.heroes.findIndex((x) => x.key === args.hero);
    if (h < 0) return fail('unknown_hero', { heroes: trace.heroes.map((x) => x.key) });
    heroName = h;
  }
  const rows = []; const gaps = [];
  for (const kind of kinds) {
    const k = KINDS[kind];
    const list = trace[k.field];
    // A field the trace was built without: what happened is not known, not "nothing".
    if (!Array.isArray(list)) { gaps.push({ topic: kind, reason: 'not_in_this_trace' }); continue; }
    if (kind === 'item_use' && list.length && !list.some((r) => r.length >= 5)) gaps.push({ topic: 'item_use', reason: 'item_targets_not_in_trace' });
    if (kind === 'heal') {
      gaps.push({ topic: 'heal', reason: 'heal_buckets_below_50_hp_omitted' });
      if (trace.healing_truncated === true) gaps.push({ topic: 'heal', reason: 'heal_rows_truncated_at_4000_largest_only_not_complete_window' });
    }
    list.forEach((r, n) => {
      const t = k.t(r);
      // A minute's gold/XP is in the window when any second of that minute is.
      if (k.minute ? t + 59 < from || t > to : t < from || t > to) return;
      if (k.keep && !k.keep(r)) return;
      if (heroName != null) {
        const matched = k.whoHeroIndex
          ? k.whoHeroIndex(r).includes(heroName)
          : k.who(r).some((i) => i >= 0 && heroOfName(trace, i) === heroName);
        if (!matched) return;
      }
      rows.push({ t, row: logRow(trace, kind, n, ctx) });
    });
  }
  rows.sort((a, b) => a.t - b.t);
  return {
    ref_scope: 'rows', from: traceClock(from), to: traceClock(to), ...(heroName != null ? { hero: args.hero } : {}), kinds,
    rows: rows.slice(0, LOG_ROWS).map((x) => x.row),
    ...(rows.length > LOG_ROWS ? { rows_not_listed: rows.length - LOG_ROWS, hint: 'narrow the window, the hero or the kinds' } : {}),
    rule: 'Each row is the combat log as the replay wrote it, with its own ref. damage is summed per second by attacker, target and source ("attack": a right click); an illusion\'s damage is its own attacker ("illusion:<hero>"). heal retains only per-second real-hero buckets >= 50 HP. effect lists effects put on heroes (stuns, roots, silences, spell immunity) as they began. smoke and rune: when a hero had one, until when (the log does not say whether a smoke expired or was broken); a bounty rune is gold (bounty_rune), a wisdom rune is not seen. gold is per game minute and reason; it does not add up to net worth. A summon\'s creep kill has no row of its own.',
    gaps,
  };
}

/** Compare two named heroes over the SAME clock interval. The two readings
 * deliberately have different resolutions. Never silently round a fight into
 * a minute's income or use closest-hero distance for the named pair. */
export function compareHeroes(trace, args = {}, ctx = {}) {
  const { hero, against, mode } = args;
  const heroes = trace.heroes;
  const ids = [hero, against].map(key => heroes.findIndex(h => h.key === key));
  if (ids.includes(-1) || ids[0] === ids[1]) return fail('two_distinct_heroes_required', { heroes: heroes.map(h=>h.key) });
  const from = traceSeconds(args.from), to = traceSeconds(args.to);
  if (![from,to].every(Number.isSafeInteger) || from < 0 || to < from || to > 86400 ||
      !Number.isInteger(trace.n) || !Number.isInteger(trace.t0) ||
      from < trace.t0 || to > trace.t0 + trace.n - 1) return fail('bad_window');
  const view = viewTeamOf(trace, ctx);
  const side = i => view == null ? null : heroes[i].team !== view ? 'enemy'
    : heroes[i].key === (ctx.perspective ?? ctx.hero) ? 'me' : 'ally';
  const out = {
    ref: [mode,hero,against,from+'-'+to].join(':'), hero, against,
    side: side(ids[0]), against_side: side(ids[1]), from, to, clock: traceClock(from), until: traceClock(to),
  };
  if (mode === 'distance') {
    if (to-from > 30) return fail('window_too_long',{max_seconds:30});
    const sample = (id,t) => {
      const state = trace.states?.[id], k = t - trace.t0;
      const x = state?.x?.[k], y = state?.y?.[k];
      return state?.alive?.[k] === 1 && Number.isFinite(x) && Number.isFinite(y) ? {x,y} : null;
    };
    const samples = Array.from({ length: to-from+1 }, (_,j) => {
      const t = from + j;
      const [a,b] = ids.map(i=>sample(i,t));
      return { t, clock: traceClock(t), distance: a && b ? Math.round(dist(a,b)) : null };
    });
    return { ...out, samples, rule: 'Straight-line 1Hz samples only. No vision, path, castability or reaction-time evidence.',
      gaps: samples.some(s=>s.distance==null) ? [{ topic: 'distance', reason: 'missing_or_not_alive' }] : [] };
  }
  if (mode !== 'compare' || from%60 || to%60 || from===to)
    return fail('whole_minutes_required',{hint:'Whole minutes, e.g. 10:00 to 15:00 exclusive'});
  const read = id => {
    const index = trace.names?.indexOf(heroes[id].npc);
    if (!(index>=0) || !Array.isArray(trace.gold) ||
        !trace.gold.some(row=>row[1]===index && row[0]>=from/60 && row[0]<to/60)) return null;
    const s = goldBySource(trace,[index],from/60,to/60);
    return s && { ...s, lane_plus_neutrals: s.lane_creeps+s.neutrals };
  };
  const [first, second] = ids.map(read);
  return { ...out, first, second, first_minus_second: first && second ? goldDifference(first,second) : null,
    rule: 'Logged income by source [from,to). Excludes passive income and sales. Not net worth, route, or the reason a fight happened.',
    gaps: [first,second].flatMap((row,i)=> row ? [] : [{topic: 'gold', hero: heroes[ids[i]].key, reason: 'no_rows_in_window'}]) };
}

export function heroTrack(trace, args = {}) {
  const h = trace.heroes.findIndex((x) => x.key === args.hero);
  if (h < 0) return fail('unknown_hero', { heroes: trace.heroes.map((x) => x.key) });
  const from = traceSeconds(args.from); const to = traceSeconds(args.to);
  if (from == null || to == null || to < from) return fail('bad_window', { hint: 'from and to as seconds or "m:ss", from before to' });
  if (to - from > TRACK_WINDOW) return fail('window_too_long', { max_seconds: TRACK_WINDOW });
  const myTeam = trace.heroes[h].team;
  // Keep the event clock independent of the 1 Hz state samples. The ref
  // carries integer bounds, so replaying it must yield the same rows even
  // if the caller passed fractional seconds. No inference of attempted casts.
  const activity = Math.ceil(from) <= Math.floor(to) && Array.isArray(trace.names)
    ? combatLog(trace, {hero: args.hero, from: Math.ceil(from), to: Math.floor(to), kinds: ['cast', 'item_use']})
    : null;
  const heroCtrl = Array.isArray(trace.controls) && trace.controls[h] && typeof trace.controls[h] === 'object' && !Array.isArray(trace.controls[h])
    ? trace.controls[h]
    : null;
  const hasUnitStateCoverage = Array.isArray(trace.unit_states_unobserved);
  const heroUnitStateUnobserved = hasUnitStateCoverage && Array.isArray(trace.unit_states_unobserved[h])
    ? trace.unit_states_unobserved[h]
    : null;
  const heroUnitStates = Array.isArray(trace.unit_states)
    && trace.unit_states[h]
    && typeof trace.unit_states[h] === 'object'
    && !Array.isArray(trace.unit_states[h])
    && (!hasUnitStateCoverage || heroUnitStateUnobserved != null)
    ? trace.unit_states[h]
    : null;
  const hasVerifiedVis = hasVerifiedEnemyVisibility(trace, h);
  const nearestSideDist = (t, pos, enemySide) => {
    const k = t - trace.t0;
    let best = Infinity;
    let foundAlive = false;
    for (let j = 0; j < trace.heroes.length; j += 1) {
      if (j === h) continue;
      if (enemySide ? trace.heroes[j].team === myTeam : trace.heroes[j].team !== myTeam) continue;
      const st = trace.states?.[j];
      if (!st || k < 0 || k >= trace.n) return null;
      const alive = st.alive?.[k];
      if (alive == null) return null;
      if (alive === 1) {
        const ox = st.x?.[k];
        const oy = st.y?.[k];
        if (ox == null || oy == null) return null;
        foundAlive = true;
        const d = dist(pos, { x: ox, y: oy });
        if (d < best) best = d;
      }
    }
    return foundAlive ? best : null;
  };
  const aliveArr = trace.states?.[h]?.alive;
  const traceEnd = Number.isFinite(trace.t0) && Number.isFinite(trace.n) && trace.n > 0 ? trace.t0 + trace.n - 1 : null;
  let heroEnd = null;
  if (Array.isArray(aliveArr) && Number.isFinite(trace.t0) && Number.isFinite(trace.n) && trace.n > 0) {
    for (let k = Math.min(trace.n, aliveArr.length) - 1; k >= 0; k -= 1) {
      if (aliveArr[k] != null) { heroEnd = trace.t0 + k; break; }
    }
  }
  // Matches `fightReport.js`: reject intervals whose end was auto-closed at trace/hero end or after missing samples.
  const hasObservedSpanEnd = (a, b, tag) => {
    if (tag === 'unobserved_end') return false;
    if (!Array.isArray(aliveArr) || traceEnd == null || heroEnd == null) return false;
    if (b >= traceEnd - 0.6 || b >= heroEnd - 0.6) return false;
    const fromSec = Math.ceil(a);
    const toSec = Math.ceil(b);
    for (let sec = fromSec; sec <= toSec; sec += 1) {
      const k = sec - trace.t0;
      if (k < 0 || k >= trace.n || aliveArr[k] == null) return false;
    }
    return true;
  };
  let sawUnobservedControlEnd = false;
  let sawUnobservedUnitStateEnd = false;
  let sawIncompleteUnitState = false;
  const activeFlagsAt = (map, kindsList, t, onUnobserved) => {
    if (!map) return null;
    const active = [];
    for (const kind of kindsList) {
      const spans = map[kind];
      if (!Array.isArray(spans)) continue;
      // Intervals in `build.js` are closed at the first unblocked sample (`[start, end)`).
      for (const sp of spans) {
        if (!Array.isArray(sp) || sp.length < 2) continue;
        const [a, b, tag] = sp;
        if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) continue;
        const observedEnd = hasObservedSpanEnd(a, b, tag);
        const autoClosedAtEnd = !observedEnd && ((traceEnd != null && b >= traceEnd - 0.6) || (heroEnd != null && b >= heroEnd - 0.6));
        const coversT = autoClosedAtEnd ? (a <= t && t <= b) : (a <= t && t < b);
        if (!coversT) continue;
        if (!observedEnd) {
          onUnobserved();
          return { uncertain: true };
        }
        active.push(kind);
        break;
      }
    }
    return { uncertain: false, active };
  };
  const controlsAt = (t) => activeFlagsAt(heroCtrl, TRACK_CONTROLS, t, () => { sawUnobservedControlEnd = true; });
  const unitStatesAt = (t) => {
    if (!heroUnitStates) return null;
    if (!hasUnitStateCoverage) {
      sawIncompleteUnitState = true;
      return { uncertain: true };
    }
    const missingAtT = heroUnitStateUnobserved.some((sp) => (
      Array.isArray(sp) && sp.length >= 2 && Number.isFinite(sp[0]) && Number.isFinite(sp[1])
      && sp[0] < t + 0.5 && sp[1] >= t - 0.5
    ));
    if (missingAtT) {
      sawIncompleteUnitState = true;
      return { uncertain: true };
    }
    return activeFlagsAt(heroUnitStates, TRACK_UNIT_STATES, t, () => { sawUnobservedUnitStateEnd = true; });
  };
  const seconds = [];
  let prevAlive = null;
  for (let t = Math.ceil(from); t <= Math.floor(to); t += 1) {
    // Only a second with its own sample: heroStateAt would borrow one up to 2 s away, and label it with this clock.
    const k = t - trace.t0;
    const x = trace.states?.[h]?.x?.[k];
    const y = trace.states?.[h]?.y?.[k];
    const own = x != null && y != null;
    const s = own ? heroStateAt(trace, h, t) : { known: false };
    if (!s.known) {
      prevAlive = null;
      seconds.push({ clock: traceClock(t), known: false });
      continue;
    }
    if (!s.alive) {
      prevAlive = null;
      seconds.push({ clock: traceClock(t), alive: false, respawn_in: s.respawn_in ?? null, doing: s.doing, hp_pct: s.hp_pct, mana: s.mana, level: s.level });
      continue;
    }
    const pos = { x, y };
    const step_units = prevAlive && prevAlive.t === t - 1 ? dist(prevAlive, pos) : null;
    prevAlive = { t, x, y };
    const ctrlState = controlsAt(t);
    const uState = unitStatesAt(t);
    seconds.push({
      clock: traceClock(t),
      alive: true,
      place: s.place,
      doing: s.doing,
      hp_pct: s.hp_pct,
      mana: s.mana,
      level: s.level,
      step_units,
      nearest_enemy_dist: nearestSideDist(t, pos, true),
      nearest_ally_dist: nearestSideDist(t, pos, false),
      ...(ctrlState?.uncertain ? { controls: null } : ctrlState?.active?.length ? { controls: ctrlState.active } : {}),
      ...(uState?.uncertain ? { unit_states: null } : uState?.active?.length ? { unit_states: uState.active } : {}),
      ...(hasVerifiedVis ? { exposed_to_enemy: exposedToEnemyAt(trace, h, t) } : {}),
    });
  }
  return {
    // Cited whole: a sentence may quote any second's numbers.
    ref: `track:${args.hero}:${Math.ceil(from)}:${Math.floor(to)}`, hero: args.hero, from: traceClock(from), to: traceClock(to),
    ...(hasVerifiedVis ? { visibility_source: VERIFIED_VISIBILITY_SOURCE } : {}),
    // Item targets can be absent even in a perfectly sampled track. Scope
    // the log's gaps to those rows, independently of movement/HP coverage.
    actions: {
      logged_by_or_on_hero: activity?.rows?.length ? activity.rows : null,
      ...(activity?.rows_not_listed && {rows_not_listed: activity.rows_not_listed}),
      gaps: activity?.gaps ?? [{ topic:'actions', reason:'missing_names_or_no_whole_second' }],
    },
    seconds,
    rule: 'doing is what the replay shows within a few seconds: trading damage with enemy heroes, hitting enemy buildings, farming (a creep kill within 10 s), in own base, or none of these. place is a map region. step_units is 1 s movement distance from the prior alive sample; nearest_enemy_dist/nearest_ally_dist are distances to the nearest living hero on each side (null when any hero on that side is unsampled or all are dead); controls/unit_states list confirmed active disables or disarmed/attack_immune/invisible/invulnerable states at that second when non-empty, or null when overlapping an unobserved-end interval; exposed_to_enemy appears only on replays with verified enemy visibility (`source: replay_verified_visibility_flag`).',
    gaps: [
      ...(seconds.some((s) => s.known === false) ? [{ topic: 'samples', reason: 'some seconds have no sample' }] : []),
      // Without creep kills the trace cannot show farming: "none of these" then does not rule it out.
      ...(Array.isArray(trace.creep_kills) ? [] : [{ topic: 'farming', reason: 'no_creep_kills_in_trace: farming is not seen, and none_of_these does not rule it out' }]),
      ...(!heroCtrl ? [{ topic: 'controls', reason: 'no_controls_in_trace' }] : sawUnobservedControlEnd ? [{ topic: 'controls', reason: 'unobserved_control_end_in_window' }] : []),
      ...(!heroUnitStates
        ? [{ topic: 'unit_states', reason: 'no_unit_states_in_trace' }]
        : [
            ...(sawIncompleteUnitState ? [{ topic: 'unit_states', reason: 'unit_state_samples_incomplete_in_window' }] : []),
            ...(sawUnobservedUnitStateEnd ? [{ topic: 'unit_states', reason: 'unobserved_unit_state_end_in_window' }] : []),
          ]),
      ...(hasVerifiedVis ? [{ topic: 'vision', reason: 'verified_enemy_visibility_sampled_not_full_fog_map' }] : []),
    ],
  };
}

const TIME = { type: ['number', 'string'], description: 'Game time: seconds, or "m:ss".' };
export const REPLAY_QUERY_TOOLS = [
  {
    name: 'combat_log',
    description: `The replay's own rows in a window of at most ${LOG_WINDOW} s, filtered by hero (as actor or target) and kind: casts, item uses (and which hero an item went to), deaths, purchases, damage between heroes and to buildings, stuns and other effects on heroes, buildings destroyed, creep kills, gold by reason, Smoke of Deceit and runes, Roshan and Tormentor kills. Use it to check a fact before you state it. Each row has its own ref.`,
    input_schema: { type: 'object', properties: { from: TIME, to: TIME, hero: { type: 'string', description: 'Hero key as in match_overview; leave out for every hero.' }, kinds: { type: 'array', items: { type: 'string', enum: LOG_KINDS }, description: 'Leave out for every kind.' } }, required: ['from', 'to'], additionalProperties: false },
    run: combatLog,
  },
  {
    name: 'hero_track',
    description: `One hero second by second over at most ${TRACK_WINDOW} s: alive, where, what the replay shows them doing, health, mana, level.`,
    input_schema: { type: 'object', properties: { hero: { type: 'string', description: 'Hero key as in match_overview.' }, from: TIME, to: TIME }, required: ['hero', 'from', 'to'], additionalProperties: false },
    run: heroTrack,
  },
];
