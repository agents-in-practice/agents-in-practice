"""The commands a shell line runs, parsed with shfmt, for PreToolUse hooks on Bash.

Quoted text and heredoc bodies are not commands. Wrappers such as sudo, env and
timeout are looked through, and scripts given to a shell (-c, a heredoc, a
here-string), eval, or watch are parsed as commands too.
"""

import json
import os
import re
import subprocess
import time
from contextlib import contextmanager
from contextvars import ContextVar
from functools import lru_cache
from collections.abc import Callable, Sequence

import hook_io

# Commands that run their arguments as a command, with their options that take a separate value.
WRAPPERS = {
    "sudo": {"-u", "-g", "-C", "-D", "-h", "-p", "-r", "-t", "-T", "-U", "--user", "--group", "--chdir",
             "--host", "--prompt", "--role", "--type", "--other-user", "--close-from", "--command-timeout"},
    "doas": {"-u", "-C"},
    "command": set(),
    "builtin": set(),
    "noglob": set(),
    "nocorrect": set(),
    "exec": {"-a"},
    "nohup": set(),
    "setsid": set(),
    "nice": {"-n", "--adjustment"},
    "env": {"-u", "-C", "--unset", "--chdir"},
    "timeout": {"-s", "-k", "--signal", "--kill-after"},
    "xargs": {"-I", "-L", "-n", "-P", "-d", "-E", "-s", "-a", "--max-args", "--max-procs", "--delimiter",
              "--arg-file", "--max-lines", "--max-chars"},
    "time": {"-f", "-o", "--format", "--output"},
    "stdbuf": {"-i", "-o", "-e", "--input", "--output", "--error"},
    # watch runs the rest as a shell script.
    "watch": {"-n", "-q", "--interval", "--equexit"},
}
# Options of a wrapper that run the command in another directory.
CHDIR_OPTIONS = {"env": r"-[^-]*C|--chdir", "sudo": r"-[^-]*D|--chdir"}
SHELLS = {"sh", "bash", "zsh", "dash", "ksh"}
NO_SHFMT_REASON = "This hook parses commands with shfmt, which is not on PATH; install shfmt."
# Encloses an expansion in a word, whose value is known only when the line runs: `$name` for a
# plain parameter, `$(cmd args)` for a substitution of one command with literal words, empty otherwise
# (other expansions, and brace expansion), the pattern itself for a glob.
EXPANSION = "\0"
# An unescaped glob in unquoted text: `*`, `?`, or a bracket expression with its closing `]`.
GLOB = re.compile(r"\\.|(\*|\?|\[(?:\\.|[^\]\\])+\])", re.DOTALL)
# In a word of several parts a bracket expression can close in a later, quoted part, as in [a"b"].
GLOB_OPEN = re.compile(r"\\.|(\*|\?|\[(?:\\.|[^\]\\])+\]|\[)", re.DOTALL)
# Keys a plain `$name` or `${name}` has; any other key is an operator such as ${name:-x} or ${#name}.
PLAIN_PARAM_KEYS = {"Type", "Pos", "End", "Dollar", "Short", "Rbrace", "Param"}

# Judges one command's argv (after wrappers; argv[0] as written) and returns a refusal reason or None.
Judge = Callable[[list[str]], str | None]
# Judges a line shfmt cannot parse, by its text.
Fallback = Callable[[str], str | None]


class NoShfmt(Exception):
    pass


def expansion_text(part: dict) -> str:
    tag = ""
    if part.get("Type") == "ParamExp" and set(part) <= PLAIN_PARAM_KEYS:
        tag = "$" + part["Param"].get("Value", "")
    elif part.get("Type") == "CmdSubst" and len(part.get("Stmts", [])) == 1:
        cmd = part["Stmts"][0].get("Cmd", {})
        plain = cmd.get("Type") == "CallExpr" and not cmd.get("Assigns") and not part["Stmts"][0].get("Redirs")
        words = [w.get("Parts", []) for w in cmd.get("Args", [])] if plain else []
        if words and all(len(p) == 1 and p[0].get("Type") == "Lit" for p in words):
            tag = "$(" + " ".join(p[0]["Value"] for p in words) + ")"
    return EXPANSION + tag + EXPANSION


def word_text(word: dict, quoted: bool = False) -> str:
    """The word's value as the shell passes it on, with each expansion enclosed in EXPANSION."""
    out, parts = [], word.get("Parts", [])
    for part in parts:
        kind = part.get("Type")
        if kind == "Lit":
            value = part.get("Value", "")
            if not quoted:
                # Brace expansion, as in {a,b} or {1..3}, turns one word into several; in a word of
                # several parts an expansion can supply the comma, as in {$x,b}.
                brace = r"(?<!\\)\{" if len(parts) > 1 else r"(?<!\\)\{[^{}]*(,|\.\.)[^{}]*\}"
                value = re.sub(brace, EXPANSION * 2, value)
            if quoted:
                out.append(re.sub(r'\\([$`"\\\n])', r"\1", value))
            else:
                # Pathname expansion: each glob is kept as the tag of an expansion.
                start = 0
                for glob in (m for m in (GLOB if len(parts) == 1 else GLOB_OPEN).finditer(value) if m[1]):
                    out += [re.sub(r"\\(.)", r"\1", value[start : glob.start()], flags=re.DOTALL), EXPANSION + glob[1] + EXPANSION]
                    start = glob.end()
                out.append(re.sub(r"\\(.)", r"\1", value[start:], flags=re.DOTALL))
        elif kind == "SglQuoted":
            out.append(part.get("Value", ""))
        elif kind == "DblQuoted":
            out.append(word_text(part, quoted=True))
        else:
            out.append(expansion_text(part))
    return "".join(out)


def heredoc_text(redirect: dict) -> str:
    """The heredoc body as the reading program gets it: literal after a quoted delimiter."""
    quoted = any(p.get("Type") != "Lit" or "\\" in p.get("Value", "") for p in redirect["Word"].get("Parts", []))
    out = []
    for part in redirect["Hdoc"].get("Parts", []):
        if part.get("Type") != "Lit":
            out.append(expansion_text(part))
        elif quoted:
            out.append(part.get("Value", ""))
        else:
            out.append(re.sub(r"\\([$`\\\n])", r"\1", part.get("Value", "")))
    return "".join(out)


def stdin_texts(redirects: list, source: bytes) -> list[str]:
    """A script on stdin: a heredoc or a here-string, not a file name or another descriptor."""
    stdin = []
    for redirect in redirects:
        if redirect.get("N", {}).get("Value", "0") != "0":
            continue
        if "Hdoc" in redirect:
            stdin.append(heredoc_text(redirect))
        elif source[redirect["OpPos"]["Offset"] :].startswith(b"<<<"):
            stdin.append(word_text(redirect["Word"]))
    return stdin


def _call_reason(call: dict, redirects: list, source: bytes, judge: Judge, fallback: Fallback) -> str | None:
    return args_reason([word_text(word) for word in call.get("Args", [])], judge, fallback, stdin_texts(redirects, source))


def command_name(word: str) -> str:
    return os.path.normcase(os.path.basename(word)).removesuffix(".exe")


def unwrap(args: list[str]) -> tuple[list[str], list[str], bool]:
    """The words of the command the wrappers run, the wrappers, and whether one changes directory."""
    i, wrappers, moves = 0, [], False
    while i < len(args) and (wrapper := command_name(args[i])) in WRAPPERS:
        i += 1
        wrappers.append(wrapper)
        # Options, durations, and assignments of the wrapper.
        while i < len(args) and re.match(r"-|\d|[A-Za-z_][A-Za-z0-9_]*=", args[i]):
            moves |= wrapper in CHDIR_OPTIONS and re.match(CHDIR_OPTIONS[wrapper], args[i]) is not None
            i += 2 if args[i] in WRAPPERS[wrapper] else 1
        if wrapper == "watch":
            break
    return args[i:], wrappers, moves


def args_reason(args: list[str], judge: Judge, fallback: Fallback, stdin: Sequence[str] = ()) -> str | None:
    """The first refusal for a command's words, looking through wrappers and into the scripts it runs."""
    command, wrappers, moves = unwrap(args)
    if command and wrappers[-1:] != ["watch"]:
        # A wrapper that changes directory is judged as a cd to a directory the text does not tell.
        if moves and (reason := judge(["cd", EXPANSION * 2])):
            return reason
        # xargs appends the words it reads at run time; an unknown expansion stands for them.
        if reason := judge(command + [EXPANSION * 2] * ("xargs" in wrappers)):
            return reason
    return next((reason for script in nested_scripts(args, stdin) if (reason := first_reason(script, judge, fallback))), None)


def nested_scripts(args: list[str], stdin: Sequence[str] = ()) -> list[str]:
    """The scripts a command runs: the rest of a watch, eval's words, a shell's -c script or its stdin."""
    args, wrappers, _ = unwrap(args)
    if wrappers[-1:] == ["watch"]:
        return [" ".join(args)]
    name, rest = command_name(args[0]) if args else "", args[1:]
    if name == "eval":
        return [" ".join(rest)]
    if name in SHELLS:
        option = next((j for j, arg in enumerate(rest) if re.fullmatch(r"-[A-Za-z]*c[A-Za-z]*", arg)), None)
        return rest[option + 1 : option + 2] if option is not None else list(stdin)
    return []


def tree_reason(node, source: bytes, judge: Judge, fallback: Fallback) -> str | None:
    if isinstance(node, list):
        return next((r for item in node if (r := tree_reason(item, source, judge, fallback))), None)
    if not isinstance(node, dict):
        return None
    if node.get("Cmd", {}).get("Type") == "CallExpr" and (
        reason := _call_reason(node["Cmd"], node.get("Redirs", []), source, judge, fallback)
    ):
        return reason
    # Commands nested anywhere: pipelines, lists, clauses, $(...), <(...).
    return next((r for value in node.values() if (r := tree_reason(value, source, judge, fallback))), None)


SHFMT_TIMEOUT_SECONDS = 3
SHFMT_BUDGET_SECONDS = 3.5
UNSUPPORTED_ZSH = b'invalid value "zsh" for flag -ln: unknown shell language variant: "zsh"'


_active_parse = ContextVar("active_parse", default=None)


@contextmanager
def parse_budget():
    deadline = time.monotonic() + SHFMT_BUDGET_SECONDS

    primary = None

    @lru_cache(maxsize=128)
    def nested(cmd):
        return _parse(cmd, deadline)

    def cached(cmd):
        nonlocal primary
        if primary is None:
            primary = (cmd, _parse(cmd, deadline))
        if cmd == primary[0]:
            return primary[1]
        return nested(cmd)

    token = _active_parse.set(cached)
    try:
        yield
    finally:
        _active_parse.reset(token)


def parse(cmd: str) -> dict | None:
    cached = _active_parse.get()
    if cached is None:
        with parse_budget():
            return parse(cmd)
    return cached(cmd)


def _parse(cmd: str, deadline: float) -> dict | None:
    try:
        shfmt = hook_io.path_executable("shfmt")
    except FileNotFoundError:
        raise NoShfmt from None
    for dialect in ("zsh", "bash"):
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise subprocess.TimeoutExpired(shfmt, SHFMT_BUDGET_SECONDS)
        parsed = subprocess.run(
            [shfmt, "-ln", dialect, "--to-json"],
            input=cmd.encode("utf-8"),
            capture_output=True,
            timeout=min(SHFMT_TIMEOUT_SECONDS, remaining),
            check=False,
        )
        if dialect == "zsh" and parsed.returncode == 2 and parsed.stderr.startswith(UNSUPPORTED_ZSH):
            continue
        if parsed.returncode not in (0, 1):
            raise subprocess.CalledProcessError(parsed.returncode, parsed.args)
        if parsed.returncode == 0:
            return json.loads(parsed.stdout)
    return None


def first_reason(cmd: str, judge: Judge, fallback: Fallback) -> str | None:
    """The first refusal `judge` gives for a command `cmd` runs; `fallback` judges text shfmt cannot parse."""
    tree = parse(cmd)
    if tree is None:
        return fallback(cmd)
    return tree_reason(tree, cmd.encode(), judge, fallback)
