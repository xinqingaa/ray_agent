import {useEffect, useMemo, useRef, useState, type KeyboardEvent} from 'react'
import {SettingsSegment} from '@/components/settings/settings-row'
import {Badge} from '@/components/ui/badge'
import {Select} from '@/components/ui/select'
import type {EvaluationBatch, EvaluationOverview} from '@/lib/api/evaluation'
import {batchKpis, batchScorecard, elapsed, versionLabels} from '@/lib/evaluation-summary'
import {cn} from '@/lib/utils'

type TrendMetric = 'score' | 'passRate' | 'medianMs' | 'cacheHitRate' | 'judgeAvg'

const metricOptions: {value: TrendMetric; label: string}[] = [
  {value: 'score', label: '综合得分'},
  {value: 'passRate', label: '通过率'},
  {value: 'medianMs', label: '中位耗时'},
  {value: 'cacheHitRate', label: '缓存命中'},
  {value: 'judgeAvg', label: 'Judge 均分'},
]

const shortDateFmt = new Intl.DateTimeFormat('zh-CN', {month: 'numeric', day: 'numeric'})

function metricValue(batch: EvaluationBatch, metric: TrendMetric, catalog?: EvaluationOverview['catalog']): number | null {
  if (metric === 'score') {
    const sc = batchScorecard(batch, catalog)
    return sc.maxPossible > 0 ? sc.normalized100 : null
  }
  const kpi = batchKpis(batch)
  if (metric === 'passRate') {
    return kpi.totalRuns > 0 ? Math.round((kpi.candPassed / kpi.totalRuns) * 1000) / 10 : null
  }
  if (metric === 'medianMs') {
    return kpi.medianMs != null ? Math.round((kpi.medianMs / 1000) * 10) / 10 : null
  }
  if (metric === 'cacheHitRate') {
    return kpi.cacheHitRate != null ? Math.round(kpi.cacheHitRate * 1000) / 10 : null
  }
  return kpi.judgeAvg
}

function formatMetric(value: number | null, metric: TrendMetric): string {
  if (value == null) return '—'
  if (metric === 'score') return `${value} / 100`
  if (metric === 'passRate' || metric === 'cacheHitRate') return `${value.toFixed(1)}%`
  if (metric === 'medianMs') return `${value.toFixed(1)} 秒`
  return `${value.toFixed(2)} / 5`
}

function axisBounds(values: (number | null)[], metric: TrendMetric): {min: number; max: number; ticks: number[]} {
  const valid = values.filter((v): v is number => v != null)
  if (metric === 'score' || metric === 'passRate' || metric === 'cacheHitRate') {
    return {min: 0, max: 100, ticks: [0, 25, 50, 75, 100]}
  }
  if (metric === 'judgeAvg') {
    return {min: 0, max: 5, ticks: [0, 1, 2, 3, 4, 5]}
  }
  const peak = valid.length ? Math.max(...valid) : 10
  const max = Math.max(4, Math.ceil(peak * 1.15))
  const step = Math.max(1, Math.ceil(max / 4))
  return {min: 0, max: step * 4, ticks: [0, step, step * 2, step * 3, step * 4]}
}

export function EvaluationTrends({
  batches,
  currentBatchId,
  onSelectBatch,
}: {
  batches: EvaluationBatch[]
  currentBatchId: string | null
  onSelectBatch: (id: string) => void
}) {
  const hostRef = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(520)
  const [modelFilter, setModelFilter] = useState<string>('all')
  const [metric, setMetric] = useState<TrendMetric>('score')
  const [focusIdx, setFocusIdx] = useState<number | null>(null)
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)

  const completed = useMemo(
    () => batches.filter(b => b.state === 'completed').slice().reverse(),
    [batches],
  )

  const models = useMemo(
    () => Array.from(new Set(completed.map(b => b.model))),
    [completed],
  )

  const series = useMemo(
    () => completed.filter(b => modelFilter === 'all' || b.model === modelFilter),
    [completed, modelFilter],
  )

  useEffect(() => {
    if (!hostRef.current) return
    const observer = new ResizeObserver(([entry]) => {
      setWidth(Math.max(280, Math.floor(entry.contentRect.width)))
    })
    observer.observe(hostRef.current)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    setFocusIdx(null)
    setHoverIdx(null)
  }, [modelFilter, metric, series.length])

  if (!completed.length) {
    return (
      <div className="rounded-xl border border-border/70 bg-muted/30 px-4 py-6 text-sm text-muted-foreground">
        暂无已完成的评测批次；完成至少一次评测后，这里会展示跨版本通过率、耗时、缓存命中与 Judge 均分趋势。
      </div>
    )
  }

  const values = series.map(b => metricValue(b, metric))
  const {min, max, ticks} = axisBounds(values, metric)
  const top = 16
  const base = 176
  const left = 52
  const right = width - 16
  const plotWidth = Math.max(60, right - left)
  const slot = plotWidth / Math.max(series.length, 1)
  const pointX = (idx: number) => (series.length === 1 ? left + plotWidth / 2 : left + slot * idx + slot / 2)
  const pointY = (val: number) => {
    const ratio = max > min ? (val - min) / (max - min) : 0
    return base - Math.min(1, Math.max(0, ratio)) * (base - top)
  }

  const linePath = values
    .map((v, idx) => (v == null ? null : {x: pointX(idx), y: pointY(v)}))
    .reduce<string>((acc, pt) => (pt == null ? acc : `${acc}${acc ? ' L' : 'M'}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`), '')

  const activeIdx = hoverIdx ?? focusIdx
  const activeBatch = activeIdx != null ? series[activeIdx] : series.find(b => b.id === currentBatchId) ?? series[series.length - 1]
  const activeVal = activeBatch ? metricValue(activeBatch, metric) : null

  const onChartKey = (e: KeyboardEvent) => {
    if (!series.length) return
    if (e.key === 'ArrowRight') {
      e.preventDefault()
      setFocusIdx(prev => (prev == null ? 0 : Math.min(series.length - 1, prev + 1)))
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault()
      setFocusIdx(prev => (prev == null ? series.length - 1 : Math.max(0, prev - 1)))
    } else if (e.key === 'Enter' && focusIdx != null && series[focusIdx]) {
      e.preventDefault()
      onSelectBatch(series[focusIdx].id)
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SettingsSegment label="趋势指标" value={metric} onChange={v => setMetric(v as TrendMetric)} options={metricOptions}/>
        <div className="flex items-center gap-2">
          <Select
            label="筛选模型"
            value={modelFilter}
            onChange={setModelFilter}
            className="mt-0 w-[190px] text-xs"
            options={[
              {id: 'all', label: `全部模型（${completed.length} 批）`},
              ...models.map(m => ({id: m, label: m})),
            ]}
          />
        </div>
      </div>

      <section className="rounded-xl border border-border/70 bg-card p-4">
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <p className="text-sm font-medium text-foreground">
              {metricOptions.find(o => o.value === metric)?.label}走势（最近 {series.length} 批已完成）
            </p>
            <p className="text-xs text-muted-foreground">点击折线节点可直接切换到对应历史批次详情</p>
          </div>
          {activeBatch && (
            <div className="flex items-center gap-2 text-xs tabular-nums">
              <Badge variant="outline">{versionLabels(activeBatch).candidate}</Badge>
              <span className="text-muted-foreground">{activeBatch.name || shortDateFmt.format(new Date(activeBatch.created_at))}</span>
              <span className="font-semibold text-foreground">{formatMetric(activeVal, metric)}</span>
            </div>
          )}
        </div>

        <div
          ref={hostRef}
          tabIndex={0}
          onKeyDown={onChartKey}
          aria-label="跨版本趋势图"
          className="outline-none focus-visible:ring-2 focus-visible:ring-ring/50 rounded-md"
        >
          <svg width={width} height={212} className="block w-full overflow-visible">
            {ticks.map(tick => {
              const y = pointY(tick)
              const label = metric === 'medianMs' ? `${tick}s` : metric === 'judgeAvg' ? `${tick}` : `${tick}%`
              return (
                <g key={tick}>
                  <line x1={left} y1={y} x2={right} y2={y} stroke="var(--border)" strokeDasharray="3 3" strokeOpacity={0.7}/>
                  <text x={left - 8} y={y + 3} textAnchor="end" fontSize={10} fill="var(--muted-foreground)" className="tabular-nums">
                    {label}
                  </text>
                </g>
              )
            })}

            {linePath && (
              <path
                d={linePath}
                fill="none"
                stroke="var(--signal)"
                strokeWidth={2}
                strokeLinejoin="round"
                strokeLinecap="round"
              />
            )}

            {series.map((item, idx) => {
              const x = pointX(idx)
              const v = values[idx]
              const ver = versionLabels(item).candidate
              const showTickLabel = series.length <= 10 || idx === 0 || idx === series.length - 1 || idx % Math.ceil(series.length / 8) === 0
              const selected = item.id === currentBatchId
              const highlighted = activeIdx === idx || selected
              return (
                <g key={item.id}>
                  {v != null && (
                    <g
                      className="cursor-pointer"
                      onMouseEnter={() => setHoverIdx(idx)}
                      onMouseLeave={() => setHoverIdx(null)}
                      onClick={() => onSelectBatch(item.id)}
                    >
                      <circle cx={x} cy={pointY(v)} r={12} fill="transparent"/>
                      {highlighted && (
                        <circle cx={x} cy={pointY(v)} r={7} fill="var(--signal)" fillOpacity={0.18}/>
                      )}
                      <circle
                        cx={x}
                        cy={pointY(v)}
                        r={highlighted ? 4.5 : 3.5}
                        fill={selected ? 'var(--foreground)' : 'var(--signal)'}
                        stroke="var(--card)"
                        strokeWidth={1.5}
                      />
                    </g>
                  )}
                  {showTickLabel && (
                    <text x={x} y={base + 18} textAnchor="middle" fontSize={10} fill="var(--muted-foreground)" className="tabular-nums">
                      {ver.length > 10 ? `${ver.slice(0, 9)}…` : ver}
                    </text>
                  )}
                </g>
              )
            })}
          </svg>
        </div>
      </section>

      <div className="overflow-x-auto rounded-xl border border-border/70">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-border/70 bg-muted/40 text-muted-foreground">
            <tr>
              <th className="px-3 py-2 font-medium">版本</th>
              <th className="px-3 py-2 font-medium">批次</th>
              <th className="px-3 py-2 font-medium">模型</th>
              <th className="px-3 py-2 font-medium text-right">得分</th>
              <th className="px-3 py-2 font-medium text-right">通过率</th>
              <th className="px-3 py-2 font-medium text-right">中位耗时</th>
              <th className="px-3 py-2 font-medium text-right">缓存命中</th>
              <th className="px-3 py-2 font-medium text-right">Judge</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/60">
            {series.slice().reverse().map(item => {
              const kpi = batchKpis(item)
              const sc = batchScorecard(item)
              const passText = kpi.totalRuns > 0 ? `${kpi.candPassed}/${kpi.totalRuns} (${Math.round((kpi.candPassed / kpi.totalRuns) * 100)}%)` : '—'
              const cacheText = kpi.cacheHitRate != null ? `${(kpi.cacheHitRate * 100).toFixed(1)}%` : '—'
              const isCurrent = item.id === currentBatchId
              return (
                <tr
                  key={item.id}
                  onClick={() => onSelectBatch(item.id)}
                  className={cn(
                    'cursor-pointer transition-colors hover:bg-muted/40',
                    isCurrent && 'bg-muted/60 font-medium',
                  )}
                >
                  <td className="px-3 py-2 tabular-nums">
                    <Badge variant={isCurrent ? 'default' : 'outline'} className="font-mono text-[11px]">
                      {versionLabels(item).candidate}
                    </Badge>
                  </td>
                  <td className="px-3 py-2 text-foreground">
                    {item.name || shortDateFmt.format(new Date(item.created_at))}
                    {item.pinned_baseline && <span className="ml-1.5 text-[10px] text-signal">★ 基线</span>}
                  </td>
                  <td className="px-3 py-2 text-muted-foreground">{item.model}</td>
                  <td className="px-3 py-2 text-right font-medium tabular-nums text-foreground">{sc.earned}/{sc.maxPossible}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{passText}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{elapsed(kpi.medianMs, 1)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{cacheText}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{kpi.judgeAvg != null ? `${kpi.judgeAvg.toFixed(2)}/5` : '—'}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}
