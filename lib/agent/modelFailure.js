/**
 * Why a model call failed, as a word the log and the page can use. On its own so that what asks several providers
 * in turn (failover.js) and what runs a review (service/reviewRunner.js) read a failure the same way.
 */

/**
 * OpenAI's "this account has no credit left": HTTP 429 like a rate limit, told apart by the error's code or type
 * (error codes guide, read 2026-12-02: code `credit_balance_exhausted`, while the type "can still be
 * `insufficient_quota`", which was also the older code).
 */
const OUT_OF_CREDIT = new Set(['insufficient_quota', 'credit_balance_exhausted']);
/** Google Gemini reports invalid/expired API keys as HTTP 400 with ErrorInfo.reason `API_KEY_INVALID` → `invalid_api_key`. */
const INVALID_KEY_CODES = new Set(['invalid_api_key', 'api_key_invalid']);

/**
 * From the error's HTTP status, its class and the provider's machine code only: its message is the provider's
 * text and is never logged or passed on.
 * @returns {{ reason: 'model_out_of_credit' | 'model_refused_the_key' | 'model_rate_limited' | 'model_unavailable' | 'timeout' | 'error', status: number | null }}
 */
export function reviewFailure(error) {
  const status = Number.isInteger(error?.status) ? error.status : null;
  const kinds = new Set(typeof error?.name === 'string' ? [error.name] : []);
  for (let p = error && typeof error === 'object' ? Object.getPrototypeOf(error) : null; p && p !== Object.prototype; p = Object.getPrototypeOf(p)) {
    if (typeof p.constructor?.name === 'string') kinds.add(p.constructor.name);
  }
  const is = (...names) => names.some((n) => kinds.has(n));
  // A 429 that is an empty account is not a rate limit: waiting does not end it (OpenAI SDK or Gemini QuotaFailure).
  const outOfCredit = status === 429 && (OUT_OF_CREDIT.has(error?.code) || OUT_OF_CREDIT.has(error?.type));
  const invalidKey400 = status === 400 && INVALID_KEY_CODES.has(String(error?.code ?? '').toLowerCase());
  const reason = status === 402 || outOfCredit ? 'model_out_of_credit'
    : status === 401 || status === 403 || invalidKey400 ? 'model_refused_the_key'
      : status === 429 ? 'model_rate_limited'
        : status != null && status >= 500 ? 'model_unavailable'
          : is('TimeoutError', 'AbortError', 'APIConnectionTimeoutError', 'APIUserAbortError') ? 'timeout'
            : is('APIConnectionError') ? 'model_unavailable'
              : 'error';
  return { reason, status };
}

/** Failures that the next request will meet too, until somebody tops the account up or fixes the key. */
export const MODEL_DOWN_REASONS = new Set(['model_out_of_credit', 'model_refused_the_key']);
