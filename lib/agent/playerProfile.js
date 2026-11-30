/**
 * Public player identity lookup (persona name, Steam avatar, rank tier) and
 * Steam custom vanity URL (/id/<name>) resolution.
 *
 * Strictly obeys repository invariants:
 * - Unknown is not false: unavailable or private fields stay `null`, never
 *   `'Unknown'`, `0`, or fabricated placeholders.
 * - Zero disk/PII persistence: results live only in bounded short-TTL memory.
 */
import { sanitizeSteamAvatarUrl } from '../upstream/steamWebApi.js';

export const VALID_VANITY_RE = /^[A-Za-z0-9_-]{2,64}$/;

/** Parse a raw OpenDota `/players/:accountId` payload into sanitized nullable fields. */
export function mapOpenDotaPlayer(body) {
  if (!body || typeof body !== 'object') return { name: null, avatar: null, rank_tier: null };
  const p = body.profile && typeof body.profile === 'object' ? body.profile : null;
  const rawName = typeof p?.personaname === 'string' && p.personaname.trim()
    ? p.personaname.trim()
    : typeof p?.name === 'string' && p.name.trim()
      ? p.name.trim()
      : null;
  const name = rawName ? rawName.slice(0, 80) : null;
  const avatar = sanitizeSteamAvatarUrl(p?.avatarfull) ?? sanitizeSteamAvatarUrl(p?.avatarmedium) ?? sanitizeSteamAvatarUrl(p?.avatar);
  const rt = Number(body.rank_tier);
  // Dota 2 rank_tier encodes medal (1..8) * 10 + stars (0..5), e.g. 11..80.
  const rankTier = Number.isInteger(rt) && rt >= 11 && rt <= 80 ? rt : null;
  return { name, avatar, rank_tier: rankTier };
}

/**
 * @param {{
 *   fetchOpenDotaPlayer?: ((accountId: number) => Promise<any>) | null,
 *   fetchSteamSummary?: ((accountId: number) => Promise<{ name: string | null, avatar: string | null } | null>) | null,
 *   resolveVanity?: ((vanity: string) => Promise<{ account_id: number, steam_id64: string } | null>) | null,
 *   ttlMs?: number,
 *   vanityTtlMs?: number,
 *   now?: () => number,
 *   max?: number,
 * }} deps
 */
export function createPlayerProfileService({
  fetchOpenDotaPlayer = null,
  fetchSteamSummary = null,
  resolveVanity = null,
  ttlMs = 900_000,
  vanityTtlMs = 600_000,
  now = Date.now,
  max = 1000,
} = {}) {
  const profileCache = new Map(); // accountId -> { at, promise }
  const vanityCache = new Map(); // lowerVanity -> { at, promise }

  const putBounded = (map, k, v) => {
    map.delete(k);
    map.set(k, v);
    while (map.size > max) map.delete(map.keys().next().value);
  };

  return {
    async get(accountId) {
      const hit = profileCache.get(accountId);
      if (hit && now() - hit.at < ttlMs) return hit.promise;

      const promise = (async () => {
        let name = null;
        let avatar = null;
        let rankTier = null;
        let source = null;

        if (typeof fetchOpenDotaPlayer === 'function') {
          try {
            const od = mapOpenDotaPlayer(await fetchOpenDotaPlayer(accountId));
            name = od.name;
            avatar = od.avatar;
            rankTier = od.rank_tier;
            if (name != null || avatar != null || rankTier != null) source = 'opendota';
          } catch {
            // Fall through to Steam Web API summary.
          }
        }

        if ((name == null || avatar == null) && typeof fetchSteamSummary === 'function') {
          try {
            const st = await fetchSteamSummary(accountId);
            if (st && typeof st === 'object') {
              if (name == null && typeof st.name === 'string' && st.name.trim()) name = st.name.trim().slice(0, 80);
              if (avatar == null && typeof st.avatar === 'string') avatar = sanitizeSteamAvatarUrl(st.avatar);
              if ((st.name || st.avatar) && source == null) source = 'steam_web_api';
            }
          } catch {
            // Keep whatever OpenDota gave, or all-null if both failed.
          }
        }

        return {
          account_id: accountId,
          name,
          avatar,
          rank_tier: rankTier,
          source,
        };
      })();

      putBounded(profileCache, accountId, { at: now(), promise });
      const result = await promise;
      // Do not cache an empty all-null miss so transient upstream errors recover on the next reload.
      if (result.source === null && profileCache.get(accountId)?.promise === promise) {
        profileCache.delete(accountId);
      }
      return result;
    },

    async resolveVanity(rawVanity) {
      const clean = typeof rawVanity === 'string' ? rawVanity.trim() : '';
      if (!VALID_VANITY_RE.test(clean)) return { ok: false, reason: 'invalid' };
      if (typeof resolveVanity !== 'function') return { ok: false, reason: 'unconfigured' };

      const cacheKey = clean.toLowerCase();
      const hit = vanityCache.get(cacheKey);
      if (hit && now() - hit.at < vanityTtlMs) return hit.promise;

      const promise = (async () => {
        try {
          const found = await resolveVanity(clean);
          if (!found || !Number.isInteger(found.account_id)) return { ok: false, reason: 'not_found' };
          return { ok: true, account_id: found.account_id, steam_id64: found.steam_id64 };
        } catch {
          return { ok: false, reason: 'upstream' };
        }
      })();

      putBounded(vanityCache, cacheKey, { at: now(), promise });
      const result = await promise;
      if (!result.ok && result.reason === 'upstream' && vanityCache.get(cacheKey)?.promise === promise) {
        vanityCache.delete(cacheKey);
      }
      return result;
    },
  };
}
