import { CheckIcon, XIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import { Link } from 'react-router'

import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

import type { WhatsLeftItem } from './goal-whats-left'

export function ChecklistSidebarItem({ item, expanded, onExpand, onToggle, onDismiss, detail, onStartGap, startingGap, chips, orderControl }: {
  item: WhatsLeftItem
  expanded: boolean
  onExpand: () => void
  onToggle: () => void
  onDismiss: () => void
  detail: ReactNode
  onStartGap?: (() => void) | undefined
  startingGap: boolean
  chips?: ReactNode
  orderControl?: ReactNode
}) {
  return (
    <div data-slot={`whats-left-item-${item.id}`} data-expanded={expanded || undefined} className={cn('group rounded-lg', expanded && 'bg-muted/50')}>
      <div className="flex items-start gap-2 rounded-lg px-2 py-3.5 hover:bg-muted/50">
        <button
          type="button"
          role="checkbox"
          aria-checked={item.done}
          aria-label={item.done ? `Mark ${item.title} not done` : `Mark ${item.title} done`}
          onClick={onToggle}
          className={cn(
            'mt-0.5 flex size-4 shrink-0 items-center justify-center rounded border transition-colors',
            item.done ? 'border-success-strong bg-success-strong text-background' : 'border-border bg-background hover:border-foreground/50',
          )}
        >
          {item.done ? <CheckIcon className="size-3" aria-hidden="true" /> : null}
        </button>
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <button
            type="button"
            aria-expanded={expanded}
            data-slot="checklist-item-expand"
            onClick={onExpand}
            title={item.title}
            className={cn(
              'rounded-sm text-left text-ui leading-5 text-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
              item.done && 'text-muted-foreground line-through',
            )}
          >
            <span className={cn('wrap-anywhere', expanded ? 'block' : 'line-clamp-2')}>{item.title}</span>
          </button>
          {chips ? (
            <div className="min-w-0 empty:hidden [&_:is(a,button)]:min-h-8 [&_:is(a,button)]:min-w-8">
              {chips}
            </div>
          ) : null}
        </div>
        {orderControl}
        <button
          type="button"
          aria-label={`Dismiss ${item.title}`}
          onClick={onDismiss}
          className="flex size-5 shrink-0 items-center justify-center rounded text-soft-foreground opacity-0 group-hover:opacity-60 hover:bg-muted hover:text-foreground hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-60"
        >
          <XIcon className="size-3" aria-hidden="true" />
        </button>
      </div>
      {expanded ? (
        <div data-slot="checklist-item-detail" className="flex flex-col gap-1.5 pr-2 pb-3 pl-8">
          {detail}
          {item.href ? (
            <Link to={item.href} className="self-start text-label text-muted-foreground underline underline-offset-2 hover:text-foreground">
              Open
            </Link>
          ) : null}
          {onStartGap && !item.done ? (
            <Button type="button" variant="outline" size="sm" disabled={startingGap} data-slot={`whats-left-start-${item.gapId}`} onClick={onStartGap} className="h-6 self-start px-2 text-label">
              {startingGap ? 'Starting…' : 'Start task'}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
