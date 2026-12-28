import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { OpeningQuestion, OpeningScreen, STILL_LOADING_MS, useOpenFeedback } from './open-feedback'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('useOpenFeedback (item-845533)', () => {
  it('turns slow after 8s of loading, and Retry starts the wait over', () => {
    const onRetry = vi.fn()
    const { result } = renderHook(() => useOpenFeedback(true, onRetry))
    act(() => { vi.advanceTimersByTime(STILL_LOADING_MS - 1) })
    expect(result.current.slow).toBe(false)
    act(() => { vi.advanceTimersByTime(1) })
    expect(result.current.slow).toBe(true)
    act(() => { result.current.retry() })
    expect(onRetry).toHaveBeenCalledTimes(1)
    expect(result.current.slow).toBe(false)
  })

  it('never turns slow once loading ends', () => {
    const { result, rerender } = renderHook(({ loading }) => useOpenFeedback(loading), { initialProps: { loading: true } })
    rerender({ loading: false })
    act(() => { vi.advanceTimersByTime(STILL_LOADING_MS * 2) })
    expect(result.current.slow).toBe(false)
  })
})

describe('OpeningQuestion and OpeningScreen', () => {
  it('shows the card skeleton from the first frame, then "Still loading… Retry"', () => {
    const onRetry = vi.fn()
    render(<OpeningQuestion onRetry={onRetry} />)
    const skeleton = document.querySelector('[data-slot="question-opening"]')
    expect(skeleton?.getAttribute('data-revealed')).toBe('true')
    act(() => { vi.advanceTimersByTime(STILL_LOADING_MS) })
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
    expect(document.querySelector('[data-slot="question-opening"]')).toBeTruthy()
  })

  it('names the deep-link wait at once and offers Retry after 8s', () => {
    const onRetry = vi.fn()
    render(<OpeningScreen label="Opening…" onRetry={onRetry} />)
    expect(document.querySelector('[data-slot="opening-screen"]')?.getAttribute('data-revealed')).toBe('true')
    expect(screen.getAllByText('Opening…').length).toBeGreaterThan(0)
    act(() => { vi.advanceTimersByTime(STILL_LOADING_MS) })
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })
})
