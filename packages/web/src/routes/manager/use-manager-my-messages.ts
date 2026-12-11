import type { ManagerMessage } from '@open-mercato/cezar-api-client'
import { useCallback, useMemo, useRef, type RefObject } from 'react'

import { useManagerUserMessages } from '@/api/managers'
import { mergeMyMessages, type MyMessage } from '@/components/my-messages/my-messages'
import { useChatMyMessages } from '@/components/my-messages/use-chat-my-messages'
import type { MyMessagesNav } from '@/components/my-messages/use-my-messages-nav'

export function managerMyMessages(messages: readonly ManagerMessage[]): MyMessage[] {
  const out: MyMessage[] = []
  for (const message of messages) {
    if (message.kind !== 'user') continue
    const attachments = message.attachments ?? []
    const images = attachments.filter((attachment) => attachment.mediaType.startsWith('image/')).length
    out.push({ id: message.id, order: message.seq, ts: message.at, text: message.text, images, files: attachments.length - images })
  }
  return out
}

const byMessageId = (box: HTMLElement, id: string) =>
  Array.from(box.querySelectorAll<HTMLElement>('[data-message-id]')).find((node) => node.dataset.messageId === id)

/**
 * The manager chat's side of "your messages" (spec 2026-11-17-my-message-navigation). A reply
 * drawn on its question card has no row of its own, so it lands on that card.
 */
export function useManagerMyMessages({
  id,
  messages,
  onCard,
  hasNextPage,
  fetchNextPage,
  scrollRef,
  away,
  revealAt,
}: {
  id: string
  messages: readonly ManagerMessage[]
  onCard: ReadonlySet<string>
  hasNextPage: boolean
  fetchNextPage: () => Promise<unknown>
  scrollRef: RefObject<HTMLElement | null>
  away: boolean
  revealAt: (row: HTMLElement, inset: number) => void
}): MyMessagesNav {
  const index = useManagerUserMessages(id, away)
  const items = useMemo(
    () => mergeMyMessages(managerMyMessages(index.data ?? []), managerMyMessages(messages)),
    [index.data, messages],
  )
  const state = useRef({ messages, onCard })
  state.current = { messages, onCard }

  const rowOf = useCallback((box: HTMLElement, messageId: string): HTMLElement | undefined => {
    const { messages: loaded, onCard: shownOnCard } = state.current
    if (!shownOnCard.has(messageId)) return byMessageId(box, messageId)
    const at = loaded.findIndex((message) => message.id === messageId)
    const card = at > 0 ? loaded[at - 1] : undefined
    return card ? byMessageId(box, card.id) : undefined
  }, [])
  const isLoaded = useCallback((messageId: string) => state.current.messages.some((message) => message.id === messageId), [])

  return useChatMyMessages({ items, scrollRef, away, revealAt, rowOf, isLoaded, hasNextPage, fetchNextPage })
}
