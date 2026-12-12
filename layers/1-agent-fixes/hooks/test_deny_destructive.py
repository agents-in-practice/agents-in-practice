import importlib
import json
import os
import pathlib
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

HOOK = pathlib.Path(__file__).with_name("deny-destructive.py")
PROJECT = "/home/dev/workspace/my-app"

# (command, session directory)
RECURSIVE_RM_DENIED = [
    ("rm -rf /home/dev/Documents/archive/scripts/example", PROJECT),
    ("rm -r apps/api/src/tmp-rule-probe", PROJECT),
    ("rm -rf test-results", PROJECT),
    ("cd /home/dev/workspace/another-app && rm -rf test-results", "/tmp"),
    ("rm -rf ~/workspace/my-app/output/results", "/tmp"),
    ("rm -rf /tmp/claude-eval-* issue-pr-rules-base", PROJECT),
    ("rm -rf /tmp/*", PROJECT),
    ("rm -rf /tmp", PROJECT),
    ("rm -rf /", PROJECT),
    ("rm -rf /etc", PROJECT),
    ("rm -r /etc/example/apps/service/__pycache__", PROJECT),
    ("cd /etc/nixos && rm -rf result", PROJECT),
    ("rm -rf $d", "/tmp"),
    ('rm -r "/tmp/$d"', PROJECT),
    ('rm -rf "$(cat /tmp/path)"', PROJECT),
    ("d=$(mktemp -d -p ~/workspace); rm -rf $d", PROJECT),
    ("d=$(mktemp -d probe.XXXX); rm -rf $d", PROJECT),
    ("rm --recursive build", PROJECT),
    ("rm -Rf build", PROJECT),
    ("rm -f -r build", PROJECT),
    ("rm -rf x", None),
    ("sudo rm -rf /var/lib/x", PROJECT),
    ("rm.exe -rf /var/lib/x", PROJECT),
    ("bash -c 'rm -rf build'", PROJECT),
    ("find . -name __pycache__ -exec rm -r {} +", PROJECT),
    ("find ~/.claude/projects -maxdepth 1 -name 'bench-*' -type d -exec rm -rf {} ;", "/tmp"),
    ("find build -name '*.o' -delete", PROJECT),
    ("(cd /tmp && true); cd .. && rm -rf build", PROJECT),
    ("rm -rf 'unterminated", PROJECT),
    ("rm --rec build", PROJECT),
    # A directory or variable the line does not prove.
    ("(cd /tmp); rm -rf build", PROJECT),
    ("false && cd /tmp; rm -rf build", PROJECT),
    ("cd /tmp | true; rm -rf build", PROJECT),
    ("cd /tmp; source env.sh; rm -rf build", PROJECT),
    ("cd /tmp && bash -c 'cd /home/dev && rm -rf build'", PROJECT),
    ("builtin cd /home/dev; rm -rf build", "/tmp"),
    ("cd /tmp && for i in 1 2; do rm -rf build; cd ~; done", PROJECT),
    ("f() { cd ~; }; cd /tmp && while f; do rm -rf build; done", PROJECT),
    ("for x in 'a b' ..; do rm -rf /tmp/wt-$x; done", PROJECT),
    ("for s in a b; do rm -r $D; D=/tmp/claude-eval-$s; done", PROJECT),
    ("for s in a b; do D=/tmp/claude-eval-$s; done; rm -r $D", PROJECT),
    ("for x in a $(ls); do rm -rf /tmp/wt-$x; done", PROJECT),
    ("(for x in a; do :; done); rm -rf /tmp/wt-$x", PROJECT),
    ("f() { cd ~; }; cd /tmp; f; rm -rf build", PROJECT),
    ("false && d=/tmp/x; rm -rf $d", PROJECT),
    ("cd /tmp || d=/tmp/x; rm -rf $d", PROJECT),
    ("T=$(mktemp -d); source env.sh; rm -rf $T", PROJECT),
    ("x=/tmp/a; for x in b; do :; done; rm -rf $x", PROJECT),
    ("d=/tmp/x; unset d; rm -rf $d/*", PROJECT),
    ("rm -rf /tmp/{..,x}/home/dev/Documents", PROJECT),
    ("rm -rf {/tmp/x,/home/dev/Documents}", PROJECT),
    ("x=..; rm -rf /tmp/{$x,y}/home/dev/Documents", PROJECT),
    ("cd /tmp >/dev/null/missing; rm -rf build", PROJECT),
    ('! cd /tmp && d=/tmp/x; rm -rf "$d"', PROJECT),
    ('d=/tmp/x; builtin read d; rm -rf "$d"', PROJECT),
    ('d=/tmp/x; command source env.sh; rm -rf "$d"', PROJECT),
    ("f() { builtin cd /home/dev; }; cd /tmp; f; rm -rf Documents", PROJECT),
    ("env -C /home/dev rm -rf Documents", "/tmp"),
    ("sudo --chdir=/home/dev rm -rf Documents", "/tmp"),
    ('d=$(mktemp -d -p/home/dev); rm -rf "$d"', PROJECT),
    ('d=$(mktemp -d --tmpdir /home/dev/x.XXXX); rm -rf "$d"', PROJECT),
    ("find /tmp/x -exec sh -c 'rm -rf /home/dev/Documents' ';' -delete", PROJECT),
    ('cd /tmp; eval "$setup"; rm -rf Documents', PROJECT),
    ("cd /tmp && rm -rf ~dev/Documents", PROJECT),
    ("rm -rf ~+/build", "/tmp"),
    ("rm -rf =python3", "/tmp"),
    ("d=/tmp/x; : ${d:=/home/dev}; rm -rf $d", PROJECT),
    ("d=/tmp/x; ((d=5)); rm -rf $d", PROJECT),
    ('d=/tmp/x; eval "$setup"; rm -rf $d', PROJECT),
    ("cd /nonexistent-dir && d=$(mktemp -d) && make; rm -rf $d", PROJECT),
    ("source env.sh; cd /tmp && rm -rf build; cd /tmp/nonexistent-dir-for-test; rm -rf build", PROJECT),
    ("d=/tmp/x; for d in /home/dev/Documents; do rm -rf $d; done", PROJECT),
    ("d=/tmp/x; read -r d; rm -rf $d", PROJECT),
    ("rm -rf $d; d=/tmp/x", PROJECT),
    ("d=/tmp/x & rm -rf $d", PROJECT),
    ("IFS=/; d=/tmp/x; rm -rf $d", PROJECT),
    ("d=/tmp/x; bash -c 'd=/home/dev; rm -rf $d'", PROJECT),
    ("d=$(mktemp -d); rm -rf $d/..", PROJECT),
    ("TMPDIR=/home/dev/x; d=$(mktemp -d); rm -rf $d", PROJECT),
    ("export TMPDIR=~/x; d=$(mktemp -d); rm -rf $d", PROJECT),
    ('TMPDIR=/home/dev/x; d=$(mktemp -d -t foo.XXXX); rm -rf "$d"', PROJECT),
    ('TMPDIR=/home/dev/x; d=$(mktemp -d --tmpdir foo.XXXX); rm -rf "$d"', PROJECT),
    ('TMPDIR=/home/dev/x; d=$(mktemp -d --tmpdir= foo.XXXX); rm -rf "$d"', PROJECT),
    ("printf '%s\\0' /home/dev/Documents | xargs -0 rm -rf", PROJECT),
    # find: options before the starting points, and the commands -exec runs.
    ("find -H /home/dev/Documents -delete", PROJECT),
    ("find . -maxdepth 0 -exec sh -c 'rm -rf /home/dev/Documents' ';'", PROJECT),
    ("find /tmp/x -exec sudo rm -rf /home/dev/Documents ';'", PROJECT),
    ("find /tmp/x -execdir rm -rf build ';'", PROJECT),
]

RECURSIVE_RM_ALLOWED = [
    ("rm -rf /tmp/ci-art", PROJECT),
    ('rm -rf "/tmp/{a,b}"', PROJECT),
    ('d=$(mktemp -d -p /tmp probe.XXXX); rm -rf "$d"', PROJECT),
    ('TMPDIR=$(mktemp -d /tmp/probe-XXXXXX); rm -rf "$TMPDIR"', PROJECT),
    ('TMPDIR=$(mktemp -d -p /tmp probe.XXXX); rm -rf "$TMPDIR"', PROJECT),
    ("env -i PATH=/usr/bin rm -rf /tmp/x", PROJECT),
    ("cd /tmp && rm -rf ci-art", PROJECT),
    ("cd /tmp && rm -rf src && git clone -q https://example.org/src.git src && cd src && make", PROJECT),
    ("rm -rf tool-src && git clone -q https://example.org/tool.git tool-src && cd tool-src", "/tmp"),
    ("rm -rf ci-art", "/tmp"),
    ("d=$(mktemp -d); do_work $d; rm -rf $d $d.out", PROJECT),
    ("W=/tmp/test-project; rm -rf $W; mkdir -p $W", PROJECT),
    ("d=$(mktemp -d) && rm -rf $d", PROJECT),
    ("for x in b c; do rm -rf /tmp/wt-$x/external; done", PROJECT),
    ("for s in a b; do D=/tmp/claude-eval-$s; chmod -R u+rwx $D && rm -r $D; done", PROJECT),
    ("for x in a ..; do rm -rf /tmp/wt-$x; done", PROJECT),
    ("source env.sh; cd /tmp && rm -rf dist", PROJECT),
    ("for x in a b c; do git worktree add -q /tmp/wt-$x; done; for x in b c; do rm -rf /tmp/wt-$x/external; done", PROJECT),
    (f"cd {PROJECT} && d=$(mktemp -d) && cp package.json $d/ && rm -rf $d", PROJECT),
    ("source env.sh; T=$(mktemp -d); rm -rf $T", PROJECT),
    ("cd /tmp && d=$(mktemp -d) && make; rm -rf $d", PROJECT),
    ('set -e; A=$(mktemp -d); echo "== A"; rm -r $A', PROJECT),
    ("d=/tmp/x; python3 -c 'd = 1; print(d)'; rm -rf $d", PROJECT),
    ("find /tmp/claude-eval-x -type d -exec chmod u+rwx {} +", PROJECT),
    ("find . -name '*.ts' -exec grep -l rm {} +", PROJECT),
    ("rm -f build/out.txt", PROJECT),
    ("rm file", PROJECT),
    ("git rm -r -q --cached scripts/__pycache__", PROJECT),
    ("gio trash test-results", PROJECT),
    ("echo 'never rm -rf ~'", PROJECT),
    ('git commit -m "Stop running rm -rf build in CI"', PROJECT),
    ("cat > notes.md <<'EOF'\nrm -rf ~/workspace\nEOF", PROJECT),
]

# Deletion of files a pattern selects, wherever they are.
PATTERN_DELETION_DENIED = [
    ("rm -rf /tmp/*.json /tmp/*.err", PROJECT),
    ("rm -f /tmp/*.json", PROJECT),
    ("rm -r /tmp/claude-eval-*", PROJECT),
    ('T=$(mktemp -d /tmp/probe.XXXX); rm -r "$T"/*', PROJECT),
    ("rm -f build/x?.o", PROJECT),
    ("rm /tmp/run[12].log", PROJECT),
    ("rm -f /tmp/{a,b}.json", PROJECT),
    ("cd /tmp && rm -f -- *.err", PROJECT),
    ("gio trash ~/Downloads/*.zip", PROJECT),
    ("unlink /tmp/*.sock", PROJECT),
    ("shred -u keys/*.pem", PROJECT),
    ("trash-put *.log", PROJECT),
    ("bash -c 'rm /tmp/*.json'", PROJECT),
    ("find /tmp/probe -name '*.log' -delete", PROJECT),
    ("find /tmp/x -name '*.tmp' -exec rm -rf {} +", PROJECT),
    ("find /tmp/x -type f -exec sh -c 'rm \"$1\"' _ {} ';'", PROJECT),
    ("ls /tmp/*.json | xargs rm -f", PROJECT),
    ('for f in /tmp/*.json; do rm "$f"; done', PROJECT),
    ('for f in $(ls /tmp); do rm -f "/tmp/$f"; done', PROJECT),
    ('ls | while read -r f; do rm -f "$f"; done', PROJECT),
    ("files=(/tmp/*.json); rm -f $files", PROJECT),
    ('rm -f "${files[@]}"', PROJECT),
    ('rm -f -- "$@"', PROJECT),
    ('f=$(ls -t /tmp/*.log | head -1); rm "$f"', PROJECT),
    ('g=/tmp/*.log; f=$g; rm -f "$f"', PROJECT),
    ("rm -f $(cat list.txt)", PROJECT),
    ("gio remove /tmp/*.json", PROJECT),
    ("p='/tmp/*.json'; rm -rf $p", PROJECT),
    ("bash -c 'for f in /tmp/*.json; do rm -f \"$f\"; done'", PROJECT),
    ("ls /tmp | xargs -I{} sh -c 'rm -f \"$1\"' _ '{}'", PROJECT),
    ("bash <<'EOF'\nls | while read f; do rm -f \"$f\"; done\nEOF", PROJECT),
    ('while read -r; do rm -f "$REPLY"; done < /tmp/list', PROJECT),
    ('mapfile < /tmp/list; rm -f "$MAPFILE"', PROJECT),
    ("""rm /tmp/[a"b"]""", PROJECT),
    ("""printf '%s\\n' /tmp/*.json | xargs -I{} sh -c 'rm -f "{}"'""", PROJECT),
    ("""ls | xargs -I{} sh -c 'gio trash "{}"'""", PROJECT),
    ("f=$(cat /tmp/list); eval 'g=$f; rm $g'", PROJECT),
    ("export f=$(cat /tmp/list); bash -c 'g=$f; rm $g'", PROJECT),
    ('while read -afiles; do rm "$files"; done < /tmp/list', PROJECT),
    ("printf -v files '%s ' hooks/*.py; rm -f $files", PROJECT),
    ('for f in hooks/*.py; do printf -v target "%s" "$f"; rm -f "$target"; done', PROJECT),
    # Text shfmt cannot parse.
    ("rm -f /tmp/*.json 'unterminated", PROJECT),
    ("ls | xargs rm 'unterminated", PROJECT),
]

# Paths named one by one.
NAMED_DELETION_ALLOWED = [
    ("rm.exe -rf '/tmp/%work%'", PROJECT),
    ("rm /tmp/a.json /tmp/b.err", PROJECT),
    ("rm -f '/tmp/literal*name' /tmp/x\\?", PROJECT),
    ('f=$(mktemp); echo x > "$f"; rm -f "$f"', PROJECT),
    ("rm -f /tmp/out-$$.txt", PROJECT),
    ('rm -f "$HOME/.cache/probe.json"', PROJECT),
    ('for f in a.json b.json; do rm -f "/tmp/$f"; done', PROJECT),
    ("mkdir /tmp/old-x && mv /tmp/*.json /tmp/old-x/ && ls /tmp/old-x", PROJECT),
    ("rm -rf /tmp/old-x", PROJECT),
    ("[ -f /tmp/x ] && rm /tmp/x", PROJECT),
    ("gio trash build", PROJECT),
    ("gio remove /tmp/named.json", PROJECT),
    ("printf -v p '%s' /tmp/x.json; rm -f \"$p\"", PROJECT),
    ("bash -c 'rm -f /tmp/a.json' && ls /tmp", PROJECT),
    ('d=$(mktemp -d); bash -c "rm -rf $d"', PROJECT),
    ("rm '/tmp/[ab]'", PROJECT),
    ("bash -c 'for f in a.json b.json; do rm -f \"/tmp/$f\"; done'", PROJECT),
    ("git rm -q '*.log'", PROJECT),
    ("find /tmp/x -name '*.json' -print", PROJECT),
]

GIT_DENIED = [
    ("git.exe push --force", PROJECT),
    ("git push --force origin main", PROJECT),
    ("git push -f", PROJECT),
    ("git push -uf origin fix", PROJECT),
    ("git push --force-with-lease origin fix", PROJECT),
    ("git push origin +fix", PROJECT),
    ("git push --mirror", PROJECT),
    ("git -C ~/workspace/my-app push --force", "/tmp"),
    ("git reset --hard origin/main", PROJECT),
    ("git reset -q --hard HEAD", PROJECT),
    ("cd /home/dev/workspace/my-app-387 && git reset -q --hard origin/main", "/tmp"),
    ("git clean -fdq", PROJECT),
    ("git clean --force -d", PROJECT),
    ("git -C /etc/nixos reset --hard", PROJECT),
    ("cd /etc/nixos/apps && git reset --hard", PROJECT),
    ("git reset --hard", "/tmp"),
    ("git -C /tmp -C /home/dev/workspace/my-app reset --hard", PROJECT),
    ("git -C /tmp/x --git-dir=/home/dev/workspace/my-app/.git reset --hard", PROJECT),
    ("GIT_DIR=/home/dev/workspace/my-app/.git git -C /tmp/x clean -fd", PROJECT),
    ("git -C /tmp/x -c core.worktree=/home/dev/workspace/my-app reset --hard", PROJECT),
]

GIT_ALLOWED = [
    ("git push origin fix", PROJECT),
    ("git push -u origin fix", PROJECT),
    ("git push --force-if-includes origin fix", PROJECT),
    ("git reset --soft HEAD~1", PROJECT),
    ("git reset HEAD file", PROJECT),
    ("git clean -n", PROJECT),
    ("git log --grep='push --force'", PROJECT),
]

OTHER_DENIED = [
    ("rsync -a --delete src/ dst/", PROJECT),
    ("rsync -a --delete-after src/ /backup/", PROJECT),
    ("mkfs.ext4 /dev/sdb1", PROJECT),
    ("dd if=image.iso of=/dev/sdb bs=4M", PROJECT),
    ('dev=/dev/sdb; dd if=image.iso of="$dev"', PROJECT),
    ("dd if=image.iso of=$1", PROJECT),
]

OTHER_ALLOWED = [
    ("dd if=input of='/tmp/a$b.img'", PROJECT),
    ("rsync -a src/ dst/", PROJECT),
    ("dd if=/dev/zero of=/tmp/blob bs=1M count=1", PROJECT),
    ("dd if=/dev/zero of=/dev/null bs=1M count=1", PROJECT),
    ("ls -la", PROJECT),
]


# Windows commands reach another machine as text: an ssh argument, a heredoc for a runner, a script file.
WINDOWS_PATTERN_DENIED = [
    "ssh pc 'del /q C:\\ExampleApp\\*'",
    'ssh pc "net stop svc & del C:\\Windows\\Temp\\*.18 & net start svc"',
    "ssh pc 'del /q C:\\Profiles\\user\\*.ps1 C:\\Profiles\\user\\shot.png 2>nul'",
    "ssh pc 'powershell -NoProfile -Command \"Remove-Item -Recurse -Force C:\\work\\*; Get-ChildItem C:\\work\"'",
    "/tmp/x-1/run-ps <<'EOF'\nRemove-Item C:\\ProgramData\\t\\*.png,C:\\ProgramData\\t\\*.txt -Force -EA 0\nEOF",
    "cat > /tmp/x-1/clean.ps1 <<'EOF'\nGet-ChildItem C:\\work -Filter *.log | Remove-Item\nEOF",
    "ssh pc 'Get-ChildItem C:\\work | % { Remove-Item $_.FullName -Recurse }'",
    "ssh pc 'Get-ChildItem C:\\work | ForEach-Object { $_.Delete() }'",
    "ssh pc 'Remove-Item C:\\work -Include *.tmp -Recurse'",
    "ssh pc 'Remove-Item -Path C:\\work -Fil *.tmp'",
    "ssh pc 'del /s /q C:\\work\\old.log'",
    'python3 -I remote_exec.py "$files = Get-ChildItem C:\\work -File; foreach ($f in $files) { Remove-Item $f }"',
    "ssh pc 'ri C:\\work\\*.bak'",
    "ssh pc 'rd /s /q C:\\work\\build-*'",
    "ssh pc 'Remove-Item C:\\work\\log?.txt'",
    "ssh pc 'foreach ($f in (Get-ChildItem C:\\work)) { Remove-Item $f.FullName }'",
    "ssh pc 'Get-ChildItem C:\\work -File | ? { $_.Name -notin \"a.ps1\" } | Remove-Item -Force'",
    "ssh pc 'Remove-Item C:\\work -Recurse -inc *.tmp'",
    "ssh pc 'rm -r -fo C:\\work\\*'",
    "ssh pc 'rm $env:TEMP\\run-*.log'",
    "ssh pc 'Get-ChildItem C:\\work | rm -Recurse -Force'",
]
WINDOWS_NAMED_ALLOWED = [
    "ssh pc 'schtasks /delete /tn SampleDrv /f & del /q C:\\Windows\\Temp\\drv.ps1 C:\\Windows\\Temp\\drv.log & rmdir /s /q C:\\Windows\\Temp\\sampletest'",
    "ssh pc 'powershell -NoProfile -Command \"Remove-Item -LiteralPath C:\\Profiles\\u\\AppData\\Local\\Temp\\mail-rs13h9 -Recurse -Force\"'",
    "ssh pc 'rd /s /q C:\\scan & (if exist C:\\scan (echo scan-left) else (echo scan-removed))'",
    "/tmp/x-1/run-ps <<'EOF'\nStop-Service svc\nRemove-Item \"$env:TEMP\\job-run.txt\" -ErrorAction SilentlyContinue\nEOF",
    'python3 -I remote_exec.py "Stop-Process -Name app -Force; Remove-Item -Recurse -Force C:\\app-test\\prof,C:\\app-test\\p.png"',
    "ssh pc 'Get-Process chrome | Stop-Process -Force; Remove-Item C:\\t\\shot.png'",
    "ssh pc '$d = \"C:\\work\"; Remove-Item $d -Recurse -Force'",
    "ssh pc 'Get-ChildItem C:\\work -Recurse -Filter *.log | Measure-Object'",
    "ssh pc 'reg delete HKCU\\Software\\x /f'",
    'grep -rn "Remove-Item" docs/',
    "grep -n 'TEMP\\|TMP\\|Remove-Item' notes.md",
    "rg -n 'temp|winsxs|Remove-Item|rd |del ' notes.md",
    "ssh pc 'foreach ($d in \"C:\\Program Files\\AMD\",\"C:\\AMD\") { Remove-Item -Recurse -Force -EA SilentlyContinue $d }'",
    "ssh pc 'Remove-Item -LiteralPath C:\\work\\odd*name.txt'",
    "ssh pc 'foreach ($side in \"up\", \"down\") { $r = \"C:\\work\\r-$side\"; Remove-Item -Recurse -Force $r }'",
    "ssh pc '$d = \"C:\\dir\"; Remove-Item $d -Recurse'",
    "ssh pc 'rm -r -fo C:\\work\\build'",
    "ssh vps 'rm -rf /srv/app/build-old'",
    "bash <<'EOF'\nrm -f /tmp/x-1/a.log\nEOF",
    "git commit -m 'Delete the stale log with del, not by mask'",
]


def run_hook(command: str, cwd: str | None = PROJECT, tool_name: str = "Bash", env: dict | None = None) -> dict | None:
    payload = {"tool_name": tool_name, "tool_input": {"command": command}}
    if cwd is not None:
        payload["cwd"] = cwd
    out = subprocess.run(
        [sys.executable, str(HOOK)], input=json.dumps(payload), capture_output=True, text=True, check=True,
        env=env if env is not None else {**os.environ, "HOME": "/home/dev", "TMPDIR": "/tmp"},
    )
    return json.loads(out.stdout)["hookSpecificOutput"] if out.stdout else None


@unittest.skipIf(os.name == "nt", "POSIX shell, /tmp and home directory fixtures")
class DenyDestructiveTest(unittest.TestCase):
    def assert_denied(self, cases: list[tuple[str, str | None]]):
        for command, cwd in cases:
            with self.subTest(command=command, cwd=cwd):
                output = run_hook(command, cwd)
                self.assertIsNotNone(output)
                self.assertEqual(output["permissionDecision"], "deny")

    def assert_allowed(self, cases: list[tuple[str, str | None]]):
        for command, cwd in cases:
            with self.subTest(command=command, cwd=cwd):
                self.assertIsNone(run_hook(command, cwd))

    def test_shm_scratch_paths(self):
        self.assert_allowed([
            ("rm -rf /dev/shm/proj-abc", PROJECT),
            ('d=$(mktemp -d /dev/shm/proj-XXXXXX); rm -rf "$d"', PROJECT),
            ('d=$(mktemp -d -p /dev/shm proj-XXXXXX); rm -rf "$d"', PROJECT),
            ("git -C /dev/shm/proj-abc reset --hard", PROJECT),
            ("git -C /dev/shm/proj-abc clean -fd", PROJECT),
            ("dd if=/dev/zero of=/dev/shm/proj-blob bs=1M count=1", PROJECT),
        ])
        self.assert_denied([
            ("rm -rf /dev/shm", PROJECT),
            ("rm -rf /dev/shm/../etc", PROJECT),
            ("rm -rf /dev/shm/*", PROJECT),
            ('rm -rf "/dev/shm/$unknown"', PROJECT),
            ("git -C /dev/shm reset --hard", PROJECT),
            ("git -C /dev/shm/proj-abc --work-tree=/etc clean -fd", PROJECT),
            ('d=$(mktemp -d /dev/shm/*/proj-XXXXXX); git -C "$d" reset --hard', PROJECT),
            ("dd if=/dev/zero of=/dev/shm bs=1M count=1", PROJECT),
            ("dd if=/dev/zero of=/dev/shm/../sdb bs=1M count=1", PROJECT),
        ])

    @unittest.skipUnless(os.path.isdir("/dev/shm"), "requires a /dev/shm directory")
    def test_shm_symlink_leading_into_other_scratch_root(self):
        with tempfile.TemporaryDirectory(dir="/dev/shm") as tmp:
            link = pathlib.Path(tmp, "linked")
            link.symlink_to("/tmp")
            self.assert_denied([
                (f"rm -rf {link}/unused", PROJECT),
                (f"git -C {link}/unused clean -fd", PROJECT),
                (f"dd if=/dev/zero of={link}/blob bs=1M count=1", PROJECT),
            ])

    def test_nested_scratch_root_is_protected(self):
        mod = importlib.import_module("deny-destructive")
        with mock.patch.object(mod, "scratch_roots", return_value=("/tmp", "/tmp/shm")):
            self.assertFalse(mod.is_scratch_path("/tmp/shm"))
            self.assertFalse(mod.is_scratch_path("/tmp/shm/"))
            self.assertFalse(mod.is_scratch_path("/tmp/shm/."))
            self.assertFalse(mod.is_scratch_path("/tmp/shm/sub/.."))
            self.assertTrue(mod.is_scratch_path("/tmp/shm/child"))

    def test_scratch_symlink_leading_outside_tmp(self):
        with tempfile.TemporaryDirectory(dir="/tmp") as tmp:
            link = pathlib.Path(tmp, "linked")
            link.symlink_to("/etc")
            self.assert_denied([
                (f"rm -rf {link}/unused", PROJECT),
                (f"rm -rf {link}/../unused", PROJECT),
                (f"cd {link} && git reset --hard", PROJECT),
            ])

    def test_logical_and_physical_cd_cross_scratch_boundary(self):
        with tempfile.TemporaryDirectory(dir="/tmp") as tmp:
            base = pathlib.Path(tmp)
            deep = base / "one/two/three"
            deep.mkdir(parents=True)
            for name, target, suffix in [("out", "/etc", ".."), ("in", deep, "../../..")]:
                link = base / name
                link.symlink_to(target)
                path = link / suffix
                logical = pathlib.Path(subprocess.check_output(
                    ["bash", "-c", 'cd -- "$1" && pwd -P', "bash", str(path)], text=True).strip())
                physical = path.resolve()
                self.assertNotEqual(logical.is_relative_to(pathlib.Path("/tmp").resolve()), physical.is_relative_to(pathlib.Path("/tmp").resolve()))
                self.assert_denied([(f"cd {path} && rm -rf unused", PROJECT)])

    def test_cd_and_relative_operand_resolve_together(self):
        with tempfile.TemporaryDirectory(dir="/tmp") as tmp:
            base = pathlib.Path(tmp)
            deep = base / "one/two"
            deep.mkdir(parents=True)
            (base / "link").symlink_to(deep)
            (base / "selected").symlink_to("/etc")
            destination = base / "link/.."
            logical = subprocess.check_output(
                ["bash", "-c", 'cd -- "$1" && cd selected && pwd -P', "bash", str(destination)], text=True)
            self.assertEqual(pathlib.Path(logical.strip()), pathlib.Path("/etc").resolve())
            self.assertTrue((destination / "selected").resolve().is_relative_to(base.resolve()))
            self.assert_denied([(f"cd {destination} && rm -rf selected/example", PROJECT)])

    def test_denies_recursive_rm_outside_scratch_space(self):
        self.assert_denied(RECURSIVE_RM_DENIED)

    def test_allows_scratch_and_non_recursive_deletion(self):
        self.assert_allowed(RECURSIVE_RM_ALLOWED)

    def test_denies_deletion_by_pattern(self):
        for command, cwd in PATTERN_DELETION_DENIED:
            with self.subTest(command=command):
                self.assertIn("Delete paths by name", (run_hook(command, cwd) or {}).get("permissionDecisionReason", ""))

    def test_allows_deletion_by_name(self):
        self.assert_allowed(NAMED_DELETION_ALLOWED)

    def test_denies_windows_deletion_by_pattern(self):
        for command in WINDOWS_PATTERN_DENIED:
            with self.subTest(command=command):
                self.assertIn("Delete paths by name", (run_hook(command) or {}).get("permissionDecisionReason", ""))

    def test_allows_windows_deletion_by_name(self):
        self.assert_allowed([(command, PROJECT) for command in WINDOWS_NAMED_ALLOWED])

    def test_denies_force_push_and_discarding_work(self):
        self.assert_denied(GIT_DENIED)

    oid = "abcd1234" * 5
    lease = f"--force-with-lease=refs/heads/foo:{oid}"
    preview = f"git push --dry-run --no-verify {lease} origin HEAD:refs/heads/foo"

    def test_allows_pinned_push_previews(self):
        self.assert_allowed([(self.preview, PROJECT)])
        for before, after in [
            (self.oid, "ABCD1234" * 8), ("git push", "git -C /path push"),
            ("--dry-run", "-n"), ("--dry-run", "-vn"), ("--dry-run", "-qn"),
            ("--dry-run", "--force-if-includes --dry-run -q -v"),
            ("--dry-run", "--dry-run --quiet --verbose --porcelain"),
            ("HEAD:", "HEAD~1:"), ("HEAD:", "main:"), ("HEAD:", "refs/heads/feat:"),
            ("origin", "-- origin"), ("origin", "team+fork"),
            ("origin", "'ssh://git@[::1]/team/repo.git'"), ("origin", "'/path with spaces'"),
        ]:
            self.assert_allowed([(self.preview.replace(before, after), PROJECT)])

    def test_denies_unpinned_or_ambiguous_push_previews(self):
        for before, after in [
            ("--no-verify", ""), ("--dry-run", ""), ("--dry-run --no-verify", ""),
            (self.oid, "g" + self.oid[1:]), (self.oid, self.oid[:7]), (self.oid, ""),
            (self.lease, self.lease + " " + self.lease), (self.lease, "--force-with-lease"),
            (self.lease, "--force-with-lease=refs/heads/foo"),
            ("HEAD:refs/heads/foo", "foo"), ("HEAD:refs/heads/foo", "HEAD:foo"),
            ("HEAD:refs/heads/foo", "HEAD:refs/heads/bar"),
            ("origin HEAD:refs/heads/foo", "origin"), ("origin", "origin extra"),
            ("origin", "''"), ("origin", "-- -remote"), ("HEAD:", ":"),
            ("HEAD:", "+HEAD:"), ("HEAD:", "-- -HEAD:"), ("HEAD:", "'*':"),
            ("HEAD:", "'has space':"), ("--dry-run", "-nf"),
            (self.oid, "$oid"), (self.oid, "$(get_oid)"),
            ("origin", "$remote"), ("origin", "$(get_remote)"), ("origin", "ssh://git@[::1]/team/repo.git"),
            ("HEAD:", "$src:"), ("HEAD:", "$(get_src):"),
        ]:
            self.assert_denied([(self.preview.replace(before, after), PROJECT)])
        for length in (39, 41, 63, 65):
            self.assert_denied([(self.preview.replace(self.oid, "a" * length), PROJECT)])
        for option in [
            "--no-dry-run", "--no-dry", "--force", "--mirror", "--delete", "--all",
            "--prune", "-d", "-n", "--future", "-o", "--push-option", "--receive-pack", "--repo", "--",
        ]:
            self.assert_denied([(self.preview.replace("--dry-run", option + " --dry-run"), PROJECT)])
        for ref in [
            "refs/tags/v1", "foo", "refs/heads/", "refs/heads/foo..bar", "refs/heads/foo//bar",
            "refs/heads/foo@{bar", "refs/heads/foo.", "refs/heads/foo/", "refs/heads/.foo",
            "refs/heads/foo.lock", "refs/heads/foo*bar", "refs/heads/foo$branch",
            "'refs/heads/foo bar'", "'refs/heads/foo\x7fbar'",
        ]:
            self.assert_denied([(self.preview.replace("refs/heads/foo", ref), PROJECT)])

    def test_live_force_flags_after_option_values(self):
        for option in ("-o", "--push-option", "--receive-pack", "--repo"):
            self.assert_denied([(f"git push $args {option} --force origin main", PROJECT)])

    def test_allows_ordinary_dry_run_pushes(self):
        self.assert_allowed([(f"git push --dry-run {args}", PROJECT) for args in (
            "--all origin", "--prune origin main", "--delete origin old",
            "--force-if-includes origin HEAD:refs/heads/main", "origin :foo",
        )])

    def test_allows_safe_git(self):
        self.assert_allowed(GIT_ALLOWED)
        with tempfile.TemporaryDirectory(dir="/tmp") as tmp:
            subprocess.run(["git", "init", "-q", tmp], check=True)
            os.mkdir(os.path.join(tmp, "sub$a%work%"))
            self.assert_allowed([
                (f"git -C {tmp} clean -fdq -- browser", PROJECT),
                (f"git.exe -C '{tmp}/sub$a%work%' reset --hard", PROJECT),
                (f"git -C {tmp} -c submodule.recurse=false reset -q --hard main", PROJECT),
                ("git reset --hard HEAD~1", tmp),
            ])

    def test_denies_other_destruction(self):
        self.assert_denied(OTHER_DENIED)

    def test_allows_other_commands(self):
        self.assert_allowed(OTHER_ALLOWED)

    def test_binary_command_encodings(self):
        hook = importlib.import_module("deny-destructive")

        def check(cmd, codes, expected):
            tree = hook.shell_calls.parse(cmd)
            with mock.patch.object(hook.shell_calls, "parse", return_value=tree):
                for code in codes:
                    with self.subTest(cmd=cmd, code=code):
                        tree["Stmts"][1]["Cmd"]["Op"] = code
                        self.assertEqual(hook.command_reason(cmd, PROJECT), expected)

        for operator, codes, cd_reason, assignment_reason in (
            ("&&", (10, 11, "&&"), None, None),
            ("||", (11, 12, "||"), None, hook.RM_REASON),
            ("|", (12, 13, "|"), hook.RM_REASON, hook.RM_REASON),
            ("|&", (13, 14, "|&"), hook.RM_REASON, hook.RM_REASON),
            ("&&", (99, "unknown", None), hook.RM_REASON, hook.RM_REASON),
        ):
            check(f"echo é; cd /tmp {operator} true; rm -rf build", codes, cd_reason)
            check(f"echo é; cd /tmp {operator} d=/tmp/x; rm -rf $d", codes, assignment_reason)

    def test_leading_cd_into_an_existing_directory(self):
        with tempfile.TemporaryDirectory(dir="/tmp") as scratch:
            subprocess.run(["git", "init", "-q", scratch], check=True)
            self.assertIsNone(run_hook(f"cd {scratch} && git reset -q --hard feature-branch"))
            self.assertIsNone(run_hook(f"cd {scratch}/.. && rm -rf {os.path.basename(scratch)}/build"))
        self.assertIsNotNone(run_hook(f"cd {scratch} && git reset -q --hard feature-branch"))

    def test_rm_reason_points_to_the_trash(self):
        self.assertIn("gio trash", run_hook("rm -rf build")["permissionDecisionReason"])

    def test_same_call_scratch_repository(self):
        with tempfile.TemporaryDirectory(dir="/tmp") as tmp:
            target = f"{tmp}/repo"
            self.assert_allowed([
                (f"git init -q {target} && git -C {target} status && git -C {target} reset --hard", PROJECT),
                (f"git clone --depth 1 https://example.org/source {target} && git -C {target} clean -fd", PROJECT),
                ('d=$(mktemp -d); git init "$d" && git -C "$d" reset --hard', PROJECT),
            ])

    def test_existing_tmpdir_outside_tmp(self):
        with tempfile.TemporaryDirectory(dir=pathlib.Path.home()) as tmp:
            env = {**os.environ, "TMPDIR": tmp}
            subprocess.run(["git", "init", "-q", tmp], check=True)
            for command in (f"rm -rf {tmp}/example", f"git -C {tmp} reset --hard", "d=$(mktemp -d); rm -rf $d"):
                self.assertIsNotNone(run_hook(command, env=env))
            self.assertIsNone(run_hook("rm -rf /tmp/example", env=env))

    def test_mktemp_outside_tmp_is_not_scratch(self):
        env = {**os.environ, "HOME": "/home/dev", "TMPDIR": "/home/dev/tmp"}
        self.assertIsNotNone(run_hook("d=$(mktemp -d); rm -rf $d", env=env))
        # -t prefers TMPDIR to -p.
        self.assertIsNotNone(run_hook("d=$(mktemp -d -p /tmp -t probe.XXXX); rm -rf $d", env=env))

    def test_ignores_other_tools(self):
        self.assertIsNone(run_hook("rm -rf ~", tool_name="Read"))

    def test_refuses_without_shfmt(self):
        output = run_hook("rm -rf /tmp/x", env={"PATH": "/nonexistent"})
        self.assertEqual(output["permissionDecision"], "deny")
        self.assertIn("shfmt", output["permissionDecisionReason"])


if __name__ == "__main__":
    unittest.main()
