#!/usr/bin/env python3
"""PreToolUse hook for Claude Code and Codex: refuse deletions and rewrites that cannot be undone.

Deletion takes paths by name: a glob, a list (brace, array, `$@`), the output
of a command, xargs input, find -delete or -exec, or a loop or `read` over such
a list selects files by a pattern and can take other sessions' files, so it is
refused wherever it points; similar files are moved into one folder first, and
that folder is deleted by name.

Recursive rm is allowed only inside /tmp or /dev/shm on POSIX (or the Windows temp directory in Git Bash), where an
agent keeps its own scratch files and `gio trash` cannot reach; anything under
/home goes to the trash instead, and elsewhere the user decides. A path counts only when
the line proves where it is: a literal; a relative path from the session's
directory or from a statement that starts with `cd` into an existing absolute
directory; or a variable bound once, before its uses, to a literal path or
`$(mktemp ...)`, or by a `for` over literal words. Whatever the line leaves
open — xargs input, a `cd` inside a chain or loop, a variable read at run
time — counts as outside.

Windows commands reach another machine as text — an ssh argument, a heredoc for
a runner, a script written to a file — so every word and heredoc of the line is
read for Remove-Item, del, erase, rd, rmdir, and PowerShell's rm (told by a
Windows path or a PowerShell parameter). There the agent removes what it
created by its literal path, a whole tree included; a wildcard, -Include,
-Exclude, -Filter, `del /s`, Remove-Item fed by a pipeline, `$_`, or a variable
holding a directory listing selects files by a pattern and is refused.

Force-push, `rsync --delete`, mkfs, and dd onto a device are left to the user;
so are `git reset --hard` and `git clean -f`, except in a repository inside a scratch directory,
an agent's own copy. The command is parsed with shfmt, so quoted text and
heredoc bodies are not mistaken for commands.
"""

import collections
import copy
import json
import os
import re

import hook_io
import shell_calls

# Stands for an expansion whose value the line does not prove.
UNKNOWN = shell_calls.EXPANSION
RM_REASON = (
    "Recursive deletion is allowed only on paths inside /tmp or /dev/shm on POSIX (the system temp directory on Windows) that the line proves: a literal, "
    "a relative path after a statement starting with `cd /absolute/dir`, or a variable set once, before its use, "
    "to a literal path or `$(mktemp -d)`, or by `for` over literal words. Move the path to the "
    "OS trash or Recycle Bin (on Linux, `gio trash <path>`); anything else, ask the user."
)
PATTERN_REASON = (
    "Delete paths by name: each operand one file or folder, written out or held in a variable the line sets to one "
    "path (`$(mktemp ...)` counts). A glob, a brace or array list, `$(...)` output, xargs input, find -delete or "
    "-exec, or a loop or `read` over such a list selects files by a pattern and can take files that are not yours. "
    "To delete such files, move them into one new folder (`mkdir /tmp/old-x && mv <files> /tmp/old-x/`), check what "
    "it holds, then delete that folder by name; better, write scratch files into a `mktemp -d` folder from the start."
)
WINDOWS_PATTERN_REASON = (
    "Delete paths by name on Windows too: each operand one file or folder, written out. A wildcard, -Include, "
    "-Exclude or -Filter, `del /s`, or Remove-Item fed by a pipeline, `$_`, or a loop variable selects files by a "
    "pattern and can take files that are not yours. Move such files into one new folder first, check what it holds, "
    "then remove that folder by its literal path (`rd /s /q C:\\path` or `Remove-Item -LiteralPath C:\\path -Recurse`)."
)
GIT_REASONS = {
    "push": "Force-push rewrites the remote branch; ask the user to run it.",
    "reset": "`git reset --hard` discards uncommitted work; commit it to a branch first, or ask the user.",
    "clean": "`git clean -f` deletes untracked files; move them to the OS trash or Recycle Bin (on Linux, `gio trash`), or ask the user.",
}
RSYNC_REASON = "`rsync --delete` removes files at the destination; ask the user to run it."
DEVICE_REASON = "Writing a filesystem or raw data to a device destroys it; ask the user to run it."
# git options that take a separate value before the subcommand.
GIT_OPTIONS_WITH_VALUE = {"-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path", "--config-env"}
DIRECTORY_CHANGERS = {"cd", "pushd", "popd"}
# Builtins that set the variables they name.
BINDERS = {"read", "getopts", "printf", "print", "mapfile", "readarray", "unset", "let", "vared", "zparseopts",
           "declare", "typeset", "local", "export", "readonly", "integer", "float", "wait"}
# Syntax whose words are arithmetic, where `name=1` or `name++` sets a variable.
ARITHMETIC = {"ArithmCmd", "ArithmExp", "CStyleLoop", "LetClause"}
# More values than this for one word count as unknown.
MAX_VALUES = 64
# Commands that delete or destroy the files they name.
DELETERS = {"rm", "unlink", "shred", "trash", "trash-put"}
# Builtins that set a variable from input read at run time.
READERS = {"read", "mapfile", "readarray", "vared", "getopts"}
# Windows commands that delete the paths they are given: cmd built-ins and PowerShell's Remove-Item with its aliases.
WINDOWS_DELETERS = {"remove-item", "ri", "del", "erase", "rd", "rmdir"}
# Remove-Item parameters that take a value, by the shortest prefix PowerShell accepts and their aliases.
# Remove-Item's parameters that take a value; PowerShell accepts any unambiguous prefix of a name.
WINDOWS_VALUE_PARAMETERS = {"path", "literalpath", "filter", "include", "exclude", "credential", "stream", "erroraction",
                            "errorvariable", "warningaction", "warningvariable", "informationaction",
                            "informationvariable", "outvariable", "outbuffer", "pipelinevariable"}
WINDOWS_PARAMETERS = WINDOWS_VALUE_PARAMETERS | {"recurse", "force", "whatif", "confirm", "verbose", "debug"}
WINDOWS_PARAMETER_ALIASES = {"lp": "literalpath", "pspath": "literalpath", "ea": "erroraction", "ev": "errorvariable",
                             "wa": "warningaction", "wv": "warningvariable", "infa": "informationaction",
                             "iv": "informationvariable", "ov": "outvariable", "ob": "outbuffer", "pv": "pipelinevariable"}
WINDOWS_SELECTING_PARAMETERS = {"filter", "include", "exclude"}
# What a directory listing or a wildcard yields: files selected by a pattern, not named.
WINDOWS_LISTING = r"(?:(?:^|[=(|;{])\s*(?:get-childitem|gci|ls|dir|get-item|gi|resolve-path|rvpa)\b|[*?])"
# $files = Get-ChildItem ..., and foreach ($f in $files) or foreach ($f in (gci ...)): the variables that hold a selection.
WINDOWS_ASSIGNMENT = re.compile(r"(?i)\$(\w+)\s*=([^;\n]*)")
WINDOWS_FOREACH = re.compile(r"(?i)\bforeach\s*\(\s*\$(\w+)\s+in\s+([^{\n]*)\{")
WINDOWS_SELECTED_DELETE = re.compile(r"(?i)\$(_|psitem)\.delete\(")
WINDOWS_HINT = re.compile(r"(?i)remove-item|\b(ri|del|erase|rd|rmdir|rm)\b|\.delete\(")
# A Windows path: C:\..., $env:..., %VAR%, or a share; PowerShell's rm, an alias of Remove-Item, is told from rm by it.
WINDOWS_PATH = re.compile(r"(?i)^(?:[a-z]:[\\/]|\$env:|%\w+%|\\\\)")
# Nesting of quoted scripts (powershell -Command "...", cmd /c "...") read for deletions.
WINDOWS_MAX_DEPTH = 3
# dd targets that are not devices.
DD_STREAMS = {"/dev/null", "/dev/stdout", "/dev/stderr"}


def walk(node):
    if isinstance(node, dict):
        yield node
        for value in node.values():
            yield from walk(value)
    elif isinstance(node, list):
        for item in node:
            yield from walk(item)


def chain_operator(stmt: dict, source: bytes) -> str | None:
    cmd = stmt.get("Cmd", {})
    if cmd.get("Type") != "BinaryCmd":
        return None
    op = cmd.get("Op")
    if op in ("&&", "||"):
        return op
    # Numeric codes overlap across shfmt versions: 12 is | in 3.12 and || in 3.13.
    if type(op) is int:
        if op in (10, 11) and source.startswith(b"&&", cmd["OpPos"]["Offset"]):
            return "&&"
        if op in (11, 12) and source.startswith(b"||", cmd["OpPos"]["Offset"]):
            return "||"
    return None


def and_chain(stmt: dict, source: bytes) -> list[dict]:
    """The statements of `a && b && c`, where each runs only after the ones before it succeed.

    The first is the left end of the statement's && / || chain, which always runs; none for a
    background statement, which runs in a subshell.
    """
    if stmt.get("Background"):
        return []
    parts = []
    while chain_operator(stmt, source) == "&&":
        parts.insert(0, stmt["Cmd"]["Y"])
        stmt = stmt["Cmd"]["X"]
    while chain_operator(stmt, source) is not None:
        stmt = stmt["Cmd"]["X"]
    return [stmt, *parts]


def plain_call(stmt: dict) -> dict | None:
    """The simple command of a statement whose status and effect are the command's own."""
    # A failed redirection skips the command; ! inverts its status.
    if stmt.get("Redirs") or stmt.get("Negated"):
        return None
    cmd = stmt.get("Cmd", {})
    return cmd if cmd.get("Type") == "CallExpr" else None


def effective_args(call: dict) -> list[str]:
    """The words of the command a call runs, after wrappers such as builtin, command, and env."""
    return shell_calls.unwrap([shell_calls.word_text(w) for w in call.get("Args", [])])[0]


def is_call(node: dict, names) -> bool:
    args = effective_args(node) if node.get("Type") == "CallExpr" else []
    return bool(args) and os.path.basename(args[0]) in names


def is_directory_change(node: dict) -> bool:
    return is_call(node, DIRECTORY_CHANGERS)


def anchor(call: dict) -> str | None:
    """The directory a `cd /absolute/dir` into an existing directory moves to."""
    if not is_directory_change(call) or len(call["Args"]) != 2:
        return None
    target = shell_calls.word_text(call["Args"][1])
    # A relative target could follow CDPATH, so only an absolute one counts.
    directory = resolve(None, target) if UNKNOWN not in target else None
    return directory if directory and os.path.isdir(directory) else None


def succeeds(stmt: dict) -> bool:
    """A statement that cannot fail: an assignment without substitutions, or a cd that is an anchor."""
    cmd = plain_call(stmt)
    if cmd is None:
        return False
    if cmd.get("Args"):
        return anchor(cmd) is not None
    return not any(n.get("Type") in ("CmdSubst", "ProcSubst", "ArithmExp") for n in walk(cmd.get("Assigns", [])))


def scratch_roots() -> tuple[str, ...]:
    if os.name != "nt":
        return ("/tmp", "/dev/shm")
    for key in ("TMP", "TEMP", "TMPDIR", "LOCALAPPDATA", "SystemRoot"):
        value = os.environ.get(key)
        if value and os.path.isabs(value):
            root = os.path.join(value, "Temp") if key in ("LOCALAPPDATA", "SystemRoot") else value
            return (os.path.normpath(root),)
    return ()


def resolve(base: str | None, path: str) -> str | None:
    """An absolute path, preserving components for filesystem resolution; None when a relative path has no known base."""
    if os.name == "nt" and re.match(r"^/[A-Za-z]/", path):
        path = path[1] + ":" + path[2:]
    elif os.name == "nt" and (path == "/tmp" or path.startswith(("/tmp/", "/tmp" + os.sep))):
        roots = scratch_roots()
        if not roots:
            return None
        path = roots[0] + path[4:]
    path = os.path.expanduser(path)
    # ~+, ~-, ~unknown-user, and zsh's =command expand to places the text does not show.
    if path.startswith(("~", "=")):
        return None
    if os.path.isabs(path):
        return path
    return os.path.join(base, path) if base else None


class Line:
    """What the line proves about its directory and variables."""

    def __init__(self, tree: dict, cmd: str, cwd: str | None) -> None:
        self.cmd = cmd
        self.source = cmd.encode()
        self.cwd = cwd if cwd and os.path.isabs(cwd) else None
        # The directory the statement being judged starts with a cd into; judge() moves it into cwd.
        self.anchor: str | None = None
        # A cd in a function or trap can run anywhere after its definition, so no cd proves a directory.
        functions = [n for n in walk(tree) if n.get("Type") == "FuncDecl"]
        self.anchors_hold = not any(map(is_directory_change, walk(functions))) and not re.search(r"\btrap\b", cmd)
        self.variables = self.trusted_variables(tree)
        self.selected: set[str] = set()
        sources: list[tuple[str, list[str]]] = []
        self.bindings(tree, cmd, sources)
        # A glob in a value, even a quoted one, expands where the variable is used unquoted.
        def held(text: str) -> bool:
            return bool(self.selects(text)) or re.search(r"[*?\[]", text) is not None

        # A variable bound to another selected one is selected too, across the scripts the line runs.
        while new := {name for name, texts in sources if name not in self.selected and any(map(held, texts))}:
            self.selected |= new
        # Set for the commands find runs on the files it selects.
        self.selecting = False

    def start_statement(self, stmt: dict) -> None:
        """Before judging a top-level statement: what its cd, if it starts with one, proves."""
        # A cd in a loop body runs again before the commands that precede it in the text.
        loops = [n for n in walk(stmt) if n.get("Type") in ("ForClause", "WhileClause")]
        looping_cd = any(map(is_directory_change, walk(loops)))
        if looping_cd:
            self.cwd = None
        first = plain_call(next(iter(and_chain(stmt, self.source)), {}))
        self.anchor = anchor(first) if self.anchors_hold and not looping_cd and first else None

    def trusted_variables(self, tree: dict) -> dict[str, list[str]]:
        """The values each variable can have where the line uses it, for the variables the line proves."""
        # Word splitting on a changed IFS can turn one path into several relative ones.
        if re.search(r"\bIFS\b", self.cmd):
            return {}
        # Names bound by assignments, declarations, loops, and function definitions anywhere in the line.
        bound = collections.Counter(n["Name"].get("Value") for n in walk(tree) if isinstance(n.get("Name"), dict))
        params = [n for n in walk(tree) if n.get("Type") == "ParamExp"]
        # A sourced script can set any variable bound before it; eval, any variable at all.
        sources = [n["Pos"]["Offset"] for n in walk(tree) if is_call(n, ("source", ".", "eval"))]
        # Words that can name a variable to set: the arguments of builtins that set one, and arithmetic.
        binder_words = [word for n in walk(tree) if is_call(n, BINDERS) for word in effective_args(n)[1:]] + [n["Value"] for a in walk(tree) if a.get("Type") in ARITHMETIC for n in walk(a) if isinstance(n.get("Value"), str)]
        # Each binding the line proves: the value's text or the loop's items, and where it holds.
        bindings: dict[str, list[tuple[str | list[str], int, int]]] = collections.defaultdict(list)
        for node in walk(tree):
            loop = node.get("Loop", {}) if node.get("Type") == "ForClause" and not node.get("Select") else {}
            if loop.get("Type") == "WordIter" and loop.get("Items"):
                items = [shell_calls.word_text(w) for w in loop["Items"]]
                bindings[loop["Name"]["Value"]].append((items, node["DoPos"]["Offset"], node["DonePos"]["Offset"]))
            for key in ("Stmts", "Do", "Then"):
                block = node.get(key)
                if not (isinstance(block, list) and block and isinstance(block[0], dict)):
                    continue
                for stmt in block:
                    # An assignment that always runs holds for the rest of its block; one that runs
                    # only when the && chain gets to it, for the rest of the chain.
                    parts = and_chain(stmt, self.source)
                    for k, part in enumerate(parts):
                        always = all(map(succeeds, parts[:k]))
                        end = (block if always else [stmt])[-1]["End"]["Offset"]
                        call = plain_call(part) or {}
                        for assign in call.get("Assigns", []) if not call.get("Args") else []:
                            if not {"Append", "Index", "Array", "Naked"} & set(assign):
                                text = shell_calls.word_text(assign.get("Value", {}))
                                bindings[assign["Name"]["Value"]].append((text, assign["End"]["Offset"], end))
        trusted: dict[str, list[str]] = {}
        for name, spans in sorted(bindings.items(), key=lambda item: min(span[1] for span in item[1])):
            params_of = [p for p in params if p.get("Param", {}).get("Value") == name]
            uses = [p["Pos"]["Offset"] for p in params_of]
            if (
                bound[name] == len(spans)
                and all(any(begin <= use <= end for _, begin, end in spans) for use in uses)
                and not any(min(span[1] for span in spans) < s <= max(uses, default=-1) for s in sources)
                # ${name:=x} and the like can set it; other operators make its value unknown anyway.
                and all(set(p) <= shell_calls.PLAIN_PARAM_KEYS for p in params_of)
                # Uses in quoted or nested scripts, which the tree does not show, make the counts differ.
                and len(re.findall(r"\$\{?" + name + r"(?!\w)", self.cmd)) == len(uses)
                and not any(re.match(re.escape(name) + r"(\W|$)", word) for word in binder_words)
            ):
                self.variables = trusted
                values = [v for source, _, _ in spans for v in (source if isinstance(source, list) else self.expansions(source, mktemp=True))]
                # An unquoted value with whitespace splits into several words.
                if UNKNOWN not in "".join(values) and not any(re.search(r"\s", v) for v in values):
                    trusted[name] = sorted(set(values))
        return trusted

    def bindings(self, tree: dict, cmd: str, sources: list[tuple[str, list[str]]]) -> None:
        """Here and in the scripts the line runs: adds to `selected` the variables read from input and arrays,
        and to `sources` each other binding with the texts it takes."""
        readers = [n for n in walk(tree) if is_call(n, READERS)]
        # A name can follow an option in the same word, as in `read -afiles`; each tail of it may be the name.
        self.selected |= {w[i:] for n in readers for w in effective_args(n)[1:] for i in range(len(w) - len(w.lstrip("-")), len(w))}
        # Without a name, read and select set REPLY, mapfile and readarray MAPFILE.
        self.selected |= {"REPLY", "MAPFILE"} if readers or any(n.get("Select") for n in walk(tree)) else set()
        # `printf -v name format args` binds name to text made of its arguments.
        for n in walk(tree):
            words = effective_args(n) if is_call(n, ("printf", "print")) else []
            for i, word in enumerate(words):
                if word.startswith("-v"):
                    target = word[2:] or (words[i + 1] if i + 1 < len(words) else "")
                    sources.append((target, words[i + 1 + (word == "-v") :] or [UNKNOWN * 2]))
        for node in walk(tree):
            if node.get("Cmd", {}).get("Type") == "CallExpr":
                args = [shell_calls.word_text(w) for w in node["Cmd"].get("Args", [])]
                stdin = shell_calls.stdin_texts(node.get("Redirs", []), cmd.encode())
                for script in shell_calls.nested_scripts(args, stdin):
                    if (nested := shell_calls.parse(script)) is not None:
                        self.bindings(nested, script, sources)
            name = node.get("Name")
            if not isinstance(name, dict) or "Value" not in name:
                continue
            if node.get("Type") == "WordIter":
                # `for f; do` runs over "$@".
                sources.append((name["Value"], [shell_calls.word_text(w) for w in node.get("Items", [])] or [UNKNOWN * 2]))
            elif node.get("Array"):
                self.selected.add(name["Value"])
            elif node.get("Value"):
                sources.append((name["Value"], [shell_calls.word_text(node["Value"])]))

    def selects(self, text: str) -> bool:
        """Whether the text can name files a pattern selects rather than one path it names."""
        for tag in text.split(UNKNOWN)[1::2]:
            if tag.startswith("$("):
                if shell_calls.command_name(tag[2:-1].split()[0]) != "mktemp":
                    return True
            elif param := re.fullmatch(r"\$(\w+|[$!#?-])", tag):
                # Positional parameters are the words a script is given, as by xargs or find -exec.
                if param[1] in self.selected or param[1].isdigit():
                    return True
            else:
                # A glob, brace expansion, an array, "$@", or another expansion the text does not show.
                return True
        return False

    def expansions(self, text: str, mktemp: bool = False) -> list[str]:
        """Every value the text can take, with UNKNOWN for each expansion the line does not prove."""
        values = [""]
        for i, piece in enumerate(text.split(shell_calls.EXPANSION)):
            if i % 2 == 0:
                options = [piece]
            elif re.fullmatch(r"\$\w+", piece) and piece[1:] in self.variables:
                options = self.variables[piece[1:]]
            else:
                options = [(self.mktemp_path(piece) if mktemp else None) or UNKNOWN]
            values = [v + o for v in values for o in options]
            if len(values) > MAX_VALUES:
                return [UNKNOWN]
        return values

    def mktemp_path(self, tag: str) -> str | None:
        """Where `$(mktemp ...)` creates its file or directory, read as GNU mktemp reads its options."""
        words = tag[2:-1].split() if tag.startswith("$(") else []
        if not words or shell_calls.command_name(words[0]) != "mktemp":
            return None
        tmpdir = os.environ.get("TMPDIR") or "/tmp"
        directory, template, dash_t, uses_tmpdir, i = None, None, False, False, 1
        while i < len(words):
            word = words[i]
            if word in ("-d", "--directory", "-q", "--quiet", "-u", "--dry-run"):
                pass
            elif word == "-t":
                dash_t = True
            elif word == "-p" and i + 1 < len(words):
                directory, i = words[i + 1], i + 1
            elif word.startswith("-p") and len(word) > 2:
                directory = word[2:]
            elif word == "--tmpdir":
                directory, uses_tmpdir = tmpdir, True
            elif word.startswith("--tmpdir="):
                directory = word.partition("=")[2]
                if not directory:
                    directory, uses_tmpdir = tmpdir, True
            elif word.startswith("-") or template is not None:
                return None  # An option or form this reading does not know.
            else:
                template = word
            i += 1
        if dash_t:
            # -t puts the template in TMPDIR when it is set, before -p.
            uses_tmpdir = True
            directory = os.environ.get("TMPDIR") or directory or "/tmp"
        elif directory is None and template is None:
            uses_tmpdir = True
            directory = tmpdir
        if uses_tmpdir and "TMPDIR" in self.cmd:
            return None
        # A template without -p, --tmpdir, or -t is taken relative to the current directory.
        path = os.path.join(directory, template or "tmp.XXXXXXXXXX") if directory else template
        if re.search(r"[*?\[]", path):
            return None
        return resolve(None, path)

    def paths(self, text: str) -> list[str | None]:
        return [resolve(self.cwd, value) for value in self.expansions(text)]


def is_scratch_path(path: str | None) -> bool:
    if path is None or UNKNOWN in path:
        return False
    path = os.path.normcase(path)
    roots = [(os.path.normcase(d), os.path.normcase(os.path.realpath(d))) for d in scratch_roots()]
    root_paths = {p for pair in roots for p in pair}
    if path in root_paths:
        return False
    for directory, root in roots:
        for logical in (directory, root):
            prefix = logical + os.sep
            if path.startswith(prefix):
                return stays_inside(logical, root, path[len(prefix):], root_paths)
    return False


def stays_inside(logical: str, root: str, relative: str, forbidden: set[str] | None = None) -> bool:
    physical = root
    # Preserve each .. until both logical and physical traversal have been checked.
    for part in relative.split(os.sep):
        if part in ("", "."):
            continue
        if part == "..":
            # Shell cd may cancel this component before following symlinks.
            logical = os.path.dirname(logical)
            physical = os.path.dirname(physical)
            if physical != os.path.normcase(os.path.realpath(logical)):
                return False
        else:
            if os.name == "nt" and (":" in part or part.endswith((" ", "."))):
                return False
            logical = os.path.join(logical, part)
            physical = os.path.join(physical, part)
            if os.name == "nt" or os.path.islink(physical):
                physical = os.path.normcase(os.path.realpath(physical))
        if physical != root and not physical.startswith(root.rstrip(os.sep) + os.sep):
            return False
    return physical != root and physical not in (forbidden or ())


def rm_reason(args: list[str], line: Line) -> str | None:
    recursive, operands, options_done = False, [], False
    for arg in args:
        if not options_done and arg == "--":
            options_done = True
        elif not options_done and arg.startswith("--"):
            # GNU rm takes any unambiguous prefix of --recursive, down to --r.
            recursive |= len(arg) > 2 and "recursive".startswith(arg[2:])
        elif not options_done and arg.startswith("-") and arg != "-":
            recursive |= "r" in arg or "R" in arg
        else:
            operands.append(arg)
    return RM_REASON if recursive and not all(is_scratch_path(path) for arg in operands for path in line.paths(arg)) else None


def is_pinned_dry_run_push(args: list[str]) -> bool:
    operands = []
    dry_runs = 0
    no_verify = False
    lease_ref = None
    words = iter(args)
    for word in words:
        if word == "--":
            operands.extend(words)
            break
        if word == "--dry-run":
            dry_runs += 1
        elif word == "--no-verify":
            no_verify = True
        elif word in ("--force-if-includes", "--quiet", "--verbose", "--porcelain"):
            continue
        elif re.fullmatch(r"-[nqv]+", word):
            dry_runs += word.count("n")
        elif word.startswith("--force-with-lease="):
            lease = re.fullmatch(r"--force-with-lease=(refs/heads/[^:]+):(?:[0-9a-fA-F]{40}|[0-9a-fA-F]{64})", word)
            if lease_ref is not None or not lease:
                return False
            lease_ref = lease[1]
            if (re.search(r"[\s\x00-\x1f\x7f~^?*\[\\]|\.\.|@\{|\.$", lease_ref)
                    or any(not part or part.startswith(".") or part.endswith(".lock") for part in lease_ref.split("/"))):
                return False
        elif word.startswith("-"):
            return False
        else:
            operands.append(word)

    if dry_runs != 1 or not no_verify or lease_ref is None or len(operands) != 2:
        return False
    remote, refspec = operands
    src, _, dst = refspec.rpartition(":")
    return bool(remote and not remote.startswith("-") and UNKNOWN not in remote
                and src and not src.startswith(("+", "-")) and UNKNOWN not in src
                and not re.search(r"[\s*]", src) and dst == lease_ref)


def git_reason(args: list[str], line: Line) -> str | None:
    i, directory = 0, line.cwd
    redirected = re.search(r"\bGIT_(DIR|WORK_TREE|COMMON_DIR)\b", line.cmd) is not None
    while i < len(args) and args[i].startswith("-"):
        # Options that point git at another repository or worktree than -C and the directory do.
        value = args[i + 1] if args[i] in ("-c", "--config-env") and i + 1 < len(args) else args[i]
        redirected |= args[i].partition("=")[0] in ("--git-dir", "--work-tree") or "core." in value.lower()
        if args[i] == "-C" and i + 1 < len(args):
            # Each -C is taken relative to the one before it.
            targets = line.expansions(args[i + 1])
            directory = resolve(directory, targets[0]) if len(targets) == 1 else None
        i += 2 if args[i] in GIT_OPTIONS_WITH_VALUE else 1
    if i >= len(args):
        return None
    subcommand, rest = args[i], args[i + 1 :]
    short = "".join(arg[1:] for arg in rest if re.fullmatch(r"-[A-Za-z]+", arg))
    if subcommand == "push" and (
        "f" in short
        or any(arg in ("--force", "--mirror") or arg.startswith(("--force-with-lease", "+")) for arg in rest)
    ) and not is_pinned_dry_run_push(rest):
        return GIT_REASONS["push"]
    if not ((subcommand == "reset" and "--hard" in rest) or
            (subcommand == "clean" and ("f" in short or "--force" in rest))):
        return None
    if not redirected and is_scratch_path(directory):
        return None
    return GIT_REASONS[subcommand]


def find_reason(args: list[str], line: Line) -> str | None:
    """`find -delete` and the commands of -exec, with {} standing for the paths find starts from."""
    i = 0
    # Options before the starting points: -H, -L, -P, -D debugopts, -O level.
    while i < len(args) and re.fullmatch(r"-[HLP]|-D|-O\d*", args[i]):
        i += 2 if args[i] == "-D" else 1
    starts = []
    while i < len(args) and not (args[i].startswith("-") or args[i] in ("(", "!", ",")):
        starts.append(args[i])
        i += 1
    starts = (starts or ["."]) + [UNKNOWN] * ("-files0-from" in args[i:])
    if "-delete" in args[i:]:
        return PATTERN_REASON
    while i < len(args):
        if args[i] in ("-exec", "-execdir", "-ok", "-okdir"):
            end = next((j for j in range(i + 1, len(args)) if args[j] in (";", "+")), len(args))
            inner = [arg for word in args[i + 1 : end] for arg in (starts if word == "{}" else [word])]
            # The command runs in a child process; -execdir runs it in each file's directory.
            inner_line = copy.copy(line)
            inner_line.selecting = True
            if args[i].endswith("dir"):
                inner_line.cwd = None
            if inner and (reason := shell_calls.args_reason(inner, lambda a, child=inner_line: judge(a, child), fallback)):
                return reason
            i = end
        i += 1
    return None


def judge(args: list[str], line: Line) -> str | None:
    name, rest = shell_calls.command_name(args[0]), args[1:]
    if name in DIRECTORY_CHANGERS:
        # The cd a statement starts with moves to its anchor; any other, even in a nested script, to unknown.
        line.cwd, line.anchor = line.anchor, None
    # A sourced or evaluated script can change directory.
    if name in ("source", ".", "eval"):
        line.cwd = None
    # A shell script given selected words, as by xargs, runs on the files they select.
    option = next((j for j, arg in enumerate(rest) if re.fullmatch(r"-[A-Za-z]*c[A-Za-z]*", arg)), None) if name in shell_calls.SHELLS else None
    if option is not None and any(map(line.selects, rest[option + 2 :])) and not line.selecting:
        inner_line = copy.copy(line)
        inner_line.selecting = True
        if reason := shell_calls.first_reason(" ".join(rest[option + 1 : option + 2]), lambda a: judge(a, inner_line), fallback):
            return reason
    deletes = name in DELETERS or (name == "gio" and rest[:1] in (["trash"], ["remove"]))
    if deletes and (line.selecting or any(map(line.selects, rest))):
        return PATTERN_REASON
    if name == "rm":
        return rm_reason(rest, line)
    if name == "git":
        return git_reason(rest, line)
    if name == "find":
        return find_reason(rest, line)
    if name == "rsync" and any(arg.startswith("--delete") or arg == "--remove-source-files" for arg in rest):
        return RSYNC_REASON
    if name.startswith("mkfs"):
        return DEVICE_REASON
    if name == "dd":
        targets = [t for arg in rest if arg.startswith("of=") for t in line.expansions(arg[3:])]
        if any(
            UNKNOWN in t
            or (t.startswith("/dev/") and t not in DD_STREAMS and not is_scratch_path(resolve(line.cwd, t)))
            for t in targets
        ):
            return DEVICE_REASON
    return None


def windows_statements(text: str):
    """Each statement of a cmd or PowerShell script: its words, and whether a pipe feeds it.

    A statement that pipes onward too, as Remove-Item in `rg 'temp|Remove-Item|del'`, counts as not fed.
    """
    statements, words, word, quote, piped = [], [], [], None, False

    def close_word():
        if word:
            words.append("".join(word))
            word.clear()

    def close_statement(next_piped: bool):
        nonlocal words, piped
        close_word()
        if words:
            statements.append((words, piped and not next_piped))
        words, piped = [], next_piped

    for i, char in enumerate(text):
        if quote:
            if char == quote:
                quote = None
            else:
                word.append(char)
        elif char in "'\"":
            quote = char
        elif char in " \t\r":
            close_word()
        elif char == "|" and text[i - 1 : i] == "\\":
            # An escaped bar, as in grep 'a\|b', is an alternative of a regular expression.
            word.append(char)
        elif char in "\n;|&{}()":
            close_statement(char == "|" and text[i + 1 : i + 2] != "|" and text[i - 1 : i] != "|")
        else:
            word.append(char)
    close_statement(False)
    return statements


def windows_selections(text: str) -> set[str]:
    """The variables that hold files selected by a listing or a wildcard, and the loop variables over them."""
    selected: set[str] = set()
    bindings = [(m[1].lower(), m[2]) for m in WINDOWS_ASSIGNMENT.finditer(text)]
    bindings += [(m[1].lower(), m[2]) for m in WINDOWS_FOREACH.finditer(text)]
    while new := {name for name, value in bindings if name not in selected and (
        re.search(WINDOWS_LISTING, value, re.IGNORECASE) or any(re.search(rf"(?i)\${s}\b", value) for s in selected)
    )}:
        selected |= new
    return selected


def windows_parameter(word: str) -> str | None:
    """The Remove-Item parameter a word such as -Recurse, -r, -EA or -Path:x names; None for any other word."""
    match = re.fullmatch(r"-([A-Za-z]+)(:.*)?", word, re.DOTALL)
    if match is None:
        return None
    prefix = match[1].lower()
    if prefix in WINDOWS_PARAMETER_ALIASES:
        return WINDOWS_PARAMETER_ALIASES[prefix]
    names = [name for name in WINDOWS_PARAMETERS if name.startswith(prefix)]
    return names[0] if len(names) == 1 else prefix if prefix in WINDOWS_PARAMETERS else ""


def windows_deletion_reason(name: str, args: list[str], piped: bool, selected: set[str]) -> str | None:
    """A Windows deletion that selects files by a pattern rather than naming each one."""
    paths, i = [], 0
    while i < len(args):
        word = args[i]
        parameter = windows_parameter(word)
        if parameter in WINDOWS_SELECTING_PARAMETERS:
            return WINDOWS_PATTERN_REASON
        if parameter in WINDOWS_VALUE_PARAMETERS:
            value = word.partition(":")[2] or (args[i + 1] if ":" not in word and i + 1 < len(args) else "")
            if parameter in ("path", "literalpath"):
                # -LiteralPath takes * and ? as characters of the name.
                paths += [(path, parameter == "literalpath") for path in value.split(",") if path]
            i += 1 if ":" in word else 2
            continue
        if parameter is None and re.fullmatch(r"/[A-Za-z](:.*)?", word):
            # del /s deletes the name in every subdirectory; rd /s removes the one tree it names.
            if word[1].lower() == "s" and name in ("del", "erase"):
                return WINDOWS_PATTERN_REASON
        elif parameter is None and not re.match(r"\d?>", word):
            paths += [(path, False) for path in word.split(",") if path]
        i += 1
    if any(not literal and re.search(r"[*?]", path) for path, literal in paths):
        return WINDOWS_PATTERN_REASON
    variables = {"_", "psitem"} | selected
    if any(m[1].lower() in variables for path, _ in paths for m in re.finditer(r"\$(\w+)", path)):
        return WINDOWS_PATTERN_REASON
    # Agents feed a pipeline to Remove-Item; a bare `del` after a bar is more often a regular expression's word.
    if piped and not paths and name in ("remove-item", "ri"):
        return WINDOWS_PATTERN_REASON
    return None


def windows_reason(text: str, depth: int = 0) -> str | None:
    """A Windows deletion in the text that selects files by a pattern."""
    if depth > WINDOWS_MAX_DEPTH or not WINDOWS_HINT.search(text):
        return None
    if WINDOWS_SELECTED_DELETE.search(text):
        return WINDOWS_PATTERN_REASON
    selected = windows_selections(text)
    for words, piped in windows_statements(text):
        name = words[0].lower()
        if name == "rm" and any(windows_parameter(w) or WINDOWS_PATH.match(w) for w in words[1:] if len(w) > 2):
            name = "remove-item"
        if name in WINDOWS_DELETERS and (reason := windows_deletion_reason(name, words[1:], piped, selected)):
            return reason
        # A quoted script, as in powershell -Command "..." or cmd /c "...", runs its own statements.
        if reason := next((r for w in words[1:] if " " in w and (r := windows_reason(w, depth + 1))), None):
            return reason
    return None


def line_texts(tree: dict, cmd: str):
    """Every word and every script on stdin in the line: where commands for another machine travel."""
    source = cmd.encode()
    for node in walk(tree):
        if node.get("Type") == "CallExpr":
            yield from (shell_calls.word_text(w).replace(UNKNOWN, "") for w in node.get("Args", []))
        if "Cmd" in node:
            yield from (text.replace(UNKNOWN, "") for text in shell_calls.stdin_texts(node.get("Redirs", []), source))


def fallback(cmd: str) -> str | None:
    """An unparseable command is refused on its words alone."""
    if re.search(r"\b(rm|unlink|shred|trash|trash-put|gio\s+(trash|remove))\s[^;&|]*[*?[]|\bxargs\b.*\brm\b|\s-delete\b", cmd):
        return PATTERN_REASON
    if re.search(r"(^|[\s;&|(])rm\s+(-\S*\s+)*(-[A-Za-z]*[rR]|--r)", cmd):
        return RM_REASON
    if re.search(r"\bgit\b.*\b(push\b.*(\s-[A-Za-z]*f|--force)|reset\s+--hard|clean\s+-[A-Za-z]*f)", cmd):
        return "This git command discards work or rewrites a remote; ask the user to run it."
    return None


def command_reason(cmd: str, cwd: str | None = None) -> str | None:
    windows = WINDOWS_HINT.search(cmd) is not None
    if not windows and not re.search(r"\b(rm|unlink|shred|trash|gio|git|rsync|mkfs\S*|dd|find)\b", cmd, re.IGNORECASE):
        return None
    try:
        tree = shell_calls.parse(cmd)
    except shell_calls.NoShfmt:
        return shell_calls.NO_SHFMT_REASON
    if tree is None:
        return (windows_reason(cmd) if windows else None) or fallback(cmd)
    if windows and (reason := next((r for text in line_texts(tree, cmd) if (r := windows_reason(text))), None)):
        return reason
    line = Line(tree, cmd, cwd)
    for stmt in tree.get("Stmts", []):
        line.start_statement(stmt)
        if reason := shell_calls.tree_reason(stmt, line.source, lambda words: judge(words, line), fallback):
            return reason
    return None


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
        reason = command_reason(command, hook_io.command_cwd(data))
    except Exception as error:  # noqa: BLE001 - A crashed hook lets the command run; refuse it instead.
        reason = f"deny-destructive.py failed on this command ({error!r}); rephrase it or ask the user."
    hook_io.emit_pre_tool_use(data, reason)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
