import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ISSUE_TITLE, MARKER, SHARED, UPSTREAM, WATCHED, changedPaths, issuePlan, reportBody } from '../../scripts/midway-drift.mjs';

const read = (path: string) => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
const commit = (sha: string, date = '2026-12-17T23:02:52Z') => ({ sha, date });
const pin = '515b8c96e5fa643afa442ce969f49e7e892f7a8e';

describe('the daily check of the Midway pin against upstream', () => {
  it('calls a path changed when the commit that last touched it is another one now', () => {
    const changed = changedPaths([
      { path: 'same.txt', pinned: commit('a'), latest: commit('a') },
      { path: 'older.txt', pinned: commit('a'), latest: commit('b', '2026-12-16T01:00:00Z') },
      { path: 'newer.txt', pinned: commit('a'), latest: commit('c', '2026-12-18T02:40:05Z') },
      // Not in the game at the pin, there now; and the other way round.
      { path: 'added.txt', pinned: null, latest: commit('d', '2026-12-17T00:00:00Z') },
      { path: 'gone.txt', pinned: commit('a'), latest: null },
      { path: 'never.txt', pinned: null, latest: null },
    ]);
    expect(changed).toEqual([
      { path: 'gone.txt', sha: null, date: null },
      { path: 'newer.txt', sha: 'c', date: '2026-12-18T02:40:05Z' },
      { path: 'added.txt', sha: 'd', date: '2026-12-17T00:00:00Z' },
      { path: 'older.txt', sha: 'b', date: '2026-12-16T01:00:00Z' },
    ]);
  });

  it('writes nothing when the pin is current, and otherwise names the pin, each path and where to compare', () => {
    expect(reportBody({ pin, pinDate: '2026-12-15T01:10:00Z', changed: [] })).toBe('');
    const head = '6b7e8b19cf7bc6bec917a9c9b6a3adef253d7edc';
    const body = reportBody({ pin, pinDate: '2026-12-15T01:10:00Z', changed: [
      { path: 'dota_addons/dark_carnival/scripts/npc', sha: head, date: '2026-12-18T02:40:05Z' },
      { path: 'gone.txt', sha: null, date: null },
    ] });
    expect(body.startsWith(MARKER + '\n')).toBe(true);
    expect(body).toContain('[`515b8c96`](https://github.com/' + UPSTREAM + '/commit/' + pin + ')（2026-12-15 01:10 UTC）');
    expect(body).toContain('| `game/dota_addons/dark_carnival/scripts/npc` | [`6b7e8b19`](https://github.com/' + UPSTREAM + '/commit/' + head + ') | 2026-12-18 02:40 UTC |');
    expect(body).toContain('| `game/gone.txt` | 已不存在 | — |');
    expect(body).toContain('https://github.com/' + UPSTREAM + '/compare/' + pin + '...master');
    expect(body).toContain('docs/MIDWAY.md');
  });

  it('keeps one issue: opens it, rewrites it only when the list moved, closes it when the pin caught up', () => {
    const body = MARKER + '\nchanged: a';
    expect(issuePlan([], { body })).toEqual({ create: body });
    expect(issuePlan([{ number: 9, body: body + '\n' }], { body })).toBeNull();
    expect(issuePlan([{ number: 9, body }], { body: MARKER + '\nchanged: a, b' })).toEqual({ update: 9, body: MARKER + '\nchanged: a, b' });
    expect(issuePlan([{ number: 9, body }], { body: '' })).toEqual({ close: 9 });
    expect(issuePlan([], { body: '' })).toBeNull();
    // An issue a person opened under the same title is theirs: never edited, never closed.
    const theirs = { number: 4, body: '我手动开的' };
    expect(issuePlan([theirs], { body })).toEqual({ create: body });
    expect(issuePlan([theirs], { body: '' })).toBeNull();
    expect(issuePlan([theirs, { number: 12, body }, { number: 10, body }], { body: '' })).toEqual({ close: 10 });
  });

  it('watches every upstream file the two generators read', () => {
    const literals = ['scripts/midway-data.mjs', 'scripts/midway-souvenirs.mjs', 'scripts/midway-combat.mjs']
      .flatMap(file => [...read(file).matchAll(/'((?:[\w.-]+\/)*[\w.-]+\.(?:vdata|txt))'/g)].map(match => match[1]));
    // The event's tables, the three mode files, the upgrade nodes, both string files, and the two shared tables.
    expect(new Set(literals).size).toBeGreaterThanOrEqual(13);
    const all = [...WATCHED, ...SHARED];
    for (const literal of literals) {
      const folder = literal.includes('/') ? literal.slice(0, literal.lastIndexOf('/')) : null;
      const covered = all.some(path => path.endsWith('/' + literal) || path === literal || (folder !== null && path.endsWith('/' + folder)));
      expect(covered, literal).toBe(true);
    }
    // midway-combat.mjs asks for an event table by name: those all live in the watched folder.
    expect(read('scripts/midway-data.mjs')).toContain("download(source + addon + 'scripts/npc/npc_' + name + '.txt')");
    expect(WATCHED).toContain('dota_addons/dark_carnival/scripts/npc');
    expect(WATCHED.filter(path => SHARED.includes(path))).toEqual([]);
  });

  it('runs daily with the repository’s own token, may write issues and nothing else', () => {
    const workflow = read('.github/workflows/midway-drift.yml');
    expect(workflow).toMatch(/schedule:\n\s+#[^\n]*\n\s+- cron: '\d+ \d+ \* \* \*'/);
    expect(workflow).toContain('workflow_dispatch:');
    expect(workflow).toMatch(/permissions:\n  contents: read\n  issues: write\n\n/);
    expect(workflow).toContain('run: node scripts/midway-drift.mjs --issue');
    expect(workflow).not.toMatch(/PIPELINE_TOKEN|secrets\./);
    expect(ISSUE_TITLE).toMatch(/^PVE：/);
    expect(read('docs/MIDWAY.md')).toContain('scripts/midway-drift.mjs');
  });
});
