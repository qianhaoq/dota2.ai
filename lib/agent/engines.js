/**
 * The engines behind the models a server offers (providers.js → what service.js runs).
 * One OpenAI-compatible engine per catalog model id (DeepSeek by default). Clients are
 * passed in, so this module is pure and the wiring can be tested without network IO.
 */
import { openAiCompatible } from './loop.js';
import { writesSlowly } from './models.js';

/**
 * @param {{
 *   offer: { default: string | null, models: { id: string, provider: string, model: string, baseURL: string, apiKey: string, extraBody?: object }[] },
 *   clientFor: (settings: { baseURL: string, apiKey: string }) => any,
 *   slowMaxMs: number,
 *   maxTokens: number,
 * }} o
 * @returns {{
 *   engines: Record<string, { name: string, label: string, complete: Function, maxMs?: number }>,
 *   modelMeta: null,
 *   firstFor: null,
 *   chain: string[],
 *   billedNow: (id: string) => boolean,
 *   failoverStatus: () => { configured: false, activeProvider: string | null },
 * }}
 */
export function buildAgentEngines({
  offer,
  clientFor,
  slowMaxMs,
  maxTokens,
}) {
  const engines = {};
  for (const m of offer.models) {
    const client = clientFor(m);
    const complete = openAiCompatible({ client, model: m.model, extraBody: m.extraBody, maxTokens });
    // Only the interrupted review's retry and a separate, time-limited
    // player clip pass may request less reasoning. Keep the primary, explicit
    // configuration, output ceiling and any other engine unchanged.
    const canLowerEffort = m.provider === 'deepseek' && m.id === 'deepseek-flash' && m.model === 'deepseek-flash'
      && m.extraBody?.thinking?.type === 'enabled' && m.extraBody.reasoning_effort == null;
    engines[m.id] = {
      name: m.model,
      label: m.provider,
      complete: request => {
        const clips = request.playerClips === true && request.tools?.length === 1
          && request.tools[0]?.name === 'submit_players';
        return complete(canLowerEffort && (request.retryReview || clips) && request.extraBody?.thinking?.type !== 'disabled'
          ? { ...request, extraBody: { reasoning_effort: 'low', ...request.extraBody } }
          : request);
      },
      ...(writesSlowly(m.id) ? { maxMs: slowMaxMs } : {}),
    };
  }
  const defaultProvider = offer.default
    ? (offer.models.find((m) => m.id === offer.default)?.provider ?? null)
    : null;
  return {
    engines,
    modelMeta: null,
    firstFor: null,
    chain: defaultProvider ? [defaultProvider] : [],
    billedNow: () => true,
    failoverStatus: () => ({ configured: false, activeProvider: defaultProvider }),
  };
}
