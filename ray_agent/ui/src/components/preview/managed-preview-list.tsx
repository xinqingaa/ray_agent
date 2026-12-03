import {useRef, useState} from 'react'
import {toast} from 'sonner'
import {
  Download, Eye, Finder, Globe, MoreHorizontal, PackageOpen, Play, RotateCw, Stop, Trash2,
} from '@/components/ui/icons'
import {Button} from '@/components/ui/button'
import {IconAction} from '@/components/ui/icon-action'
import {DangerConfirmDialog} from '@/components/ui/danger-confirm-dialog'
import {DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger} from '@/components/ui/dropdown-menu'
import {managedPreviewsApi, type ManagedPreview} from '@/lib/api/managed-previews'
import {downloadPreviewSource} from '@/lib/api/preview'
import {fileManagerName, isDesktop, revealInFileManager} from '@/lib/platform'
import type {FileView} from '@/lib/session-view'
import {cn} from '@/lib/utils'

const STATE_LABEL: Record<ManagedPreview['state'], string> = {
  ready: '可预览',
  running: '运行中',
  starting: '正在打开…',
  stopped: '可预览',
  failed: '打开失败',
}

function isHtmlFilename(name: string) {
  return /\.html?$/i.test(name.trim())
}

function isCoveredByManaged(file: FileView, previews: ManagedPreview[]) {
  const rel = file.relativePath?.replace(/^\/+/, '') ?? ''
  const lowerName = file.filename.toLowerCase()
  return previews.some(preview => {
    const pRel = preview.relative_path.replace(/^\/+/, '')
    if (rel && pRel && (pRel === rel || `${pRel}/${preview.entry_path}` === rel)) return true
    if (pRel && pRel.split('/').at(-1)?.toLowerCase() === lowerName) return true
    return false
  })
}

export function ManagedPreviewList({
  previews,
  htmlDeliveries,
  onOpen,
  onOpenDelivery,
  onDownloadDelivery,
  onUpdated,
  onDeleted,
  onReveal,
  onRevealDelivery,
}: {
  previews: ManagedPreview[]
  htmlDeliveries?: FileView[]
  onOpen: (preview: ManagedPreview) => void
  onOpenDelivery?: (file: FileView) => void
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
  const nextDialog = useRef<(() => void) | null>(null)
  const standaloneHtml = (htmlDeliveries ?? []).filter(
    file => isHtmlFilename(file.filename) && !isCoveredByManaged(file, previews),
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
          return (
            <li
              key={preview.id}
              className="group flex items-center gap-2 rounded-lg border border-border/60 bg-card/60 px-2 py-1.5 hover:bg-muted/50"
            >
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
                  <DropdownMenuContent
                    align="end"
                    onCloseAutoFocus={event => {
                      const open = nextDialog.current
                      if (!open) return
                      nextDialog.current = null
                      event.preventDefault()
                      open()
                    }}
                  >
                    <DropdownMenuItem onSelect={() => onOpen(preview)}>
                      <Eye />打开预览
                    </DropdownMenuItem>
                    {preview.kind === 'service' && (
                      <DropdownMenuItem disabled={busy} onSelect={() => void runAction(preview, 'restart')}>
                        <RotateCw />重新启动
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuItem disabled={busy} onSelect={() => void runAction(preview, 'zip')}>
                      <PackageOpen />打包导出 ZIP
                    </DropdownMenuItem>
                    {reveal && (
                      <DropdownMenuItem onSelect={reveal}>
                        <Finder />在 {fileManagerName()} 中显示
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuSeparator />
                    <DropdownMenuItem disabled={busy} onSelect={() => { nextDialog.current = () => setRemoving(preview) }} className="text-state-failed">
                      <Trash2 />移除预览…
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </li>
          )
        })}
        {standaloneHtml.map(file => {
          const displayName = file.filename.replace(/\.html?$/i, '') || file.filename
          return (
            <li
              key={`html-${file.id}`}
              className="group flex items-center gap-2 rounded-lg border border-border/60 bg-card/60 px-2 py-1.5 hover:bg-muted/50"
            >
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
                    <DropdownMenuItem onSelect={() => onOpenDelivery?.(file)}>
                      <Eye />打开预览
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => void downloadHtml(file)}>
                      <Download />下载原件
                    </DropdownMenuItem>
                    {onRevealDelivery && file.relativePath && (
                      <DropdownMenuItem onSelect={() => onRevealDelivery(file)}>
                        <Finder />在 {fileManagerName()} 中显示
                      </DropdownMenuItem>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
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
