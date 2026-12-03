import type {ReactNode} from 'react'
import {Tooltip, TooltipContent, TooltipTrigger} from '@/components/ui/tooltip'
import {cn} from '@/lib/utils'

const BADGE_TONES = {
  muted: 'text-faint',
  success: 'text-state-success',
  waiting: 'text-state-waiting',
  signal: 'text-signal',
}

export function ResultTag({icon, label, badge, badgeTone = 'muted', tooltip, onClick, ariaLabel, className}: {
  icon: ReactNode
  label: string
  badge?: string | null
  badgeTone?: keyof typeof BADGE_TONES
  tooltip?: string | null
  onClick?: () => void
  ariaLabel?: string
  className?: string
}) {
  const tag = (
    <button
      type="button"
      aria-label={ariaLabel}
      aria-disabled={!onClick || undefined}
      onClick={onClick}
      className={cn('inline-flex h-6 max-w-full items-center gap-1.5 rounded-[7px] border border-border/75 bg-muted/35 px-2 text-[11.5px] font-medium text-muted-foreground outline-none transition-colors duration-(--motion-fast) hover:border-border hover:bg-muted/75 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-70', className)}
    >
      <span className="size-3 shrink-0">{icon}</span>
      <span className="truncate">{label}</span>
      {badge && <span className={cn('text-[11px] font-[400]', BADGE_TONES[badgeTone])}>· {badge}</span>}
    </button>
  )

  if (!tooltip) return tag

  return (
    <Tooltip>
      <TooltipTrigger asChild>{tag}</TooltipTrigger>
      <TooltipContent className="max-w-xs whitespace-pre-line font-mono text-[11px] leading-relaxed">{tooltip}</TooltipContent>
    </Tooltip>
  )
}

export function ResultTagRow({children, className}: {children: ReactNode; className?: string}) {
  return <div className={cn('flex flex-wrap items-center gap-1.5', className)}>{children}</div>
}

export function formatPathTooltip(paths: readonly string[]) {
  const lines = paths.slice(0, 8)
  if (paths.length > 8) lines.push(`等共 ${paths.length} 个文件`)
  return lines.join('\n')
}
