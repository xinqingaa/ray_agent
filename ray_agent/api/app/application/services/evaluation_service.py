"""协调评测、纯文件落盘阶段结果与交付件，并提供版本对齐、防泄密盲评与重跑失败编排。"""
from __future__ import annotations

import asyncio
import inspect
import logging
import math
import re
import shutil
import sys
import tempfile
import time
from contextlib import AsyncExitStack
from pathlib import Path
from uuid import UUID, uuid4

from app.application.errors.exceptions import BadRequestError, ConflictError, NotFoundError
from app.domain.models.clock import utc_now
from app.domain.models.evaluation import (
    EvaluationArtifact,
    EvaluationBatch,
    EvaluationCatalog,
    EvaluationConversationTurn,
    EvaluationDelta,
    EvaluationMode,
    EvaluationPairDelta,
    EvaluationHumanReview,
    EvaluationLivePhase,
    EvaluationLiveProgress,
    EvaluationLiveStep,
    EvaluationOverview,
    EvaluationPatch,
    EvaluationRerunRequest,
    EvaluationResult,
    EvaluationReviewSubmit,
    EvaluationStart,
    EvaluationVersionInfo,
    VERIFIER_REVISION,
)
from app.infrastructure.external.evaluation.bare import BareCore
from app.infrastructure.external.evaluation.sidecar import EvaluationExecutionError, available_versions, open_core

logger = logging.getLogger(__name__)
BATCH_LIST_LIMIT = 60
_TAG_RE = re.compile(r"^v\d+\.\d+\.\d+$")
_MASK_PRESET_BODY = {"RAYAGENT_EVAL_MASK_PRESET_BODY": "1"}


def _conversation(run, sensitive_values) -> list[EvaluationConversationTurn]:
    from app.application.services.evaluation_judge import redact_evaluation_text

    accepted = set(run.user_run_ids)
    seen = set()
    transcript = []
    turn = 0
    for event in sorted(run.events, key=lambda item: item["data"].get("seq") or 0):
        if event["event"] != "message":
            continue
        data = event["data"]
        if (accepted and data.get("run_id") not in accepted) or data.get("session_id", run.session_id) != run.session_id:
            continue
        role, message = data.get("role"), data.get("message")
        if role not in ("user", "assistant") or not isinstance(message, str) or not message.strip():
            continue
        identity = data.get("event_id") or data.get("seq")
        if identity is not None:
            if identity in seen:
                continue
            seen.add(identity)
        if role == "user":
            turn += 1
        transcript.append(EvaluationConversationTurn(turn=max(turn, 1), role=role,
                                                    text=redact_evaluation_text(message, sensitive_values)))
    return transcript


def _earned(result: EvaluationResult, maximum: int) -> int:
    if result.outcome == "passed":
        return maximum
    if result.outcome == "error" or "等待提问或审批" in (result.note or "") or "等待审批" in (result.note or ""):
        return 0
    if not result.checks:
        return 0
    passed = sum(item.passed for item in result.checks)
    return min(max(0, maximum - 1), math.floor(maximum * 0.6 * (passed / len(result.checks))))


def _update_comparisons(batch: EvaluationBatch) -> None:
    from app.application.services.evaluation_cases import get_case

    if batch.mode != "bare":
        return
    results = {(r.case_id, r.repetition, r.side): r for r in batch.results}
    deltas = []
    prompt_totals = []
    for cid in batch.cases:
        case = get_case(cid)
        for repetition in range(1, batch.repeats + 1):
            base = results.get((cid, repetition, "baseline"))
            cand = results.get((cid, repetition, "candidate"))
            delta = EvaluationPairDelta(case_id=cid, repetition=repetition)
            deltas.append(delta)
            if not base or not cand or "error" in (base.outcome, cand.outcome):
                continue
            if base.metrics and cand.metrics:
                delta.elapsed_delta_ms = cand.metrics.elapsed_ms - base.metrics.elapsed_ms
                bp, cp = base.metrics.first_turn_input_tokens, cand.metrics.first_turn_input_tokens
                if bp is not None and bp > 0 and cp is not None:
                    prompt_totals.append((bp, cp))
                    delta.first_prompt_ratio = cp / bp
            if case and not (base.condition_warnings or cand.condition_warnings):
                delta.score_delta = _earned(cand, case.info.max_score) - _earned(base, case.info.max_score)
    batch.pair_deltas = deltas
    batch.total_delta = EvaluationDelta(
        first_prompt_ratio=sum(c for _, c in prompt_totals) / sum(b for b, _ in prompt_totals)
        if prompt_totals and len(prompt_totals) == len(deltas) else None,
        elapsed_delta_ms=sum(item.elapsed_delta_ms for item in deltas)
        if deltas and all(item.elapsed_delta_ms is not None for item in deltas) else None,
        score_delta=round(sum(item.score_delta for item in deltas) / batch.repeats, 2)
        if deltas and all(item.score_delta is not None for item in deltas) else None,
    )


def _model_credentials() -> frozenset[str]:
    from app.infrastructure.external.llm.model_connections import load_model_connections

    return frozenset(endpoint.api_key for endpoint in load_model_connections().endpoints.values()
                     if endpoint is not None and endpoint.api_key)


def _safe_artifact_filename(filename: str) -> str:
    base = Path(filename.replace("\\", "/")).name.strip()
    cleaned = "".join(ch for ch in base if ord(ch) >= 32 and ord(ch) != 127 and ch not in "/\\")
    if not cleaned or cleaned in (".", ".."):
        return "artifact.bin"
    return cleaned[:200]


def _artifact_id_valid(artifact_id: str) -> bool:
    return bool(re.fullmatch(r"[A-Za-z0-9_-]{1,64}", artifact_id))


def _is_transient_upstream_error(message: str | None) -> bool:
    """仅对明确可恢复的网关瞬断/限流触发轻量重试，避免掩盖鉴权或配置失败。"""
    text = (message or "").lower()
    if not text or any(perm in text for perm in ("forbidden", "unauthorized", "invalid_api_key", "insufficient")):
        return False
    return any(
        marker in text
        for marker in (
            "temporarily unavailable",
            "bad gateway",
            "gateway timeout",
            "rate limit",
            "too many requests",
            "502",
            "503",
            "504",
            "429",
            "overloaded",
        )
    )


def _eval_workspace_parent(fallback: Path) -> Path:
    """选择不会被 FolderPolicy 系统目录规则拦截的评测工作区父目录（避开 macOS /tmp -> /private/tmp）。"""
    candidate = (
        Path.home() / "Library" / "Caches" / "com.rayagent.desktop" / "eval-workspaces"
        if sys.platform == "darwin"
        else Path.home() / ".cache" / "rayagent" / "eval-workspaces"
    )
    try:
        candidate.mkdir(parents=True, exist_ok=True)
        return candidate
    except OSError:
        return fallback


class EvaluationService:
    def __init__(self, root: Path, save_artifact=None, get_sampling=None, judge=None):
        self.root = root
        self.save_artifact = save_artifact
        self.get_sampling = get_sampling
        self.judge = judge
        self.task: asyncio.Task | None = None
        self.active: UUID | None = None
        self._live: dict[UUID, EvaluationLiveProgress] = {}

    def _set_live(
        self,
        batch_id: UUID,
        *,
        case_id: str | None = None,
        case_title: str | None = None,
        side: str | None = None,
        repetition: int | None = None,
        phase: EvaluationLivePhase = "preparing",
        phase_label: str,
        started_at_ms: int | None = None,
        turn_index: int = 1,
        turns_total: int = 1,
        model_requests: int = 0,
        tool_calls: int = 0,
        tool_errors: int = 0,
        compaction_count: int = 0,
        current_action: str | None = None,
        reply_preview: str | None = None,
        recent_steps: list[dict] | None = None,
    ) -> None:
        self._live[batch_id] = EvaluationLiveProgress(
            case_id=case_id,
            case_title=case_title,
            side=side,  # type: ignore[arg-type]
            repetition=repetition,
            phase=phase,
            phase_label=phase_label,
            started_at_ms=started_at_ms,
            turn_index=turn_index,
            turns_total=turns_total,
            model_requests=model_requests,
            tool_calls=tool_calls,
            tool_errors=tool_errors,
            compaction_count=compaction_count,
            current_action=current_action,
            reply_preview=reply_preview,
            recent_steps=[EvaluationLiveStep.model_validate(item) for item in (recent_steps or [])],
        )

    def _path(self, batch_id: UUID) -> Path:
        return self.root / f"{batch_id}.json"

    def _artifacts_dir(self, batch_id: UUID) -> Path:
        return self.root / "artifacts" / str(batch_id)

    def save_local_artifact(self, batch_id: UUID, filename: str, content: bytes) -> EvaluationArtifact:
        """将评测产物纯文件落盘至 <data_root>/evaluation/artifacts/，完全不触碰主库 SQLite。"""
        artifact_id = uuid4().hex
        safe_name = _safe_artifact_filename(filename)
        target_dir = self._artifacts_dir(batch_id) / artifact_id
        target_dir.mkdir(parents=True, exist_ok=True)
        target_path = target_dir / safe_name
        pending = target_path.with_name(f".{safe_name}.{uuid4().hex}.tmp")
        pending.write_bytes(content)
        pending.replace(target_path)
        return EvaluationArtifact(
            artifact_id=artifact_id,
            filename=safe_name,
            size=len(content),
            storage="eval_local",
        )

    def resolve_artifact(self, batch_id: UUID, artifact_id: str) -> tuple[Path, str]:
        if not _artifact_id_valid(artifact_id):
            raise NotFoundError("评测交付件不存在")
        base_dir = (self._artifacts_dir(batch_id) / artifact_id).resolve()
        if not base_dir.is_dir():
            raise NotFoundError("评测交付件不存在")
        for item in base_dir.iterdir():
            if item.name.startswith("."):
                continue
            resolved = item.resolve()
            if resolved.is_relative_to(base_dir) and resolved.is_file() and not resolved.is_symlink():
                return resolved, item.name
        raise NotFoundError("评测交付件不存在")

    def _write(self, batch: EvaluationBatch) -> None:
        self.root.mkdir(parents=True, exist_ok=True)
        path = self._path(batch.id)
        pending = path.with_suffix(".tmp")
        stored = batch.model_copy(update={"live": None}) if batch.live is not None else batch
        pending.write_text(stored.model_dump_json(), encoding="utf-8")
        pending.replace(path)

    @staticmethod
    def redact_for_response(batch: EvaluationBatch) -> EvaluationBatch:
        """未揭盲前脱敏盲评真实胜者，防止接口或抓包提前泄密。"""
        if batch.revealed or not batch.reviews:
            return batch
        redacted = [review.model_copy(update={"resolved_winner": None}) for review in batch.reviews]
        return batch.model_copy(update={"reviews": redacted})

    def get(self, batch_id: UUID, *, redact: bool = False) -> EvaluationBatch:
        try:
            batch = EvaluationBatch.model_validate_json(self._path(batch_id).read_bytes())
        except FileNotFoundError as error:
            raise NotFoundError("评测批次不存在") from error
        if batch.state == "running" and batch_id != self.active:
            batch.state = "interrupted"
            batch.current = None
            batch.error = "评测在核心关闭期间中断，已完成的用例仍可查看"
            self._write(batch)
        elif batch.state == "running" and batch_id == self.active and batch_id in self._live:
            batch = batch.model_copy(update={"live": self._live[batch_id]})
        return self.redact_for_response(batch) if redact else batch

    def overview(self) -> EvaluationOverview:
        from app.application.services.evaluation_cases import CASES, GROUPS
        candidate, baseline = available_versions()
        paths = sorted(self.root.glob("*.json"), key=lambda path: path.stat().st_mtime, reverse=True)
        batches: list[EvaluationBatch] = []
        for path in paths:
            try:
                batches.append(self.get(UUID(path.stem), redact=True))
            except ValueError:
                continue
        from app.infrastructure.external.evaluation.worktree import find_repo_root, list_semver_tags, list_worktrees

        pinned = [b for b in batches if b.pinned_baseline]
        others = [b for b in batches if not b.pinned_baseline]
        pinned.sort(key=lambda b: b.created_at, reverse=True)
        others.sort(key=lambda b: b.created_at, reverse=True)
        ordered = (pinned + others)[:BATCH_LIST_LIMIT]
        repo_root = find_repo_root()
        git_tags = list_semver_tags(repo_root) if repo_root else []
        worktree_cache = list_worktrees(self.root / "worktrees")
        return EvaluationOverview(
            catalog=EvaluationCatalog(
                cases=[case.info.model_copy(update={"turns": list(case.turns)}) for case in CASES.values()],
                groups=list(GROUPS),
                candidate=candidate.label,
                baseline=baseline.label if baseline else None,
                candidate_info=candidate.info,
                git_tags=git_tags,
                worktree_cache=worktree_cache,
                dev_git_available=repo_root is not None,
            ),
            batches=ordered,
        )

    def _normalize_mode(self, body: EvaluationStart) -> EvaluationMode:
        if body.ablation_mode is not None and body.mode != "preset_ablation":
            raise BadRequestError("preset_body_only 仅适用于 preset_ablation")
        if body.mode == "bare" and (body.baseline_model is not None or body.reference_id is not None
                                   or body.baseline_tag is not None):
            raise BadRequestError("bare 使用同模型裸基线，不能提交其他对照参数")
        if body.mode == "single":
            if body.reference_id is not None:
                return "saved_version"
            if body.compare:
                return "git_tag" if body.baseline_tag else "saved_version"
        return body.mode

    def start(self, body: EvaluationStart) -> EvaluationBatch:
        from app.application.services.evaluation_cases import SUITE_VERSION, get_case

        mode = self._normalize_mode(body)
        if self._path(body.request_id).exists():
            prior = self.get(body.request_id, redact=True)
            if (prior.model, prior.cases, prior.repeats, prior.reference_id, prior.mode, prior.ablation_mode,
                prior.baseline_model) != (body.model, body.cases, body.repeats, body.reference_id, mode,
                                          body.ablation_mode, body.baseline_model if mode == "models" else None):
                raise ConflictError("同一请求标识已经用于其他评测条件")
            return prior
        if self.active is not None:
            raise ConflictError("已有评测在运行")
        if len(set(body.cases)) != len(body.cases):
            raise BadRequestError("请只选择一次每个用例")
        unknown = [case_id for case_id in body.cases if get_case(case_id) is None]
        if unknown:
            raise BadRequestError(f"存在未知用例：{', '.join(unknown)}")

        candidate, env_baseline = available_versions()
        baseline_label: str | None = None
        baseline_info: EvaluationVersionInfo | None = None
        reference: EvaluationBatch | None = None
        live_baseline = None
        baseline_model: str | None = None

        if mode == "saved_version":
            if body.reference_id is not None:
                reference = self.get(body.reference_id)
                if reference.state != "completed" or reference.suite_version != SUITE_VERSION or reference.model != body.model:
                    raise BadRequestError("参照批次需要同模型、同用例套件且已完成")
                matched_keys = {
                    (r.case_id, r.repetition)
                    for r in reference.results
                    if r.side == "candidate" and r.outcome != "error"
                }
                if not any((cid, 1) in matched_keys for cid in body.cases):
                    raise BadRequestError("参照批次与当前选定用例没有可用的交集")
                baseline_label = reference.candidate
                baseline_info = reference.candidate_info
            elif body.compare and env_baseline is not None:
                live_baseline = env_baseline
                baseline_label = env_baseline.label
                baseline_info = env_baseline.info
            else:
                raise BadRequestError("请选择历史基准批次或配置可运行的旧构建")
        elif mode == "models":
            if not body.baseline_model:
                raise BadRequestError("双模型对照模式需要指定基准模型")
            baseline_model = body.baseline_model
            baseline_label = f"{candidate.label} ({baseline_model})"
            baseline_info = candidate.info
        elif mode == "preset_ablation":
            ablatable = [cid for cid in body.cases if (c := get_case(cid)) is not None and c.info.preset_id is not None]
            if not ablatable:
                raise BadRequestError("自由 vs 预设消融模式需要至少选择一个带预设的用例")
            if body.ablation_mode == "preset_body_only":
                from app.builtin_skills.registry import preset_specs

                valid = {spec.id for spec in preset_specs()}
                if any(get_case(cid).info.preset_id not in valid for cid in body.cases):
                    raise BadRequestError("单变量消融要求每道选题均有有效预设")
            baseline_label = "屏蔽预设正文" if body.ablation_mode else "自由模式"
            baseline_info = candidate.info
        elif mode == "bare":
            baseline_label = "同模型裸基线"
        elif mode == "git_tag":
            if body.baseline_tag:
                if not _TAG_RE.fullmatch(body.baseline_tag):
                    raise BadRequestError("无效的版本 Tag 格式")
                if getattr(sys, "frozen", False):
                    raise BadRequestError("打包态不支持直接重跑 Git Tag，请改用「对比历史版本」")
                baseline_label = body.baseline_tag
            elif env_baseline is not None:
                live_baseline = env_baseline
                baseline_label = env_baseline.label
                baseline_info = env_baseline.info
            else:
                raise BadRequestError("请选择要重跑的历史版本 Tag")

        batch = EvaluationBatch(
            id=body.request_id,
            created_at=utc_now(),
            state="running",
            mode=mode,
            ablation_mode=body.ablation_mode,
            model=body.model,
            baseline_model=baseline_model,
            cases=body.cases,
            repeats=body.repeats,
            candidate=candidate.label,
            baseline=baseline_label,
            candidate_info=candidate.info,
            baseline_info=baseline_info,
            reference_id=body.reference_id,
            judge_model=body.judge_model or None,
            suite_version=SUITE_VERSION,
            verifier_revision=VERIFIER_REVISION,
            name=body.name.strip() if body.name else None,
            notes=body.notes.strip() if body.notes else None,
            current="准备独立评测环境",
        )
        self._write(batch)
        self.active = batch.id
        self.task = asyncio.create_task(self._run(batch, candidate, live_baseline, reference, body.baseline_tag))
        return self.redact_for_response(batch)

    def patch(self, batch_id: UUID, body: EvaluationPatch) -> EvaluationBatch:
        batch = self.get(batch_id)
        updates: dict = {}
        fields = body.model_fields_set
        if "name" in fields:
            updates["name"] = body.name.strip() if body.name and body.name.strip() else None
        if "notes" in fields:
            updates["notes"] = body.notes.strip() if body.notes and body.notes.strip() else None
        if "pinned_baseline" in fields and body.pinned_baseline is not None:
            updates["pinned_baseline"] = body.pinned_baseline
        if "revealed" in fields and body.revealed is not None:
            has_both = any(r.side == "baseline" for r in batch.results) and any(r.side == "candidate" for r in batch.results)
            if body.revealed and not has_both:
                raise BadRequestError("当前批次没有双版对比结果，无法揭盲")
            updates["revealed"] = body.revealed
        if updates:
            batch = batch.model_copy(update=updates)
            self._write(batch)
        return self.redact_for_response(batch)

    def delete(self, batch_id: UUID) -> None:
        if self.active == batch_id:
            raise ConflictError("评测运行中，请先停止后再删除")
        path = self._path(batch_id)
        if not path.exists():
            raise NotFoundError("评测批次不存在")
        path.unlink(missing_ok=True)
        shutil.rmtree(self._artifacts_dir(batch_id), ignore_errors=True)

    def rerun_failed(self, batch_id: UUID, body: EvaluationRerunRequest) -> EvaluationBatch:
        source = self.get(batch_id)
        if source.state == "running":
            raise ConflictError("原评测批次仍在运行")
        failed_cases = [
            cid for cid in source.cases
            if any(r.case_id == cid and r.outcome != "passed" and
                   (r.side == "candidate" or source.mode == "bare" or source.ablation_mode is not None)
                   for r in source.results)
        ]
        if not failed_cases:
            raise BadRequestError("该批次没有未通过或异常的用例")
        start_req = EvaluationStart(
            mode=source.mode if source.mode != "git_tag" else "single",
            model=source.model,
            ablation_mode=source.ablation_mode,
            baseline_model=source.baseline_model,
            cases=failed_cases,
            repeats=source.repeats,
            request_id=body.request_id,
            reference_id=source.reference_id if source.mode == "saved_version" else None,
            judge_model=source.judge_model,
            name=f"{source.name} · 重跑失败" if source.name else None,
        )
        return self.start(start_req)

    def submit_review(self, batch_id: UUID, body: EvaluationReviewSubmit) -> EvaluationBatch:
        batch = self.get(batch_id)
        if body.case_id not in batch.cases:
            raise BadRequestError("该用例不在当前批次中")
        if body.repetition > batch.repeats:
            raise BadRequestError("重复序号超出批次范围")
        has_both = (
            any(r.case_id == body.case_id and r.repetition == body.repetition and r.side == "baseline" for r in batch.results)
            and any(r.case_id == body.case_id and r.repetition == body.repetition and r.side == "candidate" for r in batch.results)
        )
        if not has_both:
            raise BadRequestError("该用例缺少双版对照结果，无法提交盲评")
        order = (int(batch.id.hex[-1], 16) + batch.cases.index(body.case_id) + body.repetition) % 2
        if body.vote == "tie":
            winner = "tie"
        elif body.vote == "A":
            winner = "baseline" if order == 0 else "candidate"
        else:
            winner = "candidate" if order == 0 else "baseline"

        entry = EvaluationHumanReview(
            case_id=body.case_id,
            repetition=body.repetition,
            vote=body.vote,
            resolved_winner=winner,  # type: ignore[arg-type]
            note=body.note.strip() if body.note and body.note.strip() else None,
            updated_at=utc_now(),
        )
        reviews = [
            r for r in batch.reviews
            if not (r.case_id == body.case_id and r.repetition == body.repetition)
        ]
        reviews.append(entry)
        batch = batch.model_copy(update={"reviews": reviews})
        self._write(batch)
        return self.redact_for_response(batch)

    async def clear_worktrees(self) -> dict:
        if self.active is not None:
            raise ConflictError("评测运行期间无法清理版本工作树缓存")
        from app.infrastructure.external.evaluation.worktree import clear_worktrees, find_repo_root

        removed = await clear_worktrees(self.root / "worktrees", find_repo_root())
        return {"cleared": True, "removed": removed}

    async def _run(self, batch: EvaluationBatch, candidate, baseline, reference: EvaluationBatch | None, baseline_tag: str | None = None) -> None:
        from app.application.services.evaluation_cases import get_case
        from app.infrastructure.external.evaluation.worktree import ensure_worktree, find_repo_root
        try:
            if batch.mode == "git_tag" and baseline_tag and baseline is None:
                repo_root = find_repo_root()
                if repo_root is None:
                    raise EvaluationExecutionError("当前不是开发态 Git 仓库，无法检出历史版本 Tag")
                batch.current = f"准备版本工作树 {baseline_tag}"
                self._set_live(batch.id, phase="preparing", phase_label="检出历史版本工作树", current_action=f"正在准备 Git Tag {baseline_tag}")
                self._write(batch)
                baseline = await ensure_worktree(baseline_tag, self.root / "worktrees", repo_root)
                batch.baseline = baseline.label
                batch.baseline_info = baseline.info
                self._write(batch)
            self._set_live(batch.id, phase="preparing", phase_label="初始化评测核心与采样配置", current_action=f"校验模型 {batch.model} 并启动隔离核心")
            sampling = await self.get_sampling(batch.model)
            sensitive_values = _model_credentials()
            # macOS 的 Unix socket 路径需要明显短于应用数据根下的深层路径。
            short_root = "/tmp" if sys.platform == "darwin" else None
            with tempfile.TemporaryDirectory(prefix="ray-eval-", dir=short_root) as directory:
                root = Path(directory)
                ws_root: Path | None = None
                async with AsyncExitStack() as stack:
                    if any((c := get_case(cid)) is not None and c.info.requires_workspace for cid in batch.cases):
                        ws_parent = _eval_workspace_parent(root)
                        ws_root = Path(stack.enter_context(tempfile.TemporaryDirectory(prefix="ws-", dir=str(ws_parent))))
                    current = await stack.enter_async_context(open_core(candidate, root / "candidate"))
                    old = await stack.enter_async_context(open_core(baseline, root / "baseline")) if baseline else None
                    masked = None
                    if batch.ablation_mode == "preset_body_only":
                        masked = await stack.enter_async_context(
                            open_core(candidate, root / "baseline", env_overrides=_MASK_PRESET_BODY)
                        )
                    if old:
                        versions = await asyncio.gather(current.model(batch.model), old.model(batch.model))
                        for field, limit in (("context_window", "context_window"), ("max_tokens", "max_output")):
                            sampling[field] = min(sampling[field], *(version[limit] for version in versions))
                    batch.sampling = sampling
                    batch.conditions = await current.setup(batch.model, sampling)
                    if old and await old.setup(batch.model, sampling) != batch.conditions:
                        batch.condition_warnings.append("两版模型默认思考档位或采样参数存在差异，对照结果仅供参考")
                    if masked and await masked.setup(batch.model, sampling) != batch.conditions:
                        raise EvaluationExecutionError("单变量消融两侧模型条件不一致")
                    bare = None
                    if batch.mode == "bare":
                        reasoning = current.reasoning_by_model.get(batch.model)
                        if reasoning is None:
                            raise EvaluationExecutionError("候选核心未确认模型思考档位")
                        bare = BareCore(batch.model, reasoning)
                        batch.condition_warnings.append("裸基线只发送用户轮次及可提供的附件内容，交付与 Harness 机制差异按题记录")
                    base_sampling = sampling
                    if batch.mode == "models" and batch.baseline_model:
                        base_sampling = await self.get_sampling(batch.baseline_model)
                        await current.setup(batch.baseline_model, base_sampling)
                    captured_files: dict[tuple[str, str, int], dict[str, bytes]] = {}
                    if reference:
                        if reference.verifier_revision != batch.verifier_revision:
                            batch.condition_warnings.append("基线批次采用不同的 L1 核验口径")
                        if reference.conditions != batch.conditions:
                            batch.condition_warnings.append("基线批次的模型采样或思考配置与当前环境不完全一致")
                        selected_set = set(batch.cases)
                        for r in reference.results:
                            if r.side == "candidate" and r.case_id in selected_set and r.repetition <= batch.repeats:
                                cloned = r.model_copy(update={"side": "baseline"})
                                batch.results.append(cloned)
                                captured_files[(r.case_id, "baseline", r.repetition)] = self._load_result_files(reference.id, cloned)
                    self._write(batch)

                    for repetition in range(1, batch.repeats + 1):
                        for case_id in batch.cases:
                            case = get_case(case_id)
                            assert case is not None
                            default_preset = None if case.run_free_outside_ablation else case.info.preset_id
                            pair_sampling = current.sampling_by_model.get(batch.model, sampling) if bare is not None else sampling
                            if bare is not None and case.dynamic_compact_window:
                                pair_sampling = await current.probe_compact_window(batch.model, sampling)
                            if bare is not None:
                                sides = [("baseline", bare, candidate, batch.model, None),
                                         ("candidate", current, candidate, batch.model, default_preset)]
                            elif masked is not None:
                                sides = [("baseline", masked, candidate, batch.model, case.info.preset_id),
                                         ("candidate", current, candidate, batch.model, case.info.preset_id)]
                            elif old is not None:
                                sides = [("baseline", old, baseline, batch.model, default_preset),
                                         ("candidate", current, candidate, batch.model, default_preset)]
                            elif batch.mode == "models" and batch.baseline_model:
                                sides = [("baseline", current, candidate, batch.baseline_model, default_preset),
                                         ("candidate", current, candidate, batch.model, default_preset)]
                            elif batch.mode == "preset_ablation":
                                if case.info.preset_id is not None:
                                    sides = [("baseline", current, candidate, batch.model, None),
                                             ("candidate", current, candidate, batch.model, case.info.preset_id)]
                                else:
                                    sides = [("candidate", current, candidate, batch.model, None)]
                            else:
                                sides = [("candidate", current, candidate, batch.model, default_preset)]

                            if len(sides) == 2 and repetition % 2 == 0:
                                sides.reverse()

                            for side, core, version, run_model, preset_id in sides:
                                batch.current = f"{'基准' if side == 'baseline' else '当前'} · {case.info.title} · 第 {repetition} 次"
                                self._write(batch)
                                files_out: dict[str, bytes] = {}
                                result = await self._case(
                                    batch, case_id, side, repetition, core, version, run_model, preset_id,
                                    root=root, ws_root=ws_root,
                                    sampling=base_sampling if run_model != batch.model else pair_sampling,
                                    files_out=files_out, sensitive_values=sensitive_values,
                                )
                                if bare is not None and side == "candidate":
                                    result.effective_request = bare.effective_request(pair_sampling)
                                captured_files[(case_id, side, repetition)] = files_out
                                batch.results.append(result)
                                _update_comparisons(batch)
                                self._write(batch)
                            if bare is not None and case.dynamic_compact_window:
                                await current.restore_sampling(batch.model, sampling)
            if batch.judge_model:
                batch.current = f"Judge 辅助评审（{batch.judge_model}）"
                self._set_live(batch.id, phase="judging", phase_label=f"Judge 辅助评审（{batch.judge_model}）", current_action="开始单侧分项评审与位置对调盲评")
                self._write(batch)
                await self._apply_judge(batch, captured_files, sensitive_values=sensitive_values)
            batch.state = "completed"
        except asyncio.CancelledError:
            batch.state = "cancelled"
        except EvaluationExecutionError as error:
            batch.state = "failed"
            batch.error = str(error)
        except Exception:
            logger.exception("评测批次失败 %s", batch.id)
            batch.state = "failed"
            batch.error = "评测环境未能完成，已完成的结果仍可查看"
        finally:
            _update_comparisons(batch)
            batch.current = None
            self.active = None
            self._live.pop(batch.id, None)
            self._write(batch)

    def _load_result_files(self, source_batch_id: UUID, result: EvaluationResult) -> dict[str, bytes]:
        loaded: dict[str, bytes] = {}
        for art in result.artifacts:
            if art.storage != "eval_local" or not art.artifact_id:
                continue
            try:
                path, _ = self.resolve_artifact(source_batch_id, art.artifact_id)
                if path.stat().st_size <= 2 * 1024 * 1024:
                    loaded[art.filename] = path.read_bytes()
            except Exception:
                continue
        return loaded

    async def _apply_judge(
        self,
        batch: EvaluationBatch,
        captured_files: dict[tuple[str, str, int], dict[str, bytes]],
        *, sensitive_values: frozenset[str] = frozenset(),
    ) -> None:
        from app.application.services.evaluation_cases import get_case
        from app.application.services.evaluation_judge import EvaluationJudge, JudgeFailure

        judge_model = (batch.judge_model or "").strip()
        if not judge_model:
            return
        judge = self.judge or EvaluationJudge(sensitive_values=sensitive_values)
        by_key = {(r.case_id, r.side, r.repetition): r for r in batch.results}

        total_judge = len(batch.results)
        for idx, result in enumerate(batch.results, start=1):
            case = get_case(result.case_id)
            if case is None:
                continue
            self._set_live(
                batch.id,
                case_id=case.info.id,
                case_title=case.info.title,
                side=result.side,
                repetition=result.repetition,
                phase="judging",
                phase_label=f"Judge 辅助评审（{judge_model}）",
                current_action=f"正在对第 {idx}/{total_judge} 项结果进行分项打分",
            )
            files = captured_files.get((result.case_id, result.side, result.repetition), {})
            result.judge = await judge.score_single(case, result, files, judge_model)

        for repetition in range(1, batch.repeats + 1):
            for case_id in batch.cases:
                case = get_case(case_id)
                base = by_key.get((case_id, "baseline", repetition))
                cand = by_key.get((case_id, "candidate", repetition))
                if case is None or base is None or cand is None or cand.judge is None:
                    continue
                self._set_live(
                    batch.id,
                    case_id=case.info.id,
                    case_title=case.info.title,
                    side="candidate",
                    repetition=repetition,
                    phase="judging",
                    phase_label=f"Judge 换位盲评（{judge_model}）",
                    current_action=f"正反位置对调对比 · {case.info.title}",
                )
                try:
                    winner, consistent, reason = await judge.compare_pairwise(
                        case,
                        base,
                        cand,
                        captured_files.get((case_id, "baseline", repetition), {}),
                        captured_files.get((case_id, "candidate", repetition), {}),
                        judge_model,
                    )
                except JudgeFailure as exc:
                    cand.judge.pairwise_error = str(exc)
                    cand.judge.pairwise_error_kind = exc.kind
                    continue
                cand.judge.pairwise_winner = winner
                cand.judge.pairwise_consistent = consistent
                cand.judge.pairwise_reason = reason

    async def _store_artifact(self, batch_id: UUID, name: str, content: bytes) -> EvaluationArtifact:
        if self.save_artifact is not None:
            file = await self.save_artifact(name, content)
            return EvaluationArtifact(
                artifact_id=getattr(file, "id", None),
                file_id=file.id,
                filename=file.filename,
                size=len(content),
                storage="legacy_file",
            )
        return await asyncio.to_thread(self.save_local_artifact, batch_id, name, content)

    async def _case(
        self,
        batch: EvaluationBatch,
        case_id: str,
        side: str,
        repetition: int,
        core,
        core_version,
        model: str,
        preset_id: str | None,
        *,
        root: Path | None = None,
        ws_root: Path | None = None,
        sampling: dict | None = None,
        files_out: dict[str, bytes] | None = None,
        sensitive_values: frozenset[str] = frozenset(),
    ) -> EvaluationResult:
        from app.application.services.evaluation_cases import get_case, run_verifier
        from app.application.services.evaluation_fixtures import make_synthetic_skills
        from app.application.services.evaluation_judge import redact_evaluation_text
        from app.infrastructure.external.llm.model_connections import config_path

        case = get_case(case_id)
        assert case is not None
        result = EvaluationResult(
            case_id=case_id,
            side=side,  # type: ignore[arg-type]
            repetition=repetition,
            outcome="error",
            model=model,
            preset_id=preset_id,
            verifier_revision=VERIFIER_REVISION,
        )
        if root is not None:
            sensitive_values = sensitive_values | {str(root)}
        verify_context: dict = {}
        case_started_ms = int(time.time() * 1000)
        turns_total = len(case.turns)

        def _update_case_live(
            *,
            phase: EvaluationLivePhase,
            phase_label: str,
            current_action: str | None = None,
            turn_index: int = 1,
            model_requests: int = 0,
            tool_calls: int = 0,
            tool_errors: int = 0,
            compaction_count: int = 0,
            reply_preview: str | None = None,
            recent_steps: list[dict] | None = None,
        ) -> None:
            self._set_live(
                batch.id,
                case_id=case_id,
                case_title=case.info.title,
                side=side,
                repetition=repetition,
                phase=phase,
                phase_label=phase_label,
                started_at_ms=case_started_ms,
                turn_index=turn_index,
                turns_total=turns_total,
                model_requests=model_requests,
                tool_calls=tool_calls,
                tool_errors=tool_errors,
                compaction_count=compaction_count,
                current_action=current_action,
                reply_preview=redact_evaluation_text(reply_preview, sensitive_values) if reply_preview else None,
                recent_steps=[
                    {**step, **{key: redact_evaluation_text(step[key], sensitive_values)
                               for key in ("arg_summary", "error") if isinstance(step.get(key), str)}}
                    for step in recent_steps or []
                ],
            )

        def record_run(run):
            result.run_id = run.run.get("run_id")
            result.metrics = run.metrics()
            result.trace = run.trace()
            values = sensitive_values | run.sensitive_values
            result.conversation = _conversation(run, values)
            result.reply = next((turn.text for turn in reversed(result.conversation) if turn.role == "assistant"), None)
            for step in (*result.trace.steps, *result.trace.slowest_steps):
                if step.arg_summary:
                    step.arg_summary = redact_evaluation_text(step.arg_summary, values)
                if step.error:
                    step.error = redact_evaluation_text(step.error, values)

        try:
            if batch.mode == "bare" and side == "baseline":
                _update_case_live(phase="running", phase_label="裸模型逐轮调用")
                run = await core.run(case.turns, case.materials, sampling or {})
                record_run(run)
                result.materials = run.materials
                result.effective_request = run.effective_request
                result.checks = await asyncio.to_thread(run_verifier, case, {}, result.reply, run)
                if case.info.requires_workspace or case.check_previews or case.synthetic_skills_count or case.dynamic_compact_window:
                    result.condition_warnings.append("该题的工作区、工具或 Harness 状态无法等价提供")
                if any(material.material_mode in ("extracted_text", "unavailable") for material in result.materials):
                    result.condition_warnings.append("部分附件仅提供提取文本或无法提供")
                if any(check.detail == "该侧无此机制" for check in result.checks):
                    result.condition_warnings.append("部分 L1 项依赖 Harness 机制")
                if run.run.get("status") == "completed":
                    result.outcome = "passed" if all(check.passed for check in result.checks) else "failed"
                else:
                    failure = next((event["data"]["error"] for event in reversed(run.events) if event["event"] == "error"),
                                   "裸模型未完成")
                    result.note = redact_evaluation_text(failure, sensitive_values | run.sensitive_values)
                return result
            async with AsyncExitStack() as case_stack:
                active_core = core
                if case.isolate_fake_home and root is not None:
                    _update_case_live(phase="setup_env", phase_label="搭建隔离环境", current_action="启动带隔离主目录的独立子核心")
                    fake_home = root / f"fake-home-{side}-{case_id}-{repetition}"
                    (fake_home / "Desktop").mkdir(parents=True, exist_ok=True)
                    verify_context["fake_home"] = fake_home
                    env_overrides = {"HOME": str(fake_home), "RAYAGENT_CONFIG": str(config_path())}
                    if batch.ablation_mode and side == "baseline":
                        env_overrides.update(_MASK_PRESET_BODY)
                    active_core = await case_stack.enter_async_context(
                        open_core(core_version, root / f"d3-core-{side}-{repetition}", env_overrides=env_overrides)
                    )
                    if sampling is not None:
                        await active_core.setup(model, sampling)
                elif case.synthetic_skills_count > 0 and root is not None:
                    _update_case_live(phase="setup_env", phase_label="搭建 Skill 测试环境", current_action=f"启动独立子核心并导入 {case.synthetic_skills_count} 个合成 Skill")
                    active_core = await case_stack.enter_async_context(
                        open_core(core_version, root / f"e1-core-{side}-{repetition}",
                                  **({"env_overrides": _MASK_PRESET_BODY} if batch.ablation_mode and side == "baseline" else {}))
                    )
                    if sampling is not None:
                        await active_core.setup(model, sampling)
                    await active_core.import_synthetic_skills(make_synthetic_skills(case.synthetic_skills_count))

                workspace_id: str | None = None
                ws_base = ws_root or root
                if case.info.requires_workspace and ws_base is not None:
                    _update_case_live(phase="setup_env", phase_label="初始化评测工作区", current_action="创建工作区、写入测试材料并等待文档索引完成")
                    ws_dir = ws_base / f"ws-{side}-{case_id}-{repetition}"
                    workspace_id = await active_core.setup_workspace(
                        ws_dir,
                        name=f"eval-{case_id}-{repetition}",
                        local_execution=case.workspace_local_execution,
                        instruction=case.workspace_instruction,
                        memories=case.workspace_memories_factory() if case.workspace_memories_factory else None,
                        files=case.workspace_files_factory() if case.workspace_files_factory else None,
                    )

                window_probed = False
                if case.dynamic_compact_window and sampling is not None and batch.mode != "bare":
                    _update_case_live(phase="setup_env", phase_label="探测压缩安全窗口", current_action="检查可用安全输入下限并调整测试窗口")
                    await active_core.probe_compact_window(model, sampling)
                    window_probed = True

                on_approval = None
                if case.on_approval_decision is not None:
                    decision = case.on_approval_decision
                    on_approval = lambda _ev, d=decision: d

                try:
                    _update_case_live(
                        phase="running",
                        phase_label="正在执行评测任务",
                        current_action="上传附件并开启会话",
                        turn_index=1,
                    )
                    run_kwargs: dict = {}
                    if workspace_id is not None:
                        run_kwargs["workspace_id"] = workspace_id
                    if preset_id is not None:
                        run_kwargs["active_preset_id"] = preset_id
                    if on_approval is not None:
                        run_kwargs["on_approval"] = on_approval
                    if case.check_previews:
                        run_kwargs["check_previews"] = True
                    if case.inspect_workspace_memories:
                        run_kwargs["inspect_workspace_memories"] = True
                    if "on_progress" in inspect.signature(active_core.run).parameters:
                        run_kwargs["on_progress"] = lambda snap: _update_case_live(
                            phase="running",
                            phase_label="正在执行评测任务",
                            turn_index=int(snap.get("turn_index") or 1),
                            model_requests=int(snap.get("model_requests") or 0),
                            tool_calls=int(snap.get("tool_calls") or 0),
                            tool_errors=int(snap.get("tool_errors") or 0),
                            compaction_count=int(snap.get("compaction_count") or 0),
                            current_action=snap.get("current_action"),
                            reply_preview=snap.get("reply_preview"),
                            recent_steps=snap.get("recent_steps") or [],
                        )
                    prompt_arg = list(case.turns) if len(case.turns) > 1 else case.prompt
                    for attempt in range(2):
                        run = await active_core.run(prompt_arg, case.materials, model, **run_kwargs)
                        run_status = run.run.get("status")
                        if run.timeout or run_status in ("completed", "waiting") or attempt > 0:
                            break
                        err_msg = next(
                            (e["data"].get("error") for e in reversed(run.events) if e["event"] == "error"),
                            None,
                        )
                        if not _is_transient_upstream_error(err_msg):
                            break
                        _update_case_live(
                            phase="running",
                            phase_label="上游瞬断自动重试",
                            current_action="检测到临时服务不可用，短暂退避后重跑该用例",
                        )
                        await asyncio.sleep(2.0)
                finally:
                    if window_probed and sampling is not None:
                        await active_core.restore_sampling(model, sampling)

                _update_case_live(phase="verifying", phase_label="L1 确定性核验中", current_action="解析交付字节并执行客观检查断言")
                record_run(run)
                result.checks = await asyncio.to_thread(run_verifier, case, run.files, result.reply, run, verify_context)
                for name, content in run.files.items():
                    if files_out is not None:
                        files_out[name] = content
                    result.artifacts.append(await self._store_artifact(batch.id, name, content))
                status = run.run.get("status")
                if run.timeout:
                    result.note = "超过用例时限，已向核心请求停止"
                elif status == "waiting":
                    approval_ev = next(
                        (e["data"] for e in reversed(run.events) if e["event"] == "approval" and e["data"].get("status") == "pending"),
                        None,
                    )
                    if approval_ev:
                        fn = approval_ev.get("function") or approval_ev.get("function_name") or "工具"
                        rule = approval_ev.get("rule") or "policy"
                        result.note = f"运行等待审批（{fn} · {rule}），未完成固定用例"
                    else:
                        result.note = "运行等待提问或审批，未完成固定用例"
                    result.outcome = "failed"
                elif status == "completed":
                    unknown_browser = case.check_previews and any(
                        check.label == "浏览器实际日期与状态筛选" and check.detail.startswith("unknown:") for check in result.checks
                    )
                    if unknown_browser:
                        result.note = "独立 Chromium 核验环境不可用"
                    else:
                        result.outcome = "passed" if all(check.passed for check in result.checks) else "failed"
                else:
                    failure = next((e["data"].get("error") for e in reversed(run.events) if e["event"] == "error"), None)
                    result.note = redact_evaluation_text(failure or ("运行未完成：" + str(run.run.get("reason") or status or "状态未知")), sensitive_values | run.sensitive_values)
        except EvaluationExecutionError as error:
            result.note = redact_evaluation_text(str(error), sensitive_values)
        except Exception:
            logger.exception("评测用例 %s 保存或读取失败", case_id)
            result.note = "读取或核验该用例时出错"
        return result

    async def cancel(self, batch_id: UUID) -> EvaluationBatch:
        if self.active == batch_id and self.task is not None:
            self.task.cancel()
            await asyncio.gather(self.task, return_exceptions=True)
            if self.active == batch_id:
                # 任务尚未进入协程主体时，取消不会运行其 finally。
                batch = self.get(batch_id)
                batch.state = "cancelled"
                batch.current = None
                self.active = None
                self._live.pop(batch_id, None)
                self._write(batch)
        return self.get(batch_id, redact=True)

    async def close(self) -> None:
        if self.active is not None:
            await self.cancel(self.active)
