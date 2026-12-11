import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ANCHOR_HIGHLIGHT_MS, ANCHOR_SEEK_MS, anchorTarget, useAnchorSeek } from './anchor-seek'

describe('anchorTarget', () => {
  it('maps an alias, decodes, and answers null for no hash', () => {
    expect(anchorTarget('#set-agent', { 'set-agent': 'agent' })).toBe('agent')
    expect(anchorTarget('#my%20section')).toBe('my section')
    expect(anchorTarget('#%E0%A4%A')).toBe('%E0%A4%A')
    expect(anchorTarget('')).toBeNull()
    expect(anchorTarget('#')).toBeNull()
  })
})

describe('useAnchorSeek', () => {
  let target: HTMLElement
  let scroll: ReturnType<typeof vi.fn>

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance'] })
    target = document.createElement('section')
    target.id = 'agent'
    scroll = vi.fn()
    target.scrollIntoView = scroll as unknown as HTMLElement['scrollIntoView']
    document.body.append(target)
  })

  afterEach(() => {
    cleanup()
    target.remove()
    vi.useRealTimers()
  })

  it('keeps the section in view while the page fills in, then stops', () => {
    const { result } = renderHook(() => useAnchorSeek('agent'))
    act(() => {
      vi.advanceTimersByTime(200)
    })
    expect(result.current).toBe('agent')
    // Sections above fill in after the first scroll: it is scrolled again, not once.
    expect(scroll.mock.calls.length).toBeGreaterThan(1)
    act(() => {
      vi.advanceTimersByTime(ANCHOR_SEEK_MS)
    })
    const settled = scroll.mock.calls.length
    act(() => {
      vi.advanceTimersByTime(ANCHOR_SEEK_MS)
    })
    expect(scroll.mock.calls.length).toBe(settled)
    act(() => {
      vi.advanceTimersByTime(ANCHOR_HIGHLIGHT_MS)
    })
    expect(result.current).toBeNull()
  })

  it('lets go as soon as the user scrolls', () => {
    renderHook(() => useAnchorSeek('agent'))
    act(() => {
      vi.advanceTimersByTime(50)
    })
    window.dispatchEvent(new Event('wheel'))
    const atWheel = scroll.mock.calls.length
    act(() => {
      vi.advanceTimersByTime(500)
    })
    expect(scroll.mock.calls.length).toBe(atWheel)
  })

  it('lets go on a key press too', () => {
    renderHook(() => useAnchorSeek('agent'))
    act(() => {
      vi.advanceTimersByTime(50)
    })
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown' }))
    const atKey = scroll.mock.calls.length
    act(() => {
      vi.advanceTimersByTime(500)
    })
    expect(scroll.mock.calls.length).toBe(atKey)
  })

  it('drops the old highlight when the hash moves to an id that never resolves', () => {
    const { result, rerender } = renderHook(({ id }) => useAnchorSeek(id), { initialProps: { id: 'agent' } })
    act(() => {
      vi.advanceTimersByTime(100)
    })
    expect(result.current).toBe('agent')
    rerender({ id: 'nowhere' })
    expect(result.current).toBeNull()
  })

  it('waits until ready, and a re-render while ready never seeks again', () => {
    const { rerender } = renderHook(({ ready }) => useAnchorSeek('agent', ready), { initialProps: { ready: false } })
    act(() => {
      vi.advanceTimersByTime(100)
    })
    expect(scroll).not.toHaveBeenCalled()
    rerender({ ready: true })
    act(() => {
      vi.advanceTimersByTime(ANCHOR_SEEK_MS + 100)
    })
    const settled = scroll.mock.calls.length
    expect(settled).toBeGreaterThan(0)
    rerender({ ready: true })
    act(() => {
      vi.advanceTimersByTime(ANCHOR_SEEK_MS)
    })
    expect(scroll.mock.calls.length).toBe(settled)
  })
})
