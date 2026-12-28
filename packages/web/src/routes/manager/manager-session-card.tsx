import { ChevronRightIcon } from 'lucide-react'
import { Link } from 'react-router'

import { useProjects } from '@/api/queries'
import { DiffStatLabel } from '@/components/diff-stat'
import { StatusDot } from '@/components/status-dot'
import { Skeleton } from '@/components/ui/skeleton'
import { deriveAttention } from '@/lib/attention'
import { shortAge } from '@/lib/format'
import type { ManagerOrigin } from '@/lib/managers'
import { runTitle } from '@/lib/task-groups'
import { useNow } from '@/lib/use-now'
import type { RunRecord } from '@open-mercato/cezar-api-client'

import { useReferenceRows } from './reference-rows'

/** The chip inside a sentence names the task; its card follows the block. */
export function TaskChipLabel({ projectId, runId }: { projectId: string; runId: string }) {
  const index = useReferenceRows([{ projectId, runId }])
  const run = index.runs?.find((entry) => entry.projectId === projectId && entry.id === runId)
  if (index.isPending) {
    return (
      <span className="max-w-56 truncate">
        <span className="sr-only">Loading task</span>
        {/* A <span>, not the <div> Skeleton: the chip sits inside a markdown <p>. */}
        <span data-slot="skeleton" aria-hidden="true" className="inline-block h-3 w-24 rounded-md bg-foreground/8 align-middle motion-safe:animate-pulse" />
      </span>
    )
  }
  return <span className="max-w-56 truncate">{run ? runTitle(run as unknown as RunRecord) : `task ${runId.slice(0, 8)}`}</span>
}

export function taskPath(projectId: string, runId: string): string {
  return `/p/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(runId)}`
}

/** A `[[task:…]]`: title, live status and +/− from the runs index, a way into that task's thread.
 *  `origin` is the chat's own manager, so it only rides the link back — naming it above every
 *  card repeated the header. */
export function SessionCard({
  projectId,
  runId,
  origin,
}: {
  projectId: string
  runId: string
  origin?: ManagerOrigin | undefined
}) {
  const index = useReferenceRows([{ projectId, runId }])
  const run = index.runs?.find((entry) => entry.projectId === projectId && entry.id === runId)
  const stat = run?.diffStat
  const attention = run ? deriveAttention(run as unknown as RunRecord) : undefined
  const project = useProjects().data?.projects.find((entry) => entry.id === projectId)?.name
  const now = useNow(30_000)
  // "project · step · age" (design, Proposal 10): the where and the when beside the status.
  const where = [project, run ? shortAge(run.lastActivityAt, now) : ''].filter(Boolean).join(' · ')
  return (
    <div className="my-3">
      <Link
        to={taskPath(projectId, runId)}
        state={origin ? { manager: origin } : undefined}
        data-slot="session-card"
        data-run={runId}
        className="flex w-full max-w-sm items-center gap-3 rounded-xl border border-border bg-card px-4 py-3 outline-none transition-colors hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50"
      >
        {/* Two lines while the index loads, as the loaded card has: its growth shifted a pinned
            transcript on every cold deep link (CLS 0.5 on a phone). */}
        {index.isPending ? (
          <span data-slot="session-card-loading" className="min-w-0 flex-1">
            <span className="sr-only">Loading task</span>
            <span className="block text-sm"><Skeleton className="inline-block h-3.5 w-36 align-middle" /></span>
            <span className="mt-0.5 flex min-h-4 items-center">
              {/* A line of `text-meta`, as the status is: a bare block would sit half a pixel short. */}
              <span className="text-meta"><Skeleton className="inline-block h-3 w-20 align-middle" /></span>
            </span>
          </span>
        ) : (
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-semibold">
              {run ? runTitle(run as unknown as RunRecord) : `Task ${runId.slice(0, 8)}`}
            </span>
            {attention || stat || where ? (
              <span className="mt-0.5 flex min-h-4 items-center gap-2">
                {attention ? (
                  <span className="flex items-center gap-1.5 text-meta text-muted-foreground">
                    <StatusDot tone={attention.tone} pulse={attention.pulse} />
                    {attention.label}
                  </span>
                ) : null}
                {where ? <span data-slot="session-card-where" className="truncate text-meta text-muted-foreground">{where}</span> : null}
                {stat ? <DiffStatLabel stat={stat} /> : null}
              </span>
            ) : null}
          </span>
        )}
        <ChevronRightIcon aria-hidden="true" className="size-5 shrink-0" />
      </Link>
    </div>
  )
}
