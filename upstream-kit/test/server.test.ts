import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, symlinkSync, appendFileSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadDrafts, loadReadable } from "../src/draft.ts";
import { checkScreenshots } from "../src/forge.ts";
import { openDecisions } from "../src/decisions.ts";
import { report } from "../src/decisions-cli.ts";
import { finish } from "../src/finish.ts";
import type { Handoff, Payload, Post } from "../src/types.ts";
import { startServer } from "../src/server.ts";
import { fixture, writeDraft, writeScreenshot } from "./fixture.ts";

const running: (() => void)[] = [];
afterEach(() => running.splice(0).forEach((stop) => stop()));

function serve() {
  const root = fixture();
  const s = startServer({ root, port: 0 });
  running.push(s.stop);
  const port = s.server.port!;
  return { root, port, own: `127.0.0.1:${port}`, s };
}

async function reviewed(own: string, id = "open") {
  const data = (await (await fetch(`http://${own}/api/drafts`)).json()) as Payload;
  return { sig: data.drafts.find((d) => d.id === id)!.sig };
}

// fetch() sets Host itself, so requests with a forged Host go over a raw socket.
async function raw(port: number, method: string, path: string, headers: Record<string, string>, body = ""): Promise<number> {
  const head = Object.entries({ ...headers, "Content-Length": String(Buffer.byteLength(body)), Connection: "close" })
    .map(([k, v]) => `${k}: ${v}`)
    .join("\r\n");
  let text = "";
  const { promise, resolve } = Promise.withResolvers<void>();
  await Bun.connect({
    hostname: "127.0.0.1",
    port,
    socket: {
      open: (sock) => void sock.write(`${method} ${path} HTTP/1.1\r\n${head}\r\n\r\n${body}`),
      data: (_, chunk) => void (text += chunk.toString()),
      close: () => resolve(),
    },
  });
  await promise;
  return Number(text.split(" ")[1]);
}

describe("origin guard", () => {
  test("only this server's page may write", async () => {
    const { port, own, s } = serve();
    const body = JSON.stringify({ id: "open", decision: "later" });
    const post = (headers: Record<string, string>) =>
      raw(port, "POST", "/api/decide", { Host: own, "Content-Type": "application/json", ...headers }, body);
    // Another page's form or no-cors fetch, another origin, a rebound domain: refused before anything is written.
    expect([
      await post({ "Content-Type": "text/plain", Origin: `http://${own}` }),
      await post({ Origin: "http://example.com" }),
      await post({ Host: `evil.example:${port}`, Origin: `http://evil.example:${port}` }),
      await post({ Host: `127.0.0.1:${port + 1}`, Origin: `http://127.0.0.1:${port + 1}` }),
    ]).toEqual([403, 403, 403, 403]);
    expect(await (await fetch(`http://${own}/api/drafts`)).json()).toMatchObject({ rev: expect.stringMatching(/\.0$/) });
    // The page itself, and a client that is not a browser.
    expect([await post({ Origin: `http://${own}` }), await post({})]).toEqual([200, 200]);
    expect(await raw(port, "GET", "/api/drafts", { Host: `evil.example:${port}` })).toBe(403);
    s.stop();
  });

  test("loopback host names work without a tailnet lookup", async () => {
    let lookups = 0;
    const s = startServer({
      root: fixture(),
      port: 0,
      tailnetNames: async () => {
        lookups++;
        return ["receiver.example"];
      },
    });
    running.push(s.stop);
    const port = s.server.port!;
    for (const host of ["localhost", "127.0.0.1"]) expect(await raw(port, "GET", "/api/drafts", { Host: `${host}:${port}` })).toBe(200);
    expect(await raw(port, "GET", "/api/drafts", { Host: "receiver.example" })).toBe(403);
    expect(lookups).toBe(0);
  });

  test("behind a proxy, the page's port is this server's", async () => {
    const s = startServer({ root: fixture(), port: 0, pagePort: 8766 });
    running.push(s.stop);
    const port = s.server.port!;
    const body = JSON.stringify({ id: "open", decision: "later" });
    const post = (host: string) =>
      raw(port, "POST", "/api/decide", { Host: host, Origin: `http://${host}`, "Content-Type": "application/json" }, body);
    expect([await post(`127.0.0.1:${port}`), await post("127.0.0.1:8766")]).toEqual([403, 200]);
  });

  test("the user's other devices reach the page at this machine's tailnet name, over HTTPS", async () => {
    // Tailscale still starting (a failure, then no names), then up.
    const answers: (() => Promise<string[]>)[] = [
      () => Promise.reject(new Error("tailscaled starting")),
      async () => [],
      async () => ["pc.tail1.ts.net"],
    ];
    let asked = 0;
    const s = startServer({ root: fixture(), port: 0, allowTailscale: true, tailnetNames: () => (answers[asked++] ?? answers.at(-1)!)() });
    running.push(s.stop);
    const port = s.server.port!;
    const body = JSON.stringify({ id: "open", decision: "later" });
    const host = "pc.tail1.ts.net:8766";
    const get = (h: string) => raw(port, "GET", "/api/drafts", { Host: h });
    const post = (headers: Record<string, string>) =>
      raw(port, "POST", "/api/decide", { Host: host, "Content-Type": "application/json", ...headers }, body);
    expect([await get(host), await get(host), await get(host)]).toEqual([403, 403, 200]);
    expect([
      await get(host), // found before: not asked again
      await get("other.tail1.ts.net:8766"),
      await post({ Origin: `http://${host}` }), // the proxy serves HTTPS only
      await post({ Origin: "https://other.tail1.ts.net:8766" }),
      await post({ Origin: `https://${host}` }),
    ]).toEqual([200, 403, 403, 403, 200]);
    expect(asked).toBe(4);
  });
});

// Reads server-sent events until `want` revisions have arrived.
async function events(own: string) {
  const res = await fetch(`http://${own}/api/events`);
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  return {
    async next(): Promise<string> {
      for (;;) {
        const m = /data: (.*)\n\n/.exec(buffer);
        if (m) {
          buffer = buffer.slice(m.index + m[0].length);
          return m[1]!;
        }
        const { value, done } = await reader.read();
        if (done) throw new Error("stream ended");
        buffer += value;
      }
    },
    close: () => reader.cancel(),
  };
}

describe("events", () => {
  test("announce a decision and a draft edit, and name the revision /api/drafts serves", async () => {
    const { root, own } = serve();
    const stream = await events(own);
    const first = await stream.next();
    expect(first).toBe((await (await fetch(`http://${own}/api/rev`)).json()).rev);

    const r = await fetch(`http://${own}/api/decide`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: "open", decision: "post", expect: await reviewed(own) }),
    });
    const { version } = await r.json();
    expect(version).toMatch(/^[0-9a-f]{12}$/);
    const rev = await stream.next();
    expect(rev).toBe((await (await fetch(`http://${own}/api/rev`)).json()).rev);

    const original = await reviewed(own);
    appendFileSync(join(root, "drafts", "open", "note.md"), "more\n");
    const edited = await stream.next();
    expect(edited).not.toBe(rev);
    const payload = await (await fetch(`http://${own}/api/drafts`)).json();
    expect(payload.rev).toBe(edited);
    expect(payload.drafts.find((d: { id: string }) => d.id === "open")).toMatchObject({ decision: null, version });
    const db = openDecisions(root);
    expect(report(loadDrafts(root), db.all()).open).toBeUndefined();
    db.db.close();
    const post = (path: string, body: object) =>
      fetch(`http://${own}/api/${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    expect((await post("handoff", { ids: ["open"], after: null })).status).toBe(400);
    expect((await post("decide", { id: "open", decision: "post", expect: original })).status).toBe(409);
    expect((await post("decide", { id: "open", decision: "post" })).status).toBe(409);
    expect((await post("decide", { id: "open", decision: "post", expect: await reviewed(own) })).status).toBe(200);
    await stream.close();
  });

  test("a draft that does not parse is named, and the others still load and take decisions", async () => {
    const { root, own } = serve();
    const stream = await events(own);
    const first = await stream.next();
    writeFileSync(join(root, "drafts", "open", "meta.yaml"), "n: [\n");
    const broken = await stream.next();
    expect(broken).not.toBe(first);
    expect(broken).not.toStartWith("broken:");
    const payload = await (await fetch(`http://${own}/api/drafts`)).json();
    expect(Object.keys(payload.broken)).toEqual(["open"]);
    expect(payload.broken.open.problems[0]).toStartWith("drafts/open/meta.yaml: ");
    expect(payload.drafts.map((d: { id: string }) => d.id)).not.toContain("open");
    const decide = (id: string, decision: string) =>
      fetch(`http://${own}/api/decide`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, decision }),
      });
    const refused = await decide("open", "post");
    expect(refused.status).toBe(503);
    expect((await refused.json()).error).toStartWith("the draft does not load, nothing was written: drafts/open/meta.yaml");
    expect((await decide("partial", "pursue")).status).toBe(200);
    await stream.next(); // the decision
    writeDraft(root, "open", { n: 1 });
    await stream.next();
    const back = await (await fetch(`http://${own}/api/drafts`)).json();
    expect([back.broken, back.drafts.some((d: { id: string }) => d.id === "open")]).toEqual([{}, true]);
    await stream.close();
  });

  test("follow drafts/ when it is replaced", async () => {
    const { root, own } = serve();
    const stream = await events(own);
    await stream.next();
    renameSync(join(root, "drafts"), join(root, "drafts.away"));
    expect(await stream.next()).toStartWith("broken:");
    renameSync(join(root, "drafts.away"), join(root, "drafts"));
    const back = await stream.next();
    expect(back).not.toStartWith("broken:");
    appendFileSync(join(root, "drafts", "open", "note.md"), "more\n");
    expect(await stream.next()).not.toBe(back);
    await stream.close();
  });

  // done/ comes into being with the first finished post, and an agent's finish moves a draft from drafts/ into it.
  test("follow done/ from when it is made", async () => {
    const { root, own } = serve();
    writeDraft(root, "fixed", { n: 7, posted: "https://github.com/o/r/issues/5", closed: { by: "https://github.com/o/r/pull/6" } });
    const stream = await events(own);
    await stream.next();
    finish(root, openDecisions(root), "fixed", "Fixed.");
    let rev = await stream.next();
    for (;;) {
      const payload = await (await fetch(`http://${own}/api/drafts`)).json();
      if (payload.rev === rev && payload.drafts.find((d: { id: string }) => d.id === "fixed")?.summary) break;
      rev = await stream.next(); // the folder left before the file came
    }
    writeFileSync(join(root, "done", "fixed.yaml"), readFileSync(join(root, "done", "fixed.yaml"), "utf8").replace("Fixed.", "Otherwise."));
    expect(await stream.next()).not.toBe(rev);
    await stream.close();
  });

  // `bun run finish` holds the decisions database while it reads the decision and moves the draft. A decision the page
  // sends meanwhile waits for it, then finds the draft finished: it is refused, not written where it no longer counts.
  test("a decision sent while the draft is being finished waits, and is refused once it is", async () => {
    const { root, own } = serve();
    const post = (decision: string) =>
      fetch(`http://${own}/api/decide`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: "partial", decision }),
      });
    expect((await post("accept")).status).toBe(200);
    // Another process takes the lock, then moves the draft as finish does while the page's decision waits.
    const holder = Bun.spawn(
      [
        process.execPath,
        "-e",
        `const { Database } = require("bun:sqlite");
        const { renameSync, mkdirSync, writeFileSync } = require("node:fs");
        const db = new Database(${JSON.stringify(join(root, "state", "decisions.sqlite"))});
        db.run("BEGIN IMMEDIATE");
        console.log("locked");
        Bun.sleepSync(500);
        mkdirSync(${JSON.stringify(join(root, "done"))});
        renameSync(${JSON.stringify(join(root, "drafts", "partial"))}, ${JSON.stringify(join(root, "state", "away"))});
        writeFileSync(${JSON.stringify(join(root, "done", "partial.yaml"))}, 'n: 4\\nkind: "issue"\\nrepo: "o/r"\\ntitle: "T"\\nposted: "https://github.com/o/r/issues/2"\\nclosed:\\n  by: "https://github.com/o/r/pull/3"\\n  remaining: "The docs"\\nsummary: "Left unchanged."\\n');
        db.run("COMMIT");`,
      ],
      { stdout: "pipe" },
    );
    const reader = holder.stdout.pipeThrough(new TextDecoderStream()).getReader();
    expect((await reader.read()).value).toContain("locked");
    const r = await post("pursue");
    expect([r.status, ((await r.json()) as { error: string }).error]).toEqual([400, "partial is finished: it has nothing to decide"]);
    expect(await holder.exited).toBe(0);
  });

  test("a screenshot name with a broken %-escape is not found, not a crash", async () => {
    const { port } = serve();
    expect((await fetch(`http://127.0.0.1:${port}/screenshots/%E0%A4%A`)).status).toBe(404);
  });

  test("decide answers a missing draft, bad JSON and a conflict", async () => {
    const { own } = serve();
    const post = (body: string) =>
      fetch(`http://${own}/api/decide`, { method: "POST", headers: { "Content-Type": "application/json" }, body });
    expect((await post(JSON.stringify({ id: "missing", decision: "post" }))).status).toBe(400);
    expect((await post("{")).status).toBe(400);
    expect((await post(JSON.stringify({ id: "open", decision: "post", expect: { version: "abc" } }))).status).toBe(409);
    // An object whose toString is not a function throws when a message interpolates it.
    expect((await post(JSON.stringify({ id: { toString: null }, decision: "post" }))).status).toBe(400);
    expect((await post(JSON.stringify({ id: "open", decision: { toString: null } }))).status).toBe(400);
    expect((await post(JSON.stringify({ id: "open", decision: "post", expect: null }))).status).toBe(400);
  });
});

test("stop ends the pending announcement with the database", async () => {
  const { own, s } = serve();
  await fetch(`http://${own}/api/decide`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: "open", decision: "post", expect: await reviewed(own) }),
  });
  s.stop();
  await Bun.sleep(100); // past the 50 ms debounce: an announcement left armed would read the closed database
});

describe("drafts", () => {
  test.each([
    ["an unknown field", (root: string) => writeDraft(root, "extra", { n: 9, colour: "red" }), "unknown field colour"],
    ["a missing text", (root: string) => writeDraft(root, "short", { n: 9 }, { "body.md": "Body" } as never), "missing note.md"],
    ["an empty text", (root: string) => writeDraft(root, "blank", { n: 9 }, { "body.md": "Body", "note.md": "  " }), "note.md is empty"],
    ["a taken number", (root: string) => writeDraft(root, "twin", { n: 1 }), "n 1 is taken"],
    [
      "a comment with no parent",
      (root: string) => writeDraft(root, "reply", { n: 9, kind: "comment" }),
      "a draft of kind comment needs parent_number",
    ],
    [
      "a comment with a title of its own",
      (root: string) => writeDraft(root, "reply", { n: 9, kind: "comment", parent_number: 1, parent_title: "Bug", title: "Own title" }),
      "a comment has no title: it is titled by parent_title",
    ],
    [
      "an issue with no title",
      (root: string) => writeDraft(root, "untitled", { n: 9, title: undefined }),
      "a draft of kind issue needs title",
    ],
    ["a folder that is not an id", (root: string) => writeDraft(root, "Bad_Id", { n: 9 }), "drafts/Bad_Id: a draft's folder is its id"],
    [
      "an empty meta.yaml",
      (root: string) => writeFileSync(join(root, "drafts", "open", "meta.yaml"), ""),
      "drafts/open/meta.yaml: should map field names",
    ],
    [
      "a meta.yaml that is a list",
      (root: string) => writeFileSync(join(root, "drafts", "open", "meta.yaml"), "- n\n"),
      "drafts/open/meta.yaml: should map field names",
    ],
    [
      "a kind named like an Object method",
      (root: string) => writeDraft(root, "odd", { n: 9, kind: "constructor" }),
      "drafts/odd/meta.yaml: kind should be",
    ],
    ["a field named like an Object method", (root: string) => writeDraft(root, "odd", { n: 9, toString: "x" }), "unknown field toString"],
    [
      "an unquoted # in a value",
      (root: string) => writeFileSync(join(root, "drafts", "open", "meta.yaml"), "n: 1\nkind: issue\nrepo: o/r\ntitle: Comment on #42\n"),
      "line 4: a comment; meta.yaml holds plain values only",
    ],
    ...(
      [
        ["a comment line", "# why this draft\n", "drafts/open/meta.yaml: a comment;"],
        ["a tag", "category: !123\n", "a tag"],
        ["an anchor", "category: &c Q\n", "line 5: an anchor"],
        ["an alias", "labels: [*c]\n", "line 5: an alias"],
        ["a repeated key", "title: y\n", "Map keys must be unique"],
        ["a number past float precision", "parent_number: 9007199254740993\n", "line 5: a number that reads as 9007199254740992"],
        ["a fraction that rounds to an integer", "parent_number: 1.0000000000000001\n", "a number that reads as 1"],
      ] as const
    ).map(
      ([name, extra, message]) =>
        [
          name,
          (root: string) => writeFileSync(join(root, "drafts", "open", "meta.yaml"), `n: 1\nkind: issue\nrepo: o/r\ntitle: x\n${extra}`),
          message,
        ] as const,
    ),
    [
      "a kind that is a mapping",
      (root: string) => writeDraft(root, "odd", { n: 9, kind: { toString: "x" } }),
      "drafts/odd/meta.yaml: kind should be",
    ],
    [
      "a forge that is a mapping",
      (root: string) => writeDraft(root, "odd", { n: 9, forge: { toString: "x" } }),
      "drafts/odd/meta.yaml: forge should be",
    ],
    [
      "a screenshot path outside screenshots/",
      (root: string) => writeDraft(root, "odd", { n: 9, screenshots: [{ file: "screenshots/bad\u0000.png", caption: "x" }] }),
      "drafts/odd/meta.yaml: screenshots should be",
    ],
    [
      "a closing address without its scheme",
      (root: string) =>
        writeDraft(root, "odd", { n: 9, posted: "https://github.com/o/r/issues/9", closed: { by: "github.com/o/r/pull/3" } }),
      "drafts/odd/meta.yaml: closed should be",
    ],
    [
      "a kind its forge does not take",
      (root: string) => writeDraft(root, "gnome", { n: 9, forge: "gitlab.gnome.org", kind: "discussion", category: "Q" }),
      "drafts/gnome/meta.yaml: on gitlab.gnome.org a draft is issue or comment",
    ],
    [
      "a follow-up that is no draft",
      (root: string) =>
        writeDraft(root, "partial", {
          n: 4,
          posted: "https://github.com/o/r/issues/2",
          closed: { by: "https://github.com/o/r/pull/3", remaining: "The docs", followup: "missing" },
        }),
      "drafts/partial/meta.yaml: closed.followup should name another draft, not missing",
    ],
    [
      "a follow-up with nothing remaining",
      (root: string) =>
        writeDraft(root, "partial", {
          n: 4,
          posted: "https://github.com/o/r/issues/2",
          closed: { by: "https://github.com/o/r/pull/3", followup: "open" },
        }),
      "closed.followup takes on closed.remaining, which is missing",
    ],
    [
      "a file beside the draft folders",
      (root: string) => writeFileSync(join(root, "drafts", "README.md"), "x"),
      "drafts/README.md: drafts/ holds only draft folders",
    ],
  ])("fail on %s", (_, write, message) => {
    const root = fixture();
    expect(loadDrafts(root)).toHaveLength(4);
    write(root);
    expect(() => loadDrafts(root)).toThrow(message);
  });

  // An agent writes a draft a file at a time; the others load meanwhile, and the build still refuses the set.
  test.each([
    ["a missing text", (root: string) => writeDraft(root, "short", { n: 9 }, { "body.md": "Body" } as never)],
    // A read that fails (EISDIR here; ENOENT for a folder renamed mid-read) keeps out that draft alone.
    [
      "a file that cannot be read",
      (root: string) => {
        writeDraft(root, "odd", { n: 9 });
        rmSync(join(root, "drafts", "odd", "meta.yaml"));
        mkdirSync(join(root, "drafts", "odd", "meta.yaml"));
      },
    ],
    // One that does not load takes no number from one that does: `aaa` sorts before `open`, which has n 1.
    [
      "a taken number on a draft that does not load",
      (root: string) => writeDraft(root, "aaa", { n: 1 }, { "body.md": "Body", "note.md": " " }),
    ],
    // A follow-up that names no draft is found after the numbers are counted, and the number goes back all the same.
    [
      "a taken number on a draft whose follow-up names no draft",
      (root: string) =>
        writeDraft(root, "aaa", {
          n: 1,
          posted: "https://github.com/o/r/issues/5",
          closed: { by: "https://github.com/o/r/pull/6", remaining: "The docs", followup: "nowhere" },
        }),
    ],
  ])("%s keeps out that draft alone", (_, write) => {
    const root = fixture();
    write(root);
    const { drafts, broken } = loadReadable(root);
    expect(drafts.map((d) => d.id)).toEqual(["open", "sent", "gone", "partial"]);
    expect(broken.size).toBe(1);
    expect(() => loadDrafts(root)).toThrow();
  });
});

test("a screenshot is a file, not a folder", () => {
  const root = fixture();
  mkdirSync(join(root, "screenshots", "folder.png"), { recursive: true });
  writeFileSync(join(root, "screenshots", "shot.png"), "");
  const shot = (file: string) => ({ file, caption: "x" });
  const draft = { ...(loadDrafts(root)[0] as Post), screenshots: [shot("screenshots/shot.png"), shot("screenshots/folder.png")] };
  expect(checkScreenshots(root, [draft])).toEqual([`open: missing screenshot screenshots/folder.png`]);
  // one a finished post left behind
  writeFileSync(join(root, "screenshots", "left.png"), "");
  expect(checkScreenshots(root, [draft])).toEqual([
    `open: missing screenshot screenshots/folder.png`,
    "screenshots/left.png is shown by no draft: remove it",
  ]);
});

test("with idleStop, stop once no page has held the event stream for that long", async () => {
  const s = startServer({ root: fixture(), port: 0, idleStop: 200 });
  running.push(s.stop);
  const own = `127.0.0.1:${s.server.port}`;
  const up = () =>
    fetch(`http://${own}/api/rev`).then(
      () => true,
      () => false,
    );
  const stream = await events(own);
  await stream.next();
  await Bun.sleep(400);
  expect(await up()).toBe(true); // a page is open
  await stream.close();
  await Bun.sleep(400);
  expect(await up()).toBe(false);
});

test("handoff starts the receiver for the drafts the page showed, one at a time, and every tab learns it", async () => {
  const { root, own } = serve();
  const hits: unknown[] = [];
  const gate = Promise.withResolvers<void>();
  const hook = Bun.serve({ port: 0, fetch: async (req) => (hits.push(await req.json()), await gate.promise, new Response("ok")) });
  running.push(() => hook.stop(true));
  const post = (path: string, body: object) =>
    fetch(`http://${own}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const state = async () => (await (await fetch(`http://${own}/api/drafts`)).json()) as { rev: string; handoff: Handoff };
  expect((await post("/api/handoff", { ids: [], after: null })).status).toBe(400); // nothing marked to post
  await post("/api/decide", { id: "open", decision: "post", expect: await reviewed(own) });
  expect((await post("/api/handoff", { ids: ["open"], after: null })).status).toBe(409); // no webhook set up
  writeFileSync(join(root, "state", "agent-webhook"), `${hook.url.href}\n`);
  expect((await post("/api/handoff", { ids: ["sent"], after: null })).status).toBe(409); // another tab changed the set
  expect((await post("/api/handoff", { ids: ["open"] })).status).toBe(400); // no `after`
  const before = await state();
  const first = post("/api/handoff", { ids: ["open"], after: null });
  while (!hits.length) await Bun.sleep(5);
  expect((await state()).handoff.last?.outcome).toBe("sending"); // every tab sees it on its way
  expect((await post("/api/handoff", { ids: ["open"], after: null })).status).toBe(409); // a second press meanwhile
  const peer = startServer({ root, port: 0 });
  running.push(peer.stop);
  const peerState = (await (await fetch(new URL("/api/drafts", peer.server.url))).json()) as Payload;
  expect(peerState.handoff.last?.outcome).toBe("sending");
  expect(
    (
      await fetch(new URL("/api/handoff", peer.server.url), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: ["open"], after: peerState.handoff.last!.at }),
      })
    ).status,
  ).toBe(409);
  gate.resolve();
  expect((await first).status).toBe(200);
  expect(hits).toEqual([{ ids: ["open"] }]);
  const after = await state();
  expect(after.handoff.last).toMatchObject({ ids: ["open"], outcome: "started" });
  expect(after.rev).not.toBe(before.rev);
  // A press made before that handoff landed is refused; one that has seen it starts the run again.
  expect((await post("/api/handoff", { ids: ["open"], after: null })).status).toBe(409);
  expect((await post("/api/handoff", { ids: ["open"], after: after.handoff.last!.at })).status).toBe(200);
  expect(hits).toHaveLength(2);
});

test("handoff takes the drafts to post and to pursue, as long as the decision is in force", async () => {
  const { root, own } = serve();
  const hits: unknown[] = [];
  const hook = Bun.serve({ port: 0, fetch: async (req) => (hits.push(await req.json()), new Response("ok")) });
  running.push(() => hook.stop(true));
  writeFileSync(join(root, "state", "agent-webhook"), `${hook.url.href}\n`);
  const post = (path: string, body: object) =>
    fetch(`http://${own}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  for (const [id, decision] of [
    ["open", "post"],
    ["partial", "pursue"],
    ["gone", "accept"],
  ])
    expect((await post("/api/decide", { id, decision, expect: await reviewed(own, id) })).status).toBe(200);
  expect((await post("/api/decide", { id: "partial", decision: "post" })).status).toBe(400); // not offered once posted
  expect((await post("/api/handoff", { ids: ["open", "partial"], after: null })).status).toBe(200);
  expect(hits).toEqual([{ ids: ["open", "partial"] }]);
  // The agent took on what was left: the decision is spent, and the draft has nothing more to decide.
  writeDraft(root, "partial", {
    n: 4,
    posted: "https://github.com/o/r/issues/2",
    closed: { by: "https://github.com/o/r/pull/3", remaining: "The docs", followup: "open" },
  });
  const { drafts, handoff } = (await (await fetch(`http://${own}/api/drafts`)).json()) as Payload;
  const partial = drafts.find((d) => d.id === "partial")!;
  expect(partial).toMatchObject({ stage: "done", choices: [], decision: null });
  expect(drafts.find((d) => d.id === "gone")).toMatchObject({ stage: "archived", decision: "accept" });
  expect((await post("/api/decide", { id: "partial", note: "x" })).status).toBe(400);
  expect((await post("/api/handoff", { ids: ["open"], after: handoff.last!.at })).status).toBe(200);
  expect(hits.at(-1)).toEqual({ ids: ["open"] });
});

test("a handoff without an answer is unknown, also after a restart cut it off", async () => {
  const root = fixture();
  const s = startServer({ root, port: 0 });
  running.push(s.stop);
  const own = `127.0.0.1:${s.server.port}`;
  await fetch(`http://${own}/api/decide`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: "open", decision: "post", expect: await reviewed(own) }),
  });
  writeFileSync(join(root, "state", "agent-webhook"), "http://127.0.0.1:9/\n"); // nothing listens: the request fails
  const r = await fetch(`http://${own}/api/handoff`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids: ["open"], after: null }),
  });
  expect(r.status).toBe(502);
  expect(await r.json()).toMatchObject({ outcome: "unknown" });
  s.stop();
  writeFileSync(
    join(root, "state", "handoff.json"),
    JSON.stringify({ pid: 2147483647, at: new Date().toISOString(), ids: ["open"], outcome: "sending" }),
  );
  const restarted = startServer({ root, port: 0 });
  running.push(restarted.stop);
  const shown = (await (await fetch(new URL("/api/drafts", restarted.server.url))).json()) as Payload;
  expect(shown.handoff.last?.outcome).toBe("unknown");
});

test("damaged handoff state opens with an unknown outcome", async () => {
  const root = fixture();
  mkdirSync(join(root, "state"));
  writeFileSync(join(root, "state/handoff.json"), "{");
  const s = startServer({ root, port: 0 });
  running.push(s.stop);
  expect((await (await fetch(new URL("/api/drafts", s.server.url))).json()).handoff.last).toMatchObject({
    outcome: "unknown",
    error: expect.any(String),
  });
});

test("screenshots serve passive image types with restrictive headers", async () => {
  const { root, own } = serve();
  writeScreenshot(root, "image.png");
  for (const ext of ["svg", "html", "png"]) {
    if (ext !== "png") writeFileSync(join(root, "screenshots", "image." + ext), "fixture");
    const r = await fetch(`http://${own}/screenshots/image.${ext}`);
    if (ext === "png") {
      expect(await r.bytes()).toEqual(new Uint8Array(readFileSync(join(root, "screenshots/image.png"))));
      expect(r.status).toBe(200);
      expect(r.headers.get("content-type")).toContain("image/png");
      expect(r.headers.get("x-content-type-options")).toBe("nosniff");
      expect(r.headers.get("content-security-policy")).toBe("default-src 'none'; img-src 'self'; sandbox");
    } else expect(r.status).toBe(415);
  }
});

test("a slow handoff outlives both idle deadlines and then the server stops", async () => {
  const root = fixture(),
    s = startServer({ root, port: 0, idleTimeout: 1, idleStop: 250 });
  running.push(s.stop);
  const own = s.server.url.host;
  const stream = await events(own);
  const entered = Promise.withResolvers<void>(),
    gate = Promise.withResolvers<void>();
  const hook = Bun.serve({
    port: 0,
    fetch: async () => {
      entered.resolve();
      await gate.promise;
      return new Response("ok");
    },
  });
  running.push(() => hook.stop(true));
  writeFileSync(join(root, "state/agent-webhook"), hook.url.href);
  const post = (path: string, body: object) =>
    fetch(new URL(path, s.server.url), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  expect((await post("/api/decide", { id: "open", decision: "revise" })).status).toBe(200);
  const result = post("/api/handoff", { ids: ["open"], after: null });
  await entered.promise;
  await stream.close();
  await Bun.sleep(1550);
  gate.resolve();
  const response = await result;
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ outcome: "started" });
  await Bun.sleep(400);
  expect(
    await fetch(`http://${own}/api/rev`).then(
      () => true,
      () => false,
    ),
  ).toBe(false);
});

test("webhook creation and removal announce readiness on an open stream", async () => {
  const { root, own } = serve(),
    stream = await events(own);
  await stream.next();
  for (const ready of [true, false]) {
    const file = join(root, "state/agent-webhook");
    if (ready) writeFileSync(file, "https://example.org");
    else rmSync(file);
    const rev = await stream.next();
    const payload = (await (await fetch(`http://${own}/api/drafts`)).json()) as Payload;
    expect(payload.rev).toBe(rev);
    expect(payload.handoff.ready).toBe(ready);
  }
  await stream.close();
});

test("review document carries framing policy", async () => {
  const { own } = serve();
  const response = await fetch("http://" + own + "/");
  expect(response.status).toBe(200);
  expect(response.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
  expect(response.headers.get("x-frame-options")).toBe("DENY");
  expect(await response.text()).toContain("Upstream drafts");
});

function requestJson(own: string, path: string, body: object) {
  return fetch("http://" + own + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
}

test.each([302, 303])("handoff refuses HTTP %d without following it", async (status) => {
  const { own, root } = serve();
  const methods: string[] = [];
  const receiver = Bun.serve({
    port: 0,
    fetch(req) {
      methods.push(req.method);
      return req.method === "POST" ? new Response(null, { status, headers: { Location: "/ok" } }) : new Response("ok");
    },
  });
  running.push(() => receiver.stop(true));
  writeFileSync(join(root, "state/agent-webhook"), receiver.url.href);
  await requestJson(own, "/api/decide", { id: "open", decision: "revise" });
  const r = await requestJson(own, "/api/handoff", { ids: ["open"], after: null });
  expect(r.status).toBe(502);
  expect(await r.json()).toMatchObject({ outcome: "refused", error: "the webhook redirected HTTP " + status });
  expect(methods).toEqual(["POST"]);
});

test.each(["replace", "delete"])("%s screenshot invalidates page, CLI and handoff approval", async (action) => {
  const { own, root } = serve();
  writeScreenshot(root, "sample.png");
  writeDraft(root, "open", { n: 1, screenshots: [{ file: "screenshots/sample.png", caption: "Sample" }] });
  const sig = await reviewed(own);
  expect((await requestJson(own, "/api/decide", { id: "open", decision: "post", expect: sig })).status).toBe(200);
  const stream = await events(own);
  const state = async () => (await (await fetch("http://" + own + "/api/drafts")).json()) as Payload;
  const before = await state();
  while ((await stream.next()) !== before.rev) {}
  const file = join(root, "screenshots/sample.png");
  const shot = before.drafts.find((d) => d.id === "open")!.screenshots[0]!;
  const url = `http://${own}/${shot.file}?v=${shot.digest}`;
  expect(await (await fetch(url)).bytes()).toEqual(new Uint8Array(readFileSync(file)));
  if (action === "delete") rmSync(file);
  else writeFileSync(file, await new Bun.Image(readFileSync(file)).resize(2, 2).png().bytes());
  const rev = await stream.next();
  const after = await state();
  expect(after.rev).toBe(rev);
  expect(after.drafts.find((d) => d.id === "open")).toMatchObject({ decision: null });
  expect(await reviewed(own)).not.toEqual(sig);
  if (action === "delete") {
    // An older server could approve the missing attachment with its current signature.
    const store = openDecisions(root);
    store.db.run("UPDATE choice SET sig=? WHERE id='open'", [(await reviewed(own)).sig]);
    store.db.close();
  }
  cpSync(join(import.meta.dir, "../src"), join(root, "src"), { recursive: true });
  symlinkSync(join(import.meta.dir, "../node_modules"), join(root, "node_modules"));
  const cli = Bun.spawn([process.execPath, join(root, "src/decisions-cli.ts")], { stdout: "pipe" });
  expect(JSON.parse(await new Response(cli.stdout).text())).not.toHaveProperty("open");
  expect(await cli.exited).toBe(0);
  expect((await requestJson(own, "/api/handoff", { ids: ["open"], after: null })).status).toBe(400);
  const post = (expectSig: { sig: string }) => requestJson(own, "/api/decide", { id: "open", decision: "post", expect: expectSig });
  if (action === "delete") {
    const refused = await post(await reviewed(own));
    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({ error: "screenshot is missing" });
  } else {
    const stale = await fetch(url);
    expect(stale.status).toBe(409);
    expect(stale.headers.get("cache-control")).toBe("no-store");
    expect((await post(sig)).status).toBe(409);
    expect((await post(await reviewed(own))).status).toBe(200);
  }
  await stream.close();
});

test("two server processes race for one claim and a survivor announces expiry after the winner dies", async () => {
  const root = fixture();
  const store = openDecisions(root);
  store.decide(loadDrafts(root)[0]!, { decision: "revise" });
  const gate = Promise.withResolvers<void>();
  let hits = 0;
  const hook = Bun.serve({
    port: 0,
    async fetch() {
      if (++hits > 1) gate.resolve();
      await gate.promise;
      return new Response("ok");
    },
  });
  writeFileSync(join(root, "state/agent-webhook"), hook.url.href);
  const children = Array.from({ length: 2 }, () =>
    Bun.spawn(
      [
        process.execPath,
        "-e",
        'import {startServer} from "./src/server.ts"; console.log(startServer({root:process.env.TEST_ROOT,port:0,leaseMs:1000}).server.url.host);',
      ],
      { cwd: join(import.meta.dir, ".."), env: { ...process.env, TEST_ROOT: root }, stdout: "pipe", stderr: "inherit" },
    ),
  );
  try {
    const hosts = await Promise.all(
      children.map(async (child) => new TextDecoder().decode((await child.stdout.getReader().read()).value).trim()),
    );
    const streams = await Promise.all(hosts.map(events));
    await Promise.all(streams.map((stream) => stream.next()));
    // Both workers reach the database before either can commit its claim.
    store.db.run("BEGIN IMMEDIATE");
    const attempts = hosts.map((host) =>
      requestJson(host, "/api/handoff", { ids: ["open"], after: null }).then(
        (r) => r.status,
        () => 0,
      ),
    );
    await Bun.sleep(150);
    store.db.run("COMMIT");
    const loser = await Promise.race(attempts.map(async (p, i) => ({ status: await p, i })));
    expect(loser.status).toBe(409);
    const peer = hosts[loser.i]!,
      stream = streams[loser.i]!;
    const state = async () => (await (await fetch("http://" + peer + "/api/drafts")).json()) as Payload;
    const sending = await state();
    expect(sending.handoff.last?.outcome).toBe("sending");
    while ((await stream.next()) !== sending.rev) {}
    children[1 - loser.i]!.kill("SIGKILL");
    await children[1 - loser.i]!.exited;
    const expired = await stream.next();
    expect(await state()).toMatchObject({ rev: expired, handoff: { last: { outcome: "unknown" } } });
    expect(hits).toBe(1);
    await stream.close();
  } finally {
    for (const child of children) child.kill();
    await Promise.all(children.map((c) => c.exited));
    gate.resolve();
    hook.stop(true);
    store.db.close();
  }
}, 10000);

test.each(["expiry", "shutdown"])("a pending handoff is unknown after %s", async (mode) => {
  const { root, s, own } = serve();
  const received = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const hook = Bun.serve({
    port: 0,
    async fetch() {
      received.resolve();
      await release.promise;
      return new Response("ok");
    },
  });
  const store = openDecisions(root);
  try {
    writeFileSync(join(root, "state/agent-webhook"), hook.url.href);
    store.decide(loadDrafts(root)[0]!, { decision: "revise" });
    const result = requestJson(own, "/api/handoff", { ids: ["open"], after: null }).catch(() => null);
    await received.promise;
    if (mode === "expiry") {
      store.db.run("UPDATE handoff SET expires_at=0");
      release.resolve();
      expect(await (await result)?.json()).toMatchObject({ outcome: "unknown" });
      expect(store.db.query("SELECT outcome FROM handoff").get()).toEqual({ outcome: "sending" });
      expect(await (await fetch(`http://${own}/api/drafts`)).json()).toMatchObject({ handoff: { last: { outcome: "unknown" } } });
    } else {
      await s.stop();
      expect(store.db.query("SELECT outcome FROM handoff").get()).toEqual({ outcome: "unknown" });
      await result;
    }
  } finally {
    release.resolve();
    hook.stop(true);
    store.db.close();
  }
});
