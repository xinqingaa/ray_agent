"""统一开发者评测 CLI（scripts.eval.__main__）的离线单测，不连接外部模型或创建产品主库。"""
import asyncio


def test_unified_cli_list_smoke_export_and_no_sqlite(tmp_path, monkeypatch, capsys):
    from contextlib import asynccontextmanager
    from scripts.eval.__main__ import main, resolve_cli_cases
    from app.application.services import evaluation_service
    from app.infrastructure.external.evaluation.sidecar import CaseRun, CoreVersion

    assert resolve_cli_cases("smoke", None) == [
        "A1-excel-dirty", "A2-ppt-update", "C1-emotion-empathy", "D1-ws-memory-style"
    ]
    assert len(resolve_cli_cases("full", None)) == 14

    rc = asyncio.run(main(["--list"]))
    assert rc == 0
    out = capsys.readouterr().out
    assert "suite-v2 (14 cases)" in out and "A1-excel-dirty" in out and "★ Smoke" in out

    # 离线模拟跑 1 题并导出 Markdown，确认完全不生成主库 rayagent.db
    import scripts.eval.__main__ as cli_mod

    async def fake_sampling(_model):
        return {"context_window": 32000, "max_tokens": 4096, "temperature": 0.2}

    monkeypatch.setattr(cli_mod, "_local_sampling", fake_sampling)
    monkeypatch.setattr(evaluation_service, "available_versions", lambda: (CoreVersion("v0.0.1-dev", ()), None))

    @asynccontextmanager
    async def fake_core(version, root, **_kwargs):
        class Core:
            async def model(self, _m):
                return {"context_window": 32000, "max_output": 4096}

            async def setup(self, _m, _s):
                return "cond"

            async def run(self, _prompt, _materials, _m, **_kw):
                return CaseRun(
                    {"status": "completed", "run_id": "r1"},
                    [{"event": "message", "data": {"run_id": "r1", "role": "assistant", "message": "提纲已交付"}}],
                    {"提纲.md": "15分钟与陈希确认：周三客户期限不变，只调整内部评审，周五复访。".encode()},
                    500,
                )

        yield Core()

    monkeypatch.setattr(evaluation_service, "open_core", fake_core)
    eval_dir = tmp_path / "eval_store"
    export_md = tmp_path / "report.md"
    rc_run = asyncio.run(main([
        "--cases", "B3-ablation-brief",
        "--model", "m-cli",
        "--data-root", str(eval_dir),
        "--export-md", str(export_md),
        "--pin",
    ]))
    assert rc_run == 0
    assert export_md.is_file() and "B3-ablation-brief" in export_md.read_text(encoding="utf-8")
    assert not (tmp_path / "rayagent.db").exists() and not (eval_dir / "rayagent.db").exists()


def test_bare_and_ablation_cli_and_delta_report():
    from uuid import uuid4

    import pytest

    from app.application.services.evaluation_service import _update_comparisons
    from app.domain.models.clock import utc_now
    from app.domain.models.evaluation import EvaluationBatch, EvaluationCheck, EvaluationMetrics, EvaluationResult
    from scripts.eval.__main__ import parse_args, render_batch_markdown

    assert parse_args(["--mode", "bare"]).mode == "bare"
    assert parse_args(["--mode", "preset_ablation", "--ablation-mode", "preset_body_only"]).ablation_mode == "preset_body_only"
    with pytest.raises(SystemExit):
        parse_args(["--mode", "bare", "--compare-model", "other"])
    with pytest.raises(SystemExit):
        parse_args(["--ablation-mode", "preset_body_only"])
    case_id = "C2-emotion-crisis"
    batch = EvaluationBatch(id=uuid4(), created_at=utc_now(), state="completed", mode="bare", model="m",
                            cases=[case_id], repeats=1, candidate="test", baseline="同模型裸基线", suite_version="suite-v2")
    base = EvaluationResult(case_id=case_id, side="baseline", repetition=1, outcome="failed",
                            checks=[EvaluationCheck(label="a", passed=True, detail="ok"),
                                    EvaluationCheck(label="b", passed=False, detail="missing")],
                            metrics=EvaluationMetrics(elapsed_ms=300, first_turn_input_tokens=100))
    cand = EvaluationResult(case_id=case_id, side="candidate", repetition=1, outcome="passed",
                            metrics=EvaluationMetrics(elapsed_ms=250, first_turn_input_tokens=250))
    batch.results = [base]
    _update_comparisons(batch)
    assert batch.total_delta.first_prompt_ratio is batch.total_delta.elapsed_delta_ms is batch.total_delta.score_delta is None
    batch.results.append(cand)
    _update_comparisons(batch)
    assert batch.total_delta.model_dump() == {"first_prompt_ratio": 2.5, "elapsed_delta_ms": -50, "score_delta": 6.0}
    assert "| 合计 | — | 2.50× | -50 | +6.00 |" in render_batch_markdown(batch)
    base.metrics.first_turn_input_tokens = 0
    base.condition_warnings = ["该侧无此机制"]
    _update_comparisons(batch)
    assert batch.total_delta.first_prompt_ratio is batch.total_delta.score_delta is None
    assert batch.total_delta.elapsed_delta_ms == -50
