# Adapting this repository to a user's machine

Read this file first when a user asks you to inspect this repository and configure their local agent setup.

Your job is to adapt the whole repository to the user's actual machine, harnesses, and preferences — not to copy NixOS-specific examples verbatim and not to silently skip half the repository.

## 1. Inspect the machine first (read-only)

Before proposing or writing anything, inspect:

- **OS, shell, and locale:** OS/distro (Linux, WSL, macOS, native Windows), active shell (POSIX vs PowerShell/cmd), and `locale`.
- **Harnesses and existing config:** check both config directories (`~/.codex`, `~/.claude`, `~/.gemini`, `~/.agents`, T3 Code if present) and installed CLI binaries (`codex`, `claude`, `agy`). Read existing config files so you can merge rather than overwrite. An installed binary or config folder does **not** prove an active subscription — always ask the user which providers they actually use and pay for.
- **Installed tools:** check `python3` (3.11+ required for hooks), `shfmt` (required for POSIX shell-guard hooks), `git`, `gh`, `bun`, `chrome`/`chromium`, and `systemd-run` (for Linux memory caps).
- **Projects and stacks:** if project folders are visible, check manifests (`package.json`, `Cargo.toml`, `pyproject.toml`, etc.) to identify which stack-specific skills apply.

Do not assume the user's subscriptions, harnesses, or open-source contribution workflow solely from missing dotfiles.

## 2. Account for every area of the repository

Inspect all four areas below. Every component must end up installed/adapted, explicitly asked about, or listed as skipped with a concrete reason — never silently omitted.

### Layer 1 — Agent fixes (`layers/1-agent-fixes/`)
- **Core and role rules:** `rules/core-invariants.md` plus either the split coordinator/executor pair (`rules/coordinator.md` + `rules/executor.md`) for multi-provider setups, OR one standalone profile from `single-provider/` (`gpt-only.md`, `claude-only.md`, `gemini-only.md`) for a single subscription.
  - **Prefer a cross-provider split when the user has two subscriptions from different model families:** different families catch each other's blind spots, challenge shared priors, and catch rationalizations a same-family reviewer readily accepts.
  - **Recommended role priority (state this briefly when proposing roles):**
    1. **Best default:** **Gemini 4 Neon (Antigravity)** as coordinator + **Codex (GPT-6.2 Astra / Sol)** as executor, `advisor`, and parallel `code-reviewer`.
    2. **Second choice (if no Gemini/Antigravity, or Claude + Codex):** **Claude Code** as coordinator + **Codex** as executor/reviewer — flag Claude Code's operational nuances (5-minute subagent prompt-cache idle TTL vs 1-hour main loop under included-usage defaults, and a tendency to invent extra unasked guarantees in long threads; see `why/claude-code-mapping.md` and `single-provider/claude-only.md`), and carry over the fuller Layer 1 `Reporting` block from `single-provider/claude-only.md` instead of `coordinator.md`'s 1-line Gemini stub.
    3. **Single-provider fallback:** install the matching `single-provider/` profile (keeping its Layer 1 `Reporting` block intact — it addresses model-specific communication failure modes, not optional Layer 3 taste) — and **explicitly warn about `gpt-only.md`**: GPT-6.2 models are fast, sharp executors, but they react literally to wording and are harder to converse with in loose natural language, so without a separate coordinator the user must write tighter prompts and spell out scope, acceptance criteria, and constraints themselves.
- **Domain rules:** `rules/domains/github-and-upstream.md`, `performance-work.md`, and `visual-reports.md`. Keep `visual-reports.md` and `github-and-upstream.md` always-on (so they survive compactions and reach subagents); install `performance-work.md` conditionally where the harness supports domain rules, or reference it from instructions.
- **Role definitions and model budget:** Codex roles live in `~/.codex/agents/*.toml` (`advisor.toml` on `gpt-6.2-astra` `high`, `code-reviewer.toml` on `gpt-6.2-sol` `high`, plus the executor default `gpt-6.2-astra` `high` in `rules/coordinator.md`). Antigravity custom subagents live in `~/.gemini/config/agents/*.md` (and T3 Code's Antigravity provider `config/agents/*.md`): install `agents/advisor.md` there so Antigravity can run `invoke_subagent(TypeName="advisor")` for blind cross-family pairs alongside Codex `advisor.toml` in `/rethink` and ordinary second opinions (read-only is prompt-enforced with `git --no-optional-locks` because Antigravity's terminal sandbox mounts workspaces read-write). Claude Code uses a **different agent format** — Markdown files with YAML frontmatter (`name`, `description`, `tools`, `model`) in `~/.claude/agents/*.md` — never copy `.toml` files into `~/.claude/agents/`; translate the role contract into `.md` instead (see `why/claude-code-mapping.md`).
  - **Codex tiers (present these explicitly during setup because Astra `high` as everyday executor assumes a high-tier quota):**
    1. *Default (high-quota plan):* `gpt-6.2-astra` (`high`) for executor and `advisor`, `gpt-6.2-sol` (`high`) for `code-reviewer`.
    2. *Recommended step-down (best quality per quota):* `gpt-6.2-sol` (`high`) for routine execution and `code-reviewer`, keeping `gpt-6.2-astra` (`high`) for `advisor` (and hard debugging).
    3. *All Codex roles on `gpt-6.2-sol` (`high`):* possible on tight quotas, **but not recommended** — and avoid lowering reasoning effort to `medium`, as `high` is the quality-per-cost sweet spot.
    Update the installed copies of `coordinator.md`, `advisor.toml`, and `code-reviewer.toml` to match the user's chosen tier.
  - **Claude Code model defaults:** use **Opus** by default (do not offer Sonnet; Anthropic quotas work differently). Optionally offer **Fable** only for a read-only `advisor` agent, with a clear warning about its heavier quota/cost impact.
- **Hooks (`hooks/`):** `deny-destructive.py`, `deny-broad-process-match.py`, `keep-pr-watch.py`, and `project-doc-budget.py`. Follow `layers/2-machine/harness-tuning/#hook-setup-and-verification` for OS, shell, and harness compatibility:
  - POSIX shell guards (`deny-destructive.py`, `deny-broad-process-match.py`) require `shfmt` and a POSIX shell (omit them on native Windows PowerShell/cmd without `shfmt`).
  - `keep-pr-watch.py` requires T3 Code's `unwatch_pull_request` tool and `gh`.
  - `project-doc-budget.py` applies to Codex and Antigravity, not Claude Code.
- **Skills (`skills/`, 11 total):**
  - *Stack-specific:* `bun-runtime`, `typescript`, `interface-polish`, `fallow-baselines`.
  - *Cross-stack workflow:* `field-notes`, `rethink`, `socratic-tutor`, `agent-papercuts`, `html-report`, `concept-diagram`, `github-attachments`.
  Recommend stack skills matching the user's projects, and present the cross-stack skills explicitly so the user can pick which ones they want.

### Layer 2 — Machine and environment (`layers/2-machine/`)
Check all five recipes and adapt to the host's real OS instead of copying NixOS commands:
- `environment.nixos.example.md` — substitute the host's package lookup, OS trash/Recycle Bin, and temp directory conventions.
- `memory-cap/` (`scoped`) — Linux user `systemd` memory cap (or note the macOS/Windows equivalent from `layers/2-machine/README.md`).
- `chrome-devtools/` — dedicated persistent Chrome profile + MCP config snippet.
- `harness-tuning/` — independent English `LC_MESSAGES`/`LC_NUMERIC` locale setup, config tuning (`codex.config.example.toml`, `gemini.config.example.json`), and Antigravity compaction setting.
- `remote-preview-tailscale.md` — only if the user previews local apps on another device over Tailscale.

### Layer 3 — Personal taste (`layers/3-personal/preferences.example.md`)
Read `preferences.example.md` (voice-dictation typo handling, direct pushback, overnight autonomy, preferred language toolchains). Present these as optional personal choices to keep, adjust, or drop. Never copy the author's personal habits silently, and never omit Layer 3 without mentioning it.

### Upstream contribution kit (`upstream-kit/`)
Standalone local review queue and `PLAYBOOK.md` for filing bug reports and PRs to open-source repos. Offer it explicitly; do not run `bun install` or initialize a queue until the user confirms they want it.

## 3. Ask before writing when human choices are missing

If the user has not yet specified their subscriptions/harnesses, which optional skills and Layer 2/3/`upstream-kit` components they want, or explicitly told you to apply your recommended defaults immediately, **do not write global config or stage an installer yet**.

Instead, run read-only checks (including hook unit tests in the repo) and reply with:
1. **Machine summary:** OS, shell, locale, detected harnesses, available/missing prerequisites (`python3`, `shfmt`, `bun`, `gh`, `chrome`, `systemd-run`), and detected project stacks.
2. **Recommended plan by layer:** what you recommend installing or adapting automatically once confirmed, and what is optional.
3. **One compact numbered list of unanswered choices:** only what a human must decide:
   - **Active subscriptions, harnesses, role split, and model budget:** confirm which detected providers the user actually has active subscriptions for (and whether they use T3 Code); briefly note why a cross-provider split is preferred, the recommended role order (Gemini 4 Neon coordinator + Codex executor first; Claude Code Opus coordinator + Codex executor second with Claude's cache/guarantee-creep caveats; single-provider fallback with the explicit warning that GPT-only requires much more precise human prompting/briefing, and optionally Fable as a heavy-quota `advisor` on Claude-only). If they use Codex, flag that `gpt-6.2-astra` (`high`) as everyday executor assumes a high-tier quota and offer the three tiers at `high` effort: (1) Astra executor + Astra `advisor` + Sol reviewer, (2) Sol `high` executor + Astra `high` `advisor` + Sol reviewer, or (3) all on Sol `high` (discouraged, and do not recommend dropping to `medium`).
   - **Optional skills** from all 11, **Layer 2 opt-ins**, **`upstream-kit`**, and **Layer 3 personal preferences**.

## 4. Applying the agreed setup

Once the user answers (or explicitly asks you to apply defaults immediately):

- **Merge, never overwrite silently:** preserve existing `AGENTS.md`, `CLAUDE.md`, `config.toml`, `hooks.json`, and `settings.json`. Refuse or show a diff if a file needs manual merging.
- **Do not silently rewrite rule semantics:** keep Layer 1 rules intact aside from explicit host/path substitutions. If a host quirk requires changing a script or rule, state the exact change and reason in your report.
- **Reference a stable path:** link or point hooks and skills at a stable checkout path (or one documented install location) and verify that re-running installation is idempotent.
- **Verify before claiming ready:** run the applicable hook unit tests and smoke checks from `layers/2-machine/harness-tuning/#hook-setup-and-verification` before enabling hooks.
- **Handle read-only global directories cleanly:** if your sandbox mounts global config directories (`~/.codex`, `~/.agents`, `~/.claude`, `~/.gemini`) read-only, say so clearly, stage the complete agreed bundle with an idempotent activation script, test activation in a temporary directory, and give the user the exact terminal command (plus post-install steps such as reviewing hooks in Codex `/hooks`).
- **Account for every component in your final report:** list what was **installed/staged**, **adapted for this host**, **skipped (with reason)**, and **manual follow-up steps**.
