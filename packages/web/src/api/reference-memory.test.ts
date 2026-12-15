import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  createReferenceMemory,
  LIVE_MAX_AGE_MS,
  MERGED_MAX_AGE_MS,
  parseReferenceSnapshot,
  REFERENCE_MEMORY_STORAGE_KEY,
} from './reference-memory'

const KEY = REFERENCE_MEMORY_STORAGE_KEY
const DAY = 86_400_000

/** A storage double that counts writes, so the tests can pin "no write per chip". */
function memoryStorage() {
  const data = new Map<string, string>()
  const store = {
    writes: 0,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.writes += 1
      data.set(key, value)
    },
    removeItem: (key: string) => void data.delete(key),
    clear: () => data.clear(),
    key: () => null,
    get length() {
      return data.size
    },
  }
  return store
}

describe('reference memory', () => {
  let now: number
  let local: ReturnType<typeof memoryStorage>
  const make = (max?: number) =>
    createReferenceMemory({ now: () => now, local: () => local as unknown as Storage, saveDelayMs: 100, ...(max ? { max } : {}) })

  beforeEach(() => {
    vi.useFakeTimers()
    now = Date.parse('2026-12-01T12:00:00Z')
    local = memoryStorage()
    window.sessionStorage.clear()
  })
  afterEach(() => vi.useRealTimers())

  it('round-trips through storage: a new tab or app start reads what the last one learned', () => {
    const first = make()
    first.learn('proj\u0000PR#1', { status: 'merged' })
    first.learn('proj\u0000PR#2', { status: 'checks-pending', conflicting: true })
    first.learn('proj\u0000PR#3', { status: 'completed', kind: 'Issue' })
    vi.advanceTimersByTime(100)

    const second = make()
    expect(second.get('proj\u0000PR#1')).toMatchObject({ status: 'merged' })
    expect(second.get('proj\u0000PR#2')).toMatchObject({ status: 'checks-pending', conflicting: true })
    expect(second.get('proj\u0000PR#3')).toMatchObject({ status: 'completed', kind: 'Issue' })
  })

  it('batches a burst of answers into one debounced write', () => {
    const memory = make()
    for (let n = 1; n <= 50; n += 1) memory.learn(`proj\u0000PR#${n}`, { status: 'ready' })
    expect(local.writes).toBe(0)
    vi.advanceTimersByTime(100)
    expect(local.writes).toBe(1)
    // An unchanged answer on the next 15 s poll writes nothing.
    now += 15_000
    for (let n = 1; n <= 50; n += 1) memory.learn(`proj\u0000PR#${n}`, { status: 'ready' })
    vi.advanceTimersByTime(100)
    expect(local.writes).toBe(1)
  })

  it('evicts the least recently learned entry past its cap, in memory and on disk', () => {
    const memory = make(3)
    for (const n of [1, 2, 3]) {
      now += 1
      memory.learn(`proj\u0000PR#${n}`, { status: 'ready' })
    }
    now += 1
    memory.learn('proj\u0000PR#1', { status: 'merged' }) // #1 is young again
    now += 1
    memory.learn('proj\u0000PR#4', { status: 'ready' })
    expect(memory.size).toBe(3)
    expect(memory.get('proj\u0000PR#2')).toBeUndefined()
    vi.advanceTimersByTime(100)
    expect(parseReferenceSnapshot(local.getItem(KEY), now).map(([key]) => key)).toEqual([
      'proj\u0000PR#3', 'proj\u0000PR#1', 'proj\u0000PR#4',
    ])
  })

  it('drops stale entries at startup: merged ones keep for months, anything still moving for days', () => {
    const memory = make()
    memory.learn('proj\u0000PR#1', { status: 'merged' })
    memory.learn('proj\u0000PR#2', { status: 'ready' })
    vi.advanceTimersByTime(100)

    now += LIVE_MAX_AGE_MS + DAY
    const week = make()
    expect(week.get('proj\u0000PR#1')).toMatchObject({ status: 'merged' })
    expect(week.get('proj\u0000PR#2')).toBeUndefined()

    now += MERGED_MAX_AGE_MS
    expect(make().get('proj\u0000PR#1')).toBeUndefined()
  })

  it('keeps another tab’s entries when it writes its own', () => {
    const tabA = make()
    const tabB = make()
    tabA.learn('proj\u0000PR#1', { status: 'merged' })
    vi.advanceTimersByTime(100)
    now += 1
    tabB.learn('proj\u0000PR#2', { status: 'ready' })
    vi.advanceTimersByTime(100)
    const keys = parseReferenceSnapshot(local.getItem(KEY), now).map(([key]) => key)
    expect(keys).toEqual(['proj\u0000PR#1', 'proj\u0000PR#2'])
  })

  it('reads a corrupt, foreign or future payload as nothing remembered', () => {
    for (const raw of ['not json', JSON.stringify({ shape: 'other' }), JSON.stringify([['k', 'merged']])]) {
      local.setItem(KEY, raw)
      expect(make().size).toBe(0)
    }
    // A status this bundle does not know is forgotten, the rest of the row and file still read.
    local.setItem(KEY, JSON.stringify([
      ['a', 'queued-for-merge', 0, null, now],
      ['b', 'merged', 0, null, now],
    ]))
    const memory = make()
    expect(memory.get('a')).toBeUndefined()
    expect(memory.get('b')).toMatchObject({ status: 'merged' })
  })

  it('clears the conflict flag on a clean answer and the kind override when it no longer applies', () => {
    const memory = make()
    memory.learn('k', { status: 'ready', conflicting: true, kind: 'Issue' })
    memory.learn('k', { status: 'ready', conflicting: false })
    expect(memory.get('k')).toEqual({ status: 'ready', at: now })
  })

  it('adopts the per-tab payload an older cockpit left, once', () => {
    window.sessionStorage.setItem('cez.reference-statuses.v1', JSON.stringify([['proj\u0000PR#9', 'merged']]))
    window.sessionStorage.setItem('cez.reference-kinds.v1', JSON.stringify([['proj\u0000PR#9', 'Issue']]))
    expect(make().get('proj\u0000PR#9')).toMatchObject({ status: 'merged', kind: 'Issue' })
    expect(window.sessionStorage.getItem('cez.reference-statuses.v1')).toBeNull()
    expect(window.sessionStorage.getItem('cez.reference-kinds.v1')).toBeNull()
    vi.advanceTimersByTime(100)
    // Written through, so the next start still has it without the legacy payload.
    expect(make().get('proj\u0000PR#9')).toMatchObject({ status: 'merged', kind: 'Issue' })
  })

  it('never lets the undated legacy payload override a newer persisted answer', () => {
    const first = make()
    first.learn('proj\u0000PR#9', { status: 'merged' })
    first.flush()
    now += DAY
    window.sessionStorage.setItem('cez.reference-statuses.v1', JSON.stringify([['proj\u0000PR#9', 'ready']]))
    expect(make().get('proj\u0000PR#9')).toMatchObject({ status: 'merged' })
  })

  it('degrades to memory only when storage refuses writes', () => {
    local.setItem = () => {
      throw new Error('QuotaExceededError')
    }
    const memory = make()
    memory.learn('k', { status: 'ready' })
    expect(() => vi.advanceTimersByTime(100)).not.toThrow()
    expect(memory.get('k')).toMatchObject({ status: 'ready' })
  })
})
