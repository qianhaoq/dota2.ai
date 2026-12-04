/**
 * Match-input parser (match IDs stay strings). Returns the id as a STRING —
 * never Number()/parseInt'd. Matches the server's strict contract
 * (`lib/agent/httpContract.js`, `lib/matchReview/parseRequestEndpoint.js`):
 * positive integer with 1–13 digits and no leading zeros (`/^[1-9]\d{0,12}$/`).
 * Accepts bare digits or match URLs whose protocol is ONLY http/https
 * (javascript:, data:, ftp: … are rejected; scheme-less hosts are treated as
 * https) on opendota.com / dotabuff.com / stratz.com / dota2.ai / watchspectra.com
 * (exact host or subdomain — lookalikes like opendota.com.evil.test fail the host check).
 */

const MATCH_URL_HOSTS = ['opendota.com', 'dotabuff.com', 'stratz.com'];
const DOTA2AI_HOSTS = ['dota2.ai'];
const WATCH_SPECTRA_HOSTS = ['watchspectra.com'];
const BARE_ID_RE = /^[1-9]\d{0,12}$/;
// The id must end at a path boundary, so a 14+ digit id is rejected outright
// instead of being silently truncated.
const URL_ID_RE = /\/matches\/([1-9]\d{0,12})(?=\/|$)/i;
const DOTA2AI_ID_RE = /^\/(?:r|match)\/([1-9]\d{0,12})(?=\/|$)/i;
const WATCH_SPECTRA_HASH_RE = /^#\/match\/([1-9]\d{0,12})(?=\/|\?|$)/i;
const WATCH_SPECTRA_PATH_RE = /^\/match\/([1-9]\d{0,12})(?=\/|$)/i;

/** True when a bare digit id matches the backend's strict match ID format (`^[1-9]\d{0,12}$`). */
export function isSafeMatchId(raw: string): boolean {
  return BARE_ID_RE.test(raw);
}

export function parseMatchInput(input: unknown): string | null {
  if (!input) return null;
  const trimmed = String(input).trim();
  if (isSafeMatchId(trimmed)) return trimmed;

  // An explicit scheme must be present only as http(s). `javascript:` and
  // friends (with or without //) never reach the URL parser as https.
  let candidate: string;
  if (trimmed.includes('://')) {
    candidate = trimmed;
  } else if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    return null;
  } else if (trimmed.startsWith('//')) {
    candidate = `https:${trimmed}`;
  } else {
    candidate = `https://${trimmed}`;
  }

  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;

  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (MATCH_URL_HOSTS.some((d) => host === d || host.endsWith(`.${d}`))) {
    const match = url.pathname.match(URL_ID_RE);
    return match && isSafeMatchId(match[1]) ? match[1] : null;
  }
  if (DOTA2AI_HOSTS.some((d) => host === d || host.endsWith(`.${d}`))) {
    const match = url.pathname.match(DOTA2AI_ID_RE);
    return match && isSafeMatchId(match[1]) ? match[1] : null;
  }
  if (WATCH_SPECTRA_HOSTS.some((d) => host === d || host.endsWith(`.${d}`))) {
    const isRoot = url.pathname === '/' || url.pathname === '';
    const match = (isRoot ? url.hash.match(WATCH_SPECTRA_HASH_RE) : null)
      ?? url.pathname.match(WATCH_SPECTRA_PATH_RE);
    return match && isSafeMatchId(match[1]) ? match[1] : null;
  }
  return null;
}
