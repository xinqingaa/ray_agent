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

    @tool(name=ENABLE_CAPABILITIES,
          description="按需为本次运行展开工具组，下一轮请求生效。"
                      "files 读写与查找文件，delivery 交付可下载附件，web 联网搜索与抓取，"
                      "shell 执行本机命令，preview 注册应用内预览，browser 浏览器自检。"
                      "用户明确要求或确认创建或修改文件、交付附件、联网查证或登记预览，且对应工具尚未暴露时，"
                      "先调用一次本工具展开所需分组。",
          parameters={"groups": {"type": "array", "items": {"type": "string", "enum": list(GROUPS)}}},
          required=["groups"])
    async def enable_capabilities(self, groups: list) -> ToolResult:
        if not isinstance(groups, list) or not groups or any(
            not isinstance(group, str) or group not in GROUPS for group in groups
        ) or len(set(groups)) != len(groups):
            return ToolResult(success=False, message="groups 必须是非空且无重复的工具组名称数组")
        return await self._enable(groups)
