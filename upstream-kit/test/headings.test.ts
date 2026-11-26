// A post to a repository without templates of its own has the headings the build asks for.
import { describe, expect, test } from "bun:test";
import { checkHeadings } from "../src/build.ts";
import { loadDrafts } from "../src/draft.ts";
import { isPost } from "../src/types.ts";
import { fixture, writeDraft } from "./fixture.ts";

const VIEWER = { repo: "example/viewer" };
const PR = { ...VIEWER, kind: "pr", head: "contributor:fix", base: "main" };
const texts = (en: string) => ({ "body.md": en, "note.md": "Note" });
const rules: NonNullable<Parameters<typeof checkHeadings>[1]> = {
  "example/viewer": {
    pr: { headings: ["## Problem", "## Change", "## Scope", "## Verification"], ordered: true },
    issue: {
      headings: ["### Steps to reproduce", "### Expected behavior", "### Actual behavior", "### Version or commit"],
      ordered: false,
    },
  },
};
const errors = (root: string) => checkHeadings(loadDrafts(root).filter(isPost), rules);

describe("headings", () => {
  test("a viewer PR needs Problem, Change, Scope and Verification in this order", () => {
    const root = fixture();
    writeDraft(root, "whole", { n: 10, ...PR }, texts("## Problem\n\nA\n\n## Change\n\n## Scope\n\n## Verification\n\nModel"));
    writeDraft(root, "swapped", { n: 11, ...PR }, texts("## Problem\n\n## Scope\n\n## Change\n\n## Verification"));
    writeDraft(root, "fenced", { n: 12, ...PR }, texts("## Problem\n\n## Change\n\n```\n## Scope\n```\n\n## Verification"));
    expect(errors(root)).toEqual([
      'drafts/swapped/body.md: its headings should come in the order "## Problem", "## Change", "## Scope", "## Verification"',
      'drafts/fenced/body.md: a draft of kind pr to example/viewer needs the headings "## Scope"',
    ]);
  });

  test("a viewer issue needs its four headings in any order, with others between", () => {
    const root = fixture();
    const issue = "### Expected behavior\n\n### Steps to reproduce\n\n### Impact\n\n### Actual behavior\n\n### Version or commit";
    writeDraft(root, "whole", { n: 10, ...VIEWER }, texts(issue));
    writeDraft(root, "short", { n: 11, ...VIEWER }, texts("### Steps to reproduce\n\n### Expected behavior\n\n### Actual behavior"));
    expect(errors(root)).toEqual([
      'drafts/short/body.md: a draft of kind issue to example/viewer needs the headings "### Version or commit"',
    ]);
  });

  test("other repositories, other kinds and archived drafts are not checked", () => {
    const root = fixture(); // its drafts go to o/r with no headings
    writeDraft(root, "said", { n: 10, ...VIEWER, kind: "comment", parent_kind: "pr", parent_number: 1, parent_title: "Fix" });
    writeDraft(root, "dropped", { n: 11, ...PR, status: "archived", archived_reason: "fixed upstream" });
    expect(errors(root)).toEqual([]);
  });
});

test("indented headings with closing markers count", () => {
  const root = fixture();
  writeDraft(root, "indented", { n: 12, ...PR }, texts("## Problem\n\n## Change\n\n## Scope\n\n  ## Verification ##"));
  expect(errors(root)).toEqual([]);
});

test("repository rules distinguish identical slugs across forges", () => {
  const sample = loadDrafts(fixture()).filter(isPost)[0]!;
  const drafts = [
    { ...sample, id: "forge-10", repo: "Example/Tool" },
    { ...sample, id: "forge-11", repo: "Example/Tool", forge: "gitlab.example.org" },
  ];
  const rule = { issue: { headings: ["## Required"], ordered: false } };
  expect(checkHeadings(drafts, { "GITHUB.COM/example/tool": rule })).toEqual([expect.stringContaining("forge-10")]);
  expect(checkHeadings(drafts, { "example/tool": rule })).toEqual([expect.stringContaining("forge-10")]);
  expect(checkHeadings(drafts, { "GiTlAb.example.org/Example/Tool": rule })).toEqual([expect.stringContaining("forge-11")]);
});

test.each(["## Build & test", "## Build `&` *test*"])("reads heading %s as plain text", (heading) => {
  const root = fixture();
  writeDraft(root, "sample", { n: 10, ...PR }, texts(heading + "\n\n" + "text"));
  const d = loadDrafts(root)
    .filter(isPost)
    .find((d) => d.id === "sample")!;
  expect(checkHeadings([d], { [d.repo]: { pr: { headings: ["## Build & test"], ordered: true } } })).toEqual([]);
});
