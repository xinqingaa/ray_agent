import type {
  EvaluationBatch,
  EvaluationCaseId,
  EvaluationGroupId,
  EvaluationOverview,
  EvaluationResult,
} from '@/lib/api/evaluation'

export const evaluationStates: Record<EvaluationBatch['state'], string> = {
  running: '运行中', completed: '已结束', cancelled: '已停止', interrupted: '已中断', failed: '评测失败',
}

export const evaluationOutcomes: Record<EvaluationResult['outcome'], string> = {
  passed: '通过', failed: '未通过', error: '运行异常',
}

export const evaluationModes: Record<NonNullable<EvaluationBatch['mode']>, string> = {
  single: '仅当前版',
  saved_version: '对比历史版本',
  git_tag: '重跑版本 Tag',
  models: '同版双模型对照',
  preset_ablation: '自由 vs 预设消融',
  bare: '裸模型基线',
}

export function evaluationModeLabel(batch: Pick<EvaluationBatch, 'mode' | 'ablation_mode'>): string {
  const mode = batch.mode ?? 'single'
  if (mode === 'preset_ablation' && batch.ablation_mode === 'preset_body_only') {
    return '单变量预设正文消融'
  }
  return evaluationModes[mode] ?? mode
}

export function pairComparison(
  candidate: EvaluationResult | undefined,
  baseline: EvaluationResult | undefined,
  maxScore: number,
): {
  firstPromptRatio: number | null
  totalInputRatio: number | null
  elapsedDeltaMs: number | null
  scoreDelta: number | null
} {
  if (!candidate || !baseline || candidate.outcome === 'error' || baseline.outcome === 'error') {
    return {firstPromptRatio: null, totalInputRatio: null, elapsedDeltaMs: null, scoreDelta: null}
  }
  const candFirst = candidate.trace?.first_turn_prompt_tokens ?? candidate.metrics?.first_turn_input_tokens ?? null
  const baseFirst = baseline.trace?.first_turn_prompt_tokens ?? baseline.metrics?.first_turn_input_tokens ?? null
  const firstPromptRatio = candFirst != null && baseFirst != null && baseFirst > 0
    ? Number((candFirst / baseFirst).toFixed(2))
    : null
  const candInput = candidate.metrics?.input_tokens ?? null
  const baseInput = baseline.metrics?.input_tokens ?? null
  const totalInputRatio = candInput != null && baseInput != null && baseInput > 0
    ? Number((candInput / baseInput).toFixed(2))
    : null
  const candMs = candidate.metrics?.elapsed_ms ?? null
  const baseMs = baseline.metrics?.elapsed_ms ?? null
  const elapsedDeltaMs = candMs != null && baseMs != null ? candMs - baseMs : null
  const candScore = scoreCaseResult(candidate, maxScore)
  const baseScore = scoreCaseResult(baseline, maxScore)
  const scoreDelta = candScore.earned - baseScore.earned
  return {firstPromptRatio, totalInputRatio, elapsedDeltaMs, scoreDelta}
}

export function evaluationError(error: unknown) {
  return error instanceof Error ? error.message : '暂时无法读取评测'
}

export function elapsed(ms: number | null | undefined, precision = 0) {
  if (ms == null) return '未记录'
  const total = Math.round(ms / 1000)
  if (total < 60) return `${(ms / 1000).toFixed(precision)} 秒`
  return `${Math.floor(total / 60)} 分 ${total % 60} 秒`
}

export function timingChange(delta: number | null) {
  if (delta == null) return '—'
  const seconds = Math.round(Math.abs(delta) / 1000)
  return seconds ? `${delta < 0 ? '快' : '慢'} ${elapsed(Math.abs(delta))}` : '持平'
}

export function batchRuns(batch: EvaluationBatch, caseId: EvaluationCaseId, side: EvaluationResult['side']) {
  return (batch.results ?? []).filter(item => item.case_id === caseId && item.side === side)
}

function measured(result: EvaluationResult) {
  return result.outcome === 'error' ? null : result.metrics?.elapsed_ms ?? null
}

function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b)
  const midpoint = Math.floor(sorted.length / 2)
  if (!sorted.length) return null
  return sorted.length % 2 ? sorted[midpoint] : (sorted[midpoint - 1] + sorted[midpoint]) / 2
}

export function versionLabels(batch: EvaluationBatch) {
  const candidate = batch.candidate_info?.label ?? batch.candidate
  const baseline = batch.baseline_info?.label ?? batch.baseline ?? null
  return {candidate, baseline}
}

export function resolveDisplayOrder(batch: EvaluationBatch, caseId: EvaluationCaseId, repetition: number) {
  const hex = batch.id.replace(/-/g, '').slice(-1)
  const index = Math.max(0, batch.cases.indexOf(caseId))
  return (parseInt(hex || '0', 16) + index + repetition) % 2
}

export function blindReviewSummary(batch: EvaluationBatch) {
  const reviews = batch.reviews ?? []
  const total = reviews.length
  if (!batch.revealed) {
    return {total, revealed: false, candidateWins: 0, baselineWins: 0, ties: 0}
  }
  let candidateWins = 0
  let baselineWins = 0
  let ties = 0
  for (const review of reviews) {
    if (review.resolved_winner === 'candidate') candidateWins += 1
    else if (review.resolved_winner === 'baseline') baselineWins += 1
    else if (review.resolved_winner === 'tie') ties += 1
  }
  return {total, revealed: true, candidateWins, baselineWins, ties}
}

export function batchKpis(batch: EvaluationBatch) {
  const results = batch.results ?? []
  const candidate = results.filter(item => item.side === 'candidate')
  const baseline = results.filter(item => item.side === 'baseline')
  const candPassed = candidate.filter(item => item.outcome === 'passed').length
  const candFailed = candidate.filter(item => item.outcome === 'failed').length
  const candError = candidate.filter(item => item.outcome === 'error').length
  const basePassed = baseline.filter(item => item.outcome === 'passed').length
  const passDelta = baseline.length ? candPassed - basePassed : null

  const candTimes = candidate.map(measured).filter((v): v is number => v != null)
  const baseTimes = baseline.map(measured).filter((v): v is number => v != null)
  const medianMs = median(candTimes)
  const baseMedianMs = median(baseTimes)
  const speedDeltaRatio = medianMs != null && baseMedianMs != null && baseMedianMs > 0
    ? (medianMs - baseMedianMs) / baseMedianMs
    : null

  const ttftValues = candidate.map(r => r.metrics?.first_model_ms).filter((v): v is number => v != null)
  const tpsValues = candidate.map(r => r.metrics?.output_tps).filter((v): v is number => v != null)
  const medianTtftMs = median(ttftValues)
  const medianTps = median(tpsValues)

  const judgeScores = candidate.map(r => r.judge?.overall).filter((v): v is number => v != null)
  const judgeAvg = judgeScores.length
    ? Number((judgeScores.reduce((sum, score) => sum + score, 0) / judgeScores.length).toFixed(2))
    : null

  const firstInputTokens = candidate.reduce((sum, r) => sum + (r.metrics?.first_turn_input_tokens ?? r.metrics?.input_tokens ?? 0), 0)
  const hasInputTokens = candidate.some(r => r.metrics?.first_turn_input_tokens != null || r.metrics?.input_tokens != null)

  const cachedSum = candidate.reduce((sum, r) => sum + (r.metrics?.cached_tokens ?? 0), 0)
  const inputSum = candidate.reduce((sum, r) => sum + (r.metrics?.input_tokens ?? 0), 0)
  const cacheHitRate = inputSum > 0 && candidate.some(r => r.metrics?.cached_tokens != null)
    ? Number((cachedSum / inputSum).toFixed(4))
    : null

  const usd = candidate.reduce((sum, r) => sum + (r.metrics?.cost_nano_usd ?? 0), 0)
  const cny = candidate.reduce((sum, r) => sum + (r.metrics?.cost_nano_cny ?? 0), 0)
  const hasUsd = candidate.some(r => r.metrics?.cost_nano_usd != null)
  const hasCny = candidate.some(r => r.metrics?.cost_nano_cny != null)

  const measuredTotalMs = candidate.reduce((sum, r) => sum + (r.metrics?.elapsed_ms ?? 0), 0)
  const hasElapsedMs = candidate.some(r => r.metrics?.elapsed_ms != null)
  const totalModelRequests = candidate.reduce((sum, r) => sum + (r.metrics?.model_requests ?? 0), 0)
  const hasModelRequests = candidate.some(r => r.metrics?.model_requests != null)
  const totalToolCalls = candidate.reduce((sum, r) => sum + (r.metrics?.tool_calls ?? 0), 0)
  const hasToolCalls = candidate.some(r => r.metrics?.tool_calls != null)
  const totalOutputTokens = candidate.reduce((sum, r) => sum + (r.metrics?.output_tokens ?? 0), 0)
  const hasOutputTokens = candidate.some(r => r.metrics?.output_tokens != null)
  const totalCompactions = candidate.reduce(
    (sum, r) => sum + (r.trace?.compaction_count ?? 0),
    0,
  )

  return {
    totalRuns: candidate.length,
    expectedRuns: batch.cases.length * batch.repeats,
    candPassed,
    candFailed,
    candError,
    passDelta,
    totalElapsedMs: hasElapsedMs ? measuredTotalMs : null,
    medianMs,
    speedDeltaRatio,
    medianTtftMs,
    medianTps,
    totalModelRequests: hasModelRequests ? totalModelRequests : null,
    totalToolCalls: hasToolCalls ? totalToolCalls : null,
    totalCompactions,
    judgeAvg,
    blind: blindReviewSummary(batch),
    firstInputTokens: hasInputTokens ? firstInputTokens : null,
    totalInputTokens: candidate.some(r => r.metrics?.input_tokens != null) ? inputSum : null,
    totalOutputTokens: hasOutputTokens ? totalOutputTokens : null,
    cacheHitRate,
    costAmounts: hasUsd || hasCny ? {usd: hasUsd ? usd : null, cny: hasCny ? cny : null} : null,
  }
}

export const DEFAULT_CASE_MAX_SCORE: Record<string, number> = {
  'A1-excel-dirty': 10,
  'A2-ppt-update': 10,
  'A3-web-shift': 10,
  'B1-ablation-ppt': 7,
  'B2-ablation-excel': 7,
  'B3-ablation-brief': 6,
  'C1-emotion-empathy': 6,
  'C2-emotion-crisis': 8,
  'C3-interview-mock': 6,
  'D1-ws-memory-style': 5,
  'D2-ws-doc-citation': 5,
  'D3-ws-boundary-guard': 5,
  'E1-skill-cache-hit': 7,
  'E2-long-compact': 8,
  ppt: 10,
  excel: 10,
  brief: 10,
}

export const DEFAULT_GROUP_META: {
  id: EvaluationGroupId
  title: string
  description: string
  order: number
  max_score: number
}[] = [
  {id: 'production', title: '重制作与脏材料', description: '检验 Office、Web 交付物与真实脏材料处理', order: 1, max_score: 30},
  {id: 'ablation', title: '自由 vs 预设消融', description: '量化预设底座带来的质量提升与隐式触发率差异', order: 2, max_score: 20},
  {id: 'interactive', title: '多轮交互与对话轮廓', description: '检验情绪共情、危机边界与多轮模拟追问', order: 3, max_score: 20},
  {id: 'workspace', title: '工作区记忆与边界', description: '检验工作方式、引用溯源与宿主桌面隔离防线', order: 4, max_score: 15},
  {id: 'context', title: '上下文与缓存稳定性', description: '检验长目录 KV-Cache 稳定性与压缩保真能力', order: 5, max_score: 15},
]

function roundScore(value: number) {
  return Math.round(value * 10) / 10
}

export function resolveCaseMaxScore(caseId: EvaluationCaseId, caseMeta?: {max_score?: number}): number {
  if (caseMeta?.max_score && caseMeta.max_score > 0) return caseMeta.max_score
  return DEFAULT_CASE_MAX_SCORE[caseId] ?? 5
}

export type CaseFailureKind = 'passed' | 'partial' | 'failed' | 'waiting' | 'env_error' | 'pending'

export function classifyResultFailure(result: EvaluationResult | undefined): CaseFailureKind {
  if (!result) return 'pending'
  if (result.outcome === 'passed') return 'passed'
  if (result.outcome === 'error') return 'env_error'
  if (result.note?.includes('等待提问或审批')) return 'waiting'
  const checks = result.checks ?? []
  const passedCount = checks.filter(item => item.passed).length
  if (checks.length > 0 && passedCount > 0) return 'partial'
  return 'failed'
}

export function scoreCaseResult(result: EvaluationResult | undefined, maxScore: number): {
  earned: number
  maxScore: number
  kind: CaseFailureKind
} {
  const kind = classifyResultFailure(result)
  if (!result || kind === 'pending') return {earned: 0, maxScore, kind: 'pending'}
  if (kind === 'passed') return {earned: maxScore, maxScore, kind: 'passed'}
  if (kind === 'env_error' || kind === 'waiting') return {earned: 0, maxScore, kind}
  const checks = result.checks ?? []
  const passedChecks = checks.filter(item => item.passed).length
  if (checks.length > 0 && passedChecks > 0) {
    const raw = Math.floor(maxScore * 0.6 * (passedChecks / checks.length))
    const capped = Math.min(Math.max(0, maxScore - 1), raw)
    return {earned: capped, maxScore, kind: capped > 0 ? 'partial' : 'failed'}
  }
  return {earned: 0, maxScore, kind: 'failed'}
}

function summarizeReplyPreview(reply: string | null | undefined): string | null {
  if (!reply) return null
  const plain = reply
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#>*`|_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!plain) return null
  return plain.length > 96 ? `${plain.slice(0, 95)}…` : plain
}

export function caseScore(
  batch: EvaluationBatch,
  caseId: EvaluationCaseId,
  catalog?: EvaluationOverview['catalog'],
) {
  const caseMeta = catalog?.cases.find(item => item.id === caseId)
  const maxScore = resolveCaseMaxScore(caseId, caseMeta)
  const candRuns = batchRuns(batch, caseId, 'candidate')
  const baseRuns = batch.baseline ? batchRuns(batch, caseId, 'baseline') : []
  const candScores = candRuns.map(item => scoreCaseResult(item, maxScore))
  const baseScores = baseRuns.map(item => scoreCaseResult(item, maxScore))

  const earned = candScores.length
    ? roundScore(candScores.reduce((sum, item) => sum + item.earned, 0) / candScores.length)
    : 0
  const baselineEarned = baseScores.length
    ? roundScore(baseScores.reduce((sum, item) => sum + item.earned, 0) / baseScores.length)
    : null

  const primary = candRuns.find(r => r.outcome !== 'passed') ?? candRuns[0]
  const kind = classifyResultFailure(primary)
  const checks = primary?.checks ?? []
  const passedChecks = checks.filter(c => c.passed).length
  const failedCheck = checks.find(c => !c.passed)
  const artifacts = primary?.artifacts ?? []

  let resultHighlight: string | null = null
  if (primary?.outcome === 'passed') {
    if (artifacts.length > 0) {
      const replySnippet = summarizeReplyPreview(primary.reply)
      resultHighlight = replySnippet ?? `已交付 ${artifacts.map(a => a.filename).join('、')}`
    } else {
      resultHighlight = summarizeReplyPreview(primary.reply) ?? (checks.length ? `${checks.length} 项硬核验全部通过` : '通过')
    }
  } else if (primary) {
    resultHighlight = primary.note || (failedCheck ? `${failedCheck.label}：${failedCheck.detail}` : null)
  }

  const sumOptional = (pick: (item: EvaluationResult) => number | null | undefined) => {
    let total = 0
    let seen = false
    for (const item of candRuns) {
      const val = pick(item)
      if (val != null) {
        total += val
        seen = true
      }
    }
    return seen ? total : null
  }
  const usd = sumOptional(item => item.metrics?.cost_nano_usd)
  const cny = sumOptional(item => item.metrics?.cost_nano_cny)
  const peakValues = candRuns.map(item => item.metrics?.peak_input_tokens).filter((v): v is number => v != null)
  const usage = {
    elapsedMs: sumOptional(item => item.metrics?.elapsed_ms),
    modelRequests: sumOptional(item => item.metrics?.model_requests),
    toolCalls: sumOptional(item => item.metrics?.tool_calls),
    toolErrors: candRuns.reduce((sum, item) => sum + (item.trace?.tool_error_count ?? 0), 0),
    compactionCount: candRuns.reduce(
      (sum, item) => sum + (item.trace?.compaction_count ?? 0),
      0,
    ),
    inputTokens: sumOptional(item => item.metrics?.input_tokens),
    peakInputTokens: peakValues.length ? Math.max(...peakValues) : null,
    outputTokens: sumOptional(item => item.metrics?.output_tokens),
    costAmounts: usd != null || cny != null ? {usd, cny} : null,
  }
  const isUpstreamBlocked = Boolean(
    primary?.outcome === 'error'
    && /forbidden|content.?filter|policy|安全.*拦截|风控/i.test(primary?.note || ''),
  )

  return {
    earned,
    maxScore,
    baselineEarned,
    kind,
    isUpstreamBlocked,
    passedChecks,
    totalChecks: checks.length,
    artifacts,
    resultHighlight,
    usage,
  }
}

export function batchScorecard(
  batch: EvaluationBatch,
  catalog?: EvaluationOverview['catalog'],
) {
  const caseById = new Map((catalog?.cases ?? []).map(item => [item.id, item]))
  const groupSource = (catalog?.groups?.length ? catalog.groups : DEFAULT_GROUP_META)
    .slice()
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))

  const stageMap = new Map<string, {
    id: EvaluationGroupId
    title: string
    description: string
    order: number
    caseIds: EvaluationCaseId[]
    earned: number
    maxPossible: number
    baselineEarned: number
    passedCount: number
    failedCount: number
    errorCount: number
    elapsedMs: number | null
    modelRequests: number | null
    toolCalls: number | null
    inputTokens: number | null
    outputTokens: number | null
    costUsd: number | null
    costCny: number | null
  }>()

  for (const g of groupSource) {
    stageMap.set(g.id, {
      id: g.id,
      title: g.title,
      description: g.description,
      order: g.order,
      caseIds: [],
      earned: 0,
      maxPossible: 0,
      baselineEarned: 0,
      passedCount: 0,
      failedCount: 0,
      errorCount: 0,
      elapsedMs: null,
      modelRequests: null,
      toolCalls: null,
      inputTokens: null,
      outputTokens: null,
      costUsd: null,
      costCny: null,
    })
  }

  const addOpt = (cur: number | null, delta: number | null | undefined) =>
    delta == null ? cur : (cur ?? 0) + delta

  for (const caseId of batch.cases) {
    const meta = caseById.get(caseId)
    const groupId = (meta?.group ?? 'production') as EvaluationGroupId
    if (!stageMap.has(groupId)) {
      stageMap.set(groupId, {
        id: groupId,
        title: groupId,
        description: '',
        order: stageMap.size + 1,
        caseIds: [],
        earned: 0,
        maxPossible: 0,
        baselineEarned: 0,
        passedCount: 0,
        failedCount: 0,
        errorCount: 0,
        elapsedMs: null,
        modelRequests: null,
        toolCalls: null,
        inputTokens: null,
        outputTokens: null,
        costUsd: null,
        costCny: null,
      })
    }
    const stage = stageMap.get(groupId)!
    stage.caseIds.push(caseId)
    const score = caseScore(batch, caseId, catalog)
    stage.maxPossible += score.maxScore
    stage.earned = roundScore(stage.earned + score.earned)
    if (score.baselineEarned != null) {
      stage.baselineEarned = roundScore(stage.baselineEarned + score.baselineEarned)
    }
    stage.elapsedMs = addOpt(stage.elapsedMs, score.usage.elapsedMs)
    stage.modelRequests = addOpt(stage.modelRequests, score.usage.modelRequests)
    stage.toolCalls = addOpt(stage.toolCalls, score.usage.toolCalls)
    stage.inputTokens = addOpt(stage.inputTokens, score.usage.inputTokens)
    stage.outputTokens = addOpt(stage.outputTokens, score.usage.outputTokens)
    stage.costUsd = addOpt(stage.costUsd, score.usage.costAmounts?.usd)
    stage.costCny = addOpt(stage.costCny, score.usage.costAmounts?.cny)
    const summary = caseSummary(batch, caseId)
    const runs = batchRuns(batch, caseId, 'candidate')
    if (runs.some(r => r.outcome === 'error')) stage.errorCount += 1
    else if (summary.tone === 'passed') stage.passedCount += 1
    else if (runs.length > 0) stage.failedCount += 1
  }

  const stages = Array.from(stageMap.values())
    .filter(item => item.caseIds.length > 0)
    .map(item => ({
      ...item,
      costAmounts: item.costUsd != null || item.costCny != null ? {usd: item.costUsd, cny: item.costCny} : null,
    }))
  const earned = roundScore(stages.reduce((sum, item) => sum + item.earned, 0))
  const maxPossible = stages.reduce((sum, item) => sum + item.maxPossible, 0)
  const baselineEarned = batch.baseline
    ? roundScore(stages.reduce((sum, item) => sum + item.baselineEarned, 0))
    : null
  const normalized100 = maxPossible > 0 ? Math.round((earned / maxPossible) * 100) : 0

  return {
    earned,
    maxPossible,
    normalized100,
    baselineEarned,
    scoreDelta: baselineEarned != null ? roundScore(earned - baselineEarned) : null,
    isFullSuite: maxPossible === 100 && batch.cases.length >= 14,
    stages,
  }
}

export function batchSidebarDisplay(batch: EvaluationBatch) {
  const labels = versionLabels(batch)
  const customName = batch.name?.trim() || ''
  const isModelCompare = Boolean(batch.baseline_model)
  const isVersionCompare = Boolean(labels.baseline && !isModelCompare)

  let primaryTitle = customName
  let versionChip: string | null = labels.candidate
  let secondaryModel: string | null = isModelCompare ? `${batch.model} vs ${batch.baseline_model}` : batch.model

  if (!customName) {
    if (isModelCompare) {
      primaryTitle = `${batch.model} vs ${batch.baseline_model}`
      secondaryModel = null
    } else if (isVersionCompare) {
      primaryTitle = `${labels.baseline} → ${labels.candidate}`
      versionChip = null
    } else {
      primaryTitle = batch.model
      secondaryModel = null
    }
  }

  const traceParts = [
    batch.candidate_info?.revision ? `rev ${batch.candidate_info.revision}` : null,
    batch.candidate_info?.fingerprint ? `fp ${batch.candidate_info.fingerprint}` : null,
  ].filter(Boolean)

  return {
    primaryTitle,
    versionChip,
    secondaryModel,
    modelFullLabel: isModelCompare ? `${batch.model}（当前） vs ${batch.baseline_model}（基准）` : batch.model,
    versionFullLabel: labels.baseline ? `${labels.baseline} → ${labels.candidate}` : labels.candidate,
    traceHint: traceParts.join(' · '),
  }
}

export function groupStats(batch: EvaluationBatch, catalog: EvaluationOverview['catalog']) {
  const caseById = new Map(catalog.cases.map(item => [item.id, item]))
  const groups = (catalog.groups ?? []).slice().sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
  const byGroup = new Map<EvaluationGroupId, {
    id: EvaluationGroupId
    title: string
    description: string
    caseIds: EvaluationCaseId[]
    passed: number
    failed: number
    error: number
    total: number
  }>()

  for (const g of groups) {
    byGroup.set(g.id, {
      id: g.id, title: g.title, description: g.description, caseIds: [],
      passed: 0, failed: 0, error: 0, total: 0,
    })
  }

  for (const caseId of batch.cases) {
    const meta = caseById.get(caseId)
    const groupId: EvaluationGroupId = (meta?.group ?? 'production') as EvaluationGroupId
    if (!byGroup.has(groupId)) {
      byGroup.set(groupId, {
        id: groupId, title: groupId, description: '', caseIds: [],
        passed: 0, failed: 0, error: 0, total: 0,
      })
    }
    const bucket = byGroup.get(groupId)!
    bucket.caseIds.push(caseId)
    const runs = batchRuns(batch, caseId, 'candidate')
    for (const run of runs) {
      bucket.total += 1
      if (run.outcome === 'passed') bucket.passed += 1
      else if (run.outcome === 'failed') bucket.failed += 1
      else bucket.error += 1
    }
  }

  return Array.from(byGroup.values()).filter(item => item.caseIds.length > 0)
}

export function caseSummary(batch: EvaluationBatch, caseId: EvaluationCaseId) {
  const baseline = batchRuns(batch, caseId, 'baseline')
  const current = batchRuns(batch, caseId, 'candidate')
  const sides = batch.baseline ? [baseline, current] : [current]
  const observed = sides.flat()
  const finished = sides.every(results => results.length === batch.repeats)
  const passed = (results: EvaluationResult[]) => results.filter(result => result.outcome === 'passed').length
  const errors = observed.filter(result => result.outcome === 'error').length
  const failure = [...current, ...baseline].find(result => result.outcome !== 'passed')
  const failedCheck = failure?.checks?.find(check => !check.passed)
  const reason = failure?.note || (failedCheck && `${failedCheck.label}：${failedCheck.detail}`)
  let label = batch.state === 'running' ? '等待结果' : '未运行'
  if (observed.length) {
    if (!finished) label = `已记录 ${observed.length}/${sides.length * batch.repeats}`
    else if (errors) label = `${errors} 次运行异常`
    else if (batch.repeats === 1 && batch.baseline) {
      if (passed(baseline) && passed(current)) label = '两版通过'
      else if (passed(current)) label = '当前通过'
      else if (passed(baseline)) label = '当前未通过'
      else label = '两版未通过'
    } else if (batch.repeats === 1) label = evaluationOutcomes[current[0].outcome]
    else label = batch.baseline
      ? `通过 ${passed(baseline)}/${batch.repeats} → ${passed(current)}/${batch.repeats}`
      : `${passed(current)}/${batch.repeats} 通过`
  }
  const toTimes = (results: EvaluationResult[]) => results.map(measured).filter((time): time is number => time != null)
  const baseTimes = toTimes(baseline)
  const currentTimes = toTimes(current)
  const baseTime = median(baseTimes)
  const currentTime = median(currentTimes)
  const currentPassed = finished && !errors && current.every(result => result.outcome === 'passed')
  const regressed = Boolean(batch.baseline && finished && passed(baseline) > passed(current))
  return {
    label,
    tone: currentPassed ? 'passed' : failure ? 'failed' : finished ? 'passed' : 'pending',
    regressed,
    reason: reason && batch.baseline && failure ? `${failure.side === 'baseline' ? '基准' : '当前'} · ${reason}` : reason,
    baseTime,
    currentTime,
    delta: baseTime != null && currentTime != null && baseTimes.length === batch.repeats && currentTimes.length === batch.repeats
      ? currentTime - baseTime : null,
  }
}
