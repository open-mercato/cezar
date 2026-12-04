import { useEffect, useMemo, useSyncExternalStore } from 'react'

import type { ThreadTurn } from './thread-state'

/**
 * Sends the thread shows before the server has written them (#2668). The transcript renders only
 * server events, and a send's `user-message` is written only after the provider gate — and, for a
 * Continue, after the whole continuation preparation — so without this the text left the composer
 * and nothing appeared for seconds. Client-only and per run, so the Changes tab's composer and the
 * thread share it.
 */
export interface PendingMessage {
  id: string
  text: string
  attachmentCount: number
  /** The highest turn seq this run's thread had shown when the message was sent. A user turn above
   *  it is this message landing; undefined when no thread was seen, and then the text must match. */
  baseline?: number
  /** The server accepted it; it is waiting for its `user-message` (a Continue's preparation, a
   *  message held in a session gap). */
  accepted: boolean
}

/** An accepted send whose `user-message` never surfaces is dropped after this, so a lost event
 *  cannot leave a ghost bubble behind. */
export const PENDING_ACCEPTED_TTL_MS = 120_000

const pendingByRun = new Map<string, readonly PendingMessage[]>()
const knownSeqByRun = new Map<string, number>()
const listeners = new Set<() => void>()
const EMPTY: readonly PendingMessage[] = []
let nextId = 0

function emit(): void {
  for (const listener of listeners) listener()
}

function update(runId: string, change: (list: readonly PendingMessage[]) => readonly PendingMessage[]): void {
  const next = change(pendingByRun.get(runId) ?? EMPTY)
  if (next.length === 0) pendingByRun.delete(runId)
  else pendingByRun.set(runId, next)
  emit()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The opening seq of a turn, from its source-derived id (`turn-seq-<n>`, thread-state.ts). */
export function turnSeq(turn: Pick<ThreadTurn, 'id'>): number | undefined {
  const match = /^turn-seq-(\d+)$/.exec(turn.id)
  return match ? Number(match[1]) : undefined
}

/** The thread publishes the newest turn it has shown, so a send knows what "after" means. */
export function noteThreadSeq(runId: string, seq: number): void {
  if (seq > (knownSeqByRun.get(runId) ?? -1)) knownSeqByRun.set(runId, seq)
}

export function addPendingMessage(runId: string, text: string, attachmentCount: number): string {
  nextId += 1
  const id = `pending-${nextId}`
  const baseline = knownSeqByRun.get(runId)
  const entry: PendingMessage = { id, text, attachmentCount, accepted: false, ...(baseline !== undefined ? { baseline } : {}) }
  update(runId, (list) => [...list, entry])
  return id
}

export function removePendingMessage(runId: string, id: string): void {
  if (!(pendingByRun.get(runId) ?? EMPTY).some((entry) => entry.id === id)) return
  update(runId, (list) => list.filter((entry) => entry.id !== id))
}

export function markPendingAccepted(runId: string, id: string, ttlMs = PENDING_ACCEPTED_TTL_MS): void {
  if (!(pendingByRun.get(runId) ?? EMPTY).some((entry) => entry.id === id)) return
  update(runId, (list) => list.map((entry) => (entry.id === id ? { ...entry, accepted: true } : entry)))
  setTimeout(() => removePendingMessage(runId, id), ttlMs)
}

/**
 * Wrap one send: shown at once, gone when it fails or answers `queued` (the queued stack renders
 * from the record), otherwise kept until its `user-message` lands. Empty sends — the one-click
 * Continue — have nothing to show.
 */
export async function trackPendingSend<T>(
  runId: string,
  text: string,
  attachmentCount: number,
  send: () => Promise<T>,
): Promise<T> {
  if (text.trim() === '' && attachmentCount === 0) return send()
  const id = addPendingMessage(runId, text, attachmentCount)
  try {
    const result = await send()
    if (isQueuedAnswer(result)) removePendingMessage(runId, id)
    else markPendingAccepted(runId, id)
    return result
  } catch (error) {
    removePendingMessage(runId, id)
    throw error
  }
}

function isQueuedAnswer(result: unknown): boolean {
  return typeof result === 'object' && result !== null && (result as { queued?: unknown }).queued === true
}

const normalized = (text: string) => text.trim()

/** Which pending entries a user turn has already answered, FIFO: each claims the first unclaimed
 *  user turn above its baseline (or, with no baseline, the first with identical text). */
export function landedPendingIds(pending: readonly PendingMessage[], turns: readonly ThreadTurn[]): Set<string> {
  const userTurns = turns
    .map((turn) => ({ seq: turnSeq(turn), text: turn.userMessage?.text }))
    .filter((turn): turn is { seq: number; text: string } => turn.seq !== undefined && turn.text !== undefined)
  const claimed = new Set<number>()
  const landed = new Set<string>()
  for (const entry of pending) {
    const match = userTurns.find((turn) =>
      !claimed.has(turn.seq)
      && (entry.baseline !== undefined ? turn.seq > entry.baseline : normalized(turn.text) === normalized(entry.text)))
    if (match === undefined) continue
    claimed.add(match.seq)
    landed.add(entry.id)
  }
  return landed
}

/** The thread's side: publishes its newest turn, retires landed entries, returns what to draw. */
export function usePendingMessages(runId: string, turns: readonly ThreadTurn[]): readonly PendingMessage[] {
  const pending = useSyncExternalStore(subscribe, () => pendingByRun.get(runId) ?? EMPTY)
  const landed = useMemo(() => landedPendingIds(pending, turns), [pending, turns])
  useEffect(() => {
    const newest = turns.reduce((max, turn) => Math.max(max, turnSeq(turn) ?? -1), -1)
    if (newest >= 0) noteThreadSeq(runId, newest)
  }, [runId, turns])
  useEffect(() => {
    if (landed.size > 0) update(runId, (list) => list.filter((entry) => !landed.has(entry.id)))
  }, [runId, landed])
  return useMemo(() => pending.filter((entry) => !landed.has(entry.id)), [pending, landed])
}

/** Test seam: forget everything between cases. */
export function resetPendingMessages(): void {
  pendingByRun.clear()
  knownSeqByRun.clear()
  emit()
}
