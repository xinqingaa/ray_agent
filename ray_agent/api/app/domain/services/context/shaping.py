"""工具结果整形：挂在工具管线执行后段，所有工具的结果写入记忆前都经过这里。

结果序列化后超过单条上限（或协议适配层截断过内容）时，完整内容写入会话工作目录中的文件，模型只收到首尾预览、总长度、
文件路径与分段读取提示；写文件失败时退回纯截断，并在结果中注明完整内容不可再读。
"""
import json
import logging
import re
from typing import Any, Awaitable, Callable, List, Optional

from app.domain.models.event import ToolResultShaping
from app.domain.models.tool_result import ToolResult
from app.domain.services.flows.tool_pipeline import ToolInvocation

logger = logging.getLogger(__name__)

# 运行器传入会话工作目录中的输出目录；这里只是没有工作目录时的相对占位
OUTPUT_DIR = "outputs"
HEAD_RATIO = 0.45  # 预览开头占单条上限的比例
TAIL_RATIO = 0.2  # 预览结尾占单条上限的比例
INLINE_STRING_CHARS = 200  # 渲染完整内容时，短于此长度且不含换行的字符串与键写在同一行

WriteOutputFn = Callable[[str, str], Awaitable[None]]  # (文件路径, 文本) -> None，失败抛异常


def output_path(call_id: str, output_dir: str = OUTPUT_DIR) -> str:
    safe = re.sub(r"[^A-Za-z0-9_.-]", "_", call_id or "call")[:120]
    return f"{output_dir}/{safe}.txt"


def _render(value: Any, path: str, lines: List[str]) -> None:
    if isinstance(value, dict) and value:
        for key, item in value.items():
            _render(item, f"{path}.{key}" if path else str(key), lines)
    elif isinstance(value, list) and value:
        for index, item in enumerate(value):
            _render(item, f"{path}[{index}]", lines)
    elif isinstance(value, str) and (len(value) > INLINE_STRING_CHARS or "\n" in value):
        # 长文本原样写出，保留换行，便于按行分段读取
        lines.append(f"{path}:")
        lines.append(value)
    else:
        lines.append(f"{path}: {json.dumps(value, ensure_ascii=False)}")


def render_full_text(result: ToolResult) -> str:
    """完整内容的文本形式：每个字段一行，长文本原样展开。协议结果用适配层截断前的内容替换 data。"""
    data = result.full_content if result.full_content is not None else result.data
    if hasattr(data, "model_dump"):
        data = data.model_dump(mode="json")
    lines: List[str] = [f"success: {json.dumps(result.success)}",
                        f"message: {json.dumps(result.message or '', ensure_ascii=False)}"]
    _render(data, "data", lines)
    return "\n".join(lines)


DOCUMENT_PAGE_FIELDS = frozenset({
    "filepath", "format", "file_version", "total_blocks", "filtered_blocks", "start_block", "char_offset",
    "end_block", "next_start_block", "next_char_offset", "has_more", "truncated", "sheets", "pages",
    "image_pages", "blocks", "content", "status", "component_needed", "ocr_state",
    "full_output_path", "full_output_error", "sheets_total", "sheets_omitted",
    "pages_total", "pages_omitted", "image_pages_total", "image_pages_omitted",
})


def shape_document_page(data: dict, serialized_limit: int, *, success: bool = True, message: str = "") -> ToolResult:
    """Shrink a document page without advancing beyond the last returned character."""
    metadata = {key: value for key, value in data.items() if key in DOCUMENT_PAGE_FIELDS}
    content = metadata.pop("content", "")
    blocks = metadata.pop("blocks", [])
    is_page = "blocks" in data and "start_block" in metadata and "truncated" in metadata

    def candidate(size: int) -> ToolResult:
        if not is_page:
            return ToolResult(success=success, message=message, data=metadata.copy())
        selected = []
        for block in blocks:
            consumed = min(size, block["content_end"]) - block["content_start"]
            if consumed <= 0:
                break
            selected.append({**block, "end": block["start"] + consumed,
                             "content_end": block["content_start"] + consumed})
        next_block, next_offset = metadata["next_start_block"], metadata["next_char_offset"]
        if size < len(content):
            for block in blocks:
                if block["content_end"] > size:
                    next_block = block["index"]
                    next_offset = block["start"] + max(0, size - block["content_start"])
                    break
        end = selected[-1]["content_end"] if selected else 0
        return ToolResult(success=success, message=message, data={
            **metadata, "content": content[:end], "blocks": selected,
            "end_block": selected[-1]["index"] if selected else metadata["start_block"] - 1,
            "next_start_block": next_block, "next_char_offset": next_offset,
            "has_more": next_block is not None, "truncated": metadata["truncated"] or size < len(content),
        })

    def fits(result: ToolResult) -> bool:
        return len(result.model_dump_json()) <= serialized_limit

    full = candidate(len(content))
    if fits(full):
        return full
    message = message[:80]
    if metadata.get("full_output_error"):
        metadata["full_output_error"] = metadata["full_output_error"][:80]
    minimum = min(1, len(content))
    for limit in (32, 8, 0):
        if fits(candidate(minimum)):
            break
        for key in ("sheets", "pages", "image_pages"):
            values = metadata.get(key)
            if isinstance(values, list) and len(values) > limit:
                total = metadata.get(f"{key}_total", len(values))
                metadata.update({key: values[:limit], f"{key}_total": total, f"{key}_omitted": total - limit})
    best = candidate(minimum)
    if not fits(best):
        retry = dict(best.data)
        if is_page:
            retry.update(content="", blocks=[], end_block=metadata["start_block"] - 1,
                         next_start_block=metadata["start_block"], next_char_offset=metadata["char_offset"],
                         has_more=True, truncated=True)
        failed = ToolResult(success=False, message="文档页超出预算，请缩小读取范围后重试", data=retry)
        if fits(failed):
            return failed
        # Extremely small budgets still get the original retry cursor, separately from the page.
        retry = {key: value for key, value in retry.items() if key in {
            "filepath", "format", "start_block", "char_offset", "next_start_block", "next_char_offset",
            "file_version", "status", "component_needed", "ocr_state", "full_output_path",
            "image_pages", "image_pages_total", "image_pages_omitted",
        }}
        failed = failed.model_copy(update={"data": retry})
        for key in ("filepath", "image_pages", "format", "full_output_path", "file_version", "component_needed"):
            if fits(failed):
                break
            retry.pop(key, None)
        if not fits(failed):
            failed.message = "请缩小范围后重试"
        return failed

    full = candidate(len(content))
    if fits(full):
        return full
    low, high = minimum + 1, len(content)
    while low <= high:
        middle = (low + high) // 2
        result = candidate(middle)
        if fits(result):
            best, low = result, middle + 1
        else:
            high = middle - 1
    return best


class ResultShaper:
    """执行后处理函数：``await shaper(invocation, result)`` 返回进入记忆的结果，并在 invocation 上留下整形元数据。"""

    def __init__(self, max_chars: int, write_output: Optional[WriteOutputFn] = None,
                 output_dir: str = OUTPUT_DIR) -> None:
        self.max_chars = max_chars
        self._write_output = write_output
        self._output_dir = output_dir

    async def __call__(self, invocation: ToolInvocation, result: ToolResult) -> ToolResult:
        serialized = result.model_dump_json()
        if len(serialized) <= self.max_chars and result.full_content is None:
            return result

        full_text = render_full_text(result)
        path: Optional[str] = None
        error: Optional[str] = None
        if self._write_output is None:
            error = "当前运行没有可写的工作目录"
        else:
            candidate = output_path(invocation.call_id, self._output_dir)
            try:
                await self._write_output(candidate, full_text)
                path = candidate
            except Exception as e:
                error = str(e) or type(e).__name__
                logger.warning(f"工具[{invocation.function_name}]完整结果写入 {candidate} 失败: {error}")

        if invocation.toolkit_name == "file" and invocation.function_name == "read_document" and isinstance(result.data, dict):
            preview = shape_document_page({**result.data, "full_output_path": path, "full_output_error": error},
                                          self.max_chars, success=result.success, message=result.message or "")
        else:
            preview = self._preview(result, full_text, path, error)
        # 适配器已生成有界结构化观察时保留它，让 refs、动作状态与选择的预览长度可用。
        if (result.full_content is not None and isinstance(result.data, dict)
                and (invocation.toolkit_name, invocation.function_name) != ("file", "read_document")):
            bounded = ToolResult(success=result.success, message=result.message, data={
                **result.data, 'full_output_path':path, 'full_output_error':error,
                'note': '完整提取已保存，可用 read_file 分段读回。' if path else
                        '完整提取保存失败，未展示部分不可再读；请缩小范围。',
            })
            if len(bounded.model_dump_json()) <= self.max_chars:
                preview = bounded
        invocation.shaping = ToolResultShaping(
            original_chars=len(full_text),
            preview_chars=len(preview.model_dump_json()),
            full_output_path=path,
            error=error,
        )
        return preview

    def _note(self, total: int, lines: int, path: Optional[str], error: Optional[str]) -> str:
        head = f"结果共 {total} 字符（{lines} 行），超过单条上限 {self.max_chars} 字符，这里只给出开头与结尾。"
        if path:
            segment = int(self.max_chars * 0.6)
            return (f"{head}完整内容已保存到文件 {path}，需要其余部分时用 read_file 按行分段读取"
                    f"（设置 start_line/end_line，每段不超过约 {segment} 字符），或用 Shell 的 grep、sed 定位。")
        return f"{head}完整内容写入文件失败（{error}），不可再读；需要完整结果时请缩小范围后重新调用。"

    def _preview(self, result: ToolResult, full_text: str, path: Optional[str], error: Optional[str]) -> ToolResult:
        lines = full_text.count("\n") + 1
        note = self._note(len(full_text), lines, path, error)
        head_chars = int(self.max_chars * HEAD_RATIO)
        tail_chars = int(self.max_chars * TAIL_RATIO)
        while True:
            preview = ToolResult(
                success=result.success,
                message=(result.message or "")[:500],
                data={
                    **{k: (v[:500] if isinstance(v, str) else v) for k,v in
                       (result.data.items() if isinstance(result.data, dict) else [])
                       if k in {'action_success','observation_status','observation_error','url','final_url',
                                'title','tab_id','observation_id','scope','incomplete','requires_browser','status'}},
                    "truncated": True,
                    "total_chars": len(full_text),
                    "total_lines": lines,
                    "full_output_path": path,
                    "note": note,
                    "head": full_text[:head_chars],
                    "tail": full_text[-tail_chars:] if tail_chars else "",
                },
            )
            # 转义会让序列化长度大于预览字符数：逐步收缩，保证进入上下文的结果不超过上限
            if len(preview.model_dump_json()) <= self.max_chars or head_chars <= 200:
                return preview
            head_chars = int(head_chars * 0.8)
            tail_chars = int(tail_chars * 0.8)
