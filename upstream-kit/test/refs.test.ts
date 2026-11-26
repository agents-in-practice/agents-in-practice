import { expect, spyOn, test } from "bun:test";
import { githubText, checkRefs, checkClosed, linkify } from "../src/forge.ts";
import { loadDrafts } from "../src/draft.ts";
import { isPost } from "../src/types.ts";
import { fixture, writeDraft } from "./fixture.ts";

test("the tracker with global issue numbers requires URLs outside code", async () => {
  const root = fixture();
  writeDraft(
    root,
    "reply",
    { n: 5, kind: "comment", parent_number: 2, parent_title: "Sample", forge: "issues.chromium.org" },
    { "body.md": "Reproduces #7.", "note.md": "Reviewed." },
  );
  const drafts = loadDrafts(root).filter(isPost);
  expect(await checkRefs(drafts)).toEqual(["reply: write issues.chromium.org issues as URLs, not #N"]);
  const reply = drafts.find((d) => d.id === "reply")!;
  expect(linkify("See #42", reply)).toBe("See #42");
  reply.body = "See https://issues.chromium.org/issues/7. The sample prints `#8`.";

  expect(await checkRefs(drafts)).toEqual([]);

  const code = ["   ~~~~sh", "$1 #17", "~~~", "~~~~", "", "```sh", "$1 #18", "```", "", "``x ` $1 #19``"].join("\n");
  const link = "[Chromium #17](https://issues.chromium.org/issues/17)";
  reply.body = code + "\n\n" + link + " costs $1.";
  expect(githubText(reply.body)).toBe(code + "\n\n" + link + " costs \\$1.");
  expect(await checkRefs(drafts)).toEqual([]);
});

test("a GitLab-shaped path on an unsupported host makes no HTTP request", async () => {
  const client = spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected request"));
  try {
    expect(await checkClosed([{ id: "sample", posted: "https://example.org/o/r/-/issues/42" }])).toEqual([]);
    expect(client).not.toHaveBeenCalled();
  } finally {
    client.mockRestore();
  }
});
