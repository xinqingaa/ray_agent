#!/usr/bin/env python
# -*- coding: utf-8 -*-
from app.domain.models.message import SkillSelection
from datetime import datetime
from typing import Any, Dict, List, Literal, Optional

from uuid import UUID
from pydantic import BaseModel, Field
from app.domain.models.retrieval import EXPLICIT_REFERENCE_LIMIT, KnowledgeReference

from app.domain.models.file import File
from app.domain.models.identity import RequestId
from app.domain.models.plan_acceptance import PlanAcceptance
from app.domain.models.run import Run
from app.domain.models.session import SessionStatus
from app.interfaces.schemas.event import SessionEvent, to_epoch_ms


class CreateSessionResponse(BaseModel):
    """创建会话响应结构"""
    session_id: str  # 会话id


class ListSessionItem(BaseModel):
    """会话列表条目基础信息"""
    session_id: str = ""
    workspace_id: Optional[str] = None  # 所属工作区；独立对话为空
    title: str = ""
    latest_message: str = ""
    latest_message_at: Optional[datetime] = None
    status: SessionStatus = SessionStatus.PENDING
    unread_message_count: int = 0


class ListSessionResponse(BaseModel):
    """获取会话列表基础信息响应结构"""
    sessions: List[ListSessionItem]
    total: int = 0
    offset: int = 0
    limit: int = 50


class ChatRequest(BaseModel):
    """聊天请求结构"""
    execute_plan: Optional[PlanAcceptance] = None
    message: Optional[str] = None  # 人类消息，不能为空
    attachments: Optional[List[str]] = Field(default_factory=list)  # 附件列表(传递的是文件id列表)
    timestamp: Optional[int] = None  # 当前时间戳（秒）
    # 只在新建运行时生效；会话有活动运行（注入或续接）时带 plan 返回 409
    mode: Literal["normal", "plan"] = "normal"
    model: Optional[str] = None  # 厂商模型 id；与 reasoning 一起提交
    reasoning: Optional[str] = None  # 思考参数原词
    skill: SkillSelection | None = None
    knowledge_references: list[KnowledgeReference] = Field(default_factory=list, max_length=EXPLICIT_REFERENCE_LIMIT)
    image_mode: Literal['auto', 'files'] = 'auto'  # files 明确只交给文件工具
    # 业务幂等身份：同身份同内容返回原受理结果，内容不同返回 409；结果未知时按身份读回
    request_id: Optional[RequestId] = None


class ChatResponse(BaseModel):
    """chat 受理结果：消息事件的 seq 与处理它的运行；执行过程通过 GET /sessions/{id}/events 观察。"""
    run_id: str
    seq: int
    route: str  # started / resumed / injected


class RenameTitleRequest(BaseModel):
    title: str


class TitleResponse(BaseModel):
    title: str


class ApprovalRequest(BaseModel):
    """审批回复：approve 执行该调用一次，deny 回填“用户拒绝执行”。"""
    decision: Literal["approve", "deny"]


class ApprovalResponse(BaseModel):
    """审批受理结果：approval 事件的 seq 与续接的运行；执行过程通过事件流观察。"""
    run_id: str
    seq: int
    status: Literal["approved", "rejected"]


class CompactResponse(BaseModel):
    """手动压缩结果。compacted：两条事件的 seq、前后估算总量（按字符估算的 tokens）与轮数；
    skipped：reason 为 no_rounds，没有写事件，其余字段为空。"""
    status: Literal["compacted", "skipped"]
    reason: Optional[Literal["no_rounds"]] = None
    message: str
    compact_seq: Optional[int] = None
    context_seq: Optional[int] = None
    before_total: Optional[int] = None
    after_total: Optional[int] = None
    summarized_turns: Optional[int] = None
    kept_turns: Optional[int] = None


class RunItem(BaseModel):
    """运行摘要；时间为毫秒时间戳。"""
    run_id: str
    status: str
    reason: Optional[str] = None
    mode: Literal["normal", "plan"] = "normal"
    started_at: int
    ended_at: Optional[int] = None
    turns: int = 0
    model_requests: int = 0
    tool_calls: int = 0
    prompt_tokens: int = 0
    completion_tokens: int = 0
    cached_tokens: Optional[int] = None
    model_id: Optional[str] = None
    reasoning: Optional[str] = None
    execution_profile: Optional[str] = None
    preloaded_skills: Optional[list[str]] = None

    @classmethod
    def from_run(cls, run: Run) -> "RunItem":
        snapshot = run.config_snapshot or {}
        return cls(
            run_id=run.id,
            status=run.status.value,
            reason=run.reason,
            mode=run.mode.value,
            started_at=to_epoch_ms(run.started_at),
            ended_at=to_epoch_ms(run.ended_at) if run.ended_at else None,
            turns=run.turns,
            model_requests=run.model_requests,
            tool_calls=run.tool_calls,
            prompt_tokens=run.prompt_tokens,
            completion_tokens=run.completion_tokens,
            cached_tokens=run.cached_tokens,
            model_id=snapshot.get("model_name"),
            reasoning=snapshot.get("reasoning"),
            execution_profile=snapshot.get("execution_profile"),
            preloaded_skills=snapshot.get("preloaded_skills"),
        )


class ContextOperation(BaseModel):
    status: Literal["idle", "compacting"] = "idle"
    started_at: Optional[datetime] = None


class SessionPresetState(BaseModel):
    """会话当前锁定场景预设的展示状态。"""
    id: str
    title: str
    icon: str
    active: bool = True
    inactive_reason: Optional[str] = None


class SessionPresetRequest(BaseModel):
    active_preset_id: Optional[str] = None


class SessionPresetResponse(BaseModel):
    active_preset_id: Optional[str] = None
    active_preset: Optional[SessionPresetState] = None


class GetSessionResponse(BaseModel):
    """获取会话详情响应结构。events 为 after_seq 之后按 seq 升序的事件；last_seq 是会话当前最大 seq。"""
    session_id: str
    workspace_id: Optional[str] = None
    title: Optional[str] = None
    status: SessionStatus
    runs: List[RunItem] = Field(default_factory=list)
    events: List[SessionEvent] = Field(default_factory=list)
    last_seq: int = 0
    context_operation: ContextOperation = Field(default_factory=ContextOperation)
    context_config: Dict[str, int] = Field(default_factory=dict)
    unconsumed_inputs: List["UnconsumedInputItem"] = Field(default_factory=list)  # 所属运行已结束、尚未处理的消息
    model_id: Optional[str] = None
    reasoning: Optional[str] = None
    run_model: Optional[str] = None  # 活动运行快照里的模型；与选择不同时，下次新运行才切换
    run_reasoning: Optional[str] = None
    participate_in_memory: bool = True
    active_preset_id: Optional[str] = None
    active_preset: Optional[SessionPresetState] = None


class ModelSelectionRequest(BaseModel):
    model: str
    reasoning: str


class ModelSelectionResponse(BaseModel):
    model: str
    reasoning: str


class TurnRequestResponse(BaseModel):
    """由运行快照与事件重建的某一轮模型请求（只读调试）。"""
    run_id: str
    index: int
    turn_seq: int
    api_protocol: str = 'chat_completions'
    messages: List[Dict[str, Any]]
    tools: List[Dict[str, Any]]
    images: List[Dict[str, Any]] = Field(default_factory=list)


class GetSessionFilesResponse(BaseModel):
    """获取会话文件列表响应结构"""
    files: List[File] = Field(default_factory=list)


class UnconsumedInputItem(BaseModel):
    """已受理但所属运行已结束、尚未进入模型历史的消息；可经重新发起接口交给新运行。"""
    input_id: int
    run_id: str
    message_seq: int
    request_id: Optional[str] = None


class CreateSessionRequest(BaseModel):
    creation_id: UUID | None = None
    workspace_id: str | None = Field(default=None, description="会话所属的工作区；创建后不再改变，省略为独立对话")
    active_preset_id: str | None = Field(default=None, description="创建会话时锁定的内置场景预设")


GetSessionResponse.model_rebuild()
