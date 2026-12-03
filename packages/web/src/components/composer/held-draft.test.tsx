import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { chatDraftKey, HeldQuestionsHint, readChatDraft, useChatDraft, useHeldQuestions } from './held-draft'

afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('useChatDraft', () => {
  it('keeps each chat its own words, across a switch and a remount, and forgets them once emptied', () => {
    const { result, rerender, unmount } = renderHook(({ key }) => useChatDraft(key), { initialProps: { key: chatDraftKey.goal('ws', 'g1') } })
    act(() => result.current[1]('first goal'))
    rerender({ key: chatDraftKey.goal('ws', 'g2') })
    expect(result.current[0]).toBe('')
    act(() => result.current[1]('second goal'))
    rerender({ key: chatDraftKey.goal('ws', 'g1') })
    expect(result.current[0]).toBe('first goal')
    unmount()
    const again = renderHook(() => useChatDraft(chatDraftKey.goal('ws', 'g2')))
    expect(again.result.current[0]).toBe('second goal')
    act(() => again.result.current[1](''))
    expect(readChatDraft(chatDraftKey.goal('ws', 'g2'))).toBe('')
    expect(localStorage.length).toBe(1)
  })

  it('still holds the words for the page when storage throws', () => {
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full') })
    const { result } = renderHook(() => useChatDraft(chatDraftKey.workspace('ws')))
    act(() => result.current[1]('kept anyway'))
    expect(result.current[0]).toBe('kept anyway')
    set.mockRestore()
  })
})

describe('useHeldQuestions', () => {
  it('holds a question only while the draft has text, and an early peek lasts for that question', () => {
    const { result, rerender } = renderHook(({ draft, id }) => useHeldQuestions(draft, id), { initialProps: { draft: 'typing', id: undefined as string | undefined } })
    expect(result.current.held).toBe(false)
    rerender({ draft: 'typing', id: 'q1' })
    expect(result.current.held).toBe(true)
    rerender({ draft: '   ', id: 'q1' })
    expect(result.current.held).toBe(false)
    rerender({ draft: 'typing', id: 'q1' })
    act(() => result.current.open())
    expect(result.current).toMatchObject({ held: false, peeking: true })
    // The next question waits behind the draft again.
    rerender({ draft: 'typing', id: 'q2' })
    expect(result.current).toMatchObject({ held: true, peeking: false })
  })
})

describe('HeldQuestionsHint', () => {
  it('counts what waits and opens it on a click', () => {
    const onOpen = vi.fn()
    const { rerender } = render(<HeldQuestionsHint count={2} onOpen={onOpen} />)
    fireEvent.click(screen.getByRole('button', { name: '2 questions waiting' }))
    expect(onOpen).toHaveBeenCalledOnce()
    rerender(<HeldQuestionsHint count={0} onOpen={onOpen} />)
    expect(screen.queryByRole('button')).toBeNull()
  })
})
