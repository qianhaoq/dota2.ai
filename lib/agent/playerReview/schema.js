/**
 * Schema constants & request parsers for Player-Level Cross-Match Coach v2 (`dota2.ai/player-review@2`).
 *
 * Clean cut (stateless ADR-003 surface — zero stored v1 records on server):
 * Centers output on upstream in-game `root_causes`, stage-by-stage "how to win" `win_playbook`,
 * and replicable `working_strengths` instead of out-of-game queue rules.
 */
import { normalizeUiLang } from '../../aiLanguage.js';
import { parseCoachId } from '../coachPersonaCore.js';
import { MAX_MANIFEST_TOKEN_CHARS } from '../chatManifest.js';
import { getStaticHero, heroByInput, heroByKey } from '../../../packages/review-engine/src/staticHeroes.js';
import { PLAYER_DOSSIER_SCOPES } from './dossier.js';

export const PLAYER_COACH_SCHEMA = 'dota2.ai/player-review@2';
export const PLAYER_COACH_PROMPT_VERSION = 5;

export const PLAYBOOK_STAGES = Object.freeze([
  'laning',
  'midgame_items',
  'teamfight',
  'closing_buyback',
  'draft_role',
]);
const PLAYBOOK_STAGE_SET = new Set(PLAYBOOK_STAGES);

export const MAX_ROOT_CAUSES = 4;
export const MAX_PLAYBOOK_STEPS = 4;
export const MAX_STRENGTHS = 2;
export const MAX_PRIORITY_MATCHES = 3;
export const MAX_BLIND_SPOTS = 5;
export const MAX_QUESTION_CHARS = 500;
export const MAX_HISTORY_TURNS = 6;

const VALID_SCOPES = new Set(PLAYER_DOSSIER_SCOPES);
const ITEM_KEY_RE = /^[a-z0-9_]{2,40}$/;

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

function cleanItems(raw) {
  if (!Array.isArray(raw)) return [];
  return [...new Set(
    raw
      .map((x) => (typeof x === 'string' ? x.trim().toLowerCase().replace(/^item_/, '') : ''))
      .filter((x) => ITEM_KEY_RE.test(x)),
  )].slice(0, 4);
}

function parseDiagnosisContext(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const verdict = trimStr(raw.verdict, 500);
  const root_causes = (Array.isArray(raw.root_causes) ? raw.root_causes : [])
    .slice(0, MAX_ROOT_CAUSES)
    .filter((c) => c && typeof c === 'object')
    .map((c) => {
      const fix = c.fix && typeof c.fix === 'object'
        ? {
            when: trimStr(c.fix.when, 180),
            do: trimStr(c.fix.do, 240),
            why: trimStr(c.fix.why, 240),
            ...(cleanItems(c.fix.items).length ? { items: cleanItems(c.fix.items) } : {}),
          }
        : null;
      return {
        title: trimStr(c.title, 160),
        claim: trimStr(c.claim, 420),
        ...(fix && (fix.when || fix.do) ? { fix } : {}),
      };
    })
    .filter((c) => c.title || c.claim);

  const win_playbook = (Array.isArray(raw.win_playbook) ? raw.win_playbook : [])
    .slice(0, MAX_PLAYBOOK_STEPS)
    .filter((s) => s && typeof s === 'object')
    .map((s) => {
      const stage = typeof s.stage === 'string' && PLAYBOOK_STAGE_SET.has(s.stage.trim()) ? s.stage.trim() : 'teamfight';
      const items = cleanItems(s.items);
      return {
        stage,
        title: trimStr(s.title, 140),
        when: trimStr(s.when, 180),
        do: trimStr(s.do, 240),
        why: trimStr(s.why, 240),
        ...(items.length ? { items } : {}),
      };
    })
    .filter((s) => s.title || s.do);

  const working_strengths = (Array.isArray(raw.working_strengths) ? raw.working_strengths : [])
    .slice(0, MAX_STRENGTHS)
    .filter((p) => p && typeof p === 'object')
    .map((p) => ({ title: trimStr(p.title, 160), detail: trimStr(p.detail, 320) }))
    .filter((p) => p.title || p.detail);

  const priority_matches = (Array.isArray(raw.priority_matches) ? raw.priority_matches : [])
    .slice(0, MAX_PRIORITY_MATCHES)
    .filter((m) => m && typeof m === 'object' && Number.isSafeInteger(Number(m.match_id)) && Number(m.match_id) > 0)
    .map((m) => ({
      match_id: Number(m.match_id),
      hero: trimStr(m.hero, 80),
      why: trimStr(m.why, 280),
    }));

  if (!verdict && !root_causes.length && !win_playbook.length && !priority_matches.length) return null;
  return {
    ...(verdict ? { verdict } : {}),
    ...(root_causes.length ? { root_causes } : {}),
    ...(win_playbook.length ? { win_playbook } : {}),
    ...(working_strengths.length ? { working_strengths } : {}),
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
    .map((h) => {
      const manifest = typeof h.turn_manifest === 'string' && h.turn_manifest.trim().length > 0 && h.turn_manifest.trim().length <= MAX_MANIFEST_TOKEN_CHARS
        ? h.turn_manifest.trim()
        : null;
      return {
        q: h.q.trim().slice(0, MAX_QUESTION_CHARS),
        a: h.a.trim().slice(0, 1500),
        ...(manifest ? { turn_manifest: manifest } : {}),
      };
    })
    .filter((h) => h.q && h.a);

  const diagnosis = rawMode === 'ask' ? parseDiagnosisContext(rawBody.diagnosis) : null;
  const coach = parseCoachId(rawBody.coach) ?? undefined;

  return {
    scope: scopeRes.value,
    hero: heroRes.value,
    mode: rawMode,
    lang,
    question,
    history,
    diagnosis,
    model: rawBody.model ?? null,
    coach,
  };
}
