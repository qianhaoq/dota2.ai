/**
 * The models the evaluation and probe scripts may call. Scripts only — never the site: what a visitor's review is
 * written by is providers.js (DeepSeek, with OpenAI asked first where it is set up: #447, #633), and nothing here changes that. Pure: reads an env object and
 * returns the settings for an OpenAI-compatible client. No key is returned in a loggable field other than `apiKey`.
 *
 * - deepseek: providers.js's own settings (the model the site runs).
 * - glm: GLM_API_KEY, Zhipu's OpenAI-compatible endpoint, GLM-5.3 Flash (`glm-5.3-flash`) unless GLM_MODEL names
 *   another. For a judge that is not the model whose reviews it grades, and for comparing a review written by
 *   another model. Checked live on 2026-11-25 and again on 2026-12-02: tool calls come back in the OpenAI shape;
 *   the 5.3 models always think and answer `thinking: disabled` with error 1210, so "disabled"
 *   (DEEP_REVIEW_THINKING) is sent as `reasoning_effort: low` (low | high | max; the provider's default is max).
 *   GLM_REASONING_EFFORT names one directly. The account behind this key has no balance endpoint known here: a
 *   run on it is held to its budget by modelBalance.js's estimatedBalance, not by a balance read.
 */
import { deepReviewProvider } from './providers.js';

export const EVAL_PROVIDERS = Object.freeze(['deepseek', 'glm']);
export const DEFAULT_GLM_MODEL = 'glm-5.3-flash';
const GLM_BASE_URL = 'https://open.bigmodel.cn/api/paas/v4';
const MODEL_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const EFFORTS = new Set(['low', 'high', 'max']);

const named = (v, fallback) => (typeof v === 'string' && MODEL_NAME.test(v.trim()) ? v.trim() : fallback);

/**
 * @param {string} name one of EVAL_PROVIDERS
 * @param {Record<string, string | undefined>} [env]
 * @returns {{ ok: true, provider: string, baseURL: string, apiKey: string, model: string, thinking: 'enabled' | 'disabled', extraBody: object } | { ok: false, error: 'unknown_provider' | 'missing_key', needs?: string }}
 */
export function evalProvider(name, env = {}) {
  if (name === 'deepseek') return deepReviewProvider('deepseek', env);
  if (name === 'glm') {
    if (!env.GLM_API_KEY) return { ok: false, error: 'missing_key', needs: 'GLM_API_KEY' };
    const thinking = env.DEEP_REVIEW_THINKING === 'disabled' ? 'disabled' : 'enabled';
    const asked = String(env.GLM_REASONING_EFFORT ?? '').trim();
    const effort = EFFORTS.has(asked) ? asked : thinking === 'disabled' ? 'low' : null;
    return {
      ok: true,
      provider: 'glm',
      baseURL: GLM_BASE_URL,
      apiKey: env.GLM_API_KEY,
      model: named(env.GLM_MODEL, DEFAULT_GLM_MODEL),
      thinking,
      extraBody: { thinking: { type: 'enabled' }, ...(effort ? { reasoning_effort: effort } : {}) },
    };
  }
  return { ok: false, error: 'unknown_provider' };
}
