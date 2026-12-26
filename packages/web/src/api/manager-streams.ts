import type { ManagerDeltaEvent, ManagerMessage } from '@open-mercato/cezar-api-client'

/**
 * What the stream has shown of each streaming reply, shared by the workspace chat and the goal
 * threads: a page read is checked against it, so neither a late page nor a missed frame wins.
 */

export type Assistant = Extract<ManagerMessage, { kind: 'assistant' }>

/** The newest streaming state the stream has shown per reply, and deltas that arrived ahead of it.
 *  `at` is the `streamClock` tick its text last changed on. */
const live = new Map<string, { managerId: string; message: Assistant; at: number }>()
let streamClock = 0
const ahead = new Map<string, ManagerDeltaEvent[]>()
/** Replies the stream saw settle: a page read before that must not bring `streaming` back. */
const settled = new Map<string, { message: Assistant; at: number }>()
const AHEAD_LIMIT = 500
const SETTLED_LIMIT = 100

export const isStreaming = (message: ManagerMessage): message is Assistant => message.kind === 'assistant' && message.streaming

function forget(messageId: string): void {
  live.delete(messageId)
  ahead.delete(messageId)
}

export function remember(message: Assistant): void {
  forget(message.id)
  settled.delete(message.id)
  settled.set(message.id, { message, at: ++streamClock })
  if (settled.size > SETTLED_LIMIT) settled.delete(settled.keys().next().value!)
}

/** Apply what chains onto `message`; a delta it already holds is skipped, one past its end waits. */
function fold(message: Assistant, deltas: readonly ManagerDeltaEvent[]): { message: Assistant; waiting: ManagerDeltaEvent[] } {
  let next = message
  const waiting: ManagerDeltaEvent[] = []
  for (const delta of deltas) {
    if (delta.offset > next.text.length) {
      waiting.push(delta)
      continue
    }
    const end = delta.offset + delta.append.length
    if (end > next.text.length || (end === next.text.length && delta.commands)) {
      next = { ...next, text: next.text.slice(0, delta.offset) + delta.append, ...(delta.commands ? { commands: delta.commands } : {}) }
    }
  }
  return { message: next, waiting: waiting.slice(-AHEAD_LIMIT) }
}

export function settleLive(managerId: string, message: Assistant): Assistant {
  const pending = ahead.get(message.id)
  const { message: folded, waiting } = pending ? fold(message, pending) : { message, waiting: [] }
  if (waiting.length > 0) ahead.set(message.id, waiting)
  else ahead.delete(message.id)
  const previous = live.get(message.id)
  const at = previous?.message.text === folded.text ? previous.at : ++streamClock
  live.set(message.id, { managerId, message: folded, at })
  return folded
}

/** A fetched message against what the stream already showed. The stream wins only when it grew the
 *  page's own text after the read began; a shorter page is otherwise a rewrite the stream missed. */
export function reconcileLive(managerId: string, message: ManagerMessage, since: number): ManagerMessage {
  if (!isStreaming(message)) {
    forget(message.id)
    return message
  }
  const final = settled.get(message.id)
  // A read that began after the settle is newer than it: the reply was reopened.
  if (final && final.at > since) return final.message
  const known = live.get(message.id)
  const grown = known && known.at > since && known.message.text.length > message.text.length && known.message.text.startsWith(message.text)
  return settleLive(managerId, grown ? known.message : message)
}

/** The clock a page read notes before it starts, for `reconcileLive`. */
export const streamTick = (): number => streamClock

/** Hold a delta until its reply is known or the ones before it arrive. */
export function holdDelta(delta: ManagerDeltaEvent): void {
  ahead.set(delta.messageId, [...(ahead.get(delta.messageId) ?? []), delta].slice(-AHEAD_LIMIT))
}

export const liveReply = (messageId: string): Assistant | undefined => live.get(messageId)?.message

/** A full streaming frame: it already holds every delta sent before it, the stream being ordered. */
export function applyKeyframe(managerId: string, message: Assistant): Assistant {
  ahead.delete(message.id)
  settled.delete(message.id)
  return settleLive(managerId, message)
}

export function forgetManagerStreams(managerId: string): void {
  for (const [messageId, entry] of live) if (entry.managerId === managerId) forget(messageId)
}

/** Test seam: the module keeps per-reply state across a page's life. */
export function resetManagerStreams(): void {
  live.clear()
  ahead.clear()
  streamClock = 0
  settled.clear()
}
