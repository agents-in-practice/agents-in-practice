import {
  Virtualizer,
  elementScroll,
  observeElementOffset,
  observeElementRect,
  observeWindowOffset,
  observeWindowRect,
  windowScroll,
  type VirtualItem,
} from "@tanstack/virtual-core";
import morphdom from "morphdom";
import { ACTED, missingScreenshot } from "../src/choices.ts";
import { place } from "../src/place.ts";
import type { Decision, DraftView, Handoff, Payload } from "../src/types.ts";

// The server answers the page at 127.0.0.1, not localhost (`foreign` in src/server.ts).
if (location.hostname === "localhost") location.replace(location.href.replace("//localhost", "//127.0.0.1"));

type D = DraftView;
const KIND: Record<D["kind"], [string, string]> = {
  issue: ["New issue", "I"],
  comment: ["Comment", "C"],
  pr: ["Pull request", "PR"],
  discussion: ["Discussion", "D"],
  finding: ["Finding", "F"],
};
const PARENT: Record<string, string> = { issue: "issue", pr: "PR", discussion: "discussion" };
// Each choice's label, its label once chosen, and what it does. A closed draft with something left and an archived
// one offer the same two choices, read differently.
type Label = [string, string, string];
const DECISION: Record<Decision, Label> = {
  post: ["Post", "✓ Post", "Prepare the reproduction, recheck upstream, then publish"],
  revise: ["Revise", "✎ Revise", "Revise according to the note and return the draft for review"],
  later: ["Later", "◷ Deferred", "Defer until a later review"],
  drop: ["Drop", "✕ Drop", "Skip publication. Add a note to explain why"],
  pursue: ["Pursue", "✓ Pursue", "Prepare a follow-up for the remaining work"],
  accept: ["Accept", "✓ Accepted", "Accept the remaining work as it stands"],
};
const ARCHIVED: Partial<Record<Decision, Label>> = {
  pursue: ["Pursue", "✓ Pursue", "Recheck this draft and return it for review"],
  accept: ["Accept", "✓ Accept", "Keep this draft archived"],
};
const FINDING: Partial<Record<Decision, Label>> = {
  revise: [
    "Investigate",
    "✎ Investigate",
    "Check the finding against current upstream and prepare an issue, comment or PR, or archive it with a reason",
  ],
  drop: ["Drop", "✕ Drop", "Leave this finding alone. Add a note to explain why"],
};
// A draft the user writes by hand is posted by the user; the agent records where.
const BY_HAND: Partial<Record<Decision, Label>> = {
  post: ["Posted manually", "✓ Posted manually", "Add the URL of your published post to the note"],
};
const label = (d: D, v: Decision) =>
  (d.stage === "archived" && ARCHIVED[v]) || (d.stage === "finding" && FINDING[v]) || (d.by_hand && BY_HAND[v]) || DECISION[v];
// Each choice's key; a key means the same at every stage.
const CHOICE_KEY: Record<Decision, string> = { post: "a", pursue: "a", later: "s", accept: "s", drop: "d", revise: "r" };
// What each tab shows; every other filter narrows within it. A draft's decision is the one in force (see
// src/choices.ts), so a decision the agent has acted on no longer places it.
type Tab = "open" | "hand" | "post" | "later" | "drop" | "sent" | "done";
// Closed with nothing left to do: kept short in done/, or not yet, or the user accepted leaving the rest.
const finished = (d: D) =>
  d.stage === "finished" || (d.stage === "done" && !!d.closed) || (d.stage === "partial" && d.decision === "accept");
const TABS: Record<Tab, [string, (d: D) => boolean]> = {
  open: ["Needs decision", (d) => ((d.stage === "open" && !d.by_hand) || d.stage === "finding") && !d.decision],
  // A repository's policy on AI leaves writing these to the user: a task of its own, not one more decision.
  hand: ["Manual only", (d) => d.stage === "open" && !!d.by_hand && !d.decision],
  post: ["For agent", (d) => ACTED.has(d.decision)],
  later: ["Deferred", (d) => d.decision === "later"],
  drop: ["Dropped", (d) => d.decision === "drop" || (d.stage === "archived" && d.decision !== "pursue")],
  sent: ["Posted", (d) => !!d.posted && !finished(d) && d.decision !== "pursue"],
  done: ["Done", finished],
};
const EMPTY: Record<Tab, string> = {
  open: "All decisions made.",
  hand: "Drafts for repositories that require you to write the post yourself appear here.",
  post: "Drafts appear here when you choose Post (key a), or Revise (r), or Pursue.",
  later: "No deferred drafts (key s).",
  drop: "No dropped drafts (key d).",
  sent: "No posts awaiting a reply.",
  done: "No finished posts.",
};
const STATES: [string, string, (d: D) => boolean][] = [
  ["", "Any", () => true],
  ["open", "Open", (d) => !d.closed],
  ["partial", "Partly closed", (d) => !!d.closed?.remaining],
];
// Every element the script looks up is in index.html; a missing one is a bug to see at once.
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const field = () => $<HTMLTextAreaElement>("comment");
// Every redraw changes only what differs and keeps each element that stays, the controls by what they stand for: a
// press and its release on two different elements make no click, so a redraw between them (data arriving) lost it.
const key = (n: Node) =>
  n instanceof HTMLElement
    ? n.id ||
      n.dataset.id ||
      (n.dataset.act && `${n.dataset.for}\n${n.dataset.act}`) ||
      n.dataset.tab ||
      n.dataset.sort ||
      (n.dataset.g && `${n.dataset.g}\n${n.dataset.v}`) ||
      (n.dataset.lost && `lost\n${n.dataset.lost}`) ||
      undefined
    : undefined;
// `keep` false draws it anew: content of another draft keeps nothing of the last one, a fold running on it included.
function put(el: HTMLElement, html: string, keep = true) {
  if (press) press.redrawn = true;
  const focused = document.activeElement;
  if (keep) morphdom(el, `<div>${html}</div>`, { childrenOnly: true, getNodeKey: key });
  else el.innerHTML = html;
  // An element kept but moved loses the focus to the page; it gets it back, and a Space held on it is answered by the
  // page (the key handlers below), since the browser forgot it.
  if (focused instanceof HTMLElement && focused !== document.activeElement && focused.isConnected && el.contains(focused)) {
    focused.focus({ preventScroll: true });
    if (keyPress?.el === focused) keyPress.refocused = true;
  }
}
// A press and its release on one spot are a click on what was pressed there, though a redraw moved it meanwhile (a
// list resorted as data arrived): the browser then sends the click to an element the two places share, where nothing
// acts, or, when the redraw moved the pressed element itself, no click at all. So after a redraw, or on a release off
// the pressed element, the page makes the click itself and drops the browser's. A release away from where the press
// began is the user taking it back, and so is a redraw that made the control do something else or put it out of use
// (the undo of a decision that failed, a link pointed elsewhere): the press was for what it did then.
let press: { el: HTMLElement; at: DOMRect; does: string; redrawn: boolean } | null = null,
  taken = false;
// The browser's own click for a press the page answered or took back comes before the next task; only that one goes.
const dropBrowserClick = () => {
  taken = true;
  setTimeout(() => (taken = false));
};
// What a control does: its attributes, less those that say only where and how it is drawn. A toggle's state is part
// of what it does (a pressed decision button clears its decision), so `aria-pressed` stays in.
const DRAWN = /^(style|class|data-index|tabindex|aria-(?!pressed$).*)$/;
const does = (el: HTMLElement) =>
  [...el.attributes]
    .filter((a) => !DRAWN.test(a.name))
    .map((a) => `${a.name}=${a.value}`)
    .join("\n");
// A form open over the page (a modal dialog) leaves the rest out of use, as the browser does for its own clicks.
const usable = (el: HTMLElement) =>
  el.isConnected &&
  el.checkVisibility() &&
  !el.closest("[inert]") &&
  !el.matches(":disabled") &&
  !(document.querySelector("dialog:modal") && !el.closest("dialog:modal"));
document.addEventListener(
  "pointerdown",
  (ev) => {
    // The middle button opens a link in another tab: held, it is checked as the left one is, and never made by the page.
    const el =
      ev.button === 0 ? target(ev).closest<HTMLElement>("button, a") : ev.button === 1 ? target(ev).closest<HTMLElement>("a") : null;
    press = el && { el, at: el.getBoundingClientRect(), does: does(el), redrawn: false };
  },
  true,
);
document.addEventListener(
  "pointerup",
  (ev) => {
    const p = press;
    press = null;
    if (!p) return;
    if (ev.button === 1) {
      if (!usable(p.el) || does(p.el) !== p.does) dropBrowserClick();
      return;
    }
    const on = p.el.contains(target(ev)),
      same = usable(p.el) && does(p.el) === p.does,
      away = ev.clientX < p.at.left || ev.clientX > p.at.right || ev.clientY < p.at.top || ev.clientY > p.at.bottom;
    if (on && same && !p.redrawn) return; // the browser clicks it
    if (away) {
      // taken back, though a redraw brought the control under the release
      if (on) dropBrowserClick();
      return;
    }
    dropBrowserClick();
    if (!same) return;
    const { clientX, clientY, screenX, screenY, ctrlKey, shiftKey, altKey, metaKey } = ev;
    p.el.dispatchEvent(
      new MouseEvent("click", {
        bubbles: true,
        cancelable: true,
        view: window,
        detail: 1,
        clientX,
        clientY,
        screenX,
        screenY,
        ctrlKey,
        shiftKey,
        altKey,
        metaKey,
      }),
    );
  },
  true,
);
// Space acts on a button at its release, so a press by Space is held the same way: it acts only if the button still
// does what it did and holds the focus. A focus moved by the user, anywhere, takes the press back.
let keyPress: { el: HTMLElement; does: string; refocused: boolean } | null = null;
document.addEventListener(
  "keydown",
  (ev) => {
    if (ev.key !== " " || ev.repeat) return;
    const el = target(ev).closest<HTMLElement>("button");
    keyPress = el && { el, does: does(el), refocused: false };
  },
  true,
);
document.addEventListener(
  "keyup",
  (ev) => {
    const p = keyPress;
    if (ev.key !== " " || !p) return;
    keyPress = null;
    const same = usable(p.el) && does(p.el) === p.does && document.activeElement === p.el;
    if (same && !p.refocused) return; // the browser clicks it
    dropBrowserClick();
    if (same) p.el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
  },
  true,
);
for (const type of ["click", "auxclick"])
  document.addEventListener(
    type,
    (ev) => {
      if (!taken || !ev.isTrusted) return;
      ev.stopPropagation();
      ev.preventDefault();
    },
    true,
  );
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const target = (ev: Event) => ev.target as Element;
const plural = (n: number) => (n === 1 ? "draft" : "drafts");
const calm = matchMedia("(prefers-reduced-motion: reduce)"),
  narrow = matchMedia("(max-width: 860px)");
// A view the user switched from dissolves into the one replacing it: a copy of it, on the background it was drawn on,
// fades out over the new view, which is in place and working at once. The copy takes no clicks, focus or reading,
// and a copy still fading stays on top of a newer one, so a quick second switch dissolves from what is on screen.
function dissolve(el: HTMLElement) {
  if (calm.matches || !el.offsetParent) return;
  const ghost = el.cloneNode(true) as HTMLElement;
  ghost.removeAttribute("id");
  ghost.inert = true;
  ghost.setAttribute("aria-hidden", "true");
  let bg = "transparent";
  for (let p: Element | null = el; p && bg === "transparent"; p = p.parentElement) {
    const c = getComputedStyle(p).backgroundColor;
    if (c !== "transparent" && c !== "rgba(0, 0, 0, 0)") bg = c;
  }
  Object.assign(ghost.style, {
    position: "absolute",
    margin: "0",
    top: `${el.offsetTop}px`,
    left: `${el.offsetLeft}px`,
    width: `${el.offsetWidth}px`,
    height: `${el.offsetHeight}px`,
    background: bg,
    pointerEvents: "none",
    zIndex: "1",
  });
  el.after(ghost); // after the original, so its ids still find the original first
  const at = el.getBoundingClientRect(),
    got = ghost.getBoundingClientRect();
  ghost.style.top = `${el.offsetTop + at.top - got.top}px`;
  ghost.style.left = `${el.offsetLeft + at.left - got.left}px`;
  const from = [el, ...el.querySelectorAll("*")],
    to = [ghost, ...ghost.querySelectorAll("*")];
  from.forEach((f, i) => {
    const g = to[i]!;
    if (f.scrollTop || f.scrollLeft) g.scrollTo(f.scrollLeft, f.scrollTop);
    if (f instanceof HTMLTextAreaElement) (g as HTMLTextAreaElement).value = f.value;
  });
  // Short and even: two texts on top of each other read as a blur, so the overlap lasts a frame or two, no tail.
  ghost.animate({ opacity: [1, 0] }, { duration: 90, easing: "linear" }).onfinish = () => ghost.remove();
}
const store = {
  get: <T>(k: string, v: T): T => {
    try {
      return JSON.parse(localStorage.getItem(k) ?? "null") ?? v;
    } catch {
      return v;
    }
  },
  set: (k: string, v: unknown) => {
    try {
      localStorage.setItem(k, JSON.stringify(v));
    } catch {}
  },
};

let D: D[] = [],
  byId = new Map<string, D>(),
  // draft id -> the draft as the server holds it: as last read, then as this tab's writes landed. What the page shows
  // (`D`) is a copy of it with this tab's queued decisions on top.
  served = new Map<string, D>(),
  rev: string | null = null,
  broken: Payload["broken"] = {},
  handoff: Handoff = { ready: false, last: null };
// The view lives in the address, so a reload or a shared link opens the same place.
let selected: string | null = null;
const st = {
  // Whatever changes the selection draws its row, wherever it is in the list: a path that chose another draft and
  // drew the list before left its row out.
  get id() {
    return selected;
  },
  set id(id: string | null) {
    if (id === selected) return;
    selected = id;
    drawRows();
  },
  tab: "open" as Tab,
  repo: "",
  kind: "",
  state: "",
  q: "",
  open: false,
  bare: false,
  sort: store.get<Sort>("draftSort", "changed"),
};
// The list's order. changed: what an agent touched last comes first, so what is new since the last visit is on top.
const SORTS = {
  changed: ["updated", "Most recently changed first", (a: D, b: D) => b.changed - a.changed || b.n - a.n],
  made: ["newest", "Newest first", (a: D, b: D) => b.n - a.n],
  n: ["№", "By number, oldest first", (a: D, b: D) => a.n - b.n],
} as const;
type Sort = keyof typeof SORTS;
type Filter = "repo" | "kind" | "state";
function readHash() {
  const h = new URLSearchParams(location.hash.slice(1));
  const tab = h.get("tab");
  st.tab = tab && Object.hasOwn(TABS, tab) ? (tab as Tab) : "open";
  st.repo = h.get("repo") || "";
  st.kind = h.get("kind") || "";
  st.state = h.get("state") || "";
  st.q = h.get("q") || "";
  st.id = h.get("id");
  st.open = h.has("id") && !h.has("list");
  st.bare = [...h.keys()].every((k) => k === "id"); // a short link names only the draft
  $<HTMLInputElement>("q").value = st.q;
}
function writeHash() {
  const h = new URLSearchParams();
  // The tab is always written, so an address the page wrote is never taken for a short link.
  for (const k of ["tab", "repo", "kind", "state", "q", "id"] as const) {
    const v = st[k];
    if (v) h.set(k, v);
  }
  if (st.id && !st.open && narrow.matches) h.set("list", ""); // a link to a draft opens it; the narrow list view is the exception
  const next = h.toString();
  if (next !== location.hash.slice(1)) history.replaceState(null, "", next ? `#${next}` : location.pathname);
}
// What the user has looked at, by each draft's content signature: a draft an agent added or rewrote since is marked.
let seen: Record<string, string> | null = store.get<Record<string, string> | null>("draftSeen", null);
const mark = (d: D) => (!seen?.[d.id] ? "new" : seen[d.id] !== d.sig ? "changed" : "");
function see(d: D) {
  if (!seen) return;
  if (d && seen[d.id] !== d.sig) {
    seen[d.id] = d.sig;
    store.set("draftSeen", seen);
  }
}

// Reads wait their turn behind decisions, so a response cannot land before a decision sent earlier was written.
let busy: Promise<unknown> = Promise.resolve();
function queue<T>(fn: () => T | Promise<T>): Promise<T> {
  const run = busy.then(fn);
  busy = run.catch(() => {});
  return run;
}
// The one place drafts are taken in, and it draws them: no revision is accepted without every view showing it.
async function pull() {
  const r = await fetch("/api/drafts");
  const data = (await r.json().catch(() => ({}))) as Payload & { error?: string };
  if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
  const got = new Map(data.drafts.map((d) => [d.id, d]));
  rev = data.rev;
  handoff = data.handoff;
  broken = data.broken;
  // A draft an agent is rewriting stays as last read until it loads again, so the user reading it or typing a comment
  // on it is not moved to another; the server refuses a decision on it meanwhile.
  // Its choice is the one recorded now, held only while its stage, as last read, offers it.
  for (const [id, { problems: _, decision, ...choice }] of Object.entries(broken)) {
    const last = served.get(id);
    if (last && !got.has(id)) got.set(id, { ...last, ...choice, decision: decision && last.choices.includes(decision) ? decision : null });
  }
  served = got;
  // A decision this tab made shows at once, before its write, queued after this read, lands.
  D = [...got.values()].map((d) => ({ ...d }));
  byId = new Map(D.map((d) => [d.id, d]));
  if (!started) st.id = resolveId(st.id);
  const resolvedRepo = resolveRepo(st.repo);
  if (resolvedRepo !== st.repo) {
    st.repo = resolvedRepo;
    if (started) writeHash();
  }
  for (const [id, m] of ahead) if (!m.failed && byId.has(id)) byId.get(id)!.decision = m.to;
  if (!seen) {
    seen = Object.fromEntries(D.map((d) => [d.id, d.sig]));
    store.set("draftSeen", seen);
  } // the first visit marks nothing
  refresh();
}
function status(text: string, err = false) {
  $("status").textContent = text;
  $("status").classList.toggle("err", err);
}
// Changes made elsewhere (an agent editing drafts/) arrive in place: the tab, filters, selection, scroll and an
// unsaved comment all stay. Run inside queue().
async function newer() {
  const r = await fetch("/api/rev");
  if ((await r.json()).rev === rev) return false;
  await pull();
  return true;
}
const catchUp = () => queue(newer);

// The first load also opens a short link and sends the comments a closed tab left unsaved.
let started = false;
async function start() {
  if (started) return newer();
  await pull();
  started = true;
  reveal();
  refresh(true);
  for (const id of pendingIds()) saveComment(id);
  return false;
}
// The server names a revision once, so a load that failed (a draft caught mid-edit) is retried until it succeeds.
let retry: ReturnType<typeof setTimeout> | undefined;
function sync() {
  clearTimeout(retry);
  const first = !started;
  queue(start).then(
    (fresh) => {
      status(fresh ? "updated" : "");
      if (fresh) setTimeout(() => status(""), 2500);
    },
    (err: Error) => {
      status(`${first ? "could not load" : "could not refresh"}: ${err.message}`, true);
      if (!started) put($("rows"), `<p class="empty">${esc(err.message)}</p>`);
      retry = setTimeout(sync, 1000);
    },
  );
}
// The server names each new revision as it happens, and a stream's first message is the current one. A browser keeps
// at most six connections to this server across all its tabs and a stream holds one for good, so one tab at a time
// listens and passes what it hears to the others; when it closes, another takes over. A hidden tab, like a reader
// away, catches up when it is shown.
type Note = { rev: string } | { down: true } | { up: true };
const channel = new BroadcastChannel("upstream-events");
function hear(note: Note) {
  if ("down" in note) status("disconnected, reconnecting…", true);
  else if ("up" in note) status("");
  else if (!document.hidden && (note.rev !== rev || !started)) sync();
}
channel.addEventListener("message", (ev: MessageEvent<Note>) => hear(ev.data));
// The drafts with a comment typed but not yet saved in any open tab of this browser, this one included: each tab holds
// a lock per such draft (`pendingSet`), and the browser drops a tab's locks when it closes or crashes.
async function unsavedAnywhere(): Promise<string[]> {
  const { held = [], pending = [] } = await navigator.locks.query();
  const ids = [...held, ...pending].flatMap((l) => (l.name?.startsWith(UNSAVED) ? [l.name.slice(UNSAVED.length)] : []));
  return [...new Set(ids)].filter((id) => byId.has(id));
}
function listen() {
  const tell = (note: Note) => {
    hear(note);
    channel.postMessage(note);
  };
  const open = () => {
    const source = new EventSource("/api/events");
    source.addEventListener("message", (ev) => tell({ rev: ev.data }));
    source.addEventListener("open", () => tell({ up: true }));
    source.addEventListener("error", () => {
      tell({ down: true });
      if (source.readyState === EventSource.CLOSED) setTimeout(open, 1000); // an answer that is not a stream ends it for good
    });
  };
  navigator.locks.request("upstream-events", () => new Promise<never>(open)); // held until this tab closes
}
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) sync();
  else for (const id of pendingIds()) saveComment(id); // the user may go on in another tab, and hand off from there
});

const base = (d: D) => TABS[st.tab][1](d);
const stateTest = (d: D) => (STATES.find((s) => s[0] === st.state) ?? STATES[0]!)[2](d);
// Stable, dataset-independent repository filter key: every forge prefixes `<forge>:`, and plain product labels prefix
// `label:`, so newly written hashes are always unambiguous and never collide with legacy unqualified `#repo=` bookmarks.
const repoKey = (d: Pick<D, "repo" | "forge">) => (!d.repo ? "" : d.forge ? `${d.forge}:${d.repo}` : `label:${d.repo}`);
function parseRepoKey(key: string): { repo: string; forge: string } {
  if (key.startsWith("label:")) return { repo: key.slice(6), forge: "" };
  const sep = key.indexOf(":");
  return sep > 0 ? { forge: key.slice(0, sep), repo: key.slice(sep + 1) } : { repo: key, forge: "" };
}
// Resolve a legacy unqualified `#repo=` hash once (initial load or hashchange), preferring drafts in the requested
// tab. Canonical keys containing `:` never fall back to another target when their rows disappear.
function resolveRepo(filter: string): string {
  if (!filter || filter.includes(":")) return filter;
  const tabPool = D.filter(base);
  const selected = st.id
    ? (tabPool.find((d) => d.id === st.id && d.repo === filter) ?? D.find((d) => d.id === st.id && d.repo === filter))
    : undefined;
  if (selected) return repoKey(selected);
  const tabKeys = new Set(tabPool.filter((d) => d.repo === filter).map(repoKey));
  if (tabKeys.size === 1) return [...tabKeys][0]!;
  if (tabKeys.has(`github.com:${filter}`)) return `github.com:${filter}`;
  const allKeys = new Set(D.filter((d) => d.repo === filter).map(repoKey));
  if (allKeys.size === 1) return [...allKeys][0]!;
  if (allKeys.has(`github.com:${filter}`)) return `github.com:${filter}`;
  return filter;
}
function ambiguousRepos(items: Iterable<{ repo: string; forge: string }>): Set<string> {
  const seen = new Map<string, Set<string>>();
  for (const d of items) {
    if (!d.repo) continue;
    const forges = seen.get(d.repo) ?? new Set<string>();
    forges.add(d.forge);
    seen.set(d.repo, forges);
  }
  return new Set([...seen].filter(([, f]) => f.size > 1).map(([r]) => r));
}
function visible() {
  const words = st.q.toLowerCase().split(/\s+/).filter(Boolean);
  return D.filter(
    (d) =>
      base(d) &&
      (!st.repo || repoKey(d) === st.repo) &&
      (!st.kind || d.kind === st.kind) &&
      (st.tab !== "sent" || stateTest(d)) &&
      words.every((w) => d.hay.includes(w)),
  ).sort(SORTS[Object.hasOwn(SORTS, st.sort) ? st.sort : "changed"][2]);
}
const title = (d: D) => d.title;
const shortRepo = (r: string) => (r.includes("/") ? r.slice(r.lastIndexOf("/") + 1) : r);

// A filter with nothing in the current tab is left out, unless it is the one in force: it shows why the list is
// empty and is where the user takes it off.
// `sub`: a dimmer second part that gives way first when the column is narrow, such as a repository's owner.
function navButton(group: Filter, value: string, label: string, n: number, pressed: boolean, sub = "", tip = "") {
  if (!n && !pressed && value) return "";
  return `<button type="button" data-g="${group}" data-v="${esc(value)}" aria-pressed="${pressed}" title="${esc(tip || value || label)}"><span>${esc(label)}</span>${sub ? `<span class="sub">${esc(sub)}</span>` : ""}<span class="n">${n}</span></button>`;
}
// Unsaved comments whose draft an agent removed or renamed: they stay here, readable, until the user lets each go.
function renderLost() {
  // A draft an agent is still writing is not gone: its comment waits for it.
  const lost = pendingIds().filter((id) => !byId.has(id) && !Object.hasOwn(broken, id));
  const problems = Object.values(broken).flatMap((b) => b.problems);
  $("broken").hidden = !problems.length;
  put(
    $("broken"),
    problems.length
      ? `These drafts need corrections before they can load:${problems.map((p) => `<p><code>${esc(p)}</code></p>`).join("")}`
      : "",
  );
  $("lost").hidden = !lost.length;
  put(
    $("lost"),
    lost.length
      ? `These drafts disappeared. Their unsaved notes are below:` +
          lost
            .map(
              (id) =>
                `<p><code>${esc(id)}</code> "${esc(pendingGet(id)?.text)}" <button class="btn" type="button" data-lost="${esc(id)}">Dismiss</button></p>`,
            )
            .join("")
      : "",
  );
}
$("lost").addEventListener("click", (ev) => {
  const b = target(ev).closest<HTMLElement>("[data-lost]");
  if (b) {
    pendingSet(b.dataset.lost!, null);
    renderLost();
  }
});
function renderNav() {
  put(
    $("tabs"),
    Object.entries(TABS)
      .map(([v, [label, test]]) => {
        const own = D.filter(test),
          fresh = own.filter(mark).length;
        return `<button type="button" data-tab="${v}" aria-pressed="${st.tab === v}">${label}<span class="slot"><span class="n">${own.length}${fresh ? `<span class="fresh" title="${fresh} new or changed since last viewed" aria-label=", ${fresh} new"></span>` : ""}</span></span></button>`;
      })
      .join(""),
  );
  // Every count fits the slot of the largest one there can be, and what is new is a dot of fixed size: nothing
  // changes a tab's width.
  $("tabs").style.setProperty("--digits", String(String(D.length).length));
  const pool = D.filter(base);
  const per = new Map<string, number>();
  const meta = new Map<string, { repo: string; forge: string }>();
  for (const d of D) {
    const key = repoKey(d);
    if (key && !meta.has(key)) meta.set(key, { repo: d.repo, forge: d.forge });
  }
  if (st.repo && !meta.has(st.repo)) meta.set(st.repo, parseRepoKey(st.repo));
  const ambiguous = ambiguousRepos(meta.values());
  for (const d of pool) {
    const key = repoKey(d);
    per.set(key, (per.get(key) ?? 0) + 1);
  }
  const count = (k: string) => per.get(k) ?? 0;
  const repos = [...meta.keys()].sort((a, b) => count(b) - count(a) || a.localeCompare(b));
  put(
    $("f-repo"),
    navButton("repo", "", "All", pool.length, !st.repo) +
      repos
        .map((k) => {
          const { repo: r, forge } = meta.get(k)!;
          const name = forge ? shortRepo(r) : r;
          const owner = forge && r.includes("/") ? r.slice(0, r.lastIndexOf("/")) : "";
          const sub = ambiguous.has(r) && forge ? (owner ? `${forge}/${owner}` : forge) : owner;
          const tip = forge && forge !== "github.com" && r !== forge ? `${forge}/${r}` : r;
          return navButton("repo", k, name, count(k), st.repo === k, sub, tip);
        })
        .join(""),
  );
  const scoped = pool.filter((d) => !st.repo || repoKey(d) === st.repo);
  put(
    $("f-kind"),
    navButton("kind", "", "Any", scoped.length, !st.kind) +
      (Object.entries(KIND) as [D["kind"], [string, string]][])
        .map(([k, [l]]) => navButton("kind", k, l, scoped.filter((d) => d.kind === k).length, st.kind === k))
        .join(""),
  );
  $("g-state").hidden = st.tab !== "sent";
  put(
    $("f-state"),
    STATES.map(([v, l, test]) =>
      navButton("state", v, l, scoped.filter((d) => (!st.kind || d.kind === st.kind) && test(d)).length, st.state === v),
    ).join(""),
  );
  placeInk(inkPlaced);
  inkPlaced = true;
  renderHandoff();
}

// "Send to agent": calls the configured webhook on the drafts in the "For agent" tab. It publishes to other people's
// repositories, so it takes a second press within a few seconds, names a run already started, and sends the set it
// showed after the last handoff it showed: the server refuses it if another tab changed either meanwhile.
let armed: { ids: string[]; after: string | null } | null = null,
  sending = false,
  disarm: ReturnType<typeof setTimeout> | undefined;
const hhmm = (iso: string) => new Date(iso).toLocaleTimeString("en", { hour: "2-digit", minute: "2-digit" });
// A draft that does not load is not handed off (the server leaves it out too) until it loads again.
const marked = () => D.filter((d) => TABS.post[1](d) && !Object.hasOwn(broken, d.id)).map((d) => d.id);
const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((id) => b.includes(id));
function renderHandoff() {
  const ids = marked(),
    n = ids.length,
    b = $<HTMLButtonElement>("handoff"),
    last = handoff.last,
    mine = !!last && sameSet(ids, last.ids);
  // The set or the last handoff changed under the confirmation: it has to be asked again.
  if (armed && (!sameSet(armed.ids, ids) || armed.after !== (last?.at ?? null))) armed = null;
  b.hidden = false;
  b.disabled = sending || last?.outcome === "sending" || !handoff.ready || !n;
  b.classList.toggle("armed", !!armed);
  // What the second press confirms, so a press held while it changes does nothing (the press handlers above).
  if (armed) b.dataset.confirms = armed.after ?? "";
  else delete b.dataset.confirms;
  b.classList.toggle("unknown", last?.outcome === "unknown");
  b.textContent =
    sending || last?.outcome === "sending"
      ? "Sending…"
      : armed
        ? last?.outcome === "unknown"
          ? `Handoff at ${hhmm(last.at)} received no response. Send again?`
          : mine && last!.outcome === "started"
            ? `Already sent at ${hhmm(last!.at)}. Send again?`
            : `Send ${n}? Click again to confirm`
        : mine && last!.outcome === "started"
          ? `Sent at ${hhmm(last!.at)} · send again`
          : last?.outcome === "unknown"
            ? `Handoff at ${hhmm(last.at)}: no response`
            : `Send to agent${n ? ` (${n})` : ""} →`;
  b.title = !handoff.ready
    ? "Webhook is optional. To enable it, configure state/agent-webhook"
    : last?.outcome === "unknown"
      ? `Webhook did not respond (${last.error ?? "connection lost"}): the receiver may have started. Check its logs before retrying`
      : !n
        ? "No drafts selected for the agent"
        : `The agent will process the selected drafts${last ? `; last handoff — ${hhmm(last.at)}` : ""}`;
}
$("handoff").addEventListener("click", async () => {
  if (sending) return;
  const ids = marked();
  if (!armed) {
    armed = { ids, after: handoff.last?.at ?? null };
    renderHandoff();
    disarm = setTimeout(() => {
      armed = null;
      renderHandoff();
    }, 4000);
    return;
  }
  clearTimeout(disarm);
  // The press answers what the button showed: this set, after the last handoff the first press saw. The server refuses
  // it if either changed meanwhile, so a press made before another handoff landed never starts a second run unseen.
  const { after } = armed;
  armed = null;
  sending = true;
  renderHandoff();
  try {
    // The user's instructions go first: the run reads the saved comments.
    await saveComment(st.id);
    await queue(() => {}); // behind a save already on its way
    const unsaved = await unsavedAnywhere();
    if (unsaved.length) {
      toast(`Handoff paused. The note on №${unsaved.map((id) => byId.get(id)!.n).join(", №")} is still unsaved`, false);
      return;
    }
    // behind any decision still being written, so the server compares against it
    const res = await queue(async () => {
      const r = await fetch("/api/handoff", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids, after }),
      });
      const body = (await r.json().catch(() => ({}))) as Partial<NonNullable<Handoff["last"]>> & { error?: string };
      if (!r.ok && !body.outcome) throw new Error(body.error || `HTTP ${r.status}`);
      return body as NonNullable<Handoff["last"]>;
    });
    handoff = { ...handoff, last: res };
    toast(
      res.outcome === "started"
        ? `Sent to agent: ${res.ids.length} ${plural(res.ids.length)}. The receiver accepted the request`
        : res.outcome === "unknown"
          ? "Webhook did not respond. Check the receiver logs"
          : `Handoff failed: ${res.error}`,
      false,
    );
  } catch (err) {
    // A refusal names its reason; a lost connection may have cut off a handoff the server went on with.
    toast(
      err instanceof TypeError ? "Connection lost. Check handoff status before retrying" : `Handoff failed: ${(err as Error).message}`,
      false,
    );
    reread("handoff failed");
  } finally {
    sending = false;
    renderHandoff();
  }
});
let inkPlaced = false;
function placeInk(animate: boolean) {
  const ink = $("tabs-ink"),
    on = $("tabs").querySelector('[aria-pressed="true"]');
  if (!on) {
    ink.style.opacity = "0";
    return;
  }
  const head = $("header").getBoundingClientRect(),
    nav = $("tabs").getBoundingClientRect(),
    r = on.getBoundingClientRect();
  ink.classList.toggle("still", !animate);
  ink.style.translate = `${r.left - head.left}px 0`;
  // to the end of the count, not of its slot or the new-dot over it
  ink.style.width = `${(on.querySelector(".n")?.getBoundingClientRect().right ?? r.right) - r.left}px`;
  ink.style.opacity = r.right > nav.left && r.left < nav.right ? "1" : "0";
}
$("tabs").addEventListener("scroll", () => placeInk(false), { passive: true });
addEventListener("resize", () => placeInk(false));
document.fonts.ready.then(() => placeInk(false));

// The badge's tint: what happens to the draft next.
const where = (d: D) =>
  ACTED.has(d.decision) ? "post" : d.posted ? "sent" : d.stage === "archived" ? "drop" : d.decision === "accept" ? "" : d.decision || "";
let list: D[] = [];
// `animate` when the view changes, not when data arrives.
function renderList(animate = false) {
  list = visible();
  $("count-n").textContent = String(list.length);
  $("count-w").textContent = plural(list.length);
  put(
    $("sort"),
    (Object.entries(SORTS) as [Sort, (typeof SORTS)[Sort]][])
      .map(([v, [l, hint]]) => `<button type="button" data-sort="${v}" title="${hint}" aria-pressed="${st.sort === v}">${l}</button>`)
      .join(""),
  );
  showSeenAll();
  rowsView.setOptions({ ...rowsView.options, count: list.length, getItemKey: (i) => list[i]!.id });
  if (animate) dissolve($("rows"));
  drawRows();
}
// Only the rows in sight and a few around them are in the page, and the selected one, which holds the focus and is
// scrolled to: a thousand drafts drawn in full held a click or a tab switch for a tenth of a second and more.
// The list scrolls in its own box, or, on a narrow page (style.css), with the page.
type Scroller = Element | Window;
const IN_BOX = { getScrollElement: () => $("rows"), scrollToFn: elementScroll, observeElementRect, observeElementOffset },
  IN_PAGE = {
    getScrollElement: () => window,
    scrollToFn: windowScroll,
    observeElementRect: observeWindowRect,
    observeElementOffset: observeWindowOffset,
  };
const rowsView = new Virtualizer<Scroller, HTMLElement>({
  ...(IN_BOX as unknown as typeof IN_PAGE),
  count: 0,
  estimateSize: () => 59,
  getItemKey: (i: number) => i,
  gap: 4,
  overscan: 8,
  onChange: () => drawRows(),
} as never);
rowsView._didMount();
// Which of the two the stylesheet gives, read when the window changes size only: a style read on every draw made a tab
// switch on a thousand drafts a third slower.
let scroller = { inPage: false, top: 0 };
const measureScroller = () => {
  const rows = $("rows"),
    s = getComputedStyle(rows);
  scroller = { inPage: s.overflowY === "visible", top: parseFloat(s.paddingTop) + rows.clientTop };
};
measureScroller();
// The width alone can switch the mode, which the virtualizer does not hear of: the rows follow the new scroller now.
addEventListener("resize", () => {
  const was = scroller.inPage;
  measureScroller();
  if (scroller.inPage !== was) drawRows();
});
// On a narrow page whatever above the list changes height moves the rows without a scroll.
const above = new ResizeObserver(() => scroller.inPage && drawRows());
for (const el of document.querySelectorAll("header, .rail, .list > :not(#rows)")) above.observe(el);
// Where the rows start, in what scrolls them: past the list's padding, and on a narrow page past all above the list.
function follow(rows: HTMLElement) {
  const { inPage, top } = scroller,
    margin = top + (inPage ? rows.getBoundingClientRect().top + scrollY : 0),
    mode = inPage ? IN_PAGE : IN_BOX;
  if (rowsView.options.getScrollElement === mode.getScrollElement && rowsView.options.scrollMargin === margin) return;
  rowsView.setOptions({ ...rowsView.options, ...(mode as unknown as typeof rowsView.options), scrollMargin: margin });
  rowsView._willUpdate();
}
function drawRows() {
  if (rev === null) return; // the skeleton stays until the drafts come
  const rows = $("rows");
  follow(rows);
  if (!list.length) {
    const why = !st.q && !st.repo && !st.kind && !st.state ? EMPTY[st.tab] : "No matches. Clear a filter or change your search.";
    put(rows, `<p class="empty">${why}</p>`);
    return;
  }
  const at = list.findIndex((d) => d.id === st.id),
    items = rowsView.getVirtualItems().filter((it) => it.index !== at);
  // A row held pressed, by the pointer or by Space, stays drawn wherever the list moved it, so its release still opens
  // it (the press handlers above).
  for (const el of [press?.el, keyPress?.el]) {
    const held = el?.closest("#rows") ? list.findIndex((d) => d.id === el.dataset.id) : -1;
    if (held < 0 || held === at || items.some((it) => it.index === held)) continue;
    items.push(rowsView.measurementsCache[held]!);
    items.sort((a, b) => a.index - b.index);
  }
  // The selected row comes first in the page, wherever it is drawn: moved among the others as the list scrolls, it
  // would lose the keyboard focus.
  if (at >= 0) items.unshift(rowsView.measurementsCache[at]!);
  put(
    rows,
    `<div class="rows-in" style="height: ${rowsView.getTotalSize()}px">${items.map((it) => rowHtml(list[it.index]!, it)).join("")}</div>`,
  );
  for (const el of rows.querySelectorAll<HTMLElement>(".row")) rowsView.measureElement(el);
}
function rowHtml(d: D, it: VirtualItem) {
  const m = mark(d),
    flags = [d.repo ? (d.forge ? shortRepo(d.repo) : d.repo) : "no repository specified"];
  if (d.parent) flags.push(`${PARENT[d.parent.kind] || d.parent.kind} #${d.parent.number}`);
  if (Object.hasOwn(broken, d.id)) flags.push("⚠ unreadable · showing last version");
  if (d.by_hand && st.tab !== "hand") flags.push("⚠ manual only");
  if (hasPending(d.id)) flags.push("💬 unsaved");
  else if (d.decision_note && d.choices.length) flags.push("💬 note");
  if (d.decision === "revise") flags.push(d.stage === "finding" ? "investigate" : "revise");
  else if (d.decision === "pursue") flags.push(d.stage === "archived" ? "reopen" : "follow up");
  else if (d.stage === "partial" && !d.decision) flags.push("work remains");
  return `<button type="button" class="row" role="option" data-id="${esc(d.id)}" data-index="${it.index}" aria-setsize="${list.length}" aria-posinset="${it.index + 1}" aria-selected="${d.id === st.id}" style="translate: 0 ${it.start - rowsView.options.scrollMargin}px">
      <span class="kd ${where(d)}" title="${KIND[d.kind][0]}" aria-label="${KIND[d.kind][0]}">${KIND[d.kind][1]}</span>
      <span class="tt">${m ? `<span class="mark" title="${m === "new" ? "New since last viewed" : "Changed since last viewed"}">● </span>` : ""}${esc(title(d))}</span>
      <span class="nr">№${d.n}</span>
      <span class="sub">${esc(flags.join(" · "))}</span></button>`;
}

function card(cls: string, head: string, html: string | null) {
  return html ? `<div class="card ${cls}">${head ? `<p class="k">${head}</p>` : ""}<div>${html}</div></div>` : "";
}
const link = (href: string, text: string) => `<a href="${esc(href)}" target="_blank" rel="noreferrer">${text}</a>`;
// Where the draft goes, in a few words: the repository, the kind, and the page it is posted on or was.
function whereLine(d: D) {
  const kind = KIND[d.kind][0];
  if (d.kind === "finding")
    // goes nowhere yet; its repository's page is with the details
    return `<span title="${esc(d.repo)}">${d.repo ? esc(d.repo) : "No repository specified"}</span><span>· ${kind} · №${d.n}</span>`;
  const to = d.posted
    ? link(d.posted, "posted ↗")
    : d.parent
      ? `${link(d.where, `reply to ${PARENT[d.parent.kind] || d.parent.kind} #${d.parent.number} ↗`)}`
      : link(d.where, d.kind === "pr" ? "compare branches ↗" : "form ↗");
  return `<span title="${esc(d.repo)}">${esc(d.repo)}</span><span>· ${kind} · №${d.n} · ${to}</span>`;
}
function headHtml(d: D) {
  return `<p class="crumbs">${whereLine(d)}</p><div class="title"><h1>${esc(title(d))}</h1>${starHtml(d)}</div>`;
}
// Putting a draft off sets nothing in motion, so it is a star by the title rather than a button among the decisions.
// The star is Lucide's (ISC).
function starHtml(d: D) {
  if (!d.choices.includes("later")) return "";
  const on = d.decision === "later",
    [off, , hint] = label(d, "later");
  return `<button type="button" class="star${on ? " on" : ""}" aria-label="${off}" aria-pressed="${on}" data-act="later" data-for="${esc(d.id)}" title="${on ? "Deferred" : off}: ${hint.toLowerCase()} (key ${CHOICE_KEY.later})"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z"/></svg></button>`;
}
// The text that gets posted comes first: it is what the user reviews. A finding's is what it says is wrong.
function textHtml(d: D) {
  if (d.summary) return `<div class="post-head"><span>Outcome</span></div><div class="md">${d.summary}</div>`;
  if (d.kind === "finding") {
    const body = d.body;
    return `<div class="post-head"><span>Finding · private</span></div>${body ? `<div class="md">${body}</div>` : `<div class="md"><p class="untold">See the title for the complete finding.</p></div>`}`;
  }
  const shots = d.screenshots.length
    ? `<div class="media">${d.screenshots.map((s) => `<figure><a href="/${esc(s.file)}?v=${s.digest}" target="_blank"><img loading="lazy" src="/${esc(s.file)}?v=${s.digest}" alt=""></a><figcaption>${esc(s.caption)}</figcaption></figure>`).join("")}</div>`
    : "";
  // A draft written by hand posts none of it: its text is what the user writes from.
  const what = d.by_hand ? "Reference notes" : "Text to publish";
  return `<div class="post-head"><span>${what}</span>
      <button type="button" class="copy" data-copy="${esc(d.sig)}" title="${d.by_hand ? "Reference material" : "Copy the text prepared for GitHub"}">Copy</button></div>
    <div class="md">${d.body}</div>${shots}`;
}
// A value kept to one line: the first part gives way first, so the part after it, which tells values apart, stays.
const oneLine = (first: string, rest = "", title = "") =>
  `<span class="one"${title ? ` title="${esc(title)}"` : ""}><span class="give">${first}</span>${rest ? `<span>${rest}</span>` : ""}</span>`;
// The forges' marks (Octicons' mark-github; Simple Icons' GitLab), in the text's colour.
const MARKS: Record<string, [string, string]> = {
  GitHub: [
    "0 0 16 16",
    "M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z",
  ],
  GitLab: [
    "0 0 24 24",
    "m23.6004 9.5927-.0337-.0862L20.3.9814a.851.851 0 0 0-.3362-.405.8748.8748 0 0 0-.9997.0539.8748.8748 0 0 0-.29.4399l-2.2055 6.748H7.5375l-2.2057-6.748a.8573.8573 0 0 0-.29-.4412.8748.8748 0 0 0-.9997-.0537.8585.8585 0 0 0-.3362.4049L.4332 9.5015l-.0325.0862a6.0657 6.0657 0 0 0 2.0119 7.0105l.0113.0087.03.0213 4.976 3.7264 2.462 1.8633 1.4995 1.1321a1.0085 1.0085 0 0 0 1.2197 0l1.4995-1.1321 2.4619-1.8633 5.006-3.7489.0125-.01a6.0682 6.0682 0 0 0 2.0094-7.003z",
  ],
};
const forgeMark = (forge: string) =>
  `<svg class="forge" viewBox="${MARKS[forge]![0]}" role="img" aria-label="${forge}"><path d="${MARKS[forge]![1]}"/></svg>`;
// An address on one line: the forge's mark, the repository, which gives way first, and what in it.
function urlLine(url: string) {
  const [forge, where, what] = place(url);
  return `<a class="one" href="${esc(url)}" target="_blank" rel="noreferrer" title="${esc(url)}">${forge ? forgeMark(forge) : ""}<span class="give">${esc(where)}</span>${what ? `<span>· ${esc(what)}</span>` : ""}</a>`;
}
// Beside the text: what closed it, the agent's note (folded to its start), and the details of the post.
const notesOpen = new Set<string>();
function sideHtml(d: D) {
  const facts: [string, string][] = [];
  if (d.kind === "finding") {
    if (d.where) facts.push(["Repository", urlLine(d.where)]);
  } else if (!d.posted) facts.push(["Destination", urlLine(d.where)]); // a posted one's page is in the line above
  if (d.head) facts.push(["Branch", oneLine(`<code>${esc(d.head)}</code>`, ` → <code>${esc(d.base)}</code>`, `${d.head} → ${d.base}`)]);
  if (d.template) facts.push(["Template", oneLine(esc(d.template), "", d.template)]);
  if (d.labels.length)
    facts.push(["Labels", oneLine(d.labels.map((l) => `<span class="lbl">${esc(l)}</span>`).join(""), "", d.labels.join(", "))]);
  if (d.category) facts.push(["Category", oneLine(esc(d.category), "", d.category)]);
  if (d.decided_at && (d.decision || d.decision_note))
    facts.push([
      "Decision",
      new Date(d.decided_at).toLocaleString("en", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" }),
    ]);
  facts.push(["Modified", new Date(d.changed).toLocaleString("en", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" })]);
  facts.push(["id", oneLine(`<code>${esc(d.id)}</code>`, "", d.id)]);
  const closed = d.closed
    ? card(
        d.closed.remaining ? "wait" : "done",
        d.closed.remaining ? "Remaining work" : "Closed by",
        `<p class="by">${d.closed.remaining ? "<span>closed:</span>" : ""}${urlLine(d.closed.by)}</p>${d.closed.remaining ?? ""}`,
      )
    : "";
  const open = notesOpen.has(d.id);
  // The agent's own word on the draft sits with its note, so the text always starts right under the title.
  const caveats = (d.archived ? card("no", "Archived", d.archived_reason) : "") + card("no", "Manual only", d.by_hand);
  if (d.kind === "finding") return `${caveats}<dl class="facts">${facts.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl>`;
  if (!d.note) return `${caveats}${closed}<dl class="facts">${facts.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl>`; // a finished one's
  return `${caveats}${closed}<div class="card note${open ? " open" : ""}"><div class="head"><p class="k">Agent note <span class="hint">private</span></p>
      <button type="button" class="more" data-note hidden>${open ? "Collapse ▴" : "Expand ▾"}</button></div><div class="body">${d.note}</div></div>
    <dl class="facts">${facts.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl>`;
}
// The toggle and the fade show only when the folded note hides something. Measured on every render: a note drawn
// while the detail was hidden (a narrow window's list) measured nothing.
function fitNote() {
  const note = $("side").querySelector<HTMLElement>(".note");
  if (!note) return;
  const body = note.querySelector<HTMLElement>(".body")!,
    open = note.classList.contains("open"),
    clipped = !open && body.scrollHeight > body.clientHeight + 2;
  note.classList.toggle("clipped", clipped);
  note.querySelector<HTMLElement>("[data-note]")!.hidden = !open && !clipped;
}
// Where the draft stands, when that is past the open stage, with its page on the forge.
function stateLine(d: D) {
  const followup = d.closed?.followup ? byId.get(d.closed.followup) : undefined;
  const text =
    d.stage === "archived"
      ? "Archived by agent"
      : d.stage === "partial"
        ? "Closed · work remains"
        : !d.posted
          ? ""
          : !d.closed
            ? "Posted · awaiting reply"
            : d.closed.followup
              ? `Closed · follow-up in ${followup ? `<a href="#id=${esc(followup.id)}">№${followup.n}</a>` : esc(d.closed.followup)}`
              : d.closed.remaining
                ? "Closed · remainder accepted"
                : "Closed · complete";
  const page = d.posted ? ` · ${link(d.posted, `${d.forge === "github.com" ? "GitHub" : esc(d.forge)} ↗`)}` : "";
  return text ? `<p class="state">${text}${page}</p>` : "";
}
function actsHtml(d: D) {
  return (
    stateLine(d) +
    d.choices
      .filter((v) => v !== "later") // the star by the title
      .map((v) => {
        const [off, on, hint] = label(d, v);
        const blocked = v === "post" && missingScreenshot(d);
        return `<button type="button" ${blocked ? "disabled" : ""} class="act${d.decision === v ? ` on-${v}` : ""}" aria-pressed="${d.decision === v}" ${v === "post" ? `data-sig="${d.sig}"` : ""} data-act="${v}" data-for="${esc(d.id)}" title="${blocked ? "screenshot is missing" : `${hint} (key ${CHOICE_KEY[v]})`}">${d.decision === v ? on : off}</button>`;
      })
      .join("")
  );
}
const keysHtml = (d: D) =>
  d.choices.length
    ? `${d.choices.map((v) => `<kbd>${CHOICE_KEY[v]}</kbd>`).join(" ")} decide · <kbd>u</kbd> undo · <kbd>j</kbd> <kbd>k</kbd> browse`
    : `<kbd>j</kbd> <kbd>k</kbd> browse`;
const PLACEHOLDER: Record<D["stage"], string> = {
  finding: "What should the agent investigate?",
  open: "What should the agent check or revise?",
  partial: "How should the agent handle the remaining work?",
  archived: "Why reopen this draft, or what needs checking?",
  done: "",
  finished: "",
};

// The document is rebuilt only when what it shows changed; the comment field only when the user is not editing it.
let shown: string | null = null;
// `animate` when the user switched the draft, not when data arrives.
function renderDetail(animate = false) {
  const d = byId.get(st.id ?? "");
  $("detail").classList.toggle("open", !!d && st.open);
  if (!d) {
    if (animate && shown !== null) dissolve($("sheet")); // nothing replaces the draft: the list says why
    shown = null;
    for (const id of ["doc-head", "side", "doc"]) put($(id), "");
    $("actions").hidden = true;
    return;
  }
  const key = [d.id, JSON.stringify(d)].join("\n"); // every field: any of them may be on show; the note folds in place
  if (shown !== key) {
    const same = !!shown?.startsWith(d.id + "\n"),
      top = reader().scrollTop;
    if (animate && !shown?.startsWith(`${d.id}\n`)) dissolve($("sheet")); // another draft
    put($("doc-head"), headHtml(d), same);
    put($("doc"), textHtml(d), same);
    put($("side"), sideHtml(d), same);
    reader().scrollTop = same ? top : restoreTop(d.id);
    if (!same) $("panel").scrollTop = 0;
    shown = key;
  }
  $("actions").hidden = false;
  $("actions").classList.toggle("bare", !d.choices.length); // only where it stands: no box around nothing to do
  put($("acts"), actsHtml(d));
  field().placeholder = `${PLACEHOLDER[d.stage]} (key c, Ctrl+Enter — save)`;
  put($("keys"), keysHtml(d));
  $("comment-box").hidden = closedFor(d) && !hasPending(d.id); // unsaved text stays reachable whatever happened to the draft
  // Typing is never overwritten: another draft's text comes in on a switch, a newly saved one into a field with
  // nothing unsaved in it.
  if (commentShown !== d.id || !hasPending(d.id)) {
    if (commentShown !== d.id || field().value.trim() !== savedNote(d.id)) field().value = commentText(d.id);
    commentShown = d.id;
    commentBase = savedNote(d.id);
  }
  commentState();
  fitNote();
  see(d);
}
// What the text scrolls in: its own column beside the panel, or, in a narrow detail, the whole detail.
const reader = () => (getComputedStyle($("flow")).display === "contents" ? $("main") : $("flow"));
// The document's scroll survives a reload: one position per draft, for this tab of the browser.
function restoreTop(id: string) {
  try {
    return Number(sessionStorage.getItem(`top:${id}`)) || 0;
  } catch {
    return 0;
  }
}
for (const el of [$("main"), $("flow")])
  el.addEventListener(
    "scroll",
    () => {
      // at once: a deferred write would land after a switch, on the next draft
      try {
        if (st.id && el === reader()) sessionStorage.setItem(`top:${st.id}`, String(el.scrollTop));
      } catch {}
    },
    { passive: true },
  );

function select(id: string | null, focusRow = true, open = focusRow) {
  if (st.id !== id) saveComment(st.id); // what was typed for the draft being left goes to the server; it stays here until it lands
  st.id = id;
  st.open = open && !!id;
  writeHash();
  const row = $("rows").querySelector<HTMLElement>(`.row[data-id="${CSS.escape(id ?? "")}"]`);
  if (row) {
    row.scrollIntoView({ block: "nearest" });
    if (focusRow) row.focus({ preventScroll: true });
  }
  renderDetail(true);
  renderNav();
  markRow(id);
}
function markRow(id: string | null) {
  const m = $("rows").querySelector(`.row[data-id="${CSS.escape(id ?? "")}"] .mark`);
  m?.remove();
  showSeenAll();
}
// "✓ all" names the drafts it marks seen, each at its version, so a press held while one changed is taken back.
const marksOf = (ds: D[]) => {
  let h = 0x811c9dc5;
  for (const d of ds.filter(mark)) for (const c of `${d.id}\n${d.sig}\n`) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193);
  return (h >>> 0).toString(36);
};
function showSeenAll() {
  const b = $("seen-all");
  b.hidden = !list.some(mark);
  b.dataset.marks = marksOf(list);
}
function step(dir: number) {
  const i = list.findIndex((d) => d.id === st.id);
  const next = list[i < 0 ? 0 : Math.max(0, Math.min(list.length - 1, i + dir))];
  if (next) select(next.id);
}
// A draft that leaves the view meanwhile stays open: the user is reading it.
function refresh(animate = false) {
  renderLost();
  renderNav();
  renderList(animate);
  if (!st.id || !byId.has(st.id)) {
    // The draft on show is gone: what the user goes on typing must land neither in the comment of the one replacing it
    // nor, out of the field, in the keys that decide on it. The field keeps the focus and takes no text until the user
    // clicks it or leaves it; the text typed so far waits above the list.
    if (document.activeElement === field()) {
      stranded = true;
      field().readOnly = true;
    }
    st.id = list[0]?.id ?? null;
    writeHash();
  }
  renderDetail(animate);
}

let toastTimer: ReturnType<typeof setTimeout> | undefined;
function toast(text: string, undoable = true) {
  $("toast-text").textContent = text;
  $("toast-undo").hidden = !undoable;
  $("toast-undo").dataset.undo = undoable ? String(undoLog.at(-1)?.n ?? "") : ""; // what a held press on it is for
  $("toast").classList.remove("closed");
  $("toast").inert = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    $("toast").classList.add("closed");
    $("toast").inert = true;
  }, 5000);
}
// This tab's decisions in the order made, {id, from, to, n, version, parent}. `version` is the version the draft holds
// while it holds the state this entry wrote; `parent` is this tab's entry whose state the write starts from, if any,
// fixed at the click, so an undo hands the restored state's new version only along an unbroken chain of this tab's
// own writes; `n` keeps the order when a failed undo puts one back.
interface Entry {
  sig: string;
  id: string;
  from: Decision | null;
  to: Decision | null;
  n: number;
  version?: string | null;
  parent?: Entry;
  dead?: boolean;
}
const undoLog: Entry[] = [];
let made = 0;
class Conflict extends Error {}
// One write, called inside the queue; resolves with the decision's version after it. The server changes only the
// field named, and only while the draft still holds `was`: for a decision the version this page started from (every
// decision write gets a new one, so even a value another tab changed and brought back is told apart), for a note
// the saved text the edit started from. The page reads the drafts again after, apart from the write.
async function post(
  id: string,
  field: "decision" | "note",
  value: string | null,
  was: string | null | undefined,
  sig?: string,
): Promise<string | null> {
  const r = await fetch("/api/decide", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, [field]: value, expect: { sig, [field === "note" ? "note" : "version"]: was } }),
  });
  const res = (await r.json().catch(() => ({}))) as { error?: string; version?: string | null };
  if (r.status === 409) throw new Conflict(res.error);
  if (!r.ok) throw new Error(res.error || `HTTP ${r.status}`);
  const at = new Date().toISOString(),
    s = served.get(id),
    d = byId.get(id);
  if (s) {
    if (field === "note") s.decision_note = value;
    else [s.decision, s.version] = [value as Decision | null, res.version ?? null];
    s.decided_at = at;
  }
  // A decision shows from the click and its write brings the version; a note's answer carries a version for a decision
  // this page may not have.
  if (d) {
    if (field === "note") d.decision_note = value;
    else d.version = res.version ?? null;
    d.decided_at = at;
  }
  return res.version ?? null;
}
function reread(what = "decision saved") {
  catchUp().then(
    () => {},
    (err: Error) => status(`${what}, but refresh failed: ${err.message}`, true),
  );
}
const OUTDATED = "another tab changed this decision. Showing the latest choice";
// A decision or an undo is read at the click, against what the page shows plus this tab's own writes on that draft
// still in the queue, so neither a read landing before its turn nor the tab's own queued writes change what a click
// meant. When a write fails, the ones queued after it on that draft started from a value it never wrote: they are
// not sent.
// draft id -> {to, failed, version, state}: its decision once this tab's queued writes land, and the entry whose state
// that is
interface Mark {
  to: Decision | null;
  failed: boolean;
  version: string | null | undefined;
  state: Entry | undefined;
}
const ahead = new Map<string, Mark>();
const planned = (id: string) => (ahead.has(id) ? ahead.get(id)!.to : (byId.get(id)?.decision ?? null));
// `startFrom(prev)` gives, when the write's turn comes, the version it expects; `prev` is this tab's write on the draft
// queued before it, if any. A write that fails leaves the draft as it was, so it passes on the version it started
// from to the write queued after it.
function send(
  id: string,
  to: Decision | null,
  state: Entry | undefined,
  startFrom: (prev: Mark | undefined) => string | null | undefined,
  onFail: (err: unknown) => void,
  onDone: (version: string | null) => void,
  sig: string,
) {
  const prev = ahead.get(id),
    mine: Mark = { to, failed: false, version: null, state };
  ahead.set(id, mine);
  return queue(async () => {
    const start = startFrom(prev);
    try {
      if (prev?.failed) throw new Error("the previous action on this draft failed");
      mine.version = await post(id, "decision", to, start, to === "post" ? sig : undefined);
    } catch (err) {
      mine.failed = true;
      mine.version = start;
      onFail(err);
      throw err;
    }
    onDone(mine.version ?? null);
  }).finally(() => {
    if (ahead.get(id) !== mine) return; // a write queued after it fails as well and puts it back then
    ahead.delete(id);
    const d = byId.get(id);
    // The page showed it from the click: a write that failed shows the decision the server still holds, even when
    // the server cannot be reached to read it again.
    if (mine.failed && d) {
      d.decision = served.get(id)?.decision ?? null;
      refresh();
    }
  });
}
// The page shows a write as made at the click, so a write that fails reads the drafts again: the page shows what the
// server holds.
function failed(what: string, err: unknown) {
  toast(`${what}: ${err instanceof Conflict ? OUTDATED : (err as Error).message}`, false);
  queue(pull).catch((e: Error) => status(`save and refresh failed: ${e.message}`, true));
}
async function decide(value: Decision) {
  const was = st.id,
    d = was ? byId.get(was) : undefined;
  if (!was || !d || !d.choices.includes(value) || (value === "post" && missingScreenshot(d))) return;
  const i = list.findIndex((x) => x.id === was);
  const from = planned(was),
    to = from === value ? null : value,
    shown = d.version ?? null,
    prev = ahead.get(was);
  const parent = prev ? prev.state : shown && undoLog.findLast((e) => e.id === was && e.version === shown);
  const entry: Entry = { sig: d.sig, id: was, from, to, n: ++made, parent: parent || undefined };
  undoLog.push(entry);
  const written = send(
    was,
    to,
    entry,
    (prev) => (prev ? prev.version : shown),
    () => {
      entry.dead = true;
      const k = undoLog.indexOf(entry);
      if (k >= 0) undoLog.splice(k, 1);
    },
    (version) => {
      entry.version = version;
    },
    d.sig,
  );
  d.decision = to;
  saveComment(was);
  const leaves = i >= 0 && !base(d); // a draft already out of the list (changed elsewhere) stays open
  renderNav();
  renderList(leaves);
  // Only when the draft left the list, the next one comes up.
  if (leaves && list.length) select(list[Math.min(i, list.length - 1)]!.id, true, st.open);
  else renderDetail();
  toast(to ? `${label(d, to)[1].replace(/^\S+ /, "")}: №${d.n}` : `Decision cleared: №${d.n}`);
  try {
    await written;
  } catch (err) {
    failed("Save failed", err);
    return;
  }
  reread();
}
async function undo() {
  const entry = undoLog.pop();
  if (!entry) return;
  // A failed undo puts its entry back in its place, unless the decision itself never landed or another tab changed it.
  const putBack = (err: unknown) => {
    if (entry.dead || err instanceof Conflict) return;
    const k = undoLog.findIndex((e) => e.n > entry.n);
    undoLog.splice(k < 0 ? undoLog.length : k, 0, entry);
  };
  // An undo expects the version of the state its entry wrote, read when its turn comes (an undo queued before it may
  // have handed it down). The restored state is its parent's again, under the new version.
  const restored = (version: string | null) => {
    if (entry.parent) entry.parent.version = version;
  };
  const written = send(entry.id, entry.from, entry.parent, () => entry.version, putBack, restored, entry.sig);
  const d = byId.get(entry.id);
  if (d) d.decision = entry.from;
  refresh();
  toast("Undone", false);
  try {
    await written;
  } catch (err) {
    failed("Could not undo", err);
    return;
  }
  reread();
}

// Unsaved comments: one key per draft in this browser tab's own storage, so a reload keeps them and another tab
// never reads or clears them. Each is {text, base}: `base` is the saved comment the edit started from, and a save
// replaces only that, so a comment saved meanwhile in another tab is not lost; such a conflict waits for the user.
// A text leaves only when the server has confirmed that exact text. Undo covers decisions only.
const KEY = "draftComment:";
interface Pending {
  text: string;
  base: string;
  conflict?: boolean;
}
const pendingGet = (id: string | null): Pending | null => {
  try {
    return JSON.parse(sessionStorage.getItem(KEY + id) ?? "null");
  } catch {
    return null;
  }
};
const pendingSet = (id: string, p: Pending | null) => {
  try {
    if (p == null) sessionStorage.removeItem(KEY + id);
    else sessionStorage.setItem(KEY + id, JSON.stringify(p));
  } catch {}
  holdUnsaved(id, p != null);
};
// While a draft has unsaved text here, this tab holds a shared lock named after it, so a handoff from any tab sees it.
const UNSAVED = "upstream-unsaved:";
const unsavedLocks = new Map<string, () => void>();
function holdUnsaved(id: string, hold: boolean) {
  if (hold === unsavedLocks.has(id)) return;
  if (!hold) {
    unsavedLocks.get(id)!();
    unsavedLocks.delete(id);
    return;
  }
  const held = new Promise<void>((release) => unsavedLocks.set(id, release));
  navigator.locks.request(UNSAVED + id, { mode: "shared" }, () => held);
}
const pendingIds = () => {
  try {
    return Object.keys(sessionStorage)
      .filter((k) => k.startsWith(KEY))
      .map((k) => k.slice(KEY.length));
  } catch {
    return [];
  }
};
for (const id of pendingIds()) holdUnsaved(id, true); // text a reload kept
addEventListener("beforeunload", (ev) => {
  if (pendingIds().length || ahead.size || unsentFinding()) ev.preventDefault();
}); // closing the tab would lose them, the decisions shown but not written yet, and a finding not written
const hasPending = (id: string) => pendingGet(id) !== null;
const savedNote = (id: string | null) => (!id ? "" : byId.get(id)?.decision_note || "");
const commentText = (id: string) => pendingGet(id)?.text ?? savedNote(id);
let commentShown: string | null = null,
  commentBase = ""; // the draft and the saved comment the field was filled from
const saving = new Map<string, string>();
// A draft with nothing to decide takes no comment; text typed before that stays in its field until the user clears it.
const closedFor = (d: D | undefined) => !!d && !d.choices.length;
let stranded = false;
function unstrand() {
  if (!stranded) return;
  stranded = false;
  field().readOnly = false;
  commentState();
}
function commentState(text?: string | null) {
  const p = pendingGet(st.id);
  $("comment-st").textContent =
    text ??
    (stranded
      ? "the draft disappeared. Your note is above the list. Click here to write about the current draft"
      : p && closedFor(byId.get(st.id ?? ""))
        ? "this draft no longer needs a decision. Copy your note before clearing the field"
        : saving.has(st.id ?? "")
          ? "saving…"
          : p?.conflict
            ? `another tab saved "${savedNote(st.id) || "empty"}"; Ctrl+Enter replaces it with this text`
            : p
              ? "unsaved"
              : savedNote(st.id)
                ? "saved"
                : "");
  $("comment-st").classList.toggle("dirty", !!p && !text);
}
// `replace`: the user chose to put this text over a comment saved elsewhere since the edit began.
async function saveComment(id = st.id, replace = false): Promise<void> {
  let p = id && byId.has(id) ? pendingGet(id) : null;
  if (!id || !p || saving.has(id) || closedFor(byId.get(id))) return; // a save in flight sends what was typed meanwhile when it lands
  if (p.conflict) {
    if (!replace) return;
    p = { text: p.text, base: savedNote(id) };
    pendingSet(id, p);
  }
  saving.set(id, p.text);
  if (id === st.id) commentState();
  const sent = p;
  try {
    await queue(() => post(id, "note", sent.text.trim() || null, sent.base || null));
  } catch (err) {
    saving.delete(id);
    if (err instanceof Conflict) {
      const now = pendingGet(id);
      if (now) pendingSet(id, { ...now, conflict: true });
      reread("note was not saved");
    }
    if (id === st.id) commentState(err instanceof Conflict ? null : `save failed: ${(err as Error).message}`);
    return;
  }
  saving.delete(id);
  const now = pendingGet(id);
  if (!now || now.text === sent.text) pendingSet(id, null);
  else {
    pendingSet(id, { text: now.text, base: sent.text.trim() });
    saveComment(id);
  }
  renderList();
  renderNav();
  if (id === st.id) renderDetail(); // the field's saved text is now this one
  reread();
}
field().addEventListener("input", () => {
  const id = st.id,
    value = field().value,
    p = pendingGet(id);
  if (!id) return;
  // Back to the saved text with nothing in flight, or a closed draft's field cleared: nothing to save, and the next
  // edit starts from the saved text.
  if (closedFor(byId.get(id)) ? !value.trim() : value.trim() === savedNote(id) && !saving.has(id)) {
    pendingSet(id, null);
    commentBase = savedNote(id);
  } else pendingSet(id, { ...(p ?? { base: commentBase }), text: value });
  if (!p !== !hasPending(id)) {
    renderList();
    renderNav();
    if (!hasPending(id)) renderDetail();
  } // the list flags unsaved text
  commentState();
});
field().addEventListener("blur", () => {
  unstrand();
  saveComment();
});
field().addEventListener("pointerdown", unstrand);
field().addEventListener("keydown", (ev) => {
  if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) {
    ev.preventDefault();
    if (!stranded) saveComment(st.id, true);
  }
  if (ev.key === "Escape") {
    ev.preventDefault();
    field().blur();
  }
});

$("tabs").addEventListener("click", (ev) => {
  const b = target(ev).closest<HTMLElement>("[data-tab]");
  if (!b) return;
  st.tab = b.dataset.tab as Tab;
  if (st.tab !== "sent") st.state = "";
  const cur = byId.get(st.id ?? ""),
    keep = cur && TABS[st.tab][1](cur);
  renderNav();
  renderList(true);
  if (!keep || !list.some((d) => d.id === st.id)) st.id = list[0]?.id ?? null;
  writeHash();
  select(st.id, false);
});
document.querySelector(".rail")!.addEventListener("click", (ev) => {
  const b = target(ev).closest<HTMLElement>("[data-g]");
  if (!b) return;
  const g = b.dataset.g as Filter,
    v = b.dataset.v ?? "";
  if (g === "repo") {
    st.repo = st.repo === v ? "" : v;
    st.kind = st.kind && D.some((d) => base(d) && repoKey(d) === st.repo && d.kind === st.kind) ? st.kind : "";
  } else st[g] = st[g] === v ? "" : v;
  renderNav();
  renderList(true);
  if (!list.some((d) => d.id === st.id)) st.id = list[0]?.id ?? null;
  writeHash();
  select(st.id, false);
});
$("rows").addEventListener("click", (ev) => {
  const r = target(ev).closest<HTMLElement>(".row");
  if (r) select(r.dataset.id!);
});
$("sort").addEventListener("click", (ev) => {
  const b = target(ev).closest<HTMLElement>("[data-sort]");
  if (!b || b.dataset.sort === st.sort) return;
  st.sort = b.dataset.sort as Sort;
  store.set("draftSort", st.sort);
  renderList(true);
  $("rows").querySelector(".row[aria-selected=true]")?.scrollIntoView({ block: "nearest" });
});
$("seen-all").addEventListener("click", () => {
  if ($("seen-all").dataset.marks !== marksOf(list)) return toast("The list changed. Click again to confirm", false);
  seen ??= {};
  for (const d of list) seen[d.id] = d.sig;
  store.set("draftSeen", seen);
  renderNav();
  renderList();
});
for (const id of ["acts", "doc-head"])
  $(id).addEventListener("click", (ev) => {
    const b = target(ev).closest<HTMLElement>("[data-act]");
    // A press is for the draft it was made on: if another opened before the release, the click does nothing.
    if (b && b.dataset.for === st.id) decide(b.dataset.act as Decision);
  });
$("doc").addEventListener("click", (ev) => {
  const d = byId.get(st.id ?? ""),
    b = target(ev).closest<HTMLElement>("[data-copy]");
  if (!b || !d) return;
  // The button names the version of the text it copies, so a press held while the text changed is taken back.
  if (b.dataset.copy !== d.sig) return toast("The text changed. Click again to copy", false);
  navigator.clipboard.writeText(d.postText).then(
    () => toast("Copied post text", false),
    (err: Error) => toast(`Copy failed: ${err.message}`, false),
  );
});
// The toggle, or a click on the folded text, opens the note; folding it keeps its heading in view.
$("side").addEventListener("click", (ev) => {
  const t = target(ev);
  if (!st.id || !(t.closest("[data-note]") || (t.closest(".note.clipped .body") && !t.closest("a")))) return;
  const folding = notesOpen.delete(st.id);
  if (!folding) notesOpen.add(st.id);
  const box = getComputedStyle($("panel")).display === "contents" ? $("main") : $("panel"),
    above = $("side").querySelector(".note")!.getBoundingClientRect().top - box.getBoundingClientRect().top;
  if (folding && above < 0) box.scrollTop += above;
  foldNote(!folding);
});
// Opens or folds the note in place, its height easing from where it is to the other state. Folding keeps the full
// text laid out until the height has shrunk, so the lines past the fold slide away instead of vanishing at once.
function foldNote(open: boolean) {
  const note = $("side").querySelector<HTMLElement>(".note");
  if (!note) return;
  const body = note.querySelector<HTMLElement>(".body")!,
    from = body.getBoundingClientRect().height; // mid-way through a fold still running, too
  for (const a of body.getAnimations()) a.cancel();
  note.classList.toggle("open", open);
  const to = body.getBoundingClientRect().height;
  note.querySelector("[data-note]")!.textContent = open ? "Collapse ▴" : "Expand ▾";
  fitNote();
  if (calm.matches || Math.abs(from - to) < 1) return;
  if (!open) note.classList.add("open");
  const run = body.animate([{ height: `${from}px` }, { height: `${to}px` }], { duration: 260, easing: "cubic-bezier(0.2, 0.7, 0.2, 1)" });
  run.finished.then(
    () => {
      if (open) return;
      note.classList.remove("open");
      fitNote(); // folded again: the text is clipped, and a click on it opens it
    },
    () => {}, // cancelled by the next toggle, which owns the state now
  );
}
addEventListener("resize", fitNote);
$("back").addEventListener("click", () => {
  st.open = false;
  writeHash();
  renderDetail();
});
$("toast-undo").addEventListener("click", undo);
let qTimer: ReturnType<typeof setTimeout> | undefined;
$("q").addEventListener("input", () => {
  clearTimeout(qTimer);
  qTimer = setTimeout(() => {
    st.q = $<HTMLInputElement>("q").value.trim();
    renderNav();
    renderList();
    if (!list.some((d) => d.id === st.id)) st.id = list[0]?.id ?? null;
    writeHash();
    renderDetail(true);
  }, 150);
});
// A finding link (#id=finding-N) keeps working after the folder is renamed: n never changes.
function resolveId(id: string | null): string | null {
  if (!id || byId.has(id)) return id;
  const m = /^finding-(\d+)$/.exec(id);
  if (!m) return id;
  const n = Number(m[1]);
  return D.find((d) => d.n === n)?.id ?? id;
}
addEventListener("hashchange", () => {
  readHash();
  st.id = resolveId(st.id);
  st.repo = resolveRepo(st.repo);
  reveal();
  refresh();
});
addEventListener("keydown", (ev: KeyboardEvent) => {
  if (ev.ctrlKey || ev.metaKey || ev.altKey || newForm().open) return; // the form's keys are its own
  const active = document.activeElement as HTMLElement | null;
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(active?.tagName ?? "")) {
    if (ev.key === "Escape") active!.blur();
    return;
  }
  const k = ev.key.toLowerCase();
  const keys: Record<string, () => unknown> = {
    j: () => step(1),
    arrowdown: () => step(1),
    k: () => step(-1),
    arrowup: () => step(-1),
    ...Object.fromEntries(
      [...new Set(Object.values(CHOICE_KEY))].map((key) => [
        key,
        () => {
          const v = byId.get(st.id ?? "")?.choices.find((c) => CHOICE_KEY[c] === key);
          if (v) decide(v);
        },
      ]),
    ),
    u: undo,
    "/": () => $("q").focus(),
    n: openNew,
    c: () => {
      if (!$("comment-box").hidden) field().focus();
    },
  };
  const fn = keys[k];
  if (fn) {
    ev.preventDefault();
    fn();
  }
});
// A short link to a draft (an agent's reply ends with one) opens it in its tab; an address with a tab or filters
// is a saved view and stays as it is, the draft shown beside it.
function reveal() {
  const d = byId.get(st.id ?? "");
  if (d && st.bare) bringIntoView(d);
  st.bare = false;
  writeHash(); // from here on the address is the view
}
// A draft the view leaves out is shown in its tab, every filter off; true when the view changed for it.
function bringIntoView(d: D) {
  if (visible().some((x) => x.id === d.id)) return false;
  st.tab = (Object.keys(TABS) as Tab[]).find((t) => TABS[t][1](d)) ?? "open";
  st.repo = st.kind = st.state = st.q = "";
  $<HTMLInputElement>("q").value = "";
  return true;
}

// A finding the user writes: what is wrong in someone else's code. It goes to the agent with the next handoff. What is
// typed stays in this tab until the server has it, also when the form is closed or the page reloaded. A send whose
// answer was lost may have been written: the user looks before sending it again, as after a handoff with no answer.
const NEW = "newFinding";
const newText = () => $<HTMLTextAreaElement>("new-text"),
  newRepo = () => $<HTMLInputElement>("new-repo"),
  newForm = () => $<HTMLDialogElement>("new");
let writing = false;
function keepNew() {
  const text = newText().value,
    repo = newRepo().value;
  try {
    if (!text.trim() && !repo.trim()) sessionStorage.removeItem(NEW);
    else sessionStorage.setItem(NEW, JSON.stringify({ text, repo }));
  } catch {}
}
{
  try {
    const was = JSON.parse(sessionStorage.getItem(NEW) ?? "null") as { text: string; repo: string } | null;
    if (was) [newText().value, newRepo().value] = [was.text, was.repo];
  } catch {}
}
const unsentFinding = () => !!newText().value.trim();
function newState(error = "") {
  $("new-err").textContent = error;
  $("new-err").hidden = !error;
  const save = $<HTMLButtonElement>("new-save");
  save.disabled = writing;
  save.textContent = writing ? "Saving…" : "Save";
}
// Each opening of the form, so a send ends only the opening it began from.
let opening = 0;
function openNew() {
  if (newForm().open) return;
  opening++;
  newState();
  newForm().showModal();
  newText().focus();
}
$("add").addEventListener("click", openNew);
$("new-cancel").addEventListener("click", () => newForm().close());
for (const el of [newText(), newRepo()]) el.addEventListener("input", keepNew);
$("new-form").addEventListener("keydown", (ev) => {
  if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) {
    ev.preventDefault();
    $<HTMLFormElement>("new-form").requestSubmit();
  }
});
$("new-form").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  if (writing) return;
  const text = newText().value,
    repo = newRepo().value;
  if (!text.trim()) return newState("Enter a title describing the problem");
  writing = true;
  const from = opening;
  newState();
  const lost = () => {
    writing = false;
    newState("Connection lost: the finding may have been saved. Check For agent before retrying.");
  };
  let r: Response, res: { id?: string; n?: number; error?: string };
  try {
    r = await fetch("/api/finding", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, repo }),
    });
    res = await r.json();
  } catch {
    return lost();
  }
  // Only the server's own refusal says nothing was written; any other answer leaves it unknown.
  if (!r.ok && typeof res?.error === "string") {
    writing = false;
    return newState(`Could not save: ${res.error}`);
  }
  if (!r.ok || typeof res?.id !== "string" || typeof res.n !== "number") return lost();
  const made = res as { id: string; n: number };
  // Written: what was sent is no longer unsent, wherever the form is now. Typed meanwhile, it is the next finding.
  const sent = newText().value === text && newRepo().value === repo;
  if (sent) newText().value = newRepo().value = "";
  keepNew();
  toast(`Finding №${made.n} saved for investigation`, false);
  await catchUp().catch((err: Error) => status(`finding saved but the list did not refresh: ${err.message}`, true));
  writing = false;
  newState();
  // The page behind an open modal form takes no input, so the form opened for this send, still open and empty, is a
  // user still waiting for this finding: closing it and moving to the finding happen at once. One who closed it went
  // on to something else, a next finding included.
  if (!sent || !newForm().open || opening !== from || newText().value || newRepo().value) return;
  newForm().close();
  const d = byId.get(made.id);
  if (!d) return;
  if (bringIntoView(d)) renderList(true);
  select(d.id);
});

readHash();
sync();
listen();
