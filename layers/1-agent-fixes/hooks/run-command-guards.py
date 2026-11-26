#!/usr/bin/env python3
"""Run Antigravity shell policies in priority order within one Python process."""

from importlib import import_module
import json
import sys

import hook_io
import shell_calls


def parse_args(argv: list[str]) -> tuple[bool, str | None]:
    if not argv:
        return False, None
    if argv == ["--portable"]:
        return True, None
    return False, f"run-command-guards.py received unsupported arguments {argv!r}; expected none or ['--portable']."


def refusal(data, command, *, portable):
    policy = "deny-broad-process-match"
    try:
        if reason := import_module(policy).command_reason(command):
            return reason
        if not portable:
            policy = "t3-nixos-rebuild"
            rebuild = import_module(policy)
            if rebuild.no_new_privs() and rebuild.command_refused(command):
                return rebuild.REASON
        policy = "deny-destructive"
        return import_module(policy).command_reason(command, hook_io.command_cwd(data))
    except Exception as error:  # noqa: BLE001 - A crashed or timed-out guard must fail closed.
        return f"{policy}.py failed on this command ({error!r}); rephrase it or ask the user."


@shell_calls.parse_budget()
def main(argv: list[str] | None = None):
    args = sys.argv[1:] if argv is None else argv
    portable, arg_error = parse_args(args)
    if arg_error is not None:
        print(json.dumps({"decision": "deny", "reason": arg_error}))
        return 0
    try:
        data = hook_io.read_event()
    except json.JSONDecodeError:
        return 0
    command = hook_io.bash_command(data)
    reason = None if command is None else refusal(data, command, portable=portable)
    hook_io.emit_pre_tool_use(data, reason)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
