import { describe, expect, it, vi } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { KEEP_ENV, RUN_ROOT_NAME, isAlive, startRun, sweepDeadRuns } from '../../scripts/vitest-tmp-root.mjs';

// A test run's temp files go into one directory that is removed when the run ends (#735): tests left
// thousands of temp directories behind and filled the disk of the machine that runs them most.

/** A temp directory to play the system's temp directory in; it is inside this run's root, so it goes with the run. */
const fakeBase = () => mkdtempSync(join(tmpdir(), 'tmp-root-'));
/** A directory Vitest could have made: 21 characters of nanoid's alphabet. */
const VITEST_DIR = 'vd-ws6dWmwydbVEjC3Nh4';

function dir(base: string, name: string, files: Record<string, string> = { 'trace.json': '{}' }): string {
  const path = join(base, name);
  mkdirSync(join(path, 'nested'), { recursive: true });
  for (const [file, text] of Object.entries(files)) writeFileSync(join(path, file), text);
  writeFileSync(join(path, 'nested', 'more.txt'), 'x');
  return path;
}

describe('the temp directory of a test run', () => {
  it('is a directory of the run, not the shared one', () => {
    const here = tmpdir();
    expect(basename(here)).toMatch(RUN_ROOT_NAME);
    expect(existsSync(here)).toBe(true);
    // The process that owns the root is this run's, and it is running.
    expect(isAlive(Number(RUN_ROOT_NAME.exec(basename(here))?.[1]))).toBe(true);
  });

  it('is also what a process started by a test gets', () => {
    const child = execFileSync(process.execPath, ['-p', 'require("node:os").tmpdir()'], { encoding: 'utf8' }).trim();
    expect(child).toBe(tmpdir());
  });
});

describe('startRun', () => {
  it('makes a root named after the owning process and points every temp variable at it', () => {
    const base = fakeBase();
    const env: NodeJS.ProcessEnv = { TMPDIR: '/somewhere/else', OTHER: 'kept' };
    const { root, end } = startRun({ base, pid: 4242, env });
    try {
      expect(basename(root)).toMatch(/^dota2ai-vitest-4242-[A-Za-z0-9]{6}$/);
      expect(basename(root)).toMatch(RUN_ROOT_NAME);
      expect(existsSync(root)).toBe(true);
      expect(env).toEqual({ TMPDIR: root, TMP: root, TEMP: root, OTHER: 'kept' });
    } finally {
      end();
    }
  });

  it('end removes the root with all that was written into it and puts the variables back', () => {
    const base = fakeBase();
    const env: NodeJS.ProcessEnv = { TMPDIR: '/somewhere/else', OTHER: 'kept' };
    const { root, end } = startRun({ base, pid: 4242, env });
    dir(root, 'roshan-abc123');
    writeFileSync(join(root, 'loose.txt'), 'x');

    end();
    expect(existsSync(root)).toBe(false);
    expect(readdirSync(base)).toEqual([]);
    // A variable that was not set is unset again, not left as an empty or stale value.
    expect(env).toEqual({ TMPDIR: '/somewhere/else', OTHER: 'kept' });

    // A second call (the exit handler after the teardown) changes nothing, even if the caller set the variables since.
    env.TMPDIR = '/set/later';
    end();
    expect(env).toEqual({ TMPDIR: '/set/later', OTHER: 'kept' });
  });

  it('keeps the root when asked to, says where it is, and still puts the variables back', () => {
    const base = fakeBase();
    const env: NodeJS.ProcessEnv = { [KEEP_ENV]: '1' };
    const { root, end } = startRun({ base, pid: 4242, env });
    dir(root, 'roshan-abc123');

    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      end();
      expect(log).toHaveBeenCalledTimes(1);
      expect(log.mock.calls[0][0]).toContain(root);
    } finally {
      log.mockRestore();
    }
    expect(existsSync(join(root, 'roshan-abc123', 'trace.json'))).toBe(true);
    expect(env).toEqual({ [KEEP_ENV]: '1' });
  });

  it('records the directory Vitest made, for the run that finds this one dead', () => {
    const base = fakeBase();
    const vitestDir = dir(base, VITEST_DIR);
    const { root } = startRun({ base, pid: 4242, env: {}, vitestTmpDir: vitestDir });

    // The run "dies" here: nothing ran `end`. The next run removes its root and Vitest's directory.
    const removed = sweepDeadRuns({ base, alive: () => false });
    expect(removed.sort()).toEqual([root, vitestDir].sort());
    expect(readdirSync(base)).toEqual([]);
  });
});

describe('sweepDeadRuns', () => {
  it('removes the roots of runs that are gone and leaves everything else', () => {
    const base = fakeBase();
    const dead = dir(base, 'dota2ai-vitest-111-aaaaaa');
    const live = dir(base, 'dota2ai-vitest-222-bbbbbb');
    const kept = [
      live,
      dir(base, 'roshan-abc123'), // someone else's temp directory
      dir(base, 'dota2ai-vitest-abc-cccccc'), // no process id in the name
      dir(base, 'dota2ai-vitest-111-aaaaaa-copy'), // not the name a root gets
      dir(base, 'dota2ai-vitest-0-dddddd'), // no process has id 0
    ];
    writeFileSync(join(base, 'dota2ai-vitest-111-eeeeee'), 'a file, not a root');

    const asked: number[] = [];
    const removed = sweepDeadRuns({ base, alive: (pid: number) => (asked.push(pid), pid === 222) });

    expect(removed).toEqual([dead]);
    expect(existsSync(dead)).toBe(false);
    for (const path of kept) expect(existsSync(join(path, 'nested', 'more.txt'))).toBe(true);
    expect(existsSync(join(base, 'dota2ai-vitest-111-eeeeee'))).toBe(true);
    // Only the processes named by real roots were asked about.
    expect(asked.sort()).toEqual([111, 222]);
  });

  it('leaves a root alone when it cannot tell that its process is gone', () => {
    // Process 1 always exists on Linux and macOS, and an ordinary user may not signal it: that is "alive", not "gone".
    expect(isAlive(1)).toBe(true);
    expect(isAlive(process.pid)).toBe(true);
    // A process that has exited is gone.
    const exited = spawnSync(process.execPath, ['-e', '']).pid;
    expect(exited).toBeGreaterThan(0);
    expect(isAlive(exited)).toBe(false);

    const base = fakeBase();
    const mine = dir(base, `dota2ai-vitest-${process.pid}-aaaaaa`);
    const gone = dir(base, `dota2ai-vitest-${exited}-bbbbbb`);
    expect(sweepDeadRuns({ base })).toEqual([gone]);
    expect(existsSync(mine)).toBe(true);
  });

  it('leaves a root that belongs to another user, and a link that only looks like one', () => {
    const base = fakeBase();
    const root = dir(base, 'dota2ai-vitest-111-aaaaaa');
    expect(sweepDeadRuns({ base, alive: () => false, uid: -1 })).toEqual([]);
    expect(existsSync(root)).toBe(true);

    const elsewhere = dir(fakeBase(), 'precious');
    symlinkSync(elsewhere, join(base, 'dota2ai-vitest-333-cccccc'));
    expect(sweepDeadRuns({ base, alive: (pid: number) => pid !== 333 })).toEqual([]);
    expect(existsSync(join(elsewhere, 'trace.json'))).toBe(true);
  });

  it("removes Vitest's directory only where the dead run's record can be trusted", () => {
    const outer = fakeBase();
    const base = join(outer, 'tmp');
    mkdirSync(base);
    const outside = dir(fakeBase(), VITEST_DIR);
    const cases: Array<{ name: string; record: string; removed: string[]; survives: string[] }> = [];
    const add = (pid: number, record: (root: string) => string, removed: string[], survives: string[]) => {
      const root = dir(base, `dota2ai-vitest-${pid}-aaaaaa`);
      writeFileSync(join(root, '.run.json'), record(root));
      cases.push({ name: root, record: record(root), removed: [...removed, root], survives });
    };

    const sibling = dir(base, VITEST_DIR);
    add(101, () => JSON.stringify({ vitestTmpDir: sibling }), [sibling], []);
    // Not in the same temp directory.
    add(102, () => JSON.stringify({ vitestTmpDir: outside }), [], [outside]);
    // In it, but not a name Vitest gives.
    const other = dir(base, 'someone-elses-directory');
    add(103, () => JSON.stringify({ vitestTmpDir: other }), [], [other]);
    // Such a name, but one level up: a path that starts in the temp directory and leaves it.
    const above = dir(outer, 'AAAAAAAAAAAAAAAAAAAAA');
    add(104, () => JSON.stringify({ vitestTmpDir: `${base}/../AAAAAAAAAAAAAAAAAAAAA` }), [], [above]);
    // A link with such a name.
    symlinkSync(outside, join(base, 'BBBBBBBBBBBBBBBBBBBBB'));
    add(105, () => JSON.stringify({ vitestTmpDir: join(base, 'BBBBBBBBBBBBBBBBBBBBB') }), [], [outside]);
    // Not a record at all: the root still goes.
    add(106, () => 'not json', [], []);
    add(107, () => JSON.stringify({ vitestTmpDir: 42 }), [], []);
    add(108, () => 'null', [], []);

    const removed = sweepDeadRuns({ base, alive: () => false });
    expect(removed.sort()).toEqual(cases.flatMap((c) => c.removed).sort());
    for (const c of cases) {
      for (const path of c.removed) expect(existsSync(path), `${c.record} removes ${path}`).toBe(false);
      for (const path of c.survives) expect(existsSync(join(path, 'trace.json')), `${c.record} keeps ${path}`).toBe(true);
    }
  });

  it('answers with nothing when there is no temp directory to read', () => {
    expect(sweepDeadRuns({ base: join(fakeBase(), 'missing') })).toEqual([]);
  });
});
