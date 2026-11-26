// The page answers a click at once and never drops one: a redraw from data arriving between the press and the release
// keeps the control pressed, a decision shows before its write lands, and a write that fails takes it back.
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startServer } from "../src/server.ts";
import { openDecisions, token } from "../src/decisions.ts";
import type { Payload } from "../src/types.ts";
import { extremeFixture, fixture, writeScreenshot, writeDraft } from "./fixture.ts";

const root = fixture();
// Notes long enough to fold.
const NOTE = Array.from({ length: 40 }, (_, i) => `Line ${i} of the note.`).join("\n\n");
for (const n of [5, 6]) writeDraft(root, `open${n}`, { n }, { "body.md": "Body", "note.md": NOTE });
writeDraft(root, "hand", { n: 20, by_hand: "Repository policy requires manual writing." });
mkdirSync(join(root, "done"));
writeFileSync(
  join(root, "done", "finished.yaml"),
  'n: 21\nkind: "issue"\nrepo: "o/r"\ntitle: "Fixed"\nposted: "https://github.com/o/r/issues/7"\nclosed:\n  by: "https://github.com/o/r/pull/8"\nsummary: "Fixed as requested."\n',
);
const server = startServer({ root, port: 0 });
const PORT = server.server.port!;
const view = new Bun.WebView({ backend: { type: "chrome", url: false }, width: 1400, height: 800 });
// The size the page gets, which the constructor gives the window around it; set once a page has loaded.
await view.navigate("about:blank");
await view.resize(1400, 800);
afterAll(() => {
  view.close();
  server.stop();
});

let loads = 0;
// A fresh load of the open tab, with every decision taken back; `fetchHook` replaces the page's fetch for decisions.
async function open(hash: string, fetchHook = "") {
  for (const id of ["open", "open5", "open6"])
    await fetch(`http://127.0.0.1:${PORT}/api/decide`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: `http://127.0.0.1:${PORT}` },
      body: JSON.stringify({ id, decision: null }),
    });
  // A query on every load: a navigation that changes only the hash never finishes loading.
  await view.navigate(`http://127.0.0.1:${PORT}/?${++loads}#${hash}`);
  await view.evaluate(
    `new Promise((ok) => { const t = () => document.querySelector("#doc-head *") ? requestAnimationFrame(() => requestAnimationFrame(ok)) : setTimeout(t, 20); t(); })`,
  );
  await view.evaluate(`(() => {
    const real = window.fetch;
    window.reads = 0;
    window.handoffs = 0;
    window.decides = 0;
    window.fetch = (u, o) => {
      if (u === "/api/handoff") window.handoffs++;
      if (u === "/api/decide") window.decides++;
      if (window.offline) return Promise.reject(new TypeError("Failed to fetch"));
      if (u === "/api/drafts") window.reads++;
      ${fetchHook ? `if (u === "/api/decide") return (${fetchHook})(real, u, o);` : ""}
      return real(u, o);
    };
  })()`);
}
const centre = (sel: string) =>
  view.evaluate<[number, number]>(
    `(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`,
  );
const SPACE = { key: " ", code: "Space", windowsVirtualKeyCode: 32 };
// After a press taken back, the next plain click acts, once: the sort order, which only this tab changes.
async function clickStillActs() {
  const sort = await view.evaluate<string>(`document.querySelector('#sort [aria-pressed="false"]').dataset.sort`);
  await view.click(`#sort [data-sort="${sort}"]`);
  expect(await view.evaluate(`document.querySelector('#sort [aria-pressed="true"]').dataset.sort`)).toBe(sort);
}
const mouse = (type: string, [x, y]: [number, number], button = "left") =>
  view.cdp("Input.dispatchMouseEvent", { type, x, y, button, clickCount: 1 });
const decisionOf = async (id: string) => {
  const r = (await (await fetch(`http://127.0.0.1:${PORT}/api/drafts`)).json()) as { drafts: { id: string; decision: string | null }[] };
  return r.drafts.find((d) => d.id === id)!.decision;
};

test.each([
  ["a decision", '#acts [data-act="drop"]', "partial", async () => expect(await decisionOf("open")).toBe("drop")],
  ["the star", '#doc-head [data-act="later"]', "partial", async () => expect(await decisionOf("open")).toBe("later")],
  // The draft on show changed: its title and the star are drawn again.
  ["the star of a draft redrawn", '#doc-head [data-act="later"]', "open", async () => expect(await decisionOf("open")).toBe("later")],
  ["a tab", '#tabs [data-tab="drop"]', "partial", async () => expect(await view.evaluate("location.hash")).toContain("tab=drop")],
  ["a row", '#rows .row[data-id="open6"]', "partial", async () => expect(await view.evaluate("location.hash")).toContain("id=open6")],
])("a press on %s survives a redraw before its release", async (_, sel, changed, check) => {
  await open("tab=open&id=open");
  const at = await centre(sel);
  await mouse("mouseMoved", at);
  await mouse("mousePressed", at);
  // A draft changes on disk: the page hears it, reads the drafts again and redraws, the button still held.
  appendFileSync(join(root, "drafts", changed, "note.md"), "\nchanged");
  await view.evaluate(
    `new Promise((ok) => { const t = () => window.reads ? requestAnimationFrame(() => requestAnimationFrame(ok)) : setTimeout(t, 20); t(); })`,
  );
  await mouse("mouseReleased", at);
  await Bun.sleep(300);
  await check();
});

test("a decision shows at the click, before its write lands", async () => {
  await open("tab=open&id=open", "(real, u, o) => new Promise((ok) => setTimeout(ok, 500)).then(() => real(u, o))");
  await view.click('#doc-head [data-act="later"]');
  // Read in the same task as the click's handler ran: nothing has come back from the server yet.
  const now = await view.evaluate<[string, string]>(`[location.hash, document.querySelector('#tabs [data-tab="later"] .n').textContent]`);
  expect(now[0]).not.toContain("id=open&");
  expect(now[0]).not.toMatch(/id=open$/);
  expect(now[1]).toBe("1");
  expect(await decisionOf("open")).toBe(null);
  await Bun.sleep(800); // the write lands: until then leaving the page asks first
  expect(await decisionOf("open")).toBe("later");
});

// The server goes away with the write, so the page cannot read what it holds: it knows it from its last read.
test("a write that fails shows the decision the server holds again", async () => {
  await open("tab=open&id=open", '() => { window.offline = true; return Promise.reject(new TypeError("Failed to fetch")); }');
  await view.click('#doc-head [data-act="later"]');
  await Bun.sleep(300);
  const after = await view.evaluate<[boolean, string, string]>(
    `[!!document.querySelector('#rows .row[data-id="open"]'), document.querySelector('#tabs [data-tab="later"] .n').textContent, document.getElementById("toast-text").textContent]`,
  );
  expect(after).toEqual([true, "0", "Save failed: Failed to fetch"]);
  expect(await decisionOf("open")).toBe(null);
});

// A read lands between two writes on a draft an agent is rewriting: the page keeps the draft as last read, and the
// second write, which the server refuses meanwhile, shows the decision the first one wrote.
test("a write refused on a draft that stopped loading shows the decision the server holds", async () => {
  await open(
    "tab=open&id=open",
    "(real, u, o) => real(u, o).then((r) => window.slow ? new Promise((ok) => { window.slow = false; setTimeout(() => ok(r), 600); }) : r)",
  );
  await view.evaluate("window.slow = true");
  await view.click('#doc-head [data-act="later"]'); // written at once, its answer late
  const text = join(root, "drafts", "open", "body.md");
  renameSync(text, `${text}.away`);
  try {
    await Bun.sleep(250); // the page hears of it and reads the drafts after the first write's answer
    await view.evaluate(`location.hash = "tab=later&id=open"`);
    await view.evaluate(`new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)))`);
    await view.click('#acts [data-act="drop"]');
    await Bun.sleep(1000);
    // Still on the later tab, in its list.
    expect(await view.evaluate(`!!document.querySelector('#rows .row[data-id="open"]')`)).toBe(true);
  } finally {
    renameSync(`${text}.away`, text);
  }
  expect(await decisionOf("open")).toBe("later");
  await Bun.sleep(300);
});

test("a press on a decision does nothing when another draft opened before its release", async () => {
  await open("tab=open&id=open");
  const at = await centre('#acts [data-act="post"]');
  await mouse("mouseMoved", at);
  await mouse("mousePressed", at);
  // An agent renames the draft on show: the page opens the next one in the list, its buttons where the pressed one was.
  renameSync(join(root, "drafts", "open"), join(root, "drafts", "moved"));
  try {
    await view.evaluate(
      `new Promise((ok) => { const t = () => window.reads ? requestAnimationFrame(() => requestAnimationFrame(ok)) : setTimeout(t, 20); t(); })`,
    );
    expect(await view.evaluate("location.hash")).not.toMatch(/id=open$/);
    await mouse("mouseReleased", at);
    await Bun.sleep(300);
    expect(await Promise.all(["moved", "open5", "open6"].map(decisionOf))).toEqual([null, null, null]);
  } finally {
    renameSync(join(root, "drafts", "moved"), join(root, "drafts", "open"));
  }
});

// The count beside the sort changes in digits and in its word's form; the sort stays where it is.
test("the sort stays put as the count changes", async () => {
  await open("tab=open&id=open");
  const seen: [string, number][] = [];
  for (const tab of ["open", "hand", "post", "later", "drop", "sent", "done"]) {
    await view.click(`.tabs [data-tab="${tab}"]`);
    seen.push(
      await view.evaluate<[string, number]>(
        `[document.getElementById("count").innerText, document.querySelector("#sort button").getBoundingClientRect().left]`,
      ),
    );
  }
  // Counts of one form and of another are among them, so a change of word is tried too.
  expect(new Set(seen.map(([c]) => c.replace(/\d+ /, ""))).size).toBeGreaterThan(1);
  expect(new Set(seen.map(([, left]) => left)).size).toBe(1);
});

// Writing a draft by hand is a task of its own, and a finished post is out of the way of those still at work.
test("a draft written by hand and a finished post each have a tab of their own", async () => {
  await open("tab=open&id=open");
  const rows = () => view.evaluate<string[]>(`[...document.querySelectorAll("#rows .row")].map((r) => r.dataset.id).sort()`);
  expect(await rows()).not.toContain("hand");
  await view.click('.tabs [data-tab="hand"]');
  expect(await rows()).toEqual(["hand"]);
  await view.click('#rows .row[data-id="hand"]');
  expect(await view.evaluate(`document.querySelector('#acts [data-act="post"]').textContent`)).toBe("Posted manually");
  expect(await view.evaluate(`document.getElementById("side").textContent`)).toContain("Repository policy");
  await view.click('.tabs [data-tab="sent"]');
  expect(await rows()).toEqual(["partial", "sent"]);
  await view.click('.tabs [data-tab="done"]');
  expect(await rows()).toEqual(["finished"]);
  await view.click('#rows .row[data-id="finished"]');
  expect(await view.evaluate(`document.getElementById("doc").textContent`)).toContain("Fixed as requested.");
  expect(await view.evaluate(`document.getElementById("acts").textContent`)).toContain("Closed · complete");
});

// Whether leaving the page now would ask first.
const ASK = `(() => { const e = new Event("beforeunload", { cancelable: true }); dispatchEvent(e); return e.defaultPrevented; })()`;

test("leaving the page asks first while a decision shown is not written yet", async () => {
  await open("tab=open&id=open", "(real, u, o) => new Promise((ok) => setTimeout(ok, 500)).then(() => real(u, o))");
  await view.click('#doc-head [data-act="later"]');
  expect(await view.evaluate(ASK)).toBe(true);
  await Bun.sleep(800);
  expect(await view.evaluate(ASK)).toBe(false);
});

test("a note folding as the user moves to another draft leaves that draft's note as it was", async () => {
  await open("tab=open&id=open6");
  await view.click("#side [data-note]"); // open6's note open
  await view.click('#rows .row[data-id="open5"]');
  await view.click("#side [data-note]"); // open5's open
  await Bun.sleep(400);
  await view.click("#side [data-note]"); // and folding, as the user goes back
  await view.click('#rows .row[data-id="open6"]');
  await Bun.sleep(400);
  expect(
    await view.evaluate(
      `[document.querySelector("#side .note").classList.contains("open"), document.querySelector("#side [data-note]").textContent]`,
    ),
  ).toEqual([true, "Collapse ▴"]);
});

test("a comment typed on a draft an agent is rewriting stays with that draft", async () => {
  await open("tab=open&id=open");
  await view.click("#comment");
  await view.type("first part");
  // The agent breaks the draft while rewriting it: the page keeps it as last read and the field stays on it.
  const meta = join(root, "drafts", "open", "meta.yaml");
  const saved = await Bun.file(meta).text();
  await Bun.write(meta, "n: [\n");
  try {
    await view.evaluate(
      `new Promise((ok) => { const t = () => window.reads ? requestAnimationFrame(() => requestAnimationFrame(ok)) : setTimeout(t, 20); t(); })`,
    );
    expect(await view.evaluate(`[location.hash, document.getElementById("broken").hidden]`)).toEqual(["#tab=open&id=open", false]);
    await view.type(" and the rest");
    await view.press("Enter", { modifiers: ["Control"] });
    await Bun.sleep(300);
  } finally {
    await Bun.write(meta, saved);
  }
  await Bun.sleep(500); // the draft loads again
  // The save was refused while the draft did not load: the text waits in its field, marked unsaved, and no other
  // draft got it.
  expect(await view.evaluate(`[location.hash, document.getElementById("comment").value]`)).toEqual([
    "#tab=open&id=open",
    "first part and the rest",
  ]);
  const notes = (await (await fetch(`http://127.0.0.1:${PORT}/api/drafts`)).json()) as {
    drafts: { id: string; decision_note: string | null }[];
  };
  expect(notes.drafts.filter((d) => d.decision_note).map((d) => d.id)).toEqual([]);
  await view.evaluate("sessionStorage.clear()"); // or leaving the page would ask first, and the next load wait on it
});

test("a press on a row that the list moved before the release opens that row", async () => {
  await open("tab=open&id=open5");
  const order = () =>
    view.evaluate<string[]>(
      `[...document.querySelectorAll("#rows .row")].sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top).map((r) => r.dataset.id)`,
    );
  const before = await order();
  // A row below the first and not the one open, so that only this press can open it.
  const last = before.slice(1).find((id) => id !== "open5")!;
  const at = await centre(`#rows .row[data-id="${last}"]`);
  await mouse("mouseMoved", at);
  await mouse("mousePressed", at);
  // The pressed draft changes: the list, newest change first, moves it to the top under the held button.
  appendFileSync(join(root, "drafts", last, "note.md"), "\nchanged");
  await view.evaluate(
    `new Promise((ok) => { const t = () => window.reads ? requestAnimationFrame(() => requestAnimationFrame(ok)) : setTimeout(t, 20); t(); })`,
  );
  expect((await order())[0]).toBe(last);
  await mouse("mouseReleased", at);
  await Bun.sleep(200);
  expect(await view.evaluate("location.hash")).toEndWith(`id=${last}`);
});

test("typing on goes nowhere when the draft on show is gone and another replaced it", async () => {
  await open("tab=open&id=open");
  await view.click("#comment");
  await view.type("first part");
  renameSync(join(root, "drafts", "open"), join(root, "drafts", "moved"));
  try {
    await view.evaluate(
      `new Promise((ok) => { const t = () => window.reads ? requestAnimationFrame(() => requestAnimationFrame(ok)) : setTimeout(t, 20); t(); })`,
    );
    expect(await view.evaluate("location.hash")).not.toMatch(/id=open$/);
    await view.type(" and the rest");
    await view.press("Enter", { modifiers: ["Control"] });
    await Bun.sleep(300);
    // Nothing went anywhere: no comment and no decision (the letters a, s, d decide out of the field).
    const now = (await (await fetch(`http://127.0.0.1:${PORT}/api/drafts`)).json()) as {
      drafts: { id: string; decision: string | null; decision_note: string | null }[];
    };
    expect(now.drafts.filter((d) => d.decision_note || d.decision).map((d) => d.id)).toEqual([]);
    expect(await view.evaluate(`[document.activeElement.id, document.getElementById("comment").readOnly]`)).toEqual(["comment", true]);
  } finally {
    renameSync(join(root, "drafts", "moved"), join(root, "drafts", "open"));
    await view.evaluate("sessionStorage.clear()");
  }
});

// A thousand drafts: only the rows in sight are drawn, and the one selected, wherever it is.
test("the selected row keeps the focus and is scrolled to as j walks a long list", async () => {
  const big = startServer({ root: extremeFixture(), port: 0 });
  try {
    await view.navigate(`http://127.0.0.1:${big.server.port}/?${++loads}#tab=open`);
    await view.evaluate(
      `new Promise((ok) => { const t = () => document.querySelector("#rows .row") ? requestAnimationFrame(() => requestAnimationFrame(ok)) : setTimeout(t, 20); t(); })`,
    );
    await view.click("#rows .row");
    const probe = `(() => {
      const r = document.querySelector('#rows .row[aria-selected="true"]'), box = document.getElementById("rows").getBoundingClientRect(), b = r.getBoundingClientRect();
      return [r.getAttribute("aria-posinset"), document.activeElement === r, b.top >= box.top - 1 && b.bottom <= box.bottom + 1];
    })()`;
    for (let i = 0; i < 40; i++) await view.press("j");
    await Bun.sleep(100);
    expect(await view.evaluate(probe)).toEqual(["41", true, true]);
    // The user scrolls the list away from it: it stays drawn and focused, out of sight.
    await view.evaluate(`document.getElementById("rows").scrollTop = 0`);
    await Bun.sleep(100);
    expect(await view.evaluate(probe)).toEqual(["41", true, false]);
    await view.press("j");
    await Bun.sleep(100);
    expect(await view.evaluate(probe)).toEqual(["42", true, true]);
    expect(await view.evaluate(`document.querySelectorAll("#rows .row").length`)).toBeLessThan(40);
  } finally {
    big.stop();
  }
}, 30_000);

test("a press on a lost comment's Dismiss does nothing when that entry left the list before its release", async () => {
  await open("tab=open&id=open");
  // Comments a closed tab left on two drafts that are gone, stored before the page loads (or leaving it would ask).
  await view.navigate(`http://127.0.0.1:${PORT}/api/rev?${++loads}`);
  await view.evaluate(
    `["ghost1", "ghost2"].forEach((id) => sessionStorage.setItem("draftComment:" + id, JSON.stringify({ text: "for " + id, base: "" })))`,
  );
  await open("tab=open&id=open");
  const at = await centre('#lost [data-lost="ghost1"]');
  await mouse("mouseMoved", at);
  await mouse("mousePressed", at);
  // The first one's draft comes back: its entry leaves the list, and the second one's button takes its place.
  writeDraft(root, "ghost1", { n: 7 });
  try {
    await view.evaluate(
      `new Promise((ok) => { const t = () => window.reads ? requestAnimationFrame(() => requestAnimationFrame(ok)) : setTimeout(t, 20); t(); })`,
    );
    const under = await view.evaluate(`document.elementFromPoint(${at[0]}, ${at[1]}).dataset.lost`);
    expect(under).toBe("ghost2");
    await mouse("mouseReleased", at);
    await Bun.sleep(200);
    expect(await view.evaluate(`!!sessionStorage.getItem("draftComment:ghost2")`)).toBe(true);
  } finally {
    rmSync(join(root, "drafts", "ghost1"), { recursive: true });
    await view.evaluate("sessionStorage.clear()");
  }
});

test.each(["mouse", "Space"])(
  "a press on a row of a long list that a redraw moved out of sight before the release opens that row (%s)",
  async (how) => {
    const bigRoot = extremeFixture();
    const big = startServer({ root: bigRoot, port: 0 });
    try {
      await view.navigate(`http://127.0.0.1:${big.server.port}/?${++loads}#tab=open`);
      await view.evaluate(`new Promise((ok) => { const t = () => document.querySelector("#rows .row") ? ok() : setTimeout(t, 20); t(); })`);
      await view.evaluate(`(() => {
      document.getElementById("rows").scrollTop = 3000;
    })()`);
      await view.evaluate(`new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)))`);
      // A row in sight far down the list, not the one open.
      const id = await view.evaluate<string>(`(() => {
      const box = document.getElementById("rows").getBoundingClientRect();
      return [...document.querySelectorAll('#rows .row[aria-selected="false"]')].find((r) => {
        const b = r.getBoundingClientRect();
        return b.top > box.top + 100 && b.bottom < box.bottom - 100;
      }).dataset.id;
    })()`);
      const at = await centre(`#rows .row[data-id="${id}"]`);
      if (how === "mouse") {
        await mouse("mouseMoved", at);
        await mouse("mousePressed", at);
      } else {
        await view.evaluate(`document.querySelector('#rows .row[data-id="${id}"]').focus()`);
        await view.cdp("Input.dispatchKeyEvent", { type: "keyDown", ...SPACE });
      }
      // It changes on disk: the list, newest change first, moves it to the top, far out of sight.
      appendFileSync(join(bigRoot, "drafts", id, "note.md"), "\nchanged");
      await view.evaluate(
        `new Promise((ok) => { const t = () => document.getElementById("status").textContent === "updated" ? requestAnimationFrame(() => requestAnimationFrame(ok)) : setTimeout(t, 20); t(); })`,
      );
      expect(await view.evaluate(`document.querySelector('#rows .row[data-id="${id}"]')?.getAttribute("aria-posinset")`)).toBe("1");
      if (how === "mouse") await mouse("mouseReleased", at);
      else await view.cdp("Input.dispatchKeyEvent", { type: "keyUp", ...SPACE });
      await Bun.sleep(200);
      expect(await view.evaluate("location.hash")).toEndWith(`id=${id}`);
    } finally {
      big.stop();
    }
  },
  30_000,
);

// A narrow page scrolls as a whole: the list draws only the rows in the window's sight there too.
test.each([320, 860])(
  "at %ipx a long list draws only the rows in sight as the page scrolls",
  async (width) => {
    const big = startServer({ root: extremeFixture(), port: 0 });
    try {
      await view.resize(width, 700);
      await view.navigate(`http://127.0.0.1:${big.server.port}/?${++loads}#tab=open`);
      await view.evaluate(`new Promise((ok) => { const t = () => document.querySelector("#rows .row") ? ok() : setTimeout(t, 20); t(); })`);
      const probe = `new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(() => {
      // A row drawn across the middle of the window, gaps between rows included.
      const mid = [...document.querySelectorAll("#rows .row")].some((r) => { const b = r.getBoundingClientRect(); return b.top < innerHeight / 2 + 5 && b.bottom > innerHeight / 2 - 5; });
      ok([document.querySelectorAll("#rows .row").length < 40, !!mid, document.documentElement.scrollHeight > 1000 * 50]);
    })))`;
      await view.evaluate(`window.scrollTo(0, 400)`);
      expect(await view.evaluate(probe)).toEqual([true, true, true]);
      await view.evaluate(`window.scrollTo(0, 30000)`);
      expect(await view.evaluate(probe)).toEqual([true, true, true]);
    } finally {
      await view.resize(1400, 800);
      big.stop();
    }
  },
  30_000,
);

// A press on a control is for what the control did when pressed: a redraw that makes it do something else, or hides
// it, takes the press back.
test("a held undo does nothing once the decision it was for failed", async () => {
  await open(
    "tab=open&id=open",
    `(real, u, o) => window.failNext ? new Promise((ok) => setTimeout(ok, 500)).then(() => { throw new TypeError("Failed to fetch"); }) : real(u, o)`,
  );
  await view.click('#doc-head [data-act="later"]'); // B, written
  await Bun.sleep(400);
  await view.evaluate("window.failNext = true");
  await view.click('#acts [data-act="drop"]'); // A, on the draft opened next, its write about to fail
  const at = await centre("#toast-undo");
  await mouse("mouseMoved", at);
  await mouse("mousePressed", at);
  await Bun.sleep(800); // A fails: its undo is gone from the toast
  await view.evaluate("window.failNext = false");
  await mouse("mouseReleased", at);
  await Bun.sleep(500);
  expect(await decisionOf("open")).toBe("later");
});

test.each(["left", "middle"])("a held link does nothing once a redraw pointed it elsewhere (%s button)", async (button) => {
  await open("tab=sent&id=sent");
  const meta = join(root, "drafts", "sent", "meta.yaml");
  const saved = await Bun.file(meta).text();
  const sel = `#doc-head a[href="https://github.com/o/r/issues/1"]`;
  await view.evaluate(`(() => {
    window.opened = [];
    for (const type of ["click", "auxclick"])
      addEventListener(type, (e) => { const a = e.target.closest?.("a"); if (a) { opened.push(a.href); e.preventDefault(); } });
  })()`);
  const at = await centre(sel);
  await mouse("mouseMoved", at);
  await mouse("mousePressed", at, button);
  await Bun.write(meta, saved.replace("issues/1", "issues/9"));
  try {
    await view.evaluate(
      `new Promise((ok) => { const t = () => window.reads ? requestAnimationFrame(() => requestAnimationFrame(ok)) : setTimeout(t, 20); t(); })`,
    );
    expect(await view.evaluate(`!!document.querySelector('#doc-head a[href="https://github.com/o/r/issues/9"]')`)).toBe(true);
    await mouse("mouseReleased", at, button);
    await Bun.sleep(200);
    expect(await view.evaluate("window.opened")).toEqual([]);
  } finally {
    await Bun.write(meta, saved);
    await Bun.sleep(300);
  }
});

// On a narrow page the list starts below whatever is above it; that moving, with no scroll, redraws the rows in sight.
test("a narrow long list fills the window after what was above it is cleared away", async () => {
  const big = startServer({ root: extremeFixture(), port: 0 });
  try {
    await view.resize(860, 1080);
    await view.navigate(`http://127.0.0.1:${big.server.port}/api/rev?${++loads}`);
    await view.evaluate(
      `Array.from({ length: 30 }, (_, i) => sessionStorage.setItem("draftComment:ghost" + i, JSON.stringify({ text: "for ghost " + i, base: "" })))`,
    );
    await view.navigate(`http://127.0.0.1:${big.server.port}/?${++loads}#tab=open`);
    await view.evaluate(`new Promise((ok) => { const t = () => document.querySelector("#rows .row") ? ok() : setTimeout(t, 20); t(); })`);
    for (let i = 0; i < 30; i++) await view.click("#lost [data-lost]");
    // A row across the window's last lines: a band as tall as the gap between rows.
    const bottom = `new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(() => ok([document.getElementById("lost").hidden,
      [...document.querySelectorAll("#rows .row")].some((r) => { const b = r.getBoundingClientRect(); return b.top < innerHeight - 10 && b.bottom > innerHeight - 14; })]))))`;
    expect(await view.evaluate(bottom)).toEqual([true, true]);
  } finally {
    await view.evaluate("sessionStorage.clear()");
    await view.resize(1400, 800);
    big.stop();
  }
}, 30_000);

// A decision button sets its decision or, when that is the one held, clears it; another client making that change
// while the button is held turns it into the opposite, and the press goes back.
test.each([
  ["sets it", "mouse", null, "later"],
  ["clears it", "mouse", "later", null],
  ["sets it", "Space", null, "later"],
  ["clears it", "Space", "later", null],
])("a held decision button that %s does nothing once another client did that (%s)", async (_, how, from, other) => {
  await open("tab=open&id=open");
  const write = (decision: string | null) =>
    fetch(`http://127.0.0.1:${PORT}/api/decide`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: `http://127.0.0.1:${PORT}` },
      body: JSON.stringify({ id: "open", decision }),
    });
  if (from) {
    await write(from);
    await view.evaluate(
      `new Promise((ok) => { const t = () => document.querySelector('#doc-head .star.on') ? ok() : setTimeout(t, 20); t(); })`,
    );
    await view.evaluate("window.reads = 0");
  }
  const at = await centre('#doc-head [data-act="later"]');
  if (how === "mouse") {
    await mouse("mouseMoved", at);
    await mouse("mousePressed", at);
  } else {
    await view.evaluate(`document.querySelector('#doc-head [data-act="later"]').focus()`);
    await view.cdp("Input.dispatchKeyEvent", { type: "keyDown", ...SPACE });
  }
  await write(other);
  await view.evaluate(
    `new Promise((ok) => { const t = () => window.reads ? requestAnimationFrame(() => requestAnimationFrame(ok)) : setTimeout(t, 20); t(); })`,
  );
  if (how === "mouse") await mouse("mouseReleased", at);
  else await view.cdp("Input.dispatchKeyEvent", { type: "keyUp", ...SPACE });
  await Bun.sleep(300);
  expect(await decisionOf("open")).toBe(other);
  await clickStillActs();
});

test("Space on a decision button that nothing changed sets its decision", async () => {
  await open("tab=open&id=open");
  await view.evaluate(`document.querySelector('#doc-head [data-act="later"]').focus()`);
  await view.cdp("Input.dispatchKeyEvent", { type: "keyDown", ...SPACE });
  await view.cdp("Input.dispatchKeyEvent", { type: "keyUp", ...SPACE });
  await Bun.sleep(300);
  expect(await decisionOf("open")).toBe("later");
});

test.each(["Tab", "a click on the page"])(
  "Space held on a decision button does nothing once the user moved the focus away by %s",
  async (how) => {
    await open("tab=open&id=open");
    await view.evaluate(`document.querySelector('#doc-head [data-act="later"]').focus()`);
    await view.cdp("Input.dispatchKeyEvent", { type: "keyDown", ...SPACE });
    if (how === "Tab") await view.press("Tab");
    else {
      const at = await centre("#count");
      await mouse("mousePressed", at);
      await mouse("mouseReleased", at);
    }
    await view.cdp("Input.dispatchKeyEvent", { type: "keyUp", ...SPACE });
    await Bun.sleep(300);
    expect(await decisionOf("open")).toBe(null);
    await clickStillActs();
  },
);

// The second press of a handoff confirms it after the last handoff the button showed; another tab handing off the
// same set meanwhile asks for a new confirmation, so a confirmation held through it starts nothing.
test("a held handoff confirmation starts nothing once another tab handed off", async () => {
  const hits: unknown[] = [];
  const hook = Bun.serve({ port: 0, fetch: async (req) => (hits.push(await req.json()), new Response("ok")) });
  const webhook = join(root, "state", "agent-webhook");
  writeFileSync(webhook, `${hook.url.href}\n`);
  try {
    await open("tab=open&id=open");
    const api = (path: string, body: object) =>
      fetch(`http://127.0.0.1:${PORT}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: `http://127.0.0.1:${PORT}` },
        body: JSON.stringify(body),
      });
    await api("/api/decide", { id: "open", decision: "revise" });
    const handOff = async () => {
      const { handoff } = (await (await fetch(`http://127.0.0.1:${PORT}/api/drafts`)).json()) as Payload;
      expect((await api("/api/handoff", { ids: ["open"], after: handoff.last?.at ?? null })).status).toBe(200);
    };
    // A handoff the page shows, then the user's confirmation of another one, held while a second tab hands off the
    // same set within the same minute: the button reads the same throughout.
    await handOff();
    await view.evaluate(
      `new Promise((ok) => { const t = () => /Sent at/.test(document.getElementById("handoff").textContent) ? ok() : setTimeout(t, 20); t(); })`,
    );
    await view.click("#handoff");
    expect(await view.evaluate('document.querySelector("#handoff").classList.contains("armed")')).toBe(true);
    const at = await centre("#handoff");
    await mouse("mouseMoved", at);
    await mouse("mousePressed", at);
    await handOff();
    await view.evaluate(
      `new Promise((ok) => { const t = () => !document.querySelector("#handoff").classList.contains("armed") && /Sent at/.test(document.querySelector("#handoff").textContent) ? requestAnimationFrame(() => requestAnimationFrame(ok)) : setTimeout(t, 20); t(); })`,
    );
    await mouse("mouseReleased", at);
    await Bun.sleep(500);
    expect(await view.evaluate("window.handoffs")).toBe(0);
    expect(await view.evaluate('document.querySelector("#handoff").classList.contains("armed")')).toBe(false);
    expect(hits).toHaveLength(2);
  } finally {
    rmSync(webhook);
    hook.stop(true);
  }
});

test("the draft opened in place of one removed deep in a long list has its row drawn and selected", async () => {
  const bigRoot = extremeFixture();
  const big = startServer({ root: bigRoot, port: 0 });
  try {
    await view.navigate(`http://127.0.0.1:${big.server.port}/?${++loads}#tab=open`);
    await view.evaluate(`new Promise((ok) => { const t = () => document.querySelector("#rows .row") ? ok() : setTimeout(t, 20); t(); })`);
    await view.click("#rows .row");
    for (let i = 0; i < 40; i++) await view.press("j");
    await Bun.sleep(100);
    const id = await view.evaluate<string>(`document.querySelector('#rows .row[aria-selected="true"]').dataset.id`);
    renameSync(join(bigRoot, "drafts", id), join(bigRoot, "drafts", `${id}zz`));
    await view.evaluate(
      `new Promise((ok) => { const t = () => !location.hash.endsWith(${JSON.stringify(`id=${id}`)}) ? requestAnimationFrame(() => requestAnimationFrame(ok)) : setTimeout(t, 20); t(); })`,
    );
    const shown = await view.evaluate<string>(`decodeURIComponent(new URLSearchParams(location.hash.slice(1)).get("id"))`);
    expect(await view.evaluate(`document.querySelector('#rows .row[aria-selected="true"]')?.dataset.id`)).toBe(shown);
  } finally {
    big.stop();
  }
}, 30_000);

test("the draft a search opens in place of the one it hid has its row drawn and selected", async () => {
  const big = startServer({ root: extremeFixture(), port: 0 });
  try {
    await view.navigate(`http://127.0.0.1:${big.server.port}/?${++loads}#tab=open`);
    await view.evaluate(`new Promise((ok) => { const t = () => document.querySelector("#rows .row") ? ok() : setTimeout(t, 20); t(); })`);
    await view.click("#rows .row");
    for (let i = 0; i < 40; i++) await view.press("j");
    await Bun.sleep(100);
    // A query the selected draft does not match and hundreds of others do.
    const id = await view.evaluate<string>(`document.querySelector('#rows .row[aria-selected="true"]').dataset.id`);
    const { drafts } = (await (await fetch(`http://127.0.0.1:${big.server.port}/api/drafts`)).json()) as {
      drafts: { id: string; hay: string }[];
    };
    const own = drafts.find((d) => d.id === id)!.hay;
    const words = Array.from({ length: 100 }, (_, i) => String(i).padStart(2, "0"));
    const word = words.find((w) => !own.includes(w) && drafts.filter((d) => d.hay.includes(w)).length > 100)!;
    await view.evaluate(
      `(() => { const q = document.getElementById("q"); q.value = ${JSON.stringify(word)}; q.dispatchEvent(new Event("input")); })()`,
    );
    await view.evaluate(
      `new Promise((ok) => { const t = () => !location.hash.includes(${JSON.stringify(`id=${id}`)}) ? requestAnimationFrame(() => requestAnimationFrame(ok)) : setTimeout(t, 20); t(); })`,
    );
    expect(await view.evaluate<number>(`parseInt(document.getElementById("count").textContent)`)).toBeGreaterThan(100);
    const shown = await view.evaluate<string>(`new URLSearchParams(location.hash.slice(1)).get("id")`);
    expect(await view.evaluate(`document.querySelector('#rows .row[aria-selected="true"]')?.dataset.id`)).toBe(shown);
  } finally {
    big.stop();
  }
}, 30_000);

test("a press dragged off its place stays taken back when a redraw brings the control under the release", async () => {
  await open("tab=open&id=open5");
  const order = () =>
    view.evaluate<string[]>(
      `[...document.querySelectorAll("#rows .row")].sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top).map((r) => r.dataset.id)`,
    );
  const before = await order();
  const last = before.slice(1).find((id) => id !== "open5")!;
  const from = await centre(`#rows .row[data-id="${last}"]`),
    to = await centre(`#rows .row[data-id="${before[0]}"]`);
  await mouse("mouseMoved", from);
  await mouse("mousePressed", from);
  await mouse("mouseMoved", to); // dragged off: the user takes the press back
  appendFileSync(join(root, "drafts", last, "note.md"), "\nchanged"); // and the list brings that row under the pointer
  await view.evaluate(
    `new Promise((ok) => { const t = () => window.reads ? requestAnimationFrame(() => requestAnimationFrame(ok)) : setTimeout(t, 20); t(); })`,
  );
  expect((await order())[0]).toBe(last);
  await mouse("mouseReleased", to);
  await Bun.sleep(200);
  expect(await view.evaluate("location.hash")).toEndWith("id=open5");
  await clickStillActs();
});

test.each(["mouse", "Space"])("a held Copy button copies nothing once the text it copies changed (%s)", async (how) => {
  await open("tab=open&id=open");
  await view.evaluate(`navigator.clipboard.writeText = (t) => ((window.copied = t), Promise.resolve())`);
  const en = join(root, "drafts", "open", "body.md");
  const saved = await Bun.file(en).text();
  const at = await centre("#doc [data-copy]");
  if (how === "mouse") {
    await mouse("mouseMoved", at);
    await mouse("mousePressed", at);
  } else {
    await view.evaluate(`document.querySelector("#doc [data-copy]").focus()`);
    await view.cdp("Input.dispatchKeyEvent", { type: "keyDown", ...SPACE });
  }
  await Bun.write(en, `${saved}\nA rewritten line.\n`);
  try {
    await view.evaluate(
      `new Promise((ok) => { const t = () => window.reads ? requestAnimationFrame(() => requestAnimationFrame(ok)) : setTimeout(t, 20); t(); })`,
    );
    if (how === "mouse") await mouse("mouseReleased", at);
    else await view.cdp("Input.dispatchKeyEvent", { type: "keyUp", ...SPACE });
    await Bun.sleep(200);
    expect(await view.evaluate("window.copied ?? null")).toBe(null);
  } finally {
    await Bun.write(en, saved);
    await Bun.sleep(300);
  }
});

// The page keeps a draft an agent is rewriting as last read, but its decision as the server holds it now: an agent's
// `done` meanwhile clears it.
test("a draft that stopped loading shows the decision the server holds now", async () => {
  await open("tab=open&id=open");
  await fetch(`http://127.0.0.1:${PORT}/api/decide`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: `http://127.0.0.1:${PORT}` },
    body: JSON.stringify({ id: "open", decision: "revise" }),
  });
  const pressed = `document.querySelector('#acts [data-act="revise"]')?.getAttribute("aria-pressed")`;
  await view.evaluate(`new Promise((ok) => { const t = () => ${pressed} === "true" ? ok() : setTimeout(t, 20); t(); })`);
  const text = join(root, "drafts", "open", "body.md");
  renameSync(text, `${text}.away`);
  try {
    await view.evaluate(
      `new Promise((ok) => { const t = () => !document.getElementById("broken").hidden ? ok() : setTimeout(t, 20); t(); })`,
    );
    const db = openDecisions(root);
    db.spend("open", token(db.all().get("open")!));
    db.db.close();
    await view.evaluate("window.reads = 0");
    await view.evaluate(
      `new Promise((ok) => { const t = () => window.reads ? requestAnimationFrame(() => requestAnimationFrame(ok)) : setTimeout(t, 20); t(); })`,
    );
    await Bun.sleep(200);
    expect(await view.evaluate(`[location.hash, ${pressed}]`)).toEqual(["#tab=open&id=open", "false"]);
  } finally {
    renameSync(`${text}.away`, text);
  }
  await Bun.sleep(300);
});

// "✓ all" marks seen the drafts the list showed when it was pressed: one rewritten during the hold stays marked.
test.each(["mouse", "Space"])("a held mark-all button leaves marked what changed during the hold (%s)", async (how) => {
  await open("tab=open&id=open");
  await view.evaluate(`localStorage.setItem("draftSeen", "{}")`);
  await open("tab=open&id=open"); // every draft new
  const at = await centre("#seen-all");
  if (how === "mouse") {
    await mouse("mouseMoved", at);
    await mouse("mousePressed", at);
  } else {
    await view.evaluate(`document.getElementById("seen-all").focus()`);
    await view.cdp("Input.dispatchKeyEvent", { type: "keyDown", ...SPACE });
  }
  appendFileSync(join(root, "drafts", "open6", "note.md"), "\nchanged");
  await view.evaluate(
    `new Promise((ok) => { const t = () => window.reads ? requestAnimationFrame(() => requestAnimationFrame(ok)) : setTimeout(t, 20); t(); })`,
  );
  if (how === "mouse") await mouse("mouseReleased", at);
  else await view.cdp("Input.dispatchKeyEvent", { type: "keyUp", ...SPACE });
  await Bun.sleep(200);
  expect(await view.evaluate(`!!document.querySelector('#rows .row[data-id="open6"] .mark')`)).toBe(true);
});

test("a long list opened narrow follows its own box once the window is widened", async () => {
  const big = startServer({ root: extremeFixture(), port: 0 });
  try {
    await view.resize(860, 700);
    await view.navigate(`http://127.0.0.1:${big.server.port}/?${++loads}#tab=open`);
    await view.evaluate(`new Promise((ok) => { const t = () => document.querySelector("#rows .row") ? ok() : setTimeout(t, 20); t(); })`);
    await Bun.sleep(300);
    await view.resize(1400, 700); // as tall as before: only the width changes
    await view.evaluate(`new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)))`);
    await view.evaluate(`document.getElementById("rows").scrollTop = 3000`);
    expect(
      await view.evaluate(`new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(() => {
        const box = document.getElementById("rows").getBoundingClientRect(), mid = (box.top + box.bottom) / 2;
        ok([...document.querySelectorAll("#rows .row")].some((r) => { const b = r.getBoundingClientRect(); return b.top < mid + 5 && b.bottom > mid - 5; }));
      })))`),
    ).toBe(true);
  } finally {
    await view.resize(1400, 800);
    big.stop();
  }
}, 30_000);

// The user's finding, written in the form over the page: it goes to the agent, and nothing typed in the form acts on
// the draft behind it or is lost.
describe("the form for a new finding", () => {
  const findings = () => readdirSync(join(root, "drafts")).filter((id) => id.startsWith("finding-"));
  // Each test starts with no finding, nothing typed and the form closed.
  afterEach(async () => {
    for (const id of findings()) {
      await fetch(`http://127.0.0.1:${PORT}/api/decide`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: `http://127.0.0.1:${PORT}` },
        body: JSON.stringify({ id, decision: null }),
      });
      rmSync(join(root, "drafts", id), { recursive: true });
    }
    // Nothing typed is left to make the next load ask first.
    await view.evaluate(`(() => {
      for (const id of ["new-text", "new-repo"]) document.getElementById(id).value = "";
      document.getElementById("new").close();
      sessionStorage.removeItem("newFinding");
    })()`);
  });
  const formOpen = () => view.evaluate<boolean>(`document.getElementById("new").open`);
  const typed = () => view.evaluate<string>(`document.getElementById("new-text").value`);
  // Waits until `cond` holds in the page.
  const until = (cond: string) =>
    view.evaluate(
      `new Promise((ok) => { const t = () => (${cond}) ? requestAnimationFrame(() => requestAnimationFrame(ok)) : setTimeout(t, 20); t(); })`,
    );

  test.each([
    ["https://gitlab.com/team/sub/tool/-/issues/1", "tool"],
    ["Android Emulator", "Android Emulator"],
  ])("a finding for %s sent with Ctrl+Enter opens with the project in its row", async (target, label) => {
    await open("tab=open&id=open");
    await view.press("n");
    expect(await formOpen()).toBe(true);
    await view.type("Sidebar stops scrolling");
    await view.press("Enter");
    await view.type("Steps to see it");
    await view.evaluate(`document.getElementById("new-repo").focus()`);
    await view.type(target);
    await view.press("Enter", { modifiers: ["Control"] });
    await until(`location.hash.includes("finding-")`);
    const [id] = findings();
    expect(
      await view.evaluate(
        `[location.hash, document.querySelector("#doc-head h1").textContent, document.getElementById("new").open, sessionStorage.getItem("newFinding")]`,
      ),
    ).toEqual([`#tab=post&id=${id}`, "Sidebar stops scrolling", false, null]);
    expect(await view.evaluate(`document.querySelector('.row[aria-selected="true"] .sub').textContent`)).toBe(`${label} · investigate`);
    expect(await decisionOf(id!)).toBe("revise");
    expect(await typed()).toBe("");
  });

  test("keys pressed while the form is open act on the form, not on the draft behind it", async () => {
    await open("tab=open&id=open");
    await view.click("#add");
    await view.type("Something");
    await view.evaluate(`document.getElementById("new-cancel").focus()`);
    for (const key of ["d", "s", "j", "u"]) await view.press(key);
    await Bun.sleep(300);
    expect(await decisionOf("open")).toBe(null);
    expect([await formOpen(), await view.evaluate("location.hash")]).toEqual([true, "#tab=open&id=open"]);
    // Closed, it keeps what was typed for the next time, and the page's keys act again.
    await view.press("Escape");
    expect(await formOpen()).toBe(false);
    await view.press("n");
    expect(await typed()).toBe("Something");
  });

  // As after a handoff with no answer: the page cannot know, so it says so and keeps the text for the user to judge.
  test.each([
    ["the answer", "real(u, o).then(() => Promise.reject(new TypeError('Failed to fetch')))"],
    ["the answer's body", "real(u, o).then((r) => Object.assign(r, { json: () => Promise.reject(new TypeError('network error')) }))"],
  ])("a send that lost %s says the finding may be written and keeps the text", async (_, lose) => {
    await open("tab=open&id=open");
    await view.evaluate(`(() => {
      const real = window.fetch;
      window.fetch = (u, o) => u === "/api/finding" ? ${lose} : real(u, o);
    })()`);
    await view.click("#add");
    await view.type("Lost answer");
    await view.click("#new-save");
    await until(`!document.getElementById("new-err").hidden`);
    expect(await view.evaluate(`document.getElementById("new-err").textContent`)).toContain("the finding may have been saved");
    expect([await formOpen(), await typed(), findings().length]).toEqual([true, "Lost answer", 1]); // written, the answer lost
  });

  // Closed while it was sent, the form leaves the user to whatever they went on to: the answer takes nothing over.
  // Held until `answer()`: the finding's answer, or the list's catching up that follows it. Meanwhile the user closed
  // the form and went on: to the comment of the same draft, so its selection alone does not tell, or to a next finding.
  const ANSWER = `u === "/api/finding" ? ((held = []), hold(u, o)) : real(u, o)`;
  const CATCH_UP = `u === "/api/finding" ? real(u, o).then((r) => ((held = []), r)) : held && /^\\/api\\/(rev|drafts)/.test(u) ? hold(u, o) : real(u, o)`;
  test.each([
    ["its answer", ANSWER, "#comment", "comment"],
    ["the list's catching up", CATCH_UP, "#comment", "comment"],
    ["the list's catching up", CATCH_UP, "#add", "new-text"],
  ])("a finding whose form was closed while %s was held leaves the user where they went on (%#)", async (_, route, then, focus) => {
    await open("tab=open&id=open");
    await view.evaluate(`(() => {
      const real = window.fetch;
      let held = null;
      const hold = (u, o) => new Promise((ok) => held.push(() => ok(real(u, o))));
      window.answer = () => held.splice(0).forEach((go) => go()) || (held = null);
      window.fetch = (u, o) => ${route};
    })()`);
    await view.click("#add");
    await view.type("Late answer");
    await view.click("#new-save");
    if (route === CATCH_UP) await until(`document.getElementById("toast-text").textContent.includes("saved")`);
    await view.press("Escape");
    await view.click(then);
    await view.evaluate(`window.answer()`);
    await until(`document.getElementById("toast-text").textContent.includes("saved")`);
    await Bun.sleep(300); // past the list's catching up
    // The field keeps the focus, so a letter typed on goes into it rather than deciding on the finding.
    expect(await view.evaluate(`[location.hash, document.activeElement.id]`)).toEqual(["#tab=open&id=open", focus]);
    expect(await formOpen()).toBe(then === "#add");
    // What was sent is written, so nothing is left to send again or to ask about on leaving.
    expect([await typed(), await view.evaluate(`sessionStorage.getItem("newFinding")`), await view.evaluate(ASK)]).toEqual([
      "",
      null,
      false,
    ]);
    const [id] = findings();
    expect(await decisionOf(id!)).toBe("revise");
  });

  // The press began on the page and the form opened before its release: the page must not make the click itself.
  test("a press held on the page while the form opens does nothing on release", async () => {
    await open("tab=open&id=open");
    const at = await centre('#acts [data-act="drop"]');
    await mouse("mouseMoved", at);
    await mouse("mousePressed", at);
    await view.press("n");
    await mouse("mouseReleased", at);
    await Bun.sleep(300);
    expect([await decisionOf("open"), await formOpen()]).toEqual([null, true]);
  });

  test("a finding refused keeps what was typed, over a reload, and leaving asks first", async () => {
    await open("tab=open&id=open");
    await view.click("#add");
    await view.type("Refused");
    await view.evaluate(`document.getElementById("new-repo").focus()`);
    await view.type("file:///project");
    await view.click("#new-save");
    await until(`!document.getElementById("new-err").hidden`);
    expect(await view.evaluate(`document.getElementById("new-err").textContent`)).toContain("owner/repo");
    expect([await formOpen(), await typed(), findings()]).toEqual([true, "Refused", []]);
    expect(await view.evaluate(ASK)).toBe(true);
    await view.evaluate(`document.getElementById("new").close()`);
    expect(await view.evaluate(ASK)).toBe(true); // closed, it is still unsent
    // Reloaded without the question: the field is emptied on screen alone, and what this tab kept comes back.
    await view.evaluate(`document.getElementById("new-text").value = ""`);
    await open("tab=open&id=open");
    await view.click("#add");
    expect([await typed(), await view.evaluate(`document.getElementById("new-repo").value`)]).toEqual(["Refused", "file:///project"]);
  });

  // A link printed by `bun run finding` (#id=finding-N) still opens the draft after investigation renames its folder.
  test("a #id=finding-N link resolves to the renamed draft by number on load and hashchange", async () => {
    await open("id=finding-2");
    expect(await view.evaluate("location.hash")).toBe("#tab=sent&id=sent");
    expect(await view.evaluate(`document.querySelector('#rows .row[aria-selected="true"]')?.dataset.id`)).toBe("sent");
    await view.evaluate(`location.hash = "id=finding-1"`);
    await until(`location.hash === "#tab=open&id=open"`);
    expect(await view.evaluate(`document.querySelector('#rows .row[aria-selected="true"]')?.dataset.id`)).toBe("open");
  });
  // Repository filter identity stays stable when another forge gains or loses the same path, and never collides with a plain label.
  test("repository filters survive another forge adding or removing the same path and keep plain labels distinct", async () => {
    const glDir = join(root, "drafts", "gl-same");
    const labelDir = join(root, "drafts", "label-collide");
    const glOnlyDir = join(root, "drafts", "gl-only");
    const ghMirrorDir = join(root, "drafts", "gh-mirror");
    try {
      await open("tab=open&repo=o%2Fr&id=open");
      expect(await view.evaluate(`document.querySelectorAll('#rows .row').length > 0`)).toBe(true);
      expect(await view.evaluate(`document.querySelector('#f-repo [data-v="github.com:o/r"]')?.getAttribute("aria-pressed")`)).toBe("true");
      // Live update adds a GitLab finding with the same o/r path and a plain label "gitlab.com:o/r".
      mkdirSync(glDir, { recursive: true });
      writeFileSync(join(glDir, "meta.yaml"), 'n: 90\nkind: finding\ntitle: "GL same"\nrepo: "o/r"\nforge: "gitlab.com"\n');
      mkdirSync(labelDir, { recursive: true });
      writeFileSync(join(labelDir, "meta.yaml"), 'n: 91\nkind: finding\ntitle: "Plain collide"\nrepo: "gitlab.com:o/r"\n');
      await until(
        `!!document.querySelector('#f-repo [data-v="gitlab.com:o/r"]') && !!document.querySelector('#f-repo [data-v="label:gitlab.com:o/r"]')`,
      );
      // GitHub o/r filter stays pressed and keeps showing GitHub rows, not the GitLab finding.
      expect(await view.evaluate(`document.querySelector('#f-repo [data-v="github.com:o/r"]')?.getAttribute("aria-pressed")`)).toBe("true");
      expect(await view.evaluate(`[...document.querySelectorAll('#rows .row')].some((r) => r.dataset.id === "open")`)).toBe(true);
      expect(await view.evaluate(`[...document.querySelectorAll('#rows .row')].some((r) => r.dataset.id === "gl-same")`)).toBe(false);
      // Select GitLab o/r, remove gl-same while label-collide stays, then reload its canonical hash: stays at 0 rows with button pressed and removable.
      await view.click('#f-repo [data-v="gitlab.com:o/r"]');
      await until(`[...document.querySelectorAll('#rows .row')].map((r) => r.dataset.id).join(",") === "gl-same"`);
      const glHash = await view.evaluate<string>("location.hash.slice(1)");
      rmSync(glDir, { recursive: true, force: true });
      await until(`document.querySelectorAll('#rows .row').length === 0`);
      expect(await view.evaluate(`document.querySelector('#f-repo [data-v="gitlab.com:o/r"]')?.getAttribute("aria-pressed")`)).toBe("true");
      await view.navigate(`http://127.0.0.1:${PORT}/?${++loads}#${glHash}`);
      await until(`document.querySelector('#f-repo [data-v="gitlab.com:o/r"]')?.getAttribute("aria-pressed") === "true"`);
      expect(await view.evaluate(`[...document.querySelectorAll('#rows .row')].map((r) => r.dataset.id)`)).toEqual([]);
      await view.click('#f-repo [data-v="gitlab.com:o/r"]');
      await until(`document.querySelectorAll('#rows .row').length > 0`);
      // Legacy unqualified bookmark for a GitLab repo resolves once and keeps its GitLab target even if a GitHub mirror arrives later.
      mkdirSync(glOnlyDir, { recursive: true });
      writeFileSync(join(glOnlyDir, "meta.yaml"), 'n: 92\nkind: finding\ntitle: "GL only"\nrepo: "ink/ink"\nforge: "gitlab.com"\n');
      await open("tab=open&repo=ink%2Fink");
      expect(await view.evaluate(`[...document.querySelectorAll('#rows .row')].map((r) => r.dataset.id)`)).toEqual(["gl-only"]);
      expect(await view.evaluate(`document.querySelector('#f-repo [data-v="gitlab.com:ink/ink"]')?.getAttribute("aria-pressed")`)).toBe(
        "true",
      );
      mkdirSync(ghMirrorDir, { recursive: true });
      writeFileSync(join(ghMirrorDir, "meta.yaml"), 'n: 93\nkind: finding\ntitle: "GH mirror"\nrepo: "ink/ink"\n');
      await until(`!!document.querySelector('#f-repo [data-v="github.com:ink/ink"]')`);
      expect(await view.evaluate(`[...document.querySelectorAll('#rows .row')].map((r) => r.dataset.id)`)).toEqual(["gl-only"]);
      expect(await view.evaluate(`document.querySelector('#f-repo [data-v="gitlab.com:ink/ink"]')?.getAttribute("aria-pressed")`)).toBe(
        "true",
      );
      // Legacy bookmark with an explicit GitLab draft id keeps that draft inside its filter even when a GitHub mirror also exists.
      await open("tab=open&repo=ink%2Fink&id=gl-only");
      expect(await view.evaluate(`[...document.querySelectorAll('#rows .row')].map((r) => r.dataset.id)`)).toEqual(["gl-only"]);
      expect(await view.evaluate(`document.querySelector('#f-repo [data-v="gitlab.com:ink/ink"]')?.getAttribute("aria-pressed")`)).toBe(
        "true",
      );
      expect(await view.evaluate(`location.hash.includes("gitlab.com%3Aink%2Fink")`)).toBe(true);
      // Saved canonical GitHub filter stays GitHub even after its last row disappears while a GitLab mirror remains, and both buttons keep their forge labels.
      await view.click('#f-repo [data-v="github.com:ink/ink"]');
      await until(`[...document.querySelectorAll('#rows .row')].map((r) => r.dataset.id).join(",") === "gh-mirror"`);
      const ghHash = await view.evaluate<string>("location.hash.slice(1)");
      rmSync(ghMirrorDir, { recursive: true, force: true });
      await view.navigate(`http://127.0.0.1:${PORT}/?${++loads}#${ghHash}`);
      await until(`document.querySelector('#f-repo [data-v="github.com:ink/ink"]')?.getAttribute("aria-pressed") === "true"`);
      expect(await view.evaluate(`[...document.querySelectorAll('#rows .row')].map((r) => r.dataset.id)`)).toEqual([]);
      expect(await view.evaluate(`document.querySelector('#f-repo [data-v="github.com:ink/ink"] .sub')?.textContent`)).toBe(
        "github.com/ink",
      );
      expect(await view.evaluate(`document.querySelector('#f-repo [data-v="gitlab.com:ink/ink"] .sub')?.textContent`)).toBe(
        "gitlab.com/ink",
      );
      // Same-document hashchange also resolves a legacy unqualified hash to its canonical key.
      await view.evaluate(`location.hash = "tab=open&repo=ink%2Fink"`);
      await until(`location.hash.includes("gitlab.com%3Aink%2Fink")`);
      expect(await view.evaluate(`document.querySelector('#f-repo [data-v="gitlab.com:ink/ink"]')?.getAttribute("aria-pressed")`)).toBe(
        "true",
      );
      // Legacy bookmark opened while its repo is absent (even with a surviving id) persists the resolved canonical hash on live arrival; host-only Chromium tooltip never duplicates host; slash-bearing plain product names keep their full label.
      const retDir = join(root, "drafts", "ret-gl");
      const retGhDir = join(root, "drafts", "ret-gh");
      const crDir = join(root, "drafts", "cr-item");
      const slashDir = join(root, "drafts", "slash-prod");
      try {
        await view.navigate(`http://127.0.0.1:${PORT}/?${++loads}#tab=open&repo=ret%2Frepo&id=open`);
        await until(`document.querySelector('#f-repo [data-v="ret/repo"]')?.getAttribute("aria-pressed") === "true"`);
        mkdirSync(retDir, { recursive: true });
        writeFileSync(join(retDir, "meta.yaml"), 'n: 94\nkind: finding\ntitle: "Returned GL"\nrepo: "ret/repo"\nforge: "gitlab.com"\n');
        await until(`location.hash.includes("gitlab.com%3Aret%2Frepo")`);
        const persisted = await view.evaluate<string>("location.hash.slice(1)");
        mkdirSync(retGhDir, { recursive: true });
        writeFileSync(join(retGhDir, "meta.yaml"), 'n: 95\nkind: finding\ntitle: "Returned GH"\nrepo: "ret/repo"\n');
        await open(`${persisted.replace("id=open", "id=ret-gl")}`);
        expect(await view.evaluate(`[...document.querySelectorAll('#rows .row')].map((r) => r.dataset.id)`)).toEqual(["ret-gl"]);
        await until(`document.querySelector('.facts a')?.getAttribute("href") === "https://gitlab.com/ret/repo"`);
        await view.click('#f-repo [data-v=""]');
        writeFileSync(join(retDir, "meta.yaml"), 'n: 94\nkind: finding\ntitle: "Returned GL"\nrepo: "ret/renamed"\nforge: "gitlab.com"\n');
        await until(`document.querySelector('.facts a')?.getAttribute("href") === "https://gitlab.com/ret/renamed"`);
        mkdirSync(crDir, { recursive: true });
        writeFileSync(
          join(crDir, "meta.yaml"),
          'n: 96\nkind: finding\ntitle: "Chromium bug"\nrepo: "issues.chromium.org"\nforge: "issues.chromium.org"\n',
        );
        mkdirSync(slashDir, { recursive: true });
        writeFileSync(join(slashDir, "meta.yaml"), 'n: 97\nkind: finding\ntitle: "Warp bug"\nrepo: "IBM OS/2 Warp"\n');
        await until(
          `!!document.querySelector('#f-repo [data-v="issues.chromium.org:issues.chromium.org"]') && !!document.querySelector('#f-repo [data-v="label:IBM OS/2 Warp"]')`,
        );
        expect(
          await view.evaluate(
            `document.querySelector('#f-repo [data-v="issues.chromium.org:issues.chromium.org"]')?.getAttribute("title")`,
          ),
        ).toBe("issues.chromium.org");
        expect(await view.evaluate(`document.querySelector('#f-repo [data-v="label:IBM OS/2 Warp"] span')?.textContent`)).toBe(
          "IBM OS/2 Warp",
        );
        await view.click('#f-repo [data-v="label:IBM OS/2 Warp"]');
        await until(`document.querySelector('#rows .row[data-id="slash-prod"] .sub')?.textContent?.includes("IBM OS/2 Warp")`);
      } finally {
        rmSync(retDir, { recursive: true, force: true });
        rmSync(retGhDir, { recursive: true, force: true });
        rmSync(crDir, { recursive: true, force: true });
        rmSync(slashDir, { recursive: true, force: true });
      }
    } finally {
      rmSync(glDir, { recursive: true, force: true });
      rmSync(labelDir, { recursive: true, force: true });
      rmSync(glOnlyDir, { recursive: true, force: true });
      rmSync(ghMirrorDir, { recursive: true, force: true });
    }
  });
});

test.each(["body.md", "meta.yaml"])("a held Post cancels when %s changes", async (file) => {
  await open("tab=open&id=open");
  const path = join(root, "drafts", "open", file),
    original = readFileSync(path, "utf8");
  const sel = '#acts [data-act="post"]',
    old = await view.evaluate<string>(`document.querySelector('${sel}').dataset.sig`);
  const at = await centre(sel);
  await mouse("mousePressed", at);
  try {
    writeFileSync(path, file === "body.md" ? original + "edited" : original.replace("o/r", "o/other"));
    await view.evaluate(
      `new Promise(ok=>{const check=()=>document.querySelector('${sel}').dataset.sig!==${JSON.stringify(old)}?ok():setTimeout(check,20);check()})`,
    );
    await mouse("mouseReleased", at);
    await Bun.sleep(200);
    expect(await view.evaluate("window.decides")).toBe(0);
    expect(await decisionOf("open")).toBeNull();
  } finally {
    writeFileSync(path, original);
  }
});

test("an open page enables and disables handoff when only the webhook file changes", async () => {
  await open("tab=open&id=open");
  await view.click('#acts [data-act="revise"]');
  const file = join(root, "state", "agent-webhook");
  const buttonDisabled = (value: boolean) =>
    view.evaluate(
      `new Promise(ok=>{const check=()=>document.querySelector("#handoff").disabled===${value}?ok():setTimeout(check,20);check()})`,
    );
  expect(await decisionOf("open")).toBe("revise");
  await buttonDisabled(true);
  try {
    writeFileSync(file, "https://example.org");
    await buttonDisabled(false);
  } finally {
    rmSync(file, { force: true });
  }
  await buttonDisabled(true);
});

test("an open review refreshes the image and asks for approval again", async () => {
  const imageRoot = fixture();
  writeScreenshot(imageRoot, "proof.png");
  writeDraft(imageRoot, "open", { n: 1, screenshots: [{ file: "screenshots/proof.png", caption: "Proof" }] });
  const review = startServer({ root: imageRoot, port: 0 });
  try {
    const own = review.server.url.host;
    const sig = (await (await fetch("http://" + own + "/api/drafts")).json()).drafts[0].sig;
    const response = await fetch("http://" + own + "/api/decide", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: "open", decision: "post", expect: { sig } }),
    });
    expect(response.status).toBe(200);
    await view.navigate("http://" + own + "/#tab=post&id=open");
    const waitFor = (pressed: boolean, width: number) =>
      view.evaluate(
        `new Promise(ok=>{ const check=()=>document.querySelector('[data-for="open"][data-act="post"]')?.getAttribute('aria-pressed')===${JSON.stringify(String(pressed))} && document.querySelector('.media img')?.naturalWidth===${width} ? ok() : setTimeout(check,20);check() })`,
      );
    await waitFor(true, 1);
    const file = join(imageRoot, "screenshots/proof.png");
    writeFileSync(file, await new Bun.Image(readFileSync(file)).resize(2, 2).png().bytes());
    await waitFor(false, 2);
    rmSync(file);
    await waitFor(false, 0);
    expect(await view.evaluate(`document.querySelector('[data-for="open"][data-act="post"]:disabled')?.title`)).toBe(
      "screenshot is missing",
    );
  } finally {
    review.stop();
  }
});
