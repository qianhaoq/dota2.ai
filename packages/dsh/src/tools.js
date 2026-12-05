import { TOOL_DOCS, COACH_TOOLS, UNTRUSTED_DATA_HINT } from 'dota2ai/tools';
import { coachErrorText, withUntrustedDataBoundary } from 'dota2ai/handlers';
import { PREFIX, TOOL_NAMES } from './toolNames.js';

export { PREFIX, TOOL_NAMES };

const idOrName = (description) => ({ oneOf: [{ type: 'string' }, { type: 'integer' }], ...(description ? { description } : {}) });
const LANG = { type: 'string', enum: ['en', 'zh', 'ru', 'es'], description: 'Answer language; follow the user (en | zh | ru | es)' };
const MATCH = { ...idOrName('Dota 2 match ID'), required: true };
const FOCUS_DOMAINS = [
  'laning_trading',
  'early_rotation',
  'midgame_farm_tempo',
  'fight_positioning_and_spells',
  'item_timing_and_answer',
  'warding_and_smokes',
  'post_fight_objectives',
  'buyback_discipline',
];

export const DSH_EXTRA_TOOLS = ['focus_check', 'player_trends', 'patch_advisor'];

export const DSH_TOOL_DOCS = {
  focus_check: {
    description: `[DEPRECATED — Focus Card checks are deprecated and will be removed in a future release; prefer dota2ai_replay_review and dota2ai_player_trends] Evaluate a legacy Focus Card against a parsed Dota 2 match using your DSH model and replay evidence (returns verdict: practiced | needs_work | not_triggered, verified commentary, and evidence refs).${UNTRUSTED_DATA_HINT}`,
  },
  player_trends: {
    description: `Compute role-segmented cross-match habits & trajectory (Core vs Support, neutral up/down/flat shifts with earlier_avg, recent_avg, and delta) from already-cached replays for a Steam friend code or profile link.${UNTRUSTED_DATA_HINT}`,
  },
  patch_advisor: {
    description: `Answer Dota 2 patch and meta questions locally using your DSH model grounded in Valve patch notes, STRATZ deltas, and offline Wiki/KB data.${UNTRUSTED_DATA_HINT}`,
  },
};

/** dsh-tools parameter DSL per tool (`required: true` marks a required argument). */
export const PARAMETERS = {
  replay_review: {
    match_id: MATCH,
    hero: idOrName(TOOL_DOCS.replay_review.params.hero),
    lang: LANG,
    retry: { type: 'boolean', description: TOOL_DOCS.replay_review.params.retry },
    refresh: { type: 'boolean', description: TOOL_DOCS.replay_review.params.refresh },
  },
  recent_matches: {
    account: { type: 'string', required: true, description: 'Steam friend code or a Steam/OpenDota/Dotabuff/STRATZ profile link' },
  },
  match_scoreboard: {
    match_id: MATCH,
    hero: idOrName(TOOL_DOCS.match_scoreboard.params.hero),
  },
  replay_ask: {
    match_id: MATCH,
    hero: { ...idOrName(), required: true },
    lang: LANG,
    question: { type: 'string', required: true, description: 'The follow-up question (at most 500 characters)' },
    history: {
      type: 'array',
      description: TOOL_DOCS.replay_ask.params.history,
      items: {
        type: 'object',
        properties: {
          q: { type: 'string' },
          a: { type: 'string' },
          turn_manifest: { type: 'string' },
        },
      },
    },
  },
  hero_matchup: {
    hero: { ...idOrName(), required: true },
    vs: { ...idOrName(), required: true },
    rank: { type: 'string', description: TOOL_DOCS.hero_matchup.params.rank },
  },
  wiki_lookup: {
    mode: { type: 'string', enum: ['search', 'mechanic', 'hero', 'item', 'table', 'list', 'interact'], description: TOOL_DOCS.wiki_lookup.params.mode },
    query: { type: 'string', description: TOOL_DOCS.wiki_lookup.params.query },
    section: { type: 'string', description: TOOL_DOCS.wiki_lookup.params.section },
    hero: idOrName(TOOL_DOCS.wiki_lookup.params.hero),
    heroes: { type: 'array', items: { type: 'string' }, description: TOOL_DOCS.wiki_lookup.params.heroes },
    ability: { type: 'string', description: TOOL_DOCS.wiki_lookup.params.ability },
    item: { type: 'string', description: TOOL_DOCS.wiki_lookup.params.item },
    items: { type: 'array', items: { type: 'string' }, description: TOOL_DOCS.wiki_lookup.params.items },
    include_items: { type: 'boolean', description: TOOL_DOCS.wiki_lookup.params.include_items },
    topics: { type: 'array', items: { type: 'string' }, description: TOOL_DOCS.wiki_lookup.params.topics },
    table: { type: 'string', description: TOOL_DOCS.wiki_lookup.params.table },
    type: { type: 'string', enum: ['all', 'mechanic', 'hero', 'item', 'table', 'formula'], description: TOOL_DOCS.wiki_lookup.params.type },
    scope: { type: 'string', enum: ['categories', 'mechanisms', 'heroes', 'items'], description: TOOL_DOCS.wiki_lookup.params.scope },
    detail: { type: 'string', enum: ['summary', 'full'], description: TOOL_DOCS.wiki_lookup.params.detail },
    tables: { type: 'boolean', description: TOOL_DOCS.wiki_lookup.params.tables },
    limit: { type: 'integer', description: TOOL_DOCS.wiki_lookup.params.limit },
    offset: { type: 'integer', description: TOOL_DOCS.wiki_lookup.params.offset },
    lang: { ...LANG, description: TOOL_DOCS.wiki_lookup.params.lang },
  },
  mechanics_lookup: {
    source: { type: 'string', enum: ['kb', 'wiki'], description: TOOL_DOCS.mechanics_lookup.params.source },
    mode: { type: 'string', enum: ['rule', 'hero', 'item', 'interact', 'counters', 'macro', 'units', 'search', 'mechanic', 'table', 'list'], description: TOOL_DOCS.mechanics_lookup.params.mode },
    query: { type: 'string', description: TOOL_DOCS.mechanics_lookup.params.query },
    hero: idOrName(TOOL_DOCS.mechanics_lookup.params.hero),
    heroes: { type: 'array', items: { type: 'string' }, description: TOOL_DOCS.mechanics_lookup.params.heroes },
    ability: { type: 'string', description: TOOL_DOCS.mechanics_lookup.params.ability },
    item: { type: 'string', description: TOOL_DOCS.mechanics_lookup.params.item },
    items: { type: 'array', items: { type: 'string' }, description: TOOL_DOCS.mechanics_lookup.params.items },
    topics: { type: 'array', items: { type: 'string' }, description: TOOL_DOCS.mechanics_lookup.params.topics },
    role: { type: 'string', description: TOOL_DOCS.mechanics_lookup.params.role },
    bracket: { type: 'string', description: TOOL_DOCS.mechanics_lookup.params.bracket },
    section: { type: 'string', description: TOOL_DOCS.mechanics_lookup.params.section },
    table: { type: 'string', description: TOOL_DOCS.mechanics_lookup.params.table },
    type: { type: 'string', enum: ['all', 'mechanic', 'hero', 'item', 'table', 'formula'], description: TOOL_DOCS.mechanics_lookup.params.type },
    scope: { type: 'string', enum: ['categories', 'mechanisms', 'heroes', 'items'], description: TOOL_DOCS.mechanics_lookup.params.scope },
    detail: { type: 'string', enum: ['brief', 'full'], description: TOOL_DOCS.mechanics_lookup.params.detail },
    tables: { type: 'boolean', description: TOOL_DOCS.mechanics_lookup.params.tables },
    include_items: { type: 'boolean', description: TOOL_DOCS.mechanics_lookup.params.include_items },
    limit: { type: 'integer', description: TOOL_DOCS.mechanics_lookup.params.limit },
    offset: { type: 'integer', description: TOOL_DOCS.mechanics_lookup.params.offset },
    lang: { ...LANG, description: TOOL_DOCS.mechanics_lookup.params.lang },
  },
  focus_check: {
    match_id: MATCH,
    hero: { ...idOrName('Hero played in this match (key, name, or id)'), required: true },
    title: { type: 'string', required: true, description: 'Short Focus Card title to evaluate' },
    cue: { type: 'string', required: true, description: 'In-game trigger cue ("When you see...")' },
    action: { type: 'string', required: true, description: 'Intended decision or action ("Do this...")' },
    check_domain: { type: 'string', enum: FOCUS_DOMAINS, required: true, description: 'Focus Card skill domain to inspect in the replay' },
    why: { type: 'string', description: 'Optional reason the Focus Card was created' },
    source_hero: { type: 'string', description: 'Optional hero from the match where the Focus Card was pinned' },
    source_role: { type: 'string', description: 'Optional role from the source match (e.g. position_1..position_5, core, support)' },
    lang: LANG,
  },
  player_trends: {
    account: { type: 'string', required: true, description: 'Steam friend code or a Steam/OpenDota/Dotabuff/STRATZ profile link' },
    lang: LANG,
  },
  patch_advisor: {
    question: { type: 'string', required: true, description: 'Patch or meta question (at most 500 characters)' },
    lang: LANG,
  },
};

const OUTPUT = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
};

/** A thrown error whose message is safe to show the model (never raw upstream data). */
export class ToolFailure extends Error {}

/**
 * @param {{ coach: Record<string, Function>, replay: { review: Function }, lang?: 'en' | 'zh' | 'ru' | 'es' }} deps
 * @returns {Array<object>} options for dsh-tools `defineTool`
 */
export function toolOptions({ coach, replay, lang = 'en' }) {
  const withLang = (args) => (args?.lang ? args : { ...args, lang });
  const coachTool = (name) => {
    const doc = TOOL_DOCS[name] ?? DSH_TOOL_DOCS[name];
    return {
      name: PREFIX + name,
      description: doc.dsh ?? doc.description,
      parameters: PARAMETERS[name],
      output: OUTPUT,
      timeoutMs: name === 'replay_ask' ? 200_000 : name === 'focus_check' || name === 'patch_advisor' ? 120_000 : 60_000,
      async execute(args, exec) {
        try {
          return withUntrustedDataBoundary(await coach[name](withLang(args), exec?.signal));
        } catch (error) {
          throw new ToolFailure(coachErrorText(error));
        }
      },
    };
  };
  return [
    {
      name: PREFIX + 'replay_review',
      description: TOOL_DOCS.replay_review.dsh,
      parameters: PARAMETERS.replay_review,
      output: OUTPUT,
      timeoutMs: 90_000,
      async execute(args, exec) {
        try {
          return withUntrustedDataBoundary(await replay.review(withLang(args), { signal: exec?.signal }));
        } catch (error) {
          const known = ['INVALID_INPUT', 'RATE_LIMITED'].includes(error?.code);
          throw new ToolFailure(known ? error.message : 'Replay review request failed (temporary; retry later)');
        }
      },
    },
    ...COACH_TOOLS.map(coachTool),
    ...DSH_EXTRA_TOOLS.map(coachTool),
  ];
}
