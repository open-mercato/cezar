import type { AttachmentEntry, ManagerMessage } from '@open-mercato/cezar-api-client'
import { useSyncExternalStore } from 'react'

import { getStagedPreview } from '@/components/composer/attachment-staging'
import { uuidv7 } from '@/lib/sid'

export interface OptimisticAttachment {
  name: string
  mediaType: string
  previewUrl?: string
}

export interface OutboxEntry {
  /** Client-generated UUIDv7; sent as `idempotencyKey` and echoed back as `clientId`. */
  clientId: string
  threadKey: string
  text: string
  attachments: readonly OptimisticAttachment[]
  at: string
  status: 'sending' | 'failed'
  error?: string
  /** Re-sends the exact same payload and `clientId`. */
  retry: () => Promise<unknown>
}

export const managerThreadKey = (managerId: string): string => `manager:${managerId}`
export const goalThreadKey = (managerId: string, goalId: string): string => `goal:${managerId}:${goalId}`

export function optimisticAttachmentsOf(entries: readonly AttachmentEntry[]): OptimisticAttachment[] {
  return entries.map((entry) => {
    if ('data' in entry) {
      return {
        name: entry.name ?? 'attachment',
        mediaType: entry.mediaType,
        ...(entry.mediaType.startsWith('image/') ? { previewUrl: `data:${entry.mediaType};base64,${entry.data}` } : {}),
      }
    }
    const staged = getStagedPreview(entry.uploadId)
    return {
      name: entry.name ?? staged?.name ?? 'attachment',
      mediaType: staged?.mediaType ?? 'application/octet-stream',
      ...(staged?.previewUrl ? { previewUrl: staged.previewUrl } : {}),
    }
  })
}

const EMPTY: readonly OutboxEntry[] = []
const byThread = new Map<string, readonly OutboxEntry[]>()
const listeners = new Map<string, Set<() => void>>()

function notify(threadKey: string): void {
  const subs = listeners.get(threadKey)
  if (!subs) return
  for (const fn of subs) fn()
}

function setThread(threadKey: string, next: readonly OutboxEntry[]): void {
  if (next.length === 0) byThread.delete(threadKey)
  else byThread.set(threadKey, next)
  notify(threadKey)
}

function attachmentNamesKey(attachments: readonly OptimisticAttachment[]): string {
  return attachments.map((a) => `${a.name}:${a.mediaType}`).join('\0')
}

/**
 * Append an optimistic outgoing message (or revive a matching failed entry so re-sending the
 * restored draft from the composer reuses the same `clientId` and never shows two bubbles).
 */
export function beginOutboxSend(
  threadKey: string,
  opts: {
    text: string
    attachments: readonly OptimisticAttachment[]
    retry: () => Promise<unknown>
    clientId?: string
  },
): string {
  const current = byThread.get(threadKey) ?? EMPTY
  const attachKey = attachmentNamesKey(opts.attachments)
  const existingIdx = opts.clientId
    ? current.findIndex((entry) => entry.clientId === opts.clientId)
    : current.findIndex(
        (entry) =>
          entry.status === 'failed'
          && entry.text === opts.text
          && attachmentNamesKey(entry.attachments) === attachKey,
      )
  if (existingIdx !== -1) {
    const existing = current[existingIdx]!
    const next = [...current]
    next[existingIdx] = {
      ...existing,
      status: 'sending',
      error: undefined,
      retry: opts.retry,
    }
    setThread(threadKey, next)
    return existing.clientId
  }
  const clientId = opts.clientId ?? uuidv7()
  const entry: OutboxEntry = {
    clientId,
    threadKey,
    text: opts.text,
    attachments: opts.attachments,
    at: new Date().toISOString(),
    status: 'sending',
    retry: opts.retry,
  }
  setThread(threadKey, [...current, entry])
  return clientId
}

export function markOutboxFailed(threadKey: string, clientId: string, error: string): void {
  const current = byThread.get(threadKey)
  if (!current) return
  const idx = current.findIndex((entry) => entry.clientId === clientId)
  if (idx === -1) return
  const next = [...current]
  next[idx] = { ...current[idx]!, status: 'failed', error }
  setThread(threadKey, next)
}

export function reconcileOutboxMessage(threadKey: string, clientId: string | undefined): void {
  if (!clientId) return
  const current = byThread.get(threadKey)
  if (!current) return
  const next = current.filter((entry) => entry.clientId !== clientId)
  if (next.length === current.length) return
  setThread(threadKey, next)
}

export function dismissOutboxMessage(threadKey: string, clientId: string): void {
  reconcileOutboxMessage(threadKey, clientId)
}

export function getThreadOutbox(threadKey: string): readonly OutboxEntry[] {
  return byThread.get(threadKey) ?? EMPTY
}

export function useThreadOutbox(threadKey: string): readonly OutboxEntry[] {
  return useSyncExternalStore(
    (onStoreChange) => {
      let subs = listeners.get(threadKey)
      if (!subs) {
        subs = new Set()
        listeners.set(threadKey, subs)
      }
      subs.add(onStoreChange)
      return () => {
        subs?.delete(onStoreChange)
        if (subs?.size === 0) listeners.delete(threadKey)
      }
    },
    () => byThread.get(threadKey) ?? EMPTY,
    () => EMPTY,
  )
}

/** Outbox entries not yet present in `serverMessages` (deduped by `clientId`). */
/** A resend that rode an earlier send's key lands under that key, not its own clientId. */
const sentUnder = new Map<string, string>()
export function aliasOutboxKey(clientId: string, key: string): void {
  if (clientId !== key) sentUnder.set(clientId, key)
}

export function pendingOutboxFor(
  serverMessages: readonly ManagerMessage[],
  outbox: readonly OutboxEntry[],
): OutboxEntry[] {
  if (outbox.length === 0) return []
  const landed = new Set<string>()
  for (const message of serverMessages) {
    if (message.kind === 'user' && message.clientId) landed.add(message.clientId)
  }
  return outbox.filter((entry) => !landed.has(entry.clientId) && !landed.has(sentUnder.get(entry.clientId) ?? ''))
}

/** Test seam. */
export function resetManagerOutbox(): void {
  const keys = [...byThread.keys()]
  byThread.clear()
  sentUnder.clear()
  for (const key of keys) notify(key)
}
