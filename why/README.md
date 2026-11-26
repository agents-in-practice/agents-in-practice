# Why these pieces exist

| Decision | Evidence to consider when adapting it |
|---|---|
| [Review in parallel](parallel-code-review.md) | On the same change, a focused pair found more distinct defects. The stronger reviewer also cost more and took longer. |
| [Move reliable checks into hooks](hooks-vs-instructions.md) | Shell guards and instruction-budget checks run at identifiable harness events. Different event schemas need an adapter. |
| [Keep a separate browser](chrome-devtools-setup.md) | Repeated sign-ins and unrelated personal tabs have different remedies. A persistent, dedicated profile addresses both. |
| [Test rules and skills](skill-and-rule-evals.md) | The initial skill audit kept ten of roughly forty-five candidates. Some drafts introduced errors the baseline avoided. |
| [Try the eval format](evals-example/) | Compare actual answers on the same task with the skill available and removed. |
| [Use Claude Code](claude-code-mapping.md) | Carry over the rule, hook and skill boundaries while adapting registration and role dispatch. |
