"""Shared I/O adapter for PreToolUse and Stop hooks across Claude Code, Codex, and Antigravity."""

import json
import os
import shutil
import sys


def path_executable(name: str) -> str:
    """Use absolute PATH directories even on Windows, where which can prepend cwd."""
    filename = name + ".exe" if os.name == "nt" else name
    for directory in os.environ.get("PATH", "").split(os.pathsep):
        if os.path.isabs(directory):
            candidate = os.path.join(directory, filename)
            if (executable := shutil.which(candidate, path=directory)) and not os.path.samefile(directory, os.curdir):
                return executable
    raise FileNotFoundError(name)


def read_event() -> dict:
    """Read the wire JSON from bytes, independently of the console code page."""
    return json.load(getattr(sys.stdin, "buffer", sys.stdin))


def is_antigravity(data: dict) -> bool:
    return "toolCall" in data or "conversationId" in data or "continuationActive" in data


def tool_name(data: dict) -> str:
    if "toolCall" in data:
        return (data.get("toolCall") or {}).get("name", "")
    return data.get("tool_name", "")


def tool_input(data: dict) -> dict:
    if "toolCall" in data:
        return (data.get("toolCall") or {}).get("args") or {}
    return data.get("tool_input") or {}


def bash_command(data: dict) -> str | None:
    name = tool_name(data)
    inp = tool_input(data)
    if "toolCall" in data:
        if name != "run_command":
            return None
        return inp.get("CommandLine", "")
    if name != "Bash":
        return None
    return inp.get("command", "")


def command_cwd(data: dict) -> str | None:
    """Effective working directory for the command being executed."""
    if "toolCall" in data:
        inp = tool_input(data)
        return inp.get("Cwd") or data.get("cwd")
    return data.get("cwd")


def mcp_call(data: dict) -> tuple[str, dict]:
    """Return (tool_name, tool_args) for eager MCP calls and Antigravity's lazy `call_mcp_tool` wrapper."""
    name = tool_name(data)
    inp = tool_input(data)
    if "toolCall" in data and name == "call_mcp_tool":
        target = inp.get("ToolName") or inp.get("toolName") or ""
        raw_args = inp.get("Arguments") if "Arguments" in inp else inp.get("arguments")
        if isinstance(raw_args, str):
            raw_args = json.loads(raw_args) if raw_args.strip() else {}
        return target, raw_args if isinstance(raw_args, dict) else {}
    return name, inp


def emit_pre_tool_use(data: dict, reason: str | None) -> None:
    if is_antigravity(data):
        if reason:
            json.dump({"decision": "deny", "reason": reason}, sys.stdout)
        else:
            json.dump({"decision": "allow"}, sys.stdout)
        return
    if reason:
        json.dump(
            {
                "hookSpecificOutput": {
                    "hookEventName": "PreToolUse",
                    "permissionDecision": "deny",
                    "permissionDecisionReason": reason,
                }
            },
            sys.stdout,
        )
