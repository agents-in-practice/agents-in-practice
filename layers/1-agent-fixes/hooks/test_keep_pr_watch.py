import importlib.util
import pathlib
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("hook", pathlib.Path(__file__).with_name("keep-pr-watch.py"))
hook = importlib.util.module_from_spec(spec)
spec.loader.exec_module(hook)

UNWATCH = "mcp__t3-code__unwatch_pull_request"
URL = "https://github.com/example/tool/pull/42"


def state_of(value):
    calls = []

    def state(args):
        calls.append(args)
        if isinstance(value, Exception):
            raise value
        return value

    return state, calls


def checks_of(*buckets):
    calls = []

    def checks(args):
        calls.append(args)
        return [{"name": f"check {i}", "bucket": bucket} for i, bucket in enumerate(buckets)]

    return checks, calls


def unwatch(tool_input, state, checks=None):
    return hook.refusal({"tool_name": UNWATCH, "tool_input": tool_input}, state, checks or checks_of("pass")[0])


class Refusal(unittest.TestCase):
    def test_open_pull_request_with_unfinished_or_failed_checks_stays_watched(self):
        for bucket in ("pending", "fail", "cancel"):
            with self.subTest(bucket=bucket):
                state, _ = state_of("OPEN")
                checks, _ = checks_of("pass", bucket, "skipping")
                reason = unwatch({"url": URL}, state, checks)
                self.assertIn(f"check 1: {bucket}", reason)
                self.assertNotIn("check 0", reason)

    def test_open_pull_request_with_every_check_green_may_be_unwatched(self):
        for buckets in (("pass", "skipping"), ()):
            with self.subTest(buckets=buckets):
                state, _ = state_of("OPEN")
                checks, _ = checks_of(*buckets)
                self.assertIsNone(unwatch({"url": URL}, state, checks))

    def test_merged_or_closed_may_be_unwatched_without_reading_checks(self):
        for value in ("MERGED", "CLOSED"):
            with self.subTest(state=value):
                state, _ = state_of(value)
                checks, calls = checks_of("pending")
                self.assertIsNone(unwatch({"url": URL}, state, checks))
                self.assertEqual(calls, [])

    def test_unknown_and_invalid_utf8_states_keep_watch(self):
        for value in ("", "FUTURE"):
            self.assertIn("keep watching", unwatch({"url": URL}, state_of(value)[0]))
        result = hook.subprocess.CompletedProcess([], 0, b"OP\xffEN", b"")
        with patch.object(hook.hook_io, "path_executable", return_value="/tools/gh"), patch.object(hook.subprocess, "run", return_value=result):
            self.assertIn("keep watching", unwatch({"url": URL}, hook.pr_state))

    def test_both_streams_must_decode_before_unwatch(self):
        for closed, status, stdout, stderr in (
            (True, 0, b"CLOSED", b""),
            (False, 0, b'[{"name":"build","bucket":"pass"}]', b""),
            (False, 1, b"", b"no checks reported"),
        ):
            for valid in (True, False):
                out = stdout + (b"\xff" if status and not valid else b"")
                err = stderr + (b"\xff" if not status and not valid else b"")
                result = hook.subprocess.CompletedProcess([], status, out, err)
                with self.subTest(stdout=stdout, valid=valid), patch.object(hook, "gh", return_value=result):
                    state = hook.pr_state if closed else state_of("OPEN")[0]
                    reason = unwatch({"url": URL}, state, hook.pr_checks)
                    if valid:
                        self.assertIsNone(reason)
                    else:
                        self.assertIn("keep watching", reason)

    def test_unreadable_state_or_checks_keeps_the_watch(self):
        state, _ = state_of(RuntimeError("HTTP 502"))
        self.assertIn("HTTP 502", unwatch({"url": URL}, state))

        def broken(args):
            raise RuntimeError("HTTP 504")

        state, _ = state_of("OPEN")
        self.assertIn("HTTP 504", unwatch({"url": URL}, state, broken))

    def test_no_checks_reported_reads_as_none(self):
        result = hook.subprocess.CompletedProcess([], 1, b"", b"no checks reported on the 'main' branch\n")
        original = hook.gh
        hook.gh = lambda *args: result
        try:
            self.assertEqual(hook.pr_checks([URL]), [])
            result.stderr = b"no checks reported\xff"
            self.assertIn("keep watching", unwatch({"url": URL}, state_of("OPEN")[0], hook.pr_checks))
            result.stderr = b"HTTP 502"
            with self.assertRaisesRegex(RuntimeError, "HTTP 502"):
                hook.pr_checks([URL])
        finally:
            hook.gh = original

    def test_repository_and_number_name_the_pull_request(self):
        state, calls = state_of("OPEN")
        checks, check_calls = checks_of("pass")
        unwatch({"repository": "example/tool", "number": 42}, state, checks)
        unwatch({"host": "github.com", "repository": "example/tool", "number": 42}, state, checks)
        expected = [["42", "-R", "example/tool"], ["42", "-R", "github.com/example/tool"]]
        self.assertEqual(calls, expected)
        self.assertEqual(check_calls, expected)

    def test_unnamed_pull_request_is_refused(self):
        state, calls = state_of("MERGED")
        self.assertEqual(unwatch({}, state), hook.NO_TARGET)
        self.assertEqual(calls, [])

    def test_other_tools_pass(self):
        state, calls = state_of("OPEN")
        self.assertIsNone(hook.refusal({"tool_name": "mcp__t3-code__watch_pull_request",
                                        "tool_input": {"url": URL}}, state))
        self.assertEqual(calls, [])


if __name__ == "__main__":
    unittest.main()
