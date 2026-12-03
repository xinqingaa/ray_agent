import {useEffect, useId, useMemo, useRef, useState, type KeyboardEvent} from 'react'
import {CostValue} from '@/components/settings/usage-charts'
import {tokenLabel} from '@/components/settings/usage-format'
import {SettingsSegment} from '@/components/settings/settings-row'
import type {EvaluationBatch, EvaluationCaseId, EvaluationGroupId, EvaluationOverview} from '@/lib/api/evaluation'
import {batchScorecard, caseScore, elapsed, type CaseFailureKind} from '@/lib/evaluation-summary'
import {cn} from '@/lib/utils'

type StageSummary = ReturnType<typeof batchScorecard>['stages'][number]
type HotspotScope = 'stages' | 'cases'
type HotspotMetric = 'elapsed' | 'tokens' | 'cost'

const STAGE_COLORS = [
  'var(--chart-1)',
  'var(--chart-2)',
  'var(--chart-3)',
  'var(--chart-4)',
  'var(--chart-5)',
]

function roundedTopBar(x: number, y: number, w: number, h: number) {
  if (h <= 0) return ''
  const r = Math.min(5, w / 2, h)
  return `M${x},${y + h} V${y + r} Q${x},${y} ${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${y + h} Z`
}

function shortStageLabel(title: string) {
  return title.replace(/与.*$/, '').replace(/^自由 vs 预设/, '预设').slice(0, 4)
}

function listKeyMove(event: KeyboardEvent, active: number | null, length: number, vertical = false) {
  const prevKey = vertical ? 'ArrowUp' : 'ArrowLeft'
  const nextKey = vertical ? 'ArrowDown' : 'ArrowRight'
  if (event.key !== prevKey && event.key !== nextKey) return null
  if (!length) return null
  event.preventDefault()
  const delta = event.key === nextKey ? 1 : -1
  return active == null ? 0 : Math.min(length - 1, Math.max(0, active + delta))
}

export function ScoreRing({
  earned,
  maxPossible,
  normalized100,
  size = 92,
}: {
  earned: number
  maxPossible: number
  normalized100: number
  size?: number
}) {
  const stroke = 8
  const radius = (size - stroke) / 2
  const circumference = 2 * Math.PI * radius
  const ratio = maxPossible > 0 ? Math.min(1, Math.max(0, earned / maxPossible)) : 0
  const dashOffset = circumference * (1 - ratio)
  const tone = normalized100 >= 85
    ? 'var(--state-success)'
    : normalized100 >= 65
      ? 'var(--signal)'
      : normalized100 >= 40
        ? 'var(--state-waiting)'
        : 'var(--state-failed)'

  return (
    <div className="relative inline-flex shrink-0 items-center justify-center" style={{width: size, height: size}}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90" aria-hidden>
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="var(--muted)"
          strokeWidth={stroke}
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke={tone}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          className="transition-[stroke-dashoffset] duration-300"
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center tabular-nums">
        <span className="text-xl font-semibold leading-none tracking-tight text-foreground">{earned}</span>
        <span className="mt-0.5 text-[10.5px] text-muted-foreground">/ {maxPossible} 分</span>
      </div>
    </div>
  )
}

export type OutcomeBucketFilter = 'all' | 'passed' | 'failed' | 'errors'

export function OutcomeBreakdownBar({
  batch,
  catalog,
  onSelectFilter,
}: {
  batch: EvaluationBatch
  catalog: EvaluationOverview['catalog']
  onSelectFilter: (filter: OutcomeBucketFilter) => void
}) {
  const counts = useMemo(() => {
    const map: Record<CaseFailureKind | 'upstream_blocked', number> = {
      passed: 0,
      partial: 0,
      failed: 0,
      waiting: 0,
      upstream_blocked: 0,
      env_error: 0,
      pending: 0,
    }
    for (const cid of batch.cases) {
      const score = caseScore(batch, cid, catalog)
      if (score.isUpstreamBlocked) map.upstream_blocked += 1
      else map[score.kind] += 1
    }
    return map
  }, [batch, catalog])

  const total = Math.max(batch.cases.length, 1)
  interface BreakdownSegment {
    key: keyof typeof counts
    label: string
    count: number
    filter: OutcomeBucketFilter
    colorVar: string
    pillCls: string
  }
  const rawSegments: BreakdownSegment[] = [
    {key: 'passed', label: '全部达标', count: counts.passed, filter: 'passed', colorVar: 'var(--state-success)', pillCls: 'text-state-success'},
    {key: 'partial', label: '部分达标', count: counts.partial, filter: 'failed', colorVar: 'var(--state-waiting)', pillCls: 'text-state-waiting'},
    {key: 'waiting', label: '等待提问', count: counts.waiting, filter: 'failed', colorVar: 'var(--chart-3)', pillCls: 'text-state-waiting'},
    {key: 'failed', label: '未达标', count: counts.failed, filter: 'failed', colorVar: 'var(--state-failed)', pillCls: 'text-state-failed'},
    {key: 'upstream_blocked', label: '上游风控拦截', count: counts.upstream_blocked, filter: 'errors', colorVar: 'var(--chart-4)', pillCls: 'text-state-waiting'},
    {key: 'env_error', label: '环境/接口异常', count: counts.env_error, filter: 'errors', colorVar: 'var(--chart-5)', pillCls: 'text-state-failed'},
    {key: 'pending', label: '排队中', count: counts.pending, filter: 'all', colorVar: 'var(--muted)', pillCls: 'text-muted-foreground'},
  ]
  const segments = rawSegments.filter(seg => seg.count > 0)

  return (
    <div className="space-y-2 border-t border-border/55 pt-3">
      <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-muted/80" role="group" aria-label="结果结构分布">
        {segments.map(seg => (
          <button
            key={seg.key}
            type="button"
            title={`${seg.label}：${seg.count} 题（点击筛选查看）`}
            onClick={() => onSelectFilter(seg.filter)}
            className="h-full transition-opacity hover:opacity-85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            style={{
              width: `${(seg.count / total) * 100}%`,
              backgroundColor: seg.colorVar,
            }}
            aria-label={`${seg.label} ${seg.count} 题`}
          />
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs tabular-nums">
        {segments.map(seg => (
          <button
            key={seg.key}
            type="button"
            onClick={() => onSelectFilter(seg.filter)}
            className="inline-flex items-center gap-1.5 rounded px-1 py-0.5 text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="size-2 shrink-0 rounded-full" style={{backgroundColor: seg.colorVar}} aria-hidden/>
            <span>{seg.label}</span>
            <strong className={cn('font-semibold', seg.pillCls)}>{seg.count}</strong>
          </button>
        ))}
      </div>
    </div>
  )
}

export function StageScoreBarChart({
  stages,
  hasBaseline,
  onDrillStage,
}: {
  stages: StageSummary[]
  hasBaseline: boolean
  onDrillStage: (stageId: EvaluationGroupId) => void
}) {
  const uid = useId()
  const hostRef = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(400)
  const [hover, setHover] = useState<number | null>(null)
  const [focus, setFocus] = useState<number | null>(null)
  const activeIdx = hover ?? focus
  const activeStage = activeIdx != null ? stages[activeIdx] : null

  useEffect(() => {
    if (!hostRef.current) return
    const observer = new ResizeObserver(([entry]) => {
      setWidth(Math.max(260, Math.floor(entry.contentRect.width)))
    })
    observer.observe(hostRef.current)
    return () => observer.disconnect()
  }, [])

  const left = 38
  const right = width - 10
  const top = 24
  const base = 152
  const height = 194
  const plotW = Math.max(80, right - left)
  const slot = plotW / Math.max(stages.length, 1)
  const totalMax = Math.max(1, stages.reduce((sum, s) => sum + Math.max(0, s.maxPossible), 0))
  const axisMax = Math.max(10, ...stages.map(s => s.maxPossible))
  const ticks = axisMax === 30
    ? [0, 10, 20, 30]
    : axisMax % 3 === 0
      ? [0, axisMax / 3, (2 * axisMax) / 3, axisMax]
      : [0, Math.round(axisMax / 2), axisMax]
  const yOf = (pts: number) => base - (Math.min(axisMax, Math.max(0, pts)) / axisMax) * (base - top)

  const renderSlotColumn = ({
    clipId,
    x,
    w,
    maxPts,
    earnedPts,
    fill,
    fillOpacity,
  }: {
    clipId: string
    x: number
    w: number
    maxPts: number
    earnedPts: number
    fill: string
    fillOpacity: number
  }) => {
    const slotY = yOf(maxPts)
    const slotH = Math.max(4, base - slotY)
    const slotPath = roundedTopBar(x, slotY, w, slotH)
    const earnedH = earnedPts > 0 ? Math.min(slotH, Math.max(3, base - yOf(earnedPts))) : 0
    return (
      <>
        <defs>
          <clipPath id={clipId}>
            <path d={slotPath}/>
          </clipPath>
        </defs>
        <path
          d={slotPath}
          fill="var(--muted)"
          fillOpacity={0.72}
          stroke="var(--border)"
          strokeWidth={1}
        />
        {earnedH > 0 && (
          <rect
            x={x}
            y={base - earnedH}
            width={w}
            height={earnedH}
            fill={fill}
            fillOpacity={fillOpacity}
            clipPath={`url(#${clipId})`}
          />
        )}
      </>
    )
  }

  return (
    <section className="rounded-xl border border-border/75 bg-card p-4" aria-label="各阶段得分与分值占比">
      <header className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-xs font-semibold text-foreground">各阶段得分与分值占比</h3>
          <p className="text-[11px] text-muted-foreground">槽位高度为阶段满分占比（共 {totalMax} 分），彩色填充为实得分数 · 点击下钻</p>
        </div>
        {activeStage ? (
          <span className="text-[11px] tabular-nums text-foreground">
            {activeStage.title}：{activeStage.earned}/{activeStage.maxPossible} 分（占总分 {Math.round((activeStage.maxPossible / totalMax) * 100)}%
            {hasBaseline ? ` · 基准 ${activeStage.baselineEarned} 分` : ''} · {activeStage.passedCount}/{activeStage.caseIds.length} 通过）
          </span>
        ) : hasBaseline ? (
          <span className="flex items-center gap-2 text-[11px] text-muted-foreground">
            <span className="inline-flex items-center gap-1"><span className="size-2 rounded-xs bg-muted-foreground/55" aria-hidden/>基准</span>
            <span className="inline-flex items-center gap-1"><span className="size-2 rounded-xs bg-[var(--chart-1)]" aria-hidden/>当前</span>
            <span className="inline-flex items-center gap-1"><span className="size-2 rounded-xs border border-border bg-muted" aria-hidden/>满分槽位</span>
          </span>
        ) : (
          <span className="flex items-center gap-2 text-[11px] text-muted-foreground">
            <span className="inline-flex items-center gap-1"><span className="size-2 rounded-xs bg-[var(--chart-1)]" aria-hidden/>实得</span>
            <span className="inline-flex items-center gap-1"><span className="size-2 rounded-xs border border-border bg-muted" aria-hidden/>阶段满分槽位</span>
          </span>
        )}
      </header>

      <div ref={hostRef} className="w-full">
        <svg
          width={width}
          height={height}
          role="img"
          aria-label="5 个能力阶段分值槽位与得分柱状图"
          tabIndex={0}
          className="block w-full select-none outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onKeyDown={e => {
            const next = listKeyMove(e, focus, stages.length)
            if (next != null) setFocus(next)
            else if (e.key === 'Enter' && focus != null && stages[focus]) {
              onDrillStage(stages[focus].id)
            }
          }}
          onMouseLeave={() => setHover(null)}
        >
          {ticks.map(t => {
            const y = yOf(t)
            return (
              <g key={t}>
                <line x1={left} y1={y} x2={right} y2={y} stroke="var(--border)" strokeDasharray={t === 0 ? undefined : '2 3'} opacity={t === 0 ? 0.9 : 0.6}/>
                <text x={left - 6} y={y + 3} textAnchor="end" fontSize={10} fill="var(--muted-foreground)" className="tabular-nums">
                  {t}分
                </text>
              </g>
            )
          })}

          {stages.map((stage, idx) => {
            const pct = stage.maxPossible > 0 ? Math.round((stage.earned / stage.maxPossible) * 100) : 0
            const weightPct = Math.round((stage.maxPossible / totalMax) * 100)
            const cx = left + slot * (idx + 0.5)
            const singleW = Math.min(36, slot * 0.48)
            const pairW = Math.min(20, slot * 0.3)
            const isActive = activeIdx === idx
            const barColor = stage.errorCount > 0 ? 'var(--state-failed)' : STAGE_COLORS[idx % STAGE_COLORS.length]
            const slotTopY = yOf(stage.maxPossible)

            return (
              <g
                key={stage.id}
                className="cursor-pointer"
                onMouseEnter={() => setHover(idx)}
                onClick={() => onDrillStage(stage.id)}
              >
                <rect x={left + slot * idx} y={top - 12} width={slot} height={base - top + 48} fill="transparent"/>
                {isActive && (
                  <rect
                    x={left + slot * idx + 3}
                    y={top - 6}
                    width={Math.max(4, slot - 6)}
                    height={base - top + 10}
                    rx={6}
                    fill="var(--muted)"
                    opacity={0.35}
                  />
                )}
                {hasBaseline ? (
                  <>
                    {renderSlotColumn({
                      clipId: `${uid}-base-${stage.id}`,
                      x: cx - pairW - 2,
                      w: pairW,
                      maxPts: stage.maxPossible,
                      earnedPts: stage.baselineEarned,
                      fill: 'var(--muted-foreground)',
                      fillOpacity: 0.52,
                    })}
                    {renderSlotColumn({
                      clipId: `${uid}-curr-${stage.id}`,
                      x: cx + 2,
                      w: pairW,
                      maxPts: stage.maxPossible,
                      earnedPts: stage.earned,
                      fill: barColor,
                      fillOpacity: isActive ? 1 : 0.9,
                    })}
                    <text x={cx + 2 + pairW / 2} y={Math.max(12, slotTopY - 5)} textAnchor="middle" fontSize={10} fontWeight={700} fill="var(--foreground)" className="tabular-nums">
                      {stage.earned}/{stage.maxPossible}
                    </text>
                  </>
                ) : (
                  <>
                    {renderSlotColumn({
                      clipId: `${uid}-curr-${stage.id}`,
                      x: cx - singleW / 2,
                      w: singleW,
                      maxPts: stage.maxPossible,
                      earnedPts: stage.earned,
                      fill: barColor,
                      fillOpacity: isActive ? 1 : 0.9,
                    })}
                    <text x={cx} y={Math.max(12, slotTopY - 5)} textAnchor="middle" fontSize={10.5} fontWeight={700} fill="var(--foreground)" className="tabular-nums">
                      {stage.earned}/{stage.maxPossible}
                    </text>
                  </>
                )}
                <text x={cx} y={base + 15} textAnchor="middle" fontSize={11} fill={isActive ? 'var(--foreground)' : 'var(--muted-foreground)'} fontWeight={isActive ? 700 : 500}>
                  {shortStageLabel(stage.title)}
                </text>
                <text x={cx} y={base + 28} textAnchor="middle" fontSize={9.5} fill="var(--muted-foreground)" className="tabular-nums">
                  占{weightPct}% · 得{pct}%
                </text>
              </g>
            )
          })}
        </svg>
      </div>
    </section>
  )
}

function metricCostNanos(amounts: {usd: number | null; cny: number | null} | null | undefined) {
  if (!amounts) return 0
  return (amounts.usd ?? 0) + (amounts.cny ?? 0)
}

export function HotspotBarChart({
  batch,
  catalog,
  stages,
  onDrillStage,
  onDrillCase,
}: {
  batch: EvaluationBatch
  catalog: EvaluationOverview['catalog']
  stages: StageSummary[]
  onDrillStage: (stageId: EvaluationGroupId, sort: HotspotMetric) => void
  onDrillCase: (caseId: EvaluationCaseId) => void
}) {
  const [scope, setScope] = useState<HotspotScope>('stages')
  const [metric, setMetric] = useState<HotspotMetric>('elapsed')

  const rows = useMemo(() => {
    if (scope === 'stages') {
      return stages.map((stage, idx) => {
        const value = metric === 'elapsed'
          ? (stage.elapsedMs ?? 0)
          : metric === 'tokens'
            ? (stage.inputTokens ?? 0)
            : metricCostNanos(stage.costAmounts)
        return {
          key: stage.id,
          label: `${idx + 1}. ${shortStageLabel(stage.title)}`,
          sub: `${stage.modelRequests ?? 0} 次请求`,
          value,
          costAmounts: stage.costAmounts,
          color: STAGE_COLORS[idx % STAGE_COLORS.length],
          onClick: () => onDrillStage(stage.id, metric),
        }
      })
    }

    const caseEntries = batch.cases.map(caseId => {
      const meta = catalog.cases.find(item => item.id === caseId)
      const score = caseScore(batch, caseId, catalog)
      const value = metric === 'elapsed'
        ? (score.usage.elapsedMs ?? 0)
        : metric === 'tokens'
          ? (score.usage.inputTokens ?? 0)
          : metricCostNanos(score.usage.costAmounts)
      return {
        key: caseId,
        label: meta?.id ?? caseId,
        sub: meta?.title ?? caseId,
        value,
        costAmounts: score.usage.costAmounts,
        color: score.kind === 'passed' ? 'var(--chart-1)' : 'var(--state-waiting)',
        onClick: () => onDrillCase(caseId),
      }
    })
    return caseEntries.sort((a, b) => b.value - a.value).slice(0, 5)
  }, [batch, catalog, metric, onDrillCase, onDrillStage, scope, stages])

  const maxVal = Math.max(1, ...rows.map(r => r.value))

  return (
    <section className="rounded-xl border border-border/75 bg-card p-4" aria-label="消耗热点分布">
      <header className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-xs font-semibold text-foreground">消耗热点排行</h3>
          <p className="text-[11px] text-muted-foreground">
            {scope === 'stages' ? '点击阶段进入对应排序清单' : '点击单题直达完整档案'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <SettingsSegment
            label="统计粒度"
            value={scope}
            onChange={v => setScope(v as HotspotScope)}
            options={[
              {value: 'stages', label: '按阶段'},
              {value: 'cases', label: 'Top 5 用例'},
            ]}
          />
          <SettingsSegment
            label="排序指标"
            value={metric}
            onChange={v => setMetric(v as HotspotMetric)}
            options={[
              {value: 'elapsed', label: '耗时'},
              {value: 'tokens', label: 'Token'},
              {value: 'cost', label: '费用'},
            ]}
          />
        </div>
      </header>

      <div className="space-y-2">
        {rows.map(row => {
          const pct = row.value > 0 ? Math.max(4, Math.round((row.value / maxVal) * 100)) : 0
          return (
            <button
              key={row.key}
              type="button"
              onClick={row.onClick}
              title={row.sub}
              className="group/bar block w-full rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-muted/55 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <div className="mb-1 flex items-center justify-between gap-2 text-xs tabular-nums">
                <span className="min-w-0 truncate font-medium text-foreground group-hover/bar:text-signal">
                  {row.label}
                </span>
                <span className="shrink-0 text-muted-foreground">
                  {metric === 'elapsed'
                    ? (row.value > 0 ? elapsed(row.value, 1) : '—')
                    : metric === 'tokens'
                      ? (row.value > 0 ? tokenLabel(row.value) : '—')
                      : row.costAmounts
                        ? <CostValue amounts={row.costAmounts}/>
                        : '—'}
                </span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-muted/80" aria-hidden>
                <div
                  className="h-full rounded-full transition-[width]"
                  style={{width: `${pct}%`, backgroundColor: row.color}}
                />
              </div>
            </button>
          )
        })}
      </div>
    </section>
  )
}
