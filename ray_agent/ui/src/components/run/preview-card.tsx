import {Expand, Eye, Globe, RotateCcw} from '@/components/ui/icons'
import {ContextMenuSurface} from '@/components/ui/context-menu'
import {IconAction} from '@/components/ui/icon-action'
import {menuItem, type MenuEntry} from '@/lib/context-menu-policy'
import type {ManagedPreview} from '@/lib/api/managed-previews'
import {cn} from '@/lib/utils'

const STATE_LABEL: Partial<Record<ManagedPreview['state'], string>> = {
  running: '运行中',
  starting: '正在打开…',
  failed: '打开失败',
}

const STATE_TONE: Partial<Record<ManagedPreview['state'], string>> = {
  running: 'text-state-success',
  starting: 'text-state-waiting',
  failed: 'text-state-failed',
}

export function PreviewCard({
  name,
  previewKind,
  note,
  live,
  missing = false,
  restoring = false,
  onOpen,
  onOpenFullscreen,
  onRestore,
  className,
}: {
  name: string
  previewKind: 'static' | 'service'
  note?: string
  live?: ManagedPreview | null
  missing?: boolean
  restoring?: boolean
  onOpen?: () => void
  onOpenFullscreen?: () => void
  onRestore?: () => void
  className?: string
}) {
  const effectiveKind = live?.kind ?? previewKind
  const state = live?.state ?? (effectiveKind === 'static' ? 'ready' : 'stopped')
  const stateLabel = missing ? (restoring ? '正在还原…' : '已移除') : STATE_LABEL[state]
  const displayName = live?.name ?? name
  const canOpen = Boolean(onOpen && !missing)
  const canFullscreen = Boolean(onOpenFullscreen && !missing)
  const canRestore = Boolean(missing && onRestore)
  const primaryClick = canOpen ? onOpen : canRestore ? onRestore : undefined
  const menu: MenuEntry[] = [
    ...(canOpen && onOpen ? [menuItem('打开预览', Eye, onOpen)] : []),
    ...(canFullscreen && onOpenFullscreen ? [menuItem('全屏预览', Expand, onOpenFullscreen)] : []),
    ...(canRestore && onRestore ? [menuItem('还原预览', RotateCcw, onRestore)] : []),
  ]

  return (
    <ContextMenuSurface items={menu}>
      <section
        aria-label={`项目预览：${displayName}`}
        className={cn(
          'group/preview flex items-center gap-3 rounded-xl border border-border/75 bg-card/80 px-3 py-2.5 transition-colors duration-(--motion-fast)',
          primaryClick ? 'hover:border-signal/35 hover:bg-card' : 'opacity-70',
          missing && 'border-dashed bg-muted/25',
          className,
        )}
      >
        <button
          type="button"
          disabled={!primaryClick || restoring}
          onClick={primaryClick}
          className="flex min-w-0 flex-1 items-center gap-3 rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none"
        >
          <span
            className={cn(
              'inline-flex size-8 shrink-0 items-center justify-center rounded-lg',
              missing ? 'bg-muted text-muted-foreground' : 'bg-signal-soft text-signal',
            )}
            aria-hidden
          >
            <Globe className="size-4" />
          </span>
          <span className="min-w-0 flex-1 space-y-0.5">
            <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span className="min-w-0 truncate text-sm font-medium text-foreground" dir="auto">{displayName}</span>
              {stateLabel && (
                <span className={cn('text-xs font-[400]', missing ? 'text-faint' : STATE_TONE[state])}>
                  {stateLabel}
                </span>
              )}
            </span>
            {note && <span className="block text-meta font-[400] text-muted-foreground wrap-anywhere">{note}</span>}
            {!missing && state === 'failed' && live?.error && (
              <span className="block text-xs font-[400] text-state-failed wrap-anywhere">{live.error}</span>
            )}
          </span>
        </button>
        {canRestore ? (
          <div className="flex shrink-0 items-center gap-0.5">
            <IconAction
              label={restoring ? '正在还原预览' : `还原预览 ${displayName}`}
              disabled={restoring}
              onClick={onRestore}
              className="text-muted-foreground hover:text-foreground"
            >
              <RotateCcw className={cn('size-4', restoring && 'animate-spin motion-reduce:animate-none')} aria-hidden />
            </IconAction>
          </div>
        ) : !missing && (
          <div className="flex shrink-0 items-center gap-0.5">
            <IconAction
              label={`打开预览 ${displayName}`}
              disabled={!canOpen}
              onClick={onOpen}
              className="text-muted-foreground hover:text-foreground"
            >
              <Eye className="size-4" aria-hidden />
            </IconAction>
            {canFullscreen && (
              <IconAction label={`全屏预览 ${displayName}`} onClick={onOpenFullscreen} className="text-muted-foreground hover:text-foreground">
                <Expand className="size-4" aria-hidden />
              </IconAction>
            )}
          </div>
        )}
      </section>
    </ContextMenuSurface>
  )
}
