#!/usr/bin/env python3
"""Run Antigravity MCP PreToolUse guards in one Python process."""

from importlib import import_module
import json

import hook_io

POLICIES = (
    ("unwatch_pull_request", "keep-pr-watch"),
    ("delegate_task", "require-delegate-target"),
)


def matched_policy(data: dict) -> str | None:
    name = hook_io.tool_name(data)
    if name == "call_mcp_tool":
        inp = hook_io.tool_input(data)
        name = inp.get("ToolName") or inp.get("toolName") or ""
    for suffix, module in POLICIES:
        if isinstance(name, str) and name.endswith(suffix):
            return module
    return None


def refusal(data: dict) -> str | None:
    policy = matched_policy(data)
    if policy is None:
        return None
    try:
        return import_module(policy).refusal(data)
    except Exception as error:  # noqa: BLE001 - A crashed MCP guard must fail closed.
        return f"{policy}.py failed on this MCP call ({error!r}); verify arguments or ask the user."


def main() -> int:
    try:
        data = hook_io.read_event()
    except json.JSONDecodeError:
        return 0
    hook_io.emit_pre_tool_use(data, refusal(data))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
