import {useEffect, useState, type KeyboardEvent} from 'react'
import {Check, ChevronRight, Copy, Folder, Loader2, PanelRight, ShieldCheck, ShieldQuestion, Terminal, X} from '@/components/ui/icons'
import {Button} from '@/components/ui/button'
import {IconAction} from '@/components/ui/icon-action'
import {Kbd} from '@/components/ui/kbd'
import {useDeveloperMode} from '@/hooks/use-developer-mode'
import {copyText} from '@/lib/clipboard'
import {cn} from '@/lib/utils'
import type {ApprovalStatus, ToolCallView} from '@/lib/session-view'
import {toast} from 'sonner'
import {formatTime} from './format'
import {RunStatus} from './run-status'

type ApprovalCardProps = {
  call: ToolCallView
  status: ApprovalStatus
  decidedAt?: number | null
  /** 已点击、等待接口返回的一方 */
  submitting?: 'approve' | 'reject' | null
  workspaceRootPath?: string | null
  onApprove?: () => void
  onReject?: () => void
  /** 批准后在工作台查看这次调用 */
  onOpen?: () => void
  className?: string
}

const KEY_ARG: Partial<Record<ToolCallView['family'], {key: string; label: string}>> = {
  shell: {key: 'command', label: '命令'},
  file: {key: 'filepath', label: '文件'},
  browser: {key: 'url', label: '网址'},
}
const EXECUTION_SCOPE: Partial<Record<ToolCallView['family'], string>> = {
  shell: '本机执行',
  file: '本地文件',
  browser: '浏览器',
  mcp: '外部工具',
  a2a: '远程协作',
}

function stringify(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2) ?? String(value)
}

function formatApprovalDir(rawDir: unknown, workspaceRootPath?: string | null): string | null {
  if (typeof rawDir !== 'string' || !rawDir.trim()) return null
  const normalized = rawDir.trim().replaceAll('\\', '/').replace(/\/+$/, '')
  if (workspaceRootPath?.trim()) {
    const root = workspaceRootPath.trim().replaceAll('\\', '/').replace(/\/+$/, '')
    if (normalized === root) return '工作区根目录'
    if (normalized.startsWith(`${root}/`)) return normalized.slice(root.length + 1)
  }
  const parts = normalized.split('/').filter(Boolean)
  return parts.length > 2 ? `…/${parts.slice(-2).join('/')}` : normalized
}

const RESULT_BADGE: Record<Exclude<ApprovalStatus, 'pending'>, {label: string; tone: string}> = {
  approved: {label: '已批准', tone: 'bg-state-success-soft text-state-success'},
  rejected: {label: '已拒绝', tone: 'bg-muted text-muted-foreground'},
  expired: {label: '已失效', tone: 'bg-state-waiting-soft text-state-waiting'},
}

/** 批准后的执行情况：执行中、结果摘要或失败说明 */
function outcomeText(call: ToolCallView): string | null {
  if (call.status === 'running') return '正在执行'
  if (call.result?.error) return call.result.error
  if (call.status === 'succeeded') return call.result?.summary ? `执行完成：${call.result.summary}` : '执行完成'
  return null
}

/**
 * 审批卡：执行前需要操作者确认的工具调用。焦点在卡片内时按 Y 批准、N 拒绝。
 * 普通模式不展开多层内部参数；开发者模式平铺保留单个「原始参数」查看入口。
 */
export function ApprovalCard({
  call,
  status,
  decidedAt,
  submitting = null,
  workspaceRootPath,
  onApprove,
  onReject,
  onOpen,
  className,
}: ApprovalCardProps) {
  const {visibility} = useDeveloperMode()
  const [copied, setCopied] = useState(false)
  const args = call.raw.args ?? {}
  const keyArg = KEY_ARG[call.family]
  const highlighted = keyArg && args[keyArg.key] != null ? stringify(args[keyArg.key]) : null
  const rest = Object.entries(args).filter(([k]) => !(highlighted != null && k === keyArg?.key))
  const pending = status === 'pending'
  const busy = submitting != null
  const scope = EXECUTION_SCOPE[call.family]
  const shortDir = formatApprovalDir(args.exec_dir ?? args.cwd ?? args.workdir, workspaceRootPath)
  const approvedOutcome = status === 'approved' ? outcomeText(call) : null

  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 1600)
    return () => window.clearTimeout(timer)
  }, [copied])

  const onCopyHighlighted = () => {
    if (!highlighted) return
    void copyText(highlighted)
      .then(() => setCopied(true))
      .catch(error => toast.error(error instanceof Error ? error.message : '复制失败'))
  }

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!pending || busy || e.metaKey || e.ctrlKey || e.altKey) return
    const target = e.target as HTMLElement
    if (target.closest('input, textarea, [contenteditable="true"]')) return
    if (e.key === 'y' || e.key === 'Y') {
      e.preventDefault()
      onApprove?.()
    } else if (e.key === 'n' || e.key === 'N') {
      e.preventDefault()
      onReject?.()
    }
  }

  const HeaderIcon = pending
    ? ShieldQuestion
    : status === 'approved'
      ? ShieldCheck
      : call.family === 'shell'
        ? Terminal
        : ShieldQuestion

  return (
    <div
      role="group"
      aria-label={`审批：${call.title}`}
      onKeyDown={onKeyDown}
      className={cn(
        'rounded-xl border',
        pending
          ? 'border-state-waiting/35 bg-state-waiting-soft/40 px-3.5 py-3'
          : 'border-border/75 bg-card px-3.5 py-2.5',
        className,
      )}
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <HeaderIcon
          className={cn(
            'size-4 shrink-0',
            pending ? 'text-state-waiting' : status === 'approved' ? 'text-state-success' : 'text-muted-foreground',
          )}
          aria-hidden
        />
        <h3 className="min-w-24 flex-1 text-[13.5px] font-semibold wrap-anywhere">{call.verb}</h3>
        {pending ? (
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            <span className="text-state-waiting"><RunStatus place="approval" pending/></span>
            {scope && <><span aria-hidden>·</span><span>{scope}</span></>}
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            {scope && <span className="text-faint">{scope}</span>}
            <span className={cn('rounded-md px-1.5 py-0.5 text-[11px] font-medium', RESULT_BADGE[status].tone)}>
              {RESULT_BADGE[status].label}
            </span>
            {decidedAt != null && <span className="tabular-nums text-[11px] text-faint">{formatTime(decidedAt)}</span>}
          </div>
        )}
      </div>

      {shortDir && (
        <div className="mt-2 flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
          <Folder className="size-3.5 shrink-0 text-faint" aria-hidden/>
          <span className="truncate font-mono" title={String(args.exec_dir ?? args.cwd ?? args.workdir)}>{shortDir}</span>
        </div>
      )}

      {highlighted == null && call.target && <p className="mt-2 text-sm wrap-anywhere">{call.target}</p>}
      {highlighted != null && keyArg && (
        <div className="group/cmd relative mt-2">
          <pre
            aria-label={keyArg.label}
            tabIndex={0}
            className="max-h-40 overflow-auto rounded-lg border border-border/70 bg-muted/60 py-2 pl-3 pr-9 font-mono text-xs leading-5 whitespace-pre-wrap wrap-anywhere"
          >
            {call.family === 'shell' && <span className="mr-1.5 select-none text-faint" aria-hidden>$</span>}
            {highlighted}
          </pre>
          <button
            type="button"
            onClick={onCopyHighlighted}
            aria-label={`复制${keyArg.label}`}
            title={`复制${keyArg.label}`}
            className="absolute right-1.5 top-1.5 flex size-6 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-background/80 hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring group-hover/cmd:opacity-100"
          >
            {copied ? <Check className="size-3.5 text-state-success" aria-hidden/> : <Copy className="size-3.5" aria-hidden/>}
          </button>
        </div>
      )}

      {visibility.toolDetails && (
        <details className="group mt-2">
          <summary className="inline-flex cursor-pointer list-none items-center gap-1 rounded-sm text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
            <ChevronRight className="size-3.5 transition-transform group-open:rotate-90" aria-hidden/>原始参数
          </summary>
          <div className="mt-1.5 rounded-lg border border-border/60 bg-muted/35 px-2.5 py-2">
            <code className="block pb-1 font-mono text-[11px] text-faint wrap-anywhere">{call.toolset}.{call.name}</code>
            {rest.length > 0 && (
              <dl className="space-y-1 text-xs">
                {rest.map(([k, v]) => (
                  <div key={k} className="grid grid-cols-[minmax(4rem,30%)_minmax(0,1fr)] gap-x-3">
                    <dt className="font-mono text-muted-foreground wrap-anywhere">{k}</dt>
                    <dd className="min-w-0 font-mono whitespace-pre-wrap wrap-anywhere">{stringify(v)}</dd>
                  </div>
                ))}
              </dl>
            )}
          </div>
        </details>
      )}

      {pending ? (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" onClick={onApprove} disabled={busy || !onApprove} aria-keyshortcuts="Y">
            {submitting === 'approve' ? <Loader2 className="animate-spin" aria-hidden/> : <Check aria-hidden/>}
            {submitting === 'approve' ? '正在批准' : '批准这一次'}
            <Kbd className="ml-1 bg-primary-foreground/15 text-primary-foreground">Y</Kbd>
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={onReject} disabled={busy || !onReject} aria-keyshortcuts="N">
            {submitting === 'reject' ? <Loader2 className="animate-spin" aria-hidden/> : <X aria-hidden/>}
            {submitting === 'reject' ? '正在拒绝' : '拒绝'}
            <Kbd className="ml-1">N</Kbd>
          </Button>
        </div>
      ) : (approvedOutcome || status === 'expired') && (
        <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          {status === 'expired' ? (
            <span className="text-state-interrupted">未执行，可继续后续对话</span>
          ) : approvedOutcome && (
            <>
              <span className={call.status === 'failed' ? 'text-state-failed' : undefined}>{approvedOutcome}</span>
              {onOpen && call.status !== 'running' && (
                <IconAction
                  label="在工作台查看"
                  className="size-6 text-signal hover:text-signal"
                  onClick={onOpen}
                >
                  <PanelRight className="size-3.5" aria-hidden/>
                </IconAction>
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
}
