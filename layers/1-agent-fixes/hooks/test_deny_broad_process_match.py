import json
import pathlib
import subprocess
import sys
import unittest

HOOK = pathlib.Path(__file__).with_name("deny-broad-process-match.py")

BROAD_KILLS = [
    "pkill.exe worker",
    "killall.exe worker",
    "pkill -f vite",
    "killall node",
    "sudo pkill waybar",
    "ls; pkill -9 -f 'opt/codex-desktop' 2>/dev/null",
    "npm run dev & sleep 2 && killall node",
    "pgrep -x vite | xargs pkill",
    "timeout 5 pkill -f server",
    "A=1 pkill x",
    "env A=1 killall x",
    "/run/current-system/sw/bin/pkill -x waybar",
    "bash -c 'pkill -f java'",
    "(cd app && pkill -f vite)",
    "pkill -f 'unterminated",
    "if pkill -0 vite; then echo stopped; fi",
    "echo stopping\npkill -f vite",
    "bash -lc 'pkill -f java'",
    "eval 'pkill -f java'",
    "diff <(pkill -f vite) /dev/null",
    "echo \"$(killall node)\"",
    "bash <<'EOF'\npkill -f vite\nEOF",
    "zsh <<< 'killall node'",
    'env A="$USER" pkill node',
    'sudo -u root bash -c "pkill node"',
    'xargs -I {} sh -c "pkill {}"',
    'watch -n 1 "pkill node"',
    "\\pkill node",
    "/run/current-system/sw/bin/time pkill node",
    "xargs --eof pkill node",
    "bash <<EOF\n\\$(pkill node)\nEOF",
]

FULL_COMMAND_LINE_MATCHES = [
    "pgrep.exe -f worker",
    'until ! pgrep -f "codex exec -s read-only" >/dev/null; do sleep 5; done',
    "pgrep -af vite",
    "pgrep -fa 'codex' | grep -v pgrep",
    "pid=$(pgrep -f 'prof4.py' | head -1)",
    "pgrep -u dev --full server",
    "timeout 5 pgrep -c -f codex",
    "ls && pgrep -fl node",
    "bash -c 'while pgrep -f job; do sleep 1; done'",
    "pgrep -f 'unterminated",
    "echo checking\nuntil ! pgrep -f codex >/dev/null; do sleep 5; done",
    "pgrep -P $(cat /run/app.pid) -f worker",
    "pgrep -fU1000 worker",
    "pgrep -cfU1000 worker",
    'watch -n 1 "pgrep -f node"',
]

ALLOWED = [
    "pgrep.exe -x worker",
    "kill 1234",
    "kill -TERM $(lsof -ti :5173)",
    "pgrep -x niri",
    "pgrep -P 1234",
    "pgrep -F /run/app.pid",
    "tail --pid=1234 -f /dev/null",
    "pgrep -x node; ls -f",
    "pgrep -x node\ntail -f /dev/null",
    "pgrep -P $(cat /run/app.pid) worker",
    "pgrep -cU1000 worker",
    "pgrep -Uf worker",
    "pgrep -- -foo",
    "pgrep -d -foo node",
    "bash > pkill",
    "bash 3<<'EOF'\npkill node\nEOF",
    "bash <<'EOF'\nprintf '%s\\n' \"\\$(pgrep -f node)\"\nEOF",
    "(cd app && pgrep -x vite) && tail -f log",
    "grep -rn pkill docs/",
    "echo 'do not use pkill or pgrep -f'",
    'git commit -m "Stop using killall in scripts"',
    "rg 'pkill|killall|pgrep' hooks",
    "ls -la",
    "grep -rl \"pgrep -f\" ~/.claude/projects",
    "gh search issues \"pkill killed claude\"",
    "ps -eo pid,args | grep \"until ! pgrep -f\"",
    "cat > notes.md <<'EOF'\npgrep -f matches its own shell\nkillall node\nEOF",
    "python3 - <<'EOF'\npattern = re.compile(r'(pkill|killall)')\nEOF",
    "codex exec 'review: if pkill slipped through, until ! pgrep -f hung'",
]


def run_hook(command: str, tool_name: str = "Bash", env: dict | None = None) -> dict | None:
    payload = json.dumps({"tool_name": tool_name, "tool_input": {"command": command}})
    out = subprocess.run(
        [sys.executable, str(HOOK)], input=payload, capture_output=True, text=True, check=True, env=env
    )
    return json.loads(out.stdout)["hookSpecificOutput"] if out.stdout else None


class DenyBroadProcessMatchTest(unittest.TestCase):
    def assert_denied(self, commands: list[str], reason_start: str):
        for command in commands:
            with self.subTest(command=command):
                output = run_hook(command)
                self.assertIsNotNone(output)
                self.assertEqual(output["permissionDecision"], "deny")
                self.assertTrue(output["permissionDecisionReason"].startswith(reason_start))

    def test_denies_broad_kills(self):
        self.assert_denied(BROAD_KILLS, "pkill and killall")

    def test_denies_full_command_line_matches(self):
        self.assert_denied(FULL_COMMAND_LINE_MATCHES, "pgrep -f")

    def test_allows_targeted_commands_and_mentions(self):
        for command in ALLOWED:
            with self.subTest(command=command):
                self.assertIsNone(run_hook(command))

    def test_ignores_other_tools(self):
        self.assertIsNone(run_hook("pkill -f vite", tool_name="Read"))

    def test_refuses_without_shfmt(self):
        output = run_hook("pgrep -x niri", env={"PATH": "/nonexistent"})
        self.assertEqual(output["permissionDecision"], "deny")
        self.assertIn("shfmt", output["permissionDecisionReason"])


if __name__ == "__main__":
    unittest.main()
