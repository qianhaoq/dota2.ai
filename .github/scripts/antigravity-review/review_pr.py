#!/usr/bin/env python3
"""Entrypoint for the Antigravity SDK GitHub Actions PR review workflow."""

from __future__ import annotations

import asyncio
import dataclasses
import os
import pathlib
import sys
from typing import Any, Awaitable, Callable, Mapping

# Ensure sibling modules resolve cleanly when executed directly via `python3 .../review_pr.py`.
_SCRIPT_DIR = pathlib.Path(__file__).resolve().parent
if str(_SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(_SCRIPT_DIR))

from diff_utils import parse_diff_patch, parse_review_command, parse_severity_allowlist
from formatting import (
    SUMMARY_MARKER,
    extract_existing_fingerprints,
    format_summary_comment,
    normalize_findings,
    partition_findings,
)
from github_api import GitHubApiError, GitHubClient, PullRequestFile, PullRequestInfo
from review_agent import (
    AgentReviewOutput,
    AntigravityPaymentRequired,
    AuthSpec,
    resolve_auth_spec,
    run_sdk_review,
    scrub_sensitive_env,
)

AgentRunner = Callable[..., Awaitable[AgentReviewOutput]]


@dataclasses.dataclass(frozen=True)
class RunOutcome:
    """Result summary for testing and exit-code handling."""

    status: str
    inline_posted: int = 0
    summary_only: int = 0
    p0_count: int = 0
    p1_count: int = 0
    p2_count: int = 0
    summary_markdown: str = ""


def _write_step_summary(step_summary_path: str | None, markdown: str) -> None:
    if not step_summary_path:
        return
    try:
        with open(step_summary_path, "a", encoding="utf-8") as fh:
            fh.write(markdown.rstrip() + "\n\n")
    except OSError as err:
        print(f"Warning: failed to write GITHUB_STEP_SUMMARY: {err}", file=sys.stderr)


def _truthy(value: str | None) -> bool:
    return (value or "").strip().lower() in ("1", "true", "yes", "on")


async def execute_review(
    env: Mapping[str, str],
    *,
    client_factory: Callable[[str, str], GitHubClient] = GitHubClient,
    agent_runner: AgentRunner = run_sdk_review,
    environ_to_scrub: Any = None,
    trusted_root: pathlib.Path | None = None,
) -> RunOutcome:
    """Orchestrate a complete PR review: validate -> inspect -> run SDK -> post inline & summary."""
    step_summary_path = env.get("GITHUB_STEP_SUMMARY")
    repo = (env.get("GITHUB_REPOSITORY") or "").strip()
    token = (env.get("GITHUB_TOKEN") or "").strip()
    trigger_source = (env.get("TRIGGER_SOURCE") or env.get("GITHUB_EVENT_NAME") or "manual").strip()
    dry_run = _truthy(env.get("DRY_RUN"))
    fail_on_blocking = _truthy(env.get("FAIL_ON_BLOCKING"))
    deep = _truthy(env.get("DEEP_MODE"))
    model_override = (env.get("MODEL_OVERRIDE") or env.get("ANTIGRAVITY_REVIEW_MODEL") or "").strip() or None
    inline_severities = parse_severity_allowlist(env.get("ANTIGRAVITY_INLINE_SEVERITIES"), ("P0", "P1"))

    raw_comment_id = (env.get("COMMENT_ID") or "").strip()
    comment_id = int(raw_comment_id) if raw_comment_id.isdigit() else None

    # Validate maintainer comment command if triggered by issue_comment.
    if trigger_source == "issue_comment":
        parsed_cmd = parse_review_command(env.get("COMMENT_BODY"))
        if not parsed_cmd.matched:
            msg = "Skipped: comment did not start with `/agy-review`."
            _write_step_summary(step_summary_path, f"## Antigravity Code Review — Skipped\n\n{msg}")
            return RunOutcome(status="skipped")
        if parsed_cmd.error:
            msg = f"Invalid `/agy-review` command: {parsed_cmd.error}"
            _write_step_summary(step_summary_path, f"## Antigravity Code Review — Invalid Command\n\n{msg}")
            if repo and token and comment_id and not dry_run:
                try:
                    client_factory(repo, token).create_comment_reaction(comment_id, "confused")
                except GitHubApiError:
                    pass
            return RunOutcome(status="invalid_command", summary_markdown=msg)
        deep = deep or parsed_cmd.deep
        if parsed_cmd.model:
            model_override = parsed_cmd.model

    auth_spec = resolve_auth_spec(env)
    if auth_spec is None:
        notice = (
            "## Antigravity Code Review — Skipped\n\n"
            "No Antigravity credentials configured (`GEMINI_API_KEY`, `VERTEX_API_KEY`, or "
            "`GCP_VERTEX_PROJECT` + GCP Workload Identity / `GCP_VERTEX_SA_KEY`). "
            "This check is optional and skipped cleanly."
        )
        _write_step_summary(step_summary_path, notice)
        print("Antigravity credentials not configured; skipping cleanly.", file=sys.stderr)
        return RunOutcome(status="skipped_no_credentials", summary_markdown=notice)

    raw_pr_number = (env.get("PR_NUMBER") or "").strip()
    if not raw_pr_number.isdigit():
        raise ValueError(f"Expected numeric PR_NUMBER, got {raw_pr_number!r}")
    pr_number = int(raw_pr_number)

    if not repo or not token:
        raise ValueError("GITHUB_REPOSITORY and GITHUB_TOKEN are required.")

    client = client_factory(repo, token)

    # Defense in depth: remove tokens & API keys from os.environ before spawning localharness.
    if environ_to_scrub is not None:
        scrub_sensitive_env(environ_to_scrub)

    pr = client.get_pull_request(pr_number)
    if pr.state.lower() != "open":
        notice = f"## Antigravity Code Review — Skipped\n\nPR #{pr.number} is `{pr.state}`."
        _write_step_summary(step_summary_path, notice)
        return RunOutcome(status="skipped_closed", summary_markdown=notice)

    # Defense in depth: never auto-review external fork PRs from a pull_request trigger.
    if trigger_source == "pull_request" and pr.is_fork:
        notice = (
            f"## Antigravity Code Review — Skipped\n\n"
            f"PR #{pr.number} is from an external fork (`{pr.head_repo}`). "
            "A maintainer can trigger review by commenting `/agy-review`."
        )
        _write_step_summary(step_summary_path, notice)
        return RunOutcome(status="skipped_fork", summary_markdown=notice)

    files = client.list_pr_files(pr.number)
    if not files:
        notice = f"## Antigravity Code Review — Skipped\n\nPR #{pr.number} has no changed files."
        _write_step_summary(step_summary_path, notice)
        return RunOutcome(status="skipped_empty", summary_markdown=notice)

    if comment_id and not dry_run:
        try:
            client.create_comment_reaction(comment_id, "eyes")
        except GitHubApiError as err:
            print(f"Warning: could not add eyes reaction: {err}", file=sys.stderr)

    diff_maps = {f.filename: parse_diff_patch(f.patch) for f in files}
    effective_root = trusted_root or pathlib.Path(env.get("GITHUB_WORKSPACE") or ".").resolve()

    try:
        agent_output = await agent_runner(
            client=client,
            pr=pr,
            files=files,
            diff_maps=diff_maps,
            auth_spec=auth_spec,
            model_override=model_override,
            deep=deep,
            trusted_root=effective_root,
        )
    except AntigravityPaymentRequired:
        # Match the owner approval scope against live GitHub metadata and
        # this event's head. Never downgrade a required or manual review.
        if not (
            trigger_source == "pull_request" and not dry_run and not fail_on_blocking
            and pr.number == pr_number and not pr.draft and pr.base_ref == "main"
            and pr.author == "qianhaoq" and pr.author_id == 12046046 and pr.author_type == "User"
            and repo == pr.head_repo == pr.base_repo == "qianhaoq/dota2.ai"
            and pr.head_repo_id == pr.base_repo_id == 1146738854
            and pr.head_ref and not pr.head_ref.startswith("automation/dsh-")
            and pr.head_sha and pr.head_sha == env.get("PR_HEAD_SHA")
        ):
            raise
        warning = (
            "Optional Antigravity service unavailable (HTTP 402, payment required). "
            "No review was produced. Required CI and independent Codex review still apply."
        )
        print(f"::warning title=Antigravity unavailable::{warning}")
        notice = f"## Antigravity Code Review — Unavailable\n\nPR #{pr.number} · `{pr.head_sha[:10]}`\n\n{warning}"
        _write_step_summary(step_summary_path, notice)
        return RunOutcome(status="unavailable_402", summary_markdown=notice)

    findings = normalize_findings(agent_output.findings)
    existing_fingerprints: set[str] = set()
    if not dry_run:
        try:
            existing_fingerprints = extract_existing_fingerprints(client.list_review_comments(pr.number))
        except GitHubApiError as err:
            print(f"Warning: failed to read existing review comments for dedupe: {err}", file=sys.stderr)

    placement = partition_findings(
        findings,
        diff_maps,
        inline_severities=inline_severities,
        existing_fingerprints=existing_fingerprints,
    )

    inline_posted = 0
    summary_only = list(placement.summary_findings)

    if placement.inline_comments and not dry_run:
        review_intro = (
            f"Antigravity Code Review (`{agent_output.model_name}`) found "
            f"{len(placement.inline_comments)} inline finding(s) on `{pr.head_sha[:10]}`."
        )
        try:
            client.create_pull_review(
                pr.number,
                pr.head_sha,
                review_intro,
                placement.inline_comments,
            )
            inline_posted = len(placement.inline_comments)
        except GitHubApiError as err:
            if err.status == 422:
                # Fall back gracefully so review findings are never lost on a stale hunk edge case.
                print(
                    f"Warning: inline review rejected with HTTP 422 ({err}); moving findings to summary.",
                    file=sys.stderr,
                )
                for f in placement.inline_findings:
                    if f not in summary_only:
                        summary_only.append(f)
            else:
                raise
    elif placement.inline_comments and dry_run:
        inline_posted = len(placement.inline_comments)

    trigger_label = f"/agy-review{' --deep' if deep else ''}" if trigger_source == "issue_comment" else trigger_source
    summary_md = format_summary_comment(
        commit_sha=pr.head_sha,
        summary=agent_output.summary,
        findings=findings,
        summary_only_findings=summary_only,
        inline_posted_count=inline_posted,
        skipped_duplicates=placement.skipped_duplicates,
        trigger_source=trigger_label,
        model_name=agent_output.model_name,
        auth_label=auth_spec.label,
        stop_reason=agent_output.stop_reason,
        total_tokens=agent_output.total_tokens,
    )

    if not dry_run:
        client.upsert_summary_comment(pr.number, SUMMARY_MARKER, summary_md)
        if comment_id:
            try:
                client.create_comment_reaction(comment_id, "+1")
            except GitHubApiError as err:
                print(f"Warning: could not add +1 reaction: {err}", file=sys.stderr)
    else:
        print(summary_md)

    _write_step_summary(step_summary_path, summary_md)

    p0_count = sum(1 for f in findings if f.severity == "P0")
    p1_count = sum(1 for f in findings if f.severity == "P1")
    p2_count = sum(1 for f in findings if f.severity == "P2")

    status = "blocking_findings" if (fail_on_blocking and (p0_count + p1_count > 0)) else "completed"
    return RunOutcome(
        status=status,
        inline_posted=inline_posted,
        summary_only=len(summary_only),
        p0_count=p0_count,
        p1_count=p1_count,
        p2_count=p2_count,
        summary_markdown=summary_md,
    )


def main() -> int:
    try:
        outcome = asyncio.run(
            execute_review(
                dict(os.environ),
                environ_to_scrub=os.environ,
            )
        )
    except Exception as err:
        print(f"Antigravity Code Review failed: {err}", file=sys.stderr)
        return 1

    if outcome.status == "blocking_findings":
        print(
            f"Failing because FAIL_ON_BLOCKING=true and review found "
            f"{outcome.p0_count} P0, {outcome.p1_count} P1 finding(s).",
            file=sys.stderr,
        )
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
