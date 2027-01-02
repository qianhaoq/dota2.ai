// Run only from a disposable checkout of protected main. Never fetch, check out
// or execute the proposed head. The release producer uses the owner's PAT;
// this independent reviewer uses the Actions bot after CI and Codex.
const { execFileSync } = require('node:child_process');
const { readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { DEFAULTS, hasCodexReview } = require('./pipeline-watchdog.cjs');

// Reserved for the release pipeline and excluded from generic owner approvals.
const BRANCH = 'automation/dsh-command-version';
const RECEIPT = '<!-- dsh-command-approval -->';

function candidate(pr, { owner, repo }) {
  return pr.state === 'open' && pr.draft === false && pr.user?.login === owner &&
    pr.user.type === 'User' && pr.user.id === pr.base.repo?.owner?.id &&
    pr.base.ref === 'main' && pr.head.ref === BRANCH && pr.head.repo?.id === pr.base.repo?.id &&
    [pr.base, pr.head].every(side => side.repo?.full_name === owner + '/' + repo) &&
    !pr.labels.some(l => [DEFAULTS.holdLabel, 'skip-codex-gate'].includes(l.name.toLowerCase()));
}

// Scheduling hint only (#928). CI and E2E each wake the watchdog when done.
// Never suppress that head's own completion, even if the rollup is stale.
// The separate approval job must still fetch and validate everything afresh.
function deferForBuild(pr, context, snapshot) {
  const source = context.payload?.workflow_run;
  if (context.eventName !== 'workflow_run' || !source?.head_sha || source.head_sha === pr.head.sha) return false;
  if (source.pull_requests?.some(p => p.number === pr.number)) return false;
  if (!snapshot || snapshot.headSha !== pr.head.sha) return false;
  return ['ci / Build & Test', 'e2e'].some(name => snapshot.checks?.[name]?.status === 'in_progress');
}

async function checksPassed(github, repo, number, sha) {
  const runs = await github.paginate(github.rest.checks.listForRef,
    { ...repo, ref: sha, filter: 'all', per_page: 100 });
  if (!DEFAULTS.required.every(name => {
    const latest = runs.filter(r => r.name === name).sort((a, b) => b.id - a.id)[0];
    return latest?.head_sha === sha && latest.app?.slug === 'github-actions' && latest.app.id === 15368 &&
      latest.status === 'completed' && latest.conclusion === 'success';
  })) return false;

  const comments = await github.paginate(github.rest.issues.listComments,
    { ...repo, issue_number: number, per_page: 100 });
  const codex = comments.filter(c => c.user?.type === 'Bot' && c.user.id === 199175422);
  return hasCodexReview(codex.map(c => ({ login: c.user.login, body: c.body || '' })), sha, DEFAULTS);
}

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

async function expectedTree(cwd, version) {
  // Refuse any pre-existing staged or tracked edits, including a mode change.
  git(cwd, 'diff', '--quiet', 'HEAD', '--');
  const { PIN_FILES, renderCommandPins } = await import('../../packages/dsh/scripts/commandPins.mjs');
  for (const file of PIN_FILES) {
    const path = join(cwd, file);
    writeFileSync(path, renderCommandPins(file, readFileSync(path, 'utf8'), version));
  }
  git(cwd, 'add', '--', ...PIN_FILES);
  return git(cwd, 'write-tree');
}

// Branch protection does not dismiss stale approvals. Retire only our own
// receipt before the guard marks a replacement head ready for Auto Merge.
async function dismissStale(github, repo, pr) {
  if (pr.head.ref !== BRANCH || pr.head.repo?.full_name !== repo.owner + '/' + repo.repo) return;
  const args = { ...repo, pull_number: pr.number };
  const reviews = await github.paginate(github.rest.pulls.listReviews, { ...args, per_page: 100 });
  for (const r of reviews) {
    if (r.user?.login !== 'github-actions[bot]' || r.state !== 'APPROVED' || !r.body?.startsWith(RECEIPT)) continue;
    // After an update from main, GitHub can report the new head as commit_id
    // even though the bot verified the previous head (#922). Check both.
    const receipt = r.body.slice(RECEIPT.length).trim();
    const verified = receipt.match(/\bThe entire tree at ([0-9a-f]{40}) matches\b/)?.[1];
    if (pr.base.ref !== 'main' || r.commit_id !== pr.head.sha ||
        (receipt && verified !== pr.head.sha)) {
      await github.rest.pulls.dismissReview({ ...args, review_id: r.id, message: 'DSH command sync changed. Rechecking the new revision.' });
    }
  }
}

// Leave the full severity policy to Auto Merge. For a bot approval, allow
// only resolved threads or explicit Codex P2s. Never infer safety from a
// partial thread list.
function reviewReady(review, sha) {
  const { latestReviews, reviewThreads: threads } = review;
  if (latestReviews.pageInfo.hasNextPage || latestReviews.nodes.some(r => r.state === 'CHANGES_REQUESTED')) return false;
  if (review.headRefOid !== sha || review.reviewDecision !== 'REVIEW_REQUIRED' || threads.pageInfo.hasNextPage) return false;
  return threads.nodes.every(t => {
    if (t.isResolved) return true;
    const [first] = t.comments.nodes;
    return !t.comments.pageInfo.hasNextPage && first?.author?.login?.replace(/\[bot\]$/, '') === DEFAULTS.codexLogin &&
      /(?:badge\/|\[|\*\*|^)P2\b/i.test(first.body.slice(0, 600)) &&
      !t.comments.nodes.some(c => /\bP[01]\b/i.test(c.body));
  });
}

async function run({ github, context, core, number }, { cwd = process.cwd(), readVersion } = {}) {
  const repo = context.repo;
  const args = { ...repo, pull_number: number };
  const get = async () => (await github.rest.pulls.get(args)).data;
  const pr = await get();
  const sha = pr.head.sha;
  const base = git(cwd, 'rev-parse', 'HEAD');
  const matches = p => candidate(p, repo) && p.head.sha === sha && p.base.sha === base && p.mergeable_state !== 'behind';
  if (!matches(pr)) return core.info('Not a current DSH command PR');
  if (!await checksPassed(github, repo, number, sha)) return core.info('Waiting for checks and a Codex review of ' + sha);

  const { publishedDshVersion, newerDshVersion, DSH_PLUGIN_VERSION } = await import('../../lib/dshRelease.js');
  const version = await (readVersion || publishedDshVersion)();
  if (!newerDshVersion(version, DSH_PLUGIN_VERSION)) return core.info('No newer stable npm release');
  const tag = 'dsh-v' + version;
  const { data: release } = await github.rest.repos.getReleaseByTag({ ...repo, tag });
  if (release.tag_name !== tag || release.draft !== false || release.prerelease !== false || !release.published_at) return core.info('Waiting for ' + tag);
  const { data: commit } = await github.rest.git.getCommit({ ...repo, commit_sha: sha });
  if (commit.tree.sha !== await expectedTree(cwd, version)) {
    return core.warning('Refusing to approve #' + number + ': tree differs from generated pins for ' + tag);
  }

  // Re-read holds, base and head immediately before writing. Auto Merge owns
  // the final thread/severity check, required checks and SHA-pinned squash.
  const { repository } = await github.graphql(`query($owner:String!, $repo:String!, $number:Int!) {
    repository(owner:$owner,name:$repo) { pullRequest(number:$number) {
      headRefOid reviewDecision
      latestReviews(first:100) { pageInfo { hasNextPage } nodes { state } }
      reviewThreads(first:100) { pageInfo { hasNextPage } nodes {
        isResolved comments(first:100) { pageInfo { hasNextPage } nodes { author { login } body } }
      } }
    } }
  }`, { ...repo, number });
  const review = repository.pullRequest;
  if (!reviewReady(review, sha) || !await checksPassed(github, repo, number, sha) || !matches(await get())) {
    return core.info('PR changed, already approved, or review blocked');
  }
  const { data: approval } = await github.rest.pulls.createReview({
    ...args, commit_id: sha, event: 'APPROVE',
    body: RECEIPT + '\nVerified ' + tag + ' on npm and GitHub. The entire tree at ' + sha +
      ' matches the commands regenerated from main. Required checks and Codex review passed.',
  });
  const after = await get();
  if (!matches(after)) {
    if (after.state === 'open') {
      await github.rest.pulls.dismissReview({ ...args, review_id: approval.id, message: 'DSH sync changed during approval. Rechecking.' });
    }
    return;
  }
  // A GITHUB_TOKEN review need not emit a review event. Request just this PR.
  await github.rest.actions.createWorkflowDispatch({
    ...repo, workflow_id: 'auto-merge.yml', ref: 'main', inputs: { pr_number: String(number) },
  });
  core.info('Approved generated commands for ' + tag + ' at ' + sha + ' and requested Auto Merge for #' + number);
}

module.exports = { candidate, deferForBuild, checksPassed, reviewReady, dismissStale, run };
