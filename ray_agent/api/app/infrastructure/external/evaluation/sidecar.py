"""对一份独立本机核心使用正常任务接口，进程寿命受评测批次控制。"""
from __future__ import annotations

import asyncio
import hashlib
import inspect
import json
import os
import secrets
import sys
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath
from time import monotonic
from typing import Any
from urllib.parse import urlsplit

import httpx

from app.domain.models.evaluation import (
    EvaluationMetrics, EvaluationToolStep, EvaluationTrace, EvaluationVersionInfo,
)
from app.domain.models.workspace_memory import MemoryStatus
from core.paths import RESOURCE_ROOT

MAX_ARTIFACT_BYTES = 24 * 1024 * 1024
MAX_ARTIFACTS = 6
CASE_TIMEOUT = 420
STARTUP_TIMEOUT = 25
ACTIVE = {"running", "waiting"}


class EvaluationExecutionError(Exception):
    """评测页可以直接显示的执行失败。"""


@dataclass(frozen=True)
class CoreVersion:
    label: str
    command: tuple[str, ...]
    info: EvaluationVersionInfo | None = None


async def _emit_progress(callback: Any, payload: dict[str, Any]) -> None:
    if callback is None:
        return
    try:
        res = callback(payload)
        if inspect.isawaitable(res):
            await res
    except Exception:
        pass


def _build_live_snapshot(events: list[dict], *, turn_idx: int, turns_total: int) -> dict[str, Any]:
    current_sub_turn = 1
    model_requests = 0
    tool_calls = 0
    tool_errors = 0
    compaction_count = 0
    reply_preview: str | None = None
    steps_order: list[str] = []
    steps_map: dict[str, dict[str, Any]] = {}
    pending_approval_fn: str | None = None
    latest_compact = False

    for event in events:
        ev_type = event.get("event")
        data = event.get("data") or {}
        if ev_type == "turn" and data.get("phase") == "started":
            if isinstance(data.get("index"), int):
                current_sub_turn = data["index"]
            model_requests += 1
            latest_compact = False
        elif ev_type == "compact":
            compaction_count += 1
            latest_compact = True
        elif ev_type == "approval":
            if data.get("status") == "pending":
                pending_approval_fn = str(data.get("function_name") or "工具")
            else:
                pending_approval_fn = None
        elif ev_type == "message" and data.get("role") == "assistant":
            msg = str(data.get("message") or "").strip()
            if msg:
                compact_msg = " ".join(msg.split())
                reply_preview = compact_msg[:120] + ("…" if len(compact_msg) > 120 else "")
        elif ev_type == "tool":
            status = data.get("status")
            fn = str(data.get("function") or data.get("function_name") or "")
            call_id = str(data.get("tool_call_id") or "")
            args = data.get("args") if isinstance(data.get("args"), dict) else {}
            if status == "calling" and fn:
                key = call_id or f"anon-{len(steps_order)}"
                if key not in steps_map:
                    steps_order.append(key)
                    steps_map[key] = {
                        "turn": current_sub_turn,
                        "function_name": fn,
                        "status": "running",
                        "duration_ms": None,
                        "arg_summary": _summarize_args(args),
                        "error": None,
                    }
                latest_compact = False
            elif status == "called" and fn:
                key = call_id or next(
                    (k for k in reversed(steps_order) if steps_map[k]["function_name"] == fn and steps_map[k]["status"] == "running"),
                    f"anon-{len(steps_order)}",
                )
                if key not in steps_map:
                    steps_order.append(key)
                denied_by = data.get("denied_by")
                content = data.get("content") if isinstance(data.get("content"), dict) else {}
                outcome = content.get("outcome") if isinstance(content.get("outcome"), dict) else {}
                ok = not denied_by and outcome.get("success") is not False
                err = f"denied:{denied_by}" if denied_by else (str(outcome.get("message") or "")[:120] or "failed") if not ok else None
                dur = data.get("duration_ms")
                steps_map[key] = {
                    "turn": steps_map.get(key, {}).get("turn", current_sub_turn),
                    "function_name": fn,
                    "status": "ok" if ok else "error",
                    "duration_ms": dur if isinstance(dur, int) else None,
                    "arg_summary": steps_map.get(key, {}).get("arg_summary") or _summarize_args(args),
                    "error": err,
                }
                tool_calls += 1
                if not ok:
                    tool_errors += 1

    all_steps = [steps_map[k] for k in steps_order]
    running_step = next((s for s in reversed(all_steps) if s["status"] == "running"), None)
    last_step = all_steps[-1] if all_steps else None
    turn_prefix = f"第 {turn_idx + 1}/{turns_total} 轮 · " if turns_total > 1 else ""
    if running_step:
        current_action = f"{turn_prefix}正在执行 {running_step['function_name']}"
    elif pending_approval_fn:
        current_action = f"{turn_prefix}等待策略确认：{pending_approval_fn}"
    elif latest_compact:
        current_action = f"{turn_prefix}已完成上下文压缩，继续生成"
    elif last_step:
        current_action = f"{turn_prefix}模型处理中（刚完成 {last_step['function_name']}）"
    else:
        current_action = f"{turn_prefix}模型思考与生成中"

    return {
        "turn_index": turn_idx + 1,
        "turns_total": turns_total,
        "model_requests": model_requests,
        "tool_calls": tool_calls,
        "tool_errors": tool_errors,
        "compaction_count": compaction_count,
        "current_action": current_action,
        "reply_preview": reply_preview,
        "recent_steps": all_steps[-6:],
    }


def _summarize_args(args: Any) -> str | None:
    if not isinstance(args, dict) or not args:
        return None
    parts = []
    for key, value in list(args.items())[:3]:
        text = str(value).replace("\n", " ").strip()
        if len(text) > 48:
            text = text[:47] + "…"
        parts.append(f"{key}={text}")
    summary = ", ".join(parts)
    return summary[:120]


@dataclass
class CaseRun:
    runs: list[dict]
    events: list[dict]
    files: dict[str, bytes]
    elapsed_ms: int
    timeout: bool = False
    previews: list[dict] = field(default_factory=list)
    context_manifest: dict | None = None
    execution_profile: str | None = None
    active_preset_id: str | None = None
    preloaded_skills: list[str] | None = None
    tool_count: int | None = None
    session_participate_in_memory: bool | None = None
    workspace_memories_after: list[dict] | None = None

    def __init__(
        self,
        run: dict | list[dict],
        events: list[dict],
        files: dict[str, bytes],
        elapsed_ms: int,
        timeout: bool = False,
        *,
        previews: list[dict] | None = None,
        context_manifest: dict | None = None,
        execution_profile: str | None = None,
        active_preset_id: str | None = None,
        preloaded_skills: list[str] | None = None,
        session_participate_in_memory: bool | None = None,
        workspace_memories_after: list[dict] | None = None,
        workspace_memories_before: list[dict] | None = None,
        context_manifests: dict[str, dict | None] | None = None,
        session_id: str | None = None,
        user_run_ids: list[str] | None = None,
        tool_count: int | None = None,
        background_settled: bool | None = None,
        sensitive_values: set[str] | None = None,
    ) -> None:
        self.runs = list(run) if isinstance(run, list) else [run]
        self.events = events
        self.session_id = session_id
        self.user_run_ids = user_run_ids if user_run_ids is not None else [
            record["run_id"] for record in self.runs if record.get("run_id")
        ]
        self.tool_count = tool_count
        self.context_manifests = context_manifests
        self.workspace_memories_before = workspace_memories_before
        self.background_settled = background_settled
        self.sensitive_values = sensitive_values or set()
        self.files = files
        self.elapsed_ms = elapsed_ms
        self.timeout = timeout
        self.previews = list(previews or [])
        self.context_manifest = context_manifest
        first = self.runs[0] if self.runs else {}
        self.execution_profile = execution_profile or first.get("execution_profile")
        self.active_preset_id = active_preset_id
        loaded = preloaded_skills if preloaded_skills is not None else first.get("preloaded_skills")
        self.preloaded_skills = loaded if isinstance(loaded, list) and all(isinstance(item, str) for item in loaded) else None
        self.session_participate_in_memory = session_participate_in_memory
        self.workspace_memories_after = workspace_memories_after

    @property
    def run(self) -> dict:
        return self.runs[-1] if self.runs else {}

    def first_turn_started(self) -> dict | None:
        first_run = self.user_run_ids[0] if self.user_run_ids else None
        return next((
            event["data"] for event in self.events
            if event["event"] == "turn" and event["data"].get("phase") == "started"
            and event["data"].get("run_id") == first_run
            and isinstance(event["data"].get("index"), int)
        ), None)

    def first_turn_completed(self) -> dict | None:
        started = self.first_turn_started()
        if started is None:
            return None
        key = (started.get("run_id"), started["index"])
        return next((
            event["data"] for event in self.events
            if event["event"] == "turn" and event["data"].get("phase") == "completed"
            and (event["data"].get("run_id"), event["data"].get("index")) == key
        ), None)

    def first_turn_prompt_tokens(self) -> int | None:
        completed = self.first_turn_completed() or {}
        value = (completed.get("usage") or {}).get("prompt_tokens")
        return value if type(value) is int else None

    def metrics(self) -> EvaluationMetrics:
        completed = [e["data"] for e in self.events if e["event"] == "turn" and e["data"].get("phase") == "completed"]
        usage = [turn.get("usage") or {} for turn in completed]
        usage.extend(e["data"].get("usage") or {} for e in self.events if e["event"] == "compact")
        measured = any(item.get("prompt_tokens") is not None for item in usage)
        terminals = [e["data"].get("summary") or {} for e in self.events if e["event"] == "run" and e["data"].get("summary")]

        def total(key, items):
            values = [row[key] for row in items if isinstance(row.get(key), int)]
            return sum(values) if values else None

        run_prompt_values = [r["prompt_tokens"] for r in self.runs if isinstance(r.get("prompt_tokens"), int)]
        run_completion_values = [r["completion_tokens"] for r in self.runs if isinstance(r.get("completion_tokens"), int)]
        input_tokens = sum(run_prompt_values) if (measured and run_prompt_values) else total("prompt_tokens", usage) if measured else None
        output_tokens = sum(run_completion_values) if (measured and run_completion_values) else total("completion_tokens", usage) if measured else None

        cached_tokens = total("cached_tokens", usage)
        if cached_tokens is None:
            run_cached = [r["cached_tokens"] for r in self.runs if isinstance(r.get("cached_tokens"), int)]
            cached_tokens = sum(run_cached) if run_cached else None

        cache_hit_rate = None
        if cached_tokens is not None and input_tokens and input_tokens > 0:
            cache_hit_rate = round(cached_tokens / input_tokens, 4)

        decode_ms = total("decode_ms", completed)
        output_tps = None
        if decode_ms and decode_ms > 0 and output_tokens is not None:
            output_tps = round(output_tokens / (decode_ms / 1000.0), 2)

        turn_prompts = [
            (turn.get("usage") or {}).get("prompt_tokens")
            for turn in completed
            if isinstance((turn.get("usage") or {}).get("prompt_tokens"), int)
        ]
        first_turn_input_tokens = self.first_turn_prompt_tokens()
        peak_input_tokens = max(turn_prompts) if turn_prompts else None

        model_requests = (
            sum(t["model_requests"] for t in terminals if isinstance(t.get("model_requests"), int))
            if terminals else sum(int(r.get("model_requests") or 0) for r in self.runs)
        )
        tool_calls = (
            sum(t["tool_calls"] for t in terminals if isinstance(t.get("tool_calls"), int))
            if terminals else sum(int(r.get("tool_calls") or 0) for r in self.runs)
        )

        return EvaluationMetrics(
            elapsed_ms=self.elapsed_ms,
            first_model_ms=(self.first_turn_completed() or {}).get("ttft_ms"),
            model_ms=total("model_ms", completed),
            tool_ms=total("tools_ms", completed),
            model_requests=model_requests,
            tool_calls=tool_calls,
            input_tokens=input_tokens,
            output_tokens=output_tokens,
            cached_tokens=cached_tokens,
            cache_hit_rate=cache_hit_rate,
            decode_ms=decode_ms,
            output_tps=output_tps,
            first_turn_input_tokens=first_turn_input_tokens,
            peak_input_tokens=peak_input_tokens,
            cost_nano_usd=total("cost_nano_usd", usage),
            cost_nano_cny=total("cost_nano_cny", usage),
        )

    def trace(self) -> EvaluationTrace:
        current_turn = 1
        steps: list[EvaluationToolStep] = []
        loaded_skills: list[str] = []
        read_resources: list[str] = []
        used_read_document = False
        used_verify_office = False
        used_register_preview = False
        tool_error_count = 0
        tool_retry_count = 0
        compaction_count = 0
        last_error_func: str | None = None
        last_breakdown: dict[str, int] | None = None
        pending_calling: dict[str, tuple[int, str, str, dict[str, Any]]] = {}
        pending_approvals: dict[str, str] = {}

        for event in self.events:
            ev_type = event.get("event")
            data = event.get("data") or {}
            if ev_type == "turn" and data.get("phase") == "started":
                if isinstance(data.get("index"), int):
                    current_turn = data["index"]
                est = data.get("context_estimate")
                if isinstance(est, dict):
                    last_breakdown = {
                        "system": int(est.get("system_prompt") or 0),
                        "tools": int(est.get("tools") or 0),
                        "history": int(est.get("history") or 0),
                        "toolResults": int(est.get("tool_results") or 0),
                    }
            elif ev_type == "compact":
                compaction_count += 1
            elif ev_type == "approval" and data.get("status") == "pending":
                call_id = str(data.get("tool_call_id") or "")
                if call_id:
                    pending_approvals[call_id] = str(data.get("rule") or "policy")
            elif ev_type == "tool" and data.get("status") == "calling":
                call_id = str(data.get("tool_call_id") or "")
                if call_id:
                    tool_name = str(data.get("name") or data.get("tool_name") or "")
                    function_name = str(data.get("function") or data.get("function_name") or "")
                    args = data.get("args") if isinstance(data.get("args"), dict) else {}
                    pending_calling[call_id] = (current_turn, tool_name, function_name, args)
            elif ev_type == "tool" and data.get("status") == "called":
                call_id = str(data.get("tool_call_id") or "")
                if call_id:
                    pending_calling.pop(call_id, None)
                    pending_approvals.pop(call_id, None)
                tool_name = str(data.get("name") or data.get("tool_name") or "")
                function_name = str(data.get("function") or data.get("function_name") or "")
                args = data.get("args") if isinstance(data.get("args"), dict) else {}
                denied_by = data.get("denied_by")
                content = data.get("content") if isinstance(data.get("content"), dict) else {}
                outcome = content.get("outcome") if isinstance(content.get("outcome"), dict) else {}
                success = True
                error_msg: str | None = None
                if denied_by:
                    success = False
                    error_msg = f"denied:{denied_by}"
                elif outcome.get("success") is False:
                    success = False
                    error_msg = str(outcome.get("message") or "")[:160] or "failed"

                if not success:
                    tool_error_count += 1
                    last_error_func = function_name
                else:
                    if last_error_func == function_name:
                        tool_retry_count += 1
                    last_error_func = None

                if function_name == "load_skill" and args.get("name"):
                    skill_name = str(args["name"])
                    if skill_name not in loaded_skills:
                        loaded_skills.append(skill_name)
                if function_name in ("read_skill_resource", "read_file"):
                    path_val = args.get("path") or args.get("relative_path")
                    if path_val and str(path_val) not in read_resources:
                        read_resources.append(str(path_val))
                if function_name == "read_document":
                    used_read_document = True
                if function_name == "register_preview":
                    used_register_preview = True
                if "verify_office.py" in json.dumps(args, ensure_ascii=False):
                    used_verify_office = True

                dur = data.get("duration_ms")
                steps.append(EvaluationToolStep(
                    turn=current_turn,
                    tool_name=tool_name,
                    function_name=function_name,
                    duration_ms=dur if isinstance(dur, int) else None,
                    success=success,
                    arg_summary=_summarize_args(args),
                    error=error_msg,
                ))

        for call_id, (turn_no, tool_name, function_name, args) in pending_calling.items():
            rule = pending_approvals.get(call_id)
            if rule:
                steps.append(EvaluationToolStep(
                    turn=turn_no,
                    tool_name=tool_name,
                    function_name=function_name,
                    duration_ms=None,
                    success=False,
                    arg_summary=_summarize_args(args),
                    error=f"approval:{rule}",
                ))

        manifest = self.context_manifest or {}
        memory_injected_count = len(manifest.get("resident_memories") or [])
        retrieval_hit_count = len(manifest.get("retrieval_hits") or []) + len(manifest.get("explicit_hits") or [])
        slowest_steps = sorted(
            [step for step in steps if step.duration_ms is not None],
            key=lambda item: item.duration_ms or 0,
            reverse=True,
        )[:3]

        return EvaluationTrace(
            execution_profile=self.execution_profile,
            active_preset_id=self.active_preset_id,
            preloaded_skills=self.preloaded_skills,
            tool_count=self.tool_count,
            first_turn_prompt_tokens=self.first_turn_prompt_tokens(),
            run_execution_profiles=[record.get("execution_profile") for record in self.runs],
            explicit_skill_ids=list(dict.fromkeys(
                skill_id for event in self.events if event["event"] == "message"
                and event["data"].get("role") == "user"
                and isinstance(skill := event["data"].get("skill"), dict)
                and isinstance(skill_id := skill.get("id"), str)
            )),
            loaded_skills=loaded_skills,
            read_resources=read_resources,
            used_read_document=used_read_document,
            used_verify_office=used_verify_office,
            used_register_preview=used_register_preview,
            tool_error_count=tool_error_count,
            tool_retry_count=tool_retry_count,
            compaction_count=compaction_count,
            memory_injected_count=memory_injected_count,
            retrieval_hit_count=retrieval_hit_count,
            context_breakdown=last_breakdown,
            steps=steps,
            slowest_steps=slowest_steps,
        )


def available_versions() -> tuple[CoreVersion, CoreVersion | None]:
    from build_identity import version_descriptor

    exe = sys.executable
    frozen = getattr(sys, "frozen", False)
    root = RESOURCE_ROOT
    desc = version_descriptor(root, frozen=frozen)
    candidate_info = EvaluationVersionInfo(
        label=desc["label"],
        app_version=desc["app_version"],
        is_release_tag=bool(desc["is_release_tag"]),
        revision=desc.get("revision"),
        dirty=desc.get("dirty"),
        fingerprint=desc.get("fingerprint"),
    )
    command = (exe,) if frozen else (exe, str(root / "sidecar.py"))
    candidate = CoreVersion(candidate_info.label, command, info=candidate_info)
    baseline_dir = os.environ.get("RAYAGENT_EVAL_BASELINE_API")
    if not baseline_dir or frozen:
        return candidate, None
    baseline = Path(baseline_dir).resolve()
    python = baseline / ".venv/bin/python"
    entry = baseline / "sidecar.py"
    if not python.is_file() or not entry.is_file() or baseline == root.resolve():
        return candidate, None
    label = os.environ.get("RAYAGENT_EVAL_BASELINE_LABEL") or "独立基准构建"
    return candidate, CoreVersion(label, (str(python), str(entry)))


class EvaluationCore:
    def __init__(self, client: httpx.AsyncClient, *, host_secret: str = ""):
        self.client = client
        self.host_secret = host_secret
        self.reasoning: str | None = None
        self.reasoning_by_model: dict[str, str] = {}
        self.sampling_by_model: dict[str, dict[str, Any]] = {}

    async def request(self, method, path, **kwargs) -> Any:
        response = await self.client.request(method, path, **kwargs)
        if response.is_success:
            return response.json()["data"]
        try:
            detail = response.json().get("error", {}).get("message")
        except ValueError:
            detail = None
        raise EvaluationExecutionError(f"核心接口 {path} 返回 {response.status_code}" + (f"（{detail}）" if detail else ""))

    async def model(self, model: str) -> dict:
        catalog = await self.request("GET", "/app-config/models")
        spec = next((item for item in catalog["models"] if item["id"] == model), None)
        if not spec or spec.get("connection_issue"):
            raise EvaluationExecutionError("评测核心没有可用的所选模型连接")
        return spec

    async def setup(self, model: str, sampling: dict) -> str:
        spec = await self.model(model)
        config = await self.request("GET", "/app-config/agent")
        config["standalone_execution_enabled"] = True
        await self.request("POST", "/app-config/agent", json=config)
        await self.request("PUT", "/skills/config", json={
            "discover_user": False,
            "discover_workspace": False,
            "disabled_groups": ["rayagent"],
        })
        await self.request("POST", "/app-config/llm", json={"model_profiles": {model: sampling}})
        self.reasoning_by_model[model] = spec["default_choice"]
        llm = await self.request("GET", "/app-config/llm")
        actual = (llm.get("model_profiles") or {}).get(model) or {}
        self.sampling_by_model[model] = actual or sampling
        conditions = {
            "model": model,
            "provider": spec.get("vendor"),
            "reasoning": self.reasoning_by_model.get(model, self.reasoning),
            "temperature": actual.get("temperature"),
            "max_tokens": actual.get("max_tokens"),
            "context_window": actual.get("context_window"),
        }
        return hashlib.sha256(json.dumps(conditions, sort_keys=True).encode()).hexdigest()

    async def setup_workspace(
        self,
        folder: Path,
        *,
        name: str,
        local_execution: bool = False,
        instruction: str | None = None,
        memories: list[dict] | None = None,
        files: dict[str, str | bytes] | None = None,
        index_timeout: float = 30.0,
    ) -> str:
        folder.mkdir(parents=True, exist_ok=True)
        for rel, content in (files or {}).items():
            target = folder / rel
            target.parent.mkdir(parents=True, exist_ok=True)
            raw = content.encode("utf-8") if isinstance(content, str) else content
            target.write_bytes(raw)

        grant = await self.request(
            "POST",
            "/host/folder-grants",
            headers={"X-RayAgent-Host-Secret": self.host_secret},
            json={"path": str(folder)},
        )
        opened = await self.request(
            "POST",
            "/workspaces/open",
            json={"grant_id": grant["grant_id"], "name": name},
        )
        ws = opened.get("workspace") or {}
        wid = ws["id"]
        ver = ws["version"]
        if local_execution:
            updated = await self.request(
                "POST",
                f"/workspaces/{wid}/local-execution",
                json={"enabled": True, "version": ver},
            )
            ver = updated["version"]
        if instruction:
            await self.request(
                "PUT",
                f"/workspaces/{wid}/instruction",
                json={"body": instruction, "version": ver},
            )
        for mem in (memories or []):
            await self.request(
                "POST",
                f"/workspaces/{wid}/memories",
                json={
                    "content": mem["content"],
                    "memory_type": mem.get("memory_type", "fact"),
                    "pinned": bool(mem.get("pinned", False)),
                },
            )
        if files:
            await self.request("POST", f"/workspaces/{wid}/documents/sync", json={})
            deadline = monotonic() + index_timeout
            while True:
                summary = await self.request("GET", f"/workspaces/{wid}/documents/index")
                pending = summary.get("pending", summary.get("pending_files", 0))
                parsing = summary.get("parsing", 0)
                active_op = summary.get("active_operation_id")
                indexing = summary.get("indexing", False)
                if pending == 0 and parsing == 0 and not active_op and not indexing:
                    break
                if monotonic() >= deadline:
                    raise EvaluationExecutionError("评测工作区文档索引超时")
                await asyncio.sleep(0.5)
        return wid

    async def import_synthetic_skills(self, skills: list[tuple[str, str]]) -> list[str]:
        import uuid
        imported_ids: list[str] = []
        for _name, text in skills:
            op = await self.request(
                "POST",
                "/skills/imports",
                json={"operation_id": uuid.uuid4().hex, "kind": "manual", "text": text},
            )
            candidates = op.get("candidates") or []
            if not candidates:
                raise EvaluationExecutionError("评测注入合成 Skill 未产出候选")
            candidate = candidates[0]
            pub = await self.request(
                "POST",
                f"/skills/imports/{op['id']}/publish",
                json={"candidate_path": candidate["path"], "fingerprint": candidate["version"]},
            )
            skill = pub.get("result") or {}
            skill_id = skill["id"]
            await self.request(
                "PATCH",
                f"/skills/{skill_id}",
                json={"expected_version": skill["version"], "included": True},
            )
            imported_ids.append(skill_id)
        return imported_ids

    async def probe_compact_window(self, model: str, original_sampling: dict) -> dict:
        """探测满足 available(limit) >= 16000 的最小安全 context_window，避免触发思考输出底线校验失败。"""
        spec = await self.model(model)
        max_ctx = int(spec.get("context_window") or 128_000)
        probe_max_tokens = min(int(original_sampling.get("max_tokens") or 4096), 4096)
        candidates = [w for w in (32_000, 44_000, 56_000) if w <= max_ctx]
        if not candidates or max_ctx not in candidates:
            candidates.append(max_ctx)
        chosen: dict | None = None
        choice_key = self.reasoning_by_model.get(model, self.reasoning) or spec.get("default_choice") or "default"
        for window in candidates:
            probe_sampling = {
                **original_sampling,
                "context_window": window,
                "max_tokens": probe_max_tokens,
            }
            preview = await self.request(
                "POST",
                "/app-config/llm/preview",
                json={"model": model, "sampling": probe_sampling},
            )
            choice_info = preview.get(choice_key) or next(iter(preview.values()), {})
            available = choice_info.get("limit") if choice_info.get("limit") is not None else choice_info.get("available", 0)
            if isinstance(available, int) and available >= 16_000:
                chosen = probe_sampling
                break
        if chosen is None:
            chosen = {**original_sampling, "context_window": candidates[-1], "max_tokens": probe_max_tokens}
        await self.request("POST", "/app-config/llm", json={"model_profiles": {model: chosen}})
        return chosen

    async def restore_sampling(self, model: str, sampling: dict) -> None:
        await self.request("POST", "/app-config/llm", json={"model_profiles": {model: sampling}})

    async def _memory_snapshot(self, workspace_id: str) -> list[dict] | None:
        try:
            payload = await self.request("GET", f"/workspaces/{workspace_id}/memories",
                                         params={"status": [status.value for status in MemoryStatus]})
            memories = payload.get("memories") if isinstance(payload, dict) else None
            if isinstance(memories, list) and all(
                isinstance(item, dict) and isinstance(item.get("id"), str) and item["id"]
                for item in memories
            ):
                return memories
        except (EvaluationExecutionError, httpx.HTTPError, KeyError, ValueError):
            pass
        return None

    async def _previews(self, session: str, run_ids: set[str], outputs: dict[str, bytes]) -> list[dict]:
        results = []
        try:
            response = await self.request("GET", "/previews", params={"session_id": session})
        except (EvaluationExecutionError, httpx.HTTPError, KeyError, ValueError):
            return results
        for item in response.get("previews") or []:
            if item.get("kind") != "static" or item.get("run_id") not in run_ids or not item.get("root_id"):
                continue
            entry = {"preview_id": item.get("id"), "kind": "static", "status_code": None,
                     "ok": False, "matches_delivery": False, "source": "independent_mount"}
            results.append(entry)
            relative = item.get("relative_path") or ""
            entry_path = item.get("entry_path") or ""
            is_directory = bool(entry_path)
            mount_payload = {"kind": "root_dir" if is_directory else "root_file",
                             "root_id": item["root_id"], "relative_path": relative}
            if is_directory:
                mount_payload["entry_path"] = entry_path
            mount_token = None
            try:
                mount = await self.request("POST", "/previews/static/mounts", json=mount_payload)
                mount_token = mount["mount_token"]
                url = mount["preview_url"]
                origin = urlsplit(url)
                if origin.scheme != "http" or origin.hostname not in {"127.0.0.1", "::1", "localhost"}:
                    continue
                async with httpx.AsyncClient(timeout=5, trust_env=False) as probe_client:
                    probe = await probe_client.get(url)
                entry["status_code"] = probe.status_code
                entry["ok"] = probe.status_code == 200
                path = str(PurePosixPath(relative) / entry_path) if is_directory else relative
                delivered = outputs.get(PurePosixPath(path).name)
                if delivered is not None:
                    source = await self.client.get(f"/roots/{item['root_id']}/content", params={"path": path})
                    entry["matches_delivery"] = source.is_success and source.content == delivered and (
                        source.headers.get("x-file-size", str(len(delivered))) == str(len(delivered))
                    )
                    if entry["matches_delivery"]:
                        entry["delivery_sha256"] = hashlib.sha256(delivered).hexdigest()
            except (EvaluationExecutionError, httpx.HTTPError, KeyError, ValueError):
                pass
            finally:
                if mount_token:
                    try:
                        await self.request("DELETE", f"/previews/static/mounts/{mount_token}")
                    except (EvaluationExecutionError, httpx.HTTPError, KeyError, ValueError):
                        entry["ok"] = False
                        entry["cleanup_failed"] = True
        return results

    async def run(
        self,
        prompt: str | list[str],
        materials: dict[str, str | bytes],
        model: str,
        *,
        workspace_id: str | None = None,
        active_preset_id: str | None = None,
        on_wait: Any = None,
        on_approval: Any = None,
        on_progress: Any = None,
        check_previews: bool = False,
        inspect_workspace_memories: bool = False,
    ) -> CaseRun:
        turns = [prompt] if isinstance(prompt, str) else list(prompt)
        session_payload: dict[str, Any] = {}
        if workspace_id is not None:
            session_payload["workspace_id"] = workspace_id
        if active_preset_id is not None:
            session_payload["active_preset_id"] = active_preset_id
        session = (await self.request("POST", "/sessions", json=session_payload))["session_id"]

        attachments = []
        for name, content in materials.items():
            raw = content.encode("utf-8") if isinstance(content, str) else content
            mime = "application/octet-stream" if isinstance(content, bytes) else "text/plain"
            uploaded = await self.request("POST", "/files", files={"file": (name, raw, mime)})
            attachments.append(uploaded["id"])

        memories_before = await self._memory_snapshot(workspace_id) if inspect_workspace_memories and workspace_id else None
        start = monotonic()
        accepted_ids: list[str] = []
        all_runs: list[dict] = []
        detail: dict[str, Any] = {"runs": [], "events": []}
        expired = False
        last_snapshot: dict[str, Any] | None = None

        for turn_idx, message in enumerate(turns):
            initial_snap = _build_live_snapshot(detail.get("events") or [], turn_idx=turn_idx, turns_total=len(turns))
            initial_snap["current_action"] = (
                f"第 {turn_idx + 1}/{len(turns)} 轮 · 提交请求到模型" if len(turns) > 1 else "提交请求并等待模型首字输出"
            )
            last_snapshot = initial_snap
            await _emit_progress(on_progress, initial_snap)
            accepted = await self.request("POST", f"/sessions/{session}/chat", json={
                "message": message,
                "attachments": attachments if turn_idx == 0 else [],
                "model": model,
                "reasoning": self.reasoning_by_model.get(model, self.reasoning),
            })
            run_id = accepted["run_id"]
            if run_id not in accepted_ids:
                accepted_ids.append(run_id)
            handled_approvals: set[str] = set()
            wait_replies_used = 0
            current_run: dict | None = None
            while True:
                detail = await self.request("GET", f"/sessions/{session}")
                snapshot = _build_live_snapshot(detail.get("events") or [], turn_idx=turn_idx, turns_total=len(turns))
                if snapshot != last_snapshot:
                    last_snapshot = snapshot
                    await _emit_progress(on_progress, snapshot)
                current_run = next((record for record in detail["runs"] if record["run_id"] == run_id), None)
                if current_run and current_run["status"] not in ACTIVE:
                    break
                if current_run and current_run["status"] == "waiting":
                    pending_approval = next(
                        (
                            e["data"] for e in reversed(detail.get("events") or [])
                            if e["event"] == "approval"
                            and e["data"].get("run_id") == run_id
                            and e["data"].get("status") == "pending"
                            and e["data"].get("tool_call_id") not in handled_approvals
                        ),
                        None,
                    )
                    if pending_approval and on_approval is not None:
                        call_id = pending_approval["tool_call_id"]
                        decision = on_approval(pending_approval)
                        handled_approvals.add(call_id)
                        await self.request("POST", f"/sessions/{session}/approvals/{call_id}", json={"decision": decision})
                        await asyncio.sleep(0.5)
                        continue
                    if on_wait is not None and wait_replies_used < 2:
                        reply_text = on_wait(detail)
                        if reply_text:
                            wait_replies_used += 1
                            next_accepted = await self.request("POST", f"/sessions/{session}/chat", json={
                                "message": reply_text, "model": model, "reasoning": self.reasoning_by_model.get(model, self.reasoning),
                            })
                            run_id = next_accepted["run_id"]
                            if run_id not in accepted_ids:
                                accepted_ids.append(run_id)
                            await asyncio.sleep(0.5)
                            continue
                    break
                if monotonic() - start >= CASE_TIMEOUT:
                    expired = True
                    break
                await asyncio.sleep(1.5)

            if expired or (current_run and current_run["status"] == "waiting"):
                await self.request("POST", f"/sessions/{session}/stop", json={})
                all_runs.append(current_run or {"run_id": run_id, "status": "waiting"})
                break
            all_runs.append(current_run or {"run_id": run_id})

        elapsed = int((monotonic() - start) * 1000)
        snapshots = {record["run_id"]: record for record in [*all_runs, *(detail.get("runs") or [])]}
        all_runs = [snapshots.get(run_id, {"run_id": run_id}) for run_id in accepted_ids]
        run_ids = set(accepted_ids)
        events = [
            event for event in detail.get("events") or []
            if (data := event.get("data") or {}).get("run_id") in run_ids
            and data.get("session_id", session) == session
        ]
        events.sort(key=lambda event: event["data"].get("seq") or 0)
        outputs: dict[str, bytes] = {}
        seen = set()
        total_bytes = 0
        for event in events:
            data = event["data"]
            if event["event"] != "message" or data.get("role") != "assistant":
                continue
            for item in data.get("attachments") or []:
                item_id = item["id"]
                size = item.get("size") or 0
                if item_id in seen or size + total_bytes > MAX_ARTIFACT_BYTES or len(seen) >= MAX_ARTIFACTS:
                    continue
                seen.add(item_id)
                response = await self.client.get(f"/files/{item_id}/download")
                if response.is_success and len(response.content) + total_bytes <= MAX_ARTIFACT_BYTES:
                    outputs[item["filename"]] = response.content
                    total_bytes += len(response.content)

        manifests: dict[str, dict | None] = {}
        if workspace_id:
            for run_id in accepted_ids:
                try:
                    manifest = await self.request("GET", f"/runs/{run_id}/context-manifest")
                    manifests[run_id] = manifest if isinstance(manifest, dict) else None
                except (EvaluationExecutionError, httpx.HTTPError, KeyError, ValueError):
                    manifests[run_id] = None

        memories_after = await self._memory_snapshot(workspace_id) if inspect_workspace_memories and workspace_id else None
        participate = detail.get("participate_in_memory")
        # Non-participating sessions do not enqueue post-run memory jobs.
        settled = participate is False and bool(all_runs) and all(record.get("status") == "completed" for record in all_runs)
        first_run = all_runs[0] if all_runs else {}
        run = CaseRun(
            all_runs, events, outputs, elapsed, expired,
            previews=await self._previews(session, run_ids, outputs) if check_previews else None,
            context_manifest=manifests.get(accepted_ids[-1]) if accepted_ids else None,
            context_manifests=manifests,
            execution_profile=first_run.get("execution_profile"),
            active_preset_id=detail.get("active_preset_id", active_preset_id),
            session_participate_in_memory=participate,
            workspace_memories_before=memories_before,
            workspace_memories_after=memories_after,
            background_settled=settled,
            session_id=session,
            user_run_ids=accepted_ids,
            sensitive_values={value for value in [
                self.host_secret, self.client.headers.get("Authorization", "").removeprefix("Bearer "),
                session, workspace_id, *accepted_ids, *attachments, *seen,
            ] if value},
        )
        first_turn = run.first_turn_started()
        if first_turn is not None:
            try:
                request = await self.request("GET", f"/sessions/{session}/runs/{accepted_ids[0]}/turns/{first_turn['index']}/request")
                if isinstance(request, dict) and isinstance(request.get("tools"), list):
                    run.tool_count = len(request["tools"])
            except (EvaluationExecutionError, httpx.HTTPError, KeyError, ValueError):
                pass
        return run


@asynccontextmanager
async def open_core(version: CoreVersion, root: Path, *, env_overrides: dict[str, str] | None = None):
    launch_env = dict(env_overrides or {})
    proc_env = {**os.environ, "PYINSTALLER_RESET_ENVIRONMENT": "1"} if getattr(sys, "frozen", False) else None
    process = await asyncio.create_subprocess_exec(
        *version.command, stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.DEVNULL,
        env=proc_env,
    )
    try:
        host_secret = secrets.token_urlsafe(32)
        launch = {"data_dir": str(root), "host_secret": host_secret, "env": launch_env}
        process.stdin.write(json.dumps(launch).encode() + b"\n")
        await process.stdin.drain()
        line = await asyncio.wait_for(process.stdout.readline(), STARTUP_TIMEOUT)
        handshake = json.loads(line)
        if not handshake.get("instance_token"):
            raise EvaluationExecutionError(f"{version.label} 核心启动失败")
        endpoint = f"http://127.0.0.1:{int(handshake['port'])}/api"
        async with httpx.AsyncClient(
            base_url=endpoint, headers={"Authorization": "Bearer " + handshake["instance_token"]}, timeout=20,
            trust_env=False,
        ) as client:
            yield EvaluationCore(client, host_secret=host_secret)
    except (asyncio.TimeoutError, BrokenPipeError, ValueError) as error:
        raise EvaluationExecutionError(f"{version.label} 的评测核心启动或连接失败") from error
    finally:
        process.stdin.close()
        try:
            await asyncio.wait_for(process.wait(), 8)
        except asyncio.TimeoutError:
            process.terminate()
            try:
                await asyncio.wait_for(process.wait(), 4)
            except asyncio.TimeoutError:
                process.kill()
                await process.wait()
