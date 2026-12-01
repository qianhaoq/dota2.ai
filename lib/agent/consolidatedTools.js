/**
 * Consolidated, slim-schema tool registry (`AGENT_TOOLS`) for the review and chat agents.
 *
 * Cuts the LLM-facing tool surface from 33 fragmented tools (~34 KB of tool schemas per step)
 * down to 23 high-cohesion tools (~9 KB per step) while keeping 100% of underlying trace/knowledge
 * functions, `ref` formats, and `evidence.js` resolution backward-compatible.
 */
import { TRACE_TOOLS, itemTimeline, runTraceTool, tempoReport } from '../../packages/review-engine/src/trace/index.js';
import { KNOWLEDGE_TOOLS, heroAbilities, laneReport, lineupTiming, proItemChoices } from './knowledgeTools.js';
import { draftReport } from './draftReport.js';
import { farmReport } from './farmReport.js';
import { windowReport } from './windowReport.js';
import { buildCheck, powerSpikes } from './situationTools.js';
import { itemImpact } from './itemImpact.js';
import { buildForPlan } from './buildForPlan.js';
import { fightReport, gameState } from './fightReport.js';
import { siegeReport } from './siegeReport.js';
import { roshanReport } from './roshanReport.js';
import { keyMoments } from './keyMoments.js';
import { wardReport } from './wardReport.js';
import { macroReport } from './macroReport.js';
import { saveReport } from './saveReport.js';
import { decisionPoints } from './decisionPoints.js';
import { skillBuild } from './skillBuild.js';
import { combatLog, heroTrack } from './replayQuery.js';
import { resolveRef } from './evidence.js';
import { checkupForHero, loadDefaultBenchmarks } from './benchmarks.js';
import { ECONOMY_REF, economyOverview } from './economyOverview.js';
import { fightOverview } from './fightOverview.js';
import { siegeOverview } from './siegeOverview.js';
import { decisionOverview } from './decisionOverview.js';
import { attachDeathCastConstraints, deathOverview } from './deathOverview.js';
import { patchForGame } from './patchData.js';
import { heroInfo, heroMatchup, itemInfo, patchChanges } from './referenceTools.js';
import { kbLookup, wikiLookup } from './wikiLookup.js';
import { WEB_SEARCH_TOOL } from './webSearch.js';

const HERO = { type: 'string' };
const ANY_HERO = { type: 'string' };
const TIME = { type: ['number', 'string'] };
const PLANS = ['push', 'gank', 'split', 'late'];
const LOG_KINDS = ['cast', 'item_use', 'death', 'purchase', 'damage', 'effect', 'building', 'creep_kill', 'gold', 'smoke', 'rune', 'roshan_kill', 'tormentor_kill'];

function draftAndTiming(trace, args = {}, ctx = {}) {
  const draft = draftReport(trace, { hero: args.hero }, ctx);
  if (draft?.error) return draft;
  const timing = lineupTiming(trace, {}, ctx);
  return { hero: draft.hero, draft, lineup_timing: timing };
}

// Progressive (#537): without `ref`, every section's summary and its child records as rows; with it, that record in full.
function economyAndTempo(trace, args = {}, ctx = {}) {
  if (args.ref != null) {
    if (typeof args.ref !== 'string' || !ECONOMY_REF.test(args.ref)) return { error: 'unknown_ref', ref: args.ref ?? null, refs: 'farm:<hero>:<n>, farm:<hero>:w<n>, farm:<hero>:b<n>, farm:<hero>:i<n>, window:<hero>:<n>, phase:<hero>:<n>' };
    const got = resolveRef(trace, args.ref, { hero: ctx.perspective ?? args.hero, lang: ctx.lang ?? 'en', match: ctx.match ?? null, includeGaps: true });
    return got?.record ? { ...got.record, ...(got.gaps?.length ? { gaps: got.gaps } : {}) } : { error: 'unknown_ref', ref: args.ref };
  }
  return economyOverview(economyAndTempoFull(trace, args, ctx), args.hero);
}

function compactCheckupBenchmark(cb) {
  if (!cb || cb.error || !(cb.compared_metrics > 0)) return null;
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
  if (!compared.length) return null;
  return {
    ref: cb.ref,
    cohort_key: cb.cohort_key,
    cohort_scope: cb.cohort_scope ?? 'hero_position',
    patch: cb.benchmark_source?.patch ?? null,
    source: cb.benchmark_source?.source ?? null,
    metrics: compared,
  };
}

function economyAndTempoFull(trace, args = {}, ctx = {}) {
  const all = ['farm', 'windows', 'tempo'];
  const requested = Array.isArray(args.sections) && args.sections.length
    ? args.sections.filter((s) => all.includes(s))
    : all;
  const pick = requested.length ? requested : all;
  const out = { hero: args.hero };
  if (pick.includes('farm')) {
    const f = farmReport(trace, { hero: args.hero }, ctx);
    if (f?.error) return f;
    out.farm = f;
    const benchTable = ctx.benchmarkTable ?? loadDefaultBenchmarks();
    const hasBenchCohorts = Boolean(
      benchTable && (
        Object.keys(benchTable.cohorts ?? {}).length > 0
        || Object.keys(benchTable.role_bracket_cohorts ?? {}).length > 0
      ),
    );
    const cb = hasBenchCohorts ? compactCheckupBenchmark(checkupForHero(trace, { hero: args.hero }, ctx)) : null;
    if (cb) out.checkup_benchmark = cb;
  }
  if (pick.includes('windows')) {
    const w = windowReport(trace, { hero: args.hero }, ctx);
    if (w?.error) return w;
    out.windows = w;
  }
  if (pick.includes('tempo')) {
    const t = tempoReport(trace, { hero: args.hero }, ctx);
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

function slimTimelineForFull(items) {
  if (!items || items.error) return null;
  return {
    hero: items.hero,
    ...(items.side ? { side: items.side } : {}),
    items: (Array.isArray(items.items) ? items.items : []).map((x) => ({
      ref: x.ref,
      item: x.item,
      first_held: x.first_held,
      ...(x.first_purchased != null ? { first_purchased: x.first_purchased } : {}),
      ...(x.delivery_delay_seconds != null && x.delivery_delay_seconds > 0 ? { delivery_delay_seconds: x.delivery_delay_seconds } : {}),
      ...(x.held_at_end ? { held_at_end: true } : { last_held: x.last_held }),
    })),
  };
}

function itemAnalysis(trace, args = {}, ctx = {}) {
  const mode = args.mode === 'timeline' || args.mode === 'plan' || args.mode === 'killer_detail' || args.mode === 'item_impact' ? args.mode : 'full';
  if (mode === 'timeline') return itemTimeline(trace, { hero: args.hero }, ctx);
  if (mode === 'plan') return buildForPlan(trace, { hero: args.hero, ...(args.plan ? { plan: args.plan } : {}) }, ctx);
  if (mode === 'item_impact') return itemImpact(trace, { hero: args.hero }, ctx);
  if (mode === 'killer_detail') {
    return buildCheck(trace, { hero: args.hero, detail: 'full', ...(args.killer ? { killer: args.killer } : {}) }, ctx);
  }
  const build = buildCheck(trace, { hero: args.hero, detail: 'brief' }, ctx);
  if (build?.error) return build;
  const items = slimTimelineForFull(itemTimeline(trace, { hero: args.hero }, ctx));
  const pro = slimProItemsForFull(proItemChoices(trace, { hero: args.hero }, ctx), build);
  const planObj = args.plan ? buildForPlan(trace, { hero: args.hero, plan: args.plan }, ctx) : null;
  return {
    hero: build.hero,
    build,
    ...(pro ? { pro_items: pro } : {}),
    ...(items ? { item_timeline: items } : {}),
    ...(planObj && !planObj.error ? { build_for_plan: planObj } : {}),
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
  const total = res.casts.length;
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

/** Bounded single child-record refs that `replay_query { mode: "ref", ref }` may open in full. */
export const REPLAY_RECORD_REF = new RegExp(
  '^(?:'
  + 'fight:\\d{1,3}'
  + '|building:[A-Za-z0-9_-]+'
  + '|death:[a-z0-9_]+:\\d{1,3}(?::w\\d{1,2})?'
  + '|resurrection:[a-z0-9_]+:\\d{1,3}'
  + '|cast:[a-z0-9_]+:[a-z0-9_]+:\\d{1,4}'
  + '|immune:[a-z0-9_]+:\\d{1,3}(?::[a-z_]+-[a-z0-9_]+)?'
  + '|item:[a-z0-9_]+:[a-z0-9_]+'
  + '|item_impact:[a-z0-9_]+'
  + '|farm:[a-z0-9_]+:[wbi]?\\d{1,2}'
  + '|window:[a-z0-9_]+:\\d{1,2}'
  + '|phase:[a-z0-9_]+:\\d{1,2}'
  + '|fights:[a-z0-9_]+:\\d{1,2}'
  + '|sieges:[a-z0-9_]+:\\d{1,3}'
  + '|decision:[a-z0-9_]+:\\d{1,3}'
  + '|saves:[a-z0-9_]+:\\d{1,3}'
  + '|wards:[a-z0-9_]+:\\d{1,3}'
  + '|macro:[a-z0-9_]+:(?:smoke|bb|rune|ld|bbdrain|glyph|scan):\\d{1,3}'
  + '|roshan:[a-z0-9_]+:t?\\d{1,2}'
  + '|log:[a-z_]+:\\d{1,6}'
  + ')$',
);

function parsePositiveInt(raw) {
  return typeof raw === 'number'
    ? raw
    : typeof raw === 'string' && /^\d+$/.test(raw.trim())
      ? Number(raw.trim())
      : NaN;
}

// Progressive (#537): without `fight`, summary + brief rows; with `fight`, that fight in full.
function fightReportProgressive(trace, args = {}, ctx = {}) {
  const full = fightReport(trace, { hero: args.hero }, ctx);
  if (!full || full.error) return full;
  if (args.fight == null) return fightOverview(full);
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
  const full = siegeReport(trace, { hero: args.hero });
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
  const full = decisionPoints(trace, { hero: args.hero }, ctx);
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
  if (args.mode === 'track') {
    if (!args.hero) return { error: 'hero_required_for_track' };
    return heroTrack(trace, { hero: args.hero, from: args.from, to: args.to }, ctx);
  }
  if (args.mode === 'log') {
    return combatLog(trace, { from: args.from, to: args.to, ...(args.hero ? { hero: args.hero } : {}), ...(Array.isArray(args.kinds) ? { kinds: args.kinds } : {}) }, ctx);
  }
  return { error: 'invalid_mode', modes: ['log', 'track', 'ref'] };
}

function referenceLookup(trace, args = {}, ctx = {}) {
  switch (args.kind) {
    case 'abilities':
      return heroAbilities(trace, { hero: args.hero }, ctx);
    case 'item':
      return itemInfo(trace, { item: args.item }, ctx);
    case 'hero':
      return heroInfo(trace, { hero: args.hero }, ctx);
    case 'matchup':
      return heroMatchup(trace, { hero: args.hero, against: args.against }, ctx);
    case 'patch':
      return patchChanges(trace, { ...(args.hero != null ? { hero: args.hero } : {}), ...(args.item != null ? { item: args.item } : {}) }, ctx);
    case 'kb':
      return kbLookup(trace, args, ctx);
    case 'wiki':
      return wikiLookup(trace, args, ctx);
    default:
      return { error: 'invalid_kind', kinds: ['abilities', 'item', 'hero', 'matchup', 'patch', 'kb', 'wiki'] };
  }
}

/**
 * The 23 tools exposed to the review and chat agents (compact schemas, each description <= 300 chars).
 */
export const AGENT_TOOLS = [
  {
    name: 'match_overview',
    description: 'Match summary: deaths/levels, fights (`fight:N`), buildings, `turning_fight`.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
    run: (trace, args, ctx) => runTraceTool(trace, 'match_overview', args, ctx),
  },
  {
    name: 'key_moments',
    description: 'Fights ranked by win-chance drop & presence (ranking only — never quote %).',
    input_schema: { type: 'object', properties: { hero: HERO }, required: ['hero'], additionalProperties: false },
    run: keyMoments,
  },
  {
    name: 'draft_and_timing',
    description: 'Draft + scaling (`draft:<hero>`, `lineup_timing`): roles/ranges/abilities, `team_structure`, lanes & 10:00, matchups, length curves.',
    input_schema: { type: 'object', properties: { hero: HERO }, required: ['hero'], additionalProperties: false },
    run: draftAndTiming,
  },
  {
    name: 'lane_report',
    description: '0–10m lane (`lane:<hero>`): 5:00/10:00 CS/gold/XP, deaths, gap, visits, roams, 0–6m harass, regen/lotus, neutrals.',
    input_schema: { type: 'object', properties: { hero: HERO }, required: ['hero'], additionalProperties: false },
    run: laneReport,
  },
  {
    name: 'economy_and_tempo',
    description: 'Farm/windows/tempo (`farm/window/tempo:<hero>`): child rows; `ref` opens one.',
    input_schema: {
      type: 'object',
      properties: {
        hero: HERO,
        sections: { type: 'array', items: { type: 'string', enum: ['farm', 'windows', 'tempo'] } },
        ref: { type: 'string' },
      },
      required: ['hero'],
      additionalProperties: false,
    },
    run: economyAndTempo,
  },
  {
    name: 'item_analysis',
    description: 'Builds (`build/pro_items/item_impact:<hero>`, `item:*`): brief default; `item_impact` uses/counters, `killer_detail`, `timeline`.',
    input_schema: {
      type: 'object',
      properties: {
        hero: HERO,
        mode: { type: 'string', enum: ['full', 'killer_detail', 'item_impact', 'timeline', 'plan'] },
        killer: { type: 'string' },
        plan: { type: 'string', enum: PLANS },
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
    description: 'Fights (`fights:<hero>`): brief rows (`fights:<hero>:<n>`) counts/ults/BKBs/init/waves; `fight` opens one.',
    input_schema: {
      type: 'object',
      properties: {
        hero: HERO,
        fight: { type: 'integer', minimum: 1 },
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
    description: 'Deaths (`deaths:<hero>`): brief rows `death:<hero>:<n>` (state/smokes/wards/controls/gap_closers/movement); `index` opens one.',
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
      const r = runTraceTool(trace, 'death_context', args, ctx);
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
    description: 'One ability\'s casts (`audit/cast:<hero>:<ab>`): targets, immunity, stuns, damage, deaths, idle.',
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
    description: 'BKB/immunity (`immunity:*`, `immune:<hero>:<n>`). Optional `watch_hero`+`watch_ability`.',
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
    description: 'Roshan & Tormentors (`roshan:<hero>`, `:<n>`/`:t<n>`): hitters, positions, Aegis, 300s outcomes.',
    input_schema: { type: 'object', properties: { hero: HERO }, required: ['hero'], additionalProperties: false },
    run: roshanReport,
  },
  {
    name: 'siege_report',
    description: 'Pushes (`sieges:<hero>`): brief rows outcome/`me_when_it_fell`/waves; `push` opens one.',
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
    description: 'Macro decisions (`decision:<hero>`): post-fight/tower/item rows; `index` opens one.',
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
    description: 'Wards (`wards:<hero>[:<n>]`): placements, lifespans, <90s, objective proximity, dewards. Locations only.',
    input_schema: { type: 'object', properties: { hero: HERO }, required: ['hero'], additionalProperties: false },
    run: wardReport,
  },
  {
    name: 'macro_report',
    description: 'Smokes (`macro:<hero>:smoke:<n>`), power runes, buybacks (`:bb:<n>`, diebacks, 30:00+ cost).',
    input_schema: { type: 'object', properties: { hero: HERO }, required: ['hero'], additionalProperties: false },
    run: macroReport,
  },
  {
    name: 'save_report',
    description: 'Ally-targeted casts (`saves:<hero>[:<n>]`): target HP% & nearby enemies. Facts only.',
    input_schema: { type: 'object', properties: { hero: HERO }, required: ['hero'], additionalProperties: false },
    run: saveReport,
  },
  {
    name: 'replay_query',
    description: 'Replay: `mode:"log"`, `"track"` (1Hz pos/step/dists/controls, <=120s), or `"ref"` (full record).',
    input_schema: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['log', 'track', 'ref'] },
        from: TIME,
        to: TIME,
        hero: HERO,
        kinds: { type: 'array', items: { type: 'string', enum: LOG_KINDS } },
        ref: { type: 'string' },
      },
      required: ['mode'],
      additionalProperties: false,
    },
    run: replayQuery,
  },
  {
    name: 'reference_lookup',
    description: 'Patch, KB & wiki: `abilities`, `item`, `hero`, `matchup`, `patch`, `kb` (`rule`/`hero`/`item`/`interact`/`counters`/`macro`/`units`), `wiki` (`interact`/`search`/`mechanic`/`hero`/`item`/`table`/`list`; `section`, `offset`, `include_items`).',
    input_schema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['abilities', 'item', 'hero', 'matchup', 'patch', 'kb', 'wiki'] },
        mode: { type: 'string', enum: ['search', 'mechanic', 'hero', 'item', 'table', 'list', 'interact', 'rule', 'counters', 'macro', 'units'] },
        hero: ANY_HERO,
        heroes: { type: 'array', items: { type: 'string' } },
        against: ANY_HERO,
        ability: { type: 'string' },
        item: { type: 'string' },
        items: { type: 'array', items: { type: 'string' } },
        topics: { type: 'array', items: { type: 'string' } },
        includeItems: { type: 'boolean' },
        query: { type: 'string' },
        section: { type: 'string' },
        table: { type: 'string' },
        type: { type: 'string', enum: ['all', 'mechanic', 'hero', 'item', 'table', 'formula'] },
        scope: { type: 'string', enum: ['categories', 'mechanisms', 'heroes', 'items'] },
        role: { type: 'string', description: 'macro role (pos1-5)' },
        bracket: { type: 'string', description: 'macro bracket (hg/ca/la/di)' },
        detail: { type: 'string', enum: ['brief', 'full'] },
        tables: { type: 'boolean' },
        limit: { type: 'integer', minimum: 1, maximum: 60 },
        offset: { type: 'integer' },
        include_items: { type: 'boolean' },
      },
      required: ['kind'],
      additionalProperties: false,
    },
    run: referenceLookup,
  },
  {
    name: WEB_SEARCH_TOOL.name,
    description: 'Uncited web search (max 4); verify mechanics via `reference_lookup`.',
    input_schema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'], additionalProperties: false },
    run: null,
  },
];

const AGENT_TOOL_MAP = new Map(AGENT_TOOLS.map((t) => [t.name, t]));
const LEGACY_KNOWLEDGE_MAP = new Map(KNOWLEDGE_TOOLS.map((t) => [t.name, t]));
const TRACE_TOOL_NAMES = new Set(TRACE_TOOLS.map((t) => t.name));

/**
 * Underlying individual tool names still executable through `runAgentLookup` for compatibility
 * (chat prompt transitions, resumed checkpoints, direct callers) without expanding the LLM tool schema.
 */
export const LEGACY_AGENT_TOOL_NAMES = Object.freeze([
  ...new Set([...LEGACY_KNOWLEDGE_MAP.keys(), ...TRACE_TOOL_NAMES].filter((n) => !AGENT_TOOL_MAP.has(n))),
]);

const CONSOLIDATED_CHILD_KEYS = {
  draft_and_timing: ['draft', 'lineup_timing'],
  economy_and_tempo: ['farm', 'windows', 'tempo', 'checkup_benchmark'],
  item_analysis: ['build', 'pro_items', 'item_timeline', 'build_for_plan'],
};

/**
 * Unwrap a consolidated multi-report wrapper into its underlying individual tool results
 * so summary-depth checks in `verify.js` (`collectFacts`) behave identically whether the
 * model called a consolidated tool or its standalone sub-tools.
 */
export function unwrapConsolidatedSource(src) {
  if (!src || typeof src !== 'object' || Array.isArray(src)) return [src];
  const keys = CONSOLIDATED_CHILD_KEYS[src.tool];
  if (!keys) return [src];
  const parts = keys.map((k) => src[k]).filter((v) => v && typeof v === 'object');
  return parts.length ? parts : [src];
}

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
