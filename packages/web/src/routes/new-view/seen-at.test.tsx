import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { useSeenAt } from './seen-at'

const since = '2026-12-01T00:00:00.000Z'
const clicked = '2026-12-01T10:03:00.000Z'
const factA = 'a'.repeat(22)
const factB = 'b'.repeat(22)

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  localStorage.clear()
})

describe('useSeenAt', () => {
  it('stores the click, unions acknowledged facts, and survives a reload in its own workspace', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(clicked))
    const { result, unmount } = renderHook(() => useSeenAt('ws1'))
    expect(result.current[0]).toBeNull()
    act(() => result.current[1](since, [factA]))
    expect(result.current[0]).toEqual({ since, seenAt: clicked, seenFacts: [factA] })
    vi.setSystemTime(new Date('2026-12-01T10:06:00.000Z'))
    act(() => result.current[1](since, [factA, factB]))
    unmount()
    expect(renderHook(() => useSeenAt('ws1')).result.current[0]).toEqual({
      since, seenAt: '2026-12-01T10:06:00.000Z', seenFacts: [factA, factB],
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
    act(() => result.current[1](since, [factA]))
    expect(result.current[0]).toEqual({ since, seenAt: clicked, seenFacts: [factA] })
  })

  it('retains the old cutoff as the oldest eligible fact when a legacy cursor is upgraded', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(clicked))
    const old = '2026-12-01T10:02:00.000Z'
    localStorage.setItem('cez-new-view-seen:ws-legacy', old)
    const { result } = renderHook(() => useSeenAt('ws-legacy'))
    expect(result.current[0]).toEqual({ since: old, seenAt: old, seenFacts: [] })
    act(() => result.current[1](since, [factA]))
    expect(result.current[0]).toEqual({ since: old, seenAt: clicked, seenFacts: [factA] })
  })

  it('ignores a damaged saved value', () => {
    localStorage.setItem('cez-new-view-seen:ws-damaged', '{"since":5}')
    const { result } = renderHook(() => useSeenAt('ws-damaged'))
    expect(result.current[0]).toBeNull()
  })
})
