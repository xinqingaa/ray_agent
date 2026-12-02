import {useId, useState, type ReactNode} from 'react'
import {toast} from 'sonner'
import {MarkdownContent} from '@/components/markdown-content'
import {FilePreviewDialog} from '@/components/preview/file-preview-dialog'
import {ContextBar, StatusTag} from '@/components/run/context-bar'
import {FileTypeBadge, fileExtension, previewUnavailableReason} from '@/components/run/file-icon'
import {formatBytes} from '@/components/run/format'
import {CostValue} from '@/components/settings/usage-charts'
import {tokenLabel} from '@/components/settings/usage-format'
import {SettingsSegment} from '@/components/settings/settings-row'
import {Badge} from '@/components/ui/badge'
import {Button} from '@/components/ui/button'
import {IconAction} from '@/components/ui/icon-action'
import {Check, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Clock3, Coins, Copy, Download, Eye, ListChecks, X} from '@/components/ui/icons'
import {SegmentedControl} from '@/components/ui/segmented-control'
import {Select} from '@/components/ui/select'
import {Textarea} from '@/components/ui/textarea'
import {downloadSessionFile} from '@/components/workbench/workbench'
import type {EvaluationArtifact, EvaluationBatch, EvaluationCaseId, EvaluationOverview, EvaluationResult} from '@/lib/api/evaluation'
import {downloadEvalArtifact, type PreviewSource} from '@/lib/api/preview'
import {copyText} from '@/lib/clipboard'
import {batchRuns, caseScore, elapsed, evaluationError, evaluationOutcomes, pairComparison, resolveCaseMaxScore, resolveDisplayOrder, scoreCaseResult, timingChange} from '@/lib/evaluation-summary'
import type {FileView} from '@/lib/session-view'
import {cn} from '@/lib/utils'

type View = 'evidence' | 'timing' | 'judge' | 'review'
type Vote = 'A' | 'B' | 'tie'
type Metrics = NonNullable<EvaluationResult['metrics']>
type Side = {label: string; result?: EvaluationResult}
type OpenTarget = {file: FileView | null; source: PreviewSource}

const outcomeTone: Record<EvaluationResult['outcome'], string> = {
  passed: 'text-state-success', failed: 'text-state-failed', error: 'text-state-failed',
}

function costs(metrics: Metrics) {
  const {cost_nano_usd: usd, cost_nano_cny: cny} = metrics
  return [usd == null ? null : `US$${(usd / 1e9).toFixed(4)}`, cny == null ? null : `¥${(cny / 1e9).toFixed(4)}`].filter(Boolean).join(' / ') || '未记录'
}

function toFile(artifact: EvaluationArtifact): FileView {
  return {
    id: artifact.file_id ?? artifact.artifact_id ?? artifact.filename,
    filename: artifact.filename,
    extension: fileExtension(artifact.filename),
    size: artifact.size ?? null,
    path: null,
    source: 'delivery',
    contentType: '',
  }
}

function toPreviewSource(batchId: string, artifact: EvaluationArtifact): PreviewSource {
  if (artifact.storage === 'eval_local' && artifact.artifact_id) {
    return {
      kind: 'eval_artifact',
      batchId,
      artifactId: artifact.artifact_id,
      filename: artifact.filename,
      size: artifact.size ?? null,
    }
  }
  return {
    kind: 'attachment',
    id: artifact.file_id ?? '',
    filename: artifact.filename,
    size: artifact.size ?? null,
  }
}

async function downloadArtifact(batchId: string, artifact: EvaluationArtifact, file: FileView) {
  try {
    if (artifact.storage === 'eval_local' && artifact.artifact_id) {
      await downloadEvalArtifact(batchId, artifact.artifact_id, artifact.filename)
    } else {
      await downloadSessionFile(file)
    }
  } catch (reason) {
    toast.error(evaluationError(reason))
  }
}

function DeliverableCards({
  batchId,
  sides,
  showSideBadge = true,
  onOpen,
}: {
  batchId: string
  sides: Side[]
  showSideBadge?: boolean
  onOpen: (target: OpenTarget) => void
}) {
  const files = sides.flatMap(side =>
    (side.result?.artifacts ?? []).map((artifact, idx) => ({
      artifact,
      label: side.label,
      key: `${side.label}:${artifact.artifact_id ?? artifact.file_id ?? artifact.filename}:${idx}`,
    })),
  )
  if (!files.length) return null

  return (
    <div className={cn('grid gap-2.5', files.length > 1 && showSideBadge ? 'grid-cols-1 @xl/detail:grid-cols-2' : 'grid-cols-1')}>
      {files.map(({artifact, label, key}) => {
        const file = toFile(artifact)
        const source = toPreviewSource(batchId, artifact)
        const unavailable = previewUnavailableReason(file.extension)
        const open = () => onOpen({file: artifact.storage === 'eval_local' ? null : file, source})

        return (
          <div
            key={key}
            className="flex items-center gap-3 rounded-xl border border-border/75 bg-card px-3.5 py-2.5 transition-colors hover:border-border"
          >
            <FileTypeBadge extension={file.extension}/>
            <div className="min-w-0 flex-1">
              {unavailable ? (
                <span className="block truncate text-sm font-medium text-foreground" title={file.filename}>{file.filename}</span>
              ) : (
                <button
                  type="button"
                  onClick={open}
                  title={`点击预览 ${file.filename}`}
                  className="block max-w-full truncate rounded-xs text-left text-sm font-medium text-foreground outline-none hover:text-signal focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {file.filename}
                </button>
              )}
              <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs tabular-nums text-muted-foreground">
                {showSideBadge && <Badge variant="outline" className="h-4 px-1.5 text-[10px] font-normal">{label}</Badge>}
                {file.size != null && <span>{formatBytes(file.size)}</span>}
                {unavailable ? <span className="text-faint">· {unavailable}</span> : <span className="text-faint">· 点击文件名预览</span>}
              </div>
            </div>
            <IconAction label={`下载 ${file.filename}`} className="size-7 shrink-0" onClick={() => void downloadArtifact(batchId, artifact, file)}>
              <Download/>
            </IconAction>
          </div>
        )
      })}
    </div>
  )
}

function ReplyCard({label, result}: {label: string; result?: EvaluationResult}) {
  const [copied, setCopied] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const reply = result?.reply ?? ''
  const isLong = reply.length > 1800

  return (
    <section className="flex min-w-0 flex-col rounded-xl border border-border/75 bg-card">
      <header className="flex items-center justify-between gap-2 border-b border-border/60 px-3.5 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="text-xs font-semibold text-foreground">{label}答复</span>
          {result && (
            <span className={cn('text-xs font-medium', outcomeTone[result.outcome])}>
              {evaluationOutcomes[result.outcome]}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {reply && <span className="text-[11px] tabular-nums text-muted-foreground">{reply.length} 字</span>}
          {reply && isLong && (
            <Button type="button" size="xs" variant="ghost" onClick={() => setExpanded(v => !v)}>
              {expanded ? '收起高度' : '完整展开'}
            </Button>
          )}
          {reply && (
            <IconAction
              label={`复制${label}答复`}
              className="size-6"
              onClick={() => {
                void copyText(reply).then(() => {
                  setCopied(true)
                  window.setTimeout(() => setCopied(false), 1500)
                }).catch(reason => toast.error(evaluationError(reason)))
              }}
            >
              {copied ? <Check className="text-state-success"/> : <Copy/>}
            </IconAction>
          )}
        </div>
      </header>
      <div className={cn('px-4 py-3 text-sm', !expanded && isLong && 'max-h-[28rem] overflow-y-auto overscroll-contain')}>
        {reply ? (
          <MarkdownContent content={reply}/>
        ) : (
          <p className="text-xs text-muted-foreground">{result ? '未输出最终正文答复' : '暂无该侧运行记录'}</p>
        )}
      </div>
    </section>
  )
}

function Replies({sides}: {sides: Side[]}) {
  const withAny = sides.filter(s => s.result?.reply || s.result)
  if (!withAny.length) return null
  return (
    <section className="space-y-2.5">
      <h3 className="text-sm font-medium">答复内容</h3>
      <div className={cn('grid gap-3', sides.length > 1 ? 'grid-cols-1 @xl/detail:grid-cols-2' : 'grid-cols-1')}>
        {sides.map(({label, result}) => (
          <ReplyCard key={label} label={label} result={result}/>
        ))}
      </div>
    </section>
  )
}

function EvidenceTable({columns, rows, label, numeric = false}: {
  columns: string[]
  rows: {label: string; cells: ReactNode[]}[]
  label: string
  numeric?: boolean
}) {
  return <table aria-label={label} className="w-full table-fixed text-left text-meta">
    <colgroup><col className={columns.length > 1 ? 'w-[28%]' : 'w-[36%]'}/></colgroup>
    <thead className="border-b border-border/70 text-muted-foreground">
      <tr><th scope="col" className="pb-2 pr-3 font-normal">{label}</th>
        {columns.map(name => <th key={name} scope="col" className={cn('pb-2 pl-3 font-normal', numeric && 'text-right')}>{name}</th>)}</tr>
    </thead>
    <tbody className="divide-y divide-border/60">
      {rows.map(row => <tr key={row.label}>
        <th scope="row" className="break-words py-2.5 pr-3 align-top font-medium">{row.label}</th>
        {row.cells.map((value, index) => <td key={columns[index]} className={cn('break-words py-2.5 pl-3 align-top', numeric && 'text-right')}>{value}</td>)}
      </tr>)}
    </tbody>
  </table>
}

function Verification({
  batchId,
  sides,
  onOpen,
}: {
  batchId: string
  sides: Side[]
  onOpen: (target: OpenTarget) => void
}) {
  const checks = [...new Set(sides.flatMap(side => side.result?.checks?.map(check => check.label) ?? []))]
  const rows: {label: string; cells: ReactNode[]}[] = [{
    label: '交付判定', cells: sides.map(({result}) => result
      ? <><span className={cn('font-medium', outcomeTone[result.outcome])}>{evaluationOutcomes[result.outcome]}</span>
        {result.note && <p className="mt-0.5 text-muted-foreground">{result.note}</p>}</>
      : <span className="text-faint">—</span>),
  }, ...checks.map(label => ({
    label, cells: sides.map(({result}) => {
      const check = result?.checks?.find(item => item.label === label)
      return check
        ? <><span className={cn('font-medium', check.passed ? 'text-state-success' : 'text-state-failed')}>{check.passed ? '通过' : '未通过'}</span>
          {check.detail && <p className="mt-0.5 text-muted-foreground">{check.detail}</p>}</>
        : <span className="text-faint">—</span>
    }),
  }))]

  const hasArtifacts = sides.some(side => side.result?.artifacts?.length)
  const candResult = sides[sides.length - 1]?.result
  const candChecks = candResult?.checks ?? []

  return <div className="space-y-5">
    {candChecks.length > 0 && (
      <section className="flex flex-wrap items-center gap-1.5 rounded-xl border border-border/75 bg-card px-3.5 py-2.5" aria-label="核心核验概览">
        <span className="mr-1 text-xs font-medium text-muted-foreground">核验项</span>
        {candChecks.map(item => (
          <span
            key={item.label}
            title={item.detail}
            className={cn(
              'inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-medium',
              item.passed ? 'bg-state-success-soft text-state-success' : 'bg-state-failed-soft text-state-failed',
            )}
          >
            {item.passed ? '✓' : '✗'} {item.label}
          </span>
        ))}
      </section>
    )}

    {hasArtifacts && (
      <section className="space-y-2.5">
        <h3 className="text-sm font-medium">成果交付件</h3>
        <DeliverableCards batchId={batchId} sides={sides} onOpen={onOpen}/>
      </section>
    )}

    <Replies sides={sides}/>

    <section className="rounded-xl border border-border/75 bg-card p-4">
      <EvidenceTable label="核验项明细" columns={sides.map(side => side.label)} rows={rows}/>
    </section>
  </div>
}

const number = new Intl.NumberFormat('zh-CN')
const metrics: {label: string; format: (value: Metrics) => string}[] = [
  {label: '任务耗时', format: value => elapsed(value.elapsed_ms, 1)},
  {label: '模型首段', format: value => elapsed(value.first_model_ms, 1)},
  {label: '模型请求累计', format: value => elapsed(value.model_ms, 1)},
  {label: '工具调用累计', format: value => elapsed(value.tool_ms, 1)},
  {label: '吐字速率', format: value => value.output_tps == null ? '未记录' : `${value.output_tps} tok/s`},
  {label: '模型请求', format: value => number.format(value.model_requests)},
  {label: '工具调用', format: value => number.format(value.tool_calls)},
  {label: '输入 Token', format: value => value.input_tokens == null ? '未记录' : number.format(value.input_tokens)},
  {label: '首轮输入 Token', format: value => value.first_turn_input_tokens == null ? '未记录' : number.format(value.first_turn_input_tokens)},
  {label: '峰值输入 Token', format: value => value.peak_input_tokens == null ? '未记录' : number.format(value.peak_input_tokens)},
  {label: '缓存命中 Token', format: value => value.cached_tokens == null ? '未记录' : number.format(value.cached_tokens)},
  {label: '缓存命中率', format: value => value.cache_hit_rate == null ? '未记录' : `${(value.cache_hit_rate * 100).toFixed(1)}%`},
  {label: '输出 Token', format: value => value.output_tokens == null ? '未记录' : number.format(value.output_tokens)},
  {label: '估算费用', format: costs},
]

function TraceAndTiming({sides, maxScore}: {sides: Side[]; maxScore: number}) {
  const tracedSides = sides.filter(s => s.result?.trace)
  const [traceSideLabel, setTraceSideLabel] = useState<string>(tracedSides.at(-1)?.label ?? sides.at(-1)?.label ?? '')
  const activeSide = tracedSides.find(s => s.label === traceSideLabel) ?? tracedSides.at(-1) ?? sides.at(-1)
  const activeResult = activeSide?.result
  const trace = activeResult?.trace

  const [first, second] = sides
  const cmp = second ? pairComparison(second.result, first.result, maxScore) : null
  const delta = cmp?.elapsedDeltaMs ?? null

  return <div className="space-y-4">
    {second && (delta != null || cmp?.firstPromptRatio != null || cmp?.scoreDelta != null) && (
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border border-border/70 bg-muted/35 px-3.5 py-2 tabular-nums text-sm font-medium">
        {delta != null && <span>耗时对比基准：{timingChange(delta)}</span>}
        {cmp?.firstPromptRatio != null && <span>首轮输入载荷：{cmp.firstPromptRatio}×</span>}
        {cmp?.totalInputRatio != null && <span>总输入载荷：{cmp.totalInputRatio}×</span>}
        {cmp?.scoreDelta != null && <span>分差：{cmp.scoreDelta > 0 ? `+${cmp.scoreDelta}` : cmp.scoreDelta} 分</span>}
      </div>
    )}

    <div className="grid grid-cols-1 gap-4 @2xl/detail:grid-cols-12">
      <section className="rounded-xl border border-border/75 bg-card p-4 @2xl/detail:col-span-5">
        <EvidenceTable label="计量" numeric columns={sides.map(side => side.label)}
          rows={metrics.map(({label, format}) => ({
            label, cells: sides.map(({result}) => <span className={cn('tabular-nums', !result?.metrics && 'text-faint')}>{result?.metrics ? format(result.metrics) : '—'}</span>),
          }))}/>
        <p className="mt-3 text-meta leading-5 text-muted-foreground">模型和工具耗时是各自的累计记录。并行工具会重叠，以任务耗时为准。</p>
      </section>

      <section className="space-y-3 rounded-xl border border-border/75 bg-card p-4 @2xl/detail:col-span-7">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-semibold">执行轨迹与上下文构成</h3>
            {activeResult && (
              <StatusTag status={activeResult.outcome === 'passed' ? 'completed' : activeResult.outcome === 'failed' ? 'failed' : 'error'}/>
            )}
          </div>
          {tracedSides.length > 1 && (
            <SettingsSegment
              label="选择查看轨迹版本"
              value={activeSide?.label ?? ''}
              options={tracedSides.map(s => ({value: s.label, label: s.label}))}
              onChange={setTraceSideLabel}
            />
          )}
        </div>

        {!trace ? (
          <p className="text-sm text-muted-foreground">该运行暂无工具轨迹或上下文明细记录。</p>
        ) : (
          <>
            {trace.context_breakdown && (
              <ContextBar estimate={{
                system: trace.context_breakdown.system ?? 0,
                tools: trace.context_breakdown.tools ?? 0,
                history: trace.context_breakdown.history ?? 0,
                toolResults: trace.context_breakdown.toolResults ?? 0,
              }}/>
            )}
            <div className="flex flex-wrap gap-1.5 text-[11px]">
              <span className="rounded bg-muted px-1.5 py-0.5 text-muted-foreground">轮廓: {trace.execution_profile ?? '未记录'}</span>
              <span className="rounded bg-muted px-1.5 py-0.5 text-muted-foreground">首轮候选工具: {trace.tool_count ?? '未记录'}</span>
              {trace.first_turn_prompt_tokens != null && <span className="rounded bg-muted px-1.5 py-0.5 text-muted-foreground">首轮输入: {number.format(trace.first_turn_prompt_tokens)}</span>}
              {trace.active_preset_id && <span className="rounded bg-signal-soft px-1.5 py-0.5 text-signal">预设: {trace.active_preset_id}</span>}
              {trace.used_read_document && <span className="rounded bg-muted px-1.5 py-0.5">read_document</span>}
              {trace.used_verify_office && <span className="rounded bg-muted px-1.5 py-0.5">verify_office</span>}
              {trace.used_register_preview && <span className="rounded bg-muted px-1.5 py-0.5">register_preview</span>}
              {(trace.compaction_count ?? 0) > 0 && <span className="rounded bg-state-waiting-soft px-1.5 py-0.5 text-state-waiting">压缩 {trace.compaction_count} 次</span>}
              {(trace.memory_injected_count ?? 0) > 0 && <span className="rounded bg-muted px-1.5 py-0.5">注入记忆 {trace.memory_injected_count}</span>}
              {(trace.tool_error_count ?? 0) > 0 && <span className="rounded bg-state-failed-soft px-1.5 py-0.5 text-state-failed">工具异常 {trace.tool_error_count}</span>}
            </div>
            <p className="text-xs text-muted-foreground">
              预加载 Skill：{trace.preloaded_skills == null ? '未记录' : (trace.preloaded_skills.length ? trace.preloaded_skills.join('、') : '无')}
            </p>
            {(trace.loaded_skills?.length ?? 0) > 0 && (
              <p className="text-xs text-muted-foreground">主动加载 Skill：{trace.loaded_skills?.join('、')}</p>
            )}
            {(trace.slowest_steps?.length ?? 0) > 0 && (
              <div className="space-y-1.5">
                <p className="text-xs font-medium text-muted-foreground">Top-{trace.slowest_steps!.length} 最慢步骤</p>
                <ul className="grid gap-1.5 text-xs tabular-nums sm:grid-cols-2">
                  {trace.slowest_steps!.map((step, idx) => (
                    <li key={idx} className="flex items-center justify-between gap-2 rounded-md border border-border/60 bg-muted/30 px-2.5 py-1.5">
                      <span className="truncate font-mono">{step.function_name}</span>
                      <span className="shrink-0 text-muted-foreground">{step.duration_ms != null ? elapsed(step.duration_ms, 1) : '—'}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {(trace.steps?.length ?? 0) > 0 && (
              <div className="space-y-1.5">
                <p className="text-xs font-medium text-muted-foreground">工具步骤时间线 ({trace.steps!.length})</p>
                <ol className="max-h-[24rem] space-y-1.5 overflow-y-auto overscroll-contain pr-1 text-xs">
                  {trace.steps!.map((step, idx) => (
                    <li key={idx} className="flex items-start justify-between gap-2 rounded-lg border border-border/60 bg-background/60 px-2.5 py-1.5">
                      <div className="min-w-0">
                        <span className={cn('font-mono font-medium', !step.success && 'text-state-failed')}>T{step.turn} · {step.function_name}</span>
                        {step.arg_summary && <p className="mt-0.5 break-all text-[11px] text-muted-foreground">{step.arg_summary}</p>}
                      </div>
                      <span className="shrink-0 tabular-nums text-muted-foreground">{step.duration_ms != null ? `${step.duration_ms}ms` : ''}</span>
                    </li>
                  ))}
                </ol>
              </div>
            )}
          </>
        )}
      </section>
    </div>
  </div>
}

function JudgeView({sides}: {sides: Side[]}) {
  const judges = sides.filter(s => s.result?.judge)
  if (!judges.length) {
    return <p className="text-sm text-muted-foreground">该批次未启用裁判模型（Judge）。新建评测时可选填裁判模型以获得分项打分与换位对照。</p>
  }
  return (
    <div className={cn('grid gap-4', judges.length > 1 ? 'grid-cols-1 @xl/detail:grid-cols-2' : 'grid-cols-1')}>
      {judges.map(({label, result}) => {
        const j = result!.judge!
        return <section key={label} className="space-y-3 rounded-xl border border-border/75 bg-card p-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">{label} · {j.judge_model}</h3>
            {j.overall != null && <span className="text-base font-semibold tabular-nums text-signal">{j.overall.toFixed(2)} / 5.0</span>}
          </div>
          {j.error && <p className="text-xs text-state-failed">裁判异常：{j.error}</p>}
          {j.pairwise_winner && (
            <div className="rounded-lg bg-muted/45 px-3 py-2 text-xs text-muted-foreground">
              Pairwise 换位胜者：<strong className="text-foreground">{j.pairwise_winner === 'candidate' ? '当前版' : j.pairwise_winner === 'baseline' ? '基准版' : '平局'}</strong>
              {' · '}{j.pairwise_consistent ? '正反换位一致' : '正反换位存在偏差'}
              {j.pairwise_reason && <p className="mt-1">{j.pairwise_reason}</p>}
            </div>
          )}
          {(j.dimensions?.length ?? 0) > 0 && (
            <ul className="space-y-2.5 pt-1">
              {j.dimensions!.map(dim => (
                <li key={dim.name} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium">{dim.name}</span>
                    <span className="tabular-nums text-muted-foreground">{dim.score} / 5</span>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                    <div className="h-full rounded-full bg-signal" style={{width: `${(dim.score / 5) * 100}%`}}/>
                  </div>
                  <p className="text-xs text-muted-foreground">{dim.reason}</p>
                </li>
              ))}
            </ul>
          )}
          {j.summary && <p className="text-xs leading-relaxed text-muted-foreground">{j.summary}</p>}
        </section>
      })}
    </div>
  )
}

function BlindReview({
  batch,
  caseId,
  repetition,
  sides,
  onOpen,
  onSubmitReview,
  onReveal,
}: {
  batch: EvaluationBatch
  caseId: EvaluationCaseId
  repetition: number
  sides: Side[]
  onOpen: (target: OpenTarget) => void
  onSubmitReview: (vote: Vote, note: string) => Promise<void>
  onReveal: () => Promise<void>
}) {
  const existing = (batch.reviews ?? []).find(r => r.case_id === caseId && r.repetition === repetition)
  const [vote, setVote] = useState<Vote | null>(existing?.vote ?? null)
  const [note, setNote] = useState(existing?.note ?? '')
  const [saving, setSaving] = useState(false)
  const [revealing, setRevealing] = useState(false)
  const choices: [Vote, string][] = [['A', '更愿意用 A'], ['B', '更愿意用 B'], ['tie', '差不多']]

  if (!sides.every(side => side.result)) return <p className="text-sm text-muted-foreground">两版都有运行记录后可以评审。</p>
  if (!sides.every(side => side.result?.artifacts?.length || side.result?.reply)) {
    return <p className="text-sm text-muted-foreground">两版都需要有可查看的成果或答复才能评审。</p>
  }

  return <div className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/75 bg-card p-3.5">
      <div className="space-y-0.5">
        <p className="text-sm font-medium">双盲对照评审（服务端已遮蔽真实版本归属）</p>
        <p className="text-xs text-muted-foreground">点击成果文件名可放大查看原件，选择更愿意直接采纳的一方。</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="偏好选择">
          {choices.map(([value, label]) => <Button key={value} size="sm" variant={vote === value ? 'default' : 'outline'}
            disabled={saving}
            aria-pressed={vote === value} onClick={() => {
              setVote(value)
              setSaving(true)
              void onSubmitReview(value, note).finally(() => setSaving(false))
            }}>{label}</Button>)}
        </div>
        {!batch.revealed ? (
          <Button size="sm" variant="secondary" disabled={revealing || !(batch.reviews?.length)} onClick={() => {
            setRevealing(true)
            void onReveal().finally(() => setRevealing(false))
          }}>揭盲看版本</Button>
        ) : existing?.resolved_winner && (
          <Badge variant="outline" className="text-xs font-medium text-signal">
            已揭盲：{existing.resolved_winner === 'candidate' ? '你选择了当前版' : existing.resolved_winner === 'baseline' ? '你选择了基准版' : '平局'}
          </Badge>
        )}
      </div>
    </div>

    <div className="grid grid-cols-1 gap-4 @xl/detail:grid-cols-2">
      {sides.map(side => (
        <section key={side.label} className="space-y-3 rounded-xl border border-border/75 bg-card p-3.5">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold">方案 {side.label}</h3>
            {batch.revealed && existing?.vote === side.label && existing.resolved_winner && (
              <span className="text-xs text-signal">
                {existing.resolved_winner === 'candidate' ? '当前版' : existing.resolved_winner === 'baseline' ? '基准版' : ''}
              </span>
            )}
          </div>
          <DeliverableCards batchId={batch.id} sides={[side]} showSideBadge={false} onOpen={onOpen}/>
          <ReplyCard label={`方案 ${side.label}`} result={side.result}/>
        </section>
      ))}
    </div>

    <Textarea
      rows={2}
      maxLength={500}
      placeholder="可选：写下判断依据或差异细节（切换选择时同步保存）"
      value={note}
      disabled={saving}
      onChange={e => setNote(e.target.value)}
      className="text-xs"
    />
  </div>
}

export function EvaluationDetail({
  batch,
  catalog,
  caseId,
  title,
  criteria,
  turns,
  caseOptions,
  hideClose = false,
  onSelectCase,
  onClose,
  onSubmitReview,
  onReveal,
}: {
  batch: EvaluationBatch
  catalog?: EvaluationOverview['catalog']
  caseId: EvaluationCaseId
  title: string
  criteria?: string
  turns?: string[]
  caseOptions?: {id: EvaluationCaseId; title: string}[]
  hideClose?: boolean
  onSelectCase?: (id: EvaluationCaseId) => void
  onClose?: () => void
  onSubmitReview: (caseId: EvaluationCaseId, repetition: number, vote: Vote, note: string) => Promise<void>
  onReveal: () => Promise<void>
}) {
  const [view, setView] = useState<View>('evidence')
  const [repetition, setRepetition] = useState('1')
  const [showPrompt, setShowPrompt] = useState(false)
  const [modalTarget, setModalTarget] = useState<OpenTarget | null>(null)
  const id = useId()
  const run = Number(repetition)
  const forSide = (side: EvaluationResult['side']) => batchRuns(batch, caseId, side).find(item => item.repetition === run)
  const candResult = forSide('candidate')
  const caseMeta = catalog?.cases.find(item => item.id === caseId)
  const maxScore = resolveCaseMaxScore(caseId, caseMeta)
  const scoreInfo = scoreCaseResult(candResult, maxScore)
  const summaryScore = caseScore(batch, caseId, catalog)
  const candMetrics = candResult?.metrics
  const candStepsCount = candResult?.trace?.steps?.length ?? 0
  const failedCheck = candResult?.checks?.find(item => !item.passed)
  const verdictLine = candResult && candResult.outcome !== 'passed'
    ? (candResult.note || (failedCheck ? `${failedCheck.label}：${failedCheck.detail}` : null))
    : null

  const pairs = batch.baseline ? [{label: '基准', result: forSide('baseline')}, {label: '当前', result: forSide('candidate')}]
    : [{label: '当前', result: forSide('candidate')}]
  const reviewOrder = resolveDisplayOrder(batch, caseId, run)
  const masked = (reviewOrder ? [...pairs].reverse() : pairs).map((side, index) => ({...side, label: index === 0 ? 'A' : 'B'}))
  const options = [
    {value: 'evidence' as const, label: '题目与结果', icon: ListChecks},
    {value: 'timing' as const, label: candStepsCount > 0 ? `过程与轨迹 (${candStepsCount})` : '过程与轨迹', icon: Clock3},
    {value: 'judge' as const, label: '质量评分', icon: Coins},
    ...(batch.baseline ? [{value: 'review' as const, label: '人工盲评', icon: Eye}] : []),
  ]

  const caseIndex = caseOptions ? caseOptions.findIndex(item => item.id === caseId) : -1
  const prevCase = caseOptions && caseIndex > 0 ? caseOptions[caseIndex - 1] : null
  const nextCase = caseOptions && caseIndex >= 0 && caseIndex < caseOptions.length - 1 ? caseOptions[caseIndex + 1] : null

  return <>
    <header className="shrink-0 border-b border-border/65 bg-background px-5 pt-4 pb-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="min-w-0 break-words text-base font-semibold">{title}</h2>
            <Badge
              variant="outline"
              className={cn(
                'border-transparent text-[11px] font-semibold tabular-nums',
                scoreInfo.earned === scoreInfo.maxScore
                  ? 'bg-state-success-soft text-state-success'
                  : scoreInfo.earned > 0
                    ? 'bg-state-waiting-soft text-state-waiting'
                    : 'bg-state-failed-soft text-state-failed',
              )}
            >
              {scoreInfo.earned} / {scoreInfo.maxScore} 分
            </Badge>
            {pairs.map(({label, result}) => result && (
              <Badge key={label} variant="outline" className={cn('text-[11px] font-normal', outcomeTone[result.outcome])}>
                {label} · {summaryScore.isUpstreamBlocked && label === '当前' ? '上游风控拦截' : evaluationOutcomes[result.outcome]}
              </Badge>
            ))}
          </div>
          {criteria && <p className="mt-1 text-meta leading-5 text-muted-foreground">{criteria}</p>}
          {candMetrics && (
            <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] tabular-nums text-muted-foreground">
              <span>耗时 {elapsed(candMetrics.elapsed_ms, 1)}</span>
              {candMetrics.first_model_ms != null && <span>首字 {elapsed(candMetrics.first_model_ms, 1)}</span>}
              <span>请求 {candMetrics.model_requests} 轮</span>
              <span>工具 {candMetrics.tool_calls} 次{(candResult?.trace?.tool_error_count ?? 0) > 0 ? `（异常 ${candResult?.trace?.tool_error_count}）` : ''}</span>
              {(candResult?.trace?.compaction_count ?? 0) > 0 && <span>压缩 {candResult?.trace?.compaction_count} 次</span>}
              {candMetrics.input_tokens != null && (
                <span>
                  输入 {tokenLabel(candMetrics.input_tokens)}
                  {candMetrics.peak_input_tokens != null ? `（峰值 ${tokenLabel(candMetrics.peak_input_tokens)}）` : ''}
                </span>
              )}
              {candMetrics.output_tokens != null && <span>输出 {tokenLabel(candMetrics.output_tokens)}</span>}
              {(candMetrics.cost_nano_usd != null || candMetrics.cost_nano_cny != null) && (
                <span className="inline-flex items-center gap-0.5">
                  费用 <CostValue amounts={{usd: candMetrics.cost_nano_usd, cny: candMetrics.cost_nano_cny}}/>
                </span>
              )}
            </div>
          )}
          {verdictLine && (
            <p className="mt-1.5 rounded-md bg-state-failed-soft/65 px-2.5 py-1.5 text-xs text-state-failed">
              失分点：{verdictLine}
            </p>
          )}
          {turns && turns.length > 0 && (
            <div className="mt-1.5">
              <button
                type="button"
                onClick={() => setShowPrompt(v => !v)}
                className="inline-flex items-center gap-1 text-xs font-medium text-signal hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {showPrompt ? <ChevronUp className="size-3.5" aria-hidden/> : <ChevronDown className="size-3.5" aria-hidden/>}
                {showPrompt ? '收起原题指令' : `查看原题指令${turns.length > 1 ? `（${turns.length} 轮）` : ''}`}
              </button>
              {showPrompt && (
                <ol className="mt-1.5 space-y-1 rounded-lg border border-border/70 bg-muted/35 p-2.5 text-xs leading-relaxed text-foreground/90">
                  {turns.map((turn, idx) => (
                    <li key={idx}>
                      {turns.length > 1 && <span className="mr-1.5 font-mono text-[11px] text-muted-foreground">第 {idx + 1} 轮:</span>}
                      <span>{turn}</span>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {caseOptions && caseOptions.length > 1 && onSelectCase && (
            <>
              <IconAction label="上一题" className="size-8" disabled={!prevCase} onClick={() => prevCase && onSelectCase(prevCase.id)}>
                <ChevronLeft/>
              </IconAction>
              <Select
                label="切换用例"
                value={caseId}
                options={caseOptions.map((c, idx) => ({id: c.id, label: `${idx + 1}/${caseOptions.length} · ${c.title}`}))}
                onChange={next => onSelectCase(next as EvaluationCaseId)}
                className="mt-0 h-8 w-48 text-xs sm:w-60"
              />
              <IconAction label="下一题" className="size-8" disabled={!nextCase} onClick={() => nextCase && onSelectCase(nextCase.id)}>
                <ChevronRight/>
              </IconAction>
            </>
          )}
          {!hideClose && onClose && (
            <IconAction label="收起用例详情" className="size-8" onClick={onClose}><X/></IconAction>
          )}
        </div>
      </div>

      <div className="task-inspector-tabs mt-3 flex flex-wrap items-center justify-between gap-2">
        <SegmentedControl value={view} onValueChange={setView} options={options} label="用例详情" idPrefix={id}/>
        {batch.repeats > 1 && <SettingsSegment label="查看第几次运行" value={repetition}
          options={Array.from({length: batch.repeats}, (_, index) => ({value: String(index + 1), label: `第 ${index + 1} 次`}))}
          onChange={setRepetition}/>}
      </div>
    </header>

    <div key={view} id={`${id}-panel-${view}`} role="tabpanel" aria-labelledby={`${id}-${view}`} className="@container/detail min-h-0 flex-1 overflow-y-auto overscroll-contain bg-canvas/45 px-5 py-4">
      {view === 'evidence' && (
        <Verification batchId={batch.id} sides={pairs} onOpen={setModalTarget}/>
      )}
      {view === 'timing' && <TraceAndTiming key={`${caseId}:${repetition}`} sides={pairs} maxScore={maxScore}/>}
      {view === 'judge' && <JudgeView sides={pairs}/>}
      {view === 'review' && (
        <BlindReview
          key={`${batch.id}:${caseId}:${repetition}:${batch.revealed}`}
          batch={batch}
          caseId={caseId}
          repetition={run}
          sides={masked}
          onOpen={setModalTarget}
          onSubmitReview={(vote, note) => onSubmitReview(caseId, run, vote, note)}
          onReveal={onReveal}
        />
      )}
    </div>
    <FilePreviewDialog
      file={modalTarget?.file ?? null}
      source={modalTarget?.source ?? null}
      onClose={() => setModalTarget(null)}
      onDownload={item => void downloadSessionFile(item).catch(reason => toast.error(evaluationError(reason)))}
    />
  </>
}
