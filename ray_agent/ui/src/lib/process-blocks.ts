import {formatDuration} from '@/components/run/format'
import {createDeveloperVisibility} from '@/hooks/use-developer-mode'
import type {RunView, TimelineItem, ToolCallView, TurnView} from '@/lib/session-view'

type ProcessItem = Extract<TimelineItem, {kind: 'narration' | 'tools'}>

export type ProcessBlock = {
  id: string
  runId: string | null
  turnIndex: number | null
  items: ProcessItem[]
}

export type TimelineRow =
  | {type: 'item'; item: TimelineItem}
  | {type: 'process'; block: ProcessBlock}

export type RunFold = {id: string; runId: string; rows: TimelineRow[]}

export type FoldedRow = TimelineRow | {type: 'fold'; fold: RunFold}

const FOLDED_NOTICES = new Set<TimelineItem['kind']>(['compaction', 'attempt'])

const rowRunId = (row: TimelineRow) => row.type === 'process' ? row.block.runId : row.item.runId

/** 已有最终回复，或非最新运行已结束：连续过程块与压缩、重试提示收进折叠块；最新一次未产出 final 的停止/中断/失败运行保持展开。 */
export function foldSettledRuns(rows: TimelineRow[]): FoldedRow[] {
  const lastRunId = [...rows].reverse().map(rowRunId).find(Boolean) ?? null
  const settled = new Set(rows.flatMap(row =>
    row.type === 'item' && row.item.runId &&
    (row.item.kind === 'final' || (row.item.kind === 'run_end' && row.item.runId !== lastRunId))
      ? [row.item.runId]
      : []))
  const ended = new Set<string>()
  const result: FoldedRow[] = []
  for (const row of rows) {
    const runId = rowRunId(row)
    if (row.type === 'item' && (row.item.kind === 'final' || row.item.kind === 'run_end') && runId) ended.add(runId)
    const hasPartialOutput = row.type === 'item' && row.item.kind === 'attempt' && Boolean(row.item.partialText || row.item.partialReasoning)
    const foldable = row.type === 'process' || (FOLDED_NOTICES.has(row.item.kind) && !hasPartialOutput)
    if (!runId || !settled.has(runId) || ended.has(runId) || !foldable) {
      result.push(row)
      continue
    }
    const previous = result.at(-1)
    let fold = previous?.type === 'fold' && previous.fold.runId === runId ? previous.fold : undefined
    if (!fold) {
      const firstId = row.type === 'process' ? row.block.id : row.item.id
      fold = {id: `fold-${runId}-${firstId}`, runId, rows: []}
      result.push({type: 'fold', fold})
    }
    fold.rows.push(row)
  }
  return result.map(row => row.type === 'fold' && row.fold.rows.length === 1 ? row.fold.rows[0] : row)
}

export function foldSummary(fold: RunFold, counts: boolean): string {
  const blocks = fold.rows.flatMap(row => row.type === 'process' ? [row.block] : [])
  const tools = blocks.reduce((sum, block) => sum + block.items.reduce((n, item) => n + (item.kind === 'tools' ? item.calls.length : 0), 0), 0)
  return ['执行过程', `${blocks.length} 步`, counts && tools > 0 ? `${tools} 个工具` : ''].filter(Boolean).join(' · ')
}

export function groupProcessBlocks(items: TimelineItem[]): TimelineRow[] {
  const rows: TimelineRow[] = []
  let index = 0
  while (index < items.length) {
    const item = items[index]
    if (item.kind !== 'narration' && item.kind !== 'tools') {
      rows.push({type: 'item', item})
      index += 1
      continue
    }
    const chunk: ProcessItem[] = []
    const runId = item.runId
    while (index < items.length) {
      const next = items[index]
      if ((next.kind !== 'narration' && next.kind !== 'tools') || next.runId !== runId) break
      chunk.push(next)
      index += 1
    }
    for (const block of splitChunk(chunk)) rows.push({type: 'process', block})
  }
  return rows
}

function splitChunk(chunk: ProcessItem[]): ProcessBlock[] {
  const turns: Array<number | null> = chunk.map(item => item.kind === 'tools' ? item.turnIndex : item.turnIndex ?? null)
  for (let i = 0; i < chunk.length; i++) {
    const item = chunk[i]
    if (item.kind !== 'narration' || item.turnIndex != null) continue
    let found: number | null = null
    for (let j = i + 1; j < chunk.length; j++) {
      const next = chunk[j]
      if (next.kind === 'tools') {found = next.turnIndex; break}
      if (next.kind === 'narration' && next.turnIndex != null) {found = next.turnIndex; break}
    }
    if (found == null) {
      for (let j = i - 1; j >= 0; j--) {
        if (turns[j] != null) {found = turns[j]; break}
      }
    }
    turns[i] = found
  }
  const blocks: ProcessBlock[] = []
  for (let i = 0; i < chunk.length; i++) {
    const turn = turns[i]
    const last = blocks[blocks.length - 1]
    if (last && last.turnIndex === turn) last.items.push(chunk[i])
    else blocks.push({id: chunk[i].id, runId: chunk[i].runId, turnIndex: turn, items: [chunk[i]]})
  }
  return blocks
}

export function processSettled(items: TimelineItem[], block: ProcessBlock): boolean {
  const lastId = block.items[block.items.length - 1]?.id
  const index = items.findIndex(item => item.id === lastId)
  const rest = index < 0 ? [] : items.slice(index + 1)
  const lastRunId = [...items].reverse().find(item => item.runId)?.runId ?? null
  return rest.some(
    item =>
      item.runId === block.runId &&
      (item.kind === 'final' || (!!item.runId && item.kind === 'run_end' && item.runId !== lastRunId))
  )
}

export function processBlockOpen(settled: boolean, override: boolean | null, streaming: boolean): boolean {
  if (streaming) return true
  return override ?? !settled
}

export function processSummary(block: ProcessBlock, options = {counts: true, narration: true}): string {
  const calls = block.items.flatMap(item => item.kind === 'tools' ? item.calls : [])
  const narration = block.items.find(item => item.kind === 'narration')
  const line = narration?.kind === 'narration'
    ? narration.text.split('\n').map(part => part.trim()).find(Boolean) ?? ''
    : ''
  const clipped = line.length > 42 ? `${line.slice(0, 42)}…` : line
  const verbs = [...new Set(calls.map(call => call.verb).filter(Boolean))].slice(0, 3)
  // 同一轮已确认有工具调用时，折叠态摘要优先展示工具动作或计数，过渡旁白留到展开查看。
  const showNarration = options.narration && calls.length === 0
  const parts = [
    options.counts && calls.length > 0 ? `${calls.length} 个工具` : '',
    verbs.join('、'),
    showNarration ? clipped : '',
  ].filter(Boolean)
  return parts.join(' · ') || '执行进展'
}

const rowItems = (row: TimelineRow): readonly TimelineItem[] => row.type === 'process' ? row.block.items : [row.item]

function executionCalls(rows: readonly TimelineRow[]): ToolCallView[] {
  return rows.flatMap(row => rowItems(row).flatMap(item => item.kind === 'tools' ? item.calls : []))
    .sort((a, b) => a.startedAt - b.startedAt)
}

export function hasTurnThinking(turn: TurnView): boolean {
  return Boolean(turn.reasoningContent?.trim()) || (turn.usage?.reasoning ?? 0) > 0
}

export function collectExecutionStats(rows: readonly TimelineRow[], run?: RunView) {
  const calls = executionCalls(rows)
  const callIds = new Set(calls.map(call => call.callId))
  const involved = new Set<number>()
  const counted = new Set<number>()
  let processCount = 0
  for (const row of rows) {
    if (row.type === 'process') {
      processCount += 1
      if (row.block.turnIndex != null) involved.add(row.block.turnIndex)
    }
    for (const item of rowItems(row)) {
      if ((item.kind === 'narration' || item.kind === 'tools' || item.kind === 'attempt') && item.turnIndex != null) {
        involved.add(item.turnIndex)
        if (item.kind === 'tools' && item.calls.length) counted.add(item.turnIndex)
      }
    }
  }
  let thinkingMs = 0
  for (const turn of run?.turns ?? []) {
    const hasCalls = turn.toolCallIds.some(id => callIds.has(id))
    if (hasCalls) counted.add(turn.index)
    if ((involved.has(turn.index) || hasCalls) && hasTurnThinking(turn)) {
      counted.add(turn.index)
      thinkingMs += turn.modelMs ?? 0
    }
  }
  return {
    turnsCount: Math.max(processCount, counted.size, Number(calls.length > 0)),
    toolCount: calls.length,
    thinkingMs,
    hasRunning: calls.some(call => call.status === 'running'),
    hasFailed: calls.some(call => call.status === 'failed' || call.status === 'denied'),
  }
}

export function formatExecutionHeader(stats: ReturnType<typeof collectExecutionStats>, {developer, liveVerb, settled, milestoneCount}: {
  developer: boolean; liveVerb?: string | null; settled: boolean; milestoneCount?: number
}): string {
  const {thinkingMs, toolCount, turnsCount} = stats
  const thinking = thinkingMs >= 500 ? ` · 思考 ${formatDuration(thinkingMs)}` : ''
  if (developer) {
    const turns = Math.max(1, turnsCount)
    const tools = toolCount > 0 ? ` · ${toolCount} 次工具` : ''
    return settled ? `已完成 · ${turns} 轮模型${tools}${thinking}` : `进行中 · 第 ${turns} 轮${tools}`
  }
  if (!settled) return liveVerb || '正在执行'
  const visibleSteps = milestoneCount ?? toolCount
  if (visibleSteps === 0 && thinkingMs >= 500) return `已思考 ${formatDuration(thinkingMs)}`
  const steps = visibleSteps > 0 ? ` · ${visibleSteps} 步` : ''
  return thinking || steps ? `已完成${thinking}${steps}` : '执行过程'
}

export function formatDevToolTarget(target: string, workspaceRootPath?: string | null): string {
  if (!target) return ''
  const previewMatch = target.match(/^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\/s\/[^/]+(\/.*)?$/i)
  if (previewMatch) return `preview:${previewMatch[1] || '/'}`
  if (workspaceRootPath) {
    const normalizedRoot = workspaceRootPath.replaceAll('\\', '/').replace(/\/+$/, '')
    const normalizedTarget = target.replaceAll('\\', '/')
    if (normalizedTarget === normalizedRoot) return '.'
    if (normalizedRoot && normalizedTarget.startsWith(`${normalizedRoot}/`)) {
      return normalizedTarget.slice(normalizedRoot.length + 1)
    }
  }
  return target
}

export function isInternalToolCall(call: Pick<ToolCallView, 'name'>): boolean {
  return call.name === 'enable_capabilities'
}

const normalVisibility = createDeveloperVisibility(false)
const businessActions = {
  read: ['读取了文件', (n: number) => `读取了 ${n} 个文件`],
  write: ['编写了文件', (n: number) => `修改了 ${n} 个文件`],
  list: ['查看了目录', (n: number) => `查看了 ${n} 次目录`],
  find: ['查找了文件', (n: number) => `查找了 ${n} 处文件`],
  shell: ['运行了本机处理', (n: number) => `运行了 ${n} 次处理`],
  browser: ['检查了网页预览', (n: number) => `检查了页面（${n} 次）`],
  search: ['查询了网页资料', (n: number) => `查询了 ${n} 次网页资料`],
  deliver: ['整理了交付文件', (n: number) => `整理了 ${n} 批交付文件`],
  preview: ['生成了应用内预览'],
  remember: ['更新了工作区记忆'],
  recall: ['检索了工作区记忆'],
} satisfies Record<string, [string, ((count: number) => string)?]>

function businessCategory({name, family}: ToolCallView): keyof typeof businessActions | 'internal' | undefined {
  if (name === 'enable_capabilities') return 'internal'
  if (['read_file', 'read_document', 'file_read'].includes(name)) return 'read'
  if (['write_file', 'edit_file', 'patch_file', 'replace_in_file', 'file_write', 'file_str_replace'].includes(name)) return 'write'
  if (['list_dir', 'list_directory', 'file_list'].includes(name)) return 'list'
  if (['search_files', 'glob', 'grep', 'find_files', 'file_find_by_name',
    'file_find_in_content', 'search_in_file'].includes(name)) return 'find'
  if (name === 'register_preview') return 'preview'
  if (name === 'memory_remember') return 'remember'
  if (name.startsWith('memory_') || name.startsWith('knowledge_')) return 'recall'
  if (name === 'shell_execute' || family === 'shell') return 'shell'
  if (family === 'browser') return 'browser'
  if (name === 'search_web' || name === 'web_fetch' || family === 'search') return 'search'
  if (name === 'deliver_files' || family === 'deliver') return 'deliver'
}

export function normalToolVerb(call: ToolCallView): string {
  if ((call.name && call.verb?.includes(call.name)) || !/\p{Script=Han}/u.test(call.verb) || (call.family === 'mcp' && call.verb.includes(' / '))) {
    return call.family === 'mcp' ? '调用扩展工具' : '处理任务'
  }
  return call.verb
}

type MilestoneStatus = 'running' | 'failed' | 'stopped' | 'succeeded'

function milestoneStatus(call: ToolCallView): MilestoneStatus {
  if (call.status === 'denied' || call.status === 'cancelled' || call.status === 'skipped') return 'stopped'
  return call.status
}

function milestoneError(call: ToolCallView): string | undefined {
  const error = call.result?.error?.trim()
  if (!error) return undefined
  const line = error.split('\n', 1)[0]
  if (/\p{Script=Han}/u.test(line) && !/[{}`]/.test(line) && !(call.name && line.includes(call.name))
    && !(call.family === 'shell' && call.target && line.includes(call.target))) return line
  return call.status === 'denied' ? '操作被拒绝' : milestoneStatus(call) === 'stopped' ? '操作未完成' : '操作未成功'
}

export function buildNormalMilestones(rows: readonly TimelineRow[]) {
  const groups: {category?: keyof typeof businessActions; calls: ToolCallView[]}[] = []
  for (const call of executionCalls(rows)) {
    const category = businessCategory(call)
    // 普通模式过滤纯内部能力解锁调用，除非该调用失败需要提示原因。
    if (category === 'internal' && call.status !== 'failed') continue
    const normalizedCategory = category === 'internal' ? undefined : category
    const previous = groups.at(-1)
    if (previous && previous.category === normalizedCategory && (normalizedCategory || previous.calls[0].name === call.name)) previous.calls.push(call)
    else groups.push({category: normalizedCategory, calls: [call]})
  }
  return groups.map(({category, calls}) => {
    const first = calls[0]
    const [single, plural] = category ? businessActions[category] : [normalToolVerb(first), (n: number) => `${normalToolVerb(first)}（${n} 次）`] as const
    const statuses = new Set(calls.map(milestoneStatus))
    const status = (['running', 'failed', 'stopped', 'succeeded'] as const).find(value => statuses.has(value)) ?? 'succeeded'
    const errorCall = calls.find(call => ['failed', 'stopped'].includes(milestoneStatus(call)) && call.result?.error?.trim())
    return {
      id: first.callId,
      label: calls.length > 1 && plural ? plural(calls.length) : single,
      status,
      errorNote: errorCall ? milestoneError(errorCall) : undefined,
      inspectCallId: calls.find(call => normalVisibility.canInspectTool(call.family))?.callId,
    }
  })
}
