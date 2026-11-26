# 🟡 Machine and environment

Replace each recipe with something verified on the machine that will run it.

| Recipe | NixOS example | Ubuntu | macOS | Windows |
|---|---|---|---|---|
| [Environment](environment.nixos.example.md) | Temporary Nix shell, niri window inspection, desktop trash | Use distro packages and your desktop's trash | Use the installed package manager and Finder Trash | Use installed tools and Recycle Bin |
| [Chrome DevTools](chrome-devtools/) | Dedicated profile on loopback | Same flags on Chrome | Launch the application binary | Launch chrome.exe with a separate data directory |
| [Memory cap](memory-cap/) | User systemd scope in caller's slice | Same with a user systemd manager | Limit a build container | Limit a build container or provision a Job Object |
| [Harness tuning](harness-tuning/) | Explicit shell locale, trimmed catalog, rebuild hook | Verify installed locales, omit rebuild hook | Select an available English locale | Configure the shell or WSL locale used by the harness |
| [Remote preview](remote-preview-tailscale.md) | Loopback socket and tailnet Serve | Same with systemd | Run the backend explicitly or with launchd | Run the backend explicitly or as a service |
