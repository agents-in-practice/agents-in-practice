// A post closed with nothing left to do is kept short in done/: `bun run finish` moves it there, the loader reads it as
// a finished draft, and the build asks for it.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkFinished } from "../src/build.ts";
import { checkClosed } from "../src/forge.ts";
import { CHOICES, stage } from "../src/choices.ts";
import { openDecisions, type Decisions } from "../src/decisions.ts";
import { loadDrafts, loadReadable } from "../src/draft.ts";
import { topNumber } from "../src/finding.ts";
import { CannotFinish, finish as finishWith } from "../src/finish.ts";
import { isDone, type Done } from "../src/types.ts";
import { view } from "../src/view.ts";
import { fixture, writeDraft } from "./fixture.ts";

const dbs = new Map<string, Decisions>();
const db = (root: string) => dbs.get(root) ?? dbs.set(root, openDecisions(root)).get(root)!;
const finish = (root: string, id: string, summary: string) => finishWith(root, db(root), id, summary);
const CLOSED = { posted: "https://github.com/o/r/issues/5", closed: { by: "https://github.com/o/r/pull/6" } };
function writeDone(root: string, id: string, meta: Record<string, unknown>) {
  mkdirSync(join(root, "done"), { recursive: true });
  const all = { n: 20, kind: "issue", repo: "o/r", title: "T", ...CLOSED, summary: "Fixed in #6.", ...meta };
  writeFileSync(
    join(root, "done", `${id}.yaml`),
    Object.entries(all)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => `${k}: ${JSON.stringify(v)}\n`)
      .join(""),
  );
}

describe("finish", () => {
  test("keeps where it went, what closed it and the summary, and takes the folder away", () => {
    const root = fixture();
    mkdirSync(join(root, "screenshots"));
    writeFileSync(join(root, "screenshots", "own.png"), "");
    const shots = [{ file: "screenshots/own.png", caption: "A" }];
    writeDraft(root, "fixed", { n: 7, labels: ["bug"], screenshots: shots, ...CLOSED });
    finish(root, "fixed", "  Fixed in #6, as proposed.\n");
    expect(readdirSync(join(root, "screenshots"))).toEqual(["own.png"]); // the build names it; another draft may still show it
    expect(existsSync(join(root, "drafts", "fixed"))).toBe(false);
    const d = loadDrafts(root).find((x) => x.id === "fixed") as Done;
    expect(d).toMatchObject({ n: 7, kind: "issue", title: "Title", ...CLOSED, summary: "Fixed in #6, as proposed." });
    expect(d).not.toHaveProperty("labels");
    expect(stage(d)).toBe("finished");
    expect(CHOICES[stage(d)]).toEqual([]);
    expect(view(d, undefined).summary).toContain('<a href="https://github.com/o/r/issues/6">#6</a>');
    expect(readdirSync(join(root, "state")).filter((f) => !f.startsWith("decisions.sqlite"))).toEqual(["finished"]); // no file half-written
  });

  test("a comment keeps the thread it answered", () => {
    const root = fixture();
    writeDraft(root, "said", { n: 7, kind: "comment", parent_kind: "pr", parent_number: 9, parent_title: "Fix", ...CLOSED });
    finish(root, "said", "Answered.");
    expect(
      view(
        loadDrafts(root).find((d) => d.id === "said")!,
        undefined,
      ),
    ).toMatchObject({ title: "Fix", parent: { number: 9 } });
  });

  test("keeps the folder as it is on disk under state/finished, committed or not", () => {
    const root = fixture();
    writeDraft(root, "fixed", { n: 7, ...CLOSED });
    writeFileSync(join(root, "drafts", "fixed", "note.md"), "Checked the fix.\n"); // in no commit
    finish(root, "fixed", "Outcome");
    const [kept] = readdirSync(join(root, "state", "finished"));
    expect(kept).toMatch(/^fixed-\d+$/);
    expect(readFileSync(join(root, "state", "finished", kept!, "note.md"), "utf8")).toBe("Checked the fix.\n");
    expect(readdirSync(join(root, "state", "finished", kept!)).sort()).toEqual(["body.md", "meta.yaml", "note.md"]);
  });

  test("takes only what has nothing left to do, and a summary", () => {
    const root = fixture();
    writeDraft(root, "fixed", { n: 7, ...CLOSED });
    expect(() => finish(root, "fixed", " \n")).toThrow(CannotFinish);
    for (const id of ["open", "sent", "gone", "partial", "nothing"]) expect(() => finish(root, id, "Outcome")).toThrow(CannotFinish);
    // what is left of a partial one goes once the user accepts leaving it, or a follow-up takes it on
    db(root).decide(
      loadDrafts(root).find((d) => d.id === "partial")!,
      { decision: "accept" },
    );
    db(root).decide(
      loadDrafts(root).find((d) => d.id === "partial")!,
      { decision: "pursue" },
    ); // the user changed their mind
    expect(() => finish(root, "partial", "Documentation unchanged.")).toThrow(CannotFinish);
    db(root).decide(
      loadDrafts(root).find((d) => d.id === "partial")!,
      { decision: "accept" },
    );
    finish(root, "partial", "Documentation unchanged.");
    writeDraft(root, "half", { n: 8, posted: CLOSED.posted, closed: { ...CLOSED.closed, remaining: "Docs", followup: "open" } });
    finish(root, "half", "Follow-up in №1.");
    expect(
      loadDrafts(root)
        .filter((d) => stage(d) === "finished")
        .map((d) => d.id),
    ).toEqual(["partial", "half"]);
  });
});

describe("done/", () => {
  test("the build asks to finish what has nothing left to do", () => {
    const root = fixture();
    writeDraft(root, "fixed", { n: 7, ...CLOSED });
    const drafts = loadDrafts(root);
    // a remainder the user accepted is not asked for: no agent is sent for it
    db(root).decide(
      drafts.find((d) => d.id === "partial")!,
      { decision: "accept" },
    );
    expect(checkFinished(loadDrafts(root))).toEqual([expect.stringContaining("bun run finish fixed")]);
  });

  test("a finished post whose issue is reopened is told how to come back", async () => {
    const root = fixture();
    writeDone(root, "ok", { posted: "https://github.com/o/r/issues/5?query=1#top" });
    // gh answers that the issue is open
    const bin = join(root, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "gh"), `#!/bin/sh\necho '{"data":{"repository":{"x0":{"closed":false}}}}'\n`, { mode: 0o755 });
    const path = process.env.PATH;
    process.env.PATH = `${bin}:${path}`;
    try {
      expect(await checkClosed(loadDrafts(root).filter(isDone))).toEqual([
        "https://github.com/o/r/issues/5?query=1#top is open again: bring drafts/ok back, from the newest state/finished/ok-<time>/, restore its screenshots from backup, drop its closed, and remove done/ok.yaml",
      ]);
    } finally {
      process.env.PATH = path;
    }
  });

  test("a finished post is checked as a draft is, and takes its number and id from the others", () => {
    const root = fixture();
    writeDone(root, "ok", {});
    writeDone(root, "open", { n: 1 }); // finished while its folder is still there: the record is the draft
    writeDone(root, "twice", { n: 2 }); // the number of another draft
    writeDone(root, "bare", { n: 22, summary: undefined, labels: ["x"] });
    writeDone(root, "said", { n: 23, kind: "comment" });
    writeDone(root, "on", { n: 24, closed: { by: CLOSED.closed.by, remaining: "Docs", followup: "ok" } });
    writeFileSync(join(root, "done", "notes.txt"), "");
    const { drafts, broken, superseded } = loadReadable(root);
    expect(drafts.filter((d) => stage(d) === "finished").map((d) => d.id)).toEqual(["open", "ok", "on"]);
    expect(superseded).toEqual(["open"]);
    expect(() => loadDrafts(root)).toThrow(
      "drafts/open: done/open.yaml has finished it, and its folder went to state/finished/open-<time>/",
    );
    expect(Object.fromEntries(broken)).toEqual({
      twice: ["done/twice.yaml: n 2 is taken by sent; give the new draft the next free number"],
      bare: [
        "done/bare.yaml: summary is missing (Markdown, in English: what was asked and what came of it, in a sentence or two)",
        "done/bare.yaml: a finished post has no labels",
      ],
      said: [
        "done/said.yaml: a draft of kind comment needs parent_number",
        "done/said.yaml: a draft of kind comment needs parent_title",
        "done/said.yaml: a comment has no title: it is titled by parent_title",
      ],
      "notes.txt": ["done/notes.txt: done/ holds only <id>.yaml files, the id in lowercase letters, digits and dashes"],
    });
  });

  test("a new draft's number is past the finished ones", () => {
    const root = fixture();
    writeDone(root, "ok", { n: 40 });
    expect(topNumber(root)).toBe(40);
    openDecisions(root).db.close();
  });
});

test("an unposted closed draft stays in place", () => {
  const root = fixture();
  writeDraft(root, "invalid", { n: 10, closed: CLOSED.closed });
  expect(() => loadDrafts(root)).toThrow("closed needs posted");
  expect(() => finish(root, "invalid", "Outcome")).toThrow(CannotFinish);
  expect(existsSync(join(root, "drafts/invalid/meta.yaml"))).toBe(true);
  expect(existsSync(join(root, "done/invalid.yaml"))).toBe(false);
});
