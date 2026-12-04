import type { BriefChange, BriefRunsResponse, BriefRoutineChange } from '@open-mercato/cezar-api-client'
import { GitCommitHorizontalIcon, RepeatIcon } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'

import { useBriefRuns } from '@/api/new-view-runs'
import { TaskStateDot } from '@/components/task-state-dot'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet'

import { goalPath, goalTaskPath, newViewTaskPath, routinePath } from './paths'
import { useSeenAt } from './seen-at'

const link = 'rounded-sm underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground focus-visible:outline-2 focus-visible:outline-ring'
const taskOutcome = { landed: 'Landed', done: 'Finished', failed: 'Failed', waiting_on_you: 'Ready for you', in_progress: 'In progress' } as const
const routineOutcome = { done: 'Completed', failed: 'Failed', cancelled: 'Cancelled' } as const

function count(n: number) {
  return ['zero', 'one', 'two', 'three'][n] ?? String(n)
}

function changesSentence({ done, failed, in_progress, landed, routine, waiting_on_you }: BriefRunsResponse['changeCounts']) {
  const text = [
    done && `${count(done)} ${done === 1 ? 'task' : 'tasks'} finished`,
    waiting_on_you && `${count(waiting_on_you)} ready for you`,
    failed && `${count(failed)} failed`,
    in_progress && `${count(in_progress)} in progress`,
    landed && `${count(landed)} ${landed === 1 ? 'change' : 'changes'} landed`,
    routine && `routines reported ${routine === 1 ? 'once' : `${routine} times`}`,
  ].filter(Boolean).join(', ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}

function clock(date: Date) {
  const time = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  return date.toDateString() === new Date().toDateString() ? time : `${date.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time}`
}

function localMidnight(now: Date) {
  const midnight = new Date(now)
  midnight.setHours(0, 0, 0, 0)
  return midnight
}

function useLocalDay() {
  const [today, setToday] = useState(() => localMidnight(new Date()).toISOString())
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const refresh = () => {
      clearTimeout(timer)
      const now = new Date()
      const midnight = localMidnight(now)
      setToday(midnight.toISOString())
      const next = new Date(now)
      next.setDate(next.getDate() + 1)
      timer = setTimeout(refresh, localMidnight(next).getTime() - now.getTime())
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible') refresh()
    }
    refresh()
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('pageshow', refresh)
    window.addEventListener('focus', refresh)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('pageshow', refresh)
      window.removeEventListener('focus', refresh)
    }
  }, [])
  return today
}

function httpDestination(raw: string | undefined) {
  if (!raw) return undefined
  try {
    const url = new URL(raw)
    if ((url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password) return url.href
  } catch {
    return undefined
  }
}

function routineDestination(workspaceId: string, change: BriefRoutineChange) {
  const dest = change.destination
  if (dest.kind === 'task' && dest.projectId && dest.runId) {
    return dest.goalId
      ? goalTaskPath(workspaceId, dest.goalId, dest.projectId, dest.runId)
      : newViewTaskPath(dest.projectId, dest.runId)
  }
  if (dest.kind === 'message' && dest.goalId && dest.messageId) {
    return `${goalPath(workspaceId, dest.goalId)}#message-${encodeURIComponent(dest.messageId)}`
  }
  return routinePath(workspaceId, change.routineId)
}

function ChangeRow({ workspaceId, change }: { workspaceId: string; change: BriefChange }) {
  const routine = change.kind === 'routine'
  const destination = routine ? change.destination : undefined
  const external = destination?.kind === 'pr' || destination?.kind === 'issue' ? httpDestination(destination.url) : undefined
  const subject = routine ? change.subject : undefined
  const subjectUrl = httpDestination(subject?.url)
  const state = routine ? routineOutcome[change.outcome] : taskOutcome[change.taskState]
  const to = routine ? routineDestination(workspaceId, change)
    : change.goalId ? goalTaskPath(workspaceId, change.goalId, change.projectId, change.runId)
      : newViewTaskPath(change.projectId, change.runId)
  const context = [state, change.goalTitle].filter(Boolean).join(' · ')
  const row = 'flex min-h-11 min-w-0 flex-1 items-baseline gap-2.5 rounded-md px-2 py-2 hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-ring'
  const artifact = `${link} flex min-h-11 shrink-0 items-center px-1 text-meta text-muted-foreground`
  const contents = (
    <>
        <time dateTime={change.at} className="w-16 shrink-0 text-meta tabular-nums text-muted-foreground sm:w-[5.75rem]">{clock(new Date(change.at))}</time>
        <span className="relative top-0.5 shrink-0 text-muted-foreground">
          {routine ? <RepeatIcon className="size-3.5" aria-hidden="true" />
            : change.taskState === 'landed' ? <GitCommitHorizontalIcon className="size-3.5 text-success" aria-hidden="true" />
              : <TaskStateDot state={change.taskState} decorative />}
        </span>
        <span className="min-w-0 wrap-anywhere">
          <span className="block text-ui text-foreground">{routine ? `${change.name} · ${change.summary}` : change.title}</span>
          <span className="block text-meta text-muted-foreground">{context}</span>
        </span>
    </>
  )

  return (
    <li className="flex min-w-0 items-center gap-1">
      {external ? <a href={external} target="_blank" rel="noreferrer" className={row}>{contents}</a>
        : <Link to={to} className={row}>{contents}</Link>}
      {subject && subjectUrl ? (
        <a href={subjectUrl} target="_blank" rel="noreferrer" aria-label={`Open ${subject.kind === 'pr' ? 'pull request' : 'issue'} ${subject.label}`} className={artifact}>
          {subject.label}
        </a>
      ) : null}
      {!routine && change.prUrl && change.prNumber ? (
        <a href={change.prUrl} target="_blank" rel="noreferrer" aria-label={`Open pull request #${change.prNumber}`} className={artifact}>
          #{change.prNumber}
        </a>
      ) : null}
    </li>
  )
}

export function WorkspaceBriefActivity({ workspaceId, phone = false }: { workspaceId: string; phone?: boolean }) {
  const [selection, markSeen] = useSeenAt(workspaceId)
  const [open, setOpen] = useState(false)
  const line = useRef<HTMLDivElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const today = useLocalDay()
  const since = selection?.since ?? today
  const brief = useBriefRuns(workspaceId, since, selection && {
    since,
    tasksSeenThrough: selection.tasksSeenThrough,
    seenFacts: selection.seenFacts.map(({ id }) => id),
  })
  const changes = brief.data?.changes ?? []
  const latest = changes[0]
  const counts = brief.data?.changeCounts
  const total = counts ? Object.values(counts).reduce((sum, n) => sum + n, 0) : 0
  const sinceLabel = selection ? `Since you looked at ${clock(new Date(selection.seenAt))}` : 'Today'
  const acknowledge = (inSheet: boolean) => {
    if (latest && brief.data) markSeen(brief.data)
    if (inSheet) heading.current?.focus()
    else line.current?.focus()
  }
  const seenButton = latest ? (
    <button type="button" className="min-h-8 rounded-sm text-meta text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring" onClick={() => acknowledge(false)} data-slot="ws-seen">Mark as seen</button>
  ) : null
  const empty = brief.isPending ? 'Checking for changes…' : 'Nothing new.'
  const loadError = brief.isError && !brief.data ? (
    <span role="alert">Changes did not load. <button type="button" className={link} onClick={() => void brief.refetch()}>Try again</button></span>
  ) : null

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <div ref={line} tabIndex={-1} className="flex min-h-8 flex-wrap items-baseline gap-x-2.5 gap-y-0.5 text-meta text-muted-foreground" data-slot="ws-changed">
        <span className="text-soft-foreground max-sm:basis-full">{sinceLabel}</span>
        {latest && counts ? (
          <>
            <SheetTrigger asChild>
              <button type="button" className={`${link} min-h-8 text-left text-foreground`} data-slot="ws-changes">{changesSentence(counts)}</button>
            </SheetTrigger>
            {seenButton}
          </>
        ) : loadError ?? <span role="status">{empty}</span>}
      </div>
      <SheetContent
        side={phone ? 'bottom' : 'right'}
        className={phone ? 'max-h-[85dvh] gap-0 rounded-t-2xl [&_[data-slot=sheet-header]]:shrink-0' : 'gap-0 sm:max-w-lg'}
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          heading.current?.focus()
        }}
        onCloseAutoFocus={(event) => {
          if (line.current?.querySelector('[data-slot="ws-changes"]')) return
          event.preventDefault()
          line.current?.focus()
        }}
      >
        <SheetHeader>
          <SheetTitle ref={heading} tabIndex={-1}>What changed</SheetTitle>
          <SheetDescription>{sinceLabel}</SheetDescription>
        </SheetHeader>
        <div className="min-h-0 overflow-y-auto px-3" data-slot="ws-change-list">
          {latest ? (
            <ul className="divide-y divide-border">
              {changes.map((change) => (
                <ChangeRow workspaceId={workspaceId} change={change} key={change.kind === 'routine'
                  ? JSON.stringify([change.routineId, change.runId])
                  : JSON.stringify([change.projectId, change.runId, change.taskState, change.prUrl ?? change.prNumber])} />
              ))}
            </ul>
          ) : <p className="px-2 py-2 text-ui text-muted-foreground" role="status">{loadError ?? empty}</p>}
          {total > changes.length ? <p className="px-2 py-2 text-meta text-muted-foreground">Showing the latest {changes.length} of {total} updates.</p> : null}
        </div>
        <div className="shrink-0 px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          {latest ? <Button type="button" variant="outline" size="sm" onClick={() => acknowledge(true)}>Mark as seen</Button> : null}
        </div>
      </SheetContent>
    </Sheet>
  )
}
