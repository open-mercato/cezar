import { CheckIcon, ChevronRightIcon } from 'lucide-react'
import { Link } from 'react-router'

import { Spinner } from '@/components/ui/spinner'
import { inlineReferenceText } from '@/lib/managers'
import { cn } from '@/lib/utils'

import { routineChecklistStatusText } from './goal/goal-checklist-sidebar-item'
import { itemStatusText } from './goal/goal-whats-left'
import type { PhoneQuestionState } from './phone-navigation'
import type { TodoRow } from './todos-model'

export { NEW_VIEW_TODOS } from './todos-model'

/** One checklist row (prototype `itemRow`): box, title, one status line, chevron. */
export function TodoRowLink({ row, status }: { row: TodoRow; status?: string }) {
  const { item } = row
  const working = !item.done && (item.work?.state === 'working' || item.routine?.state === 'working' || item.linkedTaskState === 'in_progress')
  return (
    <Link
      to={row.href}
      // A row that needs you opens the workspace's question pager, now that the home lists no questions (workspace-home/DECISIONS.md).
      {...(row.needsYou ? { state: { phoneQuestions: row.workspace.id } satisfies PhoneQuestionState } : {})}
      data-slot="todos-item"
      data-needs-you={row.needsYou || undefined}
      className="flex min-h-[52px] w-full items-center gap-3 border-b border-border py-2 text-left outline-none last:border-b-0 focus-visible:ring-[3px] focus-visible:ring-ring/50"
    >
      <span
        aria-hidden="true"
        className={cn(
          'grid size-5 shrink-0 place-items-center rounded-[6px] border-[1.5px]',
          item.done ? 'border-success/60 bg-success/15 text-success' : working ? 'border-primary' : 'border-muted-foreground/50',
        )}
      >
        {item.done ? <CheckIcon className="size-3.5" strokeWidth={2.6} /> : null}
      </span>
      <span className="min-w-0 flex-1">
        <span
          data-slot="todos-item-title"
          className={cn('block truncate', item.done ? 'text-soft-foreground line-through decoration-muted-foreground/40' : row.needsYou ? 'font-[650] text-foreground' : undefined)}
        >
          {inlineReferenceText(item.title)}
        </span>
        <span data-slot="todos-item-status" className="flex min-w-0 items-center gap-1.5 text-label text-muted-foreground">
          {working ? <Spinner className="size-3 shrink-0 text-primary" /> : null}
          <span className="truncate">{status ?? todoStatus(row, working)}</span>
        </span>
      </span>
      <ChevronRightIcon className="size-4 shrink-0 text-soft-foreground" aria-hidden="true" />
    </Link>
  )
}

/** The row's one status line: its live work first, then whether it waits on the user. */
export function todoStatus(row: TodoRow, working: boolean): string {
  const { item } = row
  if (item.done) return `${row.workspace.name} · ${inlineReferenceText(row.goal.title)}`
  if (working && item.work?.worker) return inlineReferenceText(item.work.worker.title)
  if (item.work?.state === 'queued' || item.routine?.state === 'queued' || item.linkedTaskState === 'queued') return 'Task queued'
  if (row.needsYou) return 'Needs you'
  if (item.routine) return routineChecklistStatusText(item.routine)
  if (item.sub) return item.sub
  return item.work ? itemStatusText(item.work, item) : 'Not started'
}
