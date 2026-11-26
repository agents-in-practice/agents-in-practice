# Why the coordinator launches two fresh reviews

A review of a background-task change went quiet after several rounds even though event ordering and task cleanup still had defects. Asking whether the previous fix worked anchored the reviewer on the patch author's interpretation. The coordinator now gives both reviewers the full diff and the user's acceptance criteria. “The buffer preserves event order” is an author claim to test. Presenting it as a requirement makes the mechanism sound settled.

In the October 7 brief evaluation, **6/8** runs with claims to check found a defect, compared with **0/16** using the original brief. On repeated paired runs, reviewers given different focuses found **3, 3** distinct defects per pair. Unfocused pairs found **1, 2, 1**. Lifecycle and event ordering were productive focuses on this asynchronous change. The next project's least-tested properties may differ.

Run the pair in parallel in separate, fresh contexts with a read-only local sandbox (restrict write-capable MCP tools separately if strict isolation beyond local files is needed). Both receive the whole change. The coordinator checks each finding against callers and the agreed bar, routes confirmed fixes to the executor and launches a fresh round after a deliverable fix. Reviewers do not edit the evidence they are evaluating.

The November 18 model comparison held the brief constant and scored shuffled reports against the code. On the representative PR, **6.2 Sol found 4.8 confirmed defects/run versus 1.5 for 6.1 Sol**. Across that PR and two smaller cases there were **zero confirmed false positives**. The newer model cost **2.3 times** as much at the recorded API prices and took **1.8 times** as long on the PR. Both missed known defects. These figures describe that workload, not a general recall estimate.

## What belongs in the review brief?

Even a precise reviewer will find real inconsistencies in a mechanism nobody asked for. In one long session, repeated compactions carried benchmark telemetry into the goal. Dozens of review rounds then hardened scripts after the application had stopped changing. Cite the user or project contract for who uses the result, which failures matter and which supporting commands actually run. Keep mechanisms introduced during review under **claims to check** until that source requires them. If only supporting test or benchmark scripts need fixes, exercise the repaired commands and close the round.

A fresh context removes the author's argument. A different model family can also question a premise that both same-family reviewers would take for granted. Distinct focuses help a same-family pair inspect different paths, while a cross-family coordinator can challenge why either path belongs in scope.

## Evaluation records

These findings summarize the following dated experiment records from the original setup. The private transcripts and checkouts are excluded from this edition.

- `2026-10-07-code-review-brief-eval.md`
- `2026-11-18-reviewer-6.2-sol-vs-6.1-sol.md`
