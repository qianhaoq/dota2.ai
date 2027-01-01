import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DSH_PLUGIN_VERSION } from '../../lib/dshRelease.js';
import { PIN_FILES, syncCommandPins } from '../../packages/dsh/scripts/commandPins.mjs';
import { bumpPatch } from '../../.github/scripts/dsh-release-meta.mjs';

const require = createRequire(import.meta.url);
const { candidate, checksPassed, reviewReady, run } = require('../../.github/scripts/dsh-command-approval.cjs');
const guard = require('../../.github/scripts/external-pr-guard.cjs');
const { DEFAULTS } = require('../../.github/scripts/pipeline-watchdog.cjs');
const repo = { owner: 'qianhaoq', repo: 'dota2.ai' };
const owner = { login: repo.owner, id: 12046046, type: 'User' };
const origin = { full_name: 'qianhaoq/dota2.ai', id: 1146738854, owner };
const sha = 'bc'.repeat(20);
const pr = {
  number: 7, user: owner, draft: false, state: 'open', labels: [],
  base: { ref: 'main', repo: origin, sha: '' }, head: { ref: 'automation/dsh-command-version', repo: origin, sha },
};
const next = bumpPatch(DSH_PLUGIN_VERSION);
const pageInfo = { hasNextPage: false };
const review = {
  headRefOid: sha, reviewDecision: 'REVIEW_REQUIRED',
  reviewThreads: { pageInfo, nodes: [] }, latestReviews: { pageInfo, nodes: [] },
};
const core = { info: vi.fn(), warning: vi.fn() };

function setup() {
  const checks = DEFAULTS.required.map((name: string, id: number) => ({
    name, id, head_sha: sha, app: { slug: 'github-actions', id: 15368 }, status: 'completed', conclusion: 'success',
  }));
  const comments = [{ user: { login: DEFAULTS.codexLogin + '[bot]', id: 199175422, type: 'Bot' }, body: 'Codex Review: Reviewed commit ' + sha }];
  const pulls = {
    get: vi.fn().mockResolvedValue({ data: pr }),
    createReview: vi.fn().mockResolvedValue({ data: { id: 123 } }),
    listReviews: [], dismissReview: vi.fn(),
  };
  const dispatch = vi.fn();
  const github = {
    rest: {
      pulls, actions: { createWorkflowDispatch: dispatch },
      git: { getCommit: vi.fn().mockResolvedValue({ data: { tree: { sha: tree } } }) },
      repos: { getReleaseByTag: vi.fn().mockResolvedValue({ data: {
        tag_name: 'dsh-v' + next, published_at: '2026-12-30T00:00:00Z', draft: false, prerelease: false,
      } }) },
      issues: { listComments: comments }, checks: { listForRef: checks, create: vi.fn() },
    },
    paginate: async (rows: unknown[]) => rows,
    graphql: vi.fn().mockResolvedValue({ repository: { pullRequest: review } }),
  };
  const check = () => checksPassed(github, repo, pr.number, sha);
  const invoke = (version = next) => {
    // Each job starts on a fresh checkout of the protected base.
    git('restore', '--staged', '--worktree', '--', '.');
    return run({ github, context: { repo }, number: pr.number, core }, { cwd, readVersion: async () => version });
  };
  return { github, checks, comments, pulls, dispatch, check, invoke };
}

let cwd: string, tree: string, extras: string[];
const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

beforeAll(async () => {
  cwd = mkdtempSync(join(tmpdir(), 'dsh-approval-'));
  git('init', '-q');
  for (const file of PIN_FILES) {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    writeFileSync(join(cwd, file), readFileSync(file));
  }
  git('add', '.');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'base');
  pr.base.sha = git('rev-parse', 'HEAD');
  await syncCommandPins(next, { cwd, read: async () => next });
  git('add', '.');
  tree = git('write-tree');
  git('update-index', '--chmod=+x', 'README.md');
  extras = [git('write-tree')];
  git('update-index', '--chmod=-x', 'README.md');
  writeFileSync(join(cwd, 'lib/dshRelease.js'), '\n// unexpected code\n', { flag: 'a' });
  git('add', '.');
  extras.push(git('write-tree'));
  writeFileSync(join(cwd, 'extra'), 'unexpected file');
  git('add', '.');
  extras.push(git('write-tree'));
  git('restore', '--staged', '--worktree', '--', '.');
});
afterAll(() => rmSync(cwd, { recursive: true, force: true }));

describe('DSH command PR approval', () => {
  it('only considers the owner’s open same-repo sync branch targeting main without holds', () => {
    expect(candidate(pr, repo)).toBe(true);
    for (const patch of [
      { draft: true }, { state: 'closed' }, { user: { login: 'other' } },
      { user: { ...owner, id: 42 } }, { head: { ...pr.head, ref: 'chore/dsh-command-version' } },
      { head: { ...pr.head, repo: { ...origin, id: 123 } } },
      { base: { ...pr.base, ref: 'other' } }, { head: { ...pr.head, ref: 'ordinary' } },
      { head: { ...pr.head, repo: { full_name: 'fork/dota2.ai' } } }, { head: { ...pr.head, repo: null } },
      { labels: [{ name: 'no-auto-merge' }] }, { labels: [{ name: 'skip-codex-gate' }] },
    ]) expect(candidate({ ...pr, ...patch }, repo)).toBe(false);
  });

  it('requires every latest Actions check and a real completed Codex review for this head', async () => {
    const { check, checks, comments } = setup();
    expect(await check()).toBe(true);
    for (const run of checks.slice()) {
      for (const patch of [{ status: 'in_progress' }, { conclusion: 'failure' }, { app: { slug: 'other' } }, { head_sha: 'old' }]) {
        checks.push({ ...run, ...patch, id: 100 });
        expect(await check()).toBe(false);
        checks.pop();
      }
    }
    comments[0].user.id = 7;
    expect(await check()).toBe(false);
    comments[0].user.id = 199175422;
    comments[0].user.login = 'other';
    expect(await check()).toBe(false);
    comments[0].user.login = DEFAULTS.codexLogin;
    comments[0].body = 'Codex Review: Reviewed commit abcdef1234';
    expect(await check()).toBe(false);
    comments[0].body = 'Codex Review: Reviewed commit ' + sha;
    checks.pop();
    expect(await check()).toBe(false);
  });

  it('does not reapprove or override a requested change or a blocking thread', () => {
    for (const state of ['CHANGES_REQUESTED', 'APPROVED', null]) expect(reviewReady({ ...review, reviewDecision: state }, sha)).toBe(false);
    expect(reviewReady(review, 'old')).toBe(false);
    const objection = { pageInfo, nodes: [{ state: 'CHANGES_REQUESTED' }] };
    expect(reviewReady({ ...review, latestReviews: objection }, sha)).toBe(false);
    const thread = (body: string, login = DEFAULTS.codexLogin, more = false) => ({
      ...review, reviewThreads: { pageInfo, nodes: [{ isResolved: false,
        comments: { pageInfo: { hasNextPage: more }, nodes: [{ author: { login }, body }] } }] },
    });
    expect(reviewReady(thread('![P2 Badge](https://img.shields.io/badge/P2-yellow)'), sha)).toBe(true);
    for (const t of [thread('unlabeled'), thread('[P1]'), thread('[P2] escalated to P0'), thread('[P2]', 'human'), thread('[P2]', DEFAULTS.codexLogin, true)]) {
      expect(reviewReady(t, sha)).toBe(false);
    }
  });

  it('approves the exact generated tree and dispatches only the existing SHA-checking Auto Merge', async () => {
    const { pulls, dispatch, invoke } = setup();
    await invoke();
    expect(pulls.createReview).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ pull_number: 7, commit_id: sha, event: 'APPROVE' }));
    expect(dispatch).toHaveBeenCalledExactlyOnceWith({ ...repo, workflow_id: 'auto-merge.yml', ref: 'main', inputs: { pr_number: '7' } });
  });

  it('rejects changes to modes, code, extra files, and outdated or unpublished versions', async () => {
    const { github, pulls, dispatch, invoke } = setup();
    for (const other of extras) {
      github.rest.git.getCommit.mockResolvedValueOnce({ data: { tree: { sha: other } } });
      await invoke();
    }
    github.rest.repos.getReleaseByTag.mockResolvedValueOnce({ data: {
      tag_name: 'dsh-v' + next, published_at: '2026-12-30T00:00:00Z', draft: true, prerelease: false,
    } });
    await invoke();
    await invoke(DSH_PLUGIN_VERSION);
    await invoke('0.0.0-stage.1');
    await invoke(bumpPatch(next));
    expect(pulls.createReview).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('rechecks the gates before approving if a check restarts during verification', async () => {
    const { github, checks, pulls, invoke, dispatch } = setup();
    github.graphql.mockImplementationOnce(async () => {
      checks[0].status = 'in_progress';
      return { repository: { pullRequest: review } };
    });
    await invoke();
    expect(pulls.createReview).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('never submits or dispatches a second review when the watchdog runs again', async () => {
    const { github, pulls, invoke, dispatch } = setup();
    await invoke();
    github.graphql.mockResolvedValue({ repository: { pullRequest: { ...review, reviewDecision: 'APPROVED' } } });
    await invoke();
    expect(pulls.createReview).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it('stops on head/base/hold changes and withdraws an approval racing a push', async () => {
    const { pulls, invoke, dispatch } = setup();
    const changed = { ...pr, head: { ...pr.head, sha: 'new' } };
    for (const moved of [changed, { ...pr, base: { ...pr.base, sha: 'new' } }, { ...pr, labels: [{ name: 'no-auto-merge' }] }]) {
      pulls.get.mockResolvedValueOnce({ data: pr }).mockResolvedValueOnce({ data: moved });
      await invoke();
    }
    expect(pulls.createReview).not.toHaveBeenCalled();
    pulls.get.mockResolvedValueOnce({ data: pr }).mockResolvedValueOnce({ data: pr }).mockResolvedValueOnce({ data: changed });
    await invoke();
    expect(pulls.dismissReview).toHaveBeenCalledWith(expect.objectContaining({ review_id: 123 }));
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('retires only stale bot approvals before the head guard can report success', async () => {
    const { github, pulls } = setup();
    const bot = { user: { login: 'github-actions[bot]' }, state: 'APPROVED', body: '<!-- dsh-command-approval -->', commit_id: 'old' };
    Object.assign(pulls, { listReviews: [{ ...bot, id: 1 }, { ...bot, id: 2, body: 'unrelated' },
      { ...bot, id: 3, user: { login: 'human' } }, { ...bot, id: 4, commit_id: sha }] });
    const context = { repo, payload: { action: 'synchronize', pull_request: pr } };
    await guard.run({ github, context, core });
    expect(pulls.dismissReview).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ review_id: 1 }));
    expect(pulls.dismissReview).toHaveBeenCalledBefore(github.rest.checks.create);
  });

  it('keeps the publisher token out of the approval job and runs trusted main only', () => {
    expect(readFileSync('.github/workflows/dsh-release.yml', 'utf8')).toContain('BRANCH: ' + pr.head.ref);
    const yaml = readFileSync('.github/workflows/pipeline-watchdog.yml', 'utf8').split('  approve-dsh-commands:')[1];
    expect(yaml).toContain("github.ref == 'refs/heads/main'");
    expect(yaml).toContain('ref: main');
    expect(yaml).toContain('persist-credentials: false');
    expect(yaml).toContain('github-token: ${{ github.token }}');
    expect(yaml).not.toMatch(/PIPELINE_TOKEN|contents: write|head\.ref|pull_request_target/);
  });
});
