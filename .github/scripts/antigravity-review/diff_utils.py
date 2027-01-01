"""Pure stdlib helpers for unified diffs, path safety, secret redaction, and /agy-review commands."""

from __future__ import annotations

import dataclasses
import posixpath
import re
from typing import Iterable

HUNK_HEADER_RE = re.compile(r"^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@")
MODEL_SLUG_RE = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$")

# Sensitive file patterns that the read-only review agent must never inspect.
_BLOCKED_BASENAME_EXACT = frozenset({
    ".env",
    ".npmrc",
    ".pypirc",
    ".netrc",
    "id_rsa",
    "id_ed25519",
    "id_ecdsa",
    "id_dsa",
    "auth.json",
    "credentials.json",
})
_BLOCKED_SUFFIXES = (".pem", ".key", ".p12", ".pfx", ".jks", ".keystore")
_ALLOWED_ENV_EXAMPLES = frozenset({".env.example", ".env.sample", ".env.template"})

_SECRET_PATTERNS: tuple[tuple[re.Pattern[str], str], ...] = (
    (
        re.compile(
            r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----"
        ),
        "[REDACTED_PRIVATE_KEY]",
    ),
    (re.compile(r"\bgithub_pat_[A-Za-z0-9_]{20,}\b"), "[REDACTED_GITHUB_TOKEN]"),
    (re.compile(r"\bgh[pousr]_[A-Za-z0-9]{20,}\b"), "[REDACTED_GITHUB_TOKEN]"),
    (re.compile(r"\bAIza[0-9A-Za-z_-]{30,}\b"), "[REDACTED_GOOGLE_API_KEY]"),
    (re.compile(r"\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b"), "[REDACTED_API_KEY]"),
)


@dataclasses.dataclass(frozen=True)
class ParsedCommand:
    """Parsed maintainer `/agy-review` command from a PR comment."""

    matched: bool
    deep: bool = False
    model: str | None = None
    error: str | None = None


@dataclasses.dataclass(frozen=True)
class DiffLineMap:
    """Right-side commentable lines and hunk membership for a single file's patch."""

    commentable_lines: frozenset[int]
    line_to_hunk: dict[int, int]
    annotated_patch: str


def parse_review_command(body: str | None) -> ParsedCommand:
    """Parse `/agy-review [--deep] [--model <slug>]` from the first non-empty line of a comment."""
    if not body:
        return ParsedCommand(matched=False)

    first_line = ""
    for raw_line in body.splitlines():
        stripped = raw_line.strip()
        if stripped:
            first_line = stripped
            break

    if not first_line:
        return ParsedCommand(matched=False)

    tokens = first_line.split()
    if not tokens or tokens[0] != "/agy-review":
        return ParsedCommand(matched=False)

    deep = False
    model: str | None = None
    idx = 1
    while idx < len(tokens):
        tok = tokens[idx]
        if tok == "--deep":
            deep = True
            idx += 1
        elif tok == "--model":
            if idx + 1 >= len(tokens):
                return ParsedCommand(
                    matched=True,
                    error="Missing model value after `--model`.",
                )
            candidate = tokens[idx + 1]
            if not MODEL_SLUG_RE.match(candidate):
                return ParsedCommand(
                    matched=True,
                    error=f"Invalid model slug `{candidate}`.",
                )
            model = candidate
            idx += 2
        elif tok.startswith("--model="):
            candidate = tok.split("=", 1)[1]
            if not MODEL_SLUG_RE.match(candidate):
                return ParsedCommand(
                    matched=True,
                    error=f"Invalid model slug `{candidate}`.",
                )
            model = candidate
            idx += 1
        else:
            return ParsedCommand(
                matched=True,
                error=f"Unsupported `/agy-review` option `{tok}`. Supported: `--deep`, `--model <slug>`.",
            )

    return ParsedCommand(matched=True, deep=deep, model=model)


def sanitize_repo_path(path: str, *, allow_empty: bool = False) -> str:
    """Validate and normalize a repository-relative POSIX path for GitHub Contents API reads."""
    if not isinstance(path, str):
        raise ValueError("Path must be a string.")
    if "\x00" in path or "\\" in path:
        raise ValueError("Invalid characters in repository path.")

    stripped = path.strip()
    if not stripped or stripped == ".":
        if allow_empty:
            return ""
        raise ValueError("Repository path must not be empty.")

    if stripped.startswith("/"):
        raise ValueError("Absolute paths are not allowed.")

    raw_parts = [part for part in stripped.split("/") if part not in ("", ".")]
    if any(part == ".." for part in raw_parts):
        raise ValueError("Path traversal (`..`) is not allowed.")

    normalized = posixpath.normpath("/".join(raw_parts))
    if normalized in ("", "."):
        if allow_empty:
            return ""
        raise ValueError("Repository path must not be empty.")
    if normalized.startswith("../") or normalized == "..":
        raise ValueError("Path traversal (`..`) is not allowed.")

    parts = normalized.split("/")
    if any(part == ".git" for part in parts):
        raise ValueError("Access to `.git` metadata is blocked.")

    basename = parts[-1].lower()
    if basename not in _ALLOWED_ENV_EXAMPLES:
        if basename in _BLOCKED_BASENAME_EXACT or basename.startswith(".env."):
            raise ValueError(f"Access to sensitive file `{normalized}` is blocked.")
        if any(basename.endswith(suffix) for suffix in _BLOCKED_SUFFIXES):
            raise ValueError(f"Access to key/certificate file `{normalized}` is blocked.")

    return normalized


def redact_secrets(text: str) -> str:
    """Redact common token/key literals before passing repository content to an LLM."""
    redacted = text
    for pattern, replacement in _SECRET_PATTERNS:
        redacted = pattern.sub(replacement, redacted)
    return redacted


def parse_diff_patch(patch: str | None) -> DiffLineMap:
    """Parse a GitHub file patch into commentable right-side line numbers and annotated text."""
    if not patch:
        return DiffLineMap(
            commentable_lines=frozenset(),
            line_to_hunk={},
            annotated_patch="",
        )

    commentable: set[int] = set()
    line_to_hunk: dict[int, int] = {}
    annotated_lines: list[str] = []

    hunk_index = -1
    new_line = 0
    in_hunk = False

    for raw_line in patch.splitlines():
        header_match = HUNK_HEADER_RE.match(raw_line)
        if header_match:
            hunk_index += 1
            new_line = int(header_match.group(3))
            in_hunk = True
            annotated_lines.append(raw_line)
            continue

        if not in_hunk:
            annotated_lines.append(raw_line)
            continue

        if raw_line.startswith("+"):
            commentable.add(new_line)
            line_to_hunk[new_line] = hunk_index
            annotated_lines.append(f"{new_line:>5} | {raw_line}")
            new_line += 1
        elif raw_line.startswith(" "):
            commentable.add(new_line)
            line_to_hunk[new_line] = hunk_index
            annotated_lines.append(f"{new_line:>5} | {raw_line}")
            new_line += 1
        elif raw_line.startswith("-"):
            annotated_lines.append(f"    - | {raw_line}")
        elif raw_line.startswith("\\"):
            annotated_lines.append(f"      | {raw_line}")
        else:
            annotated_lines.append(raw_line)

    return DiffLineMap(
        commentable_lines=frozenset(commentable),
        line_to_hunk=line_to_hunk,
        annotated_patch="\n".join(annotated_lines),
    )


def resolve_inline_anchor(
    diff_map: DiffLineMap | None,
    line: int | None,
    start_line: int | None = None,
) -> tuple[int, int | None] | None:
    """Validate `(line, start_line)` against a file's right-side diff hunks.

    Returns `(line, valid_start_line)` if GitHub will accept an inline comment at `line`,
    or `None` if the finding must be placed in the summary body instead.
    """
    if diff_map is None or line is None or line < 1:
        return None
    if line not in diff_map.commentable_lines:
        return None

    valid_start: int | None = None
    if (
        start_line is not None
        and 1 <= start_line < line
        and start_line in diff_map.commentable_lines
        and diff_map.line_to_hunk.get(start_line) == diff_map.line_to_hunk.get(line)
    ):
        valid_start = start_line

    return (line, valid_start)


def parse_severity_allowlist(raw: str | None, default: Iterable[str] = ("P0", "P1")) -> frozenset[str]:
    """Parse comma-separated severities like `P0,P1` into a normalized set."""
    valid = {"P0", "P1", "P2"}
    if not raw or not raw.strip():
        return frozenset(default)
    parsed = {part.strip().upper() for part in raw.split(",") if part.strip()}
    filtered = parsed & valid
    return frozenset(filtered) if filtered else frozenset(default)
