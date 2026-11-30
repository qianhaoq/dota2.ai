import { invalid } from './client.js';
import { createCoachApi, findSeat } from './coachApi.js';
import { seatScoreboardJson } from './coach.js';

/**
 * Shared handlers for personal agents (MCP stdio/remote and DSH plugin):
 *   - recent_matches
 *   - match_scoreboard
 *   - replay_ask
 *   - hero_matchup
 */
export function createCoachHandlers(options = {}) {
  const api = options.coach ?? createCoachApi(options);
  const surface = options.surface ?? null;
  const toolPrefix = typeof options.toolPrefix === 'string' ? options.toolPrefix : '';
  const replayTool = `${toolPrefix}replay_review`;

  return {
    recent_matches: (args) => api.recent(args.account),
    async match_scoreboard(args) {
      const board = await api.scoreboard(args.match_id);
      const parsed = Boolean(board.match?.parsed);
      if (args.hero == null || args.hero === '') {
        return {
          schema: board.schema,
          match: board.match,
          data_gaps: board.data_gaps,
          ...(surface ? { surface } : {}),
          roster: board.players.map((p) => ({
            seat: p.slot,
            hero: p.hero,
            role: p.role,
            radiant: p.radiant,
            kda: p.kda,
            net_worth: p.net_worth,
            gpm: p.gpm,
          })),
          players: board.players,
          timeline: board.timeline,
          spikes: board.spikes,
          note: parsed
            ? `Factual scoreboard. Use ${replayTool} with hero for a full Valve replay review.`
            : `Factual scoreboard (OpenDota has basic end-of-game stats only). Use ${replayTool} for a full Valve replay review.`,
          url: `https://dota2.ai/r/${board.match.id}`,
        };
      }
      const seat = findSeat(board, args.hero);
      return {
        ...seatScoreboardJson(board, seat),
        ...(surface ? { surface } : {}),
        next_tool: replayTool,
      };
    },
    async replay_ask(args) {
      if (args?.hero == null || String(args.hero).trim() === '') {
        throw invalid(`hero is required: call ${toolPrefix}match_scoreboard without hero to see the roster, then ask the user`);
      }
      const question = String(args.question ?? '').trim();
      if (!question || question.length > 500) throw invalid('question must be 1–500 characters');
      return api.ask(args.match_id, args.hero, question, { lang: args.lang });
    },
    hero_matchup: (args) => api.matchup(args.hero, args.vs, args.rank),
    wiki_lookup: (args) => api.wiki(args),
  };
}

/** Codes whose message is our own fixed wording (never raw upstream data). */
export const KNOWN_COACH_ERRORS = ['INVALID_INPUT', 'NOT_FOUND', 'RATE_LIMITED', 'UPSTREAM'];

/**
 * What an agent is told when a tool fails: "retry later" (UPSTREAM,
 * RATE_LIMITED with its wait) vs "fix the input" (INVALID_INPUT) vs "no such
 * match/player" (NOT_FOUND). Anything else is a fixed generic line.
 */
export function coachErrorText(error) {
  if (!KNOWN_COACH_ERRORS.includes(error?.code)) return 'Coach request failed';
  return error.code === 'UPSTREAM' ? `${error.message} (temporary; retry later)` : error.message;
}
