import { heroByInput } from '../../../packages/review-engine/src/staticHeroes.js';
import { verifyText } from '../review/verify.js';
import { isIgnoredFactKey, projectModelVisibleSources, readFactEnvelope } from '../review/factEnvelope.js';
import { coachPersonaPromptAddendum, parseCoachId } from '../coachPersonaCore.js';
import { AGENT_DEFAULTS, runAgent, truncateToolResult } from '../loop.js';
import {
  MAX_MANIFEST_TOKEN_CHARS,
  collectReplayCallsFromHistory,
  signTurnManifest,
} from '../chatManifest.js';
import { INTERACTIVE_LLM_PROFILE, runVerifiedTextAgent, visibleResultsOf } from '../verifiedRunner.js';
import { createMidwayServiceWithRuntime } from './serviceCore.js';

const defaultRuntime = {
  heroByInput,
  verifyText,
  isIgnoredFactKey,
  projectModelVisibleSources,
  readFactEnvelope,
  coachPersonaPromptAddendum,
  parseCoachId,
  AGENT_DEFAULTS,
  runAgent,
  truncateToolResult,
  MAX_MANIFEST_TOKEN_CHARS,
  collectReplayCallsFromHistory,
  signTurnManifest,
  INTERACTIVE_LLM_PROFILE,
  runVerifiedTextAgent,
  visibleResultsOf,
};

/**
 * One instance per web process or local DSH service. A GET can read
 * existing search results but only an explicit discovery request pays for
 * a new search. Apply a process ceiling even across heroes and languages.
 * @param {{
 *   getMatchDetail: Function,
 *   fetchImpl?: typeof globalThis.fetch,
 *   search?: Function | null,
 *   now?: () => number,
 *   live?: boolean,
 *   readTrace?: ((matchId: string | number) => Promise<any>) | null,
 *   readStoredTrace?: ((matchId: string | number) => Promise<any>) | null,
 *   traceState?: ((matchId: string | number) => Promise<any>) | null,
 *   prepareTrace?: ((matchId: string | number) => Promise<any>) | null,
 *   createUploadUrl?: ((matchId: string | number, bytes: number) => Promise<any>) | null,
 *   prepareUploaded?: ((matchId: string | number, uploadKey: string) => Promise<any>) | null,
 *   fetchPlayerMatches?: ((accountId: string, opts: { days: number }) => Promise<unknown>) | null,
 *   guideStore?: { get: (key: string) => Promise<any>, put: (key: string, value: any) => Promise<void> } | null,
 *   log?: (msg: string) => void,
 * }} deps
 */
export function createMidwayService(deps) {
  return createMidwayServiceWithRuntime(deps, defaultRuntime);
}
