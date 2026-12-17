/**
 * OpenDota's list of game patches (`/constants/patch`: `[{ name, date, id }]`, oldest first), for the refresh
 * scripts that need to know which patch a week or a match lies in.
 *
 * Six scripts of one refresh run read it, most of them only to place STRATZ's weeks inside one patch. Each
 * asked OpenDota for itself, three without looking at the answer: when OpenDota refused the runner's address
 * (its free allowance is per address, and a runner's is shared), `{"error": "rate limit exceeded"}` came back
 * and they died on `patches.map is not a function`, taking snapshots that need nothing else from OpenDota down
 * with them (#738). Here it is asked once: the first script to get the list leaves it in the run's temp
 * directory, and the others read it from there. An answer that is not the list is tried again, and after that
 * it is an error that says what came back.
 *
 * The copy is good for six hours: within a run, never across days (a runner starts with an empty temp
 * directory; a new patch is in the list the day it lands).
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

export const PATCHES_URL = 'https://api.opendota.com/api/constants/patch';
export const FRESH_MS = 6 * 3600 * 1000;
const defaultCache = () => join(process.env.RUNNER_TEMP || tmpdir(), 'dota2ai-opendota-patches.json');

/** The list as the scripts read it: at least two patches (the current one and the one before), each with a name and a date. */
export function validPatches(v) {
  return Array.isArray(v) && v.length >= 2 && v.every((p) => p && typeof p.name === 'string' && p.name && Number.isFinite(Date.parse(p.date)));
}

function readCache(file, now) {
  try {
    const c = JSON.parse(readFileSync(file, 'utf8'));
    const age = now - Date.parse(c.fetched_at);
    return age >= 0 && age < FRESH_MS && validPatches(c.patches) ? c.patches : null;
  } catch {
    return null;
  }
}

/**
 * @param {{ fetchFn?: typeof fetch, now?: () => number, cacheFile?: string | null, sleep?: (ms: number) => Promise<void>,
 *   attempts?: number, apiKey?: string, log?: (line: string) => void }} [opts]  `cacheFile: null` asks every time.
 * @returns {Promise<Array<{ name: string, date: string, id?: number }>>}
 */
export async function opendotaPatches({
  fetchFn = fetch,
  now = Date.now,
  cacheFile = defaultCache(),
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  attempts = 5,
  apiKey = process.env.OPENDOTA_API_KEY || '',
  log = (line) => console.error(line),
} = {}) {
  if (cacheFile) {
    const kept = readCache(cacheFile, now());
    if (kept) return kept;
  }
  // The key is sent, never logged or written.
  const url = apiKey ? `${PATCHES_URL}?api_key=${encodeURIComponent(apiKey)}` : PATCHES_URL;
  let last = 'no answer';
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    let status = null; let body = null;
    try {
      const res = await fetchFn(url, { headers: { 'user-agent': 'dota2.ai data refresh' } });
      status = res.status;
      body = await res.json().catch(() => null);
      if (res.ok && validPatches(body)) {
        if (cacheFile) {
          try {
            mkdirSync(dirname(cacheFile), { recursive: true });
            const tmp = `${cacheFile}.${process.pid}.tmp`;
            writeFileSync(tmp, JSON.stringify({ fetched_at: new Date(now()).toISOString(), patches: body }));
            renameSync(tmp, cacheFile);
          } catch { /* the list is in hand; the next script asks for itself */ }
        }
        return body;
      }
      const said = body && typeof body === 'object' && !Array.isArray(body) ? String(body.error ?? body.err ?? '').slice(0, 120) : '';
      last = `HTTP ${status}${said ? ` "${said}"` : res.ok ? ' with an answer that is not the patch list' : ''}`;
    } catch (error) {
      last = `request failed (${error?.name ?? 'error'})`;
    }
    if (attempt + 1 < attempts) {
      log(`OpenDota patch list: ${last}; trying again`);
      await sleep(status === 429 ? 30_000 : 3_000 * (attempt + 1));
    }
  }
  throw new Error(`OpenDota patch list (${PATCHES_URL}): ${last} after ${attempts} tries`);
}
