import type { ManagerMessage } from '@open-mercato/cezar-api-client'
import { useCallback, useEffect, useRef, type RefObject } from 'react'

import { JUMP_OFFSET_PX } from '@/components/my-messages/my-messages'
import { chatRowOf } from '@/components/my-messages/use-chat-my-messages'
import { highlightJumpTarget, untilFrame } from '@/components/my-messages/use-my-messages-nav'
import { toast } from '@/components/ui/toaster'
import type { ReviewItem } from '@/routes/task-thread/diff-comments'
import { QUOTE_SOURCE_GONE } from '@/routes/task-thread/quote-jump'

/**
 * The manager chat's side of a sent quote card's Jump to message: pages back until the message
 * with the quote's seq is loaded, then parks and rings it. A source that is gone only toasts.
 */
export function useManagerQuoteJump(chat: {
  messages: readonly ManagerMessage[]
  hasNextPage: boolean
  fetchNextPage: (options: { throwOnError: true }) => Promise<unknown>
  scrollRef: RefObject<HTMLElement | null>
  revealAt: (row: HTMLElement, inset: number) => void
}): (item: ReviewItem) => void {
  // Read through a ref: a new callback each render would re-render every row the context reaches.
  const state = useRef(chat)
  state.current = chat
  // A newer click, or leaving the chat, ends a walk still paging.
  const generation = useRef(0)
  useEffect(() => () => { generation.current += 1 }, [])

  return useCallback((item: ReviewItem) => {
    const ref = item.ref
    if (ref === undefined) return
    const mine = ++generation.current
    const stale = () => mine !== generation.current
    const source = () => state.current.messages.find((message) => message.seq === ref)
    const row = () => {
      const box = state.current.scrollRef.current
      const id = source()?.id
      return box && id !== undefined ? chatRowOf(box, id) : undefined
    }
    void (async () => {
      while (!source() && state.current.hasNextPage) {
        const before = state.current.messages
        await state.current.fetchNextPage({ throwOnError: true })
        // The page resolves before it renders; a page that adds nothing ends the walk.
        const grew = await untilFrame(() => state.current.messages.length > before.length)
        if (stale()) return
        if (!grew) break
      }
      if (source()) await untilFrame(() => row() !== undefined)
      if (stale()) return
      const target = row()
      if (!target) {
        toast(QUOTE_SOURCE_GONE, { tone: 'danger' })
        return
      }
      state.current.revealAt(target, JUMP_OFFSET_PX)
      highlightJumpTarget(target)
    })().catch((error: unknown) => {
      if (!stale()) toast(error instanceof Error ? error.message : String(error), { tone: 'danger' })
    })
  }, [])
}
