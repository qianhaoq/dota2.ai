/**
 * The engines behind the models a server offers (providers.js → what service.js runs). One engine per model id;
 * the default model's is several providers asked in order when primaries are configured (Gemini 4 Neon → OpenAI →
 * DeepSeek — failover.js). Clients and fetchImpl are passed in, so this is pure and the wiring can be tested.
 */
import { completeFor } from './openaiResponses.js';
import { createFailover } from './failover.js';
import { modelLabel, writesSlowly } from './models.js';

/**
 * @typedef {{
 *   ok: true,
 *   provider: string,
 *   model: string,
 *   baseURL: string,
 *   apiKey: string,
 *   api?: 'responses' | 'gemini',
 *   effort?: string | null,
 *   thinkingLevel?: string | null,
 *   extraBody?: object,
 * }} PrimarySpec
 *
 * @typedef {{
 *   outOfCreditMs?: number | null,
 *   maxRestMs?: number | null,
 *   sharedCooldown?: { get: () => Promise<number>, set: (until: number, reason?: string) => void, snapshot?: () => { until?: number | null } } | null,
 *   dailyBudget?: { capUsd: number, inputPerMillionUsd?: number, cachedInputPerMillionUsd?: number, outputPerMillionUsd?: number, estimateUsd?: (usage: any) => number } | null,
 * }} ProviderFailoverOpts
 */

/**
 * @param {{
 *   offer: { default: string | null, models: { id: string, provider: string, model: string, baseURL: string, apiKey: string, extraBody?: object }[] },
 *   first?: (PrimarySpec | { ok: false }) | null,
 *   primaries?: (PrimarySpec | { ok: false })[] | null,
 *   providerOptions?: Record<string, ProviderFailoverOpts> | null,
 *   clientFor: (settings: { baseURL: string, apiKey: string }) => any,
 *   fetchImpl?: typeof fetch,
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
 * `primaries` (or legacy single `first`): providers asked before the default model's own provider, in order
 * (e.g. `primaryProviders(env)`: Gemini 4 Neon, then OpenAI). Only `ok: true` entries with distinct model names enter the chain.
 * `providerOptions`: optional per-provider failover settings keyed by provider name (`gemini`, `openai`).
 * `maxTokens`: the output limit of one reply, the same for every engine.
 * `ownBarred(id)`: whether the model's own provider may not begin a review now (its account was read as empty:
 * modelBalance.js `exhausted`). Then it is not the fallback of a review another provider could not begin either.
 * `slowMaxMs`: the time limit of a review by a model that writes slowly, or that was not timed (models.js).
 * @returns {{
 *   engines: Record<string, { name: string, complete: Function, maxMs?: number, providerCount?: number, usable?: () => boolean, continues?: (name: unknown) => boolean, status?: () => object }>,
 *   modelMeta: Record<string, { label: string, minutes: null }> | null,
 *   firstFor: string | null,
 *   chain: string[],
 *   billedNow: (id: string) => boolean,
 *   failoverStatus: () => object,
 * }}
 * `modelMeta`: what a page is told of a model whose writer is one of several — its names, and no time promised.
 * `firstFor`: the id of the model backed by a failover chain, or null.
 * `chain`: ordered provider labels active for the default model (e.g. `['gemini', 'openai', 'deepseek']`).
 * `billedNow(id)`: whether a review of this model begun now would be written by the model's own provider, so that
 * its account's balance is the one that matters (modelBalance.js). False while any primary provider is up.
 */
export function buildAgentEngines({
  offer,
  first = null,
  primaries = null,
  providerOptions = null,
  clientFor,
  fetchImpl,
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
  const engineOf = (m, isPrimary = false) => {
    const opts = isPrimary ? (providerOptions?.[m.provider] ?? null) : null;
    const client = m.api === 'gemini' ? undefined : clientFor(m);
    return {
      name: m.model,
      label: m.provider,
      complete: completeFor(m, { client, ...(fetchImpl ? { fetchImpl } : {}), maxTokens }),
      ...(opts?.outOfCreditMs != null ? { outOfCreditMs: opts.outOfCreditMs } : {}),
      ...(opts?.maxRestMs != null ? { maxRestMs: opts.maxRestMs } : {}),
      ...(opts?.sharedCooldown ? { sharedCooldown: opts.sharedCooldown } : {}),
      ...(opts?.dailyBudget ? { dailyBudget: opts.dailyBudget } : {}),
    };
  };
  const requestedPrimaries = Array.isArray(primaries) ? primaries : (first ? [first] : []);
  const engines = {};
  let firstFor = null;
  let ownName = null;
  /** @type {PrimarySpec[]} */
  let activePrimaries = [];
  for (const m of offer.models) {
    const own = { ...engineOf(m, false), ...(writesSlowly(m.id) ? { maxMs: slowMaxMs } : {}) };
    // Two engines of one name could not be told apart on a stored review or a checkpoint: skip collisions.
    if (m.id === offer.default && requestedPrimaries.length > 0) {
      const seen = new Set([m.model]);
      const valid = [];
      for (const p of requestedPrimaries) {
        if (!p?.ok || !p.model || seen.has(p.model)) continue;
        seen.add(p.model);
        valid.push(p);
      }
      if (valid.length > 0) {
        const guarded = typeof ownBarred === 'function' ? { ...own, barred: () => ownBarred(m.id) === true } : own;
        engines[m.id] = createFailover({
          engines: [...valid.map((p) => engineOf(p, true)), guarded],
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
        activePrimaries = valid;
        continue;
      }
    }
    engines[m.id] = own;
  }
  const defaultProvider = offer.default
    ? (offer.models.find((m) => m.id === offer.default)?.provider ?? null)
    : null;
  const chain = firstFor
    ? [...activePrimaries.map((p) => p.provider), ...(defaultProvider ? [defaultProvider] : [])]
    : (defaultProvider ? [defaultProvider] : []);
  return {
    engines,
    modelMeta: firstFor
      ? { [firstFor]: { label: `${activePrimaries.map((p) => p.model).join(' / ')} / ${modelLabel(firstFor)}`, minutes: null } }
      : null,
    firstFor,
    chain,
    billedNow: (id) => {
      if (id !== firstFor) return true;
      const e = engines[id];
      if (e.name === ownName) return true;
      const providers = e.status?.()?.providers;
      if (Array.isArray(providers) && providers.length > 1) {
        return providers.slice(0, -1).every((p) => p.state === 'barred');
      }
      return e.status?.().primary?.reason === 'daily_budget_cap';
    },
    failoverStatus: () => (
      firstFor && typeof engines[firstFor]?.status === 'function'
        ? engines[firstFor].status()
        : { configured: false, activeProvider: defaultProvider }
    ),
  };
}
