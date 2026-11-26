# Contain a memory-heavy build

From this directory run `./scoped --memory 2G make -j2` or `./scoped make test`. Requires Bash, Linux cgroup v2 and a functioning systemd user manager. The wrapper reads the caller's slice, creates a transient scope there, sets MemoryMax and disables swap for that scope. With no override it budgets a quarter of physical memory. OOMPolicy=continue allows the surrounding session to handle a child killed by the kernel. The test exercises an actual capped allocation.

Run `python3 -m unittest discover -s .` here. For a containerized build, set a container memory limit (for example `docker run --memory=2g --memory-swap=2g IMAGE COMMAND`). A shell resource limit such as `ulimit -v` where supported bounds virtual address space per process, which differs from a group memory cap. Check the actual failure mode on the target OS.
