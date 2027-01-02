import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const newest = 9_200_000_000;
const anchor = newest - 400_000;
const time = (id: number) => new Date((id - 7_400_000_000) * 1000).toISOString();

// Run the real CLI against disposable data. In this synthetic timeline each match starts one second later.
// STRATZ has only indexed IDs through 'through'. Missing matches return explicit nulls.
function run(through: number, index: object, options: { manual?: number; response?: object } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'patch-match-ids-'));
  try {
    const data = join(dir, 'lib/data/constants/patches');
    mkdirSync(data, { recursive: true });
    mkdirSync(join(dir, 'scripts'));
    const file = join(data, 'index.json');
    const original = JSON.stringify(index);
    writeFileSync(file, original);
    copyFileSync(new URL('../../scripts/patch-match-ids.mjs', import.meta.url), join(dir, 'scripts/patch-match-ids.mjs'));
    writeFileSync(join(dir, 'run.mjs'), `
      globalThis.fetch = async (url, init) => {
        if (url === 'https://api.opendota.com/api/publicMatches') {
          if (process.argv[2]) throw Error('manual anchor used OpenDota');
          return Response.json([{ match_id: ${newest} - 50 }, { match_id: ${newest} }]);
        }
        if (url !== 'https://api.stratz.com/graphql') throw Error('unexpected request');
        const ids = Array.from(JSON.parse(init.body).query.matchAll(/m(\\d+):/g), m => Number(m[1]));
        console.log('probe', ids[0]);
        const response = ${JSON.stringify(options.response ?? null)};
        if (response) return Response.json(response);
        return Response.json({ data: Object.fromEntries(ids.map(id => [
          'm' + id, id > ${through} ? null : { id, startDateTime: id - 7400000000 },
        ])) });
      };
      await import('./scripts/patch-match-ids.mjs');
    `);
    const r = spawnSync(process.execPath, ['run.mjs', ...(options.manual ? [String(options.manual)] : [])], {
      cwd: dir, encoding: 'utf8', env: { STRATZ_API_TOKEN: 'offline' }, timeout: 10_000,
    });
    if (r.error) throw r.error;
    const raw = readFileSync(file, 'utf8');
    const probes = Array.from(r.stdout.matchAll(/^probe (\d+)/gm), m => Number(m[1]));
    return { status: r.status, err: r.stderr, out: r.stdout, probes, data: JSON.parse(raw), unchanged: raw === original };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('STRATZ rollout anchors (#738)', () => {
  it('keeps the usual recent match in one request when it is already indexed', () => {
    const r = run(anchor, { releases: [] });
    expect(r.status).toBe(0);
    expect(r.probes).toEqual([anchor]);
    expect(r.data.ids_checked_to).toEqual({ match_id: anchor, started: time(anchor) });
  });

  it('uses an older indexed match and defers a hotfix that is still newer than that match', () => {
    const old = newest - 800_000;
    const release = { name: 'test', rollout_from: time(old - 800), rollout_by: time(old - 500),
      hotfixes: [{ rollout_from: time(old + 5), rollout_by: time(old + 20) }] };
    const r = run(old, { releases: [release] });
    expect(r.status).toBe(0);
    expect(r.out).toContain('starting from older match ' + old);
    expect(r.out).toContain('left for a later run');
    expect(r.data.ids_checked_to).toEqual({ match_id: old, started: time(old) });
    expect(r.data.releases).toEqual([{ ...release, last_match_id_before: old - 801, first_match_id_after: old - 500 }]);
  });

  it('bounds the extra probes and never moves a previously checked ID backwards', () => {
    const old = newest - 1_600_000;
    const index = { releases: [], ids_checked_to: { match_id: old + 1, started: time(old + 1) } };
    const r = run(old, index);
    expect(r.status).toBe(0);
    expect(r.probes.filter(id => id < anchor)).toEqual([newest - 800_000, old]);
    expect(r.data).toEqual(index);
    const none = run(old - 1, index);
    expect(none.status).toBe(1);
    expect(none.err).toContain('no match near ' + anchor);
    expect(none.probes.length).toBeLessThanOrEqual(17);
    expect(none.unchanged).toBe(true);
  });

  it('does not move behind explicit anchors or the IDs used for release boundaries', () => {
    const r = run(newest - 800_000, { releases: [] }, { manual: anchor });
    expect(r.status).toBe(1);
    expect(r.unchanged).toBe(true);
    expect(Math.min(...r.probes)).toBe(anchor);
    const later = anchor + 1;
    const known = run(anchor, { releases: [{ name: 'test', rollout_by: time(later), last_match_id_before: later, first_match_id_after: later + 2 }] });
    expect(known.status).toBe(1);
    expect(known.err).toContain('no match near ' + later);
    expect(known.unchanged).toBe(true);
    expect(Math.min(...known.probes.slice(1))).toBe(later);
  });

  it.each([
    { data: null, errors: [{ message: 'not a missing match' }] },
    { data: { ['m' + anchor]: null } },
    { data: { ['m' + anchor]: { id: anchor, startDateTime: 1 } }, errors: [{ message: 'partial result' }] },
    ...[{ id: anchor }, { id: anchor, startDateTime: null }, { id: anchor + 1, startDateTime: 1_800_000_000 }].map(match => ({
      data: Object.fromEntries(Array.from({ length: 20 }, (_, i) => ['m' + (anchor + i), i ? null : match])),
    })),
  ])('does not treat an incomplete GraphQL response as an indexing delay %#', response => {
    const r = run(anchor, { releases: [] }, { response });
    expect(r.status).toBe(1);
    expect(r.err).toContain('STRATZ returned an incomplete match response');
    expect(r.probes).toEqual([anchor]);
    expect(r.unchanged).toBe(true);
  });
});
