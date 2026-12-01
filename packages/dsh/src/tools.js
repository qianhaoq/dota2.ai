import { TOOL_DOCS, COACH_TOOLS } from 'dota2ai/tools';
import { coachErrorText, withUntrustedDataBoundary } from 'dota2ai/handlers';
import { PREFIX, TOOL_NAMES } from './toolNames.js';

export { PREFIX, TOOL_NAMES };

const idOrName = (description) => ({ oneOf: [{ type: 'string' }, { type: 'integer' }], ...(description ? { description } : {}) });
const LANG = { type: 'string', enum: ['en', 'zh', 'ru'], description: 'Answer language; follow the user (en | zh | ru)' };
const MATCH = { ...idOrName('Dota 2 match ID'), required: true };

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
};

const OUTPUT = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
};

/** A thrown error whose message is safe to show the model (never raw upstream data). */
export class ToolFailure extends Error {}

/**
 * @param {{ coach: Record<string, Function>, replay: { review: Function }, lang?: 'en' | 'zh' | 'ru' }} deps
 * @returns {Array<object>} options for dsh-tools `defineTool`
 */
export function toolOptions({ coach, replay, lang = 'en' }) {
  const withLang = (args) => (args?.lang ? args : { ...args, lang });
  const coachTool = (name) => ({
    name: PREFIX + name,
    description: TOOL_DOCS[name].dsh ?? TOOL_DOCS[name].description,
    parameters: PARAMETERS[name],
    output: OUTPUT,
    timeoutMs: name === 'replay_ask' ? 200_000 : 60_000,
    async execute(args, exec) {
      try {
        return withUntrustedDataBoundary(await coach[name](withLang(args), exec?.signal));
      } catch (error) {
        throw new ToolFailure(coachErrorText(error));
      }
    },
  });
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
  ];
}
