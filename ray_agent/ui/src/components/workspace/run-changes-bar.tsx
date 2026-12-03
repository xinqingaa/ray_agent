import {ChevronRight, FileSearch, Undo2} from '@/components/ui/icons'
import {useCallback, useEffect, useState} from 'react'
import {Button} from '@/components/ui/button'
import {historyApi} from '@/lib/api/workspace'
import type {RunChanges, ShellChanges, WorkspaceItem} from '@/lib/api/types'
import {Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription} from '@/components/ui/dialog'
import {undoAvailable} from '@/lib/workspace-changes'
import {describeWorkspace} from '@/lib/workspace-state'
import {useWorkspaceLive} from '@/providers/workspace-live-provider'
import {cn} from '@/lib/utils'
import {UndoRunDialog} from './undo-dialog'

const OP_LABEL: Record<string, {label: string; tone: string}> = {
  create: {label: '新增', tone: 'text-state-success'},
  modify: {label: '修改', tone: 'text-signal'},
  delete: {label: '删除', tone: 'text-state-failed'},
}

function basenameOf(relativePath: string): string {
  const parts = relativePath.split(/[/\\]/).filter(Boolean)
  return parts[parts.length - 1] ?? relativePath
}

/**
 * 运行文件变更条：这次运行在文件夹里留下了可撤销修改或脚本文件变化时展示。
 * placement="top" 用于最终回复顶部紧凑摘要条（默认收起文件清单，可一键展开或撤销）；
 * placement="footer" 保留紧凑行内按钮形态（用于无最终回复的终态或独立复用）。
 */
export function RunChangesBar({
  workspace,
  runId,
  placement = 'footer',
  className,
}: {
  workspace: WorkspaceItem
  runId: string
  placement?: 'top' | 'footer'
  className?: string
}) {
  // 写入权限或目标变化时卸载整段状态；入口消失则只隐藏提示条，保留已打开窗口的结果。
  return describeWorkspace(workspace).writable
    ? <WritableRunChangesBar key={`${workspace.id}:${runId}`} workspaceId={workspace.id} runId={runId} placement={placement} className={className}/>
    : null
}

function WritableRunChangesBar({
  workspaceId,
  runId,
  placement,
  className,
}: {
  workspaceId: string
  runId: string
  placement: 'top' | 'footer'
  className?: string
}) {
  const live = useWorkspaceLive()
  const [changes, setChanges] = useState<RunChanges | null>(null)
  const [open, setOpen] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [shell, setShell] = useState<ShellChanges | null>(null)
  const [shellOpen, setShellOpen] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [shellError, setShellError] = useState<string | null>(null)
  const signal = live.change.signal
  const onOpenChange = useCallback((next: boolean) => setOpen(next), [])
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

  const dialogs = <>
    <Dialog open={shellOpen} onOpenChange={setShellOpen}>
      <DialogContent className="max-h-[80vh] overflow-y-auto">
        <DialogHeader><DialogTitle>脚本执行区间的文件变化</DialogTitle>
          <DialogDescription>按文件大小和修改时间比较执行前后，可能包含同时发生的外部修改，无法确定写入者。未保存内容备份，这些记录不支持撤销。</DialogDescription>
        </DialogHeader>
        {shell?.roots.some(root => root.partial) && <p className="text-sm text-muted-foreground">扫描范围不完整，列表只包含已观察到的变化；无法分类的条目不代表新增或删除。</p>}
        {shell?.state === 'unknown' && <p className="text-sm">进程结束未确认或执行被中断，没有可确认的执行后清单。</p>}
        {shell?.state === 'observing' && <p className="text-sm">执行尚未完成，确认进程子树结束后生成摘要。</p>}
        {shell?.roots.flatMap(root => root.errors).map((error, i) => <p key={i} className="break-words text-sm text-destructive">{error}</p>)}
        <ul className="divide-y text-sm">
          {shell?.entries.map(entry => <li key={`${entry.root_id}:${entry.relative_path}`} className="space-y-1 py-2">
            <div className="flex gap-2"><span className="shrink-0 text-muted-foreground">{{create: '新增', modify: '变化', delete: '删除', unclassified: '未分类'}[entry.operation]}</span><span className="break-all font-mono">{entry.relative_path}</span></div>
            <p className="text-xs text-muted-foreground">{shell.roots.find(root => root.root_id === entry.root_id)?.kind === 'workspace_folder' ? '工作区文件夹' : '会话工作目录'}</p>
          </li>)}
        </ul>
        {shell?.state === 'complete' && shell.total === 0 && <p className="text-sm text-muted-foreground">扫描范围内未观察到元数据差异。</p>}
        {shellError && <p role="alert" className="text-sm text-destructive">{shellError}</p>}
        {shell?.has_more && <Button variant="outline" disabled={loadingMore} onClick={() => void loadMore()}>{loadingMore ? '正在读取…' : '加载更多'}</Button>}
      </DialogContent>
    </Dialog>
    <UndoRunDialog workspaceId={workspaceId} runId={runId} open={open} onOpenChange={onOpenChange} onChanged={live.requestRefresh}/>
  </>

  if (placement === 'top') {
    if (count === 0 && !hasShell) return dialogs
    const previewNames = entries.slice(0, 2).map(entry => basenameOf(entry.relative_path)).join('、')
      + (count > 2 ? ` 等` : '')
    return <>
      <div className={cn('min-w-0 max-w-full text-xs font-[400] text-faint', expanded && 'w-full', className)}>
        {count > 0 ? (
          <>
            <button
              type="button"
              aria-expanded={expanded}
              onClick={() => setExpanded(prev => !prev)}
              className="ui-collapsible-trigger inline-flex min-w-0 max-w-full items-center gap-1 rounded-md py-0.5 text-left text-muted-foreground/85 outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            >
              <ChevronRight className="ui-collapsible-chevron-side size-3 shrink-0 text-faint" aria-hidden/>
              <span className="shrink-0">改动 {count} 个文件</span>
              <span className="min-w-0 truncate font-mono text-[11.5px] text-faint" title={entries.map(e => e.relative_path).join('\n')}>
                · {previewNames}
              </span>
            </button>
            <div data-state={expanded ? 'open' : 'closed'} aria-hidden={!expanded || undefined} inert={!expanded} className="ui-collapsible-body">
              <div className="ui-collapsible-clip">
                <ul className="mt-1 ml-[7px] space-y-0.5 border-l-2 border-border/55 py-0.5 pl-3">
                  {entries.map(entry => {
                    const op = OP_LABEL[entry.operation] ?? {label: '变更', tone: 'text-muted-foreground'}
                    return (
                      <li key={`${entry.root_id}:${entry.relative_path}`} className="flex items-baseline gap-2 text-[12px]">
                        <span className={cn('w-7 shrink-0 text-[11px] font-medium', op.tone)}>{op.label}</span>
                        <span className="min-w-0 flex-1 truncate font-mono text-muted-foreground" title={entry.relative_path}>{entry.relative_path}</span>
                      </li>
                    )
                  })}
                </ul>
              </div>
            </div>
          </>
        ) : (
          <button
            type="button"
            className="inline-flex items-center gap-1 rounded-md py-0.5 text-muted-foreground/85 transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => setShellOpen(true)}
          >
            <FileSearch className="size-3 shrink-0 text-faint" aria-hidden/>
            <span>{shellLabel}</span>
          </button>
        )}
      </div>
      {dialogs}
    </>
  }

  return <>
    {hasShell && <button type="button" className="reply-foot-action" onClick={() => setShellOpen(true)}>
      <FileSearch aria-hidden/>{shellLabel}
    </button>}
    {available && <button type="button" className="reply-foot-action" aria-label="撤销本次修改"
      title={`本次修改涉及 ${count} 个文件`} onClick={() => setOpen(true)}>
      <Undo2 aria-hidden/>撤销本次修改
    </button>}
    {dialogs}
  </>
}
