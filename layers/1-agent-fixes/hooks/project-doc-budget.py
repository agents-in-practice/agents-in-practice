#!/usr/bin/env python3
"""Stop hook for Claude Code, Codex, and Antigravity: report project instructions that outgrow agent budgets.

Codex loads the project's `AGENTS.md` files, from the git root down to the
working folder, only up to `project_doc_max_bytes` (32 768 by default; the
global file does not count) and drops the rest, the code reviewer's copy
included. Antigravity truncates any single rule file (`AGENTS.md` / `GEMINI.md`)
at 24 000 bytes. When either limit is exceeded, the turn is held once per
session so the agent tells the user; the rework itself follows agents-in-practice's
guide, which other projects' sessions do not read, so the agent does not
attempt it.
"""

import json
import os
import pathlib
import re
import tempfile
import tomllib

import hook_io

DEFAULT_BUDGET = 32768
AGY_FILE_BUDGET = 24000
AGY_CONFIG_DIRS = (".agents", ".agent", "_agents", "_agent")
AGY_INCLUDE = re.compile(r"@\[[^\]]*\]\(([^)]+)\)")
FRONTMATTER_RE = re.compile(r"\A---\r?\n(.*?)\r?\n---(?:\r?\n|\Z)", re.DOTALL)
AGY_TRIGGERS = {"always_on", "model_decision", "glob", "manual"}
ASCII_LOWER = str.maketrans("ABCDEFGHIJKLMNOPQRSTUVWXYZ", "abcdefghijklmnopqrstuvwxyz")
DEFAULT_ROOT_MARKERS = (".git",)
GUIDE = "GUIDE.md in the public starter checkout"
REPORT_CODEX = (
    "The project instructions Codex loads here ({files}) are {size} bytes; Codex reads only the first {budget}, "
    "so it and the Codex code reviewer miss the rest. Do not trim them in this session. In your reply, tell the "
    "user that they exceed the budget and that this project's agent context should be reworked by the "
    "agents-in-practice standard ({guide}, section «Reworking a project»)."
)
REPORT_AGY = (
    "The project rule file(s) ({files}) exceed Antigravity's {budget}-byte per-file limit and are truncated. "
    "Do not trim them in this session. In your reply, tell the user that they exceed the budget and that this "
    "project's agent context should be reworked by the agents-in-practice standard ({guide}, section «Reworking a project»)."
)


def read_config(config: pathlib.Path) -> dict:
    try:
        return tomllib.loads(config.read_text(encoding="utf-8", errors="replace"))
    except FileNotFoundError:
        return {}


def project_chain(cwd: pathlib.Path, markers=DEFAULT_ROOT_MARKERS) -> list[pathlib.Path]:
    """Directories from the closest marked root, or just cwd outside a project."""
    folders = [cwd, *cwd.parents]
    root = next((folder for folder in folders if any((folder / marker).exists() for marker in markers)), None)
    if root is None:
        return [cwd]
    return list(reversed(folders[: folders.index(root) + 1]))


def resolve_git_trust_root(repo: pathlib.Path | None) -> pathlib.Path | None:
    if repo is None:
        return None
    git_entry = repo / ".git"
    if git_entry.is_file():
        first = git_entry.read_text(encoding="utf-8", errors="replace").splitlines()[:1]
        if first and first[0].startswith("gitdir:"):
            gitdir = (repo / first[0].split(":", 1)[1].strip()).resolve()
            if gitdir.parent.name == "worktrees" and gitdir.parent.parent.name == ".git":
                return gitdir.parent.parent.parent.resolve()
    return repo


def project_trust_levels(config: dict, is_windows: bool) -> dict:
    levels = {key: entry["trust_level"] for key, entry in config.get("projects", {}).items() if "trust_level" in entry}
    if is_windows:
        # Preserve explicit lowercase keys. Otherwise the smallest spelling supplies the level.
        for key in sorted(levels):
            levels.setdefault(key.translate(ASCII_LOWER), levels[key])
    return levels


def codex_config(cwd: pathlib.Path, is_windows: bool = os.name == "nt") -> dict:
    home = pathlib.Path(os.environ.get("CODEX_HOME") or pathlib.Path.home() / ".codex")
    config = read_config(home / "config.toml")
    original = cwd
    cwd = original.resolve()
    chain = project_chain(cwd, config.get("project_root_markers", DEFAULT_ROOT_MARKERS))
    repo = next((folder for folder in (cwd, *cwd.parents) if (folder / ".git").exists()), None)
    primary_repo = resolve_git_trust_root(repo)

    projects = project_trust_levels(config, is_windows)

    aliases = {}
    if str(original) != str(cwd):
        for spelling in (original, *original.parents):
            aliases.setdefault(spelling.resolve(), spelling)

    def trust_level(folder):
        for path in (folder, chain[0], repo, primary_repo):
            if path is None:
                continue
            for spelling in (path, aliases.get(path, path)):
                key = str(spelling)
                if is_windows:
                    key = key.translate(ASCII_LOWER)
                if key in projects:
                    return projects[key]
        return None

    top_trust = trust_level(cwd)
    if top_trust == "untrusted":
        config["_untrusted"] = True
        return config
    for folder in chain:
        if trust_level(folder) == "trusted":
            local = read_config(folder / ".codex/config.toml")
            for key in ("project_doc_max_bytes", "project_doc_fallback_filenames"):
                if key in local:
                    config[key] = local[key]
    return config


def project_docs(cwd: pathlib.Path, fallbacks: tuple[str, ...] = (), markers=DEFAULT_ROOT_MARKERS, is_windows: bool = os.name == "nt") -> list[pathlib.Path]:
    """The instruction files loaded for `cwd`: from the git root down to it."""
    docs = []
    for folder in project_chain(cwd, markers):
        for name in ("AGENTS.override.md", "AGENTS.md", *fallbacks):
            if not name or name in (".", "..") or (is_windows and ("\\" in name or ":" in name)) or "/" in name or "\0" in name:
                continue
            candidate = folder / name
            if candidate.is_file():
                docs.append(candidate)
                break
    return docs


def strip_yaml_frontmatter(text: str) -> str:
    return FRONTMATTER_RE.sub("", text, count=1)


def has_valid_modular_frontmatter(path: pathlib.Path) -> bool:
    """Modular Antigravity rules require YAML frontmatter with a valid trigger (standalone AGENTS/GEMINI.md do not)."""
    if path.name in ("AGENTS.md", "GEMINI.md"):
        return True
    match = FRONTMATTER_RE.match(path.read_text(encoding="utf-8", errors="replace"))
    if not match:
        return False
    fields: dict[str, str] = {}
    for line in match.group(1).splitlines():
        if ":" in line and not line.startswith((" ", "\t", "#")):
            key, _, value = line.partition(":")
            clean = re.sub(r"\s+#.*$", "", value).strip().strip("\"'")
            fields[key.strip()] = clean
    trigger = fields.get("trigger", "")
    if trigger not in AGY_TRIGGERS:
        return False
    if trigger == "model_decision" and not fields.get("description"):
        return False
    return not (trigger == "glob" and not (fields.get("globs") or fields.get("glob")))


def _matches_patterns(name: str, patterns: list[str]) -> bool:
    for pattern in patterns:
        if not isinstance(pattern, str):
            continue
        if name == pattern or re.fullmatch(pattern, name):
            return True
    return False


def _resolve_manifest_target(raw: str, folder: pathlib.Path, root: pathlib.Path) -> pathlib.Path | None:
    if not raw or not isinstance(raw, str):
        return None
    candidate = pathlib.Path(os.path.expanduser(raw))
    if candidate.is_absolute():
        return candidate
    local = folder / candidate
    return local if local.exists() else root / candidate


def _collect_rules_manifest(
    manifest_path: pathlib.Path,
    folder: pathlib.Path,
    root: pathlib.Path,
    seen_manifests: set[pathlib.Path],
) -> list[pathlib.Path]:
    resolved_manifest = manifest_path.resolve()
    if resolved_manifest in seen_manifests or not manifest_path.is_file():
        return []
    seen_manifests.add(resolved_manifest)
    try:
        data = json.loads(manifest_path.read_text(encoding="utf-8", errors="replace"))
    except (json.JSONDecodeError, OSError):
        return []
    if not isinstance(data, dict):
        return []
    found: list[pathlib.Path] = []
    top_exclude = [p for p in data.get("exclude", []) if isinstance(p, str)]
    for parent in data.get("inherits", []):
        if isinstance(parent, dict) and parent.get("path"):
            target = _resolve_manifest_target(parent["path"], folder, root)
            if target is not None:
                found.extend(_collect_rules_manifest(target, target.parent, root, seen_manifests))
    for entry in data.get("entries", []):
        if not isinstance(entry, dict) or not entry.get("path"):
            continue
        target = _resolve_manifest_target(entry["path"], folder, root)
        if target is None or not target.exists():
            continue
        include_only = [p for p in entry.get("include_only", []) if isinstance(p, str)]
        exclude = [*top_exclude, *(p for p in entry.get("exclude", []) if isinstance(p, str))]
        if target.is_file():
            candidates = [target]
        elif any("/" in p for p in include_only):
            candidates = sorted(target.rglob("*.md"))
        else:
            candidates = sorted(target.glob("*.md"))
        for candidate in candidates:
            rel_name = candidate.name if target.is_file() else candidate.relative_to(target).as_posix()
            stem = candidate.stem
            if include_only and not (_matches_patterns(rel_name, include_only) or _matches_patterns(stem, include_only)):
                continue
            if exclude and (_matches_patterns(rel_name, exclude) or _matches_patterns(stem, exclude)):
                continue
            found.append(candidate)
    return found


def agy_project_docs(roots: list[pathlib.Path]) -> list[pathlib.Path]:
    """Workspace rule files Antigravity discovers across all workspaces (git or standalone) and `.agents/rules.json`."""
    docs: list[pathlib.Path] = []
    seen: set[pathlib.Path] = set()
    seen_manifests: set[pathlib.Path] = set()

    def add(path: pathlib.Path, modular: bool = False) -> None:
        if not path.is_file():
            return
        resolved = path.resolve()
        if resolved in seen:
            return
        if modular and not has_valid_modular_frontmatter(path):
            return
        seen.add(resolved)
        docs.append(path)

    for start in roots:
        chain = project_chain(start) if start.is_dir() else []
        if not chain:
            continue
        ws_root = chain[0]
        for folder in chain:
            for name in ("AGENTS.md", "GEMINI.md"):
                add(folder / name, modular=False)
            for cfg_dir in AGY_CONFIG_DIRS:
                base = folder / cfg_dir
                for name in ("AGENTS.md", "GEMINI.md"):
                    add(base / name, modular=False)
                rules_dir = base / "rules"
                if rules_dir.is_dir():
                    for rule in sorted(rules_dir.glob("*.md")):
                        add(rule, modular=True)
                manifest = base / "rules.json"
                if manifest.is_file():
                    for rule in _collect_rules_manifest(manifest, folder, ws_root, seen_manifests):
                        add(rule, modular=True)
    return docs


def expand_rule_text(
    path: pathlib.Path,
    seen: frozenset[pathlib.Path] = frozenset(),
    strip_frontmatter: bool = False,
) -> str:
    """Expand Antigravity `@[label](path)` includes, stripping included YAML frontmatter."""
    resolved = path.resolve()
    if resolved in seen:
        return ""
    raw = path.read_bytes().decode("utf-8", "replace")
    if strip_frontmatter:
        raw = strip_yaml_frontmatter(raw)
    next_seen = seen | {resolved}

    def replace(match: re.Match) -> str:
        ref = match.group(1).strip()
        target = pathlib.Path(os.path.expanduser(ref))
        if not target.is_absolute():
            target = path.parent / target
        return expand_rule_text(target, next_seen, strip_frontmatter=True) if target.is_file() else match.group(0)

    return AGY_INCLUDE.sub(replace, raw)


def expanded_rule_bytes(path: pathlib.Path) -> int:
    return len(expand_rule_text(path).encode("utf-8"))


def report(event: dict, limit: int, marker_dir: pathlib.Path, agy_limit: int = AGY_FILE_BUDGET, fallbacks: tuple[str, ...] = (), markers=DEFAULT_ROOT_MARKERS) -> str | None:
    if event.get("stop_hook_active") or event.get("continuationActive"):
        return None
    if hook_io.is_antigravity(event):
        raw_roots = [*(event.get("workspacePaths") or []), event.get("cwd")]
        roots: list[pathlib.Path] = []
        for item in raw_roots:
            if isinstance(item, str) and item:
                resolved = pathlib.Path(item).resolve()
                if resolved not in roots:
                    roots.append(resolved)
        over_agy = [
            (doc, size)
            for doc in agy_project_docs(roots)
            if (size := expanded_rule_bytes(doc)) > agy_limit
        ]
        if not over_agy:
            return None
        reason = REPORT_AGY.format(
            files=", ".join(f"{doc} ({size} B)" for doc, size in over_agy),
            budget=agy_limit,
            guide=GUIDE,
        )
    else:
        if limit <= 0:
            return None
        cwd = pathlib.Path(event["cwd"]).resolve()
        codex_docs = [
            doc for doc in project_docs(cwd, fallbacks, markers)
            if doc.read_text(encoding="utf-8", errors="replace").strip()
        ]
        codex_size = sum(doc.stat().st_size for doc in codex_docs)
        if codex_size <= limit:
            return None
        reason = REPORT_CODEX.format(
            files=", ".join(str(doc) for doc in codex_docs),
            size=codex_size,
            budget=limit,
            guide=GUIDE,
        )
    session_id = event.get("session_id") or event.get("conversationId") or "unknown"
    marker = marker_dir / session_id
    if marker.exists():
        return None
    marker_dir.mkdir(parents=True, exist_ok=True)
    marker.touch()
    return reason


def main() -> None:
    event = hook_io.read_event()
    runtime = pathlib.Path(os.environ.get("XDG_RUNTIME_DIR") or tempfile.gettempdir())
    config = {} if hook_io.is_antigravity(event) else codex_config(pathlib.Path(event["cwd"]))
    if config.get("_untrusted"):
        return
    limit = int(config.get("project_doc_max_bytes", DEFAULT_BUDGET))
    reason = report(event, limit, runtime / "agents-in-practice/project-doc-budget",
                    markers=config.get("project_root_markers", DEFAULT_ROOT_MARKERS),
                    fallbacks=tuple(config.get("project_doc_fallback_filenames", ())))
    if hook_io.is_antigravity(event):
        if reason:
            print(json.dumps({"decision": "continue", "reason": reason}))
        else:
            print(json.dumps({"decision": "stop"}))
        return
    if reason:
        print(json.dumps({"decision": "block", "reason": reason}))


if __name__ == "__main__":
    main()
