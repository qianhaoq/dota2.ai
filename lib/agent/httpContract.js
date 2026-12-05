/**
 * Transport-agnostic HTTP contract for `/api/agent/*` endpoints.
 *
 * Shared by:
 *   - `lib/agent/router.js` (Express web server + rate limits / same-origin guard)
 *   - `packages/dsh/src/service.js` (DSH local Typert RPC bridge)
 *
 * Keeps parameter validation, error codes, status codes and Cache-Control headers
 * identical across Web and DSH without duplicating route parsing logic.
 */
import { normalizeUiLang } from '../aiLanguage.js';
import { parseChatBody } from './chat.js';
import { parseFeedback } from './feedback.js';
import { parseFocusCheckBody } from './focusCheck.js';
import { FOCUS_DOMAINS } from './review/schema.js';
import { isMechanicalQuota, pastSightClaims, sightClaims, str } from './review/verify.js';
import { parseTeamAuditBody, parseTeamAuditQuery } from './teamAudit.js';
import { focusFightKey, planKey } from './plans.js';
import { activeFocusKey, MAX_ACTIVE_FOCUS_FIELD, MAX_ACTIVE_FOCUS_META, MAX_ACTIVE_FOCUS_TITLE } from './activeFocusKey.js';
import { matchupBrief, matchupLines } from '../data/reference/matchupBrief.js';
import { dispatchMechanicsQuery, dispatchWikiQuery } from './wikiLookup.js';
import { SIGNED_UPLOAD_MAX_BYTES, SIGNED_UPLOAD_MIN_BYTES } from '../matchReview/replayIngest/gcs.js';
import { isUploadKeyFor } from './tracePipeline.js';

export const MATCH_ID = /^[1-9]\d{0,12}$/;

const WIKI_MODES = new Set(['search', 'mechanic', 'hero', 'item', 'table', 'list', 'interact']);
const WIKI_TYPES = new Set(['all', 'mechanic', 'hero', 'item', 'table', 'formula']);
const WIKI_SCOPES = new Set(['categories', 'mechanisms', 'heroes', 'items']);
const WIKI_DETAILS = new Set(['summary', 'full']);
const WIKI_LANGS = new Set(['en', 'zh', 'ru', 'es']);

export const heroOf = (v) => (typeof v === 'string' && /^[A-Za-z][A-Za-z _-]{0,39}$/.test(v.trim()) ? v.trim() : null);
export const langOf = (v) => normalizeUiLang(v);
/** The plan a request names: a known one, none (null), or `false` for an unknown value — refused, not ignored. */
export const planOfRequest = (v) => (v == null || v === '' ? null : planKey(v) ?? false);
/** The turning-point fight ref a player tagged (`fight:<n>`), none (null), or `false` if malformed. */
export const focusFightOfRequest = (v) => (v == null || v === '' ? null : focusFightKey(v) ?? false);
/**
 * The model a request names: null (none, or the default by name), the id of another model offered here, or
 * `false` — refused, not ignored: a review is never written by a model the reader did not ask for.
 */
export const modelOfRequest = (service, v) => (v == null || v === '' ? null : typeof v === 'string' && service?.modelOf ? service.modelOf(v) : false);

export const numParam = (v) => (typeof v === 'string' && /^-?\d{1,6}(\.\d{1,3})?$/.test(v) ? Number(v) : NaN);

export function parseEvidenceQuery(query = {}) {
  const hero = heroOf(query.hero);
  const ref = typeof query.ref === 'string' ? query.ref.slice(0, 120) : '';
  if (!hero || !ref) return { error: { status: 400, body: { code: 'invalid_input', error: 'hero and ref are required' } } };
  const plan = planOfRequest(query.plan);
  if (plan === false) return { error: { status: 400, body: { code: 'invalid_plan', error: 'Unknown plan' } } };
  const focusFight = focusFightOfRequest(query.focus_fight);
  if (focusFight === false) return { error: { status: 400, body: { code: 'invalid_focus_fight', error: 'Unknown focus_fight (expected fight:<n>)' } } };
  let model = null;
  if (query.model != null && query.model !== '') {
    if (typeof query.model !== 'string' || !/^[a-z0-9._-]{1,40}$/i.test(query.model.trim())) {
      return { error: { status: 400, body: { code: 'invalid_model', error: 'Unknown model' } } };
    }
    model = query.model.trim();
  }
  let version = null;
  if (query.version != null && query.version !== '') {
    const rawVer = String(query.version).trim();
    if (!/^[1-9]\d{0,4}$/.test(rawVer)) {
      return { error: { status: 400, body: { code: 'invalid_version', error: 'Invalid version' } } };
    }
    version = Number(rawVer);
  }
  let snapshot = null;
  if (query.snapshot != null && query.snapshot !== '') {
    const rawSnap = String(query.snapshot).trim().toLowerCase();
    if (rawSnap !== 'live' && rawSnap !== 'stored') {
      return { error: { status: 400, body: { code: 'invalid_snapshot', error: 'Invalid snapshot mode' } } };
    }
    snapshot = rawSnap;
  }
  return {
    hero,
    ref,
    lang: langOf(query.lang),
    ...(plan ? { plan } : {}),
    ...(focusFight ? { focusFight } : {}),
    ...(model ? { model } : {}),
    ...(version ? { version } : {}),
    ...(snapshot ? { snapshot } : {}),
  };
}

export function parseMomentQuery(query = {}) {
  const hero = heroOf(query.hero);
  const t = numParam(query.t);
  const hasTo = query.to != null && query.to !== '';
  const to = hasTo ? numParam(query.to) : null;
  if (!hero || !Number.isFinite(t) || (hasTo && (!Number.isFinite(to) || to < t))) {
    return { error: { status: 400, body: { code: 'invalid_input', error: 'hero and t (game seconds, with optional to >= t) are required' } } };
  }
  return { hero, t, to, lang: langOf(query.lang) };
}

export function parseTrackQuery(query = {}) {
  const hero = heroOf(query.hero);
  const hasViewer = query.viewer != null && query.viewer !== '';
  const viewer = hasViewer ? heroOf(query.viewer) : null;
  const hasFrom = query.from != null && query.from !== '';
  const hasTo = query.to != null && query.to !== '';
  const from = hasFrom ? numParam(query.from) : null;
  const to = hasTo ? numParam(query.to) : null;
  if (!hero || (hasViewer && !viewer) || (hasFrom && !Number.isFinite(from)) || (hasTo && !Number.isFinite(to)) || (from != null && to != null && from > to)) {
    return { error: { status: 400, body: { code: 'invalid_input', error: 'hero is required; optional from and to must be game seconds with from <= to' } } };
  }
  return { hero, viewer, from, to, lang: langOf(query.lang) };
}

export function parseReviewQuery(service, query = {}) {
  const hero = heroOf(query.hero);
  if (!hero) return { error: { status: 400, body: { code: 'invalid_hero', error: 'hero is required' } } };
  const plan = planOfRequest(query.plan);
  if (plan === false) return { error: { status: 400, body: { code: 'invalid_plan', error: 'Unknown plan' } } };
  const model = modelOfRequest(service, query.model);
  if (model === false) return { error: { status: 400, body: { code: 'invalid_model', error: 'Unknown model' } } };
  const focusFight = focusFightOfRequest(query.focus_fight);
  if (focusFight === false) return { error: { status: 400, body: { code: 'invalid_focus_fight', error: 'Unknown focus_fight (expected fight:<n>)' } } };
  // Deprecated `focus_key` is accepted and silently ignored during the Focus Card compat transition (ADR-003).
  return { hero, lang: langOf(query.lang), plan, model, ...(focusFight ? { focusFight } : {}) };
}

/**
 * Optional player-pinned Focus Card context sent when starting a deep review.
 * Returns sanitized object, `null` when absent, or `false` when malformed/disallowed.
 */
export function parseActiveFocus(raw) {
  if (raw == null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) return false;
  const domain = typeof raw.check_domain === 'string' ? raw.check_domain.trim() : '';
  if (!FOCUS_DOMAINS.includes(domain)) return false;
  const title = str(raw.title)?.slice(0, MAX_ACTIVE_FOCUS_TITLE) ?? null;
  const cue = str(raw.cue)?.slice(0, MAX_ACTIVE_FOCUS_FIELD) ?? null;
  const action = str(raw.action)?.slice(0, MAX_ACTIVE_FOCUS_FIELD) ?? null;
  if (!title || !cue || !action) return false;
  if ([title, cue, action].some(isMechanicalQuota)) return false;
  if ([title, cue, action].some((s) => pastSightClaims(s).length > 0)) return false;
  const sourceHero = str(raw.source_hero)?.slice(0, MAX_ACTIVE_FOCUS_META) ?? null;
  const sourceRole = str(raw.source_role)?.slice(0, MAX_ACTIVE_FOCUS_META) ?? null;
  if ([sourceHero, sourceRole].some((s) => s && (isMechanicalQuota(s) || sightClaims(s).length > 0))) return false;
  return {
    title,
    cue,
    action,
    check_domain: domain,
    ...(sourceHero ? { source_hero: sourceHero } : {}),
    ...(sourceRole ? { source_role: sourceRole } : {}),
  };
}

export function parseReviewPostBody(service, body = {}) {
  const hero = heroOf(body?.hero);
  if (!hero) return { error: { status: 400, body: { code: 'invalid_hero', error: 'hero is required' } } };
  const plan = planOfRequest(body?.plan);
  if (plan === false) return { error: { status: 400, body: { code: 'invalid_plan', error: 'Unknown plan' } } };
  const model = modelOfRequest(service, body?.model);
  if (model === false) return { error: { status: 400, body: { code: 'invalid_model', error: 'Unknown model' } } };
  const focusFight = focusFightOfRequest(body?.focus_fight);
  if (focusFight === false) return { error: { status: 400, body: { code: 'invalid_focus_fight', error: 'Unknown focus_fight (expected fight:<n>)' } } };
  // Deprecated `active_focus` is accepted and silently ignored during the Focus Card compat transition (ADR-003).
  const refresh = body?.refresh === true || body?.force === true;
  return { hero, lang: langOf(body?.lang), plan, model, ...(focusFight ? { focusFight } : {}), refresh };
}

export function parseFeedbackPostBody(service, body = {}) {
  const hero = heroOf(body?.hero);
  const value = parseFeedback(body);
  if (!hero || !value) {
    return { error: { status: 400, body: { code: 'invalid_input', error: 'hero, version, finding, title, rating and id are required; reason must belong to the rating' } } };
  }
  const plan = planOfRequest(body?.plan);
  if (plan === false) return { error: { status: 400, body: { code: 'invalid_plan', error: 'Unknown plan' } } };
  const model = modelOfRequest(service, body?.model);
  if (model === false) return { error: { status: 400, body: { code: 'invalid_model', error: 'Unknown model' } } };
  const focusFight = focusFightOfRequest(body?.focus_fight);
  if (focusFight === false) return { error: { status: 400, body: { code: 'invalid_focus_fight', error: 'Unknown focus_fight (expected fight:<n>)' } } };
  // Deprecated `focus_key` is accepted and silently ignored during the Focus Card compat transition (ADR-003).
  return { hero, lang: langOf(body?.lang), plan, model, focusFight, focusKey: null, value };
}

export function parseChatRequest(service, rawBody = {}) {
  const body = parseChatBody(rawBody);
  if (body.error) return { error: { status: 400, body: { code: body.error, error: 'Invalid chat request' } } };
  if (!heroOf(body.hero)) return { error: { status: 400, body: { code: 'invalid_hero', error: 'hero is required' } } };
  const model = modelOfRequest(service, body.model);
  if (model === false) return { error: { status: 400, body: { code: 'invalid_model', error: 'Unknown model' } } };
  return { ...body, model };
}

export function parseFocusCheckRequest(service, rawBody = {}) {
  const body = parseFocusCheckBody(rawBody);
  if (body.error) return { error: { status: 400, body: { code: body.error, error: 'Invalid focus check request' } } };
  if (!heroOf(body.hero)) return { error: { status: 400, body: { code: 'invalid_hero', error: 'hero is required' } } };
  const model = modelOfRequest(service, body.model);
  if (model === false) return { error: { status: 400, body: { code: 'invalid_model', error: 'Unknown model' } } };
  return { ...body, model };
}

export function parseTeamAuditQueryRequest(service, query = {}) {
  const parsed = parseTeamAuditQuery(query);
  if (parsed.error) return { error: { status: 400, body: { code: parsed.error, error: 'Invalid team audit query' } } };
  const model = modelOfRequest(service, parsed.model);
  if (model === false) return { error: { status: 400, body: { code: 'invalid_model', error: 'Unknown model' } } };
  return { ...parsed, model };
}

export function parseTeamAuditPostRequest(service, rawBody = {}) {
  const parsed = parseTeamAuditBody(rawBody);
  if (parsed.error) return { error: { status: 400, body: { code: parsed.error, error: 'Invalid team audit request' } } };
  const model = modelOfRequest(service, parsed.model);
  if (model === false) return { error: { status: 400, body: { code: 'invalid_model', error: 'Unknown model' } } };
  return { ...parsed, model };
}

export function chatPreconditionError(avail, hero) {
  if (!avail?.trace && !avail?.degraded_available) return 'no_trace';
  const norm = String(hero ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (!avail.heroes?.some((h) => h.hero === norm)) return 'unknown_hero';
  if (!avail.model_configured) return 'unavailable';
  return null;
}

/**
 * Create pure transport-agnostic handlers over an `AgentService`.
 * Each handler returns `{ status: number, body: object, cacheControl?: string, retryAfterSec?: number }`.
 */
export function createAgentHandlers({ service }) {
  const badMatch = { status: 400, body: { code: 'invalid_match_id', error: 'Invalid match ID' } };

  return {
    matchup(query = {}) {
      const hero = typeof query.hero === 'string' ? query.hero.slice(0, 40) : '';
      const vs = typeof query.vs === 'string' ? query.vs.slice(0, 40) : '';
      if (!hero || !vs) return { status: 400, body: { code: 'invalid_input', error: 'hero and vs are required' } };
      const rank = typeof query.rank === 'string' ? query.rank.slice(0, 20) : null;
      const brief = matchupBrief(hero, vs, { rank });
      if (brief.error) return { status: 400, body: { code: 'invalid_input', error: brief.error } };
      return {
        status: 200,
        cacheControl: 'public, max-age=3600',
        body: { ...brief, lines: { en: matchupLines(brief, 'en'), zh: matchupLines(brief, 'zh'), ru: matchupLines(brief, 'ru'), es: matchupLines(brief, 'es') } },
      };
    },

    wiki(query = {}, opts) {
      const bad = (error) => ({ status: 400, body: { code: 'invalid_input', error } });
      const parseEnum = (raw, validSet, name) => {
        if (raw === undefined || raw === null || raw === '') return { ok: true, value: undefined };
        if (typeof raw !== 'string') return { ok: false, error: `Invalid ${name}` };
        const val = raw.trim().toLowerCase();
        if (!val) return { ok: true, value: undefined };
        if (!validSet.has(val)) return { ok: false, error: `Invalid ${name}: ${val}` };
        return { ok: true, value: val };
      };
      const modeRes = parseEnum(query.mode, WIKI_MODES, 'mode');
      if (!modeRes.ok) return bad(modeRes.error);
      const typeRes = parseEnum(query.type, WIKI_TYPES, 'type');
      if (!typeRes.ok) return bad(typeRes.error);
      const scopeRes = parseEnum(query.scope, WIKI_SCOPES, 'scope');
      if (!scopeRes.ok) return bad(scopeRes.error);
      const detailRes = parseEnum(query.detail, WIKI_DETAILS, 'detail');
      if (!detailRes.ok) return bad(detailRes.error);
      const langRes = parseEnum(query.lang, WIKI_LANGS, 'lang');
      if (!langRes.ok) return bad(langRes.error);

      let limit;
      if (query.limit !== undefined && query.limit !== null && String(query.limit).trim() !== '') {
        if (typeof query.limit !== 'string' && typeof query.limit !== 'number') return bad('Invalid limit');
        const rawLimit = String(query.limit).trim();
        if (!/^\d{1,3}$/.test(rawLimit)) return bad('Invalid limit (expected integer 1-200)');
        const numLimit = Number(rawLimit);
        if (numLimit < 1 || numLimit > 200) return bad('Invalid limit (expected integer 1-200)');
        limit = numLimit;
      }

      let offset;
      if (query.offset !== undefined && query.offset !== null && String(query.offset).trim() !== '') {
        if (typeof query.offset !== 'string' && typeof query.offset !== 'number') return bad('Invalid offset');
        const rawOffset = String(query.offset).trim();
        if (!/^\d{1,6}$/.test(rawOffset)) return bad('Invalid offset (expected non-negative integer)');
        offset = Number(rawOffset);
      }

      let tables = false;
      if (query.tables !== undefined && query.tables !== null && query.tables !== '') {
        const t = query.tables;
        if (t !== '1' && t !== '0' && t !== 'true' && t !== 'false' && t !== true && t !== false) {
          return bad('Invalid tables flag (expected true|false|1|0)');
        }
        tables = t === '1' || t === 'true' || t === true;
      }

      let includeItems = false;
      const rawIncludeItems = query.include_items ?? query.includeItems;
      if (rawIncludeItems !== undefined && rawIncludeItems !== null && rawIncludeItems !== '') {
        if (
          rawIncludeItems !== '1'
          && rawIncludeItems !== '0'
          && rawIncludeItems !== 'true'
          && rawIncludeItems !== 'false'
          && rawIncludeItems !== true
          && rawIncludeItems !== false
        ) {
          return bad('Invalid include_items flag (expected true|false|1|0)');
        }
        includeItems = rawIncludeItems === '1' || rawIncludeItems === 'true' || rawIncludeItems === true;
      }

      const capStr = (v, max = 120) => {
        if (typeof v === 'number' && Number.isFinite(v)) return String(v).slice(0, max);
        return typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined;
      };
      const parseList = (v, maxItems, maxItemLen = 60) => {
        if (v == null || v === '') return undefined;
        const rawItems = Array.isArray(v) ? v : [v];
        const out = [];
        for (const entry of rawItems) {
          if (typeof entry !== 'string' && typeof entry !== 'number') continue;
          for (const part of String(entry).split(/[,，;]+/)) {
            const clean = part.trim().slice(0, maxItemLen);
            if (clean) out.push(clean);
            if (out.length >= maxItems) return out;
          }
        }
        return out.length ? out : undefined;
      };

      const mode = modeRes.value;
      const args = {
        mode,
        query: capStr(query.query ?? query.q ?? query.name ?? (mode === 'mechanic' ? query.id : undefined), 120),
        hero: capStr(query.hero, 60),
        heroes: parseList(query.heroes, 12, 60),
        ability: capStr(query.ability, 80),
        item: capStr(query.item, 80),
        items: parseList(query.items, 20, 60),
        topics: parseList(query.topics, 15, 60),
        table: capStr(query.table ?? (!mode || mode === 'table' ? query.id : undefined), 20),
        type: typeRes.value,
        scope: scopeRes.value,
        detail: detailRes.value,
        tables,
        include_items: includeItems,
        section: capStr(query.section, 120),
        ...(langRes.value ? { lang: langRes.value } : {}),
        ...(limit !== undefined ? { limit } : {}),
        ...(offset !== undefined ? { offset } : {}),
      };
      const out = dispatchWikiQuery(args, opts);
      if (out?.error) {
        if (/missing/.test(out.error)) {
          return { status: 503, cacheControl: 'no-store', body: { code: out.error, ...out } };
        }
        const status = /not_found/.test(out.error) ? 404 : 400;
        return { status, body: { code: out.error, ...out } };
      }
      return { status: 200, cacheControl: 'public, max-age=3600', body: out };
    },

    /** Offline-first Dota 2 Mechanics KB + Wiki lookup (committed snapshots only, zero LLM/upstream calls). */
    mechanics(query = {}, opts = {}) {
      const capStr = (v, max = 120) => {
        if (typeof v === 'number' && Number.isFinite(v)) return String(v).slice(0, max);
        return typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined;
      };
      const parseList = (v, maxItems, maxItemLen = 60) => {
        if (v == null || v === '') return undefined;
        const rawItems = Array.isArray(v) ? v : [v];
        const out = [];
        for (const entry of rawItems) {
          if (typeof entry !== 'string' && typeof entry !== 'number') continue;
          for (const part of String(entry).split(/[,，;]+/)) {
            const clean = part.trim().slice(0, maxItemLen);
            if (clean) out.push(clean);
            if (out.length >= maxItems) return out;
          }
        }
        return out.length ? out : undefined;
      };
      const checkEnum = (raw, allowed, name) => {
        if (raw == null || raw === '') return { ok: true, value: undefined };
        const v = String(raw).trim().toLowerCase();
        if (!allowed.includes(v)) return { ok: false, error: `Invalid ${name} parameter` };
        return { ok: true, value: v };
      };
      const sourceRes = checkEnum(query.source, ['kb', 'wiki'], 'source');
      if (!sourceRes.ok) return { status: 400, body: { code: 'invalid_source', error: sourceRes.error } };
      const modeRes = checkEnum(query.mode, ['rule', 'hero', 'item', 'interact', 'counters', 'macro', 'units', 'search', 'mechanic', 'table', 'list'], 'mode');
      if (!modeRes.ok) return { status: 400, body: { code: 'invalid_mode', error: modeRes.error } };
      const langRes = checkEnum(query.lang, ['en', 'zh', 'ru', 'es'], 'lang');
      if (!langRes.ok) return { status: 400, body: { code: 'invalid_lang', error: langRes.error } };
      const detailRes = checkEnum(query.detail, ['brief', 'summary', 'full'], 'detail');
      if (!detailRes.ok) return { status: 400, body: { code: 'invalid_detail', error: detailRes.error } };

      const out = dispatchMechanicsQuery({
        source: sourceRes.value,
        mode: modeRes.value,
        query: capStr(query.query ?? query.q ?? query.name, 120),
        hero: capStr(query.hero, 60),
        heroes: parseList(query.heroes, 12, 60),
        ability: capStr(query.ability, 80),
        item: capStr(query.item, 80),
        items: parseList(query.items, 20, 60),
        topics: parseList(query.topics, 15, 60),
        table: capStr(query.table, 20),
        type: capStr(query.type, 30),
        scope: capStr(query.scope, 30),
        role: capStr(query.role, 30),
        bracket: capStr(query.bracket, 30),
        section: capStr(query.section, 120),
        detail: detailRes.value,
        tables: query.tables === '1' || query.tables === 'true' || query.tables === true ? true : undefined,
        include_items: query.include_items === '1' || query.include_items === 'true' || query.include_items === true ? true : undefined,
        ...(langRes.value ? { lang: langRes.value } : {}),
        ...(query.limit != null && /^\d{1,3}$/.test(String(query.limit)) ? { limit: Math.min(200, Math.max(1, Number(query.limit))) } : {}),
        ...(query.offset != null && /^\d{1,6}$/.test(String(query.offset)) ? { offset: Number(query.offset) } : {}),
      }, opts);
      if (out?.error) {
        if (/missing/.test(out.error)) {
          return { status: 503, cacheControl: 'no-store', body: { code: out.error, ...out } };
        }
        const status = /not_found/.test(out.error) ? 404 : 400;
        return { status, body: { code: out.error, ...out } };
      }
      return { status: 200, cacheControl: 'public, max-age=3600', body: out };
    },

    async availability(matchId) {
      if (!MATCH_ID.test(String(matchId))) return badMatch;
      return { status: 200, cacheControl: 'no-store', body: await service.availability(String(matchId)) };
    },

    async prepare(matchId, { admit } = {}) {
      const id = String(matchId);
      if (!MATCH_ID.test(id)) return badMatch;
      const now = await service.availability(id);
      if (now.trace && !now.trace_outdated) return { status: 200, body: { status: 'ready' } };
      if (!now.can_parse) return now.trace ? { status: 200, body: { status: 'ready' } } : { status: 503, body: { status: 'unavailable' } };
      if (now.parse && (now.parse.status === 'running' || (now.parse.status === 'failed' && now.parse.final))) {
        return { status: 200, body: now.parse };
      }
      const out = await service.prepare(id, admit ? { admit } : undefined);
      if (out.status === 'refused') return out.refusal;
      return { status: out.status === 'running' ? 202 : 200, body: out };
    },

    async uploadUrl(matchId, rawBody = {}, { admit } = {}) {
      const id = String(matchId);
      if (!MATCH_ID.test(id)) return badMatch;
      const rawBytes = rawBody?.bytes;
      if (typeof rawBytes !== 'number' || !Number.isSafeInteger(rawBytes) || rawBytes < SIGNED_UPLOAD_MIN_BYTES) {
        return {
          status: 400,
          cacheControl: 'no-store',
          body: {
            code: 'invalid_input',
            error: `bytes must be an integer between ${SIGNED_UPLOAD_MIN_BYTES} and ${SIGNED_UPLOAD_MAX_BYTES}`,
            min_bytes: SIGNED_UPLOAD_MIN_BYTES,
            max_bytes: SIGNED_UPLOAD_MAX_BYTES,
          },
        };
      }
      if (rawBytes > SIGNED_UPLOAD_MAX_BYTES) {
        return {
          status: 413,
          cacheControl: 'no-store',
          body: {
            code: 'too_large',
            error: `Replay file exceeds ${SIGNED_UPLOAD_MAX_BYTES} byte limit`,
            max_bytes: SIGNED_UPLOAD_MAX_BYTES,
          },
        };
      }
      if (typeof service.createUploadUrl !== 'function') {
        return { status: 503, cacheControl: 'no-store', body: { code: 'upload_not_configured', error: 'Direct .dem upload is not configured' } };
      }
      const avail = await service.availability(id);
      if (!avail?.can_upload_dem) {
        return { status: 503, cacheControl: 'no-store', body: { code: 'upload_not_configured', error: 'Direct .dem upload is not configured' } };
      }
      if (avail.trace) {
        return { status: 409, cacheControl: 'no-store', body: { code: 'already_parsed', status: 'ready', error: 'Match already has a parsed replay trace' } };
      }
      if (avail.parse?.status === 'running') {
        return { status: 409, cacheControl: 'no-store', body: { code: 'parse_running', status: 'running', error: 'A replay parse is already running for this match' } };
      }
      const reason = avail.parse?.reason;
      const isUploadAllowed = !avail.can_parse
        || (avail.parse?.status === 'failed' && (reason === 'replay_gone' || reason === 'no_replay_url'));
      if (!isUploadAllowed) {
        return { status: 409, cacheControl: 'no-store', body: { code: 'upload_not_allowed', error: 'Upload is not allowed for this match state' } };
      }
      if (admit) {
        const refusal = await admit();
        if (refusal) return refusal;
      }
      const out = await service.createUploadUrl(id, rawBytes);
      if (out.status === 'ok') {
        return {
          status: 200,
          cacheControl: 'no-store',
          body: {
            upload_url: out.upload_url,
            upload_key: out.upload_key,
            expires_in_sec: out.expires_in_sec,
            max_bytes: out.max_bytes,
          },
        };
      }
      if (out.status === 'upload_not_configured') {
        return { status: 503, cacheControl: 'no-store', body: { code: 'upload_not_configured', error: 'Direct .dem upload is not configured' } };
      }
      if (out.status === 'too_large') {
        return { status: 413, cacheControl: 'no-store', body: { code: 'too_large', max_bytes: out.max_bytes, error: 'Replay file exceeds size limit' } };
      }
      if (out.status === 'invalid_size') {
        return { status: 400, cacheControl: 'no-store', body: { code: 'invalid_input', min_bytes: out.min_bytes, max_bytes: out.max_bytes, error: 'Invalid upload byte size' } };
      }
      if (out.status === 'already_parsed') {
        return { status: 409, cacheControl: 'no-store', body: { code: 'already_parsed', status: 'ready', error: 'Match already has a parsed replay trace' } };
      }
      if (out.status === 'parse_running') {
        return { status: 409, cacheControl: 'no-store', body: { code: 'parse_running', status: 'running', error: 'A replay parse is already running for this match' } };
      }
      if (out.status === 'upload_not_allowed') {
        return { status: 409, cacheControl: 'no-store', body: { code: 'upload_not_allowed', error: 'Upload is not allowed for this match state' } };
      }
      return { status: 503, cacheControl: 'no-store', body: { code: 'upload_sign_failed', error: 'Could not prepare upload URL right now' } };
    },

    async prepareUploaded(matchId, rawBody = {}, { admit } = {}) {
      const id = String(matchId);
      if (!MATCH_ID.test(id)) return badMatch;
      const uploadKey = typeof rawBody?.upload_key === 'string' ? rawBody.upload_key : '';
      if (!isUploadKeyFor(uploadKey, id)) {
        return { status: 400, cacheControl: 'no-store', body: { code: 'invalid_upload_key', error: 'Invalid upload_key for this match' } };
      }
      if (typeof service.prepareUploaded !== 'function') {
        return { status: 503, cacheControl: 'no-store', body: { code: 'upload_not_configured', status: 'unavailable', error: 'Direct .dem upload is not configured' } };
      }
      const out = await service.prepareUploaded(id, uploadKey, admit ? { admit } : undefined);
      if (out.status === 'refused') return out.refusal;
      if (out.status === 'invalid_upload_key') {
        return { status: 400, cacheControl: 'no-store', body: { code: 'invalid_upload_key', error: 'Invalid upload_key for this match' } };
      }
      if (out.status === 'upload_not_allowed') {
        return { status: 409, cacheControl: 'no-store', body: { code: 'upload_not_allowed', error: 'Upload is not allowed for this match state' } };
      }
      if (out.status === 'upload_not_configured' || out.status === 'unavailable') {
        return { status: 503, cacheControl: 'no-store', body: { code: 'upload_not_configured', status: 'unavailable', error: 'Direct .dem upload is not configured' } };
      }
      return { status: out.status === 'running' ? 202 : 200, cacheControl: 'no-store', body: out };
    },

    async reviewStatus(matchId, query = {}) {
      const id = String(matchId);
      if (!MATCH_ID.test(id)) return badMatch;
      const parsed = parseReviewQuery(service, query);
      if (parsed.error) return parsed.error;
      const out = await service.status(id, parsed.hero, parsed.lang, parsed.plan, parsed.model, parsed.focusFight, parsed.focusKey ?? null);
      if (out?.status === 'invalid_focus_fight') {
        return { status: 400, cacheControl: 'no-store', body: { code: 'invalid_focus_fight', error: 'Focus fight does not exist in this match' } };
      }
      return { status: 200, cacheControl: 'no-store', body: out };
    },

    async reviewStart(matchId, rawBody = {}, { admit, admitParse, onFailure } = {}) {
      const id = String(matchId);
      if (!MATCH_ID.test(id)) return badMatch;
      const parsed = parseReviewPostBody(service, rawBody);
      if (parsed.error) return parsed.error;
      const { hero, lang, plan, model, focusFight, refresh } = parsed;
      const now = await service.status(id, hero, lang, plan, model, focusFight, null);
      if (now.status === 'invalid_focus_fight') {
        return { status: 400, body: { code: 'invalid_focus_fight', error: 'Focus fight does not exist in this match' } };
      }
      const canUpgradeStale = refresh === true && now.status === 'ready' && now.stale_version === true;
      if (now.status !== 'none' && now.status !== 'failed' && !canUpgradeStale) {
        return { status: now.status === 'no_trace' || now.status === 'unknown_hero' ? 404 : 200, body: now };
      }
      if (!(await service.availability(id)).model_configured) {
        return { status: 503, body: { status: 'unavailable', reason: 'model_not_configured' } };
      }
      const out = await service.start(id, hero, lang, {
        plan,
        model,
        ...(focusFight ? { focusFight } : {}),
        ...(refresh === true ? { refresh: true } : {}),
        ...(admit ? { admit } : {}),
        ...(admitParse ? { admitParse } : {}),
        ...(onFailure ? { onFailure } : {}),
      });
      if (out.status === 'refused') return out.refusal;
      if (out.status === 'invalid_focus_fight') {
        return { status: 400, body: { code: 'invalid_focus_fight', error: 'Focus fight does not exist in this match' } };
      }
      return { status: out.status === 'running' ? 202 : out.status === 'unavailable' ? 503 : 200, body: out };
    },

    async evidence(matchId, query = {}) {
      const id = String(matchId);
      if (!MATCH_ID.test(id)) return badMatch;
      const parsed = parseEvidenceQuery(query);
      if (parsed.error) return parsed.error;
      let resolvedModel = null;
      if (parsed.model) {
        resolvedModel = modelOfRequest(service, parsed.model);
        if (resolvedModel === false) return { status: 400, body: { code: 'invalid_model', error: 'Unknown model' } };
      }
      const opts = {
        ...(parsed.plan ? { plan: parsed.plan } : {}),
        ...(parsed.focusFight ? { focusFight: parsed.focusFight } : {}),
        ...(resolvedModel ? { model: resolvedModel } : {}),
        ...(parsed.version ? { version: parsed.version } : {}),
        ...(parsed.snapshot ? { snapshot: parsed.snapshot } : {}),
      };
      const out = Object.keys(opts).length
        ? await service.evidence(id, parsed.hero, parsed.lang, parsed.ref, opts)
        : await service.evidence(id, parsed.hero, parsed.lang, parsed.ref);
      if (out.status !== 'ok') return { status: 404, body: { code: out.status, error: 'No such evidence' } };
      return { status: 200, cacheControl: 'private, max-age=3600', body: out };
    },

    async moment(matchId, query = {}) {
      const id = String(matchId);
      if (!MATCH_ID.test(id)) return badMatch;
      const parsed = parseMomentQuery(query);
      if (parsed.error) return parsed.error;
      const out = await service.moment(id, parsed.hero, parsed.lang, parsed.t, parsed.to);
      if (out.status !== 'ok') return { status: 404, body: { code: out.status, error: 'No such moment' } };
      return { status: 200, cacheControl: 'private, max-age=3600', body: out };
    },

    async track(matchId, query = {}) {
      const id = String(matchId);
      if (!MATCH_ID.test(id)) return badMatch;
      const parsed = parseTrackQuery(query);
      if (parsed.error) return parsed.error;
      const out = await service.track(id, parsed.hero, parsed.lang, { from: parsed.from, to: parsed.to, viewer: parsed.viewer });
      if (out.status === 'invalid_window') return { status: 400, body: { code: out.status, error: 'Invalid time window' } };
      if (out.status !== 'ok') return { status: 404, body: { code: out.status, error: 'No such track' } };
      return { status: 200, cacheControl: 'private, max-age=3600', body: out };
    },

    async feedback(matchId, rawBody = {}, { beforeCall, internal = false } = {}) {
      const id = String(matchId);
      if (!MATCH_ID.test(id)) return badMatch;
      const parsed = parseFeedbackPostBody(service, rawBody);
      if (parsed.error) return parsed.error;
      if (!service.feedback) return { status: 503, body: { code: 'unavailable', error: 'Feedback is not kept here' } };
      if (beforeCall) {
        const refusal = await beforeCall();
        if (refusal) return refusal;
      }
      const out = await service.feedback(id, parsed.hero, parsed.lang, {
        plan: parsed.plan,
        model: parsed.model,
        focusFight: parsed.focusFight,
        focusKey: parsed.focusKey ?? null,
        value: parsed.value,
        internal: Boolean(internal),
      });
      if (out.status === 'ok') return { status: 200, body: { status: 'ok' } };
      if (out.status === 'unavailable') return { status: 503, body: { code: 'unavailable', error: 'Feedback could not be kept' } };
      return { status: 404, body: { code: out.status, error: 'No such finding to speak of' } };
    },

    async focusCheck(matchId, rawBody = {}, { beforeCall, signal } = {}) {
      const id = String(matchId);
      if (!MATCH_ID.test(id)) return badMatch;
      const parsed = parseFocusCheckRequest(service, rawBody);
      if (parsed.error) return parsed.error;
      if (typeof service.focusCheck !== 'function') {
        return { status: 503, body: { code: 'unavailable', error: 'Focus check is not enabled' } };
      }
      const avail = await service.availability(id);
      const cannot = chatPreconditionError(avail, parsed.hero);
      if (cannot) {
        return {
          status: cannot === 'unavailable' ? 503 : 404,
          cacheControl: 'no-store',
          body: { code: cannot, error: cannot === 'no_trace' ? 'No trace for this match' : cannot === 'unknown_hero' ? 'Hero not in this match' : 'Model unavailable' },
        };
      }
      if (beforeCall) {
        const refusal = await beforeCall();
        if (refusal) return refusal;
      }
      const out = await service.focusCheck({
        matchId: id,
        hero: parsed.hero,
        lang: parsed.lang,
        model: parsed.model,
        focus: parsed.focus,
        signal,
      });
      if (out.status === 'ok') return { status: 200, cacheControl: 'no-store', body: out };
      if (out.status === 'no_trace' || out.status === 'unknown_hero') return { status: 404, body: { code: out.status, error: 'Not found' } };
      if (out.status === 'unavailable') return { status: 503, body: { code: 'unavailable', error: 'Model unavailable' } };
      return { status: 502, body: { code: out.reason ?? 'failed', error: 'Could not evaluate focus card' } };
    },

    async teamAuditStatus(matchId, query = {}) {
      const id = String(matchId);
      if (!MATCH_ID.test(id)) return badMatch;
      const parsed = parseTeamAuditQueryRequest(service, query);
      if (parsed.error) return parsed.error;
      if (typeof service.teamAuditStatus !== 'function') {
        return { status: 503, body: { code: 'unavailable', error: 'Team audit is not enabled' } };
      }
      const out = await service.teamAuditStatus(id, parsed);
      if (out.status === 'no_trace') return { status: 404, cacheControl: 'no-store', body: { status: 'no_trace', code: 'no_trace', error: 'No trace for this match' } };
      if (out.status === 'winner_unknown') return { status: 422, cacheControl: 'no-store', body: { status: 'winner_unknown', code: 'winner_unknown', error: 'Match winner cannot be established; pick Radiant or Dire explicitly.' } };
      if (out.status === 'unavailable') return { status: 503, cacheControl: 'no-store', body: out };
      return { status: 200, cacheControl: 'no-store', body: out };
    },

    async teamAuditStart(matchId, rawBody = {}, { admit, signal } = {}) {
      const id = String(matchId);
      if (!MATCH_ID.test(id)) return badMatch;
      const parsed = parseTeamAuditPostRequest(service, rawBody);
      if (parsed.error) return parsed.error;
      if (typeof service.teamAuditStart !== 'function') {
        return { status: 503, body: { code: 'unavailable', error: 'Team audit is not enabled' } };
      }
      const out = await service.teamAuditStart(id, {
        ...parsed,
        ...(admit ? { admit } : {}),
        ...(signal ? { signal } : {}),
      });
      if (out.status === 'refused') return out.refusal;
      if (out.status === 'ready') return { status: 200, cacheControl: 'no-store', body: out };
      if (out.status === 'no_trace') return { status: 404, cacheControl: 'no-store', body: { status: 'no_trace', code: 'no_trace', error: 'No trace for this match' } };
      if (out.status === 'winner_unknown') return { status: 422, cacheControl: 'no-store', body: { status: 'winner_unknown', code: 'winner_unknown', error: 'Match winner cannot be established; pick Radiant or Dire explicitly.' } };
      if (out.status === 'unavailable') return { status: 503, cacheControl: 'no-store', ...(out.retry_in_sec ? { retryAfterSec: out.retry_in_sec } : {}), body: out };
      if (out.status === 'aborted') return { status: 499, cacheControl: 'no-store', body: { status: 'aborted', code: 'aborted', error: 'Client disconnected' } };
      return { status: 502, cacheControl: 'no-store', body: { status: 'failed', code: out.reason ?? 'failed', reason: out.reason ?? 'failed', error: 'Could not generate team audit' } };
    },
  };
}
