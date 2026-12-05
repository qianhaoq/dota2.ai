/**
 * Stateless Web BYOK (Bring Your Own Key) helpers for DeepSeek.
 *
 * Security & privacy boundaries (ADR-008):
 * - Keys are read ONLY from the `X-DeepSeek-Api-Key` request header (never query string or body).
 * - Upstream endpoint is strictly hardcoded to `https://api.deepseek.com` (never caller-supplied)
 *   to prevent SSRF and open-proxy abuse.
 * - Keys are NEVER persisted on disk/GCS/Cloud Tasks, NEVER registered into process-wide global
 *   `KNOWN_SECRETS` RAM, NEVER written to logs/chat-logs, and NEVER placed into LLM prompts,
 *   tool inputs, tool outputs, or review payloads.
 * - Errors are mapped solely from HTTP status / error prototype class (`reviewFailure`), never
 *   exposing upstream error text or headers.
 */
import { openAiCompatible } from './loop.js';
import { DEFAULT_DEEPSEEK_MODEL, resolveDeepSeekConfig } from '../llmConfig.js';
import { reviewFailure } from './modelFailure.js';
import { createWebSearch } from './webSearch.js';

export const BYOK_HEADER = 'x-deepseek-api-key';
export const BYOK_BASE_URL = 'https://api.deepseek.com';
export const BYOK_MODEL_ID = DEFAULT_DEEPSEEK_MODEL;
export const BYOK_MAX_TOKENS = 32_768;
export const BYOK_REVIEW_MAX_MS = 15 * 60_000;
export const BYOK_CHAT_MAX_MS = 120_000;
export const BYOK_KEEPALIVE_MS = 15_000;

/** Explicit disabled webSearch so BYOK runs never fall back to the server's DEEPSEEK_API_KEY. */
export const createDisabledWebSearch = () => createWebSearch({ apiKey: null });

/** Strict DeepSeek API key format (ASCII `sk-...`, no whitespace/newlines/control chars). */
const DEEPSEEK_KEY_RE = /^sk-[A-Za-z0-9_-]{12,256}$/;

/**
 * Parse and validate an optional `X-DeepSeek-Api-Key` header from an Express-like request.
 * @param {{ headers?: Record<string, unknown>, get?: (name: string) => unknown }} req
 * @returns {{ present: false, key: null, error: null } | { present: true, key: string, error: null } | { present: true, key: null, error: 'byok_invalid_key' }}
 */
export function parseByokHeader(req) {
  const raw = typeof req?.get === 'function' ? req.get(BYOK_HEADER) : req?.headers?.[BYOK_HEADER];
  if (raw == null || raw === '') return { present: false, key: null, error: null };
  if (typeof raw !== 'string') return { present: true, key: null, error: 'byok_invalid_key' };
  const trimmed = raw.trim();
  if (!trimmed) return { present: false, key: null, error: null };
  if (!DEEPSEEK_KEY_RE.test(trimmed)) return { present: true, key: null, error: 'byok_invalid_key' };
  return { present: true, key: trimmed, error: null };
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
 * Create an ephemeral, request-scoped DeepSeek BYOK execution factory.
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
  return function buildByokRuntime(apiKey, { thinking = 'enabled' } = {}) {
    if (typeof apiKey !== 'string' || !DEEPSEEK_KEY_RE.test(apiKey)) {
      throw Object.assign(new Error('byok_invalid_key'), { code: 'byok_invalid_key' });
    }
    const cfg = resolveDeepSeekConfig(env);
    const mode = thinking === 'disabled' ? 'disabled' : (env.DEEP_REVIEW_THINKING === 'disabled' ? 'disabled' : 'enabled');
    const client = clientFor({ baseURL: BYOK_BASE_URL, apiKey });
    const complete = openAiCompatible({
      client,
      model: cfg.model,
      extraBody: { thinking: { type: mode } },
      maxTokens,
    });
    // BYOK web search bills ONLY the user's own DeepSeek key (or stays disabled when AGENT_WEB_SEARCH=0).
    // Never falls back to the server's DEEPSEEK_API_KEY.
    const webSearch = createWebSearch({ apiKey: env.AGENT_WEB_SEARCH === '0' ? null : apiKey });
    return { complete, webSearch, model: BYOK_MODEL_ID };
  };
}
