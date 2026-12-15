import { ChevronDownIcon, LoaderCircleIcon } from 'lucide-react'
import { useEffect, useId, useState } from 'react'
import { Link } from 'react-router'

import { API_PREFIX, getApiBaseUrl } from '@open-mercato/cezar-api-client'
import { useNow } from '@/lib/use-now'
import { cn } from '@/lib/utils'

import { goalTaskPath } from '../paths'
import { branchTitle } from './goal-branch-list'
import type { GoalTask } from './goal-data'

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

const runRoute = (projectId: string, runId: string) =>
  `${getApiBaseUrl()}${API_PREFIX}/p/${encodeURIComponent(projectId)}/runs/${encodeURIComponent(runId)}`

/**
 * A running task's recent activity: its newest history page seeds it, then its live event stream
 * from that page's high-water mark (no replay). Addressed by the task's own project, since a goal's
 * tasks span projects and the page has no project scope.
 */
export function useTaskActivity(projectId: string, runId: string): TaskActivityFeed {
  const [feed, setFeed] = useState<TaskActivityFeed>({ recent: [] })
  useEffect(() => {
    setFeed({ recent: [] })
    const Source = globalThis.EventSource
    if (typeof Source !== 'function') return
    const controller = new AbortController()
    let source: EventSource | null = null
    const base = runRoute(projectId, runId)
    void fetch(`${base}/history`, { signal: controller.signal, headers: { accept: 'application/json' } })
      .then((response) => (response.ok ? response.json() as Promise<{ events?: LooseEvent[]; asOfSeq?: number }> : null))
      .catch(() => null)
      .then((page) => {
        if (controller.signal.aborted) return
        if (page?.events) setFeed((current) => foldActivity(current, page.events!))
        const after = typeof page?.asOfSeq === 'number' && page.asOfSeq > 0 ? `?afterSeq=${page.asOfSeq}` : ''
        source = new Source(`${base}/events${after}`)
        const onFrame = (message: MessageEvent<string>) => {
          let event: LooseEvent
          try {
            event = JSON.parse(message.data) as LooseEvent
          } catch {
            return
          }
          setFeed((current) => foldActivity(current, [event]))
        }
        source.addEventListener('ui-event', onFrame as EventListener)
        source.addEventListener('run-event', onFrame as EventListener)
      })
    return () => {
      controller.abort()
      source?.close()
    }
  }, [projectId, runId])
  return feed
}

function ago(ms: number): string {
  const minutes = Math.floor(ms / 60_000)
  if (minutes < 1) return `${Math.max(1, Math.floor(ms / 1000))}s`
  if (minutes < 60) return `${minutes}m`
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
  return `${Math.floor(minutes / (24 * 60))}d`
}

/** Reports one task's feed up; a hook per running task, whatever their number. */
function FeedProbe({ task, onFeed }: { task: GoalTask; onFeed: (key: string, feed: TaskActivityFeed) => void }) {
  const feed = useTaskActivity(task.projectId, task.runId)
  const key = `${task.projectId}/${task.runId}`
  useEffect(() => onFeed(key, feed), [feed, key, onFeed])
  return null
}

const taskKey = (task: GoalTask) => `${task.projectId}/${task.runId}`

/**
 * The goal's live working line above the composer (item-879fef): a moving "Working…", the running
 * task and what it is doing right now, rotating through several, and how long it has been quiet.
 * Expands to every running job with its last few steps. One line tall when folded, so an update
 * never moves the composer. A task's name opens its branch beside the chat; there is no task view.
 */
export function GoalWorkingLine({ managerWorking, hasAssistantReply, activeTasks, queuedTasks, workspaceId, goalId, className }: {
  className?: string
  managerWorking: boolean
  hasAssistantReply: boolean
  activeTasks: readonly GoalTask[]
  queuedTasks: readonly GoalTask[]
  workspaceId: string
  goalId: string
}) {
  const [feeds, setFeeds] = useState<Record<string, TaskActivityFeed>>({})
  const [expanded, setExpanded] = useState(false)
  const [turn, setTurn] = useState(0)
  const listId = useId()
  const now = useNow(1_000, activeTasks.length > 0)
  const onFeed = useState(() => (key: string, feed: TaskActivityFeed) => setFeeds((current) => (current[key] === feed ? current : { ...current, [key]: feed })))[0]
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
    <Link to={goalTaskPath(workspaceId, goalId, task.projectId, task.runId, 'changes')} data-slot="goal-working-task" title={`Open ${branchTitle(task)}`} className={cn('min-w-0 truncate rounded-sm outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring', className)}>
      {branchTitle(task)}
    </Link>
  ) : <span data-slot="goal-working-task" className={cn('min-w-0 truncate', className)}>{branchTitle(task)}</span>
  const quietNote = (task: GoalTask) => {
    const quiet = quietFor(task)
    return quiet !== undefined && quiet >= QUIET_AFTER_MS
      ? <span data-slot="goal-working-quiet" className="shrink-0 text-soft-foreground">· last activity {ago(quiet)} ago</span>
      : null
  }

  let lead: string
  if (managerWorking) lead = hasAssistantReply ? 'Manager is working' : 'Planning the first step'
  else if (activeTasks.length > 1) lead = `${activeTasks.length} working`
  else if (activeTasks.length === 1) lead = 'Working'
  else lead = `Queued · ${queuedTasks.length} ${queuedTasks.length === 1 ? 'task' : 'tasks'} waiting to start`
  const moving = managerWorking || activeTasks.length > 0
  const current = shown ? feedOf(shown)?.recent.at(-1)?.text : undefined
  const expandable = activeTasks.length + queuedTasks.length > 0

  return (
    <div data-slot="goal-working-footer" className={cn('flex min-w-0 flex-col px-1 pt-1.5 pb-2 text-xs text-muted-foreground', className)}>
      {activeTasks.map((task) => <FeedProbe key={taskKey(task)} task={task} onFeed={onFeed} />)}
      <div role="status" data-slot="goal-working-line" className="flex h-5 min-w-0 items-center gap-2">
        {moving
          ? <LoaderCircleIcon aria-hidden="true" data-slot="goal-working-spinner" className="size-3.5 shrink-0 animate-spin text-violet motion-reduce:animate-none" />
          : <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-muted-foreground/50" />}
        <span className={cn('shrink-0', moving && 'shimmer checklist-shimmer')}>{lead}{moving ? '…' : ''}</span>
        {!managerWorking && shown ? (
          <span key={taskKey(shown)} data-slot="goal-working-current" className="flex min-w-0 flex-1 items-center gap-1.5 animate-in fade-in-0 motion-reduce:animate-none">
            {nameLink(shown, 'max-w-[45%] text-foreground/80')}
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
                  {nameLink(task, 'font-medium text-foreground/90')}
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
            <li key={taskKey(task)} data-slot="goal-working-job" data-queued="" className="flex min-w-0 items-center gap-1.5">
              <span aria-hidden="true" className="ml-0.5 size-2 shrink-0 rounded-full bg-muted-foreground/50" />
              {nameLink(task, 'text-foreground/80')}
              <span className="shrink-0 text-soft-foreground">· queued</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}
