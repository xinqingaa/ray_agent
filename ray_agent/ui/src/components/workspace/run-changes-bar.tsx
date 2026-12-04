import {ChevronLeft, FileSearch, Pencil, Undo2} from '@/components/ui/icons'
import {useCallback, useEffect, useState} from 'react'
import {ResultTag, formatPathTooltip} from '@/components/run/run-result-tags'
import {Button} from '@/components/ui/button'
import {PreviewAction} from '@/components/preview/action'
import {ScrollArea} from '@/components/ui/scroll-area'
import {historyApi} from '@/lib/api/workspace'
import type {RunChanges, ShellChanges, WorkspaceItem} from '@/lib/api/types'
import {Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription} from '@/components/ui/dialog'
import {useDeveloperMode} from '@/hooks/use-developer-mode'
import {undoAvailable} from '@/lib/workspace-changes'
import {describeWorkspace} from '@/lib/workspace-state'
import {useWorkspaceLive} from '@/providers/workspace-live-provider'
import {cn} from '@/lib/utils'
import {UndoRunDialog} from './undo-dialog'

export type WorkspaceChangeTarget =
  | {kind: 'undo'; runId: string; runKind?: 'run' | 'undo' | 'manual'}
  | {kind: 'shell'; runId: string}

function ShellChangesBody({
  shell,
  loadingMore,
  shellError,
  onLoadMore,
}: {
  shell: ShellChanges | null
  loadingMore: boolean
  shellError: string | null
  onLoadMore: () => void
}) {
  return (
    <div className="space-y-3">
      {shell?.roots.some(root => root.partial) && (
        <p className="text-xs leading-relaxed text-muted-foreground">
          扫描范围不完整，列表只包含已观察到的变化；无法分类的条目不代表新增或删除。
        </p>
      )}
      {shell?.state === 'unknown' && <p className="text-sm text-muted-foreground">进程结束未确认或执行被中断，没有可确认的执行后清单。</p>}
      {shell?.state === 'observing' && <p className="text-sm text-muted-foreground">执行尚未完成，确认进程子树结束后生成摘要。</p>}
      {shell?.roots.flatMap(root => root.errors).map((error, i) => <p key={i} className="break-words text-sm text-destructive">{error}</p>)}
      <ul className="divide-y divide-border/60 text-sm">
        {shell?.entries.map(entry => (
          <li key={`${entry.root_id}:${entry.relative_path}`} className="space-y-1 py-2">
            <div className="flex gap-2">
              <span className="shrink-0 text-xs text-muted-foreground">
                {{create: '新增', modify: '变化', delete: '删除', unclassified: '未分类'}[entry.operation]}
              </span>
              <span className="break-all font-mono text-xs">{entry.relative_path}</span>
            </div>
            <p className="text-xs text-faint">
              {shell.roots.find(root => root.root_id === entry.root_id)?.kind === 'workspace_folder' ? '工作区文件夹' : '会话工作目录'}
            </p>
          </li>
        ))}
      </ul>
      {shell?.state === 'complete' && shell.total === 0 && <p className="text-sm text-muted-foreground">扫描范围内未观察到元数据差异。</p>}
      {shellError && <p role="alert" className="text-sm text-destructive">{shellError}</p>}
      {shell?.has_more && (
        <Button variant="outline" size="sm" disabled={loadingMore} onClick={onLoadMore}>
          {loadingMore ? '正在读取…' : '加载更多'}
        </Button>
      )}
    </div>
  )
}

/**
 * 工作台「变更」页内嵌的脚本文件变化详情。
 */
export function ShellChangesPanel({
  workspaceId,
  runId,
  onBack,
}: {
  workspaceId: string
  runId: string
  onBack: () => void
}) {
  const live = useWorkspaceLive()
  const [shell, setShell] = useState<ShellChanges | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [shellError, setShellError] = useState<string | null>(null)
  const signal = live.change.signal
  const leaseId = live.lease?.id ?? null

  useEffect(() => {
    let cancelled = false
    historyApi.shellChanges(workspaceId, runId)
      .then(next => {if (!cancelled) {setShell(next); setShellError(null)}})
      .catch(error => {if (!cancelled) setShellError(error instanceof Error ? error.message : '读取失败')})
    return () => {cancelled = true}
  }, [workspaceId, runId, signal, leaseId])

  const loadMore = async () => {
    if (!shell || loadingMore) return
    setLoadingMore(true)
    try {
      const next = await historyApi.shellChanges(workspaceId, runId, shell.entries.length)
      setShell({...next, entries: [...shell.entries, ...next.entries]})
      setShellError(null)
    } catch (error) {setShellError(error instanceof Error ? error.message : '读取失败')}
    finally {setLoadingMore(false)}
  }

  return (
    <section
      aria-label="脚本执行区间的文件变化"
      className="flex h-full min-h-0 flex-col"
      onKeyDown={event => {
        if (event.key === 'Escape' && !event.defaultPrevented) {
          event.preventDefault()
          onBack()
        }
      }}
    >
      <header className="flex min-h-9 shrink-0 items-center gap-1.5 px-3 pt-1">
        <PreviewAction label="返回" icon={ChevronLeft} onClick={onBack} className="-ml-1 shrink-0"/>
        <h2 className="min-w-0 flex-1 truncate text-sm font-medium">脚本执行区间的文件变化</h2>
      </header>
      <p className="shrink-0 px-3 pb-2 text-xs leading-relaxed text-muted-foreground">
        按文件大小和修改时间比较执行前后，可能包含同时发生的外部修改，无法确定写入者。未保存内容备份，这些记录不支持撤销。
      </p>
      <ScrollArea className="min-h-0 flex-1 px-3 pb-3">
        <ShellChangesBody shell={shell} loadingMore={loadingMore} shellError={shellError} onLoadMore={() => void loadMore()}/>
      </ScrollArea>
    </section>
  )
}

/**
 * 运行文件变更条：这次运行在文件夹里留下了可撤销修改或脚本文件变化时展示。
 * 提供 onOpenChange 时，直接把 Diff/脚本变化详情滑入右侧工作台「变更」页；否则保留独立弹窗回退。
 */
export function RunChangesBar({
  workspace,
  runId,
  placement = 'footer',
  onOpenChange,
  className,
}: {
  workspace: WorkspaceItem
  runId: string
  placement?: 'top' | 'footer'
  onOpenChange?: (target: WorkspaceChangeTarget) => void
  className?: string
}) {
  return describeWorkspace(workspace).writable
    ? <WritableRunChangesBar key={`${workspace.id}:${runId}`} workspaceId={workspace.id} runId={runId} placement={placement} onOpenChange={onOpenChange} className={className}/>
    : null
}

function WritableRunChangesBar({
  workspaceId,
  runId,
  placement,
  onOpenChange: openInlineChange,
  className,
}: {
  workspaceId: string
  runId: string
  placement: 'top' | 'footer'
  onOpenChange?: (target: WorkspaceChangeTarget) => void
  className?: string
}) {
  const live = useWorkspaceLive()
  const {visibility} = useDeveloperMode()
  const [changes, setChanges] = useState<RunChanges | null>(null)
  const [open, setOpen] = useState(false)
  const [shell, setShell] = useState<ShellChanges | null>(null)
  const [shellOpen, setShellOpen] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [shellError, setShellError] = useState<string | null>(null)
  const signal = live.change.signal
  const onDialogOpenChange = useCallback((next: boolean) => setOpen(next), [])
  const leaseId = live.lease?.id ?? null

  useEffect(() => {
    let cancelled = false
    historyApi.shellChanges(workspaceId, runId)
      .then(next => {if (!cancelled) {setShell(next); setShellError(null)}})
      .catch(() => {if (!cancelled) setShell(null)})
    return () => {cancelled = true}
  }, [workspaceId, runId, signal, leaseId])

  const loadMore = async () => {
    if (!shell || loadingMore) return
    setLoadingMore(true)
    try {
      const next = await historyApi.shellChanges(workspaceId, runId, shell.entries.length)
      setShell({...next, entries: [...shell.entries, ...next.entries]})
      setShellError(null)
    } catch (error) {setShellError(error instanceof Error ? error.message : '读取失败')}
    finally {setLoadingMore(false)}
  }

  useEffect(() => {
    let cancelled = false
    historyApi.runChanges(workspaceId, runId)
      .then(next => {if (!cancelled) setChanges(next)})
      .catch(() => {if (!cancelled) setChanges(null)})
    return () => {cancelled = true}
  }, [workspaceId, runId, signal])

  const available = undoAvailable(changes)
  const entries = changes?.entries ?? []
  const count = entries.length
  const hasShell = Boolean(shell && shell.state !== 'not_started')
  const shellLabel = shell?.state === 'complete'
    ? `文件变化 ${shell.total}`
    : shell?.state === 'unknown'
      ? '文件变化待确认'
      : '正在观察文件变化'

  const openUndo = openInlineChange
    ? () => openInlineChange({kind: 'undo', runId, runKind: 'run'})
    : available
      ? () => setOpen(true)
      : undefined
  const openShell = openInlineChange
    ? () => openInlineChange({kind: 'shell', runId})
    : () => setShellOpen(true)

  const dialogs = openInlineChange ? null : <>
    <Dialog open={shellOpen} onOpenChange={setShellOpen}>
      <DialogContent className="max-h-[80vh] overflow-y-auto">
        <DialogHeader><DialogTitle>脚本执行区间的文件变化</DialogTitle>
          <DialogDescription>按文件大小和修改时间比较执行前后，可能包含同时发生的外部修改，无法确定写入者。未保存内容备份，这些记录不支持撤销。</DialogDescription>
        </DialogHeader>
        <ShellChangesBody shell={shell} loadingMore={loadingMore} shellError={shellError} onLoadMore={() => void loadMore()}/>
      </DialogContent>
    </Dialog>
    <UndoRunDialog workspaceId={workspaceId} runId={runId} open={open} onOpenChange={onDialogOpenChange} onChanged={live.requestRefresh}/>
  </>

  if (placement === 'top') {
    const showShellTag = hasShell && shell && (shell.total > 0 || shell.state !== 'complete')
    if (count === 0 && !showShellTag) return dialogs

    const conflictCount = entries.filter(entry => entry.status === 'conflict').length
    const shellPartial = shell?.roots.some(root => root.partial)
    const stateBadge = shell?.state === 'complete'
      ? (shellPartial ? '截断' : '完整')
      : shell?.state === 'unknown' ? '未知' : '观察中'
    return <>
      <div className={cn('inline-flex flex-wrap items-center gap-1.5', className)}>
        {count > 0 && (
          <ResultTag
            icon={<Pencil className="size-3 shrink-0 text-signal" aria-hidden/>}
            label={visibility.toolDetails ? `修改 ${count}` : `修改 ${count} 个文件`}
            badge={visibility.toolDetails ? (conflictCount > 0 ? `${conflictCount} 冲突` : available ? '可撤销' : '已记录') : null}
            badgeTone={conflictCount > 0 ? 'waiting' : available ? 'signal' : 'muted'}
            tooltip={formatPathTooltip(entries.map(entry => entry.relative_path))}
            onClick={openUndo}
          />
        )}
        {showShellTag && (
          <ResultTag
            icon={<FileSearch className="size-3 shrink-0 text-state-waiting" aria-hidden/>}
            label={visibility.toolDetails
              ? (shell.state === 'complete' ? `脚本改动 ${shell.total}` : '脚本改动')
              : (shell.state === 'complete' ? `脚本改动 ${shell.total} 个文件` : shell.state === 'unknown' ? '脚本改动待确认' : '观察脚本改动')}
            badge={visibility.toolDetails ? stateBadge : null}
            badgeTone={shell.state === 'complete' && !shellPartial ? 'success' : 'waiting'}
            tooltip={shell.entries.length > 0
              ? formatPathTooltip(shell.entries.map(entry => entry.relative_path))
              : '点击查看脚本执行期间的磁盘改动'}
            onClick={openShell}
          />
        )}
      </div>
      {dialogs}
    </>
  }

  return <>
    {hasShell && <button type="button" className="reply-foot-action" onClick={openShell}>
      <FileSearch aria-hidden/>{shellLabel}
    </button>}
    {available && <button type="button" className="reply-foot-action" aria-label="撤销本次修改"
      title={`本次修改涉及 ${count} 个文件`} onClick={openUndo}>
      <Undo2 aria-hidden/>撤销本次修改
    </button>}
    {dialogs}
  </>
}
