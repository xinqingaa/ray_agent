#!/usr/bin/env python
# -*- coding: utf-8 -*-
import uuid
from app.domain.models.message import SkillSelection
from datetime import datetime
from enum import Enum
from typing import Literal, List, Union, Optional, Any, Dict, Annotated

from pydantic import field_validator, BaseModel, Field, PrivateAttr

from .clock import utc_now
from .retrieval import KnowledgeReference
from .file import File
from .plan import Plan, Step
from .plan_acceptance import PlanAcceptance
from .search import SearchResultItem
from .tool_result import ToolResult
from .workspace_preview import PreviewKind


class PlanEventStatus(str, Enum):
    """规划事件状态"""
    CREATED = "created"  # 已创建
    UPDATED = "updated"  # 已更新
    COMPLETED = "completed"  # 已完成


class StepEventStatus(str, Enum):
    """步骤事件状态"""
    STARTED = "started"  # 已开始
    COMPLETED = "completed"  # 已完成
    FAILED = "failed"  # 失败


class ToolEventStatus(str, Enum):
    """工具事件状态类型枚举"""
    CALLING = "calling"  # 调用中
    CALLED = "called"  # 调用完毕


class BaseEvent(BaseModel):
    """基础事件类型。seq 与 run_id 由事件仓库在写入时赋值，数据库是事实源。"""
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))  # 事件id
    type: Literal[""] = ""  # 事件的类型
    created_at: datetime = Field(default_factory=utc_now)  # 事件创建时间，UTC，毫秒精度落库
    seq: Optional[int] = None  # 会话内序号，从 1 递增
    run_id: Optional[str] = None  # 所属运行；用户消息属于它触发的运行


class PlanEvent(BaseEvent):
    """规划事件类型"""
    type: Literal["plan"] = "plan"
    plan: Plan  # 规划
    accepted_from: Optional[PlanAcceptance] = None
    accepted_message: Optional[str] = None
    progress_state: Literal["confirmed", "preparing", "unconfirmed", "not_needed"] = "confirmed"
    review_only: bool = False
    status: PlanEventStatus = PlanEventStatus.CREATED  # 规划事件状态


class TitleEvent(BaseEvent):
    """标题事件类型"""
    type: Literal["title"] = "title"
    title: str = ""  # 标题


class StepEvent(BaseEvent):
    """子任务/步骤事件"""
    type: Literal["step"] = "step"
    step: Step  # 步骤信息
    status: StepEventStatus = StepEventStatus.STARTED


class MessageEvent(BaseEvent):
    """消息事件，包含人类消息和AI消息"""
    type: Literal["message"] = "message"
    role: Literal["user", "assistant"] = "assistant"  # 消息角色
    message: str = ""  # 消息本身
    attachments: List[File] = Field(default_factory=list)  # 附件列表信息
    image_mode: Literal['auto', 'files'] = 'auto'
    skill: SkillSelection | None = None
    preset_id: Optional[str] = None
    knowledge_references: list[KnowledgeReference] = Field(default_factory=list)
    image_inputs: List[dict] = Field(default_factory=list)  # 用户图片的确定性输入规格
    image_input_note: Optional[str] = None  # 自动文件处理的事实说明，只用于模型上下文
    attempt: Optional[int] = None  # 助手正文对应的本轮模型请求序号；用户消息与交付通知为空


class BrowserToolContent(BaseModel):
    """浏览器工具扩展内容"""
    screenshot: Optional[str] = None
    content: Optional[str] = None
    outcome: Optional[ToolResult] = None
    url: Optional[str] = None
    title: Optional[str] = None
    tab_id: Optional[str] = None
    observation_status: Optional[str] = None


class SearchToolContent(BaseModel):
    """搜索工具内容"""
    results: List[SearchResultItem]  # 搜索结果列表


class ShellToolContent(BaseModel):
    """Shell工具内容"""
    console: Any  # 控制台内容
    outcome: Optional[ToolResult] = None


class FileToolContent(BaseModel):
    """文件工具内容"""
    content: str  # 文件内容
    outcome: Optional[ToolResult] = None


class ProtocolToolContent(BaseModel):
    """MCP/A2A 的唯一结果契约，实时流与持久化共用。"""
    outcome: ToolResult


ToolContent = Union[
    BrowserToolContent,
    SearchToolContent,
    ShellToolContent,
    FileToolContent,
    ProtocolToolContent,
]


class ToolResultShaping(BaseModel):
    """结果整形元数据：结果序列化后超过单条上限时，进入上下文的只是首尾预览。"""
    original_chars: int  # 完整内容（落盘文本，协议结果为适配层截断前的内容）的字符数
    preview_chars: int  # 进入上下文的预览序列化后的字符数
    truncated: bool = True
    full_output_path: Optional[str] = None  # 完整内容保存的文件路径（会话工作目录）；写入失败时为空，完整内容不可再读
    error: Optional[str] = None  # 写入失败的原因


class ToolEvent(BaseEvent):
    """工具事件"""
    type: Literal["tool"] = "tool"
    tool_call_id: str  # 工具调用id
    tool_name: str  # 工具箱/工具集的名字
    tool_content: Optional[ToolContent] = None  # 工具扩展内容
    function_name: str  # LLM调用函数/工具名字
    function_args: Dict[str, Any]  # LLM生成的工具调用参数
    function_result: Optional[ToolResult] = None  # 工具调用结果；called 事件上即进入上下文的内容（整形后为预览）
    status: ToolEventStatus = ToolEventStatus.CALLING  # 工具事件状态
    duration_ms: Optional[int] = None  # 工具管线从执行前到执行后的耗时，只在 called 事件上填写
    stages_ms: Dict[str, int] = Field(default_factory=dict)
    shaping: Optional[ToolResultShaping] = None  # 只在被整形的 called 事件上填写
    # 调用未执行：被工具策略禁止 / 被用户拒绝 / 计划模式不允许 / 预算收尾阶段不允许，只在 called 上
    denied_by: Optional[Literal["policy", "user", "plan_mode", "budget", "batch", "verification_cache", "verification_limit"]] = None
    _raw_result: Optional[ToolResult] = PrivateAttr(default=None)  # 整形前的结果，只供运行器生成展示内容

    @field_validator('tool_content', mode='before')
    @classmethod
    def parse_content(cls, value, info):
        if isinstance(value, dict):
            content_type = {'browser':BrowserToolContent, 'web':BrowserToolContent, 'shell':ShellToolContent, 'file':FileToolContent,
                            'search':SearchToolContent}.get(info.data.get('tool_name'))
            if content_type is not None and (info.data.get('tool_name') != 'search' or 'results' in value):
                return content_type.model_validate(value)
            if "outcome" in value:
                return ProtocolToolContent.model_validate(value)
        return value

    @property
    def raw_result(self) -> Optional[ToolResult]:
        return self._raw_result if self._raw_result is not None else self.function_result


class ApprovalStatus(str, Enum):
    PENDING = "pending"  # 等待用户批准或拒绝
    APPROVED = "approved"  # 用户批准，该调用执行一次
    REJECTED = "rejected"  # 用户拒绝，调用未执行
    EXPIRED = "expired"  # 运行在等待审批时被停止或中断，审批失效


class ApprovalEvent(BaseEvent):
    """工具级审批：策略为 ask 的调用在执行前发出 pending，运行进入 waiting（原因 approval）；
    用户回复写 approved / rejected，运行终止时写 expired。同一调用的后续事件复制请求的字段，只改状态与时间。"""
    type: Literal["approval"] = "approval"
    tool_call_id: str
    tool_name: str  # 工具集名字（mcp、a2a、shell 等）
    function_name: str  # 模型调用的函数名；MCP 是带哈希的别名，原始名称在 service_tool
    function_args: Dict[str, Any] = Field(default_factory=dict)
    status: ApprovalStatus = ApprovalStatus.PENDING
    rule: Optional[str] = None  # 命中的策略规则键，如 mcp:*
    service: Optional[str] = None  # MCP 服务名或 A2A 远程 Agent id
    service_tool: Optional[str] = None  # MCP 服务端的原始工具名；A2A 为 call_remote_agent
    decided_at: Optional[datetime] = None  # approved / rejected / expired 的时间

    def decided(self, status: ApprovalStatus) -> "ApprovalEvent":
        """同一调用的状态变化事件：新 id、未写入（无 seq），其余字段不变。"""
        return self.model_copy(update={
            "id": str(uuid.uuid4()),
            "status": status,
            "decided_at": utc_now(),
            "created_at": utc_now(),
            "seq": None,
        }, deep=True)


class WaitEvent(BaseEvent):
    """等待事件，等待用户输入确认"""
    type: Literal["wait"] = "wait"


class ErrorEvent(BaseEvent):
    """错误事件"""
    type: Literal["error"] = "error"
    error: str = ""  # 错误信息
    context_estimate: Optional[Dict[str, Any]] = None
    fixed_input_exceeded: bool = False


class DoneEvent(BaseEvent):
    """结束事件类型"""
    type: Literal["done"] = "done"
    outcome: Literal["complete", "partial"] = "complete"
    missing: List[str] = Field(default_factory=list)


class TurnPhase(str, Enum):
    STARTED = "started"
    COMPLETED = "completed"


class TurnUsage(BaseModel):
    """一轮内返回了响应的各次尝试的用量合计；服务未返回的项为空。"""
    prompt_tokens: Optional[int] = None
    completion_tokens: Optional[int] = None
    cached_tokens: Optional[int] = None
    reasoning_tokens: Optional[int] = None
    cost_nano_usd: Optional[int] = None
    cost_nano_cny: Optional[int] = None
    price_periods: List[str] = Field(default_factory=list)


class TurnEvent(BaseEvent):
    """轮次边界：一轮是一次模型请求（含传输重试）及其返回的工具批次。

    started 在请求发出前写入；completed 在批次全部有结果、提问中止批次、截断丢弃或请求失败后写入。
    进入终态时若最后一轮只有 started，账本在同一事务里补写 completed。
    """
    type: Literal["turn"] = "turn"
    phase: TurnPhase
    index: int  # 运行内从 1 递增
    model_id: Optional[str] = None
    # started
    context_estimate: Optional[Dict[str, Any]] = None  # 本轮请求的容量估算，字段见 ContextEstimate.as_dict()
    context_window: Optional[int] = None  # 本轮请求所用模型的上下文窗口
    # completed
    model_ms: Optional[int] = None  # 各次尝试的请求耗时合计，不含重试间隔
    attempts: Optional[int] = None  # 本轮发出的模型请求次数（含重试）
    ttft_ms: Optional[int] = None  # 产出本次响应的那次请求的首字延迟；非流式为空
    decode_ms: Optional[int] = None  # 产出本次响应的那次请求的纯解码耗时；非流式或无法测算时为空
    usage: Optional[TurnUsage] = None
    finish_reason: Optional[str] = None
    tool_call_ids: List[str] = Field(default_factory=list)  # 本轮经过工具管线、有 called 事件的调用
    tools_ms: Optional[int] = None  # 批次内工具耗时合计
    error: Optional[str] = None  # 请求失败时的原因代码
    reasoning_content: Optional[str] = None  # 本轮持久化思考原文或摘要（如有）


class AttemptReason(str, Enum):
    """失败的模型请求为什么没有进入历史。值稳定，界面文案由前端映射。"""
    TRANSPORT = "transport"  # 连接、超时、限流、5xx
    STREAM_INTERRUPTED = "stream_interrupted"  # 流在 finish_reason 前结束
    EMPTY = "empty"  # 既无文本也无工具调用
    MODEL_ERROR = "model_error"  # 不可重试的请求错误
    CANCELLED = "cancelled"  # 用户停止时这次请求还在进行


class AttemptEvent(BaseEvent):
    """一次失败、被重试或被停止取消的模型请求。不进入模型历史，请求重建忽略它。"""
    type: Literal["attempt"] = "attempt"
    turn: int  # 运行内轮次序号，与 turn.index 相同
    attempt: int  # 该轮内从 1 递增，含重试
    reason: AttemptReason
    chars: int = 0  # 这次尝试已经推送的文本字符数，不含推理内容
    retried: bool = False  # 这次失败之后还会再请求一次
    partial_text: Optional[str] = None  # 用户停止前已流式推送的可见文本片段（仅展示用，不进入模型历史）
    partial_reasoning: Optional[str] = None  # 用户停止前已流式推送的思考片段（仅展示用，不进入模型历史）


class RunEvent(BaseEvent):
    """运行创建与每次状态变化；进入终态时附带汇总。"""
    type: Literal["run"] = "run"
    status: str  # RunStatus 取值
    reason: Optional[str] = None
    summary: Optional[Dict[str, Any]] = None  # RunSummary 字段，终态才有
    mode: Optional[str] = None  # RunMode 取值，运行账本写入的每条 run 事件都带上


class ContextOp(str, Enum):
    APPEND = "append"  # 向模型历史追加消息（system 除外，system 在运行快照里）
    STRIP_REASONING = "strip_reasoning"  # 按 Memory.strip_reasoning 删除此前消息的推理字段
    REPLACE = "replace"  # 压缩：system 之后的全部消息替换为 messages（摘要、重新注入的用户原文、保留区）


class ContextEvent(BaseEvent):
    """模型可见即已记录：模型历史的每次变化都先成为事件，请求重建按序回放这些事件。"""
    type: Literal["context"] = "context"
    plan_check: Optional[Literal["scope", "notice", "corrected"]] = None
    op: ContextOp = ContextOp.APPEND
    messages: List[Dict[str, Any]] = Field(default_factory=list)
    # 本批上下文首次写入时随之消费的持久输入；不落库，由运行器在同一事务中标记消费
    _input_ids: List[int] = PrivateAttr(default_factory=list)


class CompactUsage(BaseModel):
    """摘要请求各次尝试的用量合计；属于运行时计入运行的模型请求数与 tokens，不算一轮。"""
    attempts: int = 0
    prompt_tokens: Optional[int] = None
    completion_tokens: Optional[int] = None
    cached_tokens: Optional[int] = None
    cost_nano_usd: Optional[int] = None
    cost_nano_cny: Optional[int] = None


class CompactEvent(BaseEvent):
    """上下文压缩：较早的轮次替换为摘要，用户消息原文重新注入。随后的 context(replace) 事件携带替换后的消息全文。

    manual 由用户在没有活动运行时发起，这条事件与随后的 context(replace) 不属于任何运行（run_id 为空）。
    """
    type: Literal["compact"] = "compact"
    # 估算超过水位 / 服务端以上下文超长拒绝 / 用户手动压缩
    trigger: Literal["watermark", "overflow", "manual"] = "watermark"
    before_estimate: Dict[str, Any] = Field(default_factory=dict)  # 压缩前的容量估算
    after_estimate: Dict[str, Any] = Field(default_factory=dict)  # 替换后的容量估算
    summarized_turns: int = 0  # 进入摘要的轮数（助手消息及其工具结果）
    kept_turns: int = 0  # 原样保留的最近轮数
    summary: str = ""  # 摘要全文
    reinjected_event_seqs: List[int] = Field(default_factory=list)  # 重新注入的用户消息对应的 message 事件
    omitted_user_messages: int = 0  # 因总量上限未重新注入、只由摘要覆盖的用户消息条数
    usage: CompactUsage = Field(default_factory=CompactUsage)


class CleanupTarget(BaseModel):
    kind: Literal["shell", "a2a", "browser"] = "shell"
    id: str
    success: bool
    message: str = ""


class CleanupEvent(BaseEvent):
    """停止后的收尾结果：逐个终止本次运行登记的 Shell 会话。失败不改变运行终态。"""
    type: Literal["cleanup"] = "cleanup"
    targets: List[CleanupTarget] = Field(default_factory=list)


class EnvironmentEvent(BaseEvent):
    """应用协调层记录环境准备；与模型 turn 分开，重连可重建。"""
    type: Literal["environment"] = "environment"
    status: Literal["preparing", "ready"]
    message: Optional[str] = None


class PreviewEvent(BaseEvent):
    """应用内项目预览登记事件：用于在对话时间线呈现一键预览卡片。"""
    type: Literal["preview"] = "preview"
    preview_id: str
    name: str
    kind: PreviewKind = "static"
    root_id: str
    relative_path: str = ""
    entry_path: str = ""
    workspace_id: Optional[str] = None
    note: str = ""


# 定义应用事件类型声明
Event = Annotated[
    Union[
        PlanEvent,
        TitleEvent,
        StepEvent,
        MessageEvent,
        ToolEvent,
        WaitEvent,
        ErrorEvent,
        DoneEvent,
        TurnEvent,
        AttemptEvent,
        RunEvent,
        ContextEvent,
        CompactEvent,
        CleanupEvent,
        EnvironmentEvent,
        ApprovalEvent,
        PreviewEvent,
    ],
    Field(discriminator="type"),
]


def latest_plan(events: List["BaseEvent"]) -> Optional[Plan]:
    """事件列表中最新的计划。"""
    for event in reversed(events):
        if isinstance(event, PlanEvent):
            return event.plan
    return None
