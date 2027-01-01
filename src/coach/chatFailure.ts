import type { Bi } from './types';

// Credit and daily caps use ModelLimit, which also knows the recovery time.
const messages = {
  timeout: {
    en: 'The request timed out. Try again.',
    zh: '请求超时，请重试。',
    ru: 'Время ожидания истекло. Повторите запрос.',
    es: 'Se agotó el tiempo de espera. Vuelve a intentarlo.',
  },
  model_rate_limited: {
    en: 'The model provider is rate limiting requests. Try again in a moment.',
    zh: '模型服务商正在限流，请稍后重试。',
    ru: 'Провайдер модели ограничил частоту запросов. Повторите чуть позже.',
    es: 'El proveedor del modelo ha limitado las solicitudes. Inténtalo en unos momentos.',
  },
  byok_rate_limited: {
    en: 'The provider rate-limited your API key (429). Wait a moment and retry.',
    zh: '你的 API Key 触发了服务商限流（429），请稍后重试。',
    ru: 'Провайдер ограничил частоту запросов для вашего ключа API (429). Повторите чуть позже.',
    es: 'El proveedor ha limitado las solicitudes con tu clave API (429). Espera un momento e inténtalo de nuevo.',
  },
  byok_invalid_key: {
    en: 'The provider rejected your API key (401/403). Check or replace it below.',
    zh: '服务商拒绝了你的 API Key（401/403），请在下方检查或更换。',
    ru: 'Провайдер отклонил ваш ключ API (401/403). Проверьте или замените его ниже.',
    es: 'El proveedor rechazó tu clave API (401/403). Revísala o cámbiala abajo.',
  },
  model_unavailable: {
    en: 'The selected model is unavailable. Try again later or switch models.',
    zh: '所选模型暂时不可用，请稍后重试或切换模型。',
    ru: 'Выбранная модель временно недоступна. Повторите позже или смените модель.',
    es: 'El modelo seleccionado no está disponible. Inténtalo más tarde o cambia de modelo.',
  },
} satisfies Record<string, Required<Bi>>;

export function chatFailure(code?: string) {
  if (code === 'byok_unavailable') return messages.model_unavailable;
  if (code && Object.hasOwn(messages, code)) return messages[code as keyof typeof messages];
}
