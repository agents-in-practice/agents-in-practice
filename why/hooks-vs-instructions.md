# Put the check where the action happens

A request to avoid destructive shell commands competes for the agent's attention on every turn. A pre-tool hook can inspect the resolved command and its working directory immediately before execution. The shell guards parse compound commands with shfmt so quoted examples and executable operations can receive different decisions. They cover recognized shell events and command families. Other tool paths or arbitrary programs need their own controls.

The harnesses encode the same decision differently. Antigravity can supply the command's Cwd separately from the conversation directory and wrap an MCP call inside another tool. The shared hook_io.py adapter normalizes the input and emits the decision in the caller's format. Payload tests cover both shapes. The stop hook also measures Codex and Antigravity project instructions.

Prefer a constraint in the program first, then a check at the operation boundary. Once a hook enforces the policy, remove the duplicate imperative and keep its configuration and rationale here. For example, shell output with translated conflict markers or comma decimals needs explicit LC_MESSAGES and LC_NUMERIC in the child environment. A reminder to “read carefully” cannot fix a parser. Similarly, putting a memory-intensive build in its own capped systemd scope contains an OOM at execution time. [Machine recipes](../layers/2-machine/)

Both shell guards parse POSIX shell ASTs with `shfmt` rather than matching raw command text with regexes. See [hook setup and verification](../layers/2-machine/harness-tuning/#hook-setup-and-verification) for platform scope, native Windows options, and verification.
