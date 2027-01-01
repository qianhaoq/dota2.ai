'use strict';

// Runs from main in Auto Merge, using only GitHub metadata. This module never
// loads a PR checkout, uses the owner's PAT, resolves threads or merges a PR.
const OWNER = 'qianhaoq';
const OWNER_ID = 12046046;
const REPO = 'dota2.ai';
const FULL_NAME = OWNER + '/' + REPO;
const REPO_ID = 1146738854;
const CODEX = 'chatgpt-codex-connector[bot]';
const REQUIRED = [
  'ci / Build & Test', 'ci / Secret Scan', 'codex / Codex Review Gate',
  'e2e', 'External PR Guard',
];
const sha = (s) => typeof s === 'string' && /^[0-9a-f]{40}$/.test(s);
const local = (repo) => repo?.id === REPO_ID && repo.full_name === FULL_NAME;
const owner = (user) => user?.id === OWNER_ID && user.login === OWNER && user.type === 'User';

// No sweeps. A run for an older commit or a fork never approves another PR.
function target(context) {
  const e = context.payload;
  if (context.ref !== 'refs/heads/main' || !local(e.repository) || !owner(e.repository.owner)) return;
  if (context.eventName === 'workflow_dispatch') {
    const id = e.inputs?.pr_number;
    if (/^[1-9][0-9]{0,8}$/.test(id)) return { number: Number(id) };
    return;
  }
  const run = e.workflow_run;
  // Removing a hold can finish after every PR workflow. The trusted
  // Codex gate evaluates that label event via pull_request_target.
  const codexGate = run?.event === 'pull_request_target' && run.name === 'Codex Review Gate' &&
    run.path === '.github/workflows/codex-gate.yml';
  if (context.eventName !== 'workflow_run' || !(run?.event === 'pull_request' || codexGate) ||
      run.conclusion !== 'success' || !local(run.head_repository) || !sha(run.head_sha) ||
      run.pull_requests?.length !== 1) return;
  const pr = run.pull_requests[0];
  const head = pr?.head?.sha;
  if (!sha(head) || !Number.isSafeInteger(pr.number) || pr.number < 1) return;
  // A pull_request_target run can identify the trusted base revision.
  // Always use the linked PR head for the live checks and the approval.
  const onMain = codexGate && pr.base?.ref === 'main' && pr.base.repo?.id === REPO_ID &&
    pr.head.repo?.id === REPO_ID && run.head_sha === pr.base.sha;
  if (run.head_sha !== head && !onMain) return;
  return { number: pr.number, head };
}

function eligible(pr, number, head) {
  return pr.number === number && pr.state === 'open' && pr.draft === false && pr.merged === false &&
    owner(pr.user) && local(pr.head?.repo) && local(pr.base?.repo) && pr.base.ref === 'main' &&
    sha(pr.head.sha) && (!head || pr.head.sha === head) && sha(pr.base.sha) &&
    pr.head.ref && !pr.head.ref.startsWith('automation/dsh-') &&
    pr.mergeable === true && pr.mergeable_state === 'blocked' &&
    Array.isArray(pr.labels) && !pr.labels.some(l => ['no-auto-merge', 'skip-codex-gate'].includes(l.name));
}

function checksGreen(data, head) {
  const runs = data.check_runs;
  if (!Array.isArray(runs) || runs.length !== data.total_count) return false;
  const needed = new Set(REQUIRED);
  for (const c of runs) {
    if (c.head_sha !== head || c.status !== 'completed') return false;
    if (REQUIRED.includes(c.name) || c.name === 'dsh / DSH compatibility') {
      if (c.conclusion !== 'success' || c.app?.slug !== 'github-actions' || c.app.id !== 15368) return false;
      needed.delete(c.name);
    } else if (!['success', 'skipped', 'neutral'].includes(c.conclusion)) return false;
  }
  return needed.size === 0;
}

function reviewed(comments, head, threads = []) {
  const summaries = comments.filter(c => c.user?.id === 199175422 && c.user.login === CODEX &&
    c.user.type === 'Bot' && c.body?.startsWith('<!-- codex-pull-request-review-summary -->'));
  if (summaries.length !== 1) return false;
  const match = summaries[0].body.match(/<!-- codex-review-state:v1 (\{[^\n]+\}) -->/);
  if (!match) return false;
  try {
    const r = JSON.parse(match[1]).code_review;
    return r?.commit_sha === head && r.status === 'completed' &&
      typeof r.has_any_findings === 'boolean' &&
      (r.has_unresolved_findings === false || (r.has_any_findings === true &&
        r.has_unresolved_findings === true && threads.some(t => t.isResolved === false)));
  } catch { return false; }
}

const REVIEW_STATE = `query($owner:String!, $repo:String!, $number:Int!) {
  repository(owner:$owner,name:$repo) {
    pullRequest(number:$number) {
      state isDraft headRefOid baseRefOid reviewDecision
      latestReviews(first:100) { pageInfo { hasNextPage } nodes { state } }
      reviewThreads(first:100) {
        pageInfo { hasNextPage }
        nodes { isResolved comments(first:20) { pageInfo { hasNextPage } nodes { author { login } body } } }
      }
    }
  }
}`;

function clear(state, head, base) {
  if (state?.state !== 'OPEN' || state.isDraft !== false || state.headRefOid !== head ||
      state.baseRefOid !== base || state.reviewDecision !== 'REVIEW_REQUIRED') return false;
  const { latestReviews: reviews, reviewThreads: threads } = state;
  return reviews?.pageInfo?.hasNextPage === false && threads?.pageInfo?.hasNextPage === false &&
    reviews.nodes.every(r => r.state !== 'CHANGES_REQUESTED') &&
    threads.nodes.every(t => {
      if (t.isResolved === true) return true;
      // The required Codex Gate also checks for subsequent escalations.
      const first = t.comments?.nodes?.[0];
      return t.isResolved === false && t.comments?.pageInfo?.hasNextPage === false &&
        [CODEX, 'chatgpt-codex-connector'].includes(first?.author?.login) &&
        /!\[P2 Badge\]/.test(first.body) && t.comments.nodes.every(c => !/!\[P[01] Badge\]/.test(c.body));
    });
}

async function evaluate(github, number, expectedHead) {
  const repo = { owner: OWNER, repo: REPO };
  const args = { ...repo, pull_number: number };
  const read = async () => (await github.rest.pulls.get(args)).data;
  const pr = await read();
  if (!eligible(pr, number, expectedHead)) return 'ineligible';
  const ref = pr.head.sha;
  const base = pr.base.sha;
  const checks = async () => checksGreen((await github.rest.checks.listForRef({
    ...repo, ref, filter: 'latest', per_page: 100,
  })).data, ref);
  if (!await checks()) return 'checks';
  const comments = await github.paginate(github.rest.issues.listComments, { ...repo, issue_number: number, per_page: 100 });
  const state = await github.graphql(REVIEW_STATE, { ...repo, number });
  const pull = state.repository?.pullRequest;
  if (!clear(pull, ref, base)) return 'review decision or threads';
  if (!reviewed(comments, ref, pull.reviewThreads.nodes)) return 'independent review';
  const { data: diff } = await github.rest.repos.compareCommitsWithBasehead({
    ...repo, basehead: base + '...' + ref, per_page: 1,
  });
  if (diff.merge_base_commit?.sha !== base || diff.behind_by !== 0 || !(diff.ahead_by > 0)) return 'stale base';
  if (!await checks()) return 'checks changed';
  const fresh = await read();
  if (!eligible(fresh, number, ref) || fresh.base.sha !== base) return 'PR changed';
  const { data } = await github.rest.pulls.createReview({
    ...args, commit_id: ref, event: 'APPROVE',
    body: "Automated approval for the repository owner's PR at " + ref +
      '. Independent Codex review completed, required checks succeeded, and no blocking review was found. ' +
      'This is a GitHub Actions review. Branch protection and Auto Merge still apply.',
  });
  if (data.state !== 'APPROVED' || data.commit_id !== ref || data.user?.login !== 'github-actions[bot]') {
    throw new Error('Unexpected approval response');
  }
  return 'approved';
}

async function run({ context, github, core }) {
  const item = target(context);
  if (!item) return core.info('No individual owner PR to evaluate.');
  const result = await evaluate(github, item.number, item.head);
  core.info('Owner approval for #' + item.number + ' · ' + result);
}

module.exports = { run, target, evaluate, eligible, checksGreen, reviewed, clear, REQUIRED };
