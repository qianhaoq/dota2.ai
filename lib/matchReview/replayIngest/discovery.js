export function isReplayUrl(value) {
  try {
    const u = new URL(value);
    const authority = value.match(/^https?:\/\/([^/?#]*)/i)?.[1];
    return authority?.toLowerCase() === u.hostname && ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password && !u.port && /^replay\d+\.(?:valve\.net|steamcontent\.com|dota2\.com\.cn)$/.test(u.hostname);
  } catch {
    return false;
  }
}
/** A replay address must be on an official Valve/PW host, have no query string, and match `/570/<matchId>_<salt>.dem(.bz2)?`. */
export function replayUrlIsFor(url, matchId) {
  const id = Number(matchId);
  if (!Number.isSafeInteger(id) || id <= 0) return false;
  if (typeof url !== 'string' || !isReplayUrl(url)) return false;
  try {
    const u = new URL(url);
    return u.search === '' && new RegExp(`^/570/${id}_\\d{1,12}\\.dem(\\.bz2)?$`).test(u.pathname);
  } catch {
    return false;
  }
}
/** Perfect World CN clusters (221..236) serve replays on dota2.com.cn; all others on valve.net. */
export function clusterReplayHost(cluster) {
  const c = typeof cluster === 'string' && /^\d{1,5}$/.test(cluster) ? Number(cluster) : cluster;
  if (!Number.isSafeInteger(c) || c <= 0) return null;
  return c >= 221 && c <= 236 ? `replay${c}.dota2.com.cn` : `replay${c}.valve.net`;
}
export function replayUrl(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (raw.replay_url) return raw.replay_url;
  if (![raw.cluster, raw.replay_salt, raw.match_id].every((n) => Number.isSafeInteger(n) && n > 0)) return null;
  const host = clusterReplayHost(raw.cluster);
  return host ? `https://${host}/570/${raw.match_id}_${raw.replay_salt}.dem.bz2` : null;
}
