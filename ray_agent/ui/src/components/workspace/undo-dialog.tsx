import {useCallback, useEffect, useRef, useState} from 'react'
import {Check, ChevronDown, ChevronLeft, Folder, Undo2} from '@/components/ui/icons'
import {Button} from '@/components/ui/button'
import {Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle} from '@/components/ui/dialog'
import {PreviewAction} from '@/components/preview/action'
import {ScrollArea} from '@/components/ui/scroll-area'
import {Skeleton} from '@/components/ui/skeleton'
import {formatBytes} from '@/components/run/format'
import {fileExtension, FileTypeBadge} from '@/components/run/file-icon'
import {useSessionTitle} from '@/hooks/use-session-title'
import {ApiError} from '@/lib/api/fetch'
import {historyApi} from '@/lib/api/workspace'
import type {ChangeEntry, ChangePreview, ModifiedRun, RunChanges, UndoItemRequest, UndoItemResult} from '@/lib/api/types'
import {
  buildUndoItems, forceRetryItem, initialSelection, isUndoable, leaseConflictText, leaseFromDetails, mergeResults,
  NO_SELECTION, setSelected, summarizeResults, type UndoSelection,
} from '@/lib/workspace-changes'
import {cn} from '@/lib/utils'

const OPERATION: Record<ChangeEntry['operation'], string> = {create: '新建', modify: '修改', delete: '删除'}
const ACTION: Record<ChangeEntry['preview_kind'], string> = {remove: '撤销会移除这个文件', restore: '撤销会恢复运行前的内容'}
const DIRECTORY_ACTION: Record<ChangeEntry['preview_kind'], string> = {remove: '撤销会移除这个空文件夹', restore: '撤销会重新建立这个文件夹'}
const CONFLICT: Record<NonNullable<ChangeEntry['conflict_reason']>, string> = {
  modified: '运行之后文件又被改动过',
  missing: '运行之后文件已不存在',
  appeared: '这个位置现在有了别的文件',
  not_file: '这个位置现在不是普通文件',
  modified_during_run: '运行期间文件被外部改动过，撤销会同时丢掉这些改动',
}
/** 文件夹只有两种冲突：位置上变成了文件，或运行新建的文件夹之后有了内容。 */
function conflictText(entry: ChangeEntry) {
  if (!entry.conflict_reason) return '当前内容与运行结束时不同'
  if (entry.kind === 'directory') return entry.conflict_reason === 'not_file' ? '这个位置现在不是文件夹' : '这个文件夹之后有了内容'
  return CONFLICT[entry.conflict_reason]
}

function actionText(entry: ChangeEntry) {
  return entry.kind === 'directory' ? DIRECTORY_ACTION[entry.preview_kind] : ACTION[entry.preview_kind]
}

const RESULT_LABEL: Record<UndoItemResult['status'], string> = {
  restored: '已恢复', removed: '已移除', unchanged: '无需改动', conflict: '冲突', failed: '失败',
}

function sizeText(size: number | null | undefined) {
  return size == null ? '不存在' : formatBytes(size)
}

/** 到撤销后内容的统一 diff；二进制与过大文件只说明大小。 */
function ChangePreviewBlock({workspaceId, runId, path}: {workspaceId: string; runId: string; path: string}) {
  const [state, setState] = useState<{phase: 'loading'} | {phase: 'error'; message: string} | {phase: 'ready'; preview: ChangePreview}>({phase: 'loading'})
  useEffect(() => {
    let cancelled = false
    historyApi.preview(workspaceId, runId, path)
      .then(preview => {if (!cancelled) setState({phase: 'ready', preview})})
      .catch(error => {if (!cancelled) setState({phase: 'error', message: error instanceof Error ? error.message : '读取预览失败'})})
    return () => {cancelled = true}
  }, [workspaceId, runId, path])

  if (state.phase === 'loading') return <Skeleton className="mt-2 h-16 w-full"/>
  if (state.phase === 'error') return <p role="alert" className="mt-2 text-xs text-state-failed">{state.message}</p>
  const {preview} = state
  const diffLines = preview.kind === 'diff'
    ? preview.diff.split('\n').filter(line => !line.startsWith('--- ') && !line.startsWith('+++ '))
    : []
  return <div className="space-y-1.5">
    {preview.kind === 'directory' && <p className="text-xs text-muted-foreground">{preview.removes_file ? '撤销会移除这个空文件夹（运行新建的文件夹）。' : '撤销会重新建立这个文件夹（运行删除的空文件夹）。'}</p>}
    {preview.removes_file && preview.kind !== 'directory' && <p className="text-xs text-muted-foreground">撤销会移除这个文件（运行新建的文件）。</p>}
    {preview.kind === 'unchanged' && <p className="text-xs text-muted-foreground">撤销不会改变这个文件的内容。</p>}
    {preview.kind === 'binary' && <p className="text-xs text-muted-foreground">二进制文件，不显示内容。当前 {sizeText(preview.current_size)}，撤销后 {sizeText(preview.restore_size)}。</p>}
    {preview.kind === 'too_large' && <p className="text-xs text-muted-foreground">文件过大，不显示内容差异。当前 {sizeText(preview.current_size)}，撤销后 {sizeText(preview.restore_size)}。</p>}
    {preview.kind === 'diff' && <>
      <pre tabIndex={0} aria-label="撤销后的内容差异" className="max-h-60 overflow-auto rounded-lg border border-border/70 bg-background font-mono text-[11.5px] leading-[1.6]">
        {diffLines.map((line, index) => {
          const isHunk = line.startsWith('@@')
          const isAdd = line.startsWith('+')
          const isDel = line.startsWith('-')
          return <span key={index} className={cn(
            'block min-w-max px-2.5 whitespace-pre',
            isHunk && 'border-y border-border/50 bg-muted/55 py-0.5 text-[11px] text-faint first:border-t-0',
            isAdd && 'bg-state-success-soft/55 text-state-success',
            isDel && 'bg-state-failed-soft/55 text-state-failed',
            !isHunk && !isAdd && !isDel && 'text-foreground/85',
          )}>{line || ' '}</span>
        })}
      </pre>
      {preview.truncated && <p className="text-xs text-muted-foreground">差异过长，只显示了前面一部分。</p>}
    </>}
  </div>
}

function EntryRow({workspaceId, runId, entry, selection, disabled, defaultShowing = false, onSelect}: {
  workspaceId: string
  runId: string
  entry: ChangeEntry
  selection: UndoSelection
  disabled: boolean
  defaultShowing?: boolean
  onSelect: (entry: ChangeEntry, on: boolean) => void
}) {
  const [showing, setShowing] = useState(defaultShowing)
  const checked = selection.selected.has(entry.relative_path)
  const conflict = entry.status === 'conflict'
  const restored = entry.status === 'restored'
  const checkboxDisabled = disabled || restored || (conflict && !entry.can_force)
  return <li className={cn('overflow-hidden rounded-xl border border-border/75 bg-card transition-colors', restored && 'opacity-65')}>
    <div className="flex min-h-10 items-center gap-2 px-2.5 py-2 hover:bg-muted/35">
      <input type="checkbox" className="size-4 shrink-0 accent-signal" checked={checked} disabled={checkboxDisabled}
        aria-label={conflict && entry.can_force ? `仍要覆盖并撤销 ${entry.relative_path}` : `撤销 ${entry.relative_path}`}
        onChange={event => onSelect(entry, event.target.checked)}/>
      {entry.kind === 'directory'
        ? <Folder className="size-4 shrink-0 text-muted-foreground" aria-hidden/>
        : <FileTypeBadge extension={fileExtension(entry.relative_path)} compact/>}
      <span className="min-w-0 flex-1 truncate font-mono text-xs text-foreground" title={entry.relative_path} dir="auto">
        {entry.relative_path}
      </span>
      <span className="shrink-0 rounded-md bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">{OPERATION[entry.operation]}</span>
      {conflict && <span className="shrink-0 rounded-md bg-state-waiting-soft px-1.5 py-0.5 text-[11px] text-state-waiting">有冲突</span>}
      {!restored && <Button type="button" variant="ghost" size="icon-sm" aria-label="查看变化" title="查看撤销后的差异"
        aria-expanded={showing} onClick={() => setShowing(value => !value)} className="size-7 text-muted-foreground">
        <ChevronDown className={cn('size-3.5 transition-transform motion-reduce:transition-none', showing && 'rotate-180')} aria-hidden/>
      </Button>}
    </div>
    {conflict ? (
      <p className="border-t border-state-waiting/20 bg-state-waiting-soft/45 px-2.5 py-1.5 text-xs text-state-waiting">
        {conflictText(entry)}{entry.can_force ? ' · 勾选左侧后将覆盖当前版本' : ' · 无法自动覆盖，请自行处理'}
      </p>
    ) : (
      <p className="px-2.5 pb-1.5 pl-8 text-xs text-faint">
        {restored ? '已经是运行前的状态' : actionText(entry)}
        {entry.writes > 1 && <span className="ml-2">· 写入 {entry.writes} 次</span>}
      </p>
    )}
    {showing && <div className="border-t border-border/50 bg-muted/20 p-2.5"><ChangePreviewBlock workspaceId={workspaceId} runId={runId} path={entry.relative_path}/></div>}
  </li>
}

function ResultRow({result, busy, onForce}: {result: UndoItemResult; busy: boolean; onForce: (item: UndoItemRequest) => void}) {
  const retry = forceRetryItem(result)
  const ok = result.status === 'restored' || result.status === 'removed'
  return <li className="flex min-h-11 items-center gap-2.5 rounded-[13px] px-2 py-2 hover:bg-muted/55">
    <FileTypeBadge extension={fileExtension(result.relative_path)} compact/>
    <div className="min-w-0 flex-1">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span className="min-w-0 font-mono text-xs leading-5 wrap-anywhere" dir="auto">{result.relative_path}</span>
        <span className={cn('inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-xs',
          ok ? 'bg-state-success-soft text-state-success'
            : result.status === 'unchanged' ? 'bg-muted text-muted-foreground'
            : result.status === 'conflict' ? 'bg-state-waiting-soft text-state-waiting'
            : 'bg-state-failed-soft text-state-failed')}>
          {ok && <Check className="size-3" aria-hidden/>}{RESULT_LABEL[result.status]}
        </span>
      </div>
      {result.message && <p className="text-xs leading-5 text-muted-foreground">{result.message}</p>}
    </div>
    {retry && <Button type="button" variant="ghost" size="xs" disabled={busy} onClick={() => onForce(retry)}>仍要覆盖</Button>}
  </li>
}

function LeaseConflict({lease}: {lease: NonNullable<ReturnType<typeof leaseFromDetails>>}) {
  const title = useSessionTitle(lease.owner_session_id)
  return <>{leaseConflictText(lease, title)}</>
}

type Load = {phase: 'loading'} | {phase: 'error'; message: string} | {phase: 'ready'; changes: RunChanges}

/** 同一时刻只保留一个撤销窗口，避免运行底部与最近修改各开一个叠在一起。 */
const undoDialogs = new EventTarget()

/**
 * 撤销一次运行对文件夹的修改：列出每个文件的操作与状态，默认选中可直接撤销的，冲突项需要明确“仍要覆盖”。
 * 提交后逐项显示结果；撤销只恢复文件，不改变对话与记忆。
 */
function useUndoRunState({workspaceId, runId, active, onChanged}: {
  workspaceId: string
  runId: string | null
  active: boolean
  onChanged: () => void
}) {
  const [load, setLoad] = useState<Load>({phase: 'loading'})
  const [selection, setSelection] = useState<UndoSelection>(NO_SELECTION)
  const [submitting, setSubmitting] = useState(false)
  const [results, setResults] = useState<UndoItemResult[] | null>(null)
  const [failure, setFailure] = useState<{message: string; lease: ReturnType<typeof leaseFromDetails>} | null>(null)
  const submittingRef = useRef(submitting)
  submittingRef.current = submitting

  useEffect(() => {
    if (!active || !runId) return
    let cancelled = false
    setLoad({phase: 'loading'})
    setResults(null)
    setFailure(null)
    historyApi.runChanges(workspaceId, runId)
      .then(changes => {
        if (cancelled) return
        setLoad({phase: 'ready', changes})
        setSelection(initialSelection(changes.entries))
      })
      .catch(error => {if (!cancelled) setLoad({phase: 'error', message: error instanceof Error ? error.message : '读取修改记录失败'})})
    return () => {cancelled = true}
  }, [active, workspaceId, runId])

  const submit = useCallback(async (items: UndoItemRequest[]) => {
    if (!runId || !items.length) return
    setSubmitting(true)
    setFailure(null)
    try {
      const next = await historyApi.undo(workspaceId, runId, items)
      setResults(current => mergeResults(current ?? [], next))
      onChanged()
    } catch (error) {
      setFailure({
        message: error instanceof Error ? error.message : '撤销失败，请重试',
        lease: error instanceof ApiError && error.code === 'conflict' ? leaseFromDetails(error.details) : null,
      })
      onChanged()
    } finally {setSubmitting(false)}
  }, [workspaceId, runId, onChanged])

  return {load, selection, setSelection, submitting, submittingRef, results, failure, submit}
}

/**
 * 工作台「变更」页内嵌的修改 Diff 与撤销视图：点击聊天或修改列表条目直接滑入，不遮挡对话。
 */
export function UndoRunPanel({workspaceId, runId, kind = 'run', onBack, onChanged}: {
  workspaceId: string
  runId: string
  kind?: ModifiedRun['kind']
  onBack: () => void
  onChanged: () => void
}) {
  const {load, selection, setSelection, submitting, results, failure, submit} = useUndoRunState({
    workspaceId,
    runId,
    active: true,
    onChanged,
  })

  const changes = load.phase === 'ready' ? load.changes : null
  const entries = changes?.entries ?? []
  const items = buildUndoItems(entries, selection)
  const summary = results ? summarizeResults(results) : null
  const blocked = changes?.run_active === true
  const undoing = kind === 'undo'
  const manual = kind === 'manual'
  const nothing = changes != null && !blocked && !entries.some(isUndoable)
  const title = undoing
    ? '撤回这次撤销'
    : manual
      ? '文件操作记录'
      : entries.length > 0
        ? `本次修改 · ${entries.length} 个文件`
        : '本次修改'

  return (
    <section
      aria-label={title}
      className="flex h-full min-h-0 flex-col"
      onKeyDown={event => {
        if (event.key === 'Escape' && !submitting && !event.defaultPrevented) {
          event.preventDefault()
          onBack()
        }
      }}
    >
      <header className="flex min-h-9 shrink-0 items-center gap-1.5 px-3 pt-1">
        <PreviewAction label="返回" icon={ChevronLeft} disabled={submitting} onClick={onBack} className="-ml-1 shrink-0"/>
        <h2 className="min-w-0 flex-1 truncate text-sm font-medium" title={title} dir="auto">{title}</h2>
      </header>
      <p className="shrink-0 px-3 pb-2 text-xs leading-relaxed text-faint">
        {undoing ? '恢复到撤销前的状态，覆盖前自动备份。'
          : manual ? '恢复前自动备份，不影响对话和记忆。'
          : '仅恢复文件内容，保留对话和记忆。'}
      </p>

      <div className="min-h-0 flex-1 flex flex-col px-3">
        {load.phase === 'loading' && (
          <div role="status" aria-label="正在读取修改记录" className="space-y-2">
            <Skeleton className="h-14 w-full"/>
            <Skeleton className="h-14 w-full"/>
          </div>
        )}
        {load.phase === 'error' && <p role="alert" className="text-sm text-state-failed">{load.message}</p>}
        {blocked && <p role="status" className="rounded-md bg-state-waiting-soft px-3 py-2 text-sm text-state-waiting">这次运行还在进行，结束后才能撤销。</p>}
        {nothing && !results && (
          <p role="status" className="py-4 text-sm text-muted-foreground">
            {undoing ? '这次撤销涉及的文件都已回到撤销之前的状态，没有可撤回的内容。' : '这次运行修改的文件都已是运行前的状态，没有可撤销的内容。'}
          </p>
        )}

        {changes && !blocked && !results && entries.length > 0 && (
          <ScrollArea className="min-h-0 flex-1">
            <ul className="space-y-2 pb-2">
              {entries.map(entry => (
                <EntryRow
                  key={entry.relative_path}
                  workspaceId={workspaceId}
                  runId={changes.run_id}
                  entry={entry}
                  selection={selection}
                  disabled={submitting}
                  defaultShowing={entries.length <= 2 && entry.status !== 'restored'}
                  onSelect={(target, on) => setSelection(current => setSelected(current, target, on))}
                />
              ))}
            </ul>
          </ScrollArea>
        )}

        {results && (
          <ScrollArea className="min-h-0 flex-1">
            <ul className="space-y-1 pb-2">
              {results.map(result => (
                <ResultRow key={result.relative_path} result={result} busy={submitting} onForce={item => void submit([item])}/>
              ))}
            </ul>
            {summary && (
              <p role="status" className="py-2 text-xs text-muted-foreground">
                已处理 {summary.done} 项{summary.unchanged ? `，${summary.unchanged} 项无需改动` : ''}
                {summary.conflicts ? `，${summary.conflicts} 项冲突未处理` : ''}{summary.failed ? `，${summary.failed} 项失败` : ''}。对话和记忆保持不变。
              </p>
            )}
          </ScrollArea>
        )}

        {failure && (
          <p role="alert" className="mb-2 rounded-md bg-state-failed-soft px-3 py-2 text-xs text-state-failed">
            {failure.lease ? <LeaseConflict lease={failure.lease}/> : failure.message}
          </p>
        )}
      </div>

      {(results || (changes && !blocked && entries.length > 0 && !nothing)) && (
        <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-border/60 px-3 py-2.5">
          {results ? (
            <Button size="sm" disabled={submitting} onClick={onBack}>完成</Button>
          ) : (
            <Button size="sm" disabled={submitting || items.length === 0} onClick={() => void submit(items)}>
              {submitting ? (undoing ? '正在撤回…' : '正在撤销…') : `${undoing ? '撤回' : '撤销'}选中 (${items.length})`}
            </Button>
          )}
        </footer>
      )}
    </section>
  )
}

/**
 * 撤销一次运行对文件夹的修改：列出每个文件的操作与状态，默认选中可直接撤销的，冲突项需要明确“仍要覆盖”。
 * 提交后逐项显示结果；撤销只恢复文件，不改变对话与记忆。
 */
export function UndoRunDialog({workspaceId, runId, kind = 'run', open, onOpenChange, onChanged}: {
  workspaceId: string
  runId: string | null
  /** 撤销操作本身也有变更记录，可以像运行一样撤回 */
  kind?: ModifiedRun['kind']
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 提交过撤销（不论结果）后调用，用于刷新文件树与记录 */
  onChanged: () => void
}) {
  const {load, selection, setSelection, submitting, submittingRef, results, failure, submit} = useUndoRunState({
    workspaceId,
    runId,
    active: open,
    onChanged,
  })

  useEffect(() => {
    if (!open) return
    undoDialogs.dispatchEvent(new Event('open'))
    const onOther = () => {if (!submittingRef.current) onOpenChange(false)}
    undoDialogs.addEventListener('open', onOther)
    return () => undoDialogs.removeEventListener('open', onOther)
  }, [open, onOpenChange, submittingRef])

  const changes = load.phase === 'ready' ? load.changes : null
  const entries = changes?.entries ?? []
  const items = buildUndoItems(entries, selection)
  const summary = results ? summarizeResults(results) : null
  const blocked = changes?.run_active === true
  const undoing = kind === 'undo'
  const manual = kind === 'manual'
  const nothing = changes != null && !blocked && !entries.some(isUndoable)

  return <Dialog open={open} onOpenChange={next => {if (!submitting) onOpenChange(next)}}>
    <DialogContent className="flex max-h-[min(45rem,calc(100dvh-1.5rem))] flex-col gap-3 rounded-[20px] p-4 sm:max-w-2xl sm:p-5"
      onPointerDownOutside={event => {if (submitting || results) event.preventDefault()}}
      onFocusOutside={event => {if (submitting || results) event.preventDefault()}}
      onInteractOutside={event => {if (submitting || results) event.preventDefault()}}
      onEscapeKeyDown={event => {if (submitting) event.preventDefault()}}>
      <DialogHeader className="flex-row items-start gap-2.5 pr-7 text-left">
        <Undo2 className="mt-0.5 size-5 shrink-0 text-muted-foreground" aria-hidden/>
        <div className="min-w-0 space-y-1">
          <DialogTitle>{undoing ? '撤回这次撤销' : manual ? '撤销这次文件操作' : changes?.session_title ? `撤销「${changes.session_title}」的修改` : '撤销本次修改'}</DialogTitle>
          <DialogDescription className="text-xs leading-relaxed">
            {undoing ? '将文件恢复到撤销前的状态，覆盖前备份当前版本。'
              : manual ? '恢复删除、重命名或新建的文件夹前会备份当前版本，不影响对话和记忆。'
              : '只恢复文件内容，保留对话和记忆。恢复或移除前会备份当前版本。'}
          </DialogDescription>
        </div>
      </DialogHeader>

      {load.phase === 'loading' && <div role="status" aria-label="正在读取修改记录" className="space-y-2"><Skeleton className="h-12 w-full"/><Skeleton className="h-12 w-full"/></div>}
      {load.phase === 'error' && <p role="alert" className="text-sm text-state-failed">{load.message}</p>}
      {blocked && <p role="status" className="rounded-md bg-state-waiting-soft px-3 py-2 text-sm text-state-waiting">这次运行还在进行，结束后才能撤销。</p>}
      {nothing && !results && <p role="status" className="text-sm text-muted-foreground">{undoing ? '这次撤销涉及的文件都已回到撤销之前的状态，没有可撤回的内容。' : '这次运行修改的文件都已是运行前的状态，没有可撤销的内容。'}</p>}

      {changes && !blocked && !results && entries.length > 0 && <>
        <ScrollArea className="min-h-0 flex-1">
          <ul className="space-y-0.5">
            {entries.map(entry => <EntryRow key={entry.relative_path} workspaceId={workspaceId} runId={changes.run_id} entry={entry}
              selection={selection} disabled={submitting} onSelect={(target, on) => setSelection(current => setSelected(current, target, on))}/>)}
          </ul>
        </ScrollArea>
      </>}

      {results && <>
        <ScrollArea className="min-h-0 flex-1">
          <ul className="space-y-0.5">
            {results.map(result => <ResultRow key={result.relative_path} result={result} busy={submitting} onForce={item => void submit([item])}/>)}
          </ul>
        </ScrollArea>
        {summary && <p role="status" className="text-sm text-muted-foreground">
          已处理 {summary.done} 项{summary.unchanged ? `，${summary.unchanged} 项无需改动` : ''}
          {summary.conflicts ? `，${summary.conflicts} 项冲突未处理` : ''}{summary.failed ? `，${summary.failed} 项失败` : ''}。对话和记忆保持不变。
        </p>}
      </>}

      {failure && <p role="alert" className="rounded-md bg-state-failed-soft px-3 py-2 text-sm text-state-failed">
        {failure.lease ? <LeaseConflict lease={failure.lease}/> : failure.message}
      </p>}

      <DialogFooter className="flex-row flex-wrap justify-end">
        <Button variant={results ? 'default' : 'ghost'} disabled={submitting} onClick={() => onOpenChange(false)}>{results ? '完成' : '取消'}</Button>
        {changes && !blocked && !results && entries.length > 0 && !nothing && (
          <Button disabled={submitting || items.length === 0} onClick={() => void submit(items)}>
            {submitting ? (undoing ? '正在撤回' : '正在撤销') : `${undoing ? '撤回' : '撤销'}选中的 ${items.length} 项`}
          </Button>
        )}
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
