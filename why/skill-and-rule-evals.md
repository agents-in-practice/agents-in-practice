# Admission tests for agent context

The September 26 skills audit checked claims against installed versions, then tried prompts designed to expose the mistake. Roughly **45** skills were audited and **10** short candidates survived the initial selection. Some popular references described removed APIs or returned types that had changed. Others taught things the model already did correctly. The initial survivors and the current public inventory are different sets.

For example, on two generic library tasks a first draft recommended a package that could not be installed or dropped a necessary await. Scoring only whether the model opened a skill missed both errors. In the audit a lightweight judge rejected **14 correct answers out of 42**. Inspect every apparent failure, constrain regex graders to the requested artifact where possible, and run the answer against the installed library when behavior matters.

The October 5 scope evaluation tested a complaint about jerky UI. A conventional latency threshold looked precise but silently decided what the user would pay to fix. With the revised brief, the planning agent returned choices and costs to the coordinator, who could settle the target with the user and continue the independent work.

The November 18 advisor evaluation used historical decisions with facts that had led to rework. A fresh Astra advisor anticipated more of those facts than a fresh Opus in half the cases. Some prompts hinted at the answer and one case reproduced the original dead end. This supports a bounded second opinion followed by verification. It does not establish that every design choice needs another agent.

The November 24 executor pushback evaluation ran **60 live GPT-6.2 Astra runs** across five code fixtures (two briefs asking to patch fragile workarounds — including Round-4 patches to a hand-rolled shell lexer — plus three control traps where the brief should be executed as written, including normal Round-4 maintenance). How a rule was worded decided whether Astra pushed back: burying the trigger inside a long `or`-clause gave **0/2 to 2/3**, and abstract meta-framing gave **0/2**. Pulling the Round 2+ custom-workaround trigger out into its own short condition-to-action sentence — and explicitly asking to finish the rest `without leaving failing tests` so the agent does not leave a broken reproducer behind — moved results to **3/3** (47–58 s, zero lines patched on the fragile lexer) with **0/6 false stops** across the three control traps. Marking a repeated-round mechanism as a claim to check in the coordinator's brief independently produced the same **3/3** lift.

Run paired cases in fresh contexts and keep the task, model and scoring fixed. Include a nearby control where the skill should stay silent. [Runnable examples](evals-example/)

## Evaluation records

These findings summarize the following dated experiment records from the original setup. The private transcripts and checkouts are excluded from this edition.

- `2026-09-26-skills-eval-results.md`
- `2026-10-05-scope-decisions-eval.md`
- `2026-11-18-advisor-astra-eval.md`
- `2026-11-24-executor-pushback-eval.md`
