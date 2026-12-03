import {File, FileText, type UiIcon, FileArchive, FileCode, FileImage, FileJson, FileSpreadsheet, Presentation} from '@/components/ui/icons'

const BY_EXTENSION: Record<string, UiIcon> = {
  '.json': FileJson,
  '.csv': FileSpreadsheet,
  '.tsv': FileSpreadsheet,
  '.xlsx': FileSpreadsheet,
  '.xls': FileSpreadsheet,
  '.md': FileText,
  '.mdx': FileText,
  '.markdown': FileText,
  '.txt': FileText,
  '.pdf': FileText,
  '.doc': FileText,
  '.docx': FileText,
  '.ppt': Presentation,
  '.pptx': Presentation,
  '.png': FileImage,
  '.jpg': FileImage,
  '.jpeg': FileImage,
  '.gif': FileImage,
  '.webp': FileImage,
  '.svg': FileImage,
  '.bmp': FileImage,
  '.zip': FileArchive,
  '.tar': FileArchive,
  '.gz': FileArchive,
  '.py': FileCode,
  '.js': FileCode,
  '.ts': FileCode,
  '.tsx': FileCode,
  '.html': FileCode,
  '.htm': FileCode,
  '.css': FileCode,
  '.sh': FileCode,
}

function normalizeExt(extension: string): string {
  if (!extension) return ''
  const lower = extension.toLowerCase()
  return lower.startsWith('.') ? lower : `.${lower}`
}

export function fileExtension(path: string) {
  const filename = path.split(/[\\/]/).at(-1) ?? path
  const dot = filename.lastIndexOf('.')
  return dot > 0 ? filename.slice(dot) : ''
}

export function fileIcon(extension: string): UiIcon {
  return BY_EXTENSION[normalizeExt(extension)] ?? File
}

const FOLDED_DOCUMENT = <>
  <path d="M7.5 3.5h7l4 4v11a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2Z"/>
  <path d="M14.5 3.5v3a1 1 0 0 0 1 1h3" fill="currentColor" fillOpacity="0.16"/>
</>

const FILE_GLYPHS = {
  pdf: {tone: 'rose', shape: <>
    {FOLDED_DOCUMENT}
    <rect x="7.5" y="14" width="9" height="4" rx="1" fill="currentColor" stroke="none"/>
  </>},
  docx: {tone: 'blue', shape: <>
    {FOLDED_DOCUMENT}
    <path d="M8.5 10.5h7m-7 3h5.5m-5.5 3h4"/>
  </>},
  xlsx: {tone: 'green', shape: <>
    <rect x="3.5" y="4.5" width="17" height="15" rx="2"/>
    <path d="M4 12h16m-8-7v14" strokeWidth="1.25"/>
  </>},
  pptx: {tone: 'amber', shape: <>
    <rect x="3" y="4.5" width="18" height="12" rx="2"/>
    <path d="M8.5 13v-2m3.5 2V8m3.5 5V9.5M12 16.5v3m-3 0h6"/>
  </>},
  html: {tone: 'blue', shape: <>
    <rect x="3" y="4.5" width="18" height="15" rx="2"/>
    <path d="M3 8.5h18m-12 3-2 2.5 2 2.5m6-5 2 2.5-2 2.5m-2-5-2 5"/>
  </>},
  md: {tone: 'slate', shape: <>
    {FOLDED_DOCUMENT}
    <path d="M8.5 16v-5l3.5 3 3.5-3v5"/>
  </>},
  csv: {tone: 'green', shape: <>
    <rect x="3.5" y="4.5" width="17" height="15" rx="2"/>
    <path d="M4 9.5h16m-16 5h16" strokeWidth="1.25"/>
    <path d="M7 7h.01M7 12h.01M7 17h.01"/>
  </>},
  img: {tone: 'violet', shape: <>
    <rect x="3.5" y="4.5" width="17" height="15" rx="2"/>
    <circle cx="8" cy="9" r="1.35" fill="currentColor" fillOpacity="0.16"/>
    <path d="m4 17 3.5-3.5a1.25 1.25 0 0 1 1.77 0L11 15.25l3.75-4a1.25 1.25 0 0 1 1.82 0L20 15"/>
  </>},
  code: {tone: 'amber', shape: <>
    <rect x="4.5" y="3.5" width="15" height="17" rx="2"/>
    <path d="m10 9-2.5 3 2.5 3m4-6 2.5 3-2.5 3"/>
  </>},
  file: {tone: 'slate', shape: FOLDED_DOCUMENT},
}

const BADGES: Partial<Record<string, keyof typeof FILE_GLYPHS>> = {
  '.pdf': 'pdf', '.doc': 'docx', '.docx': 'docx', '.xls': 'xlsx', '.xlsx': 'xlsx',
  '.ppt': 'pptx', '.pptx': 'pptx', '.html': 'html', '.htm': 'html',
  '.md': 'md', '.mdx': 'md', '.markdown': 'md', '.txt': 'md', '.csv': 'csv', '.tsv': 'csv',
  '.png': 'img', '.jpg': 'img', '.jpeg': 'img', '.gif': 'img', '.webp': 'img', '.svg': 'img', '.bmp': 'img',
  '.py': 'code', '.js': 'code', '.ts': 'code', '.tsx': 'code', '.jsx': 'code', '.json': 'code',
  '.css': 'code', '.sh': 'code', '.sql': 'code', '.yaml': 'code', '.yml': 'code', '.xml': 'code', '.toml': 'code',
}

export function FileTypeBadge({extension, compact = false}: {extension: string; compact?: boolean}) {
  const kind = BADGES[normalizeExt(extension)] ?? 'file'
  const {tone, shape} = FILE_GLYPHS[kind]
  return <span aria-hidden="true" data-tone={tone} data-compact={compact} data-file-kind={kind} className="file-type-badge">
    <svg viewBox="0 0 24 24" className={compact ? 'size-4' : 'size-[18px]'} fill="none" stroke="currentColor"
      strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">
      {shape}
    </svg>
  </span>
}

const PREVIEWABLE = new Set([
  '.json', '.csv', '.tsv', '.md', '.mdx', '.markdown', '.txt', '.py', '.js', '.ts', '.tsx', '.html', '.htm', '.css', '.sh', '.yaml', '.yml', '.log',
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.bmp', '.pdf', '.xlsx', '.xls',
  '.jsx', '.xml', '.sql', '.toml', '.ini', '.rst', '.diff', '.doc', '.docx',
])
const MARKDOWN_EXT = new Set(['.md', '.mdx', '.markdown'])
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.bmp'])

export function previewBodyKind(extension: string): 'markdown' | 'text' | 'table' | 'image' | 'pdf' | 'docx' | 'unavailable' {
  const ext = normalizeExt(extension)
  if (!PREVIEWABLE.has(ext)) return 'unavailable'
  if (MARKDOWN_EXT.has(ext)) return 'markdown'
  if (IMAGE_EXT.has(ext)) return 'image'
  if (ext === '.pdf') return 'pdf'
  if (ext === '.docx' || ext === '.doc') return 'docx'
  if (['.csv', '.tsv', '.xlsx', '.xls'].includes(ext)) return 'table'
  return 'text'
}

/** 工作台能预览的类型；不能预览时返回原因 */
export function previewUnavailableReason(extension: string): string | null {
  const ext = normalizeExt(extension)
  if (!PREVIEWABLE.has(ext)) return '仅下载'
  return null
}
