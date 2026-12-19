import type { PendingAttachment } from '@/components/composer/composer-attachments'

/**
 * Per-target unsent composer drafts (workspace chat, goal chat, card answers, tasks): text in
 * localStorage, attachments in IndexedDB (with a bounded localStorage fallback when IndexedDB is
 * unavailable) and mirrored in memory for synchronous mode/thread switches. Deleting a goal or a
 * workspace forgets its drafts, so nothing outlives the chat it was written for.
 */
const PREFIX = 'cez-chat-draft:'
const ATTACHMENTS_PREFIX = 'cez-chat-draft-attachments:'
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
    const serialized = JSON.stringify(list)
    if (serialized.length <= MAX_FALLBACK_ATTACHMENT_CHARS) {
      localStorage.setItem(ATTACHMENTS_PREFIX + key, serialized)
    }
  } catch {
    // Private mode or quota full: keep in-memory copy.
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
 * Carry an unsent draft (text and attachments) from one composer target to another when the
 * composer changes mode (card answer <-> normal). Never drops existing content on either side.
 */
export function carryChatDraft(fromKey: string, toKey: string): boolean {
  if (fromKey === toKey) return false
  const fromText = readChatDraft(fromKey)
  const fromImages = readChatAttachments(fromKey)
  if (fromText === '' && fromImages.length === 0) return false
  const toText = readChatDraft(toKey)
  const toImages = readChatAttachments(toKey)
  const nextText = mergeDraftText(toText, fromText)
  const nextImages = mergeDraftAttachments(toImages, fromImages)
  writeChatDraft(toKey, nextText)
  writeChatAttachments(toKey, nextImages)
  writeChatDraft(fromKey, '')
  writeChatAttachments(fromKey, [])
  return true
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

/** Test seam: drop in-memory caches while keeping browser storage, as a page reload does. */
export function resetChatDraftMemory(): void {
  attachments.clear()
  failedTextFallback.clear()
  touchedAttachments.clear()
  hydratedAttachments.clear()
  hydratingAttachments.clear()
}
