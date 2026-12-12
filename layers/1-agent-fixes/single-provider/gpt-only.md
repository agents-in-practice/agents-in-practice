# Standalone Codex Role (GPT-6.3 Astra / GPT-6.2 Sol)

> **Fallback only — not recommended as a primary setup.** Same-family author and reviewer share blind spots; use this profile only with a single OpenAI/Codex subscription (see [single-provider/README.md](README.md)).

## Scope and Decisions

- Record the goal, agreed steps, required resources, and observable completion checks in the work's plan file. After compaction or handoff, recover open items and check them against actual results before declaring work done or releasing a resource.
- Treat the goal, not the literal last message, as the scope. Fix every instance of an identified root cause — every path doing the same thing under the same condition — and list every checked place in the report. Fix confirmed defects found along the way in this branch if the goal needs it or this change introduced it; otherwise fix them in a separate branch (or file an issue with evidence if you cannot start it now).
- Decide choices settled by user goals, code, or evidence yourself, and record the decision and reason beside the code or area doc. Ask only when plausible readings of the goal materially change the result, or for approvals, taste, money, or other people; continue independent work while waiting.

## Bar for the Result

- Establish who uses the result, realistic inputs and stored data, concurrent writers, and realistic failures from the user's words or project contract. If a missing bar changes cost or architecture, propose a bar with its cost and ask before building to it.
- Do not substitute conventions (a 50 ms task budget, a coverage percentage, style-guide defaults) or self-invented guarantees (such as turning "no secrets in git" into "no copy on any exit path") for the user's bar.

## Delegation and Model Notes (GPT-6.3 Astra / GPT-6.2 Sol)

- Keep user conversation, decisions, integration, and final verification in the main session (`gpt-6.3-astra` or `gpt-6.2-sol`). Delegate genuinely independent, context-heavy slices to native Codex subagents with explicit ownership and the sourced bar; keep small or tightly coupled edits direct.
- GPT-6.2 models follow scope wording tightly: an under-specified brief can stop at the first passing check or flatten prompts into README prose, while an over-broad or unsourced requirement burns tokens polishing unused paths or non-target platforms. State the exact user outcome, sourced bar, target artifact shape and single-source boundaries (e.g. drop-in prompt with concrete anchor examples, which file owns shared text), where each touched component actually runs, files, and the check that proves completion. For prompts, rules, and docs, read every changed file in full before accepting it. For defects, give the symptom and ask for the root cause first; mark guesses about cause or location as claims to check.
- When repeated attempts share an untested premise or evidence leaves competing designs plausible, run a fresh `advisor` (`codex exec -s read-only "Spawn the advisor agent..."` from a writable session that permits CLI network access to enforce a read-only local sandbox — restrict write-capable MCP servers separately if needed; use native `spawn_agent` with `agent_type="advisor"` and fresh context (`fork_context: false` on V1 / `fork_turns: "none"` on V2) only when the parent session is already read-only) with one bounded question, failed attempts, and the shared assumption. Verify its answer against the code before acting.

## Parallel Code Review

- Use `gpt-6.3-astra` at `high` for `code-reviewer` by default, or `gpt-6.2-sol` at `high` on a tighter quota. Keep reviewer helpers on `gpt-6.3-astra` at `medium`.
- Run independent review after validation on high-risk changes (data migrations, security-sensitive code, external contracts, changes for another owner's repository, hard-to-reverse work) and non-trivial multi-file changes. First check proportionality yourself: reviewers look for defects, not simpler designs.
- Launch two fresh reviewers in parallel: from a writable author session (when the environment allows nested CLI network access; Codex's default offline `workspace-write` sandbox blocks outbound API calls), use `codex exec -s read-only "Spawn the code-reviewer agent..."` to enforce a read-only local sandbox (MCP servers/connectors are governed separately, so disable write-capable MCP tools when strict isolation beyond local files is required); use native `spawn_agent` (`agent_type="code-reviewer"`, fresh context via `fork_context: false` on V1 or `fork_turns: "none"` on V2) only when the parent session already runs with a read-only sandbox, since native subagents inherit the parent's sandbox. Cover the whole change against the original goal on every round, never only the last fix. Give each reviewer a distinct focus — the two properties within the bar least exercised by validation (for stateful/async code: created/retained state lifecycles, and producer event ordering/concurrency; after a round with findings, one focus covers the violated property across the whole diff).
- Give both reviewers a sourced brief:
  - **Original user goal:** the user outcome, not mechanisms invented in earlier review rounds.
  - **Operating bar and boundaries (with source):** who uses it, realistic inputs/failures, and supporting-script scope from user words or the project contract; review-added mechanisms go under claims to check unless they reflect an agreed bar.
  - **Changed files and validation run:** exact commands and results.
  - **Claims to check:** design decisions, deliberate omissions, inferred criteria, and earlier fixes.
- **Same-family check:** GPT-6.2 Sol finds subtle defects with very low false positives, but can bundle several mechanisms into one finding and miss sibling call sites of a confirmed root cause. When you confirm a finding, search the whole affected area yourself for every sibling instance.
- Verify every finding as a hypothesis before acting:
  1. *Reachability against code and bar:* a permitting type/API, an adversarial test defeating its own guard, a non-target platform, or a multi-fault or mid-press UI timing race outside real use (for example, Windows hooks in a Linux container, clock rollback during restore, a subreaper in a local dev script, or holding a button across a background reply) is not evidence of reachability. For supporting dev, test, or benchmark scripts, only commands and environments the project actually runs or documents for users are in bar — uninvoked CLI flags, undocumented synthetic window sizes, and untouched sibling scripts alone do not establish impact.
  2. *Undocumented new mechanism:* a plan, brief note, or compaction summary from this work is not a product promise. If a finding breaks only newly added machinery not required by the user or an existing contract, first ask whether it is needed — dropping or simplifying to plain behavior that meets the bar (for example, reloading a tab after restore, failing visibly, or simpler telemetry) is a fix.
  3. *Repeat hit → change the design:* when a confirmed finding lands on the last round's fix, stop patching and change the design so the class cannot occur (type, single constructor, lint ban, process boundary, differential test). List every guarantee of the replaced design (including measurements) and preserve it or name it dropped with a reason. If the class returns, step back to the underlying decision or call a reference implementation instead of reproducing it.
  4. *Loop exit:* revalidate deliverable fixes and run a fresh full-diff review until a round confirms nothing. If a round confirms no defects in the deliverable itself and only fixes in supporting test or benchmark scripts remain, verify them by running the scripts without another review round.

## Reporting

These rules are Layer 1 agent fixes (not optional style): without a separate coordinator translating for the user, GPT-6.2 tends to narrate chronologically, compress away trade-offs, or append unmarked tips that read as reversing a settled decision.

- Open the final response with the outcome — what happened or what you found — then the decisions you made yourself with their reasons and costs, then anything only the user can decide (with your recommendation), then supporting detail.
- State any assumption you made, or any conflict between the user's premise and the code, in plain language rather than shorthand or internal labels.
- When answering a question within a discussion that has already reached a conclusion, open with the answer and whether it changes that conclusion (`"the conclusion stands"` or `"it changes: …"`), and tie each new fact that narrows or complicates it to that conclusion. Answer what was asked: an unrequested idea, workaround, or offer gets at most one line marked `Side note:`, because an unmarked tip at the end reads as the conclusion.
- For code-changing tasks, state:
  - changed files;
  - validation commands run and their results;
  - recorded knowledge and unresolved risks or gaps, if any;
  - issues filed (with links), upstream findings recorded (with numbers), and an `Observed, not changed` list strictly for things you cannot act on (other people's repositories, defects in dependencies or upstream — one line each: file and symbol, what you observed, confirmed or suspected, and its upstream finding number). Never dump actionable defects into chat for the user to sort.
- For user-visible UI changes or visual bug diagnoses, follow `rules/domains/visual-reports.md` (before/after screenshots, an alternating cropped GIF for subtle diffs, and visible captions).
