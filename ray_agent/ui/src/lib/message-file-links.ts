import type {FileView} from './session-view'

const LOCAL_PATH = /^(?:\/(?:Users|home|tmp|var|private|workspace|mnt)\/|[a-zA-Z]:[\\/])/
const DRIVE_PATH = /^[a-zA-Z]:[\\/]/
const PROTOCOL = /^[a-z][a-z\d+.-]*:/i

function stripLinkSuffix(href: string): string {
  return href.split(/[?#]/, 1)[0].replace(/:\d+(?::\d+)?$/, '')
}

function decodePath(path: string): string | null {
  try { return decodeURIComponent(path) } catch { return null }
}

function stripFileScheme(path: string): string {
  return path.replace(/^file:\/\/(?:localhost(?=\/))?(?=\/)|^file:(?=\/(?!\/))/i, '')
}

/** 只关联已交付的文件；路径来自消息发生时的快照，不能使用会话的最新文件列表。 */
export function resolveMessageFileLink(href: string, files: readonly FileView[]): FileView | 'unavailable' | null {
  const explicit = /^(?:sandbox:|file:)/i.test(href)
  const rawPath = stripFileScheme(stripLinkSuffix(href)).replace(/^sandbox:/i, '')
  if (/^file:/i.test(rawPath) && /^file:/i.test(href)) return 'unavailable'
  const path = decodePath(rawPath)
  if (path == null) return explicit || LOCAL_PATH.test(rawPath) ? 'unavailable' : null
  if (!explicit && !DRIVE_PATH.test(path) && (!path.startsWith('/') || path.startsWith('//'))) return null
  const candidates = files.filter(file => file.source === 'delivery' && file.path === path)
  if (new Set(candidates.map(file => file.id)).size > 1) return 'unavailable'
  if (candidates.length) return candidates[0]
  return explicit || LOCAL_PATH.test(path) ? 'unavailable' : null
}

export function resolveWorkspaceFileLink(href: string, workspaceRootPath?: string | null): {relativePath: string; filename: string} | null {
  const rawPath = stripLinkSuffix(href)
  const path = decodePath(stripFileScheme(rawPath))
  if (!path || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(path)) return null

  const root = workspaceRootPath?.replace(/\/+$/, '')
  let relativePath: string
  if (root != null && path.startsWith(`${root}/`)) {
    relativePath = path.slice(root.length + 1)
  } else {
    if (PROTOCOL.test(rawPath) || PROTOCOL.test(path) || /^[\\/]/.test(path)) return null
    if (!path.includes('/') && !/[^/.]\.[^/.]+$/.test(path)) return null
    relativePath = path
  }
  const filename = relativePath.split('/').at(-1)
  return filename && !/^[\\/]/.test(relativePath) ? {relativePath, filename} : null
}

export function isLoopbackUrl(href: string): boolean {
  return /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/|$)/i.test(href)
}
