import {ChevronLeft, Globe} from '@/components/ui/icons'
import {useDeveloperMode} from '@/hooks/use-developer-mode'
import {Button} from '@/components/ui/button'
import {ScrollArea} from '@/components/ui/scroll-area'
import {formatDevToolTarget} from '@/lib/process-blocks'
import type {ToolCallView} from '@/lib/session-view'
import {toast} from 'sonner'
import {FilePreview} from '@/components/preview/file-preview'
import {ImagePreview} from '@/components/preview/image-preview'
import {PreviewAction} from '@/components/preview/action'
import {PreviewFrame} from '@/components/preview/preview-frame'
import {downloadPreviewSource, saveImage} from '@/lib/api/preview'
import type {FileView} from '@/lib/session-view'

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>
  return null
}

type ConsoleRow = {ps1: string; command: string; output: string}

function consoleRows(call: ToolCallView | null): ConsoleRow[] {
  const content = asRecord(call?.raw.content)
  const rows = content?.console
  if (!Array.isArray(rows)) return []
  return rows.flatMap((row) => {
    const rec = asRecord(row)
    if (!rec) return []
    return [{
      ps1: typeof rec.ps1 === 'string' ? rec.ps1 : '$',
      command: typeof rec.command === 'string' ? rec.command : '',
      output: typeof rec.output === 'string' ? rec.output : '',
    }]
  })
}

function screenshotSrc(call: ToolCallView | null): string | null {
  const content = asRecord(call?.raw.content)
  const raw = content?.screenshot ?? content?.image
  if (typeof raw !== 'string' || !raw) return null
  if (raw.startsWith('data:') || raw.startsWith('http')) return raw
  if (raw.startsWith('/')) return raw
  return `data:image/png;base64,${raw}`
}

function fileBody(call: ToolCallView | null): string | null {
  const content = call?.raw.content
  if (typeof content === 'string') return content
  const rec = asRecord(content)
  if (!rec) return null
  if (typeof rec.content === 'string') return rec.content
  return null
}

function resultExcerpt(call: ToolCallView, workspaceRootPath?: string | null): string | null {
  const body = fileBody(call)
  if (body) return body
  const rows = consoleRows(call)
  if (rows.length > 0) return rows.map((row) => row.output).filter(Boolean).join('\n')
  const content = call.raw.content
  if (content == null) return null
  if (typeof content === 'string') return content
  const text = JSON.stringify(content, null, 2)
  if (!workspaceRootPath) return text
  const normalizedRoot = workspaceRootPath.replaceAll('\\', '/').replace(/\/+$/, '')
  return normalizedRoot ? text.replaceAll(`${normalizedRoot}/`, '') : text
}

export async function downloadSessionFile(file: FileView) {
  await downloadPreviewSource({kind: 'attachment', id: file.id, filename: file.filename})
}

function EmptyNote({children}: {children: string}) {
  return <div className="flex h-full items-center justify-center px-6 py-10 text-center">
    <p className="text-meta text-faint">{children}</p>
  </div>
}

function ArgsBlock({call, workspaceRootPath}: {call: ToolCallView; workspaceRootPath?: string | null}) {
  const entries = Object.entries(call.raw.args ?? {})
  if (!entries.length) return null
  return (
    <section aria-label="调用参数" className="mb-2.5 overflow-hidden rounded-xl border border-border/75 bg-muted/35">
      <header className="flex items-center justify-between border-b border-border/55 bg-muted/45 px-3 py-1.5 text-[11px] font-medium text-muted-foreground">
        <span>参数</span>
        <code className="font-mono text-[10.5px] text-faint">{call.toolset}.{call.name}</code>
      </header>
      <dl className="max-h-48 space-y-1.5 overflow-y-auto px-3 py-2 font-mono text-xs leading-5">
        {entries.map(([key, value]) => {
          const raw = typeof value === 'string' ? value : JSON.stringify(value, null, 2) ?? String(value)
          const text = typeof value === 'string' && workspaceRootPath ? formatDevToolTarget(raw, workspaceRootPath) : raw
          return (
            <div key={key} className="grid grid-cols-[minmax(4rem,auto)_1fr] gap-x-2.5">
              <dt className="text-muted-foreground">{key}</dt>
              <dd className="min-w-0 whitespace-pre-wrap break-all text-foreground/90">
                {text.length > 2000 ? `${text.slice(0, 2000)}…` : text}
              </dd>
            </div>
          )
        })}
      </dl>
    </section>
  )
}

function ResultPane({call, rawResults, showArgs = false, workspaceRootPath}: {
  call: ToolCallView; rawResults: boolean; showArgs?: boolean; workspaceRootPath?: string | null
}) {
  const body = rawResults ? resultExcerpt(call, workspaceRootPath) : call.family === 'file' && (call.name === 'read_file' || call.name === 'read_document') ? fileBody(call) : null
  const plan = call.family === 'plan' && Array.isArray(call.raw.args.plan) ? call.raw.args.plan : null
  return <div className="min-w-0">
    {showArgs && <ArgsBlock call={call} workspaceRootPath={workspaceRootPath}/>}
    <div className="space-y-2 rounded-xl border border-border/70 bg-muted/50 p-3 text-sm leading-relaxed">
      {showArgs && <div className="text-[11px] font-medium text-muted-foreground">结果</div>}
      {call.result?.error && <p className="wrap-anywhere text-state-failed">{call.result.error}</p>}
      {call.result?.summary && <p className="wrap-anywhere">{call.result.summary}</p>}
      {body ? <pre className="font-mono text-xs whitespace-pre-wrap wrap-anywhere">{body.slice(0, 20000)}{body.length > 20000 ? '…' : ''}</pre>
        : plan ? <ol className="list-decimal space-y-1 pl-5">{plan.map((item, index) => {
          const step = asRecord(item)
          return <li key={index}>{typeof step?.step === 'string' ? step.step : '未命名步骤'}</li>
        })}</ol>
        : !call.result?.error && !call.result?.summary && <p className="text-muted-foreground">
          {call.status === 'running' ? '正在处理，结果将在完成后显示。' : '这一步没有可显示的结果。'}
        </p>}
      {body && body.length > 20000 && <p className="text-xs text-muted-foreground">结果较长，这里只显示前 20,000 字符。</p>}
      {rawResults && call.result?.truncated && call.result.fullOutputPath && <p className="text-xs text-muted-foreground">
        完整输出保存在 <span className="font-mono wrap-anywhere">{call.result.fullOutputPath}</span>
      </p>}
    </div>
  </div>
}

function ShellPane({call, workspaceRootPath}: {call: ToolCallView; workspaceRootPath?: string | null}) {
  const rows = consoleRows(call)
  const fallback = rows.length === 0 ? resultExcerpt(call, workspaceRootPath) : null
  const command = call.raw.args.command
  const terminalSession = call.raw.args.session_id ?? call.raw.args.shell_session_id
  const exitCode = call.result?.exitCode
  return <div className="space-y-2 rounded-xl bg-muted/60 p-3 font-mono text-xs leading-5">
    {!rows.length && typeof command === 'string' && <pre className="whitespace-pre-wrap wrap-anywhere">$ {command}</pre>}
    {call.result?.error && <p className="wrap-anywhere">{call.result.error}</p>}
    {rows.map((row, index) => <div key={index}>
      {row.command && <p className="whitespace-pre-wrap wrap-anywhere">{row.ps1} {row.command}</p>}
      {row.output && <pre className="mt-1 whitespace-pre-wrap wrap-anywhere">{row.output}</pre>}
    </div>)}
    {fallback && <pre className="whitespace-pre-wrap wrap-anywhere">{fallback.slice(0, 20000)}{fallback.length > 20000 ? '…' : ''}</pre>}
    {!rows.length && !fallback && !call.result?.error && <p className="opacity-70">
      {call.status === 'running' ? '等待命令输出。' : '这次调用没有终端记录。'}
    </p>}
    {(exitCode != null || typeof terminalSession === 'string') && <div className="flex flex-wrap justify-between gap-x-2 text-faint">
      {exitCode != null && <span className="tabular-nums">退出码 {exitCode}</span>}
      {typeof terminalSession === 'string' && <span className="min-w-0 wrap-anywhere">终端会话 {terminalSession}</span>}
    </div>}
    {call.result?.truncated && call.result.fullOutputPath && <p className="wrap-anywhere opacity-70">完整输出 {call.result.fullOutputPath}</p>}
  </div>
}

function BrowserPane({call, workspaceRootPath}: {call: ToolCallView; workspaceRootPath?: string | null}) {
  const {visibility} = useDeveloperMode()
  const content = asRecord(call.raw.content)
  const data = asRecord(asRecord(content?.outcome)?.data)
  const src = screenshotSrc(call)
  const fileId = typeof data?.file_id === 'string' ? data.file_id : src?.match(/^\/api\/files\/([^/?#]+)/)?.[1]
  const url = typeof content?.url === 'string' ? content.url : typeof call.raw.args.url === 'string' ? call.raw.args.url : null
  const fallback = !src ? visibility.rawResults ? resultExcerpt(call, workspaceRootPath) : typeof content?.content === 'string' ? content.content : typeof data?.content === 'string' ? data.content : null : null
  const observationError = typeof data?.observation_error === 'string' ? data.observation_error : null
  return <div className="flex min-h-0 flex-1 flex-col">
    {visibility.toolDetails && <div className="shrink-0 px-3"><ArgsBlock call={call} workspaceRootPath={workspaceRootPath}/></div>}
    {observationError && <p role="alert" className="px-3 py-2 text-xs text-state-failed">页面内容读取失败：{observationError}</p>}
    {url && <div className="flex shrink-0 items-center gap-2 px-3 pb-2 text-xs text-muted-foreground"><Globe className="size-3.5 shrink-0" aria-hidden/>
      {/^https?:\/\//.test(url) ? <a href={url} target="_blank" rel="noopener noreferrer" className="truncate hover:text-signal" title={url}>{url}</a> : <span className="truncate">{url}</span>}</div>}
    {fileId ? <FilePreview key={fileId} source={{kind:'attachment',id:fileId,filename:'浏览器截图.png'}}/>
      : src ? <PreviewFrame filename="浏览器截图.png">
        <ImagePreview key={call.callId} src={src} title="浏览器截图" onDownload={() => void saveImage(src, src.startsWith('data:image/jpeg') ? '浏览器截图.jpg' : '浏览器截图.png').catch(error => toast.error(error instanceof Error ? error.message : '保存失败'))}/>
      </PreviewFrame>
      : fallback ? <ScrollArea className="min-h-0 flex-1 px-3"><pre className="rounded-xl bg-muted/60 p-3 font-mono text-xs leading-5 whitespace-pre-wrap wrap-anywhere">{fallback.length>20000 ? `${fallback.slice(0,20000)}…` : fallback}</pre></ScrollArea>
      : <EmptyNote>{call.result?.error ?? (call.status==='running' ? '正在读取页面' : '没有截图')}</EmptyNote>}
  </div>
}

/** 「查看」舞台：呈现在对话或过程里点选的文件/步骤结果。 */
export function Workbench({focus, canFollowLatest, onFollowLatest, onBack, workspaceRootPath}: {
  focus: ToolCallView | null
  canFollowLatest: boolean
  onFollowLatest: () => void
  onBack?: () => void
  workspaceRootPath?: string | null
}) {
  const {visibility} = useDeveloperMode()
  const focusTitle = focus
    ? (focus.family === 'shell'
      ? '终端'
      : focus.target
        ? `${focus.verb} · ${formatDevToolTarget(focus.target, workspaceRootPath)}`
        : focus.verb)
    : ''
  return (
    <section
      aria-label="查看结果"
      className="flex h-full min-h-0 flex-col"
      onKeyDown={event => {
        if (event.key === 'Escape' && focus && onBack && !event.defaultPrevented) {
          event.preventDefault()
          onBack()
        }
      }}
    >
      {(focus || canFollowLatest) && (
        <div className="flex min-h-9 shrink-0 items-center gap-1 px-3">
          {focus && onBack && <PreviewAction label="返回" icon={ChevronLeft} onClick={onBack} className="-ml-1 shrink-0"/>}
          {focus && (
            <h3 className="mr-auto min-w-0 truncate text-xs text-muted-foreground" title={formatDevToolTarget(focus.title, workspaceRootPath)}>
              {focusTitle}
            </h3>
          )}
          {canFollowLatest && (
            <Button type="button" variant="ghost" size="xs" onClick={onFollowLatest} className="ml-auto text-muted-foreground">
              查看最新结果
            </Button>
          )}
        </div>
      )}
      {!focus ? (
        <EmptyNote>点击对话中的文件、预览、引用或步骤在此查看。</EmptyNote>
      ) : (
        <div key={focus.callId} className="inspector-detail-enter flex min-h-0 flex-1 flex-col">
          {focus.family === 'browser' ? (
            <BrowserPane key={focus.callId} call={focus} workspaceRootPath={workspaceRootPath}/>
          ) : (
            <ScrollArea className="min-h-0 flex-1">
              <div className="px-3 pb-3">
                {focus.family === 'shell' && visibility.terminal
                  ? <ShellPane call={focus} workspaceRootPath={workspaceRootPath}/>
                  : <ResultPane call={focus} rawResults={visibility.rawResults} showArgs={visibility.toolDetails} workspaceRootPath={workspaceRootPath}/>}
              </div>
            </ScrollArea>
          )}
        </div>
      )}
    </section>
  )
}
