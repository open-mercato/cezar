import type { RunsIndexResponse } from '@open-mercato/cezar-api-client'
import { ChevronRightIcon, ListChecksIcon } from 'lucide-react'
import * as React from 'react'
import { Link, useSearchParams } from 'react-router'

import { useProjects, useRunsIndex } from '@/api/queries'
import { CenteredState } from '@/components/centered-state'
import { ScreenLoading } from '@/components/loading-state'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { inlineReferenceText } from '@/lib/managers'
import { LiveNowProvider, RelativeAge } from '@/lib/live-now'
import { runTitle } from '@/lib/task-groups'
import { taskReference } from '@/lib/tasks-table'
import { cn } from '@/lib/utils'

import { NewViewPage } from './new-view-shell'
import { NEW_VIEW_TASKS, newViewTaskPath } from './paths'
import { liveTaskNote, liveTasks, PHONE_TASKS_SHOW_PARAM, type LiveTaskRow, type PhoneTasksShow } from './phone-tasks-model'
import { useWorkspaceIndex } from './workspace-index'

export { NEW_VIEW_PHONE_TASKS } from './phone-tasks-model'

/**
 * The phone's Tasks tab (spec 2026-12-04-phone-bottom-nav, prototype B `scrTasks`): what runs now
 * and what waits for a slot, across workspaces, with the full history one link away.
 */
export function PhoneTasksPage() {
  const [search, setSearch] = useSearchParams()
  const show: PhoneTasksShow = search.get(PHONE_TASKS_SHOW_PARAM) === 'queued' ? 'queued' : 'running'
  const index = useWorkspaceIndex()
  // No interval: the run stream invalidates this index (`useRunsIndex`, F2).
  const runsIndex = useRunsIndex()
  const projects = useProjects()
  const runs = runsIndex.data?.runs
  const { running, queued } = React.useMemo(() => liveTasks(runs ?? [], index), [runs, index])
  const projectNames = React.useMemo(() => new Map((projects.data?.projects ?? []).map((project) => [project.id, project.name])), [projects.data])
  const setShow = (next: PhoneTasksShow) => {
    const params = new URLSearchParams(search)
    if (next === 'queued') params.set(PHONE_TASKS_SHOW_PARAM, 'queued')
    else params.delete(PHONE_TASKS_SHOW_PARAM)
    setSearch(params, { replace: true })
  }

  if (runsIndex.isError && !runsIndex.data) {
    return (
      <NewViewPage title="Tasks" slot="new-view-phone-tasks">
        <CenteredState
          icon={<ListChecksIcon />}
          tone="danger"
          heading="h2"
          title="Tasks did not load"
          subtitle={runsIndex.error.message}
          action={<Button type="button" variant="outline" onClick={() => void runsIndex.refetch()}>Try again</Button>}
        />
      </NewViewPage>
    )
  }

  const list = show === 'running' ? running : queued
  return (
    <NewViewPage title="Tasks" slot="new-view-phone-tasks">
      <div role="group" aria-label="Tasks" data-slot="phone-tasks-switch" className="mb-2 flex rounded-[10px] bg-muted p-[3px]">
        {([['running', running.length], ['queued', queued.length]] as const).map(([value, count]) => (
          <button
            key={value}
            type="button"
            aria-pressed={show === value}
            data-slot={`phone-tasks-show-${value}`}
            onClick={() => setShow(value)}
            className={cn(
              'min-h-9 flex-1 rounded-lg text-ui text-muted-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
              show === value && 'bg-foreground/10 font-semibold text-foreground shadow-xs [.light_&]:bg-background',
            )}
          >
            {value === 'running' ? 'Running' : 'Queued'} <span className="tabular-nums">{runsIndex.isPending ? '' : count}</span>
          </button>
        ))}
      </div>
      {runsIndex.isPending || index.loading ? <ScreenLoading label="Loading tasks…" /> : (
        <LiveNowProvider intervalMs={30_000}>
          {list.length ? (
            <div data-slot="phone-tasks-list">
              {list.map((row) => <LiveTaskLink key={`${row.run.projectId}/${row.run.id}`} row={row} slots={runsIndex.data?.slots} projectName={projectNames.get(row.run.projectId) ?? row.run.projectId} />)}
            </div>
          ) : show === 'running' ? (
            <Empty title="Nothing running" slot="phone-tasks-empty-running">
              {queued.length ? (
                <>
                  <p>{queued.length} queued task{queued.length > 1 ? 's' : ''} will start when a slot frees.</p>
                  <Button type="button" variant="outline" className="mt-3.5 min-h-11 rounded-xl px-4" onClick={() => setShow('queued')}>Show queued</Button>
                </>
              ) : <p>Tasks start from a goal’s chat or checklist.</p>}
            </Empty>
          ) : (
            <Empty title="Nothing queued" slot="phone-tasks-empty-queued"><p>Every task has a slot.</p></Empty>
          )}
        </LiveNowProvider>
      )}
      <Link to={NEW_VIEW_TASKS} data-slot="phone-tasks-all" className="mt-4.5 inline-block text-ui text-primary hover:underline">
        All tasks, finished included ›
      </Link>
    </NewViewPage>
  )
}

function Empty({ title, slot, children }: { title: string; slot: string; children: React.ReactNode }) {
  return (
    <div data-slot={slot} className="flex flex-col items-center px-5 py-15 text-center text-muted-foreground">
      <p className="mb-1.5 text-base font-semibold text-foreground">{title}</p>
      {children}
    </div>
  )
}

/** One task (prototype `taskRow`): title, what it does now, where it lives, PR chip, chevron. */
function LiveTaskLink({ row, slots, projectName }: { row: LiveTaskRow; slots: RunsIndexResponse['slots']; projectName: string }) {
  const { run, state, place } = row
  const reference = taskReference(run)
  const where = place.workspace
    ? [place.workspace.name, place.goal ? inlineReferenceText(place.goal.title) : undefined].filter(Boolean).join(' · ')
    : projectName
  return (
    <Link
      to={newViewTaskPath(run.projectId, run.id)}
      data-slot="phone-task-row"
      data-state={state}
      className="flex min-h-[60px] w-full items-center gap-3 border-b border-border py-2.5 text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
    >
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-1.5">
          {state === 'in_progress' ? <Spinner className="size-3 shrink-0 text-primary" /> : null}
          <span className="truncate">{runTitle(run)}</span>
        </span>
        <span data-slot="phone-task-status" className="block truncate text-label text-muted-foreground">
          {state === 'in_progress'
            ? <>{liveTaskNote(row)} · <RelativeAge at={run.startedAt ?? run.createdAt} /></>
            : liveTaskNote(row, slots)}
        </span>
        <span className="block truncate text-label text-muted-foreground">{where}</span>
      </span>
      {reference?.number ? (
        <span className="shrink-0 rounded-lg border border-border px-2 py-0.5 font-mono text-label tabular-nums">#{reference.number}</span>
      ) : null}
      <ChevronRightIcon className="size-4 shrink-0 text-soft-foreground" aria-hidden="true" />
    </Link>
  )
}
