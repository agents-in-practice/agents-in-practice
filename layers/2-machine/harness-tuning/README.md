# Tune the harness that runs the command

A localized Git conflict message once escaped an English matcher. A decimal parser also rejected a dot where the shell locale expected a comma. The [Codex example](codex.config.example.toml) sets message and numeric categories independently. Check `locale -a` on the host and test the actual child shell with `locale` and `printf '%.1f\n' 16.7`. An inherited LC_ALL overrides individual categories.

Merge selected blocks into your own config. Disabling unused skills and connectors reduces their discovery text on each turn. The status line surfaces context and usage while working. The [Gemini example](gemini.config.example.json) disables the unused swarm plugin in a setup that delegates through the coordinator.

The [NixOS hook](t3-nixos-rebuild.example.py) checks a sandboxed shell command and directs privileged rebuilds to the host administrator. To try it on that host, keep the script beside the bundled hook_io.py and shell_calls.py. Register it only for pre-tool shell events. Its Linux /proc check makes it a machine-specific example.

## Antigravity context costs

While a CLI resends inline base64 images on every turn, give a `self` subagent the screenshot paths and inspection questions and instruct it to inspect only (note that `self` inherits the parent's tools; it is instruction-scoped rather than a separate read-only sandbox). Batch related images and return text findings to the main session. Retire this workaround when the transport sends file references or image deltas.

## Hook setup and verification

Use Python 3.11+ for all hooks. Replace `{python}` in the [hook examples](../../1-agent-fixes/hooks/) with your local launcher (`python3` on Linux/macOS, `python` or `py -3` on Windows) and `{repo}` with the checkout's absolute path.

- **Cross-platform hooks (Linux, macOS, and native Windows PowerShell/cmd):** `keep-pr-watch.py` (requires T3's `unwatch_pull_request` tool and an authenticated GitHub CLI, `gh`) and `project-doc-budget.py` run on Python 3.11+ alone.
- **POSIX shell guards (`deny-destructive.py`, `deny-broad-process-match.py`):** powered by `shfmt` to parse POSIX shell ASTs on Linux, macOS, WSL, and Windows Git Bash (`winget install mvdan.shfmt` or `scoop install shfmt` on Windows). They do not parse native PowerShell or `cmd.exe` ASTs.

**Registration:**
- **Codex (`~/.codex/hooks.json`):** merge the event groups from `hooks.codex.example.json`, then review and trust the hooks in `/hooks`. **On native Windows PowerShell/cmd:** omit the `^Bash$` PreToolUse group (Codex labels native Windows `exec_command` calls `Bash` regardless of shell) and register only the `unwatch_pull_request$` (`keep-pr-watch.py`) and `Stop` (`project-doc-budget.py`) groups unless Codex is configured for a POSIX shell with `shfmt`.
- **Claude Code (`~/.claude/settings.json` under `hooks`):** copy only the `PreToolUse` groups from `hooks.codex.example.json` (do not register `project-doc-budget.py`, which measures Codex and Antigravity files, not `CLAUDE.md`). The `^Bash$` group covers POSIX `Bash` (Linux, macOS, WSL, Windows Git Bash with `shfmt`) and does not inspect Claude Code's native Windows `PowerShell` tool; on native Windows PowerShell-only setups, register only `unwatch_pull_request$` if using T3.
- **Antigravity (`.agents/hooks.json` for a workspace, or `~/.gemini/config/hooks.json` globally):** add the `agent-guards` group from `hooks.antigravity.example.json` (on upgrade from an older release of this starter, replace its previous guard group while keeping unrelated groups so hooks are not registered twice). **On native Windows PowerShell/cmd:** omit the `run_command` PreToolUse group and keep only the `unwatch_pull_request` and `Stop` entries unless `run_command` runs a POSIX shell with `shfmt`.
- **Windows JSON paths:** quote script paths containing spaces and double each literal backslash, e.g. `"command": "py -3 \"C:\\Agent Tools\\layers\\1-agent-fixes\\hooks\\project-doc-budget.py\""`.

**Verification (from the checkout root, before enabling):**
- **POSIX installation (Linux, macOS, WSL, or Windows Git Bash with `shfmt` and `git` on `PATH`):** run `{python} -m unittest discover -s layers/1-agent-fixes/hooks`, then verify end to end through the harness's active POSIX shell tool that `pgrep -f agent-hook-smoke` fails with the broad-process-match guard reason (not a missing-parser error) and `echo ok` succeeds.
- **Native Windows PowerShell/cmd installation (without `shfmt`):** run `{python} -m unittest discover -s layers/1-agent-fixes/hooks -p test_keep_pr_watch.py` and `{python} -m unittest discover -s layers/1-agent-fixes/hooks -p test_project_doc_budget.py` (passes with Python 3.11+ alone in both PowerShell and `cmd.exe`).
