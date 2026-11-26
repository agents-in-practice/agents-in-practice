#!/usr/bin/env python3
"""PreToolUse hook for Claude Code and Codex: redirect `sudo nixos-rebuild` inside T3 Code.

T3 Code runs in bwrap, which sets no_new_privs for everything inside, so sudo and
run0 fail there. Leave host rebuilds to the administrator. Only a real call is refused: the command is parsed
with shfmt, so the words inside quoted text or a heredoc do not count.
"""

import json
import os
import re
import sys

import hook_io
import shell_calls

REASON = "This sandbox cannot rebuild the host. Ask the host administrator to run the approved rebuild."


def no_new_privs() -> bool:
    with open("/proc/self/status") as status:
        return any(line.split() == ["NoNewPrivs:", "1"] for line in status)


def text(word: dict) -> str:
    return "".join(text(p) if p.get("Type") == "DblQuoted" else p.get("Value", "") for p in word.get("Parts", []))


def words(call: dict) -> list[str]:
    return [text(w) for w in call.get("Args", [])]


def calls(node):
    if isinstance(node, list):
        for item in node:
            yield from calls(item)
    elif isinstance(node, dict):
        if node.get("Type") == "CallExpr":
            yield words(node)
        for value in node.values():
            yield from calls(value)


def refused(args: list[str]) -> bool:
    names = [os.path.basename(arg) for arg in args]
    return bool(names) and names[0] in {"sudo", "run0"} and "nixos-rebuild" in names


def command_refused(cmd: str) -> bool:
    if not re.search(r"\b(sudo|run0)\b", cmd) or "nixos-rebuild" not in cmd:
        return False
    try:
        tree = shell_calls.parse(cmd)
    except shell_calls.NoShfmt:
        tree = None
    if tree is not None:
        return any(refused(args) for args in calls(tree))
    # No parser or an unparseable command: judge by the leading words.
    return refused(cmd.split())


@shell_calls.parse_budget()
def main() -> int:
    try:
        data = json.load(sys.stdin)
    except json.JSONDecodeError:
        return 0
    command = hook_io.bash_command(data)
    if command is None:
        hook_io.emit_pre_tool_use(data, None)
        return 0
    try:
        reason = REASON if no_new_privs() and command_refused(command) else None
    except Exception as error:  # noqa: BLE001 - A crashed hook lets the command run; refuse it instead.
        reason = f"t3-nixos-rebuild.py failed on this command ({error!r}); rephrase it or ask the user."
    hook_io.emit_pre_tool_use(data, reason)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
