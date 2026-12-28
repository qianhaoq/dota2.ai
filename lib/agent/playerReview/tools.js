/**
 * AI-native cross-match lookup & submission tools for Player Coach v2 (`dota2.ai/player-review@2`).
 *
 * Strictly reuses existing single-match replay reports, STRATZ/corpus benchmarks, and the
 * compiled Dota 2 Mechanics KB + DOTA2 刀塔百科 Wiki (`lib/agent/wikiLookup.js`) with zero
 * duplicated parsing logic.
 *
 * Tools:
 * 1. `inspect_match_replay` — on-demand drill-down into any cached 1 Hz replay (or match detail)
 *    in `dossier.matches`, returning compact progressive overviews for requested sections.
 * 2. `hero_playbook_reference` — STRATZ hero×position item timings & game-length win curve,
 *    corpus benchmarks, and Wiki/KB hero ability mechanics, Scepter/Shard upgrades & counter profile.
 * 3. `mechanics_lookup` — direct access to compiled Dota 2 Mechanics KB (`source: 'kb'`) and
 *    DOTA2 刀塔百科 Wiki (`source: 'wiki'`), optionally scoped to a specific `match_id`'s 10 heroes.
 * 4. `submit_player_review` — structured submission tool for `dota2.ai/player-review@2`.
 */
import {
  deathContext,
  itemTimeline,
  linkHeroNames,
  tempoReport,
} from '../../../packages/review-engine/src/trace/index.js';
import { HEROES_BY_KEY, getStaticHero, heroByInput, heroByKey } from '../../../packages/review-engine/src/staticHeroes.js';
import { normalizeUiLang } from '../../aiLanguage.js';
import { kbCountersForHero, kbHero } from '../../data/kb/query.js';
import { sanitizeKbPayloadForLang } from '../../data/kb/dispatch.js';
import { allBracketsItemsFor, bracketItemsFor } from '../../data/reference/bracketItems.js';
import { heroTiming } from '../../data/reference/heroTiming.js';
import { itemLifts } from '../../data/reference/matchups.js';
import { loadDataJson } from '../../data/jsonLoader.js';
import { wikiHeroAbilityMechanics } from '../../data/wiki/query.js';
import { checkupForHero, loadDefaultBenchmarks } from '../benchmarks.js';
import { deathOverview } from '../deathOverview.js';
import { decisionOverview } from '../decisionOverview.js';
import { decisionPoints } from '../decisionPoints.js';
import { economyOverview } from '../economyOverview.js';
import { farmReport } from '../farmReport.js';
import { fightOverview } from '../fightOverview.js';
import { fightReport } from '../fightReport.js';
import { itemImpact } from '../itemImpact.js';
import { laneReport } from '../knowledgeTools.js';
import { macroReport } from '../macroReport.js';
import { CURRENT_RELEASE, patchData, patchForGame } from '../patchData.js';
import { proItemsFor } from '../proItems.js';
import { roleFromReplay } from '../roleFromReplay.js';
import { roshanReport } from '../roshanReport.js';
import { saveReport } from '../saveReport.js';
import { wardReport } from '../wardReport.js';
import { mechanicsLookup } from '../wikiLookup.js';
import { windowReport } from '../windowReport.js';
import { extractDetailOnlyGameDiagnostics } from './replayDiagnostics.js';
import {
  MAX_BLIND_SPOTS,
  MAX_PLAYBOOK_STEPS,
  MAX_PRIORITY_MATCHES,
  MAX_ROOT_CAUSES,
  MAX_STRENGTHS,
  PLAYBOOK_STAGES,
} from './schema.js';

const VALID_REPLAY_SECTIONS = new Set([
  'lane', 'deaths', 'fights', 'items', 'economy', 'decisions', 'macro',
  'ward', 'roshan', 'save', 'item_impact',
]);
const DEFAULT_REPLAY_SECTIONS = ['lane', 'deaths', 'fights', 'items'];

function rankTierToBracketKey(avgRankTier) {
  if (!Number.isFinite(avgRankTier) || avgRankTier <= 0) return null;
  if (avgRankTier < 30) return 'hg';
  if (avgRankTier < 50) return 'ca';
  if (avgRankTier < 70) return 'la';
  return 'di';
}

function slimItemsSection(trace, hero, match, pd, benchmarkTable) {
  const itl = itemTimeline(trace, { hero }, { match, patchItems: pd?.items });
  const held = (Array.isArray(itl?.items) ? itl.items : [])
    .filter((it) => it?.first_held && Number.isFinite(it.first_held.t))
    .sort((a, b) => a.first_held.t - b.first_held.t)
    .slice(0, 18)
    .map((it) => ({
      item: it.item,
      clock: it.first_held.clock,
      minute: Math.round((it.first_held.t / 60) * 10) / 10,
      ...(it.first_purchased?.clock && it.first_purchased.clock !== it.first_held.clock
        ? { purchased_clock: it.first_purchased.clock }
        : {}),
    }));
  const cb = checkupForHero(trace, { hero }, { match, benchmarkTable });
  const compared = Array.isArray(cb?.metrics)
    ? cb.metrics
        .filter((m) => m?.value != null && m?.benchmark != null)
        .map((m) => ({
          metric: m.key,
          value: m.value,
          band: m.band,
          p25: m.benchmark.p25,
          p50: m.benchmark.p50,
          p75: m.benchmark.p75,
          n: m.benchmark.n,
        }))
    : [];
  return {
    ref: `match:${trace.match_id}:items`,
    items_held_order: held,
    ...(itl?.consumed_upgrades !== undefined ? { consumed_upgrades: itl.consumed_upgrades } : {}),
    ...(cb?.player_item_timings_vs_stratz ? { stratz_item_timings: cb.player_item_timings_vs_stratz } : {}),
    ...(compared.length ? { corpus_benchmarks: { cohort: cb.cohort_key, scope: cb.cohort_scope, metrics: compared } } : {}),
    ...(Array.isArray(cb?.gaps) && cb.gaps.length ? { gaps: cb.gaps } : {}),
  };
}

function slimHeroRoster(trace, hero) {
  const me = trace.heroes.find((h) => h.key === hero);
  if (!me) return null;
  const label = (h) => {
    const st = HEROES_BY_KEY.get(h.key);
    return { hero: h.key, en: st?.en ?? h.key, zh: st?.zh ?? st?.en ?? h.key };
  };
  return {
    allies: trace.heroes.filter((h) => h.team === me.team && h.key !== hero).map(label),
    enemies: trace.heroes.filter((h) => h.team !== me.team).map(label),
  };
}

function compactDeathsSection(ov, matchId) {
  if (!ov || ov.error) return ov;
  const { most_left_unused: _m, most_left_unused_rule: _mr, ...rest } = ov;
  return {
    ...rest,
    ...(Array.isArray(ov.deaths) ? { deaths: ov.deaths.slice(0, 14) } : {}),
    ref: `match:${matchId}:deaths`,
  };
}

function compactFightsSection(ov, matchId) {
  if (!ov || ov.error) return ov;
  return {
    ...ov,
    ...(Array.isArray(ov.fights) ? { fights: ov.fights.slice(0, 12) } : {}),
    ref: `match:${matchId}:fights`,
  };
}

function compactDecisionsSection(ov, matchId) {
  if (!ov || ov.error) return ov;
  return {
    ...ov,
    ...(Array.isArray(ov.points) ? { points: ov.points.slice(0, 10) } : {}),
    ref: `match:${matchId}:decisions`,
  };
}

function compactWardSection(wr, matchId) {
  if (!wr || wr.error) return wr;
  return {
    ref: `match:${matchId}:ward`,
    read: wr.read,
    observers_placed: wr.observers_placed ?? null,
    sentries_placed: wr.sentries_placed ?? null,
    observers_killed: wr.observers_killed ?? null,
    sentries_killed: wr.sentries_killed ?? null,
    my_observer_median_lifespan_s: wr.my_observer_median_lifespan_s ?? null,
    my_team_observer_median_lifespan_s: wr.my_team_observer_median_lifespan_s ?? null,
    my_observers_short_lived_under_90s: wr.my_observers_short_lived_under_90s ?? null,
    my_observers_placed_near_objective: wr.my_observers_placed_near_objective ?? null,
    dewarded_count: wr.dewarded_count ?? null,
    expired_count: wr.expired_count ?? null,
    ...(Array.isArray(wr.placements)
      ? {
          placements: wr.placements.slice(0, 8).map((p) => ({
            clock: p.clock,
            kind: p.kind,
            place: p.place,
            lifespan_s: p.lifespan_s ?? null,
            ...(typeof p.dewarded === 'boolean' ? { dewarded: p.dewarded } : {}),
            ...(p.near_objective ? { near_objective: p.near_objective } : {}),
          })),
        }
      : {}),
    ...(Array.isArray(wr.gaps) && wr.gaps.length ? { gaps: wr.gaps } : {}),
  };
}

function compactRoshanSection(rr, matchId) {
  if (!rr || rr.error) return rr;
  return {
    ref: `match:${matchId}:roshan`,
    read_from: rr.read_from ?? null,
    roshans_my_team_took: rr.roshans_my_team_took ?? null,
    roshans_enemy_took: rr.roshans_enemy_took ?? null,
    my_team_aegis_used: rr.my_team_aegis_used ?? null,
    my_team_aegis_expired: rr.my_team_aegis_expired ?? null,
    buildings_my_team_took_with_aegis: rr.buildings_my_team_took_with_aegis ?? null,
    buildings_enemy_took_with_aegis: rr.buildings_enemy_took_with_aegis ?? null,
    my_team_roshans_with_no_building_after: rr.my_team_roshans_with_no_building_after ?? null,
    roshans_i_was_at: rr.roshans_i_was_at ?? null,
    tormentors_my_team_took: rr.tormentors_my_team_took ?? null,
    tormentors_enemy_took: rr.tormentors_enemy_took ?? null,
    ...(Array.isArray(rr.takes)
      ? {
          takes: rr.takes.slice(0, 6).map((x) => ({
            clock: x.clock,
            taken_by: x.taken_by ?? null,
            aegis_holder: x.aegis_holder ?? null,
            aegis: x.aegis ?? null,
            me: x.me ?? null,
            buildings_taking_side_took_count: x.buildings_taking_side_took_count ?? null,
          })),
        }
      : {}),
    ...(Array.isArray(rr.gaps) && rr.gaps.length ? { gaps: rr.gaps } : {}),
  };
}

function compactSaveSection(sr, matchId) {
  if (!sr || sr.error) return sr;
  return {
    ref: `match:${matchId}:save`,
    given_to_allies: sr.given_to_allies ?? null,
    given_to_allies_in_danger: sr.given_to_allies_in_danger ?? null,
    of_those_the_ally_died_within_5s: sr.of_those_the_ally_died_within_5s ?? null,
    used_on_self: sr.used_on_self ?? null,
    ...(sr.by_ally ? { by_ally: sr.by_ally } : {}),
    ...(sr.heals_to_allies ? { heals_to_allies: { total_hp: sr.heals_to_allies.total_hp, events_count: sr.heals_to_allies.events_count, by_ally: sr.heals_to_allies.by_ally } } : {}),
    ...(Array.isArray(sr.gaps) && sr.gaps.length ? { gaps: sr.gaps } : {}),
  };
}

function compactItemImpactSection(ii, matchId) {
  if (!ii || ii.error) return ii;
  return {
    ref: `match:${matchId}:item_impact`,
    has_item_uses: ii.has_item_uses ?? null,
    has_target_data: ii.has_target_data ?? null,
    items: Array.isArray(ii.items)
      ? ii.items.slice(0, 6).map((it) => ({
          item: it.item,
          first_held: typeof it.first_held === 'string' ? it.first_held : (it.first_held?.clock ?? null),
          uses_total: it.uses_total ?? null,
          uses_on_enemy_heroes: it.uses_on_enemy_heroes ?? null,
          uses_on_allies_or_self: it.uses_on_allies_or_self ?? null,
          target_died_within_10s: it.target_died_within_10s ?? null,
          counter_responses_within_5s_count: Array.isArray(it.target_counter_responses_within_5s) ? it.target_counter_responses_within_5s.length : null,
          enemy_counter_items_window: Array.isArray(it.enemy_counter_items_window) ? it.enemy_counter_items_window.slice(0, 4) : null,
        }))
      : null,
    ...(Array.isArray(ii.gaps) && ii.gaps.length ? { gaps: ii.gaps } : {}),
  };
}

function compactMacroSection(mr, hero, matchId) {
  if (!mr || mr.error) return mr;
  const myBuybacks = Array.isArray(mr.buybacks) ? mr.buybacks.filter((b) => b?.hero === hero) : null;
  return {
    ref: `match:${matchId}:macro`,
    my_team_smokes_total: mr.my_team_smokes_total ?? null,
    enemy_smokes_total: mr.enemy_smokes_total ?? null,
    my_buybacks_total: mr.my_buybacks_total ?? null,
    diebacks_within_60s_total: mr.diebacks_within_60s_total ?? null,
    ...(mr.first_affordable_unused_buyback ? { first_affordable_unused_buyback: mr.first_affordable_unused_buyback } : {}),
    ...(myBuybacks ? { my_buybacks: myBuybacks.slice(0, 8) } : {}),
    my_late_deaths_after_30_00: Array.isArray(mr.my_late_deaths_after_30_00) ? mr.my_late_deaths_after_30_00.slice(0, 12) : null,
    pre_death_buyback_drains: Array.isArray(mr.pre_death_buyback_drains) ? mr.pre_death_buyback_drains.slice(0, 8) : null,
    ...(Array.isArray(mr.gaps) && mr.gaps.length ? { gaps: mr.gaps } : {}),
  };
}

function buildInspectReplayPayload(entry, matchId, dossierMatch, sections, ctx) {
  const trace = linkHeroNames(entry.trace);
  const hero = entry.hero;
  const match = entry.match ?? null;
  const pd = patchForGame(matchId, match);
  const gamePatch = pd?.name ?? null;
  const role = roleFromReplay(trace, hero, match);
  const out = {
    ref: `match:${matchId}`,
    match_id: matchId,
    data_depth: 'replay',
    hero,
    hero_en: dossierMatch.en ?? hero,
    hero_zh: dossierMatch.zh ?? dossierMatch.en ?? hero,
    won: dossierMatch.won,
    kda: dossierMatch.kda,
    duration_min: dossierMatch.duration_min,
    role_group: role?.kind ?? null,
    role_pos: role?.pos ?? null,
    patch: gamePatch,
    roster: slimHeroRoster(trace, hero),
    sections: {},
  };

  for (const sec of sections) {
    if (sec === 'lane') {
      const lr = laneReport(trace, { hero }, { match });
      out.sections.lane = lr && !lr.error ? { ...lr, ref: `match:${matchId}:lane` } : lr;
    } else if (sec === 'deaths') {
      const dc = deathContext(trace, { hero });
      const ov = dc && !dc.error
        ? deathOverview(dc, { gamePatch, matchHeroSlugs: trace.heroes.map((h) => h.key) })
        : dc;
      out.sections.deaths = compactDeathsSection(ov, matchId);
    } else if (sec === 'fights') {
      const fr = fightReport(trace, { hero }, { match });
      const ov = fr && !fr.error ? fightOverview(fr) : fr;
      out.sections.fights = compactFightsSection(ov, matchId);
    } else if (sec === 'items') {
      out.sections.items = slimItemsSection(trace, hero, match, pd, ctx.benchmarkTable);
    } else if (sec === 'economy') {
      const farm = farmReport(trace, { hero }, { match });
      const windows = windowReport(trace, { hero }, { match });
      const tempo = tempoReport(trace, { hero });
      const ov = economyOverview({ farm, windows, tempo }, hero);
      out.sections.economy = { ...ov, ref: `match:${matchId}:economy` };
    } else if (sec === 'decisions') {
      const dp = decisionPoints(trace, { hero }, { match });
      const ov = dp && !dp.error ? decisionOverview(dp) : dp;
      out.sections.decisions = compactDecisionsSection(ov, matchId);
    } else if (sec === 'macro') {
      const mr = macroReport(trace, { hero }, { match });
      out.sections.macro = compactMacroSection(mr, hero, matchId);
    } else if (sec === 'ward') {
      const wr = wardReport(trace, { hero });
      out.sections.ward = compactWardSection(wr, matchId);
    } else if (sec === 'roshan') {
      const rr = roshanReport(trace, { hero });
      out.sections.roshan = compactRoshanSection(rr, matchId);
    } else if (sec === 'save') {
      const sr = saveReport(trace, { hero });
      out.sections.save = compactSaveSection(sr, matchId);
    } else if (sec === 'item_impact') {
      const ii = itemImpact(trace, { hero }, { match });
      out.sections.item_impact = compactItemImpactSection(ii, matchId);
    }
  }
  return out;
}

function buildInspectFallbackPayload(matchId, dossierMatch, ctx) {
  const detail = ctx.detailById.get(matchId);
  if (detail) {
    const card = extractDetailOnlyGameDiagnostics(detail, {
      hero: dossierMatch.hero,
      slot: dossierMatch.slot,
      won: dossierMatch.won,
    });
    return {
      ref: `match:${matchId}`,
      match_id: matchId,
      data_depth: 'match_detail',
      hero: dossierMatch.hero,
      hero_en: dossierMatch.en,
      hero_zh: dossierMatch.zh,
      won: dossierMatch.won,
      kda: dossierMatch.kda,
      duration_min: dossierMatch.duration_min,
      detail: card,
      gaps: [{ topic: 'replay_trace', reason: 'no_1hz_trace_cached_for_match_only_opendota_detail_available' }],
    };
  }

  return {
    ref: `match:${matchId}`,
    match_id: matchId,
    data_depth: 'summary_only',
    summary: dossierMatch,
    gaps: [{ topic: 'replay_trace', reason: 'summary_only_no_cached_replay_or_match_detail' }],
  };
}

/**
 * Tool 1: Inspect a specific match from `dossier.matches` (synchronously when trace is in
 * `replayById`, or via on-demand `loadTrace(matchId)` so full 1 Hz traces never stay pinned in RAM).
 */
function runInspectMatchReplay(args = {}, ctx) {
  const matchId = Number(args.match_id);
  if (!Number.isSafeInteger(matchId) || matchId <= 0) {
    return { error: 'invalid_match_id' };
  }
  const dossierMatch = ctx.dossierMatchById.get(matchId);
  if (!dossierMatch) {
    return {
      error: 'match_not_in_dossier',
      match_id: matchId,
      available_match_ids: [...ctx.dossierMatchById.keys()].slice(0, 15),
    };
  }

  const rawSections = Array.isArray(args.sections) && args.sections.length
    ? [...new Set(args.sections.map((s) => String(s ?? '').trim().toLowerCase()).filter((s) => VALID_REPLAY_SECTIONS.has(s)))]
    : DEFAULT_REPLAY_SECTIONS;
  const sections = rawSections.length ? rawSections : DEFAULT_REPLAY_SECTIONS;

  const entry = ctx.replayById.get(matchId);
  if (entry?.trace) {
    return buildInspectReplayPayload(entry, matchId, dossierMatch, sections, ctx);
  }

  const fetch = args.fetch_if_missing === true;
  if (typeof ctx.loadTrace === 'function' && (fetch || !ctx.replayMetaById || ctx.replayMetaById.has(matchId))) {
    return Promise.resolve(fetch ? ctx.loadTrace(matchId,{fetch:true}) : ctx.loadTrace(matchId)).then(
      (loaded) => (loaded?.trace
        ? buildInspectReplayPayload(loaded, matchId, dossierMatch, sections, ctx)
        : { ...buildInspectFallbackPayload(matchId, dossierMatch, ctx),
            ...(loaded?.replay_status ? {replay_status: loaded.replay_status} : {}) }),
      () => buildInspectFallbackPayload(matchId, dossierMatch, ctx),
    );
  }

  return buildInspectFallbackPayload(matchId, dossierMatch, ctx);
}

/**
 * Tool 2: Combine STRATZ item timings, game-length curve, corpus benchmarks, AND
 * compiled Dota 2 Wiki / Mechanics KB hero ability mechanics, Aghs/Shard & counter profile.
 */
function runHeroPlaybookReference(args = {}, ctx) {
  const rawHero = args.hero;
  const resolved = typeof rawHero === 'number' && Number.isInteger(rawHero)
    ? getStaticHero(rawHero)
    : (heroByKey(String(rawHero ?? '')) ?? heroByInput(String(rawHero ?? '')));
  if (!resolved) {
    return { error: 'unknown_hero', hero: rawHero ?? null, background_only: true };
  }

  const slug = resolved.internalSlug;
  const heroId = resolved.id;
  const pos = Number.isInteger(Number(args.pos)) && Number(args.pos) >= 1 && Number(args.pos) <= 5
    ? Number(args.pos)
    : null;
  const kind = pos != null ? (pos <= 3 ? 'core' : 'support') : (ctx.dossier?.overview?.primary_role ?? null);
  const bracket = rankTierToBracketKey(ctx.dossier?.overview?.avg_rank_tier);
  const pd = patchData(CURRENT_RELEASE);
  const lang = ctx.lang;

  // 1. STRATZ hero×position mid-game item timings
  const bracketItems = bracket
    ? bracketItemsFor(heroId, { bracket, pos, kind, hasMatch: true }, pd)
    : { result: null };
  const allItems = !bracketItems.result
    ? allBracketsItemsFor(heroId, { pos, kind }, pd)
    : { result: null };
  const stratzItems = bracketItems.result ?? allItems.result ?? null;

  // 2. STRATZ game-length win curve
  const timing = heroTiming(heroId, bracket) ?? heroTiming(heroId, null);

  // 3. Corpus hero×position (or role) benchmark percentiles + 629 STRATZ hero×position item_median_refs
  let corpusBenchmark = null;
  let stratzItemMedianRef = null;
  const table = ctx.benchmarkTable;
  if (table && pos != null) {
    const minSample = Number.isInteger(table.min_sample) && table.min_sample > 0 ? table.min_sample : 30;
    const hCohort = table.cohorts?.[`${slug}:pos${pos}`] ?? null;
    const rCohort = table.role_bracket_cohorts?.[`pos${pos}:all`] ?? null;
    const picked = hCohort ?? rCohort;
    if (picked?.metrics) {
      const keep = ['lh_10m', 'first_big_item_min', 'post_10m_cs_per_min', 'fight_participation_rate', 'post_10m_idle_sec'];
      const metrics = {};
      for (const k of keep) {
        const m = picked.metrics[k];
        if (m && Number.isInteger(m.n) && m.n >= minSample && Number.isFinite(m.p50)) {
          metrics[k] = { p25: m.p25, p50: m.p50, p75: m.p75, n: m.n };
        }
      }
      if (Object.keys(metrics).length) {
        corpusBenchmark = {
          cohort: hCohort ? `${slug}:pos${pos}` : `pos${pos}:all`,
          scope: hCohort ? 'hero_position' : 'role_bracket',
          metrics,
        };
      }
    }
    const rawMedianRef = table.item_median_refs?.[`${slug}:pos${pos}`] ?? null;
    if (rawMedianRef && Array.isArray(rawMedianRef.key_item_medians) && rawMedianRef.key_item_medians.length) {
      stratzItemMedianRef = {
        cohort: `${slug}:pos${pos}`,
        games: rawMedianRef.games,
        window: rawMedianRef.window,
        patch: table.patch ?? null,
        source: 'STRATZ',
        key_item_medians: rawMedianRef.key_item_medians.slice(0, 6).map((x) => ({
          item: x.item,
          buys: x.buys,
          ...(Number.isInteger(x.median_minute) ? { median_minute: x.median_minute } : {}),
          ...(Array.isArray(x.median_minute_range) ? { median_minute_range: x.median_minute_range } : {}),
        })),
      };
    }
  }

  // 3b. Pro mid-game item builds (pro-items-by-release.json), matchup counter-item lifts (item-vs.json), and current patch notes
  const proRaw = proItemsFor(heroId, { ...pd, exact: true });
  const proItems = proRaw && (proRaw.games >= 10 || proRaw.before_this_patch?.games >= 10)
    ? (() => {
        const sample = proRaw.games >= 10 ? proRaw : proRaw.before_this_patch;
        return {
          releases: sample.releases,
          games: sample.games,
          ...(proRaw.games < 10 ? { from_prior_patch: true } : {}),
          top_items: (sample.items ?? []).slice(0, 6).map(([item, n]) => ({
            item,
            games: n,
            share_pct: Math.round((n / Math.max(1, sample.games)) * 100),
          })),
        };
      })()
    : null;

  let counterItemLifts = null;
  if (args.against != null) {
    const enemy = typeof args.against === 'number' && Number.isInteger(args.against)
      ? getStaticHero(args.against)
      : (heroByKey(String(args.against ?? '')) ?? heroByInput(String(args.against ?? '')));
    if (enemy && enemy.id !== heroId) {
      const lifts = itemLifts(heroId, enemy.id);
      if (lifts.length) {
        counterItemLifts = {
          against: enemy.internalSlug,
          items: lifts.slice(0, 5).map((x) => ({
            item: x.key,
            rate_pct: Math.round(x.rate * 100),
            usual_pct: Math.round(x.base * 100),
            games: x.n,
          })),
        };
      }
    }
  }

  const patchNotesData = loadDataJson('reference/data/patch-notes.json');
  const nl = lang === 'zh' ? 'zh' : 'en';
  const heroPatchParts = patchNotesData?.heroes?.[slug];
  const patchChanges = Array.isArray(heroPatchParts) && heroPatchParts.length
    ? {
        patch: patchNotesData.version ?? pd?.name ?? CURRENT_RELEASE,
        lines: heroPatchParts.flatMap((p) => (p.lines ?? []).map((l) => ({
          ...(p.name?.[nl] ? { ability: p.name[nl] } : {}),
          ...(p.patch ? { patch: p.patch } : {}),
          text: l[nl] ?? l.en ?? '',
        }))).filter((x) => x.text).slice(0, 10),
      }
    : null;

  // 4. Compiled KB + Wiki hero mechanics, Scepter/Shard upgrades & counter profile
  const kbH = kbHero(slug);
  const kbC = kbCountersForHero(slug);
  const wikiMech = wikiHeroAbilityMechanics(slug);
  const aghs = typeof pd?.aghsUpgrades === 'function' ? pd.aghsUpgrades(heroId, lang) : null;

  const kbAbilities = Array.isArray(kbH?.hero?.abilities) ? kbH.hero.abilities : null;
  const wikiAbilitiesMap = wikiMech?.abilities && typeof wikiMech.abilities === 'object' ? wikiMech.abilities : null;

  const projectMechanicFlags = (primary, secondary = null) => {
    const piercesBkb = primary?.pierces_bkb ?? secondary?.pierces_bkb;
    const castableOnBkb = primary?.castable_on_bkb ?? secondary?.castable_on_bkb;
    const dispelledBy = primary?.dispelled_by ?? secondary?.dispelled_by;
    const dispelApplied = primary?.dispel_applied ?? secondary?.dispel_applied;
    const breakVal = primary?.break_interaction ?? primary?.break ?? secondary?.break ?? secondary?.break_interaction;
    const appliesBreak = primary?.applies_break ?? secondary?.applies_break;
    const linkensVal = primary?.linkens ?? secondary?.linkens;
    const lotusVal = primary?.lotus ?? secondary?.lotus;
    const blockedByRoot = primary?.blocked_by_root === true || secondary?.blocked_by_root === true;
    const castWhileStunned = primary?.castable_while_stunned ?? secondary?.castable_while_stunned;
    const ignoresStatusRes = primary?.ignores_status_resistance ?? secondary?.ignores_status_resistance;
    const controlTypes = Array.isArray(primary?.control_types) && primary.control_types.length
      ? primary.control_types
      : (Array.isArray(secondary?.control_types) && secondary.control_types.length ? secondary.control_types : null);
    const saveDefenseTypes = Array.isArray(primary?.save_defense_types) && primary.save_defense_types.length
      ? primary.save_defense_types
      : (Array.isArray(secondary?.save_defense_types) && secondary.save_defense_types.length ? secondary.save_defense_types : null);
    return {
      ...(piercesBkb != null ? { pierces_bkb: piercesBkb } : {}),
      ...(castableOnBkb != null ? { castable_on_bkb: castableOnBkb } : {}),
      ...(dispelledBy ? { dispelled_by: dispelledBy } : {}),
      ...(dispelApplied ? { dispel_applied: dispelApplied } : {}),
      ...(breakVal != null ? { break: breakVal } : {}),
      ...(appliesBreak != null ? { applies_break: appliesBreak } : {}),
      ...(linkensVal ? { linkens: linkensVal } : {}),
      ...(lotusVal ? { lotus: lotusVal } : {}),
      ...(blockedByRoot ? { blocked_by_root: true } : {}),
      ...(castWhileStunned ? { castable_while_stunned: castWhileStunned } : {}),
      ...(ignoresStatusRes != null ? { ignores_status_resistance: ignoresStatusRes } : {}),
      ...(controlTypes ? { control_types: controlTypes } : {}),
      ...(saveDefenseTypes ? { save_defense_types: saveDefenseTypes } : {}),
    };
  };

  const slimAbilities = kbAbilities
    ? kbAbilities.slice(0, 10).map((a) => {
        const key = a.key ?? a.ability;
        const wm = key && wikiAbilitiesMap ? wikiAbilitiesMap[key] : null;
        return {
          ability: key,
          name: lang === 'zh' ? (a.zh ?? a.en ?? key) : (a.en ?? key),
          ...(a.granted_by ? { granted_by: a.granted_by } : {}),
          ...(a.innate === true ? { innate: true } : {}),
          ...projectMechanicFlags(a, wm),
        };
      })
    : (wikiAbilitiesMap
        ? Object.entries(wikiAbilitiesMap).slice(0, 10).map(([ab, m]) => ({
            ability: ab,
            ...projectMechanicFlags(m, null),
          }))
        : null);

  const threatArchetypes = Array.isArray(kbH?.threat_archetypes) && kbH.threat_archetypes.length
    ? kbH.threat_archetypes.slice(0, 4).map((t) => ({
        id: t.id,
        counter_tags: t.counter_tags ?? [],
        recommended_items: t.recommended_items ?? [],
        summary: lang === 'zh' ? (t.zh ?? t.en ?? '') : (t.en ?? ''),
      }))
    : null;

  const counterSummary = kbC && !kbC.error
    ? {
        recommended_counter_tags: kbC.recommended_counter_tags ?? [],
        ...(Array.isArray(kbC.anti_patterns) && kbC.anti_patterns.length ? { anti_patterns: kbC.anti_patterns } : {}),
        counter_items_by_tag: kbC.counter_items_by_tag ?? {},
        ...(threatArchetypes ? { threat_archetypes: threatArchetypes } : {}),
      }
    : (threatArchetypes ? { threat_archetypes: threatArchetypes } : null);

  // Collect verified numeric reference constants (STRATZ item timings, win rates, corpus medians,
  // and returned KB/Wiki counter-item costs) so verify.js admits every returned reference figure
  // in `win_playbook` / `fix.why` / `ask` while keeping replay `evidence[].fact` strictly replay-only.
  const refConstants = new Set();
  const refPercentages = new Set();
  const refClocks = new Set();
  if (stratzItems?.items) {
    if (Number.isFinite(stratzItems.public_games)) refConstants.add(stratzItems.public_games);
    for (const it of stratzItems.items.slice(0, 10)) {
      if (Number.isFinite(it.median_minute)) {
        refConstants.add(it.median_minute);
        if (it.median_minute > 0 && it.median_minute < 120) refClocks.add(Math.round(it.median_minute * 60));
      }
      if (Array.isArray(it.median_minute_range)) {
        for (const m of it.median_minute_range) {
          if (Number.isFinite(m)) {
            refConstants.add(m);
            if (m > 0 && m < 120) refClocks.add(Math.round(m * 60));
          }
        }
      }
      if (Number.isFinite(it.win_rate)) refPercentages.add(Math.round(it.win_rate * 100));
      if (Number.isFinite(it.share_of_public_games)) refPercentages.add(Math.round(it.share_of_public_games * 100));
    }
  }
  if (timing) {
    if (Number.isFinite(timing.games)) refConstants.add(timing.games);
    if (Number.isFinite(timing.win_rate)) refPercentages.add(Math.round(timing.win_rate * 100));
    for (const bucket of Object.values(timing.by_length ?? {})) {
      if (Number.isFinite(bucket?.win_rate)) refPercentages.add(Math.round(bucket.win_rate * 100));
    }
  }
  if (corpusBenchmark?.metrics) {
    for (const m of Object.values(corpusBenchmark.metrics)) {
      if (Number.isFinite(m.n)) refConstants.add(m.n);
      for (const v of [m.p25, m.p50, m.p75]) {
        if (Number.isFinite(v)) {
          refConstants.add(v);
          if (v > 0 && v <= 1) refPercentages.add(Math.round(v * 100));
        }
      }
    }
  }
  if (stratzItemMedianRef) {
    if (Number.isFinite(stratzItemMedianRef.games)) refConstants.add(stratzItemMedianRef.games);
    for (const it of stratzItemMedianRef.key_item_medians) {
      if (Number.isFinite(it.buys)) refConstants.add(it.buys);
      if (Number.isFinite(it.median_minute)) {
        refConstants.add(it.median_minute);
        if (it.median_minute > 0 && it.median_minute < 120) refClocks.add(Math.round(it.median_minute * 60));
      }
      for (const m of it.median_minute_range ?? []) {
        if (Number.isFinite(m)) {
          refConstants.add(m);
          if (m > 0 && m < 120) refClocks.add(Math.round(m * 60));
        }
      }
    }
  }
  if (proItems) {
    if (Number.isFinite(proItems.games)) refConstants.add(proItems.games);
    for (const it of proItems.top_items) {
      if (Number.isFinite(it.games)) refConstants.add(it.games);
      if (Number.isFinite(it.share_pct)) refPercentages.add(it.share_pct);
    }
  }
  if (counterItemLifts) {
    for (const it of counterItemLifts.items) {
      if (Number.isFinite(it.games)) refConstants.add(it.games);
      if (Number.isFinite(it.rate_pct)) refPercentages.add(it.rate_pct);
      if (Number.isFinite(it.usual_pct)) refPercentages.add(it.usual_pct);
    }
  }
  if (counterSummary?.counter_items_by_tag && typeof counterSummary.counter_items_by_tag === 'object') {
    for (const items of Object.values(counterSummary.counter_items_by_tag)) {
      if (!Array.isArray(items)) continue;
      for (const it of items) {
        if (Number.isFinite(it?.cost)) refConstants.add(it.cost);
      }
    }
  }
  if (patchChanges?.lines && Array.isArray(patchChanges.lines)) {
    for (const entry of patchChanges.lines) {
      const line = typeof entry?.text === 'string' ? entry.text : '';
      if (!line) continue;
      for (const m of line.matchAll(/(?<!\d)(\d{1,3}(?:\.\d{1,2})?)\s*%/g)) {
        const v = Number(m[1]);
        if (Number.isFinite(v) && v >= 0 && v <= 100) refPercentages.add(v);
      }
      for (const m of line.matchAll(/(?<!\d[.:-])\b(\d+(?:\.\d+)?)\b(?![.:-]\d|\s*%)/g)) {
        const v = Number(m[1]);
        if (Number.isFinite(v) && v > 0 && v < 100_000) refConstants.add(v);
      }
    }
  }

  const payload = {
    ref: `ref:hero:${slug}`,
    background_only: true,
    hero: slug,
    en: resolved.en,
    zh: resolved.zh,
    ...(pos != null ? { position: pos } : {}),
    patch: pd?.name ?? CURRENT_RELEASE,
    stratz_items: stratzItems
      ? {
          scope: bracketItems.result ? 'bracket' : 'all_brackets',
          bracket: stratzItems.bracket,
          role: stratzItems.role_group,
          public_games: stratzItems.public_games,
          patch: stratzItems.patch,
          top_items: (stratzItems.items ?? []).slice(0, 8).map((it) => ({
            item: it.item,
            ...(Number.isInteger(it.median_minute) ? { median_minute: it.median_minute } : {}),
            ...(Array.isArray(it.median_minute_range) ? { median_minute_range: it.median_minute_range } : {}),
            share_pct: Math.round((it.share_of_public_games ?? 0) * 100),
            win_rate_pct: Math.round((it.win_rate ?? 0) * 100),
          })),
        }
      : null,
    game_length_curve: timing
      ? {
          games: timing.games,
          overall_win_rate_pct: Math.round(timing.win_rate * 100),
          wins_more_in: timing.wins_more_in,
          under_35m_win_rate_pct: timing.by_length?.under_35_min?.win_rate != null ? Math.round(timing.by_length.under_35_min.win_rate * 100) : null,
          from_35_to_45m_win_rate_pct: timing.by_length?.from_35_to_45_min?.win_rate != null ? Math.round(timing.by_length.from_35_to_45_min.win_rate * 100) : null,
          over_45m_win_rate_pct: timing.by_length?.over_45_min?.win_rate != null ? Math.round(timing.by_length.over_45_min.win_rate * 100) : null,
        }
      : null,
    corpus_benchmark: corpusBenchmark,
    ...(stratzItemMedianRef ? { stratz_item_median_ref: stratzItemMedianRef } : {}),
    ...(proItems ? { pro_items: proItems } : {}),
    ...(counterItemLifts ? { counter_item_lifts: counterItemLifts } : {}),
    ...(patchChanges ? { patch_changes: patchChanges } : {}),
    mechanics: {
      ...(slimAbilities ? { abilities: slimAbilities } : {}),
      ...(aghs && (aghs.scepter || aghs.shard) ? { aghs_upgrades: aghs } : {}),
      ...(counterSummary ? { counters_and_weaknesses: counterSummary } : {}),
      ...(wikiMech?.wiki_patch ? { wiki_patch: wikiMech.wiki_patch } : {}),
    },
    kb_verified_facts: {
      verified_patch: pd?.name ?? CURRENT_RELEASE,
      freshness: 'fresh',
      patch_matched: true,
      constants: [...refConstants],
      percentages: [...refPercentages],
      durations: [],
      map_clocks: [...refClocks],
    },
    note: 'Reference playbook & Wiki/KB mechanics data (not a match replay evidence ref). Use to ground target item timings, power-spike windows, BKB/dispel/break mechanics, and hero-specific winning advice.',
  };

  return lang === 'zh' ? payload : sanitizeKbPayloadForLang(payload, lang);
}

/**
 * Build a minimal trace-shaped roster & match_id stub from an OpenDota match-detail record
 * so `mechanics_lookup({ mode: 'interact', match_id })` works even when no 1 Hz trace is cached.
 */
function traceStubFromDetail(detail, matchId, dossierMatch = null) {
  if (!detail || !Array.isArray(detail.players) || detail.players.length === 0) return null;
  const heroes = [];
  for (let idx = 0; idx < detail.players.length; idx += 1) {
    const p = detail.players[idx];
    const h = getStaticHero(Number(p?.hero_id));
    if (!h?.internalSlug) continue;
    const isRadiant = Number.isInteger(p?.player_slot) ? p.player_slot < 128 : idx < 5;
    heroes.push({
      key: h.internalSlug,
      hero_id: h.id,
      team: isRadiant ? 2 : 3,
      player_index: idx,
    });
  }
  if (!heroes.length) return null;
  const perspective = dossierMatch?.hero && heroes.some((x) => x.key === dossierMatch.hero)
    ? dossierMatch.hero
    : null;
  return {
    trace: { match_id: matchId, heroes },
    match: detail,
    perspective,
  };
}

/**
 * Tool 3: Direct Dota 2 Mechanics KB & DOTA2 刀塔百科 Wiki lookup (`mechanics_lookup`),
 * optionally scoped to a specific cached replay OR OpenDota match-detail entry's 10 heroes & patch.
 */
function runPlayerMechanicsLookup(args = {}, ctx) {
  const { match_id: rawMatchId, ...lookupArgs } = args ?? {};
  const finish = (trace, match, perspective) => {
    const resolvedTrace = trace ?? ctx.latestPatchTraceStub?.trace ?? null;
    const resolvedMatch = trace ? match : (ctx.latestPatchTraceStub?.match ?? null);
    return mechanicsLookup(resolvedTrace, lookupArgs, {
      lang: ctx.lang,
      match: resolvedMatch,
      ...(perspective ? { perspective } : {}),
    });
  };
  if (rawMatchId != null) {
    const mid = Number(rawMatchId);
    const entry = Number.isSafeInteger(mid) ? ctx.replayById.get(mid) : null;
    if (entry?.trace) {
      return finish(linkHeroNames(entry.trace), entry.match ?? null, entry.hero);
    }
    if (Number.isSafeInteger(mid)) {
      const meta = ctx.replayMetaById?.get(mid) ?? null;
      const detail = ctx.detailById.get(mid) ?? meta?.match ?? null;
      const stub = detail ? traceStubFromDetail(detail, mid, ctx.dossierMatchById.get(mid) ?? null) : null;
      if (stub) {
        return finish(stub.trace, stub.match, meta?.hero ?? stub.perspective);
      }
      if (meta && typeof ctx.loadTrace === 'function') {
        return Promise.resolve(ctx.loadTrace(mid)).then(
          (loaded) => (loaded?.trace
            ? finish(linkHeroNames(loaded.trace), loaded.match ?? meta.match ?? null, loaded.hero ?? meta.hero ?? null)
            : finish(null, null, null)),
          () => finish(null, null, null),
        );
      }
    }
  }
  return finish(null, null, null);
}

export const INSPECT_MATCH_REPLAY_SCHEMA = Object.freeze({
  name: 'inspect_match_replay',
  description: 'Drill into one specific match from dossier.matches to inspect its real in-game causal details (laning result & visits, death causes & unused ready defensive items/spells, teamfight initiation gap & outnumbered engagements, exact item build order vs STRATZ medians, farm stretches, won-fight objective conversion, late-game buyback drains, plus optional ward/roshan/save/item_impact sections). Choose relevant games and test your reading against a counterexample.',
  input_schema: {
    type: 'object',
    properties: {
      match_id: { type: 'integer', description: 'Exact match_id from dossier.matches' },
      fetch_if_missing: { type: 'boolean', description: 'Fetch and parse a missing replay if needed for this question. Up to two new requests. Check returned data_depth and gaps.' },
      sections: {
        type: 'array',
        items: { type: 'string', enum: ['lane', 'deaths', 'fights', 'items', 'economy', 'decisions', 'macro', 'ward', 'roshan', 'save', 'item_impact'] },
        description: 'Sections to inspect (default: ["lane", "deaths", "fights", "items"]; optional: "economy", "decisions", "macro", "ward", "roshan", "save", "item_impact")',
      },
    },
    required: ['match_id'],
    additionalProperties: false,
  },
});

export const HERO_PLAYBOOK_REFERENCE_SCHEMA = Object.freeze({
  name: 'hero_playbook_reference',
  description: 'Look up STRATZ hero×position item timings & median refs, pro-match item builds & matchup counter-item lifts, current patch hero changes, game-length win-rate power curve, corpus benchmarks, and Dota 2 Wiki/KB hero ability mechanics (BKB pierce, dispels, breakable passives, root-blocked spells, Scepter/Shard upgrades, and counter items) to write mechanics-accurate "how to win" playbooks.',
  input_schema: {
    type: 'object',
    properties: {
      hero: { type: 'string', description: 'Hero slug, English name, or Chinese name (e.g. "primal_beast", "Razor", "潮汐猎人")' },
      pos: { type: 'integer', enum: [1, 2, 3, 4, 5], description: 'Target position 1-5 when known' },
      against: { type: 'string', description: 'Optional enemy hero slug/name to include pro counter-item lifts (item-vs.json) against that enemy' },
    },
    required: ['hero'],
    additionalProperties: false,
  },
});

export const PLAYER_MECHANICS_LOOKUP_SCHEMA = Object.freeze({
  name: 'mechanics_lookup',
  description: 'Query the compiled Dota 2 Mechanics KB (source="kb") and DOTA2 刀塔百科 Wiki (source="wiki") for exact game rules/formulas (buyback & death gold, armor/magic resist EHP, damage resolution, creep waves/siege, Lotus/Wisdom/Roshan/Tormentor timings, smoke/glyph), item mechanics, hero counters, or 10-hero match interaction matrices (BKB/Linken/Lotus/Break/Dispel/Root — pass match_id to auto-scope to that match\'s 10 heroes).',
  input_schema: {
    type: 'object',
    properties: {
      source: { type: 'string', enum: ['kb', 'wiki'], description: 'kb (compiled structured mechanics, default) or wiki (full DOTA2 刀塔百科)' },
      mode: {
        type: 'string',
        enum: ['rule', 'hero', 'item', 'interact', 'counters', 'macro', 'units', 'search', 'mechanic', 'table', 'list'],
        description: 'Lookup mode (e.g. "rule", "interact", "counters", "item", "macro", "mechanic", "search")',
      },
      query: { type: 'string', description: 'Mechanic/rule/item/search query (e.g. "buyback", "roshan", "armor", "dispel")' },
      hero: { type: 'string', description: 'Hero key/name' },
      heroes: { type: 'array', items: { type: 'string' }, description: 'Hero list for mode="interact"' },
      ability: { type: 'string', description: 'Specific ability key/name' },
      item: { type: 'string', description: 'Specific item key/name' },
      items: { type: 'array', items: { type: 'string' }, description: 'Item list for mode="interact"' },
      topics: { type: 'array', items: { type: 'string' }, description: 'Interaction topics (e.g. ["pierces_bkb", "breakable", "applies_strong_dispel", "root_blocks_cast"])' },
      role: { type: 'string', description: 'Role filter for mode="macro"' },
      bracket: { type: 'string', description: 'Bracket filter for mode="macro"' },
      match_id: { type: 'integer', description: 'Optional cached match_id from dossier.matches to auto-scope mode="interact" to that match\'s 10 heroes and exact patch' },
      detail: { type: 'string', enum: ['brief', 'summary', 'full'] },
    },
    additionalProperties: false,
  },
});

export const SUBMIT_PLAYER_REVIEW_SCHEMA = Object.freeze({
  name: 'submit_player_review',
  description: 'Submit the final verified Player-Level Cross-Match diagnosis & "How to Win" playbook (`dota2.ai/player-review@2`). Call exactly once after inspecting the player\'s replays and relevant hero/mechanics references.',
  input_schema: {
    type: 'object',
    required: ['verdict', 'root_causes', 'win_playbook', 'working_strengths', 'priority_matches', 'blind_spots'],
    additionalProperties: false,
    properties: {
      verdict: { type: 'string', description: '1-2 sharp sentences: the real upstream in-game bottleneck and the clearest path to winning' },
      root_causes: {
        type: 'array',
        minItems: 1,
        maxItems: MAX_ROOT_CAUSES,
        items: {
          type: 'object',
          required: ['title', 'claim', 'evidence', 'fix'],
          additionalProperties: false,
          properties: {
            title: { type: 'string', description: 'Upstream in-game cause headline (never a symptom like "deaths doubled")' },
            claim: { type: 'string', description: '1-2 sentences explaining the causal chain with exact numbers from dossier/tools' },
            evidence: {
              type: 'array',
              minItems: 1,
              maxItems: 4,
              items: {
                type: 'object',
                required: ['refs', 'fact'],
                additionalProperties: false,
                properties: {
                  refs: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 4 },
                  match_ids: { type: 'array', items: { type: 'integer' }, maxItems: 5 },
                  fact: { type: 'string', description: 'Exact factual proof from dossier or inspect_match_replay' },
                },
              },
            },
            fix: {
              type: 'object',
              required: ['when', 'do', 'why'],
              additionalProperties: false,
              properties: {
                when: { type: 'string', description: 'Visible in-game cue (clock, wave, item gap, minimap, cooldown)' },
                do: { type: 'string', description: 'Concrete in-game execution or itemization change' },
                why: { type: 'string', description: 'Mechanism, STRATZ timing, or replay-backed reason this wins games' },
                items: { type: 'array', items: { type: 'string' }, maxItems: 4, description: 'Optional canonical item keys (e.g. ["blink", "black_king_bar"])' },
              },
            },
          },
        },
      },
      win_playbook: {
        type: 'array',
        minItems: 2,
        maxItems: MAX_PLAYBOOK_STEPS,
        items: {
          type: 'object',
          required: ['stage', 'title', 'when', 'do', 'why'],
          additionalProperties: false,
          properties: {
            stage: { type: 'string', enum: [...PLAYBOOK_STAGES] },
            title: { type: 'string', description: 'Short winning-rule title' },
            when: { type: 'string', description: 'In-game cue / phase trigger' },
            do: { type: 'string', description: 'Concrete winning play, item order, or objective call' },
            why: { type: 'string', description: 'Wiki/KB mechanics, STRATZ timing, or replay rationale' },
            items: { type: 'array', items: { type: 'string' }, maxItems: 4 },
          },
        },
      },
      working_strengths: {
        type: 'array',
        maxItems: MAX_STRENGTHS,
        items: {
          type: 'object',
          required: ['title', 'detail', 'evidence'],
          additionalProperties: false,
          properties: {
            title: { type: 'string' },
            detail: { type: 'string', description: 'Replicable in-game winning habit from actual wins' },
            evidence: {
              type: 'array',
              minItems: 1,
              maxItems: 3,
              items: {
                type: 'object',
                required: ['refs', 'fact'],
                additionalProperties: false,
                properties: {
                  refs: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 4 },
                  match_ids: { type: 'array', items: { type: 'integer' }, maxItems: 5 },
                  fact: { type: 'string' },
                },
              },
            },
          },
        },
      },
      priority_matches: {
        type: 'array',
        maxItems: MAX_PRIORITY_MATCHES,
        items: {
          type: 'object',
          required: ['match_id', 'hero', 'why'],
          additionalProperties: false,
          properties: {
            match_id: { type: 'integer' },
            hero: { type: 'string' },
            why: { type: 'string' },
          },
        },
      },
      blind_spots: {
        type: 'array',
        minItems: 1,
        maxItems: MAX_BLIND_SPOTS,
        items: { type: 'string' },
      },
    },
  },
});

/** Static tool definitions hashed by `src/utils/agentPromptPin.test.ts` (Layer 2 pin). */
export const PLAYER_COACH_TOOL_SPECS = Object.freeze([
  INSPECT_MATCH_REPLAY_SCHEMA,
  HERO_PLAYBOOK_REFERENCE_SCHEMA,
  PLAYER_MECHANICS_LOOKUP_SCHEMA,
  SUBMIT_PLAYER_REVIEW_SCHEMA,
]);

export const PLAYER_COACH_ASK_TOOL_SPECS = Object.freeze([
  INSPECT_MATCH_REPLAY_SCHEMA,
  HERO_PLAYBOOK_REFERENCE_SCHEMA,
  PLAYER_MECHANICS_LOOKUP_SCHEMA,
]);

/**
 * Instantiate bound tool runners for one Player Coach run (`diagnosis` or `ask`).
 *
 * @param {{
 *   dossier: any,
 *   replayEntries?: any[],
 *   detailEntries?: any[],
 *   replayMetaById?: Map<number, { match_id: number, hero: string, match?: any }> | null,
 *   loadTrace?: ((matchId: number) => Promise<any> | any) | null,
 *   lang?: string,
 *   mode?: 'diagnosis' | 'ask',
 *   benchmarkTable?: any,
 * }} opts
 */
export function createPlayerCoachTools({
  dossier,
  replayEntries = [],
  detailEntries = [],
  replayMetaById = null,
  loadTrace = null,
  lang = 'en',
  mode = 'diagnosis',
  benchmarkTable = undefined,
}) {
  const L = normalizeUiLang(lang);
  const dossierMatchById = new Map(
    (Array.isArray(dossier?.matches) ? dossier.matches : [])
      .filter((m) => Number.isSafeInteger(Number(m?.match_id)))
      .map((m) => [Number(m.match_id), m]),
  );
  const replayById = new Map();
  for (const e of (Array.isArray(replayEntries) ? replayEntries : [])) {
    const mid = Number(e?.match_id) || Number(e?.trace?.match_id) || 0;
    if (mid > 0 && e?.trace && !replayById.has(mid)) replayById.set(mid, e);
  }
  const metaMap = replayMetaById instanceof Map ? replayMetaById : null;
  const detailById = new Map();
  for (const d of (Array.isArray(detailEntries) ? detailEntries : [])) {
    const mid = Number(d?.match?.match_id) || 0;
    if (mid > 0 && d?.match && !detailById.has(mid)) detailById.set(mid, d.match);
  }
  const firstEntry = replayEntries.find((e) => e?.trace);
  const firstMeta = metaMap ? [...metaMap.values()][0] ?? null : null;
  const firstDetail = detailEntries.find((d) => d?.match && Number(d.match.match_id) > 0);
  const latestPatchTraceStub = firstEntry
    ? { trace: { match_id: Number(firstEntry.match_id) || Number(firstEntry.trace.match_id) || 0, heroes: [] }, match: firstEntry.match ?? null }
    : firstMeta
      ? { trace: { match_id: Number(firstMeta.match_id) || 0, heroes: [] }, match: firstMeta.match ?? null }
      : firstDetail
        ? { trace: { match_id: Number(firstDetail.match.match_id), heroes: [] }, match: firstDetail.match }
        : null;

  const ctx = {
    dossier,
    dossierMatchById,
    replayById,
    replayMetaById: metaMap,
    loadTrace: typeof loadTrace === 'function' ? loadTrace : null,
    detailById,
    latestPatchTraceStub,
    lang: L,
    benchmarkTable: benchmarkTable !== undefined ? benchmarkTable : loadDefaultBenchmarks(),
  };

  const readTools = [
    {
      ...INSPECT_MATCH_REPLAY_SCHEMA,
      run: (args) => runInspectMatchReplay(args, ctx),
    },
    {
      ...HERO_PLAYBOOK_REFERENCE_SCHEMA,
      run: (args) => runHeroPlaybookReference(args, ctx),
    },
    {
      ...PLAYER_MECHANICS_LOOKUP_SCHEMA,
      run: (args) => runPlayerMechanicsLookup(args, ctx),
    },
  ];

  if (mode === 'ask') return readTools;
  return [
    ...readTools,
    {
      ...SUBMIT_PLAYER_REVIEW_SCHEMA,
      terminal: true,
      run: (args) => args,
    },
  ];
}
