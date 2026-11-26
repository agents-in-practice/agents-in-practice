import importlib.util
import pathlib
import unittest

spec = importlib.util.spec_from_file_location("hook", pathlib.Path(__file__).with_name("t3-nixos-rebuild.example.py"))
hook = importlib.util.module_from_spec(spec)
spec.loader.exec_module(hook)

REFUSED = [
    "sudo nixos-rebuild switch --flake /etc/nixos#example-host",
    "cd /etc/nixos && sudo nixos-rebuild build",
    "run0 nixos-rebuild switch",
    "/run/wrappers/bin/sudo /run/current-system/sw/bin/nixos-rebuild switch",
    "git pull; sudo nixos-rebuild test 2>&1 | tail",
    'sudo "nixos-rebuild" switch',
    "sudo 'nixos-rebuild' switch",
    '"sudo" "$HOME/bin/nixos-rebuild" switch',
]

ALLOWED = [
    "systemd-run --user --wait -P --quiet sudo nixos-rebuild switch",
    "nixos-rebuild build --flake /etc/nixos#example-host",
    "sudo systemctl restart foo",
    "git commit -m 'run sudo nixos-rebuild switch'",
    "gh issue create --body-file - <<'EOF'\nsudo nixos-rebuild switch\nEOF",
    "echo \"sudo nixos-rebuild\"",
]


class CommandRefused(unittest.TestCase):
    def test_refused(self):
        for cmd in REFUSED:
            with self.subTest(cmd=cmd):
                self.assertTrue(hook.command_refused(cmd))

    def test_allowed(self):
        for cmd in ALLOWED:
            with self.subTest(cmd=cmd):
                self.assertFalse(hook.command_refused(cmd))


if __name__ == "__main__":
    unittest.main()
