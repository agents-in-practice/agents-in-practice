---
name: fallow-baselines
description: Use when saving or comparing fallow health baselines, or when gating pull requests with `fallow audit` against committed baselines.
---

# fallow health baselines

A fallow health baseline matches findings per file and finding category by default (`--baseline-mode count`). A function that gets simpler can therefore hide a new, equally complex function in the same file, and the gate still passes.

To track every hotspot by file path plus function name, save the baseline and read it in identity mode:

```sh
fallow health --baseline-mode identity --save-baseline .fallow/baselines/health.json
fallow audit --baseline-mode identity --health-baseline .fallow/baselines/health.json
```

`fallow audit` takes its baselines from `--health-baseline`, `--dead-code-baseline` and `--dupes-baseline`, or from `audit.healthBaseline` and the sibling keys in the config; it rejects the global `--baseline` and `--save-baseline` flags. There is no separate granularity option: `--baseline-mode identity` is the switch.

Identity is the file path plus the function name, so renaming or moving a function that is in the baseline reports it as new; re-save after such a refactor. A count-mode save refuses to overwrite an identity baseline. Repeat `--baseline-mode identity` when re-saving rather than downgrading with `--baseline-mode count`.
