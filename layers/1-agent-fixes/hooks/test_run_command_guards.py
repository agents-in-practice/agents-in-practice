import importlib
import io
import json
import os
import shlex
import signal
import time
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

HOOKS_DIR = Path(__file__).resolve().parent
SCRIPT = HOOKS_DIR / "run-command-guards.py"
HAS_NIXOS_HOOK = (HOOKS_DIR / "t3-nixos-rebuild.py").exists()
guards = importlib.import_module("run-command-guards")


def agy_cmd(command: str, cwd: str = "/tmp") -> dict:
    return {
        "conversationId": "conv-1",
        "hookEventName": "PreToolUse",
        "cwd": cwd,
        "toolCall": {"id": "call-1", "name": "run_command", "args": {"CommandLine": command, "Cwd": cwd}},
    }


def run_cli(payload: dict, *args: str, script: Path = SCRIPT) -> dict:
    result = subprocess.run(
        [sys.executable, str(script), *args],
        input=json.dumps(payload),
        text=True,
        capture_output=True,
        check=True,
    )
    return json.loads(result.stdout)


class CommandGuardsTest(unittest.TestCase):
    def test_portable_uses_only_exported_modules_and_effective_cwd(self):
        destructive = Mock()
        destructive.command_reason.return_value = "destructive"
        broad = Mock()
        broad.command_reason.return_value = None
        modules = {"deny-broad-process-match": broad, "deny-destructive": destructive}
        data = {"toolCall": {"name": "run_command", "args": {"Cwd": "/effective"}}, "cwd": "/other"}
        with patch.object(guards, "import_module", side_effect=modules.__getitem__):
            self.assertEqual(guards.refusal(data, "cmd", portable=True), "destructive")
        destructive.command_reason.assert_called_once_with("cmd", "/effective")

    def test_first_denial_short_circuits_without_calling_later_policies(self):
        broad = Mock()
        broad.command_reason.return_value = "first"
        later = Mock()
        with patch.object(guards, "import_module", side_effect=[broad, later]) as load:
            self.assertEqual(guards.refusal({}, "pgrep -f worker; git reset --hard", portable=True), "first")
        load.assert_called_once_with("deny-broad-process-match")
        later.command_reason.assert_not_called()

        out = run_cli(agy_cmd("pgrep -f worker; git reset --hard"), "--portable")
        self.assertEqual(out["decision"], "deny")
        self.assertIn("pgrep -f", out["reason"])

    def test_required_policy_failure_denies(self):
        broad = Mock()
        broad.command_reason.return_value = None
        for error in (ModuleNotFoundError(), RuntimeError(), subprocess.TimeoutExpired(["shfmt"], 3)):
            with patch.object(guards, "import_module", side_effect=[broad, error]):
                self.assertIn("t3-nixos-rebuild.py failed", guards.refusal({}, "cmd", portable=False))

    @unittest.skipUnless(os.name == "posix", "executable fixture uses a POSIX wrapper")
    def test_real_shfmt_timeout_and_dialect_budget(self):
        with tempfile.TemporaryDirectory() as directory:
            fake = Path(directory) / "shfmt"
            script_body = (
                "import os, sys, time\n"
                "with open(sys.argv[1] + '.calls', 'a') as log: print(sys.argv[3], file=log)\n"
                "time.sleep(float(os.environ['DELAY']))\n"
                "if sys.argv[3] == 'zsh': sys.exit(1)\n"
                "print('{}')\n"
            )
            fake.write_text(f"#!/bin/sh\nexec {shlex.quote(sys.executable)} -c {shlex.quote(script_body)} \"$0\" \"$@\"\n")
            fake.chmod(0o755)
            log = fake.with_suffix(".calls")
            for delay, dialects in (("6", ["zsh"]), ("2", ["zsh", "bash"])):
                log.write_text("")
                started = time.monotonic()
                result = subprocess.run([sys.executable, SCRIPT, "--portable"],
                                        input=json.dumps(agy_cmd("pgrep worker")), text=True,
                                        capture_output=True, check=True, timeout=5,
                                        env={**os.environ, "PATH": directory, "DELAY": delay})
                self.assertLess(time.monotonic() - started, 5)
                out = json.loads(result.stdout)
                self.assertEqual(out["decision"], "deny")
                self.assertIn("TimeoutExpired", out["reason"])
                self.assertEqual(log.read_text().splitlines(), dialects)

    @unittest.skipUnless(os.name == "posix", "signal termination test uses POSIX SIGTERM")
    def test_killed_or_crashed_shfmt_fails_closed_while_zsh_syntax_error_falls_back_to_bash(self):
        with tempfile.TemporaryDirectory() as directory:
            fake = Path(directory) / "shfmt"
            for mode, body in (
                ("sigterm", "import os, signal\nos.kill(os.getpid(), signal.SIGTERM)\n"),
                ("exit2", "import sys\nsys.exit(2)\n"),
            ):
                with self.subTest(mode=mode):
                    fake.write_text(f"#!/bin/sh\nexec {shlex.quote(sys.executable)} -c {shlex.quote(body)}\n")
                    fake.chmod(0o755)
                    result = subprocess.run([sys.executable, SCRIPT, "--portable"],
                                            input=json.dumps(agy_cmd("echo 'pgrep git'")), text=True,
                                            capture_output=True, check=True, timeout=5,
                                            env={**os.environ, "PATH": directory})
                    out = json.loads(result.stdout)
                    self.assertEqual(out["decision"], "deny")
                    self.assertIn("CalledProcessError", out["reason"])

            # Textual fallback would deny `echo 'pkill worker'` on the raw word `pkill`;
            # only consuming the successful Bash AST allows it.
            zsh_fail_body = (
                "import sys\n"
                "if sys.argv[2] == 'zsh': sys.exit(1)\n"
                "print('{}')\n"
            )
            fake.write_text(f"#!/bin/sh\nexec {shlex.quote(sys.executable)} -c {shlex.quote(zsh_fail_body)} \"$@\"\n")
            fake.chmod(0o755)
            result = subprocess.run([sys.executable, SCRIPT, "--portable"],
                                    input=json.dumps(agy_cmd("echo 'pkill worker'")), text=True,
                                    capture_output=True, check=True, timeout=5,
                                    env={**os.environ, "PATH": directory})
            self.assertEqual(json.loads(result.stdout), {"decision": "allow"})

    def test_shfmt_without_zsh_uses_bash(self):
        import shell_calls

        unsupported = b'invalid value "zsh" for flag -ln: unknown shell language variant: "zsh"\nusage: shfmt'
        results = [subprocess.CompletedProcess([], 2, stderr=unsupported),
                   subprocess.CompletedProcess([], 0, stdout=b'{"Type":"File"}')]
        with patch.object(shell_calls.subprocess, "run", side_effect=results) as run:
            self.assertEqual(shell_calls.parse("true"), {"Type": "File"})
        self.assertEqual([call.args[0][2] for call in run.call_args_list], ["zsh", "bash"])

    def test_unrelated_zsh_exit_2_does_not_retry_bash(self):
        import shell_calls

        results = [subprocess.CompletedProcess([], 2, stderr=b"shfmt: internal error\n"),
                   subprocess.CompletedProcess([], 0, stdout=b'{"Type":"File"}')]
        with patch.object(shell_calls.subprocess, "run", side_effect=results) as run:
            with self.assertRaises(subprocess.CalledProcessError):
                shell_calls.parse("true")
        self.assertEqual([call.args[0][2] for call in run.call_args_list], ["zsh"])

    @unittest.skipUnless(HAS_NIXOS_HOOK, "requires machine-specific guard")
    def test_all_policies_share_parse(self):
        import shell_calls
        command = "echo 'pgrep sudo nixos-rebuild git'"
        rebuild = importlib.import_module("t3-nixos-rebuild")
        buf = io.StringIO()
        with (patch.object(rebuild, "no_new_privs", return_value=True),
              patch.object(sys, "stdin", io.StringIO(json.dumps(agy_cmd(command)))),
              patch.object(sys, "stdout", buf),
              patch.object(shell_calls, "_parse", wraps=shell_calls._parse) as parse):
            self.assertEqual(guards.main([]), 0)
            self.assertEqual(json.loads(buf.getvalue()), {"decision": "allow"})
            parse.assert_called_once()

    def test_cli_portable_in_isolated_export_dir_allows_and_denies(self):
        with tempfile.TemporaryDirectory() as tmp:
            export_dir = Path(tmp)
            for name in ("hook_io.py", "shell_calls.py", "deny-broad-process-match.py", "deny-destructive.py", "run-command-guards.py"):
                shutil.copy2(HOOKS_DIR / name, export_dir / name)
            exported_script = export_dir / "run-command-guards.py"
            self.assertEqual(run_cli(agy_cmd("echo ok"), "--portable", script=exported_script), {"decision": "allow"})
            denied = run_cli(agy_cmd("rm -rf /var/example"), "--portable", script=exported_script)
            self.assertEqual(denied["decision"], "deny")
            self.assertIn("trash", denied["reason"].lower())
            missing = run_cli(agy_cmd("echo ok"), script=exported_script)
            self.assertEqual(missing["decision"], "deny")
            self.assertIn("t3-nixos-rebuild.py failed", missing["reason"])

    def test_cli_invalid_or_duplicate_args_fail_closed_with_argument_error(self):
        for bad_args in (("--portble",), ("--portable", "--portable"), ("extra",)):
            with self.subTest(bad_args=bad_args):
                out = run_cli(agy_cmd("echo ok"), *bad_args)
                self.assertEqual(out["decision"], "deny")
                self.assertIn("unsupported arguments", out["reason"])

    def test_bad_flags_precede_input_handling(self):
        for data in (b"", b"{", b"null"):
            result = subprocess.run([sys.executable, SCRIPT, "--typo"], input=data,
                                    capture_output=True, check=True)
            out = json.loads(result.stdout)
            self.assertEqual(out["decision"], "deny")
            self.assertIn("unsupported arguments", out["reason"])

    @unittest.skipUnless(HAS_NIXOS_HOOK, "t3-nixos-rebuild.py is machine-specific and not shipped in portable exports")
    def test_cli_full_mode_enforces_nixos_rebuild_denial_and_delegation_timeout_denies(self):
        rebuild = importlib.import_module("t3-nixos-rebuild")
        driver = (
            "import importlib, sys\n"
            f"sys.path.insert(0, {str(HOOKS_DIR)!r})\n"
            "r = importlib.import_module('t3-nixos-rebuild')\n"
            "r.no_new_privs = lambda: True\n"
            "g = importlib.import_module('run-command-guards')\n"
            "raise SystemExit(g.main([]))\n"
        )
        result = subprocess.run(
            [sys.executable, "-c", driver],
            input=json.dumps(agy_cmd("sudo nixos-rebuild switch")),
            text=True,
            capture_output=True,
            check=True,
        )
        self.assertEqual(json.loads(result.stdout), {"decision": "deny", "reason": rebuild.REASON})

        # Standalone Claude delegation guard also fails closed on shfmt TimeoutExpired.
        del_driver = (
            "import importlib, os, subprocess, sys\n"
            f"sys.path.insert(0, {str(HOOKS_DIR)!r})\n"
            "os.environ['CLAUDE_PROJECT_DIR'] = '/tmp'\n"
            "import shell_calls\n"
            "shell_calls.subprocess.run = lambda *a, **kw: (_ for _ in ()).throw(subprocess.TimeoutExpired(['shfmt'], 3))\n"
            "d = importlib.import_module('delegation-limits')\n"
            "raise SystemExit(d.main())\n"
        )
        del_res = subprocess.run(
            [sys.executable, "-c", del_driver],
            input=json.dumps({"hook_event_name": "PreToolUse", "tool_name": "Bash", "tool_input": {"command": "gh run watch 1"}}),
            text=True,
            capture_output=True,
            check=True,
        )
        del_out = json.loads(del_res.stdout)
        self.assertEqual(del_out["hookSpecificOutput"]["permissionDecision"], "deny")
        self.assertIn("TimeoutExpired", del_out["hookSpecificOutput"]["permissionDecisionReason"])


if __name__ == "__main__":
    unittest.main()
