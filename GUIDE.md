# Designing context that earns its place

A second program written in prose goes stale beside the executable one. An agent can read a package manifest to find the test command. It cannot infer that customers must be able to open old documents offline. Keep the latter decision close to the code it governs.

## Reworking a project

1. Start with something that went wrong. Trace it to the decision or operation that allowed it. If invalid state can be excluded by a type, schema, constraint or single writer, fix it there.
2. When a state must remain representable, check behavior at the boundary. Use a test for a contract and a hook for a harness action you can identify reliably. Remove the prose that merely repeats the enforcement. When the model changes, replay past incidents with and without the rule to see whether it can be removed or needs narrowing because the new model applies it too broadly.
3. Keep the project's purpose, users, compatibility commitments, vocabulary and a small map in its `AGENTS.md`. Link area-specific decisions beside the affected module. Look up versions, scripts and file inventories when needed. Keep cross-project rules about ownership, verification and reporting in global instructions.
4. Move specialized, reusable procedures behind a skill description that names the triggering task. Inspect the installed API and verify the recipe in a representative project. Attach a script or template when it does the repeated work.

## Who makes which decision?

The **Gemini coordinator** owns the user's goal, the acceptance criteria and the delivery decision. It sends a bounded brief to the **Codex executor** (example default: GPT-6.3 Astra, high effort), which can edit, run checks and report any gaps. This lets the coordinator test the delivered result against the user's original request after a long implementation. Running Astra at `high` effort for every task assumes a high-tier Codex quota; the recommended step-down is `gpt-6.2-sol` at `high` for routine execution and review while keeping `gpt-6.3-astra` at `high` for `advisor` (putting everything on `gpt-6.2-sol` `high` is discouraged, and avoid dropping reasoning effort to `medium`).

The **advisor** gets one unresolved technical question, the relevant files, competing explanations and evidence from failed attempts. When two model families are available, give both the same brief in fresh contexts and run them **in parallel and blind**. Neither sees the other's answer. In our trials the pair caught more than either advisor alone.

- **GPT-6.2 Astra** was the faster, more concise verifier. It questioned premises in the brief and other agents' claims, found edge cases in state machines and queues, and pinned down where rules applied. It could also take a constraint too literally or propose a heavier design than the problem needed.
- **Gemini 4 Neon** dug into binaries, protocols and Git history to explain how the system worked. It often found a smaller data structure or an existing protocol feature that solved the problem. It could also accept an appealing premise from the brief or overestimate a speedup.

The coordinator verifies the cited code and settles disagreements by reading the source or running a check that distinguishes the predictions.

For a risky or substantial change the coordinator starts **two fresh read-only reviewers in parallel** after validation. Both use `gpt-6.3-astra` at `high` by default, or `gpt-6.2-sol` at `high` on a tighter quota. Their helpers stay on `gpt-6.3-astra` at `medium` in either case. Each sees the whole change and has a different focus. Both can find defects outside their focus. The coordinator reproduces each finding and owns the next decision. See the [measured review trade-offs](why/parallel-code-review.md).

For a single subscription, choose the [profile for your harness](layers/1-agent-fixes/single-provider/). It keeps the delivery decision and independent reviews with that provider.

## Match the hook to its host

Substitute host equivalents for trash, temp space, and memory caps from [Layer 2](layers/2-machine/), and follow [hook setup and verification](layers/2-machine/harness-tuning/#hook-setup-and-verification) for platform support, registration, and checks.

## Admission test

A rule needs an incident it could actually have changed. Check whether the incident happened after the existing rule was installed. Write a realistic case, an expected outcome and a nearby case where the rule should stay silent. Run the same model with and without the proposed change in fresh contexts. Keep the smallest change that improves behavior without breaking the control. Read the answers as well as the scores. Rerun when the model, dependency or task changes. The [example suite](why/evals-example/) shows how to do this for a skill.
