import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { useSeenAt } from './seen-at'

afterEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
})

describe('useSeenAt', () => {
  it('is null until marked, then keeps the mark per workspace', () => {
    const { result } = renderHook(() => useSeenAt('ws1'))
    expect(result.current[0]).toBeNull()
    act(() => result.current[1]('2026-12-01T10:00:00.000Z'))
    expect(result.current[0]).toBe('2026-12-01T10:00:00.000Z')
    expect(renderHook(() => useSeenAt('ws2')).result.current[0]).toBeNull()
  })

  it('still moves the mark when the browser refuses to store it', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    const { result } = renderHook(() => useSeenAt('ws-private'))
    act(() => result.current[1]('2026-12-01T11:00:00.000Z'))
    expect(result.current[0]).toBe('2026-12-01T11:00:00.000Z')
  })

  it('ignores a damaged saved value and never moves the cutoff backwards', () => {
    localStorage.setItem('cez-new-view-seen:ws-damaged', 'invalid')
    const { result } = renderHook(() => useSeenAt('ws-damaged'))
    expect(result.current[0]).toBeNull()
    act(() => result.current[1]('2026-12-01T12:00:00Z'))
    act(() => result.current[1]('2026-12-01T11:59:59Z'))
    expect(result.current[0]).toBe('2026-12-01T12:00:00.000Z')
  })
})
