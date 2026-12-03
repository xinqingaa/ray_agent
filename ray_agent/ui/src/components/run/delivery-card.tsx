import {Download, Expand, Eye, Package, PackageOpen} from '@/components/ui/icons'
import {PreviewAction} from '@/components/preview/action'
import {cn} from '@/lib/utils'
import type {FileView} from '@/lib/session-view'
import {previewBodyKind, previewUnavailableReason} from './file-icon'
import {FileRow, fileMenuEntries} from '@/components/preview/file-row'

type DeliveryCardProps = {
  files: FileView[]
  /** deliver_files 的说明 */
  note?: string
  onPreview?: (file: FileView) => void
  onFullscreenPreview?: (file: FileView) => void
  onDownload?: (file: FileView) => void
  onDownloadAll?: (files: FileView[]) => void
  className?: string
}

/** 交付卡：deliver_files 交付的文件，可侧栏预览、全屏预览、单个下载或全部下载 */
export function DeliveryCard({files, note, onPreview, onFullscreenPreview, onDownload, onDownloadAll, className}: DeliveryCardProps) {
  const images = files.filter(file => previewBodyKind(file.extension) === 'image')
  const documents = files.filter(file => previewBodyKind(file.extension) !== 'image')
  const renderFiles = (items: FileView[], isImage: boolean) => items.map((file) => {
    const unavailable = previewUnavailableReason(file.extension)
    return (
      <li key={file.id} className={isImage ? undefined : 'px-1'}>
        <FileRow file={file} showThumbnail onOpen={onPreview ? () => onPreview(file) : undefined}
          menu={fileMenuEntries(file, {onPreview, onFullscreenPreview, onDownload})} actions={<>
          {!unavailable && <PreviewAction label={`预览 ${file.filename}`} icon={Eye} onClick={() => onPreview?.(file)} disabled={!onPreview}/>}
          {!unavailable && onFullscreenPreview && <PreviewAction label={`全屏预览 ${file.filename}`} icon={Expand} onClick={() => onFullscreenPreview(file)}/>}
          <PreviewAction label={`下载 ${file.filename}`} icon={Download} onClick={() => onDownload?.(file)} disabled={!onDownload}/>
        </>}/>
      </li>
    )
  })
  return (
    <div className={cn('min-w-0 space-y-2.5', className)}>
      {images.length > 0 && (
        <ul aria-label="交付图片" className="flex flex-wrap items-start gap-3">
          {renderFiles(images, true)}
        </ul>
      )}
      {documents.length > 0 && (
        <section
          aria-label="交付文件"
          title={documents.length === 1 ? note : undefined}
          className={cn(
            'w-full overflow-hidden rounded-xl border border-border/85 bg-card shadow-[0_1px_2px_rgb(0_0_0/0.03)]',
            documents.length === 1 ? 'max-w-[30rem]' : 'max-w-[34rem]',
          )}
        >
          {documents.length > 1 && (
            <header title={note} className="flex items-center gap-1.5 border-b border-border/60 bg-muted/25 px-3 py-1.5 text-xs">
              <Package className="size-3.5 shrink-0 text-state-success" aria-hidden/>
              <h3 className="font-medium text-foreground/90">
                交付 {documents.length} 个文件
              </h3>
              <span className="ml-auto shrink-0">
                <PreviewAction
                  label={`打包下载 ${documents.length} 个交付文件`}
                  icon={PackageOpen}
                  onClick={() => onDownloadAll?.(documents)}
                  disabled={!onDownloadAll}
                />
              </span>
            </header>
          )}
          <ul className="divide-y divide-border/50 py-1">
            {renderFiles(documents, false)}
          </ul>
        </section>
      )}
    </div>
  )
}
