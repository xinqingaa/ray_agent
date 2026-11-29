import '@/components/settings/usage-section.css'
import {CostValue} from '@/components/settings/usage-charts'
import {tokenLabel} from '@/components/settings/usage-format'
import {Badge} from '@/components/ui/badge'
import type {EvaluationBatch, EvaluationGroupId, EvaluationOverview} from '@/lib/api/evaluation'
import {batchKpis, batchScorecard, elapsed} from '@/lib/evaluation-summary'
import {cn} from '@/lib/utils'

function scoreVerdict(normalized100: number) {
  if (normalized100 >= 85) return {label: '表现优秀', cls: 'bg-state-success-soft text-state-success'}
  if (normalized100 >= 65) return {label: '基本可用', cls: 'bg-signal-soft text-signal'}
  if (normalized100 >= 40) return {label: '局部受阻', cls: 'bg-state-waiting-soft text-state-waiting'}
  return {label: '存在明显阻塞', cls: 'bg-state-failed-soft text-state-failed'}
}

export function EvaluationOverviewCards({
  batch,
  catalog,
  selectedStage = 'all',
  onSelectStage,
}: {
  batch: EvaluationBatch
  catalog: EvaluationOverview['catalog']
  selectedStage?: EvaluationGroupId | 'all'
  onSelectStage?: (stage: EvaluationGroupId | 'all') => void
}) {
  const kpi = batchKpis(batch)
  const scorecard = batchScorecard(batch, catalog)
  const verdict = scoreVerdict(scorecard.normalized100)

  const additiveText = scorecard.stages
    .map(stage => `${stage.earned}`)
    .join(' + ')

  const cachePercent = kpi.cacheHitRate != null ? `${(kpi.cacheHitRate * 100).toFixed(1)}%` : '—'
  const totalTimeText = kpi.totalElapsedMs != null ? elapsed(kpi.totalElapsedMs, 1) : '—'
  const speedText = kpi.medianMs != null ? elapsed(kpi.medianMs, 1) : '—'
  const judgeText = kpi.judgeAvg != null
    ? `${kpi.judgeAvg} / 5.0`
    : kpi.blind.total > 0
      ? (kpi.blind.revealed
        ? `盲评 新${kpi.blind.candidateWins}/平${kpi.blind.ties}/旧${kpi.blind.baselineWins}`
        : `盲评 ${kpi.blind.total} 项待揭盲`)
      : null

  return <div className="mb-5 space-y-3">
    <section className="rounded-xl border border-border/75 bg-card p-4" aria-label="综合得分与分阶段评分">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-muted-foreground">综合总分</span>
            <Badge variant="outline" className={cn('border-transparent text-[11px] font-medium', verdict.cls)}>
              {verdict.label}
            </Badge>
            {!scorecard.isFullSuite && scorecard.maxPossible > 0 && (
              <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] tabular-nums text-muted-foreground">
                子集折算 {scorecard.normalized100} / 100
              </span>
            )}
            {scorecard.scoreDelta != null && (
              <span className={cn(
                'text-xs font-medium tabular-nums',
                scorecard.scoreDelta > 0 ? 'text-state-success' : scorecard.scoreDelta < 0 ? 'text-state-failed' : 'text-muted-foreground',
              )}>
                相对基线 {scorecard.scoreDelta > 0 ? `+${scorecard.scoreDelta}` : scorecard.scoreDelta} 分
              </span>
            )}
          </div>
          <div className="flex items-baseline gap-1.5 tabular-nums">
            <span className="text-3xl font-semibold tracking-tight text-foreground">{scorecard.earned}</span>
            <span className="text-sm text-muted-foreground">/ {scorecard.maxPossible} 分</span>
          </div>
          {scorecard.stages.length > 1 && (
            <p className="text-xs tabular-nums text-muted-foreground">
              各阶段累加：{additiveText} = <strong className="font-semibold text-foreground">{scorecard.earned} 分</strong>
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs tabular-nums">
          <span className="rounded-md bg-muted px-2 py-1 font-medium text-foreground">
            总耗时 {totalTimeText}
          </span>
          <span className="rounded-md bg-state-success-soft px-2 py-1 font-medium text-state-success">
            通过 {kpi.candPassed}/{kpi.expectedRuns}
          </span>
          {kpi.candFailed > 0 && (
            <span className="rounded-md bg-state-waiting-soft px-2 py-1 font-medium text-state-waiting">
              未达标 {kpi.candFailed}
            </span>
          )}
          {kpi.candError > 0 && (
            <span className="rounded-md bg-state-failed-soft px-2 py-1 font-medium text-state-failed">
              环境/接口异常 {kpi.candError}
            </span>
          )}
        </div>
      </div>

      {scorecard.stages.length > 0 && (
        <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-5">
          {scorecard.stages.map((stage, idx) => {
            const pct = stage.maxPossible > 0 ? Math.round((stage.earned / stage.maxPossible) * 100) : 0
            const active = selectedStage === stage.id
            const fullPass = stage.passedCount === stage.caseIds.length && stage.caseIds.length > 0
            const hasEnvError = stage.errorCount > 0
            return (
              <button
                key={stage.id}
                type="button"
                title={stage.description}
                aria-pressed={active}
                onClick={() => onSelectStage?.(active ? 'all' : stage.id)}
                className={cn(
                  'group/stage flex flex-col gap-1.5 rounded-lg border px-3 py-2.5 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  active
                    ? 'border-signal bg-signal-soft/75'
                    : 'border-border/70 bg-background/70 hover:border-border hover:bg-muted/45',
                )}
              >
                <div className="flex items-center justify-between gap-1 text-[11px] text-muted-foreground">
                  <span className="truncate font-medium">阶段 {idx + 1} · {stage.title}</span>
                </div>
                <div className="flex items-baseline justify-between gap-2 tabular-nums">
                  <span className={cn(
                    'text-base font-semibold',
                    fullPass ? 'text-state-success' : hasEnvError ? 'text-state-failed' : 'text-foreground',
                  )}>
                    {stage.earned}<span className="text-xs font-normal text-muted-foreground"> / {stage.maxPossible}</span>
                  </span>
                  <span className="text-[11px] text-muted-foreground">
                    {stage.passedCount}/{stage.caseIds.length} 通过
                  </span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted" aria-hidden>
                  <div
                    className={cn(
                      'h-full rounded-full transition-[width]',
                      fullPass ? 'bg-state-success' : hasEnvError ? 'bg-state-failed' : 'bg-signal',
                    )}
                    style={{width: `${pct}%`}}
                  />
                </div>
                <div className="flex items-center justify-between gap-1.5 pt-0.5 text-[10.5px] tabular-nums text-muted-foreground">
                  <span>{stage.elapsedMs != null ? `耗时 ${elapsed(stage.elapsedMs, 1)}` : '耗时 —'}</span>
                  {stage.modelRequests != null && <span>{stage.modelRequests} 次请求</span>}
                </div>
              </button>
            )
          })}
        </div>
      )}
    </section>

    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 rounded-lg border border-border/65 bg-muted/30 px-3.5 py-2 text-xs text-muted-foreground" aria-label="辅助运行指标">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 tabular-nums">
        <span>总耗时 <strong className="font-medium text-foreground">{totalTimeText}</strong></span>
        <span>单题中位 <strong className="font-medium text-foreground">{speedText}</strong></span>
        {kpi.medianTtftMs != null && <span>首字 {elapsed(kpi.medianTtftMs, 1)}</span>}
        {kpi.medianTps != null && <span>{kpi.medianTps} tok/s</span>}
        {kpi.totalModelRequests != null && (
          <span>总请求 <strong className="font-medium text-foreground">{kpi.totalModelRequests}</strong></span>
        )}
        {kpi.totalToolCalls != null && (
          <span>工具 <strong className="font-medium text-foreground">{kpi.totalToolCalls}</strong></span>
        )}
        {kpi.totalCompactions > 0 && (
          <span>压缩 <strong className="font-medium text-foreground">{kpi.totalCompactions}</strong></span>
        )}
        {kpi.totalInputTokens != null && (
          <span>
            输入 {tokenLabel(kpi.totalInputTokens)}
            {kpi.totalOutputTokens != null ? ` / 输出 ${tokenLabel(kpi.totalOutputTokens)}` : ''}
          </span>
        )}
        <span>缓存命中 <strong className="font-medium text-foreground">{cachePercent}</strong></span>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 tabular-nums">
        {judgeText && <span>评审 <strong className="font-medium text-foreground">{judgeText}</strong></span>}
        <span className="inline-flex items-center gap-1">
          费用 {kpi.costAmounts ? <CostValue amounts={kpi.costAmounts}/> : '未记录'}
        </span>
      </div>
    </div>
  </div>
}
