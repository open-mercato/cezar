import type { BulkRunsResponse, RunIndexEntry } from '@open-mercato/cezar-api-client'
import * as React from 'react'

import { runTitle } from '@/lib/task-groups'

/**
 * All tasks' Cancel waits out its Undo before it reaches the server. The wait lives here, not in
 * the page, so leaving the page never drops a Cancel the user did not undo; closing the tab sends
 * what is still waiting (`pagehide`).
 */

export const CANCEL_UNDO_MS = 5_000

type Send = (action: 'cancel', ids: string[], projectId: string, opts?: { keepalive?: boolean }) => Promise<BulkRunsResponse>
export type CancelOutcome = { ok: true } | { ok: false; message: string }

interface Pending {
  timer: ReturnType<typeof setTimeout>
  fire: (keepalive?: boolean) => void
}

const pending = new Map<string, Pending>()
/** Sent and not answered yet: still drawn as cancelled. */
const inFlight = new Set<string>()
const listeners = new Set<() => void>()
let snapshot: ReadonlySet<string> = new Set()

function emit() {
  snapshot = new Set([...pending.keys(), ...inFlight])
  for (const listener of listeners) listener()
}

const key = (run: Pick<RunIndexEntry, 'projectId' | 'id'>) => `${run.projectId}/${run.id}`

/** The server's per-run answer: a skipped or failed cancel is a failure the user must see. */
function outcomeOf(response: BulkRunsResponse, id: string): CancelOutcome {
  const result = response.results.find((entry) => entry.id === id)
  if (!result) return { ok: false, message: 'the server did not answer for it' }
  if (result.status === 'ok') return { ok: true }
  return { ok: false, message: result.reason ?? (result.status === 'skipped' ? 'it was skipped' : 'it failed') }
}

export function scheduleCancel(
  run: RunIndexEntry,
  { send, onSettled, delayMs = CANCEL_UNDO_MS }: { send: Send; onSettled: (outcome: CancelOutcome, title: string) => void; delayMs?: number },
): string {
  const runKey = key(run)
  const title = runTitle(run)
  const existing = pending.get(runKey)
  if (existing) clearTimeout(existing.timer)
  const fire = (keepalive = false) => {
    const entry = pending.get(runKey)
    if (!entry) return
    clearTimeout(entry.timer)
    pending.delete(runKey)
    inFlight.add(runKey)
    emit()
    void (keepalive ? send('cancel', [run.id], run.projectId, { keepalive: true }) : send('cancel', [run.id], run.projectId))
      .then((response) => outcomeOf(response, run.id))
      .catch((error: unknown): CancelOutcome => ({ ok: false, message: error instanceof Error ? error.message : String(error) }))
      .then((outcome) => {
        inFlight.delete(runKey)
        emit()
        onSettled(outcome, title)
      })
  }
  pending.set(runKey, { timer: setTimeout(() => fire(), delayMs), fire })
  emit()
  return runKey
}

/** Undo: the Cancel never leaves the browser. */
export function undoCancel(runKey: string) {
  const entry = pending.get(runKey)
  if (!entry) return
  clearTimeout(entry.timer)
  pending.delete(runKey)
  emit()
}

/** Send every Cancel still waiting for its Undo, now; `keepalive` so a closing tab still sends it. */
export function flushCancels() {
  for (const entry of [...pending.values()]) entry.fire(true)
}

export function subscribeCancels(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export const cancelledKeys = (): ReadonlySet<string> => snapshot

export function useCancelledKeys(): ReadonlySet<string> {
  return React.useSyncExternalStore(subscribeCancels, cancelledKeys, cancelledKeys)
}

if (typeof window !== 'undefined') window.addEventListener('pagehide', flushCancels)
