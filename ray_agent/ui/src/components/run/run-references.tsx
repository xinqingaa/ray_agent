import {useEffect, useId, useRef, useState, type ReactNode} from 'react'
import {BookOpen, Bookmark, ChevronLeft, ChevronRight, FileText, Loader2, MessageCircle, PanelRight} from '@/components/ui/icons'
import {Link} from '@/lib/navigation'
import {workspaceBackgroundHref, workspaceSessionHref} from '@/lib/workspace-route'
import {memoryApi} from '@/lib/api/memory'
import type {ContextManifestView, KnowledgeReference, SearchHitView} from '@/lib/api/types'
import type {DocumentLocator} from '@/lib/api/documents'
import {sourceLocation} from '@/lib/document-location'
import {citationIdentifiers, resolveRunCitations} from '@/lib/run-citations'
import {referenceKey} from '@/lib/drafts'
import {MEMORY_TYPE_LABEL} from '@/lib/memory-labels'
import {useDeveloperMode} from '@/hooks/use-developer-mode'
import {Button} from '@/components/ui/button'
import {PreviewAction} from '@/components/preview/action'
import {Popover, PopoverContent, PopoverTrigger} from '@/components/ui/popover'
import {ScrollArea} from '@/components/ui/scroll-area'
import {Tooltip, TooltipContent, TooltipTrigger} from '@/components/ui/tooltip'
import {useKnowledgeSource} from '@/components/workspace/knowledge-source'
import {MemorySources} from '@/components/workspace/memory-sources'
import {cn} from '@/lib/utils'

const OMISSION_LABELS: Record<string, string> = {
  over_hit_limit: '超出单轮命中上限',
  over_char_budget: '超出上下文字符预算',
  already_resident: '已在常驻记忆中',
  current_session: '属于当前会话',
}

export function summarizeOmissions(omissions: ContextManifestView['omissions']): {
  reason: string
  label: string
  count: number
}[] {
  const counts = new Map<string, number>()
  for (const item of omissions) {
    counts.set(item.reason, (counts.get(item.reason) ?? 0) + 1)
  }
  return Array.from(counts, ([reason, count]) => ({
    reason,
    label: OMISSION_LABELS[reason] ?? reason,
    count,
  }))
}

function ReferenceMemorySource({workspaceId, memoryId, version}: {workspaceId: string; memoryId: string; version: number}) {
  const [open, setOpen] = useState(false)
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild><button type="button" className="run-context-source" aria-label="查看记忆来源">来源</button></PopoverTrigger>
    <PopoverContent aria-label="记忆来源" className="w-[min(20rem,calc(100vw-1.5rem))] p-3">
      {open && <MemorySources workspaceId={workspaceId} memoryId={memoryId} memoryVersion={version}/>}
    </PopoverContent>
  </Popover>
}

function cleanReferenceExcerpt(text: string): string {
  return text
    .split(/\r?\n/)
    .map(line => line.replace(/^\s{0,3}(?:#{1,6}\s+|[-*+]\s+|>\s+)/, '').trim())
    .filter(Boolean)
    .join(' ')
}

type DocumentReferenceProps = {
  reference: KnowledgeReference; number?: number; hit?: SearchHitView; removed?: boolean; panelMode?: boolean
  onOpenSource?: (ref: KnowledgeReference) => void
}

function DocumentReference({reference, number, hit, removed, panelMode = false, onOpenSource, name, location, excerpt, historical, unavailable, feedback}: DocumentReferenceProps & {
  name?: string; location?: string; excerpt?: string; historical?: boolean; unavailable?: string; feedback?: ReactNode
}) {
  const path = hit?.payload.relative_path
  const filename = name || (typeof path === 'string' && path.split('/').at(-1)) || hit?.title || '文件来源'
  const locator = location ?? sourceLocation(hit?.payload.locator as DocumentLocator | undefined)
  const metadata = [locator, `v${reference.source_version}`].filter(Boolean).join(' · ')
  const rawSnippet = excerpt ?? hit?.snippet
  const snippet = panelMode && rawSnippet ? cleanReferenceExcerpt(rawSnippet) : rawSnippet
  const unreadable = unavailable ?? (typeof hit?.payload.unreadable_reason === 'string' ? hit.payload.unreadable_reason : undefined)
  const stale = historical ?? hit?.stale
  const clickable = Boolean(onOpenSource && !unreadable)

  return <li className="run-document-reference group" data-numbered={number != null}
    data-clickable={panelMode && clickable ? 'true' : undefined}
    onClick={panelMode && clickable ? () => onOpenSource?.(reference) : undefined}>
    {number != null && <span className="reply-citation-number run-document-number" aria-label={`引用 ${number}`}>{number}</span>}
    <div className="run-document-body">
      <div className="run-document-heading">
        {clickable ? <button type="button" className="run-document-name run-document-link"
          aria-label={stale ? `查看历史片段，${filename}，${metadata}` : `在右侧查看 ${filename}，${metadata}`}
          title={stale ? '查看历史片段' : '查看原文'}
          onClick={event => {
            if (panelMode) event.stopPropagation()
            onOpenSource?.(reference)
          }}>
          {panelMode && number == null && <FileText className="size-3.5 shrink-0 text-muted-foreground" aria-hidden/>}
          <span className={panelMode ? 'truncate' : undefined}>{filename}</span>
          {!panelMode && <PanelRight aria-hidden/>}
        </button> : <p className="run-document-name">{filename}</p>}
        <p className="run-document-meta">
          {panelMode && locator ? <span className="rounded-md bg-muted/80 px-1.5 py-0.5 text-[10.5px] font-medium text-muted-foreground">{locator}</span>
            : <span>{metadata}</span>}
          {panelMode && !locator && <span>{metadata}</span>}
          {stale && <span className="text-state-waiting">历史版本</span>}
          {removed && <span className="text-state-waiting">运行中移除</span>}
          {unreadable && <span className="text-state-waiting">不可读</span>}
          {panelMode && clickable && <ChevronRight className="size-3.5 text-faint transition-transform group-hover:translate-x-0.5 group-hover:text-foreground" aria-hidden/>}
        </p>
      </div>
      {unreadable ? <p className="mt-1 text-xs text-state-waiting">{unreadable}</p>
        : snippet?.trim() && <p className="run-document-excerpt">{snippet}</p>}
      {feedback}
    </div>
  </li>
}

/** 工具返回的引用可能只有身份，没有随运行装配保存的摘录。 */
function ResolvedDocumentReference({workspaceId, sourceRefresh, ...props}: DocumentReferenceProps & {
  workspaceId: string; sourceRefresh?: number
}) {
  const {state, retry} = useKnowledgeSource(workspaceId, props.reference, true, sourceRefresh)
  const source = state && 'value' in state && state.value.kind === 'document' ? state.value.data : null
  return <DocumentReference {...props}
    name={source?.relative_path.split('/').at(-1)} location={source ? sourceLocation(source.locator) : undefined}
    excerpt={source?.body} historical={source?.stale}
    unavailable={state && 'error' in state && state.unavailable ? state.error : undefined}
    feedback={!state ? <p role="status" className="mt-1 text-xs text-muted-foreground">正在读取来源…</p>
      : 'error' in state && !state.unavailable && <div className="mt-1 text-xs text-state-failed">
        {state.error}<Button type="button" variant="ghost" size="xs" onClick={retry}>重试</Button>
      </div>}/>
}

function ContextHit({hit, workspaceId, readableSummaries, panelMode = false, onOpenSource}: {
  hit: SearchHitView; workspaceId?: string; readableSummaries?: string[]; panelMode?: boolean; onOpenSource?: (ref: KnowledgeReference) => void
}) {
  if (hit.source_type === 'document_chunk') return <DocumentReference reference={hit} hit={hit} panelMode={panelMode} onOpenSource={onOpenSource}/>
  const summary = hit.source_type === 'session_summary'
  const seq = hit.payload.source_seq
  const readable = !summary || !readableSummaries || readableSummaries.includes(hit.source_id)
  const source = workspaceId && summary && readable
    ? `${workspaceSessionHref(workspaceId, hit.source_id)}${typeof seq === 'number' && seq > 0 ? `#event-${seq}` : ''}` : null
  const memoryType = MEMORY_TYPE_LABEL[hit.title as keyof typeof MEMORY_TYPE_LABEL]
  const rawBody = hit.snippet || hit.title

  if (panelMode) {
    const title = summary ? (hit.title || '对话摘要') : (memoryType ? `记忆 · ${memoryType}` : '工作区记忆')
    const clickable = Boolean(onOpenSource && readable)
    const excerpt = cleanReferenceExcerpt(rawBody)
    return <li className="run-document-reference group"
      data-clickable={clickable ? 'true' : undefined}
      onClick={clickable ? () => onOpenSource?.(hit) : undefined}>
      <div className="run-document-body">
        <div className="run-document-heading">
          {clickable ? <button type="button" className="run-document-name run-document-link"
            aria-label={`查看详情，${title}，v${hit.source_version}`}
            onClick={event => {
              event.stopPropagation()
              onOpenSource?.(hit)
            }}>
            {summary ? <MessageCircle className="size-3.5 shrink-0 text-state-interrupted" aria-hidden/>
              : <Bookmark className="size-3.5 shrink-0 text-state-waiting" aria-hidden/>}
            <span className="truncate">{title}</span>
          </button> : <p className="run-document-name inline-flex items-center gap-1.5 truncate">
            {summary ? <MessageCircle className="size-3.5 shrink-0 text-muted-foreground" aria-hidden/>
              : <Bookmark className="size-3.5 shrink-0 text-muted-foreground" aria-hidden/>}
            <span className="truncate">{title}</span>
          </p>}
          <p className="run-document-meta">
            <span className="rounded-md bg-muted/80 px-1.5 py-0.5 text-[10.5px] font-medium text-muted-foreground">
              {summary ? '对话摘要' : memoryType || '记忆'}
            </span>
            {!readable && <span className="text-state-waiting">不可读</span>}
            {clickable && <ChevronRight className="size-3.5 text-faint transition-transform group-hover:translate-x-0.5 group-hover:text-foreground" aria-hidden/>}
          </p>
        </div>
        {excerpt && <p className="run-document-excerpt">{excerpt}</p>}
      </div>
    </li>
  }

  return <li className="run-context-entry">
    <p className="whitespace-pre-wrap">{rawBody}</p>
    <div className="run-context-row-meta">
      <span className="run-context-meta">{summary ? '对话摘要' : memoryType || '记忆'} · v{hit.source_version}</span>
      {summary && (source ? <Link className="run-context-source" href={source}>来源对话</Link>
        : <span className="run-context-meta">来源对话已不可读</span>)}
      {!summary && workspaceId && <ReferenceMemorySource workspaceId={workspaceId} memoryId={hit.source_id} version={hit.source_version}/>}
    </div>
  </li>
}

function referenceGroups(manifest: ContextManifestView, identifiers: string[]) {
  const citations = resolveRunCitations(identifiers, manifest.citation_sources ?? [])
  const citedKeys = new Set(citations.map(referenceKey))
  const explicit = manifest.explicit_hits ?? []
  const requested = explicit.filter(hit => !citedKeys.has(referenceKey(hit)))
  const primaryKeys = new Set([...citedKeys, ...explicit.map(referenceKey)])
  const retrieved = manifest.retrieval_hits.filter(hit => !primaryKeys.has(referenceKey(hit)))
  const removed = (manifest.inactive_document_hits ?? []).filter(hit => !primaryKeys.has(referenceKey(hit)))
  return {citations, requested, retrieved, removed}
}

function ReferenceContents({manifest, groups, workspaceId, sourceRefresh, onOpenSource, onRead, panelMode = false}: {
  manifest: ContextManifestView; groups: ReturnType<typeof referenceGroups>; workspaceId?: string; sourceRefresh?: number
  onOpenSource?: (ref: KnowledgeReference) => void; onRead?: (trigger: HTMLButtonElement, open: boolean) => void
  panelMode?: boolean
}) {
  const {visibility} = useDeveloperMode()
  const detailsId = useId()
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [detailsVisited, setDetailsVisited] = useState(false)
  const {citations, requested, retrieved, removed} = groups
  const explicit = manifest.explicit_hits ?? []
  const inactive = manifest.inactive_document_hits ?? []
  const removedKeys = new Set(inactive.map(referenceKey))
  const allHits = new Map([...manifest.retrieval_hits, ...explicit, ...inactive].map(hit => [referenceKey(hit), hit]))
  const residentById = new Map(manifest.resident_memories.map(item => [item.memory_id, item]))
  const instruction = manifest.instruction_body?.trim()
  const residents = manifest.resident_memories
  const omissions = summarizeOmissions(manifest.omissions)
  const contextSummary = [
    manifest.instruction_version != null ? `工作方式 v${manifest.instruction_version}` : instruction ? '工作方式' : '',
    residents.length ? `常驻记忆 ${residents.length} 条` : '',
    !panelMode && retrieved.length ? `检索命中 ${retrieved.length} 条` : '',
  ].filter(Boolean).join(' · ')
  const summary = contextSummary || [removed.length ? `运行中移除 ${removed.length} 条` : '',
    omissions.length ? `略过 ${omissions.reduce((n, item) => n + item.count, 0)} 条` : ''].filter(Boolean).join(' · ')
  const showDetailsBlock = panelMode ? (visibility.toolDetails && Boolean(summary)) : Boolean(summary)
  const renderHit = (hit: SearchHitView) => <ContextHit key={referenceKey(hit)} hit={hit} workspaceId={workspaceId}
    readableSummaries={manifest.readable_summary_sources} panelMode={panelMode} onOpenSource={onOpenSource}/>

  return <>
    {citations.length > 0 && <section className="run-reference-primary">
      <h4>正文引用{citations.length > 1 && <span> · {citations.length} 处</span>}</h4>
      <ul aria-label="正文引用" className="run-primary-list"
        data-run-primary-scroll={!panelMode && citations.length > 3 ? '' : undefined}
        tabIndex={!panelMode && citations.length > 3 ? 0 : undefined}>
        {citations.map((reference, index) => {
          const key = referenceKey(reference)
          const number = index + 1
          const hit = allHits.get(key)
          if (reference.source_type === 'document_chunk') {
            const props = {reference, number, hit, removed: removedKeys.has(key), panelMode, onOpenSource}
            return workspaceId && !hit?.snippet?.trim() && typeof hit?.payload.unreadable_reason !== 'string'
              ? <ResolvedDocumentReference key={key} {...props} workspaceId={workspaceId} sourceRefresh={sourceRefresh}/>
              : <DocumentReference key={key} {...props}/>
          }
          if (reference.source_type === 'memory') {
            const resident = residentById.get(reference.source_id)
            const memoryTypeKey = (resident?.memory_type ?? hit?.payload.memory_type ?? hit?.title) as keyof typeof MEMORY_TYPE_LABEL | undefined
            const label = memoryTypeKey && MEMORY_TYPE_LABEL[memoryTypeKey] ? `记忆 · ${MEMORY_TYPE_LABEL[memoryTypeKey]}` : '工作区记忆'
            const excerpt = hit?.snippet || resident?.content || ''
            if (panelMode) {
              const clickable = Boolean(onOpenSource)
              const cleanExcerpt = excerpt ? cleanReferenceExcerpt(excerpt) : ''
              return <li key={key} className="run-document-reference group" data-numbered="true"
                data-clickable={clickable ? 'true' : undefined}
                onClick={clickable ? () => onOpenSource?.(reference) : undefined}>
                <span className="reply-citation-number run-document-number" data-source-type="memory" aria-label={`引用 ${number}`}>{number}</span>
                <div className="run-document-body">
                  <div className="run-document-heading">
                    {clickable ? <button type="button" className="run-document-name run-document-link"
                      aria-label={`查看详情，${label}，v${reference.source_version}`}
                      onClick={event => {
                        event.stopPropagation()
                        onOpenSource?.(reference)
                      }}>
                      <Bookmark className="text-state-waiting" aria-hidden/><span className="truncate">{label}</span>
                    </button> : <p className="run-document-name truncate">{label}</p>}
                    <p className="run-document-meta">
                      <span className="rounded-md bg-muted/80 px-1.5 py-0.5 text-[10.5px] font-medium text-muted-foreground">v{reference.source_version}</span>
                      {clickable && <ChevronRight className="size-3.5 text-faint transition-transform group-hover:translate-x-0.5 group-hover:text-foreground" aria-hidden/>}
                    </p>
                  </div>
                  {cleanExcerpt && <p className="run-document-excerpt">{cleanExcerpt}</p>}
                </div>
              </li>
            }
            const href = workspaceId ? `${workspaceBackgroundHref(workspaceId)}#memory-${encodeURIComponent(reference.source_id)}` : null
            return <li key={key} className="run-document-reference" data-numbered="true">
              <span className="reply-citation-number run-document-number" data-source-type="memory" aria-label={`引用 ${number}`}>{number}</span>
              <div className="run-document-body">
                <div className="run-document-heading">
                  {href ? <Link href={href} className="run-document-name run-document-link">
                    <Bookmark className="text-state-waiting" aria-hidden/><span>{label}</span>
                  </Link> : <p className="run-document-name">{label}</p>}
                  <p className="run-document-meta"><span>v{reference.source_version}</span></p>
                </div>
                {excerpt && <p className="run-document-excerpt">{excerpt}</p>}
              </div>
            </li>
          }
          const seq = hit?.payload.source_seq
          const readable = !manifest.readable_summary_sources || manifest.readable_summary_sources.includes(reference.source_id)
          const title = hit?.title || '会话摘要'
          if (panelMode) {
            const clickable = Boolean(onOpenSource && readable)
            const cleanExcerpt = hit?.snippet ? cleanReferenceExcerpt(hit.snippet) : ''
            return <li key={key} className="run-document-reference group" data-numbered="true"
              data-clickable={clickable ? 'true' : undefined}
              onClick={clickable ? () => onOpenSource?.(reference) : undefined}>
              <span className="reply-citation-number run-document-number" data-source-type="session_summary" aria-label={`引用 ${number}`}>{number}</span>
              <div className="run-document-body">
                <div className="run-document-heading">
                  {clickable ? <button type="button" className="run-document-name run-document-link"
                    aria-label={`查看详情，${title}，v${reference.source_version}`}
                    onClick={event => {
                      event.stopPropagation()
                      onOpenSource?.(reference)
                    }}>
                    <MessageCircle className="text-state-interrupted" aria-hidden/><span className="truncate">{title}</span>
                  </button> : <p className="run-document-name truncate">{title}</p>}
                  <p className="run-document-meta">
                    <span className="rounded-md bg-muted/80 px-1.5 py-0.5 text-[10.5px] font-medium text-muted-foreground">对话摘要</span>
                    {!readable && <span className="text-state-waiting">不可读</span>}
                    {clickable && <ChevronRight className="size-3.5 text-faint transition-transform group-hover:translate-x-0.5 group-hover:text-foreground" aria-hidden/>}
                  </p>
                </div>
                {cleanExcerpt && <p className="run-document-excerpt">{cleanExcerpt}</p>}
              </div>
            </li>
          }
          const href = workspaceId && readable
            ? `${workspaceSessionHref(workspaceId, reference.source_id)}${typeof seq === 'number' && seq > 0 ? `#event-${seq}` : ''}`
            : null
          return <li key={key} className="run-document-reference" data-numbered="true">
            <span className="reply-citation-number run-document-number" data-source-type="session_summary" aria-label={`引用 ${number}`}>{number}</span>
            <div className="run-document-body">
              <div className="run-document-heading">
                {href ? <Link href={href} className="run-document-name run-document-link">
                  <MessageCircle className="text-state-interrupted" aria-hidden/><span>{title}</span>
                </Link> : <p className="run-document-name">{title}</p>}
                <p className="run-document-meta">
                  <span>会话摘要 · v{reference.source_version}</span>
                  {!readable && <span className="text-state-waiting">来源对话已不可读</span>}
                </p>
              </div>
              {hit?.snippet && <p className="run-document-excerpt">{hit.snippet}</p>}
            </div>
          </li>
        })}
      </ul>
    </section>}
    {requested.length > 0 && <section className="run-reference-primary">
      <h4>你指定的材料</h4>
      <ul aria-label="你指定的材料" className="run-primary-list"
        data-run-primary-scroll={!panelMode && requested.length > 3 ? '' : undefined}
        tabIndex={!panelMode && requested.length > 3 ? 0 : undefined}>
        {requested.map(hit => <DocumentReference key={referenceKey(hit)} reference={hit} hit={hit}
          removed={removedKeys.has(referenceKey(hit))} panelMode={panelMode} onOpenSource={onOpenSource}/>)}
      </ul>
    </section>}
    {panelMode && retrieved.length > 0 && <section className="run-reference-primary">
      <h4>相关参考{retrieved.length > 1 && <span> · {retrieved.length} 条</span>}</h4>
      <ul aria-label="相关参考" className="run-primary-list">
        {retrieved.map(renderHit)}
      </ul>
    </section>}
    {showDetailsBlock && <div className="run-reference-context">
      <button type="button" id={`${detailsId}-trigger`} className="run-context-trigger"
        aria-expanded={detailsOpen} aria-controls={detailsId} onClick={event => {
          const next = !detailsOpen
          onRead?.(event.currentTarget, next)
          setDetailsVisited(true)
          setDetailsOpen(next)
        }}>
        <span className="run-context-trigger-label">
          <span className="run-context-trigger-title">{panelMode ? '装配明细' : '运行详情'}</span>
          <span className="run-context-meta">{summary}</span>
        </span>
        <ChevronRight aria-hidden/>
      </button>
      <div id={detailsId} className="run-context-reveal" data-open={detailsOpen} aria-hidden={!detailsOpen} inert={!detailsOpen}>
        <div className="run-reference-clip">
          {detailsVisited && <div data-run-context-scroll={!panelMode ? '' : undefined}
            className={cn(!panelMode && 'run-context-content', panelMode && 'space-y-3 pt-2 text-xs')}
            role="region" aria-label={panelMode ? '装配明细内容' : '运行详情内容'} tabIndex={0}>
            {(instruction || manifest.instruction_version != null) && <section>
              <h4>工作方式{manifest.instruction_version != null && ` v${manifest.instruction_version}`}</h4>
              <p className="run-context-entry whitespace-pre-wrap">{instruction || '该版本没有正文。'}</p>
            </section>}
            {residents.length > 0 && <section>
              <h4>常驻记忆</h4>
              <ul>{residents.map(item => <li key={item.memory_id} className="run-context-entry">
                <p className="whitespace-pre-wrap">{item.content}</p>
                <div className="run-context-row-meta">
                  <span className="run-context-meta">
                    {MEMORY_TYPE_LABEL[item.memory_type as keyof typeof MEMORY_TYPE_LABEL] ?? item.memory_type} · v{item.version}{item.pinned ? ' · 钉住' : ''}
                  </span>
                  {workspaceId && <ReferenceMemorySource workspaceId={workspaceId} memoryId={item.memory_id} version={item.version}/>}
                </div>
              </li>)}</ul>
            </section>}
            {!panelMode && retrieved.length > 0 && <section><h4>其他检索命中</h4><ul>{retrieved.map(renderHit)}</ul></section>}
            {removed.length > 0 && <section><h4>运行中移除</h4><ul>{removed.map(renderHit)}</ul></section>}
            {omissions.length > 0 && <section><h4>未采用</h4><ul className="run-context-meta">
              {omissions.map(item => (
                <li className="run-context-entry" key={item.reason}>
                  {item.count > 1 ? `${item.label} · 已略过 ${item.count} 条` : item.label}
                </li>
              ))}
            </ul></section>}
          </div>}
        </div>
      </div>
    </div>}
    {!citations.length && !requested.length && !(panelMode ? (retrieved.length > 0 || showDetailsBlock) : Boolean(summary)) && (
      <p className="py-4 text-center text-meta text-muted-foreground">这次回复没有记录具体引用来源。</p>
    )}
  </>
}

/** 工作台「查看」页内嵌的精简参考来源面板，消除主窗嵌套滚动与说明书文字。 */
export function RunReferencesPanel({
  runId,
  replyText,
  workspaceId,
  sourceRefresh,
  onOpenSource,
  onBack,
}: {
  runId: string
  replyText: string
  workspaceId?: string
  sourceRefresh?: number
  onOpenSource?: (ref: KnowledgeReference, siblings?: KnowledgeReference[]) => void
  onBack?: () => void
}) {
  const [attempt, setAttempt] = useState(0)
  const identifiers = citationIdentifiers(replyText)
  const key = `${runId}:${sourceRefresh ?? 0}:${attempt}`
  const [received, setReceived] = useState<{key: string; manifest?: ContextManifestView; error?: string}>()
  const manifest = received?.key === key ? received.manifest : undefined
  const groups = manifest ? referenceGroups(manifest, identifiers) : undefined
  const error = received?.key === key ? received.error : undefined
  const loading = !manifest && !error

  useEffect(() => {
    let cancelled = false
    void memoryApi.contextManifest(runId)
      .then(data => {if (!cancelled) setReceived({key, manifest: data})})
      .catch(reason => {if (!cancelled) setReceived({key, error: reason instanceof Error ? reason.message : '读取失败'})})
    return () => {cancelled = true}
  }, [key, runId])

  const navigableRefs: KnowledgeReference[] = (() => {
    if (!groups || !manifest) return []
    const seen = new Set<string>()
    const list: KnowledgeReference[] = []
    const readableSummaries = manifest.readable_summary_sources
    const addIfNavigable = (ref: KnowledgeReference, unreadable?: unknown) => {
      if (ref.source_type === 'document_chunk' && typeof unreadable === 'string') return
      if (ref.source_type === 'session_summary' && readableSummaries && !readableSummaries.includes(ref.source_id)) return
      const id = referenceKey(ref)
      if (seen.has(id)) return
      seen.add(id)
      list.push(ref)
    }
    for (const ref of groups.citations) addIfNavigable(ref)
    for (const hit of groups.requested) addIfNavigable(hit, hit.payload.unreadable_reason)
    for (const hit of groups.retrieved) addIfNavigable(hit, hit.payload.unreadable_reason)
    return list
  })()

  const sourceCount = groups
    ? groups.citations.length + groups.requested.length + groups.retrieved.length
    : identifiers.length

  return (
    <section
      aria-label="参考来源"
      className="run-references-panel flex h-full min-h-0 flex-col"
      onKeyDown={event => {
        if (event.key === 'Escape' && onBack && !event.defaultPrevented) {
          event.preventDefault()
          onBack()
        }
      }}
    >
      <header className="flex min-h-10 shrink-0 items-center gap-1.5 px-3.5 pt-1.5">
        {onBack && <PreviewAction label="返回" icon={ChevronLeft} onClick={onBack} className="-ml-1 shrink-0"/>}
        <BookOpen className="size-4 shrink-0 text-signal" aria-hidden/>
        <h2 className="min-w-0 flex-1 truncate text-sm font-medium">参考来源</h2>
        {sourceCount > 0 && <span className="rounded-md bg-muted px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-muted-foreground">{sourceCount} 处</span>}
      </header>
      <ScrollArea className="min-h-0 flex-1">
        <div className="px-3.5 pb-5 pt-2 text-meta">
          {loading && <p role="status" className="flex items-center gap-2 py-4 text-muted-foreground">
            <Loader2 className="size-3.5 motion-safe:animate-spin" aria-hidden/>正在读取来源…
          </p>}
          {error && <p role="alert" className="py-2 text-state-failed">{error} <Button type="button" size="xs" variant="ghost"
            onClick={() => setAttempt(value => value + 1)}>重试</Button></p>}
          {manifest && groups && <ReferenceContents panelMode manifest={manifest} groups={groups}
            workspaceId={workspaceId} sourceRefresh={sourceRefresh}
            onOpenSource={onOpenSource ? ref => onOpenSource(ref, navigableRefs) : undefined}/>}
        </div>
      </ScrollArea>
    </section>
  )
}

/** 展示这次运行实际采用的版本和材料；接入 onInspect 时直接推入右侧工作台「查看」页。 */
type RunReferencesProps = {
  runId: string; replyText: string; workspaceId?: string; memoryNotice?: ReactNode; actions?: ReactNode; metrics?: ReactNode
  trailingActions?: ReactNode
  sourceRefresh?: number; onOpenSource?: (ref: KnowledgeReference) => void
  onToggle?: (trigger: HTMLButtonElement, open: boolean, settled?: boolean) => void
  onInspect?: (payload: {runId: string; replyText: string}) => void
  active?: boolean
  /** 为 true 时在进入视口后静默探测，若无任何引用与工作区背景则隐藏“本次参考”按钮 */
  hideWhenEmpty?: boolean
}

export function RunReferences(props: RunReferencesProps) {
  return <RunReferencesContent key={props.runId} {...props}/>
}

function RunReferencesContent({runId, replyText, workspaceId, memoryNotice, actions, trailingActions, metrics, onOpenSource, sourceRefresh, onToggle, onInspect, active = false, hideWhenEmpty = false}: RunReferencesProps) {
  const detailsId = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const toolbarRef = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [visible, setVisible] = useState(false)
  const identifiers = citationIdentifiers(replyText)
  const hasInlineCitations = identifiers.length > 0
  const key = `${sourceRefresh ?? 0}:${attempt}`
  const [received, setReceived] = useState<{key: string; manifest?: ContextManifestView; error?: string}>()
  const manifest = received?.key === key ? received.manifest : undefined
  const groups = manifest ? referenceGroups(manifest, identifiers) : undefined
  const sourceCount = manifest && groups
    ? groups.citations.length + groups.requested.length + groups.retrieved.length
    : identifiers.length
  const hasAnyContext = manifest != null && (
    sourceCount > 0
    || manifest.resident_memories.length > 0
    || Boolean(manifest.instruction_body?.trim())
    || manifest.instruction_version != null
    || Boolean(manifest.inactive_document_hits?.length)
    || manifest.omissions.length > 0
  )
  const error = received?.key === key ? received.error : undefined
  const loading = attempt > 0 && !manifest && !error

  useEffect(() => {
    if (!hideWhenEmpty || hasInlineCitations || visible) return
    const node = toolbarRef.current
    if (!node || typeof IntersectionObserver === 'undefined') {
      setVisible(true)
      return
    }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) setVisible(true)
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [hideWhenEmpty, hasInlineCitations, visible])

  useEffect(() => {
    if (hideWhenEmpty && visible && attempt === 0) setAttempt(1)
  }, [hideWhenEmpty, visible, attempt])

  useEffect(() => {
    if (onInspect && !hideWhenEmpty) return
    if ((!open && !(hideWhenEmpty && visible)) || attempt === 0 || received?.key === key) return
    let cancelled = false
    void memoryApi.contextManifest(runId)
      .then(data => {if (!cancelled) setReceived({key, manifest: data})})
      .catch(reason => {if (!cancelled) setReceived({key, error: reason instanceof Error ? reason.message : '读取失败'})})
    return () => {cancelled = true}
  }, [attempt, hideWhenEmpty, key, onInspect, open, received?.key, runId, visible])

  const handleClick = () => {
    if (onInspect) {
      onInspect({runId, replyText})
      return
    }
    const next = !open
    if (trigger.current) onToggle?.(trigger.current, next)
    if (!attempt) setAttempt(1)
    setOpen(next)
  }

  const showTrigger = !hideWhenEmpty
    || hasInlineCitations
    || open
    || active
    || hasAnyContext

  return <div className="text-meta">
    <div ref={toolbarRef} className="relative flex min-w-0 flex-wrap items-center gap-x-2" data-run-reference-toolbar>
      {actions}
      {showTrigger && <Tooltip>
        <TooltipTrigger asChild>
          <button ref={trigger} id={`${detailsId}-trigger`} type="button" aria-label="本次参考"
            aria-expanded={onInspect ? undefined : open}
            aria-pressed={onInspect ? active : undefined}
            aria-controls={onInspect ? undefined : detailsId}
            onClick={handleClick}
            className={cn(
              'reply-foot-action h-7 min-h-7 gap-1 px-1.5 text-muted-foreground/85 hover:text-foreground',
              active && 'bg-signal-soft/75 text-signal hover:text-signal',
            )}>
            <BookOpen className="size-3.5 shrink-0" aria-hidden/>
            {sourceCount > 0 && <span className="tabular-nums text-[11.5px]">{sourceCount}</span>}
          </button>
        </TooltipTrigger>
        <TooltipContent>查看参考来源</TooltipContent>
      </Tooltip>}
      {memoryNotice}
      {trailingActions}
      {metrics && <div className="ml-auto min-w-0">{metrics}</div>}
    </div>
    {!onInspect && showTrigger && <div id={detailsId} role="region" aria-labelledby={`${detailsId}-trigger`} aria-hidden={!open} inert={!open}
      data-open={open} className="run-reference-reveal" onTransitionEnd={event => {
        if (event.target === event.currentTarget && event.propertyName === 'grid-template-rows' && open && trigger.current) {
          onToggle?.(trigger.current, true, true)
        }
      }} onKeyDown={event => {
        if (event.key !== 'Escape' || event.defaultPrevented) return
        event.stopPropagation()
        trigger.current?.focus({preventScroll: true})
        setOpen(false)
      }}>
      <div className="run-reference-clip">
        {attempt > 0 && <div className="run-reference-paper">
          {loading && <p role="status" className="flex items-center gap-2 text-muted-foreground">
            <Loader2 className="size-3.5 motion-safe:animate-spin" aria-hidden/>正在读取
          </p>}
          {error && <p role="alert" className="text-state-failed">{error} <Button type="button" size="xs" variant="ghost"
            onClick={() => setAttempt(value => value + 1)}>重试</Button></p>}
          {manifest && groups && <ReferenceContents manifest={manifest} groups={groups} workspaceId={workspaceId}
            sourceRefresh={sourceRefresh} onOpenSource={onOpenSource} onRead={onToggle}/>}
        </div>}
      </div>
    </div>}
  </div>
}
