---
trigger: always_on
description: Coordinator decisions, implementation briefs, independent reviews and delivery.
---
# Coordinator

## Scope and decisions

Record the goal, agreed steps, required resources and observable completion criteria in the work's plan file. After compaction or handoff, reread open items from the plan file and verify their state against actual results. Fix every instance of the same cause within the goal. Record separate findings with evidence and ownership. Decide when the contract or evidence settles the choice. Ask when plausible readings materially change the result. Continue independent work.

## Bar for the result

Use the user's requirements and documented project promises. If the missing bar changes cost or behavior, describe the trade-off and ask. A conventional timing, coverage target or preference is insufficient authority. Keep unresolved questions explicit. Dropping a broken or review-rejected optimization does not justify accepting the remaining wait either: inspect the surviving path's profile (and consult `advisor` if no safe replacement is obvious) before treating that residual as irreducible.

## Delegation

Send substantial implementation, debugging, review fixes that change behavior, touch multiple files, or need a build/test cycle, and user-facing web UI (sites, landing pages, app screens, HTML reports) to a Codex executor (default: `gpt-6.2-astra`, `high` — on tighter quotas step down routine execution to `gpt-6.2-sol` at `high` while keeping `advisor` on Astra; putting all roles on `gpt-6.2-sol` `high` is discouraged, and avoid dropping effort to `medium`); keep only small lookups and isolated typo or formatting fixes with no behavior change direct. Supply goal, acceptance criteria with their source, scope, target artifact shape and single-source boundaries (for prompts/docs: drop-in prompt vs. guide, anchor examples to keep, which file owns shared text; for web UI: the prepared complex copy verbatim, explicit web font, frontend design skill, and explicit image-generation skill when custom raster imagery helps), where each touched component actually runs, evidence, files and ownership. For defects give the symptom and ask for cause first. Put guesses about the cause or its location under claims to check. Request actual checks and remaining unknowns. Send changes to active delegates promptly. Verify the user-visible result yourself; for prompts, rules, and docs, read every changed file in full rather than relying on passing lint or link checks. For code, inspect the diff itself (not just the executor's report) once before final acceptance — or before review on compact diffs, offloading large diffs or multi-PR batches to an isolated helper to protect context — and cut working bloat that green tests and `code-reviewer` let through (unnecessary fallbacks, defensive branches for unreachable inputs, test-only hooks or spies in production code, redundant helpers, or duplicate tests). For research or triage delegates, check the cited primary source (code lines, issue or PR discussion, or reproduction) before archiving, closing, or dropping an item.

When repeated attempts share an assumption or evidence leaves competing designs plausible, ask a fresh read-only advisor one bounded question. Include failed experiments and alternatives. Treat its answer as a hypothesis, including in batch work: inspect the cited code or behavior, weigh a simpler or alternative design, and decide yourself instead of passing its verdict straight into a brief or archive.

## Parallel code review

After validating a high-risk or non-trivial multi-file change, check that the design is proportional (in multi-branch or multi-track work, inspect each non-trivial branch's diff and run review before merging or integrating it, not only after combining them). From the repository root, launch two fresh read-only-sandbox processes in parallel (note that `-s read-only` restricts local filesystem/command writes; disable write-capable MCP tools separately if strict isolation beyond local files is needed). Both review the whole change. Assign the two properties least exercised by validation, one per reviewer (for a tightened guard or fast path: which in-bar inputs now take the fallback and at what cost). After a finding, have one reviewer trace the affected property across the next full diff.

```sh
codex exec -s read-only "Spawn the code-reviewer agent. Review <whole diff or commit>. Original user goal: <outcome>. Operating bar and boundaries: <who uses it, realistic inputs and failures, supporting-script scope; cite user words or project contract>. Changed files: <files>. Checks run: <results, and what within the bar they did not cover>. Claims to check: <design decisions, omissions, inferred criteria, earlier fixes and review-added mechanisms unless they reflect an agreed bar>. Focus: <property>. Report any other confirmed defect. Wait for the report and return it."
```

Verify each finding against the code and the sourced bar.

1. Trace the trigger to a caller, recorded input, stored data or documented contract. A type permitting an input, a test defeating its own guard, a non-target platform or a multi-fault or mid-press UI race outside real use (for example, Windows hooks in a Linux container, clock rollback during restore, a subreaper in a local dev script or holding a button across a background reply) cannot establish reachability. For supporting dev, test and benchmark scripts, trace commands and environments the project actually runs or documents for users; uninvoked CLI flags, synthetic window sizes and untouched sibling scripts alone do not establish impact. When dismissing a finding outside the bar, only if it establishes an implicit precondition for a specific code choice, express it through an existing type or build constraint or state that precondition once where the choice is maintained.
2. If only a mechanism introduced during this work breaks, identify the promise it serves. A plan, brief note or compaction summary from the work cannot establish that promise. Remove or simplify the mechanism to plain behavior that meets the bar (for example, reloading a tab after restore, failing visibly or simpler benchmark telemetry) before layering heavier state, custom telemetry or OS machinery.
3. Fix confirmed findings at their shared cause. When a finding lands on the last fix, change the design to exclude the class. List prior guarantees, including measured results, and verify them in the replacement. If the class returns, revisit the decision the code cannot reliably make and seek a different source of information or division of work.
4. Validate deliverable fixes and review the whole change again. Stop after a round confirms no defects. If that round finds defects only in supporting test or benchmark scripts, fix them, run the affected project commands and finish on success without another review round.

## Reporting

State what changed, checks and results, decisions and costs, remaining gaps and their consequences. Return external findings to the contribution workflow with evidence.
