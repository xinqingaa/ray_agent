import {del, get, patch, post, put} from './fetch'
import type {components} from '../../../../contracts/generated/openapi'

type Schemas = components['schemas']
export type EvaluationOverview = Schemas['EvaluationOverview']
export type EvaluationBatch = Schemas['EvaluationBatch']
export type EvaluationStart = Schemas['EvaluationStart']
export type EvaluationResult = Schemas['EvaluationResult']
export type EvaluationArtifact = Schemas['EvaluationArtifact']
export type EvaluationCase = Schemas['EvaluationCase']
export type EvaluationCaseId = Schemas['EvaluationCase']['id']
export type EvaluationMode = NonNullable<EvaluationStart['mode']>
export type EvaluationGroupId = NonNullable<EvaluationCase['group']>
export type EvaluationGroupMeta = Schemas['EvaluationGroupMeta']
export type EvaluationVersionInfo = Schemas['EvaluationVersionInfo']
export type EvaluationTrace = Schemas['EvaluationTrace']
export type EvaluationToolStep = Schemas['EvaluationToolStep']
export type EvaluationJudgeResult = Schemas['EvaluationJudgeResult']
export type EvaluationHumanReview = Schemas['EvaluationHumanReview']
export type EvaluationPatch = Schemas['EvaluationPatch']
export type EvaluationReviewSubmit = Schemas['EvaluationReviewSubmit']
export type WorktreeCacheEntry = Schemas['WorktreeCacheEntry']

export const evaluationApi = {
  overview: () => get<EvaluationOverview>('/evaluation'),
  batch: (id: string) => get<EvaluationBatch>(`/evaluation/${id}`),
  start: (request: EvaluationStart) => post<EvaluationBatch>('/evaluation', request),
  patch: (id: string, body: EvaluationPatch) => patch<EvaluationBatch>(`/evaluation/${id}`, body),
  remove: (id: string) => del<{deleted: boolean}>(`/evaluation/${id}`),
  cancel: (id: string) => post<EvaluationBatch>(`/evaluation/${id}/cancel`, {}),
  rerunFailed: (id: string, requestId: string) =>
    post<EvaluationBatch>(`/evaluation/${id}/rerun-failed`, {request_id: requestId}),
  submitReview: (id: string, body: EvaluationReviewSubmit) =>
    put<EvaluationBatch>(`/evaluation/${id}/reviews`, body),
  clearWorktrees: () => del<{cleared: boolean}>('/evaluation/worktrees'),
}
