---
name: fallow
description: Use when configuring or running fallow (v3.57+) for dead-code, health baselines, PR audit gates, architecture boundaries, banned dependencies, type-aware checks, or mutation testing.
---

# fallow

Verified against `fallow` 3.57.0. Use these exact commands, flags, and config keys instead of guessing older or invented names.

## Baselines

- Store committed baselines outside `.fallow/` (for example `fallow-baselines/health.json`), because fallow gitignores `.fallow/` and `--save-baseline` warns against saving there.
- Configure baselines under top-level `baselines` (`baselines.health`, `baselines.deadCode`, `baselines.dupes`), which apply across every fallow command; `audit.*Baseline` is deprecated. Pass `--no-baseline` to ignore configured baselines for a single run.
- Health baselines match per file and category by default (`--baseline-mode count`), so simplifying one function can hide a new complex function in the same file. Use `--baseline-mode identity` to track every hotspot by file path plus function name:

```sh
fallow health --baseline-mode identity --save-baseline fallow-baselines/health.json
fallow audit --baseline-mode identity --health-baseline fallow-baselines/health.json
```

- `fallow audit` takes `--health-baseline`, `--dead-code-baseline`, and `--dupes-baseline` (it rejects global `--baseline` and `--save-baseline`). A count-mode save refuses to overwrite an identity baseline; repeat `--baseline-mode identity` when re-saving after moving or renaming functions.
- Keep baselines shrink-only in CI with `--fail-on-baseline-growth --baseline-base <REF>`. Fail whole-project runs on stale/tightenable entries with `--fail-on-stale-baseline` (inactive on `fallow audit`). Prune resolved entries and tighten downgraded severity buckets with `fallow baselines prune [--check] [--only dead-code|health|dupes]` (plural `baselines`).

## Architecture, boundaries, and banned dependencies

- Run cycle, boundary, policy, and shared-state checks via `fallow architecture` (the old `fallow dead-code --circular-deps` / `--boundary-violations` flags are deprecated). Run `fallow guard <files...>` before editing or creating files to see which architecture rules apply to them.
- Enforce index-only public entry points for every folder under `src/modules/*` (or `src/features/*`) with `"boundaries": { "preset": "deep-modules" }` (or add `"presetPublicFiles": true` to `bulletproof` / `feature-sliced`, or per-zone `publicFiles`).
- Ban packages or import patterns via top-level `bannedDependencies` in `fallow.json` (array or map to reason/rule object; most specific pattern wins, and `severity: "off"` exempts an allowed subpath).

## Audit gates and config traps

- `fallow audit --staged` checks only staged git changes (rejects `--base` / `--changed-since`).
- Key `audit` gates: `--fail-on-weakening` (`audit.failOnWeakening`) catches weakened tests, lowered thresholds, added suppressions, and removed security checks; `--fail-on-warnings` (`audit.failOnWarnings`) fails PRs on new warnings while keeping whole-project runs non-failing; `--worsened error` (`audit.worsened`) fails on worsened inherited complexity (defaults to `warn`); `--gate-test-files` (`audit.gateTestFiles`) opts test-file complexity back into gating (exempted by default).
- `keepExportTags` defaults to `["public", "internal", "alpha", "beta"]`, silently exempting unused `@internal` exports unless narrowed (e.g. `"keepExportTags": ["public"]` or `[]`).
- Single `*` in config path globs stays within one path segment (`**` crosses `/`). A `!pattern` entry in `ignorePatterns` restores files excluded by built-in ignores (including nested `**/build/**`).
- Inspect effective settings and where each value came from with `fallow config --resolved [--for combined|audit|dead-code|dupes|health]`.

## Type-aware, mutation, and health coverage

- `--type-aware` (and `mutation --typecheck`) requires the separate `fallow-type-aware@<exact matching fallow version>` companion package (or `fallow type-aware setup`), not `@typescript/native-preview`.
- Built-in mutation testing uses `fallow mutation` (not `mutate`): pass `--plan` for a dry preview without executing tests, and `--allow-dirty` to run on an uncommitted working tree.
- `fallow health --coverage <dir>` reads raw `NODE_V8_COVERAGE` output directly (no Istanbul conversion needed). Override a single function's ceiling inline with `// fallow-override-threshold-next-line maxCognitive=40 -- <reason>`.
