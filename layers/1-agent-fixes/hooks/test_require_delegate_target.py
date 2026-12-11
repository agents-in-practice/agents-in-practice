import importlib.util
import json
import pathlib
import subprocess
import sys
import unittest

HOOKS = pathlib.Path(__file__).resolve().parent
SCRIPT = HOOKS / "require-delegate-target.py"

sys.path.insert(0, str(HOOKS))
spec = importlib.util.spec_from_file_location("require_delegate_target", SCRIPT)
assert spec and spec.loader
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)


def agy_event(name: str, args: dict) -> dict:
    return {"conversationId": "c1", "toolCall": {"name": name, "args": args}}


class RequireDelegateTargetTest(unittest.TestCase):
    def test_denies_missing_or_empty_target_or_provider(self):
        for args in (
            {"task": "fix bug"},
            {"task": "fix bug", "target": None},
            {"task": "fix bug", "target": {}},
            {"task": "fix bug", "target": {"providerInstanceId": "codex"}},
            {"task": "fix bug", "target": {"driverKind": "codex"}},
            {"task": "fix bug", "target": {"model": "   ", "providerInstanceId": "codex"}},
            {"task": "fix bug", "target": {"model": "gpt-6.3-astra"}},
            {"task": "fix bug", "target": {"model": "gpt-6.3-astra", "providerInstanceId": "   "}},
            {"task": "fix bug", "target": {"model": "gpt-6.3-astra", "driverKind": ""}},
            {"task": "fix bug", "target": "gpt-6.3-astra"},
        ):
            with self.subTest(args=args):
                reason = mod.refusal(agy_event("mcp_t3-code_delegate_task", args))
                self.assertIsNotNone(reason)
                self.assertIn("target.model", reason)
                self.assertIn("providerInstanceId", reason)

    def test_allows_explicit_model_and_provider_for_codex_or_neon(self):
        for target in (
            {"providerInstanceId": "codex", "model": "gpt-6.3-astra", "options": {"reasoningEffort": "high"}},
            {"driverKind": "codex", "model": "gpt-6.2-sol"},
            {"providerInstanceId": "antigravity", "model": "gemini-4-neon"},
            {"driverKind": "antigravity", "model": "gemini-4-neon"},
        ):
            with self.subTest(target=target):
                self.assertIsNone(mod.refusal(agy_event("mcp_t3-code_delegate_task", {"task": "work", "target": target})))

    def test_ignores_native_subagent_and_unrelated_tools(self):
        self.assertIsNone(mod.refusal(agy_event("invoke_subagent", {"TypeName": "self", "Prompt": "check"})))
        self.assertIsNone(mod.refusal(agy_event("call_mcp_tool", {"ToolName": "new_page", "Arguments": "{}"})))
        self.assertIsNone(mod.refusal(agy_event("call_mcp_tool", {"ToolName": "new_page", "Arguments": "{broken"})))

    def test_handles_lazy_call_mcp_tool_wrapper_and_fails_closed_on_bad_json(self):
        denied = mod.refusal(agy_event("call_mcp_tool", {"ToolName": "delegate_task", "Arguments": '{"task":"x"}'}))
        self.assertIsNotNone(denied)
        denied_model_only = mod.refusal(
            agy_event(
                "call_mcp_tool",
                {"ToolName": "delegate_task", "Arguments": '{"task":"x","target":{"model":"gpt-6.3-astra"}}'},
            )
        )
        self.assertIsNotNone(denied_model_only)
        allowed = mod.refusal(
            agy_event(
                "call_mcp_tool",
                {
                    "ToolName": "delegate_task",
                    "Arguments": '{"task":"x","target":{"driverKind":"codex","model":"gpt-6.3-astra"}}',
                },
            )
        )
        self.assertIsNone(allowed)
        broken = mod.refusal(agy_event("call_mcp_tool", {"ToolName": "delegate_task", "Arguments": "{not-json"}))
        self.assertIsNotNone(broken)
        self.assertIn("Could not parse", broken)

    def test_cli_protocol_output(self):
        proc = subprocess.run(
            [sys.executable, str(SCRIPT)],
            input=json.dumps(agy_event("mcp_t3-code_delegate_task", {"task": "x"})),
            text=True,
            capture_output=True,
            check=True,
        )
        out = json.loads(proc.stdout)
        self.assertEqual(out["decision"], "deny")
        self.assertIn("target.model", out["reason"])


if __name__ == "__main__":
    unittest.main()
