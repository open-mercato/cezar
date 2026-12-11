import type { GoalColor } from '@open-mercato/cezar-api-client'
import { ArrowRightIcon, CheckIcon, ChevronLeftIcon, CircleHelpIcon, SendIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import { Link } from 'react-router'

import { cn } from '@/lib/utils'

// Literal class names, so Tailwind finds them (same tokens as goal-icon.tsx).
const SWATCH: Record<GoalColor, string> = {
  red: 'bg-goal-red',
  orange: 'bg-goal-orange',
  amber: 'bg-goal-amber',
  green: 'bg-goal-green',
  teal: 'bg-goal-teal',
  blue: 'bg-goal-blue',
  violet: 'bg-goal-violet',
  pink: 'bg-goal-pink',
}

export function GoalSwatch({ color, className }: { color?: GoalColor | undefined; className?: string }) {
  return <span aria-hidden="true" className={cn('inline-block size-3.5 shrink-0 rounded-sm', color ? SWATCH[color] : 'bg-soft-foreground', className)} />
}

/**
 * Workspace home V1 answer card (workspace-home/shots/v1-desktop-routed.png): the request quoted,
 * a headline, one explanation line and the actions, with "Back to suggestions" underneath.
 */
export function WorkspaceHomeAnswer({ request, headline, tone = 'done', slot, children, onBack }: {
  request?: string | undefined
  headline: ReactNode
  tone?: 'done' | 'ask'
  slot?: string
  children?: ReactNode
  onBack?: (() => void) | undefined
}) {
  return (
    <div className="flex flex-col gap-2">
      <section data-slot={slot} aria-label="Answer" className="flex flex-col gap-3 rounded-xl border border-border bg-card px-4 py-4 sm:px-5">
        {request ? (
          <p className="flex min-w-0 items-start gap-2 text-ui text-muted-foreground">
            <SendIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 wrap-anywhere">“{request}”</span>
          </p>
        ) : null}
        <p role="status" className="flex min-w-0 items-center gap-2.5 text-lead font-semibold text-foreground">
          <span className={cn('flex size-6 shrink-0 items-center justify-center rounded-full', tone === 'ask' ? 'bg-primary/15 text-primary' : 'bg-success/15 text-success')}>
            {tone === 'ask' ? <CircleHelpIcon className="size-3.5" aria-hidden="true" /> : <CheckIcon className="size-3.5" aria-hidden="true" />}
          </span>
          <span className="min-w-0 wrap-anywhere">{headline}</span>
        </p>
        {children}
      </section>
      {onBack ? (
        <button type="button" onClick={onBack} className="inline-flex min-h-9 items-center gap-1 self-start rounded-md px-1 text-ui text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary">
          <ChevronLeftIcon className="size-4" aria-hidden="true" /> Back to suggestions
        </button>
      ) : null}
    </div>
  )
}

export function AnswerPrimary({ to, color, children, onClick }: { to: string; color?: GoalColor | undefined | null; children: ReactNode; onClick?: (() => void) | undefined }) {
  return (
    <Link to={to} onClick={onClick} className="inline-flex min-h-9 max-w-full items-center gap-2 rounded-md bg-foreground px-3 text-ui font-medium text-background hover:bg-foreground/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
      {color !== null ? <GoalSwatch color={color} className="size-3" /> : null}
      <span className="truncate">{children}</span>
      <ArrowRightIcon className="size-3.5 shrink-0" aria-hidden="true" />
    </Link>
  )
}
