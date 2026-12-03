import {useEffect, useId, useRef, useState} from 'react'
import {ChevronRight} from '@/components/ui/icons'
import {useDeveloperMode} from '@/hooks/use-developer-mode'
import {formatReasoningForPanel} from '@/lib/session-projection'
import {cn} from '@/lib/utils'
import {useNow} from './clock'
import {formatDuration, formatTokens} from './format'

export function ReasoningDisclosure({
  content,
  label,
  reasoningTokens,
  modelMs,
  live = false,
  liveSince = null,
  defaultOpen = false,
  open: controlledOpen,
  onOpenChange,
  className,
}: {
  content?: string | null
  label?: string
  reasoningTokens?: number | null
  modelMs?: number | null
  /** 正在流式产出思考内容 */
  live?: boolean
  /** 流式思考开始时刻（毫秒时间戳），用于在触发行实时走秒 */
  liveSince?: number | null
  defaultOpen?: boolean
  open?: boolean
  onOpenChange?: (open: boolean) => void
  className?: string
}) {
  const {visibility} = useDeveloperMode()
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen)
  const [showFull, setShowFull] = useState(false)
  const open = controlledOpen ?? uncontrolledOpen
  const setOpen = (next: boolean) => {
    if (controlledOpen === undefined) setUncontrolledOpen(next)
    onOpenChange?.(next)
  }

  const contentId = useId()
  const scrollRef = useRef<HTMLDivElement>(null)
  const followBottomRef = useRef(true)
  const now = useNow(live && liveSince != null)
  const liveSeconds = live && liveSince != null && now != null ? Math.max(0, Math.floor((now - liveSince) / 1000)) : null

  const text = content?.trim() ?? ''
  const hasTokens = reasoningTokens != null && reasoningTokens > 0
  const showTokens = visibility.toolDetails && hasTokens
  const panel = text ? (live ? formatReasoningForPanel(text, showFull) : {text, truncated: false, omittedBlocks: 0, totalChars: text.length}) : null

  useEffect(() => {
    followBottomRef.current = true
  }, [open, live])

  useEffect(() => {
    if (!open || !live) return
    const el = scrollRef.current
    if (el && followBottomRef.current) el.scrollTop = el.scrollHeight
  }, [open, live, text])

  const handleScroll = () => {
    const el = scrollRef.current
    if (!el) return
    followBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 24
  }

  if (!text && !hasTokens && !live) return null

  if (!text && !live) {
    return (
      <div className={cn('flex items-center gap-1.5 px-1 py-0.5 text-xs font-[400] text-faint tabular-nums', className)}>
        <span className="size-1 shrink-0 rounded-full bg-border" aria-hidden/>
        <span>
          已思考
          {modelMs != null && modelMs >= 500 && ` · ${formatDuration(modelMs)}`}
          {showTokens && ` · ${formatTokens(reasoningTokens)} tok`}
          {!showTokens && (!modelMs || modelMs < 500) && '（当前模型未返回摘要）'}
        </span>
      </div>
    )
  }

  return (
    <div className={cn('min-w-0', className)}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={contentId}
        onClick={() => setOpen(!open)}
        className="ui-collapsible-trigger group inline-flex w-fit max-w-full items-center gap-1.5 rounded-md px-1.5 py-0.5 text-xs font-[400] text-faint outline-none transition-colors duration-(--motion-fast) hover:bg-muted/50 hover:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        {live ? (
          <span aria-hidden className="relative flex size-3.5 shrink-0 items-center justify-center">
            <span className="absolute size-2 rounded-full bg-state-running/25 animate-[status-halo_1.8s_ease-out_infinite] motion-reduce:hidden"/>
            <span className="size-1.5 rounded-full bg-state-running"/>
          </span>
        ) : (
          <ChevronRight className="ui-collapsible-chevron-side size-3.5 shrink-0 text-faint/80" aria-hidden/>
        )}
        <span className={cn(live ? 'text-shimmer' : 'text-muted-foreground/90')}>
          {live ? '正在深度思考' : (label ?? '思考过程')}
        </span>
        {live && liveSeconds != null && liveSeconds > 0 && (
          <span className="shrink-0 text-faint/80 tabular-nums" aria-hidden>{liveSeconds}s</span>
        )}
        {!live && ((modelMs != null && modelMs >= 500) || showTokens) && (
          <span className="truncate text-faint/80 tabular-nums">
            {modelMs != null && modelMs >= 500 && <span>· {formatDuration(modelMs)}</span>}
            {showTokens && <span> · {formatTokens(reasoningTokens)} tok</span>}
          </span>
        )}
        {live && text && (
          <ChevronRight className="ui-collapsible-chevron-side size-3 shrink-0 text-faint/75" aria-hidden/>
        )}
      </button>
      {panel && (
        <div
          id={contentId}
          data-state={open ? 'open' : 'closed'}
          aria-hidden={!open || undefined}
          inert={!open}
          className="ui-collapsible-body"
        >
          <div className="ui-collapsible-clip">
            <div className="mt-1 ml-[7px] border-l-2 border-border/55 pl-3 py-0.5">
              <div
                ref={scrollRef}
                onScroll={handleScroll}
                className="max-h-64 overflow-y-auto whitespace-pre-wrap break-words text-[12.5px] font-[400] leading-[1.7] text-muted-foreground/80 [scrollbar-width:thin]"
              >
                {panel.text}
              </div>
              {live && (panel.truncated || showFull) && (
                <div className="mt-1 flex items-center gap-2 text-[11px] font-[400] text-faint">
                  <span>
                    {showFull
                      ? `完整原文（${panel.totalChars.toLocaleString()} 字）`
                      : panel.omittedBlocks > 0
                        ? `已省略 ${panel.omittedBlocks} 处代码草稿`
                        : '仅显示近期内容'}
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowFull(prev => !prev)}
                    className="rounded-sm text-muted-foreground underline-offset-2 outline-none transition-colors hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {showFull ? '切回降噪摘要' : '查看完整原文'}
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
