// Shared by the review page and its tests: no Node APIs, so the page can bundle it.

// What an address points at, in words: the repository, then what in it — "PR #12", "new discussion".
export function place(url: string): [forge: string | null, where: string, what: string] {
  const u = new URL(url),
    parts = u.pathname.split("/").filter(Boolean); // as written: a literal "%" in a branch decodes to nothing
  const forge = u.hostname === "github.com" ? "GitHub" : /(^|\.)gitlab\./.test(u.hostname) ? "GitLab" : null;
  // GitHub: owner/repo/…; GitLab: group/…/project/-/…; any other site is named by its host.
  const cut = forge === "GitHub" ? 2 : forge === "GitLab" ? (parts.includes("-") ? parts.indexOf("-") : parts.length) : 0;
  const [kind = "", n = ""] = parts.slice(forge === "GitLab" ? cut + 1 : cut),
    reply = /^#(issue|discussion|note)/.test(u.hash) ? "comment on " : "";
  const what =
    kind === "issues"
      ? n === "new"
        ? "new issue"
        : `${reply}issue #${n}`
      : kind === "pull"
        ? `${reply}PR #${n}`
        : kind === "merge_requests"
          ? `${reply}MR !${n}`
          : kind === "discussions"
            ? n === "new"
              ? "new discussion" // its category is a fact of its own
              : `${reply ? "comment on discussion" : "discussion"} #${n}`
            : kind === "compare"
              ? "compare branches"
              : kind === "commit"
                ? `commit ${n.slice(0, 7)}`
                : parts.slice(cut).join("/");
  return [forge, cut ? parts.slice(0, cut).join("/") : u.hostname, what];
}
