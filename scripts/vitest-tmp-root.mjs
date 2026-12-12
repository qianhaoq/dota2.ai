// One temp directory per test run, removed when the run ends (#735).
//
// Tests make temp directories with `mkdtempSync(join(tmpdir(), ...))` and most never remove them, and Vitest
// keeps the modules it transformed in one more, which stays behind when the run is stopped by a signal. On a
// machine that runs the suite many times a day that filled the disk. So this global setup gives the run one
// root directory and points the temp directory at it: `os.tmpdir()` answers with the root in every test file
// and in every process a test starts, and the root is removed when the run ends, however the tests went.
// A run that was killed outright removes nothing; the next run removes what it left.
//
// Tests need nothing from this file: they use `os.tmpdir()` as before.

import { lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

/** A run's root is named after the process that owns it: `dota2ai-vitest-<pid>-<six random characters>`. */
export const RUN_ROOT_NAME = /^dota2ai-vitest-(\d+)-[A-Za-z0-9]{6}$/;
/** Set to keep this run's root for a look at what the tests wrote; the next run removes it. */
export const KEEP_ENV = 'DOTA2AI_KEEP_TEST_TMP';

// What `os.tmpdir()` reads: TMPDIR, then TMP, then TEMP on POSIX; TEMP, then TMP on Windows.
const TMP_ENV_NAMES = ['TMPDIR', 'TMP', 'TEMP'];
// Where the root says which directory Vitest itself made for the run.
const RUN_FILE = '.run.json';
// Vitest names its own directory with nanoid(): 21 characters of this alphabet.
const VITEST_DIR_NAME = /^[A-Za-z0-9_-]{21}$/;

/**
 * Only "no such process" says a process is gone; a process we may not signal, or any other answer, is alive.
 * @param {number} pid
 */
export function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code !== 'ESRCH';
  }
}

// A real directory (not a link to one) that belongs to this user. Without a user id (Windows) only the first half.
function ownDirectory(path, uid) {
  try {
    const stat = lstatSync(path);
    return stat.isDirectory() && (uid == null || stat.uid === uid);
  } catch {
    return false;
  }
}

function remove(path) {
  rmSync(path, { recursive: true, force: true, maxRetries: 2 });
}

// The directory Vitest made for a run, as that run's root recorded it. The temp directory is shared, so the
// record is not trusted on its word: only a directory of ours, directly in the same temp directory, with a
// name Vitest gives, is taken.
function recordedVitestDir(root, base, uid) {
  try {
    const dir = JSON.parse(readFileSync(join(root, RUN_FILE), 'utf8'))?.vitestTmpDir;
    if (typeof dir !== 'string' || dirname(dir) !== base || !VITEST_DIR_NAME.test(basename(dir))) return null;
    return ownDirectory(dir, uid) ? dir : null;
  } catch {
    return null;
  }
}

/**
 * Remove what runs that no longer exist left in `base`: their roots, and the directory Vitest made for each.
 * A root whose process is alive, or cannot be told to be gone, is another run at work and is left alone.
 * Returns the paths it removed.
 * @param {{ base?: string, alive?: (pid: number) => boolean, uid?: number | null }} [options]
 * @returns {string[]}
 */
export function sweepDeadRuns({ base = tmpdir(), alive = isAlive, uid = process.getuid?.() } = {}) {
  const removed = [];
  let names;
  try {
    names = readdirSync(base);
  } catch {
    return removed;
  }
  for (const name of names) {
    const pid = Number(RUN_ROOT_NAME.exec(name)?.[1]);
    if (!Number.isSafeInteger(pid) || pid <= 0) continue;
    const root = join(base, name);
    if (!ownDirectory(root, uid) || alive(pid)) continue;
    try {
      const vitestDir = recordedVitestDir(root, base, uid);
      if (vitestDir) {
        remove(vitestDir);
        removed.push(vitestDir);
      }
      remove(root);
      removed.push(root);
    } catch {
      // Something still in use or not ours to remove: the next run tries again.
    }
  }
  return removed;
}

/**
 * Make this run's root in `base` and point the temp directory at it. Returns the root and `end`, which puts
 * the temp directory back and removes the root (unless `KEEP_ENV` asks to keep it); calling `end` again does nothing.
 * @param {{ base?: string, pid?: number, env?: NodeJS.ProcessEnv, vitestTmpDir?: string }} [options]
 * @returns {{ root: string, end: () => void }}
 */
export function startRun({ base = tmpdir(), pid = process.pid, env = process.env, vitestTmpDir } = {}) {
  const root = mkdtempSync(join(base, `dota2ai-vitest-${pid}-`));
  if (vitestTmpDir) writeFileSync(join(root, RUN_FILE), JSON.stringify({ vitestTmpDir }));
  const before = TMP_ENV_NAMES.map((name) => [name, env[name]]);
  for (const name of TMP_ENV_NAMES) env[name] = root;
  let ended = false;
  const end = () => {
    if (ended) return;
    ended = true;
    for (const [name, value] of before) {
      if (value === undefined) delete env[name];
      else env[name] = value;
    }
    if (env[KEEP_ENV]) {
      console.log(`\n${KEEP_ENV} is set: this run's temp files are kept in ${root} until the next test run.`);
      return;
    }
    try {
      remove(root);
    } catch {
      // A leftover is removed by the next run; it must not turn a finished run into a failed one.
    }
  };
  return { root, end };
}

/**
 * Vitest global setup: runs once in the main process before any test file, and returns the teardown.
 * @param {{ tmpDir?: string }} [project] Vitest's `TestProject`; `tmpDir` is where it keeps transformed modules.
 */
export default function setup(project) {
  const base = tmpdir();
  sweepDeadRuns({ base });
  const vitestTmpDir = typeof project?.tmpDir === 'string' ? project.tmpDir : undefined;
  const { end } = startRun({ base, vitestTmpDir });
  // Vitest runs the teardown when it closes, and removes its own directory then. When a signal stops the run it
  // exits without closing: only an exit handler still runs, and Vitest's directory is left to it as well.
  const onExit = () => {
    try {
      if (vitestTmpDir) remove(vitestTmpDir);
    } catch {
      return; // The root still names it, so the next run removes both.
    }
    end();
  };
  process.once('exit', onExit);
  return () => {
    process.off('exit', onExit);
    end();
  };
}
