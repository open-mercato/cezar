import { useCallback, useSyncExternalStore } from 'react'

/**
 * "Since you last looked" per workspace (OPEN-QUESTIONS seen-at, quick-tasks): only Mark as seen
 * moves it, and it lives in this browser until the data layer stores one per workspace.
 */
const key = (workspaceId: string) => `cez-new-view-seen:${workspaceId}`
const listeners = new Set<() => void>()
// Where localStorage refuses a write (private mode, quota), the mark lives in memory until reload.
const fallback = new Map<string, string>()

function read(workspaceId: string): string | null {
  const kept = fallback.get(workspaceId)
  try {
    const stored = Date.parse(localStorage.getItem(key(workspaceId)) ?? '')
    if (Number.isFinite(stored) && (!kept || stored > Date.parse(kept))) return new Date(stored).toISOString()
  } catch {
    // The browser may refuse reads as well as writes.
  }
  return kept ?? null
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  const onStorage = (event: StorageEvent) => {
    if (event.key?.startsWith('cez-new-view-seen:')) listener()
  }
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', onStorage)
  }
}

export function useSeenAt(workspaceId: string): [string | null, (at: string) => void] {
  const seenAt = useSyncExternalStore(subscribe, () => read(workspaceId), () => null)
  const markSeen = useCallback(
    (at: string) => {
      const time = Date.parse(at)
      const current = read(workspaceId)
      if (!Number.isFinite(time) || (current && time <= Date.parse(current))) return
      const iso = new Date(time).toISOString()
      try {
        localStorage.setItem(key(workspaceId), iso)
        fallback.delete(workspaceId)
      } catch {
        fallback.set(workspaceId, iso)
      }
      for (const listener of listeners) listener()
    },
    [workspaceId],
  )
  return [seenAt, markSeen]
}
