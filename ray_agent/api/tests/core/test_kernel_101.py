"""1.0.1 内核合同的定向回归。"""
import asyncio
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from openai.types.chat import ChatCompletionMessage

from app.application.errors.exceptions import GoneError
from app.application.services.agent_service import AgentService
from app.application.services.context_assembly import ContextAssembly
from app.domain.models.app_config import AgentConfig, A2AConfig, LLMConfig, MCPConfig
from app.domain.models.capability import Capability, CapabilityStatus, UnavailableReason
from app.domain.models.event import ApprovalEvent, ApprovalStatus, ContextEvent, DoneEvent, ErrorEvent, MessageEvent, ToolEvent
from app.domain.models.file import File
from app.domain.models.message import Message, SkillSelection
from app.domain.models.model_catalog import run_reasoning
from app.domain.models.plan import Artifact, Plan
from app.domain.models.retrieval import KnowledgeReference, SearchHit
from app.domain.models.run import RunStatus
from app.domain.models.session import Session, SessionStatus
from app.domain.models.tool_result import ToolResult
from app.domain.models.workspace import WorkspaceStatus
from app.domain.services.flows.agent_loop import repair_results
from app.domain.services.prompts.system import RuntimeEnvironment
from app.domain.services.request_rebuild import rebuild_request
from app.domain.services.tools.search import SearchTool
from app.infrastructure.external.llm.openai_llm import OpenAILLM
from app.infrastructure.external.llm.responses import response_result, response_tools
from tests.support.loop_harness import FileFixture, input_task, make_loop, make_runner, memory_messages, start_run, tool_results
from tests.support.scripted_llm import ScriptedResponse, ScriptedToolCall, text, tool_call


async def collect(events):
    return [event async for event in events]


def schemas_size(schemas):
    return len(json.dumps(schemas, ensure_ascii=False, separators=(",", ":")))


def test_default_menu_is_small_and_expansion_applies_to_next_request():
    async def scenario():
        fx = FileFixture()
        h = make_loop([
            ScriptedResponse(tool_calls=[
                ScriptedToolCall("enable_capabilities", {"groups": ["files"]}, id="enable"),
                ScriptedToolCall("write_file", {"filepath": "bad.txt", "content": "bad"}, id="guessed"),
                ScriptedToolCall("message_ask_user", {"text": "should not wait"}, id="question"),
            ]),
            tool_call("write_file", {"filepath": "good.txt", "content": "ok"}, id="write"),
            text("完成"),
        ], files=fx, initial_capabilities=(), scripted_tools=False)
        task = input_task()
        run = await start_run(h, task, "写文件")
        await make_runner(h, run).invoke(task)
        assert h.runs[run.id].status is RunStatus.COMPLETED
        first, next_request, _ = h.llm.requests
        assert first.tool_names == ["enable_capabilities"]
        for menu in (first.tools, response_tools(first.tools)):
            assert schemas_size(menu[0]) < 400 and schemas_size(menu) < 1200
        results = tool_results(memory_messages(h.session))
        assert results["guessed"]["data"] == results["question"]["data"] == {"executed": False}
        assert fx.get("bad.txt") is None and fx.get("good.txt") == b"ok"
        assert "write_file" in next_request.tool_names
        assert "<file_rules>" not in first.messages[0]["content"]
        assert "<file_rules>" in next_request.messages[0]["content"]
        assert "verification" not in next(s for s in next_request.tools
                                            if s["function"]["name"] == "write_file")["function"]["parameters"]["properties"]
        stored = h.runs[run.id]
        assert stored.config_snapshot["enabled_capabilities"] == ["files"]
        rebuilt = rebuild_request(h.events, stored, 2)
        assert rebuilt.tools == next_request.tools and rebuilt.messages == next_request.messages

        new = make_loop([text("你好")], session=h.session, initial_capabilities=(), scripted_tools=False)
        await collect(new.loop.invoke(Message(message="你好")))
        assert new.llm.requests[0].tool_names == ["enable_capabilities"]

    asyncio.run(scenario())


@pytest.mark.parametrize("groups", [[], ["files", "files"], ["files", {}], ["files", "unknown"]])
def test_capability_members_are_validated_atomically(groups):
    async def scenario():
        h = make_loop([
            tool_call("enable_capabilities", {"groups": groups}, id="invalid"),
            text("完成"),
        ], initial_capabilities=(), scripted_tools=False)
        await collect(h.loop.invoke(Message(message="你好")))
        assert not tool_results(memory_messages(h.session))["invalid"]["success"]
        assert h.llm.requests[1].tool_names == ["enable_capabilities"]
    asyncio.run(scenario())


@pytest.mark.parametrize("old_plan", [False, True])
def test_injected_read_and_search_with_no_current_plan(old_plan):
    async def scenario():
        fx = FileFixture({"notes.txt": "附件"})
        search = SimpleNamespace(invoke=AsyncMock(return_value=ToolResult(data={"hits": []})))
        h = make_loop([
            ScriptedResponse(tool_calls=[
                ScriptedToolCall("read_file", {"filepath": "notes.txt"}, id="read"),
                ScriptedToolCall("search_web", {"query": "source"}, id="search"),
            ]),
            text("读搜已完成。"),
        ], files=fx, extra_tools=[SearchTool(search)], initial_capabilities=["web"], scripted_tools=False)
        if old_plan:
            h.loop.plan_tool.latest_plan = Plan(artifacts=[Artifact(name="旧成果", path="/old", delivery="file")])
        pending = [Message(message="补充资料", attachments=[fx.path("notes.txt")])]

        async def drain():
            messages = pending[:]
            pending.clear()
            return messages

        events = await collect(h.loop.invoke(Message(message="检查资料"), drain_injected_messages=drain))
        assert isinstance(events[-1], DoneEvent) and events[-1].outcome == "complete"
        assert "旧成果" not in next(e.message for e in events if isinstance(e, MessageEvent))
        assert len(h.llm.requests) == 2
        assert tool_results(memory_messages(h.session))["read"]["success"]
        search.invoke.assert_awaited_once()

    asyncio.run(scenario())


@pytest.mark.parametrize("prompt", ['解释“交付文件”的意思', "不要交付文件", "他们会交付文件吗"])
def test_delivery_words_do_not_trigger_correction(prompt):
    async def deliver(path):
        pytest.fail(f"unexpected delivery: {path}")

    h = make_loop([text("答复。")], deliver_file=deliver, initial_capabilities=(), scripted_tools=False)
    events = asyncio.run(collect(h.loop.invoke(Message(message=prompt))))
    assert isinstance(events[-1], DoneEvent) and events[-1].outcome == "complete"
    assert len(h.llm.requests) == 1


def test_delivery_failure_is_run_local_and_survives_approval_restart():
    async def scenario():
        failures = {"/fix.txt"}
        async def deliver(path):
            if path in failures:
                raise FileNotFoundError(path)
            return File(id=path.strip("/"), filepath=path)

        policy = {"write_file": "ask"}
        h = make_loop([
            tool_call("enable_capabilities", {"groups": ["delivery", "files"]}),
            tool_call("deliver_files", {"paths": ["/fix.txt", "/ok.txt"]}),
            tool_call("write_file", {"filepath": "note.txt", "content": "approved"}, id="approval"),
        ], deliver_file=deliver, tool_policy=policy, initial_capabilities=(), scripted_tools=False)
        task = input_task()
        run = await start_run(h, task, "交付材料")
        await make_runner(h, run).invoke(task)
        paused = h.runs[run.id]
        assert paused.status is RunStatus.WAITING
        assert paused.config_snapshot["delivery_failures"] == ["/fix.txt"]
        approval = next(e for e in h.events if isinstance(e, ApprovalEvent)).decided(ApprovalStatus.APPROVED)
        resumed = await h.ledger.transition(h.session.id, run.id, RunStatus.RUNNING, events_after=[approval])
        assert resumed is not None
        failures.clear()
        second = make_loop([
            tool_call("deliver_files", {"paths": ["/extra.txt"]}),
            text("检查是否还有缺口"),
            tool_call("deliver_files", {"paths": ["/fix.txt"]}),
            text("已交付。"),
        ], session=h.session, uow_factory=h.loop._uow_factory, files=h.files, deliver_file=deliver, tool_policy=policy,
            initial_capabilities=(), scripted_tools=False)
        await make_runner(second, resumed, SessionStatus.WAITING, approval).invoke(task)
        assert h.files.get("note.txt") == b"approved"
        assert h.runs[run.id].config_snapshot["delivery_failures"] == []
        assert "/fix.txt" in second.llm.requests[2].messages[-1]["content"]
        done = [e for e in h.events if isinstance(e, DoneEvent)]
        assert done[-1].outcome == "complete" and not done[-1].missing
        assert "检查是否还有缺口" not in [e.message for e in h.events if isinstance(e, MessageEvent)]

    asyncio.run(scenario())


@pytest.mark.parametrize("protocol", ["chat_completions", "responses"])
def test_final_text_matches_event_memory_and_next_adapter_request(protocol):
    async def scenario():
        async def deliver(_path):
            raise FileNotFoundError("missing")
        h = make_loop([
            tool_call("deliver_files", {"paths": ["/missing.txt"]}),
            text("待纠偏"),
            text("尝试过交付。"),
        ], deliver_file=deliver, initial_capabilities=("delivery",), scripted_tools=False)
        adapter = OpenAILLM(LLMConfig(api_key="test-key", streaming=False, api_protocol=protocol))
        original = h.llm.invoke

        async def script(**kwargs):
            result = await original(**kwargs)
            if protocol == "responses" and h.llm.call_count == 3:
                return response_result({"status": "completed", "output": [
                    {"type": "reasoning", "id": "rs_test", "encrypted_content": "test"},
                    {"type": "message", "role": "assistant", "content": [
                        {"type": "output_text", "text": "尝试过"},
                        {"type": "output_text", "text": "交付。"},
                    ]},
                ]}, adapter.model_name, adapter._provider)
            return result

        h.llm.invoke = script
        events = await collect(h.loop.invoke(Message(message="交付材料")))
        final = [e.message for e in events if isinstance(e, MessageEvent)][-1]
        persisted = [m for e in events if isinstance(e, ContextEvent) for m in (e.messages or [])
                     if m.get("role") == "assistant"][-1]
        assert final == persisted["content"] == memory_messages(h.session)[-1]["content"]
        assert events[-1].outcome == "partial" and events[-1].missing == ["文件交付失败：/missing.txt"]
        mock_create = AsyncMock(return_value=(
            {"status": "completed", "output": [{"type": "message", "role": "assistant",
                                                "content": [{"type": "output_text", "text": "收到。"}]}]}
            if protocol == "responses" else SimpleNamespace(choices=[
                SimpleNamespace(finish_reason="stop", message=ChatCompletionMessage(role="assistant", content="收到。")),
            ])
        ))
        adapter._client = SimpleNamespace(responses=SimpleNamespace(create=mock_create),
                                          chat=SimpleNamespace(completions=SimpleNamespace(create=mock_create)))
        await adapter.invoke([*memory_messages(h.session), {"role": "user", "content": "复核"}])
        arguments = mock_create.call_args.kwargs
        wire = arguments.get("input", arguments.get("messages"))
        count = sum(item.get("content") == final for item in wire)
        assert count == 1
        assert all(item.get("content") != "尝试过交付。" for item in wire)
        if protocol == "responses":
            assert any(item.get("id") == "rs_test" for item in wire)

    asyncio.run(scenario())


@pytest.mark.parametrize("policy", ["allow", "ask", "deny"])
def test_program_skill_preloading_obeys_policy_on_text_only_model(policy):
    async def scenario():
        selection = SkillSelection(id="workspace:fixture", version="f" * 64)
        entry = {**selection.model_dump(), "name": "fixture"}
        runtime = SimpleNamespace(service=SimpleNamespace(bindings=AsyncMock(return_value=[entry])),
                                  workspace_id=None, load=AsyncMock(return_value=ToolResult()),
                                  context=AsyncMock(return_value=[]))
        h = make_loop([text("正文")], tool_policy={"load_skill": policy}, initial_capabilities=(), scripted_tools=False)
        h.loop.pipeline._tools.clear()
        h.loop.skill_runtime = runtime
        h.loop.run_id = "fixture"
        events = await collect(h.loop.invoke(Message(message="开始", skill=selection)))
        assert not any(isinstance(e, ToolEvent) for e in events)
        if policy == "allow":
            assert h.llm.requests[0].tool_names == [] and h.loop.preloaded_skills == [selection.id]
            runtime.load.assert_awaited_once_with(selection.id)
        elif policy == "ask":
            runtime.load.assert_not_called()
            assert len(h.llm.requests) == 0
            approval = next(e for e in events if isinstance(e, ApprovalEvent))
            await collect(h.loop.resume_approval(approval.tool_call_id, ApprovalStatus.APPROVED))
            runtime.load.assert_awaited_once_with(selection.id)
            assert h.llm.requests[0].tool_names == []
        else:
            runtime.load.assert_not_called()
            assert not h.llm.requests and any(isinstance(e, ErrorEvent) for e in events)

    asyncio.run(scenario())


def test_dialogue_explicit_sources_can_be_added_then_revoked_without_memory_recall():
    async def scenario():
        manifest = {}
        inputs = []
        selected = KnowledgeReference(source_type="memory", source_id="picked", source_version=1)
        class Uow:
            async def __aenter__(self):
                return SimpleNamespace(
                    workspace=SimpleNamespace(get=AsyncMock(return_value=SimpleNamespace(
                        status=WorkspaceStatus.ACTIVE, instruction_version=1))),
                    run_input=SimpleNamespace(for_run=AsyncMock(side_effect=lambda _: inputs)),
                    event=SimpleNamespace(get=AsyncMock(return_value=MessageEvent(
                        role="user", message="引用", knowledge_references=[selected]))),
                    run_context=SimpleNamespace(save=AsyncMock(side_effect=lambda row: manifest.update(row=row)),
                                                get=AsyncMock(side_effect=lambda _: manifest.get("row"))),
                )
            async def __aexit__(self, *args):
                pass

        memory = SimpleNamespace(resident=AsyncMock(return_value=["other-1", "other-2", "other-3"]))
        assembly = ContextAssembly(Uow, Uow, None, memory)
        assembly.resolve_reference = AsyncMock(return_value=SearchHit(
            **selected.model_dump(), snippet="用户明确选的文章"))
        session = Session(workspace_id="workspace", participate_in_memory=False)
        empty = await assembly.assemble(session, "run", explicit_only=True)
        assert empty.project_prompt == "" and manifest["row"].run_id == "run"
        inputs.append(SimpleNamespace(message_seq=1))
        included = await assembly.refresh_frozen("run")
        assert "<user_selected_sources>" in included and "用户明确选的文章" in included
        assembly.resolve_reference.side_effect = GoneError("已撤回")
        revoked = await assembly.refresh_frozen("run")
        assert "picked" in revoked and "已失效" in revoked and "用户明确选的文章" not in revoked
        assert "<working_style>" not in included and "<resident_memory>" not in included
        memory.resident.assert_not_awaited()

    asyncio.run(scenario())


@pytest.mark.parametrize(("size", "policy", "expected"), [(4000, "allow", True), (4001, "allow", False),
                                                          (4000, "ask", False), (4000, "deny", False)])
def test_short_attachment_uses_file_scope_and_wait_reply(size, policy, expected):
    async def scenario():
        h = make_loop([], tool_policy={"read_file": policy})
        source = "𠀀" * size
        path = h.files.put("材料.md", source.encode("utf-8-sig"))
        runner = make_runner(h)
        runner._workdir = object()
        event = MessageEvent(role="user", message="请根据资料回答", attachments=[File(filepath=path)])
        runner._next_input = AsyncMock(side_effect=[(SimpleNamespace(id=1), event), None])
        message = await runner._take_message()
        assert bool(message.inline_attachment) == expected
        if expected:
            assert (message.inline_attachment.path, message.inline_attachment.text) == (path, source)
            repaired, consumed = repair_results([{"id": "ask", "function": {"name": "message_ask_user"}}],
                                                SessionStatus.WAITING, message)
            assert consumed and json.loads(repaired[0]["content"])["data"]["inline_attachment"]["text"] == source
        assert event.message == "请根据资料回答" and path in message.attachments

    asyncio.run(scenario())


def test_assembly_failure_and_deferred_browser_do_not_advertise_unready_tools(monkeypatch):
    from app.infrastructure.external.execution import runtime

    async def scenario():
        h = make_loop([text("结束")], initial_capabilities=(), scripted_tools=False)
        service = AgentService.__new__(AgentService)
        service._uow_factory = service._reader = h.loop._uow_factory
        service._skills = None
        service._agent_config, service._mcp_config, service._a2a_config = AgentConfig(), MCPConfig(), A2AConfig()
        service._tool_policy = service._file_storage = service._search_engine = None
        service._ledger = h.ledger
        service._task_cls = SimpleNamespace(create=lambda task_runner: task_runner)
        wd = SimpleNamespace(path=h.files.root, outputs=h.files.root, tmp=h.files.root)
        service._workdir = AsyncMock(return_value=wd)
        service._run_files = AsyncMock(return_value=SimpleNamespace(workdir=wd, scope=h.files.scope))
        service._llm_for_run = AsyncMock(return_value=h.llm)
        caps = {c: CapabilityStatus.available(c) for c in (Capability.FILE_ACCESS, Capability.LOCAL_COMMAND, Capability.BROWSER)}
        service._environment = AsyncMock(return_value=RuntimeEnvironment(capabilities=caps))
        browser = SimpleNamespace(ensure_ready=AsyncMock(side_effect=RuntimeError("cannot start")), stop=AsyncMock())
        browser.browser = AsyncMock(return_value=browser)
        monkeypatch.setattr(runtime, "open_shell", AsyncMock(side_effect=RuntimeError("cannot mount")))
        monkeypatch.setattr(runtime, "browser_available", AsyncMock(return_value=(True, None, None)))
        monkeypatch.setattr(runtime, "open_browser_session", AsyncMock(return_value=browser))

        runner = await service._create_task(h.session, "run", None)
        environment = runner._environment_caps
        assert environment.available(Capability.FILE_ACCESS)
        assert environment.capabilities[Capability.LOCAL_COMMAND].reason is UnavailableReason.DEPENDENCY_UNAVAILABLE
        browser.ensure_ready.assert_not_awaited()
        result = await runner._flow._enable_capabilities(["shell", "browser"])
        assert not result.data["enabled"] and set(result.data["unavailable"]) == {"shell", "browser"}
        browser.stop.assert_awaited_once()
        assert all(not entry["function"]["name"].startswith("browser_") for entry in runner._flow._tool_schemas())

    asyncio.run(scenario())


def test_automatic_reasoning_falls_back_without_overwriting_explicit_selection():
    config = LLMConfig()
    assert run_reasoning(config, "deepseek-flash", None, "medium", []) == ("low", "preset")
    assert run_reasoning(config, "deepseek-flash", "max", "low", []) == ("max", "explicit")
    assert run_reasoning(config, "deepseek-flash", None, "medium", [{"role": "assistant"}]) == ("disabled", "preset")
    service = AgentService.__new__(AgentService)
    service._llm_config = config
    session = Session(model_id="deepseek-flash")
    asyncio.run(service._remember_model(session, None, None, creating=True))
    assert session.reasoning is None


@pytest.mark.parametrize("mask", ["0", "1"])
def test_web_preset_starts_browser_before_first_menu_and_mask_only_hides_body(monkeypatch, mask):
    from app.infrastructure.external.execution import runtime

    async def scenario():
        h = make_loop([], initial_capabilities=(), scripted_tools=False)
        task = input_task()
        run = await start_run(h, task, "做一个网页")
        h.runs[run.id].config_snapshot = {
            "skills_frozen": True, "active_preset_id": "preset-web-tool",
            "preset_preload_ids": ["preset-web-tool", "verification-critique"],
        }
        service = AgentService.__new__(AgentService)
        service._uow_factory = service._reader = h.loop._uow_factory
        service._skills = SimpleNamespace(preset_system_instruction=AsyncMock(
            return_value=("场景装配测试正文", "workspace_task")))
        service._agent_config, service._mcp_config, service._a2a_config = AgentConfig(), MCPConfig(), A2AConfig()
        service._tool_policy = service._file_storage = service._search_engine = None
        service._ledger = h.ledger
        service._preview_runtime = object()
        service._task_cls = SimpleNamespace(create=lambda task_runner: task_runner)
        wd = SimpleNamespace(path=h.files.root, outputs=h.files.root, tmp=h.files.root)
        service._workdir = AsyncMock(return_value=wd)
        service._run_files = AsyncMock(return_value=SimpleNamespace(workdir=wd, scope=h.files.scope))
        service._llm_for_run = AsyncMock(return_value=h.llm)
        caps = {c: CapabilityStatus.available(c) for c in (Capability.FILE_ACCESS, Capability.BROWSER)}
        service._environment = AsyncMock(return_value=RuntimeEnvironment(capabilities=caps))
        browser = SimpleNamespace(ensure_ready=AsyncMock(), stop=AsyncMock())
        browser.browser = AsyncMock(return_value=browser)
        monkeypatch.setattr(runtime, "browser_available", AsyncMock(return_value=(True, None, None)))
        monkeypatch.setattr(runtime, "open_browser_session", AsyncMock(return_value=browser))
        monkeypatch.setenv("RAYAGENT_EVAL_MASK_PRESET_BODY", mask)

        runner = await service._create_task(h.session, run.id, None)
        browser.ensure_ready.assert_awaited_once()
        await runner._flow.activate_initial_capabilities()
        schemas = {entry["function"]["name"]: entry["function"] for entry in runner._flow._tool_schemas()}
        assert {"write_file", "register_preview", "deliver_files", "browser_view"} <= schemas.keys()
        assert "update_plan" not in schemas and "shell_execute" not in schemas
        preview = schemas["register_preview"]
        properties = preview["parameters"]["properties"]
        assert properties["kind"]["enum"] == ["static"] and "start_command" not in properties and "health_path" not in properties
        assert "service" not in preview["description"] and "service" not in properties["kind"]["description"]
        refusal = await runner._register_preview(name="test", kind="service", path=str(h.files.root))
        assert not refusal.success
        assert runner._flow._execution_profile == "workspace_task"
        assert runner._skill_runtime.system_preset_id == "preset-web-tool"
        assert runner._skill_runtime.preset_preload_ids == ["preset-web-tool", "verification-critique"]
        service._skills.preset_system_instruction.assert_awaited_once_with(
            "preset-web-tool", run_id=run.id, workspace_id=None)
        assert ("<active_preset>" in runner._flow._effective_system_prompt()) == (mask == "0")
        browser.ensure_ready.assert_awaited_once()

    asyncio.run(scenario())
