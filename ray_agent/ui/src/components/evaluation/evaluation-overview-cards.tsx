import '@/components/settings/usage-section.css'
import {HotspotBarChart, OutcomeBreakdownBar, ScoreRing, StageScoreBarChart, type OutcomeBucketFilter} from '@/components/evaluation/evaluation-charts'
import {CostValue} from '@/components/settings/usage-charts'
import {tokenLabel} from '@/components/settings/usage-format'
import {Badge} from '@/components/ui/badge'
import {Button} from '@/components/ui/button'
import {ChevronRight} from '@/components/ui/icons'
import type {EvaluationBatch, EvaluationCaseId, EvaluationGroupId, EvaluationOverview} from '@/lib/api/evaluation'
import {batchKpis, batchScorecard, caseScore, elapsed} from '@/lib/evaluation-summary'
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
  onDrillAllCases,
  onDrillStage,
  onDrillFilter,
  onDrillCase,
}: {
  batch: EvaluationBatch
  catalog: EvaluationOverview['catalog']
  onDrillAllCases: () => void
  onDrillStage: (stage: EvaluationGroupId, sort?: 'elapsed' | 'tokens' | 'cost') => void
  onDrillFilter: (filter: OutcomeBucketFilter) => void
  onDrillCase: (caseId: EvaluationCaseId) => void
}) {
  const kpi = batchKpis(batch)
  const scorecard = batchScorecard(batch, catalog)
  const verdict = scoreVerdict(scorecard.normalized100)
  const additiveText = scorecard.stages.map(stage => `${stage.earned}`).join(' + ')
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

  return (
    <div className="space-y-5">
      {/* L1 宏观结论 Hero：总分环 + 全局耗时/消耗 + 结果分布条 */}
      <section className="space-y-4 rounded-xl border border-border/75 bg-card p-5" aria-label="批次综合结论">
        <div className="flex flex-wrap items-center justify-between gap-5">
          <div className="flex items-center gap-4">
            <ScoreRing earned={scorecard.earned} maxPossible={scorecard.maxPossible} normalized100={scorecard.normalized100}/>
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-semibold text-foreground">综合总分</span>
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
              {scorecard.stages.length > 1 && (
                <p className="text-xs tabular-nums text-muted-foreground">
                  5 阶段累加：{additiveText} = <strong className="font-semibold text-foreground">{scorecard.earned} / {scorecard.maxPossible} 分</strong>
                </p>
              )}
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs tabular-nums text-muted-foreground">
                <span>总耗时 <strong className="font-medium text-foreground">{totalTimeText}</strong></span>
                <span>单题中位 <strong className="font-medium text-foreground">{speedText}</strong></span>
                {kpi.medianTtftMs != null && <span>首字 {elapsed(kpi.medianTtftMs, 1)}</span>}
                {kpi.medianTps != null && <span>{kpi.medianTps} tok/s</span>}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-x-6 gap-y-1.5 text-xs tabular-nums sm:text-right">
            <div>
              <span className="text-muted-foreground">请求 / 工具</span>
              <p className="font-medium text-foreground">
                {kpi.totalModelRequests ?? '—'} 轮 / {kpi.totalToolCalls ?? '—'} 次
                {kpi.totalCompactions > 0 ? ` · 压缩 ${kpi.totalCompactions}` : ''}
              </p>
            </div>
            <div>
              <span className="text-muted-foreground">输入 / 输出 Token</span>
              <p className="font-medium text-foreground">
                {kpi.totalInputTokens != null ? tokenLabel(kpi.totalInputTokens) : '—'}
                {kpi.totalOutputTokens != null ? ` / ${tokenLabel(kpi.totalOutputTokens)}` : ''}
              </p>
            </div>
            <div>
              <span className="text-muted-foreground">缓存命中率</span>
              <p className="font-medium text-foreground">{cachePercent}</p>
            </div>
            <div>
              <span className="text-muted-foreground">{judgeText ? '评审 / 费用' : '累计费用'}</span>
              <p className="inline-flex items-center justify-end gap-1.5 font-medium text-foreground">
                {judgeText && <span>{judgeText} ·</span>}
                {kpi.costAmounts ? <CostValue amounts={kpi.costAmounts}/> : '未记录'}
              </p>
            </div>
          </div>
        </div>

        <OutcomeBreakdownBar batch={batch} catalog={catalog} onSelectFilter={onDrillFilter}/>
      </section>

      {/* L1 分析图表：阶段能力柱状图 + 消耗热点排行 */}
      {scorecard.stages.length > 0 && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <StageScoreBarChart
            stages={scorecard.stages}
            hasBaseline={Boolean(batch.baseline)}
            onDrillStage={stageId => onDrillStage(stageId)}
          />
          <HotspotBarChart
            batch={batch}
            catalog={catalog}
            stages={scorecard.stages}
            onDrillStage={(stageId, sort) => onDrillStage(stageId, sort)}
            onDrillCase={onDrillCase}
          />
        </div>
      )}

      {/* L1 → L2 阶段下钻导航清单（不再平铺 14 题瀑布流） */}
      {scorecard.stages.length > 0 && (
        <section className="overflow-hidden rounded-xl border border-border/75 bg-card" aria-label="按能力阶段下钻">
          <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border/65 bg-muted/35 px-4 py-2.5">
            <div>
              <h2 className="text-xs font-semibold tracking-tight text-foreground">按能力阶段下钻</h2>
              <p className="text-[11px] text-muted-foreground">选择任意阶段查看该阶段每条评测概览与详细消耗</p>
            </div>
            <Button type="button" size="xs" variant="ghost" onClick={onDrillAllCases}>
              查看全部 {batch.cases.length} 题 <ChevronRight className="size-3.5" aria-hidden/>
            </Button>
          </header>

          <div className="divide-y divide-border/55">
            {scorecard.stages.map((stage, idx) => {
              const fullPass = stage.passedCount === stage.caseIds.length && stage.caseIds.length > 0
              const issueCases = stage.caseIds
                .map(cid => ({cid, score: caseScore(batch, cid, catalog)}))
                .filter(item => item.score.kind !== 'passed' && item.score.kind !== 'pending')

              return (
                <div
                  key={stage.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-muted/45"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onDrillStage(stage.id)}
                        className="text-left text-sm font-medium text-foreground outline-none hover:text-signal focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        阶段 {idx + 1} · {stage.title}
                      </button>
                      <span className="text-xs text-muted-foreground">{stage.description}</span>
                    </div>
                    {issueCases.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                        <span className="text-muted-foreground">待关注：</span>
                        {issueCases.map(({cid, score}) => (
                          <button
                            key={cid}
                            type="button"
                            onClick={() => onDrillCase(cid)}
                            className={cn(
                              'rounded px-1.5 py-0.5 font-medium transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                              score.isUpstreamBlocked || score.kind === 'waiting' || score.kind === 'partial'
                                ? 'bg-state-waiting-soft text-state-waiting'
                                : 'bg-state-failed-soft text-state-failed',
                            )}
                          >
                            {cid}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => onDrillStage(stage.id)}
                    className="flex shrink-0 items-center gap-3 rounded-md px-2 py-1 text-xs tabular-nums text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span>{stage.elapsedMs != null ? elapsed(stage.elapsedMs, 1) : '—'}</span>
                    {stage.modelRequests != null && <span>{stage.modelRequests} 请求</span>}
                    <span>{stage.passedCount}/{stage.caseIds.length} 通过</span>
                    <Badge
                      variant="outline"
                      className={cn(
                        'border-transparent font-semibold',
                        fullPass ? 'bg-state-success-soft text-state-success' : 'bg-muted text-foreground',
                      )}
                    >
                      {stage.earned} / {stage.maxPossible} 分
                    </Badge>
                    <ChevronRight className="size-4 text-faint" aria-hidden/>
                  </button>
                </div>
              )
            })}
          </div>
        </section>
      )}
    </div>
  )
}
