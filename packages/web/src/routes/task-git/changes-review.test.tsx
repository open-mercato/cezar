import { act, render, renderHook, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'

import { baseParam, ChangesBaseSelect, patchHash, useSentBase, useViewedFiles, type ChangesBase } from './changes-review'

describe('baseParam', () => {
  it('sends nothing for a route default, so the request stays byte-identical', () => {
    expect(baseParam({ kind: 'merge-base', ref: '' }, 'merge-base')).toBeUndefined()
    expect(baseParam({ kind: 'worktree', ref: '' }, 'merge-base')).toBe('worktree')
    expect(baseParam({ kind: 'merge-base', ref: '' }, null)).toBe('merge-base')
  })

  it('sends a typed ref, never an empty or option-like one', () => {
    expect(baseParam({ kind: 'ref', ref: ' release/v1 ' }, 'merge-base')).toBe('release/v1')
    expect(baseParam({ kind: 'ref', ref: '' }, 'merge-base')).toBeUndefined()
    expect(baseParam({ kind: 'ref', ref: '--output=x' }, 'merge-base')).toBeUndefined()
  })
})

describe('ChangesBaseSelect at phone width', () => {
  // jsdom cannot measure layout; this pins the classes the 390px browser QA relies on (#2540 step 12).
  it('keeps every label on one line and gives the ref box its own line below md', () => {
    render(<ChangesBaseSelect value={{ kind: 'ref', ref: '' }} onChange={() => {}} />)
    for (const button of screen.getAllByRole('button')) expect(button.className).toContain('whitespace-nowrap')
    expect(screen.getByRole('group', { name: 'Compare against' }).className).toContain('shrink-0')
    expect(document.querySelector('[data-slot="changes-base"]')?.className).toContain('flex-wrap')
    expect(screen.getByLabelText('Base ref').className).toContain('max-md:w-full')
  })
})

describe('useSentBase', () => {
  it('keeps the last comparison while a ref is unfinished, instead of snapping to the default', () => {
    const hook = renderHook(({ base }: { base: ChangesBase }) => useSentBase(base, 'merge-base'), {
      initialProps: { base: { kind: 'worktree', ref: '' } },
    })
    expect(hook.result.current).toBe('worktree')
    hook.rerender({ base: { kind: 'ref', ref: '' } })
    expect(hook.result.current).toBe('worktree')
    hook.rerender({ base: { kind: 'ref', ref: 'main' } })
    expect(hook.result.current).toBe('main')
    hook.rerender({ base: { kind: 'merge-base', ref: 'main' } })
    expect(hook.result.current).toBeUndefined()
  })
})

describe('useViewedFiles', () => {
  beforeEach(() => localStorage.clear())
  const files = [
    { path: 'a.ts', patch: 'patch-a' },
    { path: 'b.ts', patch: 'patch-b' },
  ]

  it('toggles, counts and persists across a remount', () => {
    const first = renderHook(() => useViewedFiles('s1', files))
    act(() => first.result.current.toggle('a.ts'))
    expect(first.result.current.count).toBe(1)
    expect(first.result.current.total).toBe(2)
    first.unmount()

    const second = renderHook(() => useViewedFiles('s1', files))
    expect([...second.result.current.viewed]).toEqual(['a.ts'])
    act(() => second.result.current.toggle('a.ts'))
    expect(second.result.current.count).toBe(0)
  })

  it('keeps marks per scope', () => {
    const one = renderHook(() => useViewedFiles('s1', files))
    act(() => one.result.current.toggle('a.ts'))
    const other = renderHook(() => useViewedFiles('s2', files))
    expect(other.result.current.count).toBe(0)
  })

  it('resets a file whose patch changed', () => {
    const first = renderHook(() => useViewedFiles('s1', files))
    act(() => first.result.current.toggle('a.ts'))
    first.unmount()
    const changed = [{ path: 'a.ts', patch: 'patch-a2' }, files[1]!]
    const second = renderHook(() => useViewedFiles('s1', changed))
    expect(second.result.current.count).toBe(0)
    expect(patchHash('patch-a')).not.toBe(patchHash('patch-a2'))
  })
})
