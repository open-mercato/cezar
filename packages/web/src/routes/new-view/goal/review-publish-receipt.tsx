import { useQueryClient } from '@tanstack/react-query'
import { reviewReceiptError } from '@/api/review-receipts'
import type { GoalReviewReceiptInput, QuestionPreview, ReviewPublishReceipt } from '@open-mercato/cezar-api-client'
import { CheckIcon, ExternalLinkIcon, LoaderCircleIcon, RotateCcwIcon, Trash2Icon, TriangleAlertIcon } from 'lucide-react'
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'

import { updateGoalReviewReceipt } from '@/api/goals'
import { updateManagerReviewReceipt } from '@/api/managers'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { BOX_ACTION, BOX_BUTTON, BOX_FOOTER, useReviewBox } from '@/routes/task-thread/review-box'
import { BoxReadMenu } from '@/routes/task-thread/review-box-actions'
import { noteQuestionMove, settleQuestionMove } from './question-fold'

const ACTION = { approve: 'Approve', comment: 'Comment', 'request-changes': 'Request changes' }
const POSTED = { approve: 'Approved', comment: 'Commented', 'request-changes': 'Requested changes' }

export function ReviewPublishReceiptLine({ id, managerId, goalId, receipt, onNext, onEdit, showNext, nextSlot, nextLabel, publicationPaused, preview, taskOperation }: {
  id: string
  receipt: ReviewPublishReceipt
  showNext?: boolean
  nextSlot?: HTMLElement | null | undefined
  nextLabel?: string | undefined
  onNext?: () => void
  onEdit?: (() => void) | undefined
  /** The card just arrived under the tapping finger: nothing publishes yet. */
  publicationPaused?: boolean | undefined
  /** The drafts, for the review box's read-only links. */
  preview?: QuestionPreview | undefined
} & ({ managerId: string; goalId?: string | undefined; taskOperation?: never }
  | { managerId?: never; goalId?: never; taskOperation: (input: GoalReviewReceiptInput) => Promise<void> })) {
  const client = useQueryClient()
  const box = useReviewBox()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [checking, setChecking] = useState(false)
  // What an explicit Check status found when the card itself did not change (item-99a08a).
  const [checked, setChecked] = useState<{ before: string; at: number }>()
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
    if (busy || (publicationPaused && ['retry', 'post-comment', 'redo'].includes(input.operation))) return
    setBusy(true)
    setError(undefined)
    // Next slides the card it brings in; a refused Next slides nothing.
    if (input.operation === 'next') noteQuestionMove(id, 1, { protectPublication: Boolean(goalId) })
    const checkingStatus = input.operation === 'check' && receipt.status === 'failed'
    if (checkingStatus) {
      setChecking(true)
      setChecked(undefined)
    }
    try {
      if (taskOperation) await taskOperation(input)
      else if (goalId) await updateGoalReviewReceipt(client, managerId!, goalId, id, input)
      else await updateManagerReviewReceipt(client, managerId!, id, input)
      if (input.operation === 'next') {
        settleQuestionMove(id, true)
        onNext?.()
      }
      if (checkingStatus) setChecked({ before: JSON.stringify(receipt), at: Date.now() })
    } catch (failure) {
      if (input.operation === 'next') settleQuestionMove(id, false)
      setError(reviewReceiptError(failure))
    } finally {
      setBusy(false)
      setChecking(false)
    }
  }
  const stale = receipt.status === 'failed' && receipt.staleComments?.length ? receipt.staleComments : undefined
  // A task card and a goal card show stale comments in the card itself; a workspace chat's receipt keeps the redo here.
  const revising = receipt.status === 'failed' && receipt.revising !== undefined
  const canRevise = stale && receipt.status === 'failed' && receipt.retryable && !revising && !taskOperation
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
          : revising ? 'Revising the comments for the new changes' : stale ? 'Comments no longer match the pull request' : failedTitle(receipt)
  // The check answered and the card stayed as it was: say so instead of looking like nothing happened.
  const checkedNote = checked && receipt.status === 'failed' && checked.before === JSON.stringify(receipt)
    ? `Checked GitHub at ${new Date(checked.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}: this review is not on the pull request yet. Open the pull request to look, or check again in a minute.`
    : undefined
  const next = showNext ? (
    <Button size="sm" variant={receipt.status === 'failed' || (box && receipt.status === 'posting') ? 'ghost' : 'primary'} type="button" disabled={busy} data-slot="receipt-next" aria-label={box && !nextLabel ? 'Next question →' : undefined}
      onClick={() => void operation({ operation: 'next' })}>{nextLabel ?? (box ? 'Next →' : 'Next question →')}</Button>
  ) : null

  const detail = (
    <>
        {revising ? (
          <span className="basis-full break-words text-muted-foreground">You can move on; this card comes back here with the revised comments when they are ready.</span>
        ) : receipt.status === 'failed' && stale ? (
          <span data-slot="review-stale-comments" className="basis-full break-words text-muted-foreground">
            {receipt.headMoved ? 'The pull request changed since this review. ' : ''}
            {stale.length === 1 ? 'This selected comment no longer matches the diff' : 'These selected comments no longer match the diff'}
            {': '}{stale.map((item, index) => <span key={item}>{index ? ', ' : ''}<code className="font-mono text-label break-all">{item}</code></span>)}.
            {' '}Nothing was posted.
          </span>
        ) : receipt.status === 'failed' ? <span className="basis-full break-words text-muted-foreground">{receipt.error}</span> : null}
        {receipt.status === 'failed' && receipt.revisionError && !revising ? (
          <span className="basis-full break-words text-destructive">Revising failed: {receipt.revisionError}</span>
        ) : null}
    </>
  )
  const threads = (
    <>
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
    </>
  )
  const closure = (
    <>
      {closureAttempt ? (
        <Button size="sm" variant="outline" type="button" disabled={busy}
          onClick={() => void operation({ operation: 'check', attemptId: closureAttempt })}>Check linked question closure</Button>
      ) : null}
    </>
  )
  const fixes = (
    <>
      {receipt.status === 'failed' && !revising ? (
        <>
          {canRevise ? <Button size="sm" type="button" disabled={busy || publicationPaused}
            onClick={() => void operation({ operation: 'redo', attemptId: receipt.attemptId })}>Revise comments for the new changes</Button> : null}
          {receipt.redoHeadSha && !taskOperation && !stale ? <Button size="sm" type="button" disabled={busy || publicationPaused}
            onClick={() => void operation({ operation: 'redo', attemptId: receipt.attemptId })}>Re-review the new changes</Button> : null}
          {receipt.canPostComment ? <Button size="sm" variant="outline" type="button" disabled={busy || publicationPaused}
            onClick={() => void operation({ operation: 'post-comment', attemptId: receipt.attemptId })}>Post anyway as a comment</Button> : null}
          {receipt.retryable && receipt.failure === 'transient' ? (
            <Button size="sm" type="button" disabled={busy || publicationPaused}
              onClick={() => void operation({ operation: 'retry', attemptId: receipt.attemptId })}>Post again</Button>
          ) : null}
          {receipt.retryable && onEdit ? <Button size="sm" variant="outline" type="button" disabled={busy} onClick={onEdit}>Edit choices</Button> : null}
        </>
      ) : null}
      {receipt.status === 'failed' && !receipt.retryable ? (
        <Button size="sm" variant="outline" type="button" disabled={busy} data-slot="receipt-check"
          onClick={() => void operation({ operation: 'check', attemptId: receipt.attemptId })}>
          {checking ? <LoaderCircleIcon aria-hidden="true" className="size-3.5 animate-spin" /> : null}
          {checking ? 'Checking GitHub…' : 'Check status'}
        </Button>
      ) : null}
    </>
  )
  const notes = (
    <>
      {checkedNote ? <span role="status" data-slot="receipt-checked" className="basis-full text-muted-foreground">{checkedNote}</span> : null}
      {error ? <span role="alert" className="basis-full text-destructive">{error}</span> : null}
    </>
  )
  if (box && nextSlot !== undefined) {
    const settled = receipt.status !== 'failed'
    // The icon says it was posted; the heading keeps what, and the line under it how much.
    const [heading, posted] = receipt.status === 'posted' ? status.replace('Posted ✓ ', '').split(' · ') : [status]
    const { icon: Icon, tone } = receipt.status === 'posted' ? { icon: CheckIcon, tone: 'bg-success/15 text-success-strong' }
      : receipt.status === 'redone' ? { icon: RotateCcwIcon, tone: 'bg-muted text-muted-foreground' }
        : settled ? { icon: Trash2Icon, tone: 'bg-muted text-muted-foreground' } : { icon: TriangleAlertIcon, tone: 'bg-warning/15 text-warning' }
    const footer = receipt.status === 'posting'
      ? <><Button type="button" disabled aria-busy="true" className={cn(BOX_BUTTON, 'max-md:flex-1')}>Posting…</Button>{next}<BoxReadMenu preview={preview} /></>
      : <>{fixes}{next}{settled ? null : <BoxReadMenu preview={preview}>{box.dismiss?.('menu')}</BoxReadMenu>}</>
    return (
      <div id={`decision-${id}`} data-slot="goal-review-receipt" data-message-id={id} data-status={receipt.status} className={cn('min-w-0 wrap-anywhere', receipt.status !== 'posting' && 'flex flex-col items-center py-8 text-center max-md:py-5')}>
        {receipt.status === 'posting' ? (
          <p role="status" className="flex items-center gap-2.5 rounded-xl bg-muted px-3.5 py-2.5 text-ui"><LoaderCircleIcon aria-hidden="true" className="size-4 shrink-0 animate-spin motion-reduce:animate-none" />{status}</p>
        ) : (
          <>
            <span className={cn('mb-3 grid size-14 shrink-0 place-items-center rounded-full', tone)}><Icon aria-hidden="true" className="size-6" /></span>
            <div role={settled ? 'status' : 'alert'} className="flex max-w-[44ch] flex-col gap-1.5 text-ui">
              <strong className="text-lead font-semibold">{receipt.status === 'posted' ? <span className="sr-only">Posted ✓ </span> : null}{heading}</strong>
              {posted ? <span className="text-muted-foreground first-letter:uppercase">{posted}</span> : null}
              {detail}
            </div>
            {receipt.status === 'posted' ? (
              <a href={receipt.reviewUrl} target="_blank" rel="noreferrer" className={cn(BOX_ACTION, 'mt-3 bg-muted text-foreground')}>View on GitHub <ExternalLinkIcon aria-hidden="true" /></a>
            ) : null}
            {receipt.status === 'failed' && receipt.prUrl ? (
              <a href={receipt.prUrl} target="_blank" rel="noreferrer" className={cn(BOX_ACTION, 'mt-3 bg-muted text-foreground')}>Open pull request <ExternalLinkIcon aria-hidden="true" /></a>
            ) : null}
            <div className="mt-2 flex max-w-full flex-col items-center gap-2 text-label empty:hidden [&_button]:min-h-8 max-md:[&_button]:min-h-11 [&_summary]:py-2 max-md:[&_summary]:py-3">{threads}{closure}{notes}</div>
          </>
        )}
        {nextSlot ? createPortal(
          <div className={cn(BOX_FOOTER, 'flex-row flex-wrap items-center gap-1.5 [&>button]:h-auto [&>button]:min-h-10 [&>button]:rounded-[11px] [&>button]:px-4 [&>button]:text-ui max-md:[&>button]:min-h-11 max-md:[&>button:first-child]:flex-1 pointer-coarse:[&>button]:min-h-11')}>{footer}</div>, nextSlot) : null}
      </div>
    )
  }

  return (
    <div id={`decision-${id}`} data-slot="goal-review-receipt" data-message-id={id} data-status={receipt.status} className="flex min-w-0 max-w-full flex-wrap items-center gap-x-3 gap-y-1 overflow-x-hidden wrap-anywhere rounded-xl border bg-card px-3 py-2 text-ui">
      <div role={receipt.status === 'failed' ? 'alert' : 'status'} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        {receipt.status === 'posting' ? <LoaderCircleIcon aria-hidden="true" className="size-4 shrink-0 animate-spin" /> : null}
        <strong className={revising ? 'shimmer font-semibold' : 'font-semibold'}>{status}</strong>
        {detail}
      </div>
      {receipt.status === 'posted' ? (
        <a href={receipt.reviewUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline underline-offset-2">
          View on GitHub <ExternalLinkIcon aria-hidden="true" className="size-3" />
        </a>
      ) : null}
      {threads}
      {closure}
      {fixes}
      {receipt.status === 'failed' && !receipt.retryable && receipt.prUrl ? (
        <a href={receipt.prUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline underline-offset-2">
          Open pull request <ExternalLinkIcon aria-hidden="true" className="size-3" />
        </a>
      ) : null}
      {next}
      {notes}
    </div>
  )
}

/** A failure's heading says what happened, not only that something failed. */
function failedTitle(receipt: Extract<ReviewPublishReceipt, { status: 'failed' }>) {
  if (receipt.failure === 'moved') return 'The pull request changed'
  if (receipt.failure === 'merged') return 'The pull request was merged'
  if (receipt.failure === 'closed') return 'The pull request is closed'
  if (!receipt.retryable) return 'Not sure the review was posted'
  return 'Review not posted'
}
