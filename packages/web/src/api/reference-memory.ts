import type { ReferenceStatus } from '@open-mercato/cezar-api-client'
import { isReferenceStatus } from '@/lib/reference-status'

/**
 * The last known status of every PR/issue chip, by reference, kept across reloads, new tabs and
 * desktop app restarts so a chip paints its last colour on the first frame.
 *
 * Two layers, both bounded:
 * - a `Map` in insertion order as the hot LRU, ordered by last LEARNED (a changed answer, or an
 *   unchanged one past the hourly re-date, moves the key to the young end; `get` stays pure);
 * - one `localStorage` snapshot, read ONCE at startup and written debounced, off the chip path.
 *
 * A remembered value is only a starting colour: every chip's query still fetches on mount and any
 * answer overwrites it. Entries carry the time they were learned, so a restore drops old ones —
 * a merged PR keeps for months (GitHub has no un-merge), anything that can still move for days.
 */

export interface RememberedReference {
  status?: ReferenceStatus
  /** Only `true` is kept: absence already means "nothing known". */
  conflicting?: true
  /** What the number really is when it differs from what the chip asked for. */
  kind?: 'PR' | 'Issue'
  /** When this was learned (epoch ms). */
  at: number
}

export const REFERENCE_MEMORY_STORAGE_KEY = 'cez.reference-memory.v2'
/** The per-tab payloads this replaces; read once so an upgraded tab keeps its colours. */
const LEGACY_SESSION_KEYS = {
  statuses: 'cez.reference-statuses.v1',
  conflicts: 'cez.reference-conflicts.v1',
  kinds: 'cez.reference-kinds.v1',
} as const

export const REFERENCE_MEMORY_MAX = 1000
export const MERGED_MAX_AGE_MS = 90 * 86_400_000
export const LIVE_MAX_AGE_MS = 7 * 86_400_000
const SAVE_DELAY_MS = 500
const REDATE_AFTER_MS = 60 * 60_000

type Stored = [key: string, status: ReferenceStatus | null, conflicting: 0 | 1, kind: 'PR' | 'Issue' | null, at: number]

function maxAge(entry: RememberedReference): number {
  return entry.status === 'merged' ? MERGED_MAX_AGE_MS : LIVE_MAX_AGE_MS
}

function storage(kind: 'localStorage' | 'sessionStorage'): Storage | undefined {
  try {
    return globalThis[kind] ?? undefined
  } catch {
    return undefined // a sandboxed frame throws on the getter itself
  }
}

/** Parse a snapshot defensively: a payload from another version or a corrupt write reads as empty. */
export function parseReferenceSnapshot(raw: string | null | undefined, now = Date.now()): [string, RememberedReference][] {
  if (!raw) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) return []
  const out: [string, RememberedReference][] = []
  for (const row of parsed) {
    if (!Array.isArray(row) || row.length !== 5) continue
    const [key, status, conflicting, kind, at] = row as unknown[]
    if (typeof key !== 'string' || typeof at !== 'number' || !Number.isFinite(at)) continue
    // A status this bundle does not know (written by a newer cockpit) degrades to "not known".
    const entry: RememberedReference = {
      at,
      ...(isReferenceStatus(status) ? { status } : {}),
      ...(conflicting === 1 ? { conflicting: true as const } : {}),
      ...(kind === 'PR' || kind === 'Issue' ? { kind } : {}),
    }
    if (entry.status === undefined && !entry.conflicting && !entry.kind) continue
    if (now - at >= maxAge(entry) || at > now + 60_000) continue
    out.push([key, entry])
  }
  // Oldest first, so the Map's insertion order is its LRU order.
  return out.sort((a, b) => a[1].at - b[1].at)
}

function serialize(entries: Iterable<[string, RememberedReference]>): string {
  const rows: Stored[] = []
  for (const [key, entry] of entries) {
    rows.push([key, entry.status ?? null, entry.conflicting ? 1 : 0, entry.kind ?? null, entry.at])
  }
  return JSON.stringify(rows)
}

function legacyEntries(now: number): [string, RememberedReference][] {
  const session = storage('sessionStorage')
  if (!session) return []
  const read = (key: string): unknown[] => {
    try {
      const parsed: unknown = JSON.parse(session.getItem(key) ?? '[]')
      return Array.isArray(parsed) ? parsed : []
    } catch {
      return []
    }
  }
  const merged = new Map<string, RememberedReference>()
  const entry = (key: string) => merged.get(key) ?? merged.set(key, { at: now }).get(key)!
  for (const row of read(LEGACY_SESSION_KEYS.statuses)) {
    if (Array.isArray(row) && typeof row[0] === 'string' && isReferenceStatus(row[1])) entry(row[0]).status = row[1]
  }
  for (const key of read(LEGACY_SESSION_KEYS.conflicts)) {
    if (typeof key === 'string') entry(key).conflicting = true
  }
  for (const row of read(LEGACY_SESSION_KEYS.kinds)) {
    if (Array.isArray(row) && typeof row[0] === 'string' && (row[1] === 'PR' || row[1] === 'Issue')) entry(row[0]).kind = row[1]
  }
  return [...merged]
}

export interface ReferenceMemory {
  get(key: string): RememberedReference | undefined
  /** Record what the forge just said; `conflicting: false` clears the flag, `kind: undefined` the override. */
  learn(key: string, answer: { status: ReferenceStatus; conflicting?: boolean; kind?: 'PR' | 'Issue' }): void
  /** Seed a status that arrived with something else (the run index). */
  learnStatus(key: string, status: ReferenceStatus): void
  /** Write the snapshot now (tests, page hide). */
  flush(): void
  clear(): void
  readonly size: number
}

export function createReferenceMemory(options: {
  max?: number
  now?: () => number
  storageKey?: string
  local?: () => Storage | undefined
  saveDelayMs?: number
} = {}): ReferenceMemory {
  const max = options.max ?? REFERENCE_MEMORY_MAX
  const now = options.now ?? Date.now
  const storageKey = options.storageKey ?? REFERENCE_MEMORY_STORAGE_KEY
  const local = options.local ?? (() => storage('localStorage'))
  const saveDelay = options.saveDelayMs ?? SAVE_DELAY_MS

  const start = now()
  let persisted: [string, RememberedReference][] = []
  try {
    persisted = parseReferenceSnapshot(local()?.getItem(storageKey), start)
  } catch {
    persisted = []
  }
  const memory = new Map<string, RememberedReference>(persisted)
  // Keys learned in THIS tab since the last write; the write merges them over what other tabs saved.
  const dirty = new Set<string>()
  let timer: ReturnType<typeof setTimeout> | undefined

  // The legacy payload carries no dates, so it only fills keys the snapshot lacks, then is consumed
  // and written through: adopted once, never again over a newer answer.
  const adopted = legacyEntries(start).filter(([key]) => !memory.has(key))
  for (const [key, entry] of adopted) memory.set(key, entry)
  trim()
  try {
    const session = storage('sessionStorage')
    for (const key of Object.values(LEGACY_SESSION_KEYS)) session?.removeItem(key)
  } catch {
    // Nothing to consume.
  }
  for (const [key] of adopted) if (memory.has(key)) schedule(key)

  function trim(): void {
    while (memory.size > max) {
      const oldest = memory.keys().next().value
      if (oldest === undefined) break
      memory.delete(oldest)
    }
  }

  function write(): void {
    timer = undefined
    if (dirty.size === 0) return
    const store = local()
    if (!store) return
    try {
      // Merge over the stored snapshot so two tabs do not erase each other's learning; newer wins.
      const merged = new Map(parseReferenceSnapshot(store.getItem(storageKey), now()))
      for (const key of dirty) {
        const entry = memory.get(key)
        const other = merged.get(key)
        if (entry && (!other || other.at <= entry.at)) {
          merged.delete(key)
          merged.set(key, entry)
        }
      }
      const rows = [...merged].sort((a, b) => a[1].at - b[1].at).slice(-max)
      store.setItem(storageKey, serialize(rows))
      dirty.clear()
    } catch {
      // Quota, private mode, storage disabled: the in-memory layer still works.
    }
  }

  function schedule(key: string): void {
    dirty.add(key)
    if (timer === undefined) timer = setTimeout(write, saveDelay)
  }

  function put(key: string, entry: RememberedReference): void {
    memory.delete(key)
    memory.set(key, entry)
    trim()
    schedule(key)
  }

  return {
    get(key) {
      return memory.get(key)
    },
    learn(key, answer) {
      const previous = memory.get(key)
      const next: RememberedReference = {
        at: now(),
        status: answer.status,
        ...((answer.conflicting ?? previous?.conflicting) ? { conflicting: true as const } : {}),
        ...(answer.kind ? { kind: answer.kind } : {}),
      }
      // An unchanged answer only re-dates the entry once an hour: a chip polled every 15 s must not
      // turn into a storage write every 15 s.
      if (previous && previous.status === next.status && previous.conflicting === next.conflicting
          && previous.kind === next.kind && next.at - previous.at < REDATE_AFTER_MS) return
      put(key, next)
    },
    learnStatus(key, status) {
      const previous = memory.get(key)
      if (previous?.status === status) return
      put(key, { ...previous, status, at: now() })
    },
    flush() {
      clearTimeout(timer)
      write()
    },
    clear() {
      clearTimeout(timer)
      timer = undefined
      memory.clear()
      dirty.clear()
      try {
        local()?.removeItem(storageKey)
        const session = storage('sessionStorage')
        for (const key of Object.values(LEGACY_SESSION_KEYS)) session?.removeItem(key)
      } catch {
        // Nothing to clear.
      }
    },
    get size() {
      return memory.size
    },
  }
}
