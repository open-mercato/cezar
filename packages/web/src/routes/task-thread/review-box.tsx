import { CheckIcon, CircleAlertIcon, CircleCheckIcon, EllipsisIcon, MessageSquareIcon, MinusIcon, type LucideIcon } from 'lucide-react'
import { createContext, useContext, useEffect, useRef, useState, type ComponentProps, type MouseEvent, type ReactNode } from 'react'

import type { QuestionReviewState } from '@open-mercato/cezar-api-client'
import { Dialog, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/utils'
import { SheetContent } from '@/routes/manager/manager-approval'

/**
 * Set inside the goal's review box. The shared review pieces (drafts, actions, receipt) read it to
 * take the box's look; the task thread and the other cards keep theirs.
 */
export const ReviewBoxContext = createContext<{
  phone: boolean
  /** The question the box's own title already shows. */
  title: string
  /** The title is clamped, so the box repeats the whole question. */
  titleCut?: boolean
  /** Beside the buttons, or as a row of the ⋯ menu. */
  skip?: ((look: 'box' | 'menu') => ReactNode) | undefined
  dismiss?: ((look: 'box' | 'menu') => ReactNode) | undefined
} | null>(null)
export const useReviewBox = () => useContext(ReviewBoxContext)

/** The box's smallest target: 32px, and 44px on a phone or any touch screen. */
export const BOX_TARGET = 'min-h-8 max-md:min-h-11 pointer-coarse:min-h-11'
export const BOX_ACTION = cn(BOX_TARGET, 'inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-label font-medium whitespace-nowrap text-muted-foreground outline-none hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-3.5 [&_svg]:shrink-0')
export const BOX_DISCLOSURE = 'flex min-h-11 min-w-0 items-center gap-2 rounded-lg text-left text-ui font-semibold outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50'
export const BOX_FOOTER = 'flex min-w-0 flex-col gap-2 border-t border-border/60 bg-foreground/2 px-5 py-2.5 max-md:px-3'
export const BOX_BUTTON = 'h-auto min-h-10 min-w-0 rounded-[11px] px-4 text-ui max-md:min-h-11 pointer-coarse:min-h-11'

export const STATE_ICON: Record<QuestionReviewState, { icon: LucideIcon; className: string }> = {
  comment: { icon: MessageSquareIcon, className: 'text-info' },
  approve: { icon: CircleCheckIcon, className: 'text-success-strong' },
  'request-changes': { icon: CircleAlertIcon, className: 'text-danger-strong' },
}

/** A 22px tick inside a full-size target. */
export function BoxCheck({ mixed = false, className, children, ...input }: Omit<ComponentProps<'input'>, 'type'> & { mixed?: boolean }) {
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => { if (ref.current) ref.current.indeterminate = mixed }, [mixed])
  return (
    <label className={cn('inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center gap-2.5 rounded-[11px] hover:bg-muted has-disabled:cursor-default has-disabled:opacity-60 has-disabled:hover:bg-transparent', className)}>
      {children}
      <span className="relative grid size-[22px] shrink-0 place-items-center">
        <input ref={ref} type="checkbox" {...input} className="peer size-full cursor-pointer appearance-none rounded-[7px] border-[1.5px] border-soft-foreground outline-none checked:border-primary checked:bg-primary indeterminate:border-primary indeterminate:bg-primary focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-default" />
        {mixed
          ? <MinusIcon aria-hidden="true" strokeWidth={3} className="pointer-events-none absolute size-[15px] text-primary-foreground" />
          : <CheckIcon aria-hidden="true" strokeWidth={3} className="pointer-events-none absolute size-[15px] text-primary-foreground opacity-0 peer-checked:opacity-100" />}
      </span>
    </label>
  )
}

/** A bottom sheet on a phone, a popover elsewhere. */
export function BoxOverlay({ phone, trigger, label, open, onOpenChange, side = 'top', align = 'end', className, children, slot }: {
  phone: boolean
  trigger: ReactNode
  label: string
  open: boolean
  onOpenChange: (open: boolean) => void
  side?: 'top' | 'bottom'
  align?: 'start' | 'end'
  className?: string | undefined
  children: ReactNode
  slot: string
}) {
  if (!phone) {
    return (
      <Popover open={open} onOpenChange={onOpenChange}>
        <PopoverTrigger asChild>{trigger}</PopoverTrigger>
        <PopoverContent data-slot={slot} aria-label={label} side={side} align={align} collisionPadding={12} className={cn('max-h-[min(26rem,70dvh)] overflow-y-auto p-1.5', className)}>{children}</PopoverContent>
      </Popover>
    )
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <SheetContent data-slot={slot} className="gap-2 px-3 pt-3">
        <DialogHeader className="px-3 text-left">
          <span aria-hidden="true" className="mx-auto mb-1 h-1 w-9 rounded-full bg-foreground/25" />
          <DialogTitle className="text-label font-semibold text-muted-foreground">{label}</DialogTitle>
          <DialogDescription className="sr-only">{label}</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 overflow-y-auto overscroll-contain">{children}</div>
      </SheetContent>
    </Dialog>
  )
}

/** The box's ⋯ : everything that is not the review itself. A choice closes it. */
export function BoxMenu({ phone, disabled, children }: { phone: boolean; disabled?: boolean | undefined; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const close = (event: MouseEvent) => {
    if (event.target instanceof Element && event.target.closest('a, button:not(:disabled)')) setOpen(false)
  }
  return (
    <BoxOverlay phone={phone} open={open} onOpenChange={setOpen} label="More review actions" slot="review-box-menu" className="w-68"
      trigger={
        <button type="button" data-slot="review-box-more" aria-label="More actions" disabled={disabled}
          className="ml-auto inline-grid size-10 shrink-0 place-items-center rounded-[11px] text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50 max-md:size-11 pointer-coarse:size-11">
          <EllipsisIcon aria-hidden="true" className="size-[18px]" />
        </button>
      }>
      <div className="flex flex-col gap-0.5" onClick={close}>{children}</div>
    </BoxOverlay>
  )
}

export const MENU_ROW = 'flex h-auto min-h-10 w-full items-center justify-start gap-3 rounded-[10px] px-3 py-1.5 text-left text-ui font-medium text-foreground outline-none hover:bg-muted focus-visible:bg-muted disabled:pointer-events-none disabled:opacity-50 max-md:min-h-12 pointer-coarse:min-h-12 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground'

export function MenuText({ children, hint }: { children: ReactNode; hint?: string | undefined }) {
  return <span className="min-w-0 flex-1"><span className="block truncate">{children}</span>{hint ? <span className="block truncate text-label font-normal text-muted-foreground">{hint}</span> : null}</span>
}
