import { useState } from 'react'

import { useGoalBranchSessions, type BranchSessionEntry } from '@/api/goals'
import { ReferenceChip } from '@/components/reference-chip'
import { Button } from '@/components/ui/button'
import { compactTokens, formatDuration, shortAge } from '@/lib/format'
import { formatCost } from '@/lib/tasks-table'
import { useNow } from '@/lib/use-now'
import { cn } from '@/lib/utils'

import { useActivityFeeds, type TaskActivityStore } from '../goal/goal-working-line'

const ROLE_LABEL: Record<BranchSessionEntry['role'], string> = {
  main: 'Main',
  review: 'Review',
  fix: 'Fix',
  child: 'Child',
}

const STATE_LABEL: Record<BranchSessionEntry['state'], string> = {
  running: 'Running',
  waiting: 'Waiting',
  done: 'Done',
  failed: 'Failed',
  idle: 'Idle',
}

function formatClock(iso: string | undefined): string {
  if (!iso) return '—'
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return '—'
  const date = new Date(ms)
  const now = new Date()
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  if (sameDay) {
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })
  }
  return date.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' ' +
    date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })
}

export function sessionActiveMs(session: Pick<BranchSessionEntry, 'activeMs' | 'state' | 'runningSince'>, now: number): number {
  if (session.state !== 'running' || !session.runningSince) return session.activeMs
  const start = Date.parse(session.runningSince)
  if (!Number.isFinite(start)) return session.activeMs
  return session.activeMs + Math.max(0, now - start)
}

function cacheTotalOf(input: { cacheReadTokens?: number | undefined; cacheCreationTokens?: number | undefined }): number | undefined {
  if (input.cacheReadTokens === undefined && input.cacheCreationTokens === undefined) return undefined
  return (input.cacheReadTokens ?? 0) + (input.cacheCreationTokens ?? 0)
}

function cacheDetailOf(input: { cacheReadTokens?: number | undefined; cacheCreationTokens?: number | undefined }): string | undefined {
  if (input.cacheReadTokens === undefined && input.cacheCreationTokens === undefined) return undefined
  const parts: string[] = []
  if (input.cacheReadTokens !== undefined) parts.push(`${compactTokens(input.cacheReadTokens)} read`)
  if (input.cacheCreationTokens !== undefined) parts.push(`${compactTokens(input.cacheCreationTokens)} write`)
  return parts.join(' · ')
}

/**
 * Branch Sessions tab (Variant A — Quiet ledger): per-session state, active time, token/cache/cost
 * totals, and live 1–2 line activity for running sessions. No composer and no message thread; any
 * reaction jumps to the goal's chat via `Ask`.
 */
export function BranchSessionsView({
  workspaceId,
  goalId,
  projectId,
  runId,
  fallbackBranch,
  activityFeeds: activityStore,
  onAskSession,
}: {
  workspaceId: string
  goalId: string
  projectId: string
  runId: string
  fallbackBranch?: string | undefined
  activityFeeds?: TaskActivityStore | undefined
  onAskSession?: ((session: { projectId: string; runId: string; title: string }) => void) | undefined
}) {
  const query = useGoalBranchSessions(workspaceId, goalId, projectId, runId)
  const activityFeeds = useActivityFeeds(activityStore)
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  const data = query.data
  const sessions = data?.sessions ?? []
  const hasRunning = sessions.some((session) => session.state === 'running')
  const now = useNow(1_000, hasRunning)

  const toggle = (key: string) => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  if (query.isPending && !data) {
    return (
      <div data-slot="branch-sessions-loading" className="px-4 py-6 text-meta text-muted-foreground md:px-6">
        Loading sessions…
      </div>
    )
  }

  if (query.isError && !data) {
    return (
      <div data-slot="branch-sessions-error" className="flex items-center gap-3 px-4 py-6 text-meta text-danger md:px-6">
        <span>Could not load sessions.</span>
        <Button type="button" variant="outline" size="sm" onClick={() => void query.refetch()}>
          Retry
        </Button>
      </div>
    )
  }

  const branchName = data?.branch ?? fallbackBranch
  const totalActiveMs = sessions.reduce((sum, session) => sum + sessionActiveMs(session, now), 0)
  const totalCache = data ? cacheTotalOf(data.totals) : undefined

  return (
    <div data-slot="branch-sessions" className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-4 md:px-6">
      <div data-slot="branch-sessions-totals" className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-lg border border-border bg-card/60 px-3.5 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          {branchName ? (
            <span className="truncate rounded border border-border bg-background px-2 py-0.5 font-mono text-meta text-foreground">
              {branchName}
            </span>
          ) : null}
          {data?.prNumber ? (
            <ReferenceChip
              reference={{ kind: 'PR', number: data.prNumber, ...(data.prUrl ? { url: data.prUrl } : {}) }}
              projectId={projectId}
              taskTitle={branchName ?? `PR #${data.prNumber}`}
              {...(data.prStatus ? { status: data.prStatus } : {})}
              compact
              className="bg-background text-label"
            />
          ) : null}
          <span className="text-meta text-muted-foreground">
            {sessions.length} {sessions.length === 1 ? 'session' : 'sessions'}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-meta text-muted-foreground tabular-nums">
          {sessions.length > 0 ? (
            <span data-slot="branch-sessions-total-time">
              Time <strong className="font-mono font-semibold text-foreground">{formatDuration(totalActiveMs)}</strong>
            </span>
          ) : null}
          {data?.totals.inputTokens !== undefined ? (
            <span>
              In <strong className="font-mono font-semibold text-foreground">{compactTokens(data.totals.inputTokens)}</strong>
            </span>
          ) : null}
          {data?.totals.outputTokens !== undefined ? (
            <span>
              Out <strong className="font-mono font-semibold text-foreground">{compactTokens(data.totals.outputTokens)}</strong>
            </span>
          ) : null}
          {totalCache !== undefined ? (
            <span title={cacheDetailOf(data!.totals)}>
              Cache <strong className="font-mono font-semibold text-foreground">{compactTokens(totalCache)}</strong>
            </span>
          ) : null}
          {data?.totals.costUsd !== undefined ? (
            <span>
              Total <strong className="font-mono font-semibold text-foreground">{formatCost(data.totals.costUsd)}</strong>
            </span>
          ) : null}
        </div>
      </div>

      {sessions.length === 0 ? (
        <div data-slot="branch-sessions-empty" className="flex flex-col items-center gap-2.5 rounded-lg border border-dashed border-border px-5 py-10 text-center">
          <p className="text-ui font-medium text-foreground">No agent sessions on this branch yet</p>
          <p className="max-w-sm text-meta text-muted-foreground">
            Sessions started for this branch — main runs, reviews, fixes and dispatched children — appear here with their state, active time and token usage.
          </p>
          {onAskSession ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-slot="branch-session-ask"
              onClick={() => onAskSession({ projectId, runId, title: branchName ?? 'this branch' })}
            >
              Ask
            </Button>
          ) : null}
        </div>
      ) : (
        <div data-slot="branch-sessions-ledger" className="divide-y divide-border/70 overflow-hidden rounded-lg border border-border bg-card/40">
          {sessions.map((session) => {
            const key = `${session.projectId}/${session.runId}`
            const isOpen = expanded.has(key)
            const isRunning = session.state === 'running'
            const liveActivity = isRunning
              ? activityFeeds?.[key]?.recent.at(-1)?.text ?? session.currentActivity
              : undefined
            const activeMs = sessionActiveMs(session, now)
            const sessionCache = cacheTotalOf(session)
            const engineParts = [session.runner, session.model].filter(Boolean).join(' · ')
            const runsTag = session.runs > 1 ? ` (${session.runs} runs)` : ''
            const tokParts = [
              session.inputTokens !== undefined ? `${compactTokens(session.inputTokens)} in` : '',
              session.outputTokens !== undefined ? `${compactTokens(session.outputTokens)} out` : '',
            ].filter(Boolean)

            return (
              <div
                key={key}
                data-slot="branch-session-row"
                data-state={session.state}
                data-role={session.role}
                className={cn(session.parentRunId && 'bg-muted/15 pl-4 md:pl-6')}
              >
                <div
                  role="button"
                  tabIndex={0}
                  aria-expanded={isOpen}
                  onClick={() => toggle(key)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      toggle(key)
                    }
                  }}
                  className="flex cursor-pointer flex-col gap-2 px-3.5 py-2.5 outline-none hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring/50 md:flex-row md:items-start md:gap-3"
                >
                  <div className="flex min-w-0 flex-1 items-start gap-2.5">
                    <span
                      aria-label={STATE_LABEL[session.state]}
                      title={STATE_LABEL[session.state]}
                      className={cn(
                        'mt-1.5 size-2 shrink-0 rounded-full',
                        session.state === 'running' && 'bg-success motion-safe:animate-pulse',
                        session.state === 'waiting' && 'bg-warning',
                        session.state === 'failed' && 'bg-danger',
                        session.state === 'idle' && 'border border-muted-foreground/60 bg-transparent',
                        session.state === 'done' && 'bg-muted-foreground/50',
                      )}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="rounded border border-border px-1.5 py-px text-[11px] text-muted-foreground">
                          {ROLE_LABEL[session.role]}
                        </span>
                        <span
                          data-slot="branch-session-title"
                          className={cn(
                            'min-w-0 truncate text-label font-medium text-foreground',
                            isRunning && 'shimmer working-shimmer',
                          )}
                        >
                          {session.title}
                        </span>
                        {session.state === 'waiting' ? (
                          <span data-slot="branch-session-state" className="rounded-full bg-warning/15 px-2 py-px text-[11px] font-medium text-warning">
                            Waiting
                          </span>
                        ) : session.state === 'failed' ? (
                          <span data-slot="branch-session-state" className="rounded-full bg-danger/15 px-2 py-px text-[11px] font-medium text-danger">
                            Failed
                          </span>
                        ) : session.state === 'idle' ? (
                          <span data-slot="branch-session-state" className="rounded-full bg-muted px-2 py-px text-[11px] font-medium text-muted-foreground">
                            Idle
                          </span>
                        ) : null}
                      </div>

                      <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-meta text-muted-foreground">
                        {engineParts ? <span className="font-mono">{engineParts}</span> : null}
                        {session.account ? (
                          <>
                            {engineParts ? <span>·</span> : null}
                            <span>{session.account}</span>
                          </>
                        ) : null}
                        {(engineParts || session.account) ? <span>·</span> : null}
                        <span data-slot="branch-session-timing" className="font-mono tabular-nums">
                          {formatDuration(activeMs)} active{runsTag}
                        </span>
                        <span>·</span>
                        <span>
                          {isRunning && session.startedAt
                            ? `started ${formatClock(session.startedAt)}`
                            : shortAge(session.lastActivityAt)}
                        </span>
                      </div>

                      {liveActivity ? (
                        <p
                          data-slot="branch-session-activity"
                          className="mt-1.5 line-clamp-2 border-l-2 border-border pl-2.5 text-meta text-muted-foreground"
                        >
                          {liveActivity}
                        </p>
                      ) : null}

                      {session.error ? (
                        <p
                          data-slot="branch-session-error"
                          className="mt-1.5 line-clamp-2 border-l-2 border-danger/50 pl-2.5 text-meta text-danger"
                        >
                          {session.error}
                        </p>
                      ) : null}
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center justify-between gap-2 pl-4 md:flex-col md:items-end md:pl-0">
                    {(tokParts.length > 0 || session.costUsd !== undefined) ? (
                      <div data-slot="branch-session-usage" className="font-mono text-meta tabular-nums text-muted-foreground">
                        {tokParts.join(' · ')}
                        {tokParts.length > 0 && session.costUsd !== undefined ? ' · ' : ''}
                        {session.costUsd !== undefined ? (
                          <span className="font-medium text-foreground">{formatCost(session.costUsd)}</span>
                        ) : null}
                      </div>
                    ) : null}
                    {onAskSession ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        data-slot="branch-session-ask"
                        className="h-7 px-2.5 text-meta"
                        onClick={(event) => {
                          event.stopPropagation()
                          onAskSession({ projectId: session.projectId, runId: session.runId, title: session.title })
                        }}
                      >
                        Ask
                      </Button>
                    ) : null}
                  </div>
                </div>

                {isOpen ? (
                  <div data-slot="branch-session-detail" className="flex flex-col gap-1.5 px-3.5 pb-3 pl-8 text-meta text-muted-foreground">
                    <div className="flex flex-wrap gap-x-4 gap-y-1">
                      <span>
                        Started <strong className="font-mono font-medium text-foreground">{formatClock(session.startedAt)}</strong>
                      </span>
                      <span>
                        {session.lastFinishedAt ? 'Last finished' : 'Status'}{' '}
                        <strong className="font-mono font-medium text-foreground">
                          {session.lastFinishedAt ? formatClock(session.lastFinishedAt) : 'Active now'}
                        </strong>
                      </span>
                      <span>
                        Active time{' '}
                        <strong className="font-mono font-medium text-foreground">
                          {formatDuration(activeMs)}
                        </strong>
                        {session.runs > 1 ? ` (${session.runs} runs)` : ''}
                      </span>
                      {sessionCache !== undefined ? (
                        <span title={cacheDetailOf(session)}>
                          Cache <strong className="font-mono font-medium text-foreground">{compactTokens(sessionCache)}</strong>
                        </span>
                      ) : null}
                    </div>
                    {session.note ? <p className="text-meta text-muted-foreground">{session.note}</p> : null}
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
