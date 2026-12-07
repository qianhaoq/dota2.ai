/**
 * Schema constants & request parsers for Player-Level Cross-Match Coach (`dota2.ai/player-review@1`).
 */
import { normalizeUiLang } from '../../aiLanguage.js';
import { getStaticHero, heroByInput, heroByKey } from '../../../packages/review-engine/src/staticHeroes.js';
import { PLAYER_DOSSIER_SCOPES } from './dossier.js';

export const PLAYER_COACH_SCHEMA = 'dota2.ai/player-review@1';
export const PLAYER_COACH_PROMPT_VERSION = 2;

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
  if (!s || s.length > 48) return { ok: false, error: 'invalid_hero' };
  if (/^[1-9]\d{0,3}$/.test(s)) {
    const found = getStaticHero(Number(s));
    return found ? { ok: true, value: found.id } : { ok: false, error: 'invalid_hero' };
  }
  const found = heroByKey(s) ?? heroByInput(s);
  return found ? { ok: true, value: found.internalSlug } : { ok: false, error: 'invalid_hero' };
}

function trimStr(v, max) {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

function parseDiagnosisContext(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const verdict = trimStr(raw.verdict, 500);
  const patterns = (Array.isArray(raw.patterns) ? raw.patterns : [])
    .slice(0, MAX_PATTERNS)
    .filter((p) => p && typeof p === 'object')
    .map((p) => ({
      title: trimStr(p.title, 160),
      claim: trimStr(p.claim, 400),
      actions: (Array.isArray(p.actions) ? p.actions : [])
        .slice(0, 2)
        .filter((a) => a && typeof a === 'object')
        .map((a) => ({ when: trimStr(a.when, 160), do: trimStr(a.do, 220), why: trimStr(a.why, 220) }))
        .filter((a) => a.when || a.do),
    }))
    .filter((p) => p.title || p.claim);
  const positives = (Array.isArray(raw.positives) ? raw.positives : [])
    .slice(0, MAX_POSITIVES)
    .filter((p) => p && typeof p === 'object')
    .map((p) => ({ title: trimStr(p.title, 160), detail: trimStr(p.detail, 320) }))
    .filter((p) => p.title || p.detail);
  const next_session_plan = (Array.isArray(raw.next_session_plan) ? raw.next_session_plan : [])
    .slice(0, MAX_NEXT_PLAN)
    .filter((a) => a && typeof a === 'object')
    .map((a) => ({ when: trimStr(a.when, 160), do: trimStr(a.do, 220), why: trimStr(a.why, 220) }))
    .filter((a) => a.when || a.do);
  const priority_matches = (Array.isArray(raw.priority_matches) ? raw.priority_matches : [])
    .slice(0, MAX_PRIORITY_MATCHES)
    .filter((m) => m && typeof m === 'object' && Number.isSafeInteger(Number(m.match_id)) && Number(m.match_id) > 0)
    .map((m) => ({
      match_id: Number(m.match_id),
      hero: trimStr(m.hero, 80),
      why: trimStr(m.why, 280),
    }));
  if (!verdict && !patterns.length && !priority_matches.length) return null;
  return {
    ...(verdict ? { verdict } : {}),
    ...(patterns.length ? { patterns } : {}),
    ...(positives.length ? { positives } : {}),
    ...(next_session_plan.length ? { next_session_plan } : {}),
    ...(priority_matches.length ? { priority_matches } : {}),
  };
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

  const diagnosis = rawMode === 'ask' ? parseDiagnosisContext(rawBody.diagnosis) : null;

  return {
    scope: scopeRes.value,
    hero: heroRes.value,
    mode: rawMode,
    lang,
    question,
    history,
    diagnosis,
    model: rawBody.model ?? null,
  };
}
