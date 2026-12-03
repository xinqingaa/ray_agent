import {useRef, useState, type ReactNode} from 'react'
import {ChevronRight, Copy, FileText, Pencil, Play, Quote, RotateCw} from '@/components/ui/icons'
import {ContextMenuSurface} from '@/components/ui/context-menu'
import {menuItem, selectedTextWithin, type MenuEntry} from '@/lib/context-menu-policy'
import {copyText} from '@/lib/clipboard'
import type {FileView, RunView, StreamProgressState, StreamingDraft, TimelineItem} from '@/lib/session-view'
import {foldSettledRuns, foldSummary, groupProcessBlocks, processBlockOpen, processSettled, processSummary, type FoldedRow, type ProcessBlock, type RunFold, type TimelineRow} from '@/lib/process-blocks'
import {formatCostAmounts, formatExactCostAmounts, hasAnyCost, type CostAmounts} from '@/lib/api/usage'
import {ApprovalCard} from './approval-card'
import {AskCard} from './ask-card'
import {DeliveryCard} from './delivery-card'
import {PreviewCard} from './preview-card'
import type {ManagedPreview} from '@/lib/api/managed-previews'
import {FinalReply, NarrationBlock, UserMessage, CopyIconButton} from './messages'
import {DocumentCitedReply} from './document-citations'
import type {KnowledgeReference} from '@/lib/api/types'
import type {DraftReference} from '@/lib/drafts'
import {AttemptNotice, CompactionNotice, ProtectionNotice} from './notices'
import {ReasoningDisclosure} from './reasoning-disclosure'
import {formatFullDateTime, formatMessageTime} from './format'
import {RunReferences} from './run-references'
import {RunEndBar} from './run-end-bar'
import {RunStatusBar} from './status-bar'
import {ToolGroup} from './tool-group'
import {useDeveloperMode} from '@/hooks/use-developer-mode'

export type TimelineHandlers = {
  sessionId?: string
  selectedCallId?: string | null
  onOpenCall?: (callId: string) => void
  onOpenRunDetails?: (runId: string) => void
  onPreviewFile?: (file: FileView) => void
  onFullscreenPreviewFile?: (file: FileView) => void
  onOpenPreview?: (previewId: string, item?: Extract<TimelineItem, {kind: 'preview'}>) => void
  onOpenPreviewFullscreen?: (previewId: string, item?: Extract<TimelineItem, {kind: 'preview'}>) => void
  onRestorePreview?: (previewId: string, item?: Extract<TimelineItem, {kind: 'preview'}>) => void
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

/** 总结本次交付的文件与项目预览，以单行极轻文字放在回复最顶部。 */
function formatOutputsSummary(outputs: readonly TimelineItem[]): string | null {
  if (!outputs.length) return null
  const filenames: string[] = []
  const previewNames: string[] = []
  for (const item of outputs) {
    if (item.kind === 'delivery') {
      for (const file of item.files) filenames.push(file.filename)
    } else if (item.kind === 'preview') {
      previewNames.push(item.name)
    }
  }
  const parts: string[] = []
  if (filenames.length > 0) {
    parts.push(filenames.length === 1 ? `交付 ${filenames[0]}` : `交付 ${filenames.length} 个文件`)
  }
  if (previewNames.length > 0) {
    parts.push(previewNames.length === 1 ? `预览「${previewNames[0]}」` : `预览 ${previewNames.length} 项`)
  }
  return parts.length ? parts.join(' · ') : null
}

const INTERACTIVE_BOUNDARIES = new Set<TimelineItem['kind']>(['user', 'ask', 'approval', 'protection'])

/**
 * 已产出最终回复的运行：将其最后一段执行过程中的 delivery/preview 提炼到最终回复下方展示，
 * 让上方的「执行过程」保持连贯一体，不再被中途的预览卡或交付卡劈成多段。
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
  const hoistedIndices = new Set<number>()
  const outputsByFinalId = new Map<string, TimelineItem[]>()
  for (const [runId, {index: finalIdx, id: finalId}] of finalIndexByRun) {
    let start = 0
    for (let i = finalIdx - 1; i >= 0; i--) {
      const cur = items[i]
      if (cur.runId && cur.runId !== runId) {
        start = i + 1
        break
      }
      if (cur.runId === runId && INTERACTIVE_BOUNDARIES.has(cur.kind)) {
        start = i + 1
        break
      }
    }
    const collected: TimelineItem[] = []
    for (let i = start; i < finalIdx; i++) {
      const cur = items[i]
      if (cur.runId === runId && (cur.kind === 'delivery' || cur.kind === 'preview')) {
        hoistedIndices.add(i)
        collected.push(cur)
      }
    }
    if (collected.length > 0) outputsByFinalId.set(finalId, collected)
  }
  if (hoistedIndices.size === 0) {
    return {timeline: items, outputsByFinalId}
  }
  return {
    timeline: items.filter((_, index) => !hoistedIndices.has(index)),
    outputsByFinalId,
  }
}

/** 按条目类型分派到对应组件；会话页与组件状态目录共用 */
export function TimelineItemView({
  item,
  handlers = {},
  metrics,
  runActions,
  runTopSummary,
  attachedOutputs,
  run,
  showTurnReasoning = false,
}: {
  item: TimelineItem
  handlers?: TimelineHandlers
  metrics?: ReactNode
  runActions?: ReactNode
  runTopSummary?: ReactNode
  attachedOutputs?: TimelineItem[]
  run?: RunView
  showTurnReasoning?: boolean
}) {
  const streaming = handlers.streamingItemId === item.id
  switch (item.kind) {
    case 'user': {
      const entries: MenuEntry[] = [
        ...(item.text ? [menuItem('复制', Copy, () => copyText(item.text))] : []),
        ...(item.text && handlers.fillDraft ? [menuItem('填回输入框', Pencil, () => handlers.fillDraft?.(item.text))] : []),
      ]
      return <ContextMenuSurface items={entries}><div className="contents"><UserMessage text={item.text} at={item.at} skillName={item.skill?.id} skillVersion={item.skill?.version} runId={item.runId ?? undefined} workspaceId={handlers.workspaceId} attachments={item.attachments} injected={item.injected} onPreview={handlers.onPreviewFile} onDownload={handlers.onDownloadFile}/></div></ContextMenuSurface>
    }
    case 'narration':
      return <ReplyMenu text={item.text} quote={handlers.quoteText}><NarrationBlock text={item.text} streaming={streaming} deliveredFiles={item.deliveredFiles} onDownloadFile={handlers.onDownloadFile}/></ReplyMenu>
    case 'tools':
      return <ToolGroup calls={item.calls} selectedCallId={handlers.selectedCallId} onOpen={handlers.onOpenCall}/>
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
      const hasPartial = item.reason === 'cancelled' && Boolean(item.partialText || item.partialReasoning)
      if (!hasPartial) {
        return <AttemptNotice attempt={item.attempt} reason={item.reason} retried={item.retried} chars={item.chars}/>
      }
      return (
        <div className="min-w-0 space-y-2">
          {item.partialReasoning && <ReasoningDisclosure content={item.partialReasoning}/>}
          {item.partialText && (
            <ReplyMenu text={item.partialText} quote={handlers.quoteText}>
              <div className="opacity-75">
                <FinalReply text={item.partialText}/>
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
      const finalTurn = showTurnReasoning && run?.turns.length ? run.turns[run.turns.length - 1] : undefined
      const timeText = !streaming ? formatMessageTime(item.at) : ''
      const fullTime = formatFullDateTime(item.at)
      const outputsNote = !streaming && attachedOutputs?.length ? formatOutputsSummary(attachedOutputs) : null
      const replyMeta = !streaming && (timeText || item.text) ? (
        <span className="inline-flex items-center gap-1.5 opacity-0 transition-opacity duration-(--motion-fast) group-hover/final:opacity-100 group-focus-within/final:opacity-100 [@media(hover:none)]:opacity-100 motion-reduce:transition-none">
          {item.text && <CopyIconButton text={item.text} label="复制回复"/>}
          {timeText && (
            <time className="text-xs font-[400] text-faint tabular-nums" dateTime={item.at ? new Date(item.at).toISOString() : undefined} title={fullTime}>
              {timeText}
            </time>
          )}
        </span>
      ) : null
      const hasRunRefs = Boolean(handlers.showRunReferences && item.runId && !streaming)
      return (
        <ReplyMenu text={item.text} quote={handlers.quoteText}>
          <div className="group/final min-w-0 space-y-2.5">
            <span id={item.runId ? `reply-${item.runId}` : undefined} className="block scroll-mt-3"/>
            {finalTurn && (
              <ReasoningDisclosure
                content={finalTurn.reasoningContent}
                reasoningTokens={finalTurn.usage?.reasoning}
                modelMs={finalTurn.modelMs}
              />
            )}
            {(runTopSummary || outputsNote) && (
              <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5 text-xs font-[400] text-faint">
                {runTopSummary}
                {outputsNote && <span className="min-w-0 truncate py-0.5 text-faint">{outputsNote}</span>}
              </div>
            )}
            <DocumentCitedReply text={item.text} summary={item.summary} streaming={streaming} deliveredFiles={item.deliveredFiles}
              onDownloadFile={handlers.onDownloadFile} runId={item.runId} workspaceId={handlers.workspaceId}
              onOpen={handlers.onOpenSource} onQuote={handlers.onQuoteSource} sourceRefresh={handlers.sourceRefresh}/>
            {attachedOutputs && attachedOutputs.length > 0 && (
              <div className="space-y-2.5 pt-0.5">
                {attachedOutputs.map(output => (
                  <TimelineItemView key={output.id} item={output} handlers={handlers} run={run}/>
                ))}
              </div>
            )}
            {hasRunRefs ? (
              <RunReferences runId={item.runId!} replyText={item.text} hideWhenEmpty
                workspaceId={handlers.workspaceId} onOpenSource={handlers.onOpenSource} sourceRefresh={handlers.sourceRefresh}
                onToggle={handlers.onToggleReferences}
                memoryNotice={handlers.renderMemoryNotice?.(item.runId!)}
                actions={<>{replyMeta}{runActions}</>} metrics={metrics}/>
            ) : (replyMeta || runActions || metrics) ? (
              <div className="flex min-w-0 flex-wrap items-center gap-x-2 pt-0.5">
                {replyMeta}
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

function ProcessBlockView({
  block,
  settled,
  streaming,
  handlers,
  liveCost,
  run,
  insideFold = false,
  liveReasoning,
}: {
  block: ProcessBlock
  settled: boolean
  streaming: boolean
  handlers?: TimelineHandlers
  liveCost?: CostAmounts
  run?: RunView
  insideFold?: boolean
  liveReasoning?: ReactNode
}) {
  const {visibility} = useDeveloperMode()
  const [override, setOverride] = useState<boolean | null>(null)
  const open = insideFold ? (override ?? true) : processBlockOpen(settled, override, streaming)
  const [visited, setVisited] = useState(open)
  if (open && !visited) setVisited(true)

  // 当前轮次尚未产生工具调用且正在流式输出：直接以正文样式流式呈现，结束切为 final 时零字号/颜色/容器跳变。
  const soloLiveStream = block.items.length === 1
    && block.items[0].kind === 'narration'
    && block.items[0].id === handlers?.streamingItemId
  if (soloLiveStream) {
    const streamItem = block.items[0] as Extract<TimelineItem, {kind: 'narration'}>
    return (
      <div className="min-w-0 space-y-2.5">
        {liveReasoning}
        <ReplyMenu text={streamItem.text} quote={handlers?.quoteText}>
          <FinalReply
            text={streamItem.text}
            streaming
            deliveredFiles={streamItem.deliveredFiles}
            onDownloadFile={handlers?.onDownloadFile}
          />
        </ReplyMenu>
      </div>
    )
  }

  const panelId = `process-${block.id}`
  const turn = block.turnIndex != null ? run?.turns.find(t => t.index === block.turnIndex) : undefined
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOverride(!open)}
        className="ui-collapsible-trigger flex min-h-8 w-full items-center gap-2 rounded-md px-1 text-left text-meta font-[400] text-muted-foreground outline-none transition-colors duration-(--motion-fast) hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring"
      >
        <ChevronRight className="ui-collapsible-chevron-side size-3.5 shrink-0 text-faint" aria-hidden/>
        <span className="min-w-0 truncate">{processSummary(block, {counts: visibility.toolCounts, narration: !open})}</span>
        {hasAnyCost(liveCost) && <span className="shrink-0 text-faint tabular-nums" title={`已完成模型请求的估算费用：${formatExactCostAmounts(liveCost)}`}>· ≈{formatCostAmounts(liveCost)}</span>}
      </button>
      <div id={panelId} data-state={open ? 'open' : 'closed'} aria-hidden={!open || undefined} inert={!open} className="ui-collapsible-body">
        <div className="ui-collapsible-clip">
          {visited && (
            <div className="mt-2 flex flex-col gap-3">
              {turn && (
                <ReasoningDisclosure
                  content={turn.reasoningContent}
                  reasoningTokens={turn.usage?.reasoning}
                  modelMs={turn.modelMs}
                />
              )}
              {block.items.map(item => <TimelineItemView key={item.id} item={item} handlers={handlers} run={run}/>)}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

function RowView({
  row,
  items,
  handlers,
  liveCost,
  run,
  showFinalReasoning,
  insideFold = false,
  liveReasoning,
  runTopSummary,
  attachedOutputs,
}: {
  row: TimelineRow
  items: TimelineItem[]
  handlers?: TimelineHandlers
  liveCost?: CostAmounts
  run?: RunView
  showFinalReasoning?: boolean
  insideFold?: boolean
  liveReasoning?: ReactNode
  runTopSummary?: ReactNode
  attachedOutputs?: TimelineItem[]
}) {
  if (row.type === 'item') {
    return (
      <TimelineItemView
        item={row.item}
        handlers={handlers}
        run={run}
        showTurnReasoning={showFinalReasoning}
        runTopSummary={runTopSummary}
        attachedOutputs={attachedOutputs}
      />
    )
  }
  return (
    <ProcessBlockView
      block={row.block}
      settled={processSettled(items, row.block)}
      streaming={row.block.items.some(item => item.id === handlers?.streamingItemId)}
      handlers={handlers}
      liveCost={liveCost}
      run={run}
      insideFold={insideFold}
      liveReasoning={liveReasoning}
    />
  )
}

function RunFoldView({fold, items, handlers, runsById}: {fold: RunFold; items: TimelineItem[]; handlers?: TimelineHandlers; runsById: ReadonlyMap<string, RunView>}) {
  const {visibility} = useDeveloperMode()
  const [open, setOpen] = useState(false)
  const [visited, setVisited] = useState(false)
  const panelId = fold.id
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => {
          if (!visited) setVisited(true)
          setOpen(prev => !prev)
        }}
        className="ui-collapsible-trigger flex min-h-8 w-full items-center gap-2 rounded-md px-1 text-left text-meta font-[400] text-muted-foreground outline-none transition-colors duration-(--motion-fast) hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring"
      >
        <ChevronRight className="ui-collapsible-chevron-side size-3.5 shrink-0 text-faint" aria-hidden/>
        <span className="min-w-0 truncate">{foldSummary(fold, visibility.toolCounts)}</span>
      </button>
      <div id={panelId} data-state={open ? 'open' : 'closed'} aria-hidden={!open || undefined} inert={!open} className="ui-collapsible-body">
        <div className="ui-collapsible-clip">
          {visited && (
            <ol className="mt-2 ml-[11px] flex flex-col gap-3 border-l border-border/70 pl-3">
              {fold.rows.map(row => {
                const rId = row.type === 'process' ? row.block.runId : row.item.runId
                return (
                  <li key={row.type === 'process' ? row.block.id : row.item.id}>
                    <RowView row={row} items={items} handlers={handlers} run={rId ? runsById.get(rId) : undefined} insideFold/>
                  </li>
                )
              })}
            </ol>
          )}
        </div>
      </div>
    </div>
  )
}

/** 时间线：同一轮的旁白和工具组收成过程块，运行中逐轮展开；运行结束后按连续过程段默认收起，保留提问、用户补充与交付的先后顺序，最终回复始终可见 */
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
  const rows = foldSettledRuns(groupProcessBlocks(displayItems))
  const positions = new Map<string, {last: number; final?: number; end?: number}>()
  rows.forEach((row, index) => {
    const runId = row.type === 'fold' ? row.fold.runId : row.type === 'process' ? row.block.runId : row.item.runId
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
  const processTurnKeys = new Set<string>()
  const collectProcessTurns = (row: FoldedRow) => {
    if (row.type === 'process' && row.block.runId && row.block.turnIndex != null) {
      processTurnKeys.add(`${row.block.runId}:${row.block.turnIndex}`)
    } else if (row.type === 'fold') {
      row.fold.rows.forEach(collectProcessTurns)
    }
  }
  rows.forEach(collectProcessTurns)
  const shouldShowFinalReasoning = (rowRun: RunView | undefined, runId: string | null | undefined) => {
    if (!runId || !rowRun?.turns.length) return false
    const lastTurn = rowRun.turns[rowRun.turns.length - 1]
    return !processTurnKeys.has(`${runId}:${lastTurn.index}`)
  }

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
        const itemRunId = row.type === 'item' ? row.item.runId : row.type === 'process' ? row.block.runId : row.fold.runId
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
                showTurnReasoning={shouldShowFinalReasoning(itemRun, row.item.runId)}
                runTopSummary={topSummary}
                attachedOutputs={outputsByFinalId.get(row.item.id)}
                runActions={topSummary ? undefined : handlers?.renderRunActions?.(run.id)}
                metrics={
                  <RunStatusBar
                    run={run}
                    streaming={streaming}
                    showCost={showCost}
                    sessionCost={sessionCost}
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
          && row.type === 'process'
          && row.block.items.some(item => item.id === handlers?.streamingItemId),
        )
        const standaloneLiveReasoning = Boolean(
          liveReasoningNode
          && !streamMatchesLiveReasoning
          && run
          && run.id === liveProgress?.runId
          && (run.status === 'running' || run.status === 'waiting'),
        )
        const content = row.type === 'fold' ? (
          <li key={row.fold.id}><RunFoldView fold={row.fold} items={displayItems} handlers={handlers} runsById={runsById}/></li>
        ) : (
          <li key={row.type === 'process' ? row.block.id : row.item.id}>
            <RowView
              row={row}
              items={displayItems}
              handlers={handlers}
              liveCost={liveCost(run)}
              run={itemRun}
              showFinalReasoning={row.type === 'item' && row.item.kind === 'final' ? shouldShowFinalReasoning(itemRun, row.item.runId) : false}
              liveReasoning={attachLiveReasoning ? liveReasoningNode : undefined}
              runTopSummary={row.type === 'item' && row.item.kind === 'final' && row.item.runId ? handlers?.renderRunTopSummary?.(row.item.runId) : undefined}
              attachedOutputs={row.type === 'item' && row.item.kind === 'final' ? outputsByFinalId.get(row.item.id) : undefined}
            />
          </li>
        )
        const result: ReactNode[] = [content]
        if (standaloneLiveReasoning && liveReasoningNode) {
          result.push(<li key={`live-reasoning-row:${liveReasoningKey}`}>{liveReasoningNode}</li>)
        }
        if (run) {
          result.push(metrics(run, row.type === 'process'))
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
