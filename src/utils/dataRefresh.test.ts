import { describe, expect, it } from 'vitest';
import { createRequire as requireOf } from 'node:module';
const require = requireOf(import.meta.url);
import { createRequire } from 'node:module';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const {
  steps,
  sitePatch,
  onlyDateChanged,
  latestCompletedStratzWeekEnd,
  weeklySnapshotFresh,
  isRollingBaselineData,
  isPatchContractData,
  isReviewToolData,
  body,
  bumpReviewVersion,
  refresh,
  RETRY_WAITS,
  spawnStep,
} = createRequire(import.meta.url)('../../.github/scripts/data-refresh.cjs');

describe('data refresh: what counts as a change', () => {
  it('a file whose only change is its fetch date is no change; any data change is', () => {
    const a = JSON.stringify({ source: 's', fetched: '2026-11-24', patch: '7.42', heroes: { 1: [1, 2] } });
    expect(onlyDateChanged(a, JSON.stringify({ source: 's', fetched: '2026-12-01', patch: '7.42', heroes: { 1: [1, 2] } }))).toBe(true);
    expect(onlyDateChanged(a, a)).toBe(true);
    expect(onlyDateChanged(a, JSON.stringify({ source: 's', fetched: '2026-12-01', patch: '7.42', heroes: { 1: [1, 3] } }))).toBe(false);
    // A window that moved (weeks, days) is a change even with the same numbers.
    const w = (to: string) => JSON.stringify({ fetched: to, weeks: { from: '2026-10-15', to }, heroes: {} });
    expect(onlyDateChanged(w('2026-11-11'), w('2026-11-18'))).toBe(false);
    // Only the top-level fetch date is ignored: one nested deeper is data.
    expect(onlyDateChanged(JSON.stringify({ x: { fetched: 'a' } }), JSON.stringify({ x: { fetched: 'b' } }))).toBe(false);
    // A key added or dropped is a change.
    expect(onlyDateChanged(a, JSON.stringify({ source: 's', fetched: '2026-11-24', patch: '7.42', heroes: { 1: [1, 2] }, extra: 1 }))).toBe(false);
    // Anything unreadable is a change: a file is never undone on a guess.
    expect(onlyDateChanged('{', a)).toBe(false);
    expect(onlyDateChanged(a, 'not json')).toBe(false);
    expect(onlyDateChanged('[1,2]', '[1,2]')).toBe(true);
    expect(onlyDateChanged('[1,2]', '[1,3]')).toBe(false);
  });
});

describe('data refresh: the steps', () => {
  it('runs every data script once, Valve\'s notes before the numbers that read them, STRATZ marked', () => {
    const s = steps('7.42');
    expect(s.map((x: any) => x.cmd[0])).toEqual(['scripts/refresh-data.mjs', 'scripts/patch-match-ids.mjs', 'scripts/coach-matchups.mjs', 'scripts/coach-item-vs.mjs', 'scripts/coach-patch-notes.mjs', 'scripts/coach-matchups-rank.mjs', 'scripts/coach-hero-timing.mjs', 'scripts/coach-patch-meta.mjs', 'scripts/coach-bracket-items.mjs', 'scripts/compile-benchmarks.mjs', 'scripts/coach-wiki.mjs', 'scripts/kb-compile.mjs']);
    expect(s.find((x: any) => x.cmd[0] === 'scripts/coach-patch-notes.mjs').cmd).toEqual(['scripts/coach-patch-notes.mjs', '7.42']);
    expect(s.filter((x: any) => x.stratz).map((x: any) => x.cmd[0])).toEqual(['scripts/patch-match-ids.mjs', 'scripts/coach-matchups-rank.mjs', 'scripts/coach-hero-timing.mjs', 'scripts/coach-patch-meta.mjs', 'scripts/coach-bracket-items.mjs']);
    expect(s.find((x: any) => x.cmd[0] === 'scripts/refresh-data.mjs').cmd).toContain('--all');
    // Every script it names exists.
    for (const x of s) expect(() => readFileSync(x.cmd[0])).not.toThrow();
  });

  it('the release snapshots can run on the daily schedule: the workflow checks out OpenDota\'s builder and hands it over', () => {
    // refresh-data.mjs --all refuses to start without DOTACONSTANTS_DIR (and writes nothing): the daily run must set it.
    const wf = readFileSync('.github/workflows/data-refresh.yml', 'utf8');
    expect(wf).toContain("cron: '0 6 * * *'");
    expect(wf).toContain('git clone --quiet https://github.com/odota/dotaconstants');
    expect(wf).toMatch(/DOTACONSTANTS_DIR: \$\{\{ runner\.temp \}\}\/dotaconstants/);
    // The pinned builder commit is the one the snapshot script documents.
    const pinned = wf.match(/checkout --quiet ([0-9a-f]{7,40})/)![1];
    expect(readFileSync('scripts/coach-patch-snapshots.mjs', 'utf8')).toContain(`git checkout ${pinned}`);
    // When Valve's release list was read, and when a snapshot was built, are dates only: no daily change on their own.
    expect(onlyDateChanged(JSON.stringify({ releases_checked_at: '2026-11-24T13:41:11Z', releases: [1] }), JSON.stringify({ releases_checked_at: '2026-12-01T06:10:00Z', releases: [1] }))).toBe(true);
  });

  it('marks the three STRATZ weekly-bucket scripts with their output snapshots', () => {
    const weekly = steps('7.42').filter((x: any) => x.weeklyOutput).map((x: any) => [x.cmd[0], x.weeklyOutput]);
    expect(weekly).toEqual([
      ['scripts/coach-matchups-rank.mjs', 'lib/data/reference/data/matchups-rank.json'],
      ['scripts/coach-hero-timing.mjs', 'lib/data/reference/data/hero-timing.json'],
      ['scripts/coach-bracket-items.mjs', 'lib/data/reference/data/bracket-items.json'],
    ]);
    for (const [, outPath] of weekly) expect(() => readFileSync(outPath)).not.toThrow();
  });

  it('reads the patch the site presents from src/coach/patch.ts', () => {
    const fromFile = readFileSync('src/coach/patch.ts', 'utf8').match(/version:\s*'([^']+)'/)![1];
    expect(sitePatch()).toBe(fromFile);
  });
});

describe('data refresh: the pull request body', () => {
  const report = (extra: any = {}) => ({
    version: '7.42', game_patch: '7.42', changed: ['lib/data/reference/data/patch-meta.json'], date_only: ['lib/data/reference/data/names.json'],
    steps: [
      { name: 'Pro matchups and lanes', source: 'OpenDota explorer', outcome: 'ok', seconds: 41 },
      { name: 'Win rate by game length', source: 'STRATZ', outcome: 'failed', seconds: 3, detail: 'Error: STRATZ rejected the token (401)' },
      { name: 'Win and pick rates', source: 'STRATZ', outcome: 'skipped', detail: 'no STRATZ_API_TOKEN secret' },
    ],
    ...extra,
  });

  it('says how each step went, what changed, and how the tests went', () => {
    const b = body(report(), 'ok');
    expect(b).toContain('| ✓ ok | OpenDota explorer | Pro matchups and lanes | 41s |');
    expect(b).toContain('| ✗ failed | STRATZ | Win rate by game length — Error: STRATZ rejected the token (401) | 3s |');
    expect(b).toContain('| – skipped | STRATZ | Win and pick rates — no STRATZ_API_TOKEN secret |  |');
    expect(b).toContain('Changed: `lib/data/reference/data/patch-meta.json`.');
    expect(b).toContain('add the `STRATZ_API_TOKEN` repository secret');
    expect(b).toContain('→  passed');
    expect(b).not.toContain('A new game patch');
    // The repository's PR template sections and the attribution line are there.
    for (const h of ['## 变更说明 | What Changed', '## 风险评估 | Risk Assessment', '## 测试情况 | How Tested', '🤖 Generated with [Claude Code](https://claude.com/claude-code)']) expect(b).toContain(h);
  });

  it('says plainly when tests failed, and when the game has a patch the site does not present yet', () => {
    expect(body(report(), 'failed')).toContain('FAILED (see the run); held as a draft with no-auto-merge');
    const b = body(report({ game_patch: '7.43' }), 'ok');
    expect(b).toContain('**A new game patch: 7.43.** The site still presents 7.42');
    expect(body(report({ changed: [] }), 'ok')).toContain('Changed: nothing.');
    // A detail with a pipe does not break the table.
    expect(body(report({ steps: [{ name: 'x', source: 's', outcome: 'failed', detail: 'a|b' }] }), 'ok')).toContain('x — a\\|b');
  });
});

describe('data refresh: the workflow keeps its one PR moving (review of #289)', () => {
  const yml = readFileSync('.github/workflows/data-refresh.yml', 'utf8');
  const prStep = yml.slice(yml.indexOf('- name: Open or update the pull request'), yml.indexOf('- name: Nothing changed'));
  it('a failed gate holds the PR as a draft; a passing one makes it ready again and lifts the hold', () => {
    const failed = prStep.slice(prStep.indexOf('if [ "$TESTS" != "ok" ]; then'), prStep.indexOf('else', prStep.indexOf('if [ "$TESTS" != "ok" ]; then')));
    const passed = prStep.slice(prStep.indexOf('else', prStep.indexOf('if [ "$TESTS" != "ok" ]; then')), prStep.indexOf('fi', prStep.lastIndexOf('gh pr ready')));
    expect(failed).toContain('--add-label no-auto-merge');
    expect(failed).toContain('gh pr ready "$pr" --undo');
    // codex-request and the watchdog skip drafts: a draft left behind would never be reviewed or merged.
    expect(passed).toMatch(/gh pr ready "\$pr" \|\| true/);
    expect(passed).not.toContain('--undo');
    expect(passed).toContain('--remove-label no-auto-merge');
  });
  it('opens nothing without PIPELINE_TOKEN, since a PR made with GITHUB_TOKEN starts no checks', () => {
    expect(prStep).toContain('GH_TOKEN: ${{ secrets.PIPELINE_TOKEN }}');
    expect(prStep).toMatch(/if \[ -z "\$GH_TOKEN" \]; then[\s\S]*?exit 0/);
  });
});


describe('data refresh: new data raises the review version', () => {
  it('the version, its pin, every test that states it and the READMEs go up by one; nothing else changes', () => {
    const root = mkdtempSync(join(tmpdir(), 'refresh-'));
    const readmes = ['README.md', 'README.zh-CN.md', 'README.es.md', 'README.ru.md'];
    try {
      cpSync('lib/agent/review/schema.js', join(root, 'lib/agent/review/schema.js'));
      cpSync('src/utils', join(root, 'src/utils'), { recursive: true });
      for (const f of readmes) cpSync(f, join(root, f));
      const now = Number(readFileSync('lib/agent/review/schema.js', 'utf8').match(/DEEP_REVIEW_PROMPT_VERSION = (\d+)/)![1]);
      expect(bumpReviewVersion(root)).toEqual({ from: now, to: now + 1 });
      expect(readFileSync(join(root, 'lib/agent/review/schema.js'), 'utf8')).toContain(`export const DEEP_REVIEW_PROMPT_VERSION = ${now + 1};`);
      const pin = readFileSync(join(root, 'src/utils/agentPromptPin.test.ts'), 'utf8');
      expect(pin).toContain(`const PIN = { version: ${now + 1}, `);
      // The hash is the prompt's: unchanged, since the prompt text did not change.
      expect(pin.match(/hash: '([0-9a-f]+)'/)![1]).toBe(readFileSync('src/utils/agentPromptPin.test.ts', 'utf8').match(/hash: '([0-9a-f]+)'/)![1]);
      for (const f of readdirSync(join(root, 'src/utils')).filter((x) => x.endsWith('.test.ts'))) expect([f, readFileSync(join(root, 'src/utils', f), 'utf8').includes(`expect(DEEP_REVIEW_PROMPT_VERSION).toBe(${now});`)]).toEqual([f, false]);
      // The READMEs state the version, and readmeFacts.test.ts reads them against the code: left at the old one,
      // every refresh that raises the version fails its gate and stays a draft (#659).
      for (const f of readmes) {
        const before = readFileSync(f, 'utf8');
        const after = readFileSync(join(root, f), 'utf8');
        expect([f, before.includes(`\`v${now}\``)]).toEqual([f, true]);
        expect([f, after.includes(`\`v${now + 1}\``), after.includes(`\`v${now}\``), after.includes(`**v${now}**`)]).toEqual([f, true, false, false]);
        // Nothing but the version: put back, the text is the one it was.
        expect(after.split(`\`v${now + 1}\``).join(`\`v${now}\``).split(`**v${now + 1}**`).join(`**v${now}**`)).toBe(before);
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('a checkout without the READMEs (a sparse one) still gets its version raised', () => {
    const root = mkdtempSync(join(tmpdir(), 'refresh-'));
    try {
      cpSync('lib/agent/review/schema.js', join(root, 'lib/agent/review/schema.js'));
      cpSync('src/utils/agentPromptPin.test.ts', join(root, 'src/utils/agentPromptPin.test.ts'));
      const now = Number(readFileSync('lib/agent/review/schema.js', 'utf8').match(/DEEP_REVIEW_PROMPT_VERSION = (\d+)/)![1]);
      expect(bumpReviewVersion(root)).toEqual({ from: now, to: now + 1 });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('the pull request documents decoupled data snapshot refreshes without bumping DEEP_REVIEW_PROMPT_VERSION', () => {
    const decoupled = body({ version: '7.42', steps: [], changed: ['lib/data/reference/data/item-vs.json'], data_snapshots_changed: ['lib/data/reference/data/item-vs.json'] }, 'ok');
    expect(decoupled).toContain('without bumping `DEEP_REVIEW_PROMPT_VERSION`');
    expect(decoupled).toContain('baseline_snapshot');
    expect(decoupled).not.toContain('Review version raised');
    const text = body({ version: '7.42', steps: [], changed: ['lib/data/reference/data/item-vs.json'], review_version: { from: 35, to: 36 } }, 'ok');
    expect(text).toContain('Review version raised from 35 to 36');
    expect(body({ version: '7.42', steps: [], changed: [] }, 'ok')).not.toContain('Review version');
  });

  it('splits explicit snapshot allowlists into ROLLING_BASELINE_DATA (no bump) vs PATCH_CONTRACT_DATA (bump)', () => {
    // Non-review / source files are excluded from both allowlists.
    expect(isReviewToolData('lib/data/reference/data/patch-meta.json')).toBe(false);
    expect(isReviewToolData('lib/agent/chat.js')).toBe(false);
    expect(isReviewToolData('README.md')).toBe(false);

    // Rolling baseline snapshots (persisted & served via baseline_snapshot) -> no version bump.
    for (const f of [
      'lib/data/reference/data/matchups-rank.json',
      'lib/data/reference/data/matchups.json',
      'lib/data/reference/data/hero-timing.json',
      'lib/data/reference/data/item-vs.json',
      'lib/data/reference/data/pro-items-by-release.json',
      'lib/data/reference/data/bracket-items.json',
      'lib/data/reference/data/benchmarks.json',
    ]) {
      expect(isRollingBaselineData(f)).toBe(true);
      expect(isPatchContractData(f)).toBe(false);
      expect(isReviewToolData(f)).toBe(true);
    }

    // Patch/constants/wiki/KB contract files -> DO bump DEEP_REVIEW_PROMPT_VERSION.
    for (const f of [
      'lib/data/wiki/data/mechanisms.json',
      'lib/data/wiki/data/meta.json',
      'lib/data/kb/data/meta.json',
      'lib/data/reference/data/patch-notes.json',
      'lib/data/reference/data/observed-effects.json',
      'lib/data/constants/items.json',
      'lib/data/constants/patches/7.42a.json',
    ]) {
      expect(isPatchContractData(f)).toBe(true);
      expect(isRollingBaselineData(f)).toBe(false);
      expect(isReviewToolData(f)).toBe(true);
    }
  });
});

describe('data refresh: daily schedule skips already-fresh STRATZ weekly snapshots', () => {
  it('computes the latest completed Thursday-Wednesday STRATZ week end date and checks snapshot freshness', () => {
    // Monday 2026-11-30 06:00 UTC -> current week started Thu 2026-11-26 -> latest completed week ended Wed 2026-11-25.
    const mon = Date.parse('2026-11-30T06:00:00Z');
    // Wednesday 2026-12-02 23:59 UTC -> still inside Thu 2026-11-26..Wed 2026-12-02 -> latest completed week is still 2026-11-25.
    const wedLate = Date.parse('2026-12-02T23:59:59Z');
    // Thursday 2026-12-03 06:00 UTC -> new week started -> latest completed week is now Wed 2026-12-02.
    const thu = Date.parse('2026-12-03T06:00:00Z');

    expect(latestCompletedStratzWeekEnd(mon)).toBe('2026-11-25');
    expect(latestCompletedStratzWeekEnd(wedLate)).toBe('2026-11-25');
    expect(latestCompletedStratzWeekEnd(thu)).toBe('2026-12-02');

    const readSnap = (to: unknown) => () => JSON.stringify({ patch: '7.42', weeks: { from: '2026-11-19', to, count: 1 } });
    expect(weeklySnapshotFresh('x.json', mon, readSnap('2026-11-25'))).toEqual({ fresh: true, through: '2026-11-25', targetEnd: '2026-11-25' });
    expect(weeklySnapshotFresh('x.json', thu, readSnap('2026-11-25'))).toEqual({ fresh: false, through: '2026-11-25', targetEnd: '2026-12-02' });
    // Malformed, missing, or unreadable snapshots are never treated as fresh.
    expect(weeklySnapshotFresh('x.json', mon, readSnap(null)).fresh).toBe(false);
    expect(weeklySnapshotFresh('x.json', mon, () => '{bad json').fresh).toBe(false);
    expect(weeklySnapshotFresh('x.json', mon, () => { throw new Error('ENOENT'); }).fresh).toBe(false);
  });

  it('skips fresh weekly steps on non-Thursday daily runs, runs on Thursday or failure retry, and honors DATA_REFRESH_ONLY', () => {
    const list = [
      { name: 'Daily', source: 'STRATZ', cmd: ['daily.mjs'], stratz: true },
      { name: 'Weekly', source: 'STRATZ', cmd: ['weekly.mjs'], stratz: true, weeklyOutput: 'lib/weekly.json' },
    ];
    const readFresh = () => JSON.stringify({ weeks: { to: '2026-11-25' } });
    const runStub = (calls: string[]) => (s: any) => { calls.push(s.name); return { status: 0, stderr: '' }; };

    // Monday with snapshot already through 2026-11-25 -> skips Weekly cleanly, and body() does NOT warn about missing token.
    const monCalls: string[] = [];
    const monReport = refresh(null, { STRATZ_API_TOKEN: 't' }, {
      version: '7.42', list, run: runStub(monCalls), dirty: () => new Set(), restore: () => {},
      now: () => Date.parse('2026-11-30T06:00:00Z'), readFile: readFresh,
    });
    expect(monCalls).toEqual(['Daily']);
    expect(monReport.steps[1]).toMatchObject({ outcome: 'skipped', detail: 'weekly snapshot up to date through 2026-11-25' });
    expect(body({ ...monReport, changed: [] }, 'ok')).not.toContain('add the `STRATZ_API_TOKEN` repository secret');

    // Thursday (or Friday retry after Thursday failed) -> snapshot 2026-11-25 < 2026-12-02 -> runs Weekly.
    const friCalls: string[] = [];
    const friReport = refresh(null, { STRATZ_API_TOKEN: 't' }, {
      version: '7.42', list, run: runStub(friCalls), dirty: () => new Set(), restore: () => {},
      now: () => Date.parse('2026-12-04T06:00:00Z'), readFile: readFresh,
    });
    expect(friCalls).toEqual(['Daily', 'Weekly']);
    expect(friReport.steps[1]).toMatchObject({ outcome: 'ok' });

    // Manual DATA_REFRESH_ONLY forces Weekly even when already fresh.
    const onlyCalls: string[] = [];
    refresh(null, { STRATZ_API_TOKEN: 't', DATA_REFRESH_ONLY: 'weekly' }, {
      version: '7.42', list, run: runStub(onlyCalls), dirty: () => new Set(), restore: () => {},
      now: () => Date.parse('2026-11-30T06:00:00Z'), readFile: readFresh,
    });
    expect(onlyCalls).toEqual(['Weekly']);
  });
});

describe('data refresh: an upstream that fails for a while (#419)', () => {
  /** A working tree held in memory: the files that differ from HEAD. */
  function world(plan: Record<string, Array<{ status: number; writes?: string[] }>>) {
    const tree = new Set<string>(); const restored: string[][] = []; const slept: number[] = []; const calls: string[] = [];
    const run = (s: any) => { calls.push(s.name); const next = plan[s.name].shift()!; for (const f of next.writes ?? []) tree.add(f); return { status: next.status, stderr: next.status ? 'HTTP 502 from upstream' : '' }; };
    const deps = { version: '7.42', run, sleep: (sec: number) => slept.push(sec), dirty: () => new Set(tree), restore: (files: string[]) => { restored.push(files); for (const f of files) tree.delete(f); } };
    return { tree, restored, slept, calls, deps };
  }
  const list = [{ name: 'A', source: 'OpenDota', cmd: ['a'] }, { name: 'B', source: 'STRATZ', cmd: ['b'], stratz: true }];

  it('tries a failed step again after 2 and 10 minutes, and a later success is a success', () => {
    const w = world({ A: [{ status: 1, writes: ['lib/a.json'] }, { status: 0, writes: ['lib/a.json'] }], B: [{ status: 0, writes: ['lib/b.json'] }] });
    const r = refresh(null, { STRATZ_API_TOKEN: 't' }, { ...w.deps, list });
    expect(RETRY_WAITS).toEqual([120, 600]);
    expect(w.calls).toEqual(['A', 'A', 'B']);
    expect(w.slept).toEqual([120]);
    expect(r.steps.map((s: any) => [s.name, s.outcome, s.tries])).toEqual([['A', 'ok', 2], ['B', 'ok', 1]]);
    // What the failed try half wrote was put back before the next one.
    expect(w.restored).toEqual([['lib/a.json']]);
    expect([...w.tree].sort()).toEqual(['lib/a.json', 'lib/b.json']);
  });

  it('a step that keeps failing leaves its files as they were, and another step\'s new files stay', () => {
    const w = world({ A: [{ status: 0, writes: ['lib/a.json'] }], B: [{ status: 1, writes: ['lib/b.json'] }, { status: 1 }, { status: 1, writes: ['lib/b2.json'] }] });
    const r = refresh(null, { STRATZ_API_TOKEN: 't' }, { ...w.deps, list });
    expect(w.calls).toEqual(['A', 'B', 'B', 'B']);
    expect(w.slept).toEqual([120, 600]);
    expect(r.steps[1]).toMatchObject({ outcome: 'failed', tries: 3, detail: 'HTTP 502 from upstream' });
    expect([...w.tree]).toEqual(['lib/a.json']);
    const text = body({ ...r, changed: ['lib/a.json'] }, 'ok');
    expect(text).toContain('1 step(s) still failed after 3 tries (STRATZ)');
    expect(text).toContain('their files were put back as they were');

    // When a Node script fails with a stack trace, the Error: line itself is kept in detail, not only the stack tail.
    const stackWorld = {
      ...w.deps,
      run: () => ({ status: 1, stderr: 'file:///repo/scripts/x.mjs:10\nError: week 0 mismatch\n    at main (file:///repo/scripts/x.mjs:10:9)\n    at async file:///repo/scripts/x.mjs:20:3\nNode.js v20.20.2\n' }),
    };
    const rStack = refresh(null, {}, { ...stackWorld, list: [{ name: 'A', source: 'OpenDota', cmd: ['a'] }] });
    expect(rStack.steps[0].detail).toContain('Error: week 0 mismatch');
  });

  it('a step skipped for want of a token is not tried, and DATA_REFRESH_ONLY runs only matching steps', () => {
    const w = world({ A: [{ status: 0 }], B: [] });
    const r = refresh(null, {}, { ...w.deps, list });
    expect(w.calls).toEqual(['A']);
    expect(r.steps[1]).toMatchObject({ outcome: 'skipped' });

    const wOnly = world({ A: [], B: [{ status: 1, writes: ['lib/b.json'] }, { status: 0, writes: ['lib/b.json'] }] });
    const rOnly = refresh(null, { STRATZ_API_TOKEN: 't', DATA_REFRESH_ONLY: 'b' }, { ...wOnly.deps, list });
    expect(wOnly.calls).toEqual(['B', 'B']);
    expect(wOnly.slept).toEqual([15]);
    expect(rOnly.steps).toHaveLength(1);
    expect(() => refresh(null, { DATA_REFRESH_ONLY: 'nonexistent' }, { ...wOnly.deps, list })).toThrow(/DATA_REFRESH_ONLY/);
  });
});

describe('data refresh: a step that runs out of time is stopped with what it started (Codex P1 on #422)', () => {
  it.runIf(process.platform === 'linux')('a script the step started does not write after the step was stopped', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'refresh-timeout-'));
    try {
      const out = join(dir, 'late.json');
      // The step starts a writer that writes 2 s later, and itself never ends.
      const child = join(dir, 'child.cjs');
      const parent = join(dir, 'parent.cjs');
      require('node:fs').writeFileSync(child, `setTimeout(() => require('node:fs').writeFileSync(${JSON.stringify(out)}, '{}'), 2000);`);
      require('node:fs').writeFileSync(parent, `require('node:child_process').spawn(process.execPath, [${JSON.stringify(child)}], { stdio: 'ignore' }); setInterval(() => {}, 1000);`);
      const r = spawnStep({ cmd: [parent] }, process.env, 1);
      expect(r.status).not.toBe(0);
      expect(r.stderr).toContain('timed out after 1 s');
      await new Promise((res) => setTimeout(res, 3000));
      expect(require('node:fs').existsSync(out)).toBe(false);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 20_000);
});
