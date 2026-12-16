---
name: bun-runtime
description: Use when writing Bun code, bun test / bun check / bun fmt / bun run / bun build / bun install / bun pm / bun prune commands, or CI/Docker jobs for a Bun project — especially before hand-writing a test orchestrator, script runner, static server, SQL COPY/column transform, fetch pool, archive/image/XML/Markdown/JSONC helper, cron scheduler, or headless browser wrapper.
---

# Bun runtime

Bun now ships built-ins and CLI commands for several jobs that older Bun needed a script, a dependency or a hand-written parser for. Before writing one of those, use what is below: each item was checked against Bun 1.4.5, and the hand-written alternatives are long, slow to review and easy to get subtly wrong. (If a project is pinned to Bun < 1.4.4, note that multi-statement `db.run()`/`db.exec()` in `bun:sqlite` swallowed runtime errors in earlier statements; execute one statement per call there.)

## Test runner

`bun test --parallel` (or `--parallel=N`) runs test files in worker processes and implies `--isolate`: every file gets a fresh global object and module registry, so `globalThis` changes and `mock.module` fakes in one file cannot reach another. `--no-isolate` gives up that guarantee for speed. There is no need for `xargs`, shell loops or one `bun test` process per file.

To balance CI shards by time, pass `--timings=<file>` together with `--shard=i/N`; Bun splits files by their recorded durations instead of by count. Record durations with `--update-timings`, which writes the measured times back into the first `--timings` file. Several timing files can be passed and are merged, for example one per shard. With `--parallel`, the same file makes the slowest files start first.

`bun test --changed=<ref>` runs only the test files affected by files changed since `<ref>` according to git, following imports transitively; without a ref it looks at uncommitted changes. In CI, fetch enough history for the ref, for example `fetch-depth: 0`.

## Type checking and formatting

`bun check` (pass files or directories to narrow scope, or `--no-script` if `package.json` defines a `check` script) runs Bun's built-in multithreaded TypeScript type checker against the nearest `tsconfig.json` without standalone `tsc` and without running code; it never emits `.js` or `.d.ts` and supports `--project`, `--build`, and compiler flags such as `--noUncheckedIndexedAccess`. Pass `--check` (not `--typecheck`) to `bun <file>`, `bun run`, `bun test`, or `bun build` (`check: true` in `Bun.build()`) to type-check as part of execution or bundling. `.svelte` templates still require `svelte-check`.

`bun fmt` (pass `--no-script` if `package.json` defines a `fmt` script so Bun runs its built-in formatter rather than the package script) natively formats JS, TS, CSS, HTML, JSON, YAML, TOML, Markdown, and Svelte (`--svelte`, enabled by default when no Prettier/oxfmt config is present), and supports `--sort-tailwindcss`, `--sort-imports`, `--sort-package-json`, `--check`, `--changed=<ref>`, `--staged` (formats and re-stages git-staged files in place, replacing `lint-staged`; there is no `--write` flag), `--init` (writes `[fmt]` to `bunfig.toml`), and `--doctor` (lists formatter packages you can remove).

## Scripts, packaging, and standalone binaries

- `bun run --parallel --filter '*' --no-exit-on-error "build:*"` runs matching scripts concurrently across workspaces with prefixed output (use `--filter '*'`, not `--workspaces`; `--sequential` runs them in order), replacing `concurrently` and `npm-run-all`. Pass `bun --no-orphans` (or `[run] noOrphans = true` in `bunfig.toml`) so child processes terminate when the parent exits.
- For Docker and CI caching: `bun pm fetch` populates only the package cache without creating `node_modules` or running lifecycle scripts (there is no `--cache-only` flag on `bun install`); follow with `bun install --offline --frozen-lockfile`, and after building run `bun prune --production` to strip devDependencies and extraneous packages from `node_modules` in place.
- `bun dedupe --check` exits with code 1 when `bun.lock` has duplicate versions that could be collapsed onto one, without changing anything; `bun dedupe --dry-run` lists them.
- `bun update <name>` also works for a transitive package: it moves only that entry in `bun.lock` to the newest version its dependents' ranges allow and does not add it to `package.json`. Deleting the entry from `bun.lock` and running `bun install` re-resolves unrelated packages as well.
- `bun pm diff <name>@<a> <name>@<b>` prints a unified diff of the published files of two versions of a package.
- `bun pm licenses --prod --json` lists the licenses of installed production dependencies as JSON; `--dev` limits it to what devDependencies pull in.
- `bun audit fix --dry-run` shows which upgrades would fix the reported advisories without writing anything. `bun audit fix` updates `bun.lock` and also rewrites `package.json` when an exact pin or `overrides` entry locks a vulnerable version; `--latest` additionally applies fixes outside declared ranges.
- `bun build ./main.ts --compile --asset ./public --outfile app` embeds whole files or directories (not `--embed`) readable via `node:fs` (`readdirSync`, `statSync`) under `/$bunfs/`. `bun build ./index.html --compile --target=browser --outfile app.html` bundles into a single self-contained HTML file.

## HTTP server, fetch, streams, and SQL

- `Bun.serve()` serves a static directory directly with `routes: { "/static/*": { dir: "./public" } }` (not `Bun.static()`): it handles `ETag`, `Last-Modified`, `304`, `Range`, `If-Range`, `index.html`, and Linux `openat2`/`O_RESOLVE_BENEATH` traversal protection. Pass `http2: true` alongside `tls` to enable built-in HTTP/2.
- `Bun.write(path, response)` and `Bun.write(path, response.body)` stream directly to disk with backpressure without buffering in RAM or wiring `node:stream` pipelines. `fetch(url, { body, compress: "gzip" })` (or `"br"`, `"zstd"`, `"deflate"`, or `{ encoding, level }`) compresses request bodies natively. Use `new Bun.FetchSession({ tls, proxy, keepAlive })` (`session.fetch`, disposable via `using` or `.close()`) for an isolated connection pool instead of `undici` or a subprocess.
- `new CompressionStream("brotli", { level: 4 })` accepts `{ level }` (`gzip`/`deflate` 0–9, `brotli` 0–11, `zstd` 1–22); always set a lower `level` for dynamic Brotli responses because the default level 11 is slow.
- In `Bun.SQL` (Postgres): `sql\`COPY ... FROM STDIN\`.writable()` and `sql\`COPY ... TO STDOUT\`.readable()` provide backpressured web streams; `new Bun.SQL({ transform: Bun.SQL.camel })` (also `pascal`, `kebab`, `toCamel`, `fromCamel`) converts column names automatically; `sql.json(value)` encodes primitives such as `42` or `null` as JSON values rather than SQL scalars.
- `Bun.SQL` migration gotchas vs `postgres.js` / `libpq` (Bun 1.4.5):
  - `PGDATABASE`, `MYSQL_DATABASE`, and `MARIADB_DATABASE` override the database in a connection URL (both pathname and `?dbname=`) by upstream design (`oven-sh/bun#45276`, `#45304`). Always pass explicit `{ url, database }` parsed from the URL (`decodeURIComponent(new URL(url).pathname.slice(1))`) or unset `PGDATABASE` so `.env`/shell env cannot silently route queries or migrations to the wrong DB.
  - `Bun.SQL.PostgresError` stores the 5-char PostgreSQL SQLSTATE (e.g. `"23505"`) in `err.errno` (not `err.code`, which is `"ERR_POSTGRES_SERVER_ERROR"` / `"ERR_POSTGRES_SYNTAX_ERROR"`) and the constraint name in `err.constraint` (not `err.constraint_name`). Like `postgres.js` and `pg`, it preserves raw PostgreSQL `message` and enumerable `detail`, so keep PII redaction / field allowlisting (`code`, `errno`, `constraint`, `table`, `schema`, `column`) in the app's error serializer rather than logging raw `JSON.stringify(err)` or `String(err)`.
  - `sql.transaction()` is an alias for `sql.begin()`; wrap both in any transaction/pool guard.
- In `bun:sqlite`: register UDFs with `db.function(name, fn)` and `db.aggregate(name, { start, step, result, ... })`, and row update hooks via separate properties `db.onInsert`, `db.onUpdate`, and `db.onDelete` — each takes `(db, tableName, rowid) => void` (not one combined callback with an operation name).

## Images, XML, Markdown, JSONC, and 1.4.x gotchas

`Bun.Image` decodes JPEG, PNG and WebP (plus GIF, BMP and on some platforms HEIC/AVIF), resizes and re-encodes without native modules: `await new Bun.Image(bytes).resize(320).webp({ quality: 80 }).bytes()`. `resize(width)` keeps the aspect ratio. Chained methods only record settings; the work runs on a worker thread when a terminal such as `bytes()` or `metadata()` is awaited, and failures reject with `error.code` such as `ERR_IMAGE_DECODE_FAILED`, `ERR_IMAGE_UNKNOWN_FORMAT` or `ERR_IMAGE_TOO_MANY_PIXELS` (the limit is the `maxPixels` constructor option). Pass the upload's bytes, an `ArrayBuffer` or a `Blob` — a string argument is read as a file path.

`Bun.XML.parse(text)` is a strict, non-validating XML 1.0 parser: malformed input throws `SyntaxError`, entity expansion is bounded, and external DTDs and entities are never read. The default compact result maps attributes to `"@name"`, text to `"#text"` (or a plain string for a leaf with no attributes), and child elements to their value — an array only when the name repeats, so handle both one item and many. `{ compact: false }` returns an ordered `{ name, attributes, children }` tree. It is not an HTML parser. Static `.xml` imports now return the parsed object rather than a file path (pass `--loader .xml:file` or `with { type: "text" }` when you want the path or raw string).

`Bun.markdown.html(markdown, options)` renders GitHub-flavoured Markdown (tables, strikethrough, task lists) to HTML. By default raw HTML in the input is passed through and link and image URLs are emitted as written, including `javascript:`. For user content pass `{ noHtmlBlocks: true, noHtmlSpans: true }`, which escapes raw HTML, and still filter URLs yourself — for example with the built-in `HTMLRewriter` on `a[href]` and `img[src]`, keeping only schemes you allow.

`Bun.JSONC.parse(text)` parses JSON with `//` and `/* */` comments and trailing commas, leaving string contents such as URLs intact. `Bun.file(path).json()` and `JSON.parse` reject comments.

Running via `bun --bun`, `bunx --bun`, or a `node` symlink no longer auto-loads `.env` files in Bun 1.4+; pass `--env-file=.env` explicitly when needed.

## Cron and WebView

`Bun.cron(expr, handler, options?)` replaces `node-cron` and returns a handle with `stop()`, `ref()`, and `unref()`. Schedules evaluate in the process timezone (`TZ`) unless `{ tz: "<IANA>" }` is passed in `options`. `Bun.cron.parse(expr, relativeTo?, { tz? })` takes a `Date` or epoch ms as its second argument (never a timezone object) and accepts `{ tz }` as the optional third argument.

`new Bun.WebView(...)` provides built-in headless browser automation (`navigate`, `evaluate`, `screenshot`, `cdp`, `click`, `type`, `press`, `scroll`, `resize`, `close`, `Bun.WebView.closeAll()`) for lightweight tasks without installing Playwright. `cdp()` requires a Chrome-backed view (the default on Linux/Windows; macOS defaults to WebKit, where Chrome can be selected via `backend: "chrome"` or a Chrome backend config object) and a prior `navigate()`.

Chrome backend caveats on Bun 1.4.5:
- **No per-view isolation in one process (`oven-sh/bun#43416`, Draft PR `#48192`):** despite the docs for `dataStore: "ephemeral"`, all Chrome views in one Bun process share Chrome's default browser context (`localStorage`, cookies, IndexedDB, HTTP cache leak across concurrent views and survive `view.close()`), and `view.cdp("Target.createBrowserContext")` is refused (`Not allowed`). Use `Bun.WebView` on Chrome for single-session tasks or one disposable Bun subprocess per isolated session; keep `playwright-core` when multiple isolated contexts must coexist in one process.
- **Temp profile leak on exit (`oven-sh/bun#45389`, PR `#50378`):** spawning Chrome without `dataStore: { directory }` creates `<tmpdir>/.*.bun-chrome` and never removes it on exit. Pass an explicit per-run `dataStore: { directory: tmpDir }` and remove `tmpDir` yourself after `Bun.WebView.closeAll()` / process exit.
