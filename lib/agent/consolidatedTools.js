/**
 * Consolidated, slim-schema tool registry (`AGENT_TOOLS`) for the review and chat agents.
 *
 * Cuts the LLM-facing tool surface from 33 fragmented tools (~34 KB of tool schemas per step)
 * down to 22 high-cohesion tools (~9 KB per step) while keeping 100% of underlying trace/knowledge
 * functions, `ref` formats, and `evidence.js` resolution backward-compatible.
 */
import { TRACE_TOOLS, itemTimeline, runTraceTool, tempoReport } from '../../packages/review-engine/src/trace/index.js';
import { KNOWLEDGE_TOOLS, heroAbilities, laneReport, lineupTiming, proItemChoices } from './knowledgeTools.js';
import { draftReport } from './draftReport.js';
import { farmReport } from './farmReport.js';
import { windowReport } from './windowReport.js';
import { buildCheck, powerSpikes } from './situationTools.js';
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
import { ECONOMY_REF, economyOverview } from './economyOverview.js';
import { fightOverview } from './fightOverview.js';
import { siegeOverview } from './siegeOverview.js';
import { decisionOverview } from './decisionOverview.js';
import { deathOverview } from './deathOverview.js';
import { heroInfo, heroMatchup, itemInfo, patchChanges } from './referenceTools.js';
import { WEB_SEARCH_TOOL } from './webSearch.js';

const HERO = { type: 'string', description: 'Hero key, e.g. "beastmaster".' };
const ANY_HERO = { type: 'string', description: 'Hero key or name.' };
const TIME = { type: ['number', 'string'], description: 'Seconds or "m:ss".' };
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

function itemAnalysis(trace, args = {}, ctx = {}) {
  const mode = args.mode === 'timeline' || args.mode === 'plan' || args.mode === 'killer_detail' ? args.mode : 'full';
  if (mode === 'timeline') return itemTimeline(trace, { hero: args.hero }, ctx);
  if (mode === 'plan') return buildForPlan(trace, { hero: args.hero, ...(args.plan ? { plan: args.plan } : {}) }, ctx);
  if (mode === 'killer_detail') {
    return buildCheck(trace, { hero: args.hero, detail: 'full', ...(args.killer ? { killer: args.killer } : {}) }, ctx);
  }
  const build = buildCheck(trace, { hero: args.hero, detail: 'brief' }, ctx);
  if (build?.error) return build;
  const items = itemTimeline(trace, { hero: args.hero }, ctx);
  const pro = proItemChoices(trace, { hero: args.hero }, ctx);
  const planObj = args.plan ? buildForPlan(trace, { hero: args.hero, plan: args.plan }, ctx) : null;
  return {
    hero: build.hero,
    build,
    ...(pro && !pro.error ? { pro_items: pro } : {}),
    ...(items && !items.error ? { item_timeline: items } : {}),
    ...(planObj && !planObj.error ? { build_for_plan: planObj } : {}),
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
  + '|farm:[a-z0-9_]+:[wbi]?\\d{1,2}'
  + '|window:[a-z0-9_]+:\\d{1,2}'
  + '|phase:[a-z0-9_]+:\\d{1,2}'
  + '|fights:[a-z0-9_]+:\\d{1,2}'
  + '|sieges:[a-z0-9_]+:\\d{1,3}'
  + '|decision:[a-z0-9_]+:\\d{1,3}'
  + '|saves:[a-z0-9_]+:\\d{1,3}'
  + '|wards:[a-z0-9_]+:\\d{1,3}'
  + '|macro:[a-z0-9_]+:(?:smoke|bb|rune|ld):\\d{1,3}'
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
    default:
      return { error: 'invalid_kind', kinds: ['abilities', 'item', 'hero', 'matchup', 'patch'] };
  }
}

/**
 * The 22 tools exposed to the review and chat agents (compact schemas, each description <= 300 chars).
 */
export const AGENT_TOOLS = [
  {
    name: 'match_overview',
    description: 'Whole match: 10-hero deaths/levels, fights (`fight:N`) with gold swings, buildings (`building:*`), and gold-curve `turning_fight`/`lanes` indicators.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
    run: (trace, args, ctx) => runTraceTool(trace, 'match_overview', args, ctx),
  },
  {
    name: 'key_moments',
    description: 'Fights ranked by win-chance drop (`largest_changes`, `stretch`) and player presence. Ranking ruler only — never quote percentages.',
    input_schema: { type: 'object', properties: { hero: HERO }, required: ['hero'], additionalProperties: false },
    run: keyMoments,
  },
  {
    name: 'draft_and_timing',
    description: 'Draft + scaling (`draft:<hero>`, `lineup_timing`): 10-hero pos/traits, `team_structure` (BKB-piercing spells, melee/ranged, damage profile, roles), replay lanes & 10:00 results, public matchups, win rates by game length.',
    input_schema: { type: 'object', properties: { hero: HERO }, required: ['hero'], additionalProperties: false },
    run: draftAndTiming,
  },
  {
    name: 'lane_report',
    description: '0–10m laning (`lane:<hero>`): 5:00/10:00 LH/denies/gold/XP, lane result, deaths, gold gap by source, visits, 20s+ rotations/roaming, 0–6m harass trading, 0–10m consumables/lotus, neutral activity, baselines.',
    input_schema: { type: 'object', properties: { hero: HERO }, required: ['hero'], additionalProperties: false },
    run: laneReport,
  },
  {
    name: 'economy_and_tempo',
    description: 'Farm, lead windows, 10m tempo (`farm:<hero>`, `window:<hero>`, `tempo:<hero>`; lane-vs-neutral, idle stretches); child stretch/window/phase as rows, `ref` opens one in full.',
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
    description: 'Build & timings (`build:<hero>`, `pro_items:<hero>`, `item:<hero>:<item>`, `build_plan:<hero>`): brief default; `mode:"killer_detail"` full counters, `"timeline"` enemies.',
    input_schema: {
      type: 'object',
      properties: {
        hero: HERO,
        mode: { type: 'string', enum: ['full', 'killer_detail', 'timeline', 'plan'] },
        killer: { type: 'string', description: 'Enemy key (killer_detail).' },
        plan: { type: 'string', enum: PLANS },
      },
      required: ['hero'],
      additionalProperties: false,
    },
    run: itemAnalysis,
  },
  {
    name: 'power_spikes',
    description: 'Power spikes (`spikes:<hero>`): Lv 6/12/18 timings, big-item timings, and enemy kills of player before vs after each item.',
    input_schema: { type: 'object', properties: { hero: HERO }, required: ['hero'], additionalProperties: false },
    run: powerSpikes,
  },
  {
    name: 'fight_report',
    description: 'Fights (`fights:<hero>`): brief rows (`fights:<hero>:<n>`) with counts, ults/BKBs, absentees, `me_in_fight`, wave fronts; `fight` opens one in full.',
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
    description: 'Second-by-second window (`timeline:<from>-<to>`, max 180s): positions, casts, auto-triggers, items, BKB, deaths/revivals, buildings, hero damage.',
    input_schema: { type: 'object', properties: { from: TIME, to: TIME }, required: ['from', 'to'], additionalProperties: false },
    run: (trace, args, ctx) => runTraceTool(trace, 'fight_timeline', args, ctx),
  },
  {
    name: 'game_state',
    description: '10-hero snapshot at one second (`state:<hero>:<sec>`): alive/respawn, place, `doing`, level, HP%, ult/BKB/TP readiness, gold lead.',
    input_schema: { type: 'object', properties: { hero: HERO, at: TIME }, required: ['hero', 'at'], additionalProperties: false },
    run: gameState,
  },
  {
    name: 'death_context',
    description: 'Deaths (`deaths:<hero>`): each as a brief row `death:<hero>:<n>` (my state, enemies, damage, controls, fight); `index` opens one in full (snapshots, `enemy_context_at_window_start`, casts, control chains, `resurrections`).',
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
    run: (trace, args, ctx) => { const r = runTraceTool(trace, 'death_context', args, ctx); return args?.index == null ? deathOverview(r) : r; },
  },
  {
    name: 'ability_audit',
    description: 'All casts of one ability (`audit:<hero>:<ab>` + `cast:<hero>:<ab>:<n>`): target HP, immunity, stun, nearby heroes, 15s damage, 12s deaths, idle time, unused deaths, auto-triggers.',
    input_schema: {
      type: 'object',
      properties: { hero: HERO, ability: { type: 'string', description: 'Ability key, e.g. "primal_roar".' } },
      required: ['hero', 'ability'],
      additionalProperties: false,
    },
    run: (trace, args, ctx) => runTraceTool(trace, 'ability_audit', args, ctx),
  },
  {
    name: 'skill_build',
    description: 'Skill build (`skill_build:<hero>`): upgrade timeline, Lv 6/10 distributions, maxed order, ult levels, and talents (with clock/hero_level on v4 traces).',
    input_schema: { type: 'object', properties: { hero: HERO }, required: ['hero'], additionalProperties: false },
    run: skillBuild,
  },
  {
    name: 'immunity_windows',
    description: 'BKB/spell-immunity windows (`immunity:*` + `immune:<hero>:<n>`). Optional `watch_hero`+`watch_ability` checks ability state and casts during each window.',
    input_schema: {
      type: 'object',
      properties: {
        hero: HERO,
        team: { type: 'string', enum: ['radiant', 'dire'] },
        watch_hero: HERO,
        watch_ability: { type: 'string' },
      },
      additionalProperties: false,
    },
    run: (trace, args, ctx) => runTraceTool(trace, 'immunity_windows', args, ctx),
  },
  {
    name: 'roshan_report',
    description: 'Roshan & Tormentors (`roshan:<hero>` + `roshan:<hero>:<n>`/`:t<n>`): attempt hitters, opponent positions, Aegis end, and 300s buildings/fights.',
    input_schema: { type: 'object', properties: { hero: HERO }, required: ['hero'], additionalProperties: false },
    run: roshanReport,
  },
  {
    name: 'siege_report',
    description: 'Building pushes (`sieges:<hero>`): brief rows (`sieges:<hero>:<n>`) with counts, outcome, `me_when_it_fell`, waves; `push` opens one full.',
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
    description: 'Macro decisions (`decision:<hero>`): brief rows (`decision:<hero>:<n>`) for post-fight, post-tower, and post-item fights; `index` opens one full.',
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
    description: 'Observer & sentry placements, lifespans, short-lived <90s, objective proximity, and dewards (`wards:<hero>` + `wards:<hero>:<n>`). Locations only — never vision.',
    input_schema: { type: 'object', properties: { hero: HERO }, required: ['hero'], additionalProperties: false },
    run: wardReport,
  },
  {
    name: 'macro_report',
    description: 'Team smokes (`macro:<hero>:smoke:<n>` + 20s post-break deaths), power-rune activations, buybacks (`macro:<hero>:bb:<n>`, 60s diebacks, 480s CD), and late 30:00+ buyback cost context.',
    input_schema: { type: 'object', properties: { hero: HERO }, required: ['hero'], additionalProperties: false },
    run: macroReport,
  },
  {
    name: 'save_report',
    description: 'Ally-targeted spells/items (`saves:<hero>` + `saves:<hero>:<n>`): target HP% and nearby enemies. Facts only.',
    input_schema: { type: 'object', properties: { hero: HERO }, required: ['hero'], additionalProperties: false },
    run: saveReport,
  },
  {
    name: 'replay_query',
    description: 'Replay lookup: `mode:"log"` (combat log), `"track"` (1Hz, max 120s), or `"ref"` (one child record in full by `ref`).',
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
    description: 'Patch-accurate Dota 2 data: `abilities` (Valve flags, BKB pierce, Scepter/Shard), `item` (cost/active), `hero` (stats/Scepter/Shard), `matchup` (vs `against`), `patch` (notes).',
    input_schema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['abilities', 'item', 'hero', 'matchup', 'patch'] },
        hero: ANY_HERO,
        against: ANY_HERO,
        item: { type: 'string' },
      },
      required: ['kind'],
      additionalProperties: false,
    },
    run: referenceLookup,
  },
  {
    name: WEB_SEARCH_TOOL.name,
    description: 'Background web search (max 2/review). Reading only — never cited; verify mechanics via `reference_lookup`.',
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
  economy_and_tempo: ['farm', 'windows', 'tempo'],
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
