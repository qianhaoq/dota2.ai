import { coachPersonaPromptAddendum, parseCoachId } from '../coachPersonaCore.js';
import { AGENT_DEFAULTS, truncateToolResult } from '../loop.js';
import {
  MAX_MANIFEST_TOKEN_CHARS,
  collectReplayCallsFromHistory,
  signTurnManifest,
} from '../chatManifest.js';
import { runVerifiedTextAgent, visibleResultsOf } from '../verifiedRunner.js';
import {
  MIDWAY_TOOLS,
  aboutOfMidwayTool,
  resolveMidwayHero,
  runMidwayTool,
} from './tools.js';
import { verifyMidwayReply } from './verify.js';
import {
  MIDWAY_ADVISOR_VERSION,
  MIDWAY_BUDGET,
  buildMidwayRepairMessage,
  createMidwayAdvisorModule,
} from './advisorCore.js';

const defaultAdvisor = createMidwayAdvisorModule({
  resolveMidwayHero,
  aboutOfMidwayTool,
  runMidwayTool,
  verifyMidwayReply,
  coachPersonaPromptAddendum,
  parseCoachId,
  AGENT_DEFAULTS,
  truncateToolResult,
  MAX_MANIFEST_TOKEN_CHARS,
  collectReplayCallsFromHistory,
  signTurnManifest,
  runVerifiedTextAgent,
  visibleResultsOf,
});

export {
  MIDWAY_ADVISOR_VERSION,
  MIDWAY_BUDGET,
  MIDWAY_TOOLS,
  aboutOfMidwayTool,
  buildMidwayRepairMessage,
};

/** @param {any} value */
export function parseMidwayBody(value) {
  return defaultAdvisor.parseMidwayBody(value);
}

/**
 * @param {string} [lang]
 * @param {string | null} [coach]
 * @param {{ matchHeroKey?: string | null, matchHeroName?: string | null, surface?: 'pvp' | 'pve' | 'player' }} [ctx]
 */
export function midwaySystem(lang, coach = null, ctx = undefined) {
  return defaultAdvisor.midwaySystem(lang, coach, ctx);
}

/**
 * Create the AI-Native Midway Coach advisor handler.
 * @param {{
 *   readMatch: Function,
 *   updates?: { sample?: Function } | null,
 *   readTrace?: ((matchId: string, opts?: { signal?: AbortSignal }) => Promise<any>) | null,
 *   readRuns?: ((account: string, opts?: { signal?: AbortSignal }) => Promise<{ data?: any, error?: string }>) | null,
 *   readRunTrace?: ((matchId: string, opts?: { signal?: AbortSignal }) => Promise<any>) | null,
 * }} deps
 */
export function createMidwayAdvisor(deps) {
  return defaultAdvisor.createMidwayAdvisor(deps);
}
