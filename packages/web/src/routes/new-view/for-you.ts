import { useMemo } from 'react'

import { useAttention } from '@/api/attention'
import { usePendingDismissals } from '@/api/questions'

import { forYouRows, type ForYouRows } from './for-you-model'
import { useForYouState } from './for-you-store'
import type { WorkspaceIndex } from './workspace-index'

/** Questions being closed (an undo toast is up): their rows stay out until the close lands or fails. */
export function usePendingQuestionKeys(): ReadonlySet<string> {
  const pending = usePendingDismissals()
  return useMemo(() => new Set(pending.filter((entry) => !entry.error).map((entry) => entry.key)), [pending])
}

/** For you's acting rows (item-a18b49): one memo for the page, the sidebar and the bar, so the badge is the rows. */
export function useForYou(index: WorkspaceIndex): ForYouRows & { count: number; loading: boolean; error: Error | null } {
  const attention = useAttention()
  const pendingQuestions = usePendingQuestionKeys()
  const { verdicts } = useForYouState()
  const rows = useMemo(() => forYouRows(index, attention.data, pendingQuestions, verdicts), [index, attention.data, pendingQuestions, verdicts])
  return {
    ...rows,
    count: rows.decide.length + rows.tryIt.length,
    loading: index.loading || (attention.isPending && !attention.isError),
    error: attention.isError && !attention.data ? (attention.error as Error) : null,
  }
}
