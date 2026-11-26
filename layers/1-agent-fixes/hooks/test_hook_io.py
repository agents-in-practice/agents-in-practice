"""Tests for Antigravity hook payloads across all adapted hooks."""

import contextlib
import importlib.util
import io
import json
import ntpath
import os
import pathlib
import re
import shlex
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

HOOKS = pathlib.Path(__file__).resolve().parent
REPO = HOOKS.parents[2]


def load_hook(name: str):
    spec = importlib.util.spec_from_file_location(name.replace("-", "_"), HOOKS / name)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def run_hook(script: str, payload: dict, env: dict | None = None) -> dict:
    run_env = {**os.environ, "TMPDIR": "/tmp", **(env or {})}
    result = subprocess.run(
        [sys.executable, str(HOOKS / script)],
        input=json.dumps(payload),
        text=True,
        capture_output=True,
        env=run_env,
        check=True,
    )
    return json.loads(result.stdout)


class AntigravityHooksTest(unittest.TestCase):
    def test_wire_json_uses_utf8_under_legacy_codepage(self):
        payload = {"session_id": "utf8", "cwd": "", "conversationId": "utf8"}
        with tempfile.TemporaryDirectory() as tmp:
            folder = pathlib.Path(tmp).resolve() / "docs-«→»"
            folder.mkdir()
            (folder / "AGENTS.md").write_bytes(("—" * 8100).encode())
            payload["cwd"] = str(folder)
            result = subprocess.run(
                [sys.executable, str(HOOKS / "project-doc-budget.py")],
                input=json.dumps(payload, ensure_ascii=False).encode(),
                env={**os.environ, "XDG_RUNTIME_DIR": tmp, "PYTHONIOENCODING": "cp1252"},
                capture_output=True, check=True,
            )
            self.assertIn(str(folder), json.loads(result.stdout.decode("utf-8"))["reason"])

    def test_here_string_offsets_use_original_utf8(self):
        import shell_calls

        for ending in ("\n", "\r\n"):
            cmd = "echo 'é'" + ending + "bash <<< 'pgrep -f worker'"
            with mock.patch.object(subprocess, "run", wraps=subprocess.run) as run:
                try:
                    tree = shell_calls.parse(cmd)
                except shell_calls.NoShfmt:
                    self.skipTest("parser integration requires shfmt")
                self.assertEqual(run.call_args.kwargs["input"], cmd.encode())
            self.assertEqual(shell_calls.stdin_texts(tree["Stmts"][1]["Redirs"], cmd.encode()), ["pgrep -f worker"])

    def test_path_executable_ignores_relative_entries(self):
        import hook_io

        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp).resolve()
            trusted = root / "bin"
            trusted.mkdir()
            name = "git.exe" if os.name == "nt" else "git"
            for folder in (root, trusted):
                (folder / name).touch(mode=0o755)
            with contextlib.chdir(root), mock.patch.dict(os.environ, PATH=os.pathsep.join(("", ".", str(root), str(trusted)))):
                self.assertEqual(hook_io.path_executable("git"), str(trusted / name))

    @unittest.skipIf(os.name == "nt", "POSIX scratch policy")
    def test_posix_scratch_is_independent_of_temp_discovery(self):
        hook = load_hook("deny-destructive.py")
        with mock.patch.object(tempfile, "gettempdir", side_effect=FileNotFoundError):
            self.assertTrue(hook.is_scratch_path("/tmp/example"))

    def test_windows_scratch_boundary(self):
        hook = load_hook("deny-destructive.py")
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp).resolve() / "scratch"
            root.mkdir()
            with mock.patch.dict(os.environ, TMP=str(root), TEMP=str(root.with_name("other"))), mock.patch.object(os, "name", "nt"):
                self.assertTrue(hook.is_scratch_path(str(root / "child")))
                for path in [root, root / "child" / "..", root / ".." / "outside", root.with_name("scratch2")]:
                    self.assertFalse(hook.is_scratch_path(str(path)), path)

    def test_windows_drive_paths_through_command_parser(self):
        hook = load_hook("deny-destructive.py")
        cases = [("C:/Temp/work", None), ("/c/Temp/work", None),
                 ("/tmp/example", None), ("/tmp", hook.RM_REASON), ("/tmp/../outside", hook.RM_REASON),
                 ("C:/Temp", hook.RM_REASON), ("/c/Temp/../outside", hook.RM_REASON)]
        commands = [(f"rm.exe -rf '{path}'", expected) for path, expected in cases]
        commands.append(("d=$(mktemp -d); rm -rf $d", None))
        for cmd, expected in commands:
            tree = hook.shell_calls.parse(cmd)
            with (self.subTest(cmd=cmd), mock.patch.object(os, "name", "nt"),
                  mock.patch.object(os, "path", ntpath), mock.patch.object(os, "sep", "\\"),
                  mock.patch.dict(os.environ, TMP=r"C:\Temp", TEMP=r"C:\OtherTemp", TMPDIR=""),
                  mock.patch.object(ntpath, "realpath", side_effect=ntpath.normpath),
                  mock.patch.object(hook.shell_calls, "parse", return_value=tree)):
                self.assertEqual(hook.command_reason(cmd), expected)

    def test_windows_scratch_link_escape(self):
        hook = load_hook("deny-destructive.py")
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp).resolve() / "scratch"
            root.mkdir()
            link = root / "link"
            try:
                link.symlink_to(tmp, target_is_directory=True)
            except OSError as error:
                if getattr(error, "winerror", None) == 1314:
                    self.skipTest("creating a symlink requires Windows developer mode or privilege")
                raise
            with mock.patch.dict(os.environ, TEMP=str(root)), mock.patch.object(os, "name", "nt"):
                self.assertFalse(hook.is_scratch_path(str(link / "external")))
                self.assertFalse(hook.is_scratch_path(str(link / ".." / "external")))

    @unittest.skipIf(os.name == "nt", "POSIX scratch and cwd fixtures")
    def test_deny_destructive_uses_command_cwd_over_session_cwd(self):
        # Session in /tmp, but run_command executes in project checkout -> must deny.
        deny = run_hook(
            "deny-destructive.py",
            {
                "conversationId": "c1",
                "hookEventName": "PreToolUse",
                "cwd": "/tmp/scratch-session",
                "toolCall": {
                    "name": "run_command",
                    "args": {
                        "CommandLine": "git reset --hard",
                        "Cwd": "/home/dev/workspace/my-app",
                    },
                },
            },
        )
        self.assertEqual(deny["decision"], "deny")

        # Session in project checkout, but run_command executes in /tmp/scratch -> must allow.
        allow = run_hook(
            "deny-destructive.py",
            {
                "conversationId": "c1",
                "hookEventName": "PreToolUse",
                "cwd": "/home/dev/workspace/my-app",
                "toolCall": {
                    "name": "run_command",
                    "args": {
                        "CommandLine": "rm -rf ./sub",
                        "Cwd": "/tmp/scratch-dir",
                    },
                },
            },
        )
        self.assertEqual(allow, {"decision": "allow"})

    @unittest.skipIf(os.name == "nt", "POSIX mktemp and trash fixtures")
    def test_deny_destructive_blocks_and_allows_run_command(self):
        deny = run_hook(
            "deny-destructive.py",
            {
                "conversationId": "c1",
                "hookEventName": "PreToolUse",
                "cwd": "/home/dev/workspace/my-app",
                "toolCall": {"name": "run_command", "args": {"CommandLine": "rm -rf ./build"}},
            },
        )
        self.assertEqual(deny["decision"], "deny")
        self.assertIn("gio trash", deny["reason"])

        allow = run_hook(
            "deny-destructive.py",
            {
                "conversationId": "c1",
                "hookEventName": "PreToolUse",
                "cwd": "/home/dev/workspace/my-app",
                "toolCall": {"name": "run_command", "args": {"CommandLine": "d=$(mktemp -d) && rm -rf \"$d\""}},
            },
        )
        self.assertEqual(allow, {"decision": "allow"})

    def test_deny_broad_process_match_blocks_and_allows(self):
        deny = run_hook(
            "deny-broad-process-match.py",
            {
                "conversationId": "c1",
                "hookEventName": "PreToolUse",
                "cwd": "/tmp",
                "toolCall": {"name": "run_command", "args": {"CommandLine": "pkill -f node"}},
            },
        )
        self.assertEqual(deny["decision"], "deny")

        allow = run_hook(
            "deny-broad-process-match.py",
            {
                "conversationId": "c1",
                "hookEventName": "PreToolUse",
                "cwd": "/tmp",
                "toolCall": {"name": "run_command", "args": {"CommandLine": "pgrep -x node"}},
            },
        )
        self.assertEqual(allow, {"decision": "allow"})

    def test_shell_guards_fail_closed_on_parser_launch_error(self):
        broad = load_hook("deny-broad-process-match.py")
        payload = {
            "conversationId": "c1",
            "hookEventName": "PreToolUse",
            "cwd": "/tmp",
            "toolCall": {"name": "run_command", "args": {"CommandLine": "pgrep -x node"}},
        }
        buf = io.StringIO()
        with (
            mock.patch.object(sys, "stdin", io.StringIO(json.dumps(payload))),
            mock.patch.object(sys, "stdout", buf),
            mock.patch.object(broad.shell_calls.hook_io, "path_executable", return_value="/bin/shfmt"),
            mock.patch.object(broad.shell_calls.subprocess, "run", side_effect=OSError("exec failed")) as launch,
        ):
            self.assertEqual(broad.main(), 0)
            launch.assert_called_once()
        self.assertEqual(json.loads(buf.getvalue())["decision"], "deny")

    def test_keep_pr_watch_handles_eager_and_lazy_call_mcp_tool(self):
        hooks_cfg = json.loads((HOOKS / "hooks.antigravity.example.json").read_text())
        pre_groups = hooks_cfg["agent-guards"]["PreToolUse"]
        shell_group, = [g for g in pre_groups if g["matcher"] == "run_command"]
        self.assertEqual(len(shell_group["hooks"]), 1)
        self.assertEqual(shell_group["hooks"][0]["command"], '{python} "{repo}/layers/1-agent-fixes/hooks/run-command-guards.py" --portable')
        self.assertGreaterEqual(shell_group["hooks"][0]["timeout"], 15)
        resolved_cmd = [tok.format(repo=REPO, python=sys.executable) for tok in shlex.split(shell_group["hooks"][0]["command"])]
        probe = subprocess.run(
            resolved_cmd,
            input=json.dumps(
                {
                    "conversationId": "c1",
                    "hookEventName": "PreToolUse",
                    "cwd": "/tmp",
                    "toolCall": {"id": "1", "name": "run_command", "args": {"CommandLine": "echo ok"}},
                }
            ),
            text=True,
            capture_output=True,
            check=True,
        )
        self.assertEqual(json.loads(probe.stdout), {"decision": "allow"})
        matcher = next(
            g["matcher"] for g in pre_groups if any("mcp-guards.py" in h["command"] for h in g["hooks"])
        )
        self.assertIsNotNone(re.search(matcher, "mcp_t3-code_unwatch_pull_request"))
        self.assertIsNotNone(re.search(matcher, "mcp_t3-code_delegate_task"))
        self.assertIsNotNone(re.search(matcher, "call_mcp_tool"))
        self.assertIsNone(re.search(matcher, "invoke_subagent"))
        pdf_group, = [g for g in pre_groups if g["matcher"] == "^read_file$"]
        pdf_hook, = pdf_group["hooks"]
        self.assertEqual(pdf_hook["command"], '{python} "{repo}/layers/1-agent-fixes/hooks/deny-read-pdf.py"')
        self.assertEqual(pdf_hook["timeout"], 5)
        pdf_repo = REPO
        if (HOOKS / "deny-read-pdf.c").exists():
            from test_deny_read_pdf import compile_pdf_hook
            pdf_repo = pathlib.Path(self.enterContext(tempfile.TemporaryDirectory()))
            compile_pdf_hook(pdf_repo)
        for path, expected in (("AGENTS.md", "allow"), ("/tmp/broken.pdf", "deny")):
            event = {"toolCall": {"name": "read_file", "args": {"Path": path}}}
            pdf_cmd = [tok.format(repo=pdf_repo, python=sys.executable) for tok in shlex.split(pdf_hook["command"])]
            probe = subprocess.run(
                pdf_cmd,
                input=json.dumps(event), text=True, capture_output=True, check=True,
            )
            self.assertEqual(json.loads(probe.stdout)["decision"], expected)

        keep = load_hook("keep-pr-watch.py")
        # Lazy call_mcp_tool targeting unwatch_pull_request on open PR with pending check -> deny.
        lazy_payload = {
            "conversationId": "c1",
            "hookEventName": "PreToolUse",
            "cwd": "/tmp",
            "toolCall": {
                "name": "call_mcp_tool",
                "args": {
                    "ServerName": "t3-code",
                    "ToolName": "unwatch_pull_request",
                    "Arguments": json.dumps({"url": "https://github.com/o/r/pull/1"}),
                },
            },
        }
        reason = keep.refusal(
            lazy_payload,
            state=lambda args: "OPEN",
            checks=lambda args: [{"name": "review-bot", "bucket": "pending"}],
        )
        self.assertIsNotNone(reason)
        self.assertIn("review-bot: pending", reason)

        # Unrelated lazy call_mcp_tool -> allow.
        unrelated = run_hook(
            "keep-pr-watch.py",
            {
                "conversationId": "c1",
                "hookEventName": "PreToolUse",
                "cwd": "/tmp",
                "toolCall": {
                    "name": "call_mcp_tool",
                    "args": {"ServerName": "t3-code", "ToolName": "read_issue", "Arguments": {}},
                },
            },
        )
        self.assertEqual(unrelated, {"decision": "allow"})

        # Eager unnamed tool -> deny.
        deny = run_hook(
            "keep-pr-watch.py",
            {
                "conversationId": "c1",
                "hookEventName": "PreToolUse",
                "cwd": "/tmp",
                "toolCall": {"name": "mcp_t3-code_unwatch_pull_request", "args": {}},
            },
        )
        self.assertEqual(deny["decision"], "deny")
        self.assertIn("url", deny["reason"])

    def test_project_doc_budget_harness_isolation_and_agy_discovery(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp).resolve()
            (root / ".git").mkdir()
            (root / "AGENTS.md").write_bytes(b"a" * 25000)
            runtime = root / "runtime"

            # Legacy Claude/Codex Stop event with default 32768 budget must NOT fire on 25000 B.
            legacy_proc = subprocess.run(
                [sys.executable, str(HOOKS / "project-doc-budget.py")],
                input=json.dumps({"session_id": "codex-1", "cwd": str(root), "stop_hook_active": False}),
                text=True,
                capture_output=True,
                env={**os.environ, "XDG_RUNTIME_DIR": str(runtime)},
                check=True,
            )
            self.assertEqual(legacy_proc.stdout, "")

            # Antigravity Stop event fires once on 25000 B with 24000-byte message.
            payload = {
                "conversationId": "agy-conv-1",
                "hookEventName": "Stop",
                "continuationActive": False,
                "cwd": str(root),
            }
            first = run_hook("project-doc-budget.py", payload, env={"XDG_RUNTIME_DIR": str(runtime)})
            self.assertEqual(first["decision"], "continue")
            self.assertIn("24000", first["reason"])
            second = run_hook("project-doc-budget.py", payload, env={"XDG_RUNTIME_DIR": str(runtime)})
            self.assertEqual(second, {"decision": "stop"})
            third = run_hook(
                "project-doc-budget.py",
                {**payload, "conversationId": "agy-conv-2", "continuationActive": True},
                env={"XDG_RUNTIME_DIR": str(runtime)},
            )
            self.assertEqual(third, {"decision": "stop"})

            # 33000 B file under Antigravity still gets Antigravity's 24000 warning, not Codex's.
            (root / "AGENTS.md").write_bytes(b"a" * 33000)
            big = run_hook(
                "project-doc-budget.py",
                {**payload, "conversationId": "agy-conv-3"},
                env={"XDG_RUNTIME_DIR": str(runtime)},
            )
            self.assertEqual(big["decision"], "continue")
            self.assertIn("24000", big["reason"])

    def test_project_doc_budget_discovers_dot_agents_rules_and_expands_includes(self):
        # Modular rule with valid frontmatter triggers; modular rule without valid frontmatter is ignored.
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp).resolve()
            (root / ".git").mkdir()
            rules = root / ".agents/rules"
            rules.mkdir(parents=True)
            (rules / "invalid.md").write_bytes(b"x" * 24500)
            runtime = root / "runtime"
            ignored = run_hook(
                "project-doc-budget.py",
                {
                    "conversationId": "agy-rules-invalid",
                    "hookEventName": "Stop",
                    "continuationActive": False,
                    "cwd": str(root),
                },
                env={"XDG_RUNTIME_DIR": str(runtime)},
            )
            self.assertEqual(ignored, {"decision": "stop"})

            (rules / "extra.md").write_text("---\ntrigger: always_on\n---\n" + ("x" * 24500))
            res = run_hook(
                "project-doc-budget.py",
                {
                    "conversationId": "agy-rules-valid",
                    "hookEventName": "Stop",
                    "continuationActive": False,
                    "cwd": str(root),
                },
                env={"XDG_RUNTIME_DIR": str(runtime)},
            )
            self.assertEqual(res["decision"], "continue")
            self.assertIn("extra.md", res["reason"])

        # Include expansion strips included YAML frontmatter before counting bytes.
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp).resolve()
            (root / ".git").mkdir()
            fm = "---\ntrigger: always_on\ndescription: " + ("d" * 120) + "\n---\n"
            (root / "inc.md").write_text(fm + ("y" * 23940))
            (root / "AGENTS.md").write_text("Hdr @[inc](inc.md)")
            runtime = root / "runtime"
            ok = run_hook(
                "project-doc-budget.py",
                {
                    "conversationId": "agy-inc-fm-ok",
                    "hookEventName": "Stop",
                    "continuationActive": False,
                    "cwd": str(root),
                },
                env={"XDG_RUNTIME_DIR": str(runtime)},
            )
            self.assertEqual(ok, {"decision": "stop"})

            (root / "inc.md").write_text(fm + ("y" * 24500))
            over = run_hook(
                "project-doc-budget.py",
                {
                    "conversationId": "agy-inc-fm-over",
                    "hookEventName": "Stop",
                    "continuationActive": False,
                    "cwd": str(root),
                },
                env={"XDG_RUNTIME_DIR": str(runtime)},
            )
            self.assertEqual(over["decision"], "continue")
            self.assertIn("AGENTS.md", over["reason"])

    def test_project_doc_budget_handles_non_git_workspace_added_workspace_and_rules_manifest(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = pathlib.Path(tmp).resolve()
            runtime = base / "runtime"
            # Non-git standalone workspace.
            standalone = base / "standalone"
            standalone.mkdir()
            (standalone / "AGENTS.md").write_bytes(b"s" * 24500)
            res1 = run_hook(
                "project-doc-budget.py",
                {
                    "conversationId": "agy-standalone",
                    "hookEventName": "Stop",
                    "continuationActive": False,
                    "cwd": str(standalone),
                },
                env={"XDG_RUNTIME_DIR": str(runtime)},
            )
            self.assertEqual(res1["decision"], "continue")
            self.assertIn("AGENTS.md", res1["reason"])

            # Second workspace in workspacePaths + .agents/rules.json pointing outside .agents/rules/.
            ws1 = base / "ws1"
            ws2 = base / "ws2"
            (ws1 / ".git").mkdir(parents=True)
            (ws2 / ".agents").mkdir(parents=True)
            external = ws2 / "custom-rules"
            external.mkdir()
            (external / "big.md").write_text("---\ntrigger: always_on\n---\n" + ("m" * 24500))
            (ws2 / ".agents/rules.json").write_text(json.dumps({"entries": [{"path": "custom-rules"}]}))
            res2 = run_hook(
                "project-doc-budget.py",
                {
                    "conversationId": "agy-multi-ws",
                    "hookEventName": "Stop",
                    "continuationActive": False,
                    "cwd": str(ws1),
                    "workspacePaths": [str(ws1), str(ws2)],
                },
                env={"XDG_RUNTIME_DIR": str(runtime)},
            )
            self.assertEqual(res2["decision"], "continue")
            self.assertIn("big.md", res2["reason"])


if __name__ == "__main__":
    unittest.main()
