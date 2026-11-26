import importlib.util
import io
import json
import pathlib
import shutil
import sys
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("hook", pathlib.Path(__file__).with_name("project-doc-budget.py"))
hook = importlib.util.module_from_spec(spec)
spec.loader.exec_module(hook)

LIMIT = 100


class Report(unittest.TestCase):
    def setUp(self):
        self.tmp = pathlib.Path(tempfile.mkdtemp()).resolve()
        self.addCleanup(shutil.rmtree, self.tmp)
        self.root = self.tmp / "project"
        (self.root / ".git").mkdir(parents=True)
        self.sub = self.root / "app"
        self.sub.mkdir()
        self.markers = self.tmp / "markers"

    def write(self, folder, size):
        (folder / "AGENTS.md").write_bytes(b"x" * size)

    def stop(self, cwd=None, session="s1", active=False):
        event = {"cwd": str(cwd or self.sub), "session_id": session, "stop_hook_active": active}
        return hook.report(event, LIMIT, self.markers)

    def test_files_from_root_to_cwd_count_together(self):
        self.write(self.root, 60)
        self.write(self.sub, 60)
        reason = self.stop()
        self.assertIn("120 bytes", reason)
        self.assertIn(str(self.root / "AGENTS.md"), reason)

    def test_within_budget_passes(self):
        self.write(self.root, LIMIT)
        self.assertIsNone(self.stop())

    def test_a_file_outside_the_chain_does_not_count(self):
        self.write(self.root, 60)
        other = self.root / "other"
        other.mkdir()
        self.write(other, 60)
        self.assertIsNone(self.stop())

    def test_override_shadows_standard_file(self):
        self.write(self.root, LIMIT + 1)
        override = self.root / "AGENTS.override.md"
        override.write_text("")
        self.assertIsNone(self.stop())
        override.write_text("x" * (LIMIT + 1))
        self.assertIn(str(override), self.stop())

    def test_runtime_falls_back_to_system_temp(self):
        self.write(self.sub, hook.DEFAULT_BUDGET + 1)
        event = {"cwd": str(self.sub), "session_id": "temp-fallback"}
        with (patch.dict(hook.os.environ, {"CODEX_HOME": str(self.tmp)}, clear=True),
              patch.object(hook.tempfile, "gettempdir", return_value=str(self.tmp)),
              patch.object(sys, "stdin", io.StringIO(json.dumps(event))),
              patch.object(sys, "stdout", io.StringIO())):
            hook.main()
        self.assertTrue((self.tmp / "agents-in-practice/project-doc-budget/temp-fallback").is_file())

    def test_fallback_must_be_one_filename(self):
        (self.sub / "TEAM.md").touch()
        for name in ("app/TEAM.md", r"app\TEAM.md"):
            self.assertEqual(hook.project_docs(self.root, (name,)), [])
        with patch.object(pathlib.Path, "is_file", autospec=True, return_value=False) as probe:
            hook.project_docs(self.root, (r"app\TEAM.md", "app:stream", "app/TEAM.md"), is_windows=True)
            self.assertEqual([args[0].name for args, _ in probe.call_args_list], ["AGENTS.override.md", "AGENTS.md"])

    @unittest.skipIf(hook.os.name == "nt", "literal POSIX filename")
    def test_posix_fallback_allows_backslash_and_colon(self):
        for name in (r"team\rules", "team:rules"):
            candidate = self.sub / name
            candidate.touch()
            self.assertEqual(hook.project_docs(self.sub, (name,), is_windows=False), [candidate])
            self.assertEqual(hook.project_docs(self.sub, (name,), is_windows=True), [])

    def test_windows_trust_precedence(self):
        lower = r"c:\work\repo"
        for entries in (
            [(r"C:\Work\Repo", "untrusted"), (lower, "trusted")],
            [(r"C:\WORK\REPO", None), (r"C:\Work\Repo", "trusted"), (r"c:\Work\Repo", "untrusted")],
        ):
            for order in (entries, reversed(entries)):
                config = self.tmp / "config.toml"
                config.write_text("".join(f'[projects.{json.dumps(key)}]\n' +
                                          (f'trust_level = "{level}"\n' if level else "")
                                          for key, level in order))
                levels = hook.project_trust_levels(hook.read_config(config), is_windows=True)
                self.assertEqual(levels[lower], "trusted")

    def test_windows_trust_folds_ascii_case(self):
        self.root = self.root / "Élodie"
        (self.root / ".git").mkdir(parents=True)
        self.sub = self.root / "app"
        self.sub.mkdir()
        local = self.root / ".codex"
        local.mkdir()
        (local / "config.toml").write_text("project_doc_max_bytes = 17")
        key = json.dumps("".join(c.swapcase() if c.isascii() else c for c in str(self.root)))
        unicode_other = json.dumps(str(self.root).replace("Élodie", "élodie"))
        with patch.dict(hook.os.environ, CODEX_HOME=str(self.tmp)):
            for level in ("trusted", "untrusted"):
                other_level = "untrusted" if level == "trusted" else "trusted"
                (self.tmp / "config.toml").write_text(
                    f'[projects.{unicode_other}]\ntrust_level = "{other_level}"\n'
                    f'[projects.{key}]\ntrust_level = "{level}"\n'
                )
                config = hook.codex_config(self.sub, is_windows=True)
                self.assertEqual(config.get("_untrusted", False), level == "untrusted")
                self.assertEqual(config.get("project_doc_max_bytes"), 17 if level == "trusted" else None)
                exact = hook.codex_config(self.sub, is_windows=False)
                self.assertNotIn("_untrusted", exact)
                self.assertNotIn("project_doc_max_bytes", exact)

    def test_trust_uses_alias_after_canonical_spelling(self):
        alias = self.tmp / "alias"
        try:
            alias.symlink_to(self.root, target_is_directory=True)
        except OSError as error:
            if getattr(error, "winerror", None) == 1314:
                self.skipTest("directory symlink privilege required")
            raise
        config = self.tmp / "config.toml"
        alias_entry = f'[projects.{json.dumps(str(alias))}]\ntrust_level = "untrusted"\n'
        with patch.dict(hook.os.environ, CODEX_HOME=str(self.tmp)):
            config.write_text(alias_entry)
            self.assertTrue(hook.codex_config(alias / "app")["_untrusted"])
            config.write_text(alias_entry + f'[projects.{json.dumps(str(self.root))}]\ntrust_level = "trusted"\n')
            self.assertNotIn("_untrusted", hook.codex_config(alias / "app"))

    def test_workspace_without_cwd_counts_crlf_in_rules_and_includes(self):
        rule = self.root / "AGENTS.md"
        event = {"conversationId": "crlf", "workspacePaths": [str(self.root)]}
        exact = b"x\r\n" * 8000
        rule.write_bytes(exact)
        self.assertIsNone(hook.report(event, LIMIT, self.markers))
        rule.write_bytes(exact + b"x")
        self.assertIn("24001 B", hook.report(event, LIMIT, self.markers))
        (self.root / "included.txt").write_bytes(exact)
        rule.write_bytes(b"@[body](included.txt)\r\n")
        event["conversationId"] = "include"
        self.assertIn("24002 B", hook.report(event, LIMIT, self.markers))

    def test_configured_fallback(self):
        (self.sub / "TEAM.md").write_text("x" * (LIMIT + 1))
        config = self.tmp / "config.toml"
        config.write_text('project_doc_max_bytes = 100\nproject_doc_fallback_filenames = ["TEAM.md"]')
        payload = json.dumps({"cwd": str(self.sub)})
        output = io.StringIO()
        with (patch.object(hook, "codex_config", return_value=hook.read_config(config)),
              patch.object(sys, "stdin", io.StringIO(payload)), patch.object(sys, "stdout", output),
              patch.dict(hook.os.environ, XDG_RUNTIME_DIR=str(self.tmp))):
            hook.main()
        self.assertIn("TEAM.md", json.loads(output.getvalue())["reason"])

    def test_trusted_project_settings_override_codex_home(self):
        (self.root / ".git").rename(self.root / "ROOT")
        config = self.tmp / "config.toml"
        config.write_text(f'project_root_markers = ["ROOT"]\nproject_doc_max_bytes = 30\n'
                          f'project_doc_fallback_filenames = ["GLOBAL.md"]\n[projects.{json.dumps(str(self.root))}]\ntrust_level = "trusted"')
        (self.sub / "LOCAL_ROOT").touch()
        local = self.root / ".codex"
        local.mkdir()
        (local / "config.toml").write_text('project_root_markers = ["LOCAL_ROOT"]\nproject_doc_max_bytes = 12\nproject_doc_fallback_filenames = ["LOCAL.md"]')
        for name in ("GLOBAL.md", "LOCAL.md"):
            (self.root / name).write_text("x" * 40)
        with patch.dict(hook.os.environ, CODEX_HOME=str(self.tmp), XDG_RUNTIME_DIR=str(self.tmp)):
            payload = json.dumps({"cwd": str(self.sub), "session_id": "first"})
            output = io.StringIO()
            with patch.object(sys, "stdin", io.StringIO(payload)), patch.object(sys, "stdout", output):
                hook.main()
            reason = json.loads(output.getvalue())["reason"]
            self.assertIn("LOCAL.md", reason)
            self.assertIn("first 12", reason)

            config.write_text(config.read_text().replace('"trusted"', '"untrusted"'))
            payload = json.dumps({"cwd": str(self.sub), "session_id": "second"})
            output = io.StringIO()
            with patch.object(sys, "stdin", io.StringIO(payload)), patch.object(sys, "stdout", output):
                hook.main()
            self.assertEqual(output.getvalue(), "")

    def test_zero_budget_and_whitespace_override_are_silent(self):
        self.write(self.root, 150)
        self.assertIsNone(hook.report({"cwd": str(self.sub), "session_id": "z"}, 0, self.tmp / "m"))
        (self.root / "AGENTS.override.md").write_text(" " * 90)
        self.write(self.sub, 30)
        self.assertIsNone(self.stop())

    def test_linked_worktree_inherits_primary_trust(self):
        wt = self.tmp / "wt"
        wt.mkdir()
        gitdir = self.root / ".git/worktrees/wt"
        gitdir.mkdir(parents=True)
        (wt / ".git").write_text(f"gitdir: {gitdir}\n")
        (wt / ".codex").mkdir()
        (wt / ".codex/config.toml").write_text("project_doc_max_bytes = 20\n")
        (wt / "AGENTS.md").write_text("x" * 30)
        config = self.tmp / "config.toml"
        config.write_text(f'project_doc_max_bytes = 100\n[projects.{json.dumps(str(self.root))}]\ntrust_level = "trusted"\n')
        with patch.dict(hook.os.environ, CODEX_HOME=str(self.tmp), XDG_RUNTIME_DIR=str(self.tmp)):
            payload = json.dumps({"cwd": str(wt), "session_id": "wt1"})
            output = io.StringIO()
            with patch.object(sys, "stdin", io.StringIO(payload)), patch.object(sys, "stdout", output):
                hook.main()
        self.assertIn("first 20", json.loads(output.getvalue())["reason"])

    def test_once_per_session(self):
        self.write(self.root, 150)
        self.assertIsNotNone(self.stop())
        self.write(self.root, 160)
        self.assertIsNone(self.stop())
        self.assertIsNotNone(self.stop(session="s2"))

    def test_a_held_stop_is_let_through(self):
        self.write(self.root, 150)
        self.assertIsNone(self.stop(active=True))

    def test_outside_git_checks_cwd(self):
        bare = self.tmp / "bare"
        bare.mkdir()
        self.write(bare, 150)
        self.assertIn("150 bytes", self.stop(cwd=bare))

    def test_budget_reads_codex_config(self):
        config = self.tmp / "config.toml"
        self.assertEqual(hook.read_config(config), {})
        config.write_text("project_doc_max_bytes = 4096\n")
        self.assertEqual(hook.read_config(config)["project_doc_max_bytes"], 4096)


if __name__ == "__main__":
    unittest.main()
