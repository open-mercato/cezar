import { briefRunsSelectionSchema, type BriefRunsSelection } from '@open-mercato/cezar-api-client'
import { useCallback, useMemo, useSyncExternalStore } from 'react'

const prefix = 'cez-new-view-seen:'
const key = (workspaceId: string) => `${prefix}${workspaceId}`
const listeners = new Set<() => void>()
// A mark survives within the tab when the browser refuses localStorage writes.
const fallback = new Map<string, string>()

function read(workspaceId: string): string | null {
  const kept = fallback.get(workspaceId)
  if (kept) return kept
  try {
    return localStorage.getItem(key(workspaceId))
  } catch {
    return null
  }
}

function cursor(raw: string | null): BriefRunsSelection | null {
  if (!raw) return null
  try {
    const saved = briefRunsSelectionSchema.safeParse(JSON.parse(raw))
    if (saved.success) return saved.data
  } catch {
    // Older versions stored the cutoff as a plain ISO timestamp.
  }
  const time = Date.parse(raw)
  if (!Number.isFinite(time)) return null
  const since = new Date(time).toISOString()
  return { since, seenAt: since, seenFacts: [] }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key.startsWith(prefix)) listener()
  }
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', onStorage)
  }
}

export function useSeenAt(workspaceId: string) {
  const raw = useSyncExternalStore(subscribe, () => read(workspaceId), () => null)
  const selection = useMemo(() => cursor(raw), [raw])
  const markSeen = useCallback((since: string, newFactIds: readonly string[]) => {
    const current = cursor(read(workspaceId))
    const seenAt = new Date().toISOString()
    const value = JSON.stringify({
      since: current?.since ?? since,
      seenAt: current && current.seenAt > seenAt ? current.seenAt : seenAt,
      seenFacts: [...new Set([...(current?.seenFacts ?? []), ...newFactIds])],
    } satisfies BriefRunsSelection)
    try {
      localStorage.setItem(key(workspaceId), value)
      fallback.delete(workspaceId)
    } catch {
      fallback.set(workspaceId, value)
    }
    for (const listener of listeners) listener()
  }, [workspaceId])
  return [selection, markSeen] as const
}
