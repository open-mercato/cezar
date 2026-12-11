import { ChevronDownIcon } from 'lucide-react'
import * as React from 'react'
import { Link } from 'react-router'
import type { ManagerSummary } from '@open-mercato/cezar-api-client'

import { useRunsIndex } from '@/api/queries'
import { ScreenLoading } from '@/components/loading-state'
import { shortAge } from '@/lib/format'
import { inlineReferenceText } from '@/lib/managers'
import { cn } from '@/lib/utils'

import { NewViewPage, useNewViewPhone } from './new-view-shell'
import { workspaceHomePath } from './paths'
import { goalTaskCounts, goalTodoRows, NEW_VIEW_PHONE_TASKS } from './phone-tasks-model'
import { TodoRowLink } from './todos-page'
import { checklistTasksOf } from './todos-model'
import { useWorkspaceIndex } from './workspace-index'

/**
 * A goal's Checklist (spec 2026-12-04-phone-bottom-nav, prototype B `scrGoalTodo`): the bar's middle
 * tab while a goal is its context. Open items in the goal's order, done folded, and the goal's
 * task counts with the way to everything running and queued. A tab root: no back of its own.
 */
export function GoalTodoPage({ workspace, goalId }: { workspace: ManagerSummary; goalId: string }) {
  const index = useWorkspaceIndex()
  const phone = useNewViewPhone()
  const runs = useRunsIndex().data?.runs
  const [doneOpen, setDoneOpen] = React.useState(false)
  const goal = index.goals.get(workspace.id)?.find((candidate) => candidate.id === goalId)
  const tasks = checklistTasksOf(index, workspace.id, goalId)
  const rows = React.useMemo(() => (goal ? goalTodoRows(workspace, goal, tasks) : { open: [], done: [] }), [workspace, goal, tasks])
  const counts = React.useMemo(() => goalTaskCounts(runs ?? [], index, workspace.id, goalId), [runs, index, workspace.id, goalId])

  if (index.loading) return <ScreenLoading label="Loading the checklist…" />
  if (!goal) {
    return (
      <NewViewPage title="Checklist" back={{ to: workspaceHomePath(workspace.id, phone), label: workspace.name }} slot="new-view-goal-todo">
        <Empty title="This goal is gone" text="It was deleted, or the link is from another computer." slot="goal-todo-missing" />
      </NewViewPage>
    )
  }
  const empty = rows.open.length === 0 && rows.done.length === 0
  return (
    <NewViewPage title="Checklist" slot="new-view-goal-todo">
      <p className="mb-1 truncate text-ui text-muted-foreground">{inlineReferenceText(goal.title)}</p>
      {empty ? (
        <Empty title="Nothing in this checklist yet" text="Ask for something with Do something; the manager adds the steps here." slot="goal-todo-empty" />
      ) : (
        <>
          <section aria-label={`Open ${rows.open.length}`} data-slot="goal-todo-open">
            <h2 className="mt-4 mb-1 text-label font-semibold text-muted-foreground tabular-nums">Open {rows.open.length}</h2>
            {rows.open.length
              ? rows.open.map((row) => <TodoRowLink key={row.key} row={row} />)
              : <p className="text-label text-muted-foreground">All done. Mark the goal done from its ⋯ menu.</p>}
          </section>
          {rows.done.length ? (
            <section aria-label={`Done ${rows.done.length}`} data-slot="goal-todo-done">
              <h2 className="mt-4 mb-1">
                <button
                  type="button"
                  aria-expanded={doneOpen}
                  data-slot="goal-todo-done-toggle"
                  onClick={() => setDoneOpen((open) => !open)}
                  className="inline-flex min-h-9 items-center gap-1 text-label font-semibold text-muted-foreground tabular-nums outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
                >
                  Done {rows.done.length}
                  <ChevronDownIcon className={cn('size-4 transition-transform', doneOpen && 'rotate-180')} aria-hidden="true" />
                </button>
              </h2>
              {doneOpen ? rows.done.map((row) => <TodoRowLink key={row.key} row={row} status={row.item.doneAt ? `Done ${shortAge(row.item.doneAt)} ago` : 'Done'} />) : null}
            </section>
          ) : null}
        </>
      )}
      <div data-slot="goal-todo-tasks" className="mt-5.5 rounded-xl border border-border bg-card px-4 py-3.5">
        <p className="text-label text-muted-foreground">Tasks in this goal</p>
        <p className="mt-1 tabular-nums">{counts.running} running · {counts.queued} queued · {counts.finished} finished</p>
        <Link to={NEW_VIEW_PHONE_TASKS} data-slot="goal-todo-all-tasks" className="mt-2 inline-block text-primary hover:underline">
          Running and queued everywhere ›
        </Link>
      </div>
    </NewViewPage>
  )
}

function Empty({ title, text, slot }: { title: string; text: string; slot: string }) {
  return (
    <div data-slot={slot} className="flex flex-col items-center px-5 py-15 text-center text-muted-foreground">
      <p className="mb-1.5 text-base font-semibold text-foreground">{title}</p>
      <p>{text}</p>
    </div>
  )
}
