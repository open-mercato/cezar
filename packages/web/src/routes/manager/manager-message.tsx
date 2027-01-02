import { BellRingIcon, CheckIcon, ChevronRightIcon, CircleAlertIcon, ClockIcon, MessageCircleQuestionIcon, PaperclipIcon, PlayIcon, PowerIcon, RotateCwIcon, XIcon } from 'lucide-react'
import { reviewReceiptError } from '@/api/review-receipts'
import { memo, useContext, createContext, useEffect, useRef, useState, useMemo, type ReactNode } from 'react'
import { Link } from 'react-router'

import { useQueryClient } from '@tanstack/react-query'

import { checkManager, managerAttachmentUrl, sendManagerMessage, stopManager, updateManagerReviewReceipt, useManagerChat } from '@/api/managers'
import { dismissOutboxMessage, type OutboxEntry } from '@/api/manager-outbox'
import { scheduleDismiss, undoDismiss, usePendingDismissals, useQuestions } from '@/api/questions'
import { ChatBranchChips } from '@/components/chat/chat-branch-chips'
import { ChatMessageBody } from '@/components/chat/chat-message-body'
import { ChatOriginContext, ManagerProjectsContext } from '@/components/chat/chat-reference-scope'
import { ChatAttachments } from '@/components/chat/chat-attachments'
import { CHAT_CHIP_CLASS } from '@/components/chat/chat-branch-chips'
import { CollapsibleMessage } from '@/components/chat/collapsible-message'
import { StatusDot } from '@/components/status-dot'
import { Button } from '@/components/ui/button'
import { toast } from '@/components/ui/toaster'
import { ReconnectCard, ReconnectedLine } from '@/components/reconnect/reconnect-card'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { StaticChip } from '@/components/chip'
import {
  checkFailureCause,
  managerMessageTime,
  type ManagerOrigin,
  type ManagerReferenceProject,
} from '@/lib/managers'
import { cn } from '@/lib/utils'
import { trackManagerMessageSent, trackManagerQuestionAnswered } from '@/lib/manager-telemetry'
import { ReviewPublishReceiptLine } from '@/routes/new-view/goal/review-publish-receipt'
import { landingText } from '@/routes/new-view/landing'
import { goalPath, workspaceSettingsPath } from '@/routes/new-view/paths'
import { continueFromReviewReport } from '@/routes/new-view/pr-task-reuse'
import { hasPublishDrafts } from '@/routes/task-thread/draft-selection'
import { AskForm } from '@/routes/task-thread/ask-card'
import { isRereviewingAskId, useRereviewTick } from '@/routes/task-thread/publish-revise'
import { forgetAskSelections } from '@/routes/task-thread/ask-selections'
import { AskAnswerSummary, askAnswerLines } from '@/routes/task-thread/ask-answer-summary'
import { DismissQuestionButton, inboxQuestionClosure } from '@/routes/questions/dismiss-question-button'
import { DismissingNote, QuietClosedAsk, StaleNote } from '@/routes/questions/question-states'
import {
  newerAskCardId,
  questionKey,
  reviewPublishChoice,
  type ReviewPublishReceipt,
  type QuestionClosed,
  type QuestionStale,
  type ManagerAsk,
  type ManagerActivityNotice,
  type ManagerCommand,
  type ManagerMessage,
} from '@open-mercato/cezar-api-client'

import { ActionCard, type DecideAction } from './manager-approval'
import { DecisionSources } from './decision-sources'
import { ManagerCard } from './manager-card'
import { ManagerAskText } from './manager-reference'
import { taskPath } from './manager-session-card'
import { ReplyUsageNote, type ReplyUsage } from './manager-plan-usage'
import { AgentSwitchNotice, ReplyAgentLabel } from './manager-agent-chain'

export { PrTitlesContext, usePrTitles } from './manager-reference'

function CommandRow({ command }: { command: ManagerCommand }) {
  return (
    <li className="rounded-md border border-border bg-muted/30 px-2.5 py-1.5">
      <p className={cn('font-mono text-xs break-words', command.isError && 'text-danger')}>{command.summary}</p>
      {command.output ? (
        <pre className="mt-1 max-h-48 overflow-auto font-mono text-micro whitespace-pre-wrap text-muted-foreground">{command.output}</pre>
      ) : null}
    </li>
  )
}

/** "Ran 2 commands ▸" */
export function CommandsRow({ commands }: { commands: readonly ManagerCommand[] }) {
  const [open, setOpen] = useState(false)
  if (commands.length === 0) return null
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="mb-2" data-slot="manager-commands">
      <CollapsibleTrigger className="inline-flex items-center gap-1 rounded-sm pointer-coarse:min-h-11 text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50">
        Ran {commands.length} {commands.length === 1 ? 'command' : 'commands'}
        <ChevronRightIcon aria-hidden="true" className={cn('size-3.5 transition-transform', open && 'rotate-90')} />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <ul className="mt-1.5 flex flex-col gap-1">
          {commands.map((command) => <CommandRow key={command.id} command={command} />)}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  )
}

export { askAnswerLines }

/** User messages an answered card above them already shows: drawn once, on the card. */
export function answersShownOnCard(messages: readonly ManagerMessage[]): ReadonlySet<string> {
  const shown = new Set<string>()
  messages.forEach((message, index) => {
    const next = messages[index + 1]
    if (message.kind !== 'assistant' || !message.ask || message.askAnswer === undefined || next?.kind !== 'user') return
    if (next.attachments?.length || next.text !== message.askAnswer) return
    if (askAnswerLines(message.ask, next.text)) shown.add(next.id)
  })
  return shown
}

/** A `CEZ:ASK` card. Answering is just the user's next message, so the composer answers it too. */
function ManagerQuestions({
  origin,
  messageId,
  ask,
  answer,
  answerOnCard,
  source,
  closed: closedOnServer,
  stale,
  superseded = false,
  receipt,
  advanced,
}: {
  origin: ManagerOrigin
  messageId: string
  ask: ManagerAsk
  source: ReactNode
  answer: string | undefined
  /** Closed without a card answer (Questions inbox): one quiet line instead of the form. */
  closed?: QuestionClosed | undefined
  /** Suspected out of date: the card stays open, with the amber note. */
  stale?: QuestionStale | undefined
  /** The next row is this answer and is not drawn: the card says it instead. */
  answerOnCard: boolean
  /** Re-asked in full by a later card, in history written before the server closed it (#2307). */
  superseded?: boolean
  receipt?: ReviewPublishReceipt | undefined
  advanced?: boolean | undefined
}) {
  const managerId = origin.id
  const chatActions = useContext(ManagerChatActionsContext)
  // Read the chat the parent already loaded. Fetching here would fire a second /messages on every
  // isolated card (and on every test that stubs fetch for Send).
  const chat = useManagerChat(managerId, false)
  const newerId = newerAskCardId(chat.messages, messageId)
  const newerCardHref = newerId ? `#decision-${newerId}` : undefined
  useRereviewTick()
  const key = questionKey({ kind: 'manager', managerId, messageId })
  const closedInInbox = inboxQuestionClosure(useQuestions(false).data, key)
  const closed = closedOnServer ?? closedInInbox ?? (superseded ? { reason: 'replaced' as const, at: '' } : undefined)
  const [isPending, setPending] = useState(false)
  const [error, setError] = useState<string>()
  const [editing, setEditing] = useState<string>()
  const [localAnswer, setLocalAnswer] = useState<string | undefined>()
  const effectiveAnswer = answer ?? localAnswer
  const effectiveAnswerOnCard = answerOnCard || localAnswer !== undefined
  const card = useMemo(() => ({
    id: messageId,
    questions: ask.questions,
    ...(ask.preview ? { preview: ask.preview } : {}),
    ...(ask.prEnded ? { prEnded: ask.prEnded } : {}),
    ...(ask.assets ? { assets: ask.assets } : {}),
    ...(ask.about ? { about: ask.about } : {}),
  }), [messageId, ask])
  const answered = useRef<HTMLDivElement>(null)
  // Answered from this card: its chips unmount, so focus lands on what replaced them.
  const sentHere = useRef(false)
  useEffect(() => {
    if (effectiveAnswer === undefined || receipt) return
    forgetAskSelections(managerId, card)
    if (!sentHere.current) return
    sentHere.current = false
    const active = document.activeElement
    if (!active || active === document.body || !active.isConnected) answered.current?.focus({ preventScroll: true })
  }, [effectiveAnswer, card, managerId, receipt])
  const queryClient = useQueryClient()
  const dismissing = usePendingDismissals().find((entry) => entry.key === key && !entry.error)
  const lines = effectiveAnswer !== undefined && effectiveAnswerOnCard ? askAnswerLines(ask, effectiveAnswer) : null
  if (effectiveAnswer === undefined && closed) {
    const answeredIn = closed.answeredIn?.startsWith('task:') ? closed.answeredIn.slice('task:'.length).split('/') : undefined
    return (
      <QuietClosedAsk
        id={`decision-${messageId}`}
        closed={closed}
        questions={ask.questions}
        asker="manager"
        // History closed before the server recorded `replacedBy` still links the card that replaced it.
        link={closed.reason === 'replaced' && (closed.replacedBy ?? newerId) ? (
          <Link to={{ hash: `#decision-${encodeURIComponent((closed.replacedBy ?? newerId)!)}` }} data-slot="ask-closed-newer" className="font-medium text-foreground underline underline-offset-4">Go to the newer question ↓</Link>
        ) : answeredIn?.length === 2 ? (
          <Link to={`${taskPath(answeredIn[0]!, answeredIn[1]!)}/chat`} className="font-medium text-foreground underline underline-offset-4">Open task</Link>
        ) : undefined}
      />
    )
  }
  if (effectiveAnswer === undefined && dismissing) return <DismissingNote label={dismissing.label} onUndo={() => undoDismiss(key)} />
  if (!receipt && lines) {
    return (
      <div
        ref={answered}
        id={`decision-${messageId}`}
        tabIndex={-1}
        data-slot="manager-ask"
        data-resolved="true"
        className="flex max-w-full flex-col gap-2 rounded-lg border border-border bg-card px-3 py-2 text-xs text-muted-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
      >
        <span className="flex items-center gap-1.5">
          <CheckIcon aria-hidden="true" className="size-3.5 shrink-0 text-success" />
          Answered
        </span>
        <ManagerAskText ask={ask} origin={origin}>
          <AskAnswerSummary questions={ask.questions} lines={lines} slot="manager-ask-answers" />
        </ManagerAskText>
      </div>
    )
  }
  if (!receipt && effectiveAnswer !== undefined) {
    return (
      <div
        ref={answered}
        id={`decision-${messageId}`}
        tabIndex={-1}
        data-slot="manager-ask"
        data-resolved="true"
        className="inline-flex max-w-full flex-wrap items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-2 text-xs text-muted-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
      >
        {/* Answered in other words (typed, or with files): that message below says it (#2038 walk). */}
        <CheckIcon aria-hidden="true" className="size-3.5 shrink-0 text-success" />
        <span>Answered<span className="sr-only">:</span></span>
        <ul data-slot="manager-ask-topics" className="flex min-w-0 flex-wrap gap-1.5">
          {ask.questions.map((question, index) => <li key={index} className="flex min-w-0 max-w-full"><StaticChip>{question.header}</StaticChip></li>)}
        </ul>
      </div>
    )
  }
  const send = async (text: string) => {
    // Post selected and Discard publish through the receipt on every drafts card, as the goal's
    // reply line does; sent as a reply, the server refuses them as typed (#2616 walk).
    if (hasPublishDrafts(ask.preview) && reviewPublishChoice(text)) {
      setPending(true)
      setError(undefined)
      try {
        const replaceAttemptId = receipt?.status === 'failed' && receipt.retryable ? receipt.attemptId : undefined
        await updateManagerReviewReceipt(queryClient, managerId, messageId, {
          operation: 'submit', answer: text, ...(ask.preview ? { preview: ask.preview } : {}), ...(replaceAttemptId ? { replaceAttemptId } : {}),
        })
        return undefined
      } catch (failure) {
        const message = reviewReceiptError(failure)
        setError(message)
        return message
      } finally {
        setPending(false)
      }
    }
    const reactivate = chatActions.confirmReactivate
    if (reactivate && !(await reactivate(text))) {
      const message = `Not sent: ${origin.name} is still inactive. Dismiss closes the question without waking it.`
      setError(message)
      return message
    }
    sentHere.current = true
    setPending(true)
    setError(undefined)
    try {
      await sendManagerMessage(managerId, text, undefined, messageId, reactivate ? { reactivate: true } : undefined)
      setLocalAnswer(text)
      trackManagerMessageSent('question_card', false)
      trackManagerQuestionAnswered('card')
      return undefined
    } catch (failure) {
      sentHere.current = false
      const message = failure instanceof Error ? failure.message : 'Your answer did not reach the manager.'
      setError(message)
      return message
    } finally {
      setPending(false)
    }
  }
  if (!receipt && effectiveAnswer === undefined && !closed && isRereviewingAskId(ask.id, ask.preview)) return null
  // Revise notes go where the drafts came from: the review task that drafted them, else the manager.
  const revise = !receipt && ask.id && hasPublishDrafts(ask.preview) ? {
    askId: ask.id,
    send: (text: string) => (ask.preview?.report ? continueFromReviewReport(ask.preview, text) : sendManagerMessage(managerId, text)),
  } : undefined
  if (newerCardHref && !receipt && hasPublishDrafts(ask.preview)) {
    return (
      <p data-slot="publish-replaced" className="min-w-0 wrap-anywhere text-ui text-muted-foreground">
        Replaced, <a href={newerCardHref} className="font-medium text-foreground underline underline-offset-4">open the newer card</a>
      </p>
    )
  }
  if (receipt) {
    const editActive = receipt.status === 'failed' && receipt.retryable && editing === receipt.attemptId
    const next = () => {
      const row = document.getElementById(`decision-${messageId}`)
      const questions = [...(row?.closest('[data-slot="manager-transcript"]') ?? document).querySelectorAll<HTMLElement>('[data-slot="manager-ask"][data-resolved="false"]')]
      const target = questions.find((card) => row && (row.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING))
        ?? questions[0]
      target?.scrollIntoView({ block: 'center' })
      target?.focus({ preventScroll: true })
    }
    return (
      <div className="flex flex-col gap-2">
        <ReviewPublishReceiptLine id={messageId} managerId={managerId} receipt={receipt} showNext={!advanced} onNext={next}
          onEdit={receipt.status === 'failed' ? () => setEditing(receipt.attemptId) : undefined} />
        {editActive || (!advanced && receipt.status === 'posting') ? (
          <fieldset disabled={!editActive} className="min-w-0">
            <AskForm key={editActive ? 'edit' : 'posting'} ask={card} ownerId={managerId} delivery={{ mode: 'live', isPending, ...(error ? { error } : {}), send }}
              initialReviewAnswer={answer} asker="Review choices" framed={false} newerCardHref={newerCardHref} />
          </fieldset>
        ) : null}
      </div>
    )
  }
  return (
    <ManagerCard
      id={`decision-${messageId}`}
      tabIndex={-1}
      data-slot="manager-ask"
      data-resolved="false"
      data-message-id={messageId}
      icon={<MessageCircleQuestionIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />}
      title="Your decision"
      status={<><StatusDot tone="info" />Open</>}
    >
      {stale ? <StaleNote detail={stale.detail} disabled={isPending} onDismiss={() => scheduleDismiss(queryClient, key, ask.questions[0]?.header ?? 'Question')} /> : null}
      {source}
      {/* The card draws the box and the status, so the form is unframed; its "Other…" and "Need more
          info" chips per question are the design's ghost actions. */}
      <ManagerAskText ask={ask} origin={origin}>
        <AskForm
          ask={card}
          ownerId={managerId}
          delivery={{ mode: 'live', isPending, ...(error ? { error } : {}), send }}
          asker="Your decision"
          framed={false}
          questionKey={key}
          inboxKeys={[key]}
          rereviewAskId={ask.id}
          {...(revise ? { revise, reviseTarget: ask.preview?.report ? 'the review task' : 'the manager' } : {})}
          // A re-ask is a new message on the same card id: key versions by the id, as the goal does.
          {...(ask.id ? { versionKey: `${managerId}:${ask.id}` } : {})}
          newerCardHref={newerCardHref}
          extraActions={stale ? undefined : <DismissQuestionButton questionKey={key} disabled={isPending} />}
        />
      </ManagerAskText>
    </ManagerCard>
  )
}

/** A reply with no words yet: without it the row is a bare timestamp, and a phone keyboard hides
 *  the footer spinner. Not a live region — the announcer speaks once the reply settles. */
function Thinking() {
  return (
    <p data-slot="manager-thinking" className="text-sm text-muted-foreground">
      <span className="inline-block shimmer working-shimmer">Thinking</span>
      <span className="sr-only">…</span>
    </p>
  )
}

function AssistantMessage({
  message,
  origin,
  answerOnCard,
  superseded = false,
  authLive = true,
  onRetry,
  planUsage,
}: {
  message: Extract<ManagerMessage, { kind: 'assistant' }>
  origin: ManagerOrigin
  answerOnCard: boolean
  superseded?: boolean
  /** The newest failure on its account: the live card. Older ones collapse to a quiet line. */
  authLive?: boolean
  onRetry?: (() => void) | undefined
  /** This reply's plan-limit estimate; absent when the ledger has none (never shown as 0). */
  planUsage?: ReplyUsage | undefined
}) {
  const goalPointer = message.taskReport?.goal ?? message.taskNotify?.goal ?? message.prWatch?.goal
  return (
    <article data-slot="manager-assistant" data-message-id={message.id} className="min-w-0">
      <p data-slot="manager-message-meta" className="mb-1 flex items-baseline gap-2 text-xs text-muted-foreground">
        {message.turn === 'job' && message.jobName ? <span className="font-medium">{message.automationReport ? 'Automation' : 'Job'}: {message.jobName}</span> : null}
        {message.taskReport || message.taskNotify ? <span className="font-medium">Task update</span> : message.prWatch ? <span className="font-medium">PR watch</span> : message.turn === 'watch' ? <span className="font-medium">Watch check</span> : null}
        <time dateTime={message.at} title={new Date(message.at).toLocaleString()}>{managerMessageTime(message.at)}</time>
        <ReplyAgentLabel message={message} />
      </p>
      {message.important ? (
        <p data-slot="manager-important" className="mb-1 flex items-center gap-1.5 text-xs font-semibold text-foreground">
          <BellRingIcon aria-hidden="true" className="size-3.5 text-pending-strong" />
          {message.headline ?? 'Important'}
        </p>
      ) : null}
      <CommandsRow commands={message.commands} />
      {message.streaming && message.text.trim() === '' ? <Thinking /> : null}
      <ClampedBody clamp={message.taskReport !== undefined && isLong(message.text)}>
        <ChatMessageBody text={message.text} commands={message.commands} streaming={message.streaming === true} />
      </ClampedBody>
      {/* A task no user message started (an opening brief) chips under the reply that started it. */}
      <ChatBranchChips messageId={message.id} align="start" />
      {goalPointer ? (
        // The card lives in the goal's chat (item-f3b833): this is only the way there.
        <Link
          to={`${goalPath(origin.id, goalPointer.id)}#message-${encodeURIComponent(message.id)}`}
          data-slot="manager-task-report-goal"
          aria-label={`Open the update in the goal chat ${goalPointer.title}`}
          className={cn(CHAT_CHIP_CLASS, 'mt-1.5')}
        >
          <span className="shrink-0">→ Goal:</span>
          <span className="min-w-0 truncate">{goalPointer.title}</span>
        </Link>
      ) : null}
      {message.stackedAsks?.map((stacked, index) => (
        // Recovered by the server from an old reply's text: read-only, never a live form.
        <div key={`stacked-${index}`} data-slot="manager-stacked-ask" className="mt-3 min-w-0 w-full max-w-2xl">
          <ManagerQuestions source={null} origin={origin} messageId={`${message.id}-stacked-${index}`} ask={stacked.ask} answer={undefined} answerOnCard={false} closed={stacked.closed} />
        </div>
      ))}
      {message.ask ? (
        <div className="mt-3 min-w-0 w-full max-w-2xl">
          <ManagerQuestions source={<DecisionSources message={message} origin={origin} />} origin={origin} messageId={message.id} ask={message.ask} answer={message.askAnswer} answerOnCard={answerOnCard} closed={message.askClosed} stale={message.askStale} superseded={superseded} receipt={message.reviewPublishReceipt} advanced={message.reviewPublishAdvanced} />
        </div>
      ) : null}
      {message.stopped ? <p className="mt-1 text-sm text-muted-foreground italic">Response stopped.</p> : null}
      {message.resumeAt || message.usageLimit ? <ResumeHint managerId={origin.id} message={message} /> : null}
      {message.authFailure && message.turn === 'chat' ? (
        // The reconnect card replaces the red line (spec 2026-11-18-inline-account-reconnect).
        authLive ? (
          <ReconnectCard provider={message.authFailure.provider} profileId={message.authFailure.profileId} place="manager" since={message.at} />
        ) : (
          <ReconnectedLine provider={message.authFailure.provider} profileId={message.authFailure.profileId} signedOutHere />
        )
      ) : message.reconnectedAt ? (
        <ReconnectedLine provider={message.reconnectedFrom?.provider} profileId={message.reconnectedFrom?.profileId} at={message.reconnectedAt} resumed={!message.notResumed} />
      ) : message.usageLimit ? null : message.error && message.turn !== 'chat' ? (
        <CheckFailedCard managerId={origin.id} turn={message.turn} jobName={message.jobName} error={message.error} at={message.at} />
      ) : message.error ? (
        // No `role="alert"`: a chat opened on old failures must not shout them all; the announcer says new ones.
        <p data-slot="manager-error" className="mt-1 flex items-start gap-1.5 text-sm text-danger">
          <CircleAlertIcon aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
          <span>
            {message.error}
            {onRetry ? (
              <>
                {' '}
                <button type="button" data-action="manager-retry" className="font-medium text-foreground underline underline-offset-2 outline-none hover:no-underline focus-visible:ring-[3px] focus-visible:ring-ring/50" onClick={onRetry}>
                  Try again
                </button>
              </>
            ) : null}
          </span>
        </p>
      ) : null}
      {planUsage && !message.streaming ? <ReplyUsageNote usage={planUsage} /> : null}
    </article>
  )
}

/** What the chat around a row can do for it: open the gear on the account picker. Absent in a
 *  bare render, where the button that needs it stays away. */
export interface ManagerChatActions {
  switchAccount?: () => void
  /** Set while the manager is inactive: confirm reactivating it for this answer (spec 2026-11-19-manager-deactivate). */
  confirmReactivate?: (answer: string) => Promise<boolean>
}

export const ManagerChatActionsContext = createContext<ManagerChatActions>({})

/**
 * A watch or job turn that failed (design, Proposal 10): a cause in words, the raw message under
 * it, and the two things the user can do. Replaces the red line that said "claude CLI exited with
 * code 1" under "Watch check". The next check retries by itself (spec, Watching).
 */
function CheckFailedCard({ managerId, turn, jobName, error, at }: { managerId: string; turn: 'watch' | 'job'; jobName: string | undefined; error: string; at: string }) {
  const cause = checkFailureCause(error)
  const actions = useContext(ManagerChatActionsContext)
  const [retrying, setRetrying] = useState(false)
  const retry = () => {
    setRetrying(true)
    checkManager(managerId)
      .then(() => toast('Check started'))
      .catch((error: unknown) => toast(error instanceof Error ? error.message : String(error), { tone: 'danger' }))
      .finally(() => setRetrying(false))
  }
  return (
    <ManagerCard
      data-slot="manager-check-failed"
      data-cause={cause.kind}
      aria-label={turn === 'job' ? 'Job failed' : 'Check failed'}
      tone="danger"
      className="mt-2"
      icon={<StatusDot tone="danger" />}
      title={turn === 'job' ? `Job failed${jobName ? `: ${jobName}` : ''}` : 'Check failed'}
      status={<time dateTime={at}>{managerMessageTime(at)}</time>}
      actions={(
        <>
          <Button variant="outline" size="sm" disabled={retrying} onClick={retry}>Retry now</Button>
          {cause.switchAccount && actions.switchAccount ? (
            <Button variant="ghost" size="sm" onClick={actions.switchAccount}>Switch account</Button>
          ) : null}
        </>
      )}
    >
      <p>{cause.sentence} {turn === 'job' ? 'It runs again on its own interval.' : 'The next check retries.'}</p>
      <p data-slot="manager-check-failed-raw" className="font-mono text-xs break-words text-muted-foreground">{error}</p>
    </ManagerCard>
  )
}

const CLAMP_LINES = 8
const CLAMP_CHARS = 600

/** A task card's final message can run long: the first lines, then the rest on request. */
const isLong = (text: string): boolean => text.length > CLAMP_CHARS || text.split('\n').length > CLAMP_LINES

function ClampedBody({ clamp, children }: { clamp: boolean; children: ReactNode }) {
  const [expanded, setExpanded] = useState(false)
  if (!clamp) return <>{children}</>
  return (
    <div data-slot="manager-task-report" data-expanded={expanded}>
      <div className={cn('relative', !expanded && 'max-h-56 overflow-hidden')}>
        {children}
        {expanded ? null : <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-background" />}
      </div>
      <button
        type="button"
        data-action="manager-task-report-expand"
        aria-expanded={expanded}
        onClick={() => setExpanded((open) => !open)}
        className="mt-1 text-xs font-medium text-foreground underline decoration-border underline-offset-2 hover:decoration-foreground"
      >
        {expanded ? 'Show less' : 'Show the whole message'}
      </button>
    </div>
  )
}

/** A usage limit ended the turn: it is waiting, not broken — the task view's auto-resume hint. */
function ResumeHint({ managerId, message }: { managerId: string; message: Extract<ManagerMessage, { kind: 'assistant' }> }) {
  const { resumeAt: at, usageLimit } = message
  const { switchAccount } = useContext(ManagerChatActionsContext)
  const [pending, setPending] = useState(false)
  const format = (stamp: string) => new Date(stamp).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'long' })
  const accounts = usageLimit?.accounts ?? []
  const quota = accounts.every(({ reason }) => reason === 'usage-limit' || reason === 'held')
  const first = accounts.find(({ resetAt }) => resetAt === at)
  const cancel = () => {
    setPending(true)
    stopManager(managerId)
      .then(() => toast('This manager will not resume itself'))
      .catch((error: unknown) => toast(error instanceof Error ? error.message : String(error), { tone: 'danger' }))
      .finally(() => setPending(false))
  }
  return (
    <aside aria-label="Manager agent usage limit" data-slot="manager-resume-hint" className="mt-2 space-y-2 rounded-md border border-border p-3 text-sm text-muted-foreground">
      <p className="flex items-center gap-2 font-medium text-foreground">
        <StatusDot tone="pending" pulse={Boolean(at)} />
        {accounts.length > 1 ? quota ? 'All manager agent accounts are out of limits.' : 'No configured manager agent account can take this turn.' : 'Manager agent usage limit reached.'}
      </p>
      {at ? (
        <p>
          {message.turn === 'chat' ? 'Your message is queued. The manager' : 'The manager'} resumes automatically at{' '}
          <time dateTime={at} className="font-medium text-foreground">{format(at)}</time>
          {first ? ` (${first.agent.runner} · ${first.agent.label ?? first.agent.profileId})` : null}.
        </p>
      ) : null}
      {(at || message.error) && accounts.length ? (
        <ul className="space-y-1">
          {accounts.map(({ agent, reason, resetAt }) => (
            <li key={agent.slot}>
              {agent.runner} · {agent.label ?? agent.profileId}{' '}
              {resetAt ? <>resets at <time dateTime={resetAt}>{format(resetAt)}</time></>
                : reason === 'usage-limit' || reason === 'held' ? 'has no reported reset time'
                  : reason === 'auth' ? 'needs sign-in' : reason === 'billing' ? 'is out of credit' : 'is unavailable'}
            </li>
          ))}
        </ul>
      ) : null}
      {/* A cleared hold keeps `usageLimit` only so it never reads as an answer: no stale action. */}
      {at || message.error ? <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {switchAccount ? (
          <Button type="button" size="sm" variant="outline" onClick={switchAccount}>Choose an agent account</Button>
        ) : (
          <Link className="font-medium text-foreground underline underline-offset-2" to={`${workspaceSettingsPath(managerId)}?agent=pick#agent`}>Choose an agent account</Link>
        )}
        {at ? <button
        type="button"
        data-action="manager-resume-cancel"
        disabled={pending}
        onClick={cancel}
        className="font-medium text-foreground underline decoration-border underline-offset-2 hover:decoration-foreground disabled:opacity-50"
      >
        Don’t resume
        </button> : null}
      </div> : null}
    </aside>
  )
}

/** One chat row. Memoized: a streaming reply re-renders only the message that grew. */
/** Classic chat's "where it went" under a message a manager turn filed (item-a7bf0f), linked to its goal. */
export function ManagerLandedLine({ message, workspaceId }: { message: ManagerMessage; workspaceId: string }) {
  if (message.kind !== 'user' || !message.landed) return null
  return (
    <p data-slot="manager-landed" className="-mt-2 flex items-center justify-end gap-1.5 text-xs text-muted-foreground">
      <CheckIcon className="size-3" aria-hidden="true" />
      <Link to={goalPath(workspaceId, message.landed.goalId)} className="underline decoration-foreground/30 underline-offset-2 hover:text-foreground">{landingText(message.landed)}</Link>
    </p>
  )
}

export const ManagerMessageRow = memo(function ManagerMessageRow({
  message,
  origin,
  onDecide,
  projects,
  answerOnCard = false,
  superseded = false,
  authLive = true,
  onRetry,
  planUsage,
  queued = false,
}: {
  message: ManagerMessage
  origin: ManagerOrigin
  /** False for an older failure on an account whose newest failure draws the live card. */
  authLive?: boolean
  /** Sends the question again; only the newest failed chat reply has one. */
  onRetry?: (() => void) | undefined
  /** An answered card whose answer, the next message, is drawn here and not as its own row. */
  answerOnCard?: boolean
  /** Connected projects: what a bare `#12` or a GitHub URL resolves against. */
  projects?: readonly ManagerReferenceProject[]
  /** Whether this question card is superseded by a newer card with the same header. */
  superseded?: boolean
  /** This reply's plan-limit estimate (spec 2026-11-20-manager-plan-usage-popover, restored 2026-11-22). */
  planUsage?: ReplyUsage | undefined
  /** Quiet hint when the user's message is already saved on the server while the agent finishes an earlier turn. */
  queued?: boolean
  onDecide: DecideAction
}) {
  const inheritedProjects = useContext(ManagerProjectsContext)
  return (
    <ManagerProjectsContext.Provider value={projects ?? inheritedProjects}>
      <ChatOriginContext.Provider value={origin}>
        <MessageBody message={message} origin={origin} onDecide={onDecide} answerOnCard={answerOnCard} superseded={superseded} authLive={authLive} onRetry={onRetry} planUsage={planUsage} queued={queued} />
      </ChatOriginContext.Provider>
    </ManagerProjectsContext.Provider>
  )
})

/** Optimistic outgoing user message: shown the moment Send is pressed, reconciled by `clientId` on delivery. */
export const OptimisticUserMessageRow = memo(function OptimisticUserMessageRow({
  entry,
}: {
  entry: OutboxEntry
}) {
  const [retrying, setRetrying] = useState(false)
  const failed = entry.status === 'failed'
  const handleRetry = () => {
    if (retrying) return
    setRetrying(true)
    void entry.retry().catch(() => {}).finally(() => setRetrying(false))
  }
  return (
    <div data-slot="manager-user" data-optimistic="true" data-client-id={entry.clientId} data-send-status={entry.status} className="flex flex-col items-end gap-2">
      {entry.text ? (
        <div
          data-slot="manager-user-bubble"
          className={cn(
            'min-w-0 max-w-[80%] rounded-xl bg-muted px-4 py-2.5 text-sm wrap-anywhere md:max-w-[75%] transition-opacity',
            !failed && 'opacity-80',
            failed && 'border border-danger/30',
          )}
        >
          <CollapsibleMessage text={entry.text}>
            <ChatMessageBody text={entry.text} user />
          </CollapsibleMessage>
        </div>
      ) : null}
      {entry.attachments.length > 0 ? (
        <div data-slot="optimistic-attachments" className="flex max-w-[80%] flex-wrap justify-end gap-2 md:max-w-[75%]">
          {entry.attachments.map((attachment, index) => (
            attachment.previewUrl ? (
              <img
                key={`${attachment.name}-${index}`}
                src={attachment.previewUrl}
                alt={attachment.name}
                className={cn('max-h-36 max-w-48 rounded-lg border border-border object-cover', !failed && 'opacity-80')}
              />
            ) : (
              <span
                key={`${attachment.name}-${index}`}
                className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-border bg-muted/60 px-2.5 py-1 text-xs text-muted-foreground"
              >
                <PaperclipIcon aria-hidden="true" className="size-3 shrink-0" />
                <span className="truncate">{attachment.name}</span>
              </span>
            )
          ))}
        </div>
      ) : null}
      {failed ? (
        <p data-slot="manager-user-status" data-status="failed" className="-mt-1 flex flex-wrap items-center justify-end gap-2 text-xs text-danger">
          <span className="inline-flex items-center gap-1">
            <CircleAlertIcon aria-hidden="true" className="size-3 shrink-0" />
            Not sent
          </span>
          <button
            type="button"
            data-action="retry-send"
            disabled={retrying}
            onClick={handleRetry}
            className="inline-flex items-center gap-1 font-medium text-foreground underline decoration-border underline-offset-2 hover:decoration-foreground disabled:opacity-50"
          >
            <RotateCwIcon aria-hidden="true" className="size-3" />
            Retry
          </button>
          <button
            type="button"
            data-action="dismiss-send"
            aria-label="Dismiss unsent message"
            onClick={() => dismissOutboxMessage(entry.threadKey, entry.clientId)}
            className="inline-flex items-center text-muted-foreground hover:text-foreground"
          >
            <XIcon aria-hidden="true" className="size-3" />
          </button>
        </p>
      ) : (
        <p data-slot="manager-user-status" data-status="sending" className="-mt-1 text-xs text-muted-foreground">
          Sending…
        </p>
      )}
    </div>
  )
})

function MessageBody({
  message,
  origin,
  onDecide,
  answerOnCard,
  superseded,
  authLive,
  onRetry,
  planUsage,
  queued,
}: {
  message: ManagerMessage
  origin: ManagerOrigin
  onRetry: (() => void) | undefined
  planUsage: ReplyUsage | undefined
  answerOnCard: boolean
  superseded: boolean
  authLive: boolean
  queued: boolean
  onDecide: DecideAction
}) {
  switch (message.kind) {
    case 'user':
      return (
        <div data-slot="manager-user" data-message-id={message.id} className="flex flex-col items-end gap-2">
          {message.via ? (
            <p data-slot="manager-user-via" className="-mb-1 text-xs text-muted-foreground">
              You, in {message.via === 'the workspace chat' ? message.via : `“${message.via}”`}
            </p>
          ) : null}
          {message.text ? (
            <div data-slot="manager-user-bubble" className="min-w-0 max-w-[80%] rounded-xl bg-muted px-4 py-2.5 text-sm wrap-anywhere md:max-w-[75%]">
              <CollapsibleMessage text={message.text}>
                <ChatMessageBody text={message.text} user />
              </CollapsibleMessage>
            </div>
          ) : null}
          {/* Below the bubble, as in the prototype (chip variant A). */}
          <ChatBranchChips messageId={message.id} />
          {message.attachments ? (
            <ChatAttachments surface="manager" attachments={message.attachments.map(({ file, name }) => ({
              url: managerAttachmentUrl(origin.id, file), file, name,
            }))} />
          ) : null}
          {queued ? (
            <p data-slot="manager-user-queued" className="-mt-1 text-xs text-muted-foreground">
              Queued
            </p>
          ) : null}
        </div>
      )
    case 'assistant':
      return <AssistantMessage message={message} origin={origin} answerOnCard={answerOnCard} superseded={superseded} authLive={authLive} onRetry={onRetry} planUsage={planUsage} />
    case 'action':
      return <ActionCard origin={origin} message={message} onDecide={onDecide} />
    case 'notice':
      if (message.activity) return <ActivityNotice at={message.at} activity={message.activity} />
      if (message.agentSwitch) return <AgentSwitchNotice message={message} managerId={origin.id} />
      if (message.goalLink) {
        return (
          <p data-slot="manager-notice" className="text-center text-xs text-muted-foreground">
            <Link to={goalPath(message.goalLink.workspaceId, message.goalLink.goalId)} data-slot="manager-notice-goal" className="underline decoration-foreground/30 underline-offset-2 hover:text-foreground">{message.text}</Link>
          </p>
        )
      }
      return <p data-slot="manager-notice" className="text-center text-xs text-muted-foreground">{message.text}</p>
  }
}

const count = (value: number | undefined, noun: string) => (value === undefined ? null : <span><b className="font-semibold text-foreground">{value}</b> {noun}{value === 1 ? '' : 's'}</span>)

/** The deactivate and reactivate lines (spec 2026-11-19-manager-deactivate, design § 02): a divider,
 *  and after a reactivation the "While inactive" counts the server posted. */
function ActivityNotice({ at, activity }: { at: string; activity: ManagerActivityNotice }) {
  const reactivated = activity.change === 'reactivated'
  const Icon = reactivated ? PlayIcon : PowerIcon
  const time = managerMessageTime(at)
  const counted = [activity.taskUpdates, activity.automationReports, activity.checksSkipped, activity.jobRunsSkipped].some((value) => value !== undefined)
  return (
    <div data-slot="manager-activity-notice" data-change={activity.change} className="flex flex-col gap-2.5">
      <p role="separator" className="flex items-center gap-2.5 text-meta text-muted-foreground before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">
        <Icon aria-hidden="true" className="size-3.5 shrink-0" />
        {reactivated ? 'Reactivated' : 'Deactivated'} by you · {time}
      </p>
      {reactivated && counted ? (
        <div data-slot="manager-activity-summary" className="flex flex-wrap items-center gap-x-3.5 gap-y-1.5 rounded-xl border border-dashed border-border px-3 py-2.5 text-label text-muted-foreground">
          <ClockIcon aria-hidden="true" className="size-3.5 shrink-0" />
          <b className="font-semibold text-foreground">While inactive{activity.since ? ` (${managerMessageTime(activity.since)} → ${time})` : ''}</b>
          {count(activity.taskUpdates, 'task update')}
          {count(activity.automationReports, 'automation report')}
          {count(activity.checksSkipped, 'check')}{activity.checksSkipped !== undefined ? ' skipped' : null}
          {count(activity.jobRunsSkipped, 'job run')}{activity.jobRunsSkipped !== undefined ? ' skipped' : null}
          {activity.catchUp ? <span>catching up now</span> : null}
          <span className="text-muted-foreground">{activity.catchUp ? 'summary posted by cezar · the catch-up check is one model call' : 'posted by cezar · no model call'}</span>
        </div>
      ) : null}
    </div>
  )
}
