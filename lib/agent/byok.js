/**
 * Stateless Web BYOK (Bring Your Own Key) helpers for DeepSeek & allowlisted OpenAI-compatible providers.
 *
 * Security & privacy boundaries (ADR-003 & ADR-008):
 * - Keys are read ONLY from request headers (`X-Byok-Api-Key` or legacy `X-DeepSeek-Api-Key`),
 *   never query strings or request bodies.
 * - Upstream `baseURL` is strictly resolved from the frozen server-side allowlist in
 *   `lib/agent/byokProviders.js` (never caller-supplied) to prevent SSRF and open-proxy abuse.
 * - Keys are NEVER persisted on disk/GCS/Cloud Tasks, NEVER registered into process-wide global
 *   `KNOWN_SECRETS` RAM, NEVER written to logs/chat-logs, and NEVER placed into LLM prompts,
 *   tool inputs, tool outputs, or review payloads.
 * - Errors are mapped solely from HTTP status / error prototype class (`reviewFailure`), never
 *   exposing upstream error text or headers.
 */
import { openAiCompatible } from './loop.js';
import { DEFAULT_DEEPSEEK_MODEL, LEGACY_DEEPSEEK_MODELS, resolveDeepSeekConfig } from '../llmConfig.js';
import { reviewFailure } from './modelFailure.js';
import { createWebSearch } from './webSearch.js';
import {
  BYOK_API_KEY_HEADER,
  BYOK_LEGACY_DEEPSEEK_HEADER,
  BYOK_MODEL_HEADER,
  BYOK_PROVIDER_HEADER,
  BYOK_PROVIDERS,
  BYOK_PROVIDER_IDS,
  DEFAULT_BYOK_PROVIDER,
  clampByokMaxTokens,
  getByokProvider,
  isValidByokKey,
  isValidByokModel,
} from './byokProviders.js';

export {
  BYOK_API_KEY_HEADER,
  BYOK_MODEL_HEADER,
  BYOK_PROVIDER_HEADER,
  BYOK_PROVIDERS,
  BYOK_PROVIDER_IDS,
  DEFAULT_BYOK_PROVIDER,
  getByokProvider,
  isValidByokKey,
  isValidByokModel,
};

export const BYOK_HEADER = BYOK_LEGACY_DEEPSEEK_HEADER;
export const BYOK_BASE_URL = 'https://api.deepseek.com';
export const BYOK_MODEL_ID = DEFAULT_DEEPSEEK_MODEL;
export const BYOK_MAX_TOKENS = 32_768;
export const BYOK_REVIEW_MAX_MS = 15 * 60_000;
export const BYOK_CHAT_MAX_MS = 120_000;
export const BYOK_KEEPALIVE_MS = 15_000;

/** Explicit disabled webSearch so BYOK runs never fall back to the server's DEEPSEEK_API_KEY. */
export const createDisabledWebSearch = () => createWebSearch({ apiKey: null });

function readHeader(req, name) {
  return typeof req?.get === 'function' ? req.get(name) : req?.headers?.[name];
}

/**
 * Parse and validate optional BYOK headers (`X-Byok-Api-Key` + `X-Byok-Provider` + `X-Byok-Model`,
 * or backward-compatible `X-DeepSeek-Api-Key`) from an Express-like request.
 *
 * @param {{ headers?: Record<string, unknown>, get?: (name: string) => unknown }} req
 * @returns {{ present: false, key: null, provider: null, model: null, error: null }
 *   | { present: true, key: string, provider: string, model: string | null, error: null }
 *   | { present: true, key: null, provider: string | null, model: null, error: 'byok_invalid_key' | 'byok_unsupported_provider' | 'byok_invalid_model' }}
 */
export function parseByokHeader(req) {
  const modernKey = readHeader(req, BYOK_API_KEY_HEADER);
  const legacyKey = readHeader(req, BYOK_LEGACY_DEEPSEEK_HEADER);
  const hasModern = modernKey != null && modernKey !== '';
  const raw = hasModern ? modernKey : legacyKey;
  if (raw == null || raw === '') {
    return { present: false, key: null, provider: null, model: null, error: null };
  }
  if (typeof raw !== 'string') {
    return { present: true, key: null, provider: null, model: null, error: 'byok_invalid_key' };
  }
  const trimmedKey = raw.trim();
  if (!trimmedKey) {
    return { present: false, key: null, provider: null, model: null, error: null };
  }

  const rawProvider = readHeader(req, BYOK_PROVIDER_HEADER);
  let providerId = DEFAULT_BYOK_PROVIDER;
  if (rawProvider != null && rawProvider !== '') {
    if (typeof rawProvider !== 'string') {
      return { present: true, key: null, provider: null, model: null, error: 'byok_unsupported_provider' };
    }
    const cleaned = rawProvider.trim().toLowerCase();
    if (cleaned) providerId = cleaned;
  }
  const spec = getByokProvider(providerId);
  if (!spec) {
    return { present: true, key: null, provider: null, model: null, error: 'byok_unsupported_provider' };
  }
  if (!isValidByokKey(spec.id, trimmedKey)) {
    return { present: true, key: null, provider: spec.id, model: null, error: 'byok_invalid_key' };
  }

  const rawModel = readHeader(req, BYOK_MODEL_HEADER);
  let model = null;
  if (rawModel != null && rawModel !== '') {
    if (typeof rawModel !== 'string') {
      return { present: true, key: null, provider: spec.id, model: null, error: 'byok_invalid_model' };
    }
    const cleanedModel = rawModel.trim();
    if (cleanedModel) {
      if (!isValidByokModel(cleanedModel)) {
        return { present: true, key: null, provider: spec.id, model: null, error: 'byok_invalid_model' };
      }
      model = spec.id === 'deepseek' && LEGACY_DEEPSEEK_MODELS.has(cleanedModel.toLowerCase())
        ? DEFAULT_DEEPSEEK_MODEL
        : cleanedModel;
    }
  }

  return { present: true, key: trimmedKey, provider: spec.id, model, error: null };
}

/**
 * Map a provider error during a BYOK run to a safe, fixed machine error code.
 * Reads ONLY HTTP status and error class via `reviewFailure` — never `error.message`.
 * @param {unknown} error
 * @returns {'byok_invalid_key' | 'byok_insufficient_balance' | 'byok_rate_limited' | 'byok_unavailable' | 'timeout' | 'failed'}
 */
export function byokErrorCode(error) {
  const { reason } = reviewFailure(error);
  if (reason === 'model_refused_the_key') return 'byok_invalid_key';
  if (reason === 'model_out_of_credit') return 'byok_insufficient_balance';
  if (reason === 'model_rate_limited') return 'byok_rate_limited';
  if (reason === 'model_unavailable') return 'byok_unavailable';
  if (reason === 'timeout') return 'timeout';
  return 'failed';
}

/**
 * In-memory concurrency guard for BYOK requests so user-funded streams cannot exhaust Cloud Run
 * memory or request slots, without consuming the site's paid LLM budget.
 * @param {{ perCallerMax?: number, globalMax?: number }} [opts]
 */
export function createByokConcurrencyGuard({ perCallerMax = 2, globalMax = 20 } = {}) {
  /** @type {Map<string, number>} */
  const byCaller = new Map();
  let activeGlobal = 0;

  return {
    /**
     * @param {string} callerKey
     * @returns {{ ok: true, release: () => void } | { ok: false, status: number, code: string, error: string, retryAfterSec: number }}
     */
    tryAcquire(callerKey) {
      const k = String(callerKey ?? 'unknown');
      const cur = byCaller.get(k) ?? 0;
      if (cur >= perCallerMax) {
        return {
          ok: false,
          status: 429,
          code: 'rate_limited',
          error: 'Too many concurrent requests with your API key',
          retryAfterSec: 15,
        };
      }
      if (activeGlobal >= globalMax) {
        return {
          ok: false,
          status: 503,
          code: 'busy',
          error: 'Server busy; try again shortly',
          retryAfterSec: 15,
        };
      }
      byCaller.set(k, cur + 1);
      activeGlobal += 1;
      let released = false;
      return {
        ok: true,
        release() {
          if (released) return;
          released = true;
          activeGlobal = Math.max(0, activeGlobal - 1);
          const next = (byCaller.get(k) ?? 1) - 1;
          if (next <= 0) byCaller.delete(k);
          else byCaller.set(k, next);
        },
      };
    },
    counts() {
      return { global: activeGlobal, callers: byCaller.size };
    },
  };
}

/**
 * Create an ephemeral, request-scoped BYOK execution factory backed strictly by the allowlisted
 * OpenAI-compatible provider catalog (`lib/agent/byokProviders.js`).
 * The caller's key lives strictly inside the returned closure for a single request and is
 * never registered globally, persisted, or exposed to prompts/tools/logs.
 *
 * @param {{
 *   clientFor: (o: { baseURL: string, apiKey: string }) => { chat: { completions: { create: Function } } },
 *   env?: Record<string, string | undefined>,
 *   maxTokens?: number,
 * }} o
 */
export function createByokFactory({ clientFor, env = process.env, maxTokens = BYOK_MAX_TOKENS }) {
  /**
   * @param {string} apiKey
   * @param {{ thinking?: 'enabled' | 'disabled', provider?: string, model?: string | null }} [opts]
   */
  return function buildByokRuntime(apiKey, { thinking = 'enabled', provider = DEFAULT_BYOK_PROVIDER, model = null } = {}) {
    const spec = getByokProvider(provider);
    if (!spec) {
      throw Object.assign(new Error('byok_unsupported_provider'), { code: 'byok_unsupported_provider' });
    }
    if (!isValidByokKey(spec.id, apiKey)) {
      throw Object.assign(new Error('byok_invalid_key'), { code: 'byok_invalid_key' });
    }
    let resolvedModel = spec.id === 'deepseek' ? resolveDeepSeekConfig(env).model : spec.defaultModel;
    if (typeof model === 'string' && model.trim()) {
      const cleaned = model.trim();
      if (!isValidByokModel(cleaned)) {
        throw Object.assign(new Error('byok_invalid_model'), { code: 'byok_invalid_model' });
      }
      resolvedModel = spec.id === 'deepseek' && LEGACY_DEEPSEEK_MODELS.has(cleaned.toLowerCase())
        ? DEFAULT_DEEPSEEK_MODEL
        : cleaned;
    }

    const mode = thinking === 'disabled' ? 'disabled' : (env.DEEP_REVIEW_THINKING === 'disabled' ? 'disabled' : 'enabled');
    const client = clientFor({ baseURL: spec.baseURL, apiKey: apiKey.trim() });
    const extraBody = spec.supportsThinking ? { thinking: { type: mode } } : {};
    const effectiveMaxTokens = clampByokMaxTokens(spec, resolvedModel, maxTokens);
    const complete = openAiCompatible({
      client,
      model: resolvedModel,
      extraBody,
      maxTokens: effectiveMaxTokens,
    });
    // BYOK web search bills ONLY the user's own DeepSeek key (or stays disabled when AGENT_WEB_SEARCH=0).
    // Non-DeepSeek BYOK providers never fall back to the server's DEEPSEEK_API_KEY.
    const webSearch = spec.supportsWebSearch && env.AGENT_WEB_SEARCH !== '0'
      ? createWebSearch({ apiKey: apiKey.trim() })
      : createDisabledWebSearch();
    return { complete, webSearch, provider: spec.id, model: resolvedModel };
  };
}
