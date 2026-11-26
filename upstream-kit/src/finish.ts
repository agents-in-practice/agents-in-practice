// `bun run finish <id> < summary`: keep a post closed with nothing left to do short, apart from the work in progress:
// done/<id>.yaml holds where it went, what closed it, and the summary, in English, of what came of it; the folder
// moves to state/finished/<id>-<time>/, outside git, as it was on disk: nothing in it is lost, whatever git holds of it
// and whatever an agent wrote into it last. Its screenshots stay; the build names any that no draft shows any more.
import { workspace } from "./workspace.ts";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { finishable } from "./choices.ts";
import { openDecisions, type Decisions } from "./decisions.ts";
import { loadReadable, parseDone } from "./draft.ts";

export class CannotFinish extends Error {}

const KEPT = ["n", "kind", "repo", "forge", "parent_kind", "parent_number", "parent_title", "title", "posted", "closed"];

// The decision is read and the draft moved while holding the decisions database, where the page writes under the same
// lock and reads the draft inside its write: a decision the user changes meanwhile either comes first and is
// read here, or comes after and finds the draft finished.
export function finish(root: string, decisions: Decisions, id: string, summary: string) {
  const text = summary.trim();
  if (!text) throw new CannotFinish("a summary is needed: a sentence or two, in English, on what was asked and what came of it");
  decisions.db
    .transaction(() => {
      const d = loadReadable(root).drafts.find((x) => x.id === id);
      if (!d) throw new CannotFinish(`drafts/${id} does not load or does not exist`);
      if (!finishable(d, decisions.all().get(id)?.decision)) throw new CannotFinish(`${id} is not closed with nothing left to do`);
      const meta = {
        ...Object.fromEntries(KEPT.filter((k) => Object.hasOwn(d, k)).map((k) => [k, d[k as keyof typeof d]])),
        summary: text,
      };
      // Written whole beside done/ and moved in at once, before the folder leaves: while both are there the record is the
      // draft (see loadReadable), so no reader finds it gone.
      const state = join(root, "state"),
        ready = join(state, `done-${crypto.randomUUID()}.yaml`),
        away = join(state, "finished", `${id}-${Date.now()}`);
      mkdirSync(join(state, "finished"), { recursive: true });
      mkdirSync(join(root, "done"), { recursive: true });
      // JSON is YAML that the reader takes as written: every text quoted, so nothing in it reads as syntax.
      const rendered = Object.entries(meta)
        .map(([k, v]) => `${k}: ${JSON.stringify(v)}\n`)
        .join("");
      parseDone(rendered, `done/${id}.yaml`, (message) => {
        throw new CannotFinish(message);
      });
      writeFileSync(ready, rendered);
      const record = join(root, "done", `${id}.yaml`);
      try {
        renameSync(ready, record);
      } finally {
        rmSync(ready, { force: true });
      }
      try {
        renameSync(join(root, "drafts", id), away);
      } catch (err) {
        rmSync(record); // the draft stays as it was
        throw err;
      }
    })
    .immediate();
}

if (import.meta.main) {
  const root = workspace();
  const [id, ...rest] = process.argv.slice(2);
  try {
    if (!id || rest.length) throw new CannotFinish("usage: bun run finish <id> < summary");
    finish(root, openDecisions(root), id, await Bun.stdin.text());
    console.log(`done/${id}.yaml: http://127.0.0.1:8766/#id=${id}`);
  } catch (err) {
    if (!(err instanceof CannotFinish)) throw err;
    console.error(err.message);
    process.exit(2);
  }
}
