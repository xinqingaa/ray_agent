import {useEffect, useMemo, useRef, useState} from 'react'
import {ArrowUpRight, Bookmark, MessageCircle, Quote} from '@/components/ui/icons'
import {Button} from '@/components/ui/button'
import {Popover, PopoverAnchor, PopoverContent} from '@/components/ui/popover'
import {sourceLocation} from '@/lib/document-location'
import {citationIdentifiers, createCitationHoverController, resolveRunCitations} from '@/lib/run-citations'
import {draftDocument, SOURCE_LABEL, sourceCaption, sourceTitle, useKnowledgeSource} from '@/components/workspace/knowledge-source'
import {memoryApi} from '@/lib/api/memory'
import type {KnowledgeReference} from '@/lib/api/types'
import type {DraftReference} from '@/lib/drafts'
import {fileExtension, FileTypeBadge} from './file-icon'
import {FinalReply} from './messages'

function Citation({workspaceId, reference, number, onOpen, onQuote, sourceRefresh}: {
  workspaceId: string; reference: KnowledgeReference; number: number
  onOpen?: (ref: KnowledgeReference) => void; onQuote?: (ref: DraftReference) => void
  sourceRefresh?: number
}) {
  const [opened, setOpened] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const suppressHoverUntilLeave = useRef(false)
  const hover = useRef<ReturnType<typeof createCitationHoverController> | null>(null)
  if (!hover.current) {
    hover.current = createCitationHoverController(next => {
      if (next) setRefresh(value => value + 1)
      setOpened(next)
    })
  }
  useEffect(() => () => hover.current?.dispose(), [])

  const {state, retry} = useKnowledgeSource(workspaceId, reference, opened, refresh + (sourceRefresh ?? 0))
  const docSource = state && 'value' in state && state.value.kind === 'document' ? state.value.data : null
  const entrySource = state && 'value' in state && state.value.kind === 'entry' ? state.value.data : null
  const typeLabel = SOURCE_LABEL[reference.source_type]

  const quotePayload: DraftReference | null = docSource && !docSource.stale
    ? draftDocument(docSource)
    : entrySource
      ? {
          source_type: entrySource.source_type,
          source_id: entrySource.source_id,
          source_version: entrySource.source_version,
          label: sourceTitle(entrySource),
        }
      : null

  const openTarget = () => {
    suppressHoverUntilLeave.current = true
    hover.current?.closeNow()
    onOpen?.(reference)
  }

  return <Popover open={opened} onOpenChange={next => {
    hover.current?.syncOpen(next)
    if (next) setRefresh(value => value + 1)
    setOpened(next)
  }}>
    <PopoverAnchor asChild>
      <button
        type="button"
        data-source-type={reference.source_type}
        aria-label={`查看引用 ${number}（${typeLabel}）`}
        aria-expanded={opened}
        onMouseEnter={() => {
          if (!suppressHoverUntilLeave.current) hover.current?.enterTrigger()
        }}
        onMouseLeave={() => {
          suppressHoverUntilLeave.current = false
          hover.current?.leaveTrigger()
        }}
        onFocus={() => {
          if (!suppressHoverUntilLeave.current) hover.current?.enterTrigger()
        }}
        onBlur={event => {
          suppressHoverUntilLeave.current = false
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) hover.current?.leaveTrigger()
        }}
        onClick={event => {
          event.preventDefault()
          openTarget()
          event.currentTarget.blur()
        }}
        className="reply-citation-number mx-0.5 align-super cursor-pointer transition-transform duration-(--motion-fast) hover:scale-105 focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
      >
        {number}
      </button>
    </PopoverAnchor>
    <PopoverContent
      sideOffset={6}
      onOpenAutoFocus={event => event.preventDefault()}
      onMouseEnter={() => hover.current?.enterCard()}
      onMouseLeave={() => hover.current?.leaveCard()}
      className="w-[min(22rem,calc(100vw-1.5rem))] space-y-2.5 rounded-xl border-border/85 p-3 text-meta shadow-(--float-shadow) motion-reduce:animate-none"
    >
      {!state && <p role="status" className="text-xs text-faint">正在读取来源…</p>}
      {state && 'error' in state && <div role="alert" className="space-y-1.5">
        <p className="text-xs font-medium text-state-waiting">{state.unavailable ? '来源已失效或不可读' : '读取来源失败'}</p>
        <p className="text-xs text-muted-foreground">{state.error}</p>
        {!state.unavailable && <Button size="xs" variant="ghost" onClick={retry}>重试</Button>}
      </div>}
      {docSource && <>
        <div className="flex items-start gap-2">
          <FileTypeBadge extension={fileExtension(docSource.relative_path)} compact/>
          <div className="min-w-0 flex-1">
            <div className="truncate text-xs font-semibold text-foreground" title={docSource.relative_path}>{docSource.title}</div>
            <div className="flex flex-wrap items-center gap-x-1.5 text-[11px] text-faint tabular-nums">
              {sourceLocation(docSource.locator) && <span>{sourceLocation(docSource.locator)}</span>}
              <span>v{docSource.revision}</span>
              {docSource.stale && <span className="text-state-waiting">历史版本</span>}
            </div>
          </div>
        </div>
        <p className="max-h-32 overflow-y-auto rounded-lg bg-muted/55 px-2.5 py-2 text-xs leading-relaxed text-foreground/90 whitespace-pre-wrap wrap-anywhere">
          {docSource.body.slice(0, 320)}{docSource.body.length > 320 ? '…' : ''}
        </p>
        <div className="flex flex-wrap items-center gap-1.5">
          {onOpen && <Button size="xs" variant="outline" className="h-7 gap-1 rounded-md px-2 text-xs"
            aria-label={docSource.stale ? '打开历史片段' : '打开原文'} onClick={openTarget}>
            <ArrowUpRight className="size-3.5" aria-hidden/><span>{docSource.stale ? '历史' : '原文'}</span>
          </Button>}
          {onQuote && quotePayload && <Button size="xs" variant="ghost" className="h-7 gap-1 rounded-md px-2 text-xs text-muted-foreground hover:text-foreground"
            aria-label="引用到输入" onClick={() => {onQuote(quotePayload); hover.current?.closeNow()}}>
            <Quote className="size-3.5" aria-hidden/><span>引用</span>
          </Button>}
        </div>
      </>}
      {entrySource && <>
        <div className="flex items-start gap-2">
          <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground" aria-hidden>
            {entrySource.source_type === 'memory'
              ? <Bookmark className="size-3.5 text-state-waiting"/>
              : <MessageCircle className="size-3.5 text-state-interrupted"/>}
          </span>
          <div className="min-w-0 flex-1">
            <div className="truncate text-xs font-semibold text-foreground">{sourceTitle(entrySource)}</div>
            <div className="flex flex-wrap items-center gap-x-1.5 text-[11px] text-faint tabular-nums">
              <span>{sourceCaption(entrySource)}</span>
              <span>v{entrySource.source_version}</span>
            </div>
          </div>
        </div>
        <p className="max-h-32 overflow-y-auto rounded-lg bg-muted/55 px-2.5 py-2 text-xs leading-relaxed text-foreground/90 whitespace-pre-wrap wrap-anywhere">
          {entrySource.snippet.slice(0, 320)}{entrySource.snippet.length > 320 ? '…' : ''}
        </p>
        <div className="flex flex-wrap items-center gap-1.5">
          {onOpen && <Button size="xs" variant="outline" className="h-7 gap-1 rounded-md px-2 text-xs"
            aria-label={entrySource.source_type === 'memory' ? '打开记忆原文' : '打开来源对话'} onClick={openTarget}>
            <ArrowUpRight className="size-3.5" aria-hidden/><span>原文</span>
          </Button>}
          {onQuote && quotePayload && <Button size="xs" variant="ghost" className="h-7 gap-1 rounded-md px-2 text-xs text-muted-foreground hover:text-foreground"
            aria-label="引用到输入" onClick={() => {onQuote(quotePayload); hover.current?.closeNow()}}>
            <Quote className="size-3.5" aria-hidden/><span>引用</span>
          </Button>}
        </div>
      </>}
    </PopoverContent>
  </Popover>
}

export function DocumentCitedReply({runId, workspaceId, onOpen, onQuote, sourceRefresh, ...reply}: Parameters<typeof FinalReply>[0] & {
  runId?: string | null; workspaceId?: string
  onOpen?: (ref: KnowledgeReference) => void; onQuote?: (ref: DraftReference) => void
  sourceRefresh?: number
}) {
  const identifiers = useMemo(() => citationIdentifiers(reply.text), [reply.text])
  const enabled = !!runId && !!workspaceId && !reply.streaming && identifiers.length > 0
  const [state, setState] = useState<{runId: string; sources?: KnowledgeReference[]; error?: boolean}>()
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!enabled || !runId) return
    let cancelled = false
    void memoryApi.contextManifest(runId).then(manifest => {
      if (!cancelled) setState({runId, sources: manifest.citation_sources ?? []})
    }, () => {if (!cancelled) setState({runId, error: true})})
    return () => {cancelled = true}
  }, [runId, enabled, attempt])
  const valid = state?.runId === runId ? resolveRunCitations(identifiers, state?.sources ?? []) : []
  return <>
    <FinalReply {...reply} renderCitation={(sourceId, label) => {
      const index = valid.findIndex(source => source.source_id === sourceId)
      return index >= 0 && workspaceId ? <Citation workspaceId={workspaceId} reference={valid[index]} number={index + 1}
        onOpen={onOpen} onQuote={onQuote} sourceRefresh={sourceRefresh}/> : label
    }}/>
    {enabled && state?.runId === runId && state?.error && <Button variant="ghost" size="xs"
      onClick={() => setAttempt(value => value + 1)}>重读正文引用</Button>}
  </>
}
