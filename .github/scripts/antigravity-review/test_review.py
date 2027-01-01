"""Stdlib unit tests for the Antigravity SDK PR review scripts."""

from __future__ import annotations

import asyncio
import base64
import contextlib
import dataclasses
import io
import json
import os
import pathlib
import sys
import tempfile
import unittest
from typing import Any

_SCRIPT_DIR = pathlib.Path(__file__).resolve().parent
if str(_SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(_SCRIPT_DIR))

from diff_utils import (
    parse_diff_patch,
    parse_review_command,
    parse_severity_allowlist,
    redact_secrets,
    resolve_inline_anchor,
    sanitize_repo_path,
)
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
    _request_review,
    build_read_only_tools,
    build_system_instructions,
    load_trusted_repo_rules,
    resolve_auth_spec,
    scrub_sensitive_env,
)
from review_pr import execute_review

SAMPLE_PATCH = "\n".join(
    [
        "@@ -10,4 +10,5 @@ function demo() {",
        " const a = 1;",
        "-const b = 2;",
        "+const b = 3;",
        "+const c = a + b;",
        " return c;",
        "@@ -30,2 +31,3 @@ function tail() {",
        " const x = 1;",
        "+const y = 2;",
        "\\ No newline at end of file",
    ]
)


class DiffUtilsTests(unittest.TestCase):
    def test_parse_review_command_variants(self) -> None:
        self.assertEqual(parse_review_command("/agy-review").matched, True)
        self.assertEqual(parse_review_command("/agy-review").deep, False)

        cmd = parse_review_command("\n  /agy-review --deep --model gemini-4-neon  \nplease check auth")
        self.assertTrue(cmd.matched)
        self.assertTrue(cmd.deep)
        self.assertEqual(cmd.model, "gemini-4-neon")
        self.assertIsNone(cmd.error)

        eq_cmd = parse_review_command("/agy-review --model=gemini-4-hydrogen")
        self.assertTrue(eq_cmd.matched)
        self.assertEqual(eq_cmd.model, "gemini-4-hydrogen")
        self.assertIsNone(eq_cmd.error)

        # Prefix mismatch must not trigger.
        self.assertFalse(parse_review_command("/agy-review-extra").matched)
        self.assertFalse(parse_review_command("hello /agy-review").matched)
        self.assertFalse(parse_review_command("").matched)

        # Reject shell-injection / invalid flags cleanly.
        bad_model = parse_review_command("/agy-review --model gemini;rm -rf /")
        self.assertTrue(bad_model.matched)
        self.assertIsNotNone(bad_model.error)

        bad_flag = parse_review_command("/agy-review --dangerously-skip-permissions")
        self.assertTrue(bad_flag.matched)
        self.assertIsNotNone(bad_flag.error)

    def test_sanitize_repo_path_blocks_traversal_and_secrets(self) -> None:
        self.assertEqual(sanitize_repo_path("src/utils/foo.ts"), "src/utils/foo.ts")
        self.assertEqual(sanitize_repo_path("./src/utils/foo.ts"), "src/utils/foo.ts")
        self.assertEqual(sanitize_repo_path(".env.example"), ".env.example")
        self.assertEqual(sanitize_repo_path("", allow_empty=True), "")

        blocked = [
            "",
            "/etc/passwd",
            "../secrets.txt",
            "src/../../etc/passwd",
            "src\\foo.ts",
            "src/foo\x00.ts",
            ".git/config",
            "sub/.git/HEAD",
            ".env",
            ".env.local",
            "certs/server.pem",
            "keys/private.key",
            "config/auth.json",
        ]
        for candidate in blocked:
            with self.subTest(candidate=candidate):
                with self.assertRaises(ValueError):
                    sanitize_repo_path(candidate)

    def test_redact_secrets(self) -> None:
        raw = (
            "tok=ghp_1234567890abcdefghij123456 "
            "ai=AIzaSyA1234567890abcdefghij1234567890 "
            "sk=sk-proj-1234567890abcdefghij123456 "
            "-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----"
        )
        redacted = redact_secrets(raw)
        self.assertNotIn("ghp_", redacted)
        self.assertNotIn("AIzaSy", redacted)
        self.assertNotIn("sk-proj-", redacted)
        self.assertNotIn("abc", redacted)
        self.assertIn("[REDACTED_GITHUB_TOKEN]", redacted)
        self.assertIn("[REDACTED_GOOGLE_API_KEY]", redacted)
        self.assertIn("[REDACTED_API_KEY]", redacted)
        self.assertIn("[REDACTED_PRIVATE_KEY]", redacted)

    def test_parse_diff_patch_and_inline_anchor_resolution(self) -> None:
        diff_map = parse_diff_patch(SAMPLE_PATCH)
        # Hunk 1 right-side lines: 10 (context), 11 (+), 12 (+), 13 (context)
        # Hunk 2 right-side lines: 31 (context), 32 (+)
        self.assertEqual(diff_map.commentable_lines, frozenset({10, 11, 12, 13, 31, 32}))
        self.assertIn("   11 | +const b = 3;", diff_map.annotated_patch)
        self.assertIn("    - | -const b = 2;", diff_map.annotated_patch)

        # Valid single-line and same-hunk multi-line anchors.
        self.assertEqual(resolve_inline_anchor(diff_map, 12, 11), (12, 11))
        self.assertEqual(resolve_inline_anchor(diff_map, 32, None), (32, None))

        # Cross-hunk start_line falls back to single-line comment at `line`.
        self.assertEqual(resolve_inline_anchor(diff_map, 32, 11), (32, None))

        # Out-of-diff line cannot be anchored inline.
        self.assertIsNone(resolve_inline_anchor(diff_map, 20, None))
        self.assertIsNone(resolve_inline_anchor(None, 11, None))

    def test_parse_severity_allowlist(self) -> None:
        self.assertEqual(parse_severity_allowlist(None), frozenset({"P0", "P1"}))
        self.assertEqual(parse_severity_allowlist("p0, p1, p2"), frozenset({"P0", "P1", "P2"}))
        self.assertEqual(parse_severity_allowlist("invalid"), frozenset({"P0", "P1"}))


class FormattingTests(unittest.TestCase):
    def test_partition_dedupes_and_routes_p2_to_summary_by_default(self) -> None:
        diff_maps = {"src/app.ts": parse_diff_patch(SAMPLE_PATCH)}
        findings = normalize_findings(
            [
                {
                    "severity": "P2",
                    "path": "src/app.ts",
                    "line": 12,
                    "category": "maintainability",
                    "title": "Rename variable",
                    "body": "Use a more descriptive name.",
                },
                {
                    "severity": "P0",
                    "path": "src/app.ts",
                    "line": 11,
                    "category": "security",
                    "title": "Injection risk",
                    "body": "Unsanitized user input.",
                    "suggestion": "Escape input before interpolation.",
                },
                {
                    "severity": "P1",
                    "path": "src/app.ts",
                    "line": 999,  # outside diff hunk -> summary fallback
                    "category": "correctness",
                    "title": "Missing guard",
                    "body": "Caller outside diff is affected.",
                },
            ]
        )
        self.assertEqual([f.severity for f in findings], ["P0", "P1", "P2"])

        placement = partition_findings(
            findings,
            diff_maps,
            inline_severities=frozenset({"P0", "P1"}),
        )
        self.assertEqual(len(placement.inline_comments), 1)
        self.assertEqual(placement.inline_comments[0]["line"], 11)
        self.assertEqual(len(placement.inline_findings), 1)
        self.assertEqual([f.severity for f in placement.summary_findings], ["P1", "P2"])

        # Re-running with existing inline fingerprint skips duplicates.
        existing = extract_existing_fingerprints(placement.inline_comments)
        second = partition_findings(
            findings,
            diff_maps,
            inline_severities=frozenset({"P0", "P1"}),
            existing_fingerprints=existing,
        )
        self.assertEqual(len(second.inline_comments), 0)
        self.assertEqual(second.skipped_duplicates, 1)

    def test_summary_comment_contains_machine_readable_state(self) -> None:
        findings = normalize_findings(
            [
                {
                    "severity": "P1",
                    "path": "src/app.ts",
                    "line": 11,
                    "category": "correctness",
                    "title": "Null deref",
                    "body": "May throw on empty input.",
                }
            ]
        )
        md = format_summary_comment(
            commit_sha="abcdef1234567890",
            summary="Reviewed 1 file.",
            findings=findings,
            summary_only_findings=[],
            inline_posted_count=1,
            skipped_duplicates=0,
            trigger_source="/agy-review",
            model_name="gemini-4-hydrogen",
            auth_label="Gemini Developer API",
            total_tokens=12345,
        )
        self.assertIn(SUMMARY_MARKER, md)
        self.assertIn("<!-- antigravity-review-state:v1 ", md)
        self.assertIn('"commit_sha":"abcdef1234567890"', md)
        self.assertIn('"p1":1', md)
        self.assertIn("12,345", md)


class GitHubClientTests(unittest.TestCase):
    def test_read_file_and_upsert_comment(self) -> None:
        calls: list[tuple[str, str, Any]] = []

        def fake_transport(
            method: str, url: str, headers: dict[str, str], body: bytes | None
        ) -> tuple[int, dict[str, str], bytes]:
            parsed_body = json.loads(body.decode("utf-8")) if body else None
            calls.append((method, url, parsed_body))
            if "/contents/src/demo.ts" in url:
                raw = base64.b64encode(b"line1\ntok=ghp_1234567890abcdefghij123456\n").decode("ascii")
                return 200, {}, json.dumps({"type": "file", "size": 40, "encoding": "base64", "content": raw}).encode()
            if "/contents/bin/blob.bin" in url:
                raw = base64.b64encode(b"\x00\x01\x02").decode("ascii")
                return 200, {}, json.dumps({"type": "file", "size": 3, "encoding": "base64", "content": raw}).encode()
            if method == "GET" and "/issues/7/comments" in url:
                return 200, {}, json.dumps(
                    [
                        {"id": 10, "body": f"{SUMMARY_MARKER}\nhuman copy", "user": {"type": "User"}},
                        {"id": 11, "body": f"{SUMMARY_MARKER}\nold bot", "user": {"type": "Bot"}},
                    ]
                ).encode()
            if method == "PATCH" and "/issues/comments/11" in url:
                return 200, {}, json.dumps({"id": 11}).encode()
            return 404, {}, b'{"message":"not found"}'

        client = GitHubClient("qianhaoq/dota2.ai", "test-token", transport=fake_transport)
        text = client.get_file_content("src/demo.ts", "deadbeef")
        self.assertIn("[REDACTED_GITHUB_TOKEN]", text)
        self.assertNotIn("ghp_", text)

        with self.assertRaises(ValueError):
            client.get_file_content("bin/blob.bin", "deadbeef")

        res = client.upsert_summary_comment(7, SUMMARY_MARKER, f"{SUMMARY_MARKER}\nnew bot")
        self.assertEqual(res["id"], 11)
        self.assertTrue(any(m == "PATCH" and "/issues/comments/11" in u for m, u, _ in calls))


class AuthAndToolsTests(unittest.TestCase):
    def test_resolve_auth_spec_priority(self) -> None:
        self.assertIsNone(resolve_auth_spec({}))

        gemini = resolve_auth_spec(
            {
                "GEMINI_API_KEY": "g-key",
                "VERTEX_API_KEY": "v-key",
                "GCP_VERTEX_PROJECT": "proj",
                "GOOGLE_APPLICATION_CREDENTIALS": "/tmp/adc.json",
            }
        )
        assert gemini is not None
        self.assertEqual(gemini.mode, "gemini_api_key")
        self.assertFalse(gemini.vertex)

        vertex_key = resolve_auth_spec({"VERTEX_API_KEY": "v-key"})
        assert vertex_key is not None
        self.assertEqual(vertex_key.mode, "vertex_api_key")
        self.assertTrue(vertex_key.vertex)

        vertex_adc = resolve_auth_spec(
            {
                "GCP_VERTEX_PROJECT": "my-gcp-project",
                "GCP_VERTEX_LOCATION": "us-central1",
                "GOOGLE_APPLICATION_CREDENTIALS": "/tmp/adc.json",
            }
        )
        assert vertex_adc is not None
        self.assertEqual(vertex_adc.mode, "vertex_adc")
        self.assertEqual(vertex_adc.project, "my-gcp-project")
        self.assertEqual(vertex_adc.location, "us-central1")

    def test_scrub_sensitive_env_keeps_adc_path(self) -> None:
        env = {
            "GITHUB_TOKEN": "ghs_secret",
            "GEMINI_API_KEY": "api-secret",
            "GOOGLE_APPLICATION_CREDENTIALS": "/tmp/adc.json",
            "PATH": "/usr/bin",
        }
        removed = scrub_sensitive_env(env)
        self.assertIn("GITHUB_TOKEN", removed)
        self.assertIn("GEMINI_API_KEY", removed)
        self.assertNotIn("GITHUB_TOKEN", env)
        self.assertNotIn("GEMINI_API_KEY", env)
        self.assertEqual(env["GOOGLE_APPLICATION_CREDENTIALS"], "/tmp/adc.json")

    def test_read_only_tools_and_trusted_rules(self) -> None:
        pr = PullRequestInfo(
            number=873,
            title="Test PR",
            body="Body",
            state="open",
            draft=False,
            base_ref="main",
            base_sha="base000",
            head_ref="feat/test",
            head_sha="head111",
            base_repo="qianhaoq/dota2.ai",
            head_repo="someone/dota2.ai",
            author="someone",
            html_url="https://github.com/qianhaoq/dota2.ai/pull/873",
        )
        files = [
            PullRequestFile(
                filename="src/app.ts",
                status="modified",
                additions=3,
                deletions=1,
                changes=4,
                patch=SAMPLE_PATCH,
            )
        ]
        diff_maps = {"src/app.ts": parse_diff_patch(SAMPLE_PATCH)}

        def transport(method: str, url: str, headers: dict[str, str], body: bytes | None):
            if "/contents/src/app.ts" in url:
                raw = base64.b64encode(b"a\nb\nc\nd\n").decode("ascii")
                return 200, {}, json.dumps({"type": "file", "size": 8, "encoding": "base64", "content": raw}).encode()
            return 200, {}, json.dumps([{"name": "app.ts", "type": "file", "path": "src/app.ts"}]).encode()

        client = GitHubClient("qianhaoq/dota2.ai", "tok", transport=transport)
        tools = {fn.__name__: fn for fn in build_read_only_tools(client, pr, files, diff_maps)}
        self.assertEqual(
            set(tools.keys()),
            {"list_pr_files", "get_file_diff", "read_repo_file", "list_repo_directory"},
        )
        self.assertIn("src/app.ts", tools["list_pr_files"]())
        self.assertIn("   11 | +const b = 3;", tools["get_file_diff"]("src/app.ts"))
        self.assertIn("Error:", tools["get_file_diff"]("../.env"))
        self.assertIn("2 | b", tools["read_repo_file"]("src/app.ts", "head", 2, 3))
        self.assertIn("Error reading", tools["read_repo_file"](".env", "head", 1, 10))
        self.assertIn("src/app.ts", tools["list_repo_directory"]("src", "head"))

        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            (root / "AGENTS.md").write_text("# Trusted rule\nNever bypass verifyReview.\n", encoding="utf-8")
            rules = load_trusted_repo_rules(root)
            instructions = build_system_instructions(rules)
            self.assertIn("Never bypass verifyReview", instructions)
            self.assertIn("UNTRUSTED DATA", instructions)


class ExecuteReviewTests(unittest.TestCase):
    def _make_fake_client(self, *, is_fork: bool, fail_review_422: bool = False):
        posted: dict[str, Any] = {"reviews": [], "summaries": [], "reactions": []}

        class FakeClient:
            def __init__(self, repo: str, token: str) -> None:
                self.repo = repo

            def get_pull_request(self, pr_number: int) -> PullRequestInfo:
                return PullRequestInfo(
                    number=pr_number,
                    title="Fork contribution",
                    body="Adds feature",
                    state="open",
                    draft=False,
                    base_ref="main",
                    base_sha="base00000000",
                    head_ref="contrib-branch",
                    head_sha="head11111111",
                    base_repo="qianhaoq/dota2.ai",
                    head_repo="contributor/dota2.ai" if is_fork else "qianhaoq/dota2.ai",
                    author="contributor" if is_fork else "qianhaoq",
                    html_url=f"https://github.com/qianhaoq/dota2.ai/pull/{pr_number}",
                )

            def list_pr_files(self, pr_number: int) -> list[PullRequestFile]:
                return [
                    PullRequestFile(
                        filename="src/app.ts",
                        status="modified",
                        additions=3,
                        deletions=1,
                        changes=4,
                        patch=SAMPLE_PATCH,
                    )
                ]

            def list_review_comments(self, pr_number: int) -> list[dict[str, Any]]:
                return []

            def create_pull_review(self, pr_number: int, commit_id: str, body: str, comments: list[dict[str, Any]]):
                if fail_review_422:
                    raise GitHubApiError(422, "Unprocessable Entity")
                posted["reviews"].append({"pr": pr_number, "commit_id": commit_id, "body": body, "comments": comments})
                return {"id": 1}

            def upsert_summary_comment(self, pr_number: int, marker: str, body: str):
                posted["summaries"].append({"pr": pr_number, "body": body})
                return {"id": 2}

            def create_comment_reaction(self, comment_id: int, content: str) -> None:
                posted["reactions"].append((comment_id, content))

        return FakeClient, posted

    def test_sdk_review_keeps_structured_and_fallback_results(self) -> None:
        class FakeAgent:
            async def chat(self, prompt):
                return self

            async def structured_output(self):
                return self.payload

            async def text(self):
                return '{"summary": "Error 402, Message: quoted diff"}'

        agent = FakeAgent()
        for payload in ({"summary": "structured"}, None):
            agent.payload = payload
            response, result = asyncio.run(_request_review(agent, "review", RuntimeError))
            self.assertIs(response, agent)
            self.assertEqual(result, payload or {"summary": "Error 402, Message: quoted diff"})

    def test_sdk_classifies_only_provider_402(self) -> None:
        class ExecutionError(Exception):
            pass

        class FakeAgent:
            async def chat(self, prompt):
                return self

            async def structured_output(self):
                raise self.error

        agent = FakeAgent()
        for error in (
            ExecutionError("Error 401, Message: unauthorized"),
            ExecutionError("Error 403, Message: forbidden"),
            ExecutionError("Error 429, Message: quota"),
            ExecutionError("Error 500, Message: Error 402, Message: nested"),
            ExecutionError("Error 4020, Message: invalid"),
            RuntimeError("Error 402, Message: unrelated"),
            GitHubApiError(402, "Payment Required"),
            asyncio.CancelledError(),
        ):
            with self.subTest(error=repr(error)), self.assertRaises(type(error)) as raised:
                agent.error = error
                asyncio.run(_request_review(agent, "review", ExecutionError))
            self.assertIs(raised.exception, error)

        agent.error = ExecutionError("Error 402, Message: Your prepayment credits are depleted.")
        with self.assertRaises(AntigravityPaymentRequired):
            asyncio.run(_request_review(agent, "review", ExecutionError))

    def test_owner_provider_402_warns_without_posting_a_review(self) -> None:
        fake_cls, posted = self._make_fake_client(is_fork=False)
        head = "c" * 40
        original = fake_cls("", "").get_pull_request(873)
        owner = dataclasses.replace(
            original, author_id=12046046, author_type="User", head_sha=head,
            head_repo_id=1146738854, base_repo_id=1146738854,
        )
        env = {
            "GITHUB_REPOSITORY": "qianhaoq/dota2.ai", "GITHUB_TOKEN": "tok",
            "GEMINI_API_KEY": "key", "PR_NUMBER": "873", "TRIGGER_SOURCE": "pull_request",
            "PR_HEAD_SHA": head, "FAIL_ON_BLOCKING": "false",
        }

        async def unavailable(**kwargs):
            raise AntigravityPaymentRequired("private provider detail")

        def run(pr=owner, **extra):
            class Client(fake_cls):
                def get_pull_request(self, pr_number):
                    return pr

            return asyncio.run(execute_review({**env, **extra}, client_factory=Client, agent_runner=unavailable))

        with tempfile.TemporaryDirectory() as tmp, contextlib.redirect_stdout(io.StringIO()) as output:
            path = pathlib.Path(tmp) / "step.md"
            outcome = run(GITHUB_STEP_SUMMARY=str(path))
            self.assertEqual(outcome.status, "unavailable_402")
            self.assertIn("::warning", output.getvalue())
            self.assertIn("HTTP 402", output.getvalue())
            self.assertIn("No review was produced", path.read_text())
            self.assertNotIn("private provider detail", output.getvalue() + path.read_text())

        for extra in (
            {"PR_HEAD_SHA": ""}, {"PR_HEAD_SHA": "d" * 40}, {"PR_NUMBER": "874"},
            {"TRIGGER_SOURCE": "workflow_dispatch"}, {"DRY_RUN": "true"},
            {"TRIGGER_SOURCE": "issue_comment", "COMMENT_BODY": "/agy-review"},
            {"FAIL_ON_BLOCKING": "true"}, {"GITHUB_REPOSITORY": "other/dota2.ai"},
        ):
            with self.subTest(extra=extra), self.assertRaises(AntigravityPaymentRequired):
                run(**extra)
        for change in (
            {"author": "contributor"}, {"author_id": 99}, {"author_type": "Bot"}, {"draft": True},
            {"base_ref": "other"}, {"head_ref": "automation/dsh-1.0.0"},
            {"head_repo_id": None}, {"base_repo_id": 42},
        ):
            with self.subTest(change=change), self.assertRaises(AntigravityPaymentRequired):
                run(dataclasses.replace(owner, **change))
        self.assertEqual(posted, {"reviews": [], "summaries": [], "reactions": []})

    def test_skips_cleanly_without_credentials(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            summary_file = os.path.join(tmp, "summary.md")
            outcome = asyncio.run(
                execute_review(
                    {
                        "GITHUB_REPOSITORY": "qianhaoq/dota2.ai",
                        "GITHUB_TOKEN": "tok",
                        "PR_NUMBER": "873",
                        "TRIGGER_SOURCE": "pull_request",
                        "GITHUB_STEP_SUMMARY": summary_file,
                    }
                )
            )
            self.assertEqual(outcome.status, "skipped_no_credentials")
            self.assertIn("Skipped", pathlib.Path(summary_file).read_text(encoding="utf-8"))

    def test_skips_fork_pr_on_pull_request_event(self) -> None:
        fake_cls, posted = self._make_fake_client(is_fork=True)

        async def should_not_run(**kwargs: Any) -> AgentReviewOutput:
            raise AssertionError("Agent must not run on fork pull_request event")

        outcome = asyncio.run(
            execute_review(
                {
                    "GITHUB_REPOSITORY": "qianhaoq/dota2.ai",
                    "GITHUB_TOKEN": "tok",
                    "GEMINI_API_KEY": "key",
                    "PR_NUMBER": "873",
                    "TRIGGER_SOURCE": "pull_request",
                },
                client_factory=fake_cls,  # type: ignore[arg-type]
                agent_runner=should_not_run,
            )
        )
        self.assertEqual(outcome.status, "skipped_fork")
        self.assertEqual(posted["reviews"], [])

    def test_fork_pr_triggered_by_maintainer_comment_scrubs_env_and_posts(self) -> None:
        fake_cls, posted = self._make_fake_client(is_fork=True)
        live_env = {
            "GITHUB_REPOSITORY": "qianhaoq/dota2.ai",
            "GITHUB_TOKEN": "ghs_secret_token",
            "GEMINI_API_KEY": "AIzaSecretKey",
            "PR_NUMBER": "873",
            "TRIGGER_SOURCE": "issue_comment",
            "COMMENT_ID": "99",
            "COMMENT_BODY": "/agy-review --deep",
        }
        seen_deep: list[bool] = []

        async def fake_runner(**kwargs: Any) -> AgentReviewOutput:
            # Verify secrets were scrubbed from live_env before agent execution.
            self.assertNotIn("GITHUB_TOKEN", live_env)
            self.assertNotIn("GEMINI_API_KEY", live_env)
            seen_deep.append(bool(kwargs["deep"]))
            return AgentReviewOutput(
                summary="Found one P1 bug and one P2 nit.",
                verdict="comment",
                model_name="gemini-4-hydrogen",
                findings=[
                    {
                        "severity": "P1",
                        "path": "src/app.ts",
                        "line": 11,
                        "category": "correctness",
                        "title": "Off-by-one",
                        "body": "Wrong value assigned to b.",
                    },
                    {
                        "severity": "P2",
                        "path": "src/app.ts",
                        "line": 12,
                        "category": "maintainability",
                        "title": "Naming nit",
                        "body": "Consider clearer identifier.",
                    },
                ],
            )

        outcome = asyncio.run(
            execute_review(
                dict(live_env),
                client_factory=fake_cls,  # type: ignore[arg-type]
                agent_runner=fake_runner,
                environ_to_scrub=live_env,
            )
        )
        self.assertEqual(outcome.status, "completed")
        self.assertEqual(seen_deep, [True])
        self.assertEqual(outcome.inline_posted, 1)
        self.assertEqual(outcome.summary_only, 1)
        self.assertEqual(posted["reactions"], [(99, "eyes"), (99, "+1")])
        self.assertEqual(len(posted["reviews"]), 1)
        self.assertEqual(len(posted["summaries"]), 1)
        self.assertIn("Naming nit", posted["summaries"][0]["body"])

    def test_422_inline_rejection_falls_back_to_summary(self) -> None:
        fake_cls, posted = self._make_fake_client(is_fork=False, fail_review_422=True)

        async def fake_runner(**kwargs: Any) -> AgentReviewOutput:
            return AgentReviewOutput(
                summary="One P0 finding.",
                verdict="request_changes",
                model_name="gemini-4-hydrogen",
                findings=[
                    {
                        "severity": "P0",
                        "path": "src/app.ts",
                        "line": 11,
                        "category": "security",
                        "title": "Critical issue",
                        "body": "Must fix.",
                    }
                ],
            )

        outcome = asyncio.run(
            execute_review(
                {
                    "GITHUB_REPOSITORY": "qianhaoq/dota2.ai",
                    "GITHUB_TOKEN": "tok",
                    "GEMINI_API_KEY": "key",
                    "PR_NUMBER": "873",
                    "TRIGGER_SOURCE": "pull_request",
                },
                client_factory=fake_cls,  # type: ignore[arg-type]
                agent_runner=fake_runner,
            )
        )
        self.assertEqual(outcome.status, "completed")
        self.assertEqual(outcome.inline_posted, 0)
        self.assertEqual(outcome.summary_only, 1)
        self.assertIn("Critical issue", posted["summaries"][0]["body"])


if __name__ == "__main__":
    unittest.main()
