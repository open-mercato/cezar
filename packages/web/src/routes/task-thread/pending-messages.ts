import { useEffect, useMemo, useSyncExternalStore } from 'react'

import { RUN_USER_MESSAGE_PREVIEW_CHARS, type ApiRun, type RunUserMessage } from '@open-mercato/cezar-api-client'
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
  /** The highest event seq already accounted for: seen when it was sent, or since answering an
   *  older entry. A user turn above it is this message landing; undefined when no thread was seen,
   *  and then the text must match. */
  baseline?: number
  /** When it was sent, so an older turn with the same text cannot answer it. */
  sentAt?: number
  /** Server-held message ids already listed when it was sent; none of them is this one. */
  serverBefore?: readonly string[]
  /** The server accepted it; it is waiting for its `user-message`. */
  accepted: boolean
  /** The server answered `deferred`: held until the current turn ends or a session opens, which
   *  can take many minutes, so no TTL applies. */
  deferred?: boolean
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
/** An ordinary settle re-sends held messages as a Continue (`redeliverDeferred`), so these bound
 *  a held entry instead of dropping it at once. */
const SETTLED: ReadonlySet<string> = new Set(['done', 'failed', 'review'])
/** Allowance between the server's event clock and the browser's. */
const CLOCK_SLACK_MS = 60_000

const pendingByRun = new Map<string, readonly PendingMessage[]>()
const knownSeqByRun = new Map<string, number>()
const knownServerByRun = new Map<string, readonly string[]>()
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

/** The thread publishes the newest event it has seen, so a send knows what "after" means. */
export function noteThreadSeq(runId: string, seq: number): void {
  if (seq > (knownSeqByRun.get(runId) ?? -1)) knownSeqByRun.set(runId, seq)
}

export function addPendingMessage(runId: string, text: string, attachmentCount: number): string {
  nextId += 1
  // The time keeps ids apart from entries restored after a reload.
  const id = `pending-${Date.now().toString(36)}-${nextId}`
  const baseline = knownSeqByRun.get(runId)
  const serverBefore = knownServerByRun.get(runId)
  const entry: PendingMessage = {
    id,
    text,
    attachmentCount,
    accepted: false,
    sentAt: Date.now(),
    ...(baseline !== undefined ? { baseline } : {}),
    ...(serverBefore?.length ? { serverBefore } : {}),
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

interface UserTurn {
  seq: number
  text: string
  ts?: string
  /** An index preview: the rest of the text is unknown. */
  truncated?: boolean
}

/** Loaded turns plus the whole-run index (a held message's turn can be outside the loaded page). */
function userTurnsOf(turns: readonly ThreadTurn[], indexed: readonly RunUserMessage[]): UserTurn[] {
  const bySeq = new Map<number, UserTurn>()
  for (const { seq, text, ts } of indexed) {
    // seq 0 is the opening task, never a send.
    if (seq > 0) bySeq.set(seq, { seq, text, ts, truncated: text.length >= RUN_USER_MESSAGE_PREVIEW_CHARS })
  }
  for (const turn of turns) {
    const seq = turnSeq(turn)
    if (seq !== undefined && turn.userMessage) bySeq.set(seq, { seq, text: turn.userMessage.text, ts: turn.userMessage.ts })
  }
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq)
}

function recentEnough(entry: PendingMessage, turn: UserTurn): boolean {
  const at = turn.ts === undefined ? Number.NaN : Date.parse(turn.ts)
  return entry.sentAt === undefined || Number.isNaN(at) || at >= entry.sentAt - CLOCK_SLACK_MS
}

/** Which pending entries a user turn has already answered (id → that turn's seq), FIFO: each
 *  claims the first unclaimed user turn above its baseline (or, with no baseline, the first newer
 *  one with identical text). Several deferred messages can resume as ONE turn joined by blank
 *  lines (`redeliverDeferred`). */
export function landedPendingIds(
  pending: readonly PendingMessage[],
  turns: readonly ThreadTurn[],
  indexed: readonly RunUserMessage[] = [],
): Map<string, number> {
  const userTurns = userTurnsOf(turns, indexed)
  const claimed = new Set<number>()
  const landed = new Map<string, number>()
  let merged: { seq: number; rest: string; truncated?: boolean } | undefined
  for (const entry of pending) {
    const text = normalized(entry.text)
    const joinable = entry.deferred || !entry.accepted
    if (joinable && merged !== undefined && (entry.baseline === undefined || merged.seq > entry.baseline)) {
      const rest = afterPart(merged.rest, text)
      // A cut-off preview can only vouch for what is still visible of it.
      const cutOff = merged.truncated === true && text.startsWith(merged.rest)
      if (rest !== undefined || cutOff) {
        merged = { ...merged, rest: rest ?? '' }
        landed.set(entry.id, merged.seq)
        continue
      }
    }
    const match = userTurns.find((turn) =>
      !claimed.has(turn.seq)
      && (entry.baseline !== undefined
        ? turn.seq > entry.baseline
        : recentEnough(entry, turn)
          && (normalized(turn.text) === text || (entry.deferred && afterPart(normalized(turn.text), text) !== undefined))))
    if (match === undefined) continue
    claimed.add(match.seq)
    landed.set(entry.id, match.seq)
    const rest = afterPart(normalized(match.text), text)
    const continues = match.truncated === true && text.startsWith(normalized(match.text))
    merged = rest || continues || (match.truncated && rest === '')
      ? { seq: match.seq, rest: rest ?? '', truncated: match.truncated }
      : undefined
  }
  return landed
}

const UNDELIVERED = /^(a message|(\d+) messages) sent while the session was closing could not be delivered/

function undeliveredNotices(turns: readonly ThreadTurn[]): Array<{ seq: number; count: number }> {
  return turns.flatMap((turn) => turn.items.flatMap((item) => {
    if (item.kind !== 'note') return []
    const match = UNDELIVERED.exec(item.text)
    const seq = /^v1:(\d+)$/.exec(item.id)
    return match && seq ? [{ seq: Number(seq[1]), count: Number(match[2] ?? 1) }] : []
  }))
}

/** Deferred entries the server has since reported lost (id → the notice's seq), oldest first. */
export function undeliveredPendingIds(
  pending: readonly PendingMessage[],
  turns: readonly ThreadTurn[],
): Map<string, number> {
  const lost = new Map<string, number>()
  for (const notice of undeliveredNotices(turns)) {
    let left = notice.count
    for (const entry of pending) {
      if (left === 0) break
      if (!entry.deferred || entry.baseline === undefined || lost.has(entry.id)) continue
      if (notice.seq <= entry.baseline) continue
      lost.set(entry.id, notice.seq)
      left -= 1
    }
  }
  return lost
}

/** Entries the server's own deferred list already draws, one each. A follow-up folded into a
 *  preparing Continue is held without a `deferred` answer, so an accepted send can match too. */
function serverBackedIds(pending: readonly PendingMessage[], server: readonly ServerDeferredMessage[]): Set<string> {
  const backed = new Set<string>()
  for (const message of server) {
    const same = pending.filter((entry) =>
      !backed.has(entry.id) && !entry.serverBefore?.includes(message.id) && normalized(entry.text) === normalized(message.text))
    const match = same.find((entry) => entry.deferred || !entry.accepted) ?? same[0]
    if (match) backed.add(match.id)
  }
  return backed
}

const NO_SERVER_MESSAGES: readonly ServerDeferredMessage[] = []
const NO_INDEXED_MESSAGES: readonly RunUserMessage[] = []

/** Whether this run has a held send, which is when the whole-run message index is worth reading. */
export function useHasHeldMessages(runId: string): boolean {
  return useSyncExternalStore(subscribe, () => read(runId).some((entry) => entry.deferred))
}

/** Whether this tab has an unaccepted send in flight for `runId` (before the server answers). */
export function useHasSendingMessage(runId: string): boolean {
  return useSyncExternalStore(subscribe, () => read(runId).some((entry) => !entry.accepted))
}

/** The thread's side: publishes its newest event, retires finished entries, returns what to draw. */
export function usePendingMessages(
  runId: string,
  turns: readonly ThreadTurn[],
  { lastSeq, status, server = NO_SERVER_MESSAGES, indexed = NO_INDEXED_MESSAGES, indexPending = false }: {
    lastSeq?: number
    status?: ApiRun['status']
    server?: readonly ServerDeferredMessage[]
    indexed?: readonly RunUserMessage[]
    /** The index is still on its way: too early to rule older turns out. */
    indexPending?: boolean
  } = {},
): readonly PendingMessage[] {
  const pending = useSyncExternalStore(subscribe, () => read(runId))
  const newest = useMemo(
    () => turns.reduce((max, turn) => Math.max(max, turnSeq(turn) ?? -1), lastSeq ?? -1),
    [turns, lastSeq],
  )
  const { retired, hidden, consumed } = useMemo(() => {
    // The index only fills in older pages: a newer turn retires its bubble when the thread draws it.
    const older = indexed.filter((message) => message.seq <= newest)
    const answered = new Map([...undeliveredPendingIds(pending, turns), ...landedPendingIds(pending, turns, older)])
    const done = new Set(answered.keys())
    const backed = serverBackedIds(pending.filter((entry) => !done.has(entry.id)), server)
    for (const entry of pending) {
      if (backed.has(entry.id) || (entry.deferred && status === 'cancelled')) done.add(entry.id)
    }
    return { retired: done, hidden: new Set([...done, ...backed]), consumed: Math.max(-1, ...answered.values()) }
  }, [pending, turns, indexed, newest, status, server])
  useEffect(() => {
    if (newest >= 0) noteThreadSeq(runId, newest)
  }, [runId, newest])
  useEffect(() => {
    knownServerByRun.set(runId, server.map((message) => message.id))
  }, [runId, server])
  useEffect(() => {
    // A turn or notice answers once: what it left behind must wait for a later one. An entry sent
    // before any thread was seen is anchored here, after its first look at the history.
    const anchor = (entry: PendingMessage) =>
      Math.max(consumed, entry.baseline ?? (entry.deferred && indexPending ? -1 : newest))
    const moves = (entry: PendingMessage) => anchor(entry) >= 0 && anchor(entry) !== entry.baseline
    if (retired.size === 0 && !pending.some(moves)) return
    update(runId, (list) => list
      .filter((entry) => !retired.has(entry.id))
      .map((entry) => (moves(entry) ? { ...entry, baseline: anchor(entry) } : entry)))
  }, [runId, pending, retired, consumed, newest, indexPending])
  const held = pending.filter((entry) => entry.deferred).map((entry) => entry.id).join(' ')
  const settled = status !== undefined && SETTLED.has(status)
  useEffect(() => {
    if (!settled || held === '') return
    const timer = setTimeout(() => {
      for (const id of held.split(' ')) removePendingMessage(runId, id)
    }, PENDING_ACCEPTED_TTL_MS)
    return () => clearTimeout(timer)
  }, [runId, settled, held])
  return useMemo(() => pending.filter((entry) => !hidden.has(entry.id)), [pending, hidden])
}

/** Test seam: forget everything between cases. */
export function resetPendingMessages(): void {
  pendingByRun.clear()
  knownSeqByRun.clear()
  knownServerByRun.clear()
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
