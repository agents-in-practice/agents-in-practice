import { afterAll } from "bun:test";
import { CHOICES, stage } from "../src/choices.ts";
import { openDecisions } from "../src/decisions.ts";
import { loadDrafts } from "../src/draft.ts";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Tests read their roots until the run ends, so the roots go after all tests; bunfig.toml preloads this
// module so the hook is global (bun test does not emit the process's "exit" event).
const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function tempRoot(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

// A repository root with four drafts: one open, one posted, one archived, one closed with something left.
export function fixture(): string {
  const root = tempRoot("upstream-test-");
  writeDraft(root, "open", { n: 1 });
  writeDraft(root, "sent", { n: 2, posted: "https://github.com/o/r/issues/1" });
  writeDraft(root, "gone", { n: 3, status: "archived", archived_reason: "fixed upstream" });
  writeDraft(root, "partial", {
    n: 4,
    posted: "https://github.com/o/r/issues/2",
    closed: { by: "https://github.com/o/r/pull/3", remaining: "The docs" },
  });
  return root;
}

export function writeDraft(root: string, id: string, meta: Record<string, unknown>, texts = { "body.md": "Body", "note.md": "Note" }) {
  const dir = join(root, "drafts", id);
  mkdirSync(dir, { recursive: true });
  const titles = meta.kind === "comment" ? {} : { title: "Title" };
  const yaml = Object.entries({ kind: "issue", repo: "o/r", ...titles, ...meta })
    .filter(([, v]) => v !== undefined) // a field set to undefined is left out
    .map(([k, v]) => `${k}: ${JSON.stringify(v)}`)
    .join("\n");
  writeFileSync(join(dir, "meta.yaml"), `${yaml}\n`);
  for (const [file, text] of Object.entries(texts)) writeFileSync(join(dir, file), `${text}\n`);
}

// The largest values the page can be given: a thousand drafts and findings, so every count has four digits, and every text the page
// shows made of hundreds of letters with no space to break at.
// A thousand drafts wait for a decision, so that tab and the list count four digits, and a hundred more for the user
// to write by hand; the rest stand at every other stage, so each tab has some.
export const OPEN = 1100;
export const COUNT = 1200;
const DONE = 40;
export const long = (letter: string, n = 300) => letter.repeat(n);
export const WORD = long("W");
export const id = (i: number) => `${String(i).padStart(4, "0")}-${long("x", 200)}`;
const TEXT = `# ${WORD}\n\n${WORD} ${long("W")}\n\n\`${long("m")}\`\n\n[${WORD}](https://example.com/${long("p")})\n\n- ${WORD}\n\n| ${WORD} | ${WORD} |\n| - | - |\n| ${WORD} | ${WORD} |\n\n\`\`\`\n${long("m")}\n\`\`\``;

export function writeScreenshot(root: string, name: string) {
  mkdirSync(join(root, "screenshots"), { recursive: true });
  writeFileSync(
    join(root, "screenshots", name),
    Buffer.from(
      "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c63f8cfc0f01f00050001ff89993d1d0000000049454e44ae426082",
      "hex",
    ),
  );
}

export function extremeFixture(): string {
  const root = tempRoot("upstream-layout-");
  writeScreenshot(root, "shot.png");
  for (let i = 0; i < COUNT; i++) {
    // Sixty-nine repositories, each in every tab, so the rail has more than fit; each name as long as GitHub allows.
    const r = i % 69;
    const repo = `${long("m", 37)}${String(r).padStart(2, "0")}/${long("M", 98)}${String(r).padStart(2, "0")}`;
    const kind = (["issue", "comment", "pr", "discussion"] as const)[i % 4];
    const meta: Record<string, unknown> = {
      n: 8_900 + i, // four digits, as many as eleven hundred drafts have
      kind,
      repo,
      template: WORD,
      labels: [WORD, long("l"), "bug"],
      ...(i >= OPEN || i % 11 === 3 ? { by_hand: WORD } : {}),
      screenshots: [{ file: "screenshots/shot.png", caption: WORD }],
    };
    if (kind === "comment")
      Object.assign(meta, { parent_kind: "issue", parent_number: 9_999_999, parent_title: WORD, parent_comments: 99_999 });
    else Object.assign(meta, { title: WORD });
    if (kind === "pr") Object.assign(meta, { head: `${long("h", 39)}:${long("b", 200)}`, base: long("b", 200) });
    if (kind === "discussion") meta.category = WORD;
    const j = i - OPEN; // past the open ones
    if (j >= 0 && j % 5 === 1) meta.posted = `https://github.com/${repo}/issues/9999999`;
    if (j >= 0 && j % 10 === 1) meta.closed = { by: `https://github.com/${repo}/pull/9999999`, remaining: TEXT };
    if (j >= 0 && j % 20 === 6) meta.closed = { by: `https://github.com/${repo}/pull/9999999` }; // closed, nothing left
    if (j >= 0 && j % 5 === 2) Object.assign(meta, { status: "archived", archived_reason: TEXT });
    // The long texts go to the drafts a view opens: the first ones and the newest, which each tab shows first.
    const text = i < 20 || i >= OPEN - 20 ? TEXT : WORD;
    writeDraft(root, id(i), meta, { "body.md": text, "note.md": text });
  }
  // Findings: a nested forge repository, one naming none, and an archived product.
  for (const [k, more] of [
    [0, `forge: "gitlab.${long("x", 63)}.example"\nrepo: "${long("g", 100)}/${long("m", 39)}/${long("M", 100)}"\n`],
    [1, ""],
    [2, `repo: "${WORD}"\nstatus: "archived"\narchived_reason: ${JSON.stringify(TEXT)}\n`],
  ] as const) {
    const dir = join(root, "drafts", id(COUNT + k));
    mkdirSync(dir);
    writeFileSync(join(dir, "meta.yaml"), `n: ${8_900 + COUNT + k}\nkind: "finding"\ntitle: "${WORD}"\n${more}`);
    writeFileSync(join(dir, "finding.md"), `${TEXT}\n`);
  }
  // Posts kept short in done/, some with a remainder a follow-up took on.
  mkdirSync(join(root, "done"));
  for (let k = 0; k < DONE; k++) {
    const kind = (["issue", "comment", "pr", "discussion"] as const)[k % 4];
    const repo = `${long("m", 39)}/${long("M", 100)}`;
    const meta: Record<string, unknown> = {
      n: 8_900 + COUNT + 3 + k,
      kind,
      repo,
      ...(kind === "comment" ? { parent_kind: "issue", parent_number: 9_999_999, parent_title: WORD } : { title: WORD }),
      posted: `https://github.com/${repo}/issues/9999999`,
      closed: { by: `https://github.com/${repo}/pull/9999999`, ...(k % 2 ? { remaining: TEXT, followup: id(0) } : {}) },
      summary: k < 2 ? TEXT : WORD,
    };
    writeFileSync(
      join(root, "done", `${id(COUNT + 3 + k)}.yaml`),
      Object.entries(meta)
        .map(([key, v]) => `${key}: ${JSON.stringify(v)}\n`)
        .join(""),
    );
  }
  const db = openDecisions(root);
  const drafts = loadDrafts(root);
  for (const [i, d] of drafts.entries()) {
    const offered = CHOICES[stage(d)];
    // The first finding is to be looked into; the others wait.
    const decision =
      d.kind === "finding" ? (d.id === id(COUNT) ? "revise" : null) : i < OPEN ? null : [...offered, null][i % (offered.length + 1)]!;
    if (offered.length) db.decide(d, { decision, note: WORD });
  }
  db.db.close();
  // Drafts an agent is still writing, as long as a folder name may be, which the page names beside the others.
  for (const i of [0, 1]) writeDraft(root, `${long("z", 200)}${i}`, { n: 9_990 + i, colour: WORD }, { "body.md": WORD } as never);
  return root;
}
