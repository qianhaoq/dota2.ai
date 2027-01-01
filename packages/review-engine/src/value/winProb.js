/**
 * How likely Radiant is to win from a state of the game: a logistic model over three numbers every parsed
 * replay has — the minute, the gold-earned lead, and how many barracks each side has lost.
 *
 * It is a yardstick for moments, not a forecast to show a player: "this fight took the game from 55% to 30%"
 * ranks the moments of one game against each other. What it knows nothing of: the heroes, who is dead right
 * now, buybacks, Aegis, items, experience. Two games in the same state get the same number.
 *
 * What was tried and left out (five-fold cross-validation over 1,839 games, scripts/wp-train.mjs):
 * tower counts and an Aegis flag changed nothing once the gold lead was in (a tower's gold is already in it);
 * the experience lead helped (Brier 0.1767 → 0.1746) but a trace has levels, not experience, and levels worked
 * out from a match record's experience (through OpenDota's level table, which is out of date) were the trace's
 * own level in only 30% of hero-minutes — not the same quantity, so not used until the thresholds are measured
 * or the replay gives experience itself.
 *
 * The gold lead is gold EARNED (the match record's radiant_gold_adv, or the same summed from the replay's combat
 * log — goldLead's `match_record` and `replay_gold_log`). The replay's net worth graph is another quantity,
 * about 2,900 a minute away from it: a state built from that source is refused (null), not scored.
 *
 * Pure: the model is data (wp.v1.json, written by scripts/wp-train.mjs with what it was trained on and how it
 * did on games it had not seen).
 */

export const WIN_PROB_SCHEMA = 'dota2.ai/win-probability@1';
export const WIN_PROB_SCHEMA_V2 = 'dota2.ai/win-probability@2';
/**
 * The features, in the order of the model's weights. Gold in thousands; `t` is the minute over 10, never below 1
 * (minute 10); `early` is min(minute, 10) / 10.
 */
export const FEATURES = ['bias', 'gold_k', 'gold_k_per_sqrt_t', 'barracks', 'gold_k_early'];
/**
 * V2 feature vector (#357): adds Radiant's XP advantage (thousands, plus time-scaled term)
 * and live hero-count difference (`radiant_alive - dire_alive`, in [-5, 5]).
 */
export const FEATURES_V2 = ['bias', 'gold_k', 'gold_k_per_sqrt_t', 'barracks', 'gold_k_early', 'xp_k', 'xp_k_per_sqrt_t', 'alive_diff'];

/** Past this the model was fitted on almost nothing: the minute is held here. */
const MINUTE_CAP = 60;

/**
 * @param {{ minute: number, gold: number, barracks: number }} s
 *   gold: Radiant's gold-earned lead; barracks: Dire's lost minus Radiant's lost (positive: Radiant ahead).
 * @returns {number[] | null} null when a number is missing: no state, no probability.
 */
export function featuresOf(s) {
  if (!s || ![s.minute, s.gold, s.barracks].every(Number.isFinite)) return null;
  const minute = Math.min(MINUTE_CAP, Math.max(0, s.minute));
  const g = s.gold / 1000;
  // The same lead is worth less the later it is: divided by the root of the time fitted better than by the time
  // itself. Not below minute 10: a first version let the time go down to minute 1, multiplied a 1:00 lead of a few
  // hundred gold by up to 3.2, and said 65–84% where the favoured side won 51–68%. Before minute 10 the `early`
  // term carries how much less a lead means while it is still small and young.
  const t = Math.max(10, minute) / 10;
  return [1, g, g / Math.sqrt(t), s.barracks, g * (Math.min(minute, 10) / 10)];
}

/**
 * V2 feature builder (#357): requires finite `xp` and `alive_diff` in [-5, 5].
 * Missing features return `null` (never zero-filled).
 * @param {{ minute: number, gold: number, barracks: number, xp?: number | null, alive_diff?: number | null }} s
 * @returns {number[] | null}
 */
export function featuresOfV2(s) {
  const base = featuresOf(s);
  const xp = s.xp;
  const aliveDiff = s.alive_diff;
  if (!base || typeof xp !== 'number' || !Number.isFinite(xp) || typeof aliveDiff !== 'number' || !Number.isFinite(aliveDiff)) return null;
  if (aliveDiff < -5 || aliveDiff > 5) return null;
  const minute = Math.min(MINUTE_CAP, Math.max(0, s.minute));
  const t = Math.max(10, minute) / 10;
  const xpK = xp / 1000;
  return [...base, xpK, xpK / Math.sqrt(t), aliveDiff];
}

const sigmoid = (z) => 1 / (1 + Math.exp(-z));

/**
 * @param {{ schema: string, features: string[], weights: number[] }} model
 * @returns {number | null} Radiant's chance, 0…1; null without a usable state or model.
 */
export function winProbability(model, state) {
  if (!model || !Array.isArray(model.weights)) return null;
  let x = null;
  let expectedFeatures = null;
  if (model.schema === WIN_PROB_SCHEMA) {
    x = featuresOf(state);
    expectedFeatures = FEATURES;
  } else if (model.schema === WIN_PROB_SCHEMA_V2) {
    x = featuresOfV2(state);
    expectedFeatures = FEATURES_V2;
  } else {
    return null;
  }
  if (!x || model.weights.length !== x.length || model.features?.join() !== expectedFeatures.join()) return null;
  return sigmoid(x.reduce((z, v, i) => z + v * model.weights[i], 0));
}

/**
 * Maximum absolute decile calibration error `|mean_said - radiant_won|` across populated bins.
 * Prefers unrounded `mean_said_raw`/`radiant_won_raw` when present so threshold checks never pass by rounding.
 * Returns null if no populated decile bins exist.
 * @param {{ rows?: number, mean_said?: number | null, radiant_won?: number | null, mean_said_raw?: number | null, radiant_won_raw?: number | null }[]} calibration
 */
export function maxDecileCalibrationError(calibration) {
  if (!Array.isArray(calibration)) return null;
  let worst = null;
  for (const bin of calibration) {
    if (!bin || typeof bin.rows !== 'number' || !(bin.rows > 0)) continue;
    const said = Number.isFinite(bin.mean_said_raw) ? bin.mean_said_raw : bin.mean_said;
    const won = Number.isFinite(bin.radiant_won_raw) ? bin.radiant_won_raw : bin.radiant_won;
    if (typeof said !== 'number' || !Number.isFinite(said) || typeof won !== 'number' || !Number.isFinite(won)) continue;
    const err = Math.abs(said - won);
    if (worst == null || err > worst) worst = err;
  }
  return worst;
}

const TOWER = /_tower[1-4]/; const RAX = /_rax_/;
const ownerOf = (name) => (/goodguys/.test(name) ? 2 : /badguys/.test(name) ? 3 : 0);

/**
 * Buildings fallen up to a game second, as differences (the model reads the barracks; towers are counted for
 * whoever wants them). `falls`: [[t, building name]…].
 * The owner is read off the name, never off who took it (that side is often not recorded).
 */
export function buildingsAt(falls, t) {
  const lost = { 2: { towers: 0, barracks: 0 }, 3: { towers: 0, barracks: 0 } };
  for (const [at, name] of falls ?? []) {
    if (!(at <= t) || typeof name !== 'string') continue;
    const side = ownerOf(name); if (!side) continue;
    if (TOWER.test(name)) lost[side].towers += 1; else if (RAX.test(name)) lost[side].barracks += 1;
  }
  return { towers: lost[3].towers - lost[2].towers, barracks: lost[3].barracks - lost[2].barracks };
}

/**
 * The state at a game second, from a per-minute gold lead and the buildings fallen. The lead is read between
 * its two minute points (a straight line: what was earned inside the minute is not known more finely).
 * Optional `xpLead` and `aliveDiff` are attached when valid (for v2 models) and omitted otherwise.
 * @param {{ lead: (number|null)[] | null, xpLead?: number[] | null, aliveDiff?: number | null, falls: [number, string][], t: number }} o
 * @returns {{ minute: number, gold: number, towers: number, barracks: number, xp?: number, alive_diff?: number } | null}
 */
export function stateAt({ lead, xpLead = null, aliveDiff = null, falls, t }) {
  if (!Array.isArray(lead) || lead.length < 2 || !Number.isFinite(t) || t < 0) return null;
  const m = t / 60; const lo = Math.floor(m);
  if (lo >= lead.length) return null;
  const a = lead[lo]; const b = lead[Math.min(lead.length - 1, lo + 1)];
  if (a == null || b == null || !Number.isFinite(a) || !Number.isFinite(b)) return null;
  let xp;
  if (Array.isArray(xpLead) && xpLead.length >= 2 && lo < xpLead.length) {
    const xa = xpLead[lo]; const xb = xpLead[Math.min(xpLead.length - 1, lo + 1)];
    if (Number.isFinite(xa) && Number.isFinite(xb)) xp = xa + (xb - xa) * (m - lo);
  }
  const hasAlive = typeof aliveDiff === 'number' && Number.isFinite(aliveDiff) && aliveDiff >= -5 && aliveDiff <= 5;
  return {
    minute: m,
    gold: a + (b - a) * (m - lo),
    ...buildingsAt(falls, t),
    ...(xp !== undefined ? { xp } : {}),
    ...(hasAlive ? { alive_diff: aliveDiff } : {}),
  };
}
