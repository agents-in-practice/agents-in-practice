import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HOOK = Path(__file__).resolve().parent / "deny-read-pdf.py"


def agy_read(path) -> dict:
    args = {} if path is None else {"Path": path}
    return {
        "conversationId": "conv-1",
        "hookEventName": "PreToolUse",
        "toolCall": {"id": "call-1", "name": "read_file", "args": args},
    }


class PdfCases:
    def raw(self, data):
        return subprocess.run(self.command, input=data, capture_output=True, check=True, timeout=5).stdout

    def run_hook(self, event):
        return json.loads(self.raw(json.dumps(event).encode()))

    def test_escaped_and_false_matches(self):
        for path in (r"x\u002epdf", r"x.\u0050\u0044\u0046", r"x\u0000"):
            wire = json.dumps(agy_read("replace")).replace("replace", path)
            self.assertEqual(json.loads(self.raw(wire.encode()))["decision"], "deny")
        event = agy_read("😀.txt")
        event["lastUserInput"] = json.dumps(agy_read("x.pdf"))
        event["decoy"] = agy_read("x.pdf")
        self.assertEqual(self.run_hook(event), {"decision": "allow"})

    def test_escaped_path_in_reason(self):
        path = 'a"b\\c\nd.pdf'
        self.assertIn(f"({path})", self.run_hook(agy_read(path))["reason"])

    def test_path_precedence(self):
        for args, decision in (({"path": "x.pdf"}, "deny"), ({"Path": "ok", "path": "x.pdf"}, "allow"),
                               ({"Path": None, "path": "ok"}, "deny")):
            event = agy_read(None)
            event["toolCall"]["args"] = args
            self.assertEqual(self.run_hook(event)["decision"], decision)

    def test_large_unrelated_string(self):
        for payload in ("a" * (17 * 1024 * 1024), 'a\n"' * (3 * 1024 * 1024)):
            for path, expected in (("notes.txt", "allow"), ("broken.pdf", "deny")):
                with self.subTest(kind=payload[:3], path=path):
                    event = {"lastUserInput": payload, **agy_read(path)}
                    self.assertEqual(self.run_hook(event)["decision"], expected)

    def test_malformed(self):
        for data in (b"", b"{", b'{"toolCall": {},}', b'{"toolCall": {}} extra',
                     b"{}\0", b"null", b"[]", b"0", b'{"x":NaN}', b'{"s":"\xff"}'):
            with self.subTest(data=data):
                self.assertEqual(json.loads(self.raw(data))["decision"], "deny")

    def test_denies_pdf_extension_case_insensitively(self):
        for path in ("/tmp/broken.pdf", "/tmp/REPORT.PDF", "  /tmp/fixture.Pdf  ", "\u2003file.pdf\u00a0"):
            with self.subTest(path=path):
                out = self.run_hook(agy_read(path))
                self.assertEqual(out["decision"], "deny")
                self.assertIn("application/pdf", out["reason"])

    def test_denies_extensionless_file_with_pdf_magic_header(self):
        with tempfile.TemporaryDirectory() as tmp:
            blob = Path(tmp) / "attachment_😀"
            blob.write_bytes(b"%PDF-1.7\n1 0 obj\n<<>>\nendobj\n")
            out = self.run_hook(agy_read(str(blob)))
            self.assertEqual(out["decision"], "deny")

    def test_file_uri_paths(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            blob = root / "my blob"
            blob.write_bytes(b"%PDF-1.7\n")
            note = root / "plain note.txt"
            note.write_text("hello\n", encoding="utf-8")
            link = root / "uri_link"
            target = root / "malformed.pdf"
            target.write_bytes(b"corrupt")
            os.symlink(target, link)

            for uri, expected in (
                (f"file://{tmp}/my%20blob", "deny"),
                (f"FILE://LOCALHOST{tmp}/my%20blob", "deny"),
                (f"file://{tmp}/uri_link", "deny"),
                (f"file://{tmp}/broken.pdf?page=1#L2", "deny"),
                (f"file://{tmp}/broken%2epdf", "deny"),
                (f"file://{tmp}/bad%00.txt", "deny"),
                (f"file://{tmp}/plain%20note.txt", "allow"),
                (f"file://{tmp}/plain%20note.txt?raw=1#L1", "allow"),
            ):
                with self.subTest(uri=uri):
                    self.assertEqual(self.run_hook(agy_read(uri))["decision"], expected)

    def test_denies_symlink_pointing_to_pdf(self):
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / "malformed.pdf"
            target.write_bytes(b"not even a valid header")
            link = Path(tmp) / "fixture_link"
            os.symlink(target, link)
            out = self.run_hook(agy_read(str(link)))
            self.assertEqual(out["decision"], "deny")

    @unittest.skipUnless(os.name == "posix", "POSIX symlinks")
    def test_unresolved_symlinks(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "indirect").symlink_to("missing/../absent.PDF")
            (root / "link").symlink_to("absent-dir/../indirect")
            (root / "text").symlink_to("missing.txt")
            (root / "cycle").symlink_to("cycle")
            for name, expected in (("link", "deny"), ("text", "allow"), ("cycle", "allow")):
                self.assertEqual(self.run_hook(agy_read(str(root / name)))["decision"], expected)

    def test_allows_regular_text_and_non_pdf_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            note = Path(tmp) / "readme.md"
            note.write_text("# Notes mentioning foo.pdf\n", encoding="utf-8")
            out = self.run_hook(
                {
                    **agy_read(str(note)),
                    "lastUserInput": "Please check broken.pdf and readme.md",
                }
            )
            self.assertEqual(out, {"decision": "allow"})

    def test_allows_nonexistent_non_pdf_path(self):
        out = self.run_hook(agy_read("/tmp/does-not-exist-12345.rs"))
        self.assertEqual(out, {"decision": "allow"})

    def test_denies_missing_or_non_string_path_fail_closed(self):
        for bad in (None, "", "   ", 123):
            with self.subTest(bad=bad):
                out = self.run_hook(agy_read(bad))
                self.assertEqual(out["decision"], "deny")

    def test_ignores_other_tools(self):
        out = self.run_hook(
            {
                "conversationId": "conv-1",
                "hookEventName": "PreToolUse",
                "toolCall": {"id": "call-1", "name": "run_command", "args": {"CommandLine": "cat foo.pdf"}},
            }
        )
        self.assertEqual(out, {"decision": "allow"})

    def test_container_depth(self):
        for depth, decision in ((512, "allow"), (513, "deny")):
            for inner in (b"[]", b"[1]", b"{}", b'{"x":0}'):
                nested = b"[" * (depth - 2) + inner + b"]" * (depth - 2)
                for tail in (b"}", b',"extra":null}'):
                    event = b'{"toolCall":{"name":"read_file","args":{"Path":"ok.txt"}},"extra":' + nested + tail
                    self.assertEqual(json.loads(self.raw(event))["decision"], decision)

    @unittest.skipUnless(hasattr(os, "mkfifo"), "FIFO test requires POSIX")
    def test_fifo_does_not_block(self):
        with tempfile.TemporaryDirectory() as tmp:
            fifo = Path(tmp) / "pipe.txt"
            os.mkfifo(fifo)
            out = self.run_hook(agy_read(str(fifo)))
            self.assertEqual(out, {"decision": "allow"})


class PythonPdfTest(PdfCases, unittest.TestCase):
    command = [sys.executable, HOOK]


def compile_pdf_hook(directory):
    binary = Path(directory) / "hooks/.bin/deny-read-pdf"
    binary.parent.mkdir(parents=True)
    subprocess.run(["cc", "-std=c11", "-O2", "-Wall", "-Wextra", "-Werror",
                    str(HOOK.with_suffix(".c")), "-o", str(binary)], check=True)
    return binary


@unittest.skipUnless(HOOK.with_suffix(".c").exists(), "portable export uses Python")
class NativePdfTest(PdfCases, unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        directory = tempfile.TemporaryDirectory()
        cls.addClassCleanup(directory.cleanup)
        cls.command = [compile_pdf_hook(directory.name)]

    def test_invalid_tokens_are_denied(self):
        for token in (b'01', b'-', b'1.', b'2e+', b'NaN', b'false0', b'[1,]', b'"\xc0\x80"', br'"\q"'):
            with self.subTest(token=token):
                self.assertEqual(json.loads(self.raw(b'{"extra":' + token + b'}'))["decision"], "deny")

    def test_later_object_members_replace_earlier_values(self):
        data = br'{"toolCall":{"name":"read_file","args":{"Path":"x.pdf"},"args":{"path":"ok"}}}'
        self.assertEqual(json.loads(self.raw(data)), {"decision": "allow"})


if __name__ == "__main__":
    unittest.main()
