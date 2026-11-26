import json
import pathlib
import subprocess
import sys
import unittest

HOOKS = pathlib.Path(__file__).resolve().parent
SCRIPT = HOOKS / "mcp-guards.py"


def run_hook(payload: dict) -> dict:
    proc = subprocess.run(
        [sys.executable, str(SCRIPT)],
        input=json.dumps(payload),
        text=True,
        capture_output=True,
        check=True,
    )
    return json.loads(proc.stdout)


class McpGuardsTest(unittest.TestCase):
    def test_denies_delegate_task_without_target_and_allows_with_target(self):
        denied = run_hook({"conversationId": "c1", "toolCall": {"name": "mcp_t3-code_delegate_task", "args": {"task": "x"}}})
        self.assertEqual(denied["decision"], "deny")
        self.assertIn("target.model", denied["reason"])

        allowed = run_hook(
            {
                "conversationId": "c1",
                "toolCall": {
                    "name": "mcp_t3-code_delegate_task",
                    "args": {"task": "x", "target": {"providerInstanceId": "codex", "model": "gpt-6.2-astra"}},
                },
            }
        )
        self.assertEqual(allowed, {"decision": "allow"})

    def test_routes_unwatch_pull_request_to_keep_pr_watch(self):
        denied = run_hook({"conversationId": "c1", "toolCall": {"name": "mcp_t3-code_unwatch_pull_request", "args": {}}})
        self.assertEqual(denied["decision"], "deny")
        self.assertIn("url", denied["reason"])

    def test_allows_unrelated_call_mcp_tool_and_invoke_subagent(self):
        for payload in (
            {"conversationId": "c1", "toolCall": {"name": "call_mcp_tool", "args": {"ToolName": "new_page", "Arguments": "{}"}}},
            {"conversationId": "c1", "toolCall": {"name": "invoke_subagent", "args": {"TypeName": "self"}}},
        ):
            with self.subTest(payload=payload):
                self.assertEqual(run_hook(payload), {"decision": "allow"})


if __name__ == "__main__":
    unittest.main()
