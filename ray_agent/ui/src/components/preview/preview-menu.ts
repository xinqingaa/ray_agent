import {
  Download, Expand, ExternalLink, Eye, Finder, PackageOpen, Play, RotateCcw, RotateCw, Stop, Terminal, Trash2,
} from '@/components/ui/icons'
import type {ManagedPreview} from '@/lib/api/managed-previews'
import {menuItem, tidyEntries, type MenuEntry} from '@/lib/context-menu-policy'
import {fileManagerName, isDesktop, openExternal} from '@/lib/platform'
import type {FileView} from '@/lib/session-view'

export function isHtmlFilename(name: string): boolean {
  return /\.html?$/i.test(name.trim())
}

export function isCoveredByManagedPreview(file: FileView, previews: readonly ManagedPreview[]): boolean {
  const rel = file.relativePath?.replace(/^\/+/, '') ?? ''
  const lowerName = file.filename.toLowerCase()
  return previews.some(preview => {
    const pRel = preview.relative_path.replace(/^\/+/, '')
    if (rel && pRel && (pRel === rel || `${pRel}/${preview.entry_path}` === rel)) return true
    if (pRel && pRel.split('/').at(-1)?.toLowerCase() === lowerName) return true
    return false
  })
}

export function filterDeliveriesExcludingPreviews(
  deliveries: readonly FileView[] | undefined,
  previews: readonly ManagedPreview[],
): FileView[] {
  if (!deliveries?.length) return []
  return deliveries.filter(file => !isHtmlFilename(file.filename) && !isCoveredByManagedPreview(file, previews))
}

export function managedPreviewMenuEntries(
  preview: ManagedPreview,
  options: {
    busy?: boolean
    missing?: boolean
    restoring?: boolean
    onOpen?: () => void
    onOpenFullscreen?: () => void
    onRestore?: () => void
    onStart?: () => void
    onStop?: () => void
    onRestart?: () => void
    onShowLogs?: () => void
    onExportZip?: () => void
    onDownload?: () => void
    onReveal?: () => void
    onRequestRemove?: () => void
  },
): MenuEntry[] {
  const {
    busy = false,
    missing = false,
    restoring = false,
    onOpen,
    onOpenFullscreen,
    onRestore,
    onStart,
    onStop,
    onRestart,
    onShowLogs,
    onExportZip,
    onDownload,
    onReveal,
    onRequestRemove,
  } = options

  if (missing) {
    return tidyEntries([
      ...(onRestore ? [menuItem('还原预览', RotateCcw, onRestore, {disabled: restoring})] : []),
      ...(onDownload ? [menuItem('下载 HTML', Download, onDownload)] : []),
      ...(isDesktop() && onReveal ? [menuItem(`在 ${fileManagerName()} 中显示`, Finder, onReveal)] : []),
    ])
  }

  const running = preview.state === 'running'
  const starting = preview.state === 'starting'
  const entries: MenuEntry[] = []

  if (onOpen) entries.push(menuItem('打开预览', Eye, onOpen))
  if (onOpenFullscreen) entries.push(menuItem('全屏预览', Expand, onOpenFullscreen))
  if (preview.kind === 'service' && onShowLogs) entries.push(menuItem('查看运行日志', Terminal, onShowLogs))
  if (running && preview.preview_url) {
    const url = preview.preview_url
    entries.push(menuItem('在系统浏览器中打开', ExternalLink, () => openExternal(url)))
  }

  if (preview.kind === 'service' && (onStart || onStop || onRestart)) {
    entries.push({type: 'separator'})
    if ((running || starting) && onStop) {
      entries.push(menuItem('停止', Stop, onStop, {disabled: busy}))
    } else if (!running && !starting && onStart) {
      entries.push(menuItem('启动', Play, onStart, {disabled: busy}))
    }
    if (onRestart) {
      entries.push(menuItem('重新启动', RotateCw, onRestart, {disabled: busy}))
    }
  }

  if (onExportZip || onDownload || (isDesktop() && onReveal)) {
    entries.push({type: 'separator'})
    if (onExportZip) entries.push(menuItem('打包导出 ZIP', PackageOpen, onExportZip, {disabled: busy}))
    if (onDownload) entries.push(menuItem('下载 HTML', Download, onDownload))
    if (isDesktop() && onReveal) entries.push(menuItem(`在 ${fileManagerName()} 中显示`, Finder, onReveal))
  }

  if (onRequestRemove) {
    entries.push({type: 'separator'})
    entries.push(menuItem('移除预览…', Trash2, onRequestRemove, {disabled: busy, destructive: true}))
  }

  return tidyEntries(entries)
}

export function standaloneHtmlMenuEntries(
  options: {
    onOpen?: () => void
    onOpenFullscreen?: () => void
    onDownload?: () => void
    onReveal?: () => void
  },
): MenuEntry[] {
  const {onOpen, onOpenFullscreen, onDownload, onReveal} = options
  return tidyEntries([
    ...(onOpen ? [menuItem('打开预览', Eye, onOpen)] : []),
    ...(onOpenFullscreen ? [menuItem('全屏预览', Expand, onOpenFullscreen)] : []),
    ...(onDownload ? [menuItem('下载 HTML', Download, onDownload)] : []),
    ...(isDesktop() && onReveal ? [menuItem(`在 ${fileManagerName()} 中显示`, Finder, onReveal)] : []),
  ])
}
