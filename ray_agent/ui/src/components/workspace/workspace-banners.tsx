import {useState, useSyncExternalStore} from 'react'
import {toast} from 'sonner'
import {Link, useParams} from '@/lib/navigation'
import {ArchiveRestore, ArrowUpRight, FolderSearch, FolderX, RefreshCw, RotateCw, ShieldCheck, X} from '@/components/ui/icons'
import {IconAction} from '@/components/ui/icon-action'
import {formatBytes} from '@/components/run/format'
import {useRelocateFolder} from '@/hooks/use-relocate-folder'
import {useSessionTitle} from '@/hooks/use-session-title'
import {historyApi, workspaceApi} from '@/lib/api/workspace'
import {leaseConflictText, leaseNotice} from '@/lib/workspace-changes'
import {workspaceSessionHref} from '@/lib/workspace-route'
import type {WorkspaceItem} from '@/lib/api/types'
import {clearOpenNotice, readOpenNotice, subscribeOpenNotice} from '@/lib/workspace-notice'
import {reportWorkspaceError} from '@/lib/workspace-mutation'
import {describeWorkspace, formatScan} from '@/lib/workspace-state'
import {useWorkspaceLive} from '@/providers/workspace-live-provider'
import {useWorkspaces} from '@/providers/workspaces-provider'
import {cn} from '@/lib/utils'

const BAR = 'flex shrink-0 flex-wrap items-center gap-2 border-b px-5 py-2 text-sm'

/** 文件夹不可用：对话仍可继续，文件工具与文件夹面板暂停；给出重新检查与重新定位。 */
function UnavailableBanner({workspace}: {workspace: WorkspaceItem}) {
  const {upsert} = useWorkspaces()
  const {unavailableReason} = useWorkspaceLive()
  const [checking, setChecking] = useState(false)
  const relocate = useRelocateFolder(workspace)

  const recheck = async () => {
    setChecking(true)
    try {
      const next = await workspaceApi.recheck(workspace.id)
      upsert(next)
      if (next.folder?.status !== 'available') toast.message('文件夹仍然不可用')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '检查失败')
    } finally {setChecking(false)}
  }

  return <div role="status" className={`${BAR} bg-state-waiting-soft`}>
    <FolderX className="size-4 shrink-0 text-state-waiting" aria-hidden/>
    <span className="min-w-0 flex-1 text-meta">
      {workspace.folder ? <>文件夹暂时不可用：<span className="break-all font-mono text-xs">{workspace.folder.path}</span>。{unavailableReason ? `${unavailableReason}。` : ''}</> : '这个工作区没有绑定文件夹。'}
      对话仍可继续，读写文件的操作暂停。
    </span>
    <div className="flex shrink-0 items-center gap-0.5">
      <IconAction label={checking ? '正在检查' : '重新检查'} disabled={checking} onClick={() => void recheck()} className="text-state-waiting hover:bg-state-waiting/15 hover:text-state-waiting">
        <RefreshCw className={cn('size-4', checking && 'animate-spin motion-reduce:animate-none')} aria-hidden/>
      </IconAction>
      {relocate.available && (
        <IconAction label={relocate.busy ? '正在重新定位' : '重新定位'} disabled={relocate.busy} onClick={() => void relocate.relocate()} className="text-state-waiting hover:bg-state-waiting/15 hover:text-state-waiting">
          <FolderSearch className="size-4" aria-hidden/>
        </IconAction>
      )}
    </div>
  </div>
}

function ArchivedBanner({workspace}: {workspace: WorkspaceItem}) {
  const {upsert, refresh} = useWorkspaces()
  const [busy, setBusy] = useState(false)
  const restore = async () => {
    setBusy(true)
    try {
      upsert(await workspaceApi.unarchive(workspace))
      toast.success('已取消归档')
    } catch (error) {
      reportWorkspaceError(error, '取消归档失败', () => void refresh())
    } finally {setBusy(false)}
  }
  return <div role="status" className={`${BAR} bg-muted`}>
    <span className="min-w-0 flex-1 text-meta">这个工作区已归档，对话与文件夹只读。</span>
    <IconAction label={busy ? '正在取消归档' : '取消归档'} disabled={busy} onClick={() => void restore()}>
      <ArchiveRestore className="size-4" aria-hidden/>
    </IconAction>
  </div>
}

/**
 * 写入租约提示：别的对话（或文件夹自己的写入）占着文件夹时说明是谁，可跳转到那个对话；
 * 停止后未能确认写入结束（blocked）时给出“重试收尾”。自己的对话正常写入时不提示。
 */
function WriteLeaseNotice({workspace}: {workspace: WorkspaceItem}) {
  const {sid = null} = useParams()
  const {lease, refreshLease} = useWorkspaceLive()
  const [busy, setBusy] = useState(false)
  const owner = lease?.owner_session_id || null
  const title = useSessionTitle(owner)
  const notice = leaseNotice(lease, sid)
  if (!lease || !notice) return null

  const retry = async () => {
    setBusy(true)
    try {
      await historyApi.retrySettle(workspace.id)
      toast.success('已确认写入结束，文件夹可以再次写入')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '重试收尾失败')
    } finally {
      setBusy(false)
      void refreshLease()
    }
  }

  const text = leaseConflictText(lease, title)
  const confirmRelease = async () => {
    if (!window.confirm('仅在你已确认相关脚本及后台进程都已结束后，才释放文件夹占用。释放后其他任务可以继续写入。确认旧进程已结束？')) return
    setBusy(true)
    try {
      await historyApi.confirmLeaseRelease(workspace.id, lease.id)
      toast.success('已释放文件夹占用')
    } catch (error) {toast.error(error instanceof Error ? error.message : '释放占用失败')}
    finally {setBusy(false); void refreshLease()}
  }

  return <div role="status" className={`${BAR} bg-state-waiting-soft`}>
    <span className="min-w-0 flex-1 text-meta">{text}</span>
    <div className="flex shrink-0 items-center gap-0.5">
      {owner && owner !== sid && (
        <IconAction asChild label="查看占用对话" className="text-state-waiting hover:bg-state-waiting/15 hover:text-state-waiting">
          <Link href={workspaceSessionHref(workspace.id, owner)}><ArrowUpRight className="size-4" aria-hidden/></Link>
        </IconAction>
      )}
      {notice.kind === 'blocked' && lease.writer_kind === 'process' && (
        <IconAction label="确认旧进程已结束并释放占用" disabled={busy} onClick={() => void confirmRelease()} className="text-state-waiting hover:bg-state-waiting/15 hover:text-state-waiting">
          <ShieldCheck className="size-4" aria-hidden/>
        </IconAction>
      )}
      {notice.kind === 'blocked' && (
        <IconAction label={busy ? '正在收尾' : '重试收尾'} disabled={busy} onClick={() => void retry()} className="text-state-waiting hover:bg-state-waiting/15 hover:text-state-waiting">
          <RotateCw className={cn('size-4', busy && 'animate-spin motion-reduce:animate-none')} aria-hidden/>
        </IconAction>
      )}
    </div>
  </div>
}

/** 打开文件夹后的一次性扫描摘要，关闭后不再出现。 */
function ScanNotice({workspaceId}: {workspaceId: string}) {
  const notice = useSyncExternalStore(subscribeOpenNotice, () => readOpenNotice(workspaceId))
  if (!notice?.scan) return null
  return <div role="status" className={`${BAR} bg-muted`}>
    <span className="min-w-0 flex-1 text-meta">已打开文件夹，共 {formatScan(notice.scan, formatBytes)}。</span>
    <IconAction label="关闭提示" onClick={clearOpenNotice}>
      <X className="size-4" aria-hidden/>
    </IconAction>
  </div>
}

export function WorkspaceBanners({workspace}: {workspace: WorkspaceItem}) {
  const condition = describeWorkspace(workspace)
  return <>
    {condition.archived && <ArchivedBanner workspace={workspace}/>}
    {!condition.archived && !condition.deleting && !condition.folderAvailable && <UnavailableBanner workspace={workspace}/>}
    {!condition.deleting && <WriteLeaseNotice workspace={workspace}/>}
    <ScanNotice workspaceId={workspace.id}/>
  </>
}
