import { describe, expect, it } from 'vitest';
import {
  SUPPORTED_LANGS,
  deepseekLanguageLock,
  normalizeUiLang,
} from '../../lib/aiLanguage.js';

describe('normalizeUiLang', () => {
  it('keeps zh, ru, and es and maps everything else to en (product default)', () => {
    expect(SUPPORTED_LANGS).toEqual(['en', 'zh', 'ru', 'es']);
    expect(normalizeUiLang('zh')).toBe('zh');
    expect(normalizeUiLang('ru')).toBe('ru');
    expect(normalizeUiLang('es')).toBe('es');
    expect(normalizeUiLang('en')).toBe('en');
    expect(normalizeUiLang(undefined)).toBe('en');
    expect(normalizeUiLang('')).toBe('en');
    expect(normalizeUiLang('fr')).toBe('en');
  });
});

describe('DeepSeek language locks', () => {
  it('deepseekLanguageLock matches UI lang across all 4 supported languages', () => {
    const zh = deepseekLanguageLock('zh');
    const ru = deepseekLanguageLock('ru');
    const es = deepseekLanguageLock('es');
    const en = deepseekLanguageLock('en');
    expect(zh.startsWith('【语言·不可协商】')).toBe(true);
    expect(zh).toContain('简体中文');
    expect(ru.startsWith('[ЯЗЫК — БЕЗ ИСКЛЮЧЕНИЙ]')).toBe(true);
    expect(ru).toContain('русском языке');
    expect(es.startsWith('[IDIOMA — INNEGOCIABLE]')).toBe(true);
    expect(es).toContain('en español');
    expect(en.startsWith('[LANGUAGE — NON-NEGOTIABLE]')).toBe(true);
    expect(en).toContain('English');
    expect(deepseekLanguageLock('unknown')).toBe(en);
  });
});
