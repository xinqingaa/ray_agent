import {useEffect, useState} from 'react'
import {
  ArrowRight, Briefcase, Check, FileText, Globe, HeartHandshake, Presentation, Sparkles, Table, X, type UiIcon,
} from '@/components/ui/icons'
import {SKILLS_CHANGED, skillsApi, type PresetItem, type SessionPresetState} from '@/lib/api/skills'
import {cn} from '@/lib/utils'

const PRESET_ICONS: Record<string, UiIcon> = {
  presentation: Presentation,
  table: Table,
  globe: Globe,
  'file-text': FileText,
  briefcase: Briefcase,
  'heart-handshake': HeartHandshake,
}

export function presetIconComponent(name?: string): UiIcon {
  return (name && PRESET_ICONS[name]) || Sparkles
}

export function PresetIcon({name, className}: {name?: string; className?: string}) {
  const Icon = presetIconComponent(name)
  return <Icon className={cn('size-4 shrink-0', className)} aria-hidden/>
}

export function PresetTag({
  preset,
  variant = 'topbar',
  className,
}: {
  preset: Pick<SessionPresetState, 'title' | 'icon'>
  variant?: 'topbar' | 'subtle'
  className?: string
}) {
  if (variant === 'subtle') {
    return (
      <span className={cn('inline-flex max-w-[12rem] shrink-0 items-center gap-1 px-0.5 text-[11px] font-medium text-muted-foreground/85', className)}>
        <PresetIcon name={preset.icon} className="size-3 shrink-0 text-signal/85"/>
        <span className="truncate">{preset.title}</span>
      </span>
    )
  }
  return (
    <span className={cn('inline-flex h-[22px] max-w-[9.5rem] shrink-0 items-center gap-1 rounded-[6px] border border-border/80 bg-muted/60 px-1.5 text-[11px] font-medium text-foreground/80', className)}>
      <PresetIcon name={preset.icon} className="size-3 shrink-0 text-signal/85"/>
      <span className="truncate">{preset.title}</span>
    </span>
  )
}

/** 判断输入框正文是否仍等于任一场景起手模板（用户手写或改写后返回 false）。 */
export function isPresetStarterPrompt(text: string, presets: PresetItem[]): boolean {
  const trimmed = text.trim()
  if (!trimmed) return false
  return presets.some(preset => preset.starters.some(starter => starter.prompt.trim() === trimmed))
}

export function usePresets(workspaceId?: string) {
  const [presets, setPresets] = useState<PresetItem[]>([])
  useEffect(() => {
    let active = true
    const load = () => {
      void skillsApi.listPresets(workspaceId).then(items => {
        if (active) setPresets(items)
      }).catch(() => {})
    }
    load()
    window.addEventListener(SKILLS_CHANGED, load)
    return () => {
      active = false
      window.removeEventListener(SKILLS_CHANGED, load)
    }
  }, [workspaceId])
  return presets
}

/** 会话中锁定场景时的轻量内联徽标，置于输入框底部工具栏，不额外撑开顶部行。 */
export function PresetCapsule({
  preset,
  disabled = false,
  onClear,
  className,
}: {
  preset: Pick<SessionPresetState, 'id' | 'title' | 'icon'> & {active?: boolean; inactive_reason?: string | null}
  disabled?: boolean
  onClear?: () => void
  className?: string
}) {
  const inactive = preset.active === false
  return (
    <div
      className={cn(
        'inline-flex h-6.5 max-w-[12rem] items-center gap-1 rounded-full border border-border/65 pl-2 pr-1 text-xs font-medium transition-colors duration-(--motion-fast)',
        inactive
          ? 'bg-state-waiting-soft/80 text-state-waiting border-state-waiting/20'
          : 'bg-muted/45 text-muted-foreground hover:text-foreground',
        className,
      )}
      title={inactive ? (preset.inactive_reason ?? '该场景预设已停用，可点击退出回自由模式') : `当前场景：${preset.title}`}
    >
      <PresetIcon name={preset.icon} className={cn('size-3', !inactive && 'text-signal')}/>
      <span className="truncate">{preset.title}</span>
      {inactive && <span className="shrink-0 text-[11px] font-[400] opacity-90">已停用</span>}
      {onClear && (
        <button
          type="button"
          disabled={disabled}
          onClick={onClear}
          aria-label={`退出场景 ${preset.title}`}
          title="退出场景，回到自由对话（输入 / 或 @ 可随时重新选择）"
          className={cn(
            'inline-flex size-4.5 shrink-0 items-center justify-center rounded-full transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50',
            inactive
              ? 'text-state-waiting/80 hover:bg-state-waiting/15 hover:text-state-waiting'
              : 'text-muted-foreground hover:bg-foreground/10 hover:text-foreground',
          )}
        >
          <X className="size-3" aria-hidden/>
        </button>
      )}
    </div>
  )
}

/** 选中场景后在预设条下方平滑展开的聚焦引导与起手列表，保持副标题完整可见。 */
export function PresetStarters({
  preset,
  activePrompt,
  disabled = false,
  memoryNote,
  onPick,
  onClear,
}: {
  preset: PresetItem | null
  activePrompt?: string
  disabled?: boolean
  memoryNote?: string | null
  onPick: (prompt: string) => void
  onClear?: () => void
}) {
  const [rendered, setRendered] = useState<PresetItem | null>(preset)
  if (preset && preset !== rendered) setRendered(preset)
  const open = Boolean(preset && preset.starters.length > 0)
  const shown = preset ?? rendered
  const current = activePrompt?.trim() ?? ''

  return (
    <div
      data-open={open}
      aria-hidden={!open || undefined}
      inert={!open}
      className="composer-reveal"
    >
      <div className="composer-reveal-clip">
        {shown && shown.starters.length > 0 && (
          <section
            aria-label={`${shown.title}起手选项`}
            className="mt-3 rounded-2xl bg-muted/40 p-2"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 px-2 pb-1.5 text-xs">
              <p className="min-w-0 flex-1 font-[400] leading-relaxed text-muted-foreground">
                {shown.subtitle}
                {memoryNote && <span className="ml-1.5 text-faint">· {memoryNote}</span>}
              </p>
              {onClear && (
                <button
                  type="button"
                  disabled={disabled}
                  onClick={onClear}
                  className="shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-[400] text-faint transition-colors hover:bg-background/80 hover:text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                >
                  退出场景
                </button>
              )}
            </div>
            <ul className="space-y-0.5">
              {shown.starters.map(starter => {
                const active = Boolean(current && current === starter.prompt.trim())
                return (
                  <li key={starter.label}>
                    <button
                      type="button"
                      disabled={disabled}
                      aria-pressed={active}
                      onClick={() => onPick(starter.prompt)}
                      className={cn(
                        'group flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-xs transition-colors duration-(--motion-fast) outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50',
                        active
                          ? 'bg-card font-medium text-foreground shadow-(--paper-shadow)'
                          : 'font-[400] text-foreground/85 hover:bg-background/85 hover:text-foreground',
                      )}
                    >
                      <span className="min-w-0 flex-1 truncate">{starter.label}</span>
                      {active ? (
                        <Check className="size-3.5 shrink-0 text-signal" aria-hidden/>
                      ) : (
                        <ArrowRight className="size-3.5 shrink-0 text-faint opacity-0 transition-[opacity,transform] duration-(--motion-fast) group-hover:translate-x-0.5 group-hover:opacity-100 motion-reduce:transition-none" aria-hidden/>
                      )}
                    </button>
                  </li>
                )
              })}
            </ul>
          </section>
        )}
      </div>
    </div>
  )
}

/** 首页轻量单行场景选择器：去卡片描边与副标题截断，选中后下方平滑展开聚焦起手建议。 */
export function PresetPicker({
  presets,
  selectedId,
  disabled = false,
  onSelect,
}: {
  presets: PresetItem[]
  selectedId: string | null
  disabled?: boolean
  onSelect: (presetId: string | null) => void
}) {
  if (!presets.length) return null
  return (
    <section aria-label="常用场景" className="mt-3.5">
      <div className="flex flex-wrap items-center justify-center gap-1.5">
        {presets.map(item => {
          const selected = item.id === selectedId
          return (
            <button
              key={item.id}
              type="button"
              disabled={disabled}
              aria-pressed={selected}
              title={item.subtitle}
              onClick={() => onSelect(selected ? null : item.id)}
              className={cn(
                'group inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-xs transition-[background-color,color,box-shadow] duration-(--motion-fast) motion-reduce:transition-none outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50',
                selected
                  ? 'bg-card font-medium text-foreground shadow-(--paper-shadow) ring-1 ring-signal/35'
                  : 'bg-muted/55 font-[400] text-muted-foreground hover:bg-muted hover:text-foreground',
              )}
            >
              <PresetIcon
                name={item.icon}
                className={cn(
                  'size-3.5 transition-colors duration-(--motion-fast)',
                  selected ? 'text-signal' : 'text-muted-foreground group-hover:text-foreground',
                )}
              />
              <span>{item.title}</span>
            </button>
          )
        })}
      </div>
    </section>
  )
}
