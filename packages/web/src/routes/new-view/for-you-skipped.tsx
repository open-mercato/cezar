import { useQueryClient } from '@tanstack/react-query'

import { useAttention } from '@/api/attention'
import { reopenSkippedCard } from '@/api/attention-skips'
import { toast } from '@/components/ui/toaster'

import { SkippedCardsLink, type SkippedRow } from './goal/skipped-cards'

/** For you's quiet "Skipped (N)" (item-cfec0d): skipped cards are out of Decide; Reopen brings one back. */
export function ForYouSkipped() {
  const queryClient = useQueryClient()
  const skipped = useAttention().data?.skipped ?? []
  const rows: SkippedRow[] = skipped.flatMap((item) => (item.skipKey ? [{ skipKey: item.skipKey, title: item.title, id: item.key }] : []))
  const managerOf = new Map(skipped.map((item) => [item.skipKey, item.managerId]))
  if (rows.length === 0) return null
  return (
    <div data-slot="for-you-skipped" className="mt-2">
      <SkippedCardsLink
        rows={rows}
        onReopen={(row) => void reopenSkippedCard(queryClient, row.skipKey, managerOf.get(row.skipKey))
          .catch((error: unknown) => toast(error instanceof Error ? error.message : String(error), { tone: 'danger' }))}
      />
    </div>
  )
}
