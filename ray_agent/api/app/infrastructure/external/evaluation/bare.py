"""同一模型适配器上的无 Harness 文本/图像基准。"""
from __future__ import annotations

import asyncio
from copy import deepcopy
from functools import partial
from io import BytesIO
from pathlib import Path
from time import monotonic

from openai import DefaultAsyncHttpxClient

from app.domain.external.llm import LLMRequestError, is_retryable
from app.domain.models.app_config import AgentConfig, LLMConfig, ModelSampling
from app.domain.models.evaluation import EvaluationMaterial
from app.domain.models.model_catalog import client_config, find_model, model_request
from app.infrastructure.external.evaluation.sidecar import CASE_TIMEOUT, CaseRun, EvaluationExecutionError
from app.infrastructure.external.llm.model_connections import load_model_connections
from app.infrastructure.external.llm.openai_llm import OpenAILLM

_TEXT_SUFFIXES = {".txt", ".md", ".csv", ".tsv", ".json", ".html", ".xml", ".yaml", ".yml", ".py", ".js"}
_OFFICE_SUFFIXES = {".pdf", ".xlsx", ".docx", ".pptx"}
_IMAGE_TYPES = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
                ".webp": "image/webp", ".gif": "image/gif"}


def _table(rows):
    return "\n".join(" | ".join("" if value is None else str(value) for value in row) for row in rows)


def _office_text(suffix: str, data: bytes) -> tuple[str, str | None]:
    if suffix == ".pdf":
        from pypdf import PdfReader

        pages = [page.extract_text() or "" for page in PdfReader(BytesIO(data)).pages]
        missing = [str(index) for index, page in enumerate(pages, 1) if not page.strip()]
        text = "\n\n".join(f"[第 {index} 页]\n{page}" for index, page in enumerate(pages, 1) if page.strip())
        return text, "未提供图像层或无文本页" + (f"（第 {'、'.join(missing)} 页）" if missing else "")
    if suffix == ".xlsx":
        from openpyxl import load_workbook

        wb = load_workbook(BytesIO(data), read_only=True, data_only=False)
        try:
            return "\n\n".join(f"[{ws.title}]\n{_table(ws.values)}" for ws in wb.worksheets), "未提供图表、样式及公式计算结果"
        finally:
            wb.close()
    if suffix == ".docx":
        from docx import Document

        doc = Document(BytesIO(data))
        parts = [paragraph.text for paragraph in doc.paragraphs]
        parts.extend(_table([[cell.text for cell in row.cells] for row in table.rows]) for table in doc.tables)
        return "\n".join(parts), "未提供图像、版式及正文外内容"
    if suffix == ".pptx":
        from pptx import Presentation

        def shape_text(shapes):
            for shape in shapes:
                if shape.has_text_frame:
                    yield shape.text
                elif shape.has_table:
                    yield _table([[cell.text for cell in row.cells] for row in shape.table.rows])
                elif hasattr(shape, "shapes"):
                    yield from shape_text(shape.shapes)

        return "\n\n".join(
            f"[第 {index} 页]\n" + "\n".join(shape_text(slide.shapes))
            for index, slide in enumerate(Presentation(BytesIO(data)).slides, 1)
        ), "未提供图像、版式及演讲备注"
    return "", "材料格式无法提取"


def _prepare_materials(materials, supports_vision):
    texts: list[str] = []
    images: dict[str, bytes] = {}
    image_parts: list[dict] = []
    evidence: list[EvaluationMaterial] = []
    for name, content in materials.items():
        suffix = Path(name).suffix.lower()
        mode = "unavailable"
        text, detail = "", None
        try:
            if isinstance(content, str) or suffix in _TEXT_SUFFIXES:
                text = content if isinstance(content, str) else content.decode("utf-8-sig")
                mode = "pasted_text"
            elif suffix in _IMAGE_TYPES:
                if supports_vision:
                    images[name] = content
                    image_parts.extend([{"type": "text", "text": f"[附件：{name}]"}, {
                        "type": "image_ref", "image_ref": {"name": name, "mime_type": _IMAGE_TYPES[suffix]},
                    }])
                    mode = "image"
                else:
                    detail = "同一模型端点无法接收图像"
            elif suffix in _OFFICE_SUFFIXES:
                text, detail = _office_text(suffix, content)
                if text.strip():
                    mode = "extracted_text"
            else:
                decoded = content.decode("utf-8-sig")
                if any(ord(char) < 32 and char not in "\t\r\n" for char in decoded):
                    detail = "材料格式无法提取"
                else:
                    text, mode = decoded, "pasted_text"
        except Exception as exc:
            detail = f"附件无法读取（{type(exc).__name__}）"
        if mode in {"pasted_text", "extracted_text"}:
            texts.append(f"\n\n[附件：{name}]\n{text}")
        elif mode == "unavailable":
            detail = detail or "未提取到文本"
        evidence.append(EvaluationMaterial(filename=name, material_mode=mode, characters=len(text), detail=detail))
    return "".join(texts), images, image_parts, evidence


class BareCaseRun(CaseRun):
    materials: list[EvaluationMaterial]
    effective_request: dict


class BareCore:
    def __init__(self, model: str, reasoning: str, *, llm_factory=None, connections=None, transport=None,
                 clock=monotonic, max_attempts: int | None = None):
        loaded = load_model_connections() if connections is None else connections
        self._config = LLMConfig(
            model_endpoints=loaded.model_endpoints, resolved_endpoints=loaded.endpoints,
            connections=loaded.source, custom_models=loaded.custom_models,
        )
        self._model = model
        self._reasoning = reasoning
        self._llm_factory = llm_factory
        self._transport = transport
        self._clock = clock
        self._max_attempts = max_attempts if max_attempts is not None else AgentConfig().max_retries

    def request_config(self, sampling: dict):
        profile = model_request(self._config, model_id=self._model, reasoning=self._reasoning,
                                sampling=ModelSampling.model_validate(sampling))
        if profile is None:
            raise EvaluationExecutionError("裸模型基线无法解析有效模型参数")
        config = client_config(self._config, profile.model_name).model_copy(update={
            "model_name": profile.model_name, "temperature": profile.temperature,
            "max_tokens": profile.max_tokens, "context_window": profile.context_window,
        })
        spec = find_model(profile.model_name, config)
        vendor = (config.selected_endpoint.kind or "compatible") if spec and spec.custom else (spec.provider if spec else "openai")
        enabled = profile.thinking == "enabled" if vendor == "deepseek" else (
            (profile.reasoning_effort or (spec.default_choice if spec else "none")) != "none"
        )
        send_temperature = spec is None or spec.temperature_when == "always" or (spec.temperature_when == "disabled" and not enabled)
        effective = {
            "model": profile.model_name, "api_protocol": config.api_protocol, "reasoning": profile.reasoning_id,
            "thinking": profile.thinking, "reasoning_effort": profile.reasoning_effort, "max_tokens": profile.max_tokens,
            "context_window": profile.context_window, "streaming": config.streaming,
            "temperature": config.temperature if send_temperature else None,
            "keep_reasoning": profile.keep_reasoning or (config.api_protocol == "responses" and enabled),
        }
        return config, profile, effective

    def effective_request(self, sampling: dict) -> dict:
        return self.request_config(sampling)[2]

    async def run(self, prompts: tuple[str, ...], materials: dict[str, str | bytes], sampling: dict) -> BareCaseRun:
        if self._llm_factory is not None:
            return await self._run(prompts, materials, sampling, self._llm_factory)
        wire_requests = 0

        async def count_request(_request):
            nonlocal wire_requests
            wire_requests += 1

        async with DefaultAsyncHttpxClient(transport=self._transport, event_hooks={"request": [count_request]}) as client:
            # Includes requests the adapter resends when a provider refuses an optional wire parameter.
            return await self._run(prompts, materials, sampling, partial(OpenAILLM, http_client=client),
                                   wire_count=lambda: wire_requests)

    async def _run(self, prompts, materials, sampling, llm_factory, *, wire_count=None) -> BareCaseRun:
        config, profile, effective = self.request_config(sampling)
        llm = llm_factory(
            config, thinking=profile.thinking, reasoning_effort=profile.reasoning_effort,
            reasoning_id=profile.reasoning_id, keep_reasoning=profile.keep_reasoning,
        )
        effective["temperature"] = config.temperature if getattr(llm, "_send_temperature", True) else None
        effective["keep_reasoning"] = llm.keep_reasoning
        text, images, image_parts, evidence = _prepare_materials(
            materials, bool(getattr(llm, "supports_vision", False) and hasattr(llm, "image_loader"))
        )

        async def load_image(ref):
            return images[ref["name"]]

        if images:
            llm.image_loader = load_image
        history: list[dict] = []
        events: list[dict] = []
        runs: list[dict] = []
        requests = 0
        started = self._clock()
        status = "completed"
        for index, prompt in enumerate(prompts, 1):
            actual_text = prompt + text if index == 1 else prompt
            content = [{"type": "text", "text": actual_text}, *image_parts] if index == 1 and images else actual_text
            history.append({"role": "user", "content": content})
            # The transcript is the user turn, with attachment evidence tracked separately.
            events.append({"event": "message", "data": {"role": "user", "message": prompt}})
            events.append({"event": "turn", "data": {"phase": "started", "index": index}})
            turn_start = self._clock()
            response = None
            usages = []
            for attempt in range(self._max_attempts):
                try:
                    remaining = CASE_TIMEOUT - (self._clock() - started)
                    if remaining <= 0:
                        raise TimeoutError("超过裸模型用例时限")
                    requests += 1
                    async with asyncio.timeout(remaining):
                        response = await llm.invoke(history, tools=None, tool_choice=None)
                    if response.usage:
                        usages.append(response.usage)
                    break
                except (LLMRequestError, ConnectionError, TimeoutError) as exc:
                    if isinstance(exc, LLMRequestError) and exc.usage:
                        usages.append(exc.usage)
                    if is_retryable(exc) and attempt + 1 < self._max_attempts and self._clock() - started < CASE_TIMEOUT:
                        continue
                    events.append({"event": "error", "data": {"error": str(exc) or type(exc).__name__}})
                    status = "error"
                    break
            usage = {}
            for key in ("prompt_tokens", "completion_tokens", "cached_tokens"):
                counts = [value for item in usages if (value := getattr(item, key)) is not None]
                if counts:
                    usage[key] = sum(counts)
            if response and response.charge:
                for key in ("cost_nano_usd", "cost_nano_cny"):
                    usage[key] = getattr(response.charge, key)
            events.append({"event": "turn", "data": {
                "phase": "completed", "index": index, "usage": usage,
                "model_ms": int((self._clock() - turn_start) * 1000),
                "ttft_ms": response.ttft_ms if response else None, "decode_ms": response.decode_ms if response else None,
            }})
            runs.append({"status": status, "tool_calls": 0})
            if response is None:
                break
            message = deepcopy(response.message)
            if not llm.keep_reasoning:
                message.pop("reasoning_content", None)
                # Responses native items are kept; only reasoning items are excluded by the model's replay policy.
                native = message.get("_ray_responses")
                if isinstance(native, dict):
                    native["items"] = [item for item in native["items"] if item.get("type") != "reasoning"]
            history.append(message)
            if isinstance(reply := response.message.get("content"), str) and reply.strip():
                events.append({"event": "message", "data": {"role": "assistant", "message": reply}})
        events.append({"event": "run", "data": {"summary": {
            "model_requests": wire_count() if wire_count is not None else requests, "tool_calls": 0,
        }}})
        for seq, event in enumerate(events, 1):
            event["data"]["seq"] = seq
        run = BareCaseRun(
            runs, events, {}, int((self._clock() - started) * 1000),
            execution_profile="bare", preloaded_skills=[], tool_count=0,
            sensitive_values={config.api_key} if config.api_key else None,
        )
        run.materials = evidence
        run.effective_request = effective
        return run
