// `bun run decisions`: the user's choices as JSON, {id: {stage, decision, note, token}}, for agents. `decision` is the one in
// force: one the draft's stage no longer offers reads as null. A choice whose draft is gone (a folder renamed before
// `rename`) is listed with stage null and its stored decision, so it can be recovered.
// `bun run decisions done <id> <token>`: mark the decision the agent read with that token, and has acted on, as spent.
// `bun run decisions rename <old id> <new id>`: move a choice along with a draft whose folder was renamed.
import { workspace } from "./workspace.ts";
import { effective, stage, type Stage } from "./choices.ts";
import { openDecisions, token } from "./decisions.ts";
import { loadReadable } from "./draft.ts";
import type { Choice, Decision, Draft } from "./types.ts";

export function report(drafts: Draft[], choices: Map<string, Choice>) {
  const out: Record<string, { stage: Stage | null; decision: Decision | null; note: string | null; token: string }> = {};
  const byId = new Map(drafts.map((d) => [d.id, d]));
  for (const [id, c] of choices) {
    const d = byId.get(id),
      decision = d ? effective(d, c.decision, c.sig) : c.decision === "post" ? null : c.decision;
    if (c.decision === "post" && !decision) continue;
    if (decision || c.note) out[id] = { stage: d ? stage(d) : null, decision, note: c.note, token: token(c) };
  }
  return out;
}

if (import.meta.main) {
  const root = workspace();
  const decisions = openDecisions(root);
  const [command, a, b] = process.argv.slice(2);
  if (command === "rename" && a && b) {
    decisions.rename(a, b);
    console.log(`${a} -> ${b}`);
  } else if (command === "done" && a && b) {
    decisions.spend(a, b);
    console.log(`${a}: spent`);
  } else if (command === undefined) {
    // A draft another agent is still writing is left out, named on stderr, rather than listed as gone.
    const { drafts, broken } = loadReadable(root);
    const choices = decisions.all();
    for (const [id, problems] of broken) {
      choices.delete(id);
      console.error(`drafts/${id} does not load, its choice is left out: ${problems.join("; ")}`);
    }
    console.log(JSON.stringify(report(drafts, choices), null, 1));
  } else {
    console.error("usage: bun run decisions [done <id> <token> | rename <old id> <new id>]");
    process.exit(2);
  }
}
