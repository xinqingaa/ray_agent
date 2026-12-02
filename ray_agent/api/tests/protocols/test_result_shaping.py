"""W2 验收 7：MCP 夹具返回 20,000 字符文本，模型只收到预览；完整内容在截断前落盘，用 read_file 能读到尾部标记。

真实 MCP 客户端与夹具服务、真实 Agent 循环与结果整形；模型用 ScriptedLLM，沙箱文件用内存替身。
"""
import json
import sys
from pathlib import Path

import pytest

from app.domain.models.app_config import MCPConfig, MCPServerConfig
from app.domain.models.event import ToolEvent, ToolEventStatus
from app.domain.models.message import Message
from app.domain.services.context.shaping import output_path
from app.domain.services.tools.mcp import MCPTool
from app.infrastructure.protocols.mcp import MCPClientManager, tool_name
from tests.support.loop_harness import FileFixture, make_loop
from tests.support.scripted_llm import Dynamic, text, tool_call


def _read_tail(request):
    """按预览给出的路径与总行数，读取最后 20 行。"""
    preview = json.loads(request.last_tool_content)["data"]
    return tool_call("read_file", {"filepath": preview["full_output_path"],
                                   "start_line": preview["total_lines"] - 20, "end_line": preview["total_lines"]},
                     id="c-tail")


@pytest.mark.anyio
async def test_mcp_long_text_is_previewed_and_tail_is_readable():
    fixture = Path(__file__).with_name("fixture_server.py")
    server = MCPServerConfig(transport="stdio", command=sys.executable, args=[str(fixture), "mcp", "--transport", "stdio"])
    manager = MCPClientManager(MCPConfig(mcpServers={"test": server}))
    mcp_tool = MCPTool(manager)
    await mcp_tool.initialize()
    try:
        assert not manager.errors, manager.errors
        files = FileFixture()
        outputs = files.root / "outputs"

        async def write_output(path, content):
            outputs.mkdir(exist_ok=True)
            Path(path).write_text(content, encoding="utf-8")

        name = tool_name('test', 'long_text')
        h = make_loop([tool_call(name, {"length": 20000}, id="c-mcp"), Dynamic(_read_tail), text("尾部是标记")],
                      files=files, output_dir=str(outputs), extra_tools=[mcp_tool], write_output=write_output,
                      tool_policy={"mcp:*": "allow"})
        events = [e async for e in h.loop.invoke(Message(message="调用 long_text 并读尾部"))]

        preview_content = h.llm.requests[1].last_tool_content
        assert len(preview_content) <= 8000 and "MCP_TAIL_MARKER" in preview_content  # 预览含尾段
        preview = json.loads(preview_content)["data"]
        path = output_path("c-mcp", str(outputs))
        assert preview["full_output_path"] == path and preview["total_chars"] > 20000
        # 完整内容来自截断前：20,000 字符的原文整段在文件里
        full = Path(path).read_text(encoding="utf-8")
        assert "mcp-line-00000" in full and full.count("mcp-line-") >= 350
        tail = json.loads(h.llm.requests[2].last_tool_content)
        assert tail["success"] and "mcp-line-00356" in tail["data"]["content"]
        assert "\nMCP_TAIL_MARKER\n" in tail["data"]["content"]
        called = [e for e in events if isinstance(e, ToolEvent) and e.status == ToolEventStatus.CALLED]
        assert called[0].shaping.full_output_path == path
        assert called[1].shaping is None
    finally:
        await mcp_tool.cleanup()


@pytest.mark.anyio
async def test_document_shaping_and_compaction_resume_at_actual_cut():
    from app.domain.services.context.compaction import _fold_tool_payload
    from app.domain.services.context.shaping import ResultShaper
    from app.domain.services.flows.tool_pipeline import ToolInvocation
    from app.domain.services.tools.file import FileTool

    files = FileFixture({"notes.txt": "fixture"})
    body = (' 甲"\\\n𠀀' * 700) + " 末尾 "
    async def parse(_path, _format):
        return {"status": "ok", "image_pages": [2, 3], "blocks": [
            {"locator": {"page": 1, "sheet": "汇总"}, "text": " 首块 "},
            {"locator": {"page": 2}, "text": body},
        ]}
    toolkit = FileTool(files.scope, document_parser=parse)
    page = await toolkit.read_document("notes.txt")
    invocation = ToolInvocation("c-doc", "read_document", "{}", tool=toolkit)
    saved = {}

    async def spill(path, text):
        saved[path] = text

    limit = 850
    for result in (
        await ResultShaper(limit, spill)(invocation, page),
        json.loads(_fold_tool_payload(page.model_dump_json(), limit)),
    ):
        result = result.model_dump() if hasattr(result, "model_dump") else result
        data = result["data"]
        assert result["success"] and len(data["blocks"]) == 2
        assert data["image_pages"] == [2, 3] and data["sheets"] == ["汇总"]
        assert data["file_version"] == page.data["file_version"]
        block = data["blocks"][-1]
        visible = data["content"][block["content_start"]:block["content_end"]]
        assert visible == body[:block["end"]]
        assert (data["next_start_block"], data["next_char_offset"]) == (2, len(visible))
        tail = await toolkit.read_document("notes.txt", start_block=data["next_start_block"],
                                          char_offset=data["next_char_offset"], file_version=data["file_version"],
                                          max_chars=len(body))
        assert visible + tail.data["content"] == body
    assert len(page.model_dump_json()) > limit
    assert invocation.shaping.preview_chars <= limit and invocation.shaping.full_output_path in saved


@pytest.mark.anyio
async def test_document_shape_limits_large_scan_metadata_and_fails_without_progress():
    from app.domain.services.context.shaping import shape_document_page

    page = {
        "filepath": "/fixture.pdf", "format": "pdf", "file_version": {"modified_ns": "1", "size": 10},
        "total_blocks": 1, "filtered_blocks": 1, "start_block": 1, "char_offset": 3, "end_block": 1,
        "next_start_block": 1, "next_char_offset": 103, "has_more": True, "truncated": True,
        "sheets": [], "pages": [1], "image_pages": list(range(2, 302)), "content": "x" * 100,
        "full_output_path": "/full.txt",
        "blocks": [{"index": 1, "locator": {"page": 1}, "start": 3, "end": 103, "length": 900,
                    "content_start": 0, "content_end": 100}],
    }
    clipped = shape_document_page(page, 660)
    assert clipped.success and len(clipped.model_dump_json()) <= 660
    assert clipped.data["image_pages_total"] == 300
    assert len(clipped.data["image_pages"]) + clipped.data["image_pages_omitted"] == 300
    assert clipped.data["file_version"] == page["file_version"] and clipped.data["full_output_path"] == "/full.txt"
    retry = shape_document_page(page, 315)
    assert not retry.success and len(retry.model_dump_json()) <= 315
    assert (retry.data["next_start_block"], retry.data["next_char_offset"]) == (1, 3)
