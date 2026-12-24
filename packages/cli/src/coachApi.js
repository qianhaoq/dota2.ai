/**
 * The dota2.ai HTTP API client for terminals and agents (CLI, MCP stdio):
 *   GET  /api/agent/:id/scoreboard             factual 10-player scoreboard
 *   GET  /api/agent/players/:account/recent    a player's recent public games
 *   GET  /api/agent/matchup?hero=&vs=[&rank=]  hero vs hero: pro games + public games by rank
 *   POST /api/agent/:id/chat                   replay-backed follow-up question (SSE)
 * Origin: DOTA2AI_API_BASE, default https://dota2.ai. No keys needed.
 *
 * Errors carry `code`: INVALID_INPUT (exit 2), NOT_FOUND (exit 3), UPSTREAM (exit 4).
 */

import { heroByInput, normalizeMatchId } from '@dota2ai/review-engine';

const STEAM64_BASE = 76561197960265728n;
const MAX_ACCOUNT = 2n ** 32n - 1n;
const PROFILE_HOSTS = ['steamcommunity.com', 'opendota.com', 'dotabuff.com', 'stratz.com'];

export function apiError(code, message, extra = {}) {
  return Object.assign(new Error(message), { code, ...extra });
}

export const EXIT = { INVALID_INPUT: 2, NOT_FOUND: 3, UPSTREAM: 4 };

function fromDigits(d) {
  if (!/^\d{1,20}$/.test(d)) return null;
  const n = BigInt(d);
  if (n >= 1n && n <= MAX_ACCOUNT) return n.toString();
  if (n > STEAM64_BASE && n - STEAM64_BASE <= MAX_ACCOUNT) return (n - STEAM64_BASE).toString();
  return null;
}

/**
 * A Steam friend code (32-bit account id), SteamID64, [U:1:n], or a Steam /
 * OpenDota / Dotabuff / STRATZ profile link -> the friend code. Vanity Steam
 * URLs (/id/name) need a Steam API call and are rejected with a hint.
 */
export function parseAccount(input) {
  const raw = String(input ?? '').trim();
  const bare = fromDigits(raw);
  if (bare) return bare;
  const u1 = raw.match(/^\[?U:1:(\d{1,10})\]?$/i);
  if (u1 && fromDigits(u1[1])) return fromDigits(u1[1]);
  let url;
  try { url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`); } catch { url = null; }
  const host = url?.hostname.toLowerCase() ?? '';
  if (url && PROFILE_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) {
    if (/^\/id\/[^/]+/i.test(url.pathname) && host.endsWith('steamcommunity.com')) {
      throw apiError('INVALID_INPUT', 'Steam custom URLs (/id/name) cannot be resolved: use the friend code shown in Dota 2, or a /profiles/7656… link');
    }
    const m = url.pathname.match(/^\/(?:profiles|players)\/(\d{1,20})(?=\/|$)/i);
    const id = m ? fromDigits(m[1]) : null;
    if (id) return id;
  }
  throw apiError('INVALID_INPUT', `Not a Steam friend code or profile link: ${raw || '(empty)'}`);
}

export function parseMatchId(raw) {
  const s = normalizeMatchId(raw);
  if (!s) throw apiError('INVALID_INPUT', `Not a match id: ${String(raw ?? '').trim() || '(empty)'}`);
  return s;
}

/**
 * Seat index (0-9) of a hero in a scoreboard: slug, replay key, English or Chinese name,
 * curated CN/EN nickname (e.g. 小鹿, 骷髅王, 蓝猫, PA, QOP), or hero id.
 */
export function findSeat(scoreboard, hero) {
  if (hero == null || hero === '') return null;
  const raw = String(hero).trim();
  if (!raw) return null;
  const resolved = heroByInput(hero);
  const q = raw.toLowerCase().replace(/^npc_dota_hero_/, '').replace(/[\s_'’-]+/g, '');
  const p = scoreboard.players.find((x) => (resolved != null && x.hero.id === resolved.id)
    || String(x.hero.id) === q
    || x.hero.slug.replace(/_/g, '') === q
    || x.hero.en.toLowerCase().replace(/[\s_'’-]+/g, '') === q
    || x.hero.zh === raw);
  if (!p) throw apiError('INVALID_INPUT', `Hero not in this match: ${hero}`);
  return p.slot;
}

/** Resolve any hero input to the canonical replay hero key when known, else normalized string. */
export function normalizeHeroKey(hero) {
  const raw = String(hero ?? '').trim();
  if (!raw) throw apiError('INVALID_INPUT', 'hero is required');
  const resolved = heroByInput(raw);
  if (resolved?.key) return resolved.key;
  return raw.toLowerCase().replace(/^npc_dota_hero_/, '').replace(/[\s-]+/g, '_');
}

export const ASK_TIMEOUT_MS = 180_000;

export function createCoachApi({ env = process.env, fetchImpl = (...a) => globalThis.fetch(...a), timeoutMs = 30000, askTimeoutMs = ASK_TIMEOUT_MS, client = null } = {}) {
  const base = String(env.DOTA2AI_API_BASE || 'https://dota2.ai').replace(/\/+$/, '');
  const url = (path) => new URL(`${base}${path.startsWith('/') ? path : `/${path}`}`);
  const clientHeader = typeof client === 'string' && /^[a-z_]{2,20}$/.test(client) ? { 'X-Dota2ai-Client': client } : {};

  async function request(path, init = {}, ms = timeoutMs) {
    let res;
    try {
      res = await fetchImpl(url(path), { ...init, headers: { Accept: 'application/json', ...clientHeader, ...(init.headers ?? {}) }, signal: AbortSignal.timeout(ms) });
    } catch {
      throw apiError('UPSTREAM', 'dota2.ai request failed');
    }
    return res;
  }
  async function getJson(path) {
    const res = await request(path);
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      const msg = body?.error ?? `HTTP ${res.status}`;
      if (res.status === 400) throw apiError('INVALID_INPUT', msg);
      if (res.status === 404 || res.status === 422) throw apiError('NOT_FOUND', msg, { reason: body?.code ?? null });
      if (res.status === 429) throw apiError('RATE_LIMITED', msg, { status: res.status, retryAfterSec: Number(res.headers?.get?.('retry-after')) || undefined });
      throw apiError('UPSTREAM', msg, { status: res.status, retryAfterSec: Number(res.headers?.get?.('retry-after')) || undefined });
    }
    if (!body || typeof body !== 'object') throw apiError('UPSTREAM', 'dota2.ai returned no JSON');
    return body;
  }

  return {
    base,
    /** Factual 10-player scoreboard. */
    scoreboard: (matchId) => getJson(`/api/agent/${parseMatchId(matchId)}/scoreboard`),
    /** A player's recent public games; `account` is a friend code or profile link. */
    recent: (account) => getJson(`/api/agent/players/${parseAccount(account)}/recent`),
    /** Hero vs hero from pro games and public ranked games by bracket. */
    matchup: (hero, vs, rank) => getJson(`/api/agent/matchup?hero=${encodeURIComponent(String(hero ?? ''))}&vs=${encodeURIComponent(String(vs ?? ''))}${rank ? `&rank=${encodeURIComponent(String(rank))}` : ''}`),
    /** Progressive Dota 2 Wiki lookup (mechanics, hero/item edge cases, embedded interaction tables, interact matrix). */
    wiki: (params = {}) => {
      const sp = new URLSearchParams();
      for (const [k, v] of Object.entries(params ?? {})) {
        if (v === undefined || v === null || v === '') continue;
        if (Array.isArray(v)) {
          const joined = v.map((x) => String(x ?? '').trim()).filter(Boolean).join(',');
          if (joined) sp.set(k, joined);
        } else {
          sp.set(k, String(v));
        }
      }
      return getJson(`/api/agent/wiki${sp.size ? `?${sp.toString()}` : ''}`);
    },
    /** Compiled Dota 2 Mechanics KB + Wiki lookup with explicit conflict propagation. */
    mechanics: (params = {}) => {
      const sp = new URLSearchParams();
      for (const [k, v] of Object.entries(params ?? {})) {
        if (v === undefined || v === null || v === '') continue;
        if (Array.isArray(v)) {
          const joined = v.map((x) => String(x ?? '').trim()).filter(Boolean).join(',');
          if (joined) sp.set(k, joined);
        } else {
          sp.set(k, String(v));
        }
      }
      return getJson(`/api/agent/mechanics${sp.size ? `?${sp.toString()}` : ''}`);
    },
    /**
     * Ask a replay-backed follow-up about one hero (`POST /api/agent/:id/chat` SSE).
     */
    async ask(matchId, hero, question, { lang = 'en', coach = undefined, history = [], onText = () => {}, onReplace = () => {} } = {}) {
      const id = parseMatchId(matchId);
      const heroKey = normalizeHeroKey(hero);
      const reqLang = lang === 'zh' ? 'zh' : lang === 'ru' ? 'ru' : lang === 'es' ? 'es' : 'en';
      const safeHistory = Array.isArray(history)
        ? history
          .filter((h) => h && typeof h.q === 'string' && typeof h.a === 'string')
          .slice(-6)
          .map((h) => ({
            q: h.q,
            a: h.a,
            ...(typeof h.turn_manifest === 'string' && h.turn_manifest ? { turn_manifest: h.turn_manifest } : {}),
          }))
        : [];
      const res = await request(`/api/agent/${id}/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', Accept: 'text/event-stream' },
        body: JSON.stringify({
          hero: heroKey,
          question: String(question ?? ''),
          lang: reqLang,
          ...(typeof coach === 'string' && coach.trim() ? { coach: coach.trim() } : {}),
          history: safeHistory,
        }),
      }, askTimeoutMs);
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        const msg = body?.error ?? `HTTP ${res.status}`;
        if (res.status === 400) throw apiError('INVALID_INPUT', msg);
        if (res.status === 404 || res.status === 422) throw apiError('NOT_FOUND', msg);
        if (res.status === 429) throw apiError('RATE_LIMITED', msg, { retryAfterSec: Number(res.headers?.get?.('retry-after')) || undefined });
        throw apiError('UPSTREAM', msg);
      }
      let answer = '';
      let unverified = [];
      let turnManifest = null;
      let done = false;
      let buf = '';
      const decoder = new TextDecoder();
      const take = (frame) => {
        for (const rawLine of frame.split('\n')) {
          if (!rawLine.startsWith('data:')) continue;
          const payload = rawLine.slice(5).trim();
          if (!payload) continue;
          let msg;
          try { msg = JSON.parse(payload); } catch { continue; }
          if (typeof msg.delta === 'string') { answer += msg.delta; onText(msg.delta); }
          if (typeof msg.replace_text === 'string') { answer = msg.replace_text; onReplace(msg.replace_text); }
          if (typeof msg.text === 'string') { answer += msg.text; onText(msg.text); }
          if (typeof msg.turn_manifest === 'string' && msg.turn_manifest) turnManifest = msg.turn_manifest;
          if (Array.isArray(msg.unverified)) unverified = msg.unverified;
          if (msg.done) done = true;
          if (msg.error) {
            if (msg.error === 'no_trace') {
              throw apiError(
                'NOT_FOUND',
                `This match has no parsed replay trace yet. Open https://dota2.ai/r/${id} or use replay_review on the hosted MCP endpoint (https://dota2.ai/mcp) first to parse the Valve replay.`,
                { reason: 'no_trace' },
              );
            }
            if (msg.error === 'unknown_hero') throw apiError('INVALID_INPUT', `Hero not in this match: ${hero}`);
            throw apiError('UPSTREAM', String(msg.error));
          }
        }
      };
      try {
        for await (const chunk of res.body) {
          buf = (buf + decoder.decode(chunk, { stream: true })).replace(/\r\n/g, '\n');
          let i;
          while ((i = buf.indexOf('\n\n')) >= 0) { take(buf.slice(0, i)); buf = buf.slice(i + 2); }
        }
        buf = (buf + decoder.decode()).replace(/\r\n/g, '\n');
        if (buf.trim()) take(buf);
      } catch (err) {
        if (err?.code) throw err;
        throw apiError('UPSTREAM', 'The answer stream was interrupted before it finished; ask again', { cause: err });
      }
      if (!done) throw apiError('UPSTREAM', 'The answer was cut off before it finished; ask again', { partial: answer });
      return {
        match_id: Number(id),
        hero: heroKey,
        lang: reqLang,
        answer,
        source: 'replay',
        unverified,
        ...(turnManifest ? { turn_manifest: turnManifest } : {}),
      };
    },
  };
}
