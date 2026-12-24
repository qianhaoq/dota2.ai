/**
 * Safe allowlisted OpenAI-compatible BYOK provider catalog (shared between server & browser UI).
 *
 * Security invariants (ADR-003 & ADR-008):
 * - Every `baseURL` is hardcoded HTTPS on the server; callers NEVER supply arbitrary endpoints
 *   (prevents SSRF and open-proxy abuse).
 * - Official OpenAI (`api.openai.com`) and Google Gemini (`generativelanguage.googleapis.com`)
 *   APIs are intentionally excluded.
 * - Pure module with zero Node builtins so browser bundles (Web & DSH) can import it directly.
 */

export const BYOK_LEGACY_DEEPSEEK_HEADER = 'x-deepseek-api-key';
export const BYOK_API_KEY_HEADER = 'x-byok-api-key';
export const BYOK_PROVIDER_HEADER = 'x-byok-provider';
export const BYOK_MODEL_HEADER = 'x-byok-model';
export const DEFAULT_BYOK_PROVIDER = 'deepseek';

/** Safe model slug format (supports provider-prefixed IDs like `deepseek/deepseek-chat-v3-0324`). */
const BYOK_MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,95}$/;
const SK_KEY_RE = /^sk-[A-Za-z0-9_-]{12,256}$/;
const TOKEN_KEY_RE = /^[A-Za-z0-9._-]{12,256}$/;

/** Heuristic to block accidentally pasting an API key into the model input field. */
function modelLooksLikeKey(raw) {
  const lower = raw.toLowerCase();
  return lower.startsWith('sk-')
    || lower.startsWith('sk_')
    || lower.startsWith('aiza')
    || /(?:api[_-]?key|secret|password|bearer|token)/.test(lower)
    || /[A-Za-z0-9]{32,}/.test(raw);
}

/**
 * Frozen allowlist of supported OpenAI-compatible BYOK providers.
 * @type {ReadonlyArray<{
 *   id: 'deepseek' | 'openrouter' | 'siliconflow' | 'zhipu' | 'moonshot' | 'dashscope',
 *   label: { en: string, zh: string, ru: string, es: string },
 *   baseURL: string,
 *   defaultModel: string,
 *   models: ReadonlyArray<string>,
 *   supportsThinking: boolean,
 *   supportsWebSearch: boolean,
 *   keyUrl: string,
 *   keyPlaceholder: string,
 *   keyPattern: RegExp,
 * }>}
 */
export const BYOK_PROVIDERS = Object.freeze([
  Object.freeze({
    id: 'deepseek',
    label: Object.freeze({ en: 'DeepSeek', zh: 'DeepSeek 官方', ru: 'DeepSeek', es: 'DeepSeek' }),
    baseURL: 'https://api.deepseek.com',
    defaultModel: 'deepseek-flash',
    models: Object.freeze(['deepseek-flash', 'deepseek-v4-pro']),
    maxOutputTokens: 32_768,
    supportsThinking: true,
    supportsWebSearch: true,
    keyUrl: 'https://platform.deepseek.com/api_keys',
    keyPlaceholder: 'sk-...',
    keyPattern: SK_KEY_RE,
  }),
  Object.freeze({
    id: 'openrouter',
    label: Object.freeze({ en: 'OpenRouter', zh: 'OpenRouter', ru: 'OpenRouter', es: 'OpenRouter' }),
    baseURL: 'https://openrouter.ai/api/v1',
    defaultModel: 'deepseek/deepseek-chat-v3-0324',
    models: Object.freeze([
      'deepseek/deepseek-chat-v3-0324',
      'deepseek/deepseek-r1',
      'qwen/qwen3-235b-a22b',
      'moonshotai/kimi-k2',
      'z-ai/glm-4.5',
    ]),
    maxOutputTokens: 16_384,
    supportsThinking: false,
    supportsWebSearch: false,
    keyUrl: 'https://openrouter.ai/keys',
    keyPlaceholder: 'sk-or-v1-...',
    keyPattern: TOKEN_KEY_RE,
  }),
  Object.freeze({
    id: 'siliconflow',
    label: Object.freeze({ en: 'SiliconFlow', zh: '硅基流动 (SiliconFlow)', ru: 'SiliconFlow', es: 'SiliconFlow' }),
    baseURL: 'https://api.siliconflow.cn/v1',
    defaultModel: 'deepseek-ai/DeepSeek-V3',
    models: Object.freeze([
      'deepseek-ai/DeepSeek-V3',
      'deepseek-ai/DeepSeek-R1',
      'Qwen/Qwen3-235B-A22B',
      'Pro/deepseek-ai/DeepSeek-V3',
    ]),
    maxOutputTokens: 8_192,
    supportsThinking: false,
    supportsWebSearch: false,
    keyUrl: 'https://cloud.siliconflow.cn/account/ak',
    keyPlaceholder: 'sk-...',
    keyPattern: SK_KEY_RE,
  }),
  Object.freeze({
    id: 'zhipu',
    label: Object.freeze({ en: 'Zhipu GLM', zh: '智谱 GLM', ru: 'Zhipu GLM', es: 'Zhipu GLM' }),
    baseURL: 'https://open.bigmodel.cn/api/paas/v4',
    defaultModel: 'glm-4.5-air',
    models: Object.freeze(['glm-4.5-air', 'glm-4.5', 'glm-4-plus']),
    maxOutputTokens: 8_192,
    modelMaxOutputTokens: Object.freeze({ 'glm-4-plus': 4_095 }),
    supportsThinking: false,
    supportsWebSearch: false,
    keyUrl: 'https://open.bigmodel.cn/usercenter/apikeys',
    keyPlaceholder: 'id.secret',
    keyPattern: TOKEN_KEY_RE,
  }),
  Object.freeze({
    id: 'moonshot',
    label: Object.freeze({ en: 'Moonshot Kimi', zh: '月之暗面 Kimi', ru: 'Moonshot Kimi', es: 'Moonshot Kimi' }),
    baseURL: 'https://api.moonshot.cn/v1',
    defaultModel: 'kimi-k2-0711-preview',
    models: Object.freeze(['kimi-k2-0711-preview', 'moonshot-v1-128k', 'moonshot-v1-32k']),
    maxOutputTokens: 8_192,
    supportsThinking: false,
    supportsWebSearch: false,
    keyUrl: 'https://platform.moonshot.cn/console/api-keys',
    keyPlaceholder: 'sk-...',
    keyPattern: SK_KEY_RE,
  }),
  Object.freeze({
    id: 'dashscope',
    label: Object.freeze({ en: 'Alibaba Qwen', zh: '通义千问 (DashScope)', ru: 'Alibaba Qwen', es: 'Alibaba Qwen' }),
    baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen-plus',
    models: Object.freeze(['qwen-plus', 'qwen-max', 'qwen3-235b-a22b']),
    maxOutputTokens: 8_192,
    supportsThinking: false,
    supportsWebSearch: false,
    keyUrl: 'https://bailian.console.aliyun.com/?apiKey=1',
    keyPlaceholder: 'sk-...',
    keyPattern: SK_KEY_RE,
  }),
]);

const BY_ID = new Map(BYOK_PROVIDERS.map((p) => [p.id, p]));

export const BYOK_PROVIDER_IDS = Object.freeze(BYOK_PROVIDERS.map((p) => p.id));

export function getByokProvider(providerId) {
  if (typeof providerId !== 'string') return null;
  return BY_ID.get(providerId.trim().toLowerCase()) ?? null;
}

export function isValidByokKey(providerId, rawKey) {
  const spec = getByokProvider(providerId);
  if (!spec || typeof rawKey !== 'string') return false;
  const trimmed = rawKey.trim();
  return trimmed.length >= 12 && spec.keyPattern.test(trimmed);
}

export function isValidByokModel(rawModel) {
  if (typeof rawModel !== 'string') return false;
  const trimmed = rawModel.trim();
  if (!trimmed || trimmed.includes('..') || trimmed.includes('://')) return false;
  if (!BYOK_MODEL_RE.test(trimmed) || modelLooksLikeKey(trimmed)) return false;
  return true;
}

/** Clamp requested `maxTokens` to the selected allowlisted provider/model's documented output limit. */
export function clampByokMaxTokens(providerOrSpec, model, requestedMaxTokens) {
  const spec = typeof providerOrSpec === 'string' ? getByokProvider(providerOrSpec) : providerOrSpec;
  const normalizedModel = typeof model === 'string' ? model.trim().toLowerCase() : '';
  const modelCap = spec?.modelMaxOutputTokens && Object.hasOwn(spec.modelMaxOutputTokens, normalizedModel)
    ? spec.modelMaxOutputTokens[normalizedModel]
    : null;
  const cap = Number.isInteger(modelCap) && modelCap > 0
    ? modelCap
    : (Number.isInteger(spec?.maxOutputTokens) && spec.maxOutputTokens > 0 ? spec.maxOutputTokens : 8_192);
  return Number.isInteger(requestedMaxTokens) && requestedMaxTokens > 0 ? Math.min(requestedMaxTokens, cap) : cap;
}
