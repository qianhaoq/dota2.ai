/**
 * Pure deterministic 30-match Player Dossier compiler (`dota2.ai/player-dossier@2`).
 *
 * Strictly enforces:
 * - Standard PvP isolation: analyzes ONLY `ranked` + `unranked` standard PvP matches
 *   (or `ranked` only when `scope === 'ranked'`). Unconditionally excludes `turbo`, `pve`,
 *   `custom`, and `unknown`-mode matches (recording exact excluded counts & gaps).
 * - In-game winning focus: completely excludes out-of-game queue trivia (session game index,
 *   quick-requeue gaps, hero-pool spread ratios) and mixed-role death/KDA outcome deltas.
 *   Centers on role-isolated in-game causal telemetry (`replay_diagnostics`), hero execution
 *   profiles, and game-length tempo (`duration_profile`).
 * - Unknown is not false: every average aggregates ONLY over matches with known fields;
 *   streaks stop at any `won: null` boundary; missing telemetry stays `null` + `gaps`, never `0`.
 * - AI-native facts only (#405): neutral statistics, refs, and gaps without hardcoded verdicts.
 * - Zero PII persistence (ADR-003): pure in-memory transform, never writes to disk or GCS.
 */
import { getStaticHero, heroByInput, heroByKey } from '../../../packages/review-engine/src/staticHeroes.js';
import { classifyMatchType } from '../matchType.js';

export const PLAYER_DOSSIER_SCHEMA = 'dota2.ai/player-dossier@2';
export const PLAYER_DOSSIER_MAX_MATCHES = 30;
export const PLAYER_DOSSIER_SCOPES = Object.freeze(['standard', 'ranked']);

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
  return {
    games: rows.length,
    decided: decided.length,
    wins,
    losses,
    win_rate_pct: pctOf(wins, decided.length),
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
 * Honors "Unknown != false": missing start_time keeps chronology unknown (`null`);
 * any `won: null` stops the streak boundary rather than skipping across it.
 */
function computeStreaks(newestFirst) {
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
  const curMatches = [];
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

function computeHeroesAndLanes(newestFirst, roleByMatchId) {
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
      const roleGroups = [...new Set(
        h.rows.map((r) => roleByMatchId.get(r.match_id)?.role_group ?? null).filter(Boolean),
      )];
      const rolePositions = [...new Set(
        h.rows.map((r) => roleByMatchId.get(r.match_id)?.role_pos ?? null).filter((p) => Number.isInteger(p)),
      )].sort((a, b) => a - b);
      return {
        hero: h.hero,
        hero_id: h.hero_id,
        en: h.en,
        zh: h.zh,
        games: rec.games,
        wins: rec.wins,
        losses: rec.losses,
        win_rate_pct: rec.win_rate_pct,
        ...(roleGroups.length ? { role_groups: roleGroups } : {}),
        ...(rolePositions.length ? { positions: rolePositions } : {}),
        avg_gpm: metrics.avg_gpm?.value ?? null,
        avg_last_hits_per_10m: metrics.avg_last_hits_per_10m?.value ?? null,
        avg_hero_damage: metrics.avg_hero_damage?.value ?? null,
        avg_tower_damage: metrics.avg_tower_damage?.value ?? null,
        match_ids: h.rows.map((r) => r.match_id),
      };
    });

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
    top_heroes: allHeroes.slice(0, 8),
    lane_role_split: lane_role_split.length ? lane_role_split : null,
  };
}

function computeDurationProfile(newestFirst) {
  const bucket = (minSec, maxSec) => {
    const rows = newestFirst.filter((m) => isNum(m.duration) && m.duration > 0 && m.duration >= minSec && m.duration < maxSec);
    return rows.length ? summarizeRecord(rows) : null;
  };
  return {
    ref: 'player:duration',
    under_30m: bucket(0, 30 * 60),
    from_30m_to_45m: bucket(30 * 60, 45 * 60),
    over_45m: bucket(45 * 60, Infinity),
  };
}

function selectPriorityReplays(newestFirst, streak, diagByMatchId) {
  const streakSet = new Set(streak.current_streak?.kind === 'loss' ? streak.current_streak.match_ids : []);
  const losses = newestFirst.filter((m) => m.won === false);
  const pool = losses.length ? losses : newestFirst;
  const scored = pool.map((m, idx) => {
    const inLossStreak = streakSet.has(m.match_id) ? 1 : 0;
    const isLong = isNum(m.duration) && m.duration >= 35 * 60 ? 1 : 0;
    const hasTrace = m.has_cached_trace ? 1 : 0;
    const diag = diagByMatchId.get(m.match_id);
    // Prioritize recency, losing-streak relevance, cached 1 Hz replay richness, and causal signals
    // (late no-BB deaths, solo initiations, lost lane) — never sorting by raw death count.
    const causalSignals = (diag?.buyback?.late_deaths_no_buyback > 0 ? 8 : 0)
      + (diag?.fights?.solo_initiations > 0 ? 6 : 0)
      + (diag?.lane?.result === 'lost' ? 6 : 0);
    const score = inLossStreak * 100 + hasTrace * 20 + isLong * 10 + causalSignals - idx * 2;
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
 * Compile a pure, factual, ADR-003-safe cross-match Player Dossier (`dota2.ai/player-dossier@2`)
 * from up to 30 recent public matches plus optional causal replay diagnostics / DSH local history.
 *
 * @param {any[]} recentMatches
 * @param {{
 *   accountId?: number | string | null,
 *   scope?: 'standard' | 'ranked',
 *   hero?: string | number | null,
 *   source?: 'opendota' | 'steam_web_api',
 *   replayDiagnostics?: any,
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

  const diag = opts.replayDiagnostics && Array.isArray(opts.replayDiagnostics.games) && opts.replayDiagnostics.games.length > 0
    ? opts.replayDiagnostics
    : null;
  const diagByMatchId = new Map((diag?.games ?? []).map((g) => [g.match_id, g]));
  const replayGameIds = (diag?.games ?? []).filter((g) => g.data_depth === 'replay').map((g) => g.match_id);

  const cachedIds = new Set(
    [
      ...(opts.cachedTraceIds ?? []),
      ...replayGameIds,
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
  const abandons = analyzed.filter((m) => isNum(m.leaver_status) && rAbandon(m.leaver_status)).length;
  const ranks = analyzed.map((m) => m.average_rank).filter((v) => isNum(v) && v > 0);
  const avgRankTier = ranks.length >= 3 ? Math.round(meanOf(ranks)) : null;

  const replaysParsed = diag ? diag.replays_parsed : (opts.trends?.games_parsed ?? 0);
  const dataDepth = replaysParsed > 0
    ? 'replay'
    : (diag?.detail_only_games > 0 ? 'match_detail' : 'summary_only');

  const overview = {
    ref: 'player:overview',
    scope,
    ...(heroFilterId != null ? { hero_filter_id: heroFilterId } : {}),
    source,
    data_depth: dataDepth,
    replays_parsed: replaysParsed,
    primary_role: diag?.primary_role ?? null,
    avg_rank_tier: avgRankTier,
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
  const heroes = computeHeroesAndLanes(analyzed, diagByMatchId);
  const duration_profile = computeDurationProfile(analyzed);
  const priority_replays = selectPriorityReplays(analyzed, streak, diagByMatchId);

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
  if (!diag || diag.replays_parsed === 0) {
    gaps.push({
      topic: 'replay_traces',
      reason: diag?.detail_only_games > 0
        ? 'no_1hz_replays_cached_yet_using_match_details_and_summary_only'
        : 'no_parsed_replays_cached_yet_using_match_summary_telemetry_only',
    });
  } else if (Array.isArray(diag.gaps) && diag.gaps.length) {
    gaps.push(...diag.gaps);
  }
  if (analyzed.length > 0 && !avg.avg_gpm) {
    gaps.push({ topic: 'economy_summary', reason: 'gpm_xpm_missing_in_match_summary_rows' });
  }
  gaps.push({ topic: 'vision_and_comms', reason: 'match_summaries_and_replays_do_not_record_fog_of_war_or_team_voice_chat' });

  const matches = analyzed.map((m) => {
    const d = diagByMatchId.get(m.match_id);
    return {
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
      ...(d?.role_group ? { role_group: d.role_group } : {}),
      ...(d?.role_pos != null ? { role_pos: d.role_pos } : {}),
      party_size: m.party_size,
      has_cached_trace: m.has_cached_trace,
    };
  });

  const validRefs = [
    'player:overview',
    'player:streak',
    'player:heroes',
    'player:duration',
    ...(diag ? ['player:replay_diagnostics'] : []),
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
    heroes,
    duration_profile,
    replay_diagnostics: diag,
    ...(localHistoryPayload ? { local_history: localHistoryPayload } : {}),
    priority_replays,
    matches,
    valid_refs: validRefs,
    gaps,
    note: 'Standard PvP matches only (Turbo, PVE/Bots/Event, Custom, and unknown-mode matches are excluded). Focuses on role-isolated in-game causal telemetry, hero execution profiles, and game-length tempo; missing fields stay null.',
  };
}

function rAbandon(leaverStatus) {
  return leaverStatus >= 2;
}
