# Mapping the layers to Claude Code

| Piece | Claude Code placement |
|---|---|
| Core rules and role | Merge selected Layer 1 sections into global or project CLAUDE.md. Describe project decisions in the project file. Assign one coordinator. When Claude Code acts as coordinator over Codex, replace the short Gemini-tuned `Reporting` line in `rules/coordinator.md` with the fuller `Reporting` block (and cache-TTL / guarantee-creep notes) from `layers/1-agent-fixes/single-provider/claude-only.md`. |
| Specialized skills | Symlink selected skill directories from the checkout into `~/.claude/skills/` or the project’s `.claude/skills/`. The field-notes skill uses its resolved checkout to locate its shared note store. |
| Machine and personal layers | Merge only the applicable host commands and communication preferences into user-level context. |
| Hooks | Register hooks under `hooks` in Claude `settings.json` (a Claude plugin's `hooks/hooks.json` wraps event groups under a `hooks` key). See [hook setup and verification](../layers/2-machine/harness-tuning/#hook-setup-and-verification) for which Codex `PreToolUse` entries to copy and platform scope. |
| Independent specialists | Translate the role contracts into Claude agent definitions under `~/.claude/agents/<name>.md` using Markdown with YAML frontmatter (`name`, `description`, `tools`, `model`) — do not copy Codex `.toml` files there. Use `opus` by default (optionally Fable for `advisor` with a quota caveat), or dispatch the Codex roles from a coordinator that supports them. Give reviewers read-only tools. |

Follow [hook setup and verification](../layers/2-machine/harness-tuning/#hook-setup-and-verification) for prerequisites, platform scope, registration, and live verification in Claude Code. A shared parser helps only when the event matcher actually fires.

With only a Claude subscription, install the Claude role from the [single-provider profiles](../layers/1-agent-fixes/single-provider/). It covers fresh read-only reviews and which checks to keep in the main session.
