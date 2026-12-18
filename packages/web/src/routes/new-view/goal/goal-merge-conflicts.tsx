import { useQueryClient } from '@tanstack/react-query'
import { ExternalLinkIcon } from 'lucide-react'
import { useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import type { GithubMergeMethod, ManagerMessage, ManagerResolveConflicts } from '@open-mercato/cezar-api-client'

import { refreshManagerChat, resolveManagerConflicts } from '@/api/managers'
import { goalQueryKeys } from '@/api/goals'
import { refreshMergeCardState, useMergeCardState } from '@/api/queries'
import { useReferenceStatus } from '@/components/reference-status'
import { Button } from '@/components/ui/button'
import { toast } from '@/components/ui/toaster'
import { cn } from '@/lib/utils'
import { MovedHeadWarning } from '@/routes/manager/manager-approval'
import { goalTaskPath, newViewTaskPath } from '../paths'
import { GoalScopeContext } from './goal-panel'
import type { GoalTask } from './goal-data'

type MergeCard = Extract<ManagerMessage, { kind: 'action' }> & { action: Extract<Extract<ManagerMessage, { kind: 'action' }>['action'], { type: 'merge-pr' }> }

/**
 * Where a merge card stands on conflicts (design: merge-card-resolve-conflicts, variant A).
 * `normal` and `resolved` keep the merge row; the others swap it for the conflict actions.
 */
export type ConflictPhase = 'normal' | 'conflict' | 'fork' | 'resolving' | 'resolved' | 'failed'

/** How often a card polls GitHub while its conflicts are being resolved. */
const RESOLVING_POLL_MS = 30_000

type LiveConflicts = { conflicting: boolean; mergeable: boolean; pushable: boolean | undefined; at?: number }

export function conflictPhase(resolve: ManagerResolveConflicts | undefined, live: LiveConflicts | undefined): ConflictPhase {
  if (resolve?.failed) return 'failed'
  if (resolve && !resolve.resolvedAt) return live?.mergeable ? 'resolved' : 'resolving'
  // The server's resolvedAt beats an older read; a conflict read after it means the base moved: ask again.
  const stale = resolve?.resolvedAt !== undefined && (live?.at === undefined || live.at < Date.parse(resolve.resolvedAt))
  if (live?.conflicting && !stale) return live.pushable === false ? 'fork' : 'conflict'
  return resolve?.resolvedAt ? 'resolved' : 'normal'
}

type MergeCardStateRead = { mergeable: 'mergeable' | 'conflicting' | 'unknown'; pushable?: boolean | undefined; at: number }
type ChipRead = { conflicting: boolean; at: number }

/**
 * The card's conflict read from its two GitHub reads: the card's own merge state and the PR chip's
 * polled status. The newer one decides (the chip on a tie), so the card never keeps a conflict the
 * chip has already seen clear, nor the other way round. Without an open, readable merge state there
 * is no base to name and nothing to resolve: no conflict, as before (#2922).
 */
export function liveConflicts(state: MergeCardStateRead | undefined, chip: ChipRead | undefined): LiveConflicts | undefined {
  if (!state) return undefined
  const chipNewer = chip !== undefined && chip.at >= state.at
  const conflicting = chipNewer ? chip.conflicting : state.mergeable === 'conflicting'
  // "Merges cleanly" stays the merge state's word: the chip cannot tell clean from still computing.
  const mergeable = !conflicting && state.mergeable === 'mergeable'
  return { conflicting, mergeable, pushable: state.pushable, at: chipNewer ? chip.at : state.at }
}

export function useConflictPhase(decision: MergeCard) {
  const client = useQueryClient()
  const { projectId, number } = decision.action
  const resolve = decision.resolveConflicts
  const resolving = Boolean(resolve && !resolve.resolvedAt && !resolve.failed)
  const query = useMergeCardState(projectId, number, resolving ? RESOLVING_POLL_MS : false)
  const { refetch } = query
  // The server just saw it resolve: read GitHub again rather than trust the cached conflict.
  useEffect(() => { if (resolve?.resolvedAt) void refetch() }, [resolve?.resolvedAt, refetch])
  // The chip beside the card: the same provider-backed, polled status the cockpit's chips read.
  const chip = useReferenceStatus('PR', number, projectId)
  const chipRead = chip.state === 'ready' && chip.status !== undefined && chip.at !== undefined ? { conflicting: chip.conflicting === true, at: chip.at } : undefined
  // When the chip's answer changes (a push to the base, checks moving on), re-read the merge state
  // past the server's caches so the base, methods and push access follow it too.
  const chipKey = chipRead ? `${chip.status}:${chipRead.conflicting}` : undefined
  const seenChip = useRef(chipKey)
  useEffect(() => {
    if (chipKey === undefined || chipKey === seenChip.current) return
    const first = seenChip.current === undefined
    seenChip.current = chipKey
    if (!first) void refreshMergeCardState(client, projectId, number)
  }, [chipKey, client, projectId, number])
  const state = query.data?.available && query.data.mergeState.state === 'open' ? query.data.mergeState : undefined
  const live = liveConflicts(state ? { mergeable: state.mergeable, pushable: state.pushable, at: query.dataUpdatedAt } : undefined, chipRead)
  return { phase: conflictPhase(resolve, live), base: state?.baseRef, defaultMethod: state?.defaultMethod ?? undefined, methods: state?.methods, statePending: query.isPending }
}

const METHOD_WORD: Record<GithubMergeMethod, string> = { squash: 'squash', merge: 'merge commit', rebase: 'rebase' }

function Note({ tone, children, slot }: { tone: 'conflict' | 'success' | 'danger' | 'muted'; children: ReactNode; slot: string }) {
  const glyph = tone === 'success' ? '✓' : tone === 'danger' ? '×' : tone === 'conflict' ? '!' : 'i'
  return (
    <p data-slot={slot} className={cn('flex items-start gap-2 text-ui', tone === 'danger' ? 'text-danger' : tone === 'muted' ? 'text-muted-foreground' : 'text-foreground')}>
      <span aria-hidden="true" className={cn(
        'mt-0.5 inline-grid size-4 shrink-0 place-items-center rounded-full border text-micro font-bold',
        tone === 'success' ? 'border-success/40 bg-success/10 text-success'
          : tone === 'danger' ? 'border-danger/40 bg-danger/10 text-danger'
            : tone === 'conflict' ? 'border-conflict/40 bg-conflict/10 text-conflict' : 'border-border text-soft-foreground',
      )}>{glyph}</span>
      <span className="min-w-0">{children}</span>
    </p>
  )
}

/** The green line above the normal merge row once a resolve made the PR mergeable again. */
export function ConflictsResolvedNote() {
  return <Note tone="success" slot="goal-merge-resolved">Conflicts resolved — the branch merges cleanly.</Note>
}

/**
 * The conflict states of a merge card: Resolve conflicts takes the primary slot, a calm working line
 * while a task resolves them, a red line with Try again when it could not, and a note for a fork.
 */
export function ConflictMergeActions({ decision, phase, base, method, managerId, tasks, prUrl, onReject, extra }: {
  decision: MergeCard
  phase: Exclude<ConflictPhase, 'normal'> | 'resolved-auto'
  base: string | undefined
  method: GithubMergeMethod | undefined
  managerId: string
  tasks: readonly GoalTask[]
  prUrl: string | undefined
  onReject: () => void
  /** The card's Skip, kept in the same row. */
  extra?: ReactNode
}) {
  const client = useQueryClient()
  const scope = useContext(GoalScopeContext)
  const [busy, setBusy] = useState(false)
  const resolve = decision.resolveConflicts
  const [checked, setChecked] = useState<boolean>()
  const autoMerge = checked ?? resolve?.mergeWhenResolved === true
  const baseName = base ? <b className="font-[600]">{base}</b> : 'its base'

  const refresh = () => Promise.allSettled([
    refreshManagerChat(client, managerId),
    scope ? client.invalidateQueries({ queryKey: goalQueryKeys.messages(managerId, scope.goalId), exact: true }) : undefined,
    // A new task joins the goal: its title names the working line's link.
    scope ? client.invalidateQueries({ queryKey: goalQueryKeys.detail(managerId, scope.goalId), exact: true }) : undefined,
    client.invalidateQueries({ queryKey: ['merge-card-state', decision.action.projectId, decision.action.number] }),
  ])
  const call = async (input: Parameters<typeof resolveManagerConflicts>[2], said?: (result: Awaited<ReturnType<typeof resolveManagerConflicts>>) => string) => {
    if (busy) return
    setBusy(true)
    try {
      const result = await resolveManagerConflicts(managerId, decision.id, input)
      if (said) toast(said(result))
      if (result.notice) toast(result.notice)
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), { tone: 'danger' })
      if (input.optionsOnly) setChecked(undefined)
    } finally {
      setBusy(false)
      void refresh()
    }
  }
  const start = () => call(
    // Always explicit: the server keeps the card's earlier choice when the field is absent.
    { mergeWhenResolved: autoMerge, ...(autoMerge && method ? { method } : {}) },
    (result) => (result.resolveConflicts.continued ? 'Sent to the PR’s task — resolving conflicts' : 'Started a task to resolve the conflicts'),
  )
  const toggle = (on: boolean) => {
    setChecked(on)
    // Before a resolve starts the box is only remembered; during one the card stores it.
    if (phase === 'resolving' || phase === 'resolved-auto') void call({ optionsOnly: true, mergeWhenResolved: on, ...(on && method ? { method } : {}) })
  }

  const taskLink = resolve ? <TaskLink resolve={resolve} tasks={tasks} scope={scope} /> : null
  const github = prUrl ? (
    <Button size="sm" variant="ghost" asChild className="max-md:w-full">
      <a href={prUrl} target="_blank" rel="noreferrer" data-slot="goal-merge-github"><ExternalLinkIcon aria-hidden="true" />Open on GitHub</a>
    </Button>
  ) : null
  const reject = <Button size="sm" variant="outline" disabled={busy} data-slot="goal-merge-reject" className="max-md:w-full" onClick={onReject}>Don’t merge</Button>
  const box = (
    <label data-slot="goal-merge-when-resolved" className="inline-flex cursor-pointer select-none items-center gap-2 text-ui text-muted-foreground">
      <input type="checkbox" className="size-3.5 accent-foreground" checked={autoMerge} disabled={busy} onChange={(event) => toggle(event.target.checked)} />
      <span>Merge when resolved{method ? <span className="text-soft-foreground max-md:hidden"> ({METHOD_WORD[method]})</span> : null}</span>
    </label>
  )
  const row = (children: ReactNode) => (
    <div className="flex min-w-0 flex-wrap items-center gap-2 max-md:flex-col max-md:items-stretch">{children}</div>
  )

  return (
    <div data-slot="goal-merge-conflicts" data-phase={phase} className="flex min-w-0 max-w-full flex-col gap-2.5">
      {phase === 'conflict' ? (
        <>
          <Note tone="conflict" slot="goal-merge-conflict-note">Conflicts with {baseName}.</Note>
          {row(<>
            <Button size="sm" disabled={busy} data-slot="goal-merge-resolve" className="max-md:w-full" onClick={() => void start()}>{busy ? 'Starting…' : 'Resolve conflicts'}</Button>
            {reject}{github}{extra}
          </>)}
          {box}
          <p data-slot="goal-merge-conflict-hint" className="text-meta text-soft-foreground">Approve and merge comes back once the branch merges cleanly.</p>
        </>
      ) : phase === 'resolving' ? (
        <>
          <p role="status" data-slot="goal-merge-resolving" className="flex flex-wrap items-center gap-x-2 text-ui">
            <span className="shimmer font-[550]">Resolving conflicts…</span>
            {taskLink ? <><span aria-hidden="true" className="text-soft-foreground">·</span>{taskLink}</> : null}
          </p>
          {box}
          {row(<>{reject}{github}{extra}</>)}
        </>
      ) : phase === 'resolved-auto' ? (
        <>
          <Note tone="success" slot="goal-merge-resolved">
            Conflicts resolved. {decision.status === 'running'
              ? <span className="shimmer">Merging on GitHub as you…</span>
              : <span className="text-muted-foreground">Merges as you once its checks pass.</span>}
          </Note>
          <MovedHeadWarning action={decision.action} className="text-label" />
          {box}
          {row(<>{reject}{github}{extra}</>)}
        </>
      ) : phase === 'failed' ? (
        <>
          <Note tone="danger" slot="goal-merge-resolve-failed">Couldn’t resolve: {resolve?.failed?.reason ?? 'the task stopped'}.</Note>
          {row(<>
            <Button size="sm" disabled={busy} data-slot="goal-merge-resolve-retry" className="max-md:w-full" onClick={() => void start()}>{busy ? 'Starting…' : 'Try again'}</Button>
            {resolve ? (
              <Button size="sm" variant="outline" asChild className="max-md:w-full">
                <Link to={taskPath(resolve, scope)} data-slot="goal-merge-resolve-task">Open the task</Link>
              </Button>
            ) : null}
            {reject}{extra}
          </>)}
          {box}
        </>
      ) : phase === 'fork' ? (
        <>
          <Note tone="muted" slot="goal-merge-fork-note">Conflicts with {baseName}. This PR comes from a fork cezar can’t push to — its author must resolve them.</Note>
          {row(<>{reject}{github}{extra}</>)}
        </>
      ) : null}
    </div>
  )
}

function taskPath(resolve: ManagerResolveConflicts, scope: { workspaceId: string; goalId: string } | null) {
  return scope ? goalTaskPath(scope.workspaceId, scope.goalId, resolve.projectId, resolve.runId) : newViewTaskPath(resolve.projectId, resolve.runId)
}

function TaskLink({ resolve, tasks, scope }: { resolve: ManagerResolveConflicts; tasks: readonly GoalTask[]; scope: { workspaceId: string; goalId: string } | null }) {
  const task = tasks.find((candidate) => candidate.projectId === resolve.projectId && candidate.runId === resolve.runId)
  return (
    <Link to={taskPath(resolve, scope)} data-slot="goal-merge-resolve-task" className="min-w-0 truncate text-muted-foreground underline underline-offset-2 hover:text-foreground">
      {task?.title ?? 'the task'} →
    </Link>
  )
}
