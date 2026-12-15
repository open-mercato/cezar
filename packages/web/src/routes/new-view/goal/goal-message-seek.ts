import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef } from 'react'
import { useNavigate } from 'react-router'
import type { ManagerMessagesResponse } from '@open-mercato/cezar-api-client'

import { getGoalMessages, goalQueryKeys, useChatMessageLocation } from '@/api/goals'

import { chatMessageHref } from './chat-message-href'

/** A goal chat longer than this is not walked from a checklist link. */
const PAGE_CAP = 40

/** Older pages sit above the ones already shown. A page that adds nothing ends the walk. */
export function mergeOlderGoalMessages(current: ManagerMessagesResponse, page: ManagerMessagesResponse): ManagerMessagesResponse {
  const seen = new Set(current.messages.map((message) => message.id))
  const older = page.messages.filter((message) => !seen.has(message.id))
  return {
    messages: [...older, ...current.messages].sort((a, b) => a.seq - b.seq),
    hasMore: page.hasMore && older.length > 0,
  }
}

export function oldestGoalSeq(messages: readonly { seq: number }[]): number | undefined {
  let oldest: number | undefined
  for (const message of messages) if (oldest === undefined || message.seq < oldest) oldest = message.seq
  return oldest
}

/**
 * `#message-<id>` on a goal: load older pages of this goal's chat until that row is in memory.
 * A message that lives in the workspace chat or another goal opens that thread instead.
 */
export function useSeekGoalMessage({ managerId, goalId, messageId, present, hasMore }: {
  managerId: string
  goalId: string
  messageId: string | null
  present: boolean
  hasMore: boolean
}): void {
  const client = useQueryClient()
  const navigate = useNavigate()
  const pages = useRef(0)
  const fetching = useRef<number | null>(null)
  const followed = useRef<string | null>(null)
  const located = useChatMessageLocation(managerId, present ? undefined : messageId ?? undefined)

  useEffect(() => {
    pages.current = 0
    fetching.current = null
    followed.current = null
  }, [managerId, goalId, messageId])

  useEffect(() => {
    if (!messageId || present || located.isError || !located.data) return
    const href = chatMessageHref(managerId, located.data.thread, messageId, goalId)
    const here = chatMessageHref(managerId, { kind: 'goal', goalId }, messageId, goalId)
    if (href !== here) {
      if (followed.current === href) return
      followed.current = href
      void navigate(href, { replace: true })
      return
    }
    if (!hasMore || pages.current >= PAGE_CAP) return
    const key = goalQueryKeys.messages(managerId, goalId)
    const cached = client.getQueryData<ManagerMessagesResponse>(key)
    if (!cached?.hasMore) return
    const before = oldestGoalSeq(cached.messages)
    if (before === undefined || fetching.current === before) return
    fetching.current = before
    pages.current += 1
    let cancel = false
    void getGoalMessages(managerId, goalId, { before }).then((page) => {
      if (cancel) return
      client.setQueryData<ManagerMessagesResponse>(key, (current) => current ? mergeOlderGoalMessages(current, page) : page)
    }).finally(() => {
      if (!cancel && fetching.current === before) fetching.current = null
    })
    return () => { cancel = true }
  }, [client, goalId, hasMore, located.data, located.isError, managerId, messageId, navigate, present])
}
