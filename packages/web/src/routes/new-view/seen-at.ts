import {
  BRIEF_FACT_LIMIT, boundBriefFacts, briefFactIdSchema, briefFactSchema, briefRunsQuerySchema,
  briefRunsSelectionSchema, type BriefRunsResponse,
} from '@open-mercato/cezar-api-client'
import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'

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

const cursorHeaderSchema = briefRunsSelectionSchema.omit({ seenFacts: true }).extend({ seenAt: briefRunsQuerySchema.shape.since })

function cursor(raw: string | null) {
  if (!raw) return null
  const legacyTime = Date.parse(raw)
  if (Number.isFinite(legacyTime)) {
    const seenAt = new Date(legacyTime).toISOString()
    return { since: seenAt, seenAt, seenFacts: [], tasksSeenThrough: undefined }
  }
  try {
    const saved = JSON.parse(raw)
    const header = cursorHeaderSchema.safeParse(saved)
    if (!header.success || !Array.isArray(saved.seenFacts)) return null
    const { since, seenAt, tasksSeenThrough } = header.data
    // Older builds stored bare IDs in acknowledgment order. Keep the newest ones and
    // conservatively age them from the old click, since their occurrence times are unknown.
    const storedFacts: readonly unknown[] = saved.seenFacts
    const seenFacts = storedFacts.slice(-BRIEF_FACT_LIMIT).flatMap((value) => {
      const oldId = briefFactIdSchema.safeParse(value)
      if (oldId.success) return [{ id: oldId.data, at: seenAt }]
      const fact = briefFactSchema.safeParse(value)
      return fact.success ? [fact.data] : []
    })
    // A legacy click is useful for the label. Only a server snapshot can cover task changes.
    return { since: new Date(since).toISOString(), seenAt, tasksSeenThrough, seenFacts }
  } catch {
    return null
  }
}

function save(workspaceId: string, value: string) {
  try {
    localStorage.setItem(key(workspaceId), value)
    fallback.delete(workspaceId)
  } catch {
    fallback.set(workspaceId, value)
  }
  for (const listener of listeners) listener()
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
  useEffect(() => {
    if (!selection) return
    const normalized = JSON.stringify(selection)
    if (normalized !== raw && read(workspaceId) === raw) save(workspaceId, normalized)
  }, [raw, selection, workspaceId])
  const markSeen = useCallback((brief: Pick<BriefRunsResponse, 'since' | 'asOf' | 'newFacts'>) => {
    const current = cursor(read(workspaceId))
    const since = current?.tasksSeenThrough && current.since > brief.since ? current.since : brief.since
    const tasksSeenThrough = current?.tasksSeenThrough && current.tasksSeenThrough > brief.asOf ? current.tasksSeenThrough : brief.asOf
    const acknowledged = new Map(brief.newFacts.map((fact) => [fact.id, fact]))
    for (const fact of current?.seenFacts ?? []) {
      // The old browser clock may be ahead of the first server snapshot after migration.
      const at = !current?.tasksSeenThrough && fact.at > brief.asOf ? brief.asOf : fact.at
      if (at > (acknowledged.get(fact.id)?.at ?? since)) acknowledged.set(fact.id, { id: fact.id, at })
    }
    const retained = boundBriefFacts(since, [...acknowledged.values()])
    save(workspaceId, JSON.stringify({
      since: retained.since, seenAt: new Date().toISOString(), tasksSeenThrough, seenFacts: retained.facts,
    }))
  }, [workspaceId])
  return [selection, markSeen] as const
}
