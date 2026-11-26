// `bun run finding [target] < text`: record a problem in someone else's code as a finding, for the user to have
// looked into from the review page. The page records the ones the user types through the same createFinding.
import { workspace } from "./workspace.ts";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openDecisions, type Decisions } from "./decisions.ts";
import { FINDING_TEXT, isForgeHost, isRepo } from "./draft.ts";
import { CHROMIUM, isForgeRepo, isGitLabForge, isKnownForge } from "./forge.ts";

export class BadFinding extends Error {}

export function targetOf(given: string): { repo?: string; forge?: string } {
  const invalid = () => new BadFinding("expected a single-line project name, owner/repo, or HTTP(S) URL");
  if (/[\p{Cc}\p{Zl}\p{Zp}]/u.test(given)) throw invalid();
  const text = given.trim();
  if (!text) return {};
  const scheme = /^(?:[a-z][a-z\d+.-]*:\/\/|(?:https?|ftp|file|javascript|data|vbscript|mailto):)/i.test(text);
  const first = text.split("/")[0]!.toLowerCase();
  const bareHost = text.includes("/") && isForgeHost(first) && (isKnownForge(first) || !isRepo(text));
  if (!scheme && !bareHost) {
    if (/\\|:\/\/|^\/|\/\//.test(text)) throw invalid();
    return { repo: text };
  }
  if ((scheme && !/^https?:\/\/[^/\\?#]/i.test(text)) || /[\s\\]/.test(text)) throw invalid();
  const full = scheme ? text : "https://" + text;
  const rawPathPart =
    full
      .slice(full.indexOf("://") + 3)
      .replace(/^[^/?#]*/, "")
      .split(/[?#]/, 1)[0] ?? "";
  if (rawPathPart.includes("//") || /(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i.test(rawPathPart)) throw invalid();
  const url = URL.parse(full);
  if (!url || !isForgeHost(url.hostname) || url.username || url.password || url.port || url.pathname.includes("//")) throw invalid();
  const forge = url.hostname;
  const rawPath = url.pathname.slice(1).replace(/\/$/, "");
  const parts = rawPath ? rawPath.split("/") : [];
  if (forge === CHROMIUM || forge === "crbug.com" || forge === "bugs.chromium.org") {
    const issueTail =
      parts.length === 0 ||
      (forge !== "bugs.chromium.org" &&
        ((parts[0] === "issues" && parts.length === 2 && /^\d+$/.test(parts[1]!)) ||
          (parts[0] === "u" && parts.length === 4 && /^\d+$/.test(parts[1]!) && parts[2] === "issues" && /^\d+$/.test(parts[3]!)))) ||
      (forge === "crbug.com" &&
        ((parts.length === 1 && /^\d+$/.test(parts[0]!)) ||
          (parts.length === 2 && /^[\w.-]+$/.test(parts[0]!) && /^\d+$/.test(parts[1]!)))) ||
      (forge === "bugs.chromium.org" &&
        parts[0] === "p" &&
        parts.length === 4 &&
        /^[\w.-]+$/.test(parts[1]!) &&
        parts[2] === "issues" &&
        parts[3] === "detail" &&
        /^\d+$/.test(url.searchParams.get("id") ?? ""));
    if (issueTail) return { repo: CHROMIUM, forge: CHROMIUM };
    throw invalid();
  }
  const github = forge === "github.com" || forge === "www.github.com";
  const twoSegment = github || forge === "codeberg.org";
  const gitlab = isGitLabForge(forge);
  if (twoSegment) {
    if (parts.length < 2) throw invalid();
    const repo = parts
      .slice(0, 2)
      .join("/")
      .replace(/\.git$/, "");
    if (!isForgeRepo(forge, repo)) throw invalid();
    return github ? { repo } : { repo, forge };
  }
  if (gitlab) {
    if (parts.length < 2) throw invalid();
    const sep = parts.indexOf("-", 2);
    const end = sep >= 0 && sep < parts.length - 1 ? sep : parts.length;
    const repo = parts
      .slice(0, end)
      .join("/")
      .replace(/\.git$/, "");
    if (!isForgeRepo(forge, repo)) throw invalid();
    return { repo, forge };
  }
  if (forge.endsWith(".googlesource.com")) {
    const gparts = parts[0] === "a" ? parts.slice(1) : parts;
    if (forge.endsWith("-review.googlesource.com")) {
      const plus = gparts.findIndex((p, i) => i >= 2 && /^(?:\+|%2b)/i.test(p));
      if (gparts[0] !== "c" || plus < 2) throw invalid();
      const targetForge = forge.replace(/-review\.googlesource\.com$/, ".googlesource.com");
      const repo = gparts
        .slice(1, plus)
        .join("/")
        .replace(/\.git$/, "");
      if (!isForgeRepo(targetForge, repo)) throw invalid();
      return { repo, forge: targetForge };
    }
    const plus = gparts.findIndex((p) => /^(?:\+|%2b)/i.test(p));
    const end = plus >= 0 ? plus : gparts.length;
    if (end === 0) return { repo: forge, forge };
    const repo = gparts
      .slice(0, end)
      .join("/")
      .replace(/\.git$/, "");
    if (!isForgeRepo(forge, repo)) throw invalid();
    return { repo, forge };
  }
  if (parts.length === 0) return { repo: forge, forge };
  const sep = parts.indexOf("-", 1);
  const end = sep >= 0 && sep < parts.length - 1 ? sep : parts.length;
  const repo = parts.slice(0, end).join("/");
  if (!isForgeRepo(forge, repo)) throw invalid();
  return { repo, forge };
}

// The first line of `text` is the title, the rest the finding's text. It takes the next number, in a folder named by
// it.
export function createFinding(root: string, decisions: Decisions, text: string, repo?: string): { id: string; n: number } {
  const [first = "", ...rest] = text.replace(/\r\n?/g, "\n").trim().split("\n");
  const title = first.replace(/^#+\s+/, "").trim();
  if (!title) throw new BadFinding("a finding needs at least a line on what is wrong");
  const body = rest.join("\n").trim();
  const target = targetOf(repo ?? "");
  const n = decisions.reserve(() => topNumber(root));
  // Written whole beside drafts/ and moved in at once, so the page never reads half of it.
  const ready = join(root, "state", `finding-${crypto.randomUUID()}`);
  mkdirSync(ready, { recursive: true });
  try {
    if (body) writeFileSync(join(ready, FINDING_TEXT), `${body}\n`);
    const meta = { n, kind: "finding", title, ...target };
    // JSON is YAML that meta.yaml's reader takes as written: every text quoted, so nothing in it reads as syntax.
    writeFileSync(
      join(ready, "meta.yaml"),
      Object.entries(meta)
        .map(([k, v]) => `${k}: ${JSON.stringify(v)}\n`)
        .join(""),
    );
    renameSync(ready, join(root, "drafts", `finding-${n}`)); // refused when a folder by that name holds anything
    return { id: `finding-${n}`, n };
  } finally {
    rmSync(ready, { recursive: true, force: true }); // still there only when it could not move in
  }
}

// The highest number in drafts/ and done/, a draft that does not load yet (an agent writing it) included.
export function topNumber(root: string): number {
  let top = 0;
  const done = join(root, "done");
  const files: [string, string][] = [
    ...readdirSync(join(root, "drafts")).map((id): [string, string] => [id, join(root, "drafts", id, "meta.yaml")]),
    ...(existsSync(done) ? readdirSync(done).map((name): [string, string] => [name, join(done, name)]) : []),
  ];
  for (const [id, meta] of files) {
    let n: string | undefined;
    try {
      n = /^n[ \t]*:[ \t]*"?(\d+)/m.exec(readFileSync(meta, "utf8"))?.[1];
    } catch (err) {
      if (!(err as NodeJS.ErrnoException).code?.startsWith("E")) throw err; // not a draft folder, or moved meanwhile
    }
    top = Math.max(top, Number(n ?? 0), Number(/^finding-(\d+)$/.exec(id)?.[1] ?? 0));
  }
  return top;
}

if (import.meta.main) {
  const root = workspace();
  const args = process.argv.slice(2);
  try {
    if (args.length > 1) throw new BadFinding("usage: bun run finding [target] < text, its first line the title");
    const { id } = createFinding(root, openDecisions(root), await Bun.stdin.text(), args[0]);
    console.log(`${id}: http://127.0.0.1:8766/#id=${id}`);
  } catch (err) {
    if (!(err instanceof BadFinding)) throw err;
    console.error(err.message);
    process.exit(2);
  }
}
