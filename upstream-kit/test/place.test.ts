import { expect, test } from "bun:test";
import { where } from "../src/forge.ts";
import { place } from "../src/place.ts";
import type { Post } from "../src/types.ts";

test("an address reads as its forge, repository and what in it", () => {
  const cases: [string, ReturnType<typeof place>][] = [
    ["https://github.com/o/r/issues/new", ["GitHub", "o/r", "new issue"]],
    ["https://github.com/o/r/issues/12", ["GitHub", "o/r", "issue #12"]],
    ["https://github.com/o/r/issues/12#issuecomment-34", ["GitHub", "o/r", "comment on issue #12"]],
    ["https://github.com/o/r/pull/12", ["GitHub", "o/r", "PR #12"]],
    ["https://github.com/o/r/pull/12#issuecomment-34", ["GitHub", "o/r", "comment on PR #12"]],
    ["https://github.com/o/r/discussions/new?category=ideas", ["GitHub", "o/r", "new discussion"]],
    ["https://github.com/o/r/discussions/12", ["GitHub", "o/r", "discussion #12"]],
    ["https://github.com/o/r/discussions/12#discussioncomment-34", ["GitHub", "o/r", "comment on discussion #12"]],
    ["https://github.com/o/r/compare/main...me:fix/x", ["GitHub", "o/r", "compare branches"]],
    ["https://github.com/o/r/commit/abcdef0123456789abcdef0123456789abcdef01", ["GitHub", "o/r", "commit abcdef0"]],
    ["https://gitlab.gnome.org/group/sub/project", ["GitLab", "group/sub/project", ""]],
    ["https://gitlab.gnome.org/example/project/-/issues/new", ["GitLab", "example/project", "new issue"]],
    ["https://gitlab.gnome.org/example/project/-/issues/42", ["GitLab", "example/project", "issue #42"]],
    ["https://gitlab.gnome.org/example/sub/project/-/merge_requests/7", ["GitLab", "example/sub/project", "MR !7"]],
    ["https://issues.chromium.org/issues/42", [null, "issues.chromium.org", "issue #42"]],
    ["https://github.com/o/r/wiki/Page", ["GitHub", "o/r", "wiki/Page"]],
    ["https://github.com/o/r/compare/main...u:fix/%25coverage", ["GitHub", "o/r", "compare branches"]],
    ["https://github.com/o/r/compare/main...u:fix/%coverage", ["GitHub", "o/r", "compare branches"]],
  ];
  for (const [url, expected] of cases) expect([url, place(url)]).toEqual([url, expected]);
});

test("a branch's %, # and ? stay inside the address of its comparison", () => {
  const d = { kind: "pr", repo: "o/r", base: "main", head: "u:fix/%co#v?x" } as Post;
  const url = new URL(where(d));
  expect(url.pathname).toBe("/o/r/compare/main...u:fix/%25co%23v%3Fx");
  expect(url.hash + url.search).toBe("");
  expect(place(url.href)).toEqual(["GitHub", "o/r", "compare branches"]);
});

test("a comment on GitLab goes to the issue or merge request it answers", () => {
  const comment = (parent_kind: "issue" | "pr") =>
    ({ kind: "comment", forge: "gitlab.com", repo: "g/p", parent_kind, parent_number: 7 }) as Post;
  expect(place(where(comment("issue")))).toEqual(["GitLab", "g/p", "issue #7"]);
  expect(place(where(comment("pr")))).toEqual(["GitLab", "g/p", "MR !7"]);
});
