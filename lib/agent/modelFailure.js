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
/** Reason returned when a non-provider local runtime/code failure aborts a review (non-retryable). */
export const LOCAL_INTERNAL_REASON = 'internal_error';

const TRANSIENT_NET_CODES = new Set([
  'UPSTREAM',
  'ECONNREFUSED',
  'ECONNRESET',
  'ECONNABORTED',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EPIPE',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ERR_SOCKET_CLOSED',
  'ERR_HTTP2_GOAWAY_SESSION',
]);

function isNetworkCode(raw) {
  if (typeof raw !== 'string' || !raw) return false;
  return TRANSIENT_NET_CODES.has(raw)
    || raw.startsWith('UND_ERR_')
    || raw.startsWith('ERR_SSL_')
    || raw.startsWith('ERR_TLS_');
}

function errorKinds(error) {
  const kinds = new Set(typeof error?.name === 'string' ? [error.name] : []);
  for (let p = error && typeof error === 'object' ? Object.getPrototypeOf(error) : null; p && p !== Object.prototype; p = Object.getPrototypeOf(p)) {
    if (typeof p.constructor?.name === 'string') kinds.add(p.constructor.name);
  }
  return kinds;
}

/**
 * Whether an error came from an HTTP/provider/network/timeout boundary (rather than local code).
 * Classified strictly by HTTP status, error class, and machine error code — never message text.
 */
export function isTransientOrProviderError(error) {
  if (!error || typeof error !== 'object') return false;
  if (Number.isInteger(error.status) || error.fromProvider === true) return true;
  if (isNetworkCode(error.code) || isNetworkCode(error.cause?.code)) return true;
  const kinds = errorKinds(error);
  return ['TimeoutError', 'AbortError', 'APIConnectionTimeoutError', 'APIUserAbortError', 'APIConnectionError', 'APIError', 'FetchError'].some((n) => kinds.has(n));
}

/**
 * From the error's HTTP status, its class, the provider's machine code, and optional call-site
 * `source` (`'model' | 'local'`) only: its message is never inspected.
 * @param {unknown} error
 * @param {{ source?: 'model' | 'local' }} [opts]
 * @returns {{ reason: 'model_out_of_credit' | 'model_refused_the_key' | 'model_rate_limited' | 'model_unavailable' | 'timeout' | 'internal_error' | 'error', status: number | null }}
 */
export function reviewFailure(error, { source } = {}) {
  const status = Number.isInteger(error?.status) ? error.status : null;
  const kinds = errorKinds(error);
  const is = (...names) => names.some((n) => kinds.has(n));
  // A 429 that is an empty account is not a rate limit: waiting does not end it (OpenAI SDK or Gemini QuotaFailure).
  const outOfCredit = status === 429 && (OUT_OF_CREDIT.has(error?.code) || OUT_OF_CREDIT.has(error?.type));
  const invalidKey400 = status === 400 && INVALID_KEY_CODES.has(String(error?.code ?? '').toLowerCase());
  const netFailure = is('APIConnectionError', 'FetchError') || isNetworkCode(error?.code) || isNetworkCode(error?.cause?.code);
  const reason = status === 402 || outOfCredit ? 'model_out_of_credit'
    : status === 401 || status === 403 || invalidKey400 ? 'model_refused_the_key'
      : status === 429 ? 'model_rate_limited'
        : status != null && status >= 500 ? 'model_unavailable'
          : is('TimeoutError', 'AbortError', 'APIConnectionTimeoutError', 'APIUserAbortError') ? 'timeout'
            : netFailure ? 'model_unavailable'
              : source === 'local' && status == null && error?.fromProvider !== true ? LOCAL_INTERNAL_REASON
                : 'error';
  return { reason, status };
}

/** Failures that the next request will meet too, until somebody tops the account up or fixes the key. */
export const MODEL_DOWN_REASONS = new Set(['model_out_of_credit', 'model_refused_the_key']);

/** Site-funded chat only. Keep provider details private and never suggest replacing the reader's key. */
export function siteChatErrorCode(error) {
  const { reason } = reviewFailure(error);
  if (reason === 'timeout' || reason === 'model_rate_limited' || reason === 'model_out_of_credit') return reason;
  if (reason === 'model_refused_the_key' || reason === 'model_unavailable') return 'model_unavailable';
  return 'failed';
}
