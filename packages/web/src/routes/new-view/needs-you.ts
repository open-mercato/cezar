import { useMemo } from 'react'

import { useAttention } from '@/api/attention'
import { usePendingDismissals } from '@/api/questions'

import { needsYouRows, type NeedsYouRow } from './needs-you-model'
import type { WorkspaceIndex } from './workspace-index'

/** The Needs you list (item-3f6bbf): one memo for the page and the bar, so the count is the rows. */
export function useNeedsYou(index: WorkspaceIndex): { rows: NeedsYouRow[]; loading: boolean; error: Error | null } {
  const attention = useAttention()
  const pending = usePendingDismissals()
  const pendingQuestions = useMemo(() => new Set(pending.filter((entry) => !entry.error).map((entry) => entry.key)), [pending])
  const rows = useMemo(() => needsYouRows(index, attention.data, pendingQuestions), [index, attention.data, pendingQuestions])
  return {
    rows,
    loading: index.loading || (attention.isPending && !attention.isError),
    error: attention.isError && !attention.data ? (attention.error as Error) : null,
  }
}
