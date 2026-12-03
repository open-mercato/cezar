import { useQueryClient } from '@tanstack/react-query'
import type { ReviewPublishReceipt } from '@open-mercato/cezar-api-client'
import { ExternalLinkIcon } from 'lucide-react'
import { useState } from 'react'

import { updateGoalReviewReceipt } from '@/api/goals'
import { Button } from '@/components/ui/button'
import { toast } from '@/components/ui/toaster'

const ACTION = { approve: 'Approve', comment: 'Comment', 'request-changes': 'Request changes' }

export function ReviewPublishReceiptLine({ id, managerId, goalId, receipt }: {
  id: string
  managerId: string
  goalId: string
  receipt: ReviewPublishReceipt
}) {
  const client = useQueryClient()
  const [busy, setBusy] = useState(false)
  const failed = receipt.status === 'failed'
  const checkOrRetry = async () => {
    if (!failed || busy) return
    setBusy(true)
    try {
      await updateGoalReviewReceipt(client, managerId, goalId, id, {
        operation: receipt.retryable ? 'retry' : 'check',
        attemptId: receipt.attemptId,
      })
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), { tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div id={`decision-${id}`} data-slot="goal-review-receipt" data-message-id={id} data-status={receipt.status} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border bg-card px-3 py-2 text-ui">
      <div role="status" className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
        <strong className="font-semibold">
          {receipt.status === 'discarded' ? 'Review discarded, nothing posted'
            : receipt.status === 'posting' ? 'Posting review…'
              : receipt.status === 'posted' ? 'Review posted'
                : receipt.retryable ? 'Review publish failed' : 'Review status unconfirmed'}
        </strong>
        {receipt.prNumber ? <span className="text-muted-foreground">PR #{receipt.prNumber}</span> : null}
        {receipt.status !== 'discarded' ? (
          <span className="text-muted-foreground">{ACTION[receipt.action]} · {receipt.commentCount} {receipt.commentCount === 1 ? 'comment' : 'comments'}</span>
        ) : null}
        {failed ? <span className="basis-full break-words text-muted-foreground">{receipt.error}</span> : null}
      </div>
      {receipt.status === 'posted' ? (
        <a href={receipt.reviewUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline underline-offset-2">
          View review <ExternalLinkIcon aria-hidden="true" className="size-3" />
        </a>
      ) : null}
      {failed ? (
        <Button size="sm" variant="outline" type="button" disabled={busy} onClick={() => void checkOrRetry()}>
          {receipt.retryable ? 'Retry' : 'Check status'}
        </Button>
      ) : null}
    </div>
  )
}
