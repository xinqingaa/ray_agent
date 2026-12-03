import type {KnowledgeReference} from '@/lib/api/types'

export const CITATION_HOVER_DELAY_MS = 150
export const CITATION_CLOSE_GRACE_MS = 120

const CITABLE_TYPES = new Set<KnowledgeReference['source_type']>([
  'document_chunk',
  'memory',
  'session_summary',
])

/** 保持引用索引与回复中的角标顺序一致，重复出现的来源复用首个编号。 */
export function citationIdentifiers(text: string) {
  return [...new Set(Array.from(text.matchAll(/\]\(#rayagent-source-([a-zA-Z0-9_-]{1,128})\)/g), match => match[1]))]
}

/** 统一解析文件片段、工作区记忆与历史对话摘要三类来源，未登记的标识不渲染为角标。 */
export function resolveRunCitations(identifiers: string[], sources: KnowledgeReference[]) {
  return identifiers.flatMap(id => sources.find(source =>
    CITABLE_TYPES.has(source.source_type) && source.source_id === id,
  ) ?? [])
}

type TimerApi = {
  setTimeout: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>
  clearTimeout: (handle: ReturnType<typeof setTimeout>) => void
}

/**
 * NotebookLM 风格角标悬停防抖控制器：
 * - 悬停/聚焦达到 150ms 后打开预览卡片，未满 150ms 离开则取消；
 * - 从角标移入预览卡片给予短暂过渡时间避免闪烁；
 * - 单击立即取消计时并关闭预览，直接执行一步跳转。
 */
export function createCitationHoverController(
  onOpenChange: (open: boolean) => void,
  options: {openDelayMs?: number; closeDelayMs?: number; timers?: TimerApi} = {},
) {
  const openDelay = options.openDelayMs ?? CITATION_HOVER_DELAY_MS
  const closeDelay = options.closeDelayMs ?? CITATION_CLOSE_GRACE_MS
  const timers: TimerApi = options.timers ?? {
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: handle => globalThis.clearTimeout(handle),
  }
  let openTimer: ReturnType<typeof setTimeout> | null = null
  let closeTimer: ReturnType<typeof setTimeout> | null = null
  let isOpen = false

  const clearOpen = () => {
    if (openTimer != null) {
      timers.clearTimeout(openTimer)
      openTimer = null
    }
  }
  const clearClose = () => {
    if (closeTimer != null) {
      timers.clearTimeout(closeTimer)
      closeTimer = null
    }
  }
  const setOpen = (next: boolean) => {
    if (isOpen === next) return
    isOpen = next
    onOpenChange(next)
  }

  return {
    enterTrigger() {
      clearClose()
      if (isOpen || openTimer != null) return
      openTimer = timers.setTimeout(() => {
        openTimer = null
        setOpen(true)
      }, openDelay)
    },
    leaveTrigger() {
      clearOpen()
      if (!isOpen) return
      clearClose()
      closeTimer = timers.setTimeout(() => {
        closeTimer = null
        setOpen(false)
      }, closeDelay)
    },
    enterCard() {
      clearClose()
    },
    leaveCard() {
      clearOpen()
      if (!isOpen) return
      clearClose()
      closeTimer = timers.setTimeout(() => {
        closeTimer = null
        setOpen(false)
      }, closeDelay)
    },
    closeNow() {
      clearOpen()
      clearClose()
      setOpen(false)
    },
    syncOpen(next: boolean) {
      if (!next) clearOpen()
      clearClose()
      isOpen = next
    },
    dispose() {
      clearOpen()
      clearClose()
    },
  }
}
