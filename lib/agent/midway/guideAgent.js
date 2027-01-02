import { runAgent } from '../loop.js';
import { INTERACTIVE_LLM_PROFILE, visibleResultsOf } from '../verifiedRunner.js';
import { signTurnManifest } from '../chatManifest.js';
import { resolveMidwayHero, runMidwayTool } from './tools.js';
import { verifyMidwayReply } from './verify.js';
import {
  DEFAULT_GUIDE_GOAL,
  DEFAULT_GUIDE_POINTS,
  DEFAULT_GUIDE_QUEUE,
  DEFAULT_GUIDE_STUCK,
  MIDWAY_GUIDE_BUDGET,
  createMidwayGuideModule,
  getGuideSectionTitles,
  getSubmitPveGuideTool,
  guideCacheKey,
  hydrateGuideSpec,
  midwayGuideSystem,
  renderGuideSpecMarkdown,
  validateGuideSpec,
} from './guideAgentCore.js';

export const GUIDE_SECTION_TITLES = getGuideSectionTitles();
export const SUBMIT_PVE_GUIDE_TOOL = getSubmitPveGuideTool();

const defaultGuide = createMidwayGuideModule({
  resolveMidwayHero,
  runMidwayTool,
  verifyMidwayReply,
  runAgent,
  INTERACTIVE_LLM_PROFILE,
  visibleResultsOf,
  signTurnManifest,
});

export {
  DEFAULT_GUIDE_GOAL,
  DEFAULT_GUIDE_POINTS,
  DEFAULT_GUIDE_QUEUE,
  DEFAULT_GUIDE_STUCK,
  MIDWAY_GUIDE_BUDGET,
  guideCacheKey,
  hydrateGuideSpec,
  midwayGuideSystem,
  renderGuideSpecMarkdown,
  validateGuideSpec,
};

/** @param {any} value */
export function parseMidwayGuideBody(value) {
  return defaultGuide.parseMidwayGuideBody(value);
}

/**
 * @param {{ updates?: any, store?: { get: (k: string) => Promise<any>, put: (k: string, v: any) => Promise<void> } | null, now?: () => number, version?: number, log?: (m: string) => void }} [deps]
 */
export function createMidwayGuideAgent(deps = {}) {
  return defaultGuide.createMidwayGuideAgent(deps);
}
