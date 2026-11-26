# Upstream kit

Review proposed upstream contributions locally before anything is published. The page collects decisions and notes. An agent can read those decisions from the same checkout using the CLI. [PLAYBOOK.md](PLAYBOOK.md) also works on its own.

## Quick start

Install Bun (tested with 1.4.5). From this directory, start a sample queue:

```sh
bun install
mkdir -p drafts
cp -R examples/drafts/. drafts/
bun run build --offline
bun run serve
```

Open http://127.0.0.1:8766/. The two sample entries are fictional. Open the PR, inspect the body and private note, and choose **Revise** to see a decision appear in the CLI. Stop the server with Ctrl+C. Its default listener is loopback. Use `--port` to select a different port. If you already proxy the app through Tailscale Serve, `--allow-tailscale` permits its HTTPS host names. Only that option enables Tailscale lookups.

## On-demand launch and idle stop

The review server does not need to stay running in the background:

- Pass `--idle-stop <seconds>` to stop the process automatically once no review tab holds its `/api/events` stream and no handoff is in flight for that long (for example `--idle-stop 600` for 10 minutes).
- Pass `--page-port <port>` when a local socket proxy fronts the server on a different port so Host and Origin checks match the browser URL (`http://127.0.0.1:8766/`).

On Linux with user `systemd` and `socat`, you can start the server on the first browser visit to `http://127.0.0.1:8766/` and let it exit when idle (`Bun.serve` does not adopt an inherited systemd listening socket directly, so a per-connection `Accept=yes` relay forwards `8766` to the backend on `8768`):

```ini
# ~/.config/systemd/user/upstream-drafts.socket
[Unit]
Description=Upstream drafts review page socket
[Socket]
ListenStream=127.0.0.1:8766
Accept=yes
[Install]
WantedBy=sockets.target
```

```ini
# ~/.config/systemd/user/upstream-drafts@.service
[Unit]
Description=Upstream drafts review page connection
BindsTo=upstream-drafts.service
After=upstream-drafts.service
CollectMode=inactive-or-failed
[Service]
StandardInput=socket
ExecStart=/usr/bin/socat STDIO TCP:127.0.0.1:8768
```

```ini
# ~/.config/systemd/user/upstream-drafts.service
[Unit]
Description=Upstream drafts review page
[Service]
Type=simple
WorkingDirectory=/path/to/upstream-kit
ExecStart=/path/to/bun /path/to/upstream-kit/src/server.ts --port 8768 --page-port 8766 --idle-stop 600
ExecStartPost=/bin/bash -c 'until (exec 3<>/dev/tcp/127.0.0.1/8768) 2>/dev/null; do kill -0 $MAINPID || exit 1; sleep 0.1; done'
Restart=no
```

Enable the socket once with `systemctl --user daemon-reload && systemctl --user enable --now upstream-drafts.socket`. On macOS or Windows, run `bun run serve -- --idle-stop 600` when needed or wrap it with your host's service manager.

## Working with drafts

```sh
printf 'Search loses focus\nPress Escape twice in the search field.\n' | bun run finding example/catalog
bun run decisions
```

A finding submitted through the CLI awaits review. **+ Finding** in the page records a finding already chosen for investigation. A post draft contains `meta.yaml`, `body.md` for publication, and `note.md` for private context. Findings use `meta.yaml` and optional details in `finding.md`. Use `bun run number` to reserve a number for a new hand-written draft. See [AGENTS.md](AGENTS.md) for decision tokens, renames, and closure.

The offline build checks local schemas, decisions, headings, proof requirements, and screenshot files. It renders the posts into `issue-drafts.md`, a private review document. The standard `bun run build` additionally checks supported forge references and closure states using authenticated GitHub CLI or GitLab HTTP requests as applicable.

When a posted draft is closed and its remaining work has been resolved, accepted, or assigned to a follow-up, record the outcome:

```sh
printf 'The merged fix restores focus after clearing search.\n' | bun run finish <id>
```

Replace `<id>` with the draft folder name. Finish writes a short record in `done/` and preserves the full draft in `state/finished/`. Drafts, decisions, screenshots, finished records, and build output are ignored by git. Back them up separately if needed.

## Project rules and optional handoff

Edit [src/repo-rules.ts](src/repo-rules.ts) to enable checks for selected repositories. Its commented entries show how to require headings per post kind, require visual evidence or a one-line `no_image` explanation, and require a PR verification section to start with a base-reproduction paragraph. All maps start empty.

To enable **Send to agent**, put your receiver's URL alone in `state/agent-webhook` after starting the server. Treat that file as a secret. On confirmation the receiver gets a JSON POST such as `{"ids":["example-search-fix-pr"]}`. A successful HTTP response acknowledges receipt. The receiver reads current decisions from this checkout. After an uncertain response, check the receiver before retrying. Without a webhook, run `bun run decisions` directly.

Run `bun run check` for type checking, lint, formatting, and tests. Browser tests use Bun.WebView with a locally available Chrome browser and run headlessly.

The embedded icons are licensed under the terms in [Third-party notices](THIRD_PARTY_NOTICES.md).
