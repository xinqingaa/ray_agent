"""可选 LLM-as-Judge 辅助评审：单侧维度评分与位置对调双次 Pairwise 裁决（不改动 L1 确定性结论）。"""
from __future__ import annotations

import io
import json
import re
from contextlib import closing
from pathlib import Path
from typing import Awaitable, Callable, Literal, NamedTuple

from pydantic import ValidationError

from app.application.services.evaluation_cases import Case, _extract_slide_evidence
from app.domain.models.app_config import LLMConfig
from app.domain.models.evaluation import EvaluationJudgeDimension, EvaluationJudgeResult, EvaluationResult
from app.domain.models.model_catalog import bind_endpoint
from app.infrastructure.external.llm.model_connections import load_model_connections
from app.infrastructure.external.llm.openai_llm import OpenAILLM

JudgeInvokeFn = Callable[[str, list[dict[str, str]]], Awaitable[str]]
_JSON_FENCE_RE = re.compile(r"^```(?:json)?\s*|\s*```$", re.IGNORECASE)
_MAX_EXCERPT_CHARS = 3200
_DEFAULT_INPUT_BUDGET = 24000

_SECRET_PATTERNS = (
    (r"(?i)\b(?:bearer|basic)\s+[A-Za-z0-9._~+/=-]+", "[鉴权已脱敏]"),
    (r"""(?i)(["']?(?:authorization|proxy-authorization|cookie|set-cookie)["']?\s*[:=]\s*)[^\r\n]+""", r"\1[鉴权已脱敏]"),
    (r"""(?i)(["']?(?:api[_-]?key|instance[_-]?token|access[_-]?token|refresh[_-]?token|host[_-]?secret|password|secret|ticket|mount[_-]?token)["']?\s*[:=]\s*["']?)[^\s"'&,;<>}]+""", r"\1[令牌已脱敏]"),
    (r"""(?i)([?&](?:ticket|token|key|signature|x-amz-credential|x-amz-signature)=)[^\s&#"'<>]+""", r"\1[令牌已脱敏]"),
    (r"(?i)(https?://)[^\s/@]+:[^\s/@]+@", r"\1[鉴权已脱敏]@"),
    (r"(?i)(/s/)[A-Za-z0-9_-]{16,}(?=/|[?#\s]|$)", r"\1[挂载令牌已脱敏]"),
    (r"\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{12,}|xox[baprs]-[A-Za-z0-9-]{12,}|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\b", "[令牌已脱敏]"),
    (r"""(?i)(?:/Users/|/home/|[A-Z]:[\\/]Users[\\/])[^\s/\\"'<>]+""", "[用户目录]"),
    (r"(?i)\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b", "[外部标识]"),
    (r"(?i)\b(?:file|root|run|session|workspace|preview)_[0-9a-z_-]{12,}\b", "[外部标识]"),
)


def redact_evaluation_text(value: str, sensitive_values=()) -> str:
    home = str(Path.home())
    if home not in ("/", "."):
        value = value.replace(home, "[用户目录]")
    for secret in sorted(set(sensitive_values), key=len, reverse=True):
        if len(secret) >= 8:
            value = value.replace(secret, "[外部标识]")
    for pattern, replacement in _SECRET_PATTERNS:
        value = re.sub(pattern, replacement, value)
    return value


class JudgeFailure(Exception):
    def __init__(self, kind: Literal["service", "parse", "evidence"], detail: str):
        self.kind = kind
        super().__init__(detail)


class FileExcerpt(NamedTuple):
    status: Literal["ok", "unsupported", "parse_error"]
    text: str


async def default_judge_invoke(model: str, messages: list[dict[str, str]]) -> str:
    """使用用户模型连接配置调用指定 Judge 模型，不绑定任何工具。"""
    loaded = load_model_connections()
    endpoint_name = loaded.model_endpoints.get(model)
    endpoint = loaded.endpoints.get(endpoint_name) if endpoint_name else None
    if endpoint is None:
        raise RuntimeError(f"Judge 模型未配置可用连接：{model}")
    cfg = bind_endpoint(
        LLMConfig(
            model_name=model,
            temperature=0.1,
            max_tokens=1024,
            streaming=False,
            request_timeout=60.0,
            custom_models=loaded.custom_models,
        ),
        endpoint,
    )
    llm = OpenAILLM(cfg)
    result = await llm.invoke(messages)
    return str(result.message.get("content") or "").strip()


def _parse_json_object(raw: str) -> dict:
    if not isinstance(raw, str):
        raise ValueError("Judge 返回内容不是文本")

    def invalid_constant(value):
        raise ValueError(f"非法 JSON 常量 {value}")

    cleaned = _JSON_FENCE_RE.sub("", raw.strip()).strip()
    parsed = json.loads(cleaned, parse_constant=invalid_constant)
    if not isinstance(parsed, dict):
        raise ValueError("Judge 返回内容不是 JSON 对象")
    return parsed


def _excerpt_single_file(name: str, data: bytes) -> FileExcerpt:
    try:
        text = _read_excerpt(name, data)
    except Exception as exc:
        return FileExcerpt("parse_error", f"解析失败（{type(exc).__name__}）")
    if text is None:
        return FileExcerpt("unsupported", f"无摘要解析器，{len(data)} bytes")
    return FileExcerpt("ok", text)


def _read_excerpt(name: str, data: bytes) -> str | None:
    suffix = "." + name.rsplit(".", 1)[-1].lower() if "." in name else ""
    if suffix in {".md", ".txt", ".csv", ".json", ".py", ".ts", ".js"}:
        return data.decode("utf-8", errors="strict")[:1200]
    if suffix in {".html", ".htm"}:
        text = re.sub(r"<[^>]+>", " ", data.decode("utf-8", errors="strict"))
        return re.sub(r"\s+", " ", text).strip()[:1200]
    if suffix == ".xlsx":
        import openpyxl

        with closing(openpyxl.load_workbook(io.BytesIO(data), read_only=True, data_only=False)) as wb:
            lines = [f"Sheets: {', '.join(wb.sheetnames)}"]
            for sheet_name in wb.sheetnames[:3]:
                ws = wb[sheet_name]
                rows = [" | ".join("" if c is None else str(c) for c in row)
                        for row in ws.iter_rows(max_row=12, max_col=8, values_only=True)]
                lines.append(f"[{sheet_name}]\n" + "\n".join(rows))
        return "\n".join(lines)[:1400]
    if suffix == ".pptx":
        from pptx import Presentation

        prs = Presentation(io.BytesIO(data))
        lines: list[str] = [f"Slides: {len(prs.slides)}"]
        for idx, slide in enumerate(list(prs.slides)[:6], start=1):
            texts, tables = _extract_slide_evidence(slide.shapes)
            texts.extend(" | ".join(row) for table in tables for row in table)
            lines.append(f"Slide {idx}: " + " / ".join(texts)[:300])
        return "\n".join(lines)[:1400]
    if suffix == ".pdf":
        from pypdf import PdfReader

        reader = PdfReader(io.BytesIO(data))
        pages = [((page.extract_text() or "").strip())[:500] for page in reader.pages[:3]]
        return f"PDF pages={len(reader.pages)}\n" + "\n---\n".join(pages)[:1200]
    return None

def _artifact_evidence(files: dict[str, bytes], sensitive_values=()) -> tuple[str, list[str]]:
    if not files:
        return "（无交付文件）", []
    parts = []
    failed_files = []
    remaining = _MAX_EXCERPT_CHARS
    for name, data in files.items():
        excerpt = _excerpt_single_file(name, data)
        safe_name = redact_evaluation_text(name, sensitive_values)
        if excerpt.status == "parse_error":
            failed_files.append(safe_name)
        snippet = redact_evaluation_text(excerpt.text, sensitive_values)
        if excerpt.status == "ok":
            snippet = snippet[:remaining] or "（正文摘要预算已用完）"
            remaining = max(0, remaining - len(snippet))
        parts.append(f"### 文件：{safe_name} ({len(data)} bytes) [{excerpt.status}]\n{snippet}")
    return "\n\n".join(parts), failed_files


def extract_artifact_excerpt(files: dict[str, bytes]) -> str:
    return _artifact_evidence(files)[0]


def _format_l1_checks(result: EvaluationResult) -> str:
    if not result.checks:
        return "（无 L1 校验项）"
    lines = []
    for chk in result.checks:
        flag = "PASS" if chk.passed else "FAIL"
        lines.append(f"- [{flag}] {chk.label}: {chk.detail}")
    return "\n".join(lines)


def _format_evidence(result: EvaluationResult, excerpts: str, sensitive_values=()) -> str:
    if result.conversation is None:
        transcript = "transcript_unavailable · 历史末轮答复：\n" + (result.reply or "（空）")
    else:
        transcript = "\n".join(f"第 {item.turn} 轮 {item.role}：{item.text}" for item in result.conversation)
    return redact_evaluation_text(
        f"对话证据：\n{transcript}\n\nL1：\n{_format_l1_checks(result)}\n\n交付物：\n{excerpts}", sensitive_values
    )


class EvaluationJudge:
    """支持注入 invoke_fn 的辅助裁判。"""

    def __init__(self, invoke_fn: JudgeInvokeFn | None = None, *, input_budget: int | None = None,
                 sensitive_values: frozenset[str] = frozenset()):
        self._invoke = invoke_fn or default_judge_invoke
        self._input_budget = input_budget
        self._sensitive_values = sensitive_values

    async def _call(self, model: str, system: str, prompt: str) -> dict:
        try:
            budget = self._input_budget
            if budget is None:
                budget = _DEFAULT_INPUT_BUDGET
                if self._invoke is default_judge_invoke:
                    from app.domain.models.model_catalog import find_model

                    loaded = load_model_connections()
                    spec = find_model(model, LLMConfig(custom_models=loaded.custom_models))
                    if spec:
                        budget = min(spec.context_window, LLMConfig().context_window) - 1024
            # UTF-8 字节给出保守上界，预留消息封装开销。
            if len(system.encode()) + len(prompt.encode()) + 128 > budget:
                raise JudgeFailure("evidence", "证据不足：完整对话与交付摘要超出 Judge 输入预算")
            raw = await self._invoke(model, [
                {"role": "system", "content": system},
                {"role": "user", "content": prompt},
            ])
        except JudgeFailure:
            raise
        except Exception as exc:
            if getattr(exc, "context_exceeded", False):
                raise JudgeFailure("evidence", "证据不足：上游拒绝了完整对话的上下文长度") from exc
            raise JudgeFailure("service", redact_evaluation_text(str(exc), self._sensitive_values)) from exc
        try:
            return _parse_json_object(raw)
        except (ValueError, TypeError) as exc:
            raise JudgeFailure("parse", "Judge 返回非法 JSON 对象") from exc

    async def score_single(
        self,
        case: Case,
        result: EvaluationResult,
        files: dict[str, bytes],
        judge_model: str,
    ) -> EvaluationJudgeResult:
        excerpts, failed_files = _artifact_evidence(files, self._sensitive_values)
        evidence_status = "transcript_unavailable" if result.conversation is None else "complete"
        verdict = EvaluationJudgeResult(judge_model=judge_model, evidence_status=evidence_status, failed_files=failed_files)
        if failed_files:
            verdict.evidence_status = "parse_error"
            verdict.error_kind = "evidence"
            verdict.error = "交付物摘要解析失败：" + "、".join(failed_files)
            return verdict
        labels = case.info.rubric_labels or ["准确性", "完整性", "可读性"]
        prompt = (
            f"用例标题：{case.info.title}\n通过标准：{case.info.criteria}\n"
            f"评分维度（逐一评分，1~5 整数）：{', '.join(labels)}\n\n"
            f"{_format_evidence(result, excerpts, self._sensitive_values)}\n\n"
            '输出 JSON：{"dimensions": [{"name": "维度名", "score": 4, "reason": "简短依据"}], '
            '"overall": 4.0, "summary": "一句话总结"}'
        )
        try:
            payload = await self._call(judge_model, "你是严谨的评测打分裁判，只能输出单个合法 JSON 对象。", prompt)
            raw_dimensions = payload.get("dimensions")
            if not isinstance(raw_dimensions, list) or not raw_dimensions:
                raise ValueError("Judge 缺少评分维度")
            dimensions = [EvaluationJudgeDimension.model_validate(item, strict=True) for item in raw_dimensions]
            names = {item.name for item in dimensions}
            if names != set(labels) or len(names) != len(dimensions) or any(not item.reason.strip() for item in dimensions):
                raise ValueError("Judge 返回的维度或依据无效")
            overall = payload.get("overall", sum(item.score for item in dimensions) / len(dimensions))
            if type(overall) not in (float, int) or not 1 <= overall <= 5:
                raise ValueError("Judge 总分无效")
            summary = payload.get("summary")
            if summary is not None and not isinstance(summary, str):
                raise ValueError("Judge 总结无效")
            verdict.overall = round(overall, 2)
            verdict.dimensions = [item.model_copy(update={"reason": redact_evaluation_text(item.reason, self._sensitive_values)}) for item in dimensions]
            verdict.summary = redact_evaluation_text(summary, self._sensitive_values) if summary else None
        except JudgeFailure as exc:
            verdict.error_kind = exc.kind
            verdict.error = str(exc)
            if exc.kind == "evidence":
                verdict.evidence_status = "insufficient"
        except (ValidationError, ValueError) as exc:
            verdict.error_kind = "parse"
            verdict.error = exc.errors(include_input=False, include_url=False)[0]["msg"] if isinstance(exc, ValidationError) else str(exc)
        return verdict

    async def _compare_once(
        self,
        case: Case,
        a_result: EvaluationResult,
        b_result: EvaluationResult,
        a_files: dict[str, bytes],
        b_files: dict[str, bytes],
        judge_model: str,
    ) -> tuple[Literal["A", "B", "tie"], str]:
        a_excerpt, a_failed = _artifact_evidence(a_files, self._sensitive_values)
        b_excerpt, b_failed = _artifact_evidence(b_files, self._sensitive_values)
        if a_failed or b_failed:
            raise JudgeFailure("evidence", "交付物摘要解析失败：" + "、".join(a_failed + b_failed))
        prompt = (
            f"盲评对比两个 Agent 对同一任务的输出。\n用例标题：{case.info.title}\n通过标准：{case.info.criteria}\n\n"
            f"=== 方案 A ===\n{_format_evidence(a_result, a_excerpt, self._sensitive_values)}\n\n"
            f"=== 方案 B ===\n{_format_evidence(b_result, b_excerpt, self._sensitive_values)}\n\n"
            '输出 JSON，winner 须为 A、B 或 tie：{"winner": "A", "reason": "一句话对比结论"}'
        )
        payload = await self._call(judge_model, "你是公平的双盲对比裁判，忽略顺序偏见，仅输出单个合法 JSON 对象。", prompt)
        winner = payload.get("winner")
        reason = payload.get("reason")
        if winner not in ("A", "B", "tie") or not isinstance(reason, str) or not reason.strip():
            raise JudgeFailure("parse", "Judge 返回非法 winner 或对比依据")
        return winner, redact_evaluation_text(reason, self._sensitive_values)

    async def compare_pairwise(
        self,
        case: Case,
        baseline: EvaluationResult,
        candidate: EvaluationResult,
        base_files: dict[str, bytes],
        cand_files: dict[str, bytes],
        judge_model: str,
    ) -> tuple[Literal["baseline", "candidate", "tie"], bool, str]:
        w1, r1 = await self._compare_once(case, baseline, candidate, base_files, cand_files, judge_model)
        w2, r2 = await self._compare_once(case, candidate, baseline, cand_files, base_files, judge_model)
        first = {"A": "baseline", "B": "candidate", "tie": "tie"}[w1]
        second = {"A": "candidate", "B": "baseline", "tie": "tie"}[w2]
        if first == second:
            return first, True, r1 or r2
        label = {"baseline": "基准版", "candidate": "当前版", "tie": "平局"}
        return "tie", False, f"位置对调后结果冲突（正序选{label[first]}，反序选{label[second]}），自动记为平局"
