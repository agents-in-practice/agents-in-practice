# Dedicated Chrome for agent tools

Launch a second browser process under your own account with a new, persistent data directory. These examples use the default Chrome executable location for each platform where applicable. Substitute the installed binary if needed.

**Linux**

```sh
google-chrome --remote-debugging-address=127.0.0.1 --remote-debugging-port=9222 --user-data-dir="$HOME/.local/share/agent-chrome"
```

**macOS**

```sh
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --remote-debugging-address=127.0.0.1 --remote-debugging-port=9222 --user-data-dir="$HOME/Library/Application Support/Agent Chrome"
```

**Windows PowerShell**

```powershell
& "$env:ProgramFiles\Google\Chrome\Application\chrome.exe" --remote-debugging-address=127.0.0.1 --remote-debugging-port=9222 "--user-data-dir=$env:LOCALAPPDATA\AgentChrome"
```

Open `http://127.0.0.1:9222/json/version` locally to confirm the browser is listening. Use Bun's `bunx` launcher with the [Antigravity manifest](mcp_config.antigravity.json) or [Codex snippet](codex-mcp.snippet.toml). If `upload_file` or `take_screenshot` needs files outside the active session root (for example `/tmp`, a shared reports folder, or a sibling projects directory), pass repeating `--workspace <dir>` flags in the MCP args — `--allow-unrestricted-paths` is ignored whenever the harness negotiates MCP `roots`. Restart your harness and open a new tab via its DevTools tools. Sign in there if the task requires it. Open, operate and close only tabs created by your session.

The directory survives restarts, so recurring tasks reuse approved sign-ins. Keeping the personal profile separate limits which tabs and accounts the debugging client can reach. Keep the debugging port on loopback. [Design rationale](../../../why/chrome-devtools-setup.md)
