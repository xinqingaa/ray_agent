#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""依赖组装：业务库、内容对象、会话工作目录与通知都在本进程内，核心不连接外部存储或容器。"""
import logging
from functools import lru_cache
from pathlib import Path

from app.application.services.agent_service import AgentService
from app.application.services.app_config_service import AppConfigService
from app.application.services.capability_service import CapabilityService
from app.application.services.file_service import FileService
from app.application.services.session_service import SessionService
from app.application.services.title_service import TitleService
from app.application.services.status_service import StatusService
from app.domain.external.file_storage import FileStorage
from app.domain.services.run_ledger import RunLedger
from app.infrastructure.external.file_storage.local_file_storage import LocalFileStorage
from app.infrastructure.external.health_checker.sqlite_health_checker import SQLiteHealthChecker
from app.infrastructure.external.llm.openai_llm import OpenAILLM
from app.infrastructure.external.notification.local_notifier import event_notifier
from app.infrastructure.external.search.bing_search import BingSearchEngine
from app.infrastructure.external.task.local_task import LocalRunTask
from app.infrastructure.external.web.public_page import PublicWebReader
from app.infrastructure.external.workdir.session_workdir import SessionWorkdirs
from app.infrastructure.repositories.db_app_config_repository import DBAppConfigRepository
from app.infrastructure.storage.sqlite import get_database, get_read_uow, get_uow
from core.config import get_settings
from core.paths import data_root

logger = logging.getLogger(__name__)


def get_app_config_repository() -> DBAppConfigRepository:
    return DBAppConfigRepository(get_uow, get_read_uow)


def get_app_config_service() -> AppConfigService:
    return AppConfigService(app_config_repository=get_app_config_repository())


def get_status_service() -> StatusService:
    return StatusService(checkers=[SQLiteHealthChecker(get_database())])


def get_capability_service() -> CapabilityService:
    async def command_probe():
        from app.infrastructure.external.execution.runtime import command_available
        return await command_available()

    async def browser_probe():
        from app.infrastructure.external.execution.runtime import browser_available
        return await browser_available()

    async def semantic_probe():
        from app.domain.models.capability import UnavailableReason
        from app.domain.models.semantic_index import EMBEDDING_COMPONENT_ID
        from app.infrastructure.external.execution.runtime import get_components
        try:
            status = await get_components().status(EMBEDDING_COMPONENT_ID)
        except Exception as error:  # noqa: BLE001
            return False, UnavailableReason.COMPONENT_MISSING, str(error)
        if status.state.value == "available":
            return True, None, "语义索引 Embedding 组件可用"
        if status.state.value in ("fetching", "verifying"):
            return False, UnavailableReason.COMPONENT_MISSING, "Embedding 组件安装中"
        return False, UnavailableReason.COMPONENT_MISSING, (
            status.error.message if status.error else "Embedding 组件未安装")

    async def ocr_probe():
        from app.domain.models.capability import UnavailableReason
        from app.domain.models.semantic_index import OCR_COMPONENT_ID
        from app.infrastructure.external.execution.runtime import get_components
        try:
            status = await get_components().status(OCR_COMPONENT_ID)
        except Exception as error:  # noqa: BLE001
            return False, UnavailableReason.COMPONENT_MISSING, str(error)
        if status.state.value == "available":
            return True, None, "OCR 组件可用"
        if status.state.value in ("fetching", "verifying"):
            return False, UnavailableReason.COMPONENT_MISSING, "OCR 组件安装中"
        return False, UnavailableReason.COMPONENT_MISSING, (
            status.error.message if status.error else "OCR 组件未安装")

    async def standalone_enabled() -> bool:
        config = await get_app_config_repository().load()
        return bool(config.agent_config.standalone_execution_enabled)

    async def workspace_settings(workspace_id: str) -> dict | None:
        async with get_read_uow() as uow:
            workspace = await uow.workspace.get(workspace_id)
        return None if workspace is None else dict(workspace.settings or {})

    return CapabilityService(
        command_probe=command_probe,
        browser_probe=browser_probe,
        semantic_probe=semantic_probe,
        ocr_probe=ocr_probe,
        standalone_enabled=standalone_enabled,
        workspace_settings=workspace_settings,
    )


def get_file_storage() -> FileStorage:
    root = data_root()
    return LocalFileStorage(objects_dir=root.objects, tmp_dir=root.tmp, uow_factory=get_uow)


def get_workdirs() -> SessionWorkdirs:
    return SessionWorkdirs(data_root().root)


def get_file_service() -> FileService:
    return FileService(uow_factory=get_uow, file_storage=get_file_storage())


def get_session_service() -> SessionService:
    from app.application.services.background_jobs import get_job_runner
    return SessionService(uow_factory=get_uow, read_uow_factory=get_read_uow, task_cls=LocalRunTask,
                          workdirs=get_workdirs(), jobs=get_job_runner(), previews=get_preview_runtime_service(),
                          skills=get_skill_service())


def get_data_service():
    from app.application.services.background_jobs import get_job_runner
    from app.application.services.data_service import DataService
    return DataService(get_uow, get_job_runner(), data_root().install_id(), previews=get_preview_runtime_service())


def get_file_limits():
    from app.domain.external.workspace_files import FileLimits
    current = get_settings()
    return FileLimits(
        read_bytes=current.file_read_bytes, list_entries=current.file_list_entries,
        scan_entries=current.file_scan_entries, scan_depth=current.file_scan_depth,
        write_bytes=current.file_write_bytes, search_matches=current.file_search_matches,
        find_results=current.file_find_results, find_entries=current.file_find_entries)


def get_folder_access():
    from app.infrastructure.external.workspace_files.folders import PosixFolderAccess
    return PosixFolderAccess(get_file_limits())


def _root_bindings():
    from app.application.services.root_access import RootBindings
    return RootBindings(get_read_uow, data_root().root)


def _files_factory(resolve, limits):
    from app.infrastructure.external.workspace_files.posix import PosixWorkspaceFiles
    return PosixWorkspaceFiles(resolve, limits)


def get_root_files():
    return _files_factory(_root_bindings(), get_file_limits())


def get_workspace_objects():
    from app.infrastructure.external.file_storage.workspace_objects import LocalWorkspaceObjects
    root = data_root()
    return LocalWorkspaceObjects(root.objects, root.tmp, get_uow, get_settings().backup_free_reserve_bytes)


async def confirm_run_quiescent(run_id: str) -> bool:
    """再次取消并等待运行的执行协程退出；仍未退出返回 False。供停止后转为 blocked 的租约重试收尾。"""
    import asyncio
    from app.domain.services.agent_task_runner import STOP_SETTLE_SECONDS
    execution = LocalRunTask.executing(run_id)
    if execution is not None:
        execution.cancel()
        done, _ = await asyncio.wait({execution}, timeout=STOP_SETTLE_SECONDS)
        if not done:
            return False
    from app.infrastructure.external.execution.runtime import stop_run_resources
    return await stop_run_resources(run_id)


_write_leases = None


def get_write_leases():
    """进程内唯一的租约服务：它记着本进程仍持有租约的写入者，用来识别业务库里残留的租约。"""
    global _write_leases
    if _write_leases is None:
        from app.application.services.write_leases import WriteLeaseService
        from app.interfaces.core_descriptor import INSTANCE
        _write_leases = WriteLeaseService(get_uow, get_read_uow, INSTANCE.instance_id, confirm_run_quiescent)
    return _write_leases


def _writer_factory(files):
    from app.application.services.workspace_writer import WorkspaceWriter
    return WorkspaceWriter(files, get_uow, get_read_uow, get_write_leases(), get_workspace_objects())


def get_file_history():
    from app.application.services.file_history import FileHistoryService
    from app.application.services.workspace_writer import WorkspaceWriter
    files = get_root_files()
    leases = get_write_leases()
    objects = get_workspace_objects()
    current = get_settings()
    writer = WorkspaceWriter(files, get_uow, get_read_uow, leases, objects)
    return FileHistoryService(get_uow, get_read_uow, files, writer, objects, leases,
                              preview_bytes=current.change_preview_bytes, preview_lines=current.change_preview_lines,
                              default_runs=current.change_runs_default)


def get_shell_changes():
    from app.application.services.shell_changes import ShellChanges
    return ShellChanges(get_uow, get_read_uow)


_change_feed = None


def get_change_feed():
    """外部变更推送：进程内单例，同一文件夹的监视任务由订阅者共享。"""
    global _change_feed
    if _change_feed is None:
        from app.application.services.workspace_changes import WorkspaceChangeFeed
        from app.infrastructure.external.workspace_files.watcher import WatchfilesFolderWatcher
        current = get_settings()
        quiet_ms = int(current.workspace_probe_seconds * 1000)
        _change_feed = WorkspaceChangeFeed(
            get_uow, get_read_uow, get_folder_access(), get_root_files(),
            WatchfilesFolderWatcher(current.watch_debounce_ms, quiet_ms), probe_seconds=current.workspace_probe_seconds,
            rescan_seconds=current.workspace_rescan_seconds, paths_per_event=current.change_paths_per_event)
    return _change_feed


async def close_change_feed() -> None:
    global _change_feed
    feed, _change_feed = _change_feed, None
    if feed is not None:
        await feed.shutdown()


def get_root_file_service():
    from app.application.services.root_access import RootFileService
    files = get_root_files()
    return RootFileService(_root_bindings(), files, _writer_factory(files))


def get_run_file_access():
    from app.application.services.root_access import RunFileAccess
    return RunFileAccess(get_read_uow, get_workdirs(), get_file_limits(), get_folder_access(), _files_factory,
                         _writer_factory)


_workspace_runtime = None


def get_workspace_runtime():
    """授权凭证、复制冲突与生命周期锁在请求之间共享。"""
    global _workspace_runtime
    if _workspace_runtime is None:
        from app.application.services.folder_grants import folder_grants
        from app.application.services.workspace_service import WorkspaceRuntime
        _workspace_runtime = WorkspaceRuntime(grants=folder_grants(),
                                              conflict_seconds=get_settings().marker_conflict_seconds)
    return _workspace_runtime


def get_workspace_service():
    import os
    from pathlib import Path
    from app.application.services.background_jobs import get_job_runner
    from app.application.services.folder_policy import FolderPolicy
    from app.application.services.workspace_service import WorkspaceService
    current = get_settings()
    root = data_root()
    policy = FolderPolicy(blocked=current.workspace_blocked_paths, data_root=str(root.root), home=str(Path.home()))
    return WorkspaceService(
        uow_factory=get_uow, read_uow_factory=get_read_uow, folders=get_folder_access(), policy=policy,
        runtime=get_workspace_runtime(), install_id=root.install_id(),
        default_location=os.path.expanduser(current.workspace_default_location),
        jobs=get_job_runner(), task_cls=LocalRunTask, previews=get_preview_runtime_service())


def get_file_preview_service():
    from app.application.services.file_preview_service import FilePreviewService
    return FilePreviewService(get_file_service(), get_root_files())


_static_preview_service = None
_static_preview_server = None


def _static_preview_port() -> int | None:
    return _static_preview_server.port if _static_preview_server is not None else None


def get_static_preview_service():
    global _static_preview_service
    if _static_preview_service is None:
        from app.application.services.static_preview_service import StaticPreviewService

        async def resolve_binding(root_id: str):
            return await _root_bindings()(root_id)

        def resolve_eval_artifact(batch_id: str, artifact_id: str):
            from uuid import UUID
            from app.application.errors.exceptions import BadRequestError
            from app.interfaces.endpoints.evaluation_routes import service as eval_service
            try:
                parsed = UUID(batch_id)
            except ValueError as error:
                raise BadRequestError("无效的评测批次标识") from error
            return eval_service().resolve_artifact(parsed, artifact_id)

        _static_preview_service = StaticPreviewService(
            file_service=get_file_service,
            root_files=get_root_files,
            root_bindings=resolve_binding,
            port_provider=_static_preview_port,
            eval_artifact_resolver=resolve_eval_artifact,
        )
    return _static_preview_service


async def start_static_preview_server() -> int:
    global _static_preview_server
    from app.infrastructure.external.static_preview.server import StaticPreviewServer
    service = get_static_preview_service()
    if _static_preview_server is None:
        _static_preview_server = StaticPreviewServer(service)
    return await _static_preview_server.start()


async def stop_static_preview_server() -> None:
    global _static_preview_server, _static_preview_service
    server = _static_preview_server
    _static_preview_server = None
    if server is not None:
        await server.stop()
    if _static_preview_service is not None:
        _static_preview_service.clear()
        _static_preview_service = None


_preview_runtime_service = None


def get_preview_runtime_service():
    global _preview_runtime_service
    if _preview_runtime_service is None:
        from app.application.services.preview_runtime_service import PreviewRuntimeService
        from app.infrastructure.external.execution.runtime import command_available, get_process_executor

        async def resolve_binding(root_id: str):
            return await _root_bindings()(root_id)

        async def load_config():
            return await get_app_config_repository().load()

        _preview_runtime_service = PreviewRuntimeService(
            uow_factory=get_uow,
            read_uow_factory=get_read_uow,
            root_files=get_root_files,
            root_bindings=resolve_binding,
            executor_provider=get_process_executor,
            command_available_probe=command_available,
            app_config_loader=load_config,
            static_preview_service=get_static_preview_service(),
        )
    return _preview_runtime_service


async def stop_managed_previews() -> None:
    global _preview_runtime_service
    service = _preview_runtime_service
    _preview_runtime_service = None
    if service is not None:
        await service.stop_all()


def get_run_ledger() -> RunLedger:
    """运行与事件的写入入口：提交后经进程内通知唤醒订阅方"""
    return RunLedger(uow_factory=get_uow, notifier=event_notifier())


def get_title_service() -> TitleService:
    return TitleService(uow_factory=get_uow, ledger=get_run_ledger(), read_uow_factory=get_read_uow)


_retrieval_singleton = None
_document_index_singleton = None
_semantic_index_singleton = None


def get_retrieval_service():
    global _retrieval_singleton
    from app.application.services.retrieval_service import RetrievalService
    if _retrieval_singleton is None:
        _retrieval_singleton = RetrievalService(get_uow, get_read_uow)
    return _retrieval_singleton


def _ocr_dir_probe():
    from app.domain.models.semantic_index import OCR_COMPONENT_ID
    from app.infrastructure.external.execution.runtime import get_components
    installed = get_components().current(OCR_COMPONENT_ID)
    return installed[0] if installed else None


def get_document_index_service():
    global _document_index_singleton
    from app.application.services.background_jobs import get_job_runner
    from app.application.services.document_index_service import DocumentIndexService

    def wake() -> None:
        try:
            get_job_runner().wake()
        except RuntimeError:
            pass

    if _document_index_singleton is None:
        _document_index_singleton = DocumentIndexService(
            get_uow, get_read_uow, get_folder_access(), get_root_files(), get_retrieval_service(),
            wake=wake, ocr_dir_probe=_ocr_dir_probe,
        )
        get_retrieval_service().bind_documents(_document_index_singleton.visible_hits)
    return _document_index_singleton


def get_semantic_index_service():
    global _semantic_index_singleton
    from app.application.services.background_jobs import get_job_runner
    from app.application.services.semantic_index_service import SemanticIndexService
    from app.infrastructure.external.execution.runtime import get_components

    def wake() -> None:
        try:
            get_job_runner().wake()
        except RuntimeError:
            pass

    if _semantic_index_singleton is None:
        service = SemanticIndexService(
            get_uow, get_read_uow, components=get_components(), wake=wake,
            document_index=get_document_index_service(),
        )
        get_document_index_service()._semantic = service  # noqa: SLF001
        get_retrieval_service().bind_semantic(service)
        _semantic_index_singleton = service
    return _semantic_index_singleton


def get_memory_service():
    from app.application.services.memory_service import MemoryService
    return MemoryService(get_uow, get_read_uow, get_retrieval_service())


def get_working_style_service():
    from app.application.services.working_style_service import WorkingStyleService
    return WorkingStyleService(get_uow, get_read_uow)


def get_context_assembly():
    from app.application.services.context_assembly import ContextAssembly
    return ContextAssembly(get_uow, get_read_uow, get_retrieval_service(), get_memory_service(), get_document_index_service())


async def load_llm_config():
    """后台任务调用辅助模型时读取当前的模型配置。"""
    return (await get_app_config_repository().load()).llm_config


async def get_memory_extractor():
    from app.application.services.memory_extractor import LLMMemoryExtractor
    return LLMMemoryExtractor(await load_llm_config())


def get_workspace_memory_runtime():
    """工作区会话的背景装配、记忆工具端口与运行结束后的任务登记；唤醒后台执行器在它启动后才有意义。"""
    from app.application.services.background_jobs import get_job_runner
    from app.application.services.workspace_memory_runtime import WorkspaceMemoryRuntime

    def wake() -> None:
        try:
            get_job_runner().wake()
        except RuntimeError:
            pass  # 执行器未启动（测试或启动阶段）：任务仍已登记，启动后会被领取

    retrieval, memory = get_retrieval_service(), get_memory_service()
    return WorkspaceMemoryRuntime(
        memory, retrieval, get_working_style_service(), get_context_assembly(), wake=wake,
        documents=get_document_index_service())


async def get_agent_service() -> AgentService:
    """每个请求按当前配置组装；配置读取自业务库，模型密钥仍从环境解析。"""
    app_config = await get_app_config_repository().load()
    return AgentService(
        uow_factory=get_uow,
        read_uow_factory=get_read_uow,
        llm=OpenAILLM(app_config.llm_config),
        llm_config=app_config.llm_config,
        agent_config=app_config.agent_config,
        mcp_config=app_config.mcp_config,
        a2a_config=app_config.a2a_config,
        task_cls=LocalRunTask,
        search_engine=BingSearchEngine(),
        file_storage=get_file_storage(),
        ledger=get_run_ledger(),
        notifier=event_notifier(),
        tool_policy=app_config.tool_policy,
        skill_service=get_skill_service(),
        workdirs=get_workdirs(),
        web_reader=PublicWebReader(),
        capabilities=get_capability_service(),
        file_access=get_run_file_access(),
        write_leases=get_write_leases(),
        workspace_memory=get_workspace_memory_runtime(),
        install_id=data_root().install_id(),
        preview_runtime=get_preview_runtime_service(),
    )


@lru_cache(maxsize=1)
def skill_discovery_state(root: Path):
    from app.application.services.skill_service import SkillDiscoveryState

    return SkillDiscoveryState()


def get_skill_service():
    from app.application.services.skill_service import SkillService
    from app.application.errors.exceptions import NotFoundError
    from app.domain.models.workspace import FolderStatus
    from app.infrastructure.repositories.db_skill_repository import DBSkillRepository
    from app.infrastructure.external.skills.storage import SkillStorage
    from app.infrastructure.external.skills.github import GitHubSkills
    from app.infrastructure.models.session import SessionModel

    current = get_settings()

    async def config_loader():
        return (await get_app_config_repository().load()).skill_config

    async def workspace_locator(workspace_id: str = "", session_id: str | None = None):
        wid = workspace_id or None
        if session_id:
            async with get_read_uow() as uow:
                session = await uow.db_session.get(SessionModel, session_id)
                wid = session.workspace_id if session else None
        if not wid:
            return None, None
        try:
            view = await get_workspace_service().get(wid)
        except NotFoundError:
            return None, wid
        folder = view.folder
        return (folder.location if folder and folder.status is FolderStatus.AVAILABLE else None), wid

    async def workspace_roots():
        async with get_read_uow() as uow:
            return {root.ref.workspace_id: root.location for root in await uow.root.workspace_folders()}

    return SkillService(
        DBSkillRepository(get_database()), SkillStorage(data_root().skills, current),
        GitHubSkills(current), current,
        config_loader=config_loader, workspace_locator=workspace_locator,
        global_folder=Path(current.skill_global_location).expanduser().absolute(),
        discovery_state=skill_discovery_state(data_root().root), workspace_roots=workspace_roots,
    )


@lru_cache(maxsize=1)
def skill_market_client(root: Path):
    from app.infrastructure.external.skills.market import SkillMarket

    return SkillMarket(get_settings())


def get_skill_market():
    return skill_market_client(data_root().root)


async def native_skill_target(service, workspace_id):
    import os
    from app.application.errors.exceptions import NotFoundError
    from app.domain.models.workspace import FolderStatus, WorkspaceStatus
    from app.domain.services.skill_discovery import NATIVE_RELATIVE
    from app.infrastructure.external.skills.native_install import NativeSkillTarget

    if workspace_id:
        try:
            view = await get_workspace_service().get(workspace_id)
        except NotFoundError:
            return None
        folder = view.folder
        if (not folder or folder.status is not FolderStatus.AVAILABLE or
                view.workspace.status is not WorkspaceStatus.ACTIVE or view.lease):
            return None
        target = NativeSkillTarget(Path(folder.location), workspace_id, (folder.dev, folder.ino))
    else:
        if service.global_folder is None:
            return None
        async with get_read_uow() as uow:
            roots = await uow.root.workspace_folders()
        target = NativeSkillTarget(service.global_folder)
        if any(target.path.is_relative_to(Path(root.location)) for root in roots):
            return None
    candidate = target.path / NATIVE_RELATIVE
    try:
        if candidate.resolve() != candidate:
            return None
        while not candidate.exists():
            candidate = candidate.parent
        if candidate.is_dir() and os.access(candidate, os.W_OK | os.X_OK):
            return target
    except (OSError, RuntimeError):
        pass
    return None


async def publish_native_skill(service, workspace_id, target_id, name, bundle):
    import asyncio
    from app.domain.services.skill_packages import SkillError
    from app.infrastructure.external.skills.native_install import install_native_skill

    async with get_workspace_runtime().lock:
        target = await native_skill_target(service, workspace_id)
        if not target or target.id != target_id:
            raise SkillError('安装位置不可用或已变化，请重新选择', 409)
        writer = asyncio.create_task(asyncio.to_thread(install_native_skill, target, name, bundle, service.settings))
        try:
            await asyncio.shield(writer)
        except asyncio.CancelledError:
            # 发布线程退出前保留工作区锁，避免工作区改绑与写入交错。
            await asyncio.gather(writer, return_exceptions=True)
            raise
        return target.destination(name)


async def component_in_use_reason(component_id: str) -> str | None:
    from app.domain.models.operation import OperationKind
    from app.domain.models.semantic_index import EMBEDDING_COMPONENT_ID, OCR_COMPONENT_ID
    from app.infrastructure.external.components.local_components import BROWSER_ID
    from app.infrastructure.external.execution.runtime import has_active_browser_sessions
    from app.infrastructure.external.voice import whisper

    if component_id == BROWSER_ID:
        if has_active_browser_sessions():
            return "自动化浏览器正在被运行中的任务使用，请待任务结束后再卸载"
        return None
    if component_id == whisper.COMPONENT_ID:
        if whisper.is_transcribing():
            return "本机语音转写正在进行中，请等待转写完成后再卸载"
        return None
    if component_id == EMBEDDING_COMPONENT_ID:
        semantic = get_semantic_index_service()
        if semantic.is_computing():
            return "语义检索正在执行检索或索引计算，请稍后再卸载"
        async with get_read_uow() as uow:
            running = await uow.job.running()
        if any(job.kind is OperationKind.SEMANTIC_INDEX for job in running):
            return "语义索引正在后台运行，请等待当前任务完成后再卸载"
        return None
    if component_id == OCR_COMPONENT_ID:
        async with get_read_uow() as uow:
            running = await uow.job.running()
        if any(job.kind is OperationKind.DOCUMENT_INDEX for job in running):
            return "文字识别正在用于文档解析，请等待当前解析任务完成后再卸载"
        return None
    return None


def get_component_service():
    from app.application.services.background_jobs import get_job_runner
    from app.application.services.component_service import ComponentService
    from app.infrastructure.external.execution.runtime import get_components, get_process_executor
    semantic = get_semantic_index_service()
    return ComponentService(
        get_components(), get_uow, get_read_uow, get_job_runner(), get_process_executor,
        on_available=semantic.on_component_available,
        on_uninstalled=semantic.on_component_uninstalled,
        in_use_probe=component_in_use_reason,
    )
