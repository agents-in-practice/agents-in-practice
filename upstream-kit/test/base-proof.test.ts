// A configured PR says first how the problem shows on main, where the maintainers' pipeline looks before it takes the PR.
import { describe, expect, test } from "bun:test";
import { checkBaseProof } from "../src/build.ts";
import { loadDrafts } from "../src/draft.ts";
import { isPost } from "../src/types.ts";
import { fixture, writeDraft } from "./fixture.ts";

const PR = { repo: "example/tool", kind: "pr", head: "contributor:fix", base: "main" };
const texts = (en: string) => ({ "body.md": en, "note.md": "Note" });
const rules: NonNullable<Parameters<typeof checkBaseProof>[1]> = {
  "example/tool": { section: "## Verification", lead: "**What shows the problem on `main`.**" },
};
const errors = (root: string) => checkBaseProof(loadDrafts(root).filter(isPost), rules);
const LEAD = "**What shows the problem on `main`.**";
const NEEDED =
  '"## Verification" opens with a paragraph starting **What shows the problem on `main`.** that names what differs between `main` and the PR on every run: first a scenario the pipeline can run in the live app, then a count or test result';

describe("base proof", () => {
  test("a configured PR opens Verification with how the problem shows on main", () => {
    const root = fixture();
    writeDraft(root, "led", { n: 10, ...PR }, texts(`## Problem\n\nA\n\n## Verification\n\n${LEAD} 10 commits, then 0.\n\nMore`));
    writeDraft(root, "late", { n: 11, ...PR }, texts(`## Verification\n\n**Live turns.** A\n\n${LEAD} B`));
    writeDraft(root, "fenced", { n: 12, ...PR }, texts(`\`\`\`\n## Verification\n\n${LEAD}\n\`\`\``));
    expect(errors(root)).toEqual([`drafts/late/body.md: ${NEEDED}`, `drafts/fenced/body.md: ${NEEDED}`]);
  });

  test("comments, other repositories, archived and closed PRs are not checked", () => {
    const root = fixture(); // its drafts go to o/r
    writeDraft(root, "said", { n: 10, repo: PR.repo, kind: "comment", parent_kind: "pr", parent_number: 1, parent_title: "Fix" });
    writeDraft(root, "dropped", { n: 11, ...PR, status: "archived", archived_reason: "fixed upstream" });
    writeDraft(
      root,
      "shut",
      { n: 12, ...PR, posted: "https://github.com/example/tool/pull/1", closed: { by: "https://github.com/example/tool/pull/2" } },
      texts("## Verification\n\nTests"),
    );
    expect(errors(root)).toEqual([]);
  });
});

test("a fenced example cannot precede the lead paragraph on the configured base", () => {
  const root = fixture();
  writeDraft(root, "early", { n: 12, ...PR, base: "stable" }, texts("  ## Verification ##\n\n```\nexample\n```\n\n" + LEAD));
  expect(errors(root)).toEqual([expect.stringContaining("between `stable` and the PR")]);
});

test.each(["## Build & test", "## Build `&` *test*"])("reads heading %s as plain text", (heading) => {
  const root = fixture();
  writeDraft(root, "sample", { n: 10, ...PR }, texts(heading + "\n\n" + LEAD));
  const d = loadDrafts(root)
    .filter(isPost)
    .find((d) => d.id === "sample")!;
  expect(checkBaseProof([d], { [d.repo]: { section: "## Build & test", lead: LEAD } })).toEqual([]);
});
