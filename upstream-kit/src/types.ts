import type { Stage } from "./choices.ts";

// A draft as stored in drafts/<id>/: meta.yaml holds every field below except the texts. A post's are the Markdown
// files body.md (public text) and note.md (private reviewer notes).
export const KINDS = ["issue", "comment", "pr", "discussion"] as const;
export type Kind = (typeof KINDS)[number];
export const PARENT_KINDS = ["issue", "pr", "discussion"] as const;
export const DECISIONS = ["post", "revise", "later", "drop", "pursue", "accept"] as const;
export type Decision = (typeof DECISIONS)[number];

export interface Screenshot {
  file: string;
  caption: string;
  digest?: string;
}

interface PostBase {
  id: string;
  n: number;
  changed: number; // the newest modification time of its files, in ms; not part of what it says
  kind: Kind;
  repo: string;
  forge?: string;
  template?: string;
  labels?: string[];
  category?: string;
  parent_kind?: (typeof PARENT_KINDS)[number];
  parent_number?: number;
  parent_title?: string;
  parent_comments?: number;
  head?: string;
  base?: string;
  posted?: string;
  status?: "archived";
  archived_reason?: string;
  closed?: { by: string; remaining?: string; followup?: string };
  by_hand?: string;
  screenshots?: Screenshot[];
  no_image?: string;
  body: string;
  note: string;
}
// A comment is titled by the thread it answers; every other kind by its own title, which it posts.
export type Post = PostBase &
  ({ kind: "comment"; parent_number: number; parent_title: string } | { kind: Exclude<Kind, "comment">; title: string });
// A problem found in someone else's code, by the user on the review page or by an agent at work elsewhere, not yet
// looked into: its first line is `title`, the rest finding.md (`body`, empty when the title says it all).
export interface Finding {
  id: string;
  n: number;
  changed: number;
  kind: "finding";
  title: string;
  repo?: string;
  forge?: string;
  status?: "archived";
  archived_reason?: string;
  body: string;
}
// A post closed with nothing left to do, kept short in done/<id>.yaml: where it went, what closed it, and `summary`,
// what came of it, in English. Its whole text stays on the forge and in the saved draft.
export interface Done {
  id: string;
  n: number;
  changed: number;
  kind: Kind;
  repo: string;
  forge?: string;
  title?: string;
  parent_kind?: (typeof PARENT_KINDS)[number];
  parent_number?: number;
  parent_title?: string;
  posted: string;
  closed: { by: string; remaining?: string; followup?: string };
  summary: string;
  finished: true;
}
export type Draft = Post | Finding | Done;
export const isDone = (d: Draft): d is Done => "finished" in d;
export const isPost = (d: Draft): d is Post => d.kind !== "finding" && !isDone(d);

// The user's choice on a draft, recorded by the review page.
export interface Choice {
  sig: string | null;
  decision: Decision | null;
  note: string | null;
  version: string | null;
  at: string;
  seq: number; // the last change logged on it
}

// One draft as the review page receives it: texts rendered to HTML, the choice merged in.
export interface DraftView {
  n: number;
  id: string;
  sig: string;
  changed: number;
  repo: string; // empty for a finding that names none
  forge: string;
  kind: Draft["kind"];
  title: string;
  where: string;
  posted: string | null;
  closed: { by: string; remaining: string | null; followup: string | null } | null;
  archived: boolean;
  archived_reason: string | null;
  note: string;
  by_hand: string | null;
  summary: string | null;
  body: string;
  postText: string;
  template: string | null;
  labels: string[];
  category: string | null;
  head: string | null;
  base: string | null;
  parent: { kind: string; number: number; title: string | null } | null;
  screenshots: Screenshot[];
  stage: Stage;
  // the choices it offers, and the recorded decision if it is one of them
  choices: Decision[];
  decision: Decision | null;
  decision_note: string | null;
  decided_at: string | null;
  version: string | null;
  hay: string;
}

// Whether "Send to agent" can start a run (a webhook is set up), and its last press: on its way, started, refused
// by the webhook, or unknown (no answer: a run may have started).
export interface Handoff {
  ready: boolean;
  last: { at: string; ids: string[]; outcome: "sending" | "started" | "refused" | "unknown"; error?: string } | null;
}

export interface Payload {
  rev: string;
  drafts: DraftView[];
  // Drafts that do not load (an agent writing one a file at a time), by folder: what keeps each out of `drafts`, and
  // the choice recorded on it now, which the page puts on the copy it keeps (an agent's `done` changes it meanwhile).
  broken: Record<string, { problems: string[] } & Pick<DraftView, "decision" | "decision_note" | "decided_at" | "version">>;
  handoff: Handoff;
}
