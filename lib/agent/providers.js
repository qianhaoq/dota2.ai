/**
 * Provider settings for the review agent. Pure: reads an env object,
 * returns the settings for each provider's client. No key is ever
 * returned in a loggable field other than `apiKey`. Server and scripts only:
 * a page imports models.js (ids and names), never this file.
 *
 * - deepseek: DEEPSEEK_API_KEY, model from DEEPSEEK_MODEL (default
 *   deepseek-flash = DeepSeek 4.1 Flash). The deep review is an offline job
 *   with no 40 s deadline, so thinking is ON unless DEEP_REVIEW_THINKING=disabled
 *   (the server's DEEPSEEK_THINKING default stays off for its streaming routes).
 * - gemini: GEMINI_API_KEY, model from GEMINI_MODEL (default `gemini-4-neon` = Gemini 4 Neon).
 *   Not a model of its own in the catalog: on a server that has it, Gemini is asked FIRST ahead of
 *   DeepSeek across all 5 site AI surfaces (`geminiAsked` / `primaryProviders`, failover.js).
 *   Called through Google's native REST API (`api: 'gemini'`, gemini.js) so `thoughtSignature`
 *   tokens round-trip intact across multi-turn tool loops and checkpoints. GEMINI_THINKING_LEVEL
 *   (`low` | `medium` | `high` | `xhigh`) overrides the model's default (`high`).
 * - openai: scripts-only (`scripts/deep-review.mjs --provider openai`, `scripts/eval-run.mjs --provider openai`).
 *   Not used by the live site (`primaryProviders` never returns OpenAI). Requires OPENAI_API_KEY and OPENAI_MODEL,
 *   called through OpenAI's Responses API (`api: 'responses'`, openaiResponses.js). OPENAI_REASONING_EFFORT, when
 *   set to a value the API knows, is the effort asked for; unset, the model's own default stands.
 */
import { looksLikeCredential, resolveDeepSeekConfig } from '../llmConfig.js';
import { DEFAULT_GEMINI_MODEL, GEMINI_BASE_URL, GEMINI_THINKING_LEVELS } from './gemini.js';
import { AGENT_MODEL_IDS, DEFAULT_AGENT_MODEL } from './models.js';

export { DEFAULT_GEMINI_MODEL };

/** The providers a model of the catalog can be. Gemini & OpenAI are not catalog entries: they sit ahead of DeepSeek in `primaryProviders`. */
export const DEEP_REVIEW_PROVIDERS = ['deepseek'];
/** Offered when DEEPSEEK_API_KEY is set. */
export const DEFAULT_OFFERED_MODELS = Object.freeze(['deepseek-flash']);

const OPENAI_BASE_URL = 'https://api.openai.com/v1';
const MODEL_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
/** Reasoning efforts OpenAI's API knows (which of them a model takes is the model's: GPT-6.2 Sol refuses "none"). */
const OPENAI_EFFORTS = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);

/**
 * @param {'deepseek' | 'openai' | 'gemini'} provider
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
  if (provider === 'gemini') {
    const key = typeof env.GEMINI_API_KEY === 'string' ? env.GEMINI_API_KEY.trim() : '';
    if (!key) return { ok: false, error: 'missing_key', needs: 'GEMINI_API_KEY' };
    const rawModel = model ?? (typeof env.GEMINI_MODEL === 'string' ? env.GEMINI_MODEL.trim() : '');
    // Default to Gemini 4 Neon when GEMINI_MODEL is unset; reject malformed or credential-shaped explicit values.
    const named = rawModel || DEFAULT_GEMINI_MODEL;
    if (!MODEL_NAME.test(named) || looksLikeCredential(named)) {
      return { ok: false, error: 'missing_model', needs: 'GEMINI_MODEL' };
    }
    const asked = String(env.GEMINI_THINKING_LEVEL ?? '').trim().toLowerCase();
    const thinkingLevel = GEMINI_THINKING_LEVELS.has(asked)
      ? asked
      : (thinking === 'disabled' ? 'low' : null);
    return {
      ok: true,
      provider,
      baseURL: GEMINI_BASE_URL,
      apiKey: key,
      model: named,
      thinking: thinkingLevel ?? 'default',
      extraBody: {},
      api: 'gemini',
      thinkingLevel,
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
 * @returns {{ ok: true, provider: string, baseURL: string, apiKey: string, model: string, thinking: string, extraBody: object, api?: 'responses' | 'gemini', effort?: string | null, thinkingLevel?: string | null } | { ok: false, error: 'unknown_provider' | 'missing_key' | 'missing_model', needs?: string }}
 */
export function deepReviewProvider(name, env = {}) {
  return DEEP_REVIEW_PROVIDERS.includes(name) ? settings(name, null, env) : { ok: false, error: 'unknown_provider' };
}

/**
 * Gemini settings when `GEMINI_API_KEY` is configured, or null when unset. Defaults to `gemini-4-neon`
 * unless `GEMINI_MODEL` overrides it (invalid or credential-shaped explicit values return `missing_model`).
 * @param {Record<string, string | undefined>} [env]
 * @returns {ReturnType<typeof deepReviewProvider> | null}
 */
export function geminiAsked(env = {}) {
  const key = typeof env.GEMINI_API_KEY === 'string' ? env.GEMINI_API_KEY.trim() : '';
  return key ? settings('gemini', null, env) : null;
}

/**
 * OpenAI settings for offline CLI / evaluation scripts (`scripts/deep-review.mjs`, `lib/agent/evalRun.js`),
 * or null when OPENAI_API_KEY is unset. Not used on the live site (use `primaryProviders` for live failover).
 * @param {Record<string, string | undefined>} [env]
 * @returns {ReturnType<typeof deepReviewProvider> | null}
 */
export function firstAsked(env = {}) {
  return env.OPENAI_API_KEY ? settings('openai', null, env) : null;
}

/**
 * Ordered list of primary providers asked before DeepSeek on the live site:
 * Gemini (`gemini-4-neon`) primary, with DeepSeek as fallback. OpenAI/GPT is excluded from live traffic.
 * Invalid entries (e.g. GEMINI_API_KEY set with malformed GEMINI_MODEL) are returned with `ok: false` so
 * startup can log a zero-secret warning while falling back cleanly to DeepSeek.
 * @param {Record<string, string | undefined>} [env]
 * @returns {Array<ReturnType<typeof deepReviewProvider> & { provider?: string }>}
 */
export function primaryProviders(env = {}) {
  const list = [];
  const gem = geminiAsked(env);
  if (gem) list.push(gem.ok ? gem : { ...gem, provider: 'gemini' });
  return list;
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
