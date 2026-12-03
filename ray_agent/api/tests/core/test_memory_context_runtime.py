"""运行与工作区记忆的衔接：背景段进入系统提示并随运行冻结、记忆工具经真实循环写入、运行完成时同事务登记任务、
续接前移除已撤回的内容。真实 SQLite 业务库，脚本化模型。"""
import pytest

from app.application.errors.exceptions import GoneError, NotFoundError
from app.application.services.workspace_memory_runtime import BoundWorkspaceMemory
from app.domain.models.event import MessageEvent, ToolEvent, ToolEventStatus
from app.domain.models.operation import OperationKind, OperationStatus
from app.domain.models.retrieval import KnowledgeReference, SearchHit
from app.domain.models.run import RunStatus
from app.domain.models.run_context import ResidentMemoryRef, RunContextManifest
from app.domain.models.run_input import RunInput
from app.domain.models.session_summary_record import SessionSummaryRecord
from app.domain.models.tool_result import ToolResult
from app.domain.models.workspace_memory import ExtractionCommitStatus, MemoryOrigin, MemoryStatus, MemoryType
from app.domain.services.memory_rules import ExtractionAction, ExtractionDecision
from app.domain.services.run_ledger import RunLedger
from app.domain.services.tools.memory import workspace_toolkits
from tests.support.loop_harness import input_task, make_loop, make_runner, start_run
from tests.support.memory_env import MemEnv
from tests.support.scripted_llm import text, tool_call
from tests.support.sqlite_db import with_database


def scenario(tmp_path, body):
    async def run(uow_factory, read_factory, database):
        await body(MemEnv(uow_factory, read_factory), uow_factory, read_factory)
    with_database(tmp_path, run, timeout=60)


def test_citation_sources_preserve_order_across_manifest_and_successful_tool_receipts(tmp_path):
    async def body(env: MemEnv, uow_factory, read_factory):
        workspace = await env.workspace()
        session = await env.session(workspace.id)
        ledger = RunLedger(uow_factory)
        excluded = {"items": [{"id": "excluded", "version": 1}]}

        def receipt(toolkit, function, data, *, status=ToolEventStatus.CALLED, success=True):
            return ToolEvent(tool_call_id=function, tool_name=toolkit, function_name=function,
                             function_args={}, status=status, function_result=ToolResult(success=success, data=data))

        previous = await ledger.start(session.id, events_after=[receipt("memory", "memory_list", excluded)])
        await ledger.transition(session.id, previous.id, RunStatus.COMPLETED)
        run = await ledger.start(session.id)

        def ref(kind, identity, version=1):
            return KnowledgeReference(source_type=kind, source_id=identity, source_version=version)

        def hit(reference):
            return SearchHit(**reference.model_dump(), snippet="正文")

        retired = ref("document_chunk", "retired")
        selected = ref("document_chunk", "shared")
        recalled = ref("memory", "shared")
        summary = ref("session_summary", "summary")
        resident = ref("memory", "resident", 3)
        manifest = RunContextManifest(
            run_id=run.id, session_id=session.id, workspace_id=workspace.id,
            retired_document_refs=[retired],
            explicit_hits=[hit(selected)],
            retrieval_hits=[hit(recalled), hit(summary), hit(selected)],
            resident_memories=[ResidentMemoryRef(memory_id=resident.source_id, version=resident.source_version,
                                                 content="常驻正文", memory_type="fact", certainty="user_confirmed")],
        )

        read = ref("document_chunk", "shared", 2)
        search_only = [ref("document_chunk", "found-file"), ref("memory", "found-memory"),
                       ref("session_summary", "found-summary")]
        listed = ref("memory", "listed", 2)
        other_listed = ref("memory", "other-listed")
        search_data = {"hits": [
            *(item.model_dump(mode="json") for item in [summary, resident, read, *search_only]),
            {"source_type": "unknown", "source_id": "unknown", "source_version": 1},
            {"source_type": "memory", "source_id": "", "source_version": 1},
            {"source_type": "memory", "source_id": "x" * 129, "source_version": 1},
            {"source_type": "memory", "source_id": "zero-version", "source_version": 0},
            {"source_type": "memory", "source_id": "string-version", "source_version": "1"},
            {"source_type": "memory", "source_id": "bool-version", "source_version": True},
            None,
        ]}
        await ledger.append(session.id, [
            receipt("knowledge", "knowledge_read", {"source_type": "document_chunk", "source_id": read.source_id,
                                                   "revision": read.source_version}),
            receipt("knowledge", "knowledge_search", search_data),
            receipt("memory", "memory_list", {"memories": [
                {"id": resident.source_id, "version": resident.source_version},
                {"id": listed.source_id, "version": listed.source_version},
                {"id": "invalid", "version": 1.5},
            ]}),
            receipt("memory", "memory_list", {"items": [{"id": other_listed.source_id, "version": 1}]}),
            receipt("knowledge", "knowledge_search", {"hits": 1}),
            receipt("memory", "memory_list", excluded, status=ToolEventStatus.CALLING),
            receipt("memory", "memory_list", excluded, success=False),
            receipt("knowledge", "memory_list", excluded),
        ], run_id=run.id)

        assert await env.assembly.citation_sources(manifest) == [
            retired, selected, recalled, summary, resident, read, *search_only, listed, other_listed,
        ]

    scenario(tmp_path, body)


def test_citation_readback_checks_workspace_memory_version_and_summary_access(tmp_path):
    async def body(env: MemEnv, uow_factory, read_factory):
        workspace, foreign = await env.workspace("来源"), await env.workspace("其他")
        changed = await env.memory.create(workspace.id, "待更新")
        retracted = await env.memory.create(workspace.id, "待撤回")
        origin, consumer = await env.session(workspace.id), await env.session(workspace.id)
        record = SessionSummaryRecord(session_id=origin.id, workspace_id=workspace.id,
                                      body="来源摘要", source_seq=3)
        async with uow_factory() as uow:
            await uow.summary.save(record)
            await env.retrieval.index_summary(uow, record)

        manifest = (await env.assembly.assemble(consumer, "run-citations", "来源摘要")).manifest
        refs = {ref.source_id: ref for ref in await env.assembly.citation_sources(manifest)}
        for identity, snippet in [(changed.id, changed.content), (retracted.id, retracted.content),
                                  (origin.id, record.body)]:
            assert (await env.assembly.source(workspace.id, refs[identity])).snippet == snippet
            with pytest.raises(NotFoundError):
                await env.assembly.source(foreign.id, refs[identity])
        assert await env.assembly.readable_summary_sources(manifest) == [origin.id]
        assert await env.assembly.readable_summary_sources(manifest.model_copy(update={"workspace_id": foreign.id})) == []

        current = await env.memory.edit(workspace.id, changed.id, changed.version, content="已更新")
        await env.memory.retract(workspace.id, retracted.id)
        await env.memory.set_session_participation(origin.id, False)
        for identity in (changed.id, retracted.id, origin.id):
            with pytest.raises(GoneError):
                await env.assembly.source(workspace.id, refs[identity])
        assert (await env.assembly.source(workspace.id, refs[changed.id].model_copy(
            update={"source_version": current.version}))).snippet == current.content
        assert await env.assembly.readable_summary_sources(manifest) == []

        await env.memory.set_session_participation(origin.id, True)
        assert await env.assembly.readable_summary_sources(manifest) == []
        with pytest.raises(GoneError):
            await env.assembly.source(workspace.id, refs[origin.id])
        new_manifest = (await env.assembly.assemble(consumer, "run-citations-current", "来源摘要")).manifest
        assert await env.assembly.readable_summary_sources(new_manifest) == [origin.id]

    scenario(tmp_path, body)


@pytest.mark.parametrize(("length", "count", "expected"), [(800, 1, 800), (4500, 1, 4000), (4500, 2, 2000), (4500, 8, 500)])
def test_explicit_references_share_budget_with_existing_and_duplicate_hits(tmp_path, monkeypatch, length, count, expected):
    async def body(env: MemEnv, uow_factory, read_factory):
        workspace = await env.workspace("引用预算")
        session = await env.session(workspace.id)
        refs = [KnowledgeReference(source_type="document_chunk", source_id=str(i), source_version=1)
                for i in range(count)]

        async def resolve(uow, workspace_id, ref, **kwargs):
            return SearchHit(**ref.model_dump(), snippet="文" * length)

        monkeypatch.setattr(env.assembly, "resolve_reference", resolve)
        ledger = RunLedger(uow_factory)

        async def accept(uow, event):
            await env.assembly.accept_references(uow, session, event.knowledge_references, run_id=event.run_id)
            await uow.run_input.add(RunInput(session_id=session.id, run_id=event.run_id, message_seq=event.seq))

        first = MessageEvent(role="user", message="先看一份", knowledge_references=refs[:1])
        run = await ledger.start(session.id, events_after=[first], apply=lambda uow: accept(uow, first))
        await env.assembly.assemble(session, run.id, explicit_only=True)
        if count > 1:
            added = MessageEvent(role="user", message="补充引用", knowledge_references=refs)
            await ledger.append(session.id, [added], run_id=run.id, apply=lambda uow: accept(uow, added))
            await env.assembly.refresh_frozen(run.id)

        manifest = await env.assembly.manifest(run.id)
        suffix = "…（已截断，完整内容请查看原文）" if length > expected else ""
        assert [hit.snippet for hit in manifest.explicit_hits] == ["文" * (expected - len(suffix)) + suffix] * count

    scenario(tmp_path, body)


def test_workspace_run_gets_background_tools_and_post_run_jobs_then_frozen_refresh(tmp_path):
    async def body(env: MemEnv, uow_factory, read_factory):
        ws = await env.workspace("运行衔接")
        other = await env.workspace("别的工作区")
        await env.style.publish(ws.id, "回答前先复述需求", None)
        resident = await env.memory.create(ws.id, "预算上限是十万元", "constraint")
        await env.memory.create(other.id, "别处的预算上限是一百万元", "constraint")
        session = await env.session(ws.id)
        port = BoundWorkspaceMemory(ws.id, session.id, "run-x", env.memory, env.retrieval, env.style)

        h = make_loop([tool_call("memory_remember", {"content": "报告使用 A4 纸", "memory_type": "preference"}, id="m1"),
                       tool_call("knowledge_search", {"query": "预算上限"}, id="k1"),
                       text("已记住")],
                      session=session, uow_factory=uow_factory, extra_tools=workspace_toolkits(port))
        started = await start_run(h, input_task(), "预算上限是多少？顺便记住报告用 A4 纸")
        assembled = await env.assembly.assemble(session, started.id)
        assert "回答前先复述需求" in assembled.project_prompt and resident.id in assembled.project_prompt
        assert "一百万" not in assembled.project_prompt
        h.loop.project_prompt = assembled.project_prompt
        runner = make_runner(h, run=started)
        runner._completion = env.runtime
        await runner.invoke(input_task())

        async with read_factory() as uow:
            run = await uow.run.get(started.id)
            memories = await uow.memory.list(ws.id)
            summary_job = await uow.job.latest(OperationKind.SESSION_SUMMARY)
            extraction_job = await uow.job.latest(OperationKind.MEMORY_EXTRACTION)
            foreign = await uow.memory.list(other.id)
        assert run.status is RunStatus.COMPLETED, run.reason
        # 背景段进入实际发送的系统提示并被快照冻结；清单可按运行读回
        assert "<working_style" in run.config_snapshot["system_prompt"]
        assert "默认在对应句末附 [出处](#rayagent-source-来源ID)" in run.config_snapshot["system_prompt"]
        assert run.config_snapshot["project_prompt"] == assembled.project_prompt
        manifest = await env.assembly.manifest(started.id)
        assert manifest.instruction_version == 1 and [m.memory_id for m in manifest.resident_memories] == [resident.id]
        # 记忆工具写入本会话的工作区：用户要求下的 Agent 写入，未标为用户确认
        written = next(m for m in memories if m.content == "报告使用 A4 纸")
        assert written.origin is MemoryOrigin.AGENT_REQUESTED and written.certainty.value == "material_stated"
        assert len(foreign) == 1  # 别的工作区没有被写入
        # 运行正常结束的同一事务登记了摘要与提炼任务
        assert summary_job.status is OperationStatus.QUEUED and summary_job.scope.workspace_id == ws.id
        assert extraction_job.payload["session_id"] == session.id and extraction_job.payload["source_seq_end"] >= 1
        async with read_factory() as uow:
            record = await uow.memory.get_extraction_by_operation(extraction_job.operation_id)
        assert record is not None and record.generation == 1
        assert await env.memory.extraction_result(ws.id, session.id, record.source_seq_end) == (ExtractionCommitStatus.PENDING, [])
        result = await env.memory.commit_extraction(record.id, [
            ExtractionDecision(action=ExtractionAction.ADD, content="报告使用 A4 纸", memory_type=MemoryType.PREFERENCE),
            ExtractionDecision(action=ExtractionAction.ADD, content="表格标题采用概览", memory_type=MemoryType.PREFERENCE),
        ])
        state, added = await env.memory.extraction_result(ws.id, session.id, record.source_seq_end)
        assert state is ExtractionCommitStatus.COMMITTED
        assert [entry.id for entry in added] == result.created and len(added) == 1

        # 撤回常驻记忆后，续接前冻结的背景移除它，清单记录修订，快照同步更新
        await env.memory.retract(ws.id, resident.id)
        resumed = make_runner(h, run=run)
        resumed._context_refresh = env.runtime.refresh
        resumed._next_turn = run.turns + 1
        await resumed._prepare_run()
        async with read_factory() as uow:
            revised = await uow.run.get(started.id)
        assert resident.id not in revised.config_snapshot["system_prompt"]
        assert resident.id not in revised.config_snapshot["project_prompt"]
        assert "回答前先复述需求" in revised.config_snapshot["system_prompt"]
        assert revised.config_snapshot["context_revisions"][0]["reason"] == "unavailable_after_freeze"
        manifest = await env.assembly.manifest(started.id)
        assert manifest.resident_memories == [] and manifest.omissions[-1].kind == "revision"
        assert (await env.memory.get(ws.id, resident.id)).status is MemoryStatus.RETRACTED

    scenario(tmp_path, body)


def test_failed_run_does_not_enqueue_memory_jobs(tmp_path):
    async def body(env: MemEnv, uow_factory, read_factory):
        ws = await env.workspace("失败运行")
        session = await env.session(ws.id)
        h = make_loop([RuntimeError("模型不可用")] * 6, session=session, uow_factory=uow_factory, max_retries=2)
        started = await start_run(h, input_task(), "你好")
        runner = make_runner(h, run=started)
        runner._completion = env.runtime
        await runner.invoke(input_task())
        async with read_factory() as uow:
            run = await uow.run.get(started.id)
            assert run.status is RunStatus.FAILED
            assert await uow.job.latest(OperationKind.SESSION_SUMMARY) is None
            assert await uow.job.latest(OperationKind.MEMORY_EXTRACTION) is None

    scenario(tmp_path, body)
