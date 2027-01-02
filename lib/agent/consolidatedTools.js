/**
 * Consolidated, slim-schema tool registry (`AGENT_TOOLS`) for the review and chat agents.
 *
 * Cuts the LLM-facing tool surface from 33 fragmented tools (~34 KB of tool schemas per step)
 * down to 23 high-cohesion tools (~9 KB per step) while keeping 100% of underlying trace/knowledge
 * functions, `ref` formats, and `evidence.js` resolution backward-compatible.
 */
import { TRACE_TOOLS, consumedUpgradeTime, itemTimeline, runTraceTool, tempoReport } from '../../packages/review-engine/src/trace/index.js';
import { missingTempoLog } from '../../packages/review-engine/src/trace/tools/timeline.js';
import { KNOWLEDGE_TOOLS, heroAbilities, laneReport, lineupTiming, proItemChoices } from './knowledgeTools.js';
import { lookupCases } from './study/lookup.js';
import { laneExamples } from './study/lanes.js';
import { lazyDataJson } from '../data/jsonLoader.js';
import { draftReport } from './draftReport.js';
import { farmReport } from './farmReport.js';
import { windowReport } from './windowReport.js';
import { buildCheck, powerSpikes } from './situationTools.js';
import { itemImpact } from './itemImpact.js';
import { fightReport, gameState } from './fightReport.js';
import { siegeReport } from './siegeReport.js';
import { roshanReport } from './roshanReport.js';
import { wardReport } from './wardReport.js';
import { macroReport } from './macroReport.js';
import { saveReport } from './saveReport.js';
import { decisionPoints } from './decisionPoints.js';
import { skillBuild } from './skillBuild.js';
import { combatLog, compareHeroes, heroTrack } from './replayQuery.js';
import { resolveRef } from './evidence.js';
import { checkupForHero, loadDefaultBenchmarks } from './benchmarks.js';
import { ECONOMY_REF, economyOverview } from './economyOverview.js';
import { fightOverview } from './fightOverview.js';
import { siegeOverview } from './siegeOverview.js';
import { decisionOverview } from './decisionOverview.js';
import { attachDeathCastConstraints, deathOverview } from './deathOverview.js';
import { patchForGame } from './patchData.js';
import { PATCH_DATA_KINDS, heroInfo, heroMatchup, itemInfo, itemsInfo, patchChanges } from './referenceTools.js';
import { mechanicsLookup } from './wikiLookup.js';
import { WEB_SEARCH_TOOL } from './webSearch.js';
import { unwrapConsolidatedSource } from './review/factEnvelope.js';
import { REPLAY_RECORD_REF } from './refRegistry.js';
import { memoizeReport } from './reportMemo.js';

export { REPLAY_RECORD_REF, unwrapConsolidatedSource };

const HERO = { type: 'string' };
const ANY_HERO = { type: 'string' };
const TIME = { type: ['number', 'string'] };
const LOG_KINDS = ['cast', 'item_use', 'death', 'purchase', 'damage', 'heal', 'effect', 'building', 'creep_kill', 'gold', 'xp', 'smoke', 'rune', 'buyback', 'glyph', 'scan', 'roshan_kill', 'tormentor_kill'];

function resolveCompareHero(trace, rawCompare, perspectiveHero) {
  if (typeof rawCompare !== 'string' || !rawCompare.trim() || !Array.isArray(trace?.heroes)) return null;
  const slug = rawCompare.trim().toLowerCase().replace(/^npc_dota_hero_/, '').replace(/[\s-]+/g, '_');
  const seat = trace.heroes.find((h) => h.key === slug);
  if (!seat) return { error: 'unknown_compare_hero', requested: rawCompare.trim() };
  const mySeat = trace.heroes.find((h) => h.key === perspectiveHero) ?? null;
  const side = seat.key === perspectiveHero ? 'me' : mySeat ? (seat.team === mySeat.team ? 'ally' : 'enemy') : null;
  return { hero: seat.key, side };
}

function compactCompareEconomy(trace, cmp, ctx) {
  const cmpCtx = { ...ctx, perspective: cmp.hero };
  const f = memoizeReport(trace, 'farm_report', { hero: cmp.hero }, cmpCtx, () => farmReport(trace, { hero: cmp.hero }, cmpCtx));
  if (!f || f.error) return null;
  const it = Array.isArray(trace.items)
    ? memoizeReport(trace, 'trace:item_timeline', { hero: cmp.hero }, cmpCtx, () => itemTimeline(trace, { hero: cmp.hero }, cmpCtx))
    : null;
  const patchItems = ctx.patchItems ?? patchForGame(trace.match_id, ctx.match)?.items ?? null;
  const bigItems = it && !it.error && Array.isArray(it.items) && patchItems
    ? (() => {
      const heldRows = it.items
        .filter((x) => Number(patchItems[x.item]?.cost ?? 0) >= 1800)
        .map((x) => ({
          ...(x.ref ? { ref: x.ref } : {}),
          item: x.item,
          first_held: x.first_held?.clock ?? null,
          ...(typeof x.first_held?.t === 'number' ? { t: x.first_held.t } : {}),
        }));
      const heldKeys = new Set(heldRows.map((x) => x.item));
      const consumedRows = (Array.isArray(it.consumed_upgrades) ? it.consumed_upgrades : [])
        .filter((c) => !heldKeys.has(c.item) && !c.in_stash_at_end && Number(patchItems[c.item]?.cost ?? 0) >= 1800)
        .map((c) => {
          const at = consumedUpgradeTime(c);
          if (!at) return null;
          return {
            ...(c.ref ? { ref: c.ref } : {}),
            item: c.item,
            consumed_on_pickup: true,
            ...(c.first_purchased ? { first_purchased: c.first_purchased.clock } : {}),
            ...(c.granted_by_tormentor ? { granted_by_tormentor: c.granted_by_tormentor.clock } : {}),
            ...(c.first_held ? { first_held: c.first_held.clock } : {}),
            t: at.t,
          };
        })
        .filter(Boolean);
      return [...heldRows, ...consumedRows]
        .sort((a, b) => (a.t ?? Infinity) - (b.t ?? Infinity))
        .slice(0, 5);
    })()
    : null;
  return {
    ref: f.ref,
    ref_scope: 'summary',
    hero: cmp.hero,
    ...(cmp.side ? { side: cmp.side } : {}),
    money: f.money ?? null,
    stretches: Array.isArray(f.stretches)
      ? f.stretches.slice(0, 6).map((s) => ({
          ...(s.ref ? { ref: s.ref } : {}),
          clock: s.clock,
          gained: s.gained && Object.hasOwn(s.gained, cmp.hero) ? s.gained[cmp.hero] : null,
        }))
      : null,
    idle_after_10_s: f.my_idle_stretches_after_10_00?.total_seconds ?? null,
    first_big_items: bigItems,
  };
}

function compactCompareFights(trace, cmp, ctx) {
  const cmpCtx = { ...ctx, perspective: cmp.hero };
  const full = memoizeReport(trace, 'fight_report', { hero: cmp.hero }, cmpCtx, () => fightReport(trace, { hero: cmp.hero }, cmpCtx));
  if (!full || full.error) return null;
  return {
    ref: full.ref,
    ref_scope: 'summary',
    hero: cmp.hero,
    ...(cmp.side ? { side: cmp.side } : {}),
    fights_total: full.fights_total ?? null,
    fights_joined: full.fights_i_took_part_in ?? null,
    fights_survived: full.fights_i_survived ?? null,
    deaths_in_fights: full.my_deaths_in_fights ?? null,
    fights_team_lost_fewer: full.fights_my_team_lost_fewer ?? null,
    fights_enemy_lost_fewer: full.fights_enemy_lost_fewer ?? null,
  };
}

function draftAndTiming(trace, args = {}, ctx = {}) {
  const draft = memoizeReport(trace, 'draft_report', { hero: args.hero }, ctx, () => draftReport(trace, { hero: args.hero }, ctx));
  if (draft?.error) return draft;
  const timing = memoizeReport(trace, 'lineup_timing', {}, ctx, () => lineupTiming(trace, {}, ctx));
  return { hero: draft.hero, draft, lineup_timing: timing };
}

// Progressive (#537): without `ref`, every section's summary and its child records as rows; with it, that record in full.
function economyAndTempo(trace, args = {}, ctx = {}) {
  if (args.ref != null) {
    if (typeof args.ref !== 'string' || !ECONOMY_REF.test(args.ref)) return { error: 'unknown_ref', ref: args.ref ?? null, refs: 'farm:<hero>:<n>, farm:<hero>:w<n>, farm:<hero>:b<n>, farm:<hero>:i<n>, window:<hero>:<n>, phase:<hero>:<n>' };
    const missing = missingTempoLog(trace, args.ref.startsWith('phase:'));
    if (missing) return missing;
    const got = resolveRef(trace, args.ref, { hero: ctx.perspective ?? args.hero, lang: ctx.lang ?? 'en', match: ctx.match ?? null, includeGaps: true });
    return got?.record ? { ...got.record, ...(got.gaps?.length ? { gaps: got.gaps } : {}) } : { error: 'unknown_ref', ref: args.ref };
  }
  const ov = economyOverview(economyAndTempoFull(trace, args, ctx), args.hero);
  if (!ov || ov.error || !args.compare_hero) return ov;
  const cmp = resolveCompareHero(trace, args.compare_hero, ctx.perspective ?? args.hero);
  if (!cmp) return ov;
  if (cmp.error) return { ...ov, gaps: [...(ov.gaps ?? []), { topic: 'compare_hero', reason: cmp.error }] };
  const compared = compactCompareEconomy(trace, cmp, ctx);
  return compared ? { ...ov, compare_hero: compared } : ov;
}

function compactCheckupBenchmark(cb) {
  if (!cb || cb.error || cb.standard_benchmarks_apply === false) return null;
  const compared = (Array.isArray(cb.metrics) ? cb.metrics : [])
    .filter((m) => m?.value != null && m?.benchmark != null)
    .map((m) => ({
      metric: m.key,
      value: m.value,
      band: m.band,
      p25: m.benchmark.p25,
      p50: m.benchmark.p50,
      p75: m.benchmark.p75,
      n: m.benchmark.n,
    }));
  const stratz = cb.player_item_timings_vs_stratz ?? null;
  const ref = cb.item_median_ref ?? null;
  if (!compared.length && !stratz && !ref) return null;
  const compactRef = !stratz && ref
    ? {
        cohort: `${ref.hero}:pos${ref.position}`,
        games: ref.games,
        window: ref.window,
        key_item_medians: (ref.key_item_medians ?? []).slice(0, 5).map((x) => ({
          item: x.item,
          buys: x.buys,
          ...(Number.isInteger(x.median_minute) ? { median_minute: x.median_minute } : {}),
          ...(Array.isArray(x.median_minute_range) ? { median_minute_range: x.median_minute_range } : {}),
        })),
      }
    : null;
  return {
    ref: cb.ref,
    ...(cb.cohort_key ? { cohort_key: cb.cohort_key } : {}),
    ...(compared.length ? { cohort_scope: cb.cohort_scope ?? 'hero_position' } : {}),
    patch: cb.benchmark_source?.patch ?? stratz?.patch ?? null,
    source: cb.benchmark_source?.source ?? stratz?.source ?? null,
    ...(compared.length ? { metrics: compared } : {}),
    ...(stratz ? { player_item_timings_vs_stratz: stratz } : {}),
    ...(compactRef ? { item_median_ref: compactRef } : {}),
  };
}

function economyAndTempoFull(trace, args = {}, ctx = {}) {
  const all = ['farm', 'windows', 'tempo'];
  const requested = Array.isArray(args.sections) && args.sections.length
    ? args.sections.filter((s) => all.includes(s))
    : all;
  const pick = requested.length ? requested : all;
  const missing = missingTempoLog(trace, pick.includes('tempo'));
  if (missing) return missing;
  const out = { hero: args.hero };
  if (pick.includes('farm')) {
    const f = memoizeReport(trace, 'farm_report', { hero: args.hero }, ctx, () => farmReport(trace, { hero: args.hero }, ctx));
    if (f?.error) return f;
    out.farm = f;
    const benchTable = ctx.benchmarkTable ?? loadDefaultBenchmarks();
    const hasBenchCohorts = Boolean(
      benchTable && (
        Object.keys(benchTable.cohorts ?? {}).length > 0
        || Object.keys(benchTable.role_bracket_cohorts ?? {}).length > 0
        || Object.keys(benchTable.item_median_refs ?? {}).length > 0
      ),
    );
    const cb = hasBenchCohorts ? compactCheckupBenchmark(memoizeReport(trace, 'checkup_benchmark', { hero: args.hero }, ctx, () => checkupForHero(trace, { hero: args.hero }, ctx))) : null;
    if (cb) out.checkup_benchmark = cb;
  }
  if (pick.includes('windows')) {
    const w = memoizeReport(trace, 'window_report', { hero: args.hero }, ctx, () => windowReport(trace, { hero: args.hero }, ctx));
    if (w?.error) return w;
    out.windows = w;
  }
  if (pick.includes('tempo')) {
    const t = memoizeReport(trace, 'trace:tempo_report', { hero: args.hero }, ctx, () => tempoReport(trace, { hero: args.hero }, ctx));
    if (t?.error) return t;
    out.tempo = t;
  }
  return out;
}

function slimProItemsForFull(pro, build) {
  if (!pro || pro.error) return null;
  const coveredKillers = new Set(
    (Array.isArray(build?.answers_to_top_killers) ? build.answers_to_top_killers : [])
      .filter((k) => Array.isArray(k?.pro_items_against_this_killer) && k.pro_items_against_this_killer.length > 0)
      .map((k) => k.killer),
  );
  const against = Array.isArray(pro.built_more_against_these_enemies)
    ? pro.built_more_against_these_enemies.filter((x) => !coveredKillers.has(x?.enemy))
    : [];
  const buildGapTopics = new Set((Array.isArray(build?.gaps) ? build.gaps : []).map((g) => g?.topic).filter(Boolean));
  const extraGaps = Array.isArray(pro.gaps) ? pro.gaps.filter((g) => !buildGapTopics.has(g?.topic)) : [];
  return {
    ref: pro.ref,
    hero: pro.hero,
    data_patch: pro.data_patch,
    ...(!build?.most_built_by_pros_on_this_hero && pro.mid_game_items ? { mid_game_items: pro.mid_game_items } : {}),
    ...(pro.mid_game_items_in_the_patch_before ? { mid_game_items_in_the_patch_before: pro.mid_game_items_in_the_patch_before } : {}),
    ...(!build?.most_built_in_this_bracket && pro.public_items_in_this_bracket ? { public_items_in_this_bracket: pro.public_items_in_this_bracket } : {}),
    built_more_against_these_enemies: against,
    ...(against.length && pro.against_source ? { against_source: pro.against_source } : {}),
    ...(extraGaps.length ? { gaps: extraGaps } : {}),
  };
}

/** Collect recursive recipe components of `itemKey` in `patchItems` (depth-capped to avoid cycles). */
function recipeComponentsOf(itemKey, patchItems, depth = 0, acc = new Set()) {
  if (!patchItems || depth > 4) return acc;
  const comps = patchItems[itemKey]?.components;
  if (!Array.isArray(comps)) return acc;
  for (const c of comps) {
    if (typeof c !== 'string' || !c || acc.has(c)) continue;
    acc.add(c);
    recipeComponentsOf(c, patchItems, depth + 1, acc);
  }
  return acc;
}

function slimTimelineForFull(items, patchItems = null) {
  if (!items || items.error) return null;
  const list = Array.isArray(items.items) ? items.items : [];
  // Detect recipe components held temporarily (or parked in stash/backpack) before upgrading into a composite item
  // so routine 6-slot stash/backpack assembly is never confused with forgetting to deliver a finished core item.
  const composites = patchItems
    ? list
      .filter((y) => Array.isArray(patchItems[y.item]?.components) && patchItems[y.item].components.length > 0 && Number.isFinite(y.first_held?.t))
      .map((y) => ({ item: y.item, t: y.first_held.t, comps: recipeComponentsOf(y.item, patchItems) }))
    : [];
  const componentTargetOf = (x) => {
    if (x.held_at_end || !composites.length) return null;
    const endT = Number.isFinite(x.last_held?.t) ? x.last_held.t : null;
    const buyT = Number.isFinite(x.first_purchased?.t) ? x.first_purchased.t : (Number.isFinite(x.first_held?.t) ? x.first_held.t : null);
    for (const c of composites) {
      if (!c.comps.has(x.item)) continue;
      if (endT != null && c.t >= endT - 3 && c.t <= endT + 15) return c.item;
      if (buyT != null && c.t >= buyT && endT != null && Math.abs(c.t - endT) <= 15) return c.item;
    }
    return null;
  };
  const keepFullTimelineItem = (x, compFor) => {
    if (x.consumed_on_pickup) return true;
    const cost = patchItems ? Number(patchItems[x.item]?.cost ?? 0) : 0;
    if (!patchItems || cost >= 1200) return true;
    const parentCost = compFor && patchItems ? Number(patchItems[compFor]?.cost ?? 0) : 0;
    if (parentCost >= 1800 && cost >= 800 && (x.seen_in_stash_before_held || x.seen_in_backpack_before_held || (typeof x.delivery_delay_seconds === 'number' && x.delivery_delay_seconds >= 30))) {
      return true;
    }
    if (typeof x.delivery_delay_seconds === 'number' && x.delivery_delay_seconds >= 90 && (x.first_held?.t ?? 0) >= 600) {
      return true;
    }
    return false;
  };
  const projected = [];
  let omittedSmall = 0;
  for (const x of list) {
    const compFor = componentTargetOf(x);
    if (list.length > 15 && !keepFullTimelineItem(x, compFor)) {
      omittedSmall += 1;
      continue;
    }
    const samePurchase = Boolean(
      x.first_purchased
      && x.first_held
      && x.first_purchased.clock === x.first_held.clock
      && !(x.delivery_delay_seconds != null && x.delivery_delay_seconds > 0),
    );
    projected.push({
      ref: x.ref,
      item: x.item,
      first_held: x.first_held?.clock ?? x.first_held,
      ...(x.first_purchased != null && !samePurchase ? { first_purchased: x.first_purchased?.clock ?? x.first_purchased } : {}),
      ...(x.delivery_delay_seconds != null && x.delivery_delay_seconds > 0 ? { delivery_delay_seconds: x.delivery_delay_seconds } : {}),
      ...(x.seen_in_stash_before_held ? { seen_in_stash_before_held: true } : {}),
      ...(x.seen_in_backpack_before_held ? { seen_in_backpack_before_held: true } : {}),
      ...(compFor ? { component_for: compFor } : {}),
      ...(x.held_at_end ? { held_at_end: true } : !compFor && x.last_held ? { last_held: x.last_held?.clock ?? x.last_held } : {}),
      ...(x.consumed_on_pickup ? { consumed_on_pickup: true } : {}),
    });
  }
  return {
    hero: items.hero,
    ...(items.side ? { side: items.side } : {}),
    items: projected,
    ...(omittedSmall > 0
      ? {
          truncated_list: { field: 'items', kept: projected.length, total: list.length },
          full_timeline_hint: 'item_analysis { hero, mode: "timeline" }',
        }
      : {}),
    // Upgrades used up on pickup (Aghanim's Shard) never sit in a slot: the purchase log is all that shows them (#707).
    ...(items.consumed_upgrades !== undefined ? { consumed_upgrades: items.consumed_upgrades } : {}),
  };
}

const itemNames = lazyDataJson('reference/data/names.json', { pick: 'items' });

// Keep the localized name beside the item that actually arrived. Looking at
// an upgrade or a build suggestion elsewhere can misname a component.
function labelDeliveries(timeline, lang) {
  if (!Array.isArray(timeline?.items)) return timeline;
  return { ...timeline, items: timeline.items.map(row => {
    const names = itemNames[row.item];
    const name = names?.[lang] ?? names?.en;
    return typeof name === 'string' ? { ...row, name } : row;
  }) };
}

function itemAnalysis(trace, args = {}, ctx = {}) {
  const mode = args.mode === 'pro_items' || args.mode === 'timeline' || args.mode === 'killer_detail' || args.mode === 'item_impact' ? args.mode : 'full';
  if (mode === 'pro_items') return memoizeReport(trace, 'pro_items', { hero: args.hero }, ctx, () => proItemChoices(trace, { hero: args.hero }, ctx));
  if (mode === 'timeline') return labelDeliveries(memoizeReport(trace, 'trace:item_timeline', { hero: args.hero }, ctx, () => itemTimeline(trace, { hero: args.hero }, ctx)), ctx.lang);
  if (mode === 'item_impact') return memoizeReport(trace, 'item_impact', { hero: args.hero }, ctx, () => itemImpact(trace, { hero: args.hero }, ctx));
  if (mode === 'killer_detail') {
    const kdArgs = { hero: args.hero, detail: 'full', ...(args.killer ? { killer: args.killer } : {}) };
    return memoizeReport(trace, 'build_check', kdArgs, ctx, () => buildCheck(trace, kdArgs, ctx));
  }
  const build = memoizeReport(trace, 'build_check', { hero: args.hero, detail: 'brief' }, ctx, () => buildCheck(trace, { hero: args.hero, detail: 'brief' }, ctx));
  if (build?.error) return build;
  const items = slimTimelineForFull(memoizeReport(trace, 'trace:item_timeline', { hero: args.hero }, ctx, () => itemTimeline(trace, { hero: args.hero }, ctx)), ctx.patchItems ?? null);
  const pro = slimProItemsForFull(memoizeReport(trace, 'pro_items', { hero: args.hero }, ctx, () => proItemChoices(trace, { hero: args.hero }, ctx)), build);
  return {
    hero: build.hero,
    build,
    ...(pro ? { pro_items: pro } : {}),
    ...(items ? { item_timeline: labelDeliveries(items, ctx.lang) } : {}),
    ...(items?.truncated_list ? { truncated_list: { ...items.truncated_list, field: `item_timeline.${items.truncated_list.field}` } } : {}),
  };
}

/** Max individual casts listed by `ability_audit` before prioritizing high-signal casts so spammable spells stay < 40 KB. */
export const MAX_CASTS_LISTED = 40;

function castPriorityScore(c) {
  let score = 0;
  if (Array.isArray(c?.deaths_within_12s) && c.deaths_within_12s.length > 0) score += 8 + c.deaths_within_12s.length;
  if (c?.target_spell_immune === true) score += 6;
  if ((c?.target_stunned_seconds ?? 0) > 0 || Boolean(c?.target_controlled)) score += 4;
  if (Array.isArray(c?.enemy_heroes_damaged_within_15s) && c.enemy_heroes_damaged_within_15s.length > 0) {
    score += 3 + c.enemy_heroes_damaged_within_15s.length;
  }
  if (Array.isArray(c?.enemies_within_1300) && c.enemies_within_1300.length > 0) {
    score += 2 + Math.min(5, c.enemies_within_1300.length);
  }
  if (Array.isArray(c?.richer_enemies_within_1300) && c.richer_enemies_within_1300.length > 0) {
    score += 2;
  }
  if (typeof c?.target === 'string' && c.target && c.target !== 'other') score += 1;
  return score;
}

/**
 * Cap the listed `casts` array on an `ability_audit` result while keeping every summary total exact.
 * Prioritizes casts with deaths, spell-immune targets, control/stuns, hero damage, or nearby enemies,
 * preserving chronological order in the returned slice and attaching a `replay_query` drill-down hint.
 */
export function capAbilityAuditCasts(res, max = MAX_CASTS_LISTED) {
  if (!res || typeof res !== 'object' || !Array.isArray(res.casts) || res.casts.length <= max) return res;
  const total = res.casts_truncated?.total ?? res.casts.length;
  const ranked = res.casts
    .map((cast, idx) => ({ cast, idx, score: castPriorityScore(cast) }))
    .sort((a, b) => b.score - a.score || b.idx - a.idx)
    .slice(0, max)
    .sort((a, b) => a.idx - b.idx)
    .map((x) => x.cast);
  return {
    ...res,
    casts: ranked,
    casts_truncated: { listed: ranked.length, total, omitted: total - ranked.length },
    open_one_in_full: 'Call replay_query { mode: "ref", ref: "cast:<hero>:<ability>:<n>" } to open any omitted cast in full.',
  };
}

function parsePositiveInt(raw) {
  return typeof raw === 'number'
    ? raw
    : typeof raw === 'string' && /^\d+$/.test(raw.trim())
      ? Number(raw.trim())
      : NaN;
}

// Progressive (#537): without `fight`, summary + brief rows; with `fight`, that fight in full.
function fightReportProgressive(trace, args = {}, ctx = {}) {
  const full = memoizeReport(trace, 'fight_report', { hero: args.hero }, ctx, () => fightReport(trace, { hero: args.hero }, ctx));
  if (!full || full.error) return full;
  if (args.fight == null) {
    const ov = fightOverview(full);
    if (!args.compare_hero) return ov;
    const cmp = resolveCompareHero(trace, args.compare_hero, ctx.perspective ?? args.hero);
    if (!cmp) return ov;
    if (cmp.error) return { ...ov, gaps: [...(ov.gaps ?? []), { topic: 'compare_hero', reason: cmp.error }] };
    const compared = compactCompareFights(trace, cmp, ctx);
    return compared ? { ...ov, compare_hero: compared } : ov;
  }
  const n = parsePositiveInt(args.fight);
  if (!Number.isInteger(n) || n < 1 || n > full.fights.length) {
    return { error: 'unknown_fight', fight: args.fight, fights_total: full.fights.length };
  }
  return {
    ref: full.ref,
    ref_scope: 'summary',
    hero: full.hero,
    fights_total: full.fights_total,
    fight: full.fights[n - 1],
    gaps: full.gaps,
  };
}

// Progressive (#537): without `push`, summary + brief rows; with `push`, that push in full.
function siegeReportProgressive(trace, args = {}) {
  const full = memoizeReport(trace, 'siege_report', { hero: args.hero }, { perspective: args.hero }, () => siegeReport(trace, { hero: args.hero }));
  if (!full || full.error) return full;
  if (args.push == null) return siegeOverview(full);
  const n = parsePositiveInt(args.push);
  if (!Number.isInteger(n) || n < 1 || n > full.pushes.length) {
    return { error: 'unknown_push', push: args.push, pushes_total: full.pushes.length };
  }
  return {
    ref: full.ref,
    ref_scope: 'summary',
    hero: full.hero,
    pushes_total: full.pushes.length,
    push: full.pushes[n - 1],
    gaps: full.gaps,
  };
}

// Progressive (#537): without `index`, summary + brief rows; with `index`, that point in full.
function decisionPointsProgressive(trace, args = {}, ctx = {}) {
  const full = memoizeReport(trace, 'decision_points', { hero: args.hero }, ctx, () => decisionPoints(trace, { hero: args.hero }, ctx));
  if (!full || full.error) return full;
  if (args.index == null) return decisionOverview(full);
  const n = parsePositiveInt(args.index);
  if (!Number.isInteger(n) || n < 1 || n > full.points.length) {
    return { error: 'unknown_point', index: args.index, points_total: full.points.length };
  }
  return {
    ref: full.ref,
    ref_scope: 'summary',
    hero: full.hero,
    points_total: full.points.length,
    point: full.points[n - 1],
    gaps: full.gaps,
  };
}

function replayQuery(trace, args = {}, ctx = {}) {
  if (args.mode === 'ref') {
    const ref = typeof args.ref === 'string' ? args.ref.trim() : '';
    if (!ref || !REPLAY_RECORD_REF.test(ref)) {
      return { error: 'unknown_ref', ref: args.ref ?? null };
    }
    const got = resolveRef(trace, ref, { hero: ctx.perspective ?? args.hero, lang: ctx.lang ?? 'en', match: ctx.match ?? null, includeGaps: true });
    return got?.record ? { ...got.record, ...(got.gaps?.length ? { gaps: got.gaps } : {}) } : { error: 'unknown_ref', ref };
  }
  if (args.mode === 'compare' || args.mode === 'distance') return compareHeroes(trace, args, ctx);
  if (args.mode === 'track') {
    if (!args.hero) return { error: 'hero_required_for_track' };
    return heroTrack(trace, { hero: args.hero, from: args.from, to: args.to }, ctx);
  }
  if (args.mode === 'log') {
    return combatLog(trace, { from: args.from, to: args.to, ...(args.hero ? { hero: args.hero } : {}), ...(Array.isArray(args.kinds) ? { kinds: args.kinds } : {}) }, ctx);
  }
  return { error: 'invalid_mode', modes: ['log', 'track', 'ref', 'compare', 'distance'] };
}

function matchPatchData(trace, args = {}, ctx = {}) {
  switch (args.kind) {
    case 'abilities':
      return heroAbilities(trace, { hero: args.hero }, ctx);
    case 'item':
    case 'items':
      if (!args.item && Array.isArray(args.items) && args.items.length) return itemsInfo(args.items, (item) => itemInfo(trace, { item }, ctx));
      return itemInfo(trace, { item: args.item }, ctx);
    case 'hero':
      return heroInfo(trace, { hero: args.hero }, ctx);
    case 'patch':
      return patchChanges(trace, { ...(args.hero != null ? { hero: args.hero } : {}), ...(args.item != null ? { item: args.item } : {}) }, ctx);
    default:
      return { error: 'invalid_kind', kinds: PATCH_DATA_KINDS };
  }
}

function matchBaselines(trace, args = {}, ctx = {}) {
  const kind = args.kind == null || args.kind === '' ? 'matchup' : args.kind;
  switch (kind) {
    case 'matchup':
      return heroMatchup(trace, { hero: args.hero, against: args.against }, ctx);
    case 'pro_items':
      return proItemChoices(trace, { hero: args.hero }, ctx);
    case 'situations':
      return lookupCases(trace, { hero:args.hero, at:args.at, after:args.after }, ctx);
    case 'lane_examples':
      return laneExamples(trace,args,ctx);
    default:
      return { error: 'invalid_kind', kinds: ['matchup', 'pro_items', 'situations', 'lane_examples'] };
  }
}

/**
 * The 23 tools exposed to the review and chat agents (compact schemas, each description <= 300 chars).
 * `match_overview` and `key_moments` are retired from the LLM surface because their match-level
 * orientation, top fights, turning fight, lanes-lost indicator, and falling stretch are pre-injected
 * in `match_brief` (while `runAgentLookup` and `evidence.js` preserve full backward compatibility).
 */
export const AGENT_TOOLS = [
  {
    name: 'draft_and_timing',
    description: 'Draft+scaling (`draft:<hero>`, `lineup_timing`): roles/abilities, `team_structure`, `match_kb_interactions`, lanes, length curves.',
    input_schema: { type: 'object', properties: { hero: HERO }, required: ['hero'], additionalProperties: false },
    run: draftAndTiming,
  },
  {
    name: 'lane_report',
    description: '0–10m lane (`lane:<hero>`): 5:00/10:00 CS/gold/XP, deaths, visits, roams, harass, regen, neutrals.',
    input_schema: { type: 'object', properties: { hero: HERO }, required: ['hero'], additionalProperties: false },
    run: laneReport,
  },
  {
    name: 'economy_and_tempo',
    description: 'Farm/windows/tempo (`farm/window/tempo:<hero>`): rows; `ref` opens; opt `compare_hero`.',
    input_schema: {
      type: 'object',
      properties: {
        hero: HERO,
        sections: { type: 'array', items: { type: 'string', enum: ['farm', 'windows', 'tempo'] } },
        ref: { type: 'string' },
        compare_hero: HERO,
      },
      required: ['hero'],
      additionalProperties: false,
    },
    run: economyAndTempo,
  },
  {
    name: 'item_analysis',
    description: 'Builds (`build/pro_items/item_impact:<hero>`,`item:*`): `item_impact`,`killer_detail`,`timeline`.',
    input_schema: {
      type: 'object',
      properties: {
        hero: HERO,
        mode: { type: 'string', enum: ['full', 'pro_items', 'killer_detail', 'item_impact', 'timeline'] },
        killer: { type: 'string' },
      },
      required: ['hero'],
      additionalProperties: false,
    },
    run: itemAnalysis,
  },
  {
    name: 'power_spikes',
    description: 'Spikes (`spikes:<hero>`): Lv 6/12/18, big items, enemy kills before/after items.',
    input_schema: { type: 'object', properties: { hero: HERO }, required: ['hero'], additionalProperties: false },
    run: powerSpikes,
  },
  {
    name: 'fight_report',
    description: 'Fights (`fights:<hero>`): brief `fights:<hero>:<n>`; `fight` opens; opt `compare_hero`.',
    input_schema: {
      type: 'object',
      properties: {
        hero: HERO,
        fight: { type: 'integer', minimum: 1 },
        compare_hero: HERO,
      },
      required: ['hero'],
      additionalProperties: false,
    },
    run: fightReportProgressive,
  },
  {
    name: 'fight_timeline',
    description: '1s window (`timeline:<from>-<to>`, <=180s): pos, casts, items, BKB, deaths, buildings, damage.',
    input_schema: { type: 'object', properties: { from: TIME, to: TIME }, required: ['from', 'to'], additionalProperties: false },
    run: (trace, args, ctx) => runTraceTool(trace, 'fight_timeline', args, ctx),
  },
  {
    name: 'game_state',
    description: '1s 10-hero state (`state:<hero>:<sec>`): alive, place, `doing`, Lv/HP%, ult/BKB/TP, gold lead.',
    input_schema: { type: 'object', properties: { hero: HERO, at: TIME }, required: ['hero', 'at'], additionalProperties: false },
    run: gameState,
  },
  {
    name: 'death_context',
    description: 'Deaths (`deaths:<hero>`): brief `death:<hero>:<n>` (state/smokes/wards/cc); `index` opens.',
    input_schema: {
      type: 'object',
      properties: {
        hero: HERO,
        index: { type: 'integer', minimum: 1 },
        window: { type: 'number', minimum: 4, maximum: 30 },
      },
      required: ['hero'],
      additionalProperties: false,
    },
    // Progressive (#537): without `index`, the summary and each death as a decision row; with it, that death in full.
    run: (trace, args, ctx) => {
      const r = memoizeReport(trace, 'trace:death_context', args, ctx, () => runTraceTool(trace, 'death_context', args, ctx));
      const pg = patchForGame(trace.match_id, ctx?.match);
      const gamePatch = pg.exact ? pg.name : null;
      const matchHeroSlugs = Array.isArray(trace?.heroes) ? trace.heroes.map((h) => h.key).filter(Boolean) : null;
      return args?.index == null
        ? deathOverview(r, { gamePatch, wikiOpts: ctx?.wikiOpts, matchHeroSlugs })
        : attachDeathCastConstraints(r, { gamePatch, wikiOpts: ctx?.wikiOpts, matchHeroSlugs });
    },
  },
  {
    name: 'ability_audit',
    description: 'Casts (`audit/cast:<hero>:<ab>`): target, stun, immunity, idle, ult/BKB timing.',
    input_schema: {
      type: 'object',
      properties: { hero: HERO, ability: { type: 'string' } },
      required: ['hero', 'ability'],
      additionalProperties: false,
    },
    run: (trace, args, ctx) => capAbilityAuditCasts(runTraceTool(trace, 'ability_audit', args, ctx)),
  },
  {
    name: 'skill_build',
    description: 'Skill build (`skill_build:<hero>`): timeline, Lv 6/10, max order, ults, talents.',
    input_schema: { type: 'object', properties: { hero: HERO }, required: ['hero'], additionalProperties: false },
    run: skillBuild,
  },
  {
    name: 'immunity_windows',
    description: 'BKB/immunity (`immunity:*`, `immune:<hero>:<n>`). Optional `watch_hero`+ability.',
    input_schema: {
      type: 'object',
      properties: {
        hero: HERO,
        team: { type: 'string', enum: ['my_team', 'enemy'] },
        watch_hero: HERO,
        watch_ability: { type: 'string' },
      },
      additionalProperties: false,
    },
    run: (trace, args, ctx) => runTraceTool(trace, 'immunity_windows', args, ctx),
  },
  {
    name: 'roshan_report',
    description: 'Roshan/Tormentors (`roshan:<hero>`, `:<n>`/`:t<n>`): hitters, Aegis, 300s outcomes.',
    input_schema: { type: 'object', properties: { hero: HERO }, required: ['hero'], additionalProperties: false },
    run: roshanReport,
  },
  {
    name: 'siege_report',
    description: 'Pushes (`sieges:<hero>`): outcome/`me_when_it_fell`/waves; `push` opens one.',
    input_schema: {
      type: 'object',
      properties: {
        hero: HERO,
        push: { type: 'integer', minimum: 1 },
      },
      required: ['hero'],
      additionalProperties: false,
    },
    run: siegeReportProgressive,
  },
  {
    name: 'decision_points',
    description: 'Macro decisions (`decision:<hero>`): post-fight/tower/item; `index` opens.',
    input_schema: {
      type: 'object',
      properties: {
        hero: HERO,
        index: { type: 'integer', minimum: 1 },
      },
      required: ['hero'],
      additionalProperties: false,
    },
    run: decisionPointsProgressive,
  },
  {
    name: 'ward_report',
    description: 'Wards (`wards:<hero>[:<n>]`): placements, lifespans, <90s, dewards. Locations only.',
    input_schema: { type: 'object', properties: { hero: HERO }, required: ['hero'], additionalProperties: false },
    run: wardReport,
  },
  {
    name: 'macro_report',
    description: 'Smokes (`macro:<hero>:smoke:<n>`), runes, buybacks (`:bb:<n>`, diebacks, 30m+).',
    input_schema: { type: 'object', properties: { hero: HERO }, required: ['hero'], additionalProperties: false },
    run: macroReport,
  },
  {
    name: 'save_report',
    description: 'Ally casts (`saves:<hero>[:<n>]`): target HP% & nearby enemies. Facts.',
    input_schema: { type: 'object', properties: { hero: HERO }, required: ['hero'], additionalProperties: false },
    run: saveReport,
  },
  {
    name: 'replay_query',
    description: 'log, track (1Hz, <=120s), ref, or hero vs against: distance (<=30s), compare (income, whole minutes [from,to)).',
    input_schema: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['log', 'track', 'ref', 'compare', 'distance'] },
        from: TIME,
        to: TIME,
        hero: HERO,
        against: HERO,
        kinds: { type: 'array', items: { type: 'string', enum: LOG_KINDS } },
        ref: { type: 'string' },
      },
      required: ['mode'],
      additionalProperties: false,
    },
    run: replayQuery,
  },
  {
    name: 'match_patch_data',
    description: 'Patch Valve data/notes: `abilities`, `item`/`items`, `hero`, `patch`.',
    input_schema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: PATCH_DATA_KINDS },
        hero: ANY_HERO,
        item: { type: 'string' },
        items: { type: 'array', items: { type: 'string' } },
      },
      required: ['kind'],
      additionalProperties: false,
    },
    run: matchPatchData,
  },
  {
    name: 'mechanics_lookup',
    description: 'KB/Wiki mechanics (`source`:"kb"|"wiki"): rules, interact, counters, macro, units, tables.',
    input_schema: {
      type: 'object',
      properties: {
        source: { type: 'string', enum: ['kb', 'wiki'] },
        mode: { type: 'string', enum: ['rule', 'hero', 'item', 'interact', 'counters', 'macro', 'units', 'search', 'mechanic', 'table', 'list'] },
        hero: ANY_HERO,
        heroes: { type: 'array', items: { type: 'string' } },
        ability: { type: 'string' },
        item: { type: 'string' },
        items: { type: 'array', items: { type: 'string' } },
        topics: { type: 'array', items: { type: 'string' } },
        query: { type: 'string' },
        section: { type: 'string' },
        table: { type: 'string' },
        type: { type: 'string', enum: ['all', 'mechanic', 'hero', 'item', 'table', 'formula'] },
        scope: { type: 'string', enum: ['categories', 'mechanisms', 'heroes', 'items'] },
        role: { type: 'string' },
        bracket: { type: 'string' },
        detail: { type: 'string', enum: ['brief', 'full'] },
        tables: { type: 'boolean' },
        limit: { type: 'integer', minimum: 1, maximum: 60 },
        offset: { type: 'integer' },
        include_items: { type: 'boolean' },
      },
      additionalProperties: false,
    },
    run: mechanicsLookup,
  },
  {
    name: 'match_baselines',
    description: 'Background only. Rank matchup, pro items or situations at a play. Post-game lane_examples: same role, income by minute, trades, skills, items and rotations. Use against for a shared opposing laner.',
    input_schema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['matchup', 'pro_items', 'situations', 'lane_examples'] },
        hero: ANY_HERO,
        against: ANY_HERO,
        at: { type:'string',description:'mm:ss.s' },
        after: { type:'boolean',description:'Include tied actions.' },
      },
      required: ['hero'],
      additionalProperties: false,
    },
    run: matchBaselines,
  },
  {
    name: WEB_SEARCH_TOOL.name,
    description: 'Uncited web search (max 4); verify via `match_patch_data`/`mechanics_lookup`.',
    input_schema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'], additionalProperties: false },
    run: null,
  },
];

const AGENT_TOOL_MAP = new Map(AGENT_TOOLS.map((t) => [t.name, t]));
const LEGACY_KNOWLEDGE_MAP = new Map(KNOWLEDGE_TOOLS.map((t) => [t.name, t]));
const TRACE_TOOL_NAMES = new Set(TRACE_TOOLS.map((t) => t.name));

/**
 * Execute either a consolidated `AGENT_TOOLS` tool or (for legacy callers/tests) an individual
 * underlying trace/knowledge tool.
 */
export function runAgentLookup(trace, name, args, ctx) {
  const modern = AGENT_TOOL_MAP.get(name);
  if (modern?.run) {
    const out = modern.run(trace, args ?? {}, ctx);
    return out && typeof out === 'object' ? { tool: name, ...out } : out;
  }
  if (LEGACY_KNOWLEDGE_MAP.has(name)) {
    return { tool: name, ...LEGACY_KNOWLEDGE_MAP.get(name).run(trace, args ?? {}, ctx) };
  }
  if (TRACE_TOOL_NAMES.has(name)) {
    return runTraceTool(trace, name, args ?? {}, ctx);
  }
  return { error: 'unknown_tool', tools: AGENT_TOOLS.map((t) => t.name) };
}
