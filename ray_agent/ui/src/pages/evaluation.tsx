import {useEffect, useMemo, useRef, useState, type MouseEvent} from 'react'
import {Navigate} from 'react-router'
import {toast} from 'sonner'
import {EvaluationDetail} from '@/components/evaluation/evaluation-detail'
import {EvaluationOverviewCards} from '@/components/evaluation/evaluation-overview-cards'
import {EvaluationSidebar} from '@/components/evaluation/evaluation-sidebar'
import {EvaluationStartDialog} from '@/components/evaluation/evaluation-start'
import {EvaluationTrends} from '@/components/evaluation/evaluation-trends'
import {LoadError} from '@/components/settings/form'
import {SettingsSegment} from '@/components/settings/settings-row'
import {CostValue} from '@/components/settings/usage-charts'
import {tokenLabel} from '@/components/settings/usage-format'
import {MainShell, TopbarActions} from '@/components/sidebar-chrome'
import {TaskLayout} from '@/components/task-layout'
import {Badge} from '@/components/ui/badge'
import {Button} from '@/components/ui/button'
import {AlertCircle, Check, ChevronRight, FileText, Loader2, Repeat2, Stop} from '@/components/ui/icons'
import {SegmentedControl} from '@/components/ui/segmented-control'
import {Sheet, SheetContent, SheetDescription, SheetTitle} from '@/components/ui/sheet'
import {Tooltip, TooltipContent, TooltipTrigger} from '@/components/ui/tooltip'
import {useDeveloperMode} from '@/hooks/use-developer-mode'
import {
  evaluationApi,
  type EvaluationBatch,
  type EvaluationCaseId,
  type EvaluationGroupId,
  type EvaluationOverview,
  type EvaluationPatch,
  type EvaluationStart,
} from '@/lib/api/evaluation'
import {
  batchKpis,
  batchScorecard,
  caseScore,
  caseSummary,
  elapsed,
  evaluationError,
  evaluationModes,
  evaluationStates,
  timingChange,
  versionLabels,
} from '@/lib/evaluation-summary'
import {cn} from '@/lib/utils'

type MainTab = 'overview' | 'cases' | 'trends'
type CaseFilter = 'all' | 'failed' | 'regressed'

const batchDate = new Intl.DateTimeFormat('zh-CN', {
  month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
})

const shortBatchDate = new Intl.DateTimeFormat('zh-CN', {
  month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})

function dateLabel(batch: EvaluationBatch) {
  return batchDate.format(new Date(batch.created_at))
}

function shortDateLabel(batch: EvaluationBatch) {
  return shortBatchDate.format(new Date(batch.created_at))
}

function withBatch(overview: EvaluationOverview, batch: EvaluationBatch): EvaluationOverview {
  const exists = overview.batches.some(item => item.id === batch.id)
  return {
    ...overview,
    batches: exists ? overview.batches.map(item => item.id === batch.id ? batch : item) : [batch, ...overview.batches],
  }
}

const kindPill: Record<ReturnType<typeof caseScore>['kind'], {label: string; cls: string}> = {
  passed: {label: '全部达标', cls: 'bg-state-success-soft text-state-success'},
  partial: {label: '部分达标', cls: 'bg-state-waiting-soft text-state-waiting'},
  failed: {label: '未达标', cls: 'bg-state-failed-soft text-state-failed'},
  waiting: {label: '等待提问未完成', cls: 'bg-state-waiting-soft text-state-waiting'},
  env_error: {label: '环境/接口异常', cls: 'bg-state-failed-soft text-state-failed'},
  pending: {label: '排队中', cls: 'bg-muted text-muted-foreground'},
}

function RunningProgressPanel({
  batch,
  recorded,
  expectedTotal,
  stopping,
  onStop,
}: {
  batch: EvaluationBatch
  recorded: number
  expectedTotal: number
  stopping: boolean
  onStop: () => void
}) {
  const live = batch.live
  const [nowMs, setNowMs] = useState(() => Date.now())

  useEffect(() => {
    if (!live?.started_at_ms) return
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [live?.started_at_ms])

  const caseElapsedMs = live?.started_at_ms ? Math.max(0, nowMs - live.started_at_ms) : null
  const progressPct = expectedTotal > 0 ? Math.min(100, Math.round((recorded / expectedTotal) * 100)) : 0
  const steps = live?.recent_steps ?? []

  return (
    <section
      role="status"
      aria-label="评测实时进度"
      className="mb-4 space-y-3 rounded-xl border border-signal/35 bg-signal-soft/35 p-3.5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Loader2 className="size-4 shrink-0 text-signal motion-safe:animate-spin" aria-hidden/>
            <span className="text-sm font-semibold text-foreground">
              {live?.case_title || batch.current || '正在准备评测环境'}
            </span>
            {live?.phase_label && (
              <Badge variant="outline" className="border-signal/30 bg-background/80 text-[11px] font-medium text-signal">
                {live.phase_label}
              </Badge>
            )}
            {live?.side && (
              <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                {live.side === 'baseline' ? '基准版' : '当前版'}{batch.repeats > 1 && live.repetition ? ` · 第 ${live.repetition} 次` : ''}
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <span className="font-medium text-foreground/90">{live?.current_action || batch.current || '正在执行中…'}</span>
            {live && live.turns_total > 1 && (
              <span className="tabular-nums">轮次 {live.turn_index}/{live.turns_total}</span>
            )}
            {live && (live.model_requests > 0 || live.tool_calls > 0) && (
              <span className="tabular-nums">
                模型请求 {live.model_requests} · 工具 {live.tool_calls}
                {live.tool_errors > 0 && <span className="ml-1 text-state-failed">（异常 {live.tool_errors}）</span>}
              </span>
            )}
            {live && live.compaction_count > 0 && (
              <span className="rounded bg-state-waiting-soft px-1.5 py-0.5 text-[11px] text-state-waiting">
                已触发压缩 {live.compaction_count} 次
              </span>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2.5">
          <div className="text-right text-xs tabular-nums">
            <div className="font-semibold text-foreground">{recorded}/{expectedTotal} 项（{progressPct}%）</div>
            {caseElapsedMs != null && <div className="text-muted-foreground">当前题已耗时 {elapsed(caseElapsedMs, 0)}</div>}
          </div>
          <Button size="xs" variant="outline" disabled={stopping} onClick={onStop}>
            <Stop aria-hidden/>停止
          </Button>
        </div>
      </div>

      <div className="h-1.5 w-full overflow-hidden rounded-full bg-background/80" aria-hidden>
        <div className="h-full rounded-full bg-signal transition-[width] duration-300" style={{width: `${Math.max(4, progressPct)}%`}}/>
      </div>

      {steps.length > 0 && (
        <div className="space-y-1.5 border-t border-border/55 pt-2.5">
          <p className="text-[11px] font-medium text-muted-foreground">最近执行轨迹</p>
          <ol className="flex flex-wrap gap-1.5 text-xs">
            {steps.map((step, idx) => (
              <li
                key={`${step.turn}:${step.function_name}:${idx}`}
                title={step.error || step.arg_summary || step.function_name}
                className={cn(
                  'inline-flex max-w-full items-center gap-1.5 rounded-md border px-2 py-1',
                  step.status === 'running'
                    ? 'border-signal/40 bg-background text-signal'
                    : step.status === 'error'
                      ? 'border-state-failed/30 bg-state-failed-soft/60 text-state-failed'
                      : 'border-border/70 bg-background/75 text-foreground/85',
                )}
              >
                {step.status === 'running' ? (
                  <Loader2 className="size-3 shrink-0 motion-safe:animate-spin" aria-hidden/>
                ) : step.status === 'error' ? (
                  <AlertCircle className="size-3 shrink-0" aria-hidden/>
                ) : (
                  <Check className="size-3 shrink-0 text-state-success" aria-hidden/>
                )}
                <span className="font-mono text-[11px] font-medium">{step.function_name}</span>
                {step.arg_summary && (
                  <span className="max-w-36 truncate text-[11px] text-muted-foreground">{step.arg_summary}</span>
                )}
                {step.duration_ms != null && (
                  <span className="tabular-nums text-[10.5px] text-muted-foreground">{step.duration_ms}ms</span>
                )}
              </li>
            ))}
          </ol>
        </div>
      )}

      {live?.reply_preview && (
        <p className="truncate border-t border-border/55 pt-2 text-xs text-muted-foreground">
          阶段输出：{live.reply_preview}
        </p>
      )}
    </section>
  )
}

function CasesTable({
  batch,
  overview,
  caseIds,
  selected,
  stageFilter = 'all',
  onSelectStage,
  onSelect,
}: {
  batch: EvaluationBatch
  overview: EvaluationOverview
  caseIds: EvaluationCaseId[]
  selected: EvaluationCaseId | null
  stageFilter?: EvaluationGroupId | 'all'
  onSelectStage?: (stage: EvaluationGroupId | 'all') => void
  onSelect: (id: EvaluationCaseId, trigger: HTMLButtonElement) => void
}) {
  const scorecard = batchScorecard(batch, overview.catalog)
  const allowedSet = new Set(caseIds)
  const visibleStages = scorecard.stages
    .filter(stage => stageFilter === 'all' || stage.id === stageFilter)
    .map(stage => ({
      ...stage,
      filteredIds: stage.caseIds.filter(id => allowedSet.has(id)),
    }))
    .filter(stage => stage.filteredIds.length > 0)

  const choose = (event: MouseEvent, id: EvaluationCaseId) => {
    const trigger = event.currentTarget.querySelector('button')
    if (trigger) onSelect(id, trigger)
  }

  if (!visibleStages.length) {
    return (
      <div className="rounded-xl border border-dashed border-border/75 px-4 py-8 text-center text-sm text-muted-foreground">
        当前筛选条件下没有匹配用例。
        {stageFilter !== 'all' && onSelectStage && (
          <Button type="button" size="xs" variant="ghost" className="ml-2" onClick={() => onSelectStage('all')}>
            显示全部阶段
          </Button>
        )}
      </div>
    )
  }

  return (
    <div className="space-y-4">
      {stageFilter !== 'all' && onSelectStage && (
        <div className="flex items-center justify-between rounded-lg bg-muted/45 px-3 py-1.5 text-xs text-muted-foreground">
          <span>已聚焦查看当前阶段</span>
          <Button type="button" size="xs" variant="ghost" onClick={() => onSelectStage('all')}>查看全部阶段</Button>
        </div>
      )}
      {visibleStages.map((stage, stageIndex) => (
        <section key={stage.id} className="overflow-hidden rounded-xl border border-border/75 bg-card" aria-label={`阶段 ${stageIndex + 1} · ${stage.title}`}>
          <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border/65 bg-muted/35 px-3.5 py-2.5">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-xs font-semibold tracking-tight text-foreground">
                  {stage.title}
                </h3>
                <span className="text-[11px] text-muted-foreground">{stage.description}</span>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2 text-xs tabular-nums">
              {stage.elapsedMs != null && (
                <span className="text-muted-foreground">阶段耗时 {elapsed(stage.elapsedMs, 1)}</span>
              )}
              <span className="text-muted-foreground">{stage.passedCount}/{stage.caseIds.length} 通过</span>
              <Badge variant="outline" className="font-semibold text-foreground">
                {stage.earned} / {stage.maxPossible} 分
              </Badge>
            </div>
          </header>

          <div role="list" className="divide-y divide-border/55">
            {stage.filteredIds.map(id => {
              const entry = overview.catalog.cases.find(item => item.id === id)
              const status = caseSummary(batch, id)
              const score = caseScore(batch, id, overview.catalog)
              const pill = kindPill[score.kind]
              const active = selected === id
              const isLiveRow = Boolean(batch.state === 'running' && batch.live?.case_id === id)
              const liveAction = isLiveRow ? batch.live?.current_action : null
              const base = status.baseTime == null ? '—' : elapsed(status.baseTime, 1)
              const current = status.currentTime == null ? '—' : elapsed(status.currentTime, 1)

              return (
                <div
                  key={id}
                  role="listitem"
                  onClick={event => choose(event, id)}
                  className={cn(
                    'flex cursor-pointer items-start justify-between gap-3 px-3.5 py-3 transition-colors hover:bg-muted/55',
                    isLiveRow && 'bg-signal-soft/45',
                    active && 'bg-signal-soft/75 hover:bg-signal-soft/75',
                  )}
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      {isLiveRow && (
                        <Loader2 className="size-3.5 shrink-0 text-signal motion-safe:animate-spin" aria-hidden/>
                      )}
                      <button
                        type="button"
                        aria-expanded={active}
                        aria-controls={active ? 'evaluation-case-detail' : undefined}
                        className={cn(
                          'max-w-full rounded-sm text-left text-sm font-medium wrap-anywhere outline-none focus-visible:ring-2 focus-visible:ring-ring',
                          (active || isLiveRow) && 'text-signal',
                        )}
                      >
                        {entry?.title ?? id}
                      </button>
                      {isLiveRow ? (
                        <>
                          <Badge variant="outline" className="border-transparent bg-signal-soft px-1.5 py-0 text-[11px] font-medium text-signal">
                            执行中
                          </Badge>
                          {batch.live && (batch.live.tool_calls > 0 || batch.live.model_requests > 0) && (
                            <span className="text-[11px] tabular-nums text-muted-foreground">
                              请求 {batch.live.model_requests} · 工具 {batch.live.tool_calls}
                            </span>
                          )}
                        </>
                      ) : (
                        <>
                          <Badge
                            variant="outline"
                            className={cn(
                              'border-transparent px-1.5 py-0 text-[11px] font-semibold tabular-nums',
                              score.kind === 'pending'
                                ? 'bg-muted text-muted-foreground'
                                : score.earned === score.maxScore
                                  ? 'bg-state-success-soft text-state-success'
                                  : score.earned > 0
                                    ? 'bg-state-waiting-soft text-state-waiting'
                                    : 'bg-state-failed-soft text-state-failed',
                            )}
                          >
                            {score.kind === 'pending' ? `满分 ${score.maxScore} 分` : `${score.earned}/${score.maxScore} 分`}
                          </Badge>
                          <Badge
                            variant="outline"
                            className={cn(
                              'border-transparent px-1.5 py-0 text-[11px] font-normal',
                              score.isUpstreamBlocked ? 'bg-state-waiting-soft text-state-waiting' : pill.cls,
                            )}
                          >
                            {score.isUpstreamBlocked ? '上游风控拦截' : pill.label}
                          </Badge>
                        </>
                      )}
                    </div>

                    {entry?.criteria && (
                      <p className="text-xs leading-5 text-muted-foreground">{entry.criteria}</p>
                    )}

                    {liveAction && (
                      <p className="text-xs font-medium text-signal">{liveAction}</p>
                    )}

                    {!isLiveRow && (score.artifacts.length > 0 || score.resultHighlight || status.reason) && (
                      <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-xs">
                        {score.artifacts.map((art, idx) => (
                          <span
                            key={`${art.filename}:${idx}`}
                            className="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-[11px] text-foreground"
                          >
                            <FileText className="size-3 shrink-0 text-signal" aria-hidden/>
                            <span className="max-w-44 truncate">{art.filename}</span>
                          </span>
                        ))}
                        {(status.reason || score.resultHighlight) && (
                          <span className={cn(
                            'min-w-0 line-clamp-1 wrap-anywhere',
                            score.kind === 'passed' ? 'text-muted-foreground' : 'text-state-failed',
                          )}>
                            {score.kind === 'passed' ? score.resultHighlight : (status.reason || score.resultHighlight)}
                          </span>
                        )}
                      </div>
                    )}

                    {!isLiveRow && score.kind !== 'pending' && (
                      score.usage.elapsedMs != null ||
                      score.usage.modelRequests != null ||
                      score.usage.inputTokens != null ||
                      score.usage.costAmounts != null
                    ) && (
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 pt-0.5 text-[11px] tabular-nums text-muted-foreground">
                        {score.usage.elapsedMs != null && <span>耗时 {elapsed(score.usage.elapsedMs, 1)}</span>}
                        {score.usage.modelRequests != null && <span>请求 {score.usage.modelRequests} 轮</span>}
                        {score.usage.toolCalls != null && (
                          <span>
                            工具 {score.usage.toolCalls} 次
                            {score.usage.toolErrors > 0 && (
                              <span className="text-state-failed">（异常 {score.usage.toolErrors}）</span>
                            )}
                          </span>
                        )}
                        {score.usage.compactionCount > 0 && (
                          <span className="text-foreground/80">压缩 {score.usage.compactionCount} 次</span>
                        )}
                        {score.usage.inputTokens != null && (
                          <span>
                            输入 {tokenLabel(score.usage.inputTokens)}
                            {score.usage.peakInputTokens != null ? `（峰值 ${tokenLabel(score.usage.peakInputTokens)}）` : ''}
                          </span>
                        )}
                        {score.usage.outputTokens != null && <span>输出 {tokenLabel(score.usage.outputTokens)}</span>}
                        {score.usage.costAmounts != null && (
                          <span className="inline-flex items-center gap-0.5">
                            费用 <CostValue amounts={score.usage.costAmounts}/>
                          </span>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="flex shrink-0 items-center gap-2 pt-0.5 text-meta tabular-nums text-muted-foreground">
                    <span className="hidden sm:inline">
                      {batch.baseline ? `${base} → ${current}` : current}
                      {batch.baseline && status.delta != null ? ` (${timingChange(status.delta)})` : ''}
                    </span>
                    <ChevronRight className="size-4 text-faint" aria-hidden/>
                  </div>
                </div>
              )
            })}
          </div>
        </section>
      ))}
    </div>
  )
}

function EvaluationWorkbench() {
  const [overview, setOverview] = useState<EvaluationOverview | null>(null)
  const [batchId, setBatchId] = useState('')
  const [caseId, setCaseId] = useState<EvaluationCaseId | null>(null)
  const [mainTab, setMainTab] = useState<MainTab>('overview')
  const [caseFilter, setCaseFilter] = useState<CaseFilter>('all')
  const [stageFilter, setStageFilter] = useState<EvaluationGroupId | 'all'>('all')
  const [startOpen, setStartOpen] = useState(false)
  const [detailOpen, setDetailOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [retry, setRetry] = useState(0)
  const [stopping, setStopping] = useState(false)
  const rowTrigger = useRef<HTMLButtonElement | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    let active = true
    evaluationApi.overview().then(value => {
      if (!active) return
      setOverview(value)
      setBatchId(previous => value.batches.some(item => item.id === previous) ? previous
        : (value.batches.find(item => item.state === 'running') ?? value.batches[0])?.id ?? '')
      setError(null)
    }).catch(reason => {if (active) setError(evaluationError(reason))})
    return () => {active = false}
  }, [retry])

  const running = overview?.batches.find(item => item.state === 'running')
  const runningId = running?.id
  useEffect(() => {
    if (!runningId) return
    let active = true
    let timer: number
    const refresh = async () => {
      try {
        const next = await evaluationApi.batch(runningId)
        if (!active) return
        setOverview(previous => previous && withBatch(previous, next))
        setError(null)
        if (next.state === 'running') timer = window.setTimeout(refresh, 1200)
      } catch (reason) {
        if (!active) return
        setError(evaluationError(reason))
        timer = window.setTimeout(refresh, 3000)
      }
    }
    timer = window.setTimeout(refresh, 600)
    return () => {active = false; window.clearTimeout(timer)}
  }, [runningId])

  function chooseBatch(id: string) {
    setBatchId(id)
    setCaseId(null)
    setDetailOpen(false)
    setStageFilter('all')
    rowTrigger.current = null
  }

  function showCase(id: EvaluationCaseId, trigger: HTMLButtonElement) {
    rowTrigger.current = trigger
    trigger.focus({preventScroll: true})
    setCaseId(id)
    setDetailOpen(true)
  }

  function closeInspector() {
    setDetailOpen(false)
    requestAnimationFrame(() => rowTrigger.current?.focus({preventScroll: true}))
  }

  async function start(request: EvaluationStart) {
    const next = await evaluationApi.start(request)
    setOverview(previous => previous && withBatch(previous, next))
    setError(null)
    chooseBatch(next.id)
  }

  async function stop(id: string) {
    setStopping(true)
    try {
      const next = await evaluationApi.cancel(id)
      setOverview(previous => previous && withBatch(previous, next))
      setError(null)
    } catch (reason) {
      setError(evaluationError(reason))
    } finally {
      setStopping(false)
    }
  }

  async function patchBatch(id: string, patch: EvaluationPatch) {
    const next = await evaluationApi.patch(id, patch)
    setOverview(previous => previous && withBatch(previous, next))
    toast.success('已更新批次信息')
  }

  async function deleteBatch(id: string) {
    await evaluationApi.remove(id)
    setOverview(previous => {
      if (!previous) return previous
      const batches = previous.batches.filter(b => b.id !== id)
      if (batchId === id) {
        setBatchId(batches[0]?.id ?? '')
        setCaseId(null)
        setDetailOpen(false)
      }
      return {...previous, batches}
    })
    toast.success('已删除评测批次')
  }

  async function rerunFailed(id: string) {
    const next = await evaluationApi.rerunFailed(id, crypto.randomUUID())
    setOverview(previous => previous && withBatch(previous, next))
    chooseBatch(next.id)
    toast.success('已启动失败用例重跑')
  }

  async function clearWorktrees() {
    try {
      await evaluationApi.clearWorktrees()
      setRetry(value => value + 1)
      toast.success('已清理版本工作树缓存')
    } catch (reason) {
      toast.error(evaluationError(reason))
    }
  }

  const batch = overview?.batches.find(item => item.id === batchId)
  const selectedCase = overview?.catalog.cases.find(item => item.id === caseId)
  const details = batch && caseId && batch.cases.includes(caseId)
  const recorded = batch?.results?.length ?? 0
  const labels = batch ? versionLabels(batch) : null
  const kpi = batch ? batchKpis(batch) : null
  const hasFailed = Boolean(batch?.results?.some(r => r.side === 'candidate' && r.outcome !== 'passed'))

  const filteredCaseIds = useMemo(() => {
    if (!batch) return []
    return batch.cases.filter(id => {
      const s = caseSummary(batch, id)
      if (caseFilter === 'failed') return s.tone === 'failed'
      if (caseFilter === 'regressed') return s.regressed
      return true
    })
  }, [batch, caseFilter])

  return <>
    <EvaluationSidebar
      overview={overview}
      selectedId={batchId}
      running={Boolean(running)}
      shortDate={shortDateLabel}
      onSelect={chooseBatch}
      onPatch={patchBatch}
      onDelete={deleteBatch}
      onRerunFailed={rerunFailed}
      onClearWorktrees={clearWorktrees}
    />
    <MainShell listAvailable>
      <TopbarActions>
        {batch && hasFailed && batch.state !== 'running' && !running && (
          <Button size="sm" variant="ghost" onClick={() => void rerunFailed(batch.id)}>
            <Repeat2 aria-hidden/>重跑失败
          </Button>
        )}
        {overview && (
          <EvaluationStartDialog
            overview={overview}
            running={Boolean(running)}
            dateLabel={dateLabel}
            onStart={start}
            focusResults={() => heading.current?.focus({preventScroll: true})}
            open={startOpen}
            onOpenChange={setStartOpen}
          />
        )}
      </TopbarActions>
      <TaskLayout>
        <main aria-labelledby="evaluation-main-title" className="min-h-0 flex-1 overflow-y-auto overscroll-contain @container/evaluation">
          <div className="mx-auto max-w-5xl px-4 py-5 sm:px-7 sm:py-6">
            {error && <div className="mb-3"><LoadError message={error} onRetry={() => setRetry(value => value + 1)}/></div>}
            {running && running.id !== batchId && <div className="mb-4 flex items-center gap-2 text-meta text-muted-foreground">
              <Loader2 className="size-3.5 motion-safe:animate-spin" aria-hidden/>另一批评测正在运行
              <Button size="xs" variant="ghost" onClick={() => chooseBatch(running.id)}>查看</Button>
            </div>}
            <header className="mb-4 flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                  <h1 ref={heading} id="evaluation-main-title" className="text-lg font-semibold tracking-tight" tabIndex={-1}>
                    {batch?.name || '评测结果'}
                  </h1>
                  {batch && <span className={cn('text-meta', batch.state === 'failed' || batch.state === 'interrupted' ? 'text-state-failed' : 'text-muted-foreground')}>
                    {evaluationStates[batch.state]}
                  </span>}
                  {batch?.mode && <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                    {evaluationModes[batch.mode]}
                  </span>}
                </div>
                {batch && labels && <p className="mt-1.5 flex flex-wrap gap-x-2 gap-y-0.5 text-meta text-muted-foreground">
                  <Tooltip delayDuration={250}>
                    <TooltipTrigger asChild>
                      <span className="cursor-default font-medium text-foreground">
                        {labels.baseline ? `${labels.baseline} → ${labels.candidate}` : labels.candidate}
                      </span>
                    </TooltipTrigger>
                    <TooltipContent side="bottom">
                      {batch.candidate_info?.revision ? `rev ${batch.candidate_info.revision}` : batch.candidate}
                    </TooltipContent>
                  </Tooltip>
                  <span aria-hidden>·</span><span>{batch.model}{batch.baseline_model ? ` vs ${batch.baseline_model}` : ''}</span>
                  <span aria-hidden>·</span><span>每项 {batch.repeats} 次</span>
                  <span aria-hidden>·</span><span>{batch.suite_version}</span>
                </p>}
                {batch?.notes && <p className="mt-1 text-xs text-muted-foreground">{batch.notes}</p>}
              </div>
              {batch && (
                <SegmentedControl
                  value={mainTab}
                  onValueChange={setMainTab}
                  label="评测视图"
                  options={[
                    {value: 'overview' as const, label: '分组总览'},
                    {value: 'cases' as const, label: '用例明细'},
                    {value: 'trends' as const, label: '版本趋势'},
                  ]}
                />
              )}
            </header>

            {(batch?.condition_warnings?.length ?? 0) > 0 && (
              <div className="mb-4 rounded-lg border border-border/70 bg-muted/45 px-3 py-2 text-xs text-muted-foreground">
                {batch!.condition_warnings!.map((warning, idx) => <p key={idx}>{warning}</p>)}
              </div>
            )}

            {batch?.state === 'running' && (
              <RunningProgressPanel
                batch={batch}
                recorded={recorded}
                expectedTotal={batch.cases.length * batch.repeats * (batch.baseline ? 2 : 1)}
                stopping={stopping}
                onStop={() => void stop(batch.id)}
              />
            )}
            {batch?.error && <p role="alert" className="mb-3 text-sm text-state-failed">{batch.error}</p>}

            {batch && overview && mainTab === 'overview' && <>
              <EvaluationOverviewCards
                batch={batch}
                catalog={overview.catalog}
                selectedStage={stageFilter}
                onSelectStage={setStageFilter}
              />
              {kpi && kpi.candError > 0 && (
                <p className="mb-3 rounded-lg border border-state-failed/25 bg-state-failed-soft/60 px-3 py-2 text-xs text-state-failed">
                  本批存在 {kpi.candError} 项因执行环境或接口异常未完成运行（计 0 分），此类异常不代表模型在题目本身的能力失分，可点击条目查看详细报错。
                </p>
              )}
              <CasesTable
                batch={batch}
                overview={overview}
                caseIds={batch.cases}
                selected={detailOpen ? caseId : null}
                stageFilter={stageFilter}
                onSelectStage={setStageFilter}
                onSelect={showCase}
              />
              {batch.repeats > 1 && <p className="mt-2 text-meta text-muted-foreground">用时显示已测运行的中位数，两版数据齐全时给出变化。</p>}
            </>}

            {batch && overview && mainTab === 'cases' && <>
              <div className="mb-3 flex items-center justify-between gap-2">
                <SettingsSegment
                  label="筛选用例"
                  value={caseFilter}
                  onChange={value => setCaseFilter(value as CaseFilter)}
                  options={[
                    {value: 'all', label: '全部'},
                    {value: 'failed', label: '仅未通过'},
                    ...(batch.baseline ? [{value: 'regressed', label: '仅退化'}] : []),
                  ]}
                />
                <span className="text-xs tabular-nums text-muted-foreground">{filteredCaseIds.length} 项</span>
              </div>
              <CasesTable
                batch={batch}
                overview={overview}
                caseIds={filteredCaseIds}
                selected={detailOpen ? caseId : null}
                onSelect={showCase}
              />
            </>}

            {batch && overview && mainTab === 'trends' && (
              <EvaluationTrends
                batches={overview.batches}
                currentBatchId={batch.id}
                onSelectBatch={id => {
                  chooseBatch(id)
                  setMainTab('overview')
                }}
              />
            )}

            {!overview && !error && <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="size-4 motion-safe:animate-spin" aria-hidden/>正在读取评测
            </p>}
            {overview && !batch && (
              <div className="rounded-xl border border-dashed border-border/80 bg-muted/25 px-6 py-10 text-center">
                <p className="text-sm font-medium text-foreground">还没有评测记录</p>
                <p className="mt-1 text-xs text-muted-foreground">点击右上角「新建评测」，选择模型与用例即可对比交付、轨迹与缓存指标。</p>
              </div>
            )}
          </div>
        </main>
      </TaskLayout>
    </MainShell>
    <Sheet open={Boolean(detailOpen && details)} onOpenChange={open => {if (!open) closeInspector()}}>
      <SheetContent
        side="right"
        showCloseButton={false}
        className="w-[min(86vw,840px)] max-w-[840px] sm:max-w-[840px] gap-0 bg-background p-0"
      >
        <SheetTitle className="sr-only">{selectedCase?.title ?? caseId ?? '用例详情'}</SheetTitle>
        <SheetDescription className="sr-only">查看确定性核验、交付件预览、轨迹耗时与盲评结果</SheetDescription>
        {details && (
          <div id="evaluation-case-detail" className="flex h-full min-h-0 flex-col">
            <EvaluationDetail
              key={`${batch.id}:${caseId}`}
              batch={batch}
              catalog={overview?.catalog}
              caseId={caseId}
              title={selectedCase?.title ?? caseId}
              criteria={selectedCase?.criteria}
              turns={selectedCase?.turns}
              caseOptions={(mainTab === 'cases' ? filteredCaseIds : batch.cases).map(id => ({
                id,
                title: overview?.catalog.cases.find(c => c.id === id)?.title ?? id,
              }))}
              onSelectCase={nextId => setCaseId(nextId)}
              onClose={closeInspector}
              onSubmitReview={async (cid, rep, vote, note) => {
                const next = await evaluationApi.submitReview(batch.id, {case_id: cid, repetition: rep, vote, note: note || undefined})
                setOverview(previous => previous && withBatch(previous, next))
                toast.success('已保存盲评选择')
              }}
              onReveal={async () => {
                const next = await evaluationApi.patch(batch.id, {revealed: true})
                setOverview(previous => previous && withBatch(previous, next))
                toast.success('已揭盲版本归属')
              }}
            />
          </div>
        )}
      </SheetContent>
    </Sheet>
  </>
}

export function EvaluationPage() {
  const {enabled} = useDeveloperMode()
  return enabled ? <EvaluationWorkbench/> : <Navigate to="/" replace/>
}
