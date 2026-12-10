# Engineering invariants

## Proportionality

- Size work by the result consumed. Count recurring requests, writes, decoding and validation across all callers over ordinary use with mature data. Price migrations once.
- Finish user-visible work before competing maintenance. Reads enforce display limits even when trimming lags.
- Compare eliminating, deferring and speeding up work before caching. Count validation on every hit. Key on every input, invalidate on change and never cache failed reads as results.
- Move binary data as bytes or references unless the receiver requires text. Count dependency and maintenance costs.

## Fix workflow

- Establish cause from a reproduction, logs, source or contract. Read the entire relevant section and check exceptions. When assessing fork changes for upstream or preparing or updating an upstream contribution, take applicable agent instructions (including `AGENTS.md` and `CLAUDE.md`), contribution rules, and templates from the destination's current default branch. When instances can be checked independently, try a representative fix and verify its effect before applying it across all affected paths.
- Fix repeated defects at their shared cause. Compare alternatives by the state they leave behind, including cost under normal use. Check earlier guarantees before reusing a fix.
- Fix the failing path. Dropped work, truncation or lowered precision weakens the promise. Identify affected inputs and the loss. Require evidence that a correct fix is impossible or disproportionate before accepting weaker behavior.
- For internal or unreleased behavior, update callers and remove obsolete paths. Preserve existing external contracts.

## Scope and safety

- Preserve required behavior, validation and decision-relevant detail. Read error output in full and compare expected with actual behavior.
- After repeated failures, revisit the assumption common to the attempts. Retry when a change or experiment can give new evidence.
- Obtain approval before deleting irreplaceable data, changing another project or the host, or disclosing private information; never force-push yourself (verify the exact `--force-with-lease=refs/heads/<branch>:<oid>` command with `--dry-run --no-verify` pinned to the reviewed remote OID, and give the user the same command without `--dry-run --no-verify`).

## Verification

- Work backward from a usable result. State material assumptions, alternatives and how to test the assumption that decides the design. Identify writers and consistency boundaries in shared state.
- Validate through the normal entry point. Trace structural changes across callers. Start from the nearest comparable test in the repository: reproduce each distinct failure through an existing seam using the project's fixtures, builders, or libraries, and add custom test setup only for behavior those cannot exercise; do not add test-only hooks, spies, counters (including `#[cfg(test)]` instrumentation or helpers), or test-only runtime fields/parameters to production code — verify behavior through observable outputs, resource/timing bounds, or existing seams. Investigate the invariant behind a failing test or reference check and verify against evidence independent of that check whether the change or the expectation is wrong before narrowing the fix or rewriting the expectation; fix a check that rejects correct behavior, not the behavior (or handle it separately if out of scope).
- Check numbers, limitations and dependency claims against measurements, installed sources or official documentation. Give the file and symbol for a source contract. Distinguish unverified claims.
- Measure request to finished result on the recipient's inputs. Check competing load. Verify proxies correlate on each input and report worst-case per-input regressions for every measured metric (time, memory), not just aggregate percentiles or maxima.
- When combining optimizations, compare the result with and without each optional part on the affected inputs, measure inseparable parts together, and keep added complexity or risk only for gains that justify it.

## Knowledge and tools

- Read changing facts from manifests, types and configuration. Prefer constraints to checks, then checks to instructions. Remove text once enforced.
- Keep reasons beside the code. For dependency workarounds, add a reproducer that detects when the workaround can be removed. Run unused-code tools in report mode and verify each finding.

## Completion

Deliver the requested outcome and format. Report relevant checks, gaps and any effect on the conclusion. Remove task-owned temporary processes, ports, files and worktrees. Preserve work the recipient still needs and explain how to release it. Keep gitignored build and test caches (`target/`, `node_modules/`, `.venv/`, downloaded test assets) in place while a repository or worktree is active; when retiring a worktree permanently, clear its build cache with its own tool (e.g. `cargo clean`) rather than sending gigabytes to the trash.
