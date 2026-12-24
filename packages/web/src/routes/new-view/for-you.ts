import { useMemo } from 'react'

import { useForYouList } from '@/api/for-you'
import { usePendingDismissals } from '@/api/questions'

import { forYouQueue, type ForYouQueue } from './for-you-queue'
import { actedToday, briefingSince, useForYouState } from './for-you-store'

/** Questions being closed (an undo toast is up): their rows stay out until the close lands or fails. */
export function usePendingQuestionKeys(): ReadonlySet<string> {
  const pending = usePendingDismissals()
  return useMemo(() => new Set(pending.filter((entry) => !entry.error).map((entry) => entry.key)), [pending])
}

/** For you's queue (spec 2026-12-18-for-you-next-up): one read for the page, the sidebar and the tab bar, so the badge is the queue. */
export function useForYou(): ForYouQueue & {
  count: number
  data: ReturnType<typeof useForYouList>['data']
  since: string
  loading: boolean
  error: Error | null
  refetch: () => void
} {
  const state = useForYouState()
  const since = briefingSince(state)
  const list = useForYouList(since)
  const pendingQuestions = usePendingQuestionKeys()
  const queue = useMemo(
    () => forYouQueue(list.data?.items ?? [], state, pendingQuestions, actedToday(state).length),
    [list.data, state, pendingQuestions],
  )
  return {
    ...queue,
    count: queue.items.length,
    data: list.data,
    since,
    loading: list.isPending && !list.isError,
    error: list.isError && !list.data ? (list.error as Error) : null,
    refetch: () => { void list.refetch() },
  }
}
