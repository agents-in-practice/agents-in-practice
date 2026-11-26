# Coding agents in practice

A public starter drawn from a working Gemini and Codex setup. It combines rules tested on real failures, comparative model and skill evaluations, and a separate kit for contributing fixes to open source. Start with the failure you recognize. The explanation next to each component tells you what you would give up by removing it.

Using a coding agent to set this up on your machine? Point it at this repository — [AGENTS.md](AGENTS.md) guides the agent to inspect your host, ask only for your choices, and adapt all three layers plus `upstream-kit` without silently skipping parts.

| Layer | What it owns | How to adapt it |
|---|---|---|
| [🔴 Agent Fixes](layers/1-agent-fixes/) | Engineering invariants, delegation, independent review, shell guards and skills | Keep protections for failure modes you share. Test a replacement against the same case. |
| [🟡 Machine & OS](layers/2-machine/) | Browser profile, process limits, locale, remote preview | Substitute the paths, commands and isolation facilities your host actually provides. |
| [🟢 Personal Taste](layers/3-personal/) | How to handle dictation, disagreement, overnight decisions and tool defaults | Swap or delete freely. |

## Try it in one project

1. Choose an ordinary maintenance task with a reproducible outcome. In a new project, combine `layers/1-agent-fixes/rules/core-invariants.md` and `layers/1-agent-fixes/rules/executor.md` into your Codex `AGENTS.md`. In an existing one, merge selected sections. Put the core and coordinator rules in your Antigravity always-on context and the domain files in its rules directory. For a modular core rule, add the same always-on YAML header used by the coordinator rule. Give each harness only its own role. With one subscription, use the [single-provider profiles](layers/1-agent-fixes/single-provider/) for installation and review instead.
2. Copy the two TOML definitions to your Codex agents directory. Install only the skill directories your tasks use. The [guide](GUIDE.md) explains what goes in project instructions, what to delegate and what to verify yourself.
3. Keep the checkout in a stable location and follow [hook setup and verification](layers/2-machine/harness-tuning/#hook-setup-and-verification) for prerequisites, registration of the [hook examples](layers/1-agent-fixes/hooks/), pre-enable tests, and live checks.
4. Start a [dedicated Chrome](layers/2-machine/chrome-devtools/) and add the matching MCP snippet. Open a fresh tab through the agent and close that tab after the task.
5. For an upstream defect, start with [upstream-kit](upstream-kit/). Capture the failing version, a minimal reproduction and the expected result before drafting anything for a maintainer.

Adapt host-specific tools (trash, temp directory, process memory cap) using the OS mapping in [Layer 2](layers/2-machine/).

[Read the evidence](why/) for review costs, hook design and skill selection. [Run a small ablation](why/evals-example/) to see what a skill changes on your model. The [Claude Code mapping](why/claude-code-mapping.md) uses the same layers in a different harness. Licensed under [MIT](LICENSE).
