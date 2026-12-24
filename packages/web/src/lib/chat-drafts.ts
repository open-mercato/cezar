import type { PendingAttachment } from '@/components/composer/composer-attachments'

/**
 * Per-target unsent composer drafts (workspace chat, goal chat, card answers, tasks): text in
 * localStorage, attachments in IndexedDB (with a bounded localStorage fallback when IndexedDB is
 * unavailable) and mirrored in memory for synchronous mode/thread switches. Deleting a goal or a
 * workspace forgets its drafts, so nothing outlives the chat it was written for.
 */
const PREFIX = 'cez-chat-draft:'
const ATTACHMENTS_PREFIX = 'cez-chat-draft-attachments:'
const STAMP_PREFIX = 'cez-chat-draft-stamp:'
const BORROW_PREFIX = 'cez-chat-draft-borrow:'
const IDB_NAME = 'cez-chat-drafts'
const IDB_STORE = 'attachments'
const MAX_FALLBACK_ATTACHMENT_CHARS = 512 * 1024
const EMPTY_ATTACHMENTS: PendingAttachment[] = []

export const chatDraftKey = {
  goal: (workspaceId: string, goalId: string) => `goal:${workspaceId}:${goalId}`,
  goalQuestion: (goalKey: string, questionId: string) => `${goalKey}:question:${questionId}`,
  workspace: (workspaceId: string) => `workspace:${workspaceId}`,
  manager: (managerId: string) => `manager:${managerId}`,
  task: (projectId: string, runId: string, surface = 'composer') => `task:${projectId}:${runId}:${surface}`,
}

const failedTextFallback = new Map<string, string>()
const attachments = new Map<string, PendingAttachment[]>()
const touchedAttachments = new Set<string>()
const hydratedAttachments = new Set<string>()
const hydratingAttachments = new Map<string, Promise<void>>()
const listeners = new Map<string, Set<() => void>>()

function notify(key: string): void {
  const subs = listeners.get(key)
  if (!subs) return
  for (const fn of [...subs]) fn()
}

export function subscribeChatDraft(key: string, listener: () => void): () => void {
  let subs = listeners.get(key)
  if (!subs) {
    subs = new Set()
    listeners.set(key, subs)
  }
  subs.add(listener)
  return () => {
    subs.delete(listener)
    if (subs.size === 0) listeners.delete(key)
  }
}

export function readChatDraft(key: string): string {
  try {
    const stored = localStorage.getItem(PREFIX + key)
    if (stored !== null) return stored
  } catch {
    // Fall through to in-memory fallback.
  }
  return failedTextFallback.get(key) ?? ''
}

export function writeChatDraft(key: string, text: string): void {
  try {
    if (text === '') {
      localStorage.removeItem(PREFIX + key)
      failedTextFallback.delete(key)
    } else {
      localStorage.setItem(PREFIX + key, text)
      failedTextFallback.delete(key)
    }
  } catch {
    // Private mode or a full disk: the draft lasts as long as the page.
    if (text === '') failedTextFallback.delete(key)
    else failedTextFallback.set(key, text)
  }
  notify(key)
}

function isPendingAttachment(value: unknown): value is PendingAttachment {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Record<string, unknown>
  return typeof candidate.mediaType === 'string'
    && typeof candidate.data === 'string'
    && typeof candidate.name === 'string'
    && typeof candidate.isImage === 'boolean'
    && (candidate.preview === undefined || typeof candidate.preview === 'string')
    && (candidate.originalName === undefined || typeof candidate.originalName === 'string')
    && (candidate.id === undefined || typeof candidate.id === 'string')
}

function parseAttachments(raw: unknown): PendingAttachment[] {
  if (!Array.isArray(raw)) return []
  return raw.filter(isPendingAttachment)
}

function hasIndexedDb(): boolean {
  try {
    return typeof indexedDB !== 'undefined' && indexedDB !== null
  } catch {
    return false
  }
}

let dbPromise: Promise<IDBDatabase | null> | null = null

function openAttachmentsDb(): Promise<IDBDatabase | null> {
  if (!hasIndexedDb()) return Promise.resolve(null)
  if (dbPromise) return dbPromise
  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const request = indexedDB.open(IDB_NAME, 1)
      request.onupgradeneeded = () => {
        const db = request.result
        if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE)
      }
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => {
        dbPromise = null
        resolve(null)
      }
    } catch {
      dbPromise = null
      resolve(null)
    }
  })
  return dbPromise
}

function persistAttachmentsIdb(key: string, list: PendingAttachment[]): void {
  void openAttachmentsDb().then((db) => {
    if (!db) return
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite')
      const store = tx.objectStore(IDB_STORE)
      if (list.length === 0) store.delete(key)
      else store.put(list, key)
    } catch {
      // Best-effort persistence: in-memory copy still holds for this tab.
    }
  })
}

function forgetAttachmentsIdb(matches: (key: string) => boolean): void {
  if (!hasIndexedDb()) return
  void openAttachmentsDb().then((db) => {
    if (!db) return
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite')
      const store = tx.objectStore(IDB_STORE)
      const request = store.getAllKeys()
      request.onsuccess = () => {
        for (const key of request.result) {
          if (typeof key === 'string' && matches(key)) store.delete(key)
        }
      }
    } catch {
      // Nothing stored or unavailable.
    }
  })
}

function readFallbackAttachments(key: string): PendingAttachment[] {
  try {
    const raw = localStorage.getItem(ATTACHMENTS_PREFIX + key)
    if (!raw) return EMPTY_ATTACHMENTS
    const parsed = parseAttachments(JSON.parse(raw))
    return parsed.length > 0 ? parsed : EMPTY_ATTACHMENTS
  } catch {
    return EMPTY_ATTACHMENTS
  }
}

function writeFallbackAttachments(key: string, list: PendingAttachment[]): void {
  try {
    if (list.length === 0) {
      localStorage.removeItem(ATTACHMENTS_PREFIX + key)
      return
    }
    // Save the longest prefix that fits; an older, larger list must never outlive this one.
    for (let count = list.length; count > 0; count--) {
      const serialized = JSON.stringify(list.slice(0, count))
      if (serialized.length > MAX_FALLBACK_ATTACHMENT_CHARS) continue
      localStorage.setItem(ATTACHMENTS_PREFIX + key, serialized)
      return
    }
    localStorage.removeItem(ATTACHMENTS_PREFIX + key)
  } catch {
    // Private mode or quota full: keep in-memory copy, and drop the stored one so it cannot resurrect.
    try {
      localStorage.removeItem(ATTACHMENTS_PREFIX + key)
    } catch {
      // Storage unavailable.
    }
  }
}

export function readChatAttachments(key: string): PendingAttachment[] {
  const held = attachments.get(key)
  if (held) return held
  if (!hasIndexedDb() && !touchedAttachments.has(key)) {
    const restored = readFallbackAttachments(key)
    if (restored.length > 0) {
      attachments.set(key, restored)
      return restored
    }
  }
  return EMPTY_ATTACHMENTS
}

export function writeChatAttachments(key: string, list: PendingAttachment[]): void {
  touchedAttachments.add(key)
  hydratedAttachments.add(key)
  if (list.length === 0) attachments.delete(key)
  else attachments.set(key, list)
  if (hasIndexedDb()) persistAttachmentsIdb(key, list)
  else writeFallbackAttachments(key, list)
  notify(key)
}

/**
 * Hydrate persisted attachments from IndexedDB after a page reload. A no-op if already hydrated,
 * already edited in this tab, or IndexedDB is unavailable.
 */
export function hydrateChatAttachments(key: string): Promise<void> {
  if (!hasIndexedDb() || touchedAttachments.has(key) || hydratedAttachments.has(key)) {
    return Promise.resolve()
  }
  const existing = hydratingAttachments.get(key)
  if (existing) return existing
  const task = openAttachmentsDb()
    .then((db) => {
      if (!db) return
      return new Promise<void>((resolve) => {
        try {
          const tx = db.transaction(IDB_STORE, 'readonly')
          const request = tx.objectStore(IDB_STORE).get(key)
          request.onsuccess = () => {
            hydratedAttachments.add(key)
            if (!touchedAttachments.has(key)) {
              const restored = parseAttachments(request.result)
              if (restored.length > 0) {
                attachments.set(key, restored)
                notify(key)
              }
            }
            resolve()
          }
          request.onerror = () => resolve()
        } catch {
          resolve()
        }
      })
    })
    .finally(() => {
      hydratingAttachments.delete(key)
    })
  hydratingAttachments.set(key, task)
  return task
}

function attachmentsSettled(key: string): boolean {
  return !hasIndexedDb() || touchedAttachments.has(key) || hydratedAttachments.has(key)
}

/** When the draft was last edited locally, and whether that edit has reached the server since. */
export interface ChatDraftStamp {
  /** Browser clock; compared only with other browser-clock times (`markChatDraftSynced`). */
  at: number
  synced: boolean
  /** The server's `updatedAt` this edit was based on, `''` for no server draft; absent if unknown.
   *  Kept on the server's clock, so it is compared only with the server's own `updatedAt`. */
  base?: string
}

export function readChatDraftStamp(key: string): ChatDraftStamp | undefined {
  try {
    const raw = localStorage.getItem(STAMP_PREFIX + key)
    if (!raw) return undefined
    const parsed = JSON.parse(raw) as Partial<ChatDraftStamp>
    if (typeof parsed.at !== 'number' || typeof parsed.synced !== 'boolean') return undefined
    return { at: parsed.at, synced: parsed.synced, ...(typeof parsed.base === 'string' ? { base: parsed.base } : {}) }
  } catch {
    return undefined
  }
}

export function writeChatDraftStamp(key: string, stamp: ChatDraftStamp | undefined): void {
  try {
    if (stamp === undefined) localStorage.removeItem(STAMP_PREFIX + key)
    else localStorage.setItem(STAMP_PREFIX + key, JSON.stringify(stamp))
  } catch {
    // Without a stamp the server copy wins, which is the safe side.
  }
}

/** A server write of the local edit made at `at` landed: mark it synced unless edited since. */
export function markChatDraftSynced(key: string, at: number): void {
  const stamp = readChatDraftStamp(key)
  if (stamp && stamp.at <= at && !stamp.synced) writeChatDraftStamp(key, { ...stamp, synced: true })
}

/** Which card a chat's draft was lent to (spec: composer drafts), so it comes back after a reload. */
export interface ChatDraftBorrow {
  cardKey: string
  cardId: string
}

const borrowListenKey = (key: string) => `borrow\u0000${key}`

export function readChatDraftBorrow(key: string): ChatDraftBorrow | undefined {
  try {
    const raw = localStorage.getItem(BORROW_PREFIX + key)
    if (!raw) return undefined
    const parsed = JSON.parse(raw) as Partial<ChatDraftBorrow>
    if (typeof parsed.cardKey !== 'string' || typeof parsed.cardId !== 'string') return undefined
    return { cardKey: parsed.cardKey, cardId: parsed.cardId }
  } catch {
    return undefined
  }
}

export function writeChatDraftBorrow(key: string, borrow: ChatDraftBorrow | undefined): void {
  try {
    if (borrow === undefined) localStorage.removeItem(BORROW_PREFIX + key)
    else localStorage.setItem(BORROW_PREFIX + key, JSON.stringify(borrow))
  } catch {
    // Unpersisted: the borrow is forgotten on reload, the words stay on the card's draft.
  }
  notify(borrowListenKey(key))
}

export function subscribeChatDraftBorrow(key: string, listener: () => void): () => void {
  return subscribeChatDraft(borrowListenKey(key), listener)
}

export function hasChatDraft(key: string): boolean {
  return readChatDraft(key) !== '' || readChatAttachments(key).length > 0
}

function mergeDraftText(target: string, incoming: string): string {
  if (target === '') return incoming
  if (incoming === '' || target === incoming) return target
  if (target.trim() === '') return incoming
  if (incoming.trim() === '') return target
  if (target.includes(incoming.trim())) return target
  return `${target}\n\n${incoming}`
}

function attachmentFingerprint(item: PendingAttachment): string {
  return `${item.mediaType}\u0000${item.name}\u0000${item.data.length}\u0000${item.data.slice(0, 64)}`
}

function mergeDraftAttachments(target: readonly PendingAttachment[], incoming: readonly PendingAttachment[]): PendingAttachment[] {
  if (incoming.length === 0) return [...target]
  if (target.length === 0) return [...incoming]
  const seen = new Set(target.map(attachmentFingerprint))
  const merged = [...target]
  for (const item of incoming) {
    const fp = attachmentFingerprint(item)
    if (!seen.has(fp)) {
      seen.add(fp)
      merged.push(item)
    }
  }
  return merged
}

/**
 * Carry an unsent draft from one composer target to another when the composer changes mode (card
 * answer <-> normal). Never drops existing content on either side. Text moves at once; attachments
 * move once both keys are hydrated, so a reload's not-yet-read images are never written over.
 * `attachments: false` leaves them on the source (a card that cannot send images).
 * Returns whether anything was, or may still be, carried.
 */
export function carryChatDraft(fromKey: string, toKey: string, { attachments: withAttachments = true }: { attachments?: boolean } = {}): boolean {
  if (fromKey === toKey) return false
  const fromText = readChatDraft(fromKey)
  if (fromText !== '') {
    writeChatDraft(toKey, mergeDraftText(readChatDraft(toKey), fromText))
    writeChatDraft(fromKey, '')
  }
  if (!withAttachments) return fromText !== ''
  const carryImages = (): boolean => {
    const fromImages = readChatAttachments(fromKey)
    if (fromImages.length === 0) return false
    writeChatAttachments(toKey, mergeDraftAttachments(readChatAttachments(toKey), fromImages))
    writeChatAttachments(fromKey, [])
    return true
  }
  if (attachmentsSettled(fromKey) && attachmentsSettled(toKey)) return carryImages() || fromText !== ''
  return carryChatDraftAttachmentsAfterHydration(fromKey, toKey, carryImages)
}

const pendingCarries = new Set<Promise<unknown>>()

function carryChatDraftAttachmentsAfterHydration(fromKey: string, toKey: string, carry: () => boolean): boolean {
  const task = Promise.all([hydrateChatAttachments(fromKey), hydrateChatAttachments(toKey)]).then(carry)
  pendingCarries.add(task)
  void task.finally(() => pendingCarries.delete(task))
  return true
}

/** Test seam: resolves once every carry waiting on hydration has landed. */
export async function settleChatDraftCarries(): Promise<void> {
  while (pendingCarries.size > 0) await Promise.all([...pendingCarries])
}

/** Forget every draft of chats matching `matches` (a deleted goal, or a workspace and its goals). */
function forget(matches: (key: string) => boolean): void {
  const forgotten = new Set<string>()
  for (const key of [...attachments.keys()]) {
    if (matches(key)) {
      attachments.delete(key)
      forgotten.add(key)
    }
  }
  for (const key of [...failedTextFallback.keys()]) {
    if (matches(key)) {
      failedTextFallback.delete(key)
      forgotten.add(key)
    }
  }
  for (const key of [...touchedAttachments]) if (matches(key)) touchedAttachments.delete(key)
  for (const key of [...hydratedAttachments]) if (matches(key)) hydratedAttachments.delete(key)
  try {
    for (const stored of Object.keys(localStorage)) {
      if (stored.startsWith(PREFIX) && matches(stored.slice(PREFIX.length))) {
        const key = stored.slice(PREFIX.length)
        localStorage.removeItem(stored)
        forgotten.add(key)
      } else if (stored.startsWith(ATTACHMENTS_PREFIX) && matches(stored.slice(ATTACHMENTS_PREFIX.length))) {
        const key = stored.slice(ATTACHMENTS_PREFIX.length)
        localStorage.removeItem(stored)
        forgotten.add(key)
      } else if (stored.startsWith(STAMP_PREFIX) && matches(stored.slice(STAMP_PREFIX.length))) {
        localStorage.removeItem(stored)
      } else if (stored.startsWith(BORROW_PREFIX) && matches(stored.slice(BORROW_PREFIX.length))) {
        localStorage.removeItem(stored)
        forgotten.add(borrowListenKey(stored.slice(BORROW_PREFIX.length)))
      }
    }
  } catch {
    // Nothing stored, nothing to forget.
  }
  forgetAttachmentsIdb(matches)
  for (const key of forgotten) notify(key)
}

export function forgetGoalDrafts(workspaceId: string, goalId: string): void {
  const key = chatDraftKey.goal(workspaceId, goalId)
  const questions = chatDraftKey.goalQuestion(key, '')
  forget((candidate) => candidate === key || candidate.startsWith(questions))
}

/** A workspace is a manager: its own chat, its Classic chat and every goal chat under it. */
export function forgetWorkspaceDrafts(workspaceId: string): void {
  const own = new Set([chatDraftKey.workspace(workspaceId), chatDraftKey.manager(workspaceId)])
  const goals = chatDraftKey.goal(workspaceId, '')
  forget((candidate) => own.has(candidate) || candidate.startsWith(goals))
}

/** A deleted or archived task: every surface's draft, so unsent screenshots do not linger. */
export function forgetTaskDrafts(projectId: string, runId: string): void {
  const prefix = chatDraftKey.task(projectId, runId, '')
  forget((candidate) => candidate.startsWith(prefix))
}

/** Test seam: drop in-memory caches while keeping browser storage, as a page reload does. */
export function resetChatDraftMemory(): void {
  attachments.clear()
  failedTextFallback.clear()
  touchedAttachments.clear()
  hydratedAttachments.clear()
  hydratingAttachments.clear()
  pendingCarries.clear()
  dbPromise = null
}
