#!/usr/bin/env python3
"""PreToolUse hook for Antigravity: refuse `read_file` on PDF files.

Antigravity sends PDFs read via `read_file` as binary `application/pdf` media in
the conversation history. A malformed, empty, or corrupted PDF (for example a
parser test fixture or an untrusted attachment) causes Gemini to reject every
subsequent request in that session with permanent HTTP 400 INVALID_ARGUMENT.
"""

import json
import os
import re
import stat
import sys
import urllib.parse

import hook_io

PDF_MAGIC = b"%PDF-"
_JSON_DELIM = re.compile(r'["{}\[\]]')
REASON_TEMPLATE = (
    "Refusing read_file on PDF file ({path}): Antigravity attaches PDFs as binary "
    "application/pdf media, and a malformed or corrupted PDF permanently breaks the "
    "session with HTTP 400 INVALID_ARGUMENT. Inspect raw PDF bytes/text with shell "
    "tools (`cat`, `sed`, `python3`, `pdftotext`, `qpdf`), or render pages to PNG "
    "and inspect images in a `self` subagent."
)
BAD_PATH_REASON = (
    "Refusing read_file with missing or invalid Path argument so a PDF cannot bypass "
    "the binary-media guard; pass a string file path."
)


def is_pdf_file(path: str) -> bool:
    cleaned = path.strip()
    if cleaned.lower().endswith(".pdf"):
        return True
    try:
        if os.path.islink(cleaned) and os.path.realpath(cleaned).lower().endswith(".pdf"):
            return True
        if not stat.S_ISREG(os.stat(cleaned).st_mode):
            return False
        flags = os.O_RDONLY | getattr(os, "O_BINARY", 0) | getattr(os, "O_NONBLOCK", 0) | getattr(os, "O_NOCTTY", 0)
        fd = os.open(cleaned, flags)
        try:
            st = os.fstat(fd)
            if not stat.S_ISREG(st.st_mode):
                return False
            buf = bytearray()
            while len(buf) < len(PDF_MAGIC):
                chunk = os.read(fd, len(PDF_MAGIC) - len(buf))
                if not chunk:
                    break
                buf.extend(chunk)
            return bytes(buf) == PDF_MAGIC
        finally:
            os.close(fd)
    except OSError:
        return False


def resolve_file_uri(cleaned: str) -> str | None:
    if cleaned[:7].lower() != "file://":
        return cleaned
    rest = cleaned[7:]
    if rest.startswith("/"):
        uri_path = rest
    elif rest[:10].lower() == "localhost/":
        uri_path = rest[9:]
    else:
        return cleaned
    for sep in ("?", "#"):
        idx = uri_path.find(sep)
        if idx >= 0:
            uri_path = uri_path[:idx]
    decoded = urllib.parse.unquote_to_bytes(uri_path)
    if b"\x00" in decoded:
        return None
    return os.fsdecode(decoded)


def refusal(data: dict) -> str | None:
    if hook_io.tool_name(data) != "read_file":
        return None
    inp = hook_io.tool_input(data)
    raw_path = inp.get("Path") if "Path" in inp else inp.get("path")
    if not isinstance(raw_path, str) or not raw_path.strip():
        return BAD_PATH_REASON
    cleaned = raw_path.strip()
    fs_path = resolve_file_uri(cleaned)
    if fs_path is None:
        return BAD_PATH_REASON
    if is_pdf_file(fs_path):
        return REASON_TEMPLATE.format(path=cleaned)
    return None


MAX_DEPTH = 512


def invalid_constant(token):
    raise ValueError(token)


def exceeds_depth(raw: str) -> bool:
    depth = 0
    pos = 0
    while (match := _JSON_DELIM.search(raw, pos)) is not None:
        token = match.group(0)
        pos = match.end()
        if token == '"':
            while True:
                end = raw.find('"', pos)
                if end < 0:
                    return False
                slashes = 0
                back = end - 1
                while back >= pos and raw[back] == "\\":
                    slashes += 1
                    back -= 1
                pos = end + 1
                if slashes % 2 == 0:
                    break
        elif token in "{[":
            depth += 1
            if depth > MAX_DEPTH:
                return True
        else:
            depth -= 1
    return False


def main() -> int:
    try:
        raw = sys.stdin.buffer.read().decode("utf-8")
        data = json.loads(raw, parse_constant=invalid_constant)
        if not isinstance(data, dict):
            raise ValueError("expected an object")
        if exceeds_depth(raw):
            print(json.dumps({"decision": "deny", "reason": "JSON nesting limit exceeded"}))
            return 0
    except (ValueError, RecursionError):
        print(json.dumps({"decision": "deny", "reason": "Expected a JSON object as hook input"}))
        return 0
    try:
        reason = refusal(data)
    except Exception as error:  # noqa: BLE001 - A crashed guard lets the read run; refuse it instead.
        reason = f"deny-read-pdf.py failed on this read ({error!r}); inspect the file with shell tools instead."
    hook_io.emit_pre_tool_use(data, reason)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
