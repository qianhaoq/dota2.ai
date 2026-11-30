/**
 * Steam Web API as the fallback for "your recent games" when OpenDota is
 * unavailable: IDOTA2Match_570/GetMatchHistory, with the STEAM_WEB_API_KEY the
 * server already uses for hero names.
 *
 * What it gives per match: id, start time, lobby type, and for the player
 * their hero and seat. What it does not: who won, K/D/A, duration, game mode.
 * Those stay absent (shown as unknown), never 0 or a guess. The Steam GC
 * cannot fill in here: it only answers history for its own account
 * (services/steam-retriever/README.md).
 *
 * The key travels in the query string (the API takes it nowhere else), so no
 * URL is ever logged or put in an error. mapWebApiHistory is pure.
 */
const HOST = 'https://api.steampowered.com';
/** `result.status` when the player has not made their match data public. */
const STATUS_PRIVATE = 15;
const STEAM64_BASE = 76561197960265728n;
const MAX_ACCOUNT_ID = 2n ** 32n - 1n;
const VALID_VANITY_RE = /^[A-Za-z0-9_-]{2,64}$/;
const ALLOWED_AVATAR_HOSTS = new Set([
  'avatars.steamstatic.com',
  'avatars.akamai.steamstatic.com',
  'avatars.cloudflare.steamstatic.com',
  'cdn.cloudflare.steamstatic.com',
]);

const int = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : null);

/** Convert a 32-bit Dota/Steam friend code to a 17-digit SteamID64 string, or null. */
export function accountIdToSteamId64(accountId) {
  const n = typeof accountId === 'number' && Number.isInteger(accountId) && accountId >= 1 && accountId <= Number(MAX_ACCOUNT_ID)
    ? BigInt(accountId)
    : typeof accountId === 'string' && /^[1-9]\d{0,9}$/.test(accountId) && BigInt(accountId) <= MAX_ACCOUNT_ID
      ? BigInt(accountId)
      : null;
  return n != null ? (STEAM64_BASE + n).toString() : null;
}

/** Convert a 17-digit SteamID64 string to a positive 32-bit account id, or null. */
export function steamId64ToAccountId(steamId64) {
  if (typeof steamId64 !== 'string' || !/^\d{17}$/.test(steamId64)) return null;
  const n = BigInt(steamId64);
  if (n <= STEAM64_BASE || n - STEAM64_BASE > MAX_ACCOUNT_ID) return null;
  return Number(n - STEAM64_BASE);
}

/** Keep only HTTPS Steam avatar URLs from known Valve CDN hosts; anything else stays null. */
export function sanitizeSteamAvatarUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'https:' || !ALLOWED_AVATAR_HOSTS.has(u.hostname.toLowerCase())) return null;
    return u.toString();
  } catch {
    return null;
  }
}

function webApiError(message, extra) {
  return Object.assign(new Error(message), { upstream: 'steam_web_api', ...extra });
}

/**
 * ISteamUser/GetPlayerSummaries/v2 body -> sanitized public profile fields, or null when missing.
 * Unknown or missing fields stay null (never 'Unknown' or '').
 */
export function mapWebApiPlayerSummary(accountId, body) {
  const steamId64 = accountIdToSteamId64(accountId);
  if (!steamId64) return null;
  const players = body?.response?.players;
  if (!Array.isArray(players)) throw webApiError('Steam Web API player summary unreadable', { status: 502, retryable: true });
  const hit = players.find((p) => String(p?.steamid ?? '') === steamId64);
  if (!hit || typeof hit !== 'object') return null;
  const name = typeof hit.personaname === 'string' && hit.personaname.trim() ? hit.personaname.trim().slice(0, 80) : null;
  const avatar = sanitizeSteamAvatarUrl(hit.avatarfull) ?? sanitizeSteamAvatarUrl(hit.avatarmedium) ?? sanitizeSteamAvatarUrl(hit.avatar);
  return { name, avatar };
}

/**
 * ISteamUser/ResolveVanityURL/v1 body -> { account_id, steam_id64 } or null (not found: success === 42).
 */
export function mapWebApiVanity(body) {
  const resp = body?.response;
  if (!resp || typeof resp !== 'object') throw webApiError('Steam Web API vanity answer unreadable', { status: 502, retryable: true });
  if (resp.success === 42) return null;
  if (resp.success !== 1) throw webApiError(`Steam Web API vanity status ${int(resp.success) ?? 'unknown'}`, { status: 502, retryable: false });
  const steamId64 = typeof resp.steamid === 'string' ? resp.steamid.trim() : '';
  const accountId = steamId64ToAccountId(steamId64);
  if (!accountId) return null;
  return { account_id: accountId, steam_id64: steamId64 };
}

/**
 * GetMatchHistory body → rows for shapeRecent(). A profile that hides its
 * match data is an empty list (the page already explains that case). Rows
 * where the player is not among the listed players are dropped: without the
 * hero and seat there is nothing to show or link to.
 */
export function mapWebApiHistory(accountId, body) {
  const result = body?.result;
  if (!result || typeof result !== 'object') throw webApiError('Steam Web API answer unreadable', { status: 502, retryable: true });
  if (result.status === STATUS_PRIVATE) return [];
  if (result.status !== 1) throw webApiError(`Steam Web API status ${int(result.status) ?? 'unknown'}`, { status: 502, retryable: false });
  const list = Array.isArray(result.matches) ? result.matches : [];
  return list.flatMap((m) => {
    const matchId = int(m?.match_id);
    const me = Array.isArray(m?.players) ? m.players.find((p) => p?.account_id === accountId) : null;
    const slot = int(me?.player_slot);
    const hero = int(me?.hero_id);
    if (!matchId || !me || slot == null || !hero) return [];
    return [{ match_id: matchId, start_time: int(m.start_time), lobby_type: int(m.lobby_type), hero_id: hero, player_slot: slot }];
  });
}

/**
 * @param {{ key: string, fetchImpl?: typeof fetch, timeoutMs?: number, log?: (m: string) => void }} o
 */
export function createSteamWebApiClient({ key, fetchImpl = (...a) => fetch(...a), timeoutMs = 8000, log = () => {} }) {
  if (!key || typeof key !== 'string') throw new Error('STEAM_WEB_API_KEY is required');
  const stats = { calls: 0, ok: 0, errors: 0, status: {}, lastStatus: null };
  async function requestJson(endpointLabel, url, signal) {
    stats.calls += 1;
    let res;
    try {
      res = await fetchImpl(url, {
        headers: { accept: 'application/json' },
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      if (signal?.aborted) throw err; // the caller left: not an upstream failure
      stats.errors += 1;
      log(`${endpointLabel}: ${err?.name === 'TimeoutError' ? 'timeout' : 'network error'}`);
      // No `cause`: fetch errors can carry the URL, and the URL carries the key.
      throw webApiError(err?.name === 'TimeoutError' ? 'Steam Web API timeout' : 'Steam Web API fetch failed', { status: 503, retryable: true });
    }
    stats.lastStatus = res.status;
    stats.status[res.status] = (stats.status[res.status] ?? 0) + 1;
    if (!res.ok) {
      stats.errors += 1;
      // 401/403: the key is missing rights or revoked. Nothing a retry fixes.
      log(`${endpointLabel}: HTTP ${res.status}${res.status === 401 || res.status === 403 ? ' (key rejected)' : ''}`);
      throw webApiError(`Steam Web API HTTP ${res.status}`, { status: res.status === 401 || res.status === 403 ? 502 : res.status, retryable: res.status === 429 || res.status >= 500 });
    }
    return res.json().catch(() => null);
  }
  return {
    /** Rows for shapeRecent(). @param {number} accountId @param {{ signal?: AbortSignal, limit?: number }} [o] */
    async fetchRecent(accountId, { signal, limit = 20 } = {}) {
      const id = int(accountId);
      if (!id) throw webApiError('invalid account id', { status: 400, retryable: false });
      const n = Math.min(Math.max(int(limit) ?? 20, 1), 100);
      const url = `${HOST}/IDOTA2Match_570/GetMatchHistory/v1/?key=${encodeURIComponent(key)}&account_id=${id}&matches_requested=${n}`;
      const body = await requestJson('GetMatchHistory', url, signal);
      let rows;
      try { rows = mapWebApiHistory(id, body); } catch (err) { stats.errors += 1; log(`GetMatchHistory: ${err.message}`); throw err; }
      stats.ok += 1;
      return rows;
    },
    /** Public Steam persona name + avatar for a 32-bit account id. @param {number} accountId @param {{ signal?: AbortSignal }} [o] */
    async fetchPlayerSummary(accountId, { signal } = {}) {
      const steamId64 = accountIdToSteamId64(accountId);
      if (!steamId64) throw webApiError('invalid account id', { status: 400, retryable: false });
      const url = `${HOST}/ISteamUser/GetPlayerSummaries/v2/?key=${encodeURIComponent(key)}&steamids=${encodeURIComponent(steamId64)}`;
      const body = await requestJson('GetPlayerSummaries', url, signal);
      let summary;
      try { summary = mapWebApiPlayerSummary(Number(accountId), body); } catch (err) { stats.errors += 1; log(`GetPlayerSummaries: ${err.message}`); throw err; }
      stats.ok += 1;
      return summary;
    },
    /** Resolve a Steam custom vanity name (/id/<vanity>) to { account_id, steam_id64 } or null. */
    async resolveVanityUrl(vanity, { signal } = {}) {
      const clean = typeof vanity === 'string' ? vanity.trim() : '';
      if (!VALID_VANITY_RE.test(clean)) throw webApiError('invalid vanity name', { status: 400, retryable: false });
      const url = `${HOST}/ISteamUser/ResolveVanityURL/v1/?key=${encodeURIComponent(key)}&vanityurl=${encodeURIComponent(clean)}`;
      const body = await requestJson('ResolveVanityURL', url, signal);
      let resolved;
      try { resolved = mapWebApiVanity(body); } catch (err) { stats.errors += 1; log(`ResolveVanityURL: ${err.message}`); throw err; }
      stats.ok += 1;
      return resolved;
    },
    snapshot: () => ({ configured: true, ...stats, status: { ...stats.status } }),
  };
}
