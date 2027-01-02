'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { target, eligible, checksGreen, reviewed, clear, evaluate } = require('./owner-pr-approval.cjs');

const head = 'a'.repeat(40), base = 'b'.repeat(40), moved = 'c'.repeat(40);
const owner = { login: 'qianhaoq', id: 12046046, type: 'User' };
const repository = { full_name: 'qianhaoq/dota2.ai', id: 1146738854, owner };
const pr = {
  user: owner, number: 11, state: 'open', merged: false, draft: false, labels: [],
  head: { repo: repository, ref: 'feature', sha: head },
  base: { repo: repository, ref: 'main', sha: base },
  mergeable: true, mergeable_state: 'blocked',
};
const required = ['ci / Build & Test', 'ci / Secret Scan', 'codex / Codex Review Gate', 'e2e', 'External PR Guard'];
const green = required.map(name => ({
  status: 'completed', conclusion: 'success', name, head_sha: head, app: { id: 15368, slug: 'github-actions' },
}));
const checks = (rows = green) => ({ check_runs: rows, total_count: rows.length });
const codex = { login: 'chatgpt-codex-connector[bot]', type: 'Bot', id: 199175422 };
const summary = (changes = {}) => ({
  user: codex, body: '<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 ' +
    JSON.stringify({ code_review: {
      commit_sha: head, status: 'completed', has_any_findings: false, has_unresolved_findings: false, ...changes,
    } }) + ' -->',
});
const page = (...nodes) => ({ nodes, pageInfo: { hasNextPage: false } });
const decision = {
  state: 'OPEN', isDraft: false, reviewDecision: 'REVIEW_REQUIRED', headRefOid: head, baseRefOid: base,
  latestReviews: page(), reviewThreads: page(),
};
const workflow = {
  event: 'pull_request', conclusion: 'success', head_sha: head, head_repository: repository,
  pull_requests: [{ number: 11, head: { sha: head } }],
};
const event = { eventName: 'workflow_run', ref: 'refs/heads/main', payload: { repository, workflow_run: workflow } };

test('a main-branch trigger selects one specific PR only', () => {
  assert.deepEqual(target(event), { number: 11, head });
  const dispatch = { ...event, eventName: 'workflow_dispatch', payload: { repository, inputs: { pr_number: '11' } } };
  assert.deepEqual(target(dispatch), { number: 11 });
  for (const inputs of [{}, { pr_number: '0' }, { pr_number: '11;another' }])
    assert.equal(target({ ...dispatch, payload: { repository, inputs } }), undefined);
  assert.equal(target({ ...event, eventName: 'pull_request_review' }), undefined);
  assert.equal(target({ ...event, ref: 'refs/heads/topic' }), undefined);
  assert.equal(target({ ...event, payload: { ...event.payload, repository: { ...repository, id: 22 } } }), undefined);
  for (const change of [{ event: 'push' }, { conclusion: 'failure' }, { head_sha: moved }, { head_repository: null },
    { pull_requests: [] }, { pull_requests: [...workflow.pull_requests, ...workflow.pull_requests] }])
    assert.equal(target({ ...event, payload: { repository, workflow_run: { ...workflow, ...change } } }), undefined);
});

test('a successful Codex gate on a live PR can re-evaluate a released hold on that head only', () => {
  const gate = { ...workflow, event: 'pull_request_target', name: 'Codex Review Gate',
    path: '.github/workflows/codex-gate.yml' };
  const from = changes => target({ ...event, payload: { repository, workflow_run: { ...gate, ...changes } } });
  assert.deepEqual(from({}), { number: 11, head });
  for (const change of [
    { name: 'Another workflow' }, { path: '.github/workflows/other.yml' }, { event: 'issue_comment' },
    { conclusion: 'failure' }, { conclusion: 'cancelled' }, { conclusion: 'skipped' }, { head_sha: moved },
    { head_repository: { ...repository, id: 4 } }, { pull_requests: [] },
    { pull_requests: [...workflow.pull_requests, ...workflow.pull_requests] },
  ]) assert.equal(from(change), undefined);
  const listener = readFileSync(join(__dirname, '../workflows/auto-merge.yml'), 'utf8');
  const gateIf = listener.split('\n  owner-review:\n')[1].split('\n    concurrency:')[0];
  assert.match(gateIf, /github\.event\.workflow_run\.event == 'pull_request_target'/);
  assert.match(gateIf, /github\.event\.workflow_run\.path == '\.github\/workflows\/codex-gate\.yml'/);
});

test('only the trusted Codex target run may report a base SHA and it always selects the associated PR head', () => {
  const linked = { number: 11, head: { repo: { id: repository.id }, sha: head },
    base: { repo: { id: repository.id }, ref: 'main', sha: base } };
  const gate = { ...workflow, event: 'pull_request_target', name: 'Codex Review Gate',
    path: '.github/workflows/codex-gate.yml', head_sha: base, pull_requests: [linked] };
  const from = change => target({ ...event, payload: { repository, workflow_run: { ...gate, ...change } } });
  assert.deepEqual(from({}), { number: 11, head });
  assert.deepEqual(from({ head_sha: head }), { number: 11, head });
  assert.equal(eligible({ ...pr, head: { ...pr.head, sha: moved } }, 11, from({}).head), false);
  for (const change of [
    { event: 'pull_request' }, { head_sha: moved }, { path: '.github/workflows/other.yml' },
    { pull_requests: [{ ...linked, base: { ...linked.base, ref: 'release' } }] },
    { pull_requests: [{ ...linked, base: { ...linked.base, sha: moved } }] },
    { pull_requests: [{ ...linked, base: { ...linked.base, repo: { id: 1 } } }] },
    { pull_requests: [{ ...linked, head: { ...linked.head, repo: { id: 1 } } }] },
    { pull_requests: [{ ...linked, head: { ...linked.head, sha: 'invalid' } }] },
    { pull_requests: [{ ...linked, head: null }] }, { pull_requests: [{ ...linked, base: null }] },
  ]) assert.equal(from(change), undefined);
});

test('neither labels nor a matching login turn a fork, collaborator, automation or draft into an owner PR', () => {
  assert.ok(eligible(pr, 11, head));
  const invalid = [
    { user: { ...owner, id: 99 } }, { user: { ...owner, type: 'Bot' } }, { user: { ...owner, login: 'somebody' } },
    { user: null }, { draft: true }, { merged: true }, { state: 'closed' }, { mergeable: null },
    { mergeable_state: 'behind' }, { mergeable_state: 'dirty' }, { base: { ...pr.base, ref: 'release' } },
    { labels: [{ name: 'no-auto-merge' }] }, { labels: [{ name: 'skip-codex-gate' }] },
    { head: { ...pr.head, repo: { ...repository, id: 4 } } }, { head: { ...pr.head, repo: null } },
    { head: { ...pr.head, ref: 'automation/dsh-1.2.3' } }, { head: { ...pr.head, sha: moved } },
  ];
  for (const change of invalid) assert.ok(!eligible({ ...pr, ...change }, 11, head));
});

test('each required result must be authentic, present, complete and on this head', () => {
  assert.ok(checksGreen(checks(), head));
  for (const item of green) {
    const others = green.filter(x => x !== item);
    assert.ok(!checksGreen(checks(others), head));
    for (const delta of [{ head_sha: moved }, { app: null }, { status: 'in_progress' },
      { conclusion: 'skipped' }, { conclusion: 'cancelled' }, { conclusion: 'failure' }])
      assert.ok(!checksGreen(checks([...others, { ...item, ...delta }]), head));
  }
  assert.ok(!checksGreen({ ...checks(), total_count: 110 }, head));
  assert.ok(!checksGreen(checks([...green, { ...green[0], name: 'dsh / DSH compatibility', conclusion: 'failure' }]), head));
});

test('trust only the current completed Codex summary, never a copied receipt', () => {
  assert.ok(reviewed([summary()], head));
  for (const comments of [[], [summary(), summary()], [summary({ commit_sha: moved })],
    [summary({ status: 'running' })], [summary({ has_unresolved_findings: null })], [summary({ has_unresolved_findings: true })],
    [{ ...summary(), user: { ...codex, id: 23 } }], [{ ...summary(), body: summary().body.replace('{"', '{,') }]])
    assert.equal(reviewed(comments, head), false);
});

test('respect human objections, blocking threads and existing approval', () => {
  const thread = (login, body) => ({ isResolved: false, comments: page({ author: { login }, body }) });
  assert.ok(clear(decision, head, base));
  for (const changes of [{ headRefOid: moved }, { baseRefOid: moved }, { reviewDecision: 'APPROVED' },
    { reviewDecision: 'CHANGES_REQUESTED' }, { latestReviews: page({ state: 'CHANGES_REQUESTED' }) },
    { reviewThreads: { ...page(), pageInfo: { hasNextPage: true } } },
    { reviewThreads: page(thread('human', '![P2 Badge]')) },
    { reviewThreads: page(thread(codex.login, '![P1 Badge]')) }, { reviewThreads: page(thread(codex.login, 'blocking')) }])
    assert.ok(!clear({ ...decision, ...changes }, head, base));
  const p2 = thread(codex.login, '![P2 Badge]');
  assert.ok(clear({ ...decision, reviewThreads: page(p2) }, head, base));
  p2.comments.nodes.push({ author: codex, body: '![P1 Badge]' });
  assert.ok(!clear({ ...decision, reviewThreads: page(p2) }, head, base));
});

test('post one commit-pinned approval only after all reads, with no merge API', async () => {
  function fixture({ fresh = pr, last = checks(), comments = [summary()], review = decision, behind = 0 } = {}) {
    const calls = [];
    let get = 0, list = 0;
    const github = {
      rest: {
        pulls: {
          get: async () => ({ data: get++ ? fresh : pr }),
          createReview: async args => {
            calls.push(args);
            return { data: { state: 'APPROVED', commit_id: args.commit_id, user: { login: 'github-actions[bot]' } } };
          },
        },
        repos: { compareCommitsWithBasehead: async () => ({
          data: { merge_base_commit: { sha: base }, ahead_by: 1, behind_by: behind },
        }) },
        checks: { listForRef: async () => ({ data: list++ ? last : checks() }) }, issues: {},
      },
      paginate: async () => comments,
      graphql: async () => ({ repository: { pullRequest: review } }),
    };
    return { github, calls };
  }
  const ok = fixture();
  assert.equal(await evaluate(ok.github, 11, head), 'approved');
  assert.equal(ok.calls.length, 1);
  assert.deepEqual({ ...ok.calls[0], body: undefined }, {
    owner: 'qianhaoq', repo: 'dota2.ai', pull_number: 11, commit_id: head, event: 'APPROVE', body: undefined,
  });
  for (const change of [{ behind: 1 }, { fresh: { ...pr, draft: true } }, { fresh: { ...pr, labels: [{ name: 'no-auto-merge' }] } },
    { fresh: { ...pr, head: { ...pr.head, sha: moved } } }, { last: checks(green.slice(1)) },
    { review: { ...decision, reviewDecision: 'APPROVED' } }, { comments: [] }]) {
    const { github, calls } = fixture(change);
    assert.notEqual(await evaluate(github, 11, head), 'approved');
    assert.equal(calls.length, 0);
  }
});

test('unrelated comments cannot cancel a running PR check and late Antigravity success wakes Auto Merge', () => {
  const workflow = readFileSync(join(__dirname, '../workflows/antigravity-review.yml'), 'utf8');
  const listener = readFileSync(join(__dirname, '../workflows/auto-merge.yml'), 'utf8');
  // Workflow-level cancellation ran even for a skipped @codex review comment on #879.
  assert.doesNotMatch(workflow, /^concurrency:/m);
  const job = workflow.split('\n  antigravity-review:\n')[1].split('\n    steps:')[0];
  assert.match(job, /startsWith\(github\.event\.comment\.body, '\/agy-review'\)/);
  assert.match(job, /^    concurrency:\n      group: .*github\.event\.pull_request\.number.*github\.event\.issue\.number.*inputs\.pr_number/m);
  assert.match(job, /^      cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}$/m);
  assert.match(listener, /^    workflows: .*"Antigravity Code Review"/m);

  const review = { ...green[0], name: 'Antigravity Review (Optional)' };
  for (const conclusion of ['failure', 'cancelled']) {
    assert.equal(checksGreen(checks([...green, { ...review, conclusion }]), head), false);
  }
  assert.equal(checksGreen(checks([...green, { ...review, status: 'in_progress', conclusion: null }]), head), false);
  assert.equal(checksGreen(checks([...green, review]), head), true);
});

test('owner review is opt-in on trusted main with narrow permissions; the original merge evaluator stays in place', () => {
  const text = readFileSync(join(__dirname, '../workflows/auto-merge.yml'), 'utf8');
  const gate = text.split('\n  owner-review:\n')[1].split('\n  auto-merge:\n')[0];
  assert.match(gate, /vars\.AUTO_APPROVE_OWNER_PRS == 'true'/);
  assert.match(gate, /github\.ref == 'refs\/heads\/main'/);
  assert.match(gate, /ref: \$\{\{ github\.sha \}\}/);
  assert.match(gate, /persist-credentials: false/);
  assert.match(gate, /pull-requests: write/);
  assert.match(gate, /group: owner-review-.*pull_requests\[0\]\.number.*inputs\.pr_number/);
  assert.match(gate, /cancel-in-progress: false/);
  assert.doesNotMatch(gate, /secrets\.|contents: write|actions: write|check(s)?: write/);
  assert.match(text, /needs: owner-review/);
  assert.match(text, /uses: qianhaoq\/devflow-gates\/\.github\/workflows\/auto-merge\.yml@[0-9a-f]{40}/);
});

test('owner approval and watchdog leave verified DSH version heads to the dedicated gate', () => {
  const { plan } = require('./pipeline-watchdog.cjs');
  const behind = { labels: [], mergeableState: 'behind', hasToken: true, headSha: head };
  for (const headRef of ['automation/dsh-1.2.3', 'automation/dsh-0.4.0-rc.3']) {
    assert.equal(eligible({ ...pr, head: { ...pr.head, ref: headRef } }, pr.number, head), false);
    assert.deepEqual(plan({ ...behind, headRef }, 0), { actions: [], stuck: [] });
  }
  for (const headRef of ['automation/dsh-command-version', 'feature']) {
    assert.deepEqual(plan({ ...behind, headRef }, 0).actions, [{ type: 'update-branch' }]);
  }
});

test('DSH sync avoids an extra approval job only for an unrelated completion during its build', () => {
  const { deferForBuild } = require('./dsh-command-approval.cjs');
  const other = { eventName: 'workflow_run', payload: { workflow_run: { head_sha: base } } };
  const own = { eventName: 'workflow_run', payload: { workflow_run: { head_sha: head } } };
  const linked = { eventName: 'workflow_run', payload: { workflow_run: { head_sha: base, pull_requests: [{ number: pr.number }] } } };
  for (const name of ['ci / Build & Test', 'e2e']) {
    const snapshot = { headSha: head, checks: { [name]: { status: 'in_progress' } } };
    assert.equal(deferForBuild(pr, other, snapshot), true);
    // The last completion may beat the rollup update. Always let the independent
    // job read fresh checks on that event, scheduled sweeps and manual retries.
    assert.equal(deferForBuild(pr, own, snapshot), false);
    assert.equal(deferForBuild(pr, linked, snapshot), false);
    for (const eventName of ['schedule', 'workflow_dispatch']) {
      assert.equal(deferForBuild(pr, { ...other, eventName }, snapshot), false);
    }
    assert.equal(deferForBuild(pr, { eventName: 'workflow_run', payload: {} }, snapshot), false);
    assert.equal(deferForBuild(pr, other, { ...snapshot, headSha: moved }), false);
    assert.equal(deferForBuild(pr, other, { headSha: head, checks: { [name]: { status: 'completed', conclusion: 'success' } } }), false);
  }
  assert.equal(deferForBuild(pr, other, undefined), false);
  assert.equal(deferForBuild(pr, other, { headSha: head }), false);
  assert.equal(deferForBuild(pr, other, { headSha: head, checks: {} }), false);
  assert.equal(deferForBuild(pr, other, { headSha: head, checks: { 'External PR Guard': { status: 'in_progress' } } }), false);
});

test('DSH sync rechecks the verified tree when GitHub moves the approval to a merge of main', async () => {
  const guard = require('./external-pr-guard.cjs');
  const repo = { owner: owner.login, repo: 'dota2.ai' };
  const sync = { ...pr, head: { ...pr.head, ref: 'automation/dsh-command-version' } };
  const context = { repo, payload: { action: 'synchronize', pull_request: sync } };
  const receipt = sha => '<!-- dsh-command-approval -->\nVerified dsh-v0.2.335 on npm and GitHub. ' +
    'The entire tree at ' + sha + ' matches the commands regenerated from main. Required checks and Codex review passed.';
  const bot = { user: { login: 'github-actions[bot]' }, state: 'APPROVED', commit_id: head, body: receipt(moved) };
  const reviews = [
    { ...bot, id: 1 }, // #922: commit_id followed the branch, but the approved SHA did not.
    { ...bot, id: 2, body: receipt(head) },
    { ...bot, id: 3, user: owner },
    { ...bot, id: 4, state: 'DISMISSED' },
    { ...bot, id: 5, body: 'Unrelated approval' },
    { ...bot, id: 6, body: receipt(head), commit_id: moved },
    { ...bot, id: 7, body: receipt('invalid') },
    { ...bot, id: 8, body: receipt(head).split('The entire tree')[0] },
  ];
  const events = [];
  const pulls = { listReviews: reviews, dismissReview: async args => events.push(args.review_id) };
  const github = { paginate: async rows => rows, rest: {
    pulls, checks: { create: async args => events.push(args.head_sha) },
  } };
  const invoke = () => guard.run({ github, context, core: { info() {} } });
  await invoke();
  assert.deepEqual(events, [1, 6, 7, 8, head]);

  events.length = 0;
  pulls.dismissReview = async () => { throw new Error('dismissal failed'); };
  await assert.rejects(invoke(), /dismissal failed/);
  assert.deepEqual(events, []); // No green guard if the old approval could not be retired.
});
