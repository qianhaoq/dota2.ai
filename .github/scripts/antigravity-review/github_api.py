"""Minimal stdlib GitHub REST API client for read-only inspection and PR review posting."""

from __future__ import annotations

import base64
import dataclasses
import json
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Callable

from diff_utils import redact_secrets, sanitize_repo_path

DEFAULT_API_BASE = "https://api.github.com"
MAX_FILE_BYTES = 256 * 1024
MAX_PAGES = 5


class GitHubApiError(RuntimeError):
    """Raised when a GitHub REST API request fails."""

    def __init__(self, status: int, message: str, body: str = "") -> None:
        super().__init__(f"GitHub API HTTP {status}: {message}")
        self.status = status
        self.body = body


@dataclasses.dataclass(frozen=True)
class PullRequestInfo:
    """Normalized pull request metadata fetched from GitHub."""

    number: int
    title: str
    body: str
    state: str
    draft: bool
    base_ref: str
    base_sha: str
    head_ref: str
    head_sha: str
    base_repo: str
    head_repo: str | None
    author: str
    html_url: str
    author_id: int | None = None
    author_type: str | None = None
    head_repo_id: int | None = None
    base_repo_id: int | None = None

    @property
    def is_fork(self) -> bool:
        if not self.head_repo:
            return True
        return self.head_repo.lower() != self.base_repo.lower()


@dataclasses.dataclass(frozen=True)
class PullRequestFile:
    """Single changed file entry from GitHub's PR files endpoint."""

    filename: str
    status: str
    additions: int
    deletions: int
    changes: int
    patch: str | None
    previous_filename: str | None = None


HttpTransport = Callable[[str, str, dict[str, str], bytes | None], tuple[int, dict[str, str], bytes]]


def _default_transport(
    method: str,
    url: str,
    headers: dict[str, str],
    body: bytes | None,
) -> tuple[int, dict[str, str], bytes]:
    req = urllib.request.Request(url, data=body, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            resp_headers = {k.lower(): v for k, v in resp.headers.items()}
            return resp.status, resp_headers, resp.read()
    except urllib.error.HTTPError as err:
        resp_headers = {k.lower(): v for k, v in err.headers.items()} if err.headers else {}
        payload = err.read() if err.fp else b""
        return err.code, resp_headers, payload


class GitHubClient:
    """Scoped GitHub REST client pinned to a single `owner/repo`."""

    def __init__(
        self,
        repo: str,
        token: str,
        *,
        api_base: str = DEFAULT_API_BASE,
        transport: HttpTransport | None = None,
    ) -> None:
        if "/" not in repo or repo.count("/") != 1:
            raise ValueError(f"Expected `owner/repo`, got {repo!r}")
        if not token:
            raise ValueError("GitHub token must be non-empty.")
        self.repo = repo
        self._token = token
        self._api_base = api_base.rstrip("/")
        self._transport = transport or _default_transport

    def _request_json(
        self,
        method: str,
        path: str,
        *,
        query: dict[str, str | int] | None = None,
        payload: dict[str, Any] | None = None,
    ) -> Any:
        url = f"{self._api_base}{path}"
        if query:
            url = f"{url}?{urllib.parse.urlencode(query)}"

        headers = {
            "Accept": "application/vnd.github+json",
            "Authorization": f"Bearer {self._token}",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "dota2ai-antigravity-review/1.0",
        }
        raw_body: bytes | None = None
        if payload is not None:
            raw_body = json.dumps(payload).encode("utf-8")
            headers["Content-Type"] = "application/json"

        status, _, resp_bytes = self._transport(method, url, headers, raw_body)
        resp_text = resp_bytes.decode("utf-8", errors="replace")
        if status < 200 or status >= 300:
            message = resp_text[:400]
            try:
                parsed_err = json.loads(resp_text)
                if isinstance(parsed_err, dict) and parsed_err.get("message"):
                    message = str(parsed_err["message"])
            except json.JSONDecodeError:
                pass
            raise GitHubApiError(status=status, message=message, body=resp_text)

        if not resp_bytes:
            return None
        return json.loads(resp_text)

    @staticmethod
    def _quote_repo_path(path: str) -> str:
        return "/".join(urllib.parse.quote(seg, safe="") for seg in path.split("/"))

    def get_pull_request(self, pr_number: int) -> PullRequestInfo:
        data = self._request_json("GET", f"/repos/{self.repo}/pulls/{pr_number}")
        head = data.get("head") or {}
        base = data.get("base") or {}
        head_repo = (head.get("repo") or {}).get("full_name")
        base_repo = (base.get("repo") or {}).get("full_name") or self.repo
        user = data.get("user") or {}
        return PullRequestInfo(
            number=int(data["number"]),
            title=str(data.get("title") or ""),
            body=str(data.get("body") or ""),
            state=str(data.get("state") or ""),
            draft=bool(data.get("draft", False)),
            base_ref=str(base.get("ref") or "main"),
            base_sha=str(base.get("sha") or ""),
            head_ref=str(head.get("ref") or ""),
            head_sha=str(head.get("sha") or ""),
            base_repo=str(base_repo),
            head_repo=str(head_repo) if head_repo else None,
            author=str(user.get("login") or "unknown"),
            html_url=str(data.get("html_url") or ""),
            author_id=user.get("id"),
            author_type=user.get("type"),
            head_repo_id=(head.get("repo") or {}).get("id"),
            base_repo_id=(base.get("repo") or {}).get("id"),
        )

    def list_pr_files(self, pr_number: int, *, max_files: int = 200) -> list[PullRequestFile]:
        files: list[PullRequestFile] = []
        for page in range(1, MAX_PAGES + 1):
            batch = self._request_json(
                "GET",
                f"/repos/{self.repo}/pulls/{pr_number}/files",
                query={"per_page": 100, "page": page},
            )
            if not isinstance(batch, list) or not batch:
                break
            for item in batch:
                files.append(
                    PullRequestFile(
                        filename=str(item["filename"]),
                        status=str(item.get("status") or "modified"),
                        additions=int(item.get("additions") or 0),
                        deletions=int(item.get("deletions") or 0),
                        changes=int(item.get("changes") or 0),
                        patch=item.get("patch"),
                        previous_filename=item.get("previous_filename"),
                    )
                )
                if len(files) >= max_files:
                    return files
            if len(batch) < 100:
                break
        return files

    def get_file_content(
        self,
        path: str,
        ref: str,
        *,
        max_bytes: int = MAX_FILE_BYTES,
    ) -> str:
        safe_path = sanitize_repo_path(path)
        quoted = self._quote_repo_path(safe_path)
        data = self._request_json(
            "GET",
            f"/repos/{self.repo}/contents/{quoted}",
            query={"ref": ref},
        )
        if isinstance(data, list):
            raise ValueError(f"`{safe_path}` is a directory; use `list_repo_directory` instead.")
        if not isinstance(data, dict):
            raise ValueError(f"Unexpected response while reading `{safe_path}`.")
        if data.get("type") != "file":
            raise ValueError(f"`{safe_path}` has unsupported type `{data.get('type')}`.")

        size = int(data.get("size") or 0)
        if size > max_bytes:
            raise ValueError(
                f"`{safe_path}` is {size} bytes, exceeding the {max_bytes}-byte read limit."
            )

        encoding = data.get("encoding")
        raw_content = data.get("content")
        if encoding != "base64" or not isinstance(raw_content, str):
            raise ValueError(f"`{safe_path}` content is unavailable via Contents API.")

        raw_bytes = base64.b64decode(raw_content)
        if len(raw_bytes) > max_bytes:
            raise ValueError(
                f"`{safe_path}` decoded to {len(raw_bytes)} bytes, exceeding the {max_bytes}-byte limit."
            )
        if b"\x00" in raw_bytes:
            raise ValueError(f"`{safe_path}` appears to be a binary file.")

        try:
            text = raw_bytes.decode("utf-8")
        except UnicodeDecodeError as exc:
            raise ValueError(f"`{safe_path}` is not valid UTF-8 text.") from exc

        return redact_secrets(text)

    def list_directory(self, path: str, ref: str) -> list[dict[str, str]]:
        safe_path = sanitize_repo_path(path, allow_empty=True)
        endpoint = (
            f"/repos/{self.repo}/contents/{self._quote_repo_path(safe_path)}"
            if safe_path
            else f"/repos/{self.repo}/contents"
        )
        data = self._request_json("GET", endpoint, query={"ref": ref})
        if isinstance(data, dict):
            return [{"name": str(data.get("name") or safe_path), "type": str(data.get("type") or "file"), "path": str(data.get("path") or safe_path)}]
        if not isinstance(data, list):
            return []
        entries: list[dict[str, str]] = []
        for item in data[:200]:
            if isinstance(item, dict):
                entries.append(
                    {
                        "name": str(item.get("name") or ""),
                        "type": str(item.get("type") or ""),
                        "path": str(item.get("path") or ""),
                    }
                )
        return entries

    def list_issue_comments(self, pr_number: int) -> list[dict[str, Any]]:
        comments: list[dict[str, Any]] = []
        for page in range(1, MAX_PAGES + 1):
            batch = self._request_json(
                "GET",
                f"/repos/{self.repo}/issues/{pr_number}/comments",
                query={"per_page": 100, "page": page},
            )
            if not isinstance(batch, list) or not batch:
                break
            comments.extend(batch)
            if len(batch) < 100:
                break
        return comments

    def list_review_comments(self, pr_number: int) -> list[dict[str, Any]]:
        comments: list[dict[str, Any]] = []
        for page in range(1, MAX_PAGES + 1):
            batch = self._request_json(
                "GET",
                f"/repos/{self.repo}/pulls/{pr_number}/comments",
                query={"per_page": 100, "page": page},
            )
            if not isinstance(batch, list) or not batch:
                break
            comments.extend(batch)
            if len(batch) < 100:
                break
        return comments

    def upsert_summary_comment(self, pr_number: int, marker: str, body: str) -> dict[str, Any]:
        comments = self.list_issue_comments(pr_number)
        existing = next(
            (
                c
                for c in comments
                if isinstance(c, dict)
                and marker in str(c.get("body") or "")
                and (c.get("user") or {}).get("type") == "Bot"
            ),
            None,
        )
        if existing and existing.get("id"):
            return self._request_json(
                "PATCH",
                f"/repos/{self.repo}/issues/comments/{existing['id']}",
                payload={"body": body},
            )
        return self._request_json(
            "POST",
            f"/repos/{self.repo}/issues/{pr_number}/comments",
            payload={"body": body},
        )

    def create_pull_review(
        self,
        pr_number: int,
        commit_id: str,
        body: str,
        comments: list[dict[str, Any]],
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "commit_id": commit_id,
            "event": "COMMENT",
            "body": body,
            "comments": comments,
        }
        return self._request_json(
            "POST",
            f"/repos/{self.repo}/pulls/{pr_number}/reviews",
            payload=payload,
        )

    def create_comment_reaction(self, comment_id: int, content: str) -> None:
        self._request_json(
            "POST",
            f"/repos/{self.repo}/issues/comments/{comment_id}/reactions",
            payload={"content": content},
        )
