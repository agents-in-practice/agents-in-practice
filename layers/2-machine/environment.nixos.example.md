# Environment block for NixOS with niri

- Find a missing executable with `nix-locate bin/<name>`. Run it for this command with `nix shell nixpkgs#<package> -c <name>`. In unattended sessions choose the package explicitly.
- Use `gio trash` for recoverable deletion under the home directory. Inspect Trash metadata before restoring to the original location. Ask before deleting irreplaceable data.
- Create one scratch directory with `mktemp -d /tmp/my-project-XXXXXX`. Clean up only the returned directory. Put deliverables and non-rebuildable data in the project.
- For large builds and tests, use the [scoped wrapper](memory-cap/) installed as `bin/scoped`. Before measuring, inspect `systemd-cgtop -b -n 1` and `uptime` for competing VMs or builds. Record the load with results.
- Run tools headlessly, redirect stdin from `/dev/null` when appropriate, and redirect long-running output to a task log. Inspect it while the command runs. Piping through `tail` or `grep` can conceal a prompt until exit. For a stall inspect the process and `niri msg windows` for an unexpected dialog.
