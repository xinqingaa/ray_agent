import {useEffect, useRef, useState, type Ref} from 'react'
import {Check, ChevronDown, type UiIcon} from '@/components/ui/icons'
import {Popover, PopoverContent, PopoverTrigger} from '@/components/ui/popover'
import {mergeRefs} from '@/components/ui/portal-container'
import {cn} from '@/lib/utils'

function focusOption(option: HTMLButtonElement) {
  option.focus({preventScroll: true})
  const panel = option.parentElement?.parentElement
  if (!panel) return
  const row = option.getBoundingClientRect()
  const viewport = panel.getBoundingClientRect()
  panel.scrollTop += Math.min(0, row.top - viewport.top) + Math.max(0, row.bottom - viewport.bottom)
}

type CloseReason = 'select' | 'escape' | 'outside' | 'scroll' | null

/** 与模型菜单一致的列表选择。触发器高度与 size-8 对齐。 */
export function Select({value, options, disabled = false, label, onChange, className, id, describedBy, displayValue, triggerRef, onCloseAutoFocus}: {
  value: string
  options: {id: string; label?: string; icon?: UiIcon}[]
  disabled?: boolean
  label: string
  onChange: (id: string) => void
  className?: string
  /** 有外部 label 时用来关联；此时不再用 aria-label 覆盖名称 */
  id?: string
  describedBy?: string
  displayValue?: string
  triggerRef?: Ref<HTMLButtonElement>
  onCloseAutoFocus?: (event: Event) => void
}) {
  const [open, setOpen] = useState(false)
  const triggerNodeRef = useRef<HTMLButtonElement | null>(null)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const closeReasonRef = useRef<CloseReason>(null)
  const current = options.find(option => option.id === value)
  const display = displayValue ?? current?.label ?? current?.id ?? value

  const isAssociatedLabel = (target: EventTarget | null) => {
    if (!id || !(target instanceof Element)) return false
    return Boolean(target.closest(`label[for="${CSS.escape ? CSS.escape(id) : id}"]`))
  }

  useEffect(() => {
    if (!open) return
    const matchesLabel = (target: EventTarget | null) => {
      if (!id || !(target instanceof Element)) return false
      return Boolean(target.closest(`label[for="${CSS.escape ? CSS.escape(id) : id}"]`))
    }
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (triggerNodeRef.current?.contains(target) || contentRef.current?.contains(target)) return
      // 若点击了关联 <label for={id}> 的文字，留给紧随其后的 label click 触发按钮一次收起，避免先关后重开
      if (matchesLabel(target)) return
      closeReasonRef.current = 'outside'
      setOpen(false)
    }
    const onScroll = (event: Event) => {
      const target = event.target
      if (target instanceof Node && contentRef.current?.contains(target)) return
      closeReasonRef.current = 'scroll'
      setOpen(false)
    }
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [open, id])

  return (
    <Popover open={open} onOpenChange={next => {
      if (disabled) return
      if (!next && closeReasonRef.current == null) closeReasonRef.current = 'outside'
      if (next) closeReasonRef.current = null
      setOpen(next)
    }}>
      <PopoverTrigger asChild>
        <button
          ref={mergeRefs(triggerRef, triggerNodeRef)}
          id={id}
          type="button"
          disabled={disabled}
          aria-label={id ? undefined : label}
          aria-description={describedBy ? undefined : `当前 ${display}`}
          aria-describedby={describedBy}
          className={cn('mt-2 inline-flex h-8 w-full items-center justify-between gap-2 rounded-md border bg-background px-2 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40', className)}
        >
          <span className="truncate">{display}</span>
          <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden/>
        </button>
      </PopoverTrigger>
      <PopoverContent
        ref={contentRef}
        align="start"
        collisionPadding={12}
        className="w-[var(--radix-popover-trigger-width)] max-h-[min(18rem,var(--radix-popover-content-available-height,18rem))] overflow-y-auto overscroll-contain p-1 data-[state=closed]:pointer-events-none"
        onEscapeKeyDown={() => {
          closeReasonRef.current = 'escape'
        }}
        onInteractOutside={event => {
          if (isAssociatedLabel(event.detail?.originalEvent?.target ?? null)) {
            event.preventDefault()
          } else {
            closeReasonRef.current = 'outside'
          }
        }}
        onCloseAutoFocus={event => {
          onCloseAutoFocus?.(event)
          // 阻止 Radix 默认不带 preventScroll 的 trigger.focus()，彻底消除滚动容器回跳顶部
          event.preventDefault()
          if (closeReasonRef.current === 'select' || closeReasonRef.current === 'escape') {
            triggerNodeRef.current?.focus({preventScroll: true})
          }
          closeReasonRef.current = null
        }}
        onOpenAutoFocus={event => {
          const active = listRef.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')
          if (!active) return
          event.preventDefault()
          focusOption(active)
        }}
      >
        <div ref={listRef} role="listbox" aria-label={label}
          onKeyDown={event => {
            if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
            const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button'))
            if (!items.length) return
            event.preventDefault()
            const index = Math.max(0, items.indexOf(document.activeElement as HTMLButtonElement))
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
              : (index + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length
            const target = items[next]
            if (target) focusOption(target)
          }}>
          {options.map(option => (
            <button
              key={option.id}
              type="button"
              role="option"
              aria-label={option.icon ? option.label : undefined}
              title={option.icon ? option.label : undefined}
              aria-selected={option.id === value}
              onClick={() => {
                closeReasonRef.current = 'select'
                onChange(option.id)
                setOpen(false)
              }}
              className={cn('relative flex min-h-8 w-full items-center justify-between rounded-md px-2 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring', option.id === value ? 'bg-muted font-medium' : 'hover:bg-muted/50', option.icon && 'justify-center')}
            >
              {option.icon ? <option.icon className="size-4" aria-hidden/> : <span className="truncate">{option.label ?? option.id}</span>}
              {option.id === value && <Check className={cn('size-4 shrink-0 text-signal', option.icon && 'absolute right-2')} aria-hidden/>}
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  )
}
