// The page under the largest values it can be given: a thousand drafts, so every count has four digits, and every
// text the page shows made of hundreds of letters with no space to break at. Nothing may stick out of the box it is
// drawn in, and a bar laid out for one line keeps its height.
import { afterAll, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openDecisions } from "../src/decisions.ts";
import { createFinding } from "../src/finding.ts";
import { startServer } from "../src/server.ts";
import { COUNT, OPEN, WORD, extremeFixture, fixture, id, long, writeDraft } from "./fixture.ts";

// The small set has a finding of each kind too, the archived one written last, as in the large set.
const small = fixture();
const smallDb = openDecisions(small);
createFinding(small, smallDb, "Short\nText", "o/r");
createFinding(small, smallDb, "Short\nText");
createFinding(small, smallDb, "Short\nText");
smallDb.db.close();
appendFileSync(join(small, "drafts", "finding-7", "meta.yaml"), 'status: "archived"\narchived_reason: "Text"\n');
// and a draft written by hand and a finished post
writeDraft(small, "hand", { n: 8, by_hand: "Text" });
mkdirSync(join(small, "done"));
writeFileSync(
  join(small, "done", "finished.yaml"),
  'n: 9\nkind: "issue"\nrepo: "o/r"\ntitle: "T"\nposted: "https://github.com/o/r/issues/7"\nclosed:\n  by: "https://github.com/o/r/pull/8"\nsummary: "Text"\n',
);
const servers = [startServer({ root: extremeFixture(), port: 0 }), startServer({ root: small, port: 0 })];
const [BIG, SMALL] = servers.map((s) => s.server.port!) as [number, number];
const views: Bun.WebView[] = [];
afterAll(() => {
  for (const v of views) v.close();
  for (const s of servers) s.stop();
});

// What the page holds wherever it stands. Each box lies inside the column it is in or the nearest box that cuts it
// off; only a row laid out to scroll sideways does; a one-line bar is measured. Rows far down the list repeat the
// ones above them and are left out.
const MEASURE = `(() => {
  const COLUMNS = "header, .rail, .list, .detail, .new";
  const SCROLLS = ".tabs, .group > div, pre, .md table, .card table";
  // The breadcrumbs keep to one line where the detail is wide enough for its links (see .crumbs in style.css).
  const ONE_LINE = ["header", ".count", ".tabs button", ".group button", ".row", ".post-head", ".new .end"];
  if (document.getElementById("detail").clientWidth > 560) ONE_LINE.push(".crumbs");
  // A narrow page lays each group of filters out as one row that scrolls sideways.
  if (getComputedStyle(document.querySelector(".rail")).overflowY === "visible") ONE_LINE.push(".group > div");
  const out = [];
  const name = (el) =>
    !el.id && !el.classList.length && el.parentElement !== document.body
      ? name(el.parentElement) + " > " + el.tagName.toLowerCase()
      : el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + (el.classList.length ? "." + [...el.classList].join(".") : "");
  const shown = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
  // Rows far down the list repeat the ones above them; everything else is checked wherever it is.
  const far = (el) => !!el.closest("#rows") && el.getBoundingClientRect().top > 2 * innerHeight;
  const scrolls = (s) => s.overflowX === "auto" || s.overflowX === "scroll";
  if (document.documentElement.scrollWidth > innerWidth) out.push("the page scrolls sideways by " + (document.documentElement.scrollWidth - innerWidth) + "px");
  for (const el of document.querySelectorAll("body *")) {
    if (!shown(el) || el.closest("[aria-hidden=true], .toast") || far(el)) continue;
    const s = getComputedStyle(el);
    if (scrolls(s) && el.scrollWidth > el.clientWidth + 1 && !el.matches(SCROLLS)) out.push(name(el) + " scrolls sideways");
    // A row that scrolls sideways without a scrollbar fades at the end where more follows.
    if (scrolls(s) && el.scrollWidth > el.clientWidth + 1 && s.scrollbarWidth === "none" && el.scrollLeft === 0 && (s.getPropertyValue("--fade-end") === "0px" || s.maskImage === "none"))
      out.push(name(el) + " hides what follows without a sign");
    let box = el.parentElement;
    while (box !== document.body && !box.matches(COLUMNS) && getComputedStyle(box).overflowX === "visible") box = box.parentElement;
    if (box === document.body || scrolls(getComputedStyle(box))) continue;
    // Words and labels in a line that ends with an ellipsis are cut by it.
    if (s.display.startsWith("inline") && getComputedStyle(box).textOverflow === "ellipsis") continue;
    const r = el.getBoundingClientRect(), b = box.getBoundingClientRect();
    if (r.width && (r.left < b.left - 1 || r.right > b.right + 1))
      out.push(name(el) + " sticks out of " + name(box) + " by " + Math.round(Math.max(b.left - r.left, r.right - b.right)) + "px");
  }
  // However many repositories there are, the groups below them stay in sight; only the list of repositories scrolls.
  // A narrow page lays the rail out as rows above the list and scrolls as a whole.
  const rail = document.querySelector(".rail");
  if (getComputedStyle(rail).overflowY !== "visible")
    for (const g of rail.querySelectorAll(".group:not(.repos)"))
      if (shown(g) && g.getBoundingClientRect().bottom > rail.getBoundingClientRect().bottom + 1) out.push(name(g) + " is out of sight below the rail");
  if (getComputedStyle(rail).overflowY !== "visible" && rail.scrollHeight > rail.clientHeight + 1) out.push("the rail scrolls, not only its repositories");
  const repos = document.querySelector(".repos > div");
  const reposScroll = getComputedStyle(rail).overflowY === "visible" || repos.scrollHeight > repos.clientHeight;
  // Text reaches past the box that clips it only where that box scrolls or ends the text with an ellipsis; text in
  // no clipping box stays inside its column.
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let t; (t = walker.nextNode()); ) {
    const el = t.parentElement;
    if (!t.data.trim() || !shown(el) || el.closest("[aria-hidden=true], .toast") || far(el)) continue;
    let box = el;
    while (box !== document.body && !box.matches(COLUMNS) && getComputedStyle(box).overflowX === "visible") box = box.parentElement;
    const bs = getComputedStyle(box);
    if (box === document.body || scrolls(bs)) continue;
    const b = box.getBoundingClientRect(), range = document.createRange();
    range.selectNodeContents(t);
    if (![...range.getClientRects()].some((r) => r.width && (r.right > b.right + 1 || r.left < b.left - 1))) continue;
    if (bs.overflowX === "visible") out.push("text in " + name(el) + " runs out of " + name(box));
    else if (bs.textOverflow !== "ellipsis") out.push(name(box) + " cuts text without an ellipsis");
  }
  // The controls the page is used through are there.
  for (const sel of ["#count", "#sort button", ".tabs button", "#f-repo button", "#f-kind button"])
    if (![...document.querySelectorAll(sel)].some(shown)) out.push(sel + " is not shown");
  // Text laid out for one line is on one line, whatever the short values do: its boxes overlap in height.
  const TEXT_LINE = ".tabs button, .count > *, .sort button, .group button, .row .tt, .row .sub, .row .nr, .post-head > span, .crumbs > span:first-child, .facts dd, .card .by";
  for (const el of document.querySelectorAll(TEXT_LINE)) {
    if (!shown(el) || far(el)) continue;
    // The boxes of its words, not of the elements around them: a box two lines high would join the lines.
    const rects = [], words = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let t; (t = words.nextNode()); ) {
      const range = document.createRange();
      range.selectNodeContents(t);
      rects.push(...range.getClientRects());
    }
    const lines = [];
    for (const r of rects) {
      if (!r.height || !r.width) continue;
      const line = lines.find((l) => r.top < l.bottom && r.bottom > l.top);
      if (line) (line.top = Math.min(line.top, r.top)), (line.bottom = Math.max(line.bottom, r.bottom));
      else lines.push({ top: r.top, bottom: r.bottom });
    }
    if (lines.length > 1) out.push(name(el) + " takes " + lines.length + " lines");
  }
  const heights = {};
  for (const sel of ONE_LINE) {
    const els = [...document.querySelectorAll(sel)].filter((el) => shown(el) && !far(el));
    if (els.length) heights[sel] = Math.max(...els.map((el) => Math.round(el.getBoundingClientRect().height)));
  }
  // The largest values are drawn: every draft is new, so the list offers to mark them seen and each tab has its dot.
  if (document.querySelector("#rows .row") && (document.getElementById("seen-all").hidden || !document.querySelector(".tabs .fresh")))
    out.push("the marks of new drafts are not drawn");
  if (document.getElementById("broken").hidden) out.push("the drafts that do not load are not named");
  // The form for a finding stays in the window, its buttons in sight however much is typed in it.
  const form = document.getElementById("new");
  if (form.open) {
    const f = form.getBoundingClientRect(), save = document.getElementById("new-save").getBoundingClientRect();
    if (f.top < 0 || f.bottom > innerHeight + 1 || f.left < 0 || f.right > innerWidth + 1) out.push("the form for a finding leaves the window");
    if (save.bottom > f.bottom + 1) out.push("the form's buttons are out of sight below it");
  }
  return { out, heights, reposScroll };
})()`;

type Measure = { out: string[]; heights: Record<string, number>; reposScroll: boolean };
// A window of one width, in its own Chrome (never one already running), with every draft new since the last visit
// and comments waiting unsaved: on a draft and on one that is gone.
async function windowOf(width: number, height: number) {
  const view = new Bun.WebView({ backend: { type: "chrome", url: false }, width, height });
  views.push(view);
  // The constructor's size is the window's and the page gets less; resize sets the page's own, once a page has loaded.
  await view.navigate("about:blank");
  await view.resize(width, height);
  const got = await view.evaluate<[number, number]>("[innerWidth, innerHeight]");
  if (got[0] !== width || got[1] !== height) throw new Error(`the page is ${got.join("×")}, not ${width}×${height}`);
  let loads = 0;
  // A query on every load: a navigation that changes only the hash stays in the document and never finishes loading.
  const open = (port: number, hash: string) => view.navigate(`http://127.0.0.1:${port}/?${++loads}#${hash}`);
  const drawn = () =>
    view.evaluate(
      `document.fonts.ready.then(() => new Promise((ok) => { const t = () => document.querySelector("#rows .row, #rows .empty") ? requestAnimationFrame(() => requestAnimationFrame(ok)) : setTimeout(t, 20); t(); }))`,
    );
  for (const port of [BIG, SMALL]) {
    await open(port, "");
    await drawn(); // after the first visit has recorded what it saw, which the line below takes back
    await view.evaluate(`(() => {
      localStorage.setItem("draftSeen", "{}");
      const c = JSON.stringify({ text: ${JSON.stringify(WORD)}, base: "" });
      sessionStorage.setItem("draftComment:${id(0)}", c);
      sessionStorage.setItem("draftComment:${long("g", 200)}", c);
    })()`);
  }
  return async (port: number, hash: string, before = ""): Promise<Measure> => {
    await open(port, hash);
    await drawn();
    if (before) await view.evaluate(before);
    const got = await view.evaluate<Measure>(MEASURE);
    await view.evaluate(`document.getElementById("new-text").value = ""`); // typed, it would make the next load ask first
    return got;
  };
}

// The narrowest width of each layout the stylesheet switches between, the widest, and the narrowest phone (320 px);
// a low window as well, where the rail has the least room.
const WINDOWS: [number, number][] = [
  [1920, 900],
  [1181, 900],
  [1041, 900],
  [861, 900],
  [320, 640],
  [1181, 500],
  [861, 500],
];
// The form for a finding at its fullest: the longest text and repository typed, and a refusal shown. It is drawn the
// same on either set.
const FULL_FORM = `(() => {
  document.getElementById("add").click();
  document.getElementById("new-text").value = ${JSON.stringify(
    `${WORD}

${long("W")}
`.repeat(8),
  )};
  document.getElementById("new-repo").value = ${JSON.stringify(long("x"))};
  const err = document.getElementById("new-err");
  err.textContent = ${JSON.stringify(`Could not save: ${WORD}`)};
  err.hidden = false;
})()`;
// Each tab, a search that finds nothing, and each kind of draft opened, with what the small set has of the same stage.
const VIEWS: [string, string, string?][] = [
  ...["open", "hand", "post", "later", "drop", "sent", "done"].map((t): [string, string] => [`tab=${t}`, `tab=${t}`]),
  [`tab=open&q=${WORD}`, `tab=open&q=${WORD}`],
  [`id=${id(0)}`, "id=open"], // an issue
  [`id=${id(3)}`, "id=hand"], // a discussion written by hand
  [`id=${id(OPEN + 1)}`, "id=partial"], // a comment, posted and closed with something left
  [`id=${id(OPEN + 2)}`, "id=gone"], // a pull request, archived
  [`id=${id(OPEN + 6)}`, "id=sent"], // a pull request, posted and closed with nothing left
  [`id=${id(COUNT + 4)}`, "id=finished"], // a comment kept short in done/, its remainder taken on by a follow-up
  // A finding naming the longest repository, to be looked into, under the form for a new one; one naming none has
  // less to show.
  [`id=${id(COUNT)}`, "id=finding-5", FULL_FORM],
  [`id=${id(COUNT + 2)}`, "id=finding-7"], // a finding archived
];
test("the largest values stay inside their boxes, and one-line bars keep their height", async () => {
  const problems = new Set<string>();
  await Promise.all(
    WINDOWS.map(async ([width, height]) => {
      const look = await windowOf(width, height);
      let reposScroll = false;
      for (const [v, same, before] of VIEWS) {
        const [a, b] = [await look(BIG, v, before), await look(SMALL, same, before)];
        const at = `${width}×${height} ${v.slice(0, 24)}${before ? " with the form" : ""}`;
        for (const p of a.out) problems.add(`${at}: ${p}`);
        reposScroll ||= a.reposScroll;
        for (const [sel, h] of Object.entries(a.heights))
          if (b.heights[sel] !== undefined && h !== b.heights[sel])
            problems.add(`${at}: ${sel} is ${h}px high, ${b.heights[sel]}px with short values`);
      }
      if (!reposScroll) problems.add(`${width}×${height}: the repositories always fit, so the rail is not tried with more`);
    }),
  );
  expect([...problems].sort()).toEqual([]);
}, 300_000); // about 40 s alone; other work on the machine stretches it past 120 s
