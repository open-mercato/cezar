import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  carryChatDraft,
  forgetGoalDrafts,
  forgetWorkspaceDrafts,
  readChatAttachments,
  resetChatDraftMemory,
  writeChatAttachments,
} from '@/lib/chat-drafts'

import type { PendingAttachment } from './composer-attachments'
import {
  chatDraftKey,
  HeldQuestionsHint,
  HOLD_RELEASE_MS,
  readChatDraft,
  SEND_HOLD_MAX_MS,
  useChatAttachments,
  useChatComposer,
  useChatDraft,
  useHeldQuestions,
  writeChatDraft,
  type DraftPresence,
} from './held-draft'

afterEach(() => {
  cleanup()
  localStorage.clear()
  resetChatDraftMemory()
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
    vi.useFakeTimers()
    try {
      rerender({ draft: '   ', id: 'q1' })
      act(() => { vi.advanceTimersByTime(HOLD_RELEASE_MS) })
      expect(result.current.held).toBe(false)
    } finally {
      vi.useRealTimers()
    }
    rerender({ draft: 'typing', id: 'q1' })
    act(() => result.current.open())
    expect(result.current).toMatchObject({ held: false, peeking: true })
    // The next question waits behind the draft again.
    rerender({ draft: 'typing', id: 'q2' })
    expect(result.current).toMatchObject({ held: true, peeking: false })
  })

  it('keeps holding a moment after the box is emptied by hand, and lets go once a retype stops', () => {
    vi.useFakeTimers()
    try {
      const { result, rerender } = renderHook(({ draft }) => useHeldQuestions(draft, 'q1'), { initialProps: { draft: 'typing' } })
      rerender({ draft: '' })
      expect(result.current.held).toBe(true)
      act(() => { vi.advanceTimersByTime(HOLD_RELEASE_MS / 2) })
      rerender({ draft: 'retyped' })
      act(() => { vi.advanceTimersByTime(HOLD_RELEASE_MS) })
      expect(result.current.held).toBe(true)
      rerender({ draft: '' })
      act(() => { vi.advanceTimersByTime(HOLD_RELEASE_MS) })
      expect(result.current.held).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('holds for attachments alone, and while a message is still sending', () => {
    const { result, rerender } = renderHook(({ draft }) => useHeldQuestions(draft, 'q1'), {
      initialProps: { draft: { text: '', attachments: 1 } as DraftPresence },
    })
    expect(result.current.held).toBe(true)
    rerender({ draft: { text: '', attachments: 0, sending: true } })
    expect(result.current.held).toBe(true)
    // A send that settles lets go at once: the box was emptied by the send, not by hand.
    rerender({ draft: { text: '', attachments: 0, sending: false } })
    expect(result.current.held).toBe(false)
  })
})

describe('useChatComposer', () => {
  it('holds while the send is in flight and restores a failed send into the chat it came from', async () => {
    let fail: (error: Error) => void = () => {}
    const { result, rerender } = renderHook(({ key }) => useChatComposer(key, 'q1'), { initialProps: { key: chatDraftKey.goal('ws', 'g1') } })
    const onValueChange = result.current.composer.onValueChange
    let sent!: Promise<unknown>
    act(() => {
      sent = result.current.track(() => new Promise((_, reject) => { fail = reject }))('to g1', []).catch(() => {})
      onValueChange('')
    })
    expect(result.current.hold.held).toBe(true)
    rerender({ key: chatDraftKey.goal('ws', 'g2') })
    // The composer was keyed on g1: its restore writes through the setter it was bound to.
    await act(async () => {
      fail(new Error('offline'))
      await sent
      onValueChange('to g1')
    })
    expect(readChatDraft(chatDraftKey.goal('ws', 'g1'))).toBe('to g1')
    expect(result.current.composer.value).toBe('')
    expect(readChatDraft(chatDraftKey.goal('ws', 'g2'))).toBe('')
  })

  it('stops holding after SEND_HOLD_MAX_MS when a send never settles, and a late settle clears nothing newer', async () => {
    vi.useFakeTimers()
    try {
      const { result } = renderHook(() => useChatComposer(chatDraftKey.goal('ws', 'g1'), 'q1'))
      let settleFirst: () => void = () => {}
      act(() => {
        void result.current.track(() => new Promise<void>((resolve) => { settleFirst = resolve }))('hung', [])
      })
      expect(result.current.hold.held).toBe(true)
      act(() => { vi.advanceTimersByTime(SEND_HOLD_MAX_MS) })
      expect(result.current.hold.held).toBe(false)
      // A newer send holds again; the hung one settling late leaves it holding.
      act(() => {
        void result.current.track(() => new Promise<void>(() => {}))('again', [])
      })
      await act(async () => { settleFirst(); await Promise.resolve() })
      expect(result.current.hold.held).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('forgetting drafts', () => {
  it('drops a deleted goal’s draft, and a deleted workspace’s own and its goals’, and nothing else', () => {
    writeChatDraft(chatDraftKey.goal('ws', 'g1'), 'a')
    writeChatDraft(chatDraftKey.goal('ws', 'g2'), 'b')
    writeChatDraft(chatDraftKey.goal('other', 'g1'), 'c')
    writeChatDraft(chatDraftKey.workspace('ws'), 'd')
    writeChatDraft(chatDraftKey.manager('ws'), 'e')
    writeChatDraft(chatDraftKey.workspace('ws2'), 'f')
    writeChatAttachments(chatDraftKey.goal('ws', 'g2'), [{ name: 'x.png' } as PendingAttachment])
    forgetGoalDrafts('ws', 'g1')
    expect(readChatDraft(chatDraftKey.goal('ws', 'g1'))).toBe('')
    expect(readChatDraft(chatDraftKey.goal('ws', 'g2'))).toBe('b')
    forgetWorkspaceDrafts('ws')
    expect(Object.keys(localStorage).sort()).toEqual(['cez-chat-draft:goal:other:g1', 'cez-chat-draft:workspace:ws2'])
    expect(readChatAttachments(chatDraftKey.goal('ws', 'g2'))).toEqual([])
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

const sampleAttachment = (name: string, data = 'QUFB'): PendingAttachment => ({
  mediaType: 'image/png',
  data,
  name,
  preview: `data:image/png;base64,${data}`,
  isImage: true,
})

describe('attachment persistence and mode carryover', () => {
  it('persists attachments per target across a simulated page reload', () => {
    const key = chatDraftKey.goal('ws', 'g1')
    const shot = sampleAttachment('diagram.png')
    const first = renderHook(() => useChatAttachments(key))
    act(() => first.result.current[1]([shot]))
    first.unmount()

    // Drop in-memory caches as a full browser reload would.
    resetChatDraftMemory()

    const reloaded = renderHook(() => useChatAttachments(key))
    expect(reloaded.result.current[0]).toEqual([shot])
  })

  it('carries text and attachments between card-answer and normal modes without losing existing content', () => {
    const normalKey = chatDraftKey.goal('ws', 'g1')
    const cardKey = chatDraftKey.goalQuestion(normalKey, 'dec-1')
    const shotA = sampleAttachment('before.png', 'QUFB')
    const shotB = sampleAttachment('after.png', 'QkJC')

    const normal = renderHook(() => useChatComposer(normalKey, undefined))
    writeChatDraft(cardKey, 'note typed on merge card')
    writeChatAttachments(cardKey, [shotA])

    // Card -> normal updates the mounted normal composer reactively.
    act(() => {
      expect(carryChatDraft(cardKey, normalKey)).toBe(true)
    })
    expect(normal.result.current.composer.value).toBe('note typed on merge card')
    expect(normal.result.current.composer.images).toEqual([shotA])
    expect(readChatDraft(cardKey)).toBe('')
    expect(readChatAttachments(cardKey)).toEqual([])

    // Merging non-empty drafts keeps both text and deduplicated attachments.
    writeChatDraft(cardKey, 'extra card note')
    writeChatAttachments(cardKey, [shotA, shotB])
    act(() => {
      expect(carryChatDraft(cardKey, normalKey)).toBe(true)
    })
    expect(normal.result.current.composer.value).toBe('note typed on merge card\n\nextra card note')
    expect(normal.result.current.composer.images).toEqual([shotA, shotB])
  })
})
