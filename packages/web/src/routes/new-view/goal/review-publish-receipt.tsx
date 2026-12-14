import { useQueryClient } from '@tanstack/react-query'
import { reviewReceiptError } from '@/api/review-receipts'
import type { GoalReviewReceiptInput, ReviewPublishReceipt } from '@open-mercato/cezar-api-client'
import { ExternalLinkIcon, LoaderCircleIcon } from 'lucide-react'
import { useEffect, useState } from 'react'

import { updateGoalReviewReceipt } from '@/api/goals'
import { updateManagerReviewReceipt } from '@/api/managers'
import { Button } from '@/components/ui/button'

const ACTION = { approve: 'Approve', comment: 'Comment', 'request-changes': 'Request changes' }
const POSTED = { approve: 'Approved', comment: 'Commented', 'request-changes': 'Requested changes' }

export function ReviewPublishReceiptLine({ id, managerId, goalId, receipt, onNext, onEdit, onRevise, showNext, taskOperation }: {
  id: string
  receipt: ReviewPublishReceipt
  showNext?: boolean
  onNext?: () => void
  onEdit?: (() => void) | undefined
  /** Re-review at the current head when the selected comments went stale. Defaults to the receipt's redo. */
  onRevise?: ((staleComments: readonly string[]) => Promise<void>) | undefined
} & ({ managerId: string; goalId?: string | undefined; taskOperation?: never }
  | { managerId?: never; goalId?: never; taskOperation: (input: GoalReviewReceiptInput) => Promise<void> })) {
  const client = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [revised, setRevised] = useState(false)
  const attempt = receipt.status === 'posting' ? receipt.attemptId : undefined
  useEffect(() => {
    // The manager transcript is paginated. Reconcile this receipt without re-reading its pages.
    if (goalId || !attempt) return
    let cancelled = false
    const poll = async () => {
      const input = { operation: 'check', attemptId: attempt } as const
      await (taskOperation ? taskOperation(input) : updateManagerReviewReceipt(client, managerId!, id, input)).catch(() => undefined)
      if (!cancelled) timer = window.setTimeout(poll, 3_000)
    }
    let timer = window.setTimeout(poll, 3_000)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [attempt, client, goalId, id, managerId, taskOperation])
  const operation = async (input: GoalReviewReceiptInput) => {
    if (busy) return
    setBusy(true)
    setError(undefined)
    try {
      if (taskOperation) await taskOperation(input)
      else if (goalId) await updateGoalReviewReceipt(client, managerId!, goalId, id, input)
      else await updateManagerReviewReceipt(client, managerId!, id, input)
      if (input.operation === 'next') onNext?.()
    } catch (failure) {
      setError(reviewReceiptError(failure))
    } finally {
      setBusy(false)
    }
  }
  const stale = receipt.status === 'failed' && receipt.staleComments?.length ? receipt.staleComments : undefined
  const canRevise = stale && receipt.status === 'failed' && receipt.retryable && !revised
    && (onRevise !== undefined || (receipt.redoHeadSha !== undefined && !taskOperation))
  const revise = async () => {
    if (!stale || receipt.status !== 'failed') return
    if (!onRevise) return operation({ operation: 'redo', attemptId: receipt.attemptId })
    if (busy) return
    setBusy(true)
    setError(undefined)
    try {
      await onRevise(stale)
      setRevised(true)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setBusy(false)
    }
  }
  const includes = receipt.status === 'discarded' ? [] : [
    ...(receipt.includesBody ? ['summary'] : []),
    ...(receipt.commentCount ? [`${receipt.commentCount} ${receipt.commentCount === 1 ? 'comment' : 'comments'}`] : []),
  ]
  const closureAttempt = (receipt.status === 'posted' || receipt.status === 'discarded') && receipt.taskQuestionKey
    && !receipt.taskQuestionSettled ? receipt.attemptId : undefined
  const status = receipt.status === 'discarded' ? 'Discarded, nothing posted.'
    : receipt.status === 'redone' ? 'Review restarted at the current head.'
      : receipt.status === 'posting' ? receipt.publication ? 'Posting a pull request comment…'
        : `Posting: ${ACTION[receipt.action]}${includes.length ? ` with ${includes.join(' and ')}` : ''}…`
        : receipt.status === 'posted' ? receipt.publication ? `Posted ✓ Commented on closed PR ${receipt.prNumber}`
          : `Posted ✓ ${POSTED[receipt.action]} on PR ${receipt.prNumber}${includes.length ? ` · ${includes.join(' + ')}` : ''}`
          : stale ? 'Comments no longer match the pull request' : 'Review publish failed'

  return (
    <div id={`decision-${id}`} data-slot="goal-review-receipt" data-message-id={id} data-status={receipt.status} className="flex min-w-0 max-w-full flex-wrap items-center gap-x-3 gap-y-1 overflow-x-hidden wrap-anywhere rounded-xl border bg-card px-3 py-2 text-ui">
      <div role={receipt.status === 'failed' ? 'alert' : 'status'} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        {receipt.status === 'posting' ? <LoaderCircleIcon aria-hidden="true" className="size-4 shrink-0 animate-spin" /> : null}
        <strong className="font-semibold">{status}</strong>
        {receipt.status === 'failed' && stale ? (
          <span data-slot="review-stale-comments" className="basis-full break-words text-muted-foreground">
            {receipt.headMoved ? 'The pull request changed since this review. ' : ''}
            {stale.length === 1 ? 'This selected comment no longer matches the diff' : 'These selected comments no longer match the diff'}
            {': '}{stale.map((item, index) => <span key={item}>{index ? ', ' : ''}<code className="font-mono text-label break-all">{item}</code></span>)}.
            {' '}Nothing was posted.
            {revised ? ' Revision requested: the updated comments will come back on this card.' : ''}
          </span>
        ) : receipt.status === 'failed' ? <span className="basis-full break-words text-muted-foreground">{receipt.error}</span> : null}
      </div>
      {receipt.status === 'posted' ? (
        <a href={receipt.reviewUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline underline-offset-2">
          View on GitHub <ExternalLinkIcon aria-hidden="true" className="size-3" />
        </a>
      ) : null}
      {receipt.status === 'posted' && receipt.threads ? (
        <details className="basis-full break-all text-muted-foreground" open={receipt.threads.unconfirmed.length > 0}>
          <summary className="cursor-pointer">Earlier review threads</summary>
          {receipt.threads.resolved.length ? <p>Resolved · {receipt.threads.resolved.join(', ')}</p> : null}
          {receipt.threads.unconfirmed.length ? (
            <>
              <p>Unconfirmed · {receipt.threads.unconfirmed.join(', ')}</p>
              {receipt.publication ? null : <Button size="sm" variant="outline" type="button" disabled={busy}
                onClick={() => void operation({ operation: 'check', attemptId: receipt.attemptId })}>Check thread status</Button>}
            </>
          ) : null}
        </details>
      ) : null}
      {closureAttempt ? (
        <Button size="sm" variant="outline" type="button" disabled={busy}
          onClick={() => void operation({ operation: 'check', attemptId: closureAttempt })}>Check linked question closure</Button>
      ) : null}
      {receipt.status === 'failed' ? (
        <>
          {canRevise ? <Button size="sm" type="button" disabled={busy}
            onClick={() => void revise()}>Revise comments for the new changes</Button> : null}
          {receipt.redoHeadSha && !taskOperation && !stale ? <Button size="sm" type="button" disabled={busy}
            onClick={() => void operation({ operation: 'redo', attemptId: receipt.attemptId })}>Redo review on the new head</Button> : null}
          {receipt.canPostComment ? <Button size="sm" variant="outline" type="button" disabled={busy}
            onClick={() => void operation({ operation: 'post-comment', attemptId: receipt.attemptId })}>Post anyway as a comment</Button> : null}
          {receipt.retryable && receipt.failure === 'transient' ? (
            <Button size="sm" variant="outline" type="button" disabled={busy}
              onClick={() => void operation({ operation: 'retry', attemptId: receipt.attemptId })}>Retry</Button>
          ) : null}
          {receipt.retryable && onEdit ? <Button size="sm" variant="outline" type="button" disabled={busy} onClick={onEdit}>Edit choices</Button> : null}
        </>
      ) : null}
      {showNext ? <Button size="sm" variant="ghost" type="button" disabled={busy} onClick={() => void operation({ operation: 'next' })}>Next question →</Button> : null}
      {receipt.status === 'failed' && !receipt.retryable ? (
        <Button size="sm" variant="ghost" type="button" disabled={busy}
          onClick={() => void operation({ operation: 'check', attemptId: receipt.attemptId })}>Check status</Button>
      ) : null}
      {receipt.status === 'failed' && !receipt.retryable && receipt.prUrl ? (
        <a href={receipt.prUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline underline-offset-2">
          Open pull request <ExternalLinkIcon aria-hidden="true" className="size-3" />
        </a>
      ) : null}
      {error ? <span role="alert" className="basis-full text-destructive">{error}</span> : null}
    </div>
  )
}
