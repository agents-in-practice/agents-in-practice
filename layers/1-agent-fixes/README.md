# 🔴 Agent fixes

Keep the behavior when the failure can occur in your setup. Adapt implementations only after a check on that path. Load the domain rules conditionally and install only the skills your projects need. Supporting scripts, templates and tests travel with their component.

| Rule, role, hook or skill | Failure it addresses | Rationale |
|---|---|---|
| [rules/core-invariants.md](rules/core-invariants.md) | Local checks pass while the normal user path still fails. | [Selection](../../why/skill-and-rule-evals.md) |
| [rules/coordinator.md](rules/coordinator.md) | A delegate's assumption silently becomes the acceptance criterion. | [Review design](../../why/parallel-code-review.md) |
| [Single-provider profiles](single-provider/) | One subscription must cover implementation and independent review. | [Review design](../../why/parallel-code-review.md) |
| [rules/executor.md](rules/executor.md) | Implementation expands to unrelated branches or exempts failing paths. | [Selection](../../why/skill-and-rule-evals.md) |
| [rules/domains/github-and-upstream.md](rules/domains/github-and-upstream.md) | A write lands in the wrong fork or a pending review loses its watcher. | [Selection](../../why/skill-and-rule-evals.md) |
| [rules/domains/performance-work.md](rules/domains/performance-work.md) | A project-wide average hides regression on the path that improved. | [Selection](../../why/skill-and-rule-evals.md) |
| [rules/domains/visual-reports.md](rules/domains/visual-reports.md) | A tiny visual change is invisible at the scale of a full screenshot. | [Selection](../../why/skill-and-rule-evals.md) |
| [agents/advisor.toml](agents/advisor.toml) | Repeated attempts inherit the same untested premise. | [Selection](../../why/skill-and-rule-evals.md) |
| [agents/code-reviewer.toml](agents/code-reviewer.toml) | A review reports hypothetical defects without tracing a reachable failure. | [Review design](../../why/parallel-code-review.md) |
| [hooks/hook_io.py](hooks/hook_io.py) | A guard reads the session directory instead of the command's working directory. | [Enforcement](../../why/hooks-vs-instructions.md) |
| [hooks/shell_calls.py](hooks/shell_calls.py) | Text inside an example is mistaken for an executable command. | [Enforcement](../../why/hooks-vs-instructions.md) |
| [hooks/deny-destructive.py](hooks/deny-destructive.py) | Bulk deletion or a Git history rewrite destroys work outside disposable scratch space. | [Enforcement](../../why/hooks-vs-instructions.md) |
| [hooks/deny-broad-process-match.py](hooks/deny-broad-process-match.py) | A process match includes another running session. | [Enforcement](../../why/hooks-vs-instructions.md) |
| [hooks/keep-pr-watch.py](hooks/keep-pr-watch.py) | A required-check notification arrives before other checks finish. | [Enforcement](../../why/hooks-vs-instructions.md) |
| [hooks/require-delegate-target.py](hooks/require-delegate-target.py) | Omitting `target` in `delegate_task` silently inherits the coordinator model instead of the executor. | [Enforcement](../../why/hooks-vs-instructions.md) |
| [hooks/project-doc-budget.py](hooks/project-doc-budget.py) | The harness truncates the instructions before the reviewer sees them. | [Enforcement](../../why/hooks-vs-instructions.md) |
| [skills/agent-papercuts](skills/agent-papercuts/SKILL.md) | Recurring tool friction disappears into transcripts. | [Selection](../../why/skill-and-rule-evals.md) |
| [skills/bun-runtime](skills/bun-runtime/SKILL.md) | A hand-written parser or worker harness duplicates a runtime primitive. | [Selection](../../why/skill-and-rule-evals.md) |
| [skills/concept-diagram](skills/concept-diagram/SKILL.md) | A drawing names components without showing how they interact. | [Selection](../../why/skill-and-rule-evals.md) |
| [skills/fallow-baselines](skills/fallow-baselines/SKILL.md) | Aggregate counts allow new defects to replace resolved ones. | [Selection](../../why/skill-and-rule-evals.md) |
| [skills/field-notes](skills/field-notes/SKILL.md) | A transferable finding loses its conditions, measurements or provenance. | [Selection](../../why/skill-and-rule-evals.md) |
| [skills/github-attachments](skills/github-attachments/SKILL.md) | Retrying a partial upload creates a duplicate PR or issue. | [Selection](../../why/skill-and-rule-evals.md) |
| [skills/html-report](skills/html-report/SKILL.md) | A benchmark headline loses its units, coverage or source data. | [Selection](../../why/skill-and-rule-evals.md) |
| [skills/interface-polish](skills/interface-polish/SKILL.md) | Layout jumps appear only when real data or tab transitions are exercised. | [Selection](../../why/skill-and-rule-evals.md) |
| [skills/rethink](skills/rethink/SKILL.md) | Incremental patches keep piling onto a bloated or slow design whose original assumption no longer holds. | [Selection](../../why/skill-and-rule-evals.md) |
| [skills/socratic-tutor](skills/socratic-tutor/SKILL.md) | A learner can follow an explanation but struggles to predict the next step or draw the mechanism from memory. | [Selection](../../why/skill-and-rule-evals.md) |
| [skills/typescript](skills/typescript/SKILL.md) | A compiler alias or response schema generates incompatible client types. | [Selection](../../why/skill-and-rule-evals.md) |

The [Codex](hooks/hooks.codex.example.json) and [Antigravity](hooks/hooks.antigravity.example.json) examples register equivalent checks with different matchers. Follow [hook setup and verification](../2-machine/harness-tuning/#hook-setup-and-verification) for prerequisites, platform support, registration, and checks, and [Layer 2](../2-machine/) for OS equivalents of trash, temp space, and memory caps. PR watch enforcement requires T3's unwatch tool. Optional design skills referenced by the report templates can be replaced by your own design guidance.
