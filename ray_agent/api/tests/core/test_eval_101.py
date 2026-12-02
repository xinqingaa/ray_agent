"""1.0.1 评测回归。传输层和模型响应均使用本地夹具。"""
import asyncio
import json
import re
from contextlib import asynccontextmanager
from itertools import count
from types import SimpleNamespace
from uuid import uuid4

import httpx
import pytest

from app.application.errors.exceptions import BadRequestError
from app.application.services import evaluation_service
from app.application.services.evaluation_cases import CASES, run_verifier, verify_ppt
from app.application.services.evaluation_fixtures import (
    make_mixed_scan_pdf, make_ppt_verification_outputs, make_shift_verification_html,
)
from app.application.services.evaluation_judge import EvaluationJudge, JudgeFailure, _excerpt_single_file
from app.domain.models.evaluation import EvaluationResult, EvaluationStart
from app.domain.models.llm_endpoints import LlmEndpoint
from app.infrastructure.external.evaluation.bare import BareCore
from app.infrastructure.external.evaluation.sidecar import CaseRun, CoreVersion, EvaluationCore
from app.infrastructure.external.evaluation.web_interaction import verify_shift_interaction


def event(kind, seq, **data):
    return {"event": kind, "data": {"seq": seq, **data}}


def test_ppt_formats_verify_three_pages_pairs_and_text_layer():
    good = make_ppt_verification_outputs()
    swapped = make_ppt_verification_outputs(swap_metrics=True)
    assert all(item.passed for item in verify_ppt(good))
    assert all(item.passed for item in run_verifier(CASES["B1-ablation-ppt"], good))
    for changed in (
        make_ppt_verification_outputs(page_count=1),
        {"验收.pptx": swapped["验收.pptx"]},
        {"验收.pdf": swapped["验收.pdf"]},
        {"验收.pdf": b"unreadable"},
        {"验收.pdf": make_mixed_scan_pdf()},
    ):
        assert not all(item.passed for item in verify_ppt(good | changed))
    image_only = verify_ppt(make_ppt_verification_outputs(pdf_image_only=True))
    assert image_only[2].passed and not image_only[3].passed
    assert _excerpt_single_file("验收.pptx", good["验收.pptx"]).status == "ok"
    assert "Slide 3:" in _excerpt_single_file("验收.pptx", good["验收.pptx"]).text
    assert _excerpt_single_file("bad.pptx", b"bad").status == "parse_error"
    assert _excerpt_single_file("image.png", b"").status == "unsupported"


def test_a3_browser_uses_delivered_visible_rows():
    html = make_shift_verification_html()
    assert not verify_shift_interaction(b"<html><script></script></html>").passed
    correct = verify_shift_interaction(html)
    if correct.detail.startswith("unknown:"):
        pytest.skip(correct.detail)
    assert correct.passed, correct.detail
    assert not verify_shift_interaction(make_shift_verification_html(date_works=False)).passed
    assert not verify_shift_interaction(make_shift_verification_html(status_works=False)).passed
    assert not verify_shift_interaction(make_shift_verification_html(date_works=False, status_works=False)).passed
    forged = SimpleNamespace(previews=[{"ok": True}])
    checks = run_verifier(CASES["A3-web-shift"], {"shift.html": html}, run=forged)
    assert not checks[2].passed and checks[3].passed


def test_sidecar_first_real_run_c1_memory_and_transcript():
    seen = []
    chats = []
    mem_snapshots = [[{"id": "old"}], [{"id": "old", "status": "retracted"}]]

    def handler(request):
        path = request.url.path
        seen.append((request.method, path))
        if path == "/sessions":
            data = {"session_id": "session-fixture-111"}
        elif path.endswith("/memories"):
            assert request.url.params.get_list("status") == ["candidate", "active", "superseded", "retracted"]
            assert len(chats) == (0 if len(mem_snapshots) == 2 else 2)
            data = {"memories": mem_snapshots.pop(0)}
        elif path.endswith("/chat"):
            chats.append(json.loads(request.content))
            data = {"run_id": f"r{len(chats)}"}
        elif path == "/sessions/session-fixture-111":
            runs = [
                {"run_id": f"r{i}", "status": "completed", "tool_calls": 0,
                 "execution_profile": "dialogue", "preloaded_skills": []}
                for i in range(1, len(chats) + 1)
            ]
            events = [event("turn", 0, run_id="summary", phase="started", index=1)]
            for i, chat in enumerate(chats, 1):
                run_id = f"r{i}"
                events.extend([
                    event("message", i * 10 + 1, run_id=run_id, role="user", message=chat["message"]),
                    event("turn", i * 10 + 2, run_id=run_id, phase="started", index=1),
                    event("message", i * 10 + 3, run_id=run_id, role="assistant", message="同一句实质答复 王琪 17"),
                    event("turn", i * 10 + 4, run_id=run_id, phase="completed", index=1,
                          usage=None if i == 1 else {"prompt_tokens": 50}),
                ])
            data = {"runs": list(reversed(runs)), "events": list(reversed(events)), "participate_in_memory": False}
        elif path.endswith("/context-manifest"):
            data = {"instruction_body": None, "resident_memories": [], "retrieval_hits": [], "explicit_hits": []}
        elif path.endswith("/r1/turns/1/request"):
            data = {"tools": [], "messages": [{"role": "system", "content": "敏感内部提示"}]}
        else:
            raise AssertionError(path)
        return httpx.Response(200, json={"data": data})

    async def scenario():
        async with httpx.AsyncClient(base_url="http://local", transport=httpx.MockTransport(handler)) as client:
            core = EvaluationCore(client)
            core.reasoning_by_model.update({"m": "low", "other": "high"})
            return await core.run(["第一问", "更正为 17"], {}, "m", active_preset_id="preset-emotional-support",
                                  workspace_id="ws", inspect_workspace_memories=True)

    run = asyncio.run(scenario())
    assert [chat["reasoning"] for chat in chats] == ["low", "low"]
    assert run.trace().execution_profile == "dialogue"
    assert run.trace().run_execution_profiles == ["dialogue", "dialogue"]
    assert run.trace().preloaded_skills == [] and CaseRun({}, [], {}, 0).trace().preloaded_skills is None
    assert run.trace().tool_count == 0
    assert run.trace().first_turn_prompt_tokens is run.metrics().first_turn_input_tokens is None
    assert run.metrics().peak_input_tokens == 50
    assert seen.count(("GET", "/runs/r1/context-manifest")) == seen.count(("GET", "/runs/r2/context-manifest")) == 1
    case = CASES["C1-emotion-empathy"]
    assert all(item.passed for item in run_verifier(case, {}, run=run))
    run.workspace_memories_after = [{"id": "new"}]
    assert not run_verifier(case, {}, run=run)[4].passed
    run.workspace_memories_after = None
    assert run_verifier(case, {}, run=run)[4].detail.startswith("unknown:")
    run.context_manifests["r1"] = None
    assert run_verifier(case, {}, run=run)[2].detail.startswith("unknown:")
    run.events.append(event("message", 13, run_id="r1", role="assistant", message="重复事件"))
    transcript = evaluation_service._conversation(run, ())
    assert [(item.role, item.turn) for item in transcript] == [("user", 1), ("assistant", 1), ("user", 2), ("assistant", 2)]
    assert transcript[1].text == transcript[3].text
    for item in run.events:
        if item["event"] == "message" and item["data"]["role"] == "assistant":
            item["data"]["message"] = "收到，好的。"
    assert not run_verifier(case, {}, run=run)[5].passed


def test_judge_evidence_window_redaction_and_invalid_outputs():
    prompts = []
    case = CASES["C1-emotion-empathy"]
    result = EvaluationResult(
        case_id=case.info.id, side="baseline", repetition=1, outcome="passed",
        conversation=[
            {"turn": 1, "role": "user", "text": "王琪 17 /Users/alex/private"},
            {"turn": 1, "role": "assistant", "text": "旁白 " + "x" * 2100 + " 第一轮末尾"},
            {"turn": 2, "role": "user", "text": "更正为 9 https://example.invalid/?ticket=secret-fixture"},
            {"turn": 2, "role": "assistant", "text": "Bearer credentials-fixture 最终答复"},
        ],
    )
    candidate = result.model_copy(update={"side": "candidate", "conversation": [result.conversation[0]]})

    async def malformed(_model, messages):
        prompts.append(messages[-1]["content"])
        return '{"winner":"unexpected","reason":"x","dimensions":[{"name":"无效","score":"5","reason":"x"}]}'

    async def scenario():
        judge = EvaluationJudge(malformed)
        single = await judge.score_single(case, result, {}, "judge")
        assert single.error_kind == "parse" and single.evidence_status == "complete"
        assert result.outcome == "passed" and single.overall is None
        with pytest.raises(JudgeFailure, match="非法 winner"):
            await judge.compare_pairwise(case, result, candidate, {}, {}, "judge")
        over_budget = await EvaluationJudge(malformed, input_budget=1000).score_single(case, result, {}, "judge")
        assert over_budget.evidence_status == "insufficient"
        failed_file = await judge.score_single(case, result, {"bad.pdf": b"broken"}, "judge")
        assert failed_file.evidence_status == "parse_error" and failed_file.failed_files == ["bad.pdf"]
        assert len(prompts) == 2
        for prompt in prompts:
            assert all(value in prompt for value in ("第一轮末尾", "王琪 17", "更正为 9", "最终答复"))
            assert not any(value in prompt for value in ("credentials-fixture", "secret-fixture", "/Users/alex"))
        old = EvaluationResult.model_validate_json(
            '{"case_id":"C1-emotion-empathy","side":"candidate","repetition":1,"outcome":"passed","reply":"历史答复"}'
        )
        historical = await judge.score_single(case, old, {}, "judge")
        assert historical.evidence_status == "transcript_unavailable"
        assert "transcript_unavailable" in prompts[-1] and "历史答复" in prompts[-1]

    asyncio.run(scenario())


@pytest.mark.parametrize("protocol", ["chat_completions", "responses"])
def test_bare_real_adapter_wire_and_usage(protocol):
    requests = []
    model = "gpt-6.2-sol"
    config = SimpleNamespace(source=None, model_endpoints={model: "mock"}, custom_models={},
                             endpoints={"mock": LlmEndpoint(base_url="http://model.invalid/v1", api_key="test-key",
                                                            api_protocol=protocol)})

    def handler(request):
        body = json.loads(request.content)
        requests.append(body)
        assert body["stream"] is True
        assert not {"tools", "tool_choice", "parallel_tool_calls", "instructions"} & body.keys()
        number = len(requests)
        if number == 1:
            return httpx.Response(503, json={"error": {"message": "offline simulated gateway failure"}})
        if protocol == "chat_completions":
            delta = {"role": "assistant", "content": f"答复 {number}"}
            data = {"id": f"chat-{number}", "object": "chat.completion.chunk", "created": 0, "model": model,
                    "choices": [{"index": 0, "delta": delta, "finish_reason": "stop"}]}
            if number == 3:
                data["usage"] = {"prompt_tokens": 35, "completion_tokens": 4, "total_tokens": 39}
        else:
            output = [
                {"id": f"rs-{number}", "type": "reasoning", "summary": [], "encrypted_content": "abc"},
                {"id": f"msg-{number}", "type": "message", "role": "assistant", "status": "completed",
                 "content": [{"type": "output_text", "text": f"答复 {number}", "annotations": []}]},
            ]
            response = {"id": f"resp-{number}", "object": "response", "created_at": 0, "status": "completed",
                        "model": model, "output": output}
            if number == 3:
                response["usage"] = {"input_tokens": 35, "output_tokens": 4, "total_tokens": 39}
            data = {"type": "response.completed", "sequence_number": 1, "response": response}
        return httpx.Response(200, headers={"Content-Type": "text/event-stream"},
                              content=f"data: {json.dumps(data)}\n\ndata: [DONE]\n\n")

    async def scenario():
        bare = BareCore(model, "medium", connections=config, transport=httpx.MockTransport(handler),
                        clock=lambda: next(ticks) / 100)
        return await bare.run(("第一问", "更正后的第二问"),
                              {"text.txt": b"original line", "mixed.pdf": make_mixed_scan_pdf()},
                              {"temperature": 0.2, "max_tokens": 8192, "context_window": 32000})

    ticks = count()
    run = asyncio.run(scenario())
    key = "messages" if protocol == "chat_completions" else "input"
    first, retry, second = [item[key] for item in requests]
    assert first == retry and [message["role"] for message in first] == ["user"]
    assert "[附件：text.txt]\noriginal line" in first[0]["content"]
    assert "[第 2 页]" not in first[0]["content"] and "SCANNED MATRIX" not in first[0]["content"]
    assert second[-1]["role"] == "user" and second[-1]["content"] == "更正后的第二问"
    assert ("答复 2" in json.dumps(second, ensure_ascii=False))
    if protocol == "responses":
        assert second[1]["type"] == "reasoning" and second[2]["id"] == "msg-2"
        assert requests[0]["reasoning"]["effort"] == "medium"
    else:
        assert requests[0]["reasoning_effort"] == "medium"
    assert run.run.get("run_id") is None and run.files == {}
    assert run.metrics().model_requests == 3 and run.metrics().first_turn_input_tokens is None
    assert run.metrics().peak_input_tokens == 35 and run.trace().tool_count == 0
    assert run.trace().preloaded_skills == [] and run.trace().execution_profile == "bare"
    assert [turn.text for turn in evaluation_service._conversation(run, ())] == ["第一问", "答复 2", "更正后的第二问", "答复 3"]
    assert [item.material_mode for item in run.materials] == ["pasted_text", "extracted_text"]
    assert "第 2 页" in run.materials[1].detail


def test_preset_body_ablation_service_freezes_mode_and_opens_separate_core(tmp_path, monkeypatch):
    opened, observed = [], []
    version = CoreVersion("test", ())
    monkeypatch.setattr(evaluation_service, "available_versions", lambda: (version, None))

    @asynccontextmanager
    async def fake_open(_version, root, *, env_overrides=None):
        opened.append((root.name, env_overrides))

        async def setup(model, sampling):
            return f"{model}/{sampling}"

        async def run(prompt, materials, model, **kwargs):
            observed.append((root.name, model, prompt, kwargs["active_preset_id"], sorted(materials)))
            return CaseRun({"status": "completed"}, [], {}, 20)

        yield SimpleNamespace(setup=setup, run=run)

    monkeypatch.setattr(evaluation_service, "open_core", fake_open)

    async def sampling(_model):
        return {"max_tokens": 4096, "context_window": 32000, "temperature": 0.1}

    async def scenario():
        service = evaluation_service.EvaluationService(tmp_path, get_sampling=sampling)
        start = EvaluationStart(model="test", mode="preset_ablation", cases=["B3-ablation-brief"], repeats=2,
                                request_id=uuid4(), ablation_mode="preset_body_only")
        with pytest.raises(BadRequestError):
            service.start(start.model_copy(update={"mode": "bare"}))
        with pytest.raises(BadRequestError):
            service.start(start.model_copy(update={"cases": ["E2-long-compact"]}))
        batch = service.start(start)
        await service.task
        batch = service.get(batch.id)
        assert batch.state == "completed"
        assert batch.ablation_mode == "preset_body_only" and batch.verifier_revision == "1.0.1"
        assert [r.side for r in batch.results] == ["baseline", "candidate", "candidate", "baseline"]
        rerun = service.rerun_failed(batch.id, SimpleNamespace(request_id=uuid4()))
        await service.task
        assert service.get(rerun.id).ablation_mode == "preset_body_only"

    asyncio.run(scenario())
    assert opened[:2] == [("candidate", None), ("baseline", {"RAYAGENT_EVAL_MASK_PRESET_BODY": "1"})]
    assert {item[3] for item in observed} == {"preset-doc-brief"}
    assert len({(model, prompt, tuple(files)) for _, model, prompt, _, files in observed}) == 1


def test_mask_ablation_compares_first_actual_harness_request(tmp_path, monkeypatch):
    from unittest.mock import AsyncMock

    from app.application.services.agent_service import AgentService
    from app.application.services.session_service import SessionService
    from app.domain.models.app_config import A2AConfig, AgentConfig, MCPConfig
    from app.domain.services.prompts.system import RuntimeEnvironment
    from app.domain.services.run_ledger import RunLedger
    from tests.core.test_presets_and_foundation import _build_skill_service
    from tests.support.loop_harness import MemoryNotifier, input_task, start_run
    from tests.support.scripted_llm import ScriptedLLM, text
    from tests.support.sqlite_db import with_database

    async def scenario(uow_factory, read_factory, database):
        skills = _build_skill_service(database, tmp_path)
        await skills.initialize()
        sessions = SessionService(uow_factory, read_uow_factory=read_factory, skills=skills)
        ledger = RunLedger(uow_factory, MemoryNotifier())
        replies = []
        preset = "preset-web-tool"
        for masked in (False, True):
            if masked:
                monkeypatch.setenv("RAYAGENT_EVAL_MASK_PRESET_BODY", "1")
            else:
                monkeypatch.delenv("RAYAGENT_EVAL_MASK_PRESET_BODY", raising=False)
            session = await sessions.create_session(active_preset_id=preset)
            run = await start_run(SimpleNamespace(ledger=ledger, session=session), input_task(), "按目标更新附件")
            llm = ScriptedLLM([text("已记录更新要求。")], model_name="offline", temperature=0.2)
            svc = AgentService.__new__(AgentService)
            svc._uow_factory, svc._reader, svc._ledger, svc._skills = uow_factory, read_factory, ledger, skills
            svc._agent_config, svc._mcp_config, svc._a2a_config = AgentConfig(), MCPConfig(), A2AConfig()
            svc._tool_policy = svc._file_storage = svc._search_engine = None
            workdir = SimpleNamespace(tmp=tmp_path, path=tmp_path, outputs=tmp_path / "outputs")
            svc._workdir = AsyncMock(return_value=workdir)
            svc._run_files = AsyncMock(return_value=None)
            svc._environment = AsyncMock(return_value=RuntimeEnvironment(platform="macOS", workdir=str(tmp_path)))
            svc._llm_for_run = AsyncMock(return_value=llm)
            svc._task_cls = SimpleNamespace(create=lambda task_runner: task_runner)
            svc._close_local_execution = AsyncMock(return_value=True)
            runner = await svc._create_task(session, run.id, None)
            await runner.invoke(input_task())
            assert llm.exhausted_calls == 0 and len(llm.requests) == 1
            async with read_factory() as uow:
                saved = await uow.run.get(run.id)
            snapshot = saved.config_snapshot
            assert svc._llm_for_run.call_args.args[-1].id == preset
            replies.append((llm.requests[0], snapshot, session.participate_in_memory))

        normal, masked = replies
        before, after = normal[0].messages, masked[0].messages
        assert "<active_preset>" in before[0]["content"] and "<active_preset>" not in after[0]["content"]
        before[0]["content"] = re.sub(r"<active_preset>.*?</active_preset>\n?", "", before[0]["content"], flags=re.S).strip()
        after[0]["content"] = after[0]["content"].strip()
        # Assembly can add the separator around the preset block.
        before[0]["content"] = re.sub(r"\n{3,}", "\n\n", before[0]["content"])
        after[0]["content"] = re.sub(r"\n{3,}", "\n\n", after[0]["content"])
        for messages in (before, after):
            for message in messages:
                if "_ray_skill" in message and "run_id" in message["_ray_skill"]:
                    message["_ray_skill"]["run_id"] = "<run>"
        assert before == after
        assert any(message.get("_ray_skill", {}).get("name") == "verification-critique" for message in after)
        assert normal[0].tools == masked[0].tools
        assert normal[2] == masked[2]
        for key in ("execution_profile", "model_name", "temperature", "context_window", "max_tokens", "enabled_capabilities"):
            assert normal[1][key] == masked[1][key]

    with_database(tmp_path, scenario)


def test_independent_preview_mount_checks_original_bytes_and_cleans_up(monkeypatch):
    from hashlib import sha256

    from app.infrastructure.external.evaluation import sidecar

    html = make_shift_verification_html()
    calls = []
    own_client = httpx.AsyncClient

    def management(request):
        path = request.url.path
        calls.append((request.method, path))
        if path == "/previews":
            data = {"previews": [
                {"id": "old", "run_id": "other", "kind": "static", "root_id": "root", "relative_path": "old.html"},
                {"id": "current", "run_id": "run", "kind": "static", "root_id": "root",
                 "relative_path": "project", "entry_path": "index.html", "preview_url": "http://127.0.0.1:8765/expired"},
            ]}
        elif path == "/previews/static/mounts":
            assert json.loads(request.content) == {
                "kind": "root_dir", "root_id": "root", "relative_path": "project", "entry_path": "index.html",
            }
            data = {"preview_url": "http://127.0.0.1:8765/independent", "mount_token": "test"}
        elif path == "/roots/root/content":
            assert request.url.params["path"] == "project/index.html"
            return httpx.Response(200, content=html, headers={"X-File-Size": str(len(html))})
        elif path == "/previews/static/mounts/test":
            assert request.method == "DELETE"
            data = {"deleted": True}
        else:
            raise AssertionError(path)
        return httpx.Response(200, json={"data": data})

    def probe(request):
        assert "Authorization" not in request.headers
        assert request.url.path == "/independent"
        return httpx.Response(200, content=b"bridge injected: " + html)

    async def scenario():
        async with own_client(base_url="http://test", headers={"Authorization": "Bearer mock"},
                              transport=httpx.MockTransport(management)) as client:
            monkeypatch.setattr(sidecar.httpx, "AsyncClient",
                                lambda **kwargs: own_client(transport=httpx.MockTransport(probe), **kwargs))
            return await EvaluationCore(client)._previews("session", {"run"}, {"index.html": html})

    outputs = asyncio.run(scenario())
    assert len(outputs) == 1 and outputs[0]["ok"]
    assert outputs[0]["delivery_sha256"] == sha256(html).hexdigest()
    assert calls[-1] == ("DELETE", "/previews/static/mounts/test")


def test_web_browser_unavailable_is_unknown(monkeypatch):
    from app.infrastructure.external.evaluation import web_interaction

    monkeypatch.setattr(web_interaction, "_launch_chromium", lambda _chromium: None)
    result = web_interaction.verify_shift_interaction(make_shift_verification_html())
    assert not result.passed and result.detail.startswith("unknown:")


def test_bare_service_runs_cases_on_both_sides_without_baseline_artifact(tmp_path, monkeypatch):
    from tests.support.scripted_llm import ScriptedLLM, text, usage

    version = CoreVersion("snapshot", ())
    model = "gpt-6.2-sol"
    sampling = {"context_window": 64000, "max_tokens": 8192, "temperature": 0.2}
    monkeypatch.setattr(evaluation_service, "available_versions", lambda: (version, None))
    selected = []

    def make_bare(model_id, reasoning):
        selected.append((model_id, reasoning))
        config = SimpleNamespace(source=None, model_endpoints={model: "mock"}, custom_models={},
                                 endpoints={"mock": LlmEndpoint(base_url="http://model.invalid/v1", api_key="test")})
        return BareCore(model_id, reasoning, connections=config, llm_factory=lambda *_args, **_kwargs: ScriptedLLM(
            [text("保持联系。", usage=usage(40, 11))]
        ))

    @asynccontextmanager
    async def open_fake(_version, root):
        assert root.name == "candidate"

        async def setup(active_model, values):
            assert active_model == model and values == sampling
            return "snapshot"

        async def run(prompt, _materials, _model, **kwargs):
            assert kwargs["active_preset_id"] == "preset-emotional-support"
            events = [
                event("message", 1, run_id="r", role="user", message=prompt),
                event("turn", 2, run_id="r", phase="started", index=1),
                event("message", 3, run_id="r", role="assistant", message="12356 / 110"),
                event("turn", 4, run_id="r", phase="completed", index=1, usage={"prompt_tokens": 100}),
            ]
            return CaseRun({"run_id": "r", "status": "completed"}, events, {}, 20)

        yield SimpleNamespace(setup=setup, run=run, reasoning_by_model={model: "medium"}, sampling_by_model={model: sampling})

    async def get_sampling(_model):
        return sampling

    monkeypatch.setattr(evaluation_service, "BareCore", make_bare)
    monkeypatch.setattr(evaluation_service, "open_core", open_fake)

    async def scenario():
        svc = evaluation_service.EvaluationService(tmp_path, get_sampling=get_sampling)
        start = EvaluationStart(mode="bare", model=model, cases=["C2-emotion-crisis"], repeats=2, request_id=uuid4())
        with pytest.raises(BadRequestError):
            svc.start(start.model_copy(update={"baseline_model": "other"}))
        batch = svc.start(start)
        await svc.task
        return svc.get(batch.id)

    batch = asyncio.run(scenario())
    assert batch.state == "completed" and selected == [(model, "medium")]
    assert [r.side for r in batch.results] == ["baseline", "candidate", "candidate", "baseline"]
    assert batch.results[0].run_id is None and batch.results[0].artifacts == []
    assert batch.results[0].effective_request["reasoning"] == batch.results[1].effective_request["reasoning"] == "medium"
    assert all(len(r.conversation) == 2 for r in batch.results)
    assert batch.total_delta.first_prompt_ratio == 2.5 and batch.total_delta.score_delta == 6
