---
name: typescript
description: Use when installing or wiring the native TypeScript compiler next to the JavaScript-based TypeScript in package.json (npm aliases for the two compilers, svelte-check --tsgo, scripts that must run the native tsc), or when writing Elysia response schemas whose OpenAPI output feeds a generated client such as openapi-typescript with openapi-fetch.
---

# TypeScript toolchain and typed API contracts

## Native TypeScript next to TypeScript 6

From 7.0 the `typescript` package is the native compiler, and its root export holds only version metadata: no `createProgram`, no `factory`, no language service. Tools that import the compiler API — typescript-eslint, openapi-typescript, svelte-check's Svelte transformation — therefore keep TypeScript 6 installed under the name `typescript`.

Install the native compiler under the alias `@typescript/native`, exactly that name: `"@typescript/native": "npm:typescript@7.x"` next to `"typescript": "6.x"`. The name matters because svelte-check's `--tsgo` looks up only `@typescript/native` or the older preview package `@typescript/native-preview`; under any other alias, such as `typescript-7` or `typescript7`, `--tsgo` stops with "requires TypeScript 7 to be installed in the workspace".

The native package installs a binary named `tsc`, the same name TypeScript 6 uses; the `tsgo` binary belonged only to the preview package. A script that must run the native compiler therefore calls it by path, `node node_modules/@typescript/native/bin/tsc`, instead of relying on whichever `tsc` the package manager linked.

## Integer fields in Elysia response schemas

Elysia's `t.Integer()` is a coercion type for HTTP input: it accepts an integer or a numeric string, and it exports to OpenAPI as `anyOf: [{ type: 'string', format: 'integer' }, { type: 'integer' }]` — with options such as `{ minimum: 0 }` as well. openapi-typescript turns that into `string | number`, so a client generated from the spec sees every such response field as possibly a string, and client code starts casting or converting. The handler compiles either way, because the server-side `Static` type is `number`; the problem only appears in the generated client.

In response schemas use `t.Number()`, or stock `Type.Integer()` from `@sinclair/typebox`, which exports `{ type: 'integer' }` and generates `number`. Keep `t.Integer()` where the value arrives as text, such as path and query parameters.
