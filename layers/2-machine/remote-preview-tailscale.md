# Review a report on a phone

Put only the deliverable and assets in a dedicated directory. For a short session, run `python3 -m http.server 8791 --bind 127.0.0.1 --directory ./report`. Confirm the local response, inspect `tailscale serve status`, then choose an unused HTTPS port and serve the loopback backend, for example `tailscale serve --bg --https=8443 http://127.0.0.1:8791`. Use the HTTPS address printed by Serve on a phone signed into the authorized tailnet. Limit access with tailnet policy. Keep Chrome's debugging socket separate.

For recurring review, a systemd user socket with `ListenStream=127.0.0.1:8791` can start a matching service on first access. The backend must accept the inherited listening socket. For a server that binds its own port, use a socket-activated proxy and a separate backend port, with a service dependency that starts the backend. Binding the ordinary Python server to the socket unit's port would collide.

Check the report and assets from the phone. When finished, remove just this route with `tailscale serve --https=8443 off`, stop your server (and socket unit if used), and verify Serve status. [Serve reference](https://tailscale.com/docs/reference/tailscale-cli/serve) · [Socket proxy example](https://www.freedesktop.org/software/systemd/man/latest/systemd-socket-proxyd.html)
