import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { isAlias, isNode, isScalar, parseDocument, visit } from "yaml";
import { isForgeRepo } from "./forge.ts";
import { KINDS, PARENT_KINDS, type Draft, type Screenshot } from "./types.ts";

import { isRasterImage, screenshotDigest } from "./images.ts";

export const TEXTS = { body: "body.md", note: "note.md" } as const;
const FILES = new Set(["meta.yaml", ...Object.values(TEXTS)]);
// A finding's text past its title; a finding the title says all of has none.
export const FINDING_TEXT = "finding.md";
export const ID = /^[a-z0-9][a-z0-9-]*$/;

const isString = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
const isLine = (v: unknown): v is string => isString(v) && !/[\r\n]/.test(v);
const isCount = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0;
const isStrings = (v: unknown) => Array.isArray(v) && v.every(isString);
// A whole address the page can name and link: the review page reads it with URL.
const isUrl = (v: unknown): v is string => typeof v === "string" && v.startsWith("https://") && URL.canParse(v);
const oneOf = (values: readonly string[]) => (v: unknown) => typeof v === "string" && values.includes(v);
const isClosed = (v: unknown) => {
  const c = v as Record<string, unknown> | null;
  return (
    typeof c === "object" &&
    c !== null &&
    isUrl(c.by) &&
    Object.keys(c).every((k) => k === "by" || ((k === "remaining" || k === "followup") && isString(c[k])))
  );
};
// The path the page asks for and the server serves: one file straight in screenshots/.
const SHOT = /^screenshots\/[\w.-]+$/;
const isScreenshots = (v: unknown) =>
  Array.isArray(v) &&
  v.every(
    (s: Record<string, unknown>) =>
      typeof s === "object" &&
      s !== null &&
      isString(s.caption) &&
      typeof s.file === "string" &&
      SHOT.test(s.file) &&
      isRasterImage(s.file) &&
      Object.keys(s).length === 2,
  );

// The forges besides github.com and the kinds of draft the tooling can say where to post on each.
export const FORGE_KINDS: Record<string, string[]> = {
  "gitlab.com": ["issue", "comment"],
  "gitlab.gnome.org": ["issue", "comment"],
  "issues.chromium.org": ["comment"],
};

// Every field meta.yaml may hold, with its check and whether it is required. A field not listed fails the build.
type Fields = Record<string, [required: boolean, check: (v: unknown) => boolean, expected: string]>;
const ALL_KINDS = [...KINDS, "finding"];
export const isRepo = (v: unknown): v is string => typeof v === "string" && /^(?!.*(?:^|\/)\.{1,2}(?:\/|$))[\w.-]+\/[\w.-]+$/.test(v);
export const isForgeHost = (v: unknown): v is string =>
  typeof v === "string" && v.length <= 253 && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(v);

export const cleanTargetLine = (v: string) => !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(v);
const META: Fields = {
  n: [true, (v) => Number.isInteger(v) && (v as number) > 0, "a positive integer, unique: the draft's number"],
  kind: [true, oneOf(ALL_KINDS), ALL_KINDS.join(" | ")],
  repo: [true, isRepo, "owner/name"],
  forge: [false, oneOf(Object.keys(FORGE_KINDS)), Object.keys(FORGE_KINDS).join(" | ")],
  template: [false, isString, "text"],
  labels: [false, isStrings, "a list of texts"],
  category: [false, isString, "text"],
  parent_kind: [false, oneOf(PARENT_KINDS), PARENT_KINDS.join(" | ")],
  parent_number: [false, isCount, "a number"],
  parent_title: [false, isString, "text"],
  parent_comments: [false, isCount, "a number"],
  head: [false, isString, "owner:branch"],
  base: [false, isString, "a branch"],
  title: [false, isString, "text"],
  posted: [false, isUrl, "the https:// URL of the posted item"],
  status: [false, oneOf(["archived"]), "archived"],
  archived_reason: [false, isString, "text"],
  closed: [false, isClosed, "{by: an https:// URL, remaining?: Markdown, followup?: the id of the draft that takes on what remains}"],
  // A repository whose policy on AI keeps an agent from writing what is posted: the user writes it from the draft.
  by_hand: [false, isString, "Markdown: why the user writes this one by hand, and how"],
  screenshots: [false, isScreenshots, "a list of {file: screenshots/<name>, caption}"],
  no_image: [false, isLine, "one line: why the post has nothing visible to show (cost, memory, tooling, identical output)"],
};

// A finding says what is wrong and, when known, where; finding.md holds the rest of its text.
const FINDING_META: Fields = {
  n: META.n!,
  kind: META.kind!,
  title: [true, isLine, "one line: what is wrong"],
  repo: [false, (v) => isLine(v) && cleanTargetLine(v), "one line naming the repository or project"],
  forge: [false, isForgeHost, "a domain hostname"],
  status: META.status!,
  archived_reason: META.archived_reason!,
};

// A post with nothing left to do keeps where it went, what closed it, and what came of it.
const DONE_META: Fields = {
  ...Object.fromEntries(["n", "repo", "forge", "parent_kind", "parent_number", "parent_title", "title"].map((k) => [k, META[k]!])),
  kind: [true, oneOf(KINDS), KINDS.join(" | ")],
  posted: [true, isUrl, META.posted![2]],
  closed: [true, isClosed, META.closed![2]],
  summary: [true, isString, "Markdown, in English: what was asked and what came of it, in a sentence or two"],
};

// What each kind needs to say where it goes.
// A comment is titled by the thread it answers, so it has no title of its own.
const NEEDS: Record<string, string[]> = {
  issue: ["title"],
  comment: ["parent_number", "parent_title"],
  pr: ["title", "head", "base"],
  discussion: ["title", "category"],
};

export class DraftsError extends Error {}

// meta.yaml as plain data. YAML syntax that changes a value without showing it is refused: a comment (`title:
// Comment on #42` parses as "Comment on"), a tag (`!123` reads as empty), an anchor or alias, a repeated key, a
// number the parser rounds or converts (`1.0000000000000001`, `0x10`).
function parseMeta(text: string): { value: unknown } | { error: string } {
  const doc = parseDocument(text);
  if (doc.errors.length) return { error: doc.errors[0]!.message };
  const line = (node: { range?: unknown }) => `line ${text.slice(0, (node.range as number[] | undefined)?.[0]).split("\n").length}`;
  let error = doc.commentBefore || doc.comment ? "a comment" : "";
  visit(doc, (_, node) => {
    if (!isNode(node)) return;
    if (isAlias(node)) error = `${line(node)}: an alias`;
    else if (node.tag) error = `${line(node)}: a tag`;
    else if (node.anchor) error = `${line(node)}: an anchor`;
    else if (isScalar(node) && typeof node.value === "number" && String(node.value) !== node.source)
      error = `${line(node)}: a number that reads as ${node.value}`;
    else if (node.comment) error = `${line(node)}: a comment`;
    else if (node.commentBefore) error = `a comment above ${line(node)}`;
    else return;
    return visit.BREAK;
  });
  if (error)
    return {
      error: `${error}; meta.yaml holds plain values only. Quote a value that has # after a space or starts with !, & or *, and write numbers as plain integers`,
    };
  return { value: doc.toJS() };
}

// The drafts as they are on disk now. A set that is not valid, or a folder renamed or removed while it is read (an
// agent at work), throws DraftsError; anything else is a bug.
export function loadDrafts(root: string): Draft[] {
  const { drafts, broken, superseded } = loadReadable(root);
  const problems = [
    ...[...broken.values()].flat(),
    ...superseded.map(
      (id) =>
        `drafts/${id}: done/${id}.yaml has finished it, and its folder went to state/finished/${id}-<time>/; this one was written after or finish stopped midway: keep what it adds there, then remove it`,
    ),
  ];
  if (problems.length) throw new DraftsError(problems.join("\n"));
  return drafts;
}

// The drafts that load, and for every folder that does not, what keeps it out: an agent writes a draft a file at a
// time, so one caught mid-edit must not keep the others from the page. Throws DraftsError only when drafts/ itself
// is gone while being read.
export function loadReadable(root: string): Loaded {
  try {
    return readDrafts(root);
  } catch (err) {
    if (err instanceof DraftsError || !(err as NodeJS.ErrnoException).code?.startsWith("E")) throw err;
    throw new DraftsError(`drafts changed while being read: ${(err as Error).message}`);
  }
}
export interface Loaded {
  drafts: Draft[];
  broken: Map<string, string[]>; // folder name -> its problems
  superseded: string[]; // folders in drafts/ that done/ has finished: `bun run finish` removes them next
}

function readDrafts(root: string): Loaded {
  const dir = join(root, "drafts");
  const broken = new Map<string, string[]>();
  const fail = (id: string, message: string) => broken.set(id, [...(broken.get(id) ?? []), message]);
  const drafts: Draft[] = [];
  const digests = new Map<string, string>();
  const folders = readdirSync(dir).sort();
  for (const id of folders) {
    // A folder renamed or rewritten while it is read (an agent at work) keeps out that draft alone.
    try {
      const folder = join(dir, id);
      if (!statSync(folder).isDirectory()) {
        fail(id, `drafts/${id}: drafts/ holds only draft folders`);
        continue;
      }
      if (!ID.test(id)) fail(id, `drafts/${id}: a draft's folder is its id, in lowercase letters, digits and dashes`);
      if (!existsSync(join(folder, "meta.yaml"))) {
        fail(id, `drafts/${id}: missing meta.yaml`);
        continue;
      }
      const result = parseMeta(readFileSync(join(folder, "meta.yaml"), "utf8"));
      if ("error" in result) {
        fail(id, `drafts/${id}/meta.yaml: ${result.error}`);
        continue;
      }
      const parsed = result.value;
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        fail(id, `drafts/${id}/meta.yaml: should map field names to values`);
        continue;
      }
      const meta = parsed as Record<string, unknown>;
      const finding = meta.kind === "finding";
      // A finding being made into a post holds the files of both meanwhile, and loads as neither until it is one.
      const [files, needed] = finding ? [new Set(["meta.yaml", FINDING_TEXT]), ["meta.yaml"]] : [FILES, [...FILES]];
      const extra = readdirSync(folder).filter((f) => !files.has(f));
      if (extra.length)
        fail(id, `drafts/${id}: unexpected ${extra.join(", ")}; a ${finding ? "finding" : "draft"} holds ${[...files].join(", ")}`);
      const missing = needed.filter((f) => !existsSync(join(folder, f)));
      if (missing.length) {
        fail(id, `drafts/${id}: missing ${missing.join(", ")}`);
        continue;
      }
      const found = broken.get(id)?.length ?? 0;
      checkFields(meta, finding ? FINDING_META : META, `drafts/${id}/meta.yaml`, "a finding", (m) => fail(id, m));
      if ((broken.get(id)?.length ?? 0) > found) continue; // the checks below read fields as the types META checked
      if (finding) {
        if (meta.forge && !meta.repo) fail(id, `drafts/${id}/meta.yaml: forge needs repo`);
        if (meta.forge && meta.repo && !isForgeRepo(String(meta.forge).toLowerCase(), meta.repo))
          fail(id, `drafts/${id}/meta.yaml: repo is not a valid repository path for ${String(meta.forge)}`);
        if (meta.status === "archived" && !has(meta, "archived_reason"))
          fail(id, `drafts/${id}/meta.yaml: an archived finding needs archived_reason`);
        const file = join(folder, FINDING_TEXT),
          body = existsSync(file) ? readFileSync(file, "utf8").trimEnd() : "";
        if (existsSync(file) && !body) fail(id, `drafts/${id}/${FINDING_TEXT} is empty; leave it out when the title says it all`);
        const changed = Math.max(...[...files].filter((f) => existsSync(join(folder, f))).map((f) => statSync(join(folder, f)).mtimeMs));
        drafts.push({ id, ...meta, body, changed } as Draft);
        continue;
      }
      if (meta.closed && !meta.posted) fail(id, `drafts/${id}/meta.yaml: closed needs posted`);
      checkTarget(meta, `drafts/${id}/meta.yaml`, (m) => fail(id, m));
      if (meta.status === "archived" && !has(meta, "archived_reason"))
        fail(id, `drafts/${id}/meta.yaml: an archived draft needs archived_reason`);
      const texts = Object.fromEntries(
        Object.entries(TEXTS).map(([field, file]) => [field, readFileSync(join(folder, file), "utf8").trimEnd()]),
      );
      for (const [field, file] of Object.entries(TEXTS)) if (!texts[field]) fail(id, `drafts/${id}/${file} is empty`);
      const changed = Math.max(...[...FILES].map((f) => statSync(join(folder, f)).mtimeMs));
      const screenshots = (meta.screenshots as Screenshot[] | undefined)?.map((shot) => {
        let digest = digests.get(shot.file);
        if (!digest) {
          try {
            digest = screenshotDigest(readFileSync(join(root, shot.file)));
            digests.set(shot.file, digest);
          } catch (err) {
            if (!(err as NodeJS.ErrnoException).code) throw err;
            digest = "missing";
          }
        }
        return { ...shot, digest };
      });
      drafts.push({ id, ...meta, screenshots, ...texts, changed } as Draft);
    } catch (err) {
      if (!(err as NodeJS.ErrnoException).code?.startsWith("E")) throw err;
      fail(id, `drafts/${id}: changed while being read: ${(err as Error).message}`);
    }
  }
  // `bun run finish` puts the record in done/ before it takes the folder away, so a reader sees the draft whole or
  // finished, never gone; the record is the draft while both are there.
  const finished = readDone(root, fail);
  const superseded = finished.map((d) => d.id).filter((id) => folders.includes(id));
  for (const id of superseded) {
    drafts.splice(0, drafts.length, ...drafts.filter((d) => d.id !== id));
    broken.delete(id);
  }
  drafts.push(...finished);
  const ids = new Set([...folders, ...drafts.map((d) => d.id)]); // one being written is still a draft to follow up in
  for (const d of drafts) {
    const followup = d.kind === "finding" ? undefined : d.closed?.followup;
    if (followup === undefined) continue;
    if (d.kind === "finding" || !d.closed!.remaining) fail(d.id, `${file(d)}: closed.followup takes on closed.remaining, which is missing`);
    if (followup === d.id || !ids.has(followup))
      fail(
        d.id,
        `${file(d)}: closed.followup should name another draft, not ${followup}; if that draft was renamed, write its new id here`,
      );
  }
  const numbers = new Map<number, string>();
  for (const d of drafts) {
    if (broken.has(d.id)) continue; // a draft that does not load takes no number from one that does, so this check comes last
    const other = numbers.get(d.n);
    if (other) fail(d.id, `${file(d)}: n ${d.n} is taken by ${other}; give the new draft the next free number`);
    numbers.set(d.n, d.id);
  }
  return { drafts: drafts.filter((d) => !broken.has(d.id)).sort((a, b) => a.n - b.n), broken, superseded };
}

const has = (o: object, key: string) => Object.hasOwn(o, key); // a field named like an Object method is still unknown
const file = (d: Draft) => ("finished" in d ? `done/${d.id}.yaml` : `drafts/${d.id}/meta.yaml`);

function checkFields(meta: Record<string, unknown>, fields: Fields, path: string, what: string, fail: (message: string) => void) {
  for (const [key, [required, check, expected]] of Object.entries(fields)) {
    if (!has(meta, key)) {
      if (required) fail(`${path}: ${key} is missing (${expected})`);
    } else if (!check(meta[key])) fail(`${path}: ${key} should be ${expected}`);
  }
  for (const key of Object.keys(meta))
    if (!has(fields, key)) fail(`${path}: ${has(META, key) ? `${what} has no ${key}` : `unknown field ${key}`}`);
}

// What a post needs to name where it goes, by its kind and forge. A finished one has gone there: it needs only its title.
function checkTarget(meta: Record<string, unknown>, path: string, fail: (message: string) => void, finished = false) {
  const needs = finished ? (meta.kind === "comment" ? NEEDS.comment! : ["title"]) : (NEEDS[meta.kind as string] ?? []);
  for (const key of has(NEEDS, meta.kind as string) ? needs : [])
    if (!has(meta, key)) fail(`${path}: a draft of kind ${meta.kind} needs ${key}`);
  if (meta.kind === "comment") if (has(meta, "title")) fail(`${path}: a comment has no title: it is titled by parent_title`);
  if (has(meta, "forge") && has(FORGE_KINDS, meta.forge as string) && !FORGE_KINDS[meta.forge as string]!.includes(meta.kind as string))
    fail(`${path}: on ${meta.forge} a draft is ${FORGE_KINDS[meta.forge as string]!.join(" or ")}`);
}

// The posts kept short in done/, one file each, named by its id.
function readDone(root: string, fail: (id: string, message: string) => void): Draft[] {
  const dir = join(root, "done");
  const drafts: Draft[] = [];
  if (!existsSync(dir)) return drafts;
  for (const name of readdirSync(dir).sort()) {
    const id = name.replace(/\.yaml$/, "");
    const path = `done/${name}`;
    if (id === name || !ID.test(id)) {
      fail(id, `${path}: done/ holds only <id>.yaml files, the id in lowercase letters, digits and dashes`);
      continue;
    }
    try {
      const meta = parseDone(readFileSync(join(dir, name), "utf8"), path, (m) => fail(id, m));
      if (meta) drafts.push({ id, ...meta, finished: true, changed: statSync(join(dir, name)).mtimeMs } as Draft);
    } catch (err) {
      if (!(err as NodeJS.ErrnoException).code?.startsWith("E")) throw err;
      fail(id, `${path}: changed while being read: ${(err as Error).message}`);
    }
  }
  return drafts;
}

export function parseDone(text: string, path: string, fail: (message: string) => void) {
  const result = parseMeta(text);
  if ("error" in result) {
    fail(path + ": " + result.error);
    return;
  }
  const meta = result.value as Record<string, unknown>;
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) {
    fail(path + ": should map field names to values");
    return;
  }
  let valid = true;
  const problem = (message: string) => {
    valid = false;
    fail(message);
  };
  checkFields(meta, DONE_META, path, "a finished post", problem);
  if (valid) checkTarget(meta, path, problem, true);
  return valid ? meta : undefined;
}
