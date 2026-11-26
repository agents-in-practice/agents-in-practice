// `bun run serve`: the review page on http://127.0.0.1:8766/. Agents write drafts/; this server is the only writer of
// the user's choices. It watches drafts/ and the decisions database and tells open pages each new revision over
// server-sent events, so a page takes changes in place.
import { workspace } from "./workspace.ts";
import { rmSync, watch } from "node:fs";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";
import { isRasterImage, screenshotDigest } from "./images.ts";
import { ACTED, effective } from "./choices.ts";
import { openDecisions, Conflict, Refused, Unloadable, type Changes, type Expect } from "./decisions.ts";
import { DraftsError, loadReadable } from "./draft.ts";
import { BadFinding, createFinding } from "./finding.ts";
import { claimHandoff, deliver, handoffState } from "./handoff.ts";
import type { Draft, Handoff, Payload } from "./types.ts";
import { view } from "./view.ts";

const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "no-store" } });

const bundle = await Bun.build({ entrypoints: [join(import.meta.dir, "../page/index.html")], publicPath: "/" });
if (!bundle.success) throw new AggregateError(bundle.logs, "Review page build failed");
const pageRoutes: Record<string, Response> = Object.fromEntries(
  bundle.outputs.map((asset) => {
    const html = asset.type.startsWith("text/html");
    const headers = new Headers({ "Content-Type": asset.type });
    if (html) {
      headers.set("Content-Security-Policy", "frame-ancestors 'none'");
      headers.set("X-Frame-Options", "DENY");
    }
    return [html ? "/" : "/" + basename(asset.path), new Response(asset, { headers })];
  }),
);

// `pagePort`: the port the browser opens the page at, when that is not `port` (a proxy in front).
// `idleStop`: stop once no page has been open for this many milliseconds; every open page holds an event stream,
// one tab of a browser for all its tabs.
// `tailnetNames`: this machine's names in the user's tailnet, where `tailscale serve` passes the page on over HTTPS.
export function startServer(options: {
  root: string;
  port?: number;
  pagePort?: number;
  idleStop?: number;
  idleTimeout?: number;
  leaseMs?: number;
  handoffTimeoutMs?: number;
  dbFile?: string;
  allowTailscale?: boolean;
  tailnetNames?: () => Promise<string[]>;
}) {
  const { root, port = 8766, pagePort, idleStop, tailnetNames = tailscaleNames } = options;
  const decisions = openDecisions(root, options.dbFile);
  // Every server for this checkout claims handoffs under the same database lock.
  const coordinator = options.dbFile ? openDecisions(root) : decisions;
  let cache: { key: string; payload: Payload } | null = null;

  // The drafts as of now, with the revision that names them and the choices; reread when either changed.
  let handing: Promise<NonNullable<Handoff["last"]>> | null = null;
  const shutdown = new AbortController();
  const owner = crypto.randomUUID();
  const timeout = options.handoffTimeoutMs ?? 20_000;
  const leaseMs = options.leaseMs ?? timeout + 5_000;
  let expiry: Timer | undefined;
  let deadline = 0;
  function handoffNow() {
    let next = 0;
    const state = handoffState(root, coordinator.db, (token, expires) => {
      if (token !== owner) next = expires;
    });
    if (next !== deadline) {
      clearTimeout(expiry);
      deadline = next;
      if (next) expiry = setTimeout(() => announce(), Math.max(0, next - Date.now() + 20));
    }
    return state;
  }
  function current(): Payload {
    const { drafts, broken } = loadReadable(root);
    const handoff = handoffNow();
    const rev = stamp(drafts, broken, handoff);
    if (cache?.key !== rev) {
      const choices = decisions.all();
      cache = {
        key: rev,
        payload: {
          rev,
          drafts: drafts.map((d) => view(d, choices.get(d.id))),
          broken: Object.fromEntries(
            [...broken].map(([id, problems]) => {
              const c = choices.get(id);
              return [
                id,
                {
                  problems,
                  decision: c?.decision === "post" ? null : (c?.decision ?? null),
                  decision_note: c?.note ?? null,
                  decided_at: c?.at ?? null,
                  version: c?.version ?? null,
                },
              ];
            }),
          ),
          handoff,
        },
      };
    }
    return cache.payload;
  }
  const stamp = (drafts: Draft[], broken: Map<string, string[]>, handoff: Handoff) =>
    `${Bun.hash(JSON.stringify([drafts, [...broken], handoff])).toString(36)}.${decisions.seq()}`;
  // The revision alone, cheap enough for every file event: the drafts' and handoff's bytes plus the last decision's number.
  function revision(): string {
    try {
      const { drafts, broken } = loadReadable(root);
      return stamp(drafts, broken, handoffNow());
    } catch (err) {
      if (!(err instanceof DraftsError)) throw err;
      return `broken:${err.message}`; // drafts/ changed while read: the page is told, and asks again
    }
  }

  // Any web page the browser has open may send requests here. Only this server's own page may write: a write must be
  // JSON (a page from elsewhere cannot send that without a preflight this server never answers) and name this
  // server as its origin; and every request must name this server as its host, so a page whose domain resolves to
  // 127.0.0.1 cannot read or write either. The host is 127.0.0.1 or, for the user's other devices, one of this
  // machine's tailnet names, which no page outside the tailnet can take.
  // The names last found; asked again whenever a host is not among them, one lookup at a time for all requests.
  let tailnet: string[] = [];
  let asking: Promise<string[]> | undefined;
  async function inTailnet(host: string): Promise<boolean> {
    if (tailnet.includes(host)) return true;
    asking ??= tailnetNames()
      .then(
        (names) => (tailnet = names),
        (err) => (console.error(`tailnet names unknown, kept ${JSON.stringify(tailnet)}: ${err}`), tailnet),
      )
      .finally(() => (asking = undefined));
    return (await asking).includes(host);
  }
  async function foreign(req: Request): Promise<boolean> {
    const own = pagePort ?? server.port;
    const hostHeader = req.headers.get("host") ?? "";
    // One origin per device: tabs on another (localhost) would share no locks or storage with these, and so not see
    // their unsaved comments; the page moves itself there.
    const local = hostHeader === `127.0.0.1:${own}` || hostHeader === `localhost:${own}`;
    if (!local && (!options.allowTailscale || !(await inTailnet(hostHeader.replace(/:\d+$/, ""))))) return true;
    if (req.method !== "POST") return false;
    const origin = req.headers.get("origin"); // browsers always send it with a POST; other clients cannot be lured
    return (
      (origin !== null && origin !== `${local ? "http" : "https"}://${hostHeader}`) ||
      req.headers.get("content-type")?.split(";")[0]?.trim() !== "application/json"
    );
  }
  const guard =
    <R extends Request>(handler: (req: R) => Response | Promise<Response>) =>
    async (req: R) =>
      (await foreign(req)) ? json({ error: "not this server's page" }, 403) : handler(req);

  const listeners = new Set<ReadableStreamDefaultController<string>>();
  let stopped = false;
  let idle: Timer | undefined;
  const watchIdle = () => {
    clearTimeout(idle);
    if (!stopped && !handing && idleStop !== undefined && !listeners.size) idle = setTimeout(stop, idleStop);
  };
  let lastRev = revision();
  let timer: Timer | undefined;
  const announce = () => {
    if (stopped) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      const rev = revision();
      if (rev === lastRev) return;
      lastRev = rev;
      for (const c of listeners) c.enqueue(`data: ${rev}\n\n`);
    }, 50);
  };
  // A checkout that removes and restores drafts/ or done/ ends a watch on it without a word, so the root's watch starts
  // a new one.
  const watchDir = (name: string) => {
    try {
      return watch(join(root, name), { recursive: true }, announce);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      return null; // not there now (no drafts/: the pages are told it is broken); the root's watch sees it come
    }
  };
  const dirs = new Map(["drafts", "done", "screenshots"].map((name) => [name, watchDir(name)]));
  const watchers = [
    watch(root, (_, name) => {
      if (!name || !dirs.has(name)) return;
      dirs.get(name)?.close();
      dirs.set(name, watchDir(name));
      announce();
    }),
    ...[...new Set([decisions, coordinator].map((store) => join(store.db.filename, "..")))].map((dir) => watch(dir, announce)),
  ];

  const server = Bun.serve({
    idleTimeout: options.idleTimeout,
    hostname: "127.0.0.1",
    port,
    // A page-source change must not reset an open review.
    development: { hmr: false },
    routes: {
      ...pageRoutes,
      "/api/rev": guard(() => json({ rev: revision() })),
      "/api/drafts": guard(() => {
        try {
          return json(current());
        } catch (err) {
          return json({ error: err instanceof DraftsError ? err.message : String(err) }, 500);
        }
      }),
      "/api/events": guard((req) => {
        server.timeout(req, 0);
        let mine: ReadableStreamDefaultController<string>;
        return new Response(
          new ReadableStream<string>({
            start(c) {
              mine = c;
              listeners.add(c);
              watchIdle();
              c.enqueue(`retry: 1000\ndata: ${lastRev}\n\n`);
            },
            cancel() {
              listeners.delete(mine);
              watchIdle();
            },
          }),
          { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-store" } },
        );
      }),
      "/api/decide": {
        POST: guard(async (req) => {
          let body: { id?: unknown; expect?: Expect } & Changes;
          try {
            body = (await req.json()) as typeof body;
          } catch {
            return json({ error: "expected JSON" }, 400);
          }
          if (typeof body !== "object" || body === null || Array.isArray(body)) return json({ error: "expected a JSON object" }, 400);
          const { id, expect, ...changes } = body;
          // Read inside the write: a draft finished meanwhile is decided on as finished.
          const draftNow = () => {
            let loaded;
            try {
              loaded = loadReadable(root);
            } catch (err) {
              if (!(err instanceof DraftsError)) throw err;
              throw new Unloadable(`the drafts do not load, nothing was written: ${err.message}`);
            }
            const problems = typeof id === "string" ? loaded.broken.get(id) : undefined;
            if (problems) throw new Unloadable(`the draft does not load, nothing was written: ${problems.join("; ")}`);
            const draft = loaded.drafts.find((d) => d.id === id);
            if (!draft) throw new Refused(`no draft ${JSON.stringify(id)}`);
            return draft;
          };
          try {
            const version = decisions.decide(draftNow, changes, expect);
            announce(); // the page learns the new revision from the stream; the answer must not fail once the write is done
            return json({ version });
          } catch (err) {
            if (err instanceof Unloadable) return json({ error: err.message }, 503);
            if (err instanceof Conflict) return json({ error: err.message }, 409);
            if (err instanceof Refused) return json({ error: err.message }, 400);
            throw err;
          }
        }),
      },
      // A finding the user writes is one they want looked into: it goes to the agent with the next handoff. Written
      // whole or not at all: one whose decision cannot be recorded is taken back.
      "/api/finding": {
        POST: guard(async (req) => {
          const body = (await req.json().catch(() => null)) as { text?: unknown; repo?: unknown } | null;
          if (typeof body?.text !== "string" || typeof body.repo !== "string")
            return json({ error: "expected {text: its first line the title, repo: owner/repo, a URL, a project name or empty}" }, 400);
          let made;
          try {
            made = createFinding(root, decisions, body.text, body.repo);
          } catch (err) {
            if (err instanceof BadFinding) return json({ error: err.message }, 400);
            throw err;
          }
          try {
            const finding = loadReadable(root).drafts.find((d) => d.id === made.id);
            if (!finding) throw new Error(`the finding just written, ${made.id}, does not load`);
            decisions.decide(finding, { decision: "revise" });
          } catch (err) {
            rmSync(join(root, "drafts", made.id), { recursive: true, force: true });
            return json({ error: `nothing was written: ${(err as Error).message}` }, 500);
          } finally {
            announce();
          }
          return json(made);
        }),
      },
      "/api/handoff": {
        // One handoff at a time, and only of the drafts the page showed as marked for the agent: another tab may have
        // changed them.
        POST: guard(async (req) => {
          server.timeout(req, 30);
          const body = (await req.json().catch(() => null)) as { ids?: unknown; after?: unknown } | null;
          const shown = body?.ids,
            after = body?.after;
          if (!Array.isArray(shown) || !shown.every((x) => typeof x === "string") || (after !== null && typeof after !== "string"))
            return json(
              { error: "expected {ids: the drafts the page shows as marked for the agent, after: the last handoff it shows}" },
              400,
            );
          if (stopped) return json({ error: "server is stopping" }, 503);
          const claim = coordinator.db
            .transaction(() => {
              const { last, ready } = handoffNow();
              if (handing || last?.outcome === "sending") return json({ error: "a handoff is already on its way" }, 409);
              // The press answers the last handoff the page showed: one made since (from any tab, or this one's earlier
              // press) means the user has not seen it.
              if ((last?.at ?? null) !== after)
                return json({ error: `the drafts were handed off at ${last?.at ?? "an unknown time"} meanwhile; look again` }, 409);
              let ids: string[];
              try {
                const choices = decisions.all();
                ids = loadReadable(root)
                  .drafts.filter((d) => ACTED.has(effective(d, choices.get(d.id)?.decision, choices.get(d.id)?.sig)))
                  .map((d) => d.id);
              } catch (err) {
                if (!(err instanceof DraftsError)) throw err;
                return json({ error: `the drafts do not load, nothing was handed off: ${err.message}` }, 503);
              }
              if (!ids.length) return json({ error: "no draft is marked for the agent" }, 400);
              if (ids.length !== shown.length || ids.some((id) => !shown.includes(id)))
                return json({ error: "the drafts marked for the agent changed meanwhile; look at them again" }, 409);
              if (!ready) return json({ error: "no webhook in state/agent-webhook" }, 409);
              return claimHandoff(root, coordinator.db, ids, last?.at, owner, leaseMs);
            })
            .immediate();
          if (claim instanceof Response) return claim;
          handing = deliver(claim, timeout, shutdown.signal).then((last) => {
            const settled = coordinator.db
              .transaction(
                () =>
                  coordinator.db.run(
                    "UPDATE handoff SET outcome=?, error=? WHERE id=1 AND owner_token=? AND at=? AND outcome='sending' AND expires_at>?",
                    [last.outcome, last.error ?? null, owner, last.at, Date.now()],
                  ).changes,
              )
              .immediate();
            return settled ? last : { ...last, outcome: "unknown", error: "handoff lease expired before settlement" };
          });
          watchIdle();
          announce();
          try {
            const last = await handing;
            return json(last, last.outcome === "started" ? 200 : 502);
          } finally {
            handing = null;
            watchIdle();
            announce();
          }
        }),
      },
      "/screenshots/:name": guard(async (req: Bun.BunRequest<"/screenshots/:name">) => {
        const name = basename(req.params.name); // Bun decodes a malformed %-escape instead of throwing
        const file = Bun.file(join(root, "screenshots", name));
        if (!(await file.exists())) return json({ error: "no such screenshot" }, 404);
        if (!isRasterImage(name)) return json({ error: "unsupported image type" }, 415);
        const version = new URL(req.url).searchParams.get("v");
        const bytes = version === null ? null : await file.bytes();
        if (bytes && screenshotDigest(bytes) !== version) return json({ error: "screenshot has changed" }, 409);
        return new Response(bytes ?? file, {
          headers: {
            "Content-Type": file.type,
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'none'; img-src 'self'; sandbox",
          },
        });
      }),
    },
    fetch: () => json({ error: "not found" }, 404),
  });

  async function stop() {
    if (stopped) return;
    stopped = true;
    clearTimeout(expiry);
    for (const w of watchers) w.close();
    for (const w of dirs.values()) w?.close();
    clearTimeout(timer);
    clearTimeout(idle);
    for (const c of listeners) c.close();
    listeners.clear();
    shutdown.abort();
    server.stop(true);
    if (handing) await handing;
    if (coordinator !== decisions) coordinator.db.close();
    decisions.db.close();
  }
  watchIdle();
  return { server, stop };
}

// The names `tailscale serve` can serve HTTPS at; none when Tailscale is not running.
async function tailscaleNames(): Promise<string[]> {
  const proc = Bun.spawn(["tailscale", "status", "--self", "--peers=false", "--json"], {
    stderr: "pipe",
    timeout: 5000,
  });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`tailscale status exited ${code}: ${err.trim()}`);
  const status = JSON.parse(out) as { BackendState: string; CertDomains?: string[] | null };
  return status.BackendState === "Running" ? (status.CertDomains ?? []) : [];
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      "allow-tailscale": { type: "boolean", default: false },
      port: { type: "string" },
      "page-port": { type: "string" },
      "idle-stop": { type: "string" },
    },
  });
  const number = (v: string | undefined) => (v === undefined ? undefined : Number(v));
  const seconds = number(values["idle-stop"]);
  const { server } = startServer({
    root: workspace(),
    allowTailscale: values["allow-tailscale"],
    port: number(values.port),
    pagePort: number(values["page-port"]),
    idleStop: seconds === undefined ? undefined : seconds * 1000,
  });
  console.log(`listening on ${server.url.href}`);
}
