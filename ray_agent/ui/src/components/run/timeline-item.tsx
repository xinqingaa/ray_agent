import {Fragment, useId, useRef, useState, type ReactNode} from 'react'
import {ArrowUpRight, Check, ChevronRight, Copy, FileText, Loader2, Pencil, Play, Quote, RotateCw, Square, X} from '@/components/ui/icons'
import {ContextMenuSurface} from '@/components/ui/context-menu'
import {menuItem, selectedTextWithin, type MenuEntry} from '@/lib/context-menu-policy'
import {copyText} from '@/lib/clipboard'
import type {FileView, RunView, StreamProgressState, StreamingDraft, TimelineItem, ToolCallView, TurnView} from '@/lib/session-view'
import {buildNormalMilestones, collectExecutionStats, formatDevToolTarget, formatExecutionHeader, groupProcessBlocks, hasTurnThinking, isInternalToolCall, normalToolVerb, processBlockOpen, type TimelineRow} from '@/lib/process-blocks'
import {formatCostAmounts, formatExactCostAmounts, hasAnyCost, type CostAmounts} from '@/lib/api/usage'
import {ApprovalCard} from './approval-card'
import {AskCard} from './ask-card'
import {DeliveryCard} from './delivery-card'
import {PreviewCard, UnifiedHtmlArtifactCard} from './preview-card'
import type {ManagedPreview} from '@/lib/api/managed-previews'
import {FinalReply, NarrationBlock, UserMessage, CopyIconButton} from './messages'
import {DocumentCitedReply} from './document-citations'
import type {KnowledgeReference} from '@/lib/api/types'
import type {DraftReference} from '@/lib/drafts'
import {AttemptNotice, CompactionNotice, ProtectionNotice} from './notices'
import {ReasoningDisclosure} from './reasoning-disclosure'
import {formatDuration, formatFullDateTime, formatMessageTime, formatTokens} from './format'
import {RunReferences} from './run-references'
import {RunEndBar} from './run-end-bar'
import {RunStatusBar} from './status-bar'
import {ResultTagRow} from './run-result-tags'
import {TOOL_STATUS, TONE_TEXT} from './status-meta'
import {useDeveloperMode} from '@/hooks/use-developer-mode'
import {cn} from '@/lib/utils'
import type {MarkdownContentProps} from '@/components/markdown-content'

type WorkspaceFileLinks = Pick<MarkdownContentProps, 'workspaceRootPath' | 'workspaceRootId' | 'onOpenWorkspaceFile' | 'allowedLoopbackUrls'>
type PreviewItem = Extract<TimelineItem, {kind: 'preview'}>

export type TimelineHandlers = WorkspaceFileLinks & {
  sessionId?: string
  selectedCallId?: string | null
  onOpenCall?: (callId: string) => void
  onOpenRunDetails?: (runId: string) => void
  onPreviewFile?: (file: FileView) => void
  onFullscreenPreviewFile?: (file: FileView) => void
  onOpenPreview?: (previewId: string, item?: Extract<TimelineItem, {kind: 'preview'}>) => void
  onOpenPreviewFullscreen?: (previewId: string, item?: Extract<TimelineItem, {kind: 'preview'}>) => void
  onRestorePreview?: (previewId: string, item?: Extract<TimelineItem, {kind: 'preview'}>) => void
  getPreviewMenuEntries?: (previewId: string, item?: Extract<TimelineItem, {kind: 'preview'}>, htmlFile?: FileView) => MenuEntry[] | undefined
  restoringPreviewId?: string | null
  managedPreviews?: ReadonlyMap<string, ManagedPreview>
  managedPreviewsLoaded?: boolean
  onDownloadFile?: (file: FileView) => void
  onDownloadAll?: (files: FileView[]) => void
  onRetry?: (text: string, runId: string) => void
  /** 只给这一次失败显示重试；不传则凡是失败都可重试。 */
  retryRunId?: string | null
  onContinue?: (runId: string) => void
  /** 只给这一次停下/中断/有进度的失败显示继续；不传且传了 onContinue 时则由条目自身决定。 */
  continueRunId?: string | null
  continuingRunId?: string | null
  hasUnconsumedInput?: (runId: string) => boolean
  consumedPlanRuns?: {has: (runId: string) => boolean}
  planAction?: (runId: string) => ReactNode
  hasPriorTools?: (runId: string) => boolean
  onApprove?: (callId: string) => void
  onReject?: (callId: string) => void
  /** 正在提交审批的调用 */
  approvalSubmitting?: {callId: string; decision: 'approve' | 'reject'} | null
  /** W6：正在增量生成的条目 id */
  streamingItemId?: string | null
  /** 工作区会话：在最终回复下展示本次参考 */
  showRunReferences?: boolean
  onToggleReferences?: (trigger: HTMLButtonElement, open: boolean, settled?: boolean) => void
  onInspectReferences?: (payload: {runId: string; replyText: string}) => void
  inspectedReferencesRunId?: string | null
  workspaceId?: string
  sourceRefresh?: number
  onOpenSource?: (reference: KnowledgeReference) => void
  onQuoteSource?: (reference: DraftReference) => void
  renderMemoryNotice?: (runId: string) => ReactNode
  /** 无最终回复时的底部运行动作（如已停止/失败运行的文件撤销） */
  renderRunActions?: (runId: string) => ReactNode
  /** 最终回复顶部的紧凑改动摘要（如工作区文件改动与撤销） */
  renderRunTopSummary?: (runId: string) => ReactNode
  /** 把回复里选中的文字以引用形式放进输入框；没有输入框时不给出回复的引用项 */
  quoteText?: (text: string) => void
  /** 把用户消息的文字填回输入框；没有输入框时不给出该项 */
  fillDraft?: (text: string) => void
  highlightedRunId?: string | null
}

function workspaceFileLinks(handlers?: TimelineHandlers): WorkspaceFileLinks {
  const {workspaceRootPath, workspaceRootId, onOpenWorkspaceFile, allowedLoopbackUrls} = handlers ?? {}
  return {workspaceRootPath, workspaceRootId, onOpenWorkspaceFile, allowedLoopbackUrls}
}

/** 引用为 Markdown 块引用：每行加 `> `，便于在输入框里继续编辑。 */
export function quoteAsMarkdown(text: string) {
  return text.split('\n').map(line => `> ${line}`).join('\n')
}

/**
 * Agent 回复（最终回复与旁白）的菜单。复制全文与 Markdown 原文；有选中文字时先给复制选中与引用到输入框。
 * 回复内的链接、代码块等更内层的表面先接管右键。
 */
function ReplyMenu({text, quote, children}: {text: string; quote?: (text: string) => void; children: ReactNode}) {
  const body = useRef<HTMLDivElement>(null)
  const entries = (): MenuEntry[] => {
    const node = body.current
    const selected = node ? selectedTextWithin(node).trim() : ''
    const plain = node?.querySelector('.markdown-content')?.textContent || text
    return [
      ...(selected ? [
        menuItem('复制选中内容', Copy, () => copyText(selected)),
        ...(quote ? [menuItem('引用到输入框', Quote, () => quote(quoteAsMarkdown(selected)))] : []),
        {type: 'separator'} as const,
      ] : []),
      menuItem('复制全文', Copy, () => copyText(plain)),
      menuItem('复制为 Markdown', FileText, () => copyText(text)),
    ]
  }
  return <ContextMenuSurface items={entries}><div ref={body} className="contents">{children}</div></ContextMenuSurface>
}

function RunResultTags({topSummary}: {
  topSummary?: ReactNode
}) {
  if (!topSummary) return null
  return <ResultTagRow>{topSummary}</ResultTagRow>
}

function normalizedPath(path: string | undefined): string {
  return path?.replaceAll('\\', '/').split('/').filter(part => part && part !== '.').join('/') ?? ''
}

function matchHtmlArtifacts(previews: PreviewItem[], deliveredFiles: FileView[]): Map<string, FileView> {
  const files = new Map(deliveredFiles.filter(file => /\.html?$/i.test(file.filename)).map(file => [file.id, file]))
  const matches = new Map<string, FileView>()
  const matchBy = (predicate: (file: FileView, paths: string[]) => boolean) => {
    for (const preview of previews) {
      if (matches.has(preview.id)) continue
      const paths = [normalizedPath(preview.relativePath), normalizedPath(preview.entryPath)].filter(Boolean)
      const candidates = [...files.values()].filter(file => predicate(file, paths))
      if (candidates.length !== 1) continue
      matches.set(preview.id, candidates[0])
      files.delete(candidates[0].id)
    }
  }
  const staticPreviews = previews.filter(preview => preview.previewKind === 'static')
  const soleHtml = files.size === 1 ? files.values().next().value : undefined
  matchBy((file, paths) => paths.includes(normalizedPath(file.relativePath)))
  matchBy((file, paths) => paths.some(path => path.split('/').at(-1)?.toLowerCase() === file.filename.toLowerCase()))
  if (staticPreviews.length === 1 && soleHtml && files.has(soleHtml.id) && !matches.has(staticPreviews[0].id)) {
    matches.set(staticPreviews[0].id, soleHtml)
  }
  return matches
}

function FinalRunOutputs({outputs, previews, deliveredFiles, handlers}: {
  outputs: TimelineItem[]; previews: PreviewItem[]; deliveredFiles: FileView[]; handlers: TimelineHandlers
}) {
  const matched = matchHtmlArtifacts(previews, deliveredFiles)
  const mergedIds = new Set([...matched.values()].map(file => file.id))
  return <div className="space-y-2.5 pt-0.5">
    {outputs.map(output => {
      if (output.kind === 'delivery') {
        const files = output.files.filter(file => !mergedIds.has(file.id))
        return files.length ? <TimelineItemView key={output.id} item={{...output, files}} handlers={handlers}/> : null
      }
      const file = matched.get(output.id)
      if (output.kind !== 'preview' || !file) return <TimelineItemView key={output.id} item={output} handlers={handlers}/>

      const {previewId} = output
      const live = handlers.managedPreviews?.get(previewId) ?? null
      return <UnifiedHtmlArtifactCard key={output.id} file={file} name={output.name}
        previewKind={output.previewKind} note={output.note} live={live}
        missing={Boolean(handlers.managedPreviewsLoaded && !live)} restoring={handlers.restoringPreviewId === previewId}
        menuEntries={handlers.getPreviewMenuEntries?.(previewId, output, file)}
        onOpenPreview={handlers.onOpenPreview ? () => handlers.onOpenPreview?.(previewId, output) : undefined}
        onOpenFullscreen={handlers.onOpenPreviewFullscreen ? () => handlers.onOpenPreviewFullscreen?.(previewId, output) : undefined}
        onDownload={handlers.onDownloadFile ? () => handlers.onDownloadFile?.(file) : undefined}
        onRestore={handlers.onRestorePreview ? () => handlers.onRestorePreview?.(previewId, output) : undefined}/>
    })}
  </div>
}

/**
 * 同一运行的预览和交付在最终回复集中展示。尚未产出最终回复的成果保留在事件发生位置。
 */
function separateFinalRunOutputs(items: TimelineItem[]): {
  timeline: TimelineItem[]
  outputsByFinalId: Map<string, TimelineItem[]>
} {
  const finalIndexByRun = new Map<string, {index: number; id: string}>()
  items.forEach((item, index) => {
    if (item.kind === 'final' && item.runId) {
      finalIndexByRun.set(item.runId, {index, id: item.id})
    }
  })
  if (finalIndexByRun.size === 0) {
    return {timeline: items, outputsByFinalId: new Map()}
  }
  const outputsByFinalId = new Map<string, TimelineItem[]>()
  const timeline = items.filter((item, index) => {
    if (!item.runId || (item.kind !== 'delivery' && item.kind !== 'preview')) return true
    const final = finalIndexByRun.get(item.runId)
    if (!final || index >= final.index) return true
    const collected = outputsByFinalId.get(final.id)
    if (collected) collected.push(item)
    else outputsByFinalId.set(final.id, [item])
    return false
  })
  return {timeline, outputsByFinalId}
}

/** 按条目类型分派到对应组件；会话页与组件状态目录共用 */
export function TimelineItemView({
  item,
  handlers = {},
  metrics,
  runActions,
  runTopSummary,
  attachedOutputs = [],
  run,
}: {
  item: TimelineItem
  handlers?: TimelineHandlers
  metrics?: ReactNode
  runActions?: ReactNode
  runTopSummary?: ReactNode
  attachedOutputs?: TimelineItem[]
  run?: RunView
}) {
  const streaming = handlers.streamingItemId === item.id
  const links = workspaceFileLinks(handlers)
  switch (item.kind) {
    case 'user': {
      const entries: MenuEntry[] = [
        ...(item.text ? [menuItem('复制', Copy, () => copyText(item.text))] : []),
        ...(item.text && handlers.fillDraft ? [menuItem('填回输入框', Pencil, () => handlers.fillDraft?.(item.text))] : []),
      ]
      return <ContextMenuSurface items={entries}><div className="contents"><UserMessage text={item.text} at={item.at} skillName={item.skill?.id} skillVersion={item.skill?.version} runId={item.runId ?? undefined} workspaceId={handlers.workspaceId} attachments={item.attachments} injected={item.injected} onPreview={handlers.onPreviewFile}/></div></ContextMenuSurface>
    }
    case 'narration':
      return <ReplyMenu text={item.text} quote={handlers.quoteText}><NarrationBlock text={item.text} streaming={streaming} deliveredFiles={item.deliveredFiles} onDownloadFile={handlers.onDownloadFile} {...links}/></ReplyMenu>
    case 'tools':
      return <ExecutionGroupView rows={[{type: 'item', item}]} run={run} handlers={handlers}
        settled={!item.calls.some(call => call.status === 'running')}/>
    case 'ask':
      return <AskCard question={item.question} answered={item.answered}/>
    case 'approval': {
      const submitting = handlers.approvalSubmitting?.callId === item.call.callId ? handlers.approvalSubmitting.decision : null
      return (
        <ApprovalCard
          call={item.call}
          status={item.status}
          decidedAt={item.decidedAt}
          submitting={submitting}
          workspaceRootPath={handlers.workspaceRootPath}
          onApprove={handlers.onApprove ? () => handlers.onApprove?.(item.call.callId) : undefined}
          onReject={handlers.onReject ? () => handlers.onReject?.(item.call.callId) : undefined}
          onOpen={handlers.onOpenCall ? () => handlers.onOpenCall?.(item.call.callId) : undefined}
        />
      )
    }
    case 'delivery':
      return (
        <DeliveryCard
          files={item.files}
          note={item.note}
          onPreview={handlers.onPreviewFile}
          onFullscreenPreview={handlers.onFullscreenPreviewFile}
          onDownload={handlers.onDownloadFile}
          onDownloadAll={handlers.onDownloadAll}
        />
      )
    case 'preview': {
      const live = handlers.managedPreviews?.get(item.previewId) ?? null
      const missing = Boolean(handlers.managedPreviewsLoaded && !live)
      return (
        <PreviewCard
          name={item.name}
          previewKind={item.previewKind}
          note={item.note}
          live={live}
          missing={missing}
          restoring={handlers.restoringPreviewId === item.previewId}
          menuEntries={handlers.getPreviewMenuEntries?.(item.previewId, item)}
          onOpen={handlers.onOpenPreview ? () => handlers.onOpenPreview?.(item.previewId, item) : undefined}
          onOpenFullscreen={handlers.onOpenPreviewFullscreen ? () => handlers.onOpenPreviewFullscreen?.(item.previewId, item) : undefined}
          onRestore={handlers.onRestorePreview ? () => handlers.onRestorePreview?.(item.previewId, item) : undefined}
        />
      )
    }
    case 'compaction':
      return (
        <CompactionNotice
          beforeTokens={item.beforeTokens}
          afterTokens={item.afterTokens}
          summarizedTurns={item.summarizedTurns}
          trigger={item.trigger}
        />
      )
    case 'attempt': {
      const hasPartial = Boolean(item.partialText || item.partialReasoning)
      if (!hasPartial) {
        return <AttemptNotice attempt={item.attempt} reason={item.reason} retried={item.retried} chars={item.chars}/>
      }
      return (
        <div className="min-w-0 space-y-2">
          {item.partialReasoning && <ReasoningDisclosure content={item.partialReasoning}/>}
          {item.partialText && (
            <ReplyMenu text={item.partialText} quote={handlers.quoteText}>
              <div className="opacity-75">
                <FinalReply text={item.partialText} {...links}/>
              </div>
            </ReplyMenu>
          )}
          <AttemptNotice attempt={item.attempt} reason={item.reason} retried={item.retried} chars={item.chars}/>
        </div>
      )
    }
    case 'protection':
      return <ProtectionNotice message={item.message} state={item.state}/>
    case 'final': {
      const timeText = !streaming ? formatMessageTime(item.at) : ''
      const fullTime = formatFullDateTime(item.at)
      const deliveredFiles = [...new Map(attachedOutputs.flatMap(output =>
        output.kind === 'delivery' ? output.files.map(file => [file.id, file] as const) : [])).values()]
      const previews = attachedOutputs.filter(output => output.kind === 'preview')
      const copyAction = !streaming && item.text ? <CopyIconButton text={item.text} label="复制回复"/> : null
      const timeNode = timeText && (
        <time className="text-[11.5px] font-[400] text-faint tabular-nums" dateTime={item.at ? new Date(item.at).toISOString() : undefined} title={fullTime}>
          {timeText}
        </time>
      )
      const hasRunRefs = Boolean(handlers.showRunReferences && item.runId && !streaming)
      const isHighlighted = Boolean(item.runId && handlers.highlightedRunId === item.runId)
      return (
        <ReplyMenu text={item.text} quote={handlers.quoteText}>
          <div className={cn('min-w-0 space-y-2.5 rounded-xl transition-colors', isHighlighted && 'citation-pulse-highlight px-2 -mx-2 py-1')}>
            <span id={item.runId ? `reply-${item.runId}` : undefined} className="block scroll-mt-3"/>
            {!streaming && runTopSummary && (
              <RunResultTags topSummary={runTopSummary}/>
            )}
            <DocumentCitedReply text={item.text} summary={item.summary} streaming={streaming} deliveredFiles={item.deliveredFiles}
              onDownloadFile={handlers.onDownloadFile} runId={item.runId} workspaceId={handlers.workspaceId}
              onOpen={handlers.onOpenSource} onQuote={handlers.onQuoteSource} sourceRefresh={handlers.sourceRefresh} {...links}/>
            {attachedOutputs.length > 0 && (
              <FinalRunOutputs outputs={attachedOutputs} previews={previews} deliveredFiles={deliveredFiles} handlers={handlers}/>
            )}
            {hasRunRefs ? (
              <RunReferences runId={item.runId!} replyText={item.text} hideWhenEmpty
                workspaceId={handlers.workspaceId} onOpenSource={handlers.onOpenSource} sourceRefresh={handlers.sourceRefresh}
                onToggle={handlers.onToggleReferences}
                onInspect={handlers.onInspectReferences}
                active={handlers.inspectedReferencesRunId === item.runId}
                memoryNotice={handlers.renderMemoryNotice?.(item.runId!)}
                actions={copyAction} trailingActions={<>{timeNode}{runActions}</>} metrics={metrics}/>
            ) : (copyAction || timeNode || runActions || metrics) ? (
              <div className="flex min-w-0 flex-wrap items-center gap-x-2 pt-0.5">
                {copyAction}
                {timeNode}
                {runActions}
                {metrics && <div className="ml-auto min-w-0">{metrics}</div>}
              </div>
            ) : null}
          </div>
        </ReplyMenu>
      )
    }
    case 'run_end': {
      const planConsumed = item.status === 'failed' && !!item.runId && !!handlers.consumedPlanRuns?.has(item.runId)
      const hasUnconsumed = !!item.runId && !!handlers.hasUnconsumedInput?.(item.runId)
      const onRetry = handlers.onRetry && (handlers.retryRunId == null || handlers.retryRunId === item.runId) ? (text: string) => handlers.onRetry?.(text, item.runId ?? '') : undefined
      const onContinue = handlers.onContinue && item.runId && (handlers.continueRunId == null || handlers.continueRunId === item.runId)
        ? () => handlers.onContinue?.(item.runId!)
        : undefined
      // 与终态条的重试按钮同一条件：失败、未被计划接受、非未消费输入、有原文可重发
      const retryText = item.status === 'failed' && !planConsumed && !hasUnconsumed && onRetry && item.retryText ? item.retryText : null
      const entries: MenuEntry[] = []
      if (onContinue) entries.push(menuItem('继续任务', Play, onContinue))
      if (retryText && onRetry) entries.push(menuItem('重试', RotateCw, () => onRetry(retryText)))
      return <ContextMenuSurface items={entries}><div className="contents"><RunEndBar status={item.status} reasonText={item.reasonText} retryText={item.retryText}
        planAction={item.runId && handlers.planAction?.(item.runId)} priorTools={!!item.runId && handlers.hasPriorTools?.(item.runId)}
        planConsumed={planConsumed} hasUnconsumedInput={hasUnconsumed} onContinue={onContinue}
        continuing={!!item.runId && handlers.continuingRunId === item.runId} onRetry={onRetry}/></div></ContextMenuSurface>
    }
  }
}

function DeveloperThinkingRow({turn}: {turn: TurnView}) {
  const [open, setOpen] = useState(false)
  const id = useId()
  const content = turn.reasoningContent?.trim()
  if (!content) return null
  const hasDuration = turn.modelMs != null && turn.modelMs >= 500
  const hasTokens = (turn.usage?.reasoning ?? 0) > 0
  return <div className="min-w-0">
    <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}
      className="ui-collapsible-trigger flex min-h-8 w-full items-center gap-2 px-2.5 py-1.5 text-left transition-colors duration-(--motion-fast) hover:bg-muted/55 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
      <ChevronRight className="ui-collapsible-chevron-side size-3 shrink-0 text-faint" aria-hidden/>
      <span className="inline-flex h-4.5 items-center rounded bg-muted px-1.5 font-mono text-[10.5px] font-medium text-muted-foreground">
        Turn {turn.index}
      </span>
      <span className="text-[11.5px] font-medium text-muted-foreground">思考</span>
      <span className="ml-auto flex shrink-0 items-center gap-1.5 font-mono text-[11px] text-faint tabular-nums">
        {hasDuration && <span>{formatDuration(turn.modelMs!)}</span>}
        {hasDuration && hasTokens && <span aria-hidden>·</span>}
        {hasTokens && <span>{formatTokens(turn.usage?.reasoning)} tok</span>}
      </span>
    </button>
    <div id={id} hidden={!open} className="max-h-56 overflow-y-auto border-t border-border/45 bg-background/75 px-3 py-2 font-sans text-[12px] leading-[1.68] text-muted-foreground whitespace-pre-wrap wrap-anywhere">
      {content}
    </div>
  </div>
}

function DeveloperToolRow({call, handlers}: {call: ToolCallView; handlers?: TimelineHandlers}) {
  const status = TOOL_STATUS[call.status]
  const StatusIcon = status.icon
  const selected = handlers?.selectedCallId === call.callId
  const duration = call.durationMs != null ? formatDuration(call.durationMs) : ''
  const target = formatDevToolTarget(call.target, handlers?.workspaceRootPath)
  const error = ['failed', 'denied', 'cancelled'].includes(call.status) ? call.result?.error : undefined
  return <div className="min-w-0">
    <button
      type="button"
      onClick={() => handlers?.onOpenCall?.(call.callId)}
      className={cn(
        'group/devtool flex min-h-8 w-full items-center gap-2 px-2.5 py-1.5 text-left font-mono text-[11.5px] outline-none transition-colors duration-(--motion-fast) hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
        selected && 'bg-signal-soft/55 text-foreground shadow-[inset_2px_0_0_var(--signal)]',
      )}
    >
      <StatusIcon className={cn('size-3 shrink-0', TONE_TEXT[status.tone])} strokeWidth={2.4} aria-hidden/>
      <span className="shrink-0 font-medium text-foreground/90">{call.name}</span>
      {target ? (
        <span className="min-w-0 flex-1 truncate text-muted-foreground/90" title={call.argSummary || call.target}>{target}</span>
      ) : (
        <span className="flex-1"/>
      )}
      {call.result?.truncated && <span className="shrink-0 rounded bg-state-waiting-soft px-1 text-[10px] font-sans text-state-waiting">截断</span>}
      {duration && <span className={cn('shrink-0 tabular-nums text-[11px]', call.status === 'running' ? 'text-state-running' : 'text-faint')}>{duration}</span>}
      <ArrowUpRight className="size-3 shrink-0 text-faint opacity-45 transition-opacity group-hover/devtool:opacity-100" aria-hidden/>
    </button>
    {error && <div className="border-t border-state-failed/15 bg-state-failed-soft/35 px-7 py-1 text-[11px] font-sans text-state-failed truncate" title={error}>{error}</div>}
  </div>
}

const MILESTONE_STATUS = {
  succeeded: {icon: Check, tone: 'success', label: '已成功'},
  failed: {icon: X, tone: 'failed', label: '未成功'},
  stopped: {icon: X, tone: 'stopped', label: '未完成'},
  running: {icon: Loader2, tone: 'running', label: '进行中'},
} as const

function NormalMilestone({milestone, handlers}: {
  milestone: ReturnType<typeof buildNormalMilestones>[number]; handlers?: TimelineHandlers
}) {
  const {icon: StatusIcon, tone, label} = MILESTONE_STATUS[milestone.status]
  const callId = milestone.inspectCallId
  const rowClass = 'inline-flex items-center gap-2 py-0.5 text-[12.5px] leading-5 text-muted-foreground'
  const contents = <>
    <StatusIcon aria-hidden className={cn('size-3 shrink-0', TONE_TEXT[tone], tone === 'running' && 'motion-safe:animate-spin')}/>
    <span className="sr-only">{label}：</span>
    <span>{milestone.label}</span>
  </>
  return <div className="min-w-0">
    {callId && handlers?.onOpenCall ? (
      <button type="button" onClick={() => handlers.onOpenCall?.(callId)}
        className={cn(rowClass, 'group/mile w-fit max-w-full rounded-sm pr-1 text-left outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring')}>
        {contents}
        <ChevronRight className="size-3 shrink-0 text-faint opacity-0 transition-opacity group-hover/mile:opacity-100" aria-hidden/>
      </button>
    ) : <div className={rowClass}>{contents}</div>}
    {milestone.errorNote && <div className="truncate pl-5 text-[11px] text-state-failed" title={milestone.errorNote}>{milestone.errorNote}</div>}
  </div>
}

function executionTurnIndex(row: TimelineRow): number | null {
  return row.type === 'process' ? row.block.turnIndex : row.item.kind === 'tools' ? row.item.turnIndex : null
}

function ExecutionGroupView({rows, settled, revealSettled, handlers, liveCost, liveVerb, run, liveReasoning}: {
  rows: readonly TimelineRow[]
  settled: boolean
  revealSettled?: boolean
  handlers?: TimelineHandlers
  liveCost?: CostAmounts
  liveVerb?: string
  run?: RunView
  liveReasoning?: ReactNode
}) {
  const {visibility} = useDeveloperMode()
  const developer = visibility.toolDetails
  const panelId = useId()
  const [override, setOverride] = useState<boolean | null>(null)
  const items = rows.flatMap(row => row.type === 'process' ? row.block.items : [row.item])
  const streamItem = items.find(item => item.kind === 'narration' && item.id === handlers?.streamingItemId)
  const soloLiveStream = items.length === 1 && streamItem?.kind === 'narration'
  const open = processBlockOpen(settled && !revealSettled, override, Boolean(streamItem))
  const [visited, setVisited] = useState(open)
  if (open && !visited) setVisited(true)

  if (soloLiveStream) {
    return (
      <div className="min-w-0 space-y-2.5">
        {liveReasoning}
        <ReplyMenu text={streamItem.text} quote={handlers?.quoteText}>
          <FinalReply text={streamItem.text} streaming deliveredFiles={streamItem.deliveredFiles}
            onDownloadFile={handlers?.onDownloadFile} {...workspaceFileLinks(handlers)}/>
        </ReplyMenu>
      </div>
    )
  }

  const stats = collectExecutionStats(rows, run)
  const calls = items.flatMap(item => item.kind === 'tools' ? item.calls : [])
  const visibleCalls = calls.filter(call => !(isInternalToolCall(call) && call.status !== 'failed'))
  const visibleNonToolItems = items.filter(item =>
    item.kind !== 'tools' && !(item.kind === 'narration' && visibleCalls.length > 0 && item.id !== handlers?.streamingItemId),
  )
  const activeCall = visibleCalls.findLast(call => call.status === 'running') ?? calls.findLast(call => call.status === 'running')
  const verb = liveVerb ?? (activeCall ? '正在' + normalToolVerb(activeCall) : undefined)
  const turns = new Map(run?.turns.filter(hasTurnThinking).map(turn => [turn.index, turn]))
  const collectThinking = () => {
    const picked: TurnView[] = []
    const seen = new Set<number>()
    for (const row of rows) {
      const idx = executionTurnIndex(row)
      if (idx == null || seen.has(idx)) continue
      const turn = turns.get(idx)
      if (turn) { seen.add(idx); picked.push(turn) }
    }
    if (!picked.length) return null
    const texts = picked.map(t => t.reasoningContent?.trim()).filter((t): t is string => Boolean(t))
    const totalMs = picked.reduce((sum, t) => sum + (t.modelMs ?? 0), 0)
    const totalTokens = picked.reduce((sum, t) => sum + (t.usage?.reasoning ?? 0), 0)
    return {
      content: texts.join('\n\n') || null,
      modelMs: totalMs > 0 ? totalMs : null,
      tokens: totalTokens > 0 ? totalTokens : null,
    }
  }

  // 纯思考回合（无可见工具/旁白）严格单层呈现：一次点击直达思考正文，绝不再包一层折叠。
  if (settled && visibleCalls.length === 0 && visibleNonToolItems.length === 0 && !liveReasoning) {
    const pureThinking = collectThinking()
    if (!pureThinking?.content) return null
    return (
      <ReasoningDisclosure
        label="已思考"
        content={pureThinking.content}
        reasoningTokens={pureThinking.tokens}
        modelMs={pureThinking.modelMs}
      />
    )
  }

  const milestonesList = developer ? [] : buildNormalMilestones(rows)
  const milestones = developer || !visited ? null : new Map(milestonesList.map(milestone => [milestone.id, milestone]))
  const mergedNormalThinking = !developer && visited ? collectThinking() : null
  const seenDevTurns = new Set<number>()
  const visibleStats = visibleCalls.length !== stats.toolCount
    ? {...stats, toolCount: visibleCalls.length}
    : stats

  return (
    <div>
      <button type="button" aria-expanded={open} aria-controls={panelId} onClick={() => setOverride(!open)}
        className="ui-collapsible-trigger inline-flex min-h-7 w-fit max-w-full items-center gap-2 rounded-md px-1.5 text-left text-meta font-[400] text-muted-foreground outline-none transition-colors duration-(--motion-fast) hover:bg-muted/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
        <ChevronRight className="ui-collapsible-chevron-side size-3.5 shrink-0 text-faint" aria-hidden/>
        {!settled && <span className="size-1.5 shrink-0 rounded-full bg-state-running" aria-hidden/>}
        <span className={cn('min-w-0 truncate', !settled && 'text-shimmer', developer && 'font-mono text-[12px] tabular-nums')}>
          {formatExecutionHeader(visibleStats, {developer, liveVerb: verb, settled, milestoneCount: developer ? undefined : milestonesList.length})}
        </span>
        {!settled && hasAnyCost(liveCost) && <span className="shrink-0 text-faint tabular-nums" title={'已完成模型请求的估算费用：' + formatExactCostAmounts(liveCost)}>· ≈{formatCostAmounts(liveCost)}</span>}
      </button>
      <div id={panelId} data-state={open ? 'open' : 'closed'} aria-hidden={!open || undefined} inert={!open} className="ui-collapsible-body">
        <div className="ui-collapsible-clip">
          {visited && (developer ? (
            <div className="mt-1.5 overflow-hidden rounded-lg border border-border/75 bg-muted/20 divide-y divide-border/45">
              {liveReasoning && <div className="px-2.5 py-1.5">{liveReasoning}</div>}
              {rows.map(row => {
                if (row.type === 'item' && row.item.kind !== 'tools') {
                  return <div key={row.item.id} className="px-2.5 py-1.5"><TimelineItemView item={row.item} handlers={handlers}/></div>
                }
                const turnIndex = executionTurnIndex(row)
                const turn = turnIndex == null || seenDevTurns.has(turnIndex) ? undefined : turns.get(turnIndex)
                if (turn) seenDevTurns.add(turn.index)
                const blockItems = row.type === 'process' ? row.block.items : [row.item]
                return <Fragment key={row.type === 'process' ? row.block.id : row.item.id}>
                  {turn && <DeveloperThinkingRow turn={turn}/>}
                  {blockItems.map(item => {
                    if (item.kind !== 'tools') {
                      if (item.kind === 'narration' && visibleCalls.length > 0 && item.id !== handlers?.streamingItemId) return null
                      return <div key={item.id} className="px-2.5 py-1.5"><TimelineItemView item={item} handlers={handlers}/></div>
                    }
                    return item.calls.map(call => isInternalToolCall(call) && call.status !== 'failed'
                      ? null
                      : <DeveloperToolRow key={call.callId} call={call} handlers={handlers}/>)
                  })}
                </Fragment>
              })}
            </div>
          ) : (
            <div className="mt-1.5 ml-[7px] flex flex-col gap-1 border-l border-border/65 pl-3.5">
              {mergedNormalThinking?.content && (
                <ReasoningDisclosure
                  content={mergedNormalThinking.content}
                  reasoningTokens={mergedNormalThinking.tokens}
                  modelMs={mergedNormalThinking.modelMs}
                />
              )}
              {liveReasoning}
              {rows.map(row => {
                if (row.type === 'item' && row.item.kind !== 'tools') {
                  if (row.item.kind === 'attempt' && row.item.reason === 'cancelled') {
                    return <p key={row.item.id} role="note" className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <Square className="size-3 shrink-0" aria-hidden/>模型请求已停止
                    </p>
                  }
                  return <TimelineItemView key={row.item.id} item={row.item} handlers={handlers}/>
                }
                const blockItems = row.type === 'process' ? row.block.items : [row.item]
                return <Fragment key={row.type === 'process' ? row.block.id : row.item.id}>
                  {blockItems.map(item => {
                    if (item.kind !== 'tools') {
                      // 已有明确里程碑时隐藏过渡性旁白正文，避免与步骤混成一团。
                      if (item.kind === 'narration' && milestonesList.length > 0 && item.id !== handlers?.streamingItemId) return null
                      return <TimelineItemView key={item.id} item={item} handlers={handlers}/>
                    }
                    return item.calls.map(call => {
                      const milestone = milestones?.get(call.callId)
                      return milestone ? <NormalMilestone key={milestone.id} milestone={milestone} handlers={handlers}/> : null
                    })
                  })}
                </Fragment>
              })}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

type ExecutionRow = Extract<TimelineRow, {type: 'item'}> | {
  type: 'execution'; id: string; runId: string | null; rows: TimelineRow[]; soloStream: boolean
}

function executionRows(items: TimelineItem[], runs: RunView[], streamingItemId?: string | null): ExecutionRow[] {
  const grouped = groupProcessBlocks(items)
  const represented = new Map<string, Set<number>>()
  for (const row of grouped) {
    if (row.type !== 'process' || !row.block.runId || row.block.turnIndex == null) continue
    const {runId, turnIndex} = row.block
    const indices = represented.get(runId) ?? new Set()
    indices.add(turnIndex)
    represented.set(runId, indices)
  }
  const thinkingByRun = new Map(runs.map(run => [run.id, run.turns.filter(turn =>
    hasTurnThinking(turn) && !represented.get(run.id)?.has(turn.index))]))
  const result: ExecutionRow[] = []
  const append = (row: TimelineRow, soloStream = false) => {
    const runId = row.type === 'process' ? row.block.runId : row.item.runId
    const previous = result.at(-1)
    if (!soloStream && previous?.type === 'execution' && !previous.soloStream && previous.runId === runId) {
      previous.rows.push(row)
    } else {
      const firstId = row.type === 'process' ? row.block.id : row.item.id
      result.push({type: 'execution', id: firstId, runId, rows: [row], soloStream})
    }
  }
  for (const row of grouped) {
    const runId = row.type === 'process' ? row.block.runId : row.item.runId
    const pendingThinking = runId ? thinkingByRun.get(runId) : undefined
    if (runId && pendingThinking?.length) {
      const nextTurn = row.type === 'process' ? row.block.turnIndex
        : row.item.kind === 'final' || row.item.kind === 'run_end' ? Infinity : null
      if (nextTurn != null) {
        while (pendingThinking.length && pendingThinking[0].index < nextTurn) {
          const {index} = pendingThinking.shift()!
          append({type: 'process', block: {id: 'thinking:' + runId + ':' + index, runId, turnIndex: index, items: []}})
        }
      }
    }
    if (row.type === 'process') {
      const [first] = row.block.items
      append(row, row.block.items.length === 1 && first.kind === 'narration' && first.id === streamingItemId)
    } else if (runId && (row.item.kind === 'compaction' || (row.item.kind === 'attempt' && !row.item.partialText && !row.item.partialReasoning))) {
      append(row)
    } else {
      result.push(row)
    }
  }
  return result
}

/** 连续执行记录共享同一条轨，交互条目、增量正文和最终回复各有独立位置。 */
export function Timeline({items, runs = [], streaming, liveProgress, activeStatus, handlers, className, showCost, sessionCost}: {
  items: TimelineItem[]
  runs?: RunView[]
  streaming?: StreamingDraft | null
  liveProgress?: StreamProgressState | null
  activeStatus?: ReactNode
  showCost?: boolean
  sessionCost?: CostAmounts | number | null
  handlers?: TimelineHandlers
  className?: string
}) {
  const [liveReasoningOverrides, setLiveReasoningOverrides] = useState<Record<string, boolean>>({})
  const {timeline: displayItems, outputsByFinalId} = separateFinalRunOutputs(items)
  const rows = executionRows(displayItems, runs, handlers?.streamingItemId)
  const legacyFinal = rows.findLastIndex(row => row.type === 'item' && row.item.kind === 'final' && !row.item.runId)
  const latestRunId = items.findLast(item => item.runId)?.runId
  const positions = new Map<string, {last: number; final?: number; end?: number}>()
  rows.forEach((row, index) => {
    const runId = row.type === 'execution' ? row.runId : row.item.runId
    if (!runId) return
    const position = positions.get(runId) ?? {last: index}
    position.last = index
    if (row.type === 'item' && row.item.kind === 'final') position.final = index
    if (row.type === 'item' && row.item.kind === 'run_end') position.end = index
    positions.set(runId, position)
  })
  const anchors = new Map<number, RunView>()
  const unanchored: RunView[] = []
  for (const run of runs) {
    const position = positions.get(run.id)
    if (!position) {
      if (run.status === 'running' || run.status === 'waiting') unanchored.push(run)
      continue
    }
    const anchor = run.status === 'completed' ? position.final ?? position.last
      : run.status === 'running' || run.status === 'waiting' ? position.last
      : position.end ?? position.final ?? position.last
    anchors.set(anchor, run)
  }
  const liveCost = (run: RunView | undefined): CostAmounts | undefined => {
    if (!showCost || (run?.status !== 'running' && run?.status !== 'waiting')) return undefined
    const amounts: CostAmounts = {usd: run.costNanos ?? null, cny: run.costCnyNanos ?? null}
    return hasAnyCost(amounts) ? amounts : undefined
  }
  const metrics = (run: RunView, costInProcess = false) => (
    // 同一运行保持同一个列表 key，移动到最新过程/最终回复时保留已观察到的速度。
    // 进行中的状态词靠左、统计靠右，共用一行。
    <li key={`run-metrics:${run.id}`} className="flex flex-wrap items-center gap-x-3">
      {(run.status === 'running' || run.status === 'waiting') && activeStatus ? <div className="min-w-0 flex-1">{activeStatus}</div> : null}
      {!costInProcess && liveCost(run) != null && <span className="text-xs text-faint tabular-nums" title={`已完成模型请求的估算费用：${formatExactCostAmounts(liveCost(run))}`}>≈{formatCostAmounts(liveCost(run))}</span>}
      {handlers?.renderRunActions?.(run.id)}
      <RunStatusBar run={run} streaming={streaming} showCost={showCost} sessionCost={sessionCost} className="ml-auto"
        onOpenDetails={handlers?.onOpenRunDetails}/>
    </li>
  )
  const runsById = new Map(runs.map(r => [r.id, r]))

  // 实时思考区：有思考正文时固定渲染在当前回复上方，进入正文流式后原地过渡为已思考（不闪断消失）。
  const liveReasoningText = liveProgress?.reasoningText.trim() ?? ''
  const liveReasoningKey = liveProgress && liveReasoningText
    ? `${liveProgress.runId}:${liveProgress.turn}:${liveProgress.attempt}`
    : null
  const streamMatchesLiveReasoning = Boolean(
    liveProgress && liveReasoningText && streaming
    && streaming.runId === liveProgress.runId
    && streaming.turn === liveProgress.turn,
  )
  const liveReasoningNode = liveProgress && liveReasoningKey ? (
    <ReasoningDisclosure
      key={`live-reasoning:${liveReasoningKey}`}
      content={liveReasoningText}
      live={liveProgress.phase === 'reasoning' && !streamMatchesLiveReasoning}
      liveSince={liveProgress.reasoningStartedAt ?? liveProgress.startedAt}
      modelMs={streamMatchesLiveReasoning && liveProgress.reasoningStartedAt != null && liveProgress.updatedAt != null
        ? Math.max(0, liveProgress.updatedAt - liveProgress.reasoningStartedAt)
        : null}
      open={liveReasoningOverrides[liveReasoningKey] ?? false}
      onOpenChange={next => setLiveReasoningOverrides(prev => ({...prev, [liveReasoningKey]: next}))}
    />
  ) : null

  return (
    <ol className={className ?? 'flex min-w-0 flex-col gap-3.5'}>
      {rows.flatMap((row, index) => {
        const run = anchors.get(index)
        const itemRunId = row.type === 'item' ? row.item.runId : row.runId
        const itemRun = itemRunId ? runsById.get(itemRunId) : run
        const isCompletedFinal = run?.status === 'completed'
          && row.type === 'item'
          && row.item.kind === 'final'
          && Boolean(row.item.runId)
          && handlers?.streamingItemId !== row.item.id
        if (isCompletedFinal && row.type === 'item' && row.item.kind === 'final' && row.item.runId) {
          const topSummary = handlers?.renderRunTopSummary?.(run.id)
          return (
            <li key={row.item.id}>
              <TimelineItemView
                item={row.item}
                handlers={handlers}
                run={itemRun}
                runTopSummary={topSummary}
                attachedOutputs={outputsByFinalId.get(row.item.id)}
                runActions={topSummary ? undefined : handlers?.renderRunActions?.(run.id)}
                metrics={
                  <RunStatusBar
                    run={run}
                    streaming={streaming}
                    showCost={showCost}
                    sessionCost={sessionCost}
                    className="final-reply-metrics"
                    onOpenDetails={handlers?.onOpenRunDetails}
                  />
                }
              />
            </li>
          )
        }
        const attachLiveReasoning = Boolean(
          liveReasoningNode
          && streamMatchesLiveReasoning
          && row.type === 'execution'
          && row.rows.some(part => part.type === 'process' && part.block.items.some(item => item.id === handlers?.streamingItemId)),
        )
        const standaloneLiveReasoning = Boolean(
          liveReasoningNode
          && !streamMatchesLiveReasoning
          && run
          && run.id === liveProgress?.runId
          && (run.status === 'running' || run.status === 'waiting'),
        )
        const position = itemRunId ? positions.get(itemRunId) : undefined
        const settled = position?.final != null || position?.end != null
          || (!itemRunId && index < legacyFinal)
          || Boolean(itemRun && itemRun.status !== 'running' && itemRun.status !== 'waiting')
        const liveVerb = run?.id === liveProgress?.runId && liveProgress?.phase === 'reasoning' ? '正在思考'
          : run?.activity.kind === 'model' && liveProgress?.phase !== 'tool_call' && !streaming?.text ? '正在思考' : undefined
        const content = row.type === 'execution' ? (
          <li key={row.id}>
            <ExecutionGroupView rows={row.rows} settled={settled}
              revealSettled={itemRunId === latestRunId && position?.final == null}
              handlers={handlers} run={itemRun} liveCost={liveCost(run)} liveVerb={liveVerb}
              liveReasoning={attachLiveReasoning ? liveReasoningNode : undefined}/>
          </li>
        ) : (
          <li key={row.item.id}>
            <TimelineItemView
              item={row.item}
              handlers={handlers}
              run={itemRun}
              runTopSummary={row.item.kind === 'final' && row.item.runId ? handlers?.renderRunTopSummary?.(row.item.runId) : undefined}
              attachedOutputs={row.item.kind === 'final' ? outputsByFinalId.get(row.item.id) : undefined}
            />
          </li>
        )
        const result: ReactNode[] = [content]
        if (standaloneLiveReasoning && liveReasoningNode) {
          result.push(<li key={`live-reasoning-row:${liveReasoningKey}`}>{liveReasoningNode}</li>)
        }
        if (run) {
          result.push(metrics(run, row.type === 'execution' && !row.soloStream))
        }
        return result
      })}
      {unanchored.flatMap(run => {
        const list: ReactNode[] = []
        if (liveReasoningNode && !streamMatchesLiveReasoning && run.id === liveProgress?.runId) {
          list.push(<li key={`live-reasoning-row:${liveReasoningKey}`}>{liveReasoningNode}</li>)
        }
        list.push(metrics(run))
        return list
      })}
    </ol>
  )
}
