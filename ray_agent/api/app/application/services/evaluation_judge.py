"""可选 LLM-as-Judge 辅助评审：单侧维度评分与位置对调双次 Pairwise 裁决（不改动 L1 确定性结论）。"""
from __future__ import annotations

import io
import json
import logging
import re
from typing import Awaitable, Callable, Literal

from pydantic import ValidationError

from app.application.services.evaluation_cases import Case
from app.domain.models.app_config import LLMConfig
from app.domain.models.evaluation import EvaluationJudgeDimension, EvaluationJudgeResult, EvaluationResult
from app.domain.models.model_catalog import bind_endpoint
from app.infrastructure.external.llm.model_connections import load_model_connections
from app.infrastructure.external.llm.openai_llm import OpenAILLM

logger = logging.getLogger(__name__)

JudgeInvokeFn = Callable[[str, list[dict[str, str]]], Awaitable[str]]
_JSON_FENCE_RE = re.compile(r"^```(?:json)?\s*|\s*```$", re.IGNORECASE)
_MAX_EXCERPT_CHARS = 3200
_MAX_REPLY_CHARS = 2000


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
    return (result.text or "").strip()


def _parse_json_object(raw: str) -> dict:
    cleaned = _JSON_FENCE_RE.sub("", (raw or "").strip()).strip()
    try:
        parsed = json.loads(cleaned)
        if isinstance(parsed, dict):
            return parsed
    except json.JSONDecodeError:
        pass
    start = cleaned.find("{")
    end = cleaned.rfind("}")
    if start != -1 and end > start:
        parsed = json.loads(cleaned[start : end + 1])
        if isinstance(parsed, dict):
            return parsed
    raise ValueError("Judge 返回内容不是合法 JSON 对象")


def _excerpt_single_file(name: str, data: bytes) -> str:
    suffix = "." + name.rsplit(".", 1)[-1].lower() if "." in name else ""
    try:
        if suffix in {".md", ".txt", ".csv", ".json", ".py", ".ts", ".js"}:
            return data.decode("utf-8", errors="replace")[:1200]
        if suffix in {".html", ".htm"}:
            text = re.sub(r"<[^>]+>", " ", data.decode("utf-8", errors="replace"))
            return re.sub(r"\s+", " ", text).strip()[:1200]
        if suffix == ".xlsx":
            import openpyxl

            wb = openpyxl.load_workbook(io.BytesIO(data), read_only=True, data_only=False)
            lines = [f"Sheets: {', '.join(wb.sheetnames)}"]
            for sheet_name in wb.sheetnames[:3]:
                ws = wb[sheet_name]
                rows: list[str] = []
                for idx, row in enumerate(ws.iter_rows(values_only=True)):
                    if idx >= 12:
                        break
                    rows.append(" | ".join("" if c is None else str(c) for c in row[:8]))
                lines.append(f"[{sheet_name}]\n" + "\n".join(rows))
            return "\n".join(lines)[:1400]
        if suffix == ".pptx":
            from pptx import Presentation

            prs = Presentation(io.BytesIO(data))
            lines: list[str] = [f"Slides: {len(prs.slides)}"]
            for idx, slide in enumerate(prs.slides[:6], start=1):
                texts = []
                for shape in slide.shapes:
                    if getattr(shape, "has_text_frame", False):
                        t = shape.text_frame.text.strip()
                        if t:
                            texts.append(t)
                    elif getattr(shape, "has_table", False):
                        for r in shape.table.rows:
                            texts.append(" | ".join(c.text.strip() for c in r.cells))
                lines.append(f"Slide {idx}: " + " / ".join(texts)[:300])
            return "\n".join(lines)[:1400]
        if suffix == ".pdf":
            from pypdf import PdfReader

            reader = PdfReader(io.BytesIO(data))
            pages = [((page.extract_text() or "").strip())[:500] for page in reader.pages[:3]]
            return f"PDF pages={len(reader.pages)}\n" + "\n---\n".join(pages)[:1200]
    except Exception as exc:
        return f"<无法解析 {name}: {exc}>"
    return f"<二进制交付件 {name}, {len(data)} bytes>"


def extract_artifact_excerpt(files: dict[str, bytes]) -> str:
    if not files:
        return "（无交付文件）"
    parts: list[str] = []
    remaining = _MAX_EXCERPT_CHARS
    for name, data in files.items():
        if remaining <= 0:
            break
        snippet = _excerpt_single_file(name, data)[:remaining]
        entry = f"### 文件：{name} ({len(data)} bytes)\n{snippet}"
        parts.append(entry)
        remaining -= len(entry)
    return "\n\n".join(parts)


def _format_l1_checks(result: EvaluationResult) -> str:
    if not result.checks:
        return "（无 L1 校验项）"
    lines = []
    for chk in result.checks:
        flag = "PASS" if chk.passed else "FAIL"
        lines.append(f"- [{flag}] {chk.label}: {chk.detail}")
    return "\n".join(lines)


class EvaluationJudge:
    """支持注入 invoke_fn 的 LLM-as-Judge；生产默认使用 OpenAILLM。"""

    def __init__(self, invoke_fn: JudgeInvokeFn | None = None):
        self._invoke = invoke_fn or default_judge_invoke

    async def score_single(
        self,
        case: Case,
        result: EvaluationResult,
        files: dict[str, bytes],
        judge_model: str,
    ) -> EvaluationJudgeResult:
        rubrics = ", ".join(case.info.rubric_labels) if case.info.rubric_labels else "准确性, 完整性, 可读性"
        prompt = (
            f"你是一位严格、客观的 AI Agent 评测评审员。请仅返回 JSON，不要附加解释文字。\n"
            f"用例标题：{case.info.title}\n"
            f"通过标准：{case.info.criteria}\n"
            f"评分维度（必须逐一打分，1~5 整数）：{rubrics}\n\n"
            f"L1 自动检查结论：\n{_format_l1_checks(result)}\n\n"
            f"Agent 最终回复（截断）：\n{(result.reply or '（空回复）')[:_MAX_REPLY_CHARS]}\n\n"
            f"交付物摘要：\n{extract_artifact_excerpt(files)}\n\n"
            f'输出 JSON 格式：{{"dimensions": [{{"name": "维度名", "score": 4, "reason": "简短依据"}}], "overall": 4.0, "summary": "一句话总结"}}'
        )
        messages = [
            {"role": "system", "content": "你是严谨的评测打分裁判，只能输出单个合法 JSON 对象。"},
            {"role": "user", "content": prompt},
        ]
        try:
            raw = await self._invoke(judge_model, messages)
            payload = _parse_json_object(raw)
            dims_raw = payload.get("dimensions") or []
            dimensions: list[EvaluationJudgeDimension] = []
            for item in dims_raw:
                if not isinstance(item, dict):
                    continue
                name = str(item.get("name") or "").strip()
                if not name:
                    continue
                try:
                    score_val = int(round(float(item.get("score", 3))))
                except (TypeError, ValueError):
                    score_val = 3
                score_val = max(1, min(5, score_val))
                reason = str(item.get("reason") or "").strip() or "已评审"
                dimensions.append(EvaluationJudgeDimension(name=name, score=score_val, reason=reason))

            overall_raw = payload.get("overall")
            overall: float | None = None
            if overall_raw is not None:
                try:
                    overall = round(max(1.0, min(5.0, float(overall_raw))), 2)
                except (TypeError, ValueError):
                    overall = None
            if overall is None and dimensions:
                overall = round(sum(d.score for d in dimensions) / len(dimensions), 2)

            summary = str(payload.get("summary") or "").strip() or None
            return EvaluationJudgeResult(
                judge_model=judge_model,
                overall=overall,
                dimensions=dimensions,
                summary=summary,
            )
        except (Exception, ValidationError) as exc:
            logger.warning("Judge 单侧评分失败 (%s / %s): %s", case.info.id, judge_model, exc)
            return EvaluationJudgeResult(judge_model=judge_model, error=str(exc))

    async def _compare_once(
        self,
        case: Case,
        a_result: EvaluationResult,
        b_result: EvaluationResult,
        a_files: dict[str, bytes],
        b_files: dict[str, bytes],
        judge_model: str,
    ) -> tuple[Literal["A", "B", "tie"], str]:
        prompt = (
            f"请盲评对比以下两个 Agent 对同一任务的输出（仅返回 JSON）。\n"
            f"用例标题：{case.info.title}\n"
            f"通过标准：{case.info.criteria}\n\n"
            f"=== 方案 A ===\n回复：{(a_result.reply or '（空）')[:1200]}\n"
            f"L1：\n{_format_l1_checks(a_result)}\n"
            f"交付物：\n{extract_artifact_excerpt(a_files)[:1400]}\n\n"
            f"=== 方案 B ===\n回复：{(b_result.reply or '（空）')[:1200]}\n"
            f"L1：\n{_format_l1_checks(b_result)}\n"
            f"交付物：\n{extract_artifact_excerpt(b_files)[:1400]}\n\n"
            f'输出 JSON 格式：{{"winner": "A" | "B" | "tie", "reason": "一句话对比结论"}}'
        )
        messages = [
            {"role": "system", "content": "你是公平的双盲对比裁判，忽略顺序偏见，仅输出单个合法 JSON 对象。"},
            {"role": "user", "content": prompt},
        ]
        raw = await self._invoke(judge_model, messages)
        payload = _parse_json_object(raw)
        winner_raw = str(payload.get("winner") or "tie").strip()
        if winner_raw not in ("A", "B", "tie"):
            winner_raw = "tie"
        reason = str(payload.get("reason") or "").strip()
        return winner_raw, reason  # type: ignore[return-value]

    async def compare_pairwise(
        self,
        case: Case,
        baseline: EvaluationResult,
        candidate: EvaluationResult,
        base_files: dict[str, bytes],
        cand_files: dict[str, bytes],
        judge_model: str,
    ) -> tuple[Literal["baseline", "candidate", "tie"], bool, str]:
        try:
            w1, r1 = await self._compare_once(case, baseline, candidate, base_files, cand_files, judge_model)
            w2, r2 = await self._compare_once(case, candidate, baseline, cand_files, base_files, judge_model)
            m1: Literal["baseline", "candidate", "tie"] = (
                "baseline" if w1 == "A" else ("candidate" if w1 == "B" else "tie")
            )
            m2: Literal["baseline", "candidate", "tie"] = (
                "candidate" if w2 == "A" else ("baseline" if w2 == "B" else "tie")
            )
            if m1 == m2:
                reason = r1 or r2 or "正反两次位置对调对比结果一致"
                return m1, True, reason
            label = {"baseline": "基准版", "candidate": "当前版", "tie": "平局"}
            return "tie", False, f"位置对调后结果冲突（正序选{label[m1]}，反序选{label[m2]}），自动记为平局"
        except Exception as exc:
            logger.warning("Judge pairwise 对比失败 (%s / %s): %s", case.info.id, judge_model, exc)
            return "tie", False, f"Pairwise 对比失败：{exc}"
