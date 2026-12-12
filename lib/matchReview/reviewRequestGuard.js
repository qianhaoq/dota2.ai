import { CHAT_MESSAGE_MAX_CHARS } from '../chatRequest.js';

/**
 * Validate POST /api/review requests before paid upstream work.
 * @param {{ headers: Record<string, string | string[] | undefined>, method?: string }} req
 */
export function validateReviewPostRequest(req) {
  if (req.method !== 'POST') {
    return { ok: true };
  }

  const contentType = String(req.headers['content-type'] || '')
    .split(';')[0]
    .trim()
    .toLowerCase();

  if (contentType !== 'application/json') {
    return {
      ok: false,
      status: 415,
      errorZh: '复盘请求需要 Content-Type: application/json',
      errorEn: 'Review requests require Content-Type: application/json',
      errorRu: 'Запросы разбора требуют заголовок Content-Type: application/json',
      errorEs: 'Las solicitudes de análisis requieren Content-Type: application/json',
    };
  }

  return validateSameOrigin(req);
}

/**
 * Validate the review follow-up question (already trimmed) before any budget
 * is consumed: it shares /api/chat's per-message cap, so an oversized prompt
 * is rejected with the same localized message_too_long error.
 * @param {string} followUp trimmed follow-up text ('' for card requests)
 * @returns {{ ok: true } | { ok: false, status: 400, error: 'message_too_long' }}
 */
export function validateReviewFollowUp(followUp) {
  if (typeof followUp === 'string' && followUp.length > CHAT_MESSAGE_MAX_CHARS) {
    return { ok: false, status: 400, error: 'message_too_long' };
  }
  return { ok: true };
}

/**
 * Validate POST /api/review/:matchId/parse-request before submitting an
 * OpenDota parse (the only automatic-submission path left). Drive-by/CSRF
 * protection: the request must be a "non-simple" request — either a JSON
 * content-type (cross-site forms cannot send it without a CORS preflight)
 * or a custom header (X-Requested-With), which browsers likewise refuse to
 * let cross-site form posts set. GET is rejected by the route itself.
 * @param {{ headers: Record<string, string | string[] | undefined> }} req
 */
export function validateParseRequestPost(req) {
  const contentType = String(req.headers['content-type'] || '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  const hasCustomHeader = Boolean(req.headers['x-requested-with']);

  if (contentType !== 'application/json' && !hasCustomHeader) {
    return {
      ok: false,
      status: 415,
      errorZh: '解析请求需要 Content-Type: application/json 或 X-Requested-With 请求头',
      errorEn: 'Parse requests require Content-Type: application/json or an X-Requested-With header',
      errorRu: 'Запросы разбора реплея требуют Content-Type: application/json или заголовок X-Requested-With',
      errorEs: 'Las solicitudes de procesamiento requieren Content-Type: application/json o la cabecera X-Requested-With',
    };
  }

  return validateSameOrigin(req);
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Origin/host 一致性检查（POST 守卫与托管 `/mcp` 共用）。
 * Origin 缺失（同源 fetch / 非浏览器客户端 / curl）时放行；
 * 存在且与 Host 不一致时拒绝（`allowLoopback: true` 时允许 `http(s)://localhost|127.0.0.1|[::1]` 本地调试来源，且缺失 Host 时 fail closed）。
 * `Origin: null` 或非法 URL 一律拒绝。
 * @param {{ headers: Record<string, string | string[] | undefined> }} req
 * @param {{ allowLoopback?: boolean }} [opts]
 */
export function validateSameOrigin(req, { allowLoopback = false } = {}) {
  const rawOrigin = Array.isArray(req?.headers?.origin) ? req.headers.origin[0] : req?.headers?.origin;
  const origin = typeof rawOrigin === 'string' ? rawOrigin.trim() : '';
  if (!origin) return { ok: true };

  const rawHost = Array.isArray(req?.headers?.host) ? req.headers.host[0] : req?.headers?.host;
  const host = typeof rawHost === 'string' ? rawHost.trim() : '';

  let parsed;
  try {
    parsed = new URL(origin);
  } catch {
    return {
      ok: false,
      status: 403,
      originHost: null,
      errorZh: '无效的 Origin',
      errorEn: 'Invalid Origin header',
      errorRu: 'Некорректный заголовок Origin',
      errorEs: 'Cabecera Origin no válida',
    };
  }

  if (
    allowLoopback
    && (parsed.protocol === 'http:' || parsed.protocol === 'https:')
    && LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())
  ) {
    return { ok: true };
  }

  if (host && parsed.host.toLowerCase() === host.toLowerCase()) {
    return { ok: true };
  }

  if (!host && !allowLoopback) {
    return { ok: true };
  }

  return {
    ok: false,
    status: 403,
    originHost: parsed.hostname || parsed.host || null,
    errorZh: '不允许跨源复盘请求',
    errorEn: 'Cross-origin review requests are not allowed',
    errorRu: 'Междоменные запросы разбора запрещены',
    errorEs: 'No se permiten solicitudes de análisis entre orígenes',
  };
}
