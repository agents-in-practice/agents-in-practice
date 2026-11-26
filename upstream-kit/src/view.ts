// What the review page receives: every draft with its texts rendered and the user's choice merged in.
import { CHROMIUM, GITHUB, isForgeRepo, githubText, host, linkify, where } from "./forge.ts";
import { CHOICES, effective, signature, stage } from "./choices.ts";
import { isRepo } from "./draft.ts";
import type { Choice, Done, Draft, DraftView, Finding, Post } from "./types.ts";

export const renderSafeHtml = (text: string, d: Pick<Post, "forge"> & { repo?: string }) => render(githubText(text), d);
const linkTarget = (d: Draft) => (d.kind === "finding" && !d.repo && !d.forge ? {} : d);
const maybe = (text: string | undefined, d: Draft) => (text ? renderSafeHtml(text, linkTarget(d)) : null);
// Markdown can supply a URL even when raw HTML is disabled.
const WEB = /^(https?:|mailto:|#)/i;
const keepWeb = new HTMLRewriter().on("a[href], img[src]", {
  element(el) {
    for (const name of ["href", "src"]) {
      const v = el.getAttribute(name);
      if (v !== null && !(name === "src" ? /^https?:\/\//i : WEB).test(v.trim())) el.removeAttribute(name);
    }
  },
});
const render = (text: string, d: Pick<Post, "forge"> & { repo?: string }) =>
  linkify(keepWeb.transform(Bun.markdown.html(text, { autolinks: true, noHtmlBlocks: true, noHtmlSpans: true })), d);

export function view(d: Draft, choice: Choice | undefined): DraftView {
  const sig = signature(d);
  if (d.kind === "finding") {
    const rawForge = d.forge?.toLowerCase();
    const forge = rawForge === "www.github.com" ? GITHUB : (rawForge ?? (isRepo(d.repo) ? GITHUB : ""));
    d = { ...d, forge };
  }
  const decided = {
    n: d.n,
    id: d.id,
    sig,
    changed: d.changed,
    archived: "status" in d && d.status === "archived",
    archived_reason: "archived_reason" in d ? maybe(d.archived_reason, d) : null, // the agent's, as a post's texts
    stage: stage(d),
    choices: [...CHOICES[stage(d)]],
    decision: effective(d, choice?.decision, choice?.sig),
    decision_note: choice?.note ?? null,
    decided_at: choice?.at ?? null,
    version: choice?.version ?? null,
  };
  return { ...decided, ...(d.kind === "finding" ? findingView(d, choice) : "finished" in d ? doneView(d) : postView(d, choice)) };
}
// What a draft says, apart from where it stands.
type Said = Omit<
  DraftView,
  | "n"
  | "id"
  | "sig"
  | "changed"
  | "archived"
  | "archived_reason"
  | "stage"
  | "choices"
  | "decision"
  | "decision_note"
  | "decided_at"
  | "version"
>;

function findingView(d: Finding, choice: Choice | undefined): Said {
  const forge = d.forge ?? "";
  const body = d.body ? render(d.body, linkTarget(d)) : "";
  return {
    repo: d.repo ?? "",
    forge,
    kind: "finding",
    title: d.title,
    where:
      forge === CHROMIUM || (forge && d.repo === forge)
        ? `https://${forge}`
        : forge && isForgeRepo(forge, d.repo)
          ? `https://${forge}/${d.repo}`
          : "",
    posted: null,
    closed: null,
    note: "",
    by_hand: null,
    summary: null,
    body,
    postText: "",
    template: null,
    labels: [],
    category: null,
    head: null,
    base: null,
    parent: null,
    screenshots: [],
    hay: [d.id, d.repo ?? "", forge, d.title, d.body, choice?.note ?? ""].join(" ").toLowerCase(),
  };
}

// A finished post says where it went, what closed it and what came of it; its text is on the forge.
function doneView(d: Done): Said {
  const title = d.kind === "comment" ? d.parent_title! : d.title!;
  return {
    repo: d.repo,
    forge: host(d),
    kind: d.kind,
    title,
    where: d.posted,
    posted: d.posted,
    closed: { by: d.closed.by, remaining: maybe(d.closed.remaining, d), followup: d.closed.followup ?? null },
    note: "",
    by_hand: null,
    summary: renderSafeHtml(d.summary, d),
    body: "",
    postText: "",
    template: null,
    labels: [],
    category: null,
    head: null,
    base: null,
    parent: parent(d),
    screenshots: [],
    hay: [d.id, d.repo, title, d.parent_number === undefined ? "" : `#${d.parent_number}`, d.summary].join(" ").toLowerCase(),
  };
}
// A comment is titled by the thread it answers.
const parent = (d: Post | Done) =>
  d.parent_number !== undefined ? { kind: d.parent_kind ?? "issue", number: d.parent_number, title: d.parent_title ?? null } : null;

function postView(d: Post, choice: Choice | undefined): Said {
  const title = d.kind === "comment" ? d.parent_title! : d.title!;
  return {
    repo: d.repo,
    forge: host(d),
    kind: d.kind,
    title,
    where: where(d),
    posted: d.posted ?? null,
    closed: d.closed ? { by: d.closed.by, remaining: maybe(d.closed.remaining, d), followup: d.closed.followup ?? null } : null,
    note: renderSafeHtml(d.note, d),
    by_hand: maybe(d.by_hand, d),
    summary: null,
    body: renderSafeHtml(d.body, d),
    postText: githubText(d.body),
    template: d.template ?? null,
    labels: d.labels ?? [],
    category: d.category ?? null,
    head: d.head ?? null,
    base: d.base ?? null,
    parent: parent(d),
    screenshots: d.screenshots ?? [],
    hay: [d.id, d.repo, title, d.parent_number === undefined ? "" : `#${d.parent_number}`, d.note, d.body, choice?.note ?? ""]
      .join(" ")
      .toLowerCase(),
  };
}
