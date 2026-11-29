import {useMemo, useState} from 'react'
import {AlertCircle, Check, Clock3, Loader2, MoreHorizontal, Pencil, Pin, PinOff, Repeat2, Trash2} from '@/components/ui/icons'
import {Button} from '@/components/ui/button'
import {ContextMenuSurface} from '@/components/ui/context-menu'
import {DangerConfirmDialog} from '@/components/ui/danger-confirm-dialog'
import {Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle} from '@/components/ui/dialog'
import {DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger} from '@/components/ui/dropdown-menu'
import {Input} from '@/components/ui/input'
import {Select} from '@/components/ui/select'
import {Sidebar, SidebarContent, SidebarHeader, useSidebar} from '@/components/ui/sidebar'
import {Textarea} from '@/components/ui/textarea'
import {Tooltip, TooltipContent, TooltipTrigger} from '@/components/ui/tooltip'
import type {EvaluationBatch, EvaluationOverview, EvaluationPatch} from '@/lib/api/evaluation'
import {menuItem, type MenuEntry} from '@/lib/context-menu-policy'
import {batchKpis, batchScorecard, batchSidebarDisplay, evaluationStates} from '@/lib/evaluation-summary'
import {cn} from '@/lib/utils'

function BatchStateIcon({state}: {state: EvaluationBatch['state']}) {
  if (state === 'running') return <Loader2 className="size-3.5 shrink-0 text-signal motion-safe:animate-spin" aria-hidden/>
  if (state === 'completed') return <Check className="size-3.5 shrink-0 text-state-success" aria-hidden/>
  if (state === 'failed' || state === 'interrupted') return <AlertCircle className="size-3.5 shrink-0 text-state-failed" aria-hidden/>
  return <Clock3 className="size-3.5 shrink-0 text-muted-foreground" aria-hidden/>
}

function BatchMetaDialog({
  batch,
  onClose,
  onSave,
}: {
  batch: EvaluationBatch | null
  onClose: () => void
  onSave: (id: string, patch: EvaluationPatch) => Promise<void>
}) {
  const [name, setName] = useState(batch?.name ?? '')
  const [notes, setNotes] = useState(batch?.notes ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  return <Dialog open={Boolean(batch)} onOpenChange={open => {if (!open && !busy) onClose()}}>
    <DialogContent className="sm:max-w-md" showCloseButton={!busy}>
      <DialogHeader>
        <DialogTitle>编辑批次名称与备注</DialogTitle>
        <DialogDescription>为关键基线或实验批次命名，方便在历史对照中快速识别。</DialogDescription>
      </DialogHeader>
      <form className="space-y-3" onSubmit={event => {
        event.preventDefault()
        if (!batch || busy) return
        setBusy(true)
        setError(null)
        void onSave(batch.id, {name, notes}).then(() => onClose()).catch(reason => {
          setError(reason instanceof Error ? reason.message : '保存失败')
        }).finally(() => setBusy(false))
      }}>
        <div className="space-y-1.5">
          <label htmlFor="eval-batch-name" className="text-xs font-medium text-muted-foreground">批次名称</label>
          <Input id="eval-batch-name" maxLength={80} placeholder="例如：KV-Cache 修复后基线" value={name} onChange={e => setName(e.target.value)} disabled={busy}/>
        </div>
        <div className="space-y-1.5">
          <label htmlFor="eval-batch-notes" className="text-xs font-medium text-muted-foreground">备注</label>
          <Textarea id="eval-batch-notes" maxLength={500} rows={3} placeholder="记录本次变更背景或配置说明" value={notes} onChange={e => setNotes(e.target.value)} disabled={busy}/>
        </div>
        {error && <p role="alert" className="text-xs text-state-failed">{error}</p>}
        <DialogFooter>
          <DialogClose asChild><Button type="button" size="sm" variant="ghost" disabled={busy}>取消</Button></DialogClose>
          <Button type="submit" size="sm" disabled={busy}>{busy ? '保存中…' : '保存'}</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
}

export function EvaluationSidebar({
  overview,
  selectedId,
  running,
  shortDate,
  onSelect,
  onPatch,
  onDelete,
  onRerunFailed,
  onClearWorktrees,
}: {
  overview: EvaluationOverview | null
  selectedId: string
  running: boolean
  shortDate: (batch: EvaluationBatch) => string
  onSelect: (id: string) => void
  onPatch: (id: string, patch: EvaluationPatch) => Promise<void>
  onDelete: (id: string) => Promise<void>
  onRerunFailed: (id: string) => Promise<void>
  onClearWorktrees: () => Promise<void>
}) {
  const {setOpenMobile} = useSidebar()
  const [modelFilter, setModelFilter] = useState('')
  const [pinnedOnly, setPinnedOnly] = useState(false)
  const [editing, setEditing] = useState<EvaluationBatch | null>(null)
  const [deleting, setDeleting] = useState<EvaluationBatch | null>(null)
  const [clearingWorktrees, setClearingWorktrees] = useState(false)

  const batches = useMemo(() => overview?.batches ?? [], [overview])
  const models = useMemo(() => Array.from(new Set(batches.map(b => b.model))).sort(), [batches])
  const filtered = useMemo(() => batches.filter(item =>
    (!modelFilter || item.model === modelFilter) && (!pinnedOnly || item.pinned_baseline)
  ), [batches, modelFilter, pinnedOnly])

  const pinned = filtered.filter(item => item.pinned_baseline)
  const history = filtered.filter(item => !item.pinned_baseline)
  const worktrees = overview?.catalog.worktree_cache ?? []

  function menuEntries(batch: EvaluationBatch): MenuEntry[] {
    const hasFailed = batch.results?.some(r => r.side === 'candidate' && r.outcome !== 'passed')
    return [
      menuItem(batch.pinned_baseline ? '取消命名基线' : '设为命名基线', batch.pinned_baseline ? PinOff : Pin, () => {
        void onPatch(batch.id, {pinned_baseline: !batch.pinned_baseline})
      }),
      menuItem('重命名与备注', Pencil, () => setEditing(batch)),
      ...(hasFailed && batch.state !== 'running' && !running ? [menuItem('重跑失败项', Repeat2, () => {
        void onRerunFailed(batch.id)
      })] : []),
      ...(batch.state !== 'running' ? [menuItem('删除批次', Trash2, () => setDeleting(batch), {destructive: true})] : []),
    ]
  }

  function renderRow(batch: EvaluationBatch) {
    const active = batch.id === selectedId
    const display = batchSidebarDisplay(batch)
    const kpi = batchKpis(batch)
    const scorecard = batchScorecard(batch, overview?.catalog)
    const hasFailed = batch.results?.some(r => r.side === 'candidate' && r.outcome !== 'passed')

    return <ContextMenuSurface key={batch.id} items={menuEntries(batch)}>
      <div className={cn(
        'group/batch relative flex items-start gap-2 rounded-lg px-2.5 py-2 transition-colors',
        active ? 'bg-signal-soft/75 text-foreground' : 'hover:bg-muted/70 text-foreground/90',
      )}>
        <Tooltip delayDuration={250}>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={() => {onSelect(batch.id); setOpenMobile(false)}}
              aria-current={active ? 'true' : undefined}
              className="absolute inset-0 z-0 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring"
              aria-label={`查看评测 ${display.primaryTitle}`}
            />
          </TooltipTrigger>
          <TooltipContent side="right" className="max-w-xs space-y-1 text-left">
            <p className="font-medium text-foreground">{display.primaryTitle}</p>
            <p className="text-[11px] text-muted-foreground">模型：{display.modelFullLabel}</p>
            {batch.judge_model && <p className="text-[11px] text-muted-foreground">裁判：{batch.judge_model}</p>}
            <p className="text-[11px] tabular-nums text-muted-foreground">
              版本：{display.versionFullLabel}{display.traceHint ? ` (${display.traceHint})` : ''}
            </p>
            <p className="text-[11px] tabular-nums text-muted-foreground">
              得分：{scorecard.earned}/{scorecard.maxPossible} 分 · 通过 {kpi.candPassed}/{kpi.expectedRuns} · {evaluationStates[batch.state]}
            </p>
            {batch.state === 'running' && batch.live && (
              <p className="text-[11px] text-signal">
                当前：{batch.live.case_id ? `${batch.live.case_id} · ` : ''}{batch.live.current_action || batch.live.phase_label}
              </p>
            )}
            {batch.notes && <p className="text-[11px] text-muted-foreground">备注：{batch.notes}</p>}
          </TooltipContent>
        </Tooltip>
        <span className="pointer-events-none relative mt-0.5"><BatchStateIcon state={batch.state}/></span>
        <div className="pointer-events-none relative min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className={cn('min-w-0 flex-1 truncate text-xs font-medium', active && 'text-signal')}>
              {display.primaryTitle}
            </span>
            {display.versionChip && (
              <span className="shrink-0 rounded bg-muted px-1 py-0.5 text-[10px] font-medium tabular-nums text-muted-foreground">
                {display.versionChip}
              </span>
            )}
          </div>
          <p className="mt-0.5 flex items-center gap-1.5 truncate text-[11px] tabular-nums text-muted-foreground">
            {display.secondaryModel && (
              <>
                <span className="min-w-0 truncate">{display.secondaryModel}</span>
                <span aria-hidden>·</span>
              </>
            )}
            {batch.state === 'running' ? (
              <span className="shrink-0 font-medium text-signal">
                {batch.live?.case_id ? `执行 ${batch.live.case_id}` : (batch.live?.phase_label || '运行中')}
              </span>
            ) : (
              <span className="shrink-0 font-medium text-foreground/80">{scorecard.earned}/{scorecard.maxPossible} 分</span>
            )}
            <span aria-hidden>·</span>
            <span className="shrink-0">{kpi.candPassed}/{kpi.expectedRuns}</span>
            <span aria-hidden>·</span>
            <span className="shrink-0">{shortDate(batch)}</span>
          </p>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label="批次操作"
              className="relative z-10 -mr-1 size-6 shrink-0 opacity-0 group-hover/batch:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100"
            >
              <MoreHorizontal className="size-3.5"/>
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => void onPatch(batch.id, {pinned_baseline: !batch.pinned_baseline})}>
              {batch.pinned_baseline ? <PinOff/> : <Pin/>}
              {batch.pinned_baseline ? '取消命名基线' : '设为命名基线'}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setEditing(batch)}>
              <Pencil/>重命名与备注
            </DropdownMenuItem>
            {hasFailed && batch.state !== 'running' && !running && (
              <DropdownMenuItem onSelect={() => void onRerunFailed(batch.id)}>
                <Repeat2/>重跑失败项
              </DropdownMenuItem>
            )}
            {batch.state !== 'running' && (
              <DropdownMenuItem variant="destructive" onSelect={() => setDeleting(batch)}>
                <Trash2/>删除批次
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </ContextMenuSurface>
  }

  return <>
    <Sidebar inline className="bg-canvas">
      <SidebarHeader className="flex shrink-0 flex-col gap-2.5 px-3 pt-3.5 pb-2">
        <div className="flex items-center justify-between px-1">
          <h2 className="text-base font-semibold tracking-tight">评测</h2>
          {batches.length > 0 && (
            <span className="text-xs tabular-nums text-muted-foreground">{batches.length} 批</span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <Select
            label="筛选模型"
            value={modelFilter}
            onChange={setModelFilter}
            options={[{id: '', label: '全部模型'}, ...models.map(m => ({id: m, label: m}))]}
            className="mt-0 h-7 min-w-0 flex-1 text-xs"
          />
          <Button
            type="button"
            size="xs"
            variant={pinnedOnly ? 'secondary' : 'ghost'}
            aria-pressed={pinnedOnly}
            onClick={() => setPinnedOnly(value => !value)}
            className="shrink-0"
          >
            <Pin className="size-3" aria-hidden/>基线
          </Button>
        </div>
      </SidebarHeader>
      <SidebarContent className="min-h-0 gap-3 overflow-y-auto px-2.5 pb-4">
        {pinned.length > 0 && (
          <section aria-label="命名基线">
            <p className="px-2 pb-1 text-xs text-faint">命名基线</p>
            <div className="space-y-0.5">{pinned.map(renderRow)}</div>
          </section>
        )}
        <section aria-label="历史批次">
          <p className="px-2 pb-1 text-xs text-faint">历史批次</p>
          {history.length > 0 ? (
            <div className="space-y-0.5">{history.map(renderRow)}</div>
          ) : (
            <p className="px-2 py-2 text-xs text-muted-foreground">
              {batches.length ? '当前筛选下没有批次' : '暂无历史评测'}
            </p>
          )}
        </section>
      </SidebarContent>
      {overview?.catalog.dev_git_available && worktrees.length > 0 && (
        <div className="mt-auto flex items-center justify-between gap-2 border-t border-border/65 px-3 py-2 text-xs text-muted-foreground">
          <span className="truncate">已缓存 {worktrees.length} 个版本工作树</span>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={running || clearingWorktrees}
            onClick={() => {
              setClearingWorktrees(true)
              void onClearWorktrees().finally(() => setClearingWorktrees(false))
            }}
          >
            {clearingWorktrees ? '清理中' : '清理'}
          </Button>
        </div>
      )}
    </Sidebar>
    <BatchMetaDialog
      key={editing?.id ?? 'closed'}
      batch={editing}
      onClose={() => setEditing(null)}
      onSave={onPatch}
    />
    <DangerConfirmDialog
      open={Boolean(deleting)}
      onOpenChange={open => {if (!open) setDeleting(null)}}
      title="删除评测批次？"
      description="将一并删除该批次记录与本机保存的所有评测交付件，无法恢复。"
      confirmLabel="删除批次"
      busyLabel="正在删除…"
      onConfirm={async () => {
        if (!deleting) return
        await onDelete(deleting.id)
      }}
    />
  </>
}
