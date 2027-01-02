/**
 * Pre-injected compact match brief (`match_brief`) for the opening message of `runDeepReview`.
 *
 * Pure, deterministic, all-fact summary (~2–3.5 KB) built from the parsed replay trace and
 * optional match record so the coach agent starts turn 1 with whole-game orientation instead
 * of spending 2–3 initial turns on broad discovery calls.
 *
 * Rules upheld:
 * - Unknown is not false: absent trace arrays or missing match metadata stay `null` + `gaps`.
 * - Every embedded `ref` (`fight:N`, `item:<hero>:<item>`) matches `evidence.js` verbatim.
 * - Never exposes `key_moments` win-chance percentages (ranking/clocks only).
 * - Never includes player personas or account IDs.
 */
import { lazyDataJson } from '../data/jsonLoader.js';
import { HEROES_BY_KEY } from '../../packages/review-engine/src/staticHeroes.js';
import { consumedUpgradeTime, fightParticipation, heroStateAt, itemTimeline, matchFights, matchOverview, realDeaths, runTraceTool } from '../../packages/review-engine/src/trace/index.js';
import { normalizeUiLang } from '../aiLanguage.js';
import { BRACKET_LABEL, reviewBracket } from '../data/reference/matchupsRank.js';
import { draftReport } from './draftReport.js';
import { keyMoments } from './keyMoments.js';
import { macroReport } from './macroReport.js';
import { patchForGame } from './patchData.js';
import { classifyMatchType, gameModeOf } from './scoreboard.js';
import { memoizeReport } from './reportMemo.js';

const ITEM_NAMES = lazyDataJson('reference/data/names.json', { pick: 'items' });

const BIG_ITEM_MIN_GOLD = 1800;

export const EARLY_LOOKUP = 'Navigation only. To cite a window, open death_context with the player hero and its index. The opening activity is a nearby observation. A creep credit can include a summon. Positive movement is toward home.';

// A death count does not say what the player was doing. Surface the same
// 12-second windows the reader can open from a death ref. The activity is a
// neighborhood of a sample (farming includes neutrals), not a click, intent
// or a claim about the cause of death. Positive movement is toward home.
export function earlyDeathWindows(trace, brief, ctx) {
  if (!(brief?.my_deaths_before_10 > 0) || !Array.isArray(trace?.states) || !Array.isArray(trace.deaths)) return null;
  const hero = brief.player_hero;
  try {
    const args = { hero };
    const rows = memoizeReport(trace, 'trace:death_context', args, ctx, () => runTraceTool(trace, 'death_context', args, ctx))?.deaths;
    if (!Array.isArray(rows)) return null;
    const windows = rows.filter(d => d.t < 600).slice(0, 4).flatMap(d => {
      const activity = d.snapshots?.[0]?.me?.doing;
      if (!d.opening_sample || d.window_includes_prior_deaths) return [];
      const doing = activity === 'none_of_these' || activity === 'dead' ||
        (activity === 'farming' && !Array.isArray(trace.creep_kills)) ||
        (activity === 'trading_damage_with_enemy_heroes' && !Array.isArray(trace.damage)) ? null : activity ?? null;
      return [{
        index: d.n, clock: d.clock, killer: d.killer ?? null,
        near_start: d.opening_sample.clock,
        ...(d.last_creep_credit_in_window ? {last_credit:d.last_creep_credit_in_window} : {}),
        doing, hp_share: d.health_share_at_window_start ?? null,
        moved_toward_own_fountain: d.moved_toward_own_fountain ?? null,
      }];
    });
    return windows.length ? windows : null;
  } catch { return null; }
}

/**
 * Build a compact, verified-source-compatible match brief for `hero`.
 * Returns `null` only if `trace` or `hero` cannot be resolved.
 *
 * @param {any} trace
 * @param {string} hero
 * @param {{ match?: any, lang?: string, bracketData?: any }} [ctx]
 */
export function buildMatchBrief(trace, hero, ctx = {}) {
  if (!trace || !Array.isArray(trace.heroes) || !Array.isArray(trace.names)) return null;
  const slug = String(hero ?? '').trim().toLowerCase().replace(/^npc_dota_hero_/, '').replace(/[\s-]+/g, '_');
  const seatIndex = trace.heroes.findIndex((h) => h.key === slug);
  if (seatIndex < 0) return null;

  const lang = normalizeUiLang(ctx.lang);
  const match = ctx.match ?? null;
  const gm = gameModeOf(match);
  const mt = classifyMatchType(match);
  const pd = patchForGame(trace.match_id, match);
  const toolCtx = { match, perspective: slug, lang, patchItems: pd.items };

  let ov = null;
  try {
    if (Array.isArray(trace.buildings) && Array.isArray(trace.deaths) && Array.isArray(trace.states)) {
      const r = memoizeReport(trace, 'trace:match_overview', {}, toolCtx, () => matchOverview(trace, {}, toolCtx));
      if (r && !r.error) ov = r;
    }
  } catch { ov = null; }

  let draft = null;
  try {
    if (Array.isArray(trace.states)) {
      const r = memoizeReport(trace, 'draft_report', { hero: slug }, toolCtx, () => draftReport(trace, { hero: slug }, toolCtx));
      if (r && !r.error) draft = r;
    }
  } catch { draft = null; }

  let km = null;
  try {
    if (ov && Array.isArray(trace.deaths)) {
      const r = memoizeReport(trace, 'key_moments', { hero: slug }, { match, perspective: slug }, () => keyMoments(trace, { hero: slug }, { match }));
      if (r && !r.error && r.read === true) km = r;
    }
  } catch { km = null; }

  let itemsRes = null;
  try {
    if (Array.isArray(trace.items) && trace.items[seatIndex]) {
      const r = memoizeReport(trace, 'trace:item_timeline', { hero: slug }, toolCtx, () => itemTimeline(trace, { hero: slug }, toolCtx));
      if (r && !r.error) itemsRes = r;
    }
  } catch { itemsRes = null; }

  // Bracket from match record medals (never guessed when match/medals absent).
  const meHeroId = HEROES_BY_KEY.get(slug)?.id ?? null;
  const mePlayer = match && meHeroId != null ? (match.players ?? []).find((p) => p && p.hero_id === meHeroId) : null;
  const bracketInfo = match ? reviewBracket(match.players ?? [], mePlayer ?? {}) : null;
  const bracket = bracketInfo
    ? {
        key: bracketInfo.key,
        name: BRACKET_LABEL[bracketInfo.key]?.[lang] ?? bracketInfo.key,
        basis: bracketInfo.basis,
      }
    : null;

  // Map inferred lane & 1-5 position per hero from draft_report.
  const laneByHero = new Map();
  const posByHero = new Map();
  if (draft) {
    for (const side of ['my_team', 'enemy']) {
      for (const h of draft.lineups?.[side] ?? []) {
        if (h?.hero) posByHero.set(h.hero, h.inferred_position ?? h.position ?? null);
      }
    }
    for (const l of draft.lanes ?? []) {
      for (const hk of [...(l.my_team ?? []), ...(l.enemy ?? [])]) laneByHero.set(hk, l.lane);
    }
    for (const r of draft.in_no_single_lane ?? []) {
      if (r?.hero && !laneByHero.has(r.hero)) laneByHero.set(r.hero, 'roaming');
    }
  }

  const deathStatsByHero = new Map((ov?.heroes ?? []).map((h) => [h.hero, h]));
  const myTeamId = trace.heroes[seatIndex].team;
  const buildSideLineup = (teamId) => trace.heroes
    .filter((h) => h.team === teamId)
    .map((h) => {
      const d = deathStatsByHero.get(h.key);
      return {
        hero: h.key,
        ...(h.facet != null ? { facet: h.facet } : {}),
        pos: posByHero.has(h.key) ? posByHero.get(h.key) : null,
        lane: laneByHero.has(h.key) ? laneByHero.get(h.key) : null,
        deaths: d ? d.deaths : null,
        deaths_before_10: d ? d.deaths_before_10 : null,
        level: d ? (d.final_level ?? null) : null,
      };
    });

  // Compact building summary from match_overview (counts + first tower lost per side, resolvable building:* refs).
  let buildingsLost = null;
  if (Array.isArray(ov?.buildings)) {
    const myLost = ov.buildings.filter((b) => b.lost_by === 'my_team');
    const enemyLost = ov.buildings.filter((b) => b.lost_by === 'enemy');
    const firstMy = myLost[0] ? { ref: myLost[0].ref, clock: myLost[0].clock } : null;
    const firstEnemy = enemyLost[0] ? { ref: enemyLost[0].ref, clock: enemyLost[0].clock } : null;
    buildingsLost = {
      my_team: myLost.length,
      enemy: enemyLost.length,
      ...(firstMy ? { first_my_team_fallen: firstMy } : {}),
      ...(firstEnemy ? { first_enemy_fallen: firstEnemy } : {}),
    };
  }

  // Count of falling-stretch fights grouped by player presence (counts only — never win-chance %).
  let fallingFightsByMyPart = null;
  if (km?.stretch && Array.isArray(km.stretch.fights)) {
    const counts = { in_it: 0, dead: 0, elsewhere: 0, not_known: 0 };
    for (const f of km.stretch.fights) {
      if (f.me === 'in_it') counts.in_it += 1;
      else if (f.me === 'dead') counts.dead += 1;
      else if (f.me === 'elsewhere') counts.elsewhere += 1;
      else counts.not_known += 1;
    }
    fallingFightsByMyPart = counts;
  }

  // Top 3 fights ranked by keyMoments (no win-chance numbers exposed), backed by exact match_overview fight:N records.
  // On Turbo games where the ranked wp.v1 model is intentionally disabled, rank purely by factual deaths & gold swing.
  const fightByRef = new Map((ov?.fights ?? []).map((f) => [f.ref, f]));
  let topFights = null;
  if (km) {
    topFights = (km.largest_changes ?? [])
      .slice(0, 3)
      .map((x) => {
        const f = fightByRef.get(x.ref);
        if (!f) return null;
        return {
          ref: f.ref,
          from: f.from,
          to: f.to,
          clock: f.clock,
          my_team_deaths: f.my_team_deaths,
          enemy_deaths: f.enemy_deaths,
          lost_fewer_heroes: f.lost_fewer_heroes,
          ...(f.my_team_gold_lead_before != null ? { my_team_gold_lead_before: f.my_team_gold_lead_before } : {}),
          ...(f.my_team_gold_lead_2min_after != null ? { my_team_gold_lead_2min_after: f.my_team_gold_lead_2min_after } : {}),
          me: x.me ?? null,
        };
      })
      .filter(Boolean);
  } else if (mt.standard_benchmarks_apply === false && Array.isArray(ov?.fights) && ov.fights.length > 0) {
    const rawFights = Array.isArray(trace.deaths) ? matchFights(trace) : [];
    const rawByRef = new Map(rawFights.map((rf, idx) => [`fight:${idx + 1}`, rf]));
    const scoreFight = (f) => {
      const deaths = (f.my_team_deaths ?? 0) + (f.enemy_deaths ?? 0);
      const swing = f.my_team_gold_lead_before != null && f.my_team_gold_lead_2min_after != null
        ? Math.abs(f.my_team_gold_lead_2min_after - f.my_team_gold_lead_before)
        : 0;
      return deaths * 2000 + swing;
    };
    topFights = [...ov.fights]
      .sort((a, b) => scoreFight(b) - scoreFight(a) || a.from - b.from)
      .slice(0, 3)
      .map((f) => {
        const rf = rawByRef.get(f.ref);
        let me = null;
        if (rf && Array.isArray(trace.states)) {
          const part = fightParticipation(trace, rf);
          const s = heroStateAt(trace, seatIndex, rf.from);
          me = part.took_part.has(seatIndex) ? 'in_it' : !s.known ? null : !s.alive ? 'dead' : 'elsewhere';
        }
        return {
          ref: f.ref,
          from: f.from,
          to: f.to,
          clock: f.clock,
          my_team_deaths: f.my_team_deaths,
          enemy_deaths: f.enemy_deaths,
          lost_fewer_heroes: f.lost_fewer_heroes,
          ...(f.my_team_gold_lead_before != null ? { my_team_gold_lead_before: f.my_team_gold_lead_before } : {}),
          ...(f.my_team_gold_lead_2min_after != null ? { my_team_gold_lead_2min_after: f.my_team_gold_lead_2min_after } : {}),
          me,
        };
      });
  }

  // Player's killer counts from realDeaths (null when trace.deaths is missing).
  let killedBy = null;
  let myDeathsTotal = null;
  let myDeathsBefore10 = null;
  if (Array.isArray(trace.deaths)) {
    const npcId = trace.names.indexOf(trace.heroes[seatIndex].npc);
    const mine = realDeaths(trace).filter((d) => d[1] === npcId);
    myDeathsTotal = mine.length;
    myDeathsBefore10 = mine.filter((d) => d[0] < 600).length;
    killedBy = {};
    for (const d of mine) {
      const k = trace.heroes.find((h) => h.npc === trace.names[d[2]])?.key ?? trace.names[d[2]] ?? 'unknown';
      killedBy[k] = (killedBy[k] ?? 0) + 1;
    }
  }

  // First 4 finished big items (>= 1800g) from itemTimeline (including consumed upgrades such as Aghanim's Blessing).
  // Keep delivery delay only for meaningful non-stash/non-backpack delays (>= 45 s) so normal 6-slot component assembly is not misread as courier neglect.
  const firstBigItems = itemsRes
    ? (() => {
      const heldRows = (itemsRes.items ?? [])
        .filter((it) => Number(pd.items?.[it.item]?.cost) >= BIG_ITEM_MIN_GOLD)
        .map((it) => ({
          _t: it.first_held.t,
          ref: it.ref,
          item: it.item,
          name: ITEM_NAMES[it.item]?.[lang] ?? pd.items?.[it.item]?.dname ?? it.item,
          first_purchased: it.first_purchased?.clock ?? null,
          first_held: it.first_held.clock,
          ...(typeof it.delivery_delay_seconds === 'number' && it.delivery_delay_seconds >= 45 && !it.seen_in_stash_before_held && !it.seen_in_backpack_before_held
            ? { delivery_delay_seconds: it.delivery_delay_seconds }
            : {}),
        }));
      const heldKeys = new Set(heldRows.map((x) => x.item));
      const consumedRows = (Array.isArray(itemsRes.consumed_upgrades) ? itemsRes.consumed_upgrades : [])
        .filter((c) => !heldKeys.has(c.item) && Number(pd.items?.[c.item]?.cost) >= BIG_ITEM_MIN_GOLD)
        .map((c) => {
          const at = consumedUpgradeTime(c);
          if (!at) return null;
          return {
            _t: at.t,
            ref: c.ref,
            item: c.item,
            name: ITEM_NAMES[c.item]?.[lang] ?? pd.items?.[c.item]?.dname ?? c.item,
            consumed_on_pickup: true,
            ...(c.first_purchased ? { first_purchased: c.first_purchased.clock } : {}),
            ...(c.granted_by_tormentor ? { granted_by_tormentor: c.granted_by_tormentor.clock } : {}),
            ...(c.first_held ? { first_held: c.first_held.clock } : {}),
            ...(c.in_stash_at_end ? { in_stash_at_end: true } : {}),
          };
        })
        .filter(Boolean);
      return [...heldRows, ...consumedRows]
        .sort((a, b) => a._t - b._t)
        .slice(0, 4)
        .map(({ _t: _, ...rest }) => rest);
    })()
    : null;

  // Compact relative economy rank (from match scoreboard when available) so low-GPM cores aren't misread as active highlights.
  let myEconomyRank = null;
  if (mePlayer && Array.isArray(match?.players) && match.players.length >= 10) {
    const validGpm = match.players.filter((p) => p && Number.isFinite(p.gold_per_min));
    if (validGpm.length === match.players.length && Number.isFinite(mePlayer.gold_per_min)) {
      const sameSide = validGpm.filter((p) => (p.player_slot < 128) === (mePlayer.player_slot < 128));
      const rankIn = (arr) => arr.filter((p) => p.gold_per_min > mePlayer.gold_per_min).length + 1;
      myEconomyRank = {
        gpm: mePlayer.gold_per_min,
        team_gpm_rank: rankIn(sameSide),
        match_gpm_rank: rankIn(validGpm),
        ...(Number.isFinite(mePlayer.tower_damage) ? { tower_damage: mePlayer.tower_damage } : {}),
      };
    }
  }

  // Late-game (30:00+) deaths where buyback was off cooldown and post-death liquid gold covered buyback cost yet player did not buy back.
  let lateAffordableNoBuyback = null;
  try {
    if (Array.isArray(trace.deaths) && Array.isArray(trace.buybacks)) {
      const mr = memoizeReport(trace, 'macro_report', { hero: slug }, toolCtx, () => macroReport(trace, { hero: slug }, toolCtx));
      if (mr && !mr.error && Array.isArray(mr.my_late_deaths_after_30_00)) {
        const missed = mr.my_late_deaths_after_30_00
          .filter((d) => d && d.bought_back === false && d.on_buyback_cooldown === false && d.had_liquid_gold_for_buyback === true)
          .slice(0, 3)
          .map((d) => ({
            ref: d.ref,
            clock: d.clock,
            liquid_gold: d.liquid_gold,
            estimated_buyback_cost: d.estimated_buyback_cost,
            respawned: d.respawned,
            seconds_dead: d.seconds_dead,
            ...(d.dead_at_game_end === true ? { dead_at_game_end: true } : {}),
            alive_5s_after_death: d.alive_5s_after_death,
            my_team_buildings_lost: d.my_team_buildings_lost,
            enemy_roshan: d.enemy_roshan,
          }));
        if (missed.length > 0) lateAffordableNoBuyback = missed;
      }
    }
  } catch { lateAffordableNoBuyback = null; }

  // Lanes at 10:00 snapshot from draftReport (compact per-lane gold/deaths only).
  const lanesAt10 = draft?.lanes
    ? draft.lanes.map((l) => ({
        lane: l.lane,
        my_team: l.my_team,
        enemy: l.enemy,
        ...(l.at_10_00 ? { at_10_00: l.at_10_00 } : {}),
      }))
    : null;

  const dataPatch = {
    name: pd.name,
    ...(pd.hotfix ? { hotfix: pd.hotfix } : {}),
    exact: pd.exact,
    ...(pd.how ? { known_from: pd.how } : {}),
    ...(pd.exact ? {} : { reason: pd.reason ?? 'patch_not_established' }),
  };

  const gaps = [
    ...(gm.is_turbo === true ? [{ topic: 'game_mode', reason: 'turbo_mode_accelerated_economy_xp_couriers_and_towers_standard_benchmarks_do_not_apply' }] : []),
    ...(mt.match_type === 'custom' ? [{ topic: 'game_mode', reason: 'custom_mode_rules_differ_standard_benchmarks_do_not_apply' }] : []),
    ...(mt.match_type === 'pve' ? [{ topic: 'game_mode', reason: 'pve_or_bot_match_standard_benchmarks_do_not_apply' }] : []),
    ...(gm.game_mode == null ? [{ topic: 'game_mode', reason: 'game_mode_not_in_match_record' }] : []),
    ...(!pd.exact ? [{ topic: 'data_patch', reason: pd.reason ?? 'patch_not_established' }] : []),
    ...(!ov ? [{ topic: 'match_overview', reason: 'trace_missing_overview_arrays' }] : (ov.gaps ?? []).filter((g) => g.topic === 'gold_advantage')),
    ...(!bracket ? [{ topic: 'rank_bracket', reason: match ? 'too_few_public_medals_in_this_match' : 'no_match_data_for_this_game' }] : []),
    ...(!itemsRes ? [{ topic: 'player_items', reason: 'no_items_in_trace' }] : !Array.isArray(trace.purchases) ? [{ topic: 'item_purchases', reason: 'no_purchases_in_trace' }] : []),
  ];

  return {
    ...(ov ? { ref: 'overview', ref_scope: 'summary' } : {}),
    match_id: trace.match_id ?? null,
    player_hero: slug,
    game_mode: gm.game_mode,
    ...(mt.lobby_type != null ? { lobby_type: mt.lobby_type } : {}),
    ...(mt.match_type !== 'unknown' ? { match_type: mt.match_type } : {}),
    ...(mt.standard_benchmarks_apply === false ? { standard_benchmarks_apply: false } : {}),
    is_turbo: gm.is_turbo,
    result: ov?.result ?? null,
    duration: ov?.duration ?? null,
    data_patch: dataPatch,
    bracket,
    lineups: {
      my_team: buildSideLineup(myTeamId),
      enemy: buildSideLineup(myTeamId === 2 ? 3 : 2),
    },
    lanes_at_10: lanesAt10,
    ...(buildingsLost ? { buildings_lost: buildingsLost } : {}),
    fights_total: ov?.fights_total ?? null,
    fights_tally: ov?.fights_tally ?? null,
    ...(ov?.gold_lead_source ? { gold_lead_source: ov.gold_lead_source } : {}),
    ...(ov && 'turning_fight' in ov ? { turning_fight: ov.turning_fight } : {}),
    ...(ov && 'lanes' in ov ? { lanes_lost_indicator: ov.lanes } : {}),
    top_fights: topFights,
    falling_stretch: km?.stretch
      ? { from: km.stretch.from, to: km.stretch.to, fights: (km.stretch.fights ?? []).map((f) => ({ ref: f.ref, clock: f.clock, me: f.me })) }
      : null,
    ...(fallingFightsByMyPart ? { falling_fights_by_my_part: fallingFightsByMyPart } : {}),
    my_deaths_total: myDeathsTotal,
    my_deaths_before_10: myDeathsBefore10,
    killed_by: killedBy,
    first_big_items: firstBigItems,
    ...(myEconomyRank ? { my_economy_rank: myEconomyRank } : {}),
    ...(lateAffordableNoBuyback ? { late_deaths_affordable_no_buyback: lateAffordableNoBuyback } : {}),
    gaps,
  };
}
