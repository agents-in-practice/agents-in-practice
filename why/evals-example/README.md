# Compare a skill with its baseline

This plugin includes the public Bun skill and three cases adapted from the runtime eval suite. Each case gives a concrete task, restricts available tools, and defines its own graders. The parallel-test case distinguishes file isolation from concurrency within a test file. The lockfile case asks for a read-only check. The JSONC case includes a URL so naive comment stripping corrupts valid data.

From the checkout root, with Claude Code, an authenticated account and plugin eval support:

```sh
claude plugin eval why/evals-example --eval-dir cases --ablation with-without --judge-model opus --no-publish
```

The runner executes the same prompts with the plugin and in a no-plugin baseline. Compare answers per case, looking for an actual baseline failure followed by a correct answer with the skill. The with-only tool grader checks discovery separately. Inspect raw replies before accepting a judge's verdict, especially a regex match in prose. Results are local and ignored by Git. This example is an executable teaching fixture; results depend on the chosen model and installed versions.
