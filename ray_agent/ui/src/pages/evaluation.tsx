import {useEffect, useMemo, useRef, useState} from 'react'
import {Link, Navigate, Outlet, useLocation, useNavigate, useOutletContext, useParams, useSearchParams} from 'react-router'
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
import {Activity, AlertCircle, Check, ChevronLeft, ChevronRight, Loader2, Repeat2, Stop} from '@/components/ui/icons'
import {Select} from '@/components/ui/select'
import {Tooltip, TooltipContent, TooltipTrigger} from '@/components/ui/tooltip'
import {useDeveloperMode} from '@/hooks/use-developer-mode'
import {
  evaluationApi,
  type EvaluationBatch,
  type EvaluationCaseId,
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

type CaseFilter = 'all' | 'passed' | 'failed' | 'errors' | 'regressed'
type CaseSort = 'default' | 'elapsed' | 'tokens' | 'cost' | 'score'

interface EvaluationLayoutContext {
  overview: EvaluationOverview | null
  error: string | null
  running: EvaluationBatch | undefined
  stopping: boolean
  activeBatchId: string
  retryLoad: () => void
  stopBatch: (id: string) => Promise<void>
  submitReview: (batchId: string, caseId: EvaluationCaseId, repetition: number, vote: 'A' | 'B' | 'tie', note: string) => Promise<void>
  revealBatch: (batchId: string) => Promise<void>
  openBatch: (id: string) => void
  openCases: (batchId: string, opts?: {stage?: string; filter?: string; sort?: string}) => void
  openCaseDetail: (batchId: string, caseId: EvaluationCaseId, backSearch?: string) => void
}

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
  onOpenCase,
}: {
  batch: EvaluationBatch
  recorded: number
  expectedTotal: number
  stopping: boolean
  onStop: () => void
  onOpenCase?: (caseId: EvaluationCaseId) => void
}) {
  const live = batch.live
  const [nowMs, setNowMs] = useState(() => Date.now())

  useEffect(() => {
    if (!live?.started_at_ms) return
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [live?.started_at_ms])

  const liveElapsedMs = live?.started_at_ms ? Math.max(0, nowMs - live.started_at_ms) : null
  const pct = expectedTotal > 0 ? Math.min(100, Math.round((recorded / expectedTotal) * 100)) : 0
  const steps = live?.recent_steps ?? []

  return (
    <section
      aria-label="当前运行进度"
      className="mb-4 space-y-2.5 rounded-xl border border-signal/35 bg-signal-soft/35 px-4 py-3.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Loader2 className="size-4 shrink-0 text-signal motion-safe:animate-spin" aria-hidden/>
          <span className="text-sm font-medium text-foreground">
            {live?.phase_label || batch.current || '正在执行评测'}
          </span>
          {live?.case_id && (
            <Badge variant="outline" className="border-signal/35 bg-background/80 text-[11px] font-medium text-foreground">
              {live.case_title || live.case_id}
            </Badge>
          )}
          {live?.side && (batch.baseline || batch.baseline_model) && (
            <Badge variant="outline" className="text-[11px] font-normal">
              {live.side === 'baseline' ? '基准侧' : '当前侧'}
            </Badge>
          )}
          {live?.repetition && batch.repeats > 1 && (
            <span className="text-xs tabular-nums text-muted-foreground">第 {live.repetition}/{batch.repeats} 次</span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2 text-xs tabular-nums text-muted-foreground">
          {liveElapsedMs != null && (
            <span className="font-medium text-foreground">本题已耗时 {elapsed(liveElapsedMs)}</span>
          )}
          <span>已完成 {recorded}/{expectedTotal}</span>
          {live?.case_id && onOpenCase && (
            <Button type="button" size="xs" variant="ghost" onClick={() => onOpenCase(live.case_id!)}>
              查看此题 →
            </Button>
          )}
          <Button type="button" size="xs" variant="outline" disabled={stopping} onClick={onStop}>
            <Stop aria-hidden/>{stopping ? '正在停止…' : '停止'}
          </Button>
        </div>
      </div>

      <div className="h-1.5 w-full overflow-hidden rounded-full bg-background/75" aria-hidden>
        <div className="h-full rounded-full bg-signal transition-[width]" style={{width: `${pct}%`}}/>
      </div>

      {live && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="min-w-0 truncate font-medium text-foreground/90">
            {live.current_action || '等待核心响应…'}
          </span>
          <div className="flex flex-wrap items-center gap-2.5 tabular-nums text-muted-foreground">
            {live.turns_total > 1 && <span>轮次 {live.turn_index}/{live.turns_total}</span>}
            <span>请求 {live.model_requests}</span>
            <span>工具 {live.tool_calls}{live.tool_errors > 0 ? `（异常 ${live.tool_errors}）` : ''}</span>
            {live.compaction_count > 0 && <span>压缩 {live.compaction_count}</span>}
          </div>
        </div>
      )}

      {steps.length > 0 && (
        <div className="space-y-1 border-t border-border/55 pt-2">
          <div className="text-[11px] font-medium text-muted-foreground">最近工具轨迹（实时采样）</div>
          <ol className="flex flex-wrap gap-1.5">
            {steps.map((step, idx) => (
              <li
                key={`${step.function_name}:${idx}`}
                title={step.error || step.arg_summary || step.function_name}
                className={cn(
                  'inline-flex max-w-60 items-center gap-1 rounded-md border px-2 py-0.5 text-[11px]',
                  step.status === 'running'
                    ? 'border-signal/40 bg-background text-signal'
                    : step.status === 'error'
                      ? 'border-state-failed/30 bg-state-failed-soft/50 text-state-failed'
                      : 'border-border/65 bg-background/80 text-foreground/85',
                )}
              >
                {step.status === 'running' ? (
                  <Loader2 className="size-3 shrink-0 motion-safe:animate-spin" aria-hidden/>
                ) : step.status === 'error' ? (
                  <AlertCircle className="size-3 shrink-0" aria-hidden/>
                ) : (
                  <Check className="size-3 shrink-0 text-state-success" aria-hidden/>
                )}
                <span className="truncate font-mono text-[10.5px]">{step.function_name}</span>
                {step.arg_summary && (
                  <span className="truncate text-muted-foreground">· {step.arg_summary}</span>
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

export function EvaluationLayout() {
  const {enabled: developerMode} = useDeveloperMode()
  if (!developerMode) return <Navigate to="/" replace/>
  return <EvaluationShell/>
}

function EvaluationShell() {
  const navigate = useNavigate()
  const location = useLocation()
  const {batchId: paramBatchId = '', caseId: paramCaseId} = useParams()
  const [overview, setOverview] = useState<EvaluationOverview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [retry, setRetry] = useState(0)
  const [stopping, setStopping] = useState(false)
  const [startOpen, setStartOpen] = useState(false)
  const mainRef = useRef<HTMLElement>(null)

  useEffect(() => {
    let active = true
    evaluationApi.overview().then(value => {
      if (!active) return
      setOverview(value)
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

  const preferredBatch = running ?? overview?.batches[0]
  const activeBatchId = (paramBatchId && overview?.batches.some(b => b.id === paramBatchId))
    ? paramBatchId
    : (preferredBatch?.id ?? '')
  const activeBatch = overview?.batches.find(b => b.id === activeBatchId)
  const onTrends = location.pathname.startsWith('/evaluation/trends')

  function openBatch(id: string) {
    navigate(`/evaluation/batches/${id}`)
  }

  function openCases(batchId: string, opts?: {stage?: string; filter?: string; sort?: string}) {
    const qs = new URLSearchParams()
    if (opts?.stage && opts.stage !== 'all') qs.set('stage', opts.stage)
    if (opts?.filter && opts.filter !== 'all') qs.set('filter', opts.filter)
    if (opts?.sort && opts.sort !== 'default') qs.set('sort', opts.sort)
    const suffix = qs.toString() ? `?${qs.toString()}` : ''
    navigate(`/evaluation/batches/${batchId}/cases${suffix}`)
  }

  function openCaseDetail(batchId: string, caseId: EvaluationCaseId, backSearch?: string) {
    navigate(`/evaluation/batches/${batchId}/cases/${caseId}`, {
      state: backSearch != null ? {backSearch} : undefined,
    })
  }

  function chooseBatchFromSidebar(nextId: string) {
    const nextBatch = overview?.batches.find(b => b.id === nextId)
    if (paramCaseId && nextBatch?.cases.includes(paramCaseId)) {
      openCaseDetail(nextId, paramCaseId)
      return
    }
    if (location.pathname.includes('/cases') && !paramCaseId) {
      navigate(`/evaluation/batches/${nextId}/cases${location.search}`)
      return
    }
    openBatch(nextId)
  }

  async function start(request: EvaluationStart) {
    const next = await evaluationApi.start(request)
    setOverview(previous => previous && withBatch(previous, next))
    setError(null)
    openBatch(next.id)
  }

  async function stopBatch(id: string) {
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
    let fallbackId = ''
    setOverview(previous => {
      if (!previous) return previous
      const batches = previous.batches.filter(b => b.id !== id)
      fallbackId = batches[0]?.id ?? ''
      return {...previous, batches}
    })
    if (paramBatchId === id) {
      if (fallbackId) openBatch(fallbackId)
      else navigate('/evaluation', {replace: true})
    }
    toast.success('已删除评测批次')
  }

  async function rerunFailed(id: string) {
    const next = await evaluationApi.rerunFailed(id, crypto.randomUUID())
    setOverview(previous => previous && withBatch(previous, next))
    openBatch(next.id)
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

  async function submitReview(batchId: string, caseId: EvaluationCaseId, repetition: number, vote: 'A' | 'B' | 'tie', note: string) {
    const next = await evaluationApi.submitReview(batchId, {
      case_id: caseId,
      repetition,
      vote,
      note: note || undefined,
    })
    setOverview(previous => previous && withBatch(previous, next))
    toast.success('已保存盲评判断')
  }

  async function revealBatch(batchId: string) {
    const next = await evaluationApi.patch(batchId, {revealed: true})
    setOverview(previous => previous && withBatch(previous, next))
    toast.success('已揭盲展示对照归属')
  }

  const hasFailed = Boolean(activeBatch?.results?.some(r => r.side === 'candidate' && r.outcome !== 'passed'))
  const ctx: EvaluationLayoutContext = {
    overview,
    error,
    running,
    stopping,
    activeBatchId,
    retryLoad: () => setRetry(v => v + 1),
    stopBatch,
    submitReview,
    revealBatch,
    openBatch,
    openCases,
    openCaseDetail,
  }

  return <>
    <EvaluationSidebar
      overview={overview}
      selectedId={onTrends ? '' : activeBatchId}
      running={Boolean(running)}
      shortDate={shortDateLabel}
      onSelect={chooseBatchFromSidebar}
      onPatch={patchBatch}
      onDelete={deleteBatch}
      onRerunFailed={rerunFailed}
      onClearWorktrees={clearWorktrees}
    />
    <MainShell listAvailable>
      <TopbarActions>
        {overview && (
          <Button
            size="sm"
            variant={onTrends ? 'secondary' : 'ghost'}
            onClick={() => navigate(onTrends && activeBatchId ? `/evaluation/batches/${activeBatchId}` : '/evaluation/trends')}
          >
            <Activity className="size-3.5" aria-hidden/>
            {onTrends ? '返回当前批次' : '版本趋势'}
          </Button>
        )}
        {activeBatch && hasFailed && activeBatch.state !== 'running' && !running && !onTrends && (
          <Button size="sm" variant="ghost" onClick={() => void rerunFailed(activeBatch.id)}>
            <Repeat2 aria-hidden/>重跑失败
          </Button>
        )}
        {overview && (
          <EvaluationStartDialog
            overview={overview}
            running={Boolean(running)}
            dateLabel={dateLabel}
            onStart={start}
            focusResults={() => mainRef.current?.focus({preventScroll: true})}
            open={startOpen}
            onOpenChange={setStartOpen}
          />
        )}
      </TopbarActions>
      <TaskLayout>
        <main ref={mainRef} tabIndex={-1} className="min-h-0 flex-1 overflow-y-auto overscroll-contain outline-none @container/evaluation">
          {!overview && !error ? (
            <div className="mx-auto max-w-5xl px-4 py-6 sm:px-7">
              <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="size-4 motion-safe:animate-spin" aria-hidden/>正在读取评测
              </p>
            </div>
          ) : error && !overview ? (
            <div className="mx-auto max-w-5xl px-4 py-6 sm:px-7">
              <LoadError message={error} onRetry={() => setRetry(value => value + 1)}/>
            </div>
          ) : (
            <Outlet context={ctx}/>
          )}
        </main>
      </TaskLayout>
    </MainShell>
  </>
}

const useEvaluationContext = () => useOutletContext<EvaluationLayoutContext>()

export function EvaluationIndexPage() {
  const {overview} = useEvaluationContext()
  if (!overview) return null
  const preferred = overview.batches.find(b => b.state === 'running') ?? overview.batches[0]
  if (preferred) return <Navigate to={`/evaluation/batches/${preferred.id}`} replace/>
  return (
    <div className="mx-auto max-w-5xl px-4 py-10 sm:px-7">
      <div className="rounded-xl border border-dashed border-border/80 bg-muted/25 px-6 py-12 text-center">
        <p className="text-sm font-medium text-foreground">还没有评测记录</p>
        <p className="mt-1 text-xs text-muted-foreground">点击右上角「新建评测」，选择模型与用例即可查看总览、消耗排行与单题轨迹。</p>
      </div>
    </div>
  )
}

export function EvaluationBatchOverviewPage() {
  const {batchId = ''} = useParams()
  const {overview, error, running, stopping, retryLoad, stopBatch, openBatch, openCases, openCaseDetail} = useEvaluationContext()
  if (!overview) return null
  const batch = overview.batches.find(item => item.id === batchId)
  if (!batch) {
    return (
      <div className="mx-auto max-w-5xl px-4 py-10 sm:px-7">
        <div className="rounded-xl border border-border/75 bg-card p-6 text-center">
          <p className="text-sm font-medium text-foreground">未找到该评测批次</p>
          <p className="mt-1 text-xs text-muted-foreground">可能已被删除或历史链接已失效。</p>
          <Button asChild size="sm" variant="outline" className="mt-4">
            <Link to="/evaluation">返回最新批次</Link>
          </Button>
        </div>
      </div>
    )
  }

  const kpi = batchKpis(batch)
  const labels = versionLabels(batch)
  const recorded = batch.results?.length ?? 0

  return (
    <div className="mx-auto max-w-5xl px-4 py-5 sm:px-7 sm:py-6">
      {error && <div className="mb-3"><LoadError message={error} onRetry={retryLoad}/></div>}
      {running && running.id !== batch.id && (
        <div className="mb-4 flex items-center gap-2 text-meta text-muted-foreground">
          <Loader2 className="size-3.5 motion-safe:animate-spin" aria-hidden/>另一批评测正在运行
          <Button size="xs" variant="ghost" onClick={() => openBatch(running.id)}>查看</Button>
        </div>
      )}

      <header className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <h1 className="text-lg font-semibold tracking-tight">{batch.name || '评测总览'}</h1>
            <span className={cn('text-meta', batch.state === 'failed' || batch.state === 'interrupted' ? 'text-state-failed' : 'text-muted-foreground')}>
              {evaluationStates[batch.state]}
            </span>
            <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
              {evaluationModes[batch.mode]}
            </span>
          </div>
          <p className="mt-1.5 flex flex-wrap gap-x-2 gap-y-0.5 text-meta text-muted-foreground">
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
          </p>
          {batch.notes && <p className="mt-1 text-xs text-muted-foreground">{batch.notes}</p>}
        </div>

        <Button type="button" size="sm" variant="outline" onClick={() => openCases(batch.id)}>
          查看每条概览（{batch.cases.length} 题）<ChevronRight className="size-4" aria-hidden/>
        </Button>
      </header>

      {(batch.condition_warnings?.length ?? 0) > 0 && (
        <div className="mb-4 rounded-lg border border-border/70 bg-muted/45 px-3 py-2 text-xs text-muted-foreground">
          {batch.condition_warnings!.map((warning, idx) => <p key={idx}>{warning}</p>)}
        </div>
      )}

      {batch.state === 'running' && (
        <RunningProgressPanel
          batch={batch}
          recorded={recorded}
          expectedTotal={batch.cases.length * batch.repeats * (batch.baseline ? 2 : 1)}
          stopping={stopping}
          onStop={() => void stopBatch(batch.id)}
          onOpenCase={cid => openCaseDetail(batch.id, cid)}
        />
      )}
      {batch.error && <p role="alert" className="mb-3 text-sm text-state-failed">{batch.error}</p>}
      {kpi.candError > 0 && (
        <p className="mb-4 rounded-lg border border-state-failed/25 bg-state-failed-soft/60 px-3 py-2 text-xs text-state-failed">
          本批存在 {kpi.candError} 项因环境/上游服务或风控拦截未能完成（计 0 分），可点击对应阶段或红色题号下钻核实。
        </p>
      )}

      <EvaluationOverviewCards
        batch={batch}
        catalog={overview.catalog}
        onDrillAllCases={() => openCases(batch.id)}
        onDrillStage={(stage, sort) => openCases(batch.id, {stage, sort})}
        onDrillFilter={filter => openCases(batch.id, {filter})}
        onDrillCase={cid => openCaseDetail(batch.id, cid)}
      />
    </div>
  )
}

export function EvaluationBatchCasesPage() {
  const {batchId = ''} = useParams()
  const [searchParams, setSearchParams] = useSearchParams()
  const {overview, openBatch, openCaseDetail} = useEvaluationContext()

  const stageParam = searchParams.get('stage') || 'all'
  const filterParam = (searchParams.get('filter') || 'all') as CaseFilter
  const sortParam = (searchParams.get('sort') || 'default') as CaseSort

  const batch = overview?.batches.find(item => item.id === batchId)
  const catalog = overview?.catalog

  const updateParam = (key: string, value: string) => {
    const next = new URLSearchParams(searchParams)
    if (!value || value === 'all' || (key === 'sort' && value === 'default')) next.delete(key)
    else next.set(key, value)
    setSearchParams(next, {replace: true})
  }

  const rows = useMemo(() => {
    if (!batch || !catalog) return []
    const caseById = new Map(catalog.cases.map(item => [item.id, item]))
    const list = batch.cases
      .map((id, index) => {
        const meta = caseById.get(id)
        const summary = caseSummary(batch, id)
        const score = caseScore(batch, id, catalog)
        return {id, index, meta, summary, score}
      })
      .filter(({meta, summary, score}) => {
        if (stageParam !== 'all' && meta?.group !== stageParam) return false
        if (filterParam === 'passed') return score.kind === 'passed'
        if (filterParam === 'failed') return score.kind === 'partial' || score.kind === 'failed' || score.kind === 'waiting'
        if (filterParam === 'errors') return score.kind === 'env_error'
        if (filterParam === 'regressed') return summary.regressed
        return true
      })

    if (sortParam === 'default') return list
    return [...list].sort((a, b) => {
      if (sortParam === 'elapsed') return (b.score.usage.elapsedMs ?? -1) - (a.score.usage.elapsedMs ?? -1)
      if (sortParam === 'tokens') return (b.score.usage.inputTokens ?? -1) - (a.score.usage.inputTokens ?? -1)
      if (sortParam === 'cost') {
        const ac = (a.score.usage.costAmounts?.usd ?? 0) + (a.score.usage.costAmounts?.cny ?? 0)
        const bc = (b.score.usage.costAmounts?.usd ?? 0) + (b.score.usage.costAmounts?.cny ?? 0)
        return bc - ac
      }
      if (sortParam === 'score') return a.score.earned - b.score.earned
      return a.index - b.index
    })
  }, [batch, catalog, filterParam, sortParam, stageParam])

  const subtotal = useMemo(() => {
    let earned = 0
    let maxScore = 0
    let elapsedMs = 0
    let hasElapsed = false
    let reqs = 0
    let hasReqs = false
    let inTok = 0
    let hasIn = false
    let usd = 0
    let hasUsd = false
    let cny = 0
    let hasCny = false
    for (const row of rows) {
      earned += row.score.earned
      maxScore += row.score.maxScore
      if (row.score.usage.elapsedMs != null) { elapsedMs += row.score.usage.elapsedMs; hasElapsed = true }
      if (row.score.usage.modelRequests != null) { reqs += row.score.usage.modelRequests; hasReqs = true }
      if (row.score.usage.inputTokens != null) { inTok += row.score.usage.inputTokens; hasIn = true }
      if (row.score.usage.costAmounts?.usd != null) { usd += row.score.usage.costAmounts.usd; hasUsd = true }
      if (row.score.usage.costAmounts?.cny != null) { cny += row.score.usage.costAmounts.cny; hasCny = true }
    }
    return {
      earned: Math.round(earned * 10) / 10,
      maxScore,
      elapsedMs: hasElapsed ? elapsedMs : null,
      reqs: hasReqs ? reqs : null,
      inTok: hasIn ? inTok : null,
      costAmounts: hasUsd || hasCny ? {usd: hasUsd ? usd : null, cny: hasCny ? cny : null} : null,
    }
  }, [rows])

  if (!overview) return null
  if (!batch || !catalog) return <Navigate to="/evaluation" replace/>

  const scorecard = batchScorecard(batch, catalog)
  const stageOptions = [
    {id: 'all', label: `全部阶段（${batch.cases.length}）`},
    ...scorecard.stages.map((s, idx) => ({id: s.id, label: `阶段 ${idx + 1} · ${s.title}`})),
  ]

  return (
    <div className="mx-auto max-w-5xl px-4 py-5 sm:px-7 sm:py-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <Button type="button" size="xs" variant="ghost" onClick={() => openBatch(batch.id)}>
            <ChevronLeft className="size-3.5" aria-hidden/>批次总览
          </Button>
          <span aria-hidden>/</span>
          <h1 className="text-base font-semibold tracking-tight text-foreground">每条概览与消耗明细</h1>
          <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">{batch.model}</span>
        </div>
      </div>

      {/* 阶段 / 状态 / 排序控制栏 */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <Select
            label="按阶段筛选"
            value={stageParam}
            options={stageOptions}
            onChange={v => updateParam('stage', v)}
            className="mt-0 h-8 w-48 text-xs"
          />
          <SettingsSegment
            label="状态筛选"
            value={filterParam}
            onChange={v => updateParam('filter', v)}
            options={[
              {value: 'all', label: '全部'},
              {value: 'passed', label: '通过'},
              {value: 'failed', label: '未通过'},
              {value: 'errors', label: '异常/拦截'},
              ...(batch.baseline ? [{value: 'regressed', label: '退化'}] : []),
            ]}
          />
        </div>
        <Select
          label="排序方式"
          value={sortParam}
          options={[
            {id: 'default', label: '按默认题序'},
            {id: 'elapsed', label: '按耗时降序'},
            {id: 'tokens', label: '按输入 Token 降序'},
            {id: 'cost', label: '按费用降序'},
            {id: 'score', label: '按得分升序'},
          ]}
          onChange={v => updateParam('sort', v)}
          className="mt-0 h-8 w-44 text-xs"
        />
      </div>

      {/* 当前清单小计条 */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/65 bg-muted/35 px-3.5 py-2 text-xs tabular-nums text-muted-foreground">
        <span>
          当前显示 <strong className="font-semibold text-foreground">{rows.length}</strong> 题 · 得分{' '}
          <strong className="font-semibold text-foreground">{subtotal.earned}/{subtotal.maxScore}</strong>
        </span>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {subtotal.elapsedMs != null && <span>小计耗时 {elapsed(subtotal.elapsedMs, 1)}</span>}
          {subtotal.reqs != null && <span>请求 {subtotal.reqs} 轮</span>}
          {subtotal.inTok != null && <span>输入 {tokenLabel(subtotal.inTok)}</span>}
          {subtotal.costAmounts && (
            <span className="inline-flex items-center gap-0.5">费用 <CostValue amounts={subtotal.costAmounts}/></span>
          )}
        </div>
      </div>

      {rows.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border/75 px-4 py-10 text-center text-sm text-muted-foreground">
          当前筛选条件下没有匹配用例。
          <Button type="button" size="xs" variant="ghost" className="ml-2" onClick={() => setSearchParams(new URLSearchParams(), {replace: true})}>
            重置筛选
          </Button>
        </div>
      ) : (
        <div role="list" className="overflow-hidden rounded-xl border border-border/75 bg-card divide-y divide-border/55">
          {rows.map(({id, meta, summary, score}) => {
            const pill = kindPill[score.kind]
            const isLiveRow = Boolean(batch.state === 'running' && batch.live?.case_id === id)
            const base = summary.baseTime == null ? '—' : elapsed(summary.baseTime, 1)
            const current = summary.currentTime == null ? '—' : elapsed(summary.currentTime, 1)
            const verdict = isLiveRow
              ? (batch.live?.current_action || '正在执行…')
              : (score.kind === 'passed' ? score.resultHighlight : (summary.reason || score.resultHighlight))

            return (
              <button
                key={id}
                type="button"
                role="listitem"
                onClick={() => openCaseDetail(batch.id, id, searchParams.toString())}
                className={cn(
                  'flex w-full items-center justify-between gap-4 px-4 py-3 text-left transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  isLiveRow && 'bg-signal-soft/45',
                )}
              >
                {/* 左列：身份与一句话结论 */}
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    {isLiveRow && <Loader2 className="size-3.5 shrink-0 text-signal motion-safe:animate-spin" aria-hidden/>}
                    <span className={cn('text-sm font-medium', isLiveRow ? 'text-signal' : 'text-foreground')}>
                      {meta?.title ?? id}
                    </span>
                    {score.artifacts.length > 0 && (
                      <span className="rounded bg-muted px-1.5 py-0.5 text-[10.5px] tabular-nums text-muted-foreground">
                        {score.artifacts.length} 个交付件
                      </span>
                    )}
                  </div>
                  {verdict && (
                    <p className={cn(
                      'line-clamp-1 text-xs wrap-anywhere',
                      isLiveRow ? 'font-medium text-signal' : score.kind === 'passed' ? 'text-muted-foreground' : 'text-state-failed',
                    )}>
                      {verdict}
                    </p>
                  )}
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] tabular-nums text-muted-foreground md:hidden">
                    {score.usage.elapsedMs != null && <span>耗时 {elapsed(score.usage.elapsedMs, 1)}</span>}
                    {score.usage.modelRequests != null && <span>{score.usage.modelRequests} 轮</span>}
                    {score.usage.toolCalls != null && <span>{score.usage.toolCalls} 工具</span>}
                    {score.usage.inputTokens != null && <span>输入 {tokenLabel(score.usage.inputTokens)}</span>}
                    {score.usage.costAmounts && (
                      <span className="inline-flex items-center gap-0.5"><CostValue amounts={score.usage.costAmounts}/></span>
                    )}
                  </div>
                </div>

                {/* 中列：结构化单任务消耗（耗时 / 轮次 / 工具 / Token / 费用） */}
                <div className="hidden shrink-0 items-center gap-4 text-xs tabular-nums text-muted-foreground md:flex">
                  <div className="w-24 text-right">
                    <div className="font-medium text-foreground">
                      {batch.baseline ? `${base} → ${current}` : (score.usage.elapsedMs != null ? elapsed(score.usage.elapsedMs, 1) : '—')}
                    </div>
                    <div className="text-[10.5px]">
                      {batch.baseline && summary.delta != null ? timingChange(summary.delta) : '耗时'}
                    </div>
                  </div>
                  <div className="w-28 text-right">
                    <div className="text-foreground">
                      {score.usage.modelRequests != null ? `${score.usage.modelRequests} 轮` : '—'}
                      {score.usage.toolCalls != null ? ` · ${score.usage.toolCalls} 工具` : ''}
                    </div>
                    <div className="text-[10.5px]">
                      {score.usage.compactionCount > 0
                        ? `压缩 ${score.usage.compactionCount} 次`
                        : score.usage.toolErrors > 0
                          ? <span className="text-state-failed">工具异常 {score.usage.toolErrors}</span>
                          : '请求/工具'}
                    </div>
                  </div>
                  <div className="w-32 text-right">
                    <div className="text-foreground">
                      {score.usage.inputTokens != null ? `${tokenLabel(score.usage.inputTokens)}` : '—'}
                      {score.usage.outputTokens != null ? ` / ${tokenLabel(score.usage.outputTokens)}` : ''}
                    </div>
                    <div className="text-[10.5px]">
                      {score.usage.peakInputTokens != null ? `峰值 ${tokenLabel(score.usage.peakInputTokens)}` : '输入 / 输出'}
                    </div>
                  </div>
                  <div className="w-20 text-right">
                    <div className="text-foreground">
                      {score.usage.costAmounts ? <CostValue amounts={score.usage.costAmounts}/> : '—'}
                    </div>
                    <div className="text-[10.5px]">费用</div>
                  </div>
                </div>

                {/* 右列：得分与状态 */}
                <div className="flex shrink-0 items-center gap-2">
                  <Badge
                    variant="outline"
                    className={cn(
                      'border-transparent px-1.5 py-0.5 text-[11px] font-semibold tabular-nums',
                      score.kind === 'pending'
                        ? 'bg-muted text-muted-foreground'
                        : score.earned === score.maxScore
                          ? 'bg-state-success-soft text-state-success'
                          : score.earned > 0
                            ? 'bg-state-waiting-soft text-state-waiting'
                            : 'bg-state-failed-soft text-state-failed',
                    )}
                  >
                    {score.kind === 'pending' ? `${score.maxScore} 分` : `${score.earned}/${score.maxScore}`}
                  </Badge>
                  <Badge
                    variant="outline"
                    className={cn(
                      'border-transparent px-1.5 py-0.5 text-[11px] font-normal',
                      score.isUpstreamBlocked ? 'bg-state-waiting-soft text-state-waiting' : pill.cls,
                    )}
                  >
                    {isLiveRow ? '执行中' : score.isUpstreamBlocked ? '上游风控拦截' : pill.label}
                  </Badge>
                  <ChevronRight className="size-4 text-faint" aria-hidden/>
                </div>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

export function EvaluationCaseDetailPage() {
  const {batchId = '', caseId = ''} = useParams()
  const location = useLocation()
  const {overview, openBatch, openCases, openCaseDetail, submitReview, revealBatch} = useEvaluationContext()

  if (!overview) return null
  const batch = overview.batches.find(item => item.id === batchId)
  if (!batch) return <Navigate to="/evaluation" replace/>
  if (!batch.cases.includes(caseId)) return <Navigate to={`/evaluation/batches/${batch.id}`} replace/>

  const caseMeta = overview.catalog.cases.find(item => item.id === caseId)
  const stageMeta = overview.catalog.groups?.find(g => g.id === caseMeta?.group)
  const backSearch = (location.state as {backSearch?: string} | null)?.backSearch
  const caseOptions = batch.cases.map(cid => ({
    id: cid,
    title: overview.catalog.cases.find(c => c.id === cid)?.title ?? cid,
  }))

  return (
    <div className="flex h-full min-h-0 flex-col">
      <nav aria-label="评测位置导航" className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/65 bg-muted/25 px-5 py-2 text-xs text-muted-foreground">
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={() => {
              if (backSearch) openCases(batch.id, Object.fromEntries(new URLSearchParams(backSearch)))
              else openCases(batch.id, {stage: caseMeta?.group})
            }}
          >
            <ChevronLeft className="size-3.5" aria-hidden/>返回列表
          </Button>
          <span aria-hidden>/</span>
          <button type="button" onClick={() => openBatch(batch.id)} className="hover:text-foreground">
            {batch.name || batch.model}
          </button>
          {stageMeta && (
            <>
              <span aria-hidden>/</span>
              <button type="button" onClick={() => openCases(batch.id, {stage: stageMeta.id})} className="hover:text-foreground">
                {stageMeta.title}
              </button>
            </>
          )}
          <span aria-hidden>/</span>
          <span className="font-medium text-foreground">{caseMeta?.title ?? caseId}</span>
        </div>
        <span className="tabular-nums text-[11px]">{batch.model}{batch.baseline_model ? ` vs ${batch.baseline_model}` : ''}</span>
      </nav>

      <div className="flex min-h-0 flex-1 flex-col">
        <EvaluationDetail
          key={`${batch.id}:${caseId}`}
          batch={batch}
          catalog={overview.catalog}
          caseId={caseId}
          title={caseMeta?.title ?? caseId}
          criteria={caseMeta?.criteria}
          turns={caseMeta?.turns}
          caseOptions={caseOptions}
          hideClose
          onSelectCase={nextId => openCaseDetail(batch.id, nextId, backSearch)}
          onSubmitReview={(cid, rep, vote, note) => submitReview(batch.id, cid, rep, vote, note)}
          onReveal={() => revealBatch(batch.id)}
        />
      </div>
    </div>
  )
}

export function EvaluationTrendsPage() {
  const {overview, activeBatchId, openBatch} = useEvaluationContext()
  if (!overview) return null
  return (
    <div className="mx-auto max-w-5xl px-4 py-5 sm:px-7 sm:py-6">
      <header className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight">版本与模型趋势对比</h1>
          <p className="mt-1 text-xs text-muted-foreground">对比多次已完成批次的综合得分、通过率、耗时与缓存命中走势，点击节点可下钻批次总览。</p>
        </div>
        {activeBatchId && (
          <Button type="button" size="sm" variant="outline" onClick={() => openBatch(activeBatchId)}>
            <ChevronLeft className="size-4" aria-hidden/>返回最近批次
          </Button>
        )}
      </header>
      <EvaluationTrends
        batches={overview.batches}
        currentBatchId={activeBatchId || null}
        onSelectBatch={openBatch}
      />
    </div>
  )
}

export const EvaluationPage = EvaluationLayout
