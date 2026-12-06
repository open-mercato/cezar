import { CheckIcon, ChevronRightIcon } from 'lucide-react'
import * as React from 'react'
import { Link, useSearchParams } from 'react-router'

import { ScreenLoading } from '@/components/loading-state'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { inlineReferenceText } from '@/lib/managers'
import { cn } from '@/lib/utils'
import { dayLabel } from '@/routes/task-thread/thread-time'

import { routineChecklistStatusText } from './goal/goal-checklist-sidebar-item'
import { itemStatusText } from './goal/goal-whats-left'
import { NewViewPage } from './new-view-shell'
import { goalPath } from './paths'
import type { PhoneQuestionState } from './phone-navigation'
import { doneTodoDays, openTodoGroups, TODOS_SHOW_PARAM, type TodoRow } from './todos-model'
import { useWorkspaceIndex } from './workspace-index'

export { NEW_VIEW_TODOS } from './todos-model'

type Show = 'open' | 'done'

/**
 * To-dos (spec 2026-12-04-phone-bottom-nav, prototype B `scrTodos`): every open checklist item
 * across workspaces, by workspace then goal; Done lists the last 7 days by day. Items that need
 * the user read bold, with no dots or badges.
 */
export function TodosPage() {
  const [search, setSearch] = useSearchParams()
  const show: Show = search.get(TODOS_SHOW_PARAM) === 'done' ? 'done' : 'open'
  const index = useWorkspaceIndex()
  const setShow = (next: Show) => {
    const params = new URLSearchParams(search)
    if (next === 'done') params.set(TODOS_SHOW_PARAM, 'done')
    else params.delete(TODOS_SHOW_PARAM)
    setSearch(params, { replace: true })
  }
  const open = React.useMemo(() => openTodoGroups(index), [index])
  const days = React.useMemo(() => doneTodoDays(index), [index])
  const anyOpen = open.some((group) => group.goals.length > 0)

  return (
    <NewViewPage title="To-dos" slot="new-view-todos-tab">
      <div role="group" aria-label="Show" data-slot="todos-switch" className="mb-2 flex rounded-[10px] bg-muted p-[3px]">
        {(['open', 'done'] as const).map((value) => (
          <button
            key={value}
            type="button"
            aria-pressed={show === value}
            data-slot={`todos-show-${value}`}
            onClick={() => setShow(value)}
            className={cn(
              'min-h-9 flex-1 rounded-lg text-ui text-muted-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
              show === value && 'bg-foreground/10 font-semibold text-foreground shadow-xs [.light_&]:bg-background',
            )}
          >
            {value === 'open' ? 'Open' : 'Done'}
          </button>
        ))}
      </div>
      {index.loading ? <ScreenLoading label="Loading to-dos…" /> : show === 'open' ? (
        anyOpen ? open.map((group) => (
          <section key={group.workspace.id} aria-label={group.workspace.name} data-slot="todos-workspace">
            <div className="mt-5 mb-1 flex items-baseline justify-between gap-3">
              <h2 className="truncate text-base font-bold">{group.workspace.name}</h2>
              <span className="shrink-0 text-label text-muted-foreground tabular-nums">
                {group.goals.length ? `${group.open} open · ${group.done} done` : `all done · ${group.done} done`}
              </span>
            </div>
            {group.goals.map(({ goal, done, rows }) => (
              <div key={goal.id} data-slot="todos-goal">
                <div className="mt-3 mb-0.5 flex min-h-8 items-center justify-between gap-3 text-label text-muted-foreground">
                  <Link to={goalPath(group.workspace.id, goal.id)} data-slot="todos-goal-link" className="flex min-w-0 items-center gap-1 hover:text-foreground">
                    <span className="truncate">{inlineReferenceText(goal.title)}</span>
                    <ChevronRightIcon className="size-4 shrink-0 text-soft-foreground" aria-hidden="true" />
                  </Link>
                  <span className="shrink-0 text-soft-foreground tabular-nums">{done} done</span>
                </div>
                {rows.map((row) => <TodoRowLink key={row.key} row={row} />)}
              </div>
            ))}
          </section>
        )) : (
          <EmptyState title="Nothing open" text="Every to-do is done. New ones show up here when a goal asks for something." slot="todos-empty-open">
            <Button type="button" variant="outline" className="mt-3.5 min-h-11 rounded-xl px-4" onClick={() => setShow('done')}>See what got done</Button>
          </EmptyState>
        )
      ) : days.length ? days.map((day) => (
        <section key={day.key} aria-label={dayLabel(day.at.toISOString())} data-slot="todos-day">
          <h2 className="mt-5 mb-1 text-label font-semibold text-muted-foreground">{dayLabel(day.at.toISOString())}</h2>
          {day.rows.map((row) => <TodoRowLink key={row.key} row={row} />)}
        </section>
      )) : (
        <EmptyState title="Nothing done yet" text="To-dos finished in the last 7 days are listed here." slot="todos-empty-done" />
      )}
    </NewViewPage>
  )
}

function EmptyState({ title, text, slot, children }: { title: string; text: string; slot: string; children?: React.ReactNode }) {
  return (
    <div data-slot={slot} className="flex flex-col items-center px-5 py-15 text-center text-muted-foreground">
      <p className="mb-1.5 text-base font-semibold text-foreground">{title}</p>
      <p>{text}</p>
      {children}
    </div>
  )
}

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
