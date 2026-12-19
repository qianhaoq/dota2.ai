/**
 * The N5-only sample (#797): what both the coach's tools and the page need to read it the same way.
 * Pure: no network, no clock.
 */

/** The fewest runs a row of the N5 sample needs before it is given: a rate over fewer says little. */
export const N5_MIN_RUNS = 30;

/**
 * Where a row's win rate stands against a base rate once the row's sample size is counted in: its 95%
 * Wilson interval lies wholly above the base rate, wholly below it, or holds it ("level": the difference
 * is no more than a sample this small can produce by chance).
 * @param {number} wins
 * @param {number} runs
 * @param {number} baseWins
 * @param {number} baseRuns
 * @returns {'above' | 'below' | 'level' | null} null when either pair is not a usable count.
 */
export function rateSide(wins, runs, baseWins, baseRuns) {
  const usable = (w, n) => Number.isSafeInteger(w) && Number.isSafeInteger(n) && n >= 1 && w >= 0 && w <= n;
  if (!usable(wins, runs) || !usable(baseWins, baseRuns)) return null;
  const z = 1.96;
  const p = wins / runs;
  const scale = 1 + (z * z) / runs;
  const centre = (p + (z * z) / (2 * runs)) / scale;
  const half = (z * Math.sqrt((p * (1 - p)) / runs + (z * z) / (4 * runs * runs))) / scale;
  const base = baseWins / baseRuns;
  return centre - half > base ? 'above' : centre + half < base ? 'below' : 'level';
}
