#!/usr/bin/env python3
"""PreToolUse hook: require an explicit target.model on T3 delegate_task calls.

When `delegate_task` is called without `target.model`, T3 Code silently inherits
the parent thread's provider and model (for example launching Gemini 4 Neon when
the coordinator meant to dispatch Codex / Astra). Native subagents use
`invoke_subagent` and are never matched by this hook.
"""

import json

import hook_io

TOOL = "delegate_task"
MISSING_TARGET = (
    'delegate_task requires an explicit `target.model` and a provider selector '
    '(`target.providerInstanceId` or `target.driverKind`; for example, '
    '`target={"providerInstanceId": "codex", "model": "gpt-6.2-astra", "options": {"reasoningEffort": "high"}}`). '
    "Omitting `target` or its provider selector silently inherits the parent provider/model; pass both explicitly "
    "(or use `invoke_subagent` for a native subagent)."
)


def _nonblank(value: object) -> bool:
    return isinstance(value, str) and bool(value.strip())


def refusal(data: dict) -> str | None:
    try:
        name, inp = hook_io.mcp_call(data)
    except Exception as error:  # noqa: BLE001 - Malformed delegate_task args must fail closed.
        if hook_io.tool_name(data) == "call_mcp_tool":
            target_tool = hook_io.tool_input(data).get("ToolName") or hook_io.tool_input(data).get("toolName") or ""
            if not target_tool.endswith(TOOL):
                return None
        return f"Could not parse delegate_task arguments ({error}); pass an explicit `target.model` and provider selector."
    if not name.endswith(TOOL):
        return None
    target = inp.get("target")
    if isinstance(target, dict):
        has_model = _nonblank(target.get("model"))
        has_provider = _nonblank(target.get("providerInstanceId")) or _nonblank(target.get("driverKind"))
        if has_model and has_provider:
            return None
    return MISSING_TARGET


def main() -> int:
    try:
        data = hook_io.read_event()
    except json.JSONDecodeError:
        return 0
    hook_io.emit_pre_tool_use(data, refusal(data))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
