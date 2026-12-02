"""本机评测批次、用例结果、轨迹指纹、人工盲评及可比较条件。"""
from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

EvaluationCaseId = str
EvaluationSide = Literal["baseline", "candidate"]
EvaluationOutcome = Literal["passed", "failed", "error"]
EvaluationState = Literal["running", "completed", "cancelled", "interrupted", "failed"]
EvaluationMode = Literal["single", "saved_version", "git_tag", "models", "preset_ablation", "bare"]
EvaluationAblationMode = Literal["preset_body_only"]
VERIFIER_REVISION = "1.0.1"
EvaluationGroupId = Literal["production", "ablation", "interactive", "workspace", "context"]
EvaluationLivePhase = Literal["preparing", "setup_env", "running", "verifying", "judging"]


class EvaluationGroupMeta(BaseModel):
    id: EvaluationGroupId
    title: str
    description: str
    order: int
    max_score: int = 0


class EvaluationCase(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: EvaluationCaseId
    title: str
    criteria: str
    group: EvaluationGroupId = "production"
    smoke: bool = False
    preset_id: str | None = None
    requires_workspace: bool = False
    turns_count: int = 1
    supports_ablation: bool = False
    max_score: int = 0
    turns: list[str] = Field(default_factory=list)
    rubric_labels: list[str] = Field(default_factory=list)


class EvaluationVersionInfo(BaseModel):
    label: str
    app_version: str
    is_release_tag: bool = False
    revision: str | None = None
    dirty: bool | None = None
    fingerprint: str | None = None


class EvaluationStart(BaseModel):
    mode: EvaluationMode = "single"
    ablation_mode: EvaluationAblationMode | None = None
    model: str = Field(min_length=1)
    baseline_model: str | None = None
    cases: list[EvaluationCaseId] = Field(min_length=1, max_length=30)
    repeats: int = Field(default=1, ge=1, le=3)
    compare: bool = False
    request_id: UUID
    reference_id: UUID | None = None
    baseline_tag: str | None = Field(default=None, pattern=r"^v\d+\.\d+\.\d+$")
    judge_model: str | None = None
    name: str | None = Field(default=None, max_length=80)
    notes: str | None = Field(default=None, max_length=500)


class EvaluationPatch(BaseModel):
    name: str | None = Field(default=None, max_length=80)
    notes: str | None = Field(default=None, max_length=500)
    pinned_baseline: bool | None = None
    revealed: bool | None = None


class EvaluationReviewSubmit(BaseModel):
    case_id: EvaluationCaseId
    repetition: int = Field(default=1, ge=1, le=3)
    vote: Literal["A", "B", "tie"]
    note: str | None = Field(default=None, max_length=500)


class EvaluationRerunRequest(BaseModel):
    request_id: UUID


class EvaluationCheck(BaseModel):
    label: str
    passed: bool
    detail: str


class EvaluationArtifact(BaseModel):
    artifact_id: str | None = None
    file_id: str | None = None
    filename: str
    size: int | None = None
    storage: Literal["eval_local", "legacy_file"] = "legacy_file"


class EvaluationMetrics(BaseModel):
    elapsed_ms: int
    first_model_ms: int | None = None
    model_ms: int | None = None
    tool_ms: int | None = None
    model_requests: int = 0
    tool_calls: int = 0
    input_tokens: int | None = None
    output_tokens: int | None = None
    cached_tokens: int | None = None
    cache_hit_rate: float | None = None
    decode_ms: int | None = None
    output_tps: float | None = None
    first_turn_input_tokens: int | None = None
    peak_input_tokens: int | None = None
    cost_nano_usd: int | None = None
    cost_nano_cny: int | None = None


class EvaluationToolStep(BaseModel):
    turn: int = 1
    tool_name: str
    function_name: str
    duration_ms: int | None = None
    success: bool = True
    arg_summary: str | None = None
    error: str | None = None


class EvaluationTrace(BaseModel):
    execution_profile: str | None = None
    active_preset_id: str | None = None
    preloaded_skills: list[str] | None = None
    tool_count: int | None = None
    first_turn_prompt_tokens: int | None = None
    run_execution_profiles: list[str | None] | None = None
    explicit_skill_ids: list[str] | None = None
    loaded_skills: list[str] = Field(default_factory=list)
    read_resources: list[str] = Field(default_factory=list)
    used_read_document: bool = False
    used_verify_office: bool = False
    used_register_preview: bool = False
    tool_error_count: int = 0
    tool_retry_count: int = 0
    compaction_count: int = 0
    memory_injected_count: int = 0
    retrieval_hit_count: int = 0
    context_breakdown: dict[str, int] | None = None
    steps: list[EvaluationToolStep] = Field(default_factory=list)
    slowest_steps: list[EvaluationToolStep] = Field(default_factory=list)


class EvaluationJudgeDimension(BaseModel):
    name: str
    score: int = Field(ge=1, le=5)
    reason: str


class EvaluationJudgeResult(BaseModel):
    judge_model: str
    overall: float | None = None
    dimensions: list[EvaluationJudgeDimension] = Field(default_factory=list)
    summary: str | None = None
    pairwise_winner: Literal["baseline", "candidate", "tie"] | None = None
    pairwise_consistent: bool | None = None
    pairwise_reason: str | None = None
    error: str | None = None
    error_kind: Literal["service", "parse", "evidence"] | None = None
    evidence_status: Literal["complete", "transcript_unavailable", "insufficient", "parse_error"] | None = None
    failed_files: list[str] = Field(default_factory=list)
    pairwise_error: str | None = None
    pairwise_error_kind: Literal["service", "parse", "evidence"] | None = None


class EvaluationHumanReview(BaseModel):
    case_id: EvaluationCaseId
    repetition: int = 1
    vote: Literal["A", "B", "tie"]
    resolved_winner: Literal["baseline", "candidate", "tie"] | None = None
    note: str | None = None
    updated_at: datetime


class EvaluationConversationTurn(BaseModel):
    turn: int
    role: Literal["user", "assistant"]
    text: str


class EvaluationMaterial(BaseModel):
    filename: str
    material_mode: Literal["pasted_text", "extracted_text", "image", "unavailable"]
    characters: int = 0
    detail: str | None = None


class EvaluationDelta(BaseModel):
    first_prompt_ratio: float | None = None
    elapsed_delta_ms: int | None = None
    score_delta: float | None = None


class EvaluationPairDelta(EvaluationDelta):
    case_id: EvaluationCaseId
    repetition: int


class EvaluationResult(BaseModel):
    case_id: EvaluationCaseId
    side: EvaluationSide
    repetition: int
    outcome: EvaluationOutcome
    checks: list[EvaluationCheck] = Field(default_factory=list)
    artifacts: list[EvaluationArtifact] = Field(default_factory=list)
    metrics: EvaluationMetrics | None = None
    trace: EvaluationTrace | None = None
    judge: EvaluationJudgeResult | None = None
    run_id: str | None = None
    model: str | None = None
    preset_id: str | None = None
    note: str | None = None
    reply: str | None = None
    conversation: list[EvaluationConversationTurn] | None = None
    verifier_revision: str | None = None
    materials: list[EvaluationMaterial] | None = None
    condition_warnings: list[str] = Field(default_factory=list)
    effective_request: dict[str, str | int | float | bool | None] | None = None


class EvaluationLiveStep(BaseModel):
    turn: int = 1
    function_name: str
    status: Literal["running", "ok", "error"] = "ok"
    duration_ms: int | None = None
    arg_summary: str | None = None
    error: str | None = None


class EvaluationLiveProgress(BaseModel):
    case_id: EvaluationCaseId | None = None
    case_title: str | None = None
    side: EvaluationSide | None = None
    repetition: int | None = None
    phase: EvaluationLivePhase = "preparing"
    phase_label: str
    started_at_ms: int | None = None
    turn_index: int = 1
    turns_total: int = 1
    model_requests: int = 0
    tool_calls: int = 0
    tool_errors: int = 0
    compaction_count: int = 0
    current_action: str | None = None
    reply_preview: str | None = None
    recent_steps: list[EvaluationLiveStep] = Field(default_factory=list)


class EvaluationBatch(BaseModel):
    id: UUID
    created_at: datetime
    state: EvaluationState
    mode: EvaluationMode = "single"
    ablation_mode: EvaluationAblationMode | None = None
    model: str
    baseline_model: str | None = None
    cases: list[EvaluationCaseId]
    repeats: int
    candidate: str
    baseline: str | None = None
    candidate_info: EvaluationVersionInfo | None = None
    baseline_info: EvaluationVersionInfo | None = None
    reference_id: UUID | None = None
    judge_model: str | None = None
    suite_version: str
    verifier_revision: str | None = None
    pair_deltas: list[EvaluationPairDelta] = Field(default_factory=list)
    total_delta: EvaluationDelta | None = None
    name: str | None = None
    notes: str | None = None
    pinned_baseline: bool = False
    revealed: bool = False
    condition_warnings: list[str] = Field(default_factory=list)
    conditions: str | None = None
    sampling: dict[str, int | float] = Field(default_factory=dict)
    results: list[EvaluationResult] = Field(default_factory=list)
    reviews: list[EvaluationHumanReview] = Field(default_factory=list)
    current: str | None = None
    live: EvaluationLiveProgress | None = None
    error: str | None = None


class WorktreeCacheEntry(BaseModel):
    tag: str
    revision: str
    path: str
    size_bytes: int | None = None
    last_used_at: datetime


class EvaluationCatalog(BaseModel):
    cases: list[EvaluationCase]
    groups: list[EvaluationGroupMeta] = Field(default_factory=list)
    candidate: str
    baseline: str | None = None
    candidate_info: EvaluationVersionInfo | None = None
    git_tags: list[str] = Field(default_factory=list)
    worktree_cache: list[WorktreeCacheEntry] = Field(default_factory=list)
    dev_git_available: bool = False


class EvaluationOverview(BaseModel):
    catalog: EvaluationCatalog
    batches: list[EvaluationBatch]
