/**
 * Pure deterministic 30-match Player Dossier compiler (`dota2.ai/player-dossier@1`).
 *
 * Strictly enforces:
 * - Standard PvP isolation (User Decision 2): analyzes ONLY `ranked` + `unranked` standard PvP matches
 *   (or `ranked` only when `scope === 'ranked'`). Unconditionally excludes `turbo`, `pve`, `custom`,
 *   and `unknown`-mode matches (recording exact excluded counts & gaps).
 * - Unknown is not false: every average/delta aggregates ONLY over matches with known fields;
 *   streaks stop at any `won: null` boundary; missing telemetry stays `null` + `gaps`, never `0`.
 * - AI-native facts only (#405): computes neutral statistics, session clusters, hero-pool counts,
 *   and win-vs-loss deltas without hardcoded fault verdicts or tilt scores.
 * - Zero PII persistence (ADR-003): pure in-memory transform, never writes to disk or GCS.
 */
import { getStaticHero, heroByInput, heroByKey } from '../../../packages/review-engine/src/staticHeroes.js';
import { classifyMatchType } from '../matchType.js';

export const PLAYER_DOSSIER_SCHEMA = 'dota2.ai/player-dossier@1';
export const PLAYER_DOSSIER_MAX_MATCHES = 30;
export const PLAYER_DOSSIER_SCOPES = Object.freeze(['standard', 'ranked']);
export const SESSION_GAP_SEC = 35 * 60;
export const QUICK_REQUEUE_MAX_SEC = 10 * 60;

const LANE_ROLE_NAMES = Object.freeze({
  1: { key: 'safe_lane', en: 'Safe Lane', zh: '优势路', ru: 'Лёгкая линия', es: 'Línea segura' },
  2: { key: 'mid_lane', en: 'Mid Lane', zh: '中路', ru: 'Центральная линия', es: 'Línea central' },
  3: { key: 'off_lane', en: 'Off Lane', zh: '劣势路', ru: 'Сложная линия', es: 'Línea difícil' },
  4: { key: 'jungle', en: 'Jungle', zh: '野区', ru: 'Лес', es: 'Jungla' },
});

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const round1 = (n) => Math.round(n * 10) / 10;
const round2 = (n) => Math.round(n * 100) / 100;
const meanOf = (arr) => (arr.length ? arr.reduce((s, x) => s + x, 0) / arr.length : null);
const pctOf = (num, den) => (den > 0 ? Math.round((num / den) * 100) : null);

function resolveHeroFilterId(heroFilter) {
  if (heroFilter == null || heroFilter === '') return { active: false, id: null };
  if (Number.isInteger(heroFilter) && heroFilter > 0) {
    const found = getStaticHero(heroFilter);
    return { active: true, id: found?.id ?? null };
  }
  const s = String(heroFilter).trim();
  if (!s) return { active: false, id: null };
  if (/^[1-9]\d{0,3}$/.test(s)) {
    const found = getStaticHero(Number(s));
    return { active: true, id: found?.id ?? null };
  }
  const found = heroByKey(s) ?? heroByInput(s);
  return { active: true, id: found?.id ?? null };
}

function summarizeRecord(rows) {
  const decided = rows.filter((r) => typeof r.won === 'boolean');
  const wins = decided.filter((r) => r.won === true).length;
  const losses = decided.length - wins;
  const deaths = rows.map((r) => (Array.isArray(r.kda) && isNum(r.kda[1]) ? r.kda[1] : null)).filter(isNum);
  return {
    games: rows.length,
    decided: decided.length,
    wins,
    losses,
    win_rate_pct: pctOf(wins, decided.length),
    avg_deaths: deaths.length ? round1(meanOf(deaths)) : null,
  };
}

function computeAvgMetrics(rows) {
  const kdaRows = rows.filter((r) => Array.isArray(r.kda) && r.kda.length >= 3 && r.kda.every(isNum));
  let kda = null;
  if (kdaRows.length > 0) {
    const sumK = kdaRows.reduce((s, r) => s + r.kda[0], 0);
    const sumD = kdaRows.reduce((s, r) => s + r.kda[1], 0);
    const sumA = kdaRows.reduce((s, r) => s + r.kda[2], 0);
    kda = {
      avg_kills: round1(sumK / kdaRows.length),
      avg_deaths: round1(sumD / kdaRows.length),
      avg_assists: round1(sumA / kdaRows.length),
      ratio: round2((sumK + sumA) / Math.max(1, sumD)),
      sample_games: kdaRows.length,
    };
  }
  const avgField = (fn, round = Math.round) => {
    const vals = rows.map(fn).filter(isNum);
    return vals.length ? { value: round(meanOf(vals)), sample_games: vals.length } : null;
  };
  return {
    kda,
    avg_duration_min: avgField((r) => (isNum(r.duration) && r.duration > 0 ? r.duration / 60 : null), round1),
    avg_gpm: avgField((r) => (isNum(r.gpm) && r.gpm > 0 ? r.gpm : null), Math.round),
    avg_xpm: avgField((r) => (isNum(r.xpm) && r.xpm > 0 ? r.xpm : null), Math.round),
    avg_hero_damage: avgField((r) => (isNum(r.hero_damage) && r.hero_damage >= 0 ? r.hero_damage : null), Math.round),
    avg_tower_damage: avgField((r) => (isNum(r.tower_damage) && r.tower_damage >= 0 ? r.tower_damage : null), Math.round),
    avg_last_hits_per_10m: avgField(
      (r) => (isNum(r.last_hits) && isNum(r.duration) && r.duration >= 300 ? (r.last_hits / (r.duration / 600)) : null),
      round1,
    ),
  };
}

/**
 * Compute streaks over newest-first matches.
 * Honors "Unknown != false": any `won: null` stops the streak boundary rather than skipping across it.
 */
function computeStreaks(newestFirst) {
  // Unknown != false: when any analyzed match lacks a valid start_time, chronological order
  // cannot be established from timestamps, so streak & recent-form metrics stay unknown (null).
  if (newestFirst.some((m) => !(isNum(m.start_time) && m.start_time > 0))) {
    return {
      ref: 'player:streak',
      current_streak: null,
      longest_loss_streak_in_window: null,
      longest_win_streak_in_window: null,
      recent_form_newest_first: null,
      last_10: null,
      chronology_unknown: true,
    };
  }
  let curKind = null;
  let curMatches = [];
  for (const m of newestFirst) {
    if (typeof m.won !== 'boolean') break;
    const kind = m.won ? 'win' : 'loss';
    if (curKind === null) {
      curKind = kind;
      curMatches.push(m);
    } else if (kind === curKind) {
      curMatches.push(m);
    } else {
      break;
    }
  }
  const current_streak = curKind && curMatches.length >= 2
    ? {
        kind: curKind,
        count: curMatches.length,
        match_ids: curMatches.map((m) => m.match_id),
        heroes: curMatches.map((m) => m.hero_slug),
        started_at: curMatches[curMatches.length - 1].start_time ?? null,
        ended_at: curMatches[0].start_time ?? null,
      }
    : null;

  let longestWin = 0;
  let longestLoss = 0;
  let runKind = null;
  let runLen = 0;
  for (const m of newestFirst) {
    if (typeof m.won !== 'boolean') {
      runKind = null;
      runLen = 0;
      continue;
    }
    const k = m.won ? 'win' : 'loss';
    if (k === runKind) runLen += 1;
    else { runKind = k; runLen = 1; }
    if (k === 'win' && runLen > longestWin) longestWin = runLen;
    if (k === 'loss' && runLen > longestLoss) longestLoss = runLen;
  }

  const last10 = newestFirst.slice(0, 10);
  const last10Rec = summarizeRecord(last10);
  const formChars = newestFirst.map((m) => (m.won === true ? 'W' : m.won === false ? 'L' : '?')).join('');

  return {
    ref: 'player:streak',
    current_streak,
    longest_loss_streak_in_window: longestLoss,
    longest_win_streak_in_window: longestWin,
    recent_form_newest_first: formChars,
    last_10: {
      games: last10Rec.games,
      decided: last10Rec.decided,
      wins: last10Rec.wins,
      losses: last10Rec.losses,
      win_rate_pct: last10Rec.win_rate_pct,
    },
  };
}

/**
 * Cluster chronological matches into play sessions using a 35-minute inter-match gap,
 * and report factual game-index & post-loss quick-requeue (<= 10 min) splits.
 */
function computeSessions(newestFirst) {
  const timed = newestFirst
    .filter((m) => isNum(m.start_time) && m.start_time > 0)
    .sort((a, b) => a.start_time - b.start_time || a.match_id - b.match_id);
  const missingStartCount = newestFirst.length - timed.length;
  const unknownDurationCount = timed.filter((m) => !(isNum(m.duration) && m.duration > 0)).length;

  if (timed.length === 0) {
    return {
      ref: 'player:sessions',
      session_gap_minutes: Math.round(SESSION_GAP_SEC / 60),
      quick_requeue_threshold_minutes: Math.round(QUICK_REQUEUE_MAX_SEC / 60),
      sessions_count: null,
      longest_session_games: null,
      multi_game_sessions: null,
      by_game_position_in_session: null,
      quick_requeue_after_loss: null,
      after_break_or_win: null,
      sessions: [],
      unknown_duration_games: 0,
      missing_start_time_games: missingStartCount,
    };
  }

  // Unknown != false: when any analyzed match lacks start_time or duration, inter-match gaps and
  // session boundaries cannot be established (an omitted match could bridge two timed matches, and
  // a missing duration cannot be treated as 0s). Keep session clustering/positions null; only
  // aggregate post-loss quick requeues when all matches have start_time (no hidden in-between game)
  // and the preceding loss has a known duration.
  if (unknownDurationCount > 0 || missingStartCount > 0) {
    const knownQuickRequeue = [];
    if (missingStartCount === 0) {
      for (let i = 1; i < timed.length; i += 1) {
        const prev = timed[i - 1];
        const next = timed[i];
        if (prev.won === false && isNum(prev.duration) && prev.duration > 0) {
          const gapSec = next.start_time - (prev.start_time + prev.duration);
          if (gapSec >= 0 && gapSec <= QUICK_REQUEUE_MAX_SEC) {
            knownQuickRequeue.push(next);
          }
        }
      }
    }
    return {
      ref: 'player:sessions',
      session_gap_minutes: Math.round(SESSION_GAP_SEC / 60),
      quick_requeue_threshold_minutes: Math.round(QUICK_REQUEUE_MAX_SEC / 60),
      sessions_count: null,
      longest_session_games: null,
      multi_game_sessions: null,
      by_game_position_in_session: null,
      quick_requeue_after_loss: knownQuickRequeue.length
        ? {
            ...summarizeRecord(knownQuickRequeue),
            match_ids: knownQuickRequeue.map((m) => m.match_id),
          }
        : null,
      after_break_or_win: null,
      sessions: [],
      unknown_duration_games: unknownDurationCount,
      missing_start_time_games: missingStartCount,
    };
  }

  const sessions = [];
  let cur = [timed[0]];
  for (let i = 1; i < timed.length; i += 1) {
    const prev = cur[cur.length - 1];
    const next = timed[i];
    const prevEnd = prev.start_time + prev.duration;
    const gapSec = next.start_time - prevEnd;
    if (gapSec <= SESSION_GAP_SEC) {
      cur.push(next);
    } else {
      sessions.push(cur);
      cur = [next];
    }
  }
  sessions.push(cur);

  const pos1 = [];
  const pos2To3 = [];
  const pos4Plus = [];
  const quickRequeueAfterLoss = [];
  const afterBreakOrWin = [];

  for (const s of sessions) {
    for (let i = 0; i < s.length; i += 1) {
      const m = s[i];
      if (i === 0) pos1.push(m);
      else if (i <= 2) pos2To3.push(m);
      else pos4Plus.push(m);

      if (i === 0) {
        afterBreakOrWin.push(m);
      } else {
        const prev = s[i - 1];
        const prevEnd = prev.start_time + prev.duration;
        const gapSec = m.start_time - prevEnd;
        if (prev.won === false && gapSec >= 0 && gapSec <= QUICK_REQUEUE_MAX_SEC) {
          quickRequeueAfterLoss.push(m);
        } else if (prev.won === true || gapSec > QUICK_REQUEUE_MAX_SEC) {
          afterBreakOrWin.push(m);
        }
      }
    }
  }

  const shapedSessions = sessions
    .slice()
    .reverse()
    .slice(0, 10)
    .map((s, idx) => {
      const rec = summarizeRecord(s);
      const firstStart = s[0].start_time;
      const last = s[s.length - 1];
      const lastEnd = last.start_time + last.duration;
      return {
        session_index: idx + 1,
        games: rec.games,
        wins: rec.wins,
        losses: rec.losses,
        win_rate_pct: rec.win_rate_pct,
        duration_span_min: Math.max(1, Math.round((lastEnd - firstStart) / 60)),
        start_time: firstStart,
        end_time: lastEnd,
        match_ids: s.map((m) => m.match_id),
      };
    });

  return {
    ref: 'player:sessions',
    session_gap_minutes: Math.round(SESSION_GAP_SEC / 60),
    quick_requeue_threshold_minutes: Math.round(QUICK_REQUEUE_MAX_SEC / 60),
    sessions_count: sessions.length,
    longest_session_games: Math.max(...sessions.map((s) => s.length)),
    multi_game_sessions: sessions.filter((s) => s.length >= 2).length,
    by_game_position_in_session: {
      game_1: summarizeRecord(pos1),
      game_2_to_3: pos2To3.length ? summarizeRecord(pos2To3) : null,
      game_4_plus: pos4Plus.length ? summarizeRecord(pos4Plus) : null,
    },
    quick_requeue_after_loss: quickRequeueAfterLoss.length
      ? {
          ...summarizeRecord(quickRequeueAfterLoss),
          match_ids: quickRequeueAfterLoss.map((m) => m.match_id),
        }
      : null,
    after_break_or_win: afterBreakOrWin.length ? summarizeRecord(afterBreakOrWin) : null,
    sessions: shapedSessions,
    unknown_duration_games: 0,
    missing_start_time_games: missingStartCount,
  };
}

function computeHeroesAndLanes(newestFirst, currentStreak) {
  const byHero = new Map();
  for (const m of newestFirst) {
    const key = m.hero_slug;
    const prev = byHero.get(key) ?? {
      hero: key,
      hero_id: m.hero_id,
      en: m.hero_en,
      zh: m.hero_zh,
      rows: [],
    };
    prev.rows.push(m);
    byHero.set(key, prev);
  }
  const allHeroes = [...byHero.values()]
    .sort((a, b) => b.rows.length - a.rows.length || a.hero.localeCompare(b.hero))
    .map((h) => {
      const rec = summarizeRecord(h.rows);
      const metrics = computeAvgMetrics(h.rows);
      return {
        hero: h.hero,
        hero_id: h.hero_id,
        en: h.en,
        zh: h.zh,
        games: rec.games,
        wins: rec.wins,
        losses: rec.losses,
        win_rate_pct: rec.win_rate_pct,
        avg_kills: metrics.kda?.avg_kills ?? null,
        avg_deaths: metrics.kda?.avg_deaths ?? null,
        avg_assists: metrics.kda?.avg_assists ?? null,
        avg_gpm: metrics.avg_gpm?.value ?? null,
        match_ids: h.rows.map((r) => r.match_id),
      };
    });

  const oneOffRows = [...byHero.values()].filter((h) => h.rows.length === 1).flatMap((h) => h.rows);
  const comfortRows = [...byHero.values()].filter((h) => h.rows.length >= 2).flatMap((h) => h.rows);

  const byLane = new Map();
  for (const m of newestFirst) {
    if (!Number.isInteger(m.lane_role) || !LANE_ROLE_NAMES[m.lane_role]) continue;
    const arr = byLane.get(m.lane_role) ?? [];
    arr.push(m);
    byLane.set(m.lane_role, arr);
  }
  const lane_role_split = [...byLane.entries()]
    .sort((a, b) => b[1].length - a[1].length || a[0] - b[0])
    .map(([laneRole, rows]) => ({
      lane_role: laneRole,
      lane: LANE_ROLE_NAMES[laneRole].key,
      en: LANE_ROLE_NAMES[laneRole].en,
      zh: LANE_ROLE_NAMES[laneRole].zh,
      ...summarizeRecord(rows),
    }));

  return {
    ref: 'player:heroes',
    unique_heroes: allHeroes.length,
    hero_diversity_ratio: newestFirst.length > 0 ? round2(allHeroes.length / newestFirst.length) : null,
    top_heroes: allHeroes.slice(0, 8),
    one_off_heroes: oneOffRows.length ? summarizeRecord(oneOffRows) : null,
    repeat_heroes_2_plus: comfortRows.length ? summarizeRecord(comfortRows) : null,
    ...(currentStreak ? { current_streak_unique_heroes: new Set(currentStreak.heroes).size } : {}),
    lane_role_split: lane_role_split.length ? lane_role_split : null,
  };
}

function computeContrasts(newestFirst) {
  const wins = newestFirst.filter((m) => m.won === true);
  const losses = newestFirst.filter((m) => m.won === false);

  const bucket = (minSec, maxSec) => {
    const rows = newestFirst.filter((m) => isNum(m.duration) && m.duration > 0 && m.duration >= minSec && m.duration < maxSec);
    return rows.length ? summarizeRecord(rows) : null;
  };
  const duration_buckets = {
    under_30m: bucket(0, 30 * 60),
    from_30m_to_45m: bucket(30 * 60, 45 * 60),
    over_45m: bucket(45 * 60, Infinity),
  };

  if (wins.length === 0 || losses.length === 0) {
    return {
      ref: 'player:contrasts',
      comparable: false,
      wins_games: wins.length,
      losses_games: losses.length,
      wins_avg: wins.length ? computeAvgMetrics(wins) : null,
      losses_avg: losses.length ? computeAvgMetrics(losses) : null,
      deltas_loss_minus_win: null,
      duration_buckets,
    };
  }

  const wAvg = computeAvgMetrics(wins);
  const lAvg = computeAvgMetrics(losses);
  const diff = (a, b, round = round1) => (isNum(a) && isNum(b) ? round(a - b) : null);

  return {
    ref: 'player:contrasts',
    comparable: true,
    wins_games: wins.length,
    losses_games: losses.length,
    wins_avg: wAvg,
    losses_avg: lAvg,
    deltas_loss_minus_win: {
      deaths: diff(lAvg.kda?.avg_deaths, wAvg.kda?.avg_deaths, round1),
      kills: diff(lAvg.kda?.avg_kills, wAvg.kda?.avg_kills, round1),
      assists: diff(lAvg.kda?.avg_assists, wAvg.kda?.avg_assists, round1),
      kda_ratio: diff(lAvg.kda?.ratio, wAvg.kda?.ratio, round2),
      duration_min: diff(lAvg.avg_duration_min?.value, wAvg.avg_duration_min?.value, round1),
      gpm: diff(lAvg.avg_gpm?.value, wAvg.avg_gpm?.value, Math.round),
      xpm: diff(lAvg.avg_xpm?.value, wAvg.avg_xpm?.value, Math.round),
      hero_damage: diff(lAvg.avg_hero_damage?.value, wAvg.avg_hero_damage?.value, Math.round),
      tower_damage: diff(lAvg.avg_tower_damage?.value, wAvg.avg_tower_damage?.value, Math.round),
      last_hits_per_10m: diff(lAvg.avg_last_hits_per_10m?.value, wAvg.avg_last_hits_per_10m?.value, round1),
    },
    duration_buckets,
  };
}

function selectPriorityReplays(newestFirst, streak) {
  const streakSet = new Set(streak.current_streak?.kind === 'loss' ? streak.current_streak.match_ids : []);
  const losses = newestFirst.filter((m) => m.won === false);
  const pool = losses.length ? losses : newestFirst;
  const scored = pool.map((m, idx) => {
    const inLossStreak = streakSet.has(m.match_id) ? 1 : 0;
    const deaths = Array.isArray(m.kda) && isNum(m.kda[1]) ? m.kda[1] : 0;
    const isLong = isNum(m.duration) && m.duration >= 35 * 60 ? 1 : 0;
    const hasTrace = m.has_cached_trace ? 1 : 0;
    // Deterministic recency + factual richness ordering (never a blame verdict).
    const score = inLossStreak * 100 + hasTrace * 15 + isLong * 10 + Math.min(deaths, 15) - idx * 2;
    return { m, score };
  });
  scored.sort((a, b) => (
    b.score - a.score
    || (isNum(b.m.start_time) && isNum(a.m.start_time) ? b.m.start_time - a.m.start_time : 0)
    || b.m.match_id - a.m.match_id
  ));
  return scored.slice(0, 3).map(({ m }) => ({
    match_id: m.match_id,
    ref: `match:${m.match_id}`,
    hero: m.hero_slug,
    hero_id: m.hero_id,
    en: m.hero_en,
    zh: m.hero_zh,
    slot: m.slot,
    won: m.won,
    kda: m.kda,
    duration_min: isNum(m.duration) && m.duration > 0 ? round1(m.duration / 60) : null,
    match_type: m.match_type,
    has_cached_trace: m.has_cached_trace,
  }));
}

/**
 * Compile a pure, factual, ADR-003-safe cross-match Player Dossier from up to 30 recent matches
 * plus optional already-cached replay trends / DSH local history.
 *
 * @param {any[]} recentMatches
 * @param {{
 *   accountId?: number | string | null,
 *   scope?: 'standard' | 'ranked',
 *   hero?: string | number | null,
 *   source?: 'opendota' | 'steam_web_api',
 *   trends?: any,
 *   localHistory?: any,
 *   cachedTraceIds?: Set<string | number> | null,
 * }} [opts]
 */
export function buildPlayerDossier(recentMatches, opts = {}) {
  const scope = opts.scope === 'ranked' ? 'ranked' : 'standard';
  const source = opts.source === 'steam_web_api' ? 'steam_web_api' : 'opendota';
  const heroFilter = resolveHeroFilterId(opts.hero);
  const heroFilterId = heroFilter.id;
  const cachedIds = new Set(
    [
      ...(opts.cachedTraceIds ?? []),
      ...(Array.isArray(opts.trends?.match_ids) ? opts.trends.match_ids : []),
    ].map((x) => String(x)),
  );

  const rawList = (Array.isArray(recentMatches) ? recentMatches : []).slice(0, PLAYER_DOSSIER_MAX_MATCHES);
  const excluded = { total: 0, turbo: 0, pve: 0, custom: 0, unranked: 0, unknown_mode: 0 };
  const standardPool = [];

  for (const r of rawList) {
    if (!r || !Number.isInteger(r.match_id)) continue;
    const mt = classifyMatchType(r);
    if (mt.match_type === 'turbo') { excluded.turbo += 1; excluded.total += 1; continue; }
    if (mt.match_type === 'pve') { excluded.pve += 1; excluded.total += 1; continue; }
    if (mt.match_type === 'custom') { excluded.custom += 1; excluded.total += 1; continue; }
    if (mt.is_standard_pvp !== true) { excluded.unknown_mode += 1; excluded.total += 1; continue; }
    if (scope === 'ranked' && mt.match_type !== 'ranked') { excluded.unranked += 1; excluded.total += 1; continue; }

    const heroObj = r.hero && typeof r.hero === 'object' ? r.hero : null;
    const heroId = Number.isInteger(heroObj?.id) ? heroObj.id : (Number.isInteger(r.hero_id) ? r.hero_id : null);
    const heroSlug = heroObj?.slug ?? (heroId != null ? heroByKey(String(heroId))?.internalSlug : null) ?? 'unknown';
    const heroEn = heroObj?.en ?? heroSlug;
    const heroZh = heroObj?.zh ?? heroEn;

    standardPool.push({
      match_id: r.match_id,
      start_time: isNum(r.start_time) ? r.start_time : null,
      duration: isNum(r.duration) ? r.duration : null,
      slot: Number.isInteger(r.slot) ? r.slot : null,
      radiant: typeof r.radiant === 'boolean' ? r.radiant : null,
      won: typeof r.won === 'boolean' ? r.won : null,
      kda: Array.isArray(r.kda) && r.kda.length >= 3 && r.kda.every(isNum) ? [r.kda[0], r.kda[1], r.kda[2]] : null,
      match_type: mt.match_type,
      game_mode: mt.game_mode,
      lobby_type: mt.lobby_type,
      hero_id: heroId,
      hero_slug: heroSlug,
      hero_en: heroEn,
      hero_zh: heroZh,
      gpm: isNum(r.gpm) ? r.gpm : (isNum(r.gold_per_min) ? r.gold_per_min : null),
      xpm: isNum(r.xpm) ? r.xpm : (isNum(r.xp_per_min) ? r.xp_per_min : null),
      last_hits: isNum(r.last_hits) ? r.last_hits : null,
      hero_damage: isNum(r.hero_damage) ? r.hero_damage : null,
      tower_damage: isNum(r.tower_damage) ? r.tower_damage : null,
      lane_role: Number.isInteger(r.lane_role) && r.lane_role >= 1 && r.lane_role <= 4 ? r.lane_role : null,
      is_roaming: typeof r.is_roaming === 'boolean' ? r.is_roaming : null,
      party_size: Number.isInteger(r.party_size) && r.party_size >= 1 && r.party_size <= 5 ? r.party_size : null,
      leaver_status: Number.isInteger(r.leaver_status) && r.leaver_status >= 0 ? r.leaver_status : null,
      average_rank: isNum(r.average_rank) ? r.average_rank : null,
      has_cached_trace: cachedIds.has(String(r.match_id)),
    });
  }

  // Sort strictly newest-first only when every match carries a valid start_time;
  // never assign missing timestamps an oldest-game epoch-0 position (Unknown != false).
  if (standardPool.every((m) => isNum(m.start_time) && m.start_time > 0)) {
    standardPool.sort((a, b) => b.start_time - a.start_time || b.match_id - a.match_id);
  }

  const analyzed = heroFilter.active
    ? (heroFilterId != null ? standardPool.filter((m) => m.hero_id === heroFilterId) : [])
    : standardPool;
  if (analyzed.length > 1 && analyzed.every((m) => isNum(m.start_time) && m.start_time > 0)) {
    analyzed.sort((a, b) => b.start_time - a.start_time || b.match_id - a.match_id);
  }

  const rec = summarizeRecord(analyzed);
  const avg = computeAvgMetrics(analyzed);
  const rankedRows = analyzed.filter((m) => m.match_type === 'ranked');
  const unrankedRows = analyzed.filter((m) => m.match_type === 'unranked');
  const radiantRows = analyzed.filter((m) => m.radiant === true);
  const direRows = analyzed.filter((m) => m.radiant === false);
  const soloRows = analyzed.filter((m) => m.party_size === 1);
  const partyRows = analyzed.filter((m) => isNum(m.party_size) && m.party_size >= 2);
  const abandons = analyzed.filter((m) => isNum(m.leaver_status) && m.leaver_status >= 2).length;

  const overview = {
    ref: 'player:overview',
    scope,
    ...(heroFilterId != null ? { hero_filter_id: heroFilterId } : {}),
    source,
    fetched_total: rawList.length,
    analyzed_games: analyzed.length,
    decided_games: rec.decided,
    wins: rec.wins,
    losses: rec.losses,
    win_rate_pct: rec.win_rate_pct,
    kda: avg.kda,
    avg_duration_min: avg.avg_duration_min,
    avg_gpm: avg.avg_gpm,
    avg_xpm: avg.avg_xpm,
    avg_hero_damage: avg.avg_hero_damage,
    avg_tower_damage: avg.avg_tower_damage,
    avg_last_hits_per_10m: avg.avg_last_hits_per_10m,
    mode_split: {
      ranked: summarizeRecord(rankedRows),
      unranked: summarizeRecord(unrankedRows),
    },
    side_split: radiantRows.length || direRows.length
      ? {
          radiant: radiantRows.length ? summarizeRecord(radiantRows) : null,
          dire: direRows.length ? summarizeRecord(direRows) : null,
        }
      : null,
    party_vs_solo: soloRows.length || partyRows.length
      ? {
          solo: soloRows.length ? summarizeRecord(soloRows) : null,
          party: partyRows.length ? summarizeRecord(partyRows) : null,
        }
      : null,
    abandons_recorded: analyzed.some((m) => m.leaver_status != null) ? abandons : null,
    excluded_non_standard: excluded,
  };

  const streak = computeStreaks(analyzed);
  const sessions = computeSessions(analyzed);
  const heroes = computeHeroesAndLanes(analyzed, streak.current_streak);
  const contrasts = computeContrasts(analyzed);
  const priority_replays = selectPriorityReplays(analyzed, streak);

  const trendsPayload = opts.trends && opts.trends.games_parsed > 0
    ? {
        ref: 'player:trends',
        games_parsed: opts.trends.games_parsed,
        enough_sample: Boolean(opts.trends.enough_sample),
        match_ids: opts.trends.match_ids ?? [],
        role_counts: opts.trends.role_counts ?? null,
        laning: opts.trends.laning ?? null,
        farm_tempo: opts.trends.farm_tempo ?? null,
        fights_and_objectives: opts.trends.fights_and_objectives ?? null,
        wards: opts.trends.wards ?? null,
        key_items: opts.trends.key_items ?? null,
        buyback_discipline: opts.trends.buyback_discipline ?? null,
        trajectory: opts.trends.trajectory ?? null,
        by_role: opts.trends.by_role ?? null,
      }
    : null;

  const lhSample = Number.isInteger(opts.localHistory?.sample_games)
    ? opts.localHistory.sample_games
    : (Number.isInteger(opts.localHistory?.games_recorded) ? opts.localHistory.games_recorded : 0);
  const lhMatches = Array.isArray(opts.localHistory?.matches) ? opts.localHistory.matches : [];
  const lhMatchIds = lhMatches.map((m) => Number(m?.match_id)).filter((n) => Number.isSafeInteger(n) && n > 0);
  const lhHeroes = [...new Set(lhMatches.map((m) => m?.hero).filter((h) => typeof h === 'string' && h))];
  const localHistoryPayload = opts.localHistory && lhSample > 0
    ? {
        ref: 'player:local_history',
        scope,
        ...(heroFilterId != null ? { hero_filter_id: heroFilterId } : {}),
        games_recorded: lhSample,
        ...(lhMatchIds.length ? { match_ids: lhMatchIds } : {}),
        ...(lhHeroes.length ? { heroes: lhHeroes } : {}),
        ...(opts.localHistory.overall ? { overall: opts.localHistory.overall } : {}),
        ...(opts.localHistory.by_role_group ? { by_role_group: opts.localHistory.by_role_group } : {}),
        ...(opts.localHistory.summary ? { summary: opts.localHistory.summary } : {}),
        ...(Array.isArray(opts.localHistory.gaps) && opts.localHistory.gaps.length ? { gaps: opts.localHistory.gaps } : {}),
      }
    : null;

  const gaps = [];
  if (source === 'steam_web_api') {
    gaps.push({ topic: 'match_outcomes', reason: 'steam_web_api_fallback_lacks_win_loss_kda_and_duration' });
  }
  if (excluded.unknown_mode > 0) {
    gaps.push({ topic: 'excluded_unknown_mode', reason: `${excluded.unknown_mode}_matches_excluded_because_game_mode_was_unknown` });
  }
  if (analyzed.length < 3) {
    gaps.push({ topic: 'sample_size', reason: `only_${analyzed.length}_standard_pvp_matches_in_last_${PLAYER_DOSSIER_MAX_MATCHES}_games` });
  }
  if (analyzed.length > 0 && streak.chronology_unknown) {
    gaps.push({
      topic: 'chronology',
      reason: 'missing_start_time_prevents_exact_streak_and_recent_form_ordering',
    });
  }
  if (analyzed.length > 0 && (sessions.unknown_duration_games > 0 || sessions.missing_start_time_games > 0)) {
    gaps.push({
      topic: 'session_boundaries',
      reason: `${sessions.unknown_duration_games + sessions.missing_start_time_games}_matches_missing_duration_or_start_time_preventing_exact_session_clustering`,
    });
  }
  if (!contrasts.comparable && analyzed.length > 0) {
    gaps.push({ topic: 'win_loss_contrast', reason: rec.wins === 0 ? 'no_wins_in_window_for_win_vs_loss_contrast' : 'no_losses_in_window_for_win_vs_loss_contrast' });
  }
  if (!trendsPayload) {
    gaps.push({ topic: 'replay_habits', reason: 'no_parsed_replays_cached_yet_using_match_summary_telemetry_only' });
  }
  if (analyzed.length > 0 && !avg.avg_gpm) {
    gaps.push({ topic: 'economy_summary', reason: 'gpm_xpm_missing_in_match_summary_rows' });
  }
  if (analyzed.length > 0 && !heroes.lane_role_split) {
    gaps.push({ topic: 'lane_roles', reason: 'lane_role_only_available_for_opendota_parsed_matches' });
  }
  gaps.push({ topic: 'vision_and_comms', reason: 'match_summaries_and_replays_do_not_record_fog_of_war_or_team_voice_chat' });

  const matches = analyzed.map((m) => ({
    ref: `match:${m.match_id}`,
    match_id: m.match_id,
    hero: m.hero_slug,
    hero_id: m.hero_id,
    en: m.hero_en,
    zh: m.hero_zh,
    slot: m.slot,
    radiant: m.radiant,
    won: m.won,
    kda: m.kda,
    duration_min: isNum(m.duration) && m.duration > 0 ? round1(m.duration / 60) : null,
    start_time: m.start_time,
    match_type: m.match_type,
    gpm: m.gpm,
    xpm: m.xpm,
    last_hits: m.last_hits,
    hero_damage: m.hero_damage,
    tower_damage: m.tower_damage,
    lane_role: m.lane_role,
    party_size: m.party_size,
    has_cached_trace: m.has_cached_trace,
  }));

  const validRefs = [
    'player:overview',
    'player:streak',
    'player:sessions',
    'player:heroes',
    'player:contrasts',
    ...(trendsPayload ? ['player:trends'] : []),
    ...(localHistoryPayload ? ['player:local_history'] : []),
    ...matches.map((m) => m.ref),
  ];

  return {
    schema: PLAYER_DOSSIER_SCHEMA,
    scope,
    ...(opts.accountId != null ? { account_id: Number(opts.accountId) || String(opts.accountId) } : {}),
    ...(heroFilterId != null ? { hero_filter_id: heroFilterId } : {}),
    overview,
    streak,
    sessions,
    heroes,
    contrasts,
    trends: trendsPayload,
    ...(localHistoryPayload ? { local_history: localHistoryPayload } : {}),
    priority_replays,
    matches,
    valid_refs: validRefs,
    gaps,
    note: 'Standard PvP matches only (Turbo, PVE/Bots/Event, Custom, and unknown-mode matches are excluded). All counts and averages are deterministic facts from public match history plus any already-cached replay traces; missing fields stay null.',
  };
}
