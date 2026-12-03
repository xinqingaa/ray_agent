import {Download, Expand, Eye, Globe, RotateCcw} from '@/components/ui/icons'
import {ContextMenuSurface} from '@/components/ui/context-menu'
import {IconAction} from '@/components/ui/icon-action'
import {Tooltip, TooltipContent, TooltipTrigger} from '@/components/ui/tooltip'
import {menuItem, type MenuEntry} from '@/lib/context-menu-policy'
import type {ManagedPreview} from '@/lib/api/managed-previews'
import type {FileView} from '@/lib/session-view'
import {cn} from '@/lib/utils'
import {FileTypeBadge} from './file-icon'
import {formatBytes} from './format'

const STATE_LABEL: Partial<Record<ManagedPreview['state'], string>> = {
  running: '运行中',
  starting: '启动中',
  failed: '打开失败',
}

const STATE_TONE: Partial<Record<ManagedPreview['state'], string>> = {
  running: 'text-state-success',
  starting: 'text-signal',
  failed: 'text-state-failed',
}

type PreviewDetails = {
  name: string
  previewKind: 'static' | 'service'
  note?: string
  live?: ManagedPreview | null
  missing?: boolean
  restoring?: boolean
  menuEntries?: MenuEntry[]
  onOpenFullscreen?: () => void
  onRestore?: () => void
  className?: string
}

export function PreviewCard({
  name,
  previewKind,
  note,
  live,
  missing = false,
  restoring = false,
  menuEntries,
  onOpen,
  onOpenFullscreen,
  onRestore,
  className,
}: PreviewDetails & {onOpen?: () => void}) {
  const state = live?.state ?? (previewKind === 'static' ? 'ready' : 'stopped')
  const stateLabel = missing ? '已移除' : STATE_LABEL[state]
  const displayName = live?.name ?? name
  const canOpen = Boolean(onOpen && !missing)
  const canFullscreen = Boolean(onOpenFullscreen && !missing)
  const canRestore = Boolean(missing && onRestore)
  const primaryClick = canOpen ? onOpen : canRestore ? onRestore : undefined
  const menu: MenuEntry[] = menuEntries ?? [
    ...(canOpen && onOpen ? [menuItem('打开预览', Eye, onOpen)] : []),
    ...(canFullscreen && onOpenFullscreen ? [menuItem('全屏预览', Expand, onOpenFullscreen)] : []),
    ...(canRestore && onRestore ? [menuItem('还原预览', RotateCcw, onRestore, {disabled: restoring})] : []),
  ]

  return (
    <ContextMenuSurface items={menu}>
      <section
        aria-label={`项目预览：${displayName}`}
        title={!primaryClick || restoring ? note : undefined}
        className={cn(
          'group/preview flex w-full max-w-[28rem] items-center gap-2.5 rounded-xl border border-border/75 bg-card p-2 pl-2.5 transition-[border-color,background-color] duration-(--motion-fast)',
          primaryClick ? 'hover:border-border hover:bg-muted/35' : 'opacity-70',
          missing && 'border-dashed bg-muted/25',
          className,
        )}
      >
        <button
          type="button"
          title={note}
          disabled={!primaryClick || restoring}
          onClick={primaryClick}
          className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none"
        >
          <span
            className={cn(
              'inline-flex size-8 shrink-0 items-center justify-center rounded-lg',
              missing ? 'bg-muted text-muted-foreground' : 'bg-signal-soft/75 text-signal',
            )}
            aria-hidden
          >
            <Globe className="size-4" />
          </span>
          <span className="min-w-0 flex-1 space-y-0.5">
            <span className="block truncate text-[13.5px] font-medium text-foreground" dir="auto">{displayName}</span>
            <span className="flex items-center gap-1.5 text-[11.5px] font-[400] text-muted-foreground">
              <span>{previewKind === 'service' ? '本地工具' : '互动预览'}</span>
              {stateLabel && (
                <span className={cn('inline-flex items-center gap-1', missing ? 'text-faint' : STATE_TONE[state])}>
                  <span aria-hidden>·</span>
                  {state === 'running' && !missing && <span className="size-1.5 rounded-full bg-state-success" aria-hidden/>}
                  <span>{stateLabel}</span>
                </span>
              )}
            </span>
            {!missing && state === 'failed' && live?.error && (
              <span className="block text-xs font-[400] text-state-failed wrap-anywhere">{live.error}</span>
            )}
          </span>
        </button>
        {canRestore ? (
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              disabled={restoring}
              onClick={onRestore}
              aria-label={restoring ? '正在还原预览' : `还原预览 ${displayName}`}
              className="inline-flex h-7 items-center gap-1 rounded-lg px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
            >
              <RotateCcw className={cn('size-3.5', restoring && 'animate-spin motion-reduce:animate-none')} aria-hidden />
              <span>{restoring ? '还原中' : '还原'}</span>
            </button>
          </div>
        ) : !missing && (
          <div className="flex shrink-0 items-center gap-0.5 text-muted-foreground">
            <IconAction label={`打开预览 ${displayName}`} onClick={onOpen} disabled={!canOpen} className="size-7 hover:text-foreground">
              <Eye className="size-3.5" aria-hidden />
            </IconAction>
            {canFullscreen && (
              <IconAction label={`全屏预览 ${displayName}`} onClick={onOpenFullscreen} className="size-7 hover:text-foreground">
                <Expand className="size-3.5" aria-hidden />
              </IconAction>
            )}
          </div>
        )}
      </section>
    </ContextMenuSurface>
  )
}

export function UnifiedHtmlArtifactCard({
  name,
  file,
  previewKind,
  note,
  live,
  missing = false,
  restoring = false,
  menuEntries,
  onOpenPreview,
  onOpenFullscreen,
  onDownload,
  onRestore,
  className,
}: PreviewDetails & {
  file: FileView
  onOpenPreview?: () => void
  onDownload?: () => void
}) {
  const displayName = live?.name || name || file.filename
  const state = live?.state ?? (previewKind === 'static' ? 'ready' : 'stopped')
  const stateLabel = missing ? '已移除' : STATE_LABEL[state]
  const canOpen = Boolean(onOpenPreview && !missing)
  const canRestore = Boolean(missing && onRestore)
  const primaryClick = canOpen ? onOpenPreview : canRestore ? onRestore : undefined
  const menu: MenuEntry[] = menuEntries ?? [
    ...(!missing && onOpenPreview ? [menuItem('打开预览', Eye, onOpenPreview)] : []),
    ...(!missing && onOpenFullscreen ? [menuItem('全屏预览', Expand, onOpenFullscreen)] : []),
    ...(missing && onRestore ? [menuItem('还原预览', RotateCcw, onRestore, {disabled: restoring})] : []),
    ...(onDownload ? [menuItem('下载 HTML', Download, onDownload)] : []),
  ]
  const mainTrigger = (
    <button
      type="button"
      disabled={!primaryClick || restoring}
      onClick={primaryClick}
      className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none"
    >
      <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted/55">
        <FileTypeBadge extension={file.extension || '.html'} compact/>
      </span>
      <span className="min-w-0 flex-1 space-y-0.5">
        <span className="block truncate text-[13.5px] font-medium text-foreground" dir="auto">{displayName}</span>
        <span className="flex items-center gap-1.5 truncate text-[11.5px] font-[400] text-muted-foreground tabular-nums">
          <span>互动网页 · {formatBytes(file.size)}</span>
          {stateLabel && (
            <span className={cn('inline-flex items-center gap-1', missing ? 'text-faint' : STATE_TONE[state])}>
              <span aria-hidden>·</span>
              {state === 'running' && !missing && <span className="size-1.5 rounded-full bg-state-success" aria-hidden/>}
              <span>{stateLabel}</span>
            </span>
          )}
        </span>
      </span>
    </button>
  )

  return (
    <ContextMenuSurface items={menu}>
      <section aria-label={`HTML 成品：${displayName}`} aria-description={note} className={cn(
        'group/artifact flex w-full max-w-[28rem] items-center gap-2.5 rounded-xl border border-border/75 bg-card p-2 pl-2.5 transition-[border-color,background-color] duration-(--motion-fast)',
        primaryClick ? 'hover:border-border hover:bg-muted/35' : '',
        missing && 'border-dashed bg-muted/25',
        className,
      )}>
        {note ? (
          <Tooltip>
            <TooltipTrigger asChild>{mainTrigger}</TooltipTrigger>
            <TooltipContent className="max-w-xs wrap-anywhere">{note}</TooltipContent>
          </Tooltip>
        ) : mainTrigger}
        <div className="flex shrink-0 items-center gap-0.5 text-muted-foreground">
          {missing ? (
            <button
              type="button"
              disabled={!onRestore || restoring}
              onClick={onRestore}
              aria-label={restoring ? '正在还原预览' : `还原预览 ${displayName}`}
              className="inline-flex h-7 items-center gap-1 rounded-lg px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
            >
              <RotateCcw className={cn('size-3.5', restoring && 'animate-spin motion-reduce:animate-none')} aria-hidden/>
              <span>{restoring ? '还原中' : '还原'}</span>
            </button>
          ) : (
            <>
              <IconAction label={`打开预览 ${displayName}`} onClick={onOpenPreview} disabled={!onOpenPreview} className="size-7 hover:text-foreground">
                <Eye className="size-3.5" aria-hidden/>
              </IconAction>
              <IconAction label={`全屏预览 ${displayName}`} onClick={onOpenFullscreen} disabled={!onOpenFullscreen} className="size-7 hover:text-foreground">
                <Expand className="size-3.5" aria-hidden/>
              </IconAction>
            </>
          )}
          <IconAction label={`下载 HTML ${file.filename}`} onClick={onDownload} disabled={!onDownload} className="size-7 hover:text-foreground">
            <Download className="size-3.5" aria-hidden/>
          </IconAction>
        </div>
      </section>
    </ContextMenuSurface>
  )
}
