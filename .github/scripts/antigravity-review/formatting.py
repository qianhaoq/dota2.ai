"""Markdown formatting, severity placement, and deduplication for Antigravity PR reviews."""

from __future__ import annotations

import dataclasses
import hashlib
import json
from typing import Any, Iterable, Sequence

from diff_utils import DiffLineMap, resolve_inline_anchor

SUMMARY_MARKER = "<!-- antigravity-review-summary:v1 -->"
INLINE_MARKER_PREFIX = "<!-- antigravity-finding:"

SEVERITY_RANK = {"P0": 0, "P1": 1, "P2": 2}
SEVERITY_ICON = {"P0": "🔴", "P1": "🟠", "P2": "🟡"}


@dataclasses.dataclass(frozen=True)
class NormalizedFinding:
    """Validated, normalized finding ready for inline posting or summary rendering."""

    severity: str
    path: str
    line: int | None
    start_line: int | None
    category: str
    title: str
    body: str
    suggestion: str = ""

    @property
    def fingerprint(self) -> str:
        raw = f"{self.severity}|{self.path}|{self.line or 0}|{self.title.strip().lower()}"
        return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:12]


@dataclasses.dataclass(frozen=True)
class ReviewPlacement:
    """Partitioned findings ready to publish as inline review comments vs. summary entries."""

    inline_comments: list[dict[str, Any]]
    inline_findings: list[NormalizedFinding]
    summary_findings: list[NormalizedFinding]
    skipped_duplicates: int


def normalize_findings(raw_findings: Sequence[dict[str, Any]]) -> list[NormalizedFinding]:
    """Normalize and sort findings by severity (P0 -> P1 -> P2), path, and line."""
    normalized: list[NormalizedFinding] = []
    seen_keys: set[tuple[str, str, int | None, str]] = set()
    for item in raw_findings:
        severity = str(item.get("severity") or "P2").strip().upper()
        if severity not in SEVERITY_RANK:
            severity = "P2"
        path = str(item.get("path") or "").strip()
        title = str(item.get("title") or "").strip()
        body = str(item.get("body") or "").strip()
        if not title or not body:
            continue

        raw_line = item.get("line")
        line = int(raw_line) if isinstance(raw_line, int) and raw_line > 0 else None
        raw_start = item.get("start_line")
        start_line = int(raw_start) if isinstance(raw_start, int) and raw_start > 0 else None
        category = str(item.get("category") or "correctness").strip()
        suggestion = str(item.get("suggestion") or "").strip()

        dedupe_key = (severity, path, line, title.lower())
        if dedupe_key in seen_keys:
            continue
        seen_keys.add(dedupe_key)

        normalized.append(
            NormalizedFinding(
                severity=severity,
                path=path,
                line=line,
                start_line=start_line,
                category=category,
                title=title,
                body=body,
                suggestion=suggestion,
            )
        )

    normalized.sort(
        key=lambda f: (SEVERITY_RANK.get(f.severity, 9), f.path, f.line or 0, f.title.lower())
    )
    return normalized


def format_inline_comment_body(finding: NormalizedFinding) -> str:
    """Format a single inline PR review comment with explicit P0/P1/P2 marker."""
    icon = SEVERITY_ICON.get(finding.severity, "⚪")
    lines = [
        f"{INLINE_MARKER_PREFIX}{finding.fingerprint} -->",
        f"{icon} **[{finding.severity}] {finding.title}** (`{finding.category}`)",
        "",
        finding.body,
    ]
    if finding.suggestion:
        lines.extend(["", "**Suggested fix:**", finding.suggestion])
    return "\n".join(lines)


def extract_existing_fingerprints(review_comments: Iterable[dict[str, Any]]) -> set[str]:
    """Collect fingerprints of previously posted Antigravity inline comments to prevent duplicates."""
    found: set[str] = set()
    for comment in review_comments:
        body = str(comment.get("body") or "")
        start = body.find(INLINE_MARKER_PREFIX)
        if start < 0:
            continue
        rest = body[start + len(INLINE_MARKER_PREFIX) :]
        end = rest.find("-->")
        if end < 0:
            continue
        fp = rest[:end].strip()
        if fp:
            found.add(fp)
    return found


def partition_findings(
    findings: Sequence[NormalizedFinding],
    diff_maps: dict[str, DiffLineMap],
    *,
    inline_severities: frozenset[str],
    existing_fingerprints: set[str] | None = None,
    max_inline_comments: int = 20,
) -> ReviewPlacement:
    """Split findings into GitHub-valid inline review comments and summary-only items."""
    existing = existing_fingerprints or set()
    inline_comments: list[dict[str, Any]] = []
    inline_findings: list[NormalizedFinding] = []
    summary_findings: list[NormalizedFinding] = []
    skipped_duplicates = 0

    for finding in findings:
        wants_inline = finding.severity in inline_severities
        anchor = (
            resolve_inline_anchor(diff_maps.get(finding.path), finding.line, finding.start_line)
            if wants_inline and finding.path
            else None
        )
        if anchor is not None and len(inline_comments) < max_inline_comments:
            if finding.fingerprint in existing:
                skipped_duplicates += 1
                continue
            valid_line, valid_start = anchor
            comment_obj: dict[str, Any] = {
                "path": finding.path,
                "line": valid_line,
                "side": "RIGHT",
                "body": format_inline_comment_body(finding),
            }
            if valid_start is not None:
                comment_obj["start_line"] = valid_start
                comment_obj["start_side"] = "RIGHT"
            inline_comments.append(comment_obj)
            inline_findings.append(finding)
        else:
            summary_findings.append(finding)

    return ReviewPlacement(
        inline_comments=inline_comments,
        inline_findings=inline_findings,
        summary_findings=summary_findings,
        skipped_duplicates=skipped_duplicates,
    )


def format_summary_comment(
    *,
    commit_sha: str,
    summary: str,
    findings: Sequence[NormalizedFinding],
    summary_only_findings: Sequence[NormalizedFinding],
    inline_posted_count: int,
    skipped_duplicates: int,
    trigger_source: str,
    model_name: str,
    auth_label: str,
    stop_reason: str = "UNSPECIFIED",
    total_tokens: int | None = None,
) -> str:
    """Render the idempotent Antigravity PR summary comment with machine-readable state header."""
    p0 = sum(1 for f in findings if f.severity == "P0")
    p1 = sum(1 for f in findings if f.severity == "P1")
    p2 = sum(1 for f in findings if f.severity == "P2")

    state_payload = {
        "commit_sha": commit_sha,
        "status": "completed",
        "counts": {"p0": p0, "p1": p1, "p2": p2},
        "inline_posted": inline_posted_count,
        "model": model_name,
        "stop_reason": stop_reason,
    }
    state_json = json.dumps(state_payload, separators=(",", ":"), sort_keys=True)

    status_badge = "✅ No P0/P1 findings" if (p0 + p1 == 0) else f"⚠️ {p0} P0, {p1} P1 finding(s)"
    short_sha = commit_sha[:10] if commit_sha else "unknown"

    lines = [
        SUMMARY_MARKER,
        f"<!-- antigravity-review-state:v1 {state_json} -->",
        f"## Antigravity Review Summary — {status_badge}",
        "",
        "| Commit | Trigger | Model | P0 | P1 | P2 | Inline posted |",
        "| --- | --- | --- | ---: | ---: | ---: | ---: |",
        f"| `{short_sha}` | `{trigger_source}` | `{model_name}` | {p0} | {p1} | {p2} | {inline_posted_count} |",
        "",
    ]

    if summary.strip():
        lines.extend([summary.strip(), ""])

    if not findings:
        lines.append("No actionable issues found in the reviewed diff.")
        lines.append("")

    if summary_only_findings:
        lines.append("### Additional Findings (Summary / Non-blocking)")
        lines.append("")
        for f in summary_only_findings:
            icon = SEVERITY_ICON.get(f.severity, "⚪")
            loc = f"`{f.path}:{f.line}`" if (f.path and f.line) else (f"`{f.path}`" if f.path else "`PR`")
            lines.append(f"- {icon} **[{f.severity}] {f.title}** ({loc}, `{f.category}`)")
            lines.append(f"  {f.body}")
            if f.suggestion:
                lines.append(f"  - *Suggestion:* {f.suggestion}")
        lines.append("")

    meta_parts = [f"Auth: `{auth_label}`", "Mode: read-only SDK (no shell / no PR checkout)"]
    if skipped_duplicates:
        meta_parts.append(f"Skipped duplicate inline threads: {skipped_duplicates}")
    if total_tokens is not None and total_tokens > 0:
        meta_parts.append(f"Tokens: {total_tokens:,}")
    if stop_reason and stop_reason != "UNSPECIFIED":
        meta_parts.append(f"Stop reason: `{stop_reason}`")

    lines.extend(
        [
            "<details>",
            "<summary>About Antigravity Code Review (complementary to Codex Review Gate)</summary>",
            "",
            "- " + " · ".join(meta_parts),
            "- Same-repo PRs are reviewed automatically; external fork PRs are reviewed only when a maintainer comments `/agy-review` (or `/agy-review --deep`).",
            "- `P0`/`P1` findings are posted as inline review threads; `P2` nits stay in this summary by default so they do not block auto-merge.",
            "</details>",
        ]
    )
    return "\n".join(lines)
