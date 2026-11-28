import '@/components/settings/usage-section.css'
import {CostValue} from '@/components/settings/usage-charts'
import {tokenLabel} from '@/components/settings/usage-format'
import type {EvaluationBatch, EvaluationOverview} from '@/lib/api/evaluation'
import {batchKpis, elapsed, groupStats} from '@/lib/evaluation-summary'

export function EvaluationOverviewCards({
  batch,
  catalog,
}: {
  batch: EvaluationBatch
  catalog: EvaluationOverview['catalog']
}) {
  const kpi = batchKpis(batch)
  const groups = groupStats(batch, catalog)

  const passSubParts = [
    kpi.passDelta != null ? `相对基线 ${kpi.passDelta > 0 ? `+${kpi.passDelta}` : kpi.passDelta} 项` : null,
    kpi.candFailed ? `未通过 ${kpi.candFailed}` : null,
    kpi.candError ? `异常 ${kpi.candError}` : null,
  ].filter(Boolean)

  const qualityValue = kpi.judgeAvg != null ? `${kpi.judgeAvg} / 5.0` : kpi.blind.total > 0 ? `盲评 ${kpi.blind.total} 项` : '—'
  const qualitySub = kpi.blind.total > 0
    ? (kpi.blind.revealed
      ? `新版胜 ${kpi.blind.candidateWins} · 平 ${kpi.blind.ties} · 旧版胜 ${kpi.blind.baselineWins}`
      : `已评 ${kpi.blind.total} 项（待揭盲）`)
    : '未启用 Judge 与盲评'

  const speedDeltaText = kpi.speedDeltaRatio != null
    ? `${kpi.speedDeltaRatio <= 0 ? '↓' : '↑'} ${Math.abs(Math.round(kpi.speedDeltaRatio * 100))}%`
    : null
  const speedSubParts = [
    speedDeltaText ? `相对基线 ${speedDeltaText}` : null,
    kpi.medianTtftMs != null ? `TTFT ${elapsed(kpi.medianTtftMs, 1)}` : null,
    kpi.medianTps != null ? `${kpi.medianTps} tok/s` : null,
  ].filter(Boolean)

  const cachePercent = kpi.cacheHitRate != null ? `${(kpi.cacheHitRate * 100).toFixed(1)}%` : '—'
  const costSubParts = [
    kpi.firstInputTokens != null ? `首轮输入 ${tokenLabel(kpi.firstInputTokens)}` : null,
    `缓存命中率 ${cachePercent}`,
  ].filter(Boolean)

  return <div className="usage-page mb-5">
    <div className="usage-kpis" aria-label="评测关键指标">
      <article className="usage-kpi">
        <div className="usage-kpi-label"><span>硬门禁通过率</span><span>{kpi.totalRuns}/{kpi.expectedRuns} 已测</span></div>
        <div className="usage-kpi-value">{kpi.candPassed}/{kpi.expectedRuns}</div>
        <div className="usage-kpi-sub">{passSubParts.join(' · ') || '全部当前版本用例'}</div>
      </article>
      <article className="usage-kpi">
        <div className="usage-kpi-label"><span>质量与盲评</span></div>
        <div className="usage-kpi-value">{qualityValue}</div>
        <div className="usage-kpi-sub">{qualitySub}</div>
      </article>
      <article className="usage-kpi">
        <div className="usage-kpi-label"><span>中位耗时与速度</span></div>
        <div className="usage-kpi-value">{kpi.medianMs != null ? elapsed(kpi.medianMs, 1) : '—'}</div>
        <div className="usage-kpi-sub">{speedSubParts.join(' · ') || '等待完成测速'}</div>
      </article>
      <article className="usage-kpi">
        <div className="usage-kpi-label"><span>上下文与缓存费用</span></div>
        <div className="usage-kpi-value is-mixed">
          {kpi.costAmounts ? <CostValue amounts={kpi.costAmounts} stacked/> : '未记录'}
        </div>
        <div className="usage-kpi-sub">{costSubParts.join(' · ')}</div>
      </article>
    </div>

    {groups.length > 0 && (
      <section className="usage-card" aria-label="分组通过率分布">
        <header>
          <h3>分组总览</h3>
          <div className="usage-legend">
            <span><span className="usage-dot bg-signal" aria-hidden/>通过</span>
            <span><span className="usage-dot bg-state-failed" aria-hidden/>未通过/异常</span>
          </div>
        </header>
        <dl className="usage-purposes">
          {groups.map(group => {
            const pct = group.total > 0 ? Math.round((group.passed / group.total) * 100) : 0
            return <div key={group.id}>
              <dt title={group.description} className="truncate">{group.title}</dt>
              <dd className="min-w-0">
                <span className="usage-purpose-track" aria-hidden>
                  <span style={{width: `${pct}%`, background: 'var(--signal)'}}/>
                </span>
              </dd>
              <dd className="tabular-nums text-muted-foreground">{group.passed}/{group.total}</dd>
              <dd className="tabular-nums">{group.total > 0 ? `${pct}%` : '—'}</dd>
            </div>
          })}
        </dl>
      </section>
    )}
  </div>
}
