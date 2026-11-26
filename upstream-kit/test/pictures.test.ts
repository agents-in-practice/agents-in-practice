// A viewer PR or issue shows its reproduction as an image, or says why it has nothing visible to show.
import { describe, expect, test } from "bun:test";
import { checkPictures } from "../src/build.ts";
import { loadDrafts, loadReadable } from "../src/draft.ts";
import { view } from "../src/view.ts";
import { checkScreenshots } from "../src/forge.ts";
import { isPost } from "../src/types.ts";
import { fixture, writeDraft, writeScreenshot } from "./fixture.ts";

const VIEWER = { repo: "example/viewer" };
const PR = { ...VIEWER, kind: "pr", head: "contributor:fix", base: "main" };
const texts = (en: string) => ({ "body.md": en, "note.md": "Note" });
const rules: NonNullable<Parameters<typeof checkPictures>[1]> = { "example/viewer": ["pr", "issue"] };
const errors = (root: string) => checkPictures(loadDrafts(root).filter(isPost), rules);
const SHOT = "![main and this PR](https://github.com/user-attachments/assets/1)";

describe("pictures", () => {
  test("a viewer PR or issue shows an image or says in no_image why it has none", () => {
    const root = fixture();
    writeDraft(root, "markdown", { n: 10, ...PR }, texts(`## Verification\n\n${SHOT}`));
    writeDraft(root, "html", { n: 11, ...VIEWER }, texts('<img width="10" alt="x" src="https://example.com/a.png" />'));
    writeDraft(root, "cost", { n: 12, ...PR, no_image: "only the time changes" }, texts("## Verification"));
    writeDraft(root, "bare", { n: 13, ...VIEWER }, texts("### Actual behavior\n\nThe pixel is 127, 64, 192."));
    writeDraft(root, "fenced", { n: 14, ...PR }, texts(`\`\`\`\n${SHOT}\n\`\`\``));
    writeDraft(root, "both", { n: 15, ...PR, no_image: "only the time changes" }, texts(SHOT));
    expect(errors(root)).toEqual([
      expect.stringContaining("drafts/html:"),
      "drafts/bare: a draft of kind issue to example/viewer shows its reproduction as an image in body.md, or says in meta.yaml's no_image why it has nothing visible to show",
      "drafts/fenced: a draft of kind pr to example/viewer shows its reproduction as an image in body.md, or says in meta.yaml's no_image why it has nothing visible to show",
      "drafts/both: it shows an image, so meta.yaml's no_image is wrong",
    ]);
  });

  test("a screenshot to post counts as an image", () => {
    const root = fixture();
    const shot = { file: "screenshots/a.png", caption: "A" };
    writeDraft(root, "listed", { n: 10, ...VIEWER, screenshots: [shot] }, texts("### Actual behavior"));
    expect(errors(root)).toEqual([]);
  });

  test("no_image is one line", () => {
    const root = fixture();
    writeDraft(root, "long", { n: 10, ...PR, no_image: "one\ntwo" }, texts("## Verification"));
    expect(loadReadable(root).broken.has("long")).toBe(true);
  });

  test("other repositories, comments and archived drafts are not checked", () => {
    const root = fixture(); // its drafts go to o/r and show no image
    writeDraft(root, "said", { n: 10, ...VIEWER, kind: "comment", parent_kind: "pr", parent_number: 1, parent_title: "Fix" });
    writeDraft(root, "dropped", { n: 11, ...PR, status: "archived", archived_reason: "fixed upstream" });
    expect(errors(root)).toEqual([]);
  });
});

test("inline code showing image syntax is not a picture", () => {
  const root = fixture();
  writeDraft(root, "inline", { n: 12, ...PR }, texts("`![alt](img.png)`"));
  expect(errors(root)).toEqual([expect.stringContaining("drafts/inline")]);
});

test("build and preview use the same evidence", () => {
  const root = fixture();
  for (const [i, body] of ['<img src="https://example.com/a.png">', "![](local.png)", SHOT].entries()) {
    writeDraft(root, "sample", { n: 10, ...PR }, texts(body));
    const d = loadDrafts(root)
      .filter(isPost)
      .find((d) => d.id === "sample")!;
    expect(errors(root)).toHaveLength(i === 2 ? 0 : 1);
    expect(/<img [^>]*src=/.test(view(d, undefined).body)).toBe(i === 2);
  }
  for (const ext of ["png", "svg"]) {
    const file = "screenshots/a." + ext;
    writeScreenshot(root, "a." + ext);
    const screenshots = [{ file, caption: "a" }];
    writeDraft(root, "sample", { n: 10, ...PR, screenshots });
    const d = loadReadable(root);
    expect(d.broken.has("sample")).toBe(ext === "svg");
    const post = { ...d.drafts.filter(isPost)[0]!, screenshots };
    expect(checkScreenshots(root, [post]).some((m) => m.includes("unsupported image type"))).toBe(ext === "svg");
    if (ext === "png") {
      expect(errors(root)).toEqual([]);
      expect(
        view(
          d.drafts.find((x) => x.id === "sample")!,
          undefined,
        ).screenshots[0]?.file,
      ).toBe(file);
    }
  }
});
