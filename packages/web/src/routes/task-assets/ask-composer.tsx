import { AtSignIcon, ListChecksIcon, LoaderCircleIcon, SendIcon, XIcon } from 'lucide-react'
import { useId, useState, type FormEvent, type KeyboardEvent } from 'react'

import type { ApiRun } from '@open-mercato/cezar-api-client'
import { IconTooltip } from '@/components/ui/icon-tooltip'
import { Button } from '@/components/ui/button'
import { useEnterInsertsNewline } from '@/lib/enter-key'
import { useKeyboardInsetVar } from '@/lib/keyboard-inset'
import { cn } from '@/lib/utils'

import { useActiveProviderAvailability } from '../task-thread/active-provider'
import { useDeliverPrompt } from '../task-thread/deliver-prompt'
import { useContinueAction } from '../task-thread/follow-up-engine'
import { DiffCommentChips } from '../task-thread/diff-comment-chips'
import { commentsRideWith, messageWithReview, type DiffComments } from '../task-thread/diff-comments'
import { askMessage, stepUpdatesMessage, type ArtifactReference, type StepUpdate } from './artifact-bridge'
import { dropPendingSteps, usePendingSteps } from './pending-steps'

/**
 * The composer docked under the Assets frame (spec 2026-10-22-html-artifacts-and-impact, R4). It
 * delivers through the chat composer's own seam — `useDeliverPrompt` with the thread's Continue —
 * so a live run takes `POST /messages` and a closed one is Continued exactly as the chat does.
 * A reference chip only labels the message; nothing leaves until the user presses Send. Step updates
 * a plan page reported are their own message with their own button, so typed text stays put.
 */
export function AssetsAskComposer({
  run,
  asset,
  reference,
  onClearReference,
  comments,
}: {
  run: ApiRun
  /** The open asset's name: held step updates belong to it. */
  asset: string
  reference: ArtifactReference | null
  onClearReference: () => void
  /** The run's review comments: they ride this message like the chat composer's (diff + asset). */
  comments?: Pick<DiffComments, 'all' | 'remove' | 'submit'>
}) {
  const continueAction = useContinueAction(run)
  const deliver = useDeliverPrompt(run, continueAction.continueWith)
  const activeProvider = useActiveProviderAvailability(run)
  const [text, setText] = useState('')
  const steps = usePendingSteps(run.id, asset)
  const [sending, setSending] = useState<'text' | 'steps' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const reasonId = useId()
  // A phone: short placeholders without the ⌘↵ hint, and the iOS keyboard lifts the form (`--kb`).
  const touch = useEnterInsertsNewline()
  useKeyboardInsetVar()

  // The chat composer's own condition (task-composer.tsx): a live session, a queued prompt, or a
  // closed run whose session can be reopened. Anything else cannot receive a message at all.
  const sessionOpen = run.status === 'running' || run.status === 'waiting'
  const queued = run.status === 'queued'
  const hasContinuation = !sessionOpen && !queued && continueAction.available
  if (!sessionOpen && !queued && !hasContinuation) return null
  if (run.worktreeLifecycle?.activeOperationId) return null

  const blockedReason =
    sessionOpen && !activeProvider.usable ? activeProvider.reason
    : hasContinuation && !continueAction.canContinue ? (continueAction.reason ?? 'No provider can continue this task.')
    : undefined
  const pending = comments?.all.length ?? 0
  const canSend = !blockedReason && sending === null && (text.trim() !== '' || pending > 0)

  const send = async (event?: FormEvent) => {
    event?.preventDefault()
    if (!canSend) return
    setSending('text')
    setError(null)
    try {
      const message = text.trim() === '' ? '' : askMessage(reference, text.trim())
      // A backend slash command takes the rest as its arguments: the comments wait for the next one.
      if (comments && pending > 0 && commentsRideWith(message, undefined)) {
        await comments.submit((held) => deliver(messageWithReview(message, held), []))
      } else {
        await deliver(message, [])
      }
      setText('')
      onClearReference()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setSending(null)
    }
  }

  const sendSteps = async () => {
    if (blockedReason || sending !== null || steps.length === 0) return
    setSending('steps')
    setError(null)
    try {
      await deliver(stepUpdatesMessage(asset, steps), [])
      dropPendingSteps(run.id, asset, steps)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setSending(null)
    }
  }

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) void send()
  }

  return (
    <form
      data-slot="assets-ask"
      aria-label="Ask about this asset"
      onSubmit={(event) => void send(event)}
      className="shrink-0 border-t border-border bg-background px-2 pt-2 pb-[calc(0.5rem+var(--kb,0px))] sm:px-3"
    >
      {steps.length > 0 ? (
        <PendingSteps
          steps={steps}
          continues={hasContinuation}
          sending={sending === 'steps'}
          disabled={Boolean(blockedReason) || sending !== null}
          onRemove={(step) => dropPendingSteps(run.id, asset, [step])}
          onSend={() => void sendSteps()}
        />
      ) : null}
      {reference ? (
        <span
          data-slot="assets-ask-ref"
          className="mb-1.5 inline-flex max-w-full items-center gap-1 rounded-full border border-border bg-muted py-0.5 pr-0.5 pl-2 text-meta"
        >
          <AtSignIcon aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
          <IconTooltip label={`${reference.ref} — ${reference.label}`}>
            <span className="truncate">
              <span className="font-mono text-muted-foreground">{reference.ref}</span> {reference.label}
            </span>
          </IconTooltip>
          <button
            type="button"
            data-action="assets-ask-ref-remove"
            aria-label="Remove reference"
            onClick={onClearReference}
            className="rounded-full p-0.5 text-muted-foreground hover:bg-background hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
          >
            <XIcon aria-hidden="true" className="size-3" />
          </button>
        </span>
      ) : null}
      {comments && pending > 0 ? (
        <div data-slot="assets-ask-comments" className="mb-1.5 flex flex-wrap gap-1.5">
          <DiffCommentChips runId={run.id} comments={comments.all} onRemove={comments.remove} />
        </div>
      ) : null}
      <div className="flex items-end gap-2">
        <textarea
          data-slot="assets-ask-input"
          aria-label={reference ? `Ask about ${reference.label || reference.ref}` : 'Ask the agent about this asset'}
          aria-describedby={blockedReason || error ? reasonId : undefined}
          rows={1}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onKeyDown}
          disabled={Boolean(blockedReason)}
          placeholder={
            touch ? (reference ? 'Ask or correct' : pending > 0 ? 'Add a message (optional)' : 'Ask about this report')
            : reference ? 'Ask or correct — ⌘↵ to send'
            : pending > 0 ? `Add a message, or send the ${pending === 1 ? 'comment' : `${pending} comments`} as they are — ⌘↵`
            : 'Ask the agent about this report — click an element to reference it'
          }
          // 16px below md: iOS zooms into any focused field smaller than that.
          className="max-h-32 min-h-9 min-w-0 flex-1 resize-y rounded-md border border-border bg-card px-2.5 py-2 text-base placeholder:text-muted-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none disabled:opacity-60 max-md:min-h-10 max-md:resize-none md:text-ui"
        />
        <Button type="submit" size="sm" data-action="assets-ask-send" disabled={!canSend} aria-busy={sending === 'text' || undefined} className="shrink-0 max-md:h-10">
          {sending === 'text' ? (
            <LoaderCircleIcon aria-hidden="true" className="motion-safe:animate-spin" />
          ) : (
            <SendIcon aria-hidden="true" />
          )}
          {hasContinuation ? 'Continue' : 'Send'}
        </Button>
      </div>
      {blockedReason || error ? (
        <p id={reasonId} data-slot="assets-ask-reason" className="mt-1 text-label text-muted-foreground">
          {error ?? blockedReason}
        </p>
      ) : null}
    </form>
  )
}

const STEP_STATUS: Record<StepUpdate['status'], { label: string; className: string }> = {
  done: { label: 'Done', className: 'text-success' },
  failed: { label: 'Failed', className: 'text-danger' },
  blocked: { label: 'Blocked', className: 'text-warning' },
  skipped: { label: 'Skipped', className: 'text-muted-foreground' },
}

/** `29 Dec 2026 at 16:54`, as plan pages write their dates; the "at" is spelled out because engines differ. */
function stepTime(at: string): string {
  const date = new Date(at)
  const day = date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
  return `${day} at ${date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`
}

/** What the page reported, in full: the user reads exactly what one click sends. */
function PendingSteps({
  steps,
  continues,
  sending,
  disabled,
  onRemove,
  onSend,
}: {
  steps: readonly StepUpdate[]
  /** The task has ended: sending continues it. */
  continues: boolean
  sending: boolean
  disabled: boolean
  onRemove: (step: StepUpdate) => void
  onSend: () => void
}) {
  return (
    <div data-slot="assets-steps" role="group" aria-label="Step updates not sent yet" className="mb-2 rounded-md border border-border bg-muted/50 p-2">
      <div className="flex items-center gap-2">
        <ListChecksIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <p className="min-w-0 flex-1 text-label">
          <span className="font-medium">
            {steps.length} step {steps.length === 1 ? 'update' : 'updates'} not sent yet
          </span>
          {continues ? <span className="text-muted-foreground"> · sending continues the task</span> : null}
        </p>
        <Button type="button" size="sm" data-action="assets-steps-send" disabled={disabled} aria-busy={sending || undefined} onClick={onSend} className="shrink-0 max-md:h-10">
          {sending ? <LoaderCircleIcon aria-hidden="true" className="motion-safe:animate-spin" /> : <SendIcon aria-hidden="true" />}
          Send to task
        </Button>
      </div>
      <ul className="mt-1.5 max-h-40 space-y-1 overflow-y-auto">
        {steps.map((step) => (
          <li key={`${step.plan}/${step.step}`} data-slot="assets-step" className="flex items-start gap-2 text-label">
            <span className={cn('w-14 shrink-0 font-medium', STEP_STATUS[step.status].className)}>{STEP_STATUS[step.status].label}</span>
            <span className="min-w-0 flex-1 break-words">
              <span className="mr-2 font-mono" title={`Plan ${step.plan}`}>{step.step}</span>
              <time dateTime={step.at} title={step.at} className="inline-block text-muted-foreground tabular-nums">{stepTime(step.at)}</time>
              {step.note === undefined ? null : <span className="whitespace-pre-wrap text-muted-foreground"> — {step.note}</span>}
            </span>
            <button
              type="button"
              data-action="assets-step-remove"
              aria-label={`Remove the update for ${step.step}`}
              disabled={sending}
              onClick={() => onRemove(step)}
              className="shrink-0 rounded-full p-0.5 text-muted-foreground hover:bg-background hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
            >
              <XIcon aria-hidden="true" className="size-3" />
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}
