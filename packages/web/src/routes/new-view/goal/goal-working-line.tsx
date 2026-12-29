import { ChevronDownIcon, LoaderCircleIcon } from 'lucide-react'
import { useEffect, useId, useState } from 'react'
import { Link } from 'react-router'

import { API_PREFIX, getApiBaseUrl } from '@open-mercato/cezar-api-client'
import { queueWaitAction, queueWaitLabel, queueWaitShort } from '@/lib/queue-wait-label'
import { useNow } from '@/lib/use-now'
import { useStartRunNow } from '@/routes/task-thread/use-start-run-now'
import { cn } from '@/lib/utils'

import { goalTaskPath } from '../paths'
import { branchTitle } from './goal-branch-list'
import type { GoalTask } from './goal-data'
import { RoutineMarker, useRoutineMarks } from './goal-routine-marks'

/** One thing a running task did, from its live events (item-879fef). */
export interface TaskActivity {
  text: string
  at: number
}

export interface TaskActivityFeed {
  /** Newest last, at most `FEED_SIZE`. */
  recent: readonly TaskActivity[]
  /** The last time anything arrived from the task, a token delta included. */
  heardAt?: number | undefined
}

const FEED_SIZE = 4
/** Past this much silence the line says how long it has been, so a slow step reads apart from a hang. */
export const QUIET_AFTER_MS = 60_000
const ROTATE_MS = 4_000

type LooseEvent = { type?: unknown; ts?: unknown; item?: unknown }

/** What an event says the task is doing, in the transcript's own words (a tool's `title`). */
export function activityOf(event: LooseEvent): TaskActivity | null {
  if (event.type !== 'item.started' && event.type !== 'item.completed') return null
  const item = event.item as { kind?: unknown; title?: unknown; name?: unknown; toolKind?: unknown } | undefined
  if (!item || typeof item !== 'object') return null
  const at = typeof event.ts === 'string' && Number.isFinite(Date.parse(event.ts)) ? Date.parse(event.ts) : Date.now()
  if (item.kind === 'tool' && item.toolKind !== 'plan') {
    const text = typeof item.title === 'string' && item.title ? item.title : typeof item.name === 'string' ? item.name : ''
    return text ? { text, at } : null
  }
  if (event.type !== 'item.started') return null
  if (item.kind === 'reasoning') return { text: 'Thinking', at }
  if (item.kind === 'message') return { text: 'Writing', at }
  return null
}

/** Fold events into a feed: consecutive repeats (a tool's start and its end) count once. */
export function foldActivity(feed: TaskActivityFeed, events: readonly LooseEvent[]): TaskActivityFeed {
  let recent = feed.recent
  let heardAt = feed.heardAt
  for (const event of events) {
    const activity = activityOf(event)
    const at = activity?.at ?? (typeof event.ts === 'string' && Number.isFinite(Date.parse(event.ts)) ? Date.parse(event.ts) : Date.now())
    heardAt = Math.max(heardAt ?? 0, at)
    if (!activity) continue
    const last = recent.at(-1)
    recent = last?.text === activity.text ? [...recent.slice(0, -1), activity] : [...recent, activity].slice(-FEED_SIZE)
  }
  return { recent, heardAt }
}

const taskKey = (task: { projectId: string; runId: string }) => `${task.projectId}/${task.runId}`

/**
 * Every running task's recent activity on ONE connection (`GET /workspace/activity`): a seed of its
 * last steps, then its live steps. One stream per task used up the browser's six connections per
 * host, and every other request, opening a branch included, queued behind them.
 */
export function useTasksActivity(tasks: readonly { projectId: string; runId: string }[]): Record<string, TaskActivityFeed> {
  return useActivityFeeds(useTasksActivityStore(tasks))
}

/** The feeds of one activity stream, outside React state: a live step re-renders only the
 *  components that read them (`useActivityFeeds`), never the page that owns the stream. */
export interface TaskActivityStore {
  subscribe: (listener: () => void) => () => void
  get: () => Readonly<Record<string, TaskActivityFeed>>
}

const NO_FEEDS: Readonly<Record<string, TaskActivityFeed>> = {}

/** Read a store's feeds; an absent store reads as none. Plain state, not `useSyncExternalStore`:
 *  that renders synchronously per frame, and a burst of steps must batch into one render. */
export function useActivityFeeds(store: TaskActivityStore | undefined): Readonly<Record<string, TaskActivityFeed>> {
  const [feeds, setFeeds] = useState(() => store?.get() ?? NO_FEEDS)
  useEffect(() => {
    if (!store) return
    setFeeds(store.get())
    return store.subscribe(() => setFeeds(store.get()))
  }, [store])
  return store ? feeds : NO_FEEDS
}

/** The one `/workspace/activity` connection for `tasks`, as a stable store. */
export function useTasksActivityStore(tasks: readonly { projectId: string; runId: string }[]): TaskActivityStore {
  const [store] = useState(() => {
    let feeds: Readonly<Record<string, TaskActivityFeed>> = NO_FEEDS
    const listeners = new Set<() => void>()
    return {
      subscribe: (listener: () => void) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      get: () => feeds,
      update: (next: (current: Readonly<Record<string, TaskActivityFeed>>) => Readonly<Record<string, TaskActivityFeed>>) => {
        feeds = next(feeds)
        for (const listener of listeners) listener()
      },
    }
  })
  const setFeeds = store.update
  const runs = [...new Set(tasks.map(taskKey))].sort().join(',')
  useEffect(() => {
    const Source = globalThis.EventSource
    if (!runs || typeof Source !== 'function') return
    const source = new Source(`${getApiBaseUrl()}${API_PREFIX}/workspace/activity?runs=${encodeURIComponent(runs)}`)
    source.addEventListener('activity', ((message: MessageEvent<string>) => {
      let frame: { projectId?: unknown; runId?: unknown; seed?: unknown; events?: unknown }
      try {
        frame = JSON.parse(message.data) as typeof frame
      } catch {
        return
      }
      if (typeof frame.projectId !== 'string' || typeof frame.runId !== 'string' || !Array.isArray(frame.events)) return
      const key = `${frame.projectId}/${frame.runId}`
      const events = frame.events as LooseEvent[]
      const seed = frame.seed === true
      setFeeds((current) => ({ ...current, [key]: foldActivity(seed ? { recent: [] } : current[key] ?? { recent: [] }, events) }))
    }) as EventListener)
    return () => source.close()
  }, [runs, setFeeds])
  return store
}

/** The folded line for queued work: the first queued task's real reason (oldest first, as the queue runs). */
export function queuedLead(queued: readonly GoalTask[]): string {
  const first = [...queued].sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0]
  const reason = queueWaitShort(first?.queueWaitReason)
  return queued.length > 1 ? `${queued.length} queued · ${reason}` : `Queued · ${reason}`
}

/** Under a queued job in the disclosure: the concrete blocker, and the one action that can lift it. */
function QueuedBlocker({ task }: { task: GoalTask }) {
  const action = queueWaitAction(task.queueWaitReason)
  const startNow = useStartRunNow(task.runId, task.projectId)
  const detail = queueWaitLabel(task.queueWaitReason) ?? 'About to start: the queue has not reached it yet'
  return (
    <span data-slot="goal-working-blocker" className="flex min-w-0 flex-wrap items-center gap-x-2 pl-[18px] text-soft-foreground">
      <span className="min-w-0">{detail}</span>
      {action === 'start-now' ? (
        <button
          type="button"
          data-slot="goal-working-start-now"
          title="Start this task now, over the parallel-task limit"
          // Stays disabled after success until the run leaves `queued` (a re-click would 409).
          disabled={startNow.isPending || startNow.isSuccess}
          onClick={() => startNow.mutate()}
          className="shrink-0 rounded-sm text-primary outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
        >
          Start now
        </button>
      ) : action === 'accounts' ? (
        <Link to="/settings/global/accounts" data-slot="goal-working-accounts" className="shrink-0 rounded-sm text-primary outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">
          Agent accounts →
        </Link>
      ) : null}
    </span>
  )
}

function ago(ms: number): string {
  const minutes = Math.floor(ms / 60_000)
  if (minutes < 1) return `${Math.max(1, Math.floor(ms / 1000))}s`
  if (minutes < 60) return `${minutes}m`
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
  return `${Math.floor(minutes / (24 * 60))}d`
}


/**
 * The goal's live working line above the composer (item-879fef): a moving "Working…", the running
 * task and what it is doing right now, rotating through several, and how long it has been quiet.
 * Expands to every running job with its last few steps. One line tall when folded, so an update
 * never moves the composer. A task's name opens its branch beside the chat; there is no task view.
 */
export function GoalWorkingLine({ managerWorking, managerFollowUp = false, hasAssistantReply, activeTasks, queuedTasks, workspaceId, goalId, feeds: sharedFeeds, taskRoutines }: {
  managerWorking: boolean
  /** The manager's turn only follows up on cards the chat already shows: read quietly. */
  managerFollowUp?: boolean
  hasAssistantReply: boolean
  activeTasks: readonly GoalTask[]
  queuedTasks: readonly GoalTask[]
  workspaceId: string
  goalId: string
  /** Optional shared store of the goal's single `/workspace/activity` stream. */
  feeds?: TaskActivityStore | undefined
  /** The routine behind each running task, keyed `projectId/runId` (`liveTaskRoutines`). */
  taskRoutines?: ReadonlyMap<string, { id: string; title: string }> | undefined
}) {
  const { marks } = useRoutineMarks()
  // With several routines a task is named by its routine first (routine-log-attribution.html, variant A).
  const routineOf = (task: GoalTask) => {
    const routine = taskRoutines?.get(taskKey(task))
    return routine && marks.has(routine.id) ? routine : undefined
  }
  const routineName = (task: GoalTask, className?: string) => {
    const routine = routineOf(task)
    return routine ? (
      <>
        <RoutineMarker routineId={routine.id} interactive />
        <span data-slot="goal-working-routine" title={routine.title} className={cn('min-w-0 shrink truncate', className)}>{routine.title}</span>
      </>
    ) : null
  }
  const ownStore = useTasksActivityStore(sharedFeeds ? [] : activeTasks)
  const feeds = useActivityFeeds(sharedFeeds ?? ownStore)
  const [expanded, setExpanded] = useState(false)
  const [turn, setTurn] = useState(0)
  const listId = useId()
  const now = useNow(1_000, activeTasks.length > 0)
  const rotating = activeTasks.length > 1
  useEffect(() => {
    if (!rotating) return
    const timer = setInterval(() => setTurn((value) => value + 1), ROTATE_MS)
    return () => clearInterval(timer)
  }, [rotating])

  const shown = activeTasks.length > 0 ? activeTasks[turn % activeTasks.length]! : undefined
  const feedOf = (task: GoalTask) => feeds[taskKey(task)]
  // Only the task's own events count: the goal record's `lastActivityAt` lags and would cry wolf.
  const heardAt = (task: GoalTask) => feedOf(task)?.heardAt
  const quietFor = (task: GoalTask) => {
    const at = heardAt(task)
    return at === undefined ? undefined : now - at
  }
  const nameLink = (task: GoalTask, className?: string) => task.branch ? (
    <Link to={goalTaskPath(workspaceId, goalId, task.projectId, task.runId)} data-slot="goal-working-task" title={`Open ${branchTitle(task)}`} className={cn('min-w-0 truncate rounded-sm outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring', className)}>
      {branchTitle(task)}
    </Link>
  ) : <span data-slot="goal-working-task" className={cn('min-w-0 truncate', className)}>{branchTitle(task)}</span>
  const quietNote = (task: GoalTask) => {
    const quiet = quietFor(task)
    return quiet !== undefined && quiet >= QUIET_AFTER_MS
      ? <span data-slot="goal-working-quiet" className="shrink-0 text-soft-foreground">· last activity {ago(quiet)} ago</span>
      : null
  }

  // A follow-up with no task running is secondary: no shimmer, a muted spinner (the card already said "Done").
  // Before the manager's first reply the goal is still being planned: that line wins.
  const quiet = managerWorking && managerFollowUp && hasAssistantReply && activeTasks.length === 0
  let lead: string
  if (quiet) lead = 'Reading the update'
  else if (managerWorking) lead = hasAssistantReply ? 'Manager is working' : 'Planning the first step'
  else if (activeTasks.length > 1) lead = `${activeTasks.length} working`
  else if (activeTasks.length === 1) lead = 'Working'
  else lead = queuedLead(queuedTasks)
  const moving = managerWorking || activeTasks.length > 0
  const current = shown ? feedOf(shown)?.recent.at(-1)?.text : undefined
  const expandable = activeTasks.length + queuedTasks.length > 0

  return (
    <div data-slot="goal-working-footer" className="flex min-w-0 flex-col px-1 pt-1.5 pb-2 text-xs text-muted-foreground">
      <div role="status" data-slot="goal-working-line" className="flex h-5 min-w-0 items-center gap-2">
        {moving
          ? <LoaderCircleIcon aria-hidden="true" data-slot="goal-working-spinner" className={cn('size-3.5 shrink-0 animate-spin motion-reduce:animate-none', quiet ? 'text-soft-foreground' : 'text-violet')} />
          : <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-muted-foreground/50" />}
        <span data-quiet={quiet ? '' : undefined} className={cn('shrink-0', moving && !quiet && 'shimmer working-shimmer')}>{lead}{moving ? '…' : ''}</span>
        {!managerWorking && shown ? (
          <span key={taskKey(shown)} data-slot="goal-working-current" className="flex min-w-0 flex-1 items-center gap-1.5 animate-in fade-in-0 motion-reduce:animate-none">
            {routineName(shown, 'max-w-[40%] text-foreground/90 max-md:max-w-[55%]')}
            {/* On a phone the routine names the run; the task's title waits in the expanded list. */}
            {routineOf(shown) ? (
              <span className="contents max-md:hidden"><span aria-hidden="true" className="shrink-0">·</span>{nameLink(shown, 'max-w-[35%] text-foreground/70')}</span>
            ) : nameLink(shown, 'max-w-[45%] text-foreground/80')}
            {current ? <span data-slot="goal-working-activity" className="min-w-0 truncate">· {current}</span> : null}
            {quietNote(shown)}
          </span>
        ) : <span className="flex-1" />}
        {expandable ? (
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={listId}
            aria-label={expanded ? 'Hide the running jobs' : 'Show every running job'}
            data-slot="goal-working-expand"
            onClick={() => setExpanded(!expanded)}
            className="flex size-5 shrink-0 items-center justify-center rounded-sm outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ChevronDownIcon aria-hidden="true" className={cn('size-3.5 transition-transform', expanded && 'rotate-180')} />
          </button>
        ) : null}
      </div>
      {expandable ? (
        <ul id={listId} hidden={!expanded} data-slot="goal-working-jobs" className="mt-1.5 flex max-h-48 min-w-0 flex-col gap-2 overflow-y-auto border-l border-border pl-3">
          {activeTasks.map((task) => {
            const recent = feedOf(task)?.recent ?? []
            return (
              <li key={taskKey(task)} data-slot="goal-working-job" className="flex min-w-0 flex-col gap-0.5">
                <span className="flex min-w-0 items-center gap-1.5">
                  <LoaderCircleIcon aria-hidden="true" className="size-3 shrink-0 animate-spin text-violet motion-reduce:animate-none" />
                  {routineName(task, 'font-medium text-foreground/90')}
                  {routineOf(task) ? <span aria-hidden="true" className="shrink-0">·</span> : null}
                  {nameLink(task, routineOf(task) ? 'text-foreground/70' : 'font-medium text-foreground/90')}
                  {quietNote(task)}
                </span>
                {recent.length ? (
                  <ol className="flex min-w-0 flex-col pl-[18px]">
                    {recent.map((activity, index) => (
                      <li key={`${activity.at}-${index}`} className={cn('min-w-0 truncate', index === recent.length - 1 ? 'text-foreground/80' : 'text-soft-foreground')}>{activity.text}</li>
                    ))}
                  </ol>
                ) : <span className="pl-[18px] text-soft-foreground">Starting…</span>}
              </li>
            )
          })}
          {queuedTasks.map((task) => (
            <li key={taskKey(task)} data-slot="goal-working-job" data-queued="" className="flex min-w-0 flex-col gap-0.5">
              <span className="flex min-w-0 items-center gap-1.5">
                <span aria-hidden="true" className="ml-0.5 size-2 shrink-0 rounded-full bg-muted-foreground/50" />
                {routineName(task, 'text-foreground/90')}
                {routineOf(task) ? <span aria-hidden="true" className="shrink-0">·</span> : null}
                {nameLink(task, routineOf(task) ? 'text-foreground/70' : 'text-foreground/80')}
                <span className="shrink-0 text-soft-foreground">· queued</span>
              </span>
              <QueuedBlocker task={task} />
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}
