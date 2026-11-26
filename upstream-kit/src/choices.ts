// Which choices a draft offers, by where it stands; the server, the page and `bun run decisions` all read it here.
import { isPost, type Decision, type Draft, type Post, type Screenshot } from "./types.ts";

// finding: not looked into yet. open: not posted yet. partial: closed with something left that no follow-up draft has
// taken on. archived: taken out by an agent before posting. done: posted and either awaiting an answer or closed with
// nothing left to decide. finished: kept short in done/.
export type Stage = "finding" | "open" | "partial" | "archived" | "done" | "finished";
export const stage = (d: Draft): Stage =>
  "finished" in d
    ? "finished"
    : d.status === "archived"
      ? "archived"
      : d.kind === "finding"
        ? "finding"
        : !d.posted
          ? "open"
          : d.closed?.remaining && !d.closed.followup
            ? "partial"
            : "done";

// revise: an agent reworks an open draft as the user's comment asks (checks, answers, edits) and posts nothing; the
// draft then waits for the user's decision again. On a finding, it looks into it and makes it a post or archives it. pursue: an agent takes up what is left (a partial draft gets a
// follow-up draft) or re-checks an archived draft and returns it to work. accept: the user agrees to leave it as it is.
export const CHOICES: Record<Stage, readonly Decision[]> = {
  finding: ["revise", "later", "drop"],
  open: ["post", "revise", "later", "drop"],
  partial: ["pursue", "accept"],
  archived: ["pursue", "accept"],
  done: [],
  finished: [],
};
// The decisions "Send to agent" hands to an agent.
export const ACTED: ReadonlySet<Decision | null> = new Set(["post", "revise", "pursue"]);

// A recorded decision counts only while the draft is at a stage that offers it: once the agent has acted on it (the
// draft got posted, a follow-up, or back to work), it is spent.
export function signature({ changed: _changed, ...content }: Draft): string {
  return Bun.hash(JSON.stringify(content)).toString(36);
}
export const missingScreenshot = (d: Draft | { screenshots: Screenshot[] }) =>
  "screenshots" in d && d.screenshots?.some((s) => s.digest === "missing");
export const effective = (d: Draft, decision: Decision | null | undefined, sig?: string | null): Decision | null =>
  decision && (decision !== "post" || (!missingScreenshot(d) && sig === signature(d))) && CHOICES[stage(d)].includes(decision)
    ? decision
    : null;

// A post closed with nothing left to do: nothing remains, a follow-up draft took it on, or the user accepted leaving it.
// `bun run finish` moves it to done/, and the build asks for that.
export const finishable = (d: Draft, decision: Decision | null | undefined): d is Post =>
  isPost(d) && Boolean(d.posted) && !!d.closed && (!d.closed.remaining || !!d.closed.followup || effective(d, decision) === "accept");
