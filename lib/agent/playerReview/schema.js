/**
 * Schema constants & request parsers for Player-Level Cross-Match Coach (`dota2.ai/player-review@1`).
 */
import { normalizeUiLang } from '../../aiLanguage.js';
import { PLAYER_DOSSIER_SCOPES } from './dossier.js';

export const PLAYER_COACH_SCHEMA = 'dota2.ai/player-review@1';
export const PLAYER_COACH_PROMPT_VERSION = 1;

export const MAX_PATTERNS = 4;
export const MAX_POSITIVES = 2;
export const MAX_NEXT_PLAN = 3;
export const MAX_PRIORITY_MATCHES = 3;
export const MAX_BLIND_SPOTS = 5;
export const MAX_QUESTION_CHARS = 500;
export const MAX_HISTORY_TURNS = 6;

const VALID_SCOPES = new Set(PLAYER_DOSSIER_SCOPES);

export function parsePlayerScope(raw) {
  if (raw == null || raw === '') return { ok: true, value: 'standard' };
  const s = String(raw).trim().toLowerCase();
  if (!VALID_SCOPES.has(s)) return { ok: false, error: 'invalid_scope' };
  return { ok: true, value: s };
}

export function parsePlayerHeroFilter(raw) {
  if (raw == null || raw === '') return { ok: true, value: null };
  const s = String(raw).trim();
  if (/^[1-9]\d{0,3}$/.test(s)) return { ok: true, value: Number(s) };
  if (/^[A-Za-z][A-Za-z _-]{0,39}$/.test(s)) return { ok: true, value: s.toLowerCase().replace(/[\s-]+/g, '_') };
  return { ok: false, error: 'invalid_hero' };
}

export function parsePlayerCoachBody(rawBody = {}) {
  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    return { error: 'invalid_body' };
  }
  const scopeRes = parsePlayerScope(rawBody.scope);
  if (!scopeRes.ok) return { error: scopeRes.error };

  const heroRes = parsePlayerHeroFilter(rawBody.hero);
  if (!heroRes.ok) return { error: heroRes.error };

  const rawMode = rawBody.mode == null || rawBody.mode === '' ? 'diagnosis' : String(rawBody.mode).trim().toLowerCase();
  if (rawMode !== 'diagnosis' && rawMode !== 'ask') return { error: 'invalid_mode' };

  const lang = normalizeUiLang(rawBody.lang);
  const question = typeof rawBody.question === 'string' ? rawBody.question.trim() : '';
  if (rawMode === 'ask') {
    if (!question) return { error: 'question_required' };
    if (question.length > MAX_QUESTION_CHARS) return { error: 'question_too_long' };
  } else if (question.length > MAX_QUESTION_CHARS) {
    return { error: 'question_too_long' };
  }

  const rawHist = Array.isArray(rawBody.history) ? rawBody.history.slice(-MAX_HISTORY_TURNS) : [];
  const history = rawHist
    .filter((h) => h && typeof h === 'object' && typeof h.q === 'string' && typeof h.a === 'string')
    .map((h) => ({ q: h.q.trim().slice(0, MAX_QUESTION_CHARS), a: h.a.trim().slice(0, 1500) }))
    .filter((h) => h.q && h.a);

  return {
    scope: scopeRes.value,
    hero: heroRes.value,
    mode: rawMode,
    lang,
    question,
    history,
    model: rawBody.model ?? null,
  };
}
