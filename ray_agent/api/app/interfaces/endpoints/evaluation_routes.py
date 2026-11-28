"""桌面开发者评测的实例内接口（产物纯文件存储，不访问主库 SQLite）。"""
import mimetypes
from functools import cache
from urllib.parse import quote
from uuid import UUID

from fastapi import APIRouter, Depends, Request
from starlette.responses import Response as RawResponse, StreamingResponse

from app.application.errors.exceptions import BadRequestError
from app.application.services.evaluation_service import EvaluationService
from app.application.services.file_preview_service import FilePreviewService
from app.domain.models.evaluation import (
    EvaluationBatch,
    EvaluationOverview,
    EvaluationPatch,
    EvaluationRerunRequest,
    EvaluationReviewSubmit,
    EvaluationStart,
)
from app.domain.models.file_preview import PreviewQuery
from app.domain.models.model_catalog import active_models, configured_sampling, connection_issue
from app.interfaces.endpoints.preview_routes import inline_content
from app.interfaces.instance_access import issue_ticket
from app.interfaces.schemas.base import Response
from app.interfaces.schemas.core import ResourceTicket
from app.interfaces.service_dependencies import get_app_config_service
from core.paths import data_root

router = APIRouter(prefix="/evaluation", tags=["评测"])
_LOCAL_PREVIEW = FilePreviewService(None, None)


async def _get_sampling(model: str) -> dict:
    config = await get_app_config_service().get_llm_config()
    entry = next((item for item in active_models(config) if item.id == model), None)
    if entry is None or connection_issue(config, model):
        raise BadRequestError("请选择当前可用的模型")
    return configured_sampling(config, model).model_dump(mode="json")


@cache
def _service(root):
    return EvaluationService(root / "evaluation", save_artifact=None, get_sampling=_get_sampling)


def service() -> EvaluationService:
    return _service(data_root().root)


@router.get("", response_model=Response[EvaluationOverview])
async def overview():
    return Response.success(service().overview())


@router.post("", response_model=Response[EvaluationBatch])
async def start(body: EvaluationStart):
    await _get_sampling(body.model)
    if body.baseline_model:
        await _get_sampling(body.baseline_model)
    if body.judge_model:
        await _get_sampling(body.judge_model)
    return Response.success(service().start(body))


@router.delete("/worktrees", response_model=Response[dict])
async def clear_worktrees():
    return Response.success(await service().clear_worktrees())


@router.get("/{batch_id}", response_model=Response[EvaluationBatch])
async def batch(batch_id: UUID):
    return Response.success(service().get(batch_id, redact=True))


@router.patch("/{batch_id}", response_model=Response[EvaluationBatch])
async def patch_batch(batch_id: UUID, body: EvaluationPatch):
    return Response.success(service().patch(batch_id, body))


@router.delete("/{batch_id}", response_model=Response[dict])
async def delete_batch(batch_id: UUID):
    service().delete(batch_id)
    return Response.success({"deleted": True})


@router.post("/{batch_id}/cancel", response_model=Response[EvaluationBatch])
async def cancel(batch_id: UUID):
    return Response.success(await service().cancel(batch_id))


@router.post("/{batch_id}/rerun-failed", response_model=Response[EvaluationBatch])
async def rerun_failed(batch_id: UUID, body: EvaluationRerunRequest):
    return Response.success(service().rerun_failed(batch_id, body))


@router.put("/{batch_id}/reviews", response_model=Response[EvaluationBatch])
async def submit_review(batch_id: UUID, body: EvaluationReviewSubmit):
    return Response.success(service().submit_review(batch_id, body))


@router.get("/{batch_id}/artifacts/{artifact_id}/preview")
async def eval_artifact_preview(batch_id: UUID, artifact_id: str, query: PreviewQuery = Depends()):
    path, filename = service().resolve_artifact(batch_id, artifact_id)
    return Response.success(data=await _LOCAL_PREVIEW.preview(query, local_path=path, filename=filename))


@router.get("/{batch_id}/artifacts/{artifact_id}/preview/content", name="eval_artifact_content")
async def eval_artifact_content(batch_id: UUID, artifact_id: str, request: Request, revision: str | None = None):
    path, filename = service().resolve_artifact(batch_id, artifact_id)
    return await inline_content(request, _LOCAL_PREVIEW, revision, local_path=path, filename=filename)


@router.post("/{batch_id}/artifacts/{artifact_id}/preview/ticket", response_model=Response[ResourceTicket])
async def eval_artifact_ticket(batch_id: UUID, artifact_id: str, request: Request) -> Response[ResourceTicket]:
    service().resolve_artifact(batch_id, artifact_id)
    ticket, expires_at = issue_ticket(
        request.app.url_path_for("eval_artifact_content", batch_id=str(batch_id), artifact_id=artifact_id)
    )
    return Response.success(data=ResourceTicket(ticket=ticket, expires_at=expires_at))


@router.get("/{batch_id}/artifacts/{artifact_id}/download")
@router.head("/{batch_id}/artifacts/{artifact_id}/download")
async def download_eval_artifact(batch_id: UUID, artifact_id: str, request: Request):
    path, filename = service().resolve_artifact(batch_id, artifact_id)
    size = path.stat().st_size
    encoded = quote(filename)
    media_type = mimetypes.guess_type(filename)[0] or "application/octet-stream"
    headers = {
        "Content-Disposition": f"attachment; filename*=utf-8''{encoded}",
        "Content-Length": str(size),
        "Cache-Control": "no-store",
    }
    if request.method == "HEAD":
        return RawResponse(media_type=media_type, headers=headers)
    handle = path.open("rb")

    def chunks():
        try:
            while chunk := handle.read(256 * 1024):
                yield chunk
        finally:
            handle.close()

    return StreamingResponse(content=chunks(), media_type=media_type, headers=headers)
