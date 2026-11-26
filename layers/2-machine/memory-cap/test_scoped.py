import pathlib
import subprocess
import unittest

SCOPED = str(pathlib.Path(__file__).with_name("scoped"))


def run(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run([SCOPED, *args], capture_output=True, text=True, timeout=60)


def own_cgroup() -> pathlib.PurePosixPath:
    return pathlib.PurePosixPath(pathlib.Path("/proc/self/cgroup").read_text().strip().split(":", 2)[2])


SHOW_OWN_SCOPE = 'systemctl --user show "$(basename "$(cut -d: -f3 /proc/self/cgroup)")" -p {} --value'


class ScopedTest(unittest.TestCase):
    def test_without_a_command_prints_usage(self):
        result = run()
        self.assertEqual(result.returncode, 2)
        self.assertIn("usage: scoped", result.stderr)

    def test_command_runs_in_its_own_scope_inside_the_callers_slice(self):
        result = run("cat", "/proc/self/cgroup")
        cgroup = pathlib.PurePosixPath(result.stdout.strip().split(":", 2)[2])
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertRegex(cgroup.name, r"^run-.*\.scope$")
        self.assertEqual(cgroup.parent, own_cgroup().parent)

    def test_default_cap_is_a_quarter_of_ram(self):
        total_kib = next(int(line.split()[1]) for line in pathlib.Path("/proc/meminfo").read_text().splitlines() if line.startswith("MemTotal:"))
        result = run("bash", "-c", SHOW_OWN_SCOPE.format("MemoryMax"))
        self.assertEqual(int(result.stdout), total_kib // 4 * 1024)

    def test_extra_properties_reach_the_scope(self):
        result = run("-p", "CPUWeight=20", "bash", "-c", SHOW_OWN_SCOPE.format("CPUWeight"))
        self.assertEqual(result.stdout.strip(), "20", result.stderr)

    def test_a_process_over_the_cap_is_killed_alone(self):
        script = 'python3 -c "b = bytearray(128 * 1024 * 1024)"; echo "rc=$?"; echo after'
        result = run("--memory", "64M", "bash", "-c", script)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("rc=137", result.stdout)
        self.assertIn("after", result.stdout)


if __name__ == "__main__":
    unittest.main()
