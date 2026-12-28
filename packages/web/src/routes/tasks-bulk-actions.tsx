import * as React from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ArchiveIcon, SquareIcon, Trash2Icon } from 'lucide-react'
import type { BulkRunsResponse, RunRecord } from '@open-mercato/cezar-api-client'
import { bulkRunAction, type BulkRunAction } from '@/api/client'
import { queryKeys, workspaceQueryKeys } from '@/api/queries'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { toast } from '@/components/ui/toaster'
import { ApiError } from '@/api/client'
import { answeredByCezar } from '@/api/connection-status'
import { isRunActive } from '@/lib/run-status'
import { runTitle } from '@/lib/task-groups'

/** What the bulk actions read of a task: a full record, or a cross-project index row with its project. */
export type BulkRun = Pick<RunRecord, 'id' | 'status' | 'title' | 'titleSummary' | 'titleOrigin'> & { projectId?: string | undefined }

/** Running or queued: the agent is at work or about to be. */
export function isLiveRun(run: Pick<RunRecord, 'status'>): boolean {
  return run.status === 'running' || run.status === 'queued'
}

/** What Stop acts on, and what bulk Archive or Delete stops first: the single Stop's own rule (`run-actions.ts`). */
export function isStoppableRun(run: Pick<RunRecord, 'status'>): boolean {
  return isRunActive(run.status)
}

/** A proxy's 502/503/504 answered the bulk call, so cezar may still have done the work (a slow batch outlives the gateway's timeout). */
export const GATEWAY_REASON = 'the connection timed out before cezar answered, so some of them may still have been done; the list is refreshing'

const plural = (n: number) => `${n} task${n === 1 ? '' : 's'}`

const verbs: Record<BulkRunAction, { label: string; done: string }> = {
  cancel: { label: 'Stop', done: 'Stopped' },
  archive: { label: 'Archive', done: 'Archived' },
  delete: { label: 'Delete', done: 'Deleted' },
}

/** The confirmation copy for one action over the selection; exported for tests. */
export function bulkConfirmation(action: BulkRunAction, runs: readonly BulkRun[]) {
  const live = runs.filter(isLiveRun).length
  const stoppable = runs.filter(isStoppableRun)
  const liveLine = stoppable.length > 0
    ? `${plural(stoppable.length)} running, queued or waiting will be stopped first.`
    : 'None of them is running, queued or waiting.'
  if (action === 'cancel') {
    const waiting = stoppable.length - live
    const skipped = runs.length - stoppable.length
    return {
      count: stoppable.length,
      title: `Stop ${plural(stoppable.length)}`,
      description: [
        `${live} running or queued${waiting > 0 ? `, ${waiting} waiting on you` : ''}.`,
        skipped > 0 ? `${plural(skipped)} not running will be skipped.` : '',
        'Stopping a task also stops the tasks it dispatched.',
      ].filter(Boolean).join(' '),
    }
  }
  if (action === 'archive') {
    return {
      count: runs.length,
      title: `Archive ${plural(runs.length)}`,
      description: `${liveLine} Archiving frees each task’s worktree (branch kept; Continue restores it).`,
    }
  }
  return {
    count: runs.length,
    title: `Delete ${plural(runs.length)}`,
    description: `${liveLine} Each task is removed with its worktree and branch. This cannot be undone.`,
  }
}

/** One toast for the batch; failures are listed with their reason and toned as danger. */
export function bulkResultMessage(action: BulkRunAction, response: BulkRunsResponse, runs: readonly BulkRun[]): { message: string; failed: boolean } {
  const titles = new Map(runs.map((run) => [run.id, runTitle(run)]))
  const ok = response.results.filter((r) => r.status === 'ok').length
  const skipped = response.results.filter((r) => r.status === 'skipped').length
  const failures = response.results.filter((r) => r.status === 'error')
  const parts = [`${verbs[action].done} ${plural(ok)}`]
  if (skipped > 0) parts.push(`${skipped} skipped`)
  // A gateway answered instead of cezar: the batch may have run, so say that once, not per task.
  const unanswered = failures.filter((f) => f.reason === GATEWAY_REASON)
  if (unanswered.length > 0) parts.push(`${unanswered.length} not confirmed: ${GATEWAY_REASON}`)
  const failed = failures.filter((f) => f.reason !== GATEWAY_REASON)
  if (failed.length > 0) parts.push(`${failed.length} failed: ${failed.map((f) => `${titles.get(f.id) ?? f.id}: ${f.reason ?? 'error'}`).join('; ')}`)
  return { message: `${parts.join(', ')}.`, failed: failures.length > 0 }
}

/** One bulk call per project; rows without a project go to the active one. A project whose call fails reports each of its tasks as failed. */
export async function bulkAcrossProjects(
  action: BulkRunAction,
  runs: readonly BulkRun[],
  send: typeof bulkRunAction = bulkRunAction,
): Promise<BulkRunsResponse> {
  const byProject = new Map<string | undefined, string[]>()
  for (const run of runs) byProject.set(run.projectId, [...(byProject.get(run.projectId) ?? []), run.id])
  const batches = [...byProject.values()]
  const settled = await Promise.allSettled([...byProject].map(([projectId, ids]) => send(action, ids, projectId)))
  return {
    results: settled.flatMap((outcome, position) => outcome.status === 'fulfilled'
      ? outcome.value.results
      : batches[position]!.map((id) => ({ id, status: 'error' as const, reason: outcome.reason instanceof ApiError && !answeredByCezar(outcome.reason.status) ? GATEWAY_REASON : outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason) }))),
  }
}

/** Stop / Archive / Delete over the selected tasks, each behind a confirmation (Tasks page only). */
export function TasksBulkActions({ selected, archived, disabled, onDone }: {
  /** Rows carrying `projectId` are sent to their own project's bulk route (the new view's Tasks spans them all). */
  selected: readonly BulkRun[]
  archived: boolean
  disabled: boolean
  onDone: () => void
}) {
  const queryClient = useQueryClient()
  const [pending, setPending] = React.useState<{ action: BulkRunAction; runs: readonly BulkRun[] }>()
  const mutation = useMutation({
    mutationFn: ({ action, runs }: { action: BulkRunAction; runs: readonly BulkRun[] }) => bulkAcrossProjects(action, runs),
    onSuccess: (response, { action, runs }) => {
      const { message, failed } = bulkResultMessage(action, response, runs)
      toast(message, failed ? { tone: 'danger' } : {})
    },
    onError: (error: Error) => toast(error.message, { tone: 'danger' }),
    onSettled: () => {
      setPending(undefined)
      onDone()
      void queryClient.invalidateQueries({ queryKey: queryKeys.runs.all })
      void queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.runsIndex })
    },
  })
  const confirmation = pending ? bulkConfirmation(pending.action, pending.runs) : undefined
  const stoppable = selected.filter(isStoppableRun).length
  const open = (action: BulkRunAction) => setPending({ action, runs: [...selected] })
  const busy = disabled || mutation.isPending

  return <>
    <Button type="button" size="sm" variant="outline" data-slot="bulk-stop" disabled={busy || stoppable === 0} onClick={() => open('cancel')}>
      <SquareIcon className="size-3.5" aria-hidden="true" />Stop ({stoppable})
    </Button>
    {archived ? null : <Button type="button" size="sm" variant="outline" data-slot="bulk-archive" disabled={busy} onClick={() => open('archive')}>
      <ArchiveIcon className="size-3.5" aria-hidden="true" />Archive ({selected.length})
    </Button>}
    <Button type="button" size="sm" variant="outline" data-slot="bulk-delete" disabled={busy} onClick={() => open('delete')}
      className="text-danger">
      <Trash2Icon className="size-3.5" aria-hidden="true" />Delete ({selected.length})
    </Button>
    <Dialog open={pending !== undefined} onOpenChange={(next) => { if (!next && !mutation.isPending) setPending(undefined) }}>
      <DialogContent data-slot="bulk-confirm">
        <DialogHeader>
          <DialogTitle>{confirmation?.title}</DialogTitle>
          <DialogDescription>{confirmation?.description}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={mutation.isPending} onClick={() => setPending(undefined)}>Cancel</Button>
          <Button type="button" variant={pending?.action === 'delete' ? 'destructive' : 'primary'}
            disabled={mutation.isPending || !confirmation || confirmation.count === 0}
            onClick={() => pending && mutation.mutate(pending)}>
            {mutation.isPending ? 'Working…' : confirmation?.title}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </>
}
