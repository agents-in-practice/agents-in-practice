---
name: bun-runtime
description: Use when writing Bun code, bun test / bun check / bun fmt / bun install / bun pm commands, or CI jobs for a Bun project — especially before hand-writing a test orchestrator, formatter or type-check setup, cron scheduler, headless browser wrapper, lockfile or license script, image codec, XML, Markdown or JSONC parser.
---

# Bun runtime

Bun now ships built-ins and CLI commands for several jobs that older Bun needed a script, a dependency or a hand-written parser for. Before writing one of those, use what is below: each item was checked against Bun 1.4.5, and the hand-written alternatives are long, slow to review and easy to get subtly wrong. (If a project is pinned to Bun < 1.4.4, note that multi-statement `db.run()`/`db.exec()` in `bun:sqlite` swallowed runtime errors in earlier statements; execute one statement per call there.)

## Test runner

`bun test --parallel` (or `--parallel=N`) runs test files in worker processes and implies `--isolate`: every file gets a fresh global object and module registry, so `globalThis` changes and `mock.module` fakes in one file cannot reach another. `--no-isolate` gives up that guarantee for speed. There is no need for `xargs`, shell loops or one `bun test` process per file.

To balance CI shards by time, pass `--timings=<file>` together with `--shard=i/N`; Bun splits files by their recorded durations instead of by count. Record durations with `--update-timings`, which writes the measured times back into the first `--timings` file. Several timing files can be passed and are merged, for example one per shard. With `--parallel`, the same file makes the slowest files start first.

`bun test --changed=<ref>` runs only the test files affected by files changed since `<ref>` according to git, following imports transitively; without a ref it looks at uncommitted changes. In CI, fetch enough history for the ref, for example `fetch-depth: 0`.

## Type checking and formatting

`bun check` (pass files or directories to narrow scope, or `--no-script` if `package.json` defines a `check` script) runs Bun's built-in multithreaded TypeScript type checker against the nearest `tsconfig.json` without standalone `tsc` and without running code; it supports `--project`, `--build`, and compiler flags such as `--noUncheckedIndexedAccess`. `bun --check <file>` type-checks and then executes `<file>`. `.svelte` templates still require `svelte-check`.

`bun fmt` (pass `--no-script` if `package.json` defines a `fmt` script so Bun runs its built-in formatter rather than the package script) natively formats JS, TS, CSS, HTML, JSON, YAML, Markdown, and Svelte (`--svelte`, enabled by default when no Prettier/oxfmt config is present), and supports `--sort-tailwindcss`, `--sort-imports`, `--sort-package-json`, `--check`, `--changed=<ref>`, `--staged`, `--init` (writes `[fmt]` to `bunfig.toml`), and `--doctor` (lists formatter packages you can remove).

## Package manager

- `bun dedupe --check` exits with code 1 when `bun.lock` has duplicate versions that could be collapsed onto one, without changing anything; `bun dedupe --dry-run` lists them.
- `bun update <name>` also works for a transitive package: it moves only that entry in `bun.lock` to the newest version its dependents' ranges allow and does not add it to `package.json`. Deleting the entry from `bun.lock` and running `bun install` re-resolves unrelated packages as well.
- `bun pm diff <name>@<a> <name>@<b>` prints a unified diff of the published files of two versions of a package.
- `bun pm licenses --prod --json` lists the licenses of installed production dependencies as JSON; `--dev` limits it to what devDependencies pull in.
- `bun audit fix --dry-run` shows which upgrades would fix the reported advisories without writing anything. `bun audit fix` applies only fixes that satisfy every dependent's existing range and updates `bun.lock`; `--latest` also applies fixes outside the declared ranges and rewrites `package.json`.

## Images, XML, Markdown, JSONC

`Bun.Image` decodes JPEG, PNG and WebP (plus GIF, BMP and on some platforms HEIC/AVIF), resizes and re-encodes without native modules: `await new Bun.Image(bytes).resize(320).webp({ quality: 80 }).bytes()`. `resize(width)` keeps the aspect ratio. Chained methods only record settings; the work runs on a worker thread when a terminal such as `bytes()` or `metadata()` is awaited, and failures reject with `error.code` such as `ERR_IMAGE_DECODE_FAILED`, `ERR_IMAGE_UNKNOWN_FORMAT` or `ERR_IMAGE_TOO_MANY_PIXELS` (the limit is the `maxPixels` constructor option). Pass the upload's bytes, an `ArrayBuffer` or a `Blob` — a string argument is read as a file path.

`Bun.XML.parse(text)` is a strict, non-validating XML 1.0 parser: malformed input throws `SyntaxError`, entity expansion is bounded, and external DTDs and entities are never read. The default compact result maps attributes to `"@name"`, text to `"#text"` (or a plain string for a leaf with no attributes), and child elements to their value — an array only when the name repeats, so handle both one item and many. `{ compact: false }` returns an ordered `{ name, attributes, children }` tree. It is not an HTML parser.

`Bun.markdown.html(markdown, options)` renders GitHub-flavoured Markdown (tables, strikethrough, task lists) to HTML. By default raw HTML in the input is passed through and link and image URLs are emitted as written, including `javascript:`. For user content pass `{ noHtmlBlocks: true, noHtmlSpans: true }`, which escapes raw HTML, and still filter URLs yourself — for example with the built-in `HTMLRewriter` on `a[href]` and `img[src]`, keeping only schemes you allow.

`Bun.JSONC.parse(text)` parses JSON with `//` and `/* */` comments and trailing commas, leaving string contents such as URLs intact. `Bun.file(path).json()` and `JSON.parse` reject comments.

## Cron and WebView

`Bun.cron(expr, handler, options?)` replaces `node-cron` and returns a handle with `stop()`, `ref()`, and `unref()`. Schedules evaluate in the process timezone (`TZ`) unless `{ tz: "<IANA>" }` is passed in `options`. `Bun.cron.parse(expr, relativeTo?, { tz? })` takes a `Date` or epoch ms as its second argument (never a timezone object) and accepts `{ tz }` as the optional third argument.

`new Bun.WebView(...)` provides built-in headless browser automation (`navigate`, `evaluate`, `screenshot`, `cdp`, `click`, `type`, `press`, `scroll`, `resize`, `close`, `Bun.WebView.closeAll()`) for lightweight tasks without installing Playwright. `cdp()` requires a Chrome-backed view (the default on Linux/Windows; macOS defaults to WebKit, where Chrome can be selected via `backend: "chrome"` or a Chrome backend config object) and a prior `navigate()`.
