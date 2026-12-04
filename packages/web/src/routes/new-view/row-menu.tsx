import { EllipsisIcon, SettingsIcon, TargetIcon } from 'lucide-react'
import { Fragment, useMemo, useRef, useState, type ComponentType, type MouseEvent } from 'react'

import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { PRESSABLE_CLASS, useLongPress, type LongPressHandlers } from '@/lib/use-long-press'
import { cn } from '@/lib/utils'

import { useNewViewPhone } from './new-view-shell'
import { goalPath, goalSettingsPath } from './paths'

/** One action of a row's menu: the same list renders as the desktop dropdown and the phone's bottom sheet. */
export interface RowMenuItem {
  key: string
  label: string
  icon?: ComponentType<{ className?: string; 'aria-hidden'?: boolean | 'true' }>
  onSelect: () => void
  destructive?: boolean
  disabled?: boolean
  slot?: string
  /** A rule above this item. */
  separated?: boolean
}

type PressProps = Pick<LongPressHandlers,
  'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onPointerCancel' | 'onPointerLeave' | 'onContextMenu' | 'onClickCapture'
> & { className: string; onClick?: (event: MouseEvent<HTMLElement>) => void }

export const ROW_TITLE_LINK_CLASS = 'block w-fit max-w-full truncate rounded-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50'

function hasSelectedRowText(row: HTMLElement): boolean {
  const selection = row.ownerDocument.getSelection()
  if (!selection || selection.isCollapsed) return false
  const contents = row.ownerDocument.createRange()
  contents.selectNodeContents(row)
  for (let index = 0; index < selection.rangeCount; index += 1) {
    const range = selection.getRangeAt(index)
    if (!range.intersectsNode(row)) continue
    const inside = range.cloneRange()
    if (inside.compareBoundaryPoints(Range.START_TO_START, contents) < 0) inside.setStart(contents.startContainer, contents.startOffset)
    if (inside.compareBoundaryPoints(Range.END_TO_END, contents) > 0) inside.setEnd(contents.endContainer, contents.endOffset)
    if (inside.toString()) return true
  }
  return false
}

/**
 * A row's menu state plus the props that open it: spread `press` on the row's wrapper. A touch hold
 * (450 ms, cancelled by an 8 px move or a scroll) or a right-click opens it; a plain tap still
 * reaches the row's link, and the click a hold leaves behind never does.
 */
export function useRowMenu({ nativeLinkMenu = false, onOpenRow }: { nativeLinkMenu?: boolean; onOpenRow?: () => void } = {}): { open: boolean; setOpen: (open: boolean) => void; press: PressProps } {
  const [open, setOpen] = useState(false)
  const handlers = useLongPress({ onLongPress: () => setOpen(true), touchOnly: true, haptic: true, nativeLinkMenu })
  const { onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onPointerLeave, onContextMenu, onClickCapture } = handlers
  const press = useMemo(
    () => ({
      onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onPointerLeave, onContextMenu, onClickCapture,
      className: PRESSABLE_CLASS,
      ...(onOpenRow ? {
        onClick: (event: MouseEvent<HTMLElement>) => {
          // Links and controls handle their own activation. React also bubbles clicks from
          // portaled menus, whose targets sit outside the row in the DOM.
          if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
          if (!(event.target instanceof Element) || !event.currentTarget.contains(event.target)) return
          if (event.target.closest('a, button, input, select, textarea, label, summary, [contenteditable], [role="button"]')) return
          if (event.detail > 0 && hasSelectedRowText(event.currentTarget)) return
          onOpenRow()
        },
      } : {}),
    }),
    [onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onPointerLeave, onContextMenu, onClickCapture, onOpenRow],
  )
  return { open, setOpen, press }
}

/**
 * The row's ⋯ and its menu. Desktop: a dropdown anchored to the ⋯, shown on hover (`reveal`). Phone
 * (the new view's phone layout): the ⋯ stays visible and the same items open as a bottom sheet.
 */
export function RowMenu({
  label,
  title,
  description,
  items,
  open,
  onOpenChange,
  reveal = 'group-hover/row:opacity-100',
  triggerSlot = 'row-menu-trigger',
  contentSlot = 'row-menu',
  triggerTitle,
  className,
}: {
  /** The ⋯'s accessible name, e.g. "More for Delivery". */
  label: string
  /** The menu's heading (the row's name). */
  title?: string
  description?: string | null
  items: readonly RowMenuItem[]
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The hover class that shows the desktop ⋯; `null` keeps it always visible. */
  reveal?: string | null
  triggerSlot?: string
  contentSlot?: string
  triggerTitle?: string
  className?: string
}) {
  const phone = useNewViewPhone()
  const triggerRef = useRef<HTMLButtonElement>(null)
  if (items.length === 0) return null
  const trigger = (
    <Button
      ref={triggerRef}
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={label}
      title={triggerTitle}
      data-slot={triggerSlot}
      // The ⋯ is its own tap: never the start of the row's hold.
      onPointerDown={(event) => event.stopPropagation()}
      onContextMenu={(event) => {
        event.preventDefault()
        event.stopPropagation()
        onOpenChange(true)
      }}
      onKeyDown={(event) => {
        if (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey)) return
        event.preventDefault()
        onOpenChange(true)
      }}
      className={cn(
        'relative z-10 shrink-0',
        !phone && reveal !== null && cn('opacity-0 focus-visible:opacity-100 data-[state=open]:opacity-100 pointer-coarse:opacity-100', reveal),
        className,
      )}
      {...(phone ? { onClick: () => onOpenChange(true), 'aria-haspopup': 'dialog' as const, 'aria-expanded': open } : {})}
    >
      <EllipsisIcon aria-hidden="true" />
    </Button>
  )
  if (!phone) {
    return (
      <DropdownMenu open={open} onOpenChange={onOpenChange} modal={false}>
        <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-60" data-slot={contentSlot}>
          {title ? <DropdownMenuLabel className="truncate">{title}</DropdownMenuLabel> : null}
          {items.map((item) => (
            <Fragment key={item.key}>
              {item.separated ? <DropdownMenuSeparator /> : null}
              <DropdownMenuItem data-slot={item.slot} disabled={item.disabled} variant={item.destructive ? 'destructive' : 'default'} onSelect={item.onSelect}>
                {item.icon ? <item.icon aria-hidden="true" /> : null}
                {item.label}
              </DropdownMenuItem>
            </Fragment>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    )
  }
  return (
    <>
      {trigger}
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent side="bottom" showCloseButton={false} data-slot={contentSlot} data-sheet="" className="gap-0 rounded-t-2xl px-2 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]" onCloseAutoFocus={(event) => {
          event.preventDefault()
          triggerRef.current?.focus({ preventScroll: true })
        }}>
          <SheetTitle className={cn('truncate px-3 pt-2 pb-1.5 text-meta font-semibold text-muted-foreground', !title && 'sr-only')}>{title ?? label}</SheetTitle>
          <SheetDescription className={description ? 'px-3 pb-2 text-label text-muted-foreground' : 'sr-only'}>{description ?? label}</SheetDescription>
          <div role="menu" aria-label={title ?? label} className="flex flex-col">
            {items.map((item) => (
              <Fragment key={item.key}>
                {item.separated ? <div role="separator" className="mx-3 my-1 h-px bg-border" /> : null}
                <button
                  type="button"
                  role="menuitem"
                  data-slot={item.slot}
                  disabled={item.disabled}
                  onClick={() => {
                    onOpenChange(false)
                    item.onSelect()
                  }}
                  className={cn(
                    'flex min-h-12 items-center gap-3 rounded-lg px-3 text-left text-body outline-none hover:bg-muted focus-visible:bg-muted disabled:opacity-50 [&_svg]:size-[18px] [&_svg]:shrink-0',
                    item.destructive ? 'text-destructive' : 'text-foreground',
                  )}
                >
                  {item.icon ? <item.icon aria-hidden="true" /> : null}
                  {item.label}
                </button>
              </Fragment>
            ))}
            <button type="button" onClick={() => onOpenChange(false)} className="mt-1 flex min-h-12 items-center justify-center rounded-lg text-body font-medium text-muted-foreground outline-none hover:bg-muted focus-visible:bg-muted">
              Cancel
            </button>
          </div>
        </SheetContent>
      </Sheet>
    </>
  )
}

/** A goal row's menu (sidebar, phone list): open it, or straight to its settings. */
export function goalMenuItems(navigate: (to: string) => void, workspaceId: string, goalId: string): RowMenuItem[] {
  return [
    { key: 'open', label: 'Open goal', icon: TargetIcon, slot: 'goal-menu-open', onSelect: () => navigate(goalPath(workspaceId, goalId)) },
    { key: 'settings', label: 'Goal settings', icon: SettingsIcon, slot: 'goal-menu-settings', onSelect: () => navigate(goalSettingsPath(workspaceId, goalId)) },
  ]
}
