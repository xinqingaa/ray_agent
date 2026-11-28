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

  return {
    totalRuns: candidate.length,
    expectedRuns: batch.cases.length * batch.repeats,
    candPassed,
    candFailed,
    candError,
    passDelta,
    medianMs,
    speedDeltaRatio,
    medianTtftMs,
    medianTps,
    judgeAvg,
    blind: blindReviewSummary(batch),
    firstInputTokens: hasInputTokens ? firstInputTokens : null,
    cacheHitRate,
    costAmounts: hasUsd || hasCny ? {usd: hasUsd ? usd : null, cny: hasCny ? cny : null} : null,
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
