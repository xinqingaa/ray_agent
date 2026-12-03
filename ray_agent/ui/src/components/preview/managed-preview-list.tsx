import {useState} from 'react'
import {toast} from 'sonner'
import {Eye, Globe, MoreHorizontal, Play, Stop} from '@/components/ui/icons'
import {Button} from '@/components/ui/button'
import {ContextMenuSurface} from '@/components/ui/context-menu'
import {IconAction} from '@/components/ui/icon-action'
import {DangerConfirmDialog} from '@/components/ui/danger-confirm-dialog'
import {DropdownMenu, DropdownMenuContent, DropdownMenuTrigger} from '@/components/ui/dropdown-menu'
import {MenuEntryItems} from '@/components/ui/menu-entries'
import {managedPreviewsApi, type ManagedPreview} from '@/lib/api/managed-previews'
import {downloadPreviewSource} from '@/lib/api/preview'
import {isDesktop, revealInFileManager} from '@/lib/platform'
import type {FileView} from '@/lib/session-view'
import {cn} from '@/lib/utils'
import {
  isCoveredByManagedPreview, isHtmlFilename, managedPreviewMenuEntries, standaloneHtmlMenuEntries,
} from './preview-menu'

export {filterDeliveriesExcludingPreviews} from './preview-menu'

const STATE_LABEL: Record<ManagedPreview['state'], string> = {
  ready: '可预览',
  running: '运行中',
  starting: '正在打开…',
  stopped: '可预览',
  failed: '打开失败',
}

export function ManagedPreviewList({
  previews,
  htmlDeliveries,
  onOpen,
  onOpenFullscreen,
  onOpenDelivery,
  onOpenDeliveryFullscreen,
  onDownloadDelivery,
  onUpdated,
  onDeleted,
  onReveal,
  onRevealDelivery,
}: {
  previews: ManagedPreview[]
  htmlDeliveries?: FileView[]
  onOpen: (preview: ManagedPreview) => void
  onOpenFullscreen?: (preview: ManagedPreview) => void
  onOpenDelivery?: (file: FileView) => void
  onOpenDeliveryFullscreen?: (file: FileView) => void
  onDownloadDelivery?: (file: FileView) => void
  onUpdated?: (preview: ManagedPreview) => void
  onDeleted?: (previewId: string) => void
  onReveal?: (preview: ManagedPreview) => void
  onRevealDelivery?: (file: FileView) => void
}) {
  const [busyId, setBusyId] = useState<string | null>(null)
  const [removing, setRemoving] = useState<ManagedPreview | null>(null)
  const [shownRemoving, setShownRemoving] = useState<ManagedPreview | null>(null)
  if (removing && removing !== shownRemoving) setShownRemoving(removing)
  const standaloneHtml = (htmlDeliveries ?? []).filter(
    file => isHtmlFilename(file.filename) && !isCoveredByManagedPreview(file, previews),
  )
  const empty = !previews.length && !standaloneHtml.length
  if (empty && removing == null) return null

  const runAction = async (preview: ManagedPreview, action: 'start' | 'stop' | 'restart' | 'zip') => {
    if (busyId === preview.id) return
    setBusyId(preview.id)
    try {
      if (action === 'zip') {
        const saved = await managedPreviewsApi.exportZip(preview)
        if (saved) toast.success(`已导出「${preview.name}.zip」`)
        return
      }
      const next = action === 'start'
        ? await managedPreviewsApi.start(preview.id)
        : action === 'stop'
          ? await managedPreviewsApi.stop(preview.id)
          : await managedPreviewsApi.restart(preview.id)
      onUpdated?.(next)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '操作失败')
    } finally {
      setBusyId(current => (current === preview.id ? null : current))
    }
  }

  const confirmRemove = async (preview: ManagedPreview) => {
    await managedPreviewsApi.remove(preview.id)
    toast.success(`已移除预览「${preview.name}」`)
    requestAnimationFrame(() => onDeleted?.(preview.id))
  }

  const downloadHtml = async (file: FileView) => {
    if (onDownloadDelivery) {
      onDownloadDelivery(file)
      return
    }
    try {
      await downloadPreviewSource({kind: 'attachment', id: file.id, filename: file.filename})
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '下载失败')
    }
  }

  return (
    <section aria-label="可运行预览" className={empty ? undefined : 'mb-3 space-y-1'}>
      {!empty && <h2 className="px-1.5 py-1.5 text-xs font-medium text-faint">可运行预览</h2>}
      {!empty && <ul className="space-y-1">
        {previews.map(preview => {
          const busy = busyId === preview.id
          const running = preview.state === 'running'
          const reveal = preview.workspace_id && isDesktop()
            ? () => {
                if (onReveal) {
                  onReveal(preview)
                  return
                }
                void revealInFileManager(preview.root_id, preview.relative_path)
                  .catch(err => toast.error(err instanceof Error ? err.message : '无法显示位置'))
              }
            : undefined
          const menuEntries = managedPreviewMenuEntries(preview, {
            busy,
            onOpen: () => onOpen(preview),
            onOpenFullscreen: onOpenFullscreen ? () => onOpenFullscreen(preview) : undefined,
            onStart: () => void runAction(preview, 'start'),
            onStop: () => void runAction(preview, 'stop'),
            onRestart: () => void runAction(preview, 'restart'),
            onExportZip: () => void runAction(preview, 'zip'),
            onReveal: reveal,
            onRequestRemove: () => { requestAnimationFrame(() => setRemoving(preview)) },
          })
          return (
            <li key={preview.id}>
              <ContextMenuSurface items={menuEntries}>
                <div className="group flex items-center gap-2 rounded-lg px-2 py-1.5 transition-colors hover:bg-muted/55">
                  <button
                    type="button"
                    onClick={() => onOpen(preview)}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-md bg-signal-soft text-signal" aria-hidden>
                      <Globe className="size-3.5" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm" dir="auto">{preview.name}</span>
                      <span
                        className={cn(
                          'block truncate text-[11px]',
                          running || preview.state === 'ready' ? 'text-state-success'
                            : preview.state === 'failed' ? 'text-state-failed'
                              : 'text-muted-foreground',
                        )}
                      >
                        {STATE_LABEL[preview.state]}
                      </span>
                    </span>
                  </button>
                  <div className="flex shrink-0 items-center gap-0.5">
                    <IconAction label={`打开预览 ${preview.name}`} onClick={() => onOpen(preview)}>
                      <Eye className="size-3.5" aria-hidden />
                    </IconAction>
                    {preview.kind === 'service' && (
                      running ? (
                        <IconAction label={`停止 ${preview.name}`} disabled={busy} onClick={() => void runAction(preview, 'stop')}>
                          <Stop className="size-3.5" aria-hidden />
                        </IconAction>
                      ) : (
                        <IconAction label={`启动 ${preview.name}`} disabled={busy} onClick={() => void runAction(preview, 'start')}>
                          <Play className="size-3.5" aria-hidden />
                        </IconAction>
                      )
                    )}
                    <DropdownMenu modal={false}>
                      <DropdownMenuTrigger asChild>
                        <Button type="button" variant="ghost" size="icon-sm" aria-label={`${preview.name} 的更多操作`} className="text-muted-foreground">
                          <MoreHorizontal className="size-3.5" aria-hidden />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <MenuEntryItems entries={menuEntries}/>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </div>
              </ContextMenuSurface>
            </li>
          )
        })}
        {standaloneHtml.map(file => {
          const displayName = file.filename.replace(/\.html?$/i, '') || file.filename
          const menuEntries = standaloneHtmlMenuEntries({
            onOpen: () => onOpenDelivery?.(file),
            onOpenFullscreen: onOpenDeliveryFullscreen ? () => onOpenDeliveryFullscreen(file) : undefined,
            onDownload: () => void downloadHtml(file),
            onReveal: onRevealDelivery && file.relativePath ? () => onRevealDelivery(file) : undefined,
          })
          return (
            <li key={`html-${file.id}`}>
              <ContextMenuSurface items={menuEntries}>
                <div className="group flex items-center gap-2 rounded-lg px-2 py-1.5 transition-colors hover:bg-muted/55">
                  <button
                    type="button"
                    onClick={() => onOpenDelivery?.(file)}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-md bg-signal-soft text-signal" aria-hidden>
                      <Globe className="size-3.5" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm" dir="auto" title={file.filename}>{displayName}</span>
                      <span className="block truncate text-[11px] text-state-success">可直接打开</span>
                    </span>
                  </button>
                  <div className="flex shrink-0 items-center gap-0.5">
                    <IconAction label={`打开预览 ${file.filename}`} onClick={() => onOpenDelivery?.(file)}>
                      <Eye className="size-3.5" aria-hidden />
                    </IconAction>
                    <DropdownMenu modal={false}>
                      <DropdownMenuTrigger asChild>
                        <Button type="button" variant="ghost" size="icon-sm" aria-label={`${file.filename} 的更多操作`} className="text-muted-foreground">
                          <MoreHorizontal className="size-3.5" aria-hidden />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <MenuEntryItems entries={menuEntries}/>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </div>
              </ContextMenuSurface>
            </li>
          )
        })}
      </ul>}
      <DangerConfirmDialog
        open={removing != null}
        onOpenChange={open => { if (!open) setRemoving(null) }}
        contentClassName="max-w-[min(360px,calc(100%-2rem))] sm:max-w-[360px] gap-3 rounded-[18px] p-5"
        title={shownRemoving ? `移除预览「${shownRemoving.name}」？` : '移除预览？'}
        description="仅移除预览入口，不删源文件，可在对话中随时还原。"
        confirmLabel="移除预览"
        busyLabel="正在移除…"
        onConfirm={async () => {
          if (!removing) return
          await confirmRemove(removing)
        }}
      />
    </section>
  )
}
