/**
 * UI / DeepSeek language helpers.
 * Product default is English; Chinese (`zh`), Russian (`ru`), or Spanish (`es`) when explicitly requested.
 */

export const SUPPORTED_LANGS = Object.freeze(['en', 'zh', 'ru', 'es']);

export function normalizeUiLang(lang) {
  if (lang === 'zh' || lang === 'ru' || lang === 'es') return lang;
  return 'en';
}

/** Non-negotiable language lock — place near the TOP of every DeepSeek system prompt. */
export function deepseekLanguageLock(lang) {
  const L = normalizeUiLang(lang);
  if (L === 'zh') {
    return '【语言·不可协商】必须全程使用简体中文输出全部分析与建议（含标题、列表、JSON 字段文案）。';
  }
  if (L === 'ru') {
    return '[ЯЗЫК — БЕЗ ИСКЛЮЧЕНИЙ] Весь анализ и все советы ДОЛЖНЫ быть написаны на русском языке (включая заголовки, списки и текстовые поля JSON).';
  }
  if (L === 'es') {
    return '[IDIOMA — INNEGOCIABLE] DEBES escribir TODO el análisis y los consejos en español (incluyendo títulos, listas y campos de texto JSON).';
  }
  return '[LANGUAGE — NON-NEGOTIABLE] You MUST write ALL analysis and advice in English (including headings, lists, and JSON string fields).';
}
