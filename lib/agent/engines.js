/**
 * The engines behind the models a server offers (providers.js → what service.js runs). One engine per model id;
 * the default model's is several providers asked in order when another is to be asked first (#633: OpenAI, then
 * the model's own DeepSeek — failover.js). The client is passed in, so this is pure and the wiring can be tested.
 */
import { completeFor } from './openaiResponses.js';
import { createFailover } from './failover.js';
import { modelLabel, writesSlowly } from './models.js';

/**
 * @param {{
 *   offer: { default: string | null, models: { id: string, provider: string, model: string, baseURL: string, apiKey: string, extraBody?: object }[] },
 *   first?: ({ ok: true, provider: string, model: string, baseURL: string, apiKey: string, api?: 'responses', effort?: string | null } | { ok: false }) | null,
 *   clientFor: (settings: { baseURL: string, apiKey: string }) => any,
 *   slowMaxMs: number,
 *   maxTokens: number,
 *   ownBarred?: (id: string) => boolean,
 *   outOfCreditMs?: number | null,
 *   maxRestMs?: number | null,
 *   sharedCooldown?: { get: () => Promise<number>, set: (until: number, reason?: string) => void } | null,
 *   dailyBudget?: { capUsd: number, inputPerMillionUsd?: number, cachedInputPerMillionUsd?: number, outputPerMillionUsd?: number, estimateUsd?: (usage: any) => number } | null,
 *   now?: () => number,
 *   log?: (msg: string) => void,
 * }} o
 * `first`: providers.js's `firstAsked` — asked before the default model's own provider, when it is ok.
 * `maxTokens`: the output limit of one reply, the same for every engine.
 * `ownBarred(id)`: whether the model's own provider may not begin a review now (its account was read as empty:
 * modelBalance.js `exhausted`). Then it is not the fallback of a review the first could not begin either.
 * `slowMaxMs`: the time limit of a review by a model that writes slowly, or that was not timed (models.js).
 * @returns {{
 *   engines: Record<string, { name: string, complete: Function, maxMs?: number, usable?: () => boolean, continues?: (name: unknown) => boolean, status?: () => object }>,
 *   modelMeta: Record<string, { label: string, minutes: null }> | null,
 *   firstFor: string | null,
 *   billedNow: (id: string) => boolean,
 *   failoverStatus: () => object,
 * }}
 * `modelMeta`: what a page is told of a model whose writer is one of two — its name, and no time promised (the
 * first was not timed, and which of the two writes is not known before it starts).
 * `firstFor`: the id of the model that asks `first` first, or null.
 * `billedNow(id)`: whether a review of this model begun now would be written by the model's own provider, so that
 * its account's balance is the one that matters (modelBalance.js). False while the provider asked first is up.
 */
export function buildAgentEngines({
  offer,
  first = null,
  clientFor,
  slowMaxMs,
  maxTokens,
  ownBarred,
  outOfCreditMs = null,
  maxRestMs = null,
  sharedCooldown = null,
  dailyBudget = null,
  now,
  log = () => {},
}) {
  const engineOf = (m) => ({ name: m.model, label: m.provider, complete: completeFor(m, { client: clientFor(m), maxTokens }) });
  const engines = {};
  let firstFor = null;
  let ownName = null;
  for (const m of offer.models) {
    const own = { ...engineOf(m), ...(writesSlowly(m.id) ? { maxMs: slowMaxMs } : {}) };
    // Two engines of one name could not be told apart on a stored review or a checkpoint: then the model's own stands alone.
    if (first?.ok && m.id === offer.default && first.model !== m.model) {
      const guarded = typeof ownBarred === 'function' ? { ...own, barred: () => ownBarred(m.id) === true } : own;
      engines[m.id] = createFailover({
        engines: [engineOf(first), guarded],
        maxMs: slowMaxMs,
        ...(outOfCreditMs != null ? { outOfCreditMs } : {}),
        ...(maxRestMs != null ? { maxRestMs } : {}),
        ...(sharedCooldown ? { sharedCooldown } : {}),
        ...(dailyBudget ? { dailyBudget } : {}),
        ...(now ? { now } : {}),
        log,
      });
      firstFor = m.id;
      ownName = own.name;
    } else {
      engines[m.id] = own;
    }
  }
  const defaultProvider = offer.default
    ? (offer.models.find((m) => m.id === offer.default)?.provider ?? null)
    : null;
  return {
    engines,
    modelMeta: firstFor ? { [firstFor]: { label: `${first.model} / ${modelLabel(firstFor)}`, minutes: null } } : null,
    firstFor,
    billedNow: (id) => id !== firstFor || engines[id].name === ownName || engines[id].status?.().primary?.reason === 'daily_budget_cap',
    failoverStatus: () => (
      firstFor && typeof engines[firstFor]?.status === 'function'
        ? engines[firstFor].status()
        : { configured: false, activeProvider: defaultProvider }
    ),
  };
}
