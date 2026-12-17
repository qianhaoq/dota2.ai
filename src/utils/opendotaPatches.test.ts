import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FRESH_MS, opendotaPatches, validPatches } from '../../scripts/opendota-patches.mjs';

/**
 * The refresh scripts read OpenDota's patch list through scripts/opendota-patches.mjs. Three of them used to ask
 * for it themselves and call `.map` on whatever came back; a refused request (`{"error": "rate limit exceeded"}`)
 * took four steps of every daily refresh down (#738).
 */
const LIST = [{ name: '7.41', date: '2026-03-24T00:50:59Z', id: 60 }, { name: '7.42', date: '2026-11-18T21:28:07Z', id: 61 }];
const answer = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

describe('the OpenDota patch list of a refresh run', () => {
  let dir = ''; let cacheFile = '';
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'dota2ai-odpatches-')); cacheFile = join(dir, 'patches.json'); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });
  const quiet = { sleep: async () => {}, log: () => {}, apiKey: '' };

  it('is asked for once: the first script leaves it for the others of the run', async () => {
    let calls = 0;
    const fetchFn: any = async () => { calls += 1; return answer(200, LIST); };
    expect(await opendotaPatches({ ...quiet, fetchFn, cacheFile, now: () => 1_000_000 })).toEqual(LIST);
    // A later script, with OpenDota now refusing: the list is still at hand.
    const refusing: any = async () => { calls += 1; return answer(429, { error: 'rate limit exceeded' }); };
    expect(await opendotaPatches({ ...quiet, fetchFn: refusing, cacheFile, now: () => 1_000_000 + FRESH_MS - 1 })).toEqual(LIST);
    expect(calls).toBe(1);
    // Not across days: after six hours it is asked for again.
    await expect(opendotaPatches({ ...quiet, fetchFn: refusing, cacheFile, now: () => 1_000_000 + FRESH_MS, attempts: 2 })).rejects.toThrow('rate limit exceeded');
    expect(calls).toBe(3);
  });

  it('an answer that is not the list is tried again, then an error that says what came back — never a list', async () => {
    const waits: number[] = []; const lines: string[] = [];
    const answers = [answer(429, { error: 'rate limit exceeded' }), answer(200, { error: 'rate limit exceeded' }), answer(502, null), answer(200, LIST)];
    const fetchFn: any = async () => answers.shift();
    const got = await opendotaPatches({ fetchFn, cacheFile, apiKey: '', sleep: async (ms: number) => { waits.push(ms); }, log: (l: string) => lines.push(l) });
    expect(got).toEqual(LIST);
    // A refusal waits out the minute's allowance; other failures back off.
    expect(waits).toEqual([30_000, 6_000, 9_000]);
    expect(lines[0]).toBe('OpenDota patch list: HTTP 429 "rate limit exceeded"; trying again');
    expect(lines[1]).toBe('OpenDota patch list: HTTP 200 "rate limit exceeded"; trying again');
    expect(lines[2]).toBe('OpenDota patch list: HTTP 502; trying again');

    const always: any = async () => answer(200, { error: 'rate limit exceeded' });
    await expect(opendotaPatches({ ...quiet, fetchFn: always, cacheFile: null, attempts: 3 })).rejects.toThrow('OpenDota patch list (https://api.opendota.com/api/constants/patch): HTTP 200 "rate limit exceeded" after 3 tries');
    const down: any = async () => { throw new TypeError('fetch failed'); };
    await expect(opendotaPatches({ ...quiet, fetchFn: down, cacheFile: null, attempts: 2 })).rejects.toThrow('request failed (TypeError) after 2 tries');
    const odd: any = async () => answer(200, [{ name: '7.42' }]);
    await expect(opendotaPatches({ ...quiet, fetchFn: odd, cacheFile: null, attempts: 1 })).rejects.toThrow('HTTP 200 with an answer that is not the patch list after 1 tries');
  });

  it('a copy that is not the list, or is from the future, is not used', async () => {
    let calls = 0;
    const fetchFn: any = async () => { calls += 1; return answer(200, LIST); };
    for (const kept of ['{', JSON.stringify({ fetched_at: new Date(1_000_000).toISOString(), patches: { error: 'rate limit exceeded' } }), JSON.stringify({ fetched_at: new Date(9_000_000).toISOString(), patches: LIST }), JSON.stringify({ patches: LIST })]) {
      writeFileSync(cacheFile, kept);
      expect(await opendotaPatches({ ...quiet, fetchFn, cacheFile, now: () => 1_000_000 })).toEqual(LIST);
    }
    expect(calls).toBe(4);
    expect(JSON.parse(readFileSync(cacheFile, 'utf8'))).toEqual({ fetched_at: new Date(1_000_000).toISOString(), patches: LIST });
  });

  it('sends the key when there is one, and never writes or logs it', async () => {
    const urls: string[] = []; const lines: string[] = [];
    const answers = [answer(500, null), answer(200, LIST)];
    const fetchFn: any = async (url: string) => { urls.push(url); return answers.shift(); };
    await opendotaPatches({ fetchFn, cacheFile, apiKey: 'k-secret', sleep: async () => {}, log: (l: string) => lines.push(l) });
    expect(urls).toEqual(['https://api.opendota.com/api/constants/patch?api_key=k-secret', 'https://api.opendota.com/api/constants/patch?api_key=k-secret']);
    expect(lines.join('\n')).not.toContain('k-secret');
    expect(readFileSync(cacheFile, 'utf8')).not.toContain('k-secret');
    const failing: any = async () => answer(403, { error: 'bad key' });
    await expect(opendotaPatches({ fetchFn: failing, cacheFile: null, apiKey: 'k-secret', sleep: async () => {}, log: () => {}, attempts: 1 })).rejects.toThrow(/^OpenDota patch list \(https:\/\/api\.opendota\.com\/api\/constants\/patch\): HTTP 403 "bad key" after 1 tries$/);
  });

  it('knows the list from what is not', () => {
    expect(validPatches(LIST)).toBe(true);
    for (const v of [null, { error: 'rate limit exceeded' }, [], [LIST[0]], [{ name: '7.41', date: 'soon' }, LIST[1]], [{ date: LIST[0].date }, LIST[1]]]) expect(validPatches(v)).toBe(false);
    expect(existsSync(cacheFile)).toBe(false);
  });

  it('the scripts that need the list all read it here, and none calls OpenDota for it on its own', () => {
    const src = (f: string) => readFileSync(new URL(`../../scripts/${f}`, import.meta.url), 'utf8');
    for (const f of ['refresh-data.mjs', 'coach-matchups.mjs', 'coach-item-vs.mjs', 'coach-matchups-rank.mjs', 'coach-hero-timing.mjs', 'coach-bracket-items.mjs']) {
      expect(src(f), f).toContain('await opendotaPatches()');
      expect(src(f), f).not.toMatch(/fetch\([^)]*constants\/patch|get\('patch'\)|get\('https:\/\/api\.opendota\.com\/api\/constants\/patch'\)/);
    }
  });
});
