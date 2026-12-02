/**
 * Provider settings for the review agent. Pure: reads an env object,
 * returns the settings for an OpenAI-compatible client. No key is ever
 * returned in a loggable field other than `apiKey`. Server and scripts only:
 * a page imports models.js (ids and names), never this file.
 *
 * - deepseek: DEEPSEEK_API_KEY, model from DEEPSEEK_MODEL (default
 *   deepseek-flash = DeepSeek 4.1 Flash). The deep review is an offline job
 *   with no 40 s deadline, so thinking is ON unless DEEP_REVIEW_THINKING=disabled
 *   (the server's DEEPSEEK_THINKING default stays off for its streaming routes).
 * - openai: OPENAI_API_KEY and OPENAI_MODEL, both needed: no model is assumed, the owner names the one to pay
 *   for. Not a model of its own in the catalog: on a server that has it, it is asked before the default model's
 *   own provider, which answers when it cannot (`firstAsked`, failover.js; owner, 2026-12-02, #633).
 *   Called through OpenAI's Responses API (`api: 'responses'`, openaiResponses.js), not the chat API the others
 *   share: its models reason and call tools together only there (model pages, read 2026-12-02: GPT-6.1 Terra
 *   "Tool calling requires the Responses API"; GPT-6 Luna over the chat API calls functions only with reasoning
 *   off). OPENAI_REASONING_EFFORT, when set to a value the API knows, is the effort asked for; unset, the
 *   model's own default stands (`thinking` then says "default").
 */
import { looksLikeCredential, resolveDeepSeekConfig } from '../llmConfig.js';
import { AGENT_MODEL_IDS, DEFAULT_AGENT_MODEL } from './models.js';

/** The providers a model of the catalog can be. OpenAI is not one: it is only ever asked first (`firstAsked`). */
export const DEEP_REVIEW_PROVIDERS = ['deepseek'];
/** Offered when DEEPSEEK_API_KEY is set. */
export const DEFAULT_OFFERED_MODELS = Object.freeze(['deepseek-flash']);

const OPENAI_BASE_URL = 'https://api.openai.com/v1';
const MODEL_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
/** Reasoning efforts OpenAI's API knows (which of them a model takes is the model's: GPT-6.2 Sol refuses "none"). */
const OPENAI_EFFORTS = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);

/**
 * @param {'deepseek' | 'openai'} provider
 * @param {string | null} model the upstream model name, or null for the provider's own (env, then default)
 */
function settings(provider, model, env) {
  const thinking = env.DEEP_REVIEW_THINKING === 'disabled' ? 'disabled' : 'enabled';
  if (provider === 'deepseek') {
    if (!env.DEEPSEEK_API_KEY) return { ok: false, error: 'missing_key', needs: 'DEEPSEEK_API_KEY' };
    return {
      ok: true,
      provider,
      baseURL: 'https://api.deepseek.com',
      apiKey: env.DEEPSEEK_API_KEY,
      model: model ?? resolveDeepSeekConfig(env).model,
      thinking,
      extraBody: { thinking: { type: thinking } },
    };
  }
  if (provider === 'openai') {
    if (!env.OPENAI_API_KEY) return { ok: false, error: 'missing_key', needs: 'OPENAI_API_KEY' };
    const named = model ?? (typeof env.OPENAI_MODEL === 'string' ? env.OPENAI_MODEL.trim() : '');
    // A name that is not one (or a key pasted into the wrong variable) is no model: nothing of it is sent or logged.
    if (!named || !MODEL_NAME.test(named) || looksLikeCredential(named)) return { ok: false, error: 'missing_model', needs: 'OPENAI_MODEL' };
    const asked = String(env.OPENAI_REASONING_EFFORT ?? '').trim();
    const effort = OPENAI_EFFORTS.has(asked) ? asked : null;
    return {
      ok: true,
      provider,
      baseURL: OPENAI_BASE_URL,
      apiKey: env.OPENAI_API_KEY,
      model: named,
      thinking: effort ?? 'default',
      extraBody: {},
      api: 'responses',
      effort,
    };
  }
  return { ok: false, error: 'unknown_provider' };
}

/**
 * A catalog provider's settings with the model its own env names.
 * @param {string} name
 * @param {Record<string, string | undefined>} [env]
 * @returns {{ ok: true, provider: string, baseURL: string, apiKey: string, model: string, thinking: string, extraBody: object, api?: 'responses', effort?: string | null } | { ok: false, error: 'unknown_provider' | 'missing_key' | 'missing_model', needs?: string }}
 */
export function deepReviewProvider(name, env = {}) {
  return DEEP_REVIEW_PROVIDERS.includes(name) ? settings(name, null, env) : { ok: false, error: 'unknown_provider' };
}

/**
 * The provider asked before the default model's own, or null when none is asked for (no OPENAI_API_KEY): OpenAI,
 * whose balance the owner wants spent first. With the key and no usable OPENAI_MODEL it is not ok, and says which
 * variable is missing, so the server can say so and go on with the default model alone.
 * @returns {ReturnType<typeof deepReviewProvider> | null}
 */
export function firstAsked(env = {}) {
  return env.OPENAI_API_KEY ? settings('openai', null, env) : null;
}

/** A model id of models.js → its provider and the model name sent upstream (null: the provider's own). */
const BY_ID = {
  // DEEPSEEK_MODEL decides what the DeepSeek entry sends.
  'deepseek-flash': ['deepseek', null],
};

/**
 * The settings for one model id of models.js.
 * @returns {ReturnType<typeof deepReviewProvider> & { id?: string }}
 */
export function agentModel(id, env = {}) {
  const spec = Object.hasOwn(BY_ID, id) ? BY_ID[id] : null;
  if (!spec) return { ok: false, error: 'unknown_provider' };
  const out = settings(spec[0], spec[1], env);
  return out.ok ? { ...out, id } : out;
}

/**
 * The models this server offers: DeepSeek's, when DEEPSEEK_API_KEY is set (OpenAI is not one of them: `firstAsked`).
 * @returns {{ default: string | null, models: (ReturnType<typeof agentModel> & { ok: true, id: string })[], skipped: { id: string, error: string, needs?: string }[] }}
 */
export function agentModels(env = {}) {
  const models = [];
  const skipped = [];
  for (const id of AGENT_MODEL_IDS) {
    if (!DEFAULT_OFFERED_MODELS.includes(id)) continue;
    const m = agentModel(id, env);
    if (m.ok) models.push(m); else skipped.push({ id, error: m.error, ...(m.needs ? { needs: m.needs } : {}) });
  }
  return { default: models.find((m) => m.id === DEFAULT_AGENT_MODEL)?.id ?? models[0]?.id ?? null, models, skipped };
}
