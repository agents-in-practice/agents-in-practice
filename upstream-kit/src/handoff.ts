import type { Database } from "bun:sqlite";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Handoff } from "./types.ts";

// A webhook URL can authorize work, so keep it in the private state directory.
const URL_FILE = "agent-webhook";
const LAST_FILE = "handoff.json";
type Last = NonNullable<Handoff["last"]>;

function legacyState(root: string): Handoff {
  const last = join(root, "state", LAST_FILE);
  const ready = existsSync(join(root, "state", URL_FILE));
  if (!existsSync(last)) return { ready, last: null };
  const raw = readFileSync(last, "utf8");
  let saved: Last & { pid?: number };
  try {
    saved = JSON.parse(raw);
    if (
      !saved ||
      typeof saved.at !== "string" ||
      !Number.isFinite(Date.parse(saved.at)) ||
      !Array.isArray(saved.ids) ||
      !saved.ids.every((id) => typeof id === "string") ||
      !["sending", "unknown", "refused", "started"].includes(saved.outcome)
    )
      throw new Error("invalid handoff record");
  } catch {
    return {
      ready,
      last: {
        at: statSync(last).mtime.toISOString(),
        ids: [],
        outcome: "unknown",
        error: "Unreadable handoff record. Check the receiver before retrying.",
      },
    };
  }
  const { pid: _pid, ...attempt } = saved;
  if (attempt.outcome === "sending") {
    attempt.outcome = "unknown";
  }
  return { ready, last: attempt };
}

interface Row {
  owner_token: string;
  expires_at: number;
  at: string;
  ids: string;
  outcome: Last["outcome"];
  error: string | null;
}
export function handoffState(root: string, db: Database, observe: (owner: string, expires: number) => void): Handoff {
  const row = db.query<Row, []>("SELECT * FROM handoff WHERE id=1").get();
  if (!row) return legacyState(root);
  let outcome = row.outcome;
  if (outcome === "sending") {
    if (Date.now() >= row.expires_at) outcome = "unknown";
    else observe(row.owner_token, row.expires_at);
  }
  return {
    ready: existsSync(join(root, "state", URL_FILE)),
    last: { at: row.at, ids: JSON.parse(row.ids), outcome, ...(row.error ? { error: row.error } : {}) },
  };
}

// Called inside the server's IMMEDIATE transaction after checking the lease and the reviewed attempt.
export function claimHandoff(root: string, db: Database, ids: string[], previous: string | undefined, owner: string, leaseMs: number) {
  const url = readFileSync(join(root, "state", URL_FILE), "utf8").trim();
  const now = Date.now();
  const at = new Date(Math.max(now, previous ? Date.parse(previous) + 1 : 0)).toISOString();
  db.run("INSERT OR REPLACE INTO handoff(id,owner_token,expires_at,at,ids,outcome) VALUES(1,?,?,?,?,'sending')", [
    owner,
    now + leaseMs,
    at,
    JSON.stringify(ids),
  ]);
  return { url, ids, at };
}
export async function deliver({ url, ids, at }: ReturnType<typeof claimHandoff>, timeout: number, signal?: AbortSignal): Promise<Last> {
  let last: Last;
  try {
    const r = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids }),
      redirect: "manual",
      signal: signal ? AbortSignal.any([AbortSignal.timeout(timeout), signal]) : AbortSignal.timeout(timeout),
    });
    last = r.ok
      ? { at, ids, outcome: "started" }
      : {
          at,
          ids,
          outcome: "refused",
          error:
            r.status >= 300 && r.status < 400
              ? "the webhook redirected HTTP " + r.status
              : `the webhook answered HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`,
        };
  } catch (err) {
    last = { at, ids, outcome: "unknown", error: (err as Error).message };
  }

  return last;
}
