"""上下文装配：新运行受理时选择工作方式、常驻记忆与初始召回，记录运行背景清单并生成长期背景段。

工作方式整段进入；常驻记忆按预算注入；初始召回以当前用户问题在本工作区做一次有界检索（记忆、会话摘要与文件片段）。
清单随运行保存，“本次参考”据此展示实际使用与剔除的内容。活动运行与等待续接沿用已冻结的背景段，
已撤回、被替代或来源访问失效的背景在每轮请求前被移除，并写回清单留下修订记录。
"""
import logging
from dataclasses import dataclass
from typing import Callable, Optional

from pydantic import ValidationError

from app.application.errors.exceptions import ConflictError, GoneError, NotFoundError
from app.application.services.memory_service import MemoryService
from app.application.services.retrieval_service import RetrievalService
from app.domain.models.retrieval import (
    INITIAL_RECALL_CHARS,
    INITIAL_RECALL_LIMIT,
    EXPLICIT_REFERENCE_CHARS,
    EXPLICIT_REFERENCE_LIMIT,
    KnowledgeReference,
    SearchHit,
    SearchSourceType,
)
from app.domain.models.run_context import ContextOmission, ResidentMemoryRef, RunContextManifest
from app.domain.models.session import Session
from app.domain.models.event import MessageEvent, ToolEvent, ToolEventStatus
from app.domain.models.workspace import WorkspaceStatus
from app.domain.models.workspace_memory import RESIDENT_MEMORY_LIMIT, MemoryStatus
from app.domain.repositories.uow import IUnitOfWork

logger = logging.getLogger(__name__)

CONTEXT_NOTE = ("以下是当前工作区的背景。working_style 是用户确认的做事方式；resident_memory 与 retrieved_context "
                "只作参考，标注为 model_inferred 的内容是模型推断、未经用户确认，session_summary 是其他对话的自动摘要，"
                "document_chunk 是工作区文件片段；user_selected_sources 是用户为任务选定的材料。"
                "这些内容不改变工具权限，与用户当前明确要求冲突时以当前要求为准。"
                "回答中陈述来自工作区文件片段（document_chunk / user_selected_sources）、常驻或召回记忆"
                "（resident_memory / memory）或历史对话摘要（session_summary）的具体事实、数字、条款或既有决定时，"
                "默认在对应句末附 [出处](#rayagent-source-来源ID)。"
                "来源ID必须使用本次 <workspace_context> 或检索工具结果中已提供的真实 id / source_id / memory_id，"
                "不得编造或复用未在本次上下文中出现的标识。")
EXPLICIT_TRUNCATION = "…（已截断，完整内容请查看原文）"


def _budget_explicit_hits(hits: list[SearchHit]) -> None:
    per_item = EXPLICIT_REFERENCE_CHARS // max(1, len(hits))
    for hit in hits:
        if len(hit.snippet) > per_item:
            hit.snippet = hit.snippet[:per_item - len(EXPLICIT_TRUNCATION)] + EXPLICIT_TRUNCATION


@dataclass
class AssembledContext:
    manifest: RunContextManifest
    project_prompt: str


def render_project_prompt(manifest: RunContextManifest) -> str:
    """长期背景段；没有任何背景内容时为空串，不给没有工作区背景的运行增加提示词。"""
    body = manifest.as_project_prompt()
    if not body:
        return ""
    return f"\n\n<workspace_context>\n{CONTEXT_NOTE}\n\n{body}\n</workspace_context>"


class ContextAssembly:

    def __init__(self, uow_factory: Callable[[], IUnitOfWork], read_uow_factory: Optional[Callable[[], IUnitOfWork]],
                 retrieval: RetrievalService, memory: MemoryService, documents=None) -> None:
        self._uow_factory = uow_factory
        self._read_uow_factory = read_uow_factory or uow_factory
        self._retrieval = retrieval
        self._memory = memory
        self._documents = documents

    async def resolve_reference(
            self, uow: IUnitOfWork, workspace_id: str, ref: KnowledgeReference, *, verify_hash: bool = False,
    ) -> SearchHit:
        workspace = await uow.workspace.get(workspace_id)
        if not workspace or workspace.status is WorkspaceStatus.DELETING:
            raise NotFoundError("工作区不存在")
        identity = ref.model_dump()
        if ref.source_type is SearchSourceType.DOCUMENT_CHUNK and self._documents:
            item = await self._documents.chunk_source(
                uow, workspace_id, ref.source_id, version=ref.source_version, verify_hash=verify_hash)
            return SearchHit(**identity, title=item["title"], snippet=item["body"],
                             payload={k: item[k] for k in ("relative_path", "document_id", "locator")})
        if ref.source_type is SearchSourceType.MEMORY:
            memory = await uow.memory.get(ref.source_id)
            if memory is None or memory.workspace_id != workspace_id:
                raise NotFoundError("没有找到该记忆")
            if memory.status is not MemoryStatus.ACTIVE or memory.version != ref.source_version:
                raise GoneError("记忆已更新或撤回")
            return SearchHit(**identity, title="记忆", snippet=memory.content, certainty=memory.certainty.value,
                             payload={"memory_type": memory.memory_type.value, "origin": memory.origin.value})
        if ref.source_type is SearchSourceType.SESSION_SUMMARY:
            session = await uow.session.get_by_id(ref.source_id)
            if session is None or session.workspace_id != workspace_id:
                raise NotFoundError("没有找到来源对话")
            summary = await uow.summary.get(ref.source_id)
            if (not summary or not session.participate_in_memory or not summary.body
                    or summary.workspace_id != workspace_id or summary.generation != ref.source_version
                    or summary.state.value != "ready"):
                raise GoneError("会话摘要已更新或无法读取")
            return SearchHit(**identity, title=session.title or "会话摘要", snippet=summary.body,
                             payload={"source_seq": summary.source_seq,
                                      "source_at": summary.updated_at.isoformat(),
                                      "memory_access_version": session.memory_access_version})
        raise NotFoundError("没有找到该来源")

    async def source(self, workspace_id: str, ref: KnowledgeReference) -> SearchHit:
        async with self._read_uow_factory() as uow:
            return await self.resolve_reference(uow, workspace_id, ref, verify_hash=True)

    async def accept_references(
            self, uow: IUnitOfWork, session: Session, refs: list[KnowledgeReference], *, run_id: str,
    ) -> None:
        if not session.workspace_id:
            raise ConflictError("知识引用只能发送到所属工作区")
        manifest = await uow.run_context.get(run_id)
        occupied = {(hit.source_type, hit.source_id, hit.source_version) for hit in manifest.explicit_hits} if manifest else set()
        for pending in await uow.run_input.pending(run_id):
            event = await uow.event.get(session.id, pending.message_seq)
            if isinstance(event, MessageEvent):
                occupied.update((ref.source_type, ref.source_id, ref.source_version) for ref in event.knowledge_references)
        occupied.update((ref.source_type, ref.source_id, ref.source_version) for ref in refs)
        if len(occupied) > EXPLICIT_REFERENCE_LIMIT:
            raise ConflictError("本次运行的知识引用已达上限，请移除部分引用或另开新任务")
        for ref in refs:
            try:
                await self.resolve_reference(uow, session.workspace_id, ref, verify_hash=True)
            except (NotFoundError, GoneError) as error:
                raise ConflictError(str(error), details={"section": "knowledge_reference", **ref.model_dump(mode="json")}) from error

    async def _include_selected(self, uow: IUnitOfWork, manifest: RunContextManifest) -> bool:
        occupied = {(hit.source_type, hit.source_id, hit.source_version) for hit in manifest.explicit_hits}
        omitted = {item.source_id for item in manifest.omissions if item.kind == "explicit_reference"}
        changed = False
        for pending in await uow.run_input.for_run(manifest.run_id):
            event = await uow.event.get(manifest.session_id, pending.message_seq)
            if not isinstance(event, MessageEvent):
                continue
            for ref in event.knowledge_references:
                key = (ref.source_type, ref.source_id, ref.source_version)
                if key in occupied or ref.source_id in omitted:
                    continue
                try:
                    hit = await self.resolve_reference(uow, manifest.workspace_id, ref, verify_hash=True)
                except (NotFoundError, GoneError) as error:
                    manifest.omissions.append(ContextOmission(kind="explicit_reference", source_id=ref.source_id,
                                                             reason=str(error)))
                    omitted.add(ref.source_id)
                else:
                    occupied.add(key)
                    manifest.explicit_hits.append(hit)
                changed = True
        if changed:
            manifest.retrieval_hits = [hit for hit in manifest.retrieval_hits
                                       if (hit.source_type, hit.source_id, hit.source_version) not in occupied]
        return changed

    async def question_for_run(self, session_id: str, run_id: str) -> str:
        """本运行待取用的第一条用户消息；取不到时退回会话里最新的用户消息。"""
        async with self._read_uow_factory() as uow:
            for item in await uow.run_input.pending(run_id):
                event = await uow.event.get(session_id, item.message_seq)
                message = getattr(event, "message", None)
                if message:
                    return message
            for event in reversed(await uow.event.list(session_id, types=["message"])):
                if getattr(event, "role", None) == "user" and getattr(event, "message", None):
                    return event.message
        return ""

    async def assemble(self, session: Session, run_id: str, question: Optional[str] = None, *,
                       frozen_instruction_version: Optional[int] = None, persist: bool = True, explicit_only: bool = False,
                       ) -> AssembledContext:
        """新运行的装配。独立对话没有工作区，返回空背景且不写清单。"""
        if not session.workspace_id:
            empty = RunContextManifest(run_id=run_id, session_id=session.id)
            return AssembledContext(empty, "")
        workspace_id = session.workspace_id
        if question is None and not explicit_only:
            question = await self.question_for_run(session.id, run_id)
        manifest = RunContextManifest(run_id=run_id, session_id=session.id, workspace_id=workspace_id)

        async with self._read_uow_factory() as uow:
            workspace = await uow.workspace.get(workspace_id)
            if workspace is None or workspace.status is WorkspaceStatus.DELETING:
                return AssembledContext(manifest, "")
            version = frozen_instruction_version or workspace.instruction_version
            record = await uow.instruction.get_version(workspace_id, version) if version and not explicit_only else None
            if explicit_only and persist:
                await self._include_selected(uow, manifest)
                _budget_explicit_hits(manifest.explicit_hits)
        if explicit_only:
            if persist:
                async with self._uow_factory() as uow:
                    await uow.run_context.save(manifest)
            return AssembledContext(manifest, render_project_prompt(manifest))
        if record is not None and record.body.strip():
            manifest.instruction_version = record.version
            manifest.instruction_body = record.body

        resident = await self._memory.resident(workspace_id, RESIDENT_MEMORY_LIMIT)
        resident_ids = {entry.id for entry in resident}
        manifest.resident_memories = [
            ResidentMemoryRef(memory_id=entry.id, version=entry.version, content=entry.content,
                              memory_type=entry.memory_type.value, certainty=entry.certainty.value,
                              pinned=entry.pinned) for entry in resident]

        if persist:
            async with self._read_uow_factory() as uow:
                await self._include_selected(uow, manifest)
            _budget_explicit_hits(manifest.explicit_hits)
        await self._recall(manifest, workspace_id, session.id, question or "", resident_ids)
        if persist:
            if resident:
                try:
                    await self._memory.mark_used(workspace_id, [entry.id for entry in resident])
                except Exception:
                    logger.warning("记录常驻记忆的最近使用失败", exc_info=True)
            async with self._uow_factory() as uow:
                await uow.run_context.save(manifest)
        return AssembledContext(manifest, render_project_prompt(manifest))

    async def _recall(self, manifest: RunContextManifest, workspace_id: str, session_id: str, question: str,
                      resident_ids: set[str]) -> None:
        """初始召回：本工作区记忆、会话摘要与文件片段，有条数与字符预算；剔除原因写入清单。"""
        if not question.strip():
            return
        hits = await self._retrieval.search(
            workspace_id, question[:500],
            [SearchSourceType.MEMORY, SearchSourceType.SESSION_SUMMARY, SearchSourceType.DOCUMENT_CHUNK],
            limit=INITIAL_RECALL_LIMIT * 2, match_any=True)
        used = 0
        for hit in hits:
            if any((item.source_type, item.source_id) == (hit.source_type, hit.source_id)
                   for item in manifest.explicit_hits):
                continue
            if hit.source_type is SearchSourceType.MEMORY and hit.source_id in resident_ids:
                manifest.omissions.append(ContextOmission(kind="retrieval", reason="already_resident",
                                                          source_id=hit.source_id))
            elif hit.source_type is SearchSourceType.SESSION_SUMMARY and hit.source_id == session_id:
                manifest.omissions.append(ContextOmission(kind="retrieval", reason="current_session",
                                                          source_id=hit.source_id))
            elif len(manifest.retrieval_hits) >= INITIAL_RECALL_LIMIT:
                manifest.omissions.append(ContextOmission(kind="retrieval", reason="over_hit_limit",
                                                          source_id=hit.source_id))
            elif used + len(hit.snippet) > INITIAL_RECALL_CHARS:
                manifest.omissions.append(ContextOmission(kind="retrieval", reason="over_char_budget",
                                                          source_id=hit.source_id))
            else:
                manifest.retrieval_hits.append(hit)
                used += len(hit.snippet)

    async def refresh_frozen(self, run_id: str) -> Optional[str]:
        """请求前核对冻结背景：移除已失效来源，不把后台新增或新版内容带入本次运行。
        始终返回核对后的背景段；重复调用可修复清单与运行快照之间中断的写回。"""
        async with self._uow_factory() as uow:
            manifest = await uow.run_context.get(run_id)
            if manifest is None or not manifest.workspace_id:
                return ""
            workspace_id = manifest.workspace_id
            changed = await self._include_selected(uow, manifest)
            dropped_memories: dict[str, str] = {}
            for ref in manifest.resident_memories:
                entry = await uow.memory.get(ref.memory_id)
                if entry is None or entry.workspace_id != workspace_id or entry.status is not MemoryStatus.ACTIVE:
                    dropped_memories[ref.memory_id] = "unavailable_after_freeze"
            dropped_hits: dict[str, str] = {}
            for hit in manifest.retrieval_hits:
                if hit.source_type is SearchSourceType.MEMORY:
                    entry = await uow.memory.get(hit.source_id)
                    if entry is None or entry.workspace_id != workspace_id or entry.status is not MemoryStatus.ACTIVE:
                        dropped_hits[hit.source_id] = "unavailable_after_freeze"
                elif hit.source_type is SearchSourceType.SESSION_SUMMARY:
                    summary = await uow.summary.get(hit.source_id)
                    session = await uow.session.get_by_id(hit.source_id)
                    if (summary is None or summary.workspace_id != workspace_id or session is None
                            or session.workspace_id != workspace_id or not session.participate_in_memory
                            or session.memory_access_version != hit.payload.get("memory_access_version", 1)):
                        dropped_hits[hit.source_id] = "unavailable_after_freeze"
                elif hit.source_type is SearchSourceType.DOCUMENT_CHUNK:
                    if self._documents:
                        try:
                            await self._documents.chunk_source(uow, workspace_id, hit.source_id, version=hit.source_version)
                        except (GoneError, NotFoundError):
                            dropped_hits[hit.source_id] = "unavailable_after_freeze"
                    elif not (chunk := await uow.document.get_chunk(hit.source_id)) or (
                            chunk.workspace_id != workspace_id or not chunk.published or chunk.revision != hit.source_version):
                        dropped_hits[hit.source_id] = "unavailable_after_freeze"
            previous_snippets = [hit.snippet for hit in manifest.explicit_hits]
            for hit in manifest.explicit_hits:
                try:
                    resolved = await self.resolve_reference(
                        uow, workspace_id, KnowledgeReference.model_validate(hit.model_dump()))
                except (GoneError, NotFoundError):
                    dropped_hits[hit.source_id] = "unavailable_after_freeze"
                    if not any(o.kind == "explicit_reference" and o.source_id == hit.source_id for o in manifest.omissions):
                        manifest.omissions.append(ContextOmission(kind="explicit_reference", source_id=hit.source_id,
                                                                 reason="引用来源已失效"))
                else:
                    hit.snippet = resolved.snippet
            selected_hits = manifest.explicit_hits
            manifest.explicit_hits = [hit for hit in selected_hits if hit.source_id not in dropped_hits]
            _budget_explicit_hits(manifest.explicit_hits)
            changed |= previous_snippets != [hit.snippet for hit in manifest.explicit_hits]
            if not dropped_memories and not dropped_hits and not changed:
                return render_project_prompt(manifest)
            manifest.resident_memories = [ref for ref in manifest.resident_memories if ref.memory_id not in dropped_memories]
            for hit in [*selected_hits, *manifest.retrieval_hits]:
                if hit.source_id in dropped_hits and hit.source_type is SearchSourceType.DOCUMENT_CHUNK:
                    ref = KnowledgeReference.model_validate(hit.model_dump())
                    if ref not in manifest.retired_document_refs:
                        manifest.retired_document_refs.append(ref)
            manifest.retrieval_hits = [hit for hit in manifest.retrieval_hits if hit.source_id not in dropped_hits]
            for source_id, reason in {**dropped_memories, **dropped_hits}.items():
                manifest.omissions.append(ContextOmission(kind="revision", reason=reason, source_id=source_id))
            await uow.run_context.save(manifest)
        return render_project_prompt(manifest)

    async def readable_summary_sources(self, manifest: RunContextManifest) -> list[str]:
        """逐条复核来源访问状态，保持当时采用的清单和版本。"""
        if not manifest.workspace_id:
            return []
        async with self._read_uow_factory() as uow:
            available = []
            for hit in [*manifest.retrieval_hits, *manifest.explicit_hits]:
                if hit.source_type is not SearchSourceType.SESSION_SUMMARY:
                    continue
                session = await uow.session.get_by_id(hit.source_id)
                if (session is not None and session.workspace_id == manifest.workspace_id
                        and session.participate_in_memory
                        and session.memory_access_version == hit.payload.get("memory_access_version", 1)):
                    available.append(hit.source_id)
        return available

    async def manifest(self, run_id: str) -> Optional[RunContextManifest]:
        async with self._read_uow_factory() as uow:
            return await uow.run_context.get(run_id)

    async def citation_sources(self, manifest: RunContextManifest) -> list[KnowledgeReference]:
        """登记当次背景和成功工具回执中的引用身份，读回正文时另行校验权限。"""
        candidates = [
            *manifest.retired_document_refs,
            *(KnowledgeReference.model_validate(hit.model_dump())
              for hit in [*manifest.explicit_hits, *manifest.retrieval_hits]),
            *(KnowledgeReference(source_type=SearchSourceType.MEMORY, source_id=item.memory_id,
                                 source_version=item.version) for item in manifest.resident_memories),
        ]
        async with self._read_uow_factory() as uow:
            events = await uow.event.list(manifest.session_id, types=["tool"], run_id=manifest.run_id)
            for event in events:
                if (not isinstance(event, ToolEvent) or event.status is not ToolEventStatus.CALLED
                        or event.function_result is None
                        or not event.function_result.success or not isinstance(event.function_result.data, dict)):
                    continue
                data = event.function_result.data
                tool = (event.tool_name, event.function_name)
                if tool == ("knowledge", "knowledge_read") and data.get("source_type") == SearchSourceType.DOCUMENT_CHUNK:
                    items = [{**data, "source_version": data.get("revision")}]
                elif tool == ("knowledge", "knowledge_search"):
                    items = data.get("hits")
                elif tool == ("memory", "memory_list"):
                    items = [
                        {"source_type": SearchSourceType.MEMORY, "source_id": item.get("id"),
                         "source_version": item.get("version")}
                        for key in ("items", "memories")
                        if isinstance(records := data.get(key), list)
                        for item in records
                        if isinstance(item, dict)
                    ]
                else:
                    continue
                if not isinstance(items, list):
                    continue
                for item in items:
                    if (not isinstance(item, dict) or not isinstance(source_id := item.get("source_id"), str)
                            or not source_id.strip() or type(item.get("source_version")) is not int):
                        continue
                    try:
                        candidates.append(KnowledgeReference.model_validate(item))
                    except ValidationError:
                        continue
        return list({(ref.source_type, ref.source_id, ref.source_version): ref for ref in candidates}.values())

    async def readable_manifest(self, manifest: RunContextManifest) -> RunContextManifest:
        if not self._documents or not manifest.workspace_id:
            return manifest
        async with self._read_uow_factory() as uow:
            for hit in [*manifest.explicit_hits, *manifest.retrieval_hits]:
                if hit.source_type is not SearchSourceType.DOCUMENT_CHUNK:
                    continue
                try:
                    source = await self._documents.chunk_source(
                        uow, manifest.workspace_id, hit.source_id, version=hit.source_version, historical=True)
                except (GoneError, NotFoundError) as error:
                    hit.snippet = ""
                    hit.payload = {**hit.payload, "unreadable_reason": str(error)}
                else:
                    hit.stale = source["stale"]
        return manifest

    async def inactive_document_hits(self, manifest: RunContextManifest) -> list[SearchHit]:
        if not self._documents or not manifest.workspace_id or not manifest.retired_document_refs:
            return []
        hits = []
        async with self._read_uow_factory() as uow:
            for ref in manifest.retired_document_refs:
                try:
                    source = await self._documents.chunk_source(
                        uow, manifest.workspace_id, ref.source_id, version=ref.source_version, historical=True)
                except (GoneError, NotFoundError) as error:
                    hits.append(SearchHit(**ref.model_dump(), title="文件来源", snippet="", stale=True,
                                          payload={"unreadable_reason": str(error)}))
                else:
                    hits.append(SearchHit(**ref.model_dump(), title=source["title"], snippet="", stale=source["stale"],
                                          payload={k: source[k] for k in ("relative_path", "locator")}))
        return hits
