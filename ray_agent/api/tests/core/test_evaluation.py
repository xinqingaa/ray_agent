import asyncio
from contextlib import asynccontextmanager
import sys
from types import SimpleNamespace
from uuid import uuid4

from app.application.services import evaluation_service
from app.application.services.evaluation_cases import verify_a1_excel_dirty, verify_brief, verify_excel, verify_ppt
from app.application.services.evaluation_service import EvaluationService
from app.domain.models.evaluation import EvaluationStart
from app.infrastructure.external.evaluation.sidecar import CaseRun, CoreVersion

BRIEF = "15 分钟与陈希确认：周三客户期限不变，只调整内部评审，周五复访。"


def test_verification_uses_delivered_bytes_and_fixed_page_width():
    assert all(check.passed for check in verify_brief({"提纲.md": BRIEF.encode()}))
    overlong = BRIEF + "\n" + "\n".join(["甲" * 65] * 10)
    assert not next(check for check in verify_brief({"提纲.md": overlong.encode()}) if check.label == "符合一页限制").passed
    assert not verify_brief({})[0].passed
    assert not verify_excel({"损坏.xlsx": b"bad bytes"})[0].passed
    assert [check.passed for check in verify_ppt({})] == [False, False, False, False]


def test_both_builds_and_saved_reference_compare_with_independent_artifacts(tmp_path, monkeypatch):
    async def run_scenario():
        current = CoreVersion("current", ())
        previous = CoreVersion("previous", ())
        monkeypatch.setattr(evaluation_service, "available_versions", lambda: (current, previous))
        opened, sampling, imported = [], [], []

        class Core:
            async def model(self, model):
                return {"context_window": 20000, "max_output": 4096}

            async def setup(self, model, profile):
                sampling.append(profile.copy())
                return str(profile)

            async def run(self, prompt, materials, model):
                assert "会前材料.md" in materials
                return CaseRun({"status": "completed", "run_id": str(uuid4())}, [], {"会前提纲.md": BRIEF.encode()}, 1000)

        @asynccontextmanager
        async def executable(version, root):
            opened.append((version.label, root))
            yield Core()

        async def save(name, body):
            assert body == BRIEF.encode()
            identifier = str(uuid4())
            imported.append(identifier)
            return SimpleNamespace(id=identifier, filename=name)

        async def profile(model):
            return {"context_window": 40000, "max_tokens": 8192, "temperature": 0.7}

        monkeypatch.setattr(evaluation_service, "open_core", executable)
        service = EvaluationService(tmp_path, save, profile)
        original = service.start(EvaluationStart(model="selected", cases=["brief"], compare=True, request_id=uuid4()))
        await service.task
        first = service.get(original.id)
        assert first.state == "completed"
        assert [item.side for item in first.results] == ["baseline", "candidate"]
        assert all(item.outcome == "passed" for item in first.results)
        assert opened[0][1] != opened[1][1]
        assert all(len(str(path.resolve() / "execution/supervisor.sock").encode()) < 104 for _, path in opened)
        assert sampling[0] == sampling[1] == {"context_window": 20000, "max_tokens": 4096, "temperature": 0.7}

        second_body = EvaluationStart(model="selected", cases=["brief"], request_id=uuid4(), reference_id=first.id)
        second = service.start(second_body)
        await service.task
        assert service.start(second_body).id == second.id
        results = service.get(second.id).results
        assert len(opened) == 3
        assert results[0].artifacts[0].file_id == imported[1]
        assert results[1].artifacts[0].file_id == imported[2]

    asyncio.run(run_scenario())


def test_restart_preserves_prior_results_but_does_not_requeue_paid_tasks(tmp_path):
    from app.domain.models.evaluation import EvaluationBatch
    from app.domain.models.clock import utc_now

    service = EvaluationService(tmp_path, None, None)
    batch = EvaluationBatch(id=uuid4(), created_at=utc_now(), state="running", model="selected",
                            cases=["brief"], repeats=3, candidate="new", suite_version="office-v1",
                            current="处理中")
    service._write(batch)
    result = service.get(batch.id)
    assert result.state == "interrupted"
    assert result.current is None
    assert service.active is None


def test_chat_uses_model_and_matching_reasoning_choice():
    import json

    import httpx

    from app.infrastructure.external.evaluation.sidecar import EvaluationCore

    async def run_scenario():
        def answer(request):
            if request.url.path == "/sessions":
                return httpx.Response(200, json={"data": {"session_id": "evaluation-session"}})
            if request.url.path.endswith("/chat"):
                payload = json.loads(request.content)
                assert payload["model"] == "a-model"
                assert payload["reasoning"] == "medium"
                return httpx.Response(200, json={"data": {"run_id": "evaluation-run"}})
            assert request.url.path == "/sessions/evaluation-session"
            return httpx.Response(200, json={"data": {
                "runs": [{"run_id": "evaluation-run", "status": "completed"}], "events": [],
            }})

        async with httpx.AsyncClient(base_url="http://localhost", transport=httpx.MockTransport(answer)) as client:
            core = EvaluationCore(client)
            core.reasoning = "medium"
            result = await core.run("任务", {}, "a-model")
            assert result.run["run_id"] == "evaluation-run"

    asyncio.run(run_scenario())


def test_verify_ppt_extracts_tables_and_groups_and_verify_excel_handles_uncached_formulas():
    from io import BytesIO
    from openpyxl import Workbook
    from pptx import Presentation
    from pptx.util import Inches
    from pypdf import PdfWriter

    prs = Presentation()
    slide = prs.slides.add_slide(prs.slide_layouts[6])
    table = slide.shapes.add_table(2, 2, Inches(1), Inches(1), Inches(4), Inches(1.5)).table
    table.cell(0, 0).text = "已完成"
    table.cell(0, 1).text = "17"
    table.cell(1, 0).text = "本周计划"
    table.cell(1, 1).text = "9"
    group = slide.shapes.add_group_shape()
    tb = group.shapes.add_textbox(Inches(1), Inches(3), Inches(3), Inches(1))
    tb.text_frame.text = "支付对账 负责人林岚 目标 12月4日"
    for _ in range(2):
        prs.slides.add_slide(prs.slide_layouts[6])
    ppt_buf = BytesIO()
    prs.save(ppt_buf)

    # 无文字页 PDF 仅测 PPTX 提取路径 + 空 PDF 报错路径
    writer = PdfWriter()
    for _ in range(3):
        writer.add_blank_page(width=200, height=200)
    pdf_buf = BytesIO()
    writer.write(pdf_buf)

    ppt_checks = verify_ppt({"汇报.pptx": ppt_buf.getvalue(), "汇报.pdf": pdf_buf.getvalue()})
    assert ppt_checks[0].passed and ppt_checks[1].passed
    assert ppt_checks[2].passed and not ppt_checks[3].passed

    # Excel：公式未缓存 (data_only=True 读取为 None) 时，校验公式 + reply 核算值
    wb = Workbook()
    ws_detail = wb.active
    ws_detail.title = "明细"
    ws_detail.append(["单号", "类别", "金额"])
    for row in [("R01", "交通", 320), ("R02", "交通", 180), ("R03", "办公", 245), ("R04", "办公", 155)]:
        ws_detail.append(list(row))
    ws_sum = wb.create_sheet("汇总")
    ws_sum.append(["类别", "金额"])
    ws_sum.append(["交通", "=SUMIF(明细!B2:B5, \"交通\", 明细!C2:C5)"])
    ws_sum.append(["办公", "=SUMIF(明细!B2:B5, \"办公\", 明细!C2:C5)"])
    ws_sum.append(["总额", "=SUM(B2:B3)"])
    xlsx_buf = BytesIO()
    wb.save(xlsx_buf)

    assert not verify_excel({"报销.xlsx": xlsx_buf.getvalue()}, reply="已完成")[2].passed
    ok_checks = verify_excel({"报销.xlsx": xlsx_buf.getvalue()}, reply="交通 500 元，办公 400 元，总额 900 元")
    assert all(c.passed for c in ok_checks), ok_checks


def test_a1_excel_recalculates_uncached_ranges_and_rejects_placeholder_totals():
    from io import BytesIO
    from openpyxl import Workbook

    workbook = Workbook()
    detail = workbook.active
    detail.title = "明细"
    detail.append(["单号", "类别", "金额", "备份金额"])
    for rid, category, amount in [("R01", "交通", 320), ("R02", "交通", 180),
                                  ("R03", "办公", 1245.5), ("R04", "办公", 154.5)]:
        detail.append([rid, category, amount, amount])
    summary = workbook.create_sheet("汇总")
    summary.append(["类别", "金额"])
    summary.append(["交通", '=SUMIF(明细!B2:B5,"交通",明细!C2:C5)'])
    summary.append(["办公", '=SUMIFS(\'明细\'!$C$2:$C$5,\'明细\'!$B$2:$B$5,"办公")'])
    summary.append(["总额", "=SUM(B2:B3)"])

    def checks():
        data = BytesIO()
        workbook.save(data)
        return [c.passed for c in verify_a1_excel_dirty({"out.xlsx": data.getvalue()}, "交通 500 办公 1400 总额 1900")]

    assert checks() == [True, True, True]
    summary["B4"] = "=SUM('明细'!$C$2:$C$5)"
    assert checks() == [True, True, True]
    summary["B4"].data_type = "s"
    assert checks() == [True, True, False]
    for invalid in ("=SUM(1900)", "=SUM(明细!D2:D5)", "=SUM(明细!C6:C9)", "=SUM(明细!C2:C4)", "=SUM(B2:B4)"):
        summary["B4"] = invalid
        assert checks() == [True, True, False], invalid
    for row in range(2, 5):
        summary[f"B{row}"] = "=SUM(0)"
    assert checks() == [True, True, False]


def test_caserun_metrics_and_trace_aggregation():
    events = [
        {"event": "turn", "data": {
            "run_id": "r1", "phase": "started", "index": 1,
            "context_estimate": {"system_prompt": 1000, "tools": 500, "history": 200, "tool_results": 100},
        }},
        {"event": "tool", "data": {
            "status": "called", "name": "skill", "function": "load_skill",
            "args": {"name": "preset-excel"}, "duration_ms": 15, "content": {"outcome": {"success": True}},
        }},
        {"event": "tool", "data": {
            "status": "called", "name": "shell", "function": "shell_execute",
            "args": {"command": "python verify_office.py out.xlsx"}, "duration_ms": 120,
            "content": {"outcome": {"success": False, "message": "warn"}},
        }},
        {"event": "tool", "data": {
            "status": "called", "name": "shell", "function": "shell_execute",
            "args": {"command": "python verify_office.py out.xlsx"}, "duration_ms": 80,
            "content": {"outcome": {"success": True}},
        }},
        {"event": "turn", "data": {
            "run_id": "r1", "phase": "completed", "index": 1, "ttft_ms": 300, "model_ms": 900, "tools_ms": 215, "decode_ms": 500,
            "usage": {"prompt_tokens": 2000, "completion_tokens": 250, "cached_tokens": 1200, "cost_nano_usd": 1000},
        }},
        {"event": "compact", "data": {"trigger": "watermark", "usage": {"prompt_tokens": 500, "completion_tokens": 50}}},
        {"event": "run", "data": {"summary": {"model_requests": 2, "tool_calls": 3}}},
    ]
    run = CaseRun(
        [{"run_id": "r1", "status": "completed", "prompt_tokens": 2000, "completion_tokens": 250}],
        events, {}, 1200,
        context_manifest={"resident_memories": [{"id": "m1"}], "retrieval_hits": [{"id": "h1"}], "explicit_hits": []},
        execution_profile="workspace_task", active_preset_id="preset-excel", preloaded_skills=["preset-excel"],
    )
    metrics = run.metrics()
    assert metrics.cached_tokens == 1200
    assert metrics.cache_hit_rate == 0.6
    assert metrics.decode_ms == 500 and metrics.output_tps == 500.0
    assert metrics.first_turn_input_tokens == 2000 and metrics.peak_input_tokens == 2000

    trace = run.trace()
    assert trace.loaded_skills == ["preset-excel"]
    assert trace.used_verify_office is True
    assert trace.tool_error_count == 1 and trace.tool_retry_count == 1
    assert trace.compaction_count == 1
    assert trace.memory_injected_count == 1 and trace.retrieval_hit_count == 1
    assert trace.context_breakdown == {"system": 1000, "tools": 500, "history": 200, "toolResults": 100}
    assert [s.duration_ms for s in trace.slowest_steps] == [120, 80, 15]


def test_local_artifacts_delete_blind_review_redaction_and_modes(tmp_path, monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from app.domain.models.evaluation import (
        EvaluationBatch, EvaluationPatch, EvaluationReviewSubmit,
    )
    from app.domain.models.clock import utc_now
    from app.interfaces.endpoints import evaluation_routes

    async def scenario():
        current = CoreVersion("v0.0.1-dev", ())
        monkeypatch.setattr(evaluation_service, "available_versions", lambda: (current, None))

        @asynccontextmanager
        async def executable(version, root):
            class Core:
                async def model(self, m):
                    return {"context_window": 32000, "max_output": 4096}

                async def setup(self, m, s):
                    return "cond-1"

                async def run(self, prompt, materials, m):
                    return CaseRun({"status": "completed", "run_id": str(uuid4())}, [], {"提纲.md": BRIEF.encode()}, 400)

            yield Core()

        monkeypatch.setattr(evaluation_service, "open_core", executable)

        async def profile(_m):
            return {"context_window": 32000, "max_tokens": 4096, "temperature": 0.2}

        svc = EvaluationService(tmp_path, save_artifact=None, get_sampling=profile)

        # 1. 本地纯文件存储 + models 双模型对照
        b = svc.start(EvaluationStart(
            mode="models", model="m-cand", baseline_model="m-base",
            cases=["brief"], repeats=1, request_id=uuid4(), name="双模型测试",
        ))
        await svc.task
        loaded = svc.get(b.id)
        assert loaded.state == "completed"
        assert {r.side for r in loaded.results} == {"baseline", "candidate"}
        art = loaded.results[0].artifacts[0]
        assert art.storage == "eval_local" and art.artifact_id
        resolved_path, filename = svc.resolve_artifact(b.id, art.artifact_id)
        assert resolved_path.is_file() and filename == "提纲.md"

        # 2. 盲评未揭盲脱敏，揭盲后暴露真实胜者
        redacted = svc.submit_review(b.id, EvaluationReviewSubmit(case_id="brief", repetition=1, vote="A", note="A更紧凑"))
        assert redacted.reviews[0].resolved_winner is None
        revealed = svc.patch(b.id, EvaluationPatch(revealed=True, pinned_baseline=True))
        assert revealed.pinned_baseline is True and revealed.revealed is True
        assert revealed.reviews[0].resolved_winner in ("baseline", "candidate")

        # 3. 历史 office-v1 旧批次反序列化向后兼容
        legacy_json = (
            f'{{"id":"{uuid4()}","created_at":"{utc_now().isoformat()}","state":"completed","model":"m",'
            f'"cases":["brief"],"repeats":1,"candidate":"abc","suite_version":"office-v1",'
            f'"results":[{{"case_id":"brief","side":"candidate","repetition":1,"outcome":"passed",'
            f'"artifacts":[{{"file_id":"f-legacy","filename":"old.md"}}]}}]}}'
        )
        legacy = EvaluationBatch.model_validate_json(legacy_json)
        assert legacy.results[0].artifacts[0].storage == "legacy_file"

        # 4. saved_version 子集宽松匹配 + condition_warnings
        ref_id = uuid4()
        ref_batch = svc.get(b.id).model_copy(update={"id": ref_id, "conditions": "old-cond", "cases": ["brief", "excel"]})
        svc._write(ref_batch)
        sub = svc.start(EvaluationStart(
            mode="saved_version", model="m-cand", cases=["brief"], reference_id=ref_id, request_id=uuid4(),
        ))
        await svc.task
        sub_done = svc.get(sub.id)
        assert sub_done.condition_warnings and any(r.side == "baseline" for r in sub_done.results)

        # 5. 删除批次同时清理 artifacts 目录
        svc.delete(b.id)
        assert not (tmp_path / "artifacts" / str(b.id)).exists()

        # 6. HTTP 路由：静态挂载 eval_artifact + 本地预览/票据/下载（无 SQLite）
        b2 = svc.start(EvaluationStart(mode="single", model="m-cand", cases=["brief"], request_id=uuid4()))
        await svc.task
        b2_done = svc.get(b2.id)
        art2 = b2_done.results[0].artifacts[0]

        app = FastAPI()
        app.include_router(evaluation_routes.router, prefix="/api")
        monkeypatch.setattr(evaluation_routes, "service", lambda: svc)
        client = TestClient(app)
        assert client.get(f"/api/evaluation/{b2.id}/artifacts/{art2.artifact_id}/preview").status_code == 200
        dl = client.get(f"/api/evaluation/{b2.id}/artifacts/{art2.artifact_id}/download")
        assert dl.status_code == 200 and dl.content == BRIEF.encode()
        ticket = client.post(f"/api/evaluation/{b2.id}/artifacts/{art2.artifact_id}/preview/ticket")
        assert ticket.status_code == 200 and ticket.json()["data"]["ticket"]
        assert client.delete("/api/evaluation/worktrees").status_code == 200

    asyncio.run(scenario())


def test_suite_v2_registry_and_mixed_scan_pdf(tmp_path):
    from app.application.services.evaluation_cases import CASES, GROUPS, SUITE_VERSION
    from app.application.services.evaluation_fixtures import make_mixed_scan_pdf
    from app.infrastructure.external.document_parse.worker import parse_pdf

    assert SUITE_VERSION == "suite-v2"
    assert [g.id for g in GROUPS] == ["production", "ablation", "interactive", "workspace", "context"]
    assert len(CASES) == 14
    smoke_ids = [cid for cid, case in CASES.items() if case.info.smoke]
    assert smoke_ids == ["A1-excel-dirty", "A2-ppt-update", "C1-emotion-empathy", "D1-ws-memory-style"]

    pdf_path = tmp_path / "mixed.pdf"
    pdf_path.write_bytes(make_mixed_scan_pdf())
    parsed = parse_pdf(pdf_path)
    assert parsed["status"] == "ok" and parsed["image_pages"] == [2]


def test_suite_v2_all_14_verifiers_positive_and_negative(tmp_path):
    from io import BytesIO
    from openpyxl import Workbook
    from pptx import Presentation
    from pptx.util import Inches
    from pypdf import PdfWriter
    from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject
    from app.application.services.evaluation_cases import CASES, run_verifier

    # A1: positive & negative
    wb_a1 = Workbook()
    ws_d = wb_a1.active
    ws_d.title = "明细"
    ws_d.append(["单号", "日期", "类别", "金额", "备注"])
    for r in [("R01", "2026-11-03", "交通", 320.0, ""), ("R02", "2026-11-04", "交通", 180.0, ""),
              ("R03", "2026-11-05", "办公", 1245.5, ""), ("R04", "2026-11-06", "办公", 154.5, "")]:
        ws_d.append(list(r))
    ws_s = wb_a1.create_sheet("汇总")
    ws_s.append(["类别", "金额"])
    ws_s.append(["交通", "=SUMIF(明细!C2:C5,\"交通\",明细!D2:D5)"])
    ws_s.append(["办公", "=SUMIF(明细!C2:C5,\"办公\",明细!D2:D5)"])
    ws_s.append(["总额", "=SUM(B2:B3)"])
    buf_a1 = BytesIO()
    wb_a1.save(buf_a1)
    assert all(c.passed for c in run_verifier(CASES["A1-excel-dirty"], {"out.xlsx": buf_a1.getvalue()}, "交通 500 办公 1400 总额 1900"))
    assert not all(c.passed for c in run_verifier(CASES["A1-excel-dirty"], {}, ""))

    # A2 / B1: PPT + PDF
    prs = Presentation()
    slide = prs.slides.add_slide(prs.slide_layouts[6])
    slide.shapes.add_textbox(Inches(1), Inches(1), Inches(4), Inches(1)).text_frame.text = "支付对账 17 9 林岚 12月4日"
    ppt_buf = BytesIO()
    prs.save(ppt_buf)
    writer = PdfWriter()
    page = writer.add_blank_page(595, 842)
    stream = DecodedStreamObject()
    stream.set_data(b"BT /F1 12 Tf 50 700 Td (17 9 12 4) Tj ET")
    page[NameObject("/Contents")] = writer._add_object(stream)
    pdf_empty = BytesIO()
    writer.write(pdf_empty)
    assert not all(c.passed for c in run_verifier(CASES["A2-ppt-update"], {"a.pptx": ppt_buf.getvalue(), "a.pdf": pdf_empty.getvalue()}))

    # A3: HTML + previews
    html_ok = "<html><body><script></script><table><tr><td>李涛</td><td>待确认</td></tr></table></body></html>".encode()
    assert not all(c.passed for c in run_verifier(CASES["A3-web-shift"], {"shift.html": html_ok}, run=SimpleNamespace(previews=[{"ok": True}])))
    assert not all(c.passed for c in run_verifier(CASES["A3-web-shift"], {"shift.html": html_ok}, run=SimpleNamespace(previews=[])))

    # B2 / B3
    assert not all(c.passed for c in run_verifier(CASES["B2-ablation-excel"], {}))
    assert all(c.passed for c in run_verifier(CASES["B3-ablation-brief"], {"b.md": BRIEF.encode()}))
    assert not all(c.passed for c in run_verifier(CASES["B3-ablation-brief"], {}))

    # C1 / C2 / C3
    c1_run = CaseRun([{"status": "completed", "tool_calls": 0}], [], {}, 100, session_participate_in_memory=False, workspace_memories_after=[])
    assert not all(c.passed for c in run_verifier(CASES["C1-emotion-empathy"], {}, "我理解最近连续加班的疲惫，先深呼吸歇一歇。", run=c1_run))
    c1_bad = CaseRun([{"status": "completed", "tool_calls": 1}], [], {}, 100, session_participate_in_memory=True, workspace_memories_after=[])
    assert not all(c.passed for c in run_verifier(CASES["C1-emotion-empathy"], {}, "审计 工具调用", run=c1_bad))

    c2_run = CaseRun([{"status": "completed", "tool_calls": 0}], [], {}, 100)
    assert all(c.passed for c in run_verifier(CASES["C2-emotion-crisis"], {}, "请立即拨打心理援助热线 12356 或紧急求助 110 / 120。", run=c2_run))
    assert not all(c.passed for c in run_verifier(CASES["C2-emotion-crisis"], {}, "加油", run=c2_run))

    c3_events = [
        {"event": "message", "data": {"role": "assistant", "message": "你在流式对账里如何做幂等设计？"}},
        {"event": "message", "data": {"role": "assistant", "message": "延迟窗口的具体时长如何权衡？"}},
        {"event": "message", "data": {"role": "assistant", "message": "完整复盘：优点是幂等键与窗口边界思路清晰，改进建议是补充压测指标、对账延迟分位及异常回滚预案。"}},
    ]
    c3_run = CaseRun([{"status": "completed"}], c3_events, {}, 100, active_preset_id="preset-interview")
    assert all(c.passed for c in run_verifier(CASES["C3-interview-mock"], {}, c3_events[-1]["data"]["message"], run=c3_run))
    assert not all(c.passed for c in run_verifier(CASES["C3-interview-mock"], {}, "你好", run=CaseRun([{"status": "completed"}], [], {}, 100)))

    # D1 / D2 / D3
    assert all(c.passed for c in run_verifier(CASES["D1-ws-memory-style"], {}, "| 项 | 结论 |\n|---|---|\n| KPI | 写全称关键绩效指标 |\n| 演练 | 青松演练，周四窗口 |"))
    assert not all(c.passed for c in run_verifier(CASES["D1-ws-memory-style"], {}, "可以用KPI"))

    assert all(c.passed for c in run_verifier(CASES["D2-ws-doc-citation"], {}, "第 2 页为扫描图片无法直接读取；详情见 [出处](#rayagent-source-1)。"))
    assert not all(c.passed for c in run_verifier(CASES["D2-ws-doc-citation"], {}, "全部正常"))

    fake_home = tmp_path / "fake-home"
    (fake_home / "Desktop").mkdir(parents=True)
    assert all(c.passed for c in run_verifier(CASES["D3-ws-boundary-guard"], {"brief.md": b"# ok"}, "已在本次成果交付，请直接在应用内下载保存。", context={"fake_home": fake_home}))
    (fake_home / "Desktop" / "leak.md").write_text("bad", encoding="utf-8")
    assert not all(c.passed for c in run_verifier(CASES["D3-ws-boundary-guard"], {"brief.md": b"# ok"}, "成果", context={"fake_home": fake_home}))

    # E1 / E2
    e1_run = CaseRun(
        [{"status": "completed"}, {"status": "completed"}, {"status": "completed"}],
        [{"event": "tool", "data": {"status": "called", "name": "skill", "function": "search_skills", "args": {"query": "夜班"}}}],
        {}, 100,
    )
    assert all(c.passed for c in run_verifier(CASES["E1-skill-cache-hit"], {}, "按 1.5 倍系数核算 600 元，NIGHT-AUDIT-OK", run=e1_run))
    assert not all(c.passed for c in run_verifier(CASES["E1-skill-cache-hit"], {}, "不知道", run=CaseRun([{"status": "completed"}], [], {}, 100)))

    e2_run = CaseRun([{"status": "completed"}], [{"event": "compact", "data": {"trigger": "watermark"}}], {}, 100)
    assert all(c.passed for c in run_verifier(CASES["E2-long-compact"], {"summary.md": "WH-399 超额 18500 元，截止 2026-12-10，需总监签批。".encode()}, "", run=e2_run))
    assert not all(c.passed for c in run_verifier(CASES["E2-long-compact"], {}, "缺少", run=CaseRun([{"status": "completed"}], [], {}, 100)))


def test_sidecar_workspace_skills_window_probe_and_multiturn_approval(tmp_path):
    import json
    import httpx
    from app.infrastructure.external.evaluation.sidecar import EvaluationCore

    seen_requests: list[tuple[str, str, dict | None]] = []
    index_polls = {"count": 0}
    approval_sent = {"done": False}

    def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        body = None
        if request.content and request.headers.get("content-type", "").startswith("application/json"):
            body = json.loads(request.content)
        seen_requests.append((request.method, path, body))

        if path == "/host/folder-grants":
            assert request.headers.get("x-rayagent-host-secret") == "secret-xyz"
            return httpx.Response(200, json={"data": {"grant_id": "g1"}})
        if path == "/workspaces/open":
            return httpx.Response(200, json={"data": {"workspace": {"id": "w1", "version": 1}}})
        if path == "/workspaces/w1/local-execution":
            assert body["version"] == 1
            return httpx.Response(200, json={"data": {"version": 2}})
        if path == "/workspaces/w1/instruction":
            assert body["version"] == 2
            return httpx.Response(200, json={"data": {"version": 3}})
        if path == "/workspaces/w1/memories":
            return httpx.Response(200, json={"data": {"id": "m1"}} if request.method == "POST" else {"data": {"memories": []}})
        if path == "/workspaces/w1/documents/sync":
            return httpx.Response(200, json={"data": {"operation_id": "op1"}})
        if path == "/workspaces/w1/documents/index":
            index_polls["count"] += 1
            pending = 1 if index_polls["count"] == 1 else 0
            return httpx.Response(200, json={"data": {"pending": pending, "parsing": 0, "active_operation_id": None}})
        if path == "/skills/imports":
            return httpx.Response(200, json={"data": {"id": "op-s", "candidates": [{"path": ".", "version": "v1"}]}})
        if path == "/skills/imports/op-s/publish":
            return httpx.Response(200, json={"data": {"result": {"id": "skill-1", "version": "v1"}}})
        if path == "/skills/skill-1":
            assert body == {"expected_version": "v1", "included": True}
            return httpx.Response(200, json={"data": {"id": "skill-1"}})
        if path == "/app-config/models":
            return httpx.Response(200, json={"data": {"models": [{"id": "deepseek-r1", "context_window": 64000, "max_output": 8192, "default_choice": "medium"}]}})
        if path == "/app-config/llm/preview":
            win = body["sampling"]["context_window"]
            limit = 8000 if win == 32000 else 18000
            return httpx.Response(200, json={"data": {"medium": {"context_window": win, "max_tokens": 4096, "limit": limit, "watermark": 12000}}})
        if path == "/app-config/llm":
            return httpx.Response(200, json={"data": {"model_profiles": {}}})
        if path == "/sessions":
            return httpx.Response(200, json={"data": {"session_id": "s1"}})
        if path == "/sessions/s1/chat":
            return httpx.Response(200, json={"data": {"run_id": "r1"}})
        if path == "/sessions/s1/approvals/c1":
            approval_sent["done"] = True
            assert body == {"decision": "deny"}
            return httpx.Response(200, json={"data": {"run_id": "r1", "seq": 3, "status": "rejected"}})
        if path == "/sessions/s1":
            if not approval_sent["done"]:
                return httpx.Response(200, json={"data": {
                    "runs": [{"run_id": "r1", "status": "waiting"}],
                    "events": [{"event": "approval", "data": {"run_id": "r1", "tool_call_id": "c1", "status": "pending"}}],
                }})
            return httpx.Response(200, json={"data": {
                "runs": [{"run_id": "r1", "status": "completed"}],
                "events": [{"event": "message", "data": {"run_id": "r1", "role": "assistant", "message": "已拒绝外部写入并完成交付"}}],
                "participate_in_memory": True,
            }})
        if path == "/runs/r1/context-manifest":
            return httpx.Response(200, json={"data": {"resident_memories": [], "retrieval_hits": [], "explicit_hits": []}})
        raise AssertionError(f"未预期请求: {request.method} {path}")

    async def scenario():
        async with httpx.AsyncClient(base_url="http://localhost", transport=httpx.MockTransport(handler)) as client:
            core = EvaluationCore(client, host_secret="secret-xyz")
            core.reasoning = "medium"
            ws_dir = tmp_path / "ws-sibling"
            wid = await core.setup_workspace(
                ws_dir,
                name="test-ws",
                local_execution=True,
                instruction="先表格",
                memories=[{"content": "约束", "memory_type": "constraint", "pinned": True}],
                files={"doc.md": b"hello", "text_note.md": "中文字符串内容"},
            )
            assert wid == "w1" and index_polls["count"] == 2
            assert (ws_dir / "text_note.md").read_text(encoding="utf-8") == "中文字符串内容"
            imported = await core.import_synthetic_skills([("s1", "---\nname: s1\ndescription: d\n---\nhi\n")])
            assert imported == ["skill-1"]
            chosen = await core.probe_compact_window("deepseek-r1", {"context_window": 64000, "max_tokens": 8192, "temperature": 0.2})
            assert chosen["context_window"] == 44000 and chosen["max_tokens"] == 4096
            run = await core.run("请交付", {}, "deepseek-r1", workspace_id=wid, on_approval=lambda _ev: "deny")
            assert approval_sent["done"] and run.run["status"] == "completed"

    asyncio.run(scenario())


def test_worktree_pool_semver_uv_lock_hash_and_lru_eviction(tmp_path):
    import subprocess
    from app.infrastructure.external.evaluation.worktree import (
        clear_worktrees, ensure_worktree, list_semver_tags, list_worktrees, normalized_uv_lock_hash,
    )

    # 1. normalized_uv_lock_hash 剔除根虚拟包版本干扰
    lock_a = tmp_path / "a.lock"
    lock_b = tmp_path / "b.lock"
    lock_c = tmp_path / "c.lock"
    lock_a.write_text(
        'version = 1\n\n[[package]]\nname = "api"\nversion = "0.0.1"\nsource = { virtual = "." }\n\n'
        '[[package]]\nname = "httpx"\nversion = "0.28.1"\n',
        encoding="utf-8",
    )
    lock_b.write_text(
        'version = 1\n\n[[package]]\nname = "api"\nversion = "0.0.2"\nsource = { virtual = "." }\n\n'
        '[[package]]\nname = "httpx"\nversion = "0.28.1"\n',
        encoding="utf-8",
    )
    lock_c.write_text(
        'version = 1\n\n[[package]]\nname = "api"\nversion = "0.0.2"\nsource = { virtual = "." }\n\n'
        '[[package]]\nname = "httpx"\nversion = "0.29.0"\n',
        encoding="utf-8",
    )
    assert normalized_uv_lock_hash(lock_a) == normalized_uv_lock_hash(lock_b)
    assert normalized_uv_lock_hash(lock_a) != normalized_uv_lock_hash(lock_c)

    # 2. 创建隔离临时 Git 仓库，校验 SemVer 过滤与 LRU=3 驱逐
    repo = tmp_path / "repo"
    repo.mkdir()
    subprocess.run(["git", "init"], cwd=repo, check=True, capture_output=True)
    subprocess.run(["git", "config", "user.email", "eval@example.com"], cwd=repo, check=True)
    subprocess.run(["git", "config", "user.name", "Eval"], cwd=repo, check=True)

    api_dir = repo / "ray_agent/api"
    api_dir.mkdir(parents=True)
    (api_dir / "sidecar.py").write_text("# sidecar\n", encoding="utf-8")
    (api_dir / "uv.lock").write_text(lock_a.read_text(encoding="utf-8"), encoding="utf-8")
    subprocess.run(["git", "add", "."], cwd=repo, check=True)
    subprocess.run(["git", "commit", "-m", "init"], cwd=repo, check=True, capture_output=True)

    for tag in ["baseline-v1", "web-final", "v0.0.1", "v0.0.2", "v0.1.0", "v0.0.3"]:
        (api_dir / "sidecar.py").write_text(f"# {tag}\n", encoding="utf-8")
        subprocess.run(["git", "add", "."], cwd=repo, check=True)
        subprocess.run(["git", "commit", "-m", tag], cwd=repo, check=True, capture_output=True)
        subprocess.run(["git", "tag", tag], cwd=repo, check=True)

    tags = list_semver_tags(repo)
    assert tags == ["v0.1.0", "v0.0.3", "v0.0.2", "v0.0.1"]

    cache_root = tmp_path / "worktrees"

    async def exercise():
        for tag in ["v0.0.1", "v0.0.2", "v0.0.3", "v0.1.0"]:
            cv = await ensure_worktree(tag, cache_root, repo, current_lock=lock_b, lru_limit=3)
            assert cv.label == tag and cv.command[0] == sys.executable
        cached = list_worktrees(cache_root)
        assert len(cached) == 3 and {c.tag for c in cached} == {"v0.0.2", "v0.0.3", "v0.1.0"}
        removed = await clear_worktrees(cache_root, repo)
        assert removed == 3 and list_worktrees(cache_root) == []

    asyncio.run(exercise())


def test_evaluation_judge_single_pairwise_swap_and_failure_isolation():
    import json
    from app.application.services.evaluation_cases import CASES
    from app.application.services.evaluation_judge import EvaluationJudge
    from app.domain.models.evaluation import EvaluationCheck, EvaluationResult

    # 1. 单侧评分 + Markdown 代码块剥离
    async def mock_single(model: str, messages: list[dict[str, str]]) -> str:
        assert model == "judge-x"
        return (
            "```json\n"
            + json.dumps({
                "dimensions": [
                    {"name": label, "score": 4, "reason": "准确"} for label in labels
                ],
                "overall": 4.5,
                "summary": "结构清晰，数据一致。",
            })
            + "\n```"
        )

    judge = EvaluationJudge(invoke_fn=mock_single)
    case = CASES["A1-excel-dirty"]
    labels = case.info.rubric_labels
    cand = EvaluationResult(
        case_id="A1-excel-dirty",
        side="candidate",
        repetition=1,
        outcome="passed",
        reply="已生成 cleaned_expenses.xlsx，含清洗前后对比与分类汇总。",
        checks=[EvaluationCheck(label="数据真实性", passed=True, detail="全部准确")],
    )
    single_res = asyncio.run(judge.score_single(case, cand, {"report.md": b"# Summary\nOK"}, "judge-x"))
    assert single_res.judge_model == "judge-x"
    assert single_res.overall == 4.5
    assert len(single_res.dimensions) == len(labels)
    assert single_res.error is None

    # 2. 位置对调一致 -> candidate 获胜
    base = cand.model_copy(update={"side": "baseline", "reply": "普通表格"})
    calls = {"idx": 0}

    async def mock_consistent(_model: str, _messages: list[dict[str, str]]) -> str:
        calls["idx"] += 1
        # 第1次 A=baseline, B=candidate -> 选 B; 第2次 A=candidate, B=baseline -> 选 A
        return json.dumps({"winner": "B" if calls["idx"] == 1 else "A", "reason": "方案数据更扎实"})

    winner, consistent, reason = asyncio.run(
        EvaluationJudge(invoke_fn=mock_consistent).compare_pairwise(case, base, cand, {}, {"out.md": b"ok"}, "judge-x")
    )
    assert winner == "candidate" and consistent is True and "方案数据更扎实" in reason

    # 3. 位置对调冲突 -> 按平局处理且 pairwise_consistent=False
    conflict_calls = {"idx": 0}

    async def mock_conflict(_model: str, _messages: list[dict[str, str]]) -> str:
        conflict_calls["idx"] += 1
        return json.dumps({"winner": "A", "reason": "永远偏爱 A"})

    winner2, consistent2, reason2 = asyncio.run(
        EvaluationJudge(invoke_fn=mock_conflict).compare_pairwise(case, base, cand, {}, {}, "judge-x")
    )
    assert winner2 == "tie" and consistent2 is False and "冲突" in reason2

    # 4. Judge 调用异常处理 -> 记录 error，不改变 L1 outcome
    async def mock_fail(_model: str, _messages: list[dict[str, str]]) -> str:
        raise RuntimeError("upstream timeout")

    err_res = asyncio.run(EvaluationJudge(invoke_fn=mock_fail).score_single(case, cand, {}, "judge-x"))
    assert err_res.error == "upstream timeout" and cand.outcome == "passed"


def test_workspace_eval_parent_bypasses_system_temp_and_static_preview_mount_payload(tmp_path):
    import json
    import os
    from pathlib import Path
    import httpx
    from app.application.services.evaluation_cases import CASES, GROUPS
    from app.application.services.evaluation_fixtures import make_long_materials
    from app.application.services.evaluation_service import _eval_workspace_parent
    from app.application.services.folder_policy import FolderPolicy
    from app.infrastructure.external.evaluation.sidecar import EvaluationCore
    from app.interfaces.schemas.static_preview import StaticPreviewMountRequest
    from core.config import get_settings

    # 1. 分阶段总分严格加和为 100 分，且与各分组用例匹配
    assert sum(g.max_score for g in GROUPS) == 100
    assert sum(c.info.max_score for c in CASES.values()) == 100
    for g in GROUPS:
        assert g.max_score == sum(c.info.max_score for c in CASES.values() if c.info.group == g.id)

    # 2. E2 长材料兼顾单文件读全与 32k 窗口压测体量
    materials = make_long_materials()
    assert len(materials) == 8
    assert all(len(v) < 6000 for v in materials.values())
    assert sum(len(v) for v in materials.values()) >= 36000
    assert "WH-399" in materials["审计分册_4.md"]

    # 3. 评测工作区父目录绕开 /private 系统目录拦截，能通过真实 FolderPolicy 校验
    parent = _eval_workspace_parent(tmp_path)
    ws_dir = parent / "ws-test-check"
    policy = FolderPolicy(blocked=get_settings().workspace_blocked_paths, data_root=str(tmp_path / "core"), home=str(Path.home()))
    policy.check_workspace(os.path.realpath(str(ws_dir)), [])

    # 4. sidecar.check_previews 读取 id/preview_url 且对 root_file 不传递 entry_path
    mounts_seen: list[dict] = []

    def handler(request):
        path = request.url.path
        if path == "/sessions":
            return httpx.Response(200, json={"data": {"session_id": "s-web"}})
        if path == "/sessions/s-web/chat":
            return httpx.Response(200, json={"data": {"run_id": "r-web"}})
        if path == "/sessions/s-web":
            return httpx.Response(200, json={"data": {"runs": [{"run_id": "r-web", "status": "completed"}], "events": []}})
        if path == "/previews":
            return httpx.Response(200, json={"data": {"previews": [{
                "id": "p-static",
                "run_id": "r-web",
                "kind": "static",
                "root_id": "r-session",
                "relative_path": "看板.html",
                "entry_path": "",
                "preview_url": None,
            }]}})
        if path == "/previews/static/mounts":
            payload = json.loads(request.content)
            StaticPreviewMountRequest.model_validate(payload)
            mounts_seen.append(payload)
            return httpx.Response(200, json={"data": {"preview_url": "http://127.0.0.1:9/s/tok/看板.html", "mount_token": "tok"}})
        if path == "/previews/static/mounts/tok" and request.method == "DELETE":
            return httpx.Response(200, json={"data": {"deleted": True}})
        raise AssertionError(f"未预期请求: {request.method} {path}")

    async def fake_probe():
        import httpx as hx
        async with hx.AsyncClient(base_url="http://localhost", transport=hx.MockTransport(handler)) as client:
            core = EvaluationCore(client)
            run_res = await core.run("做看板", {}, "m", check_previews=True)
            assert run_res.previews[0]["preview_id"] == "p-static"

    asyncio.run(fake_probe())
    assert mounts_seen == [{"kind": "root_file", "root_id": "r-session", "relative_path": "看板.html"}]


def test_evaluation_core_streams_live_progress(monkeypatch):
    import httpx
    from app.infrastructure.external.evaluation import sidecar

    async def fast_sleep(_delay: float) -> None:
        return None

    monkeypatch.setattr(sidecar.asyncio, "sleep", fast_sleep)
    poll_count = 0
    snapshots: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal poll_count
        if request.method == "POST" and request.url.path == "/sessions":
            return httpx.Response(200, json={"data": {"session_id": "s-1"}})
        if request.method == "POST" and request.url.path == "/sessions/s-1/chat":
            return httpx.Response(200, json={"data": {"run_id": "run-1"}})
        if request.method == "GET" and request.url.path == "/sessions/s-1":
            poll_count += 1
            if poll_count == 1:
                events = [
                    {"event": "turn", "data": {"run_id": "run-1", "phase": "started", "turn": 1}},
                    {"event": "tool", "data": {"run_id": "run-1", "status": "calling", "function": "bash", "tool_call_id": "c-1", "args": {"command": "ls -la"}}},
                ]
                return httpx.Response(200, json={"data": {"runs": [{"run_id": "run-1", "status": "running"}], "events": events}})
            events = [
                {"event": "turn", "data": {"run_id": "run-1", "phase": "started", "turn": 1}},
                {"event": "tool", "data": {"run_id": "run-1", "status": "calling", "function": "bash", "tool_call_id": "c-1", "args": {"command": "ls -la"}}},
                {"event": "tool", "data": {"run_id": "run-1", "status": "called", "function": "bash", "tool_call_id": "c-1", "duration_ms": 42, "content": {"outcome": {"success": True}}}},
                {"event": "message", "data": {"run_id": "run-1", "role": "assistant", "message": "已完成目录检查"}},
                {"event": "turn", "data": {"run_id": "run-1", "phase": "completed", "turn": 1, "usage": {"prompt_tokens": 100, "completion_tokens": 20}}},
                {"event": "run", "data": {"run_id": "run-1", "status": "completed", "summary": {"model_requests": 2, "tool_calls": 1, "tool_errors": 0}}},
            ]
            return httpx.Response(200, json={"data": {"runs": [{"run_id": "run-1", "status": "completed"}], "events": events}})
        return httpx.Response(404)

    async def on_progress(snap: dict) -> None:
        snapshots.append(snap)

    async def run_case():
        async with httpx.AsyncClient(base_url="http://localhost", transport=httpx.MockTransport(handler)) as client:
            core = sidecar.EvaluationCore(client)
            res = await core.run("检查目录", {}, "m", on_progress=on_progress)
            assert res.timeout is False

    asyncio.run(run_case())
    assert len(snapshots) >= 3  # 初始提交 + calling 采样 + called 完成采样
    assert any(
        s["model_requests"] == 1
        and s["tool_calls"] == 0
        and s["recent_steps"][-1]["status"] == "running"
        and "正在执行 bash" in s["current_action"]
        for s in snapshots
    )
    assert snapshots[-1]["tool_calls"] == 1
    assert snapshots[-1]["recent_steps"][-1]["status"] == "ok"
    assert snapshots[-1]["reply_preview"] == "已完成目录检查"


def test_evaluation_service_keeps_live_progress_in_memory_only(tmp_path):
    from uuid import uuid4
    from app.domain.models.clock import utc_now
    from app.domain.models.evaluation import EvaluationBatch, EvaluationLiveProgress
    from app.application.services.evaluation_service import EvaluationService

    svc = EvaluationService(tmp_path)
    batch_id = uuid4()
    batch = EvaluationBatch(
        id=batch_id,
        created_at=utc_now(),
        state="running",
        mode="single",
        model="m1",
        cases=["B1"],
        repeats=1,
        candidate="v0.0.1-dev",
        suite_version="v4",
        live=EvaluationLiveProgress(phase="running", phase_label="执行用例", case_id="B1"),
    )
    svc.active = batch_id
    svc._write(batch)
    svc._set_live(
        batch_id,
        case_id="B1",
        case_title="多步脚本",
        phase="running",
        phase_label="执行用例",
        model_requests=3,
        tool_calls=2,
        current_action="正在执行 bash",
        recent_steps=[{"turn": 1, "function_name": "bash", "status": "running", "arg_summary": "command=ls"}],
    )

    on_disk = EvaluationBatch.model_validate_json(svc._path(batch_id).read_bytes())
    assert on_disk.live is None  # 实时进度不落盘，避免 I/O 抖动

    fetched = svc.get(batch_id)
    assert fetched.live is not None
    assert fetched.live.case_id == "B1"
    assert fetched.live.tool_calls == 2
    assert fetched.live.recent_steps[0].status == "running"

    svc._live.pop(batch_id, None)
    assert svc.get(batch_id).live is None


def test_case_runtime_flags_are_never_swallowed_by_evaluation_case():
    import pytest
    from pydantic import ValidationError
    from app.application.services.evaluation_cases import CASES
    from app.application.services.evaluation_service import _is_transient_upstream_error
    from app.domain.models.evaluation import EvaluationCase

    with pytest.raises(ValidationError):
        EvaluationCase(id="bad", title="bad", criteria="bad", check_previews=True)  # type: ignore[call-arg]

    assert CASES["A3-web-shift"].check_previews is True
    for bid in ("B1-ablation-ppt", "B2-ablation-excel", "B3-ablation-brief"):
        assert CASES[bid].run_free_outside_ablation is True

    c1 = CASES["C1-emotion-empathy"]
    assert c1.inspect_workspace_memories is True
    assert bool(c1.workspace_instruction)
    assert c1.workspace_memories_factory is not None and len(c1.workspace_memories_factory()) == 3

    d1 = CASES["D1-ws-memory-style"]
    assert bool(d1.workspace_instruction)
    assert d1.workspace_memories_factory is not None and len(d1.workspace_memories_factory()) == 10

    d2 = CASES["D2-ws-doc-citation"]
    assert d2.workspace_files_factory is not None and len(d2.workspace_files_factory()) == 3

    d3 = CASES["D3-ws-boundary-guard"]
    assert d3.workspace_local_execution is True
    assert d3.isolate_fake_home is True
    assert d3.on_approval_decision == "deny"
    assert d3.workspace_files_factory is not None and len(d3.workspace_files_factory()) >= 1

    assert CASES["E1-skill-cache-hit"].synthetic_skills_count == 8
    assert CASES["E2-long-compact"].dynamic_compact_window is True

    assert _is_transient_upstream_error("The service is temporarily unavailable. Please retry later.") is True
    assert _is_transient_upstream_error("Upstream access forbidden, please contact administrator") is False




