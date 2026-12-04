import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'

import { toast } from '@/components/ui/toaster'
import { isNearBottom } from '@/routes/task-thread/thread-scroll'

import { JUMP_OFFSET_PX, type MyMessage, type MyMessagePlace } from './my-messages'
import { untilFrame, useMyMessagesNav, type MyMessagesAdapter, type MyMessagesNav } from './use-my-messages-nav'

/** The chat row a message renders as: its own row, else the "Asked you" line of a question. */
export function chatRowOf(box: HTMLElement, id: string): HTMLElement | undefined {
  for (const node of box.querySelectorAll<HTMLElement>('[data-message-id], [data-decision]')) {
    if ((node.dataset.messageId ?? node.dataset.decision) === id && !node.hidden) return node
  }
  return undefined
}

/**
 * A chat's side of "your messages" (spec 2026-11-17-my-message-navigation) when every target is a
 * DOM row: ▲ / ▼ walk `items`, the list jumps, older pages load until the row exists.
 */
export function useChatMyMessages({
  items,
  scrollRef,
  away,
  revealAt,
  rowOf = (box, id) => chatRowOf(box, id),
  isLoaded,
  hasNextPage = false,
  fetchNextPage,
}: {
  items: readonly MyMessage[]
  scrollRef: RefObject<HTMLElement | null>
  away: boolean
  /** Parks `row` `inset` px below the scroller's top and unpins the chat. */
  revealAt: (row: HTMLElement, inset: number) => void
  rowOf?: (box: HTMLElement, id: string) => HTMLElement | undefined
  /** False while the message is on a page not loaded yet. */
  isLoaded?: (id: string) => boolean
  hasNextPage?: boolean
  fetchNextPage?: () => Promise<unknown>
}): MyMessagesNav {
  const state = useRef({ rowOf, isLoaded, hasNextPage, fetchNextPage })
  state.current = { rowOf, isLoaded, hasNextPage, fetchNextPage }
  const findRow = useCallback((id: string) => {
    const box = scrollRef.current
    return box ? state.current.rowOf(box, id) : undefined
  }, [scrollRef])

  const scroller = useCallback(() => scrollRef.current, [scrollRef])
  const viewport = useCallback(() => {
    const rect = scrollRef.current?.getBoundingClientRect()
    return rect ? { top: rect.top, bottom: rect.bottom } : { top: 0, bottom: 0 }
  }, [scrollRef])
  const place = useCallback((item: MyMessage): MyMessagePlace => {
    const row = findRow(item.id)
    if (!row) return 'above' // every loaded message has a row; the rest are older
    const rect = row.getBoundingClientRect()
    return { top: rect.top, bottom: rect.bottom }
  }, [findRow])

  const reveal = useCallback(async (item: MyMessage): Promise<HTMLElement | undefined> => {
    const loaded = () => state.current.isLoaded?.(item.id) ?? true
    // The #2218 walk: page back until the message is in the chat.
    while (!loaded() && state.current.hasNextPage && state.current.fetchNextPage) {
      try {
        await state.current.fetchNextPage()
      } catch (error) {
        toast(error instanceof Error ? error.message : String(error), { tone: 'danger' })
        return undefined
      }
      await untilFrame(loaded)
    }
    if (!(await untilFrame(() => findRow(item.id) !== undefined))) {
      toast('Could not load that message', { tone: 'danger' })
      return undefined
    }
    const row = findRow(item.id)!
    revealAt(row, JUMP_OFFSET_PX)
    return row.querySelector<HTMLElement>('[data-slot="manager-user-bubble"]') ?? row
  }, [findRow, revealAt])

  const adapter = useMemo<MyMessagesAdapter>(
    () => ({ items, scroller, viewport, place, reveal }),
    [items, scroller, viewport, place, reveal],
  )
  return useMyMessagesNav(adapter, away)
}

/**
 * Whether a chat that follows its own tail is scrolled away from it, for a chat without the
 * manager chat's scroll keeper. `jump` returns to the tail; `revealAt` parks a row for a jump.
 */
export function useChatAway(ref: RefObject<HTMLElement | null>) {
  const [away, setAway] = useState(false)
  useEffect(() => {
    const box = ref.current
    if (!box) return undefined
    const read = () => setAway(!isNearBottom(box, 80))
    box.addEventListener('scroll', read, { passive: true })
    return () => box.removeEventListener('scroll', read)
  }, [ref])
  const jump = useCallback(() => {
    const box = ref.current
    if (!box) return
    box.scrollTop = box.scrollHeight
    setAway(false)
  }, [ref])
  const revealAt = useCallback((row: HTMLElement, inset: number) => {
    const box = ref.current
    if (!box) return
    box.scrollTop += row.getBoundingClientRect().top - box.getBoundingClientRect().top - inset
    setAway(!isNearBottom(box, 80))
  }, [ref])
  return { away, jump, revealAt }
}
