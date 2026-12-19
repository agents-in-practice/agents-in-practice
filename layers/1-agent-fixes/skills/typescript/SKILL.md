---
name: typescript
description: Use when installing or wiring the native TypeScript 7 compiler next to TypeScript 6 in package.json, using TypeScript 7.1 programmatic APIs, content mappers, or source-phase imports, choosing between bun check and tsc, or writing Elysia 1.x response schemas whose OpenAPI output feeds openapi-typescript.
---

# TypeScript toolchain and typed API contracts

## Native TypeScript next to TypeScript 6

From 7.0 the `typescript` package is the native compiler, and its root export holds only version metadata: no `createProgram`, no `factory`, no language service. Tools that still require the TypeScript 6 JS compiler API — such as `typescript-eslint` or `openapi-typescript` — therefore keep TypeScript 6 under the name `typescript`.

The official side-by-side `package.json` setup uses Microsoft's binary-free TS 6 wrapper alongside native TS 7:

```json
{
  "devDependencies": {
    "typescript": "npm:@typescript/typescript6@^6.0.2",
    "@typescript/native": "npm:typescript@^7.0.2"
  }
}
```

This avoids `tsc` binary collisions: `tsc` runs native TS 7 and `tsc6` runs TS 6 (calling `node node_modules/@typescript/native/bin/tsc` by path is only needed if raw `typescript@6.x` is kept instead of `@typescript/typescript6`).

For `svelte-check@4.8.0+`: whenever `typescript` is `>=7.1`, `svelte-check` automatically uses its TS 7.1 content-mapper backend with no TS 6 and no `--tsgo` flag required. When keeping TS 5/6 alongside TS 7.0, `svelte-check --tsgo` looks up `@typescript/native`, `@typescript/native-preview`, or `tsrs` (under any other alias it fails).

## TypeScript 7.1 programmatic API, content mappers, and source-phase imports

- **Programmatic API (7.1+):** import from the stabilized subpath exports `typescript/sync`, `typescript/async`, `typescript/fs` (`createFileSystem`, `createFileSystemWithLib`, `createFileSystemLayer`, `createFileSystemFromSnapshot`), `typescript/ast`, `typescript/ast/is`, and `typescript/ast/factory` — never from root `"typescript"`. `API`, `Snapshot`, and `Program` hold Go-side resources and are `Disposable`: always release them with `using` or `.dispose()`/`.close()`, never mix objects across snapshots, and pass `ensurePrograms` to `snapshot.update()` when you need updated programs materialized eagerly.
- **Content mappers (7.1+):** configured via `"contentMappers"` in `tsconfig.json`, but `tsc` refuses to execute them unless `--runExternalCode` is passed on the CLI. If combining content mappers with `--rewriteRelativeImportExtensions` triggers an error on dynamic `import()`, pass `--disableDynamicImportExtensionRewriting`.
- **Source phase imports (7.1+):** `import source Mod from "./foo.wasm"` (default import only) and `await import.source("./foo.wasm")` require `--module` set to `esnext`, `nodenext`, or `preserve`, plus `esnext` in `--lib`/`--target`; the binding resolves to the global `AbstractModuleSource` type in `lib.esnext.d.ts`.

## `bun check` vs `tsc`

`bun check` runs Bun's built-in Rust typechecker (TS 7 semantics, bundled libs, zero `typescript` dependency), with four key differences from `tsc`:
- **Check-only:** never emits `.js` or `.d.ts` (use `bun build --dts` or `tsc` for declaration emit; writes `tsconfig.bun-check.tsbuildinfo`).
- **No `--watch` flag on `bun check`:** use `bun --watch --check <entry>` or `bun test --watch --check`.
- **Project references and file args:** `bun check` follows a references-only `tsconfig.json` without `-b`, reads referenced projects directly from source without prior `.d.ts` builds (no `TS6305`), and allows `bun check src/file.ts` alongside `tsconfig.json` (no `TS5112`).
- **Plugins and dynamic imports:** ignores TS language-service `plugins` in `tsconfig.json` (supports `--runExternalCode` for 7.1 `contentMappers`); `--check` on `run`/`test`/`build` checks static imports only and misses `new Worker()`, dynamic `import(expr)`, and `require()`.

## Integer fields in Elysia 1.x response schemas

In Elysia 1.x (fixed in Elysia 2.0), `t.Integer()` is a coercion type for HTTP input: it accepts an integer or a numeric string, and exports to OpenAPI as `anyOf: [{ type: 'string', format: 'integer' }, { type: 'integer' }]` — with options such as `{ minimum: 0 }` as well. `openapi-typescript` turns that into `string | number`, so a generated client sees every such response field as possibly a string while the server `Static` type still compiles as `number`.

In Elysia 1.x response schemas use `t.Number()`, or stock `Type.Integer()` from `@sinclair/typebox`, which exports `{ type: 'integer' }` and generates `number`. Keep `t.Integer()` where the value arrives as text, such as path and query parameters.
