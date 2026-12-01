import { ListChecksIcon } from 'lucide-react'
import * as React from 'react'
import { Link } from 'react-router'

import { useProjects, useRunsIndex } from '@/api/queries'
import { CenteredState } from '@/components/centered-state'
import { ScreenLoading } from '@/components/loading-state'
import { TaskStateDescription, TaskStateDot, TaskStateLegendButton } from '@/components/task-state-dot'
import { Button } from '@/components/ui/button'
import { shortAge } from '@/lib/format'
import { scopeTo } from '@/lib/project-router'
import { lastActivityAt, runTitle } from '@/lib/task-groups'
import { taskState, type TaskState } from '@/lib/task-state'
import { useNow } from '@/lib/use-now'
import { cn } from '@/lib/utils'
import type { RunIndexEntry } from '@open-mercato/cezar-api-client'

import { NewViewPage } from './new-view-shell'

type TaskFilter = 'all' | 'waiting' | 'running' | 'finished'

const FINISHED_PAGE_SIZE = 30

interface TaskEntry {
  run: RunIndexEntry
  state: TaskState
  activityAt: string
  activityMs: number
}

function classifyGroup(state: TaskState): 'waiting' | 'running' | 'finished' {
  if (state === 'waiting_on_you' || state === 'failed') return 'waiting'
  if (state === 'in_progress' || state === 'queued') return 'running'
  return 'finished'
}

/**
 * The new view's cross-workspace Tasks tab (`/w/tasks`, prototype `phoneTasks()` & `#uc=task-states`).
 * Uses the single `taskState()` rule, `TaskStateDot` with hover name, and the `ⓘ` legend button.
 */
export function NewViewTasksTab() {
  // No interval: the run stream already invalidates this index (`useRunsIndex`).
  const runsQuery = useRunsIndex()
  const projectsQuery = useProjects()
  const now = useNow(30_000)
  const [filter, setFilter] = React.useState<TaskFilter>('all')
  const [finishedLimit, setFinishedLimit] = React.useState(FINISHED_PAGE_SIZE)

  const projectNames = React.useMemo(() => {
    const map = new Map<string, string>()
    for (const project of projectsQuery.data?.projects ?? []) {
      map.set(project.id, project.name)
    }
    return map
  }, [projectsQuery.data?.projects])

  const grouped = React.useMemo(() => {
    const waiting: TaskEntry[] = []
    const running: TaskEntry[] = []
    const finished: TaskEntry[] = []
    for (const run of runsQuery.data?.runs ?? []) {
      if (run.archived) continue
      const state = taskState(run)
      const activityAt = lastActivityAt(run)
      const entry: TaskEntry = { run, state, activityAt, activityMs: Date.parse(activityAt) || 0 }
      const group = classifyGroup(state)
      if (group === 'waiting') waiting.push(entry)
      else if (group === 'running') running.push(entry)
      else finished.push(entry)
    }
    const byRecent = (a: TaskEntry, b: TaskEntry) => b.activityMs - a.activityMs
    waiting.sort(byRecent)
    running.sort(byRecent)
    finished.sort(byRecent)
    return { waiting, running, finished, total: waiting.length + running.length + finished.length }
  }, [runsQuery.data?.runs])

  const filters: { id: TaskFilter; label: string; count: number }[] = [
    { id: 'all', label: 'All', count: grouped.total },
    { id: 'waiting', label: 'Waiting on you', count: grouped.waiting.length },
    { id: 'running', label: 'In progress', count: grouped.running.length },
    { id: 'finished', label: 'Finished', count: grouped.finished.length },
  ]

  return (
    <NewViewPage
      title="Tasks"
      subtitle="Across your workspaces"
      actions={<TaskStateLegendButton align="end" />}
      slot="new-view-tasks-tab"
    >
      {runsQuery.isPending ? (
        <ScreenLoading label="Loading tasks…" />
      ) : runsQuery.isError ? (
        <CenteredState
          icon={<ListChecksIcon />}
          tone="danger"
          heading="h2"
          title="Tasks did not load"
          subtitle={runsQuery.error.message}
          action={
            <Button type="button" variant="outline" data-action="retry-new-view-tasks" onClick={() => void runsQuery.refetch()}>
              Try again
            </Button>
          }
        />
      ) : grouped.total === 0 ? (
        <CenteredState
          icon={<ListChecksIcon />}
          heading="h2"
          title="No tasks yet"
          subtitle="Tasks started across your workspaces will appear here."
        />
      ) : (
        <div className="flex flex-col gap-5">
          {/* Toggle buttons, not tabs: they re-slice one list in place (the `Segmented` rule). */}
          <div role="group" aria-label="Filter tasks" className="flex flex-wrap gap-1.5">
            {filters
              .filter((item) => item.id === 'all' || item.count > 0 || filter === item.id)
              .map((item) => (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={filter === item.id}
                  data-filter={item.id}
                  onClick={() => setFilter(item.id)}
                  className={cn(
                    'inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-label transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
                    filter === item.id
                      ? 'bg-muted font-semibold text-foreground'
                      : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground',
                  )}
                >
                  <span>{item.label}</span>
                  <span className="text-meta text-soft-foreground tabular-nums">{item.count}</span>
                </button>
              ))}
          </div>

          {(filter === 'all' || filter === 'waiting') && grouped.waiting.length > 0 ? (
            <TaskSection title="Waiting on you or failed" entries={grouped.waiting} projectNames={projectNames} now={now} />
          ) : null}

          {(filter === 'all' || filter === 'running') && grouped.running.length > 0 ? (
            <TaskSection title="In progress" entries={grouped.running} projectNames={projectNames} now={now} />
          ) : null}

          {(filter === 'all' || filter === 'finished') && grouped.finished.length > 0 ? (
            <div className="flex flex-col gap-2">
              <TaskSection
                title="Finished"
                entries={grouped.finished.slice(0, finishedLimit)}
                projectNames={projectNames}
                now={now}
              />
              {grouped.finished.length > finishedLimit ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="self-start text-muted-foreground"
                  onClick={() => setFinishedLimit((limit) => limit + FINISHED_PAGE_SIZE)}
                >
                  Show {Math.min(FINISHED_PAGE_SIZE, grouped.finished.length - finishedLimit)} more of{' '}
                  {grouped.finished.length - finishedLimit}
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      )}
    </NewViewPage>
  )
}

function TaskSection({
  title,
  entries,
  projectNames,
  now,
}: {
  title: string
  entries: readonly TaskEntry[]
  projectNames: ReadonlyMap<string, string>
  now: number
}) {
  return (
    <section data-slot="new-view-task-section" className="flex flex-col">
      <h2 className="mb-1.5 eyebrow text-soft-foreground">
        {title} <span className="ml-1 tabular-nums">{entries.length}</span>
      </h2>
      <ul className="flex flex-col divide-y divide-border/60">
        {entries.map((entry) => (
          <NewViewTaskRow
            key={`${entry.run.projectId}:${entry.run.id}`}
            entry={entry}
            projectName={projectNames.get(entry.run.projectId)}
            now={now}
          />
        ))}
      </ul>
    </section>
  )
}

function NewViewTaskRow({
  entry,
  projectName,
  now,
}: {
  entry: TaskEntry
  projectName: string | undefined
  now: number
}) {
  const { run, state, activityAt } = entry
  const statusId = React.useId()
  const title = runTitle(run)
  const age = shortAge(activityAt, now)
  const to = scopeTo(run.projectId, `/tasks/${run.id}`)

  return (
    <li data-slot="new-view-task-row" data-run-id={run.id} data-task-state={state} className="flex items-center gap-2.5 py-2">
      <TaskStateDot state={state} />
      <Link
        to={to}
        aria-describedby={statusId}
        className="flex min-w-0 flex-1 items-center gap-2 rounded-md py-0.5 text-ui outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
      >
        <span className="min-w-0 flex-1 truncate font-medium text-foreground">{title}</span>
        <TaskStateDescription id={statusId} state={state} />
        {projectName ? (
          <span className="hidden shrink-0 truncate text-meta text-muted-foreground sm:inline max-w-[140px]">
            {projectName}
          </span>
        ) : null}
        {age ? <span className="shrink-0 text-meta text-soft-foreground tabular-nums">{age}</span> : null}
      </Link>
    </li>
  )
}
