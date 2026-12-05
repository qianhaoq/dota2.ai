/**
 * Bilateral death context tool (`death_context`), fountain inference, control-chain
 * analysis, and death pattern summaries.
 *
 * Modularized into `./deaths/{controlChain,enemyContext,movement,summary}.js`
 * while preserving the exact public barrel exports.
 */
export { deathControlSummary } from "./deaths/controlChain.js";
export { ownFountain } from "./deaths/movement.js";
export { TRADE_SECONDS, deathContext } from "./deaths/summary.js";
