/**
 * Situation tools for the review agent (`build_check` & `power_spikes`).
 *
 * Modularized into `./situation/{observedEffects,killerAnswers,buildCheck,powerSpikes}.js`
 * while preserving the exact public barrel exports.
 */
export {
  attackOf,
  contactBeforeDeaths,
  observedPlacement,
  observedTargetState,
  observedRemoval,
  effectsRemovedBy,
  dispellableEnemyBuffsBy,
  observedWays,
  castsInKills,
  myHeroFacts,
  goldOnTop,
} from './situation/observedEffects.js';
export { buildCheck } from './situation/buildCheck.js';
export { powerSpikes, SITUATION_TOOLS } from './situation/powerSpikes.js';
