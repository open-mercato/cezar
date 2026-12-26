import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { reclaimWorktrees, removeRunWorktree, startLifecycleRemoval } from '@/api/client'
import { queryKeys, useWorktrees, useConfig } from '@/api/queries'
import { lifecycleQueryKeys, useWorktreeLifecycles } from '@/api/worktree-lifecycle'
import { LifecycleOperationCard } from '@/components/worktree-lifecycle-operation'
import type { WorktreeLifecycleSummary, WorktreeInfo } from '@open-mercato/cezar-api-client'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button, buttonVariants } from '@/components/ui/button'
import { IconTooltip } from '@/components/ui/icon-tooltip'
import { toast } from '@/components/ui/toaster'
import { LoadingState, RowsSkeleton } from '@/components/loading-state'
import { StatusDot } from '@/components/status-dot'
import { deriveAttention } from '@/lib/attention'
import { formatMem } from '@/lib/tasks-table'
import { shortAge } from '@/lib/format'
import { randomUUID } from '../../lib/uuid'

/** What the confirm dialog is about — a bulk reclaim, or one row's delete. */
type Confirming = { kind: 'reclaim' } | { kind: 'delete'; runId: string; title: string } | { kind: 'orphan'; worktreeId: string; title: string } | null

/**
 * Project settings → Worktrees: the management panel (#483). Lists every task
 * worktree materialized on disk with its size, last activity and retention state; a
 * per-row Delete (reclaims the directory AND branch, the spec-006 route), a
 * footer with the total disk used and the keep-limit, and a "Reclaim now" button
 * that runs the count-based enforcer immediately. Both destructive actions
 * confirm through the design-system AlertDialog (native confirm() is banned).
 * Live-updates through the global event stream (queryKeys.worktrees).
 */
export function WorktreesPanel() {
  const worktrees = useWorktrees()
  const lifecycle = useWorktreeLifecycles()
  const config = useConfig()
  const [selectedOperation, setSelectedOperation] = useState<{id: string; title: string} | null>(null)
  const managed = lifecycle.data?.worktrees ?? []
  const configured = !!config.data?.worktreeLifecycle && (config.data.worktreeLifecycle.afterCreate.length > 0 || config.data.worktreeLifecycle.beforeRemove.length > 0)
  const queryClient = useQueryClient()
  const [confirming, setConfirming] = useState<Confirming>(null)
  const refresh = async () => {
    await Promise.all([queryClient.invalidateQueries({ queryKey: queryKeys.worktrees }), queryClient.invalidateQueries({ queryKey: lifecycleQueryKeys.all() })])
  }

  const reclaim = useMutation({
    mutationFn: () => reclaimWorktrees(),
    onSuccess: (result) => {
      void refresh()
      toast(
        result.reclaimed.length === 0
          ? configured || managed.some(item => item.operation || item.autoCleanupSuppressed)
            ? 'No worktrees reclaimed yet. Pending cleanup or retained worktrees may keep usage above the limit.'
            : 'Nothing to reclaim — all worktrees are within the keep-limit and idle age'
          : `Reclaimed ${result.reclaimed.length} worktree${result.reclaimed.length === 1 ? '' : 's'} (branch kept)`,
      )
    },
    onError: (error: Error) => toast(error.message, { tone: 'danger' }),
  })

  const remove = useMutation({
    mutationFn: async (runId: string) => configured || managed.some(item => item.runId === runId)
      ? startLifecycleRemoval({ requestId: randomUUID(), runId, intent: 'remove-worktree' })
      : removeRunWorktree(runId),
    onSuccess: (result, runId) => {
      void refresh()
      if ('operation' in result) {
        setSelectedOperation({id: result.operation.id, title: worktrees.data?.worktrees.find(item => item.runId === runId)?.title ?? runId})
        toast('Cleanup requested. The worktree remains until cleanup and removal complete.')
      } else toast('Worktree removed')
    },
    onError: (error: Error) => toast(error.message, { tone: 'danger' }),
  })

  const removeOrphan = useMutation({
    mutationFn: (worktreeId: string) => startLifecycleRemoval({ requestId: randomUUID(), worktreeId, intent: 'orphan' }),
    onSuccess: result => { setSelectedOperation({id: result.operation.id, title: 'Orphan worktree'}); void refresh(); toast('Orphan cleanup requested. Review its progress below.') },
    onError: (error: Error) => toast(error.message, { tone: 'danger' }),
  })

  if (worktrees.isPending) {
    return (
      <LoadingState label="Loading worktrees…" data-slot="worktrees-loading">
        <RowsSkeleton rows={3} />
      </LoadingState>
    )
  }
  if (worktrees.isError) {
    return (
      <p data-slot="worktrees-error" className="text-ui text-danger">
        Worktrees did not load: {worktrees.error.message}
      </p>
    )
  }

  const { worktrees: rows, totalBytes, keep } = worktrees.data
  // Older servers answer without `idleDays`; treat that as off rather than inventing a limit.
  const idleDays = worktrees.data.idleDays ?? 0
  const busy = reclaim.isPending || remove.isPending || removeOrphan.isPending

  const runConfirmed = () => {
    if (confirming?.kind === 'reclaim') reclaim.mutate()
    else if (confirming?.kind === 'delete') remove.mutate(confirming.runId)
    else if (confirming?.kind === 'orphan') removeOrphan.mutate(confirming.worktreeId)
    setConfirming(null)
  }

  return (
    <div data-slot="worktrees-panel" className="flex flex-col gap-3">
      {rows.length === 0 ? (
        <p data-slot="worktrees-empty" className="text-ui text-muted-foreground">
          No task worktrees on disk.
        </p>
      ) : (
        <div className="overflow-x-auto rounded-md border border-border">
          <table className="w-full border-collapse text-ui">
            <caption className="sr-only">Task worktrees currently materialized on disk</caption>
            <thead>
              <tr className="border-b border-border text-left text-label text-soft-foreground">
                <th scope="col" className="px-3 py-2 font-medium">Task</th>
                <th scope="col" className="px-3 py-2 font-medium">Status</th>
                <th scope="col" className="px-3 py-2 font-medium">Size</th>
                <th scope="col" className="px-3 py-2 font-medium">Last activity</th>
                <th scope="col" className="px-3 py-2 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((w) => (
                <WorktreeRow
                  key={w.runId}
                  worktree={w}
                  lifecycle={managed.find(item => item.runId === w.runId)}
                  disabled={busy || !!managed.find(item => item.runId === w.runId)?.operation}
                  onDelete={() => setConfirming({ kind: 'delete', runId: w.runId, title: w.title })}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <p data-slot="worktrees-footer" className="text-label text-muted-foreground">
          {rows.length} worktree{rows.length === 1 ? '' : 's'}
          {totalBytes !== null ? ` · ${formatMem(totalBytes) || '0 kB'} on disk` : ' · size unavailable'}
          {' · '}
          {keep === 0 ? 'keeping all (unlimited)' : `keeping the last ${keep}`}
          {' · '}
          {idleDays === 0 ? 'no idle age limit' : `idle trees reclaimed after ${idleDays} day${idleDays === 1 ? '' : 's'}`}
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-action="worktrees-reclaim-now"
          disabled={busy}
          onClick={() => setConfirming({ kind: 'reclaim' })}
        >
          Reclaim now
        </Button>
      </div>

      {lifecycle.isError && <p className="text-label text-danger" role="alert">Lifecycle state could not be loaded: {lifecycle.error.message}</p>}
      {managed.filter(item => item.operation || item.autoCleanupSuppressed || item.needsAttention || !item.task).map(item => <section key={item.worktreeId} className="min-w-0 rounded-md border border-border p-3" data-slot="lifecycle-worktree-row">
        <h3 className="text-ui font-medium">{item.task?.title ?? `Orphan worktree ${item.runId.slice(0, 8)}`}</h3>
        <p className="break-all font-mono text-meta text-muted-foreground">{item.worktreePath}</p>
        {item.error && <p className="mt-1 text-label text-danger">{item.error}</p>}
        {item.needsAttention && <p className="mt-1 text-label text-danger">{item.operation?.phase === 'setup' ? 'Setup needs attention' : 'Cleanup needs attention'} — worktree retained.</p>}
        {item.autoCleanupSuppressed && <p className="mt-1 text-label text-muted-foreground">Automatic cleanup is suppressed for this generation because it was kept or cancelled. Explicit removal is still available.</p>}
        {item.operation ? <div id={`lifecycle-operation-${item.operation.id}`} className="mt-3 scroll-mt-4"><LifecycleOperationCard operationId={item.operation.id} worktreePath={item.worktreePath} taskTitle={item.task?.title} /></div>
          : !item.task && !item.error && item.onDisk ? <Button className="mt-2" type="button" variant="outline" size="sm" disabled={busy} onClick={() => setConfirming({kind: 'orphan', worktreeId: item.worktreeId, title: item.worktreePath})}>Remove orphan worktree</Button> : null}
      </section>)}
      {selectedOperation && !managed.some(item => item.operation?.id === selectedOperation.id) && <div id={`lifecycle-operation-${selectedOperation.id}`}><LifecycleOperationCard operationId={selectedOperation.id} taskTitle={selectedOperation.title} /></div>}

      <AlertDialog open={confirming !== null} onOpenChange={(open) => !open && setConfirming(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirming?.kind === 'delete' || confirming?.kind === 'orphan' ? 'Delete this worktree?' : 'Reclaim old worktrees?'}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirming?.kind === 'delete' || confirming?.kind === 'orphan' ? (
                <>
                  This deletes the worktree directory and its branch — local-only work is gone and this
                  cannot be undone. Configured cleanup scripts run first; failures retain the directory for your recovery choice.
                  <span className="mt-1 block break-all font-medium text-foreground">
                    {confirming.title}
                  </span>
                </>
              ) : (
                'Finished worktrees beyond the keep-limit, and trees idle past the age limit (in review and waiting included), are reclaimed now — directory only. Their branches are kept and Continue restores a tree, so the work stays recoverable.'
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction
              data-action="worktrees-confirm"
              className={confirming?.kind === 'delete' || confirming?.kind === 'orphan' ? buttonVariants({ variant: 'destructive' }) : undefined}
              onClick={runConfirmed}
            >
              {confirming?.kind === 'delete' || confirming?.kind === 'orphan' ? 'Delete' : 'Reclaim now'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

function WorktreeRow({
  worktree,
  lifecycle,
  disabled,
  onDelete,
}: {
  worktree: WorktreeInfo
  lifecycle?: WorktreeLifecycleSummary
  disabled: boolean
  onDelete: () => void
}) {
  // One status grammar for every surface: the dot's tone comes from the attention model, and a
  // finished worktree stays plain text (calm when done).
  const attention = deriveAttention({ status: worktree.status })
  const calm = attention.bucket === 'none'
  const lastActivity = shortAge(worktree.lastActivityAt ?? worktree.finishedAt ?? undefined)
  const deleteButton = (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      data-action="worktree-delete"
      aria-label={`Delete the worktree for ${worktree.title}`}
      disabled={disabled || !!worktree.inUse}
      onClick={onDelete}
    >
      Delete
    </Button>
  )
  return (
    <tr data-slot="worktree-row" data-run={worktree.runId} className="border-b border-border last:border-0">
      <th scope="row" className="max-w-[220px] px-3 py-2 text-left font-normal">
        <span className="block truncate text-foreground">{worktree.title}</span>
        <span className="block truncate font-mono text-meta text-soft-foreground">
          {worktree.branch ?? worktree.runId.slice(0, 8)}
        </span>
      </th>
      <td className="px-3 py-2">
        <span data-slot="worktree-status" data-tone={calm ? undefined : attention.tone} className="inline-flex items-center gap-1.5 text-label text-muted-foreground">
          {calm ? null : <StatusDot tone={attention.tone} pulse={attention.pulse} />}
          {worktree.status}
        </span>
        {lifecycle?.needsAttention && <span className="block text-meta text-danger">{lifecycle.operation?.phase === 'setup' ? 'Setup needs attention' : 'Cleanup needs attention'}</span>}
        {lifecycle?.autoCleanupSuppressed && <span className="block text-meta text-muted-foreground">Automatic cleanup suppressed</span>}
        {worktree.inUse ? (
          <span data-slot="worktree-in-use" className="block text-meta text-muted-foreground">
            Protected — {worktree.inUse}
          </span>
        ) : null}
        {worktree.reclaimable && !lifecycle?.autoCleanupSuppressed ? (
          <span data-slot="worktree-reclaimable" className="ml-1 text-meta text-soft-foreground">
            (reclaimable)
          </span>
        ) : null}
      </td>
      <td className="px-3 py-2 tabular-nums text-soft-foreground">
        {worktree.sizeBytes !== null ? formatMem(worktree.sizeBytes) || '0 kB' : '—'}
      </td>
      <td data-slot="worktree-last-activity" className="px-3 py-2 tabular-nums text-soft-foreground">
        {lastActivity ? `${lastActivity} ago` : '—'}
      </td>
      <td className="px-3 py-2 text-right">
        {/* A disabled button swallows pointer events (`disabled:pointer-events-none`), so the
            tooltip hangs off a wrapper that still receives them. */}
        {worktree.inUse ? (
          <IconTooltip label={`Protected — ${worktree.inUse}`}>
            <span className="inline-flex">{deleteButton}</span>
          </IconTooltip>
        ) : deleteButton}
      </td>
    </tr>
  )
}
