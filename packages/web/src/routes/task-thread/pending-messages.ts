import { useEffect, useMemo, useSyncExternalStore } from 'react'

import type { ApiRun } from '@open-mercato/cezar-api-client'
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
  /** The server accepted it; it is waiting for its `user-message`. */
  accepted: boolean
  /** The server answered `deferred`: held until the current turn ends or a session opens, which
   *  can take many minutes, so no TTL applies. */
  deferred?: boolean
  /** The newest "could not be delivered" note shown when it was sent; only a newer one retires it. */
  noticeBaseline?: number
}

/** A message the server itself holds (`RunRecord.deferredMessages`). Read defensively: servers
 *  and contracts without the field are normal. */
export interface ServerDeferredMessage {
  id: string
  text: string
  imageCount: number
}

export function serverDeferredMessages(run: ApiRun): ServerDeferredMessage[] {
  const raw = (run as { deferredMessages?: unknown }).deferredMessages
  if (!Array.isArray(raw)) return []
  return raw.flatMap((item: unknown) => {
    const { id, text, imageCount } = (item ?? {}) as Partial<ServerDeferredMessage>
    return typeof id === 'string' && typeof text === 'string'
      ? [{ id, text, imageCount: typeof imageCount === 'number' ? imageCount : 0 }]
      : []
  })
}

/** An accepted send whose `user-message` never surfaces is dropped after this, so a lost event
 *  cannot leave a ghost bubble behind. */
export const PENDING_ACCEPTED_TTL_MS = 120_000

/** Deferred entries outlive a reload here: until the server records them, nothing else does. */
const STORAGE_PREFIX = 'cez:pending-deferred:'
/** Statuses with no session left to take a held message. */
const SETTLED: ReadonlySet<string> = new Set(['done', 'failed', 'cancelled', 'review'])

const pendingByRun = new Map<string, readonly PendingMessage[]>()
const knownSeqByRun = new Map<string, number>()
const knownNoticeByRun = new Map<string, number>()
const hydrated = new Set<string>()
const listeners = new Set<() => void>()
const EMPTY: readonly PendingMessage[] = []
let nextId = 0

function emit(): void {
  for (const listener of listeners) listener()
}

function read(runId: string): readonly PendingMessage[] {
  if (!hydrated.has(runId)) {
    hydrated.add(runId)
    const stored = restore(runId)
    if (stored.length > 0) pendingByRun.set(runId, [...stored, ...(pendingByRun.get(runId) ?? EMPTY)])
  }
  return pendingByRun.get(runId) ?? EMPTY
}

// Storage can be unavailable or full; the in-memory bubble still works then.
function restore(runId: string): PendingMessage[] {
  try {
    const parsed: unknown = JSON.parse(sessionStorage.getItem(STORAGE_PREFIX + runId) ?? '[]')
    if (!Array.isArray(parsed)) return []
    return (parsed as PendingMessage[]).filter(
      (entry) => typeof entry?.id === 'string' && typeof entry.text === 'string' && entry.deferred === true,
    )
  } catch {
    return []
  }
}

function persist(runId: string, list: readonly PendingMessage[]): void {
  try {
    const held = list.filter((entry) => entry.deferred)
    if (held.length > 0) sessionStorage.setItem(STORAGE_PREFIX + runId, JSON.stringify(held))
    else sessionStorage.removeItem(STORAGE_PREFIX + runId)
  } catch {
    // see restore()
  }
}

function update(runId: string, change: (list: readonly PendingMessage[]) => readonly PendingMessage[]): void {
  const next = change(read(runId))
  if (next.length === 0) pendingByRun.delete(runId)
  else pendingByRun.set(runId, next)
  persist(runId, next)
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
  // The time keeps ids apart from entries restored after a reload.
  const id = `pending-${Date.now().toString(36)}-${nextId}`
  const baseline = knownSeqByRun.get(runId)
  const noticeBaseline = knownNoticeByRun.get(runId)
  const entry: PendingMessage = {
    id,
    text,
    attachmentCount,
    accepted: false,
    ...(baseline !== undefined ? { baseline } : {}),
    ...(noticeBaseline !== undefined ? { noticeBaseline } : {}),
  }
  update(runId, (list) => [...list, entry])
  return id
}

export function removePendingMessage(runId: string, id: string): void {
  if (!read(runId).some((entry) => entry.id === id)) return
  update(runId, (list) => list.filter((entry) => entry.id !== id))
}

export function markPendingAccepted(runId: string, id: string, { deferred = false } = {}): void {
  if (!read(runId).some((entry) => entry.id === id)) return
  update(runId, (list) =>
    list.map((entry) => (entry.id === id ? { ...entry, accepted: true, ...(deferred ? { deferred } : {}) } : entry)))
  if (!deferred) setTimeout(() => removePendingMessage(runId, id), PENDING_ACCEPTED_TTL_MS)
}

/**
 * Wrap one send: shown at once, gone when it fails or answers `queued` (the queued stack renders
 * from the record), otherwise kept until its `user-message` lands. A `deferred` answer is held
 * with no TTL (see {@link usePendingMessages}). Empty sends — the one-click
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
    if (answered(result, 'queued')) removePendingMessage(runId, id)
    else markPendingAccepted(runId, id, { deferred: answered(result, 'deferred') })
    return result
  } catch (error) {
    removePendingMessage(runId, id)
    throw error
  }
}

function answered(result: unknown, key: 'queued' | 'deferred'): boolean {
  return typeof result === 'object' && result !== null && (result as Record<string, unknown>)[key] === true
}

const normalized = (text: string) => text.trim()

/** What is left of a turn's text after `text`, when the turn holds it as its first part. */
function afterPart(turnText: string, text: string): string | undefined {
  if (text === '') return undefined
  if (turnText === text) return ''
  return turnText.startsWith(`${text}\n\n`) ? turnText.slice(text.length + 2).trim() : undefined
}

/** Which pending entries a user turn has already answered, FIFO: each claims the first unclaimed
 *  user turn above its baseline (or, with no baseline, the first with identical text). Several
 *  deferred messages can resume as ONE turn joined by blank lines (`redeliverDeferred`). */
export function landedPendingIds(pending: readonly PendingMessage[], turns: readonly ThreadTurn[]): Set<string> {
  const userTurns = turns
    .map((turn) => ({ seq: turnSeq(turn), text: turn.userMessage?.text }))
    .filter((turn): turn is { seq: number; text: string } => turn.seq !== undefined && turn.text !== undefined)
  const claimed = new Set<number>()
  const landed = new Set<string>()
  let merged: { seq: number; rest: string } | undefined
  for (const entry of pending) {
    const text = normalized(entry.text)
    if (entry.deferred && merged !== undefined && (entry.baseline === undefined || merged.seq > entry.baseline)) {
      const rest = afterPart(merged.rest, text)
      if (rest !== undefined) {
        merged = { seq: merged.seq, rest }
        landed.add(entry.id)
        continue
      }
    }
    const match = userTurns.find((turn) =>
      !claimed.has(turn.seq)
      && (entry.baseline !== undefined
        ? turn.seq > entry.baseline
        : normalized(turn.text) === text || (entry.deferred && afterPart(normalized(turn.text), text) !== undefined)))
    if (match === undefined) continue
    claimed.add(match.seq)
    landed.add(entry.id)
    const rest = afterPart(normalized(match.text), text)
    merged = rest ? { seq: match.seq, rest } : undefined
  }
  return landed
}

const UNDELIVERED = /^(a message|(\d+) messages) .*could not be delivered/

function undeliveredNotices(turns: readonly ThreadTurn[]): Array<{ seq: number; count: number }> {
  return turns.flatMap((turn) => turn.items.flatMap((item) => {
    if (item.kind !== 'note') return []
    const match = UNDELIVERED.exec(item.text)
    const seq = /^v1:(\d+)$/.exec(item.id)
    return match && seq ? [{ seq: Number(seq[1]), count: Number(match[2] ?? 1) }] : []
  }))
}

/** Deferred entries the server has since reported lost, oldest first. */
export function undeliveredPendingIds(pending: readonly PendingMessage[], turns: readonly ThreadTurn[]): Set<string> {
  const lost = new Set<string>()
  for (const notice of undeliveredNotices(turns)) {
    let left = notice.count
    for (const entry of pending) {
      if (left === 0) break
      if (!entry.deferred || entry.baseline === undefined || lost.has(entry.id)) continue
      if (notice.seq <= Math.max(entry.baseline, entry.noticeBaseline ?? -1)) continue
      lost.add(entry.id)
      left -= 1
    }
  }
  return lost
}

/** Entries the server's own deferred list already draws, one each. */
function serverBackedIds(pending: readonly PendingMessage[], server: readonly ServerDeferredMessage[]): Set<string> {
  const backed = new Set<string>()
  for (const message of server) {
    const match = pending.find((entry) =>
      !backed.has(entry.id) && (entry.deferred || !entry.accepted) && normalized(entry.text) === normalized(message.text))
    if (match) backed.add(match.id)
  }
  return backed
}

const NO_SERVER_MESSAGES: readonly ServerDeferredMessage[] = []

/** The thread's side: publishes its newest turn, retires finished entries, returns what to draw. */
export function usePendingMessages(
  runId: string,
  turns: readonly ThreadTurn[],
  status?: ApiRun['status'],
  server: readonly ServerDeferredMessage[] = NO_SERVER_MESSAGES,
): readonly PendingMessage[] {
  const pending = useSyncExternalStore(subscribe, () => read(runId))
  const { retired, hidden } = useMemo(() => {
    const done = new Set([...landedPendingIds(pending, turns), ...undeliveredPendingIds(pending, turns)])
    const backed = serverBackedIds(pending.filter((entry) => !done.has(entry.id)), server)
    for (const entry of pending) {
      if (!entry.deferred) continue
      if (backed.has(entry.id) || (status !== undefined && SETTLED.has(status))) done.add(entry.id)
    }
    return { retired: done, hidden: new Set([...done, ...backed]) }
  }, [pending, turns, status, server])
  useEffect(() => {
    const newest = turns.reduce((max, turn) => Math.max(max, turnSeq(turn) ?? -1), -1)
    if (newest >= 0) noteThreadSeq(runId, newest)
    const notice = undeliveredNotices(turns).reduce((max, { seq }) => Math.max(max, seq), -1)
    if (notice >= 0) knownNoticeByRun.set(runId, notice)
  }, [runId, turns])
  useEffect(() => {
    if (retired.size > 0) update(runId, (list) => list.filter((entry) => !retired.has(entry.id)))
  }, [runId, retired])
  return useMemo(() => pending.filter((entry) => !hidden.has(entry.id)), [pending, hidden])
}

/** Test seam: forget everything between cases. */
export function resetPendingMessages(): void {
  pendingByRun.clear()
  knownSeqByRun.clear()
  knownNoticeByRun.clear()
  hydrated.clear()
  try {
    for (const key of Object.keys(sessionStorage)) {
      if (key.startsWith(STORAGE_PREFIX)) sessionStorage.removeItem(key)
    }
  } catch {
    // see restore()
  }
  emit()
}
