#!/usr/bin/env python3
"""PreToolUse hook for Claude Code and Codex: refuse pkill, killall, and pgrep -f.

They match processes across the whole machine by name or command line, so they
hit other agents' sessions, dev servers of other worktrees, and the command's
own shell, whose command line contains the pattern. The command is parsed with
shfmt, so quoted text and heredoc bodies are not mistaken for commands.
"""

import json
import re

import hook_io
import shell_calls

BROAD_KILLERS = {"pkill", "killall"}
# pgrep options that take a value; a short one may carry it in the same word, as in -U1000.
PGREP_SHORT_WITH_VALUE = set("dgGOpPstuUFr")
PGREP_LONG_WITH_VALUE = {"--delimiter", "--pgroup", "--group", "--older", "--pid", "--parent", "--session",
                         "--signal", "--terminal", "--euid", "--uid", "--pidfile", "--runstates", "--cgroup",
                         "--ns", "--nslist", "--env"}
KILL_REASON = (
    "pkill and killall hit every matching process on the machine, including other sessions'; "
    "pkill -f also hits this command's own shell. "
    "Kill by PID: `$!` from launch, `lsof -ti :<port>`, or `pgrep -P <parent pid>`."
)
PGREP_REASON = (
    "pgrep -f also matches this command's own shell, whose command line contains the pattern, "
    "and other sessions: wait loops never end. "
    "Wait for a background task's completion notice or by PID: `tail --pid=<pid> -f /dev/null`. "
    "Find a process with `pgrep -x <name>` or `pgrep -P <parent pid>`."
)


def uses_full_match(pgrep_args: list[str]) -> bool:
    value_follows = False
    for arg in pgrep_args:
        if value_follows:
            value_follows = False
        elif arg == "--":
            return False
        elif arg == "--full":
            return True
        elif arg in PGREP_LONG_WITH_VALUE:
            value_follows = True
        elif arg.startswith("-") and not arg.startswith("--"):
            for position, option in enumerate(arg[1:], 1):
                if option == "f":
                    return True
                if option in PGREP_SHORT_WITH_VALUE:
                    value_follows = position == len(arg) - 1
                    break
    return False


def judge(args: list[str]) -> str | None:
    name = shell_calls.command_name(args[0])
    if name in BROAD_KILLERS:
        return KILL_REASON
    if name == "pgrep" and uses_full_match(args[1:]):
        return PGREP_REASON
    return None


def fallback(cmd: str) -> str | None:
    """An unparseable command is refused on its words alone."""
    if re.search(r"\b(pkill|killall)\b", cmd):
        return KILL_REASON
    return PGREP_REASON if re.search(r"\bpgrep\b.*\s(-[A-Za-z]*f|--full)", cmd) else None


def command_reason(cmd: str) -> str | None:
    if not re.search(r"\b(pkill|killall|pgrep)\b", cmd, re.IGNORECASE):
        return None
    try:
        return shell_calls.first_reason(cmd, judge, fallback)
    except shell_calls.NoShfmt:
        return shell_calls.NO_SHFMT_REASON


@shell_calls.parse_budget()
def main() -> int:
    try:
        data = hook_io.read_event()
    except json.JSONDecodeError:
        return 0
    command = hook_io.bash_command(data)
    if command is None:
        hook_io.emit_pre_tool_use(data, None)
        return 0
    try:
        reason = command_reason(command)
    except Exception as error:  # noqa: BLE001 - A crashed hook lets the command run; refuse it instead.
        reason = f"deny-broad-process-match.py failed on this command ({error!r}); rephrase it or ask the user."
    hook_io.emit_pre_tool_use(data, reason)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
