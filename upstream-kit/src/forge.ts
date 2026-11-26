import type { Root, RootContent } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { FORGE_KINDS, isRepo } from "./draft.ts";
import { isRasterImage } from "./images.ts";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Post } from "./types.ts";

export const GITHUB = "github.com";
// PDFium's tracker: issues are numbered globally, so a draft refers to them by URL, never by `#N`.
export const CHROMIUM = "issues.chromium.org";

// A draft for another forge names it in `forge`; everything else targets GitHub.
export const host = (d: Pick<Post, "forge">) => d.forge ?? GITHUB;

// Source offsets let the parser identify prose while retaining the exact bytes of Markdown syntax.
function* prose(text: string, includeLinkLabels = false) {
  function* walk(node: RootContent | Root): Generator<[number, number]> {
    if (node.type === "text") yield [node.position!.start.offset!, node.position!.end.offset!];
    else if ("children" in node && (includeLinkLabels || (node.type !== "link" && node.type !== "linkReference")))
      for (const child of node.children) yield* walk(child);
  }
  yield* walk(fromMarkdown(text));
}

export function githubText(text: string): string {
  if (!/\$\d/.test(text)) return text;
  const parts: string[] = [];
  let end = 0;
  for (const [a, b] of prose(text, true)) {
    parts.push(text.slice(end, a), text.slice(a, b).replace(/(?<!\\)\$(?=\d)/g, "\\$"));
    end = b;
  }
  return parts.join("") + text.slice(end);
}

// Whole-token reference boundary: qualified refs reject starting mid-token after any repo-path char, `%`, or `&`,
// while bare `#N`/`!N` can follow punctuation (`#123-#456`, `issue-#456`, `issue...#43`, `100%#23`, `**#42**`, `“#42”`).
const REF_TOKEN = /(?:(?<![\p{L}\p{N}_/&%.-])([\w.-]+(?:\/[\w.-]+)+)|(?<![\p{L}\p{N}_/&]))([#!])(\d+)\b/gu;

// Any failure to get or read an answer names the resource it was for.
async function from<T>(source: string, get: () => Promise<T>): Promise<T> {
  try {
    return await get();
  } catch (err) {
    throw new Error(`${source}: ${(err as Error).message}`);
  }
}

function gh(repo: string, fields: string): Promise<Record<string, any>> {
  const [owner, name] = repo.split("/");
  return from(`gh api graphql for ${repo}`, async () => {
    // gh exits 1 on NOT_FOUND for one alias, but still prints the data for the others. Any other error can come with
    // partial data too (a resource limit), so it fails the check.
    const out = await Bun.$`gh api graphql -f query=${`{repository(owner:"${owner}",name:"${name}"){${fields}}}`}`.nothrow().quiet();
    const answer = JSON.parse(out.stdout.toString() || "null");
    const failed = ((answer?.errors ?? []) as { type?: string; message?: string }[]).filter((e) => e.type !== "NOT_FOUND");
    if (failed.length) throw new Error(failed.map((e) => e.message).join("; "));
    if (!answer?.data?.repository) throw new Error(out.stderr.toString());
    return answer.data.repository;
  });
}

// GET a GitLab project resource; null when it does not exist.
function gitlab(forge: string, repo: string, path: string): Promise<Record<string, any> | null> {
  const url = `https://${forge}/api/v4/projects/${encodeURIComponent(repo)}/${path}`;
  return from(url, async () => {
    const r = await fetch(url, { signal: AbortSignal.timeout(30_000), redirect: "error" });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    // A bot challenge answers 200 with an HTML page.
    if (!r.headers.get("content-type")?.startsWith("application/json"))
      throw new Error(`expected JSON, got ${r.headers.get("content-type")}`);
    return (await r.json()) as Record<string, any>;
  });
}

// A bare `#N` or `owner/repo#N` that is not an issue or PR. GitHub's bare `#N` to a discussion is ambiguous to readers
// and bots, so a discussion is written as its full URL, which GitHub renders
// as `#N`.
export async function checkRefs(drafts: Post[]): Promise<string[]> {
  const errors: string[] = [];
  const github = new Map<string, Set<number>>();
  const gitlabRefs = new Set<string>();
  for (const d of drafts) {
    if (d.posted) continue;
    for (const [start, end] of prose(d.body)) {
      const part = d.body.slice(start, end);
      if (host(d) === GITHUB) {
        for (const [, repo, sigil, n] of part.matchAll(REF_TOKEN)) {
          if (sigil !== "#") continue;
          if (repo && !isForgeRepo(GITHUB, repo)) {
            errors.push(`${d.id}: ${repo}#${n} is not a valid GitHub repository reference`);
            continue;
          }
          const key = repo || d.repo;
          github.set(key, (github.get(key) ?? new Set()).add(Number(n)));
        }
      } else if (host(d) === CHROMIUM) {
        for (const [, , sigil] of part.matchAll(REF_TOKEN)) {
          if (sigil === "#") {
            errors.push(`${d.id}: write ${CHROMIUM} issues as URLs, not #N`);
            break;
          }
        }
      } else {
        const forge = host(d);
        for (const [, repo, sigil, n] of part.matchAll(REF_TOKEN)) {
          if (repo && !isForgeRepo(forge, repo)) {
            errors.push(`${d.id}: ${repo}${sigil}${n} is not a valid ${forge} repository reference`);
            continue;
          }
          const kind = sigil === "!" ? "merge_requests" : "issues";
          gitlabRefs.add(JSON.stringify([forge, repo || d.repo, kind, Number(n)]));
        }
      }
    }
  }
  for (const ref of [...gitlabRefs].sort()) {
    const [forge, repo, kind, n] = JSON.parse(ref);
    if (!(await gitlab(forge, repo, `${kind}/${n}`))) errors.push(`https://${forge}/${repo}/-/${kind}/${n} does not exist`);
  }
  for (const [repo, numbers] of github) {
    const sorted = [...numbers].sort((a, b) => a - b);
    const fields = sorted.map((n) => `i${n}: issueOrPullRequest(number:${n}){__typename} d${n}: discussion(number:${n}){number}`).join(" ");
    const data = await gh(repo, fields);
    for (const n of sorted) {
      if (data[`i${n}`]) continue;
      errors.push(
        data[`d${n}`] ? `${repo}#${n} is a discussion: write https://github.com/${repo}/discussions/${n}` : `${repo}#${n} does not exist`,
      );
    }
  }
  return errors;
}

const POSTED_ITEM = /^\/([\w.-]+\/[\w.-]+)\/(issues|discussions|pull)\/(\d+)$/;
const POSTED_GITLAB_ITEM = /^\/([\w.-]+\/[\w.-]+)\/-\/(issues|merge_requests)\/(\d+)$/;
const POSTED_FIELD: Record<string, string> = { issues: "issue", discussions: "discussion", pull: "pullRequest" };

// A posted issue or discussion that is closed while its draft has no `closed` record, or the other way round: a
// closing PR often fixes only part of the report, and the record keeps what is left.
type Sent = Pick<Post, "id" | "posted" | "closed"> & { finished?: true };
export async function checkClosed(drafts: Sent[]): Promise<string[]> {
  const errors: string[] = [];
  const compare = (d: Sent, closed: boolean) => {
    if (closed && !d.closed) errors.push(`${d.posted} is closed: record what closed it and what is left in the draft's closed`);
    else if (!closed && d.closed)
      errors.push(
        d.finished
          ? `${d.posted} is open again: bring drafts/${d.id} back, from the newest state/finished/${d.id}-<time>/, restore its screenshots from backup, drop its closed, and remove done/${d.id}.yaml`
          : `${d.posted} is open again: drop the draft's closed`,
      );
  };
  const github = new Map<string, [Sent, string, number][]>();
  for (const d of drafts) {
    if (!d.posted) continue;
    const url = new URL(d.posted);
    if (url.protocol !== "https:") continue;
    const m = url.host === GITHUB && POSTED_ITEM.exec(url.pathname);
    const g = Object.hasOwn(FORGE_KINDS, url.host) && url.host !== CHROMIUM && POSTED_GITLAB_ITEM.exec(url.pathname);
    if (m) github.set(m[1]!, [...(github.get(m[1]!) ?? []), [d, m[2]!, Number(m[3])]]);
    else if (g) {
      const item = await gitlab(url.host, g[1]!, `${g[2]}/${g[3]}`);
      if (!item) errors.push(`${d.posted} does not exist`);
      else if (!["opened", "closed", "merged", "locked"].includes(item.state))
        errors.push(`${d.posted}: unknown state ${JSON.stringify(item.state)}`);
      else compare(d, item.state === "closed" || item.state === "merged");
    }
  }
  for (const [repo, entries] of github) {
    // Aliased by position: an issue and a discussion can share a number.
    const fields = entries.map(([, kind, n], i) => `x${i}: ${POSTED_FIELD[kind]}(number:${n}){closed}`).join(" ");
    const data = await gh(repo, fields);
    entries.forEach(([d, kind], i) => {
      const item = data[`x${i}`];
      if (item) compare(d, item.closed);
      else errors.push(`${d.posted}: no ${POSTED_FIELD[kind]} has this number; a pull request is posted as /pull/N`);
    });
  }
  return errors;
}

export const isRepoPath = (v: unknown): v is string =>
  typeof v === "string" && /^(?!.*(?:^|\/)\.{1,2}(?:\/|$))[\w.-]+(?:\/[\w.-]+)+$/.test(v);
export const isForgePath = (v: unknown): v is string =>
  typeof v === "string" && /^(?!.*(?:^|\/)\.{1,2}(?:\/|$))[\w.~-]+(?:\/[\w.~-]+)*$/.test(v);

const GITHUB_RESERVED = new Set([
  "about",
  "collections",
  "explore",
  "features",
  "gist",
  "issues",
  "login",
  "marketplace",
  "new",
  "notifications",
  "organizations",
  "orgs",
  "pricing",
  "pulls",
  "search",
  "settings",
  "signup",
  "topics",
  "trending",
  "users",
]);
const CODEBERG_RESERVED = new Set(["admin", "api", "explore", "issues", "milestones", "notifications", "org", "pulls", "repo", "user"]);
const GITLAB_RESERVED = new Set(["-", "admin", "api", "dashboard", "explore", "groups", "help", "oauth", "projects", "snippets", "users"]);

export const isGitLabForge = (forge: string) => forge.startsWith("gitlab.") || forge === "foss.heptapod.net";
export const isKnownForge = (forge: string) =>
  forge === GITHUB ||
  forge === "www.github.com" ||
  forge === "codeberg.org" ||
  forge === CHROMIUM ||
  forge === "crbug.com" ||
  forge === "bugs.chromium.org" ||
  isGitLabForge(forge) ||
  forge.endsWith(".googlesource.com");

export function isForgeRepo(forge: string, repo: unknown): repo is string {
  if (isGitLabForge(forge)) {
    if (!isRepoPath(repo)) return false;
    const parts = repo.split("/");
    return !parts[0]!.startsWith(".") && !GITLAB_RESERVED.has(parts[0]!.toLowerCase()) && !parts.includes("-");
  }
  if (forge === GITHUB || forge === "www.github.com") return isRepo(repo) && !GITHUB_RESERVED.has(repo.split("/")[0]!.toLowerCase());
  if (forge === "codeberg.org") return isRepo(repo) && !CODEBERG_RESERVED.has(repo.split("/")[0]!.toLowerCase());
  return isForgePath(repo) && !repo.split("/").includes("-") && !/^projects\/\d+$/.test(repo);
}

const PROTECTED = /(<pre[^>]*>[\s\S]*?<\/pre>|<code[^>]*>[\s\S]*?<\/code>|<a [^>]*>[\s\S]*?<\/a>|<[^>]+>)/;

// Forge autolinks in rendered HTML: owner/repo#N and bare #N (to the draft's repository, if it names one); on GitLab
// also owner/repo!N and bare !N. Handled in a single pass with whole-token boundaries so rejected qualified tokens stay
// plain and generated anchors are never scanned again.
export function linkify(fragment: string, d: Pick<Post, "forge"> & { repo?: string }): string {
  const rawForge = host(d);
  const forge = rawForge === "www.github.com" ? GITHUB : rawForge;
  if (!forge || forge === CHROMIUM) return fragment;
  const gitlab = isGitLabForge(forge);
  if (!gitlab && forge !== GITHUB && forge !== "codeberg.org") return fragment;
  const repo = isForgeRepo(forge, d.repo) ? d.repo : undefined;
  const sub = (text: string) =>
    text.replace(REF_TOKEN, (full, target: string | undefined, sigil: string, n: string) => {
      if (sigil === "!" && !gitlab) return full;
      const resolved = target !== undefined ? (isForgeRepo(forge, target) ? target : undefined) : repo;
      if (!resolved) return full;
      const section = sigil === "!" ? "-/merge_requests" : gitlab ? "-/issues" : "issues";
      return `<a href="https://${forge}/${resolved}/${section}/${n}">${full}</a>`;
    });
  return fragment
    .split(PROTECTED)
    .map((p, i) => (i % 2 ? p : sub(p)))
    .join("");
}

// Where the draft gets posted.
// A branch or category as one part of an address: `/` and `:` stay, as GitHub writes them; `%`, `#` and `?` would
// end or change the address.
const part = (text: string) => encodeURI(text).replace(/[#?]/g, encodeURIComponent);

export function where(d: Post): string {
  // loadDrafts allows only comments on Chromium's tracker and only issues and comments on GitLab.
  if (host(d) === CHROMIUM) return `https://${CHROMIUM}/issues/${d.parent_number}`;
  if (host(d) !== GITHUB)
    return d.kind === "comment"
      ? `https://${host(d)}/${d.repo}/-/${d.parent_kind === "pr" ? "merge_requests" : "issues"}/${d.parent_number}`
      : `https://${host(d)}/${d.repo}/-/issues/new`;
  if (d.kind === "discussion")
    return `https://github.com/${d.repo}/discussions/new?category=${encodeURIComponent(d.category!.toLowerCase())}`;
  if (d.kind === "comment") {
    const section = d.parent_kind === "discussion" ? "discussions" : d.parent_kind === "pr" ? "pull" : "issues";
    return `https://github.com/${d.repo}/${section}/${d.parent_number}`;
  }
  if (d.kind === "pr") return `https://github.com/${d.repo}/compare/${part(d.base!)}...${part(d.head!)}`;
  return `https://github.com/${d.repo}/issues/new`;
}

// Every screenshot a draft lists is there, and every one there is listed: a finished post's go with it.
export function checkScreenshots(root: string, drafts: Post[]): string[] {
  const listed = new Set(drafts.flatMap((d) => (d.screenshots ?? []).map((s) => s.file)));
  const dir = join(root, "screenshots");
  return [
    ...Array.from(listed)
      .filter((file) => !isRasterImage(file))
      .map((file) => file + ": unsupported image type"),
    ...drafts.flatMap((d) =>
      (d.screenshots ?? [])
        .filter((s) => !statSync(join(root, s.file), { throwIfNoEntry: false })?.isFile())
        .map((s) => `${d.id}: missing screenshot ${s.file}`),
    ),
    ...(existsSync(dir) ? readdirSync(dir) : [])
      .filter((f) => !listed.has(`screenshots/${f}`))
      .map((f) => `screenshots/${f} is shown by no draft: remove it`),
  ];
}
