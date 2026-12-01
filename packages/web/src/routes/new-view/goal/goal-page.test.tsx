import { renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { actionMessage } from '@/routes/manager/manager-fixtures'

import { useAnswered } from './goal-page'
import type { Decision } from './goal-reply'

const decisions = (...ids: number[]): Decision[] => ids.map((id) => actionMessage(id))

describe('useAnswered', () => {
  it('counts decisions settled while the page is open, so "2 of 2" survives the first answer', () => {
    const { result, rerender } = renderHook(({ list }) => useAnswered(list, 'g1'), { initialProps: { list: decisions(1, 2, 3) } })
    expect(result.current).toBe(0)
    rerender({ list: decisions(2, 3) })
    expect(result.current).toBe(1)
    rerender({ list: decisions(3, 4) })
    expect(result.current).toBe(2)
  })

  it('starts over when the queue empties', () => {
    const { result, rerender } = renderHook(({ list }) => useAnswered(list, 'g1'), { initialProps: { list: decisions(1, 2) } })
    rerender({ list: decisions(2) })
    expect(result.current).toBe(1)
    rerender({ list: [] })
    expect(result.current).toBe(0)
    rerender({ list: decisions(5) })
    expect(result.current).toBe(0)
  })
})
