#!/usr/bin/env python3
"""PreToolUse hook for Claude Code and Codex: keep watching a pull request until its checks finish green.

T3 Code's watch wakes the thread on failed checks, passed required checks, new
comments or reviews, and conflicts, and costs nothing in between. A wake on the
required checks comes while review bots may still run, and unwatched, their
findings never reach the thread. So an open pull request may be unwatched only
once `gh pr checks` shows every check on its latest commit passed or skipped,
or reports none (a repository without CI); a maintainer's reply is not waited
for. Unwatching is refused when the state or the checks cannot be read.
"""

import json
import subprocess

import hook_io

TOOL = "unwatch_pull_request"
GH_TIMEOUT_SECONDS = 4
FINISHED_GREEN = {"pass", "skipping"}
NO_CHECKS = "no checks reported"
NOT_GREEN = (
    "Checks on the pull request's latest commit have not all finished green ({checks}): keep watching it. "
    "The watch costs nothing between events, and without it a failure or a review bot that finishes after "
    "the required checks never reaches this thread. End your turn instead; if the user asked to stop watching, "
    "tell them to unwatch it in T3 themselves."
)
NO_TARGET = "Name the pull request with `url` (or `repository` and `number`) so its state can be checked."


def gh_args(tool_input: dict) -> list[str] | None:
    if tool_input.get("url"):
        return [tool_input["url"]]
    if tool_input.get("repository") and tool_input.get("number"):
        repo = tool_input["repository"]
        if tool_input.get("host"):
            repo = f"{tool_input['host']}/{repo}"
        return [str(tool_input["number"]), "-R", repo]
    return None


def gh(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run([hook_io.path_executable("gh"), *args], capture_output=True, timeout=GH_TIMEOUT_SECONDS, check=False)


def failure(result: subprocess.CompletedProcess) -> RuntimeError:
    return RuntimeError(result.stderr.decode("utf-8", "replace").strip() or f"gh exited with {result.returncode}")


def pr_state(args: list[str]) -> str:
    result = gh("pr", "view", *args, "--json", "state", "--jq", ".state")
    if result.returncode != 0:
        raise failure(result)
    result.stderr.decode("utf-8")
    return result.stdout.decode("utf-8").strip()


def pr_checks(args: list[str]) -> list[dict]:
    result = gh("pr", "checks", *args, "--json", "name,bucket")
    stdout = result.stdout.decode("utf-8")
    stderr = result.stderr.decode("utf-8")
    if result.returncode != 0:
        if NO_CHECKS in stderr:
            return []
        raise failure(result)
    return json.loads(stdout)


def refusal(data: dict, state=pr_state, checks=pr_checks) -> str | None:
    try:
        name, inp = hook_io.mcp_call(data)
    except Exception as error:  # noqa: BLE001 - Unreadable PR data must keep the watch active.
        if hook_io.tool_name(data) == "call_mcp_tool":
            target = hook_io.tool_input(data).get("ToolName") or hook_io.tool_input(data).get("toolName") or ""
            if not target.endswith(TOOL):
                return None
        return f"Could not parse pull request tool arguments ({error}); keep watching it."
    if not name.endswith(TOOL):
        return None
    args = gh_args(inp)
    if args is None:
        return NO_TARGET
    try:
        status = state(args)
        if status in {"CLOSED", "MERGED"}:
            return None
        if status != "OPEN":
            raise ValueError(f"Unknown pull request state {status!r}")
        unfinished = [check for check in checks(args) if check["bucket"] not in FINISHED_GREEN]
    except Exception as error:  # noqa: BLE001 - Unreadable PR data must keep the watch active.
        return f"Could not read the pull request's state or checks ({error}); keep watching it."
    if not unfinished:
        return None
    return NOT_GREEN.format(checks=", ".join(f"{check['name']}: {check['bucket']}" for check in unfinished))


def main() -> int:
    try:
        data = hook_io.read_event()
    except json.JSONDecodeError:
        return 0
    reason = refusal(data)
    hook_io.emit_pre_tool_use(data, reason)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
