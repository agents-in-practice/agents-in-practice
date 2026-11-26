// The user's choice on each draft, in state/decisions.sqlite. The review page records it through serve; agents read
// it with `bun run decisions`. Every change is also appended to `log`, whose last seq is part of the page's revision.
// It also hands out the drafts' numbers (`number`), so two writers at once never take the same one.
import { Database } from "bun:sqlite";
import { existsSync, linkSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { CHOICES, missingScreenshot, signature, stage } from "./choices.ts";
import { DECISIONS, type Choice, type Decision, type Draft } from "./types.ts";

export class Refused extends Error {}
export class Conflict extends Error {}
// The draft is not there to decide on as it is now: being written (`problems`), or gone.
export class Unloadable extends Error {}

// Each table as it should be. One statement per call: bun:sqlite runs a multi-statement string past a failing
// statement, and a schema must not half-apply.
const SCHEMA = [
  `CREATE TABLE handoff (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      owner_token TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      at TEXT NOT NULL,
      ids TEXT NOT NULL,
      outcome TEXT NOT NULL CHECK (outcome IN ('sending','unknown','refused','started')),
      error TEXT
    ) STRICT`,
  `CREATE TABLE choice (
     id TEXT PRIMARY KEY,
     decision TEXT CHECK (decision IN (${DECISIONS.map((d) => `'${d}'`).join(", ")})),
     note TEXT CHECK (note IS NULL OR trim(note) = note AND note <> ''),
     version TEXT,
     sig TEXT,
     at TEXT NOT NULL
   ) STRICT`,
  `CREATE TABLE log (
     seq INTEGER PRIMARY KEY AUTOINCREMENT,
     id TEXT NOT NULL,
     field TEXT NOT NULL CHECK (field IN ('decision', 'note', 'id')),
     value TEXT,
     at TEXT NOT NULL
   ) STRICT`,
  `CREATE TABLE number (
     n INTEGER PRIMARY KEY CHECK (n > 0),
     at TEXT NOT NULL
   ) STRICT`,
];
const tableName = (sql: string) => /^CREATE TABLE (\w+)/.exec(sql)![1]!;

// Create each missing table, and rebuild one whose stored definition differs from SCHEMA, keeping its rows: a row the
// new definition refuses fails the whole migration, and nothing changes.
function migrate(db: Database) {
  const stored = db.query<{ sql: string }, [string]>("SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = ?");
  db.transaction(() => {
    for (const sql of SCHEMA) {
      const name = tableName(sql),
        was = stored.get(name)?.sql;
      if (was === sql) continue;
      if (was !== undefined) db.run(`ALTER TABLE ${name} RENAME TO ${name}_old`);
      db.run(sql);
      if (was === undefined) continue;
      const cols = db
        .query<{ name: string }, []>(`PRAGMA table_info(${name}_old)`)
        .all()
        .map((c) => c.name)
        .join(", ");
      db.run(`INSERT INTO ${name} (${cols}) SELECT ${cols} FROM ${name}_old`);
      db.run(`DROP TABLE ${name}_old`);
    }
  }).immediate();
}

export interface Changes {
  decision?: Decision | null;
  note?: string | null;
}
// What a conditional write expects the draft to hold: `version` of its decision (null: none recorded yet) and/or the
// saved `note` (null: none).
export interface Expect {
  sig?: string | null;
  version?: string | null;
  note?: string | null;
}

const now = () => new Date().toISOString().replace(/\.\d+Z$/, "Z");
const newVersion = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, "0")).join("");

// What a reader of a choice saw: the number of the last change logged on it, which moves with every write, also one
// that brings a value back.
export const token = (c: Pick<Choice, "seq">) => String(c.seq);

// A new database comes into place already in WAL mode, which the file keeps: two processes switching one new file to
// WAL at once fail with SQLITE_BUSY without waiting for busy_timeout ("two writers at once" in test/finding.test.ts).
function create(file: string) {
  if (existsSync(file)) return;
  const fresh = `${file}.${crypto.randomUUID()}`;
  try {
    const db = new Database(fresh);
    db.run("PRAGMA journal_mode = WAL");
    db.close();
    linkSync(fresh, file);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
  } finally {
    rmSync(fresh, { force: true });
  }
}

export function openDecisions(root: string, file = join(root, "state", "decisions.sqlite")) {
  mkdirSync(join(file, ".."), { recursive: true });
  create(file);
  const db = new Database(file, { strict: true });
  db.run("PRAGMA busy_timeout = 5000");
  migrate(db);
  const SELECT =
    "SELECT id, decision, note, version, sig, at, (SELECT ifnull(max(seq), 0) FROM log WHERE log.id = choice.id) AS seq FROM choice";
  const get = db.query<Choice, [string]>(`${SELECT} WHERE id = ?`);
  const log = db.query("INSERT INTO log (id, field, value, at) VALUES (?, ?, ?, ?)");

  // Change the named fields of the choice on a draft and keep the others; return the decision's version, a fresh one
  // on every decision write. With `expect`, change them only while the draft still holds what it names, so a page
  // holding an older copy cannot overwrite or undo a change made elsewhere, even a decision that came back to the
  // same value. A draft keeps its version once it has one, also with neither field left, so a cleared decision is
  // told apart from the unset state before it.
  // `draft` may be read inside the write, so the draft decided on is the one on disk while the write holds the
  // database: `bun run finish` checks the decision and moves the draft under the same lock.
  const decide = db.transaction((which: Draft | (() => Draft), changes: Changes, expect: Expect = {}): string | null => {
    const draft = typeof which === "function" ? which() : which;
    const keys = Object.keys(changes);
    if (!keys.length || keys.some((k) => k !== "decision" && k !== "note"))
      throw new Refused(`expected decision and/or note, got ${keys.join(", ")}`);
    if (
      typeof expect !== "object" ||
      expect === null ||
      Array.isArray(expect) ||
      Object.values(expect).some((v) => v !== null && typeof v !== "string")
    )
      throw new Refused("expect should map version, sig or note to text or null");
    if (Object.keys(expect).some((k) => k !== "sig" && k !== "version" && k !== "note"))
      throw new Refused(`expect names version, sig or note, got ${Object.keys(expect).join(", ")}`);
    if ("decision" in changes && changes.decision !== null && !DECISIONS.includes(changes.decision!))
      throw new Refused(`unknown decision ${JSON.stringify(changes.decision)}`);
    if ("note" in changes && changes.note !== null && typeof changes.note !== "string") throw new Refused("note should be text or null");
    const offered = CHOICES[stage(draft)];
    if (!offered.length) throw new Refused(`${draft.id} is ${stage(draft)}: it has nothing to decide`);
    if (changes.decision && !offered.includes(changes.decision))
      throw new Refused(`${draft.id} is ${stage(draft)}: it offers ${offered.join(", ")}, not ${changes.decision}`);
    if (changes.decision === "post" && missingScreenshot(draft)) throw new Refused("screenshot is missing");
    if (changes.decision === "post" && typeof which === "function" && !expect.sig)
      throw new Conflict("post requires the reviewed draft signature");
    const current = get.get(draft.id);
    const held = { sig: signature(draft), version: current?.version ?? null, note: current?.note ?? null };
    for (const [k, v] of Object.entries(expect) as [keyof Expect, string | null][])
      if (held[k] !== (v || null)) throw new Conflict(`${draft.id} has changed meanwhile: ${k} is ${held[k]}`);
    const at = now();
    const next = {
      decision: "decision" in changes ? (changes.decision ?? null) : (current?.decision ?? null),
      note: "note" in changes ? changes.note?.trim() || null : (current?.note ?? null),
      version: "decision" in changes ? newVersion() : (current?.version ?? null),
    };
    for (const k of keys as (keyof Changes)[]) log.run(draft.id, k, next[k], at);
    if (next.decision || next.note || next.version)
      db.query("INSERT OR REPLACE INTO choice (id, decision, note, version, sig, at) VALUES (?, ?, ?, ?, ?, ?)").run(
        draft.id,
        next.decision,
        next.note,
        next.version,
        "decision" in changes ? (changes.decision === "post" ? held.sig : null) : (current?.sig ?? null),
        at,
      );
    else db.query("DELETE FROM choice WHERE id = ?").run(draft.id); // a note that never had a decision beside it, cleared
    return next.version;
  });

  return {
    db,
    decide: (draft: Draft | (() => Draft), changes: Changes, expect?: Expect) => decide.immediate(draft, changes, expect),
    all: () =>
      new Map(
        db
          .query<Choice & { id: string }, []>(SELECT)
          .all()
          .map(({ id, ...c }) => [id, c]),
      ),
    ids: () =>
      db
        .query<{ id: string }, []>("SELECT id FROM choice WHERE decision IS NOT NULL OR note IS NOT NULL")
        .all()
        .map((r) => r.id),
    // The last change's number: it moves on every write, also across a restart.
    seq: () => db.query<{ seq: number | null }, []>("SELECT max(seq) AS seq FROM log").get()?.seq ?? 0,
    // The agent marks a decision it has acted on as spent, so it does not count again while or if the draft is at the
    // stage that offers it (a draft reworked stays open; archived, restored, archived again). The comment goes with it:
    // it was the instruction for that work, and the log keeps it. The agent names the choice it read by its token: a
    // decision or comment the user changed since, even back to the same value, is newer work and stays.
    spend: db.transaction((id: string, read: string) => {
      const current = get.get(id);
      if (!current?.decision || token(current) !== read)
        throw new Conflict(`${id} has changed since it was read; run \`bun run decisions\` and act on what it shows now`);
      const at = now();
      log.run(id, "decision", null, at);
      if (current.note) log.run(id, "note", null, at);
      db.query("UPDATE choice SET decision = NULL, sig = NULL, note = NULL, version = ?, at = ? WHERE id = ?").run(newVersion(), at, id);
    }),
    // The next number for a new draft: past every number given out and every one in drafts/ (`top`, read while
    // the others wait), a draft given its number by hand included. Each is given once, used or not.
    reserve: (top: () => number) =>
      db
        .transaction(() => {
          const given = db.query<{ n: number | null }, []>("SELECT max(n) AS n FROM number").get()?.n ?? 0;
          const n = Math.max(given, top()) + 1;
          db.query("INSERT INTO number (n, at) VALUES (?, ?)").run(n, now());
          return n;
        })
        .immediate(),
    rename: db.transaction((from: string, to: string) => {
      // A choice made on the page between renaming the folder and this call is already under the new id.
      if (get.get(to)) throw new Refused(`${to} already has a choice; see both with \`bun run decisions\` and keep one by hand`);
      if (!db.query("UPDATE choice SET id = ? WHERE id = ?").run(to, from).changes) throw new Refused(`no choice recorded for ${from}`);
      log.run(to, "id", from, now());
    }),
  };
}

export type Decisions = ReturnType<typeof openDecisions>;
