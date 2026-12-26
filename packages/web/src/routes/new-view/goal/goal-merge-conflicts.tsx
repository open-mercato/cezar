import { useQueryClient } from '@tanstack/react-query'
import { useContext, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import type { GithubMergeMethod, ManagerMessage, ManagerResolveConflicts } from '@open-mercato/cezar-api-client'

import { refreshManagerChat, resolveManagerConflicts } from '@/api/managers'
import { goalQueryKeys } from '@/api/goals'
import { refreshMergeCardState, useMergeCardState } from '@/api/queries'
import { useReferenceStatus } from '@/components/reference-status'
import { toast } from '@/components/ui/toaster'
import { goalTaskPath, newViewTaskPath } from '../paths'
import { GoalScopeContext } from './goal-panel'
import type { GoalTask } from './goal-data'

type MergeCard = Extract<ManagerMessage, { kind: 'action' }> & { action: Extract<Extract<ManagerMessage, { kind: 'action' }>['action'], { type: 'merge-pr' }> }

/**
 * Where a merge card stands on conflicts. `normal` and `resolved` merge; the others put Resolve
 * conflicts (or its progress) in the card's primary slot.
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

/**
 * Resolve conflicts from a merge card: start (or retry) the resolving task, and the "merge when
 * resolved" switch — remembered before a resolve starts, stored on the card during one.
 */
export function useResolveConflicts(decision: MergeCard, managerId: string) {
  const client = useQueryClient()
  const scope = useContext(GoalScopeContext)
  const [busy, setBusy] = useState(false)
  const resolve = decision.resolveConflicts
  const [checked, setChecked] = useState<boolean>()
  const autoMerge = checked ?? resolve?.mergeWhenResolved === true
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
  const start = (method: GithubMergeMethod | undefined) => call(
    // Always explicit: the server keeps the card's earlier choice when the field is absent.
    { mergeWhenResolved: autoMerge, ...(autoMerge && method ? { method } : {}) },
    (result) => (result.resolveConflicts.continued ? 'Sent to the PR’s task — resolving conflicts' : 'Started a task to resolve the conflicts'),
  )
  const setAutoMerge = (on: boolean, method: GithubMergeMethod | undefined, live: boolean) => {
    setChecked(on)
    // Before a resolve starts the switch is only remembered; during one the card stores it.
    if (live) void call({ optionsOnly: true, mergeWhenResolved: on, ...(on && method ? { method } : {}) })
  }
  return { busy, autoMerge, start, setAutoMerge }
}

export function resolveTaskPath(resolve: ManagerResolveConflicts, scope: { workspaceId: string; goalId: string } | null) {
  return scope ? goalTaskPath(scope.workspaceId, scope.goalId, resolve.projectId, resolve.runId) : newViewTaskPath(resolve.projectId, resolve.runId)
}

/** The resolving task, by its title when the goal knows it. */
export function ResolveTaskLink({ resolve, tasks, scope }: { resolve: ManagerResolveConflicts; tasks: readonly GoalTask[]; scope: { workspaceId: string; goalId: string } | null }) {
  const task = tasks.find((candidate) => candidate.projectId === resolve.projectId && candidate.runId === resolve.runId)
  return (
    <Link to={resolveTaskPath(resolve, scope)} data-slot="goal-merge-resolve-task" className="min-w-0 truncate text-muted-foreground underline underline-offset-2 hover:text-foreground">
      {task?.title ?? 'the task'} →
    </Link>
  )
}
