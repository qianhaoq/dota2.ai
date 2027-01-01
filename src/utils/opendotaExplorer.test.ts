import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { callsLeft, explorer, resumable } from '../../scripts/opendota-explorer.mjs';

const answer = (status: number, body: unknown, headers: Record<string, string> = {}) => ({
  ok: status >= 200 && status < 300, status, headers: new Headers(headers), json: async () => body,
});
/** A server that gives these answers in turn, and a clock that records the waits instead of waiting. */
function server(...answers: Array<ReturnType<typeof answer> | Error>) {
  const asked: string[] = [], waits: number[] = [];
  return {
    asked, waits,
    options: {
      fetchImpl: (async (url: string) => {
        asked.push(url);
        const next = answers.shift();
        if (next instanceof Error) throw next;
        return next ?? answer(500, null);
      }) as unknown as typeof fetch,
      sleep: async (ms: number) => { waits.push(ms); },
      apiKey: '',
    },
  };
}

describe('OpenDota’s SQL explorer for the refresh scripts', () => {
  it('returns the rows of a statement, asked once', async () => {
    const s = server(answer(200, { rows: [{ h: 1, n: 3 }] }));
    expect(await explorer('select 1', s.options)).toEqual([{ h: 1, n: 3 }]);
    expect(s.asked).toEqual(['https://api.opendota.com/api/explorer?sql=select%201']);
    expect(s.waits).toEqual([]);
  });

  it('waits for a fresh minute only if the next 10-credit question would exceed it', async () => {
    const s = server(...['10', '9', '0', 'unknown'].map(left =>
      answer(200, { rows: [{ ok: left }] }, { 'x-rate-limit-remaining-minute': left })));
    for (const left of ['10', '9', '0', 'unknown']) {
      expect(await explorer('select 1', s.options)).toEqual([{ ok: left }]);
    }
    expect(s.waits).toEqual([60000, 60000]);
    expect(s.asked).toHaveLength(4);
  });

  it('asks again when the server is busy, when the statement timed out and when the connection dropped', async () => {
    const s = server(
      answer(429, { error: 'rate limit exceeded' }),
      answer(429, null, { 'retry-after': '7' }),
      answer(400, { err: 'canceling statement due to statement timeout' }),
      new Error('fetch failed'),
      answer(200, { rows: [] }),
    );
    expect(await explorer('select 1', s.options)).toEqual([]);
    expect(s.asked).toHaveLength(5);
    // Half a minute for a busy server unless it says how long; a little longer each time otherwise.
    expect(s.waits).toEqual([30000, 7000, 9000, 12000]);
  });

  it('does not ask a statement the server could not read a second time', async () => {
    const s = server(answer(400, { err: 'syntax error at or near "form"' }), answer(200, { rows: [] }));
    await expect(explorer('select 1 form x', s.options)).rejects.toThrow(/syntax error at or near "form"/);
    expect(s.asked).toHaveLength(1);
  });

  it('gives up after its tries and says what the last answer was', async () => {
    const busy = server(...Array.from({ length: 8 }, () => answer(429, { error: 'rate limit exceeded' })));
    await expect(explorer('select 1', busy.options)).rejects.toThrow(/failed after 8 tries \(last: HTTP 429\)/);
    expect(busy.asked).toHaveLength(8);
    const slow = server(...Array.from({ length: 3 }, () => answer(400, { err: 'canceling statement due to statement timeout' })));
    await expect(explorer('select 1', { ...slow.options, attempts: 3 })).rejects.toThrow(/failed after 3 tries \(last: HTTP 400 canceling statement due to statement timeout\)/);
    // An answer without rows is not an answer: an empty table would otherwise be written from it.
    const empty = server(answer(200, {}), answer(200, { rows: [{ k: 'blink' }] }));
    expect(await explorer('select 1', empty.options)).toEqual([{ k: 'blink' }]);
  });

  it('stops at once when the day’s calls are used up, and says so', async () => {
    const spent = server(answer(429, { error: 'rate limit exceeded' }, { 'x-rate-limit-remaining-minute': '59', 'x-rate-limit-remaining-day': '-72' }), answer(200, { rows: [] }));
    const failure = await explorer('select pm.hero_id h\n    from matches m', spent.options).catch(error => error);
    expect(failure.message).toBe('explorer "select pm.hero_id h from matches m": OpenDota\'s calls for today are used up for this address (x-rate-limit-remaining-day -72)');
    expect(failure.quota).toBe(true);
    expect(spent.asked).toHaveLength(1);
    expect(spent.waits).toEqual([]);
    // Busy for a minute with calls left today is the ordinary wait, and the count is in what it says at the end.
    const busy = server(...Array.from({ length: 2 }, () => answer(429, null, { 'x-rate-limit-remaining-minute': '0', 'x-rate-limit-remaining-day': '412' })));
    await expect(explorer('select 1', { ...busy.options, attempts: 2 })).rejects.toThrow('explorer "select 1" failed after 2 tries (last: HTTP 429, 412 calls left today)');
    expect(busy.waits).toEqual([30000, 30000]);
    // A header that was not sent is unknown, not zero: no stop on a guess.
    expect(callsLeft(new Headers({ 'x-rate-limit-remaining-minute': '59' }))).toEqual({ minute: 59, day: null });
    expect(callsLeft(new Headers({ 'x-rate-limit-remaining-day': '' }))).toEqual({ minute: null, day: null });
    expect(callsLeft(undefined)).toEqual({ minute: null, day: null });
    const unknown = server(answer(429, null), answer(200, { rows: [{ ok: 1 }] }));
    expect(await explorer('select 1', unknown.options)).toEqual([{ ok: 1 }]);
  });

  it('sends the key when there is one and never puts it in an error', async () => {
    const s = server(answer(200, { rows: [] }));
    await explorer('select 1', { ...s.options, apiKey: 'k-123' });
    expect(s.asked).toEqual(['https://api.opendota.com/api/explorer?sql=select%201&api_key=k-123']);
    const refused = server(answer(400, { err: 'syntax error at or near "form"' }));
    const failure = await explorer('select 1 form x', { ...refused.options, apiKey: 'k-123' }).catch(error => error);
    expect(failure.message).toBe('explorer "select 1 form x": syntax error at or near "form"');
    const spent = server(answer(429, null, { 'x-rate-limit-remaining-day': '0' }));
    const quota = await explorer('select 1', { ...spent.options, apiKey: 'k-123' }).catch(error => error);
    expect(quota.message).toBe('explorer "select 1": OpenDota\'s calls for today are used up for this key (x-rate-limit-remaining-day 0)');
    const gone = server(new Error('getaddrinfo ENOTFOUND api.opendota.com/api/explorer?api_key=k-123'));
    const dropped = await explorer('select 1', { ...gone.options, apiKey: 'k-123', attempts: 1 }).catch(error => error);
    expect(dropped.message).toBe('explorer "select 1" failed after 1 tries (last: network error)');
  });
});

describe('the refresh scripts that ask the explorer', () => {
  const read = (name: string) => readFileSync(new URL(`../../scripts/${name}`, import.meta.url), 'utf8');
  // One client: a script with its own copy gives up after three minutes of a busy server and says only "failed",
  // which is all the daily refresh knew of its failing step for two weeks.
  it.each([
    ['coach-item-vs.mjs', 'coach-item-vs'],
    ['coach-matchups.mjs', 'coach-matchups'],
    ['coach-pro-items-by-release.mjs', 'coach-pro-items-by-release'],
  ])('%s asks through the shared client, keeps its answers and clears them when it is done', (file, name) => {
    const text = read(file);
    expect(text).toContain("import { explorer, resumable } from './opendota-explorer.mjs';");
    expect(text).toContain(`resumable({ name: '${name}', scope: `);
    expect(text).toMatch(/const sql = \(?q\)? => answers\.rows\(q, explorer\);/);
    expect(text).not.toMatch(/api\/explorer|\bfetch\(/);
    // Cleared only after the output is written: a run stopped before that is picked up, a finished one is not.
    expect(text.indexOf('answers.done();')).toBeGreaterThan(text.lastIndexOf('writeFileSync(OUT'));
    expect(text.match(/answers\.done\(\)/g)).toHaveLength(1);
  });

  it('has no other script with a copy of that client', () => {
    const own = readdirSync(new URL('../../scripts/', import.meta.url))
      .filter(name => /\.(mjs|cjs|js)$/.test(name) && name !== 'opendota-explorer.mjs')
      .filter(name => /api\.opendota\.com\/api\/explorer/.test(read(name)));
    // These two ask one question per game with their own pacing, and are not part of the daily refresh.
    expect(own.sort()).toEqual(['grow-observed-corpus.mjs']);
  });
});

describe('a refresh script that is stopped and tried again', () => {
  const fresh = () => mkdtempSync(join(tmpdir(), 'explorer-resume-'));
  const options = (dir: string, over: Record<string, string> = {}) => ({ name: 'coach-item-vs', scope: '1774313459:1781000000', dir, day: '2026-12-18', ...over });

  it('asks each statement once across tries of the same day and window, and counts what it reused', async () => {
    const dir = fresh();
    const asked: string[] = [];
    const ask = async (q: string) => { asked.push(q); return [{ q }]; };
    const first = resumable(options(dir));
    expect(await first.rows('select a', ask)).toEqual([{ q: 'select a' }]);
    expect(await first.rows('select b', ask)).toEqual([{ q: 'select b' }]);
    expect(first.reused).toBe(0);
    // The step was stopped here. The next try starts the script from the top.
    const second = resumable(options(dir));
    expect(await second.rows('select a', ask)).toEqual([{ q: 'select a' }]);
    expect(await second.rows('select b', ask)).toEqual([{ q: 'select b' }]);
    expect(await second.rows('select c', ask)).toEqual([{ q: 'select c' }]);
    expect(second.reused).toBe(2);
    expect(asked).toEqual(['select a', 'select b', 'select c']);
  });

  it('keeps nothing from another day or another window of games', async () => {
    const dir = fresh();
    let n = 0;
    const ask = async () => [{ n: n += 1 }];
    expect(await resumable(options(dir)).rows('select a', ask)).toEqual([{ n: 1 }]);
    expect(await resumable(options(dir, { day: '2026-12-19' })).rows('select a', ask)).toEqual([{ n: 2 }]);
    expect(await resumable(options(dir, { day: '2026-12-19', scope: '1781000000:1790000000' })).rows('select a', ask)).toEqual([{ n: 3 }]);
    // And the day that was replaced is gone, not waiting to be picked up again.
    expect(await resumable(options(dir)).rows('select a', ask)).toEqual([{ n: 4 }]);
  });

  it('does not keep a failed question, and asks again for an answer that was cut off while it was written', async () => {
    const dir = fresh();
    const run = resumable(options(dir));
    await expect(run.rows('select a', async () => { throw new Error('failed after 8 tries'); })).rejects.toThrow(/8 tries/);
    expect(await run.rows('select a', async () => [{ ok: 1 }])).toEqual([{ ok: 1 }]);
    const [file] = readdirSync(run.folder).filter(name => name.endsWith('.json'));
    writeFileSync(join(run.folder, file), '{"q":"select a","rows":[{"ok":');
    const again = resumable(options(dir));
    expect(await again.rows('select a', async () => [{ ok: 2 }])).toEqual([{ ok: 2 }]);
    expect(again.reused).toBe(0);
  });

  it('starts clean after a run that finished', async () => {
    const dir = fresh();
    const run = resumable(options(dir));
    await run.rows('select a', async () => [{ n: 1 }]);
    expect(existsSync(run.folder)).toBe(true);
    run.done();
    expect(existsSync(run.folder)).toBe(false);
    const next = resumable(options(dir));
    expect(await next.rows('select a', async () => [{ n: 2 }])).toEqual([{ n: 2 }]);
    expect(next.reused).toBe(0);
  });
});
