import { fromMarkdown } from "mdast-util-from-markdown";
import { toString } from "mdast-util-to-string";
import { renderSafeHtml } from "./view.ts";
// `bun run build`: check every draft and render issue-drafts.md, the English text to post.
import { workspace } from "./workspace.ts";
import { join } from "node:path";
import { loadDrafts } from "./draft.ts";
import { checkClosed, checkRefs, checkScreenshots, githubText, host, GITHUB, where } from "./forge.ts";
import { openDecisions } from "./decisions.ts";
import { finishable } from "./choices.ts";
import { isDone, isPost, type Draft, type Post } from "./types.ts";

import { HEADINGS, PICTURES, BASE_PROOF } from "./repo-rules.ts";
import { parseArgs } from "node:util";
const GROUPS = [
  ["active", "Needs decision"],
  ["partial", "Partly closed"],
  ["posted", "Posted"],
  ["archived", "Archived"],
] as const;
const KIND_LABEL = { issue: "New issue", discussion: "New discussion", comment: "New comment", pr: "New PR" };

function groupOf(d: Post) {
  if (d.closed?.remaining) return "partial";
  if (d.posted) return "posted";
  if (d.status === "archived") return "archived";
  return "active";
}

export function buildMd(drafts: Post[]): string {
  const lines = ["# Upstream drafts", "", "Generated from `drafts/`. Review posts with `bun run serve`.", ""];
  for (const [key, label] of GROUPS) {
    const items = drafts.filter((d) => groupOf(d) === key);
    if (!items.length) continue;
    lines.push("---", "", `# ${label}`, "");
    for (const d of items) {
      lines.push(
        "---",
        "",
        `## ${d.n}. ${d.repo} — ${KIND_LABEL[d.kind]}: ${d.kind === "comment" ? `${d.parent_title} (#${d.parent_number})` : d.title}`,
        "",
      );
      if (d.archived_reason) lines.push(`**Archived:** ${d.archived_reason}`, "");
      lines.push(d.posted ? `Published: ${d.posted}` : `Destination: ${where(d)}`, "");
      if (d.closed) {
        lines.push(`**Closed:** ${d.closed.by}`, "");
        if (d.closed.remaining) lines.push("**Remaining work:**", "", d.closed.remaining, "");
      }
      if (d.by_hand) lines.push(d.by_hand, "");
      lines.push("**Private reviewer note:**", "", d.note, "");
      if (d.kind !== "comment") lines.push(`**Title:** ${d.title}`, "");
      if (d.labels?.length) lines.push(`**Labels (set by the template):** ${d.labels.join(", ")}`, "");
      lines.push(d.kind !== "comment" ? "**Body:**" : "**Comment:**", "", githubText(d.body).trimEnd(), "");
      for (const shot of d.screenshots ?? []) lines.push(`![${shot.caption}](${shot.file})`, "");
    }
  }
  return lines.join("\n");
}

function destination(forge: string, repo: string) {
  const host = forge.toLowerCase();
  return host + "/" + (host === GITHUB ? repo.toLowerCase() : repo);
}
function ruleFor<T>(rules: Record<string, T>) {
  const byDestination = new Map<string, T>();
  for (const [key, rule] of Object.entries(rules)) {
    const parts = key.split("/");
    const qualified = parts.length === 3;
    const forge = qualified ? parts.shift()! : GITHUB;
    const name = destination(forge, parts.join("/"));
    if (qualified || !byDestination.has(name)) byDestination.set(name, rule);
  }
  return (d: Post) => byDestination.get(destination(host(d), d.repo));
}

function blocks(body: string) {
  return fromMarkdown(body).children.map((node) => ({
    heading: node.type === "heading" ? "#".repeat(node.depth) + " " + toString(node) : null,
    tag: node.type,
    text: toString(node),
  }));
}
// An archived draft goes nowhere; pursuing it removes its status, and the check applies again.
export function checkHeadings(drafts: Post[], rules = HEADINGS): string[] {
  const errors: string[] = [];
  const lookup = ruleFor(rules);
  for (const d of drafts) {
    const rule = lookup(d)?.[d.kind];
    if (!rule || d.status === "archived") continue;
    const found = blocks(d.body)
      .map((block) => block.heading)
      .filter((h) => h !== null);
    const missing = rule.headings.filter((h) => !found.includes(h)).map((h) => `"${h}"`);
    if (missing.length)
      errors.push(`drafts/${d.id}/body.md: a draft of kind ${d.kind} to ${d.repo} needs the headings ${missing.join(", ")}`);
    else if (rule.ordered) {
      const order = found.filter((h) => rule.headings.includes(h));
      if (order.join() !== rule.headings.join())
        errors.push(`drafts/${d.id}/body.md: its headings should come in the order ${rule.headings.map((h) => `"${h}"`).join(", ")}`);
    }
  }
  return errors;
}

// The repositories and kinds whose posts show what they report or change as a picture, so a reader sees it at once
// instead of reading it out of the text or guessing colours from pixel values. A post whose reproduction has no
// visible effect (cost, memory, tooling, identical output) says why in `no_image`.

function hasPicture(d: Post): boolean {
  let found = false;
  new HTMLRewriter()
    .on("img[src]", {
      element() {
        found = true;
      },
    })
    .transform(renderSafeHtml(d.body, d));
  return found;
}

export function checkPictures(drafts: Post[], rules = PICTURES): string[] {
  const errors: string[] = [];
  const lookup = ruleFor(rules);
  for (const d of drafts) {
    if (!lookup(d)?.includes(d.kind) || d.status === "archived") continue;
    const shown = hasPicture(d) || !!d.screenshots?.length;
    if (!shown && !d.no_image)
      errors.push(
        `drafts/${d.id}: a draft of kind ${d.kind} to ${d.repo} shows its reproduction as an image in body.md, or says in meta.yaml's no_image why it has nothing visible to show`,
      );
    else if (shown && d.no_image) errors.push(`drafts/${d.id}: it shows an image, so meta.yaml's no_image is wrong`);
  }
  return errors;
}

// The repositories whose maintainers rerun a PR's reproduction on the base commit before they take the PR, and stop when
// it does not show the problem there; the text below says where they look, and they do not read replies to the stop.

// A PR still open to change: an archived one goes nowhere and a closed one is no longer run.
export function checkBaseProof(drafts: Post[], rules = BASE_PROOF): string[] {
  const errors: string[] = [];
  const lookup = ruleFor(rules);
  for (const d of drafts) {
    const rule = lookup(d);
    if (!rule || d.kind !== "pr" || d.status === "archived" || d.closed) continue;
    const body = blocks(d.body);
    const at = body.findIndex((block) => block.heading === rule.section);
    const first = at < 0 ? undefined : body[at + 1];
    const lead = blocks(rule.lead)[0]?.text;
    if (!lead || first?.tag !== "paragraph" || !first.text.startsWith(lead))
      errors.push(
        `drafts/${d.id}/body.md: "${rule.section}" opens with a paragraph starting ${rule.lead} that names what differs between \`${d.base ?? "main"}\` and the PR on every run: first a scenario the pipeline can run in the live app, then a count or test result`,
      );
  }
  return errors;
}

// A recorded choice must name a draft: a renamed draft would otherwise lose it without notice.
export function checkDecisions(drafts: Draft[], decided: string[]): string[] {
  const ids = new Set(drafts.map((d) => d.id));
  return decided
    .filter((id) => !ids.has(id))
    .map((id) => `decisions: ${id} is not a draft; if it was renamed, run \`bun run decisions rename ${id} <new id>\``);
}

// A post with nothing left to do is kept short in done/, apart from the work in progress.
// Only what an agent's own work brought about is asked for: a `closed` with nothing left, or a follow-up taking the rest
// on, which the agent that recorded it finishes. A remainder the user accepted on the page is finished already as far
// as the page shows, and no agent is sent for it, so it may stay whole until one finishes it in passing.
export function checkFinished(drafts: Draft[]): string[] {
  return drafts
    .filter((d) => finishable(d, null))
    .map((d) => `${d.id} has nothing left to do: \`bun run finish ${d.id} < summary\` keeps it short in done/`);
}

if (import.meta.main) {
  const {
    values: { offline },
  } = parseArgs({ options: { offline: { type: "boolean" } } });
  const root = workspace();
  const all = loadDrafts(root),
    drafts = all.filter(isPost); // a finding says where to post nothing yet, a finished post was posted
  const decisions = openDecisions(root);
  const errors = [
    ...checkDecisions(all, decisions.ids()),
    ...checkFinished(all),
    ...checkScreenshots(root, drafts),
    ...checkHeadings(drafts),
    ...checkPictures(drafts),
    ...checkBaseProof(drafts),
    ...(offline ? [] : await checkRefs(drafts)),
    ...(offline ? [] : await checkClosed([...drafts, ...all.filter(isDone)])),
  ];
  drafts.forEach(where); // fails on a draft whose target cannot be named
  if (errors.length) {
    console.error(errors.join("\n"));
    process.exit(1);
  }
  await Bun.write(join(root, "issue-drafts.md"), buildMd(drafts));
  console.log("ok");
}
