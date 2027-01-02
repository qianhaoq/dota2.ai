import { heroByInput } from '../../../packages/review-engine/src/staticHeroes.js';
import {
  collectMidwayEvidence,
  computeEncounterSurvival,
  createMidwayTools,
  getMidwayTools,
  humanizeMidwayAbility,
  humanizeMidwayUnit,
  resolveMidwaySouvenir,
  stripToolEvidence,
} from './toolsCore.js';

const defaultTools = createMidwayTools({ heroByInput });
export const MIDWAY_TOOLS = getMidwayTools();

export {
  collectMidwayEvidence,
  computeEncounterSurvival,
  humanizeMidwayAbility,
  humanizeMidwayUnit,
  resolveMidwaySouvenir,
  stripToolEvidence,
};
export const projectMidwayTrace = defaultTools.projectMidwayTrace;
export const resolveMidwayHero = defaultTools.resolveMidwayHero;
export const aboutOfMidwayTool = defaultTools.aboutOfMidwayTool;
export const runMidwayTool = defaultTools.runMidwayTool;
