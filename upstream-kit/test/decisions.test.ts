import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { checkDecisions } from "../src/build.ts";
import { report } from "../src/decisions-cli.ts";
import { Conflict, openDecisions, Refused } from "../src/decisions.ts";
import { loadDrafts } from "../src/draft.ts";
import { fixture } from "./fixture.ts";

function setup() {
  const root = fixture();
  const drafts = new Map(loadDrafts(root).map((d) => [d.id, d]));
  const db = openDecisions(root);
  const decide = (id: string, changes: object, expect?: object) => db.decide(drafts.get(id)!, changes, expect);
  return { root, db, decide, choice: (id: string) => db.all().get(id) };
}

describe("decide", () => {
  test("records and clears a choice; the version stays", () => {
    const { decide, choice } = setup();
    decide("open", { decision: "post" });
    decide("open", { note: "  remove the second paragraph  " });
    expect(choice("open")).toMatchObject({ decision: "post", note: "remove the second paragraph" });
    decide("open", { decision: null });
    decide("open", { note: "" });
    expect(choice("open")).toMatchObject({ decision: null, note: null, version: expect.any(String) });
  });

  test("a note never beside a decision leaves nothing when cleared", () => {
    const { decide, choice } = setup();
    decide("open", { note: "x" });
    decide("open", { note: null });
    expect(choice("open")).toBeUndefined();
  });

  test("a change keeps the field it does not name", () => {
    const { decide, choice } = setup();
    decide("open", { note: "check the repro" });
    decide("open", { decision: "later" });
    expect(choice("open")).toMatchObject({ decision: "later", note: "check the repro" });
  });

  test("a write expecting an old version changes nothing", () => {
    const { decide, choice } = setup();
    const later = decide("open", { decision: "later" });
    expect(() => decide("open", { decision: "post" }, { version: null })).toThrow(Conflict);
    expect(choice("open")?.decision).toBe("later");
    decide("open", { decision: "post" }, { version: later });
    expect(choice("open")?.decision).toBe("post");
  });

  test("an undo cannot restore over a decision that came back to its value", () => {
    const { decide, choice } = setup();
    const post = decide("open", { decision: "post" });
    const mine = decide("open", { decision: "drop" }, { version: post }); // tab A: post -> drop
    const theirs = decide("open", { decision: "later" }); // tab B: later, then drop again
    decide("open", { decision: "drop" }, { version: theirs });
    expect(() => decide("open", { decision: "post" }, { version: mine })).toThrow(Conflict); // tab A undoes its drop
    expect(choice("open")?.decision).toBe("drop");
  });

  test("an undo cannot restore over a decision cleared again", () => {
    const { decide, choice } = setup();
    const post = decide("open", { decision: "post" });
    const mine = decide("open", { decision: null }, { version: post });
    const theirs = decide("open", { decision: "later" });
    decide("open", { decision: null }, { version: theirs });
    expect(() => decide("open", { decision: "post" }, { version: mine })).toThrow(Conflict);
    expect(choice("open")?.decision).toBeNull();
  });

  test("a note keeps the decision version, and a note write expects the saved note", () => {
    const { decide } = setup();
    const version = decide("open", { decision: "later" });
    expect(decide("open", { note: "x" }, { note: null })).toBe(version);
    expect(() => decide("open", { note: "y" }, { note: null })).toThrow(Conflict);
  });

  test("refuses what it must not write", () => {
    const { root, db, decide } = setup();
    for (const [id, changes, exp] of [
      ["sent", { decision: "post" }],
      ["gone", { decision: "post" }],
      ["open", { decision: "send" }],
      ["open", {}],
      ["open", { at: "x" }],
      ["open", { decision: "post" }, { decision: null }],
      ["open", { note: 5 }],
      ["open", { decision: "post" }, 5],
      ["open", { decision: "post" }, []],
      ["open", { decision: "post" }, { version: 5 }],
    ] as [string, object, object?][])
      expect(() => decide(id, changes, exp)).toThrow(Refused);
    expect(db.all().size).toBe(0);
    expect(db.seq()).toBe(0);
    expect(existsSync(join(root, "state", "decisions.sqlite"))).toBe(true);
  });

  test("a draft offers the choices of its stage, and none once there is nothing to decide", () => {
    const { decide, choice } = setup();
    decide("partial", { decision: "accept", note: "the docs can wait" });
    decide("gone", { decision: "pursue" });
    expect(choice("partial")).toMatchObject({ decision: "accept", note: "the docs can wait" });
    expect(choice("gone")?.decision).toBe("pursue");
    expect(() => decide("open", { decision: "pursue" })).toThrow("open is open: it offers post, revise, later, drop, not pursue");
    expect(() => decide("gone", { decision: "post" })).toThrow(Refused);
    expect(() => decide("sent", { note: "x" })).toThrow("sent is done: it has nothing to decide");
  });

  test("a spent decision stays spent when the draft returns to the stage that offered it", () => {
    const { root, db, decide, choice } = setup();
    decide("gone", { decision: "pursue", note: "check #42 again" });
    const read = report(loadDrafts(root), db.all()).gone!;
    db.spend("gone", read.token);
    expect(choice("gone")).toMatchObject({ decision: null, note: null }); // the comment was the instruction for that work
    expect(report(loadDrafts(root), db.all()).gone).toBeUndefined(); // nothing in force, nothing to report
    expect(() => db.spend("gone", read.token)).toThrow(Conflict); // nothing left to spend
  });

  // A draft sent for rework stays open: once the agent has reworked it, it waits for the user's decision again, and the
  // comment that asked for the rework is not handed to the next agent.
  test("a draft reworked waits for a decision again, without the comment it was reworked by", () => {
    const { root, db, decide, choice } = setup();
    decide("open", { decision: "revise", note: "check why it is 30 fps, not 60" });
    const read = report(loadDrafts(root), db.all()).open!;
    expect(read).toMatchObject({ stage: "open", decision: "revise" });
    db.spend("open", read.token);
    expect(report(loadDrafts(root), db.all()).open).toBeUndefined();
    expect(db.db.query("SELECT field, value FROM log WHERE id = 'open' ORDER BY seq").all()).toEqual([
      { field: "decision", value: "revise" },
      { field: "note", value: "check why it is 30 fps, not 60" },
      { field: "decision", value: null },
      { field: "note", value: null },
    ]);
    expect(choice("open")).toMatchObject({ decision: null, note: null });
  });

  test("the agent's done leaves a decision or comment the user changed since it read them", () => {
    const { root, db, decide, choice } = setup();
    const v1 = decide("gone", { decision: "pursue", note: "first" });
    const read = report(loadDrafts(root), db.all()).gone!;
    const v2 = decide("gone", { decision: null }, { version: v1 }); // the user takes it back and chooses it again
    decide("gone", { decision: "pursue" }, { version: v2 });
    expect(() => db.spend("gone", read.token)).toThrow("gone has changed since it was read");
    expect(choice("gone")?.decision).toBe("pursue");
    decide("gone", { note: "second" }, { note: "first" }); // a new comment alone is newer work too
    const again = report(loadDrafts(root), db.all()).gone!;
    decide("gone", { note: "third" }, { note: "second" });
    expect(() => db.spend("gone", again.token)).toThrow(Conflict);
    decide("gone", { note: "second" }, { note: "third" }); // back to the comment it read: still a change since
    expect(() => db.spend("gone", again.token)).toThrow(Conflict);
    expect(choice("gone")).toMatchObject({ decision: "pursue", note: "second" });
  });

  test("the report lists a choice whose draft is gone, as stored", () => {
    const { root, db, decide } = setup();
    decide("open", { decision: "later", note: "n" });
    db.rename("open", "renamed");
    expect(report(loadDrafts(root), db.all())).toEqual({
      renamed: { stage: null, decision: "later", note: "n", token: expect.any(String) },
    });
  });

  test("every write is logged, and rename moves the choice", () => {
    const { db, decide, choice } = setup();
    decide("open", { decision: "later", note: "n" });
    expect(db.seq()).toBe(2);
    db.rename("open", "renamed");
    expect(db.all().has("renamed")).toBe(true);
    expect(choice("open")).toBeUndefined();
    expect(() => db.rename("open", "x")).toThrow(Refused);
    decide("open", { decision: "drop" }); // made on the page after the folder was renamed back
    expect(() => db.rename("open", "renamed")).toThrow("renamed already has a choice");
    expect(choice("renamed")?.decision).toBe("later");
  });

  test("the build fails on a decision for no draft", () => {
    const { root } = setup();
    const drafts = loadDrafts(root);
    expect(checkDecisions(drafts, ["open"])).toEqual([]);
    expect(checkDecisions(drafts, ["renamed"])).toHaveLength(1);
  });
});

describe("schema", () => {
  const OLD = `CREATE TABLE choice (
     id TEXT PRIMARY KEY,
     decision TEXT CHECK (decision IN ('post', 'later', 'drop')),
     note TEXT CHECK (note IS NULL OR trim(note) = note AND note <> ''),
     version TEXT,
     at TEXT NOT NULL
   ) STRICT`;
  const make = (table: string, rows: [string, string | null][]) => {
    const root = fixture(),
      file = join(root, "old.sqlite"),
      db = new Database(file);
    db.run(table);
    for (const [id, decision] of rows) db.query("INSERT INTO choice VALUES (?, ?, NULL, 'v1', 'now')").run(id, decision);
    db.close();
    return { root, file };
  };

  test("a table from an older schema is rebuilt with its rows", () => {
    const { root, file } = make(OLD, [["open", "later"]]);
    const db = openDecisions(root, file);
    expect(db.all().get("open")).toMatchObject({ decision: "later", version: "v1" });
    db.decide(
      loadDrafts(root).find((d) => d.id === "partial")!,
      { decision: "pursue" },
    );
    expect(db.all().get("partial")?.decision).toBe("pursue");
    db.db.close();
    expect(openDecisions(root, file).all().size).toBe(2); // and opens again as it is
  });

  test("legacy post approvals need fresh review and a note update cannot renew them", () => {
    const { root, file } = make(OLD, [["open", "post"]]);
    const store = openDecisions(root, file);
    const drafts = loadDrafts(root),
      draft = drafts.find((d) => d.id === "open")!;
    try {
      expect(report(drafts, store.all()).open).toBeUndefined();
      store.decide(draft, { note: "review this" });
      expect(report(drafts, store.all()).open).toBeUndefined();
      store.decide(draft, { decision: "post" });
      expect(report(drafts, store.all()).open?.decision).toBe("post");
    } finally {
      store.db.close();
    }
  });

  test("a row the new schema refuses stops the migration, and nothing changes", () => {
    const { root, file } = make(OLD.replace(/ CHECK \(decision IN [^)]*\)\)/, ""), [["open", "send"]]);
    expect(() => openDecisions(root, file)).toThrow("CHECK constraint failed");
    const db = new Database(file, { readonly: true });
    expect(db.query("SELECT name FROM sqlite_schema WHERE type = 'table'").all()).toEqual([{ name: "choice" }]);
    expect(db.query("SELECT decision FROM choice").all()).toEqual([{ decision: "send" }]);
  });
});
