import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(__dirname, '../..');
const workflowPath = join(root, '.github/workflows/antigravity-review.yml');
const agentPath = join(root, '.github/scripts/antigravity-review/review_agent.py');

describe('Antigravity Code Review workflow security & contract', () => {
  const workflow = readFileSync(workflowPath, 'utf8');
  const agentCode = readFileSync(agentPath, 'utf8');

  it('auto-triggers only for non-draft same-repo PRs and gates external fork PRs behind maintainer /agy-review comments', () => {
    expect(workflow).toContain("github.event_name == 'pull_request'");
    expect(workflow).toContain('github.event.pull_request.draft == false');
    expect(workflow).toContain('github.event.pull_request.head.repo.full_name == github.repository');

    expect(workflow).toContain("github.event_name == 'issue_comment'");
    expect(workflow).toContain('github.event.issue.pull_request');
    expect(workflow).toContain('contains(fromJSON(\'["OWNER","MEMBER","COLLABORATOR"]\'), github.event.comment.author_association)');
    expect(workflow).toContain("startsWith(github.event.comment.body, '/agy-review')");
  });

  it('checks out only the trusted default branch on issue_comment with persist-credentials disabled', () => {
    expect(workflow).toContain("ref: ${{ github.event_name == 'issue_comment' && github.event.repository.default_branch || github.sha }}");
    expect(workflow).toContain('persist-credentials: false');
    expect(workflow).toContain('sparse-checkout:');
  });

  it('never exposes secrets in job-level env and never interpolates untrusted comment/PR strings inside run blocks', () => {
    const jobHeader = workflow.slice(workflow.indexOf('jobs:'), workflow.indexOf('    steps:'));
    expect(jobHeader).not.toMatch(/^\s+env:/m);
    expect(jobHeader).not.toContain('GEMINI_API_KEY');
    expect(jobHeader).not.toContain('VERTEX_API_KEY');
    expect(jobHeader).not.toContain('GCP_VERTEX_SA_KEY');

    // Every `run:` block must read untrusted values via env vars, never via `${{ ... }}` interpolation.
    const runBlocks = [...workflow.matchAll(/run:\s*\|([\s\S]*?)(?=\n\s+-\s|\n\s*$|$)/g)].map((m) => m[1]);
    for (const block of runBlocks) {
      expect(block).not.toMatch(/\$\{\{.*(?:comment\.body|pull_request\.title|pull_request\.body|head_ref|inputs\.)/);
    }
  });

  it('supports dual auth (GEMINI_API_KEY and GCP Vertex AI ADC) with graceful skip', () => {
    expect(workflow).toContain('secrets.GEMINI_API_KEY');
    expect(workflow).toContain('secrets.VERTEX_API_KEY');
    expect(workflow).toContain('google-github-actions/auth@v2');
    expect(workflow).toContain('GCP_WIF_PROVIDER');
    expect(workflow).toContain('secrets.GCP_VERTEX_SA_KEY');
    expect(workflow).toContain("steps.guard.outputs.should_run != 'true'");
  });

  it('enforces zero-shell, zero-filesystem read-only SDK policy in review_agent.py', () => {
    expect(agentCode).toContain('enabled_tools=BuiltinTools.none()');
    expect(agentCode).toContain('enable_subagents=False');
    expect(agentCode).toContain('policy.deny_all()');
    expect(agentCode).toContain('policy.allow(BuiltinTools.FINISH.value)');
    expect(agentCode).not.toMatch(/policy\.allow\([^)]*(?:RUN_COMMAND|run_command|VIEW_FILE|view_file|EDIT_FILE|edit_file|CREATE_FILE|create_file)/);
  });

  it('passes all Python stdlib unit tests in .github/scripts/antigravity-review', () => {
    const out = execFileSync(
      'python3',
      ['-B', '-m', 'unittest', 'discover', '-s', '.github/scripts/antigravity-review', '-v'],
      { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    );
    expect(out).toBeTypeOf('string');
  });
});
