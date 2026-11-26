// A finding: written by the user on the page or by an agent with `bun run finding`, loaded as a draft of its own kind,
// offering to be looked into.
import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkDecisions } from "../src/build.ts";
import { CHOICES, stage } from "../src/choices.ts";
import { openDecisions, type Decisions } from "../src/decisions.ts";
import { loadDrafts, loadReadable } from "../src/draft.ts";
import { BadFinding, createFinding, targetOf } from "../src/finding.ts";
import { startServer } from "../src/server.ts";
import type { Finding, Payload } from "../src/types.ts";
import { view } from "../src/view.ts";
import { fixture } from "./fixture.ts";

const running: (() => void)[] = [];
afterEach(() => running.splice(0).forEach((stop) => stop()));

function writeFinding(root: string, id: string, meta: string, files: Record<string, string> = {}) {
  const dir = join(root, "drafts", id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "meta.yaml"), meta);
  for (const [file, text] of Object.entries(files)) writeFileSync(join(dir, file), text);
}
const found = (root: string, id: string) => loadDrafts(root).find((d) => d.id === id) as Finding;
// What createFinding left in state/ besides the database: the folders it wrote before moving them in.
const leftovers = (root: string) => readdirSync(join(root, "state")).filter((f) => !f.startsWith("decisions.sqlite"));
const dbs = new Map<string, Decisions>();
const make = (root: string, text: string, repo?: string) =>
  createFinding(root, dbs.get(root) ?? dbs.set(root, openDecisions(root)).get(root)!, text, repo);

describe("createFinding", () => {
  test("takes the first line as the title, the rest as its text, and the next free number", () => {
    const root = fixture();
    expect(make(root, "\n# Sidebar stops scrolling\n\nSteps:\n\n1. open #12\n", "o/r")).toEqual({ id: "finding-5", n: 5 });
    expect(found(root, "finding-5")).toMatchObject({
      kind: "finding",
      title: "Sidebar stops scrolling",
      repo: "o/r",
      body: "Steps:\n\n1. open #12",
    });
    // No text past the title, no repository: nothing more is written.
    expect(make(root, "Only a title")).toEqual({ id: "finding-6", n: 6 });
    expect(readdirSync(join(root, "drafts", "finding-6"))).toEqual(["meta.yaml"]);
    expect(found(root, "finding-6")).toMatchObject({ title: "Only a title", body: "" });
    expect(found(root, "finding-6").repo).toBeUndefined();
    expect(leftovers(root)).toEqual([]);
  });

  // meta.yaml refuses YAML that changes a value without showing it; a title holds any of it as written.
  test("keeps a title whose characters mean something in YAML", () => {
    const root = fixture();
    const title = `#1 !tag &a *b "quoted" 'single' key: value \\ back – ✓ 1.0000000000000001 0x10   end`;
    make(root, title);
    expect(found(root, "finding-5").title).toBe(title);
  });

  // Two writers at once, as the page and an agent: each finding gets a number and a folder of its own. Both open the
  // new database at one moment and write without a pause, so they take the same number again and again.
  test("two writers at once lose no finding and share no number", async () => {
    const root = fixture();
    const at = Date.now() + 1500;
    const writer = (who: string) =>
      Bun.spawn([
        "bun",
        "-e",
        `const { createFinding } = await import(${JSON.stringify(join(import.meta.dir, "../src/finding.ts"))});
        const { openDecisions } = await import(${JSON.stringify(join(import.meta.dir, "../src/decisions.ts"))});
        while (Date.now() < ${at});
        const db = openDecisions(${JSON.stringify(root)});
        for (let i = 0; i < 150; i++) createFinding(${JSON.stringify(root)}, db, "${who} " + i);`,
      ]);
    const codes = await Promise.all([writer("a"), writer("b")].map((p) => p.exited));
    expect(codes).toEqual([0, 0]);
    const findings = loadDrafts(root).filter((d) => d.kind === "finding");
    expect(findings).toHaveLength(300);
    expect(new Set(findings.map((d) => d.n)).size).toBe(300);
    expect(leftovers(root)).toEqual([]);
  });

  test("takes a number past one on a draft that does not load yet", () => {
    const root = fixture();
    writeFinding(root, "half-written", "n: 40\nkind: issue\n");
    expect(make(root, "Next").n).toBe(41);
  });

  test("reserves past a number with whitespace before the YAML colon", () => {
    const root = fixture();
    writeFinding(root, "sample", "n : 5\nkind: finding\ntitle: Sample\n");
    expect(make(root, "Next").n).toBe(6);
  });

  // An agent writing a draft by hand takes its number with `bun run number`: neither takes the other's.
  test("a number given out is given to no other draft, used or not", () => {
    const root = fixture();
    const db = openDecisions(root);
    expect(db.reserve(() => 4)).toBe(5); // for a draft an agent is about to write by hand
    expect(make(root, "Next").n).toBe(6);
    expect(db.reserve(() => 0)).toBe(7);
  });

  test("refuses a finding with nothing said and a repository it cannot name", () => {
    const root = fixture();
    expect(() => make(root, " \n\n ")).toThrow(BadFinding);
    for (const target of [
      "ftp://host.com/o/r",
      "javascript:x",
      "file:///etc",
      "http:/broken",
      "https://",
      "gitlab.com//",
      "https://github.com/a//b",
      "https://github.com/a//../b",
      "https://github.com/a/../b",
      "https://github.com/docs/%2e%2e/example/tool",
      "https://github.com/docs/.%2E/example/tool",
      "https://github.com/topics/typescript",
      "https://codeberg.org/explore/repos",
      "https://gitlab.com/groups/gitlab-org/-/issues",
      "https://gitlab.com/api/v4/projects",
      "https://gitlab.com/oauth/authorize",
      "https://gitlab.com/.well-known/openid-configuration",
      "https://gitlab.com/example/lib/-",
      "https://salsa.debian.org/projects/123456",
      "https://salsa.debian.org/projects/123456/-/issues/1",
      "https://salsa.debian.org/-/p/123456",
      "https://salsa.debian.org/team/packages/tool/-",
      "https://chromium-review.googlesource.com/dashboard/self",
      "https://crbug.com/not-a-number",
      "a\nb",
      "\nA",
      "x\u0000y",
      "https://bad host/o/r",
    ]) {
      expect(() => make(root, "Broken", target)).toThrow(BadFinding);
    }
    expect(readdirSync(join(root, "drafts"))).toHaveLength(4);
    expect(leftovers(root)).toEqual([]);
  });

  test.each([
    ["o/r", { repo: "o/r" }],
    ["  o.x/r-y  ", { repo: "o.x/r-y" }],
    ["https://github.com/example/tool/issues/12#note", { repo: "example/tool" }],
    ["https://github.com/actions/checkout/issues/1", { repo: "actions/checkout" }],
    ["github.com/example/tool.git", { repo: "example/tool" }],
    ["gitlab.com/o/sub/issues/-/tree/main", { repo: "o/sub/issues", forge: "gitlab.com" }],
    ["https://gitlab.com/org/sub/issues/project", { repo: "org/sub/issues/project", forge: "gitlab.com" }],
    ["https://gitlab.com/org/sub/issues/project/-/issues/9", { repo: "org/sub/issues/project", forge: "gitlab.com" }],
    ["gitlab.com/o/r", { repo: "o/r", forge: "gitlab.com" }],
    ["https://GITLAB.gnome.org/group/sub/project/-/issues/1?q=x#a", { repo: "group/sub/project", forge: "gitlab.gnome.org" }],
    ["https://gitlab.com/gitlab-org/gitlab/-/merge_requests/1/diffs", { repo: "gitlab-org/gitlab", forge: "gitlab.com" }],
    ["https://gitlab.com/gitlab-org/gitlab/-/issues/1", { repo: "gitlab-org/gitlab", forge: "gitlab.com" }],
    ["https://gitlab.com/gitlab-org/gitlab/-/commits/master", { repo: "gitlab-org/gitlab", forge: "gitlab.com" }],
    ["https://gitlab.com/gitlab-org/gitlab/-/tree/master", { repo: "gitlab-org/gitlab", forge: "gitlab.com" }],
    [
      "https://gitlab.com/gitlab-org/creator-pairing/rails-app/issues",
      { repo: "gitlab-org/creator-pairing/rails-app/issues", forge: "gitlab.com" },
    ],
    [
      "https://gitlab.com/gitlab-org/creator-pairing/rails-app/issues/-/issues/1",
      { repo: "gitlab-org/creator-pairing/rails-app/issues", forge: "gitlab.com" },
    ],
    ["https://gitlab.com/gitlab-org/ci-cd/runner-tools/releases", { repo: "gitlab-org/ci-cd/runner-tools/releases", forge: "gitlab.com" }],
    ["https://gitlab.com/org/sub/compare/tool.git", { repo: "org/sub/compare/tool", forge: "gitlab.com" }],
    ["https://foss.heptapod.net/example/lib/-/merge_requests/7", { repo: "example/lib", forge: "foss.heptapod.net" }],
    ["https://salsa.debian.org/team/packages/tool", { repo: "team/packages/tool", forge: "salsa.debian.org" }],
    ["https://salsa.debian.org/team/packages/tool/-/merge_requests/13", { repo: "team/packages/tool", forge: "salsa.debian.org" }],
    ["https://code.example/project/-/issues/1", { repo: "project", forge: "code.example" }],
    ["https://git.savannah.gnu.org/cgit/emacs.git", { repo: "cgit/emacs.git", forge: "git.savannah.gnu.org" }],
    ["https://git.sr.ht/~example/tool", { repo: "~example/tool", forge: "git.sr.ht" }],
    ["https://codeberg.org/o/r.git", { repo: "o/r", forge: "codeberg.org" }],
    ["https://codeberg.org/example-org/tool/src/branch/master/file.sh", { repo: "example-org/tool", forge: "codeberg.org" }],
    ["https://codeberg.org/example-org/tool/issues", { repo: "example-org/tool", forge: "codeberg.org" }],
    ["https://pdfium.googlesource.com/pdfium/", { repo: "pdfium", forge: "pdfium.googlesource.com" }],
    ["pdfium.googlesource.com/pdfium", { repo: "pdfium", forge: "pdfium.googlesource.com" }],
    ["pdfium.googlesource.com/pdfium/", { repo: "pdfium", forge: "pdfium.googlesource.com" }],
    ["https://pdfium.googlesource.com/pdfium/+/refs/heads/main/core", { repo: "pdfium", forge: "pdfium.googlesource.com" }],
    ["https://pdfium.googlesource.com/pdfium/+log", { repo: "pdfium", forge: "pdfium.googlesource.com" }],
    ["https://pdfium.googlesource.com/pdfium/+refs", { repo: "pdfium", forge: "pdfium.googlesource.com" }],
    ["https://pdfium.googlesource.com/pdfium/%2Blog", { repo: "pdfium", forge: "pdfium.googlesource.com" }],
    ["https://gerrit.googlesource.com/gitiles/", { repo: "gitiles", forge: "gerrit.googlesource.com" }],
    [
      "https://gerrit.googlesource.com/a/gitiles/+log/refs/heads/master?n=10&format=JSON",
      { repo: "gitiles", forge: "gerrit.googlesource.com" },
    ],
    ["https://chromium.googlesource.com/chromium/src/+log/main", { repo: "chromium/src", forge: "chromium.googlesource.com" }],
    ["https://chromium.googlesource.com/chromium/src/+blame/main/a.cc", { repo: "chromium/src", forge: "chromium.googlesource.com" }],
    ["https://chromium-review.googlesource.com/c/chromium/src/+/1001", { repo: "chromium/src", forge: "chromium.googlesource.com" }],
    ["https://chromium-review.googlesource.com/a/c/chromium/src/+/1001", { repo: "chromium/src", forge: "chromium.googlesource.com" }],
    ["https://issues.chromium.org/issues/123", { repo: "issues.chromium.org", forge: "issues.chromium.org" }],
    ["https://issues.chromium.org/u/1/issues/1002?pli=1", { repo: "issues.chromium.org", forge: "issues.chromium.org" }],
    ["https://crbug.com/1003", { repo: "issues.chromium.org", forge: "issues.chromium.org" }],
    ["https://crbug.com/pdfium/1004", { repo: "issues.chromium.org", forge: "issues.chromium.org" }],
    ["crbug.com/1003", { repo: "issues.chromium.org", forge: "issues.chromium.org" }],
    ["https://bugs.chromium.org/p/chromium/issues/detail?id=1005#c21", { repo: "issues.chromium.org", forge: "issues.chromium.org" }],
    ["bugs.chromium.org/p/pdfium/issues/detail?id=1004", { repo: "issues.chromium.org", forge: "issues.chromium.org" }],
    [" Android Emulator ", { repo: "Android Emulator" }],
    ["Counter-Strike: Global Offensive", { repo: "Counter-Strike: Global Offensive" }],
    ["NieR:Automata", { repo: "NieR:Automata" }],
    ["  ", {}],
  ] as const)("reads %j", (given, target) => expect(targetOf(given)).toEqual(target));

  test.each([
    "a\nb",
    "repo\r",
    "a\u0000b",
    "a\tb",
    "a\u2028b",
    "javascript:alert(1)",
    "file:///x",
    "ftp://x/y",
    "//example.org/x",
    "https:example.org",
    "https://",
    "https:///path",
    "https://bad host",
    "https://x/%zz",
    "https://user:secret@example.org/o/r",
    "https://github.com/owner",
  ])("rejects %j", (input) => {
    expect(() => targetOf(input)).toThrow(BadFinding);
  });
});

describe("loading", () => {
  test("a finding offers to be looked into, and once archived to be taken up again", () => {
    const root = fixture();
    writeFinding(root, "f", 'n: 9\nkind: finding\ntitle: "Broken"\n');
    writeFinding(root, "g", 'n: 10\nkind: finding\ntitle: "Old"\nstatus: archived\narchived_reason: "fixed upstream"\n');
    const [f, g] = [found(root, "f"), found(root, "g")];
    expect([stage(f), CHOICES[stage(f)]]).toEqual(["finding", ["revise", "later", "drop"]]);
    expect([stage(g), CHOICES[stage(g)]]).toEqual(["archived", ["pursue", "accept"]]);
    expect(view(f, undefined)).toMatchObject({ kind: "finding", title: "Broken", repo: "", where: "", body: "", note: "" });
  });

  // What was found comes from anywhere: a log, a page, the user's typing.
  test("a finding's text shows its HTML as text and links only to the web", () => {
    const root = fixture();
    const text =
      "<img src=x onerror=alert(1)> [a](javascript:alert(1)) ![i](data:x) <script>1</script> [ok](https://ok.example) #3 !4 o/../r#8 o/sub/r#7 a/..#6 topics/typescript#13";
    for (const i of [0, 1]) {
      make(root, `Broken ${i}\n${text}`, "o/r");
      const body = view(found(root, `finding-${5 + i}`), undefined).body;
      expect(body).not.toMatch(/<img src|<script|javascript:|data:/);
      expect(body).toContain("&lt;img src=x onerror=alert(1)&gt;");
      expect(body.match(/<a\b[^>]*>[\s\S]*?<\/a>/g)).toEqual([
        "<a>a</a>",
        '<a href="https://ok.example">ok</a>',
        '<a href="https://github.com/o/r/issues/3">#3</a>',
      ]);
      for (const plain of ["!4", "o/../r#8", "o/sub/r#7", "a/..#6", "topics/typescript#13"]) expect(body).toContain(plain);
    }
  });

  test("autolinks qualified and bare references once per token across forges", () => {
    const root = fixture();
    writeFinding(root, "cb", "n: 11\nkind: finding\ntitle: x\nrepo: o/r\nforge: codeberg.org\n", {
      "finding.md": "See other/project-#3 example%2Dorg/tool#7 rus%74-lang/rust#3 a/..#6 !4 #5\n",
    });
    const cb = view(found(root, "cb"), undefined);
    expect(cb.body.match(/<a\b[^>]*>[\s\S]*?<\/a>/g)).toEqual([
      '<a href="https://codeberg.org/other/project-/issues/3">other/project-#3</a>',
      '<a href="https://codeberg.org/o/r/issues/5">#5</a>',
    ]);
    expect(cb.body).toContain("example%2Dorg/tool#7 rus%74-lang/rust#3 a/..#6 !4");

    writeFinding(root, "gl", "n: 12\nkind: finding\ntitle: x\nrepo: o/sub/r\nforge: gitlab.com\n", {
      "finding.md":
        "See gitlab-org/gitlab!1234 groups/foo#13 api/v4/projects#13 oauth/authorize#17 .well-known/openid-configuration#7 group/project/-/issues#3 a/..#6 !4-!6 #5-#7 100%#23 100%!24\n",
    });
    const gl = view(found(root, "gl"), undefined);
    expect(gl.body.match(/<a\b[^>]*>[\s\S]*?<\/a>/g)).toEqual([
      '<a href="https://gitlab.com/gitlab-org/gitlab/-/merge_requests/1234">gitlab-org/gitlab!1234</a>',
      '<a href="https://gitlab.com/o/sub/r/-/merge_requests/4">!4</a>',
      '<a href="https://gitlab.com/o/sub/r/-/merge_requests/6">!6</a>',
      '<a href="https://gitlab.com/o/sub/r/-/issues/5">#5</a>',
      '<a href="https://gitlab.com/o/sub/r/-/issues/7">#7</a>',
      '<a href="https://gitlab.com/o/sub/r/-/issues/23">#23</a>',
      '<a href="https://gitlab.com/o/sub/r/-/merge_requests/24">!24</a>',
    ]);
    expect(gl.body).toContain(
      "groups/foo#13 api/v4/projects#13 oauth/authorize#17 .well-known/openid-configuration#7 group/project/-/issues#3 a/..#6",
    );

    writeFinding(root, "wwwgh", "n: 15\nkind: finding\ntitle: x\nrepo: o/r\nforge: www.github.com\n", {
      "finding.md": "See #7 **#8** “#9” actions/checkout#1\n",
    });
    const wwwgh = view(found(root, "wwwgh"), undefined);
    expect([wwwgh.forge, wwwgh.where, wwwgh.body.match(/<a\b[^>]*>[\s\S]*?<\/a>/g)]).toEqual([
      "github.com",
      "https://github.com/o/r",
      [
        '<a href="https://github.com/o/r/issues/7">#7</a>',
        '<a href="https://github.com/o/r/issues/8">#8</a>',
        '<a href="https://github.com/o/r/issues/9">#9</a>',
        '<a href="https://github.com/actions/checkout/issues/1">actions/checkout#1</a>',
      ],
    ]);

    writeFinding(root, "act", "n: 16\nkind: finding\ntitle: x\nrepo: actions/checkout\n", { "finding.md": "See #1\n" });
    const act = view(found(root, "act"), undefined);
    expect([act.forge, act.where, act.body.match(/<a\b[^>]*>[\s\S]*?<\/a>/g)]).toEqual([
      "github.com",
      "https://github.com/actions/checkout",
      ['<a href="https://github.com/actions/checkout/issues/1">#1</a>'],
    ]);

    writeFinding(root, "hp", "n: 13\nkind: finding\ntitle: x\nrepo: o/r\nforge: foss.heptapod.net\n", {
      "finding.md": "See a/..#6 other/repo!9 !4\n",
    });
    const hp = view(found(root, "hp"), undefined);
    expect(hp.body.match(/<a\b[^>]*>[\s\S]*?<\/a>/g)).toEqual([
      '<a href="https://foss.heptapod.net/other/repo/-/merge_requests/9">other/repo!9</a>',
      '<a href="https://foss.heptapod.net/o/r/-/merge_requests/4">!4</a>',
    ]);
    expect(hp.body).toContain("a/..#6");

    writeFinding(root, "bad", "n: 14\nkind: finding\ntitle: x\nrepo: o/..\n", { "finding.md": "See #3\n" });
    const bad = view(found(root, "bad"), undefined);
    expect([bad.forge, bad.where, bad.body.match(/<a\b/g)]).toEqual(["", "", null]);

    writeFinding(root, "norepo", "n: 17\nkind: finding\ntitle: x\n", { "finding.md": "See example/hello-world#1 and #3\n" });
    const norepo = view(found(root, "norepo"), undefined);
    expect([norepo.forge, norepo.where, norepo.body.match(/<a\b[^>]*>[\s\S]*?<\/a>/g)]).toEqual([
      "",
      "",
      ['<a href="https://github.com/example/hello-world/issues/1">example/hello-world#1</a>'],
    ]);

    writeFinding(root, "prod", "n: 18\nkind: finding\ntitle: x\nrepo: NVIDIA\n", { "finding.md": "See example/hello-world#1 and #3\n" });
    const prod = view(found(root, "prod"), undefined);
    expect([prod.forge, prod.where, prod.body.match(/<a\b/g)]).toEqual(["", "", null]);

    const salsaMr = "https://salsa.debian.org/team/packages/tool/-/merge_requests/13";
    const salsaTarget = targetOf(salsaMr);
    writeFinding(root, "salsa", `n: 19\nkind: finding\ntitle: x\nrepo: ${salsaTarget.repo}\nforge: ${salsaTarget.forge}\n`, {
      "finding.md": "See !13\n",
    });
    const salsa = view(found(root, "salsa"), undefined);
    expect([salsa.where, targetOf(salsa.where), salsa.body.match(/<a\b/g)]).toEqual([
      "https://salsa.debian.org/team/packages/tool",
      salsaTarget,
      null,
    ]);
  });

  test("checkRefs catches emphasized, smart-quoted, punctuated, and nested GitLab references", async () => {
    const { checkRefs } = await import("../src/forge.ts");
    const chromiumErrors = await checkRefs([
      { id: "c1", kind: "comment", repo: "pdfium/pdfium", forge: "issues.chromium.org", body: "See **#42**" } as any,
      { id: "c2", kind: "comment", repo: "pdfium/pdfium", forge: "issues.chromium.org", body: "See “#43”" } as any,
      { id: "c3", kind: "comment", repo: "pdfium/pdfium", forge: "issues.chromium.org", body: "See issue-#456" } as any,
      { id: "c4", kind: "comment", repo: "pdfium/pdfium", forge: "issues.chromium.org", body: "See issue...#457." } as any,
      { id: "c5", kind: "comment", repo: "pdfium/pdfium", forge: "issues.chromium.org", body: "Stalls at 100%#23" } as any,
    ]);
    expect(chromiumErrors).toEqual([
      "c1: write issues.chromium.org issues as URLs, not #N",
      "c2: write issues.chromium.org issues as URLs, not #N",
      "c3: write issues.chromium.org issues as URLs, not #N",
      "c4: write issues.chromium.org issues as URLs, not #N",
      "c5: write issues.chromium.org issues as URLs, not #N",
    ]);
    const originalFetch = globalThis.fetch;
    const seen: string[] = [];
    globalThis.fetch = (async (url: string | URL | Request) => {
      seen.push(String(url));
      return new Response("not found", { status: 404 });
    }) as typeof fetch;
    try {
      const ghInvalid = await checkRefs([{ id: "gh1", kind: "issue", repo: "o/r", body: "See topics/typescript#13" } as any]);
      expect(ghInvalid).toEqual(["gh1: topics/typescript#13 is not a valid GitHub repository reference"]);
      const glErrors = await checkRefs([
        {
          id: "g1",
          kind: "issue",
          repo: "o/r",
          forge: "gitlab.com",
          body: "See **#11** #12-#14 !15-!16 100%#23 100%!24 *gitlab-org/security/gitlab!22* gitlab-org/security/gitlab#33 groups/example#13 rus%74-lang/rust#99",
        } as any,
      ]);
      expect(seen).toEqual([
        "https://gitlab.com/api/v4/projects/gitlab-org%2Fsecurity%2Fgitlab/issues/33",
        "https://gitlab.com/api/v4/projects/gitlab-org%2Fsecurity%2Fgitlab/merge_requests/22",
        "https://gitlab.com/api/v4/projects/o%2Fr/issues/11",
        "https://gitlab.com/api/v4/projects/o%2Fr/issues/12",
        "https://gitlab.com/api/v4/projects/o%2Fr/issues/14",
        "https://gitlab.com/api/v4/projects/o%2Fr/issues/23",
        "https://gitlab.com/api/v4/projects/o%2Fr/merge_requests/15",
        "https://gitlab.com/api/v4/projects/o%2Fr/merge_requests/16",
        "https://gitlab.com/api/v4/projects/o%2Fr/merge_requests/24",
      ]);
      expect(glErrors).toContain("g1: groups/example#13 is not a valid gitlab.com repository reference");
      expect(glErrors).toHaveLength(10);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test.each([
    ["a host alone", "n: 9\nkind: finding\ntitle: x\nforge: gitlab.com\n", {}, "forge needs repo"],
    ["an unsafe host", "n: 9\nkind: finding\ntitle: x\nrepo: o/r\nforge: Example.org/path\n", {}, "a domain hostname"],
    [
      "a finding with a stored redirect-only repo",
      "n: 9\nkind: finding\ntitle: x\nrepo: projects/123456\nforge: salsa.debian.org\n",
      {},
      "not a valid repository path",
    ],
    [
      "a finding with a stored /-/p redirect",
      "n: 9\nkind: finding\ntitle: x\nrepo: -/p/123456\nforge: salsa.debian.org\n",
      {},
      "not a valid repository path",
    ],
    ["no title", "n: 9\nkind: finding\n", {}, "title is missing"],
    ["a title of two lines", 'n: 9\nkind: finding\ntitle: "a\\nb"\n', {}, "title should be one line"],
    ["a post's field", 'n: 9\nkind: finding\ntitle: "x"\ntemplate: "x"\n', {}, "a finding has no template"],
    [
      "a post's text beside it",
      'n: 9\nkind: finding\ntitle: "x"\n',
      { "body.md": "Body" },
      "unexpected body.md; a finding holds meta.yaml, finding.md",
    ],
    ["an empty text", 'n: 9\nkind: finding\ntitle: "x"\n', { "finding.md": " \n" }, "finding.md is empty"],
    [
      "an archived one with no reason",
      'n: 9\nkind: finding\ntitle: "x"\nstatus: archived\n',
      {},
      "an archived finding needs archived_reason",
    ],
    ["a taken number", 'n: 1\nkind: finding\ntitle: "x"\n', {}, "n 1 is taken"],
    // Made into a post, it holds what a post does.
    [
      "a post with a finding's text",
      "n: 9\nkind: issue\nrepo: o/r\ntitle: x\n",
      { "body.md": "B", "note.md": "N", "finding.md": "F" },
      "unexpected finding.md",
    ],
    [
      "a post with a finding-only plain product repo",
      'n: 9\nkind: issue\nrepo: "Android Emulator"\ntitle: x\n',
      { "body.md": "B", "note.md": "N" },
      "repo",
    ],
    [
      "a post with a finding-only forge",
      "n: 9\nkind: issue\nrepo: o/r\nforge: codeberg.org\ntitle: x\n",
      { "body.md": "B", "note.md": "N" },
      "forge",
    ],
  ])("fail on %s", (_, meta, files, message) => {
    const root = fixture();
    writeFinding(root, "zz", meta, files);
    expect(() => loadDrafts(root)).toThrow(message);
    expect(loadReadable(root).drafts).toHaveLength(4);
  });

  test("done records still reject finding-only plain product repos and unsupported forges", () => {
    const root = fixture();
    mkdirSync(join(root, "done"), { recursive: true });
    writeFileSync(
      join(root, "done", "x1.yaml"),
      'n: 90\nkind: issue\nrepo: "Android Emulator"\ntitle: x\nposted: https://github.com/o/r/issues/1\nclosed:\n  by: https://github.com/o/r/pull/6\nsummary: Fixed.\n',
    );
    writeFileSync(
      join(root, "done", "x2.yaml"),
      "n: 91\nkind: issue\nrepo: o/r\nforge: codeberg.org\ntitle: x\nposted: https://github.com/o/r/issues/2\nclosed:\n  by: https://github.com/o/r/pull/6\nsummary: Fixed.\n",
    );
    writeFileSync(
      join(root, "done", "x3.yaml"),
      "n: 92\nkind: issue\nrepo: o/r\nforge: gitlab.com\ntitle: x\nposted: https://gitlab.com/o/r/-/issues/2\nclosed:\n  by: https://gitlab.com/o/r/-/merge_requests/6\nsummary: Fixed.\n",
    );
    const { broken, drafts } = loadReadable(root);
    expect(broken.get("x1")).toEqual(["done/x1.yaml: repo should be owner/name"]);
    expect(broken.get("x2")).toEqual(["done/x2.yaml: forge should be gitlab.com | gitlab.gnome.org | issues.chromium.org"]);
    expect(drafts.some((d) => d.id === "x3")).toBe(true);
  });

  test("the build counts a choice on a finding as a choice on a draft", () => {
    const root = fixture();
    const { id } = make(root, "Broken");
    expect(checkDecisions(loadDrafts(root), [id])).toEqual([]);
  });
});

describe("the page's finding", () => {
  function serve() {
    const root = fixture();
    const s = startServer({ root, port: 0 });
    running.push(s.stop);
    const at = `http://127.0.0.1:${s.server.port}`;
    const post = (body: unknown, origin = at) =>
      fetch(`${at}/api/finding`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: origin },
        body: JSON.stringify(body),
      });
    return { root, at, post };
  }

  test.each([
    ["https://github.com/o/r", "o/r", "github.com", "https://github.com/o/r", "https://github.com/o/r/issues/3", ""],
    [
      "gitlab.com/o/sub/r/-/issues/1",
      "o/sub/r",
      "gitlab.com",
      "https://gitlab.com/o/sub/r",
      "https://gitlab.com/o/sub/r/-/issues/3",
      "https://gitlab.com/o/sub/r/-/merge_requests/4",
    ],
    ["https://pdfium.googlesource.com/pdfium/", "pdfium", "pdfium.googlesource.com", "https://pdfium.googlesource.com/pdfium", "", ""],
    ["https://git.sr.ht/~example/tool", "~example/tool", "git.sr.ht", "https://git.sr.ht/~example/tool", "", ""],
    ["pdfium.googlesource.com/pdfium", "pdfium", "pdfium.googlesource.com", "https://pdfium.googlesource.com/pdfium", "", ""],
    ["https://pdfium.googlesource.com/pdfium/+log", "pdfium", "pdfium.googlesource.com", "https://pdfium.googlesource.com/pdfium", "", ""],
    ["NVIDIA", "NVIDIA", "", "", "", ""],
    ["https://issues.chromium.org/issues/7", "issues.chromium.org", "issues.chromium.org", "https://issues.chromium.org", "", ""],
  ])("records %s for investigation", async (input, repo, forge, where, issue, mr) => {
    const { root, at, post } = serve();
    const r = await post({ text: "Broken\nsee #3 and !4", repo: input });
    expect([r.status, await r.json()]).toEqual([200, { id: "finding-5", n: 5 }]);
    const drafts = ((await (await fetch(`${at}/api/drafts`)).json()) as Payload).drafts;
    const finding = drafts.find((d) => d.id === "finding-5")!;
    expect(finding).toMatchObject({ kind: "finding", stage: "finding", decision: "revise", repo, forge, where });
    expect(found(root, finding.id).forge).toBe(forge && forge !== "github.com" ? forge : undefined);
    if (forge) expect(finding.hay).toContain(forge);
    const expectedLinks = [...(issue ? [`<a href="${issue}">#3</a>`] : []), ...(mr ? [`<a href="${mr}">!4</a>`] : [])];
    expect([...(finding.body.match(/<a\b[^>]*>[\s\S]*?<\/a>/g) ?? [])]).toEqual(expectedLinks);
    if (!issue) expect(finding.body).toContain("#3");
    if (!mr) expect(finding.body).toContain("!4");
    expect(readdirSync(join(root, "drafts")).filter((id) => id.startsWith("finding-"))).toEqual(["finding-5"]);
  });

  // Written whole or not at all: a finding the agent would not be handed is taken back.
  test("is taken back when its decision cannot be recorded", async () => {
    const { root, post } = serve();
    const db = new Database(join(root, "state", "decisions.sqlite"));
    db.run("DROP TABLE choice");
    db.close();
    const r = await post({ text: "Broken", repo: "" });
    expect([r.status, ((await r.json()) as { error: string }).error]).toEqual([500, expect.stringContaining("nothing was written")]);
    expect(readdirSync(join(root, "drafts"))).toHaveLength(4);
  });

  test("names what it refuses, and writes nothing", async () => {
    const { root, post } = serve();
    for (const [body, status, error] of [
      [{ text: "  ", repo: "" }, 400, "a finding needs at least a line"],
      [{ text: "Broken", repo: "javascript:bad" }, 400, "HTTP(S) URL"],
      [{ text: "Broken" }, 400, "expected {text"],
      [{ text: 1, repo: "" }, 400, "expected {text"],
    ] as const) {
      const r = await post(body);
      expect([r.status, ((await r.json()) as { error: string }).error]).toEqual([status, expect.stringContaining(error)]);
    }
    expect((await post({ text: "Broken", repo: "" }, "http://evil.example")).status).toBe(403);
    expect(readdirSync(join(root, "drafts"))).toHaveLength(4);
    expect(openDecisions(root).ids()).toEqual([]);
  });
});

test("every draft Markdown field escapes HTML and filters URLs while copy retains the post", () => {
  const text = "<script></script> <b>raw</b> [test](javascript:unused) ![bad](data:unused) ![safe](https://example.org/image.png)";
  const d = {
    id: "draft",
    n: 1,
    changed: 0,
    kind: "issue",
    title: "Title",
    repo: "o/r",
    body: text,
    note: text,
    by_hand: text,
    archived_reason: text,
    closed: { by: "https://example.org", remaining: text },
  } as const;
  const post = view(d, undefined);
  const done = view({ ...d, finished: true, posted: "https://example.org", summary: text }, undefined);
  const finding = view({ ...d, kind: "finding" }, undefined);
  for (const field of [
    post.body,
    post.note,
    post.by_hand,
    post.archived_reason,
    post.closed?.remaining,
    done.closed?.remaining,
    done.summary,
    finding.body,
  ]) {
    expect(field).toContain("&lt;script&gt;");
    expect(field).not.toMatch(/<script|<b>|javascript:|data:/);
    expect(field).toContain('src="https://example.org/image.png"');
  }
  expect(post.postText).toBe(text);
});
