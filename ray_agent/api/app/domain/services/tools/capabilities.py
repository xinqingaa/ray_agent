"""Run-local tool menu expansion."""
from typing import get_args

from app.domain.models.skill_preset import CapabilityGroup
from app.domain.models.tool_result import ToolResult
from app.domain.services.tools.base import BaseTool, tool

ENABLE_CAPABILITIES = "enable_capabilities"
GROUPS = get_args(CapabilityGroup)

READ = frozenset({("file", "read_file"), ("file", "read_document")})
MEMBERS = {
    "read": READ,
    "files": READ | {("file", name) for name in (
        "list_dir", "find_files", "search_in_file", "write_file", "replace_in_file")},
    "web": {("search", "search_web"), ("web", "web_fetch")},
    "shell": {("shell", name) for name in (
        "shell_execute", "shell_read_output", "shell_wait_process", "shell_write_input", "shell_kill_process")},
    "workspace": {
        ("memory", "memory_list"), ("memory", "memory_remember"), ("memory", "memory_forget"),
        ("knowledge", "knowledge_search"), ("knowledge", "knowledge_read"),
        ("working_style", "propose_working_style"),
    },
    "skills": {("skill", name) for name in (
        "search_skills", "load_skill", "read_skill_resource", "prepare_skill_resources", "install_skill")},
    "planning": {("plan", "update_plan"), ("message", "message_ask_user")},
    "preview": {("preview", "register_preview")},
    "delivery": {("deliver", "deliver_files")},
}


def group_matches(group: CapabilityGroup, toolkit: str, function: str) -> bool:
    if group == "browser":
        return toolkit == "browser"
    if group == "external":
        return toolkit in {"mcp", "a2a"}
    return (toolkit, function) in MEMBERS[group]


class CapabilityTool(BaseTool):
    name = "capabilities"

    def __init__(self, enable):
        super().__init__()
        self._enable = enable

    @tool(name=ENABLE_CAPABILITIES, description="为本次运行展开工具组，下一请求生效。",
          parameters={"groups": {"type": "array", "items": {"type": "string", "enum": list(GROUPS)}}},
          required=["groups"])
    async def enable_capabilities(self, groups: list) -> ToolResult:
        if not isinstance(groups, list) or not groups or any(
            not isinstance(group, str) or group not in GROUPS for group in groups
        ) or len(set(groups)) != len(groups):
            return ToolResult(success=False, message="groups 必须是非空且无重复的工具组名称数组")
        return await self._enable(groups)
