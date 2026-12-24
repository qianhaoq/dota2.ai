import { TOOL_DOCS, COACH_TOOLS, UNTRUSTED_DATA_HINT } from 'dota2ai/tools';
import { KNOWN_COACH_ERRORS, coachErrorText, replayReviewErrorText, withUntrustedDataBoundary } from 'dota2ai/handlers';
import { formatLocalErrorForLog } from '../../../lib/llmErrors.js';
import { PREFIX, TOOL_NAMES } from './toolNames.js';

export { PREFIX, TOOL_NAMES };

const idOrName = (description) => ({ oneOf: [{ type: 'string' }, { type: 'integer' }], ...(description ? { description } : {}) });
const LANG = { type: 'string', enum: ['en', 'zh', 'ru', 'es'], description: 'Answer language; follow the user (en | zh | ru | es)' };
const COACH = { type: 'string', enum: ['axe', 'invoker', 'crystal_maiden', 'legion_commander', 'oracle', 'gyrocopter', 'played_hero'], description: 'Optional Dota 2 Hero Digital-Human Coach persona (6 signature mentors or played_hero; omitted falls back to neutral coach)' };
const MATCH = { ...idOrName('Dota 2 match ID'), required: true };

export const DSH_EXTRA_TOOLS = ['player_history', 'player_trends', 'player_coach', 'patch_advisor', 'pve_coach'];

export const DSH_TOOL_DOCS = {
  player_history: {
    description: `Read local-first structured cross-match replay metrics recorded on this machine ($DSH_HOME/dota2ai/player-history.json, zero LLM prose, role-segmented core vs support, matchId-namespaced history:<matchId>:<metric> refs).${UNTRUSTED_DATA_HINT}`,
  },
  player_trends: {
    description: `Compute role-segmented cross-match habits & trajectory (Core vs Support, neutral up/down/flat shifts with earlier_avg, recent_avg, and delta) from already-cached replays for a Steam friend code or profile link.${UNTRUSTED_DATA_HINT}`,
  },
  player_coach: {
    description: `Diagnose in-game root causes and build a stage-by-stage "how to win" playbook across a player's recent stretch of up to 30 Standard PvP matches (Ranked + Unranked, or Ranked-only; excludes Turbo, Bot/PVE, Custom), combining role-isolated 1 Hz replay diagnostics, on-demand replay drill-downs, STRATZ item/length benchmarks, Dota 2 Wiki/KB game mechanics, and local DSH player history.${UNTRUSTED_DATA_HINT}`,
  },
  patch_advisor: {
    description: `Answer Dota 2 patch and meta questions locally using your DSH model grounded in Valve patch notes, STRATZ deltas, and offline Wiki/KB data.${UNTRUSTED_DATA_HINT}`,
  },
  pve_coach: {
    description: `Agent-native Midway of Madness (迷乱奇境 · Puppet King N5) PvE coach and live .dem replay reviewer running locally on your DSH model. Helps stuck players go 0-to-1 (starter 4-hero squads, opening souvenirs, items, augments, Strange Exchange upgrades, boss/Encore survival math) and audits real 4-player Midway runs (including live parsed .dem boss sockets, eldritch penalties, death/ready-save audits, and full 4-hero team audits).${UNTRUSTED_DATA_HINT}`,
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
    coach: COACH,
    question: { type: 'string', required: true, description: 'The follow-up question (at most 500 characters)' },
    history: {
      type: 'array',
      description: TOOL_DOCS.replay_ask.params.history,
      items: {
        type: 'object',
        additionalProperties: false,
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
  player_history: {
    account: { type: 'string', description: 'Optional Steam friend code or profile link (defaults to the active local DSH profile account)' },
    role_group: { type: 'string', enum: ['core', 'support'], description: 'Optional role bucket filter (core = Pos 1-3, support = Pos 4-5)' },
    hero: { type: 'string', description: 'Optional hero key filter (e.g. beastmaster)' },
    limit: { type: 'integer', description: 'Maximum prior matches to return (1-50, default 10)' },
    lang: LANG,
  },
  player_trends: {
    account: { type: 'string', required: true, description: 'Steam friend code or a Steam/OpenDota/Dotabuff/STRATZ profile link' },
    lang: LANG,
  },
  player_coach: {
    account: { type: 'string', required: true, description: 'Steam friend code or a Steam/OpenDota/Dotabuff/STRATZ profile link' },
    scope: { type: 'string', enum: ['standard', 'ranked'], description: 'Match scope: standard (Ranked + Unranked PvP, default) or ranked (Ranked only); Turbo/PVE/Custom always excluded' },
    hero: { type: 'string', description: 'Optional hero key or hero ID to narrow the diagnosis' },
    question: { type: 'string', description: 'Optional specific question (e.g. losing streak or hero pool focus, at most 500 characters)' },
    coach: COACH,
    lang: LANG,
  },
  patch_advisor: {
    question: { type: 'string', required: true, description: 'Patch or meta question (at most 500 characters)' },
    lang: LANG,
  },
  pve_coach: {
    question: { type: 'string', description: 'Midway of Madness PvE question or review focus (e.g. stuck on N5, 0-to-1 starter plan, boss attack survival, 4-hero squad, or replay diagnosis; optional when match_id is given, at most 600 characters)' },
    hero: idOrName('Midway of Madness hero key or name (e.g. sniper, troll_warlord, 狙击手; defaults to sniper in ask mode)'),
    match_id: idOrName('Optional public Midway of Madness match ID to review (activates review mode and loads live .dem replay trace when cached)'),
    stage: { type: 'string', enum: ['rooms', 'shop', 'first', 'second', 'finale', 'encore'], description: 'Optional stage where the run struggled' },
    boss: { type: 'string', enum: ['pugna', 'tidehunter', 'life_stealer', 'sven', 'lich', 'morphling', 'cogliacci'], description: 'Optional boss focus' },
    squad: { type: 'array', items: { type: 'string' }, description: 'Optional 1–3 teammate hero keys/names for 4-hero squad synergy analysis' },
    points: { type: 'integer', description: 'Optional Strange Exchange point budget (0–146) for pre-run upgrade planning' },
    goal: { type: 'string', enum: ['balanced', 'lives', 'attack', 'spells', 'shop', 'fortune'], description: 'Optional Strange Exchange goal when points is given' },
    notes: { type: 'string', description: 'Optional self-reported run context (souvenirs/augments/what happened; omit names and Steam IDs)' },
    parse_dem: { type: 'boolean', description: 'When true with match_id and no cached .dem trace yet, triggers live Valve .dem replay parsing in the background' },
    coach: COACH,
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
 * @param {{ coach: Record<string, Function>, replay: { review: Function }, lang?: 'en' | 'zh' | 'ru' | 'es', log?: (msg: string) => void }} deps
 * @returns {Array<object>} options for dsh-tools `defineTool`
 */
export function toolOptions({ coach, replay, lang = 'en', log = () => {} }) {
  const withLang = (args) => (args?.lang ? args : { ...args, lang });
  const logUnexpected = (toolName, error) => {
    const local = formatLocalErrorForLog(error);
    if (local) {
      log(`dsh tool error tool=${toolName}: ${local}`);
    } else {
      const status = Number.isInteger(error?.status) ? ` status=${error.status}` : '';
      const cls = error?.constructor?.name ?? error?.name ?? 'Error';
      log(`dsh tool error tool=${toolName}:${status} (${cls})`);
    }
  };
  const coachTool = (name) => {
    const doc = TOOL_DOCS[name] ?? DSH_TOOL_DOCS[name];
    return {
      name: PREFIX + name,
      description: doc.dsh ?? doc.description,
      parameters: PARAMETERS[name],
      output: OUTPUT,
      timeoutMs: name === 'player_coach' ? 240_000 : name === 'replay_ask' ? 200_000 : (name === 'patch_advisor' || name === 'pve_coach') ? 120_000 : 60_000,
      async execute(args, exec) {
        try {
          return withUntrustedDataBoundary(await coach[name](withLang(args), exec?.signal));
        } catch (error) {
          if (!KNOWN_COACH_ERRORS.includes(error?.code)) {
            logUnexpected(PREFIX + name, error);
          }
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
          if (!['INVALID_INPUT', 'RATE_LIMITED'].includes(error?.code)) {
            logUnexpected(PREFIX + 'replay_review', error);
          }
          throw new ToolFailure(replayReviewErrorText(error, { surface: 'native_dsh' }));
        }
      },
    },
    ...COACH_TOOLS.map(coachTool),
    ...DSH_EXTRA_TOOLS.map(coachTool),
  ];
}
