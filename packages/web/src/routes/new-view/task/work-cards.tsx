import { useQuery } from '@tanstack/react-query'
import { ChevronRightIcon, GitCompareArrowsIcon, GlobeIcon, PenToolIcon } from 'lucide-react'
import { useEffect, useRef, type ReactNode } from 'react'

import { getRunTerminalUrls } from '@/api/client'
import { queryKeys, useHealth, useRunChanges, useRunCommits, useRunGitStatus } from '@/api/queries'
import type { ApiRun } from '@open-mercato/cezar-api-client'
import { DiffStatLabel } from '@/components/diff-stat'
import { TaskStateDot } from '@/components/task-state-dot'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { closedStatusWord, statusChipLabel } from '@/routes/task-thread/run-header'

/** The app's address, and whether something is listening there (`running` is a TCP connect). */
export interface AppState {
  url: string | null
  running: boolean
}

/** The address one of the task's terminals printed, preferring one that answers (spec 2026-10-09 §7). */
export function useTaskApp(run: ApiRun): AppState {
  const terminal = useHealth().data?.capabilities?.terminal === true
  const urls = useQuery({
    queryKey: [...queryKeys.runs.detail(run.id), 'terminal-urls'],
    queryFn: () => getRunTerminalUrls(run.id),
    enabled: terminal && Boolean(run.worktreePath),
    retry: false,
    refetchInterval: 15_000,
  })
  const list = urls.data?.urls ?? []
  const live = list.find((entry) => entry.running === true)
  return { url: live?.url ?? list[0]?.url ?? null, running: live !== undefined }
}

/**
 * The task page's right panel (spec 2026-12-11-chat-first-task-view § 2): live cards for the
 * task's state, its changes and its app. A card opens its view beside the chat.
 */
export function WorkCards({
  run,
  app,
  onOpenChanges,
  onOpenApp,
  className,
  children,
}: {
  run: ApiRun
  app: AppState
  onOpenChanges: () => void
  onOpenApp: (url?: string) => void
  className?: string
  children?: ReactNode
}) {
  return (
    <aside data-slot="work-cards" aria-label="Work" className={cn('flex flex-col gap-2.5 overflow-y-auto p-3', className)}>
      <StatusCard run={run} />
      {run.worktreePath || run.diffStat ? <ChangesCard run={run} onOpen={onOpenChanges} /> : null}
      {run.worktreePath ? <AppCard app={app} onOpen={onOpenApp} /> : null}
      {children}
    </aside>
  )
}

const CARD = 'rounded-lg border border-border bg-card p-3 text-label'

function StatusCard({ run }: { run: ApiRun }) {
  const word = statusChipLabel(run) ?? closedStatusWord(run)
  const done = run.steps.filter((step) => step.status === 'done').length
  return (
    <section data-slot="work-card" data-card="status" className={CARD}>
      <div className="flex items-center gap-2">
        <TaskStateDot run={run} decorative />
        <span className="min-w-0 flex-1 truncate font-semibold text-foreground">{word ?? 'Idle'}</span>
        {run.steps.length > 1 ? (
          <span className="shrink-0 text-meta text-muted-foreground">step {Math.min(done + 1, run.steps.length)} of {run.steps.length}</span>
        ) : null}
      </div>
    </section>
  )
}

function ChangesCard({ run, onOpen }: { run: ApiRun; onOpen: () => void }) {
  const changes = useRunChanges(run.id)
  // The card reads the diff once, and again whenever the run's own ± moves (an agent turn wrote).
  const { refetch } = changes
  const seen = useRef(false)
  const stamp = `${run.diffStat?.adds ?? 0}/${run.diffStat?.dels ?? 0}/${run.diffStat?.files ?? 0}/${run.status}`
  useEffect(() => {
    if (!seen.current) {
      seen.current = true
      return
    }
    void refetch()
  }, [stamp, refetch])
  const commits = useRunCommits(run.worktreePath ? run.id : undefined)
  // The header's git button polls the same query; this only reads its cache.
  const status = useRunGitStatus(run.id, Boolean(run.worktreePath))
  const stat = changes.data?.stat ?? run.diffStat
  const top = [...(changes.data?.files ?? [])].sort((a, b) => b.adds + b.dels - (a.adds + a.dels)).slice(0, 3)
  const commitCount = commits.data?.commits.length
  const unpushed = status.data?.unpushed
  const pushed = commitCount === undefined || commitCount === 0 ? null : unpushed === 0 ? 'pushed' : unpushed === null ? 'not pushed' : unpushed !== undefined ? `${unpushed} not pushed` : null
  return (
    <button
      type="button"
      data-slot="work-card"
      data-card="changes"
      onClick={onOpen}
      className={cn(CARD, 'w-full text-left outline-none hover:border-ring/60 focus-visible:ring-[3px] focus-visible:ring-ring/50')}
    >
      <div className="flex items-center gap-2">
        <GitCompareArrowsIcon aria-hidden="true" className="size-3.5 text-muted-foreground" />
        <span className="flex-1 font-semibold text-foreground">Changes</span>
        {stat ? <DiffStatLabel stat={stat} /> : null}
        <ChevronRightIcon aria-hidden="true" className="size-3.5 text-muted-foreground" />
      </div>
      {top.length > 0 ? (
        <ul className="mt-2 space-y-0.5 font-mono text-meta text-muted-foreground">
          {top.map((file) => (
            <li key={file.path} className="flex gap-2">
              <span className="min-w-0 flex-1 truncate" title={file.path}>{file.path}</span>
              <span className="shrink-0 text-success">+{file.adds}</span>
              <span className="shrink-0 text-danger">−{file.dels}</span>
            </li>
          ))}
        </ul>
      ) : stat && stat.files === 0 ? (
        <p className="mt-2 text-meta text-muted-foreground">No changes yet</p>
      ) : null}
      {commitCount !== undefined && commitCount > 0 ? (
        <p data-slot="work-card-commits" className="mt-1.5 text-meta text-muted-foreground">
          {commitCount} {commitCount === 1 ? 'commit' : 'commits'}{pushed ? ` · ${pushed}` : ''}
        </p>
      ) : null}
    </button>
  )
}

function AppCard({ app, onOpen }: { app: AppState; onOpen: (url?: string) => void }) {
  return (
    <section data-slot="work-card" data-card="app" className={CARD}>
      <div className="flex items-center gap-2">
        <GlobeIcon aria-hidden="true" className="size-3.5 text-muted-foreground" />
        <span className="flex-1 font-semibold text-foreground">App</span>
        <span className={cn('inline-flex items-center gap-1.5 text-meta', app.running ? 'text-success' : 'text-muted-foreground')}>
          <span aria-hidden="true" className={cn('size-1.5 rounded-full', app.running ? 'bg-success' : 'bg-muted-foreground/50')} />
          {app.running ? 'running' : 'stopped'}
        </span>
      </div>
      {app.url ? <p className="mt-1.5 truncate font-mono text-meta text-muted-foreground" title={app.url}>{app.url}</p> : null}
      <div className="mt-2 flex gap-1.5">
        {app.running && app.url ? (
          <>
            <Button size="sm" variant="outline" data-action="app-open" onClick={() => onOpen(app.url ?? undefined)}>Open</Button>
            <Button size="sm" variant="outline" data-action="app-design" onClick={() => onOpen(app.url ?? undefined)}>
              <PenToolIcon aria-hidden="true" />
              Design
            </Button>
          </>
        ) : (
          <Button size="sm" variant="outline" data-action="app-run" onClick={() => onOpen()}>Run the app</Button>
        )}
      </div>
    </section>
  )
}
