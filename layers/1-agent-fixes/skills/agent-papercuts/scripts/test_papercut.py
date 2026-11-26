import contextlib
import io
import hashlib
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

import papercut


class ReadOnlyCommandsTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.database = Path(self.temp.name) / "store" / "events.sqlite3"

    def call(self, *arguments):
        stdout, stderr = io.StringIO(), io.StringIO()
        with (
            patch.object(papercut, "DEFAULT_DB", self.database),
            patch("sys.argv", ["papercut", *arguments]),
            contextlib.redirect_stdout(stdout),
            contextlib.redirect_stderr(stderr),
        ):
            result = papercut.main()
        return result, stdout.getvalue(), stderr.getvalue()

    def populate(self):
        result, output, error = self.call(
            "add", "--doing", "inspect a fixture", "--friction", "fixture friction"
        )
        self.assertEqual((result, error), (0, ""))
        return json.loads(output)["id"]

    def snapshot(self):
        return (
            hashlib.sha256(self.database.read_bytes()).hexdigest(),
            self.database.stat().st_mode,
            self.database.stat().st_mtime_ns,
            self.database.parent.stat().st_mode,
            sorted(p.name for p in self.database.parent.iterdir()),
        )

    def test_missing_store_is_not_created_by_queries(self):
        for arguments in (("stats",), ("list", "--all-repos"), ("groups", "--all-repos")):
            with self.subTest(arguments=arguments):
                result, _, error = self.call(*arguments)
                self.assertEqual(result, 1)
                self.assertTrue(error)
                self.assertFalse(self.database.parent.exists())

    def test_queries_preserve_contents_permissions_and_mtime(self):
        self.populate()
        self.database.chmod(0o640)
        self.database.parent.chmod(0o750)
        before = self.snapshot()
        for arguments in (("stats",), ("list", "--all-repos"), ("groups", "--all-repos")):
            with self.subTest(arguments=arguments):
                result, _, error = self.call(*arguments)
                self.assertEqual((result, error), (0, ""))
                self.assertEqual(self.snapshot(), before)

    def test_query_does_not_migrate_an_older_schema(self):
        self.populate()
        with contextlib.closing(sqlite3.connect(self.database)) as connection, connection:
            connection.execute("PRAGMA user_version = 2")
        before = self.snapshot()
        result, _, error = self.call("stats")
        self.assertEqual(result, 1)
        self.assertIn("init", error)
        self.assertEqual(self.snapshot(), before)

    def test_truncated_list_and_groups_report_the_limit(self):
        self.populate()
        self.call("add", "--doing", "inspect another fixture", "--friction", "another friction")
        for command in ("list", "groups"):
            result, output, error = self.call(command, "--all-repos", "--limit", "1", "--format", "json")
            self.assertEqual(result, 0)
            self.assertEqual(len(json.loads(output)), 1)
            self.assertIn("truncated", error)

    def test_add_and_close_still_work(self):
        event_id = self.populate()
        result, _, error = self.call("close", "--status", "resolved", "--note", "fixture validated", event_id)
        self.assertEqual((result, error), (0, ""))
        result, output, error = self.call("stats")
        self.assertEqual((result, error), (0, ""))
        self.assertEqual(json.loads(output)["resolved"], 1)


if __name__ == "__main__":
    unittest.main()
