"""命令行跑批入口：统一驱动 EvaluationService 与 suite-v2，绝不触碰主业务 SQLite。

示例：
    uv run --locked python -m scripts.eval --list
    uv run --locked python -m scripts.eval --suite smoke --model deepseek-chat
"""
from __future__ import annotations

import argparse
import asyncio
import json
import sys
from pathlib import Path
from uuid import UUID, uuid4

import httpx

from app.application.services.evaluation_cases import CASES, GROUPS, SUITE_VERSION
from app.domain.models.evaluation import EvaluationBatch, EvaluationDelta, EvaluationPatch, EvaluationStart
from app.domain.models.model_catalog import active_models, configured_sampling, connection_issue
from app.infrastructure.external.llm.model_connections import load_model_connections
from core.paths import DataRootMissing, data_root


def _default_eval_root() -> Path:
    try:
        return data_root().root / "evaluation"
    except DataRootMissing:
        if sys.platform == "darwin":
            return Path.home() / "Library/Application Support/com.rayagent.desktop/core/evaluation"
        return Path.home() / ".local/share/rayagent/core/evaluation"


def resolve_cli_cases(suite: str | None, cases_arg: str | None) -> list[str]:
    if cases_arg:
        ids = [c.strip() for c in cases_arg.split(",") if c.strip()]
        unknown = [c for c in ids if c not in CASES]
        if unknown:
            raise ValueError(f"存在未知用例：{unknown}；可选 {list(CASES)}")
        return ids
    if suite == "smoke":
        return [cid for cid, case in CASES.items() if case.info.smoke]
    return list(CASES)


def render_delta(delta: EvaluationDelta) -> tuple[str, str, str]:
    return (
        f"{delta.first_prompt_ratio:.2f}×" if delta.first_prompt_ratio is not None else "—",
        f"{delta.elapsed_delta_ms:+d}" if delta.elapsed_delta_ms is not None else "—",
        f"{delta.score_delta:+.2f}" if delta.score_delta is not None else "—",
    )


def render_batch_markdown(batch: EvaluationBatch) -> str:
    cand_label = batch.candidate_info.label if batch.candidate_info else batch.candidate
    base_label = batch.baseline
    lines = [
        f"# RayAgent 评测报告 · {batch.name or cand_label}",
        "",
        f"- 批次 ID：`{batch.id}`",
        f"- 套件版本：`{batch.suite_version}`",
        f"- 模式：`{batch.mode}`" + (f" · `{batch.ablation_mode}`" if batch.ablation_mode else ""),
        f"- 候选版本：`{cand_label}`" + (f" vs 基准 `{base_label}`" if base_label else ""),
        f"- 模型：`{batch.model}`" + (f" vs `{batch.baseline_model}`" if batch.baseline_model else ""),
        f"- 状态：`{batch.state}` · 每题重复 {batch.repeats} 次",
        "",
        "| 用例 | 侧 | 轮次 | 结果 | 耗时(ms) | 输入 Token | 缓存命中率 |",
        "|---|---|---|---|---:|---:|---:|",
    ]
    for r in batch.results:
        elapsed_ms = r.metrics.elapsed_ms if r.metrics else "—"
        in_tok = r.metrics.input_tokens if r.metrics and r.metrics.input_tokens is not None else "—"
        hit = f"{r.metrics.cache_hit_rate * 100:.1f}%" if r.metrics and r.metrics.cache_hit_rate is not None else "—"
        lines.append(f"| {r.case_id} | {r.side} | {r.repetition} | {r.outcome} | {elapsed_ms} | {in_tok} | {hit} |")
    if batch.total_delta:
        lines.extend(["", "## 当前侧相对裸基线",
                      "| 用例 | 重复 | 首轮输入倍数 | 耗时差(ms) | L1 分差 |",
                      "|---|---|---:|---:|---:|"])
        for delta in batch.pair_deltas:
            lines.append(f"| {delta.case_id} | {delta.repetition} | " + " | ".join(render_delta(delta)) + " |")
        lines.append("| 合计 | — | " + " | ".join(render_delta(batch.total_delta)) + " |")
        for result in batch.results:
            lines.extend(f"- {result.case_id} · {result.side} · 第 {result.repetition} 次 · {warning}"
                         for warning in result.condition_warnings)
    if batch.condition_warnings:
        lines.extend(["", "## 条件差异提示", *[f"- {w}" for w in batch.condition_warnings]])
    return "\n".join(lines) + "\n"


def print_case_catalog() -> None:
    print(f"Suite: {SUITE_VERSION} ({len(CASES)} cases)")
    group_map = {g.id: g for g in GROUPS}
    for group in sorted(GROUPS, key=lambda g: g.order):
        print(f"\n[{group.id}] {group.title} — {group.description}")
        for cid, case in CASES.items():
            if case.info.group != group.id:
                continue
            smoke = "★ Smoke" if case.info.smoke else "       "
            preset = case.info.preset_id or "free"
            print(f"  {smoke}  {cid:<20}  {case.info.title}  ({preset})")
    _ = group_map


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(prog="python -m scripts.eval", description="RayAgent 统一评测跑批 CLI")
    parser.add_argument("--list", action="store_true", help="列出 5 组 14 题 suite-v2 用例与 Smoke 标记")
    parser.add_argument("--suite", choices=["smoke", "full"], default="smoke", help="预设用例集：smoke (4题) 或 full (14题)")
    parser.add_argument("--cases", default=None, help="逗号分隔的用例 ID（覆盖 --suite）")
    parser.add_argument("--model", default=None, help="候选模型 ID")
    parser.add_argument("--mode", choices=["single", "saved_version", "git_tag", "models", "preset_ablation", "bare"], default="single")
    parser.add_argument("--ablation-mode", choices=["preset_body_only"], help="仅用于 preset_ablation，基准侧屏蔽预设正文")
    parser.add_argument("--baseline-version", default=None, help="saved_version 模式的基线批次 UUID")
    parser.add_argument("--baseline-tag", default=None, help="git_tag 模式的历史版本 Tag（如 v0.0.1）")
    parser.add_argument("--compare-model", default=None, help="models 模式的基准模型 ID")
    parser.add_argument("--judge-model", default=None, help="可选 LLM-as-Judge 模型 ID")
    parser.add_argument("--repeats", type=int, default=1, help="每题重复次数 (1-3)")
    parser.add_argument("--name", default=None, help="自定义批次名称")
    parser.add_argument("--pin", action="store_true", help="完成后置顶为命名基线")
    parser.add_argument("--export-md", type=Path, default=None, help="导出 Markdown 报告路径")
    parser.add_argument("--data-root", type=Path, default=None, help="评测存储根目录（默认为 <data_root>/evaluation，不打开主库 SQLite）")
    parser.add_argument("--api-url", default=None, help="可选：直连已运行的核心 /api 地址")
    parser.add_argument("--token", default=None, help="配合 --api-url 使用的实例令牌")
    args = parser.parse_args(argv)
    if args.ablation_mode and args.mode != "preset_ablation":
        parser.error("--ablation-mode 需要 --mode preset_ablation")
    if args.mode == "bare" and any((args.compare_model, args.baseline_version, args.baseline_tag)):
        parser.error("--mode bare 使用同模型裸基线")
    return args


async def _local_sampling(model: str) -> dict:
    from app.domain.models.app_config import LLMConfig
    conn = load_model_connections()
    llm = LLMConfig(
        model_endpoints=conn.model_endpoints,
        connections=conn.source,
        resolved_endpoints=conn.endpoints,
        custom_models=conn.custom_models,
    )
    entry = next((item for item in active_models(llm) if item.id == model), None)
    if entry is None or connection_issue(llm, model):
        raise ValueError(f"模型 {model!r} 在用户配置文件中不可用或缺少连接配置")
    return configured_sampling(llm, model).model_dump(mode="json")


async def _run_via_api(args: argparse.Namespace, req: EvaluationStart) -> EvaluationBatch:
    headers = {"Authorization": f"Bearer {args.token}"} if args.token else {}
    async with httpx.AsyncClient(base_url=args.api_url.rstrip("/"), headers=headers, timeout=30, trust_env=False) as client:
        resp = await client.post("/evaluation", json=req.model_dump(mode="json"))
        resp.raise_for_status()
        batch = EvaluationBatch.model_validate(resp.json()["data"])
        while batch.state == "running":
            await asyncio.sleep(2.0)
            poll = await client.get(f"/evaluation/{batch.id}")
            poll.raise_for_status()
            batch = EvaluationBatch.model_validate(poll.json()["data"])
        if args.pin:
            patched = await client.patch(f"/evaluation/{batch.id}", json={"pinned_baseline": True})
            patched.raise_for_status()
            batch = EvaluationBatch.model_validate(patched.json()["data"])
        return batch


async def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    if args.list:
        print_case_catalog()
        return 0

    try:
        cases = resolve_cli_cases(args.suite, args.cases)
    except ValueError as exc:
        print(str(exc), file=sys.stderr)
        return 2

    if not args.model:
        print("启动评测需要指定 --model <模型ID>", file=sys.stderr)
        return 2

    ref_uuid = UUID(args.baseline_version) if args.baseline_version else None
    req = EvaluationStart(
        mode=args.mode,
        ablation_mode=args.ablation_mode,
        model=args.model,
        baseline_model=args.compare_model,
        cases=cases,
        repeats=args.repeats,
        request_id=uuid4(),
        reference_id=ref_uuid,
        baseline_tag=args.baseline_tag,
        judge_model=args.judge_model,
        name=args.name,
    )

    if args.api_url:
        batch = await _run_via_api(args, req)
    else:
        from app.application.services.evaluation_service import EvaluationService
        eval_root = args.data_root or _default_eval_root()
        svc = EvaluationService(eval_root, save_artifact=None, get_sampling=_local_sampling)
        batch = svc.start(req)
        if svc.task is not None:
            await svc.task
        batch = svc.get(batch.id)
        if args.pin:
            batch = svc.patch(batch.id, EvaluationPatch(pinned_baseline=True))

    print(f"评测完成：{batch.id} · 状态={batch.state} · 结果数={len(batch.results)}")
    if batch.total_delta:
        print("当前侧相对裸基线 · 首轮输入倍数 / 耗时差(ms) / L1 分差")
        for delta in batch.pair_deltas:
            print(f"{delta.case_id} #{delta.repetition} · " + " / ".join(render_delta(delta)))
        print("合计 · " + " / ".join(render_delta(batch.total_delta)))
    if args.export_md:
        args.export_md.parent.mkdir(parents=True, exist_ok=True)
        args.export_md.write_text(render_batch_markdown(batch), encoding="utf-8")
        print(f"已导出报告：{args.export_md}")
    return 0 if batch.state == "completed" else 1


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
