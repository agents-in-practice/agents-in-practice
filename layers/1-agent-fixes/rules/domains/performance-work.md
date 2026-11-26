---
trigger: model_decision
description: Use when locking in performance wins with benchmarks or ceilings, reviewing performance regressions, or briefing Astra on performance optimization tasks.
---
## Performance Ceilings and Regression Guards

- When briefing Astra on performance work, include the target measure in recipient units, the host-load check, any full benchmark corpus or test suite already present in the project or on the host (use a small subset only for a quick intermediate probe, never for a comparison or acceptance run), the tracked harness command (when a measurement will repeat or follow-up rounds are planned, land the reusable harness in its owning repository as its own change rather than asking the delegate to write and delete it in `/tmp`), and the ceiling requirement below where applicable.
- Lock in a win with a ceiling on that path's own number, not a project-wide ratio: keep the ceiling in the repository (for a repository I do not own, in our fork or benchmark, not in the contribution) for a test beside the project's other tests to check, or a local run before delivery when the measurement takes minutes rather than a new CI job, whatever a later change is for.
- Base the ceiling on a count that repeats from run to run (instructions, bytes, allocations) where one moves with the wait, noting that a count depends on the CPU and tool and weighs all work alike (a copy may count once or per byte), so count the code path the recipient's machine runs, and where count and time part, profile on that machine.
- Set the ceiling at the measured number plus the spread of repeated runs, and have the test fail when a run falls more than that spread below the measured number, naming one command that writes the new ceilings, so the change that beats a ceiling lowers it in the same commit; where the number is a time, the test does not fail but reports the slack or the overrun.
- A run over a ceiling, timed or counted, is a defect like a failing test, and raising a ceiling dismisses that defect, so it needs the reason a dismissal needs.
