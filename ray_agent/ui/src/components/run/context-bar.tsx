import {cn} from '@/lib/utils'
import {formatTokens} from '@/components/run/format'

const STATUS_LABELS: Record<string, string> = {
  running: '运行中', waiting: '等待中', completed: '已完成', failed: '失败',
  cancelled: '已停止', interrupted: '已中断', calling: '执行中', called: '已返回',
  started: '开始', stopping: '停止中', pending: '待处理', denied: '已拒绝',
  expired: '已失效', approved: '已批准', success: '成功', error: '错误',
  preparing: '准备中', ready: '已就绪', cleaning: '清理中',
}

export function statusLabel(status: string): string {
  return STATUS_LABELS[status] ?? status
}

export function StatusTag({status}: {status: string}) {
  const tone = ['failed', 'error'].includes(status) ? 'text-state-failed bg-state-failed-soft'
    : ['completed', 'success', 'approved'].includes(status) ? 'text-state-success bg-state-success-soft'
    : ['running', 'calling', 'started'].includes(status) ? 'text-state-running bg-state-running-soft'
    : ['waiting', 'pending'].includes(status) ? 'text-state-waiting bg-state-waiting-soft'
    : status === 'interrupted' ? 'text-state-interrupted bg-state-interrupted-soft' : 'text-muted-foreground bg-muted'
  return <span title={status} className={cn('inline-flex shrink-0 items-center rounded-sm px-1.5 py-0.5 text-xs font-medium', tone)}>{statusLabel(status)}</span>
}

export type ContextBreakdown = {
  system: number
  tools: number
  history: number
  toolResults: number
}

const CONTEXT_BAR = [
  {key: 'system', label: '系统提示', className: 'bg-signal'},
  {key: 'tools', label: '工具定义', className: 'bg-signal/65'},
  {key: 'history', label: '历史', className: 'bg-foreground/40'},
  {key: 'toolResults', label: '工具结果', className: 'bg-state-waiting'},
] as const

export function ContextBar({estimate}: {estimate: ContextBreakdown | null | undefined}) {
  if (!estimate) return <p className="text-xs text-faint">这一轮没有上下文构成</p>
  const parts = CONTEXT_BAR.map((item) => ({...item, value: estimate[item.key] ?? 0}))
  const total = parts.reduce((sum, item) => sum + item.value, 0)
  if (total <= 0) return <p className="text-xs text-faint">上下文构成为 0</p>
  return (
    <div>
      <div className="flex h-2 overflow-hidden rounded-sm" aria-hidden>
        {parts.map((item) => (
          <span key={item.key} className={item.className} style={{width: `${(item.value / total) * 100}%`}}/>
        ))}
      </div>
      <p className="sr-only">
        {parts.map((item) => `${item.label} ${item.value}`).join('，')}
      </p>
      <ul className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs tabular-nums text-muted-foreground">
        {parts.map((item) => (
          <li key={item.key}>
            <span className={cn('mr-1 inline-block size-1.5 rounded-sm align-middle', item.className)} aria-hidden/>
            {item.label} {formatTokens(item.value)}
          </li>
        ))}
      </ul>
    </div>
  )
}
