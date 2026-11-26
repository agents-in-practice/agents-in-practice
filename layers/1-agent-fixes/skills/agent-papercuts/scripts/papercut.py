#!/usr/bin/env python3
"""Capture and review small sources of agent friction in one SQLite store."""

from __future__ import annotations

import argparse
from contextlib import closing
import hashlib
import json
import os
import sqlite3
import stat
import sys
import unicodedata
import uuid
from datetime import UTC, datetime
from pathlib import Path
from typing import Any


KINDS = ("tool", "command", "setup", "docs", "cache", "error", "workflow", "other")
STATUSES = ("open", "resolved", "dismissed")
SCHEMA_VERSION = 3
DEFAULT_DB = Path.home() / ".codex" / "state" / "papercuts.sqlite3"


def utc_now() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def normalize_text(value: str) -> str:
    visible = "".join(
        " " if unicodedata.category(character) in {"Cc", "Cf", "Cs"} else character
        for character in value
    )
    return " ".join(visible.split())


def clean(
    value: str | None, *, field: str, limit: int, required: bool = False
) -> str | None:
    if value is None:
        if required:
            raise ValueError(f"{field} is required")
        return None
    normalized = normalize_text(value)
    if required and not normalized:
        raise ValueError(f"{field} cannot be empty")
    if len(normalized) > limit:
        raise ValueError(f"{field} exceeds {limit} characters")
    return normalized or None


def normalize_repo(value: str) -> str:
    resolved = Path(value).expanduser().resolve(strict=False)
    repo_root = next(
        (
            candidate
            for candidate in (resolved, *resolved.parents)
            if (candidate / ".git").exists()
        ),
        resolved,
    )
    material = os.path.normcase(str(repo_root))
    return "repo:" + hashlib.sha256(material.encode("utf-8")).hexdigest()[:20]


def fingerprint(repo: str, kind: str, friction: str) -> str:
    material = json.dumps(
        [os.path.normcase(repo), kind, " ".join(friction.casefold().split())],
        ensure_ascii=False,
        separators=(",", ":"),
    )
    return hashlib.sha256(material.encode("utf-8")).hexdigest()[:16]


def enforce_mode(path: Path, expected: int, *, label: str) -> None:
    path.chmod(expected)
    actual = stat.S_IMODE(path.stat().st_mode)
    if actual != expected:
        raise PermissionError(
            f"{label} permissions are {actual:04o}; expected {expected:04o}: {path}"
        )


def connect(path: Path) -> sqlite3.Connection:
    path = path.expanduser().resolve(strict=False)
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    enforce_mode(path.parent, 0o700, label="database directory")
    if path.exists() and not path.is_file():
        raise ValueError(f"database path is not a file: {path}")
    try:
        descriptor = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    except FileExistsError:
        pass
    else:
        os.close(descriptor)
    enforce_mode(path, 0o600, label="database file")
    connection = sqlite3.connect(path, timeout=10)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA busy_timeout = 10000")
    schema_version = connection.execute("PRAGMA user_version").fetchone()[0]
    if not 0 <= schema_version <= SCHEMA_VERSION:
        connection.close()
        raise ValueError(
            f"unsupported database schema version {schema_version}; expected at most "
            f"version {SCHEMA_VERSION}"
        )
    connection.execute("PRAGMA journal_mode = DELETE")
    connection.execute(
        """
        CREATE TABLE IF NOT EXISTS papercuts (
            id TEXT PRIMARY KEY,
            created_at TEXT NOT NULL,
            repo TEXT NOT NULL,
            task_id TEXT,
            model TEXT NOT NULL,
            kind TEXT NOT NULL,
            doing TEXT NOT NULL,
            friction TEXT NOT NULL,
            guess TEXT,
            fingerprint TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'open'
                CHECK (status IN ('open', 'resolved', 'dismissed')),
            closed_at TEXT,
            closure_note TEXT
        )
        """
    )
    connection.execute(
        "CREATE INDEX IF NOT EXISTS papercuts_status_repo_idx ON papercuts(status, repo, created_at)"
    )
    connection.execute(
        "CREATE INDEX IF NOT EXISTS papercuts_fingerprint_idx ON papercuts(status, fingerprint)"
    )
    if schema_version in (1, 2):
        rows = connection.execute(
            """
            SELECT id, repo, task_id, model, kind, doing, friction, guess, closure_note
            FROM papercuts
            """
        ).fetchall()
        updates = []
        for row in rows:
            repo = normalize_repo(row["repo"])
            model = normalize_text(row["model"]) or "unknown"
            doing = normalize_text(row["doing"]) or "[redacted]"
            friction = normalize_text(row["friction"]) or "[redacted]"
            guess = normalize_text(row["guess"]) if row["guess"] else None
            closure_note = (
                normalize_text(row["closure_note"]) if row["closure_note"] else None
            )
            updates.append(
                (
                    repo,
                    None,
                    model,
                    doing,
                    friction,
                    guess,
                    closure_note,
                    fingerprint(repo, row["kind"], friction),
                    row["id"],
                )
            )
        connection.executemany(
            """
            UPDATE papercuts
            SET repo = ?, task_id = ?, model = ?, doing = ?, friction = ?, guess = ?,
                closure_note = ?, fingerprint = ?
            WHERE id = ?
            """,
            updates,
        )
    if schema_version < SCHEMA_VERSION:
        connection.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")
    connection.commit()
    enforce_mode(path, 0o600, label="database file")
    return connection



def connect_read_only(path: Path) -> sqlite3.Connection:
    """Open an existing current-schema store without initializing or chmodding it."""
    path = path.expanduser().resolve(strict=False)
    connection = sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=10)
    try:
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA query_only = ON")
        version = connection.execute("PRAGMA user_version").fetchone()[0]
        if version != SCHEMA_VERSION:
            raise ValueError(
                f"read requires schema {SCHEMA_VERSION}, found {version}; "
                "run papercut init explicitly to initialize or migrate the store"
            )
        return connection
    except BaseException:
        connection.close()
        raise


def visible_rows(rows: list[sqlite3.Row], limit: int) -> list[sqlite3.Row]:
    if len(rows) > limit:
        print(
            f"papercut: output truncated at {limit}; increase --limit for a complete review",
            file=sys.stderr,
        )
    return rows[:limit]


def rows_as_dicts(rows: list[sqlite3.Row]) -> list[dict[str, Any]]:
    return [dict(row) for row in rows]


def markdown_cell(value: Any) -> str:
    if value is None:
        return ""
    return str(value).replace("|", "\\|").replace("\n", " ")


def print_rows(rows: list[dict[str, Any]], output_format: str, columns: list[str]) -> None:
    if output_format == "json":
        print(json.dumps(rows, ensure_ascii=False, indent=2))
        return
    if not rows:
        print("No matching papercuts.")
        return
    print("| " + " | ".join(columns) + " |")
    print("| " + " | ".join("---" for _ in columns) + " |")
    for row in rows:
        print("| " + " | ".join(markdown_cell(row.get(column)) for column in columns) + " |")


def command_init(args: argparse.Namespace) -> None:
    with closing(connect(args.db)) as connection, connection:
        count = connection.execute("SELECT COUNT(*) FROM papercuts").fetchone()[0]
    print(json.dumps({"db": str(args.db.expanduser().resolve(strict=False)), "events": count}))


def command_add(args: argparse.Namespace) -> None:
    repo = normalize_repo(args.repo)
    model = clean(args.model, field="model", limit=200, required=True)
    doing = clean(args.doing, field="doing", limit=240, required=True)
    friction = clean(args.friction, field="friction", limit=800, required=True)
    guess = clean(args.guess, field="guess", limit=400)
    event_id = uuid.uuid4().hex[:12]
    created_at = utc_now()
    event_fingerprint = fingerprint(repo, args.kind, friction)
    with closing(connect(args.db)) as connection, connection:
        connection.execute(
            """
            INSERT INTO papercuts (
                id, created_at, repo, model, kind, doing, friction, guess,
                fingerprint, status
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open')
            """,
            (
                event_id,
                created_at,
                repo,
                model,
                args.kind,
                doing,
                friction,
                guess,
                event_fingerprint,
            ),
        )
    print(
        json.dumps(
            {"id": event_id, "created_at": created_at, "fingerprint": event_fingerprint},
            ensure_ascii=False,
        )
    )


def query_filters(args: argparse.Namespace) -> tuple[list[str], list[Any]]:
    clauses = ["status = ?"]
    params: list[Any] = [args.status]
    if not getattr(args, "all_repos", False):
        clauses.append("repo = ?")
        params.append(normalize_repo(args.repo))
    if getattr(args, "kind", None):
        clauses.append("kind = ?")
        params.append(args.kind)
    return clauses, params


def command_list(args: argparse.Namespace) -> None:
    clauses, params = query_filters(args)
    params.append(args.limit + 1)
    with closing(connect_read_only(args.db)) as connection:
        rows = connection.execute(
            f"""
            SELECT id, created_at, repo, kind, model, doing, friction, guess, status
            FROM papercuts
            WHERE {' AND '.join(clauses)}
            ORDER BY created_at DESC
            LIMIT ?
            """,
            params,
        ).fetchall()
    print_rows(
        rows_as_dicts(visible_rows(rows, args.limit)),
        args.format,
        ["id", "created_at", "repo", "kind", "doing", "friction", "guess"],
    )


def command_groups(args: argparse.Namespace) -> None:
    clauses, params = query_filters(args)
    params.append(args.limit + 1)
    with closing(connect_read_only(args.db)) as connection:
        rows = connection.execute(
            f"""
            SELECT
                fingerprint,
                COUNT(*) AS occurrences,
                MIN(created_at) AS first_seen,
                MAX(created_at) AS last_seen,
                MIN(repo) AS repo,
                MIN(kind) AS kind,
                MIN(doing) AS sample_doing,
                MIN(friction) AS sample_friction,
                GROUP_CONCAT(id, ',') AS event_ids
            FROM papercuts
            WHERE {' AND '.join(clauses)}
            GROUP BY fingerprint
            ORDER BY occurrences DESC, last_seen DESC
            LIMIT ?
            """,
            params,
        ).fetchall()
    print_rows(
        rows_as_dicts(visible_rows(rows, args.limit)),
        args.format,
        [
            "fingerprint",
            "occurrences",
            "last_seen",
            "repo",
            "kind",
            "sample_doing",
            "sample_friction",
            "event_ids",
        ],
    )


def command_close(args: argparse.Namespace) -> None:
    note = clean(args.note, field="note", limit=2000, required=True)
    unique_ids = list(dict.fromkeys(args.ids))
    placeholders = ",".join("?" for _ in unique_ids)
    with closing(connect(args.db)) as connection, connection:
        connection.execute("BEGIN IMMEDIATE")
        known = {
            row["id"]: row["status"]
            for row in connection.execute(
                f"SELECT id, status FROM papercuts WHERE id IN ({placeholders})", unique_ids
            ).fetchall()
        }
        missing = [event_id for event_id in unique_ids if event_id not in known]
        if missing:
            raise ValueError("unknown event ids: " + ", ".join(missing))
        already_closed = [event_id for event_id in unique_ids if known[event_id] != "open"]
        if already_closed:
            raise ValueError("events are already closed: " + ", ".join(already_closed))
        closed_at = utc_now()
        cursor = connection.execute(
            f"""
            UPDATE papercuts
            SET status = ?, closed_at = ?, closure_note = ?
            WHERE status = 'open' AND id IN ({placeholders})
            """,
            [args.status, closed_at, note, *unique_ids],
        )
        if cursor.rowcount != len(unique_ids):
            raise ValueError("one or more events changed while being closed")
    print(json.dumps({"status": args.status, "closed_at": closed_at, "ids": unique_ids}))


def command_stats(args: argparse.Namespace) -> None:
    with closing(connect_read_only(args.db)) as connection:
        rows = connection.execute(
            "SELECT status, COUNT(*) AS count FROM papercuts GROUP BY status ORDER BY status"
        ).fetchall()
    counts = {status: 0 for status in STATUSES}
    counts.update({row["status"]: row["count"] for row in rows})
    print(json.dumps({"db": str(args.db.expanduser().resolve(strict=False)), **counts}))


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.set_defaults(db=DEFAULT_DB)
    subparsers = parser.add_subparsers(dest="command", required=True)

    init_parser = subparsers.add_parser("init", help="Initialize the store")
    init_parser.set_defaults(func=command_init)

    add_parser = subparsers.add_parser("add", help="Record one papercut")
    add_parser.add_argument("--repo", default=os.getcwd())
    add_parser.add_argument("--model", default=os.environ.get("CODEX_MODEL", "unknown"))
    add_parser.add_argument("--kind", choices=KINDS, default="other")
    add_parser.add_argument("--doing", required=True)
    add_parser.add_argument("--friction", required=True)
    add_parser.add_argument("--guess")
    add_parser.set_defaults(func=command_add)

    for name, function in (("list", command_list), ("groups", command_groups)):
        query_parser = subparsers.add_parser(name, help=f"Show {name}")
        query_parser.add_argument("--status", choices=STATUSES, default="open")
        scope = query_parser.add_mutually_exclusive_group()
        scope.add_argument("--repo", default=os.getcwd())
        scope.add_argument("--all-repos", action="store_true")
        query_parser.add_argument("--kind", choices=KINDS)
        query_parser.add_argument("--limit", type=int, default=50)
        query_parser.add_argument("--format", choices=("markdown", "json"), default="markdown")
        query_parser.set_defaults(func=function)

    close_parser = subparsers.add_parser("close", help="Resolve or dismiss events")
    close_parser.add_argument("--status", choices=("resolved", "dismissed"), required=True)
    close_parser.add_argument("--note", required=True)
    close_parser.add_argument("ids", nargs="+")
    close_parser.set_defaults(func=command_close)

    stats_parser = subparsers.add_parser("stats", help="Show event counts")
    stats_parser.set_defaults(func=command_stats)
    return parser


def main() -> int:
    parser = build_parser()
    args = parser.parse_args()
    if hasattr(args, "limit") and args.limit < 1:
        parser.error("--limit must be at least 1")
    try:
        args.func(args)
    except (OSError, sqlite3.Error, ValueError) as error:
        print(f"papercut: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
