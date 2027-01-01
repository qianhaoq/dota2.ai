/**
 * OpenDota's SQL explorer, for the refresh scripts that ask it a hundred questions in a row.
 *
 * `explorer` asks one: a busy server (429) or a statement timeout is worth another try, a syntax error is not, and
 * when it gives up it says what the last answer was. When the server says the day's calls are used up it stops at
 * once and says that. Measured 2026-12-18: one explorer question takes 10 from an address's count for the day, and
 * an address without a key was through after about 220 of them. With 128 heroes, the daily refresh now asks up
 * to 160 before retries (coach-pro-items-by-release 33, coach-matchups 61, coach-item-vs 66).
 *
 * `resumable` keeps each answer in the run's temp directory, so a script that is stopped — by a query that kept
 * failing, or by the refresh's time limit for one step — goes on from there when it is tried again the same day,
 * instead of asking everything from the start. A step of the daily refresh is given 25 minutes, three times
 * (.github/scripts/data-refresh.cjs).
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

/** What the server says is left for this address (or key), read from its answer: a header it did not send is unknown. */
export function callsLeft(headers) {
  const read = name => {
    const raw = headers?.get?.(name);
    return raw != null && raw !== '' && Number.isFinite(Number(raw)) ? Number(raw) : null;
  };
  return { minute: read('x-rate-limit-remaining-minute'), day: read('x-rate-limit-remaining-day') };
}

/**
 * @param {string} q one SQL statement
 * @param {{ fetchImpl?: typeof fetch, sleep?: (ms: number) => Promise<unknown>, attempts?: number, apiKey?: string }} [options]
 *   `apiKey` (OPENDOTA_API_KEY) makes the day's allowance the key's instead of the address's; it is never printed.
 * @returns {Promise<Array<Record<string, unknown>>>} its rows
 */
export async function explorer(q, { fetchImpl = fetch, sleep = pause, attempts = 8, apiKey = process.env.OPENDOTA_API_KEY || '' } = {}) {
  const url = `https://api.opendota.com/api/explorer?sql=${encodeURIComponent(q)}${apiKey ? `&api_key=${encodeURIComponent(apiKey)}` : ''}`;
  // Errors name the statement, never the address: the address can carry the key.
  const what = `explorer "${q.replace(/\s+/g, ' ').trim().slice(0, 110)}"`;
  let last = 'no answer';
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    let res, body = null;
    try {
      res = await fetchImpl(url, { headers: { 'user-agent': 'dota2.ai data refresh' } });
      body = await res.json().catch(() => null);
    } catch (error) {
      // A dropped connection is the network's, not the question's.
      last = 'network error';
      await sleep(3000 * (attempt + 1));
      continue;
    }
    if (res.ok && !body?.err && Array.isArray(body?.rows)) {
      // Even a minute-limit 429 costs 10 daily credits (#738). The server reports no reset time.
      const { minute } = callsLeft(res.headers);
      if (minute != null && minute < 10) await sleep(60_000);
      return body.rows;
    }
    // A timeout is worth one more try; a syntax error is not.
    if (body?.err && res.status !== 429 && !/timeout/i.test(body.err)) throw new Error(`${what}: ${body.err}`);
    const left = callsLeft(res.headers);
    // The day's allowance is gone: half a minute's wait does not bring it back, and what was answered so far is kept.
    if (res.status === 429 && left.day != null && left.day <= 0) {
      throw Object.assign(new Error(`${what}: OpenDota's calls for today are used up for ${apiKey ? 'this key' : 'this address'} (x-rate-limit-remaining-day ${left.day})`), { quota: true });
    }
    last = `HTTP ${res.status}${body?.err ? ` ${String(body.err).slice(0, 80)}` : ''}${left.day != null ? `, ${left.day} calls left today` : ''}`;
    const after = Number(res.headers?.get?.('retry-after'));
    await sleep(res.status === 429 ? (after > 0 && after <= 120 ? after * 1000 : 30000) : 3000 * (attempt + 1));
  }
  throw new Error(`${what} failed after ${attempts} tries (last: ${last})`);
}

/**
 * Answers kept for one script, one window of games and one UTC day: anything else starts empty.
 * @param {{ name: string, scope: string, dir?: string, day?: string }} options `scope` is what the questions depend
 *   on besides their text (here: where the window of games begins).
 */
export function resumable({ name, scope, dir = process.env.RUNNER_TEMP || tmpdir(), day = new Date().toISOString().slice(0, 10) }) {
  const folder = join(dir, `${name}.resume`);
  const key = `${scope}:${day}`;
  const id = q => createHash('sha256').update(q).digest('hex').slice(0, 20);
  const path = q => join(folder, `${id(q)}.json`);
  let kept = false;
  try { kept = readFileSync(join(folder, 'key'), 'utf8') === key; } catch { /* first try */ }
  if (!kept) {
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'key'), key);
  }
  let reused = 0;
  return {
    folder,
    /** How many answers this run took from an earlier try. */
    get reused() { return reused; },
    /** The rows of `q`: an earlier try's, or `ask(q)`'s, which are kept. */
    async rows(q, ask) {
      try {
        const saved = JSON.parse(readFileSync(path(q), 'utf8'));
        if (saved.q === q && Array.isArray(saved.rows)) { reused += 1; return saved.rows; }
      } catch { /* not asked yet, or cut off while it was written */ }
      const rows = await ask(q);
      writeFileSync(path(q), JSON.stringify({ q, rows }));
      return rows;
    },
    /** The script finished: the next run asks afresh. */
    done() { rmSync(folder, { recursive: true, force: true }); },
  };
}
