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

/** A chat row as `settle` sees it: `mine` when the reader sent it. */
export type ChatTailRow = { id: string; mine?: boolean }

/**
 * Whether a chat that follows its own tail is scrolled away from it, for a chat without the
 * manager chat's scroll keeper. `jump` returns to the tail; `revealAt` parks a row for a jump.
 * `settle` runs in the chat's layout effect: true when rows changed and the reader is at the tail
 * (or sent one); rows that arrived while scrolled up count as `fresh` instead of yanking them down.
 * A new `scope` (another chat in the same mount) starts pinned again.
 */
export function useChatAway(ref: RefObject<HTMLElement | null>, scope?: string) {
  const [away, setAway] = useState(false)
  const [fresh, setFresh] = useState(0)
  const pinned = useRef(true)
  const seen = useRef<{ scope: string | undefined; ids: string[] }>({ scope, ids: [] })
  const mark = useCallback((box: HTMLElement) => {
    const atTail = isNearBottom(box, 80)
    pinned.current = atTail
    setAway(!atTail)
    if (atTail) setFresh(0)
  }, [])
  useEffect(() => {
    const box = ref.current
    if (!box) return undefined
    const read = () => mark(box)
    box.addEventListener('scroll', read, { passive: true })
    return () => box.removeEventListener('scroll', read)
  }, [ref, mark])
  // A row that grows in place (streamed text, a late card, a working line) adds no row for
  // `settle`: while pinned, follow the growth to the end (item-fd376e).
  useEffect(() => {
    const box = ref.current
    if (!box || typeof ResizeObserver === 'undefined') return undefined
    const follow = () => { if (pinned.current) box.scrollTop = box.scrollHeight }
    const sizes = new ResizeObserver(follow)
    const watch = () => {
      sizes.disconnect()
      sizes.observe(box)
      for (const child of box.children) sizes.observe(child)
    }
    watch()
    const rows = typeof MutationObserver === 'undefined' ? null : new MutationObserver(watch)
    rows?.observe(box, { childList: true })
    return () => { sizes.disconnect(); rows?.disconnect() }
  }, [ref])
  const jump = useCallback(() => {
    const box = ref.current
    if (!box) return
    box.scrollTop = box.scrollHeight
    pinned.current = true
    setAway(false)
    setFresh(0)
  }, [ref])
  const revealAt = useCallback((row: HTMLElement, inset: number) => {
    const box = ref.current
    if (!box) return
    box.scrollTop += row.getBoundingClientRect().top - box.getBoundingClientRect().top - inset
    mark(box)
  }, [ref, mark])
  const settle = useCallback((rows: readonly ChatTailRow[]): boolean => {
    const before = seen.current
    if (before.scope !== scope) {
      pinned.current = true
      setFresh(0)
    }
    const known = before.scope === scope ? new Set(before.ids) : new Set<string>()
    const ids = rows.map((row) => row.id)
    seen.current = { scope, ids }
    // The same rows again (a refetch, a re-render) move nothing: a restored position stays.
    if (before.scope === scope && ids.length === before.ids.length && ids.every((id, index) => id === before.ids[index])) return false
    // Only rows after the newest one already shown arrived; an older page loads above it.
    let last = -1
    rows.forEach((row, index) => { if (known.has(row.id)) last = index })
    const arrived = known.size === 0 ? [] : rows.slice(last + 1).filter((row) => !known.has(row.id))
    if (arrived.some((row) => row.mine)) pinned.current = true
    if (pinned.current) {
      setFresh(0)
      return true
    }
    if (arrived.length > 0) setFresh((count) => count + arrived.length)
    return false
  }, [scope])
  /** Whether the reader was at the tail when last measured. */
  const atTail = useCallback(() => pinned.current, [])
  /** Re-measure after a programmatic scroll (an anchor), so growth does not pull it back to the tail. */
  const sync = useCallback(() => { if (ref.current) mark(ref.current) }, [ref, mark])
  return { away, fresh, jump, revealAt, settle, atTail, sync }
}
