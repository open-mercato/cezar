import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BRIEF_FACT_LIMIT } from '@open-mercato/cezar-api-client'

import { useSeenAt } from './seen-at'

const since = '2026-12-01T00:00:00.000Z'
const clicked = '2026-12-01T10:03:00.000Z'
const asOf = '2026-12-01T08:03:00.000Z'
const factA = { id: 'a'.repeat(22), at: '2026-12-01T08:02:00.000Z' }
const factB = { id: 'b'.repeat(22), at: '2026-12-01T08:01:00.000Z' }

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  localStorage.clear()
})

describe('useSeenAt', () => {
  it('stores the click separately from the server cutoff and keeps late facts across reloads in its own workspace', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(clicked))
    const { result, unmount } = renderHook(() => useSeenAt('ws1'))
    expect(result.current[0]).toBeNull()
    act(() => result.current[1]({ since, asOf, newFacts: [factA] }))
    expect(result.current[0]).toEqual({ since, seenAt: clicked, tasksSeenThrough: asOf, seenFacts: [factA] })
    vi.setSystemTime(new Date('2026-12-01T10:06:00.000Z'))
    act(() => result.current[1]({ since, asOf: '2026-12-01T08:02:00.000Z', newFacts: [factA, factB] }))
    unmount()
    expect(renderHook(() => useSeenAt('ws1')).result.current[0]).toEqual({
      since, seenAt: '2026-12-01T10:06:00.000Z', tasksSeenThrough: asOf, seenFacts: [factA, factB],
    })
    expect(renderHook(() => useSeenAt('ws2')).result.current[0]).toBeNull()
  })

  it('still moves the mark when the browser refuses to store it', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(clicked))
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    const { result } = renderHook(() => useSeenAt('ws-private'))
    act(() => result.current[1]({ since, asOf, newFacts: [factA] }))
    expect(result.current[0]).toEqual({ since, seenAt: clicked, tasksSeenThrough: asOf, seenFacts: [factA] })
  })

  it('retains the old cutoff as the oldest eligible fact when a legacy cursor is upgraded', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(clicked))
    const old = '2026-12-01T07:02:00.000Z'
    localStorage.setItem('cez-new-view-seen:ws-legacy', old)
    const { result } = renderHook(() => useSeenAt('ws-legacy'))
    expect(result.current[0]).toEqual({ since: old, seenAt: old, seenFacts: [], tasksSeenThrough: undefined })
    act(() => result.current[1]({ since: old, asOf, newFacts: [factA] }))
    expect(result.current[0]).toEqual({ since: old, seenAt: clicked, tasksSeenThrough: asOf, seenFacts: [factA] })
  })

  it('compacts oversized legacy IDs on load and expires old acknowledgments at the fetched floor', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(clicked))
    const key = 'cez-new-view-seen:ws-older-ids'
    const oldClick = '2026-11-07T08:00:00.000Z'
    const oldSince = '2026-10-01T00:00:00.000Z'
    const oldIds = Array.from({ length: BRIEF_FACT_LIMIT + 10 }, (_, n) => String(n).padStart(22, '0'))
    localStorage.setItem(key, JSON.stringify({ since: oldSince, seenAt: oldClick, seenFacts: oldIds }))
    const { result } = renderHook(() => useSeenAt('ws-older-ids'))
    expect(result.current[0]?.tasksSeenThrough).toBeUndefined()
    expect(JSON.parse(localStorage.getItem(key)!).seenFacts).toEqual(oldIds.slice(-BRIEF_FACT_LIMIT).map((id) => ({ id, at: oldClick })))
    act(() => result.current[1]({ since, asOf, newFacts: [factA] }))
    expect(result.current[0]).toEqual({ since, seenAt: clicked, tasksSeenThrough: asOf, seenFacts: [factA] })
  })

  it('keeps bounded acknowledgment when separate responses together exceed capacity', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(clicked))
    const { result } = renderHook(() => useSeenAt('ws-burst'))
    const first = Array.from({ length: BRIEF_FACT_LIMIT }, (_, n) => ({
      id: String(n).padStart(22, '0'), at: new Date(Date.parse(since) + n + 1).toISOString(),
    }))
    act(() => result.current[1]({ since, asOf, newFacts: first }))
    act(() => result.current[1]({ since, asOf, newFacts: [factA] }))
    expect(result.current[0]?.since).toBe(first[0]!.at)
    expect(result.current[0]?.seenFacts).toHaveLength(BRIEF_FACT_LIMIT)
    expect(result.current[0]?.seenFacts).not.toContainEqual(first[0])
  })

  it('ignores a damaged saved value', () => {
    localStorage.setItem('cez-new-view-seen:ws-damaged', '{"since":5}')
    const { result } = renderHook(() => useSeenAt('ws-damaged'))
    expect(result.current[0]).toBeNull()
  })
})
