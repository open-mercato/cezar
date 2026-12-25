import { useQueryClient } from '@tanstack/react-query'
import { CheckIcon, ChevronDownIcon } from 'lucide-react'
import { type ReactNode, useCallback, useContext, useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import { changeUrlNumber, githubReviewPrRef, hasReviewDraftBody, isReviewPreview, parsePreviewKept, parseReviewDraftEdits, parseReviewThreadSelection, previewItemIds, questionKey, REVIEW_DRAFTS_CHANGED, reviewPublishChoice, reviewRefusalStep, questionSummary, splitQuestionText, type ApiRun, type GoalReviewReceiptInput, type QuestionPrEnded, type QuestionAbout, type QuestionAsset, type QuestionPreview, type QuestionReviewState, type TaskReviewPublication } from '@open-mercato/cezar-api-client'
import { updateTaskReviewReceipt } from '@/api/client'
import { markAnswering, questionKeys, scheduleDismiss, undoDismiss, usePendingDismissals, useQuestions } from '@/api/questions'
import { queryKeys, useGithubPrMergeState } from '@/api/queries'
import { reviewReceiptError } from '@/api/review-receipts'
import { ReviewPublishReceiptLine } from '@/routes/new-view/goal/review-publish-receipt'
import { useInNewViewShell, useNewViewPhone } from '@/routes/new-view/new-view-shell'
import { isNewViewPathname } from '@/routes/new-view/paths'
import { StatusDot } from '@/components/status-dot'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Textarea } from '@/components/ui/textarea'
import { ReferenceChip } from '@/components/reference-chip'
import { deriveAttention } from '@/lib/attention'
import { composerEnterSends, useEnterInsertsNewline } from '@/lib/enter-key'
import { useLocation } from 'react-router'

import { Link, useActiveProjectId } from '@/lib/project-router'
import { cn } from '@/lib/utils'
import { PHONE_QUERY, useMediaQuery } from '@/lib/use-media-query'

import { BoxPublishActions } from './review-box-actions'
import { BoxPreview, BoxThreads } from './review-box-preview'
import { BOX_FOOTER, BOX_TARGET, useReviewBox } from './review-box'
import { reviewPostLabel } from './review-state'
import { ReviewStateGroup } from './review-state-group'
import { DismissQuestionButton } from '@/routes/questions/dismiss-question-button'
import { DismissingNote, QuestionDetails, QuietClosedAsk, StaleNote } from '@/routes/questions/question-states'

import { useAskAnswer, type AskAnswerDelivery } from './ask-answer'
import { ManagerAskText } from '@/routes/manager/manager-reference'

import { AskPreview, staleDraftsOf, type StaleDrafts } from './ask-preview'
import { PlacedStatus, RevisionStatus, revisingIds, revisionChanges } from './ask-revision'
import { formatDraftSelection, hasPublishDrafts, isBoxReview, normalizeReviewPreview, reviewSelectionTarget, withTaskReport } from './draft-selection'
import { useReviewDraftDecisions, useReviewDraftReset, type ReviewDraftDecision, type ReviewDraftReset } from './review-draft-decisions'
import { ReviewThreadCard, ReviewThreadsStatus, SelectedReviewThreads, useReviewThreads } from './review-threads'
import { continueExistingPrRun, continueFromReviewReport } from '@/routes/new-view/pr-task-reuse'
import { failRereviewMark, previewFingerprint, REVIEW_BODY_DRAFT, rereviewRequest, reviseRequest, staleReviewHeadLine, usePreviewVersions, useRereviewMark, useReviseMark, writeRereviewMark, writeReviseMark } from './publish-revise'
import { AskTextContext, PLAIN_ASK_TEXT } from './ask-text'
import { ASK_MORE_INFO_ANSWER, AskAnswerSummary, askAnswerLines } from './ask-answer-summary'
import {
  type AskQuestionAnswer,
  type AskSelections,
  forgetAskDraftSelections,
  forgetAskPicks,
  forgetAskSelections,
  readAskDraftSelection,
  readAskSelections,
  readAskState,
  rememberAskDraftTarget,
  writeAskSelections,
  writeAskSkipped,
  writeAskState,
} from './ask-selections'
import type { ThreadAsk } from './thread-state'
import type { UiAskQuestion } from '@open-mercato/cezar-api-client'
import { AskPrEnded } from './ask-pr-ended'
import { AskAssetPane, AskAssetRow, useAskAssetTarget } from './ask-asset-peek'
import { declaredAsset } from './ask-assets'
import { DONT_POST_ANSWER } from './dont-post-answer'

export { ASK_MORE_INFO_ANSWER, DONT_POST_ANSWER }

const EMPTY_ANSWER: AskQuestionAnswer = { labels: [] }

/** An open question is a run waiting on a person: the card wears the tone `deriveAttention`
 *  gives that state (blue, pulsing), never a hand-picked hue — so it can never disagree with the
 *  header dot above it (redesign 2026-11, status grammar). */
const ASKING = deriveAttention({ status: 'waiting' })

/** The user's own text on one line: the answer is read back per `Header:` line (Codex parses
 *  it that way too), so a newline would cut it short. */
const ownText = (answer: AskQuestionAnswer) => answer.other?.trim().replace(/\s+/g, ' ') ?? ''

const isAnswered = (answer: AskQuestionAnswer) =>
  answer.moreInfo === true || answer.labels.length > 0 || ownText(answer) !== ''

/** Format one answered question the way the agent reads it back. */
function formatAnswer(question: UiAskQuestion, answer: AskQuestionAnswer): string {
  if (answer.moreInfo) return `${question.header}: ${ASK_MORE_INFO_ANSWER}`
  const own = ownText(answer)
  return `${question.header}: ${[...answer.labels, ...(own ? [own] : [])].join(', ')}`
}

/** The answer after tapping `label`: a single-select question takes it alone, a multi-select toggles it. */
function nextPick(question: UiAskQuestion, answer: AskQuestionAnswer, label: string): AskQuestionAnswer {
  if (question.multiSelect !== true) return { labels: [label] }
  const labels = answer.labels.includes(label) ? answer.labels.filter((other) => other !== label) : [...answer.labels, label]
  return { labels, ...(answer.other !== undefined ? { other: answer.other } : {}) }
}

/** The asset row of one question, when the card has something to show. */
function QuestionAssetRow({ ask, index, askingTask, infer, onLook }: {
  ask: AskFormProps['ask']
  index: number
  askingTask: string | undefined
  infer: boolean
  onLook: () => void
}) {
  const target = useAskAssetTarget(ask, index, askingTask, { infer })
  return target ? <AskAssetRow target={target} onLook={onLook} /> : null
}

/** Your own words as the question's "Other…" answer would send them. */
export const otherAnswerText = (question: UiAskQuestion, text: string) => formatAnswer(question, { labels: [], other: text })

/**
 * The AskUser card (#473): the agent asked one or more structured multiple-choice
 * questions via `CEZ:ASK`; render each with clickable option chips. A single
 * single-select question resolves on one tap; any other shape (multiple
 * questions, or a multi-select question) collects every answer and resolves on
 * one **Send** that posts a single combined message — the reducer resolves the
 * whole card on that one user message, so partial answers can never leak. Either
 * way the answer rides `useAskAnswer`, which picks the seam the run's state
 * allows: the live reply while the engine owns a session, and a resume once it
 * has closed — a question outlives its session, so answering one that the agent
 * asked before an idle timeout or a restart reopens the session with the answer
 * as its opening prompt. Every question also offers the user's own text ("Other…") and
 * "Need more info", which asks the agent for context instead of answering; the composer
 * below stays available for a reply to the whole card. Once resolved, the card collapses
 * to a compact summary.
 */
export function AskCard({ ask, run }: { ask: ThreadAsk; run: ApiRun }) {
  return <WithAskChips ask={ask}><AskCardBody ask={ask} run={run} /></WithAskChips>
}

/**
 * Every question surface paints `[[task:…]]`/`[[pr:…]]` markers as the chat's chips; a host that
 * already provides a renderer (a manager's card, with its own origin) keeps it.
 */
export function WithAskChips({ ask, children }: { ask: Pick<ThreadAsk, 'questions'>; children: ReactNode }) {
  if (useContext(AskTextContext) !== PLAIN_ASK_TEXT) return children
  return <ManagerAskText ask={ask}>{children}</ManagerAskText>
}

function AskCardBody({ ask, run }: { ask: ThreadAsk; run: ApiRun }) {
  // Answered — by Send or by a free-form reply in the composer — so the held picks are spent.
  useEffect(() => {
    if (ask.resolved) forgetAskSelections(run.id, ask)
    const closed = run.asks?.find((record) => record.requestId === ask.id)?.closed
    if (ask.resolved && ask.closed?.reason !== 'replaced' && closed?.reason !== 'replaced') {
      forgetAskDraftSelections(run.id, ask, taskAskVersionKey(run, ask.id))
    }
  }, [ask, run])
  const publication = run.asks?.find((record) => record.requestId === ask.id)?.reviewPublication
  if (publication) return <PendingAsk ask={ask} run={run} publication={publication} />
  // An answered card is a static summary — split so the delivery hook (two mutations and a
  // provider-status subscription) only mounts for a question that can still be answered.
  // Threads accumulate asks; every resolved one would otherwise carry live machinery for a
  // question nobody can answer again.
  // Closed by the server for any reason but a plain answer: one quiet line (Questions inbox).
  if (ask.closed && (ask.closed.reason !== 'answered' || ask.closed.answeredIn)) {
    return (
      <QuietClosedAsk
        closed={ask.closed}
        questions={ask.questions}
        asker="agent"
        link={ask.closed.reason === 'replaced' ? (
          <Link to={{ hash: '#ask' }} data-slot="ask-closed-newer" className="font-medium text-foreground underline underline-offset-4">Go to the newer question ↓</Link>
        ) : undefined}
      />
    )
  }
  const lines = ask.resolved && ask.answer ? askAnswerLines(ask, ask.answer) : null
  if (lines) {
    return (
      <div
        data-slot="ask-card"
        data-resolved="true"
        className="flex flex-col gap-2 rounded-lg border border-border bg-card px-3.5 py-2.5 text-label text-muted-foreground"
      >
        <span className="flex items-center gap-1 text-soft-foreground">
          <CheckIcon aria-hidden="true" className="size-3.5 shrink-0" />
          Answered
        </span>
        <AskAnswerSummary questions={ask.questions} lines={lines} slot="ask-answers" />
      </div>
    )
  }
  // A reply in the user's own words: read back as they typed it.
  if (ask.resolved) {
    return (
      <div
        data-slot="ask-card"
        data-resolved="true"
        className="rounded-lg border border-border bg-card px-3.5 py-2.5 text-label text-muted-foreground"
      >
        <CheckIcon aria-hidden="true" className="mr-1 inline size-3.5 align-[-2px] text-soft-foreground" />
        <span className="text-soft-foreground">Answered</span>
        {ask.answer ? (
          <span className="ml-1.5 break-words whitespace-pre-line text-foreground">{ask.answer}</span>
        ) : null}
      </div>
    )
  }
  return <PendingAsk ask={ask} run={run} />
}

/** An ID-less review can still be reissued through the task's recorded replacement chain. */
function taskAskVersionKey(run: ApiRun, requestId: string): string {
  const records = run.asks ?? []
  let first = requestId
  let cardId: string | undefined
  for (let index = records.findIndex((record) => record.requestId === requestId); index >= 0; index -= 1) {
    const record = records[index]!
    const closed = record.closed
    if (record.requestId !== first &&
      (closed?.reason !== 'replaced' || (closed.replacedByRequestId ?? closed.replacedBy) !== first)) continue
    first = record.requestId
    cardId = record.cardId
  }
  return `${run.id}:${cardId ?? first}`
}

/** The inbox key of a task's question: the listed item's when cached, else built from the route's project. */
function useTaskQuestionKey(run: ApiRun, requestId: string): string | undefined {
  const projectId = useActiveProjectId()
  const cached = useQuestions(false).data
  if (projectId) return questionKey({ kind: 'task', projectId, runId: run.id, requestId })
  return cached?.open.find((item) => item.source.kind === 'task'
    && item.source.runId === run.id
    && item.key === questionKey({ kind: 'task', projectId: item.source.projectId, runId: run.id, requestId }))?.key
}

/** The unanswered card: option chips wired to whichever delivery seam the run's state allows. */
function PendingAsk({ ask, run, publication }: { ask: ThreadAsk; run: ApiRun; publication?: TaskReviewPublication }) {
  const delivery = useAskAnswer(run, undefined, 'ask_answer', ask.id)
  const queryClient = useQueryClient()
  const key = useTaskQuestionKey(run, ask.id)
  const dismissing = usePendingDismissals().find((entry) => entry.key === key && !entry.error)
  // A typed reply flags the card on the run record rather than closing it (Questions inbox spec).
  const stale = run.asks?.find((record) => record.requestId === ask.id && !record.closed)?.stale
  const projectId = useActiveProjectId()
  const questions = useQuestions(isReviewPreview(ask.preview) || (!ask.preview && /\breview\b/i.test(`${run.workflow} ${run.titleSummary ?? run.title}`))).data
  const listed = key ? questions?.open.find((item) => item.key === key || item.linked?.key === key) : undefined
  const closed = key ? questions?.closed.find((item) => item.key === key)?.closed : undefined
  const preview = ask.preview ?? listed?.preview
  const [submitted, setSubmitted] = useState<TaskReviewPublication>()
  const [editing, setEditing] = useState<string>()
  const saved = submitted ?? publication
  const receipt = saved?.receipt
  const operate = useCallback(async (input: GoalReviewReceiptInput) => {
    const result = await updateTaskReviewReceipt(run.id, ask.id, input, projectId ?? undefined)
    setSubmitted(result.publication)
    if (result.publication.receipt.status !== 'posting') {
      void queryClient.invalidateQueries({ queryKey: queryKeys.runs.detail(run.id) })
      void queryClient.invalidateQueries({ queryKey: questionKeys.all })
    }
  }, [ask.id, projectId, queryClient, run.id])
  const reviewSubmit = async (answer: string, preview: QuestionPreview) => {
    try {
      await operate({ operation: 'submit', answer, preview,
        ...(editing ?? staleReceipt?.attemptId ? { replaceAttemptId: editing ?? staleReceipt!.attemptId } : {}) })
      setEditing(undefined)
      return undefined
    } catch (error) {
      return reviewReceiptError(error)
    }
  }
  // The card's own id survives a re-ask, so a revised card is the next version of this one.
  const cardId = run.asks?.find((record) => record.requestId === ask.id)?.cardId ?? ask.id
  if (key && dismissing) return <DismissingNote label={dismissing.label} onUndo={() => undoDismiss(key)} />
  if (closed?.reason === 'dismissed') return <QuietClosedAsk closed={closed} questions={ask.questions} asker="agent" />
  const draft = saved?.preview ?? (preview && withTaskReport(preview, projectId, run))
  const record = run.asks?.find((entry) => entry.requestId === ask.id)
  const assets = ask.assets ?? record?.assets
  const canEdit = receipt?.status === 'failed' && receipt.retryable && !ask.closed
  // Nothing posted, the comments went stale: the card itself says so and offers Revise (#2818).
  const staleReceipt = canEdit && receipt.staleComments?.length ? receipt : undefined
  return (
    <>
      {stale && key ? (
        <StaleNote detail={stale.detail} disabled={delivery.isPending} onDismiss={() => scheduleDismiss(queryClient, key, ask.questions[0]?.header ?? 'Question')} />
      ) : null}
      {receipt && !staleReceipt ? <ReviewPublishReceiptLine id={ask.id} receipt={receipt} taskOperation={operate}
        onEdit={canEdit ? () => setEditing(receipt.attemptId) : undefined} /> : null}
      {!receipt || staleReceipt || (canEdit && editing === receipt.attemptId) ? <AskForm
        ask={{ ...ask, ...(draft ? { preview: draft } : {}), ...(assets ? { assets } : {}), ...(record?.askedAt ? { askedAt: record.askedAt } : {}) }}
        askingTask={projectId ? `${projectId}/${run.id}` : undefined}
        ownerId={run.id}
        delivery={delivery}
        asker={ask.fromWorkflow ? 'The workflow is asking' : 'The agent is asking'}
        versionKey={isReviewPreview(preview) ? taskAskVersionKey(run, ask.id) : cardId !== ask.id ? `${run.id}:${cardId}` : undefined}
        reviewSubmit={reviewSubmit}
        initialReviewAnswer={saved?.answer}
        {...(projectId && !ask.fromWorkflow ? { revise: { askId: cardId, send: (text: string) => continueExistingPrRun(projectId, run.id, text) } } : {})}
        questionKey={key}
        inboxKeys={key ? [key, ...(listed?.linked?.key ? [listed.linked.key] : [])] : undefined}
        taskStatus={run.status}
        rereviewAskId={cardId}
        staleDrafts={staleReceipt ? staleDraftsOf(staleReceipt) : undefined}
        extraActions={key && !ask.closed && !stale ? <DismissQuestionButton questionKey={key} disabled={delivery.isPending} /> : undefined}
      /> : null}
    </>
  )
}

/** The pull request a publishing card posts to, as the cockpit's PR chip. */
function publishPrChip(preview: QuestionPreview | undefined, title: string): ReactNode {
  const url = preview?.prUrl
  const number = changeUrlNumber(url)
  if (!url || !number) return null
  return <ReferenceChip reference={{ kind: 'PR', number, url }} taskTitle={title} lookupStatus={false} className="h-5" />
}

/** Every answered question only asked for more information: nothing is decided, so nothing is kept. */
const onlyMoreInfo = (answers: readonly AskQuestionAnswer[]) => answers.every((answer) => answer.moreInfo === true)

type AskFormProps = {
  ask: Pick<ThreadAsk, 'id' | 'questions'> & {
    preview?: QuestionPreview | undefined
    prEnded?: QuestionPrEnded | undefined
    /** What the card asks about, for its asset row (design question-card-asset-link, Variant A). */
    assets?: readonly QuestionAsset[] | undefined
    about?: QuestionAbout | undefined
    askedAt?: string | undefined
  }
  /** `<projectId>/<runId>` of the task that asked: an asset without a task is its own. */
  askingTask?: string | undefined
  /** Keys the held picks, so they outlive a virtualized row. */
  ownerId: string
  delivery: Pick<AskAnswerDelivery, 'mode' | 'blockedBy' | 'reason' | 'isPending' | 'error' | 'send'>
  asker: string
  /** A composer sits under the card (a chat): the hint offers it. The Questions inbox has none. */
  composerBelow?: boolean
  /** The host draws its own frame and status (a manager card, a Questions row): no box, no asker row. */
  framed?: boolean
  /** The card's stable id across re-asks: its versions and its revise mark are kept under it. */
  versionKey?: string | undefined
  /** Ask the drafting task to revise the drafts; it re-asks on `askId` with a new preview. */
  revise?: { askId: string; previousKey?: string | undefined; send: (text: string) => Promise<unknown> } | undefined
  /** Who revises, for the Revising… line ("the task", a task chip). */
  reviseTarget?: ReactNode
  initialReviewAnswer?: string | undefined
  reviewPublishRefusal?: ReactNode
  reviewSubmit?: (answer: string, preview: QuestionPreview) => Promise<string | undefined>
  /** Inbox key so Re-review can drop this card from open questions immediately. */
  questionKey?: string | undefined
  inboxKeys?: readonly string[] | undefined
  /** The drafting task's status: a terminal run without a new CEZ:ASK restores the card. */
  taskStatus?: string | undefined
  /** CEZ:ASK card id for a Re-review continue when it is not `revise.askId`. */
  rereviewAskId?: string | undefined
  /** A newer card replaced this one: where "Open newer card" goes. */
  newerCardHref?: string | undefined
  /** Quiet actions beside the card's own (a stack's Skip): in the publish action bar, else their own row. */
  extraActions?: ReactNode
  /** The goal review dock keeps publication controls outside the scrolling drafts. */
  publishFooterSlot?: HTMLElement | null | undefined
  publicationPaused?: boolean | undefined
  /** Posting or revising: the drafts stay readable, nothing in them can change. */
  locked?: boolean | undefined
  /** Several questions: show one, and move on to the next as it is answered (the new view). */
  oneAtATime?: boolean
  /**
   * The last publish posted nothing because these comments no longer match the diff (#2818): the card
   * warns, marks each one obsolete and makes Revise its main action. `onRevise` replaces the Re-review continue.
   */
  staleDrafts?: (StaleDrafts & { onRevise?: (() => Promise<void>) | undefined }) | undefined
}

/** The next step a publish refusal names (Redo review, Open newer card, Retry): never a bare dead end. */
function RefusalStep({ error, newerCardHref, onRedo, onRetry, onResend }: {
  error: string
  newerCardHref: string | undefined
  onRedo: (() => void) | undefined
  onRetry: () => void
  /** Sends the exact answer that was refused again; absent once the selection changed. */
  onResend?: (() => void) | undefined
}) {
  const step = reviewRefusalStep(error)
  const action = 'rounded font-medium text-foreground underline underline-offset-4 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 pointer-coarse:min-h-11'
  if (step === 'open-newer') {
    return newerCardHref
      ? <a data-slot="ask-open-newer" href={newerCardHref} className={`mt-1 inline-block text-label ${action}`}>Open newer card</a>
      : <button type="button" data-slot="ask-open-newer" className={`mt-1 text-label ${action}`} onClick={onRetry}>Open newer card</button>
  }
  if (step === 'resend') {
    return onResend ? <button type="button" data-slot="ask-refusal-resend" className={`mt-1 text-label ${action}`} onClick={onResend}>Retry</button> : null
  }
  if (step === 'redo' && onRedo) return <button type="button" data-slot="ask-refusal-redo" className={`mt-1 text-label ${action}`} onClick={onRedo}>Redo review</button>
  if (step === 'retry' || (step === 'redo' && !onRedo)) {
    return <button type="button" data-slot="ask-refusal-retry" className={`mt-1 text-label ${action}`} onClick={onRetry}>Retry</button>
  }
  return null
}

/**
 * The chips and their rules, whoever is asking. A fresh preview remounts the form and reads the
 * picks that still apply to this version.
 */
export function AskForm(props: AskFormProps) {
  const preview = normalizeReviewPreview(props.ask.preview)
  const previewKey = preview ? previewFingerprint(preview) : 'plain'
  const owner = JSON.stringify([props.ownerId, props.versionKey ?? props.ask.id])
  const target = preview?.kind === 'review' ? reviewSelectionTarget(preview) : undefined
  const transition = useReviewDraftReset(target, owner)
  const [staleRefresh, setStaleRefresh] = useState<{ chosenState: QuestionReviewState; fromPreviewKey: string }>()
  const draftsUpdated = staleRefresh && staleRefresh.fromPreviewKey !== previewKey ? staleRefresh : undefined
  return (
    <AskFormBody
      key={JSON.stringify([owner, props.ask.id, target, previewKey])}
      {...props}
      transition={transition}
      draftsUpdatedState={draftsUpdated?.chosenState}
      onDraftsChanged={(chosenState) => setStaleRefresh({ chosenState, fromPreviewKey: previewKey })}
      onDraftsUpdatedAck={() => setStaleRefresh(undefined)}
    />
  )
}

function AskFormBody({
  ask,
  ownerId,
  delivery,
  asker,
  composerBelow = true,
  framed = true,
  versionKey,
  revise,
  reviseTarget,
  initialReviewAnswer,
  reviewPublishRefusal,
  reviewSubmit,
  questionKey: inboxQuestionKey,
  inboxKeys,
  taskStatus,
  rereviewAskId,
  newerCardHref,
  extraActions,
  publishFooterSlot,
  publicationPaused = false,
  locked = false,
  oneAtATime = false,
  staleDrafts,
  askingTask,
  transition,
  draftsUpdatedState,
  onDraftsChanged,
  onDraftsUpdatedAck,
}: AskFormProps & {
  transition: ReviewDraftReset | undefined
  draftsUpdatedState: QuestionReviewState | undefined
  onDraftsChanged: (chosenState: QuestionReviewState) => void
  onDraftsUpdatedAck: () => void
}) {
  const queryClient = useQueryClient()
  const blocked = locked || delivery.blockedBy !== undefined
  const questions = ask.questions
  // With exact drafts available, show publishing controls in place of the task's own options.
  const publish = questions.length === 1 && hasPublishDrafts(ask.preview)
  const preview = publish ? normalizeReviewPreview(ask.preview) : ask.preview
  const review = isBoxReview(ask)
  const dockedFooter = review ? publishFooterSlot : null
  // The goal's review box shows the title itself and keeps the actions in its own footer, or none while locked.
  const reviewBox = useReviewBox()
  const box = review ? reviewBox : null
  // A review box around a card it does not draw: that card's own bar takes Skip and Dismiss.
  const extras = reviewBox && !box && !locked && (reviewBox.skip || reviewBox.dismiss)
    ? <>{extraActions}{reviewBox.skip?.('box')}{reviewBox.dismiss?.('box')}</> : extraActions
  const placeFooter = (footer: ReactNode) => dockedFooter ? createPortal(footer, dockedFooter) : box ? null : footer
  // The shared rule the poster applies (`reviewDraftPreview`): a recommendation makes these drafts a review.
  const reviewState = publish && (review || isReviewPreview(preview))
  // One-tap only when there is a single single-select question; every other
  // shape needs a combined Send so no question's answer is dropped.
  const oneTap = publish || (questions.length === 1 && questions[0]?.multiSelect !== true)
  // Seeded from, and mirrored into, the store outside the card: the thread unmounts this row
  // whenever it scrolls out of a virtualized viewport, and the picks must outlive that (#1247).
  const [selections, setSelections] = useState<AskSelections>(() => readAskSelections(ownerId, ask))

  const setQuestion = (index: number, answer: AskQuestionAnswer) =>
    setSelections((prev) => {
      const next = { ...prev, [index]: answer }
      writeAskSelections(ownerId, ask, next)
      return next
    })

  // A publishing card's drafts: every one is posted unless the user skips it. The skips are held
  // outside the card like the picks (#1247), so a remount never brings a skipped item back.
  const fingerprint = ask.preview ? previewFingerprint(ask.preview) : undefined
  const draftVersionKey = preview?.kind === 'review' ? versionKey : undefined
  const reviewBody = hasReviewDraftBody(preview)
  const itemIds = preview ? previewItemIds(preview) : []
  const prior = initialReviewAnswer ? parsePreviewKept(initialReviewAnswer) : undefined
  const initialEdits = initialReviewAnswer ? new Map((parseReviewDraftEdits(initialReviewAnswer) ?? []).map(({ id, body }) =>
    [id, { status: prior?.kept.includes(id) ? 'accepted' as const : 'dismissed' as const, body }])) : undefined
  const draftSelection = readAskDraftSelection(ownerId, ask, preview, draftVersionKey, transition)
  const { decisions, update: updateDecisions } = useReviewDraftDecisions(review ? preview : undefined, initialEdits, draftSelection.reset)
  const [localSkips, setLocalSkips] = useState<readonly string[]>()
  // Comments the last publish found stale start unticked: posting them again would be refused (#2818).
  const staleIds = review && staleDrafts?.items.length ? (preview?.items ?? []).flatMap((item, index) =>
    item.file && item.line && staleDrafts.items.includes(`${item.file}:${item.line}`) && itemIds[index] ? [itemIds[index]] : []) : []
  const skipped = localSkips ?? [...new Set([...(prior
    ? [...itemIds.filter((id) => !prior.kept.includes(id)), ...(prior.body === 'skip' ? [REVIEW_BODY_DRAFT] : [])]
    : draftSelection.skipped), ...staleIds])]
  useEffect(() => {
    if (review && !initialReviewAnswer) rememberAskDraftTarget(ownerId, ask, preview, draftVersionKey, transition)
  }, [review, initialReviewAnswer, ownerId, ask, preview, draftVersionKey, transition])
  const priorThreads = initialReviewAnswer ? parseReviewThreadSelection(initialReviewAnswer) : undefined
  const earlier = useReviewThreads(review ? preview : undefined, initialReviewAnswer ? { prior: priorThreads ?? undefined } : undefined)
  const kept = new Set(itemIds.filter((id) => {
    if (!localSkips && staleIds.includes(id)) return false
    const decision = decisions.get(id)
    return decision ? decision.status === 'accepted' : !skipped.includes(id)
  }))
  const edits = new Map([...decisions].flatMap(([id, decision]) => decision.body === undefined ? [] : [[id, decision.body] as const]))
  const bodyKept = !skipped.includes(REVIEW_BODY_DRAFT)
  const updateSkipped = (next: readonly string[]) => {
    writeAskSkipped(ownerId, ask, next, preview, draftVersionKey, transition)
    setLocalSkips(next)
  }
  const toggleKept = (id: string) => {
    if (publicationPaused) return
    const wasKept = id === REVIEW_BODY_DRAFT ? bodyKept : kept.has(id)
    const decision = decisions.get(id)
    updateSkipped(wasKept ? [...new Set([...skipped, id])] : skipped.filter((other) => other !== id))
    if (decision) {
      updateDecisions(new Map([[id, { ...decision, status: wasKept ? 'dismissed' : 'accepted' }]]))
    }
  }
  const selectAll = (selected: boolean) => {
    if (publicationPaused) return
    const status = selected ? 'accepted' : 'dismissed'
    updateSkipped(selected ? [] : [...itemIds, ...(reviewBody ? [REVIEW_BODY_DRAFT] : [])])
    updateDecisions(new Map(itemIds.flatMap((id): [string, ReviewDraftDecision][] => {
      const decision = decisions.get(id)
      return decision ? [[id, { ...decision, status }]] : []
    })))
  }
  // Keep the selected state across a body-only rewrite. A new recommendation or revised inline
  // drafts still get the existing fresh state.
  const stateFingerprint = reviewBody ? previewFingerprint({ ...ask.preview, body: undefined }) : fingerprint
  const [state, setStateRaw] = useState<QuestionReviewState>(
    () => draftsUpdatedState ?? prior?.state ?? readAskState(ownerId, ask, stateFingerprint, preview, draftVersionKey, transition) ?? ask.preview?.recommendation?.state ?? 'comment',
  )
  const setState = (next: QuestionReviewState) => {
    writeAskState(ownerId, ask, next, stateFingerprint, preview, draftVersionKey, transition)
    setStateRaw(next)
  }
  /** On a review card, only the publish button sends a posting selection. */
  const withKept = (text: string, answers: readonly AskQuestionAnswer[]) => {
    const selection = preview && !review && !onlyMoreInfo(answers)
      ? formatDraftSelection(preview, kept, undefined, bodyKept ? 'keep' : 'skip')
      : undefined
    return selection ? `${text}\n${selection}` : text
  }

  const phone = useMediaQuery(PHONE_QUERY)
  // The drafts open in full on a publishing card (phone too); a phone folds any other preview.
  const [foldOpen, setFoldOpen] = useState(() => publish || !phone)
  const fold = publish || phone ? { open: foldOpen, onToggle: () => setFoldOpen((value) => !value) } : undefined
  const key = versionKey ?? `${ownerId}:${ask.id}`
  const versions = usePreviewVersions(key, publish ? ask.preview : undefined)
  const rereviewMark = useRereviewMark(publish && review ? key : undefined)
  const [rereviewSending, setRereviewSending] = useState(false)
  const [rereviewError, setRereviewError] = useState<string | undefined>(undefined)
  const prNumber = review ? githubReviewPrRef(preview?.prUrl)?.number : undefined
  const mergeState = useGithubPrMergeState(prNumber)
  const liveHead = mergeState.data?.available === true ? mergeState.data.mergeState?.headSha : undefined
  useEffect(() => {
    if (!rereviewMark || !fingerprint) return
    if (rereviewMark.state === 'inflight' && rereviewMark.from !== fingerprint) {
      for (const inboxKey of rereviewMark.keys ?? []) markAnswering(inboxKey, false)
      writeRereviewMark(key, undefined)
    }
  }, [rereviewMark, fingerprint, key])
  useEffect(() => {
    if (!rereviewMark || rereviewMark.state !== 'inflight') return
    if (taskStatus === 'done' || taskStatus === 'review' || taskStatus === 'cancelled' || taskStatus === 'failed') {
      for (const inboxKey of rereviewMark.keys ?? []) markAnswering(inboxKey, false)
      failRereviewMark(key, 'The re-review ended without a new preview.')
    }
  }, [rereviewMark, taskStatus, key])
  const current = Math.max(0, versions.findIndex((entry) => previewFingerprint(entry) === fingerprint))
  const [viewing, setViewing] = useState<number | undefined>(undefined)
  const older = viewing !== undefined && viewing !== current ? versions[viewing] : undefined
  const sendRereview = (staleComments?: readonly string[]) => {
    if (older || rereviewSending || locked || publicationPaused) return
    const askId = rereviewAskId ?? revise?.askId ?? ask.id
    const send = staleDrafts?.onRevise
      ? () => staleDrafts.onRevise!()
      : revise?.send ?? ((text: string) => continueFromReviewReport(preview, text))
    setRereviewSending(true)
    setRereviewError(undefined)
    void send(rereviewRequest({ askId, ...(staleComments ? { staleComments } : {}) }))
      .then(() => {
        // A goal card's Revise is tracked on its receipt: the card stays in the stack, working (item-c419f8).
        if (staleDrafts?.onRevise) return
        const keys = [...new Set([inboxQuestionKey, ...(inboxKeys ?? [])].filter((value): value is string => Boolean(value)))]
        writeRereviewMark(key, {
          at: new Date().toISOString(), from: fingerprint ?? '', askId, state: 'inflight', keys,
        })
        for (const inboxKey of keys) markAnswering(inboxKey, true)
      })
      .catch((error: unknown) => setRereviewError(error instanceof Error ? error.message : String(error)))
      .finally(() => setRereviewSending(false))
  }
  const rereviewFailed = rereviewError ?? (rereviewMark?.state === 'failed' ? rereviewMark.error : undefined)
  const mark = useReviseMark(publish && revise ? key : undefined)
  const revising = mark !== undefined && mark.from === fingerprint
  const [notes, setNotes] = useState<Record<string, string>>({})
  const [reviseSending, setReviseSending] = useState(false)
  const [reviseError, setReviseError] = useState<string | undefined>(undefined)
  // Bumped once notes are sent: the note fields close with them.
  const [reviseRound, setReviseRound] = useState(0)
  const sendRevise = () => {
    if (older) return
    if (!revise || !preview || !fingerprint) return
    setReviseSending(true)
    setReviseError(undefined)
    void revise.send(reviseRequest({ askId: revise.askId, preview, notes }))
      .then(() => {
        writeReviseMark(key, {
          at: new Date().toISOString(), from: fingerprint, askId: revise.askId,
          ...(revise.previousKey ? { previousKey: revise.previousKey } : {}),
          ids: Object.entries(notes).flatMap(([id, note]) => (note.trim() ? [id] : [])),
        })
        setNotes({})
        setReviseRound((round) => round + 1)
      })
      .catch((error: unknown) => setReviseError(error instanceof Error ? error.message : String(error)))
      .finally(() => setReviseSending(false))
  }
  // The mark goes only once the answer is delivered: a failed send keeps the card revising.
  const answer = async (text: string) => {
    const failed = preview && reviewSubmit && reviewPublishChoice(text)
      ? await reviewSubmit(text, preview)
      : await delivery.send(text)
    // Delivered: the picks are spent, so a reload never brings them back.
    if (failed === undefined) forgetAskPicks(ownerId, ask)
    if (publish && failed === undefined) {
      if (review && reviewPublishChoice(text)) earlier.clear()
      if (draftVersionKey) forgetAskDraftSelections(ownerId, ask, draftVersionKey)
      writeReviseMark(key, undefined)
      if (rereviewMark) {
        for (const inboxKey of rereviewMark.keys ?? []) markAnswering(inboxKey, false)
        writeRereviewMark(key, undefined)
      }
    }
    return failed
  }
  const versionSwitch = publish && versions.length > 1 ? (
    <p data-slot="ask-preview-versions" className="flex flex-wrap items-center gap-1 text-micro text-muted-foreground">
      {versions.map((_, index) => {
        const shown = (viewing ?? current) === index
        return (
          <span key={index} className="inline-flex items-center gap-1">
            {index > 0 ? <span aria-hidden="true">·</span> : null}
            <button
              type="button"
              aria-pressed={shown}
              data-slot="ask-preview-version"
              onClick={() => setViewing(index === current ? undefined : index)}
              className={cn('rounded px-1 py-px font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 pointer-coarse:min-h-11', box && 'min-h-8 min-w-8 max-md:min-h-11 max-md:min-w-11 pointer-coarse:min-w-11', shown ? 'bg-muted text-foreground' : 'hover:text-foreground')}
            >
              v{index + 1}
            </button>
          </span>
        )
      })}
      {older ? <span data-slot="ask-preview-older" className="ml-1">Earlier version · read only</span> : null}
    </p>
  ) : null
  // Revising, then revised: one calm line in the host's sticky bar, never only at the top (item-69c7b5).
  const revisedFrom = mark && !revising && current > 0 ? versions[current - 1] : undefined
  const changes = revisedFrom && review ? revisionChanges(revisedFrom, preview) : undefined
  const beingRevised = revising ? revisingIds(mark?.ids, preview) : undefined
  const statusState = reviseError ? 'failed' as const : revising ? 'revising' as const : revisedFrom ? 'revised' as const : undefined
  const status = statusState ? (
    <RevisionStatus state={statusState} error={reviseError} count={statusState === 'revising' ? beingRevised?.size ?? 0 : changes?.size ?? 0} />
  ) : null
  const Preview = box ? BoxPreview : AskPreview
  const previewBlock = older
    ? <Preview preview={older} kept={new Set(previewItemIds(older))} onToggle={() => {}} disabled header={versionSwitch} fold={fold} />
    : preview
      ? (
        <Preview
          key={reviseRound}
          preview={preview}
          kept={kept}
          onToggle={toggleKept}
          onSelectAll={review ? selectAll : undefined}
          edits={edits}
          bodyKept={bodyKept}
          disabled={delivery.isPending || blocked}
          fold={fold}
          header={versionSwitch}
          revisions={review && !older ? { revising: beingRevised, previous: changes } : undefined}
          earlierThreads={box ? <BoxThreads earlier={earlier} startOpen={itemIds.length === 0} disabled={delivery.isPending || blocked || publicationPaused} /> : review ? (
            <section aria-label="Earlier review threads" className="flex min-w-0 flex-col gap-2">
              <ReviewThreadsStatus loading={earlier.loading} reason={earlier.reason} />
              {earlier.threads.length > 0 ? (
                <details open={itemIds.length === 0 || undefined}>
                  <summary className="cursor-pointer font-semibold text-foreground">Earlier review threads ({earlier.threads.length})</summary>
                  <div className="mt-2 flex min-w-0 flex-col gap-2">
                    {earlier.threads.map((thread) => <ReviewThreadCard key={thread.id} thread={thread} showLocation selected={earlier.selection?.ids.includes(thread.id) ?? false} disabled={delivery.isPending || blocked || publicationPaused} onToggle={() => earlier.toggle(thread.id)} />)}
                  </div>
                </details>
              ) : null}
            </section>
          ) : undefined}
          revise={publish && revise ? { notes, onNote: (id, text) => setNotes((prev) => ({ ...prev, [id]: text })), onSend: sendRevise, sending: reviseSending } : undefined}
          stale={review && staleDrafts?.items.length ? staleDrafts : undefined}
        />
      )
      : null
  const reviseLine = (
    <PlacedStatus fallback={(line) => (framed && publish ? null : <div className={phone && !publish ? 'mt-3' : 'mb-2.5'}>{line}</div>)}>{status}</PlacedStatus>
  )
  const [publishError, setPublishError] = useState<string>()
  // The answer the shown error refused: Retry resends exactly it, never a selection made since.
  const [refusedText, setRefusedText] = useState<string>()
  const [posting, setPosting] = useState(false)
  // State alone is one render too late: a double tap posted twice.
  const postingLock = useRef(false)
  const selection = preview && publish ? formatDraftSelection(preview, kept, reviewState ? state : undefined, bodyKept ? 'keep' : 'skip', edits, earlier.selection) : undefined
  const postText = selection ? `${questions[0]!.header}: Post selected\n${selection}` : undefined
  const submitPublication = (text: string | undefined) => {
    if (publicationPaused || locked || older || postingLock.current || posting || !text) return
    if (text.length > 100_000) {
      setPublishError('The selected edits exceed the message limit. Shorten an edit or select fewer comments.')
      return
    }
    setPublishError(undefined)
    onDraftsUpdatedAck()
    const viaReceipt = Boolean(reviewSubmit && reviewPublishChoice(text))
    if (review || viaReceipt) {
      postingLock.current = true
      setPosting(true)
    }
    void answer(text)
      .then((error) => {
        if (!error) return
        if (error === REVIEW_DRAFTS_CHANGED) {
          onDraftsChanged(state)
          void queryClient.invalidateQueries()
        }
        setPublishError(error)
        setRefusedText(text)
      })
      .finally(() => {
        if (review || viaReceipt) {
          postingLock.current = false
          setPosting(false)
        }
      })
  }
  const reviewRefusal = review && !reviewSubmit ? reviewPublishRefusal : undefined
  const declineText = questions[0] ? `${questions[0].header}: ${DONT_POST_ANSWER}` : undefined
  const resend = refusedText && (refusedText === postText || refusedText === declineText)
    ? () => submitPublication(refusedText) : undefined
  const actions = {
    state,
    onState: setState,
    keptCount: kept.size,
    body: review ? reviewBody && bodyKept : Boolean(preview?.body?.trim()),
    threadCount: earlier.selected.length,
    disabled: posting || locked || (!(reviewSubmit && (review || reviewState)) && (delivery.isPending || blocked)) || Boolean(older),
    posting,
    publicationPaused,
    onPost: () => submitPublication(postText),
    onDecline: () => submitPublication(declineText),
    onRereview: review ? () => sendRereview() : undefined,
    onReviseStale: review && staleDrafts?.items.length ? () => sendRereview(staleDrafts.items) : undefined,
    rereviewBusy: rereviewSending || rereviewMark?.state === 'inflight',
    rereviewDisabled: locked || publicationPaused || rereviewSending || rereviewMark?.state === 'inflight' || Boolean(older),
    extra: extras,
  }
  const fixed = !publish || !preview || reviewRefusal ? undefined
    : box ? <BoxPublishActions preview={older ?? preview} older={Boolean(older)} {...actions} />
      : <PublishActions review={review} phone={phone} reviewState={reviewState} total={itemIds.length} {...actions} />

  const answerOf = (index: number) => selections[index] ?? EMPTY_ANSWER
  const answered = (index: number) => isAnswered(answerOf(index))
  const allAnswered = questions.every((_, index) => answered(index))
  // One question at a time: a pick moves on to the next unanswered one; Back returns.
  const stepped = oneAtATime && !publish && questions.length > 1
  const [stepAt, setStep] = useState(() => Math.max(0, questions.findIndex((_, index) => !isAnswered(selections[index] ?? EMPTY_ANSWER))))
  const step = Math.min(stepAt, questions.length - 1)
  const nextUnanswered = (from: number, picks: AskSelections) => {
    const after = questions.findIndex((_, index) => index > from && !isAnswered(picks[index] ?? EMPTY_ANSWER))
    return after >= 0 ? after : questions.findIndex((_, index) => !isAnswered(picks[index] ?? EMPTY_ANSWER))
  }
  // Named only once the user has started answering: a fresh card listing every header would be
  // noise, but a half-answered one is exactly where a missed question hides off-screen.
  const unanswered = questions.some((_, index) => answered(index))
    ? questions.filter((_, index) => !answered(index)).map((q) => q.header)
    : []

  const changeAnswer = (index: number, next: AskQuestionAnswer) => {
    if (blocked) return
    setQuestion(index, next)
    // A pick (not typing in Other…) on a single-select question moves on.
    const picked = (next.labels.length > 0 || next.moreInfo === true) && !next.other && questions[index]?.multiSelect !== true
    if (stepped && picked) {
      const following = nextUnanswered(index, { ...selections, [index]: next })
      if (following >= 0) setStep(following)
    }
  }

  // The asset the card asks about, beside it (design question-card-asset-link, Variant A). The pane
  // follows the question on screen; its picks are the card's own.
  const [peek, setPeek] = useState<{ index: number; anchor?: string | undefined }>()
  const paneIndex = stepped ? step : peek?.index ?? 0
  // Guessing an unnamed asset is the new view's; Classic cards show only what they name (#2924 review).
  const { hash, pathname } = useLocation()
  const inferAsset = useInNewViewShell() || isNewViewPathname(pathname)
  const paneTarget = useAskAssetTarget(ask, paneIndex, askingTask, { enabled: peek !== undefined && !publish, infer: inferAsset })
  const paneQuestion = questions[paneIndex]
  const closePeek = useCallback(() => setPeek(undefined), [])
  const pickFromPane = (label: string, view: string | undefined) => {
    if (!paneQuestion || blocked) return
    const next = nextPick(paneQuestion, answerOf(paneIndex), label)
    if (oneTap && paneQuestion.multiSelect !== true) {
      setPeek(undefined)
      void answer(withKept(formatAnswer(paneQuestion, next), [next]))
      return
    }
    if (view) setPeek({ index: paneIndex, anchor: view })
    changeAnswer(paneIndex, next)
  }
  const assetIndexOf = (index: number) => ask.assets?.length ? (questions[index]?.asset ?? 1) : 0
  // One row per card; a later question shows its own only when it points at another asset.
  const showsAssetRow = (index: number) => !publish && (stepped || index === 0 || (Boolean(ask.assets?.length) && assetIndexOf(index) !== assetIndexOf(index - 1)))

  const sendAll = () =>
    void answer(withKept(
      questions.map((q, index) => formatAnswer(q, answerOf(index))).join('\n'),
      questions.map((_, index) => answerOf(index)),
    ))

  // The session ended before the question was answered — say so, because sending the
  // answer now does more than reply: it reopens the agent's session to deliver it.
  const resuming = delivery.mode === 'resume'
  // Now's "Answer" opens the thread at `#ask`: bring the open question into view and hand it the
  // focus (spec: attention-first cockpit (2026-11-11), Proposal 2).
  const card = useRef<HTMLDivElement>(null)
  const [focusSelections, setFocusSelections] = useState(false)
  useEffect(() => {
    if (!focusSelections) return
    card.current?.querySelector<HTMLElement>('[data-slot="ask-preview"] :is([role="group"], [data-slot="ask-preview-items"]) input[type="checkbox"]:not(:disabled)')?.focus()
    setFocusSelections(false)
  }, [focusSelections])
  useEffect(() => {
    if ((hash !== '#ask' && hash !== `#ask-${encodeURIComponent(ask.id)}`) || !card.current) return
    revealAskCard(card.current)
  }, [hash, ask.id])

  return (
    <WithAskChips ask={ask}>
    <div
      ref={card}
      data-slot="ask-card"
      data-resolved="false"
      data-delivery={delivery.mode}
      aria-busy={delivery.isPending || undefined}
      data-tone={ASKING.tone}
      data-publish-card={publish || undefined}
      className={cn(
        // Long paths wrap; hunks scroll inside themselves. Never widen the page (item-bc2f94).
        'w-full min-w-0 max-w-full overflow-x-hidden wrap-anywhere max-md:max-w-[100vw]',
        '[&_[data-slot=ask-preview]]:min-w-0 [&_[data-slot=ask-preview-item]]:min-w-0',
        '[&_[data-slot=ask-preview-item-header]]:min-w-0',
        '[&_[data-slot=ask-preview-hunk]]:min-w-0 [&_[data-slot=ask-preview-hunk]]:overflow-x-auto [&_[data-slot=ask-preview-hunk]]:[overflow-wrap:normal]',
        framed && 'rounded-lg border border-info/30 bg-info/5 px-4 pt-3.5 pb-3.5',
      )}
    >
      {framed || delivery.isPending ? (
        <div className="mb-2.5 flex items-center gap-2">
          {framed ? (
            <>
              <StatusDot tone={ASKING.tone} pulse={ASKING.pulse} />
              {/* Ink, not the accent: a tinted word on the tinted card is under 2:1 as small text. */}
              <span data-slot="ask-asker" className="text-label font-semibold text-foreground">{asker}</span>
            </>
          ) : null}
          {/* A one-tap pick disables every chip at once; say why. */}
          {delivery.isPending ? (
            <span data-slot="ask-sending" role="status" className="ml-auto text-meta text-muted-foreground">
              Sending…
            </span>
          ) : null}
        </div>
      ) : null}
      <AskPrEnded
        prEnded={ask.prEnded}
        questions={questions}
        disabled={delivery.isPending || blocked || posting || Boolean(older)}
        onDecline={(answer) => submitPublication(answer)}
      />
      {ask.preview && (publish || !phone) ? reviseLine : null}
      {ask.preview && !publish && !phone ? previewBlock : null}
      {stepped ? (
        <div data-slot="ask-step" className="mb-2 flex items-center gap-2 text-meta text-muted-foreground">
          <span aria-live="polite">Question {step + 1} of {questions.length}</span>
          {step > 0 ? (
            <button type="button" data-slot="ask-step-back" className="underline-offset-2 hover:text-foreground hover:underline" onClick={() => setStep(step - 1)}>Back</button>
          ) : null}
        </div>
      ) : null}
      <div className="flex flex-col gap-4">
        {box && questions[0] ? <BoxQuestion question={questions[0].question} title={box.title} cut={box.titleCut ?? false} /> : questions.map((question, index) => stepped && index !== step ? null : (
          <AskQuestionBlock
            key={question.id ?? index}
            question={question}
            disabled={delivery.isPending || blocked}
            oneTap={oneTap}
            {...(publish ? { fixed: null, extrasBelow: true, prChip: publishPrChip(preview, questionSummary(question.question)) } : {})}
            answer={answerOf(index)}
            assetRow={showsAssetRow(index) ? <QuestionAssetRow ask={ask} index={index} askingTask={askingTask} infer={inferAsset} onLook={() => setPeek({ index })} /> : undefined}
            onView={publish || !declaredAsset(ask, index, askingTask) ? undefined : (view) => setPeek({ index, anchor: view })}
            viewing={peek && paneIndex === index ? peek.anchor : undefined}
            onChange={(answer) => changeAnswer(index, answer)}
            onSubmit={(value) => {
              if (!blocked && isAnswered(value)) void answer(withKept(formatAnswer(question, value), [value]))
            }}
          />
        ))}
      </div>
      {oneTap ? (
        resuming ? (
          <p data-slot="ask-resume-hint" className="mt-3 text-meta text-muted-foreground">
            The session has ended — your answer reopens it and goes to the agent.
          </p>
        ) : null
      ) : (
        // Wraps as a whole under the button on a phone rather than as a ragged column beside it.
        <div className="mt-3 flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
          {stepped && !allAnswered ? (
            <Button
              size="sm"
              data-slot="ask-step-next"
              disabled={delivery.isPending || blocked || !answered(step)}
              className="pointer-coarse:min-h-11 disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100 disabled:shadow-[inset_0_0_0_1px_var(--border)]"
              onClick={() => {
                const next = nextUnanswered(step, selections)
                if (next >= 0) setStep(next)
              }}
            >
              Next
            </Button>
          ) : (
          <Button
            size="sm"
            disabled={delivery.isPending || blocked || !allAnswered}
            // Same legible disabled state as the composer's Send: half-opacity lime vanishes on light.
            className="pointer-coarse:min-h-11 disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100 disabled:shadow-[inset_0_0_0_1px_var(--border)]"
            onClick={sendAll}
          >
            {resuming ? 'Send answer & reopen' : 'Send answer'}
          </Button>
          )}
          {/* The slot names the resume state, so a selector for it can never match the ordinary
              "pick one or more" hint a live run shows. */}
          <span
            data-slot={resuming ? 'ask-resume-hint' : 'ask-hint'}
            className="min-w-0 text-meta text-muted-foreground"
          >
            {resuming
              ? 'the session has ended — sending reopens it'
              : `${stepped ? (allAnswered ? 'every question answered' : 'pick an answer') : questions.length > 1 ? 'answer each question' : 'pick one or more'}${composerBelow ? ' — or type a reply below' : ''}`}
          </span>
        </div>
      )}
      {/* Send stays disabled until every question has a pick; say which ones lack it, since a
          long card scrolls its earlier questions out of sight (#1247). */}
      {!oneTap && !stepped && unanswered.length > 0 ? (
        <p data-slot="ask-unanswered" className="mt-2 text-meta text-muted-foreground">
          unanswered: {unanswered.join(', ')}
        </p>
      ) : null}
      {/* A publishing card: the question, then every draft, then its actions in a footer that stays
          in sight however long the drafts run. A phone answers any other card first, drafts folded under. */}
      {publish ? <div className={box ? undefined : 'mt-3'}>{previewBlock}</div> : null}
      {review && !box && !older && !reviewRefusal && earlier.selected.length > 0 ? (
        <div className="mt-3"><SelectedReviewThreads threads={earlier.selected} /></div>
      ) : null}
      {publish ? placeFooter(
        <div
          data-slot="ask-publish-footer"
          className={cn(
            // Framed (task thread): stick so long drafts never hide Post selected. Inline
            // manager/workspace cards keep the footer in the card — sticky there floats it
            // onto the page chrome (#2616 walk).
            'min-w-0 max-w-full border-t border-border/60 py-3',
            dockedFooter ? 'px-4' : 'mt-3',
            framed && 'sticky -bottom-2.5 z-20 bg-[color-mix(in_oklab,var(--info)_5%,var(--background))]',
            !framed && 'bg-card',
            box && BOX_FOOTER,
          )}
        >
          {framed && status ? <div className="mb-2">{status}</div> : null}
          {review && (older ?? preview)?.reviewHeadSha && !reviewRefusal ? (
            staleReviewHeadLine((older ?? preview)?.reviewHeadSha, liveHead) ? (
              <p data-slot="ask-review-stale-head" className="mb-1.5 text-label text-muted-foreground" title={`${(older ?? preview)?.reviewHeadSha} → ${liveHead}`}>
                {staleReviewHeadLine((older ?? preview)?.reviewHeadSha, liveHead)}
              </p>
            ) : box ? null : (
              <p className="mb-1.5 text-label text-muted-foreground" title={(older ?? preview)?.reviewHeadSha}>Reviewed commit <code>{(older ?? preview)?.reviewHeadSha?.slice(0, 12)}</code></p>
            )
          ) : null}
          {review && !initialReviewAnswer && !localSkips && draftSelection.reason && (itemIds.length > 0 || reviewBody) ? (
            <div className="mb-1.5 flex flex-wrap items-baseline gap-x-2 text-label text-muted-foreground">
              <p role="status">{draftSelection.reason === 'target-changed'
                ? 'The review target changed, so your selections were cleared.'
                : 'Saved selections are unavailable. Review what to include before posting.'}</p>
              <button type="button" className={cn('rounded font-medium text-foreground underline underline-offset-4 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 pointer-coarse:min-h-11', box && BOX_TARGET)} onClick={() => {
                setFoldOpen(true)
                setViewing(undefined)
                setFocusSelections(true)
              }}>Review selections</button>
            </div>
          ) : null}
          {draftsUpdatedState && !publishError ? (
            <p role="status" data-slot="ask-drafts-updated" className="mb-1.5 text-label text-muted-foreground">
              Drafts were updated, check and post
            </p>
          ) : null}
          {reviewRefusal ? <p data-slot="review-chat-required" className="text-label text-muted-foreground">{reviewRefusal}</p> : fixed}
          {publishError ? <p role="alert" className="mt-2 text-label text-danger">{publishError}</p> : null}
          {publishError ? (
            <RefusalStep
              error={publishError}
              newerCardHref={newerCardHref}
              onRedo={reviewState && !older ? () => { setPublishError(undefined); sendRereview() } : undefined}
              onRetry={() => { setPublishError(undefined); void queryClient.invalidateQueries() }}
              onResend={resend}
            />
          ) : null}
          {rereviewFailed ? <p role="alert" data-slot="ask-rereview-error" className="mt-2 text-label text-danger">{rereviewFailed}</p> : null}
        </div>
      ) : null}
      {extras && !fixed ? <div data-slot="ask-extra-actions" className="mt-3 flex flex-wrap items-center gap-2">{extras}</div> : null}
      {/* A review card's reply field and Revise already answer in words and ask for more (#2818). */}
      {publish && !review && questions[0] ? (
        <div className="mt-1 flex flex-col gap-2">
          <QuestionExtras
            question={questions[0]}
            disabled={delivery.isPending || blocked}
            oneTap={oneTap}
            answer={answerOf(0)}
            onChange={(value) => { if (!blocked) setQuestion(0, value) }}
            onSubmit={(value) => { if (!blocked && isAnswered(value)) void answer(withKept(formatAnswer(questions[0]!, value), [value])) }}
          />
        </div>
      ) : null}
      {ask.preview && !publish && phone ? previewBlock : null}
      {ask.preview && !publish && phone ? reviseLine : null}
      {peek && paneTarget?.kind === 'asset' && paneQuestion ? (
        <AskAssetPane
          target={paneTarget}
          anchor={peek.index === paneIndex ? peek.anchor : undefined}
          phone={phone}
          step={stepped || questions.length > 1 ? `Question ${paneIndex + 1} of ${questions.length}` : undefined}
          header={paneQuestion.header}
          options={paneQuestion.options.map((option) => ({ label: option.label, selected: answerOf(paneIndex).labels.includes(option.label), view: option.view }))}
          disabled={delivery.isPending || blocked}
          onPick={pickFromPane}
          onClose={closePeek}
          cardRef={card}
        />
      ) : null}
      {delivery.blockedBy === 'provider' ? (
        <div data-slot="ask-provider-gate" className="mt-3 flex flex-wrap items-center gap-1.5 text-label text-muted-foreground">
          <span>{delivery.reason}</span>
          <Link to="/settings/agents#providers" className="font-medium text-foreground underline underline-offset-4">
            Configure providers
          </Link>
        </div>
      ) : null}
      {delivery.blockedBy === 'no-session' ? (
        <p data-slot="ask-no-session" className="mt-3 text-label text-muted-foreground">
          {delivery.reason}
        </p>
      ) : null}
      {/* A dropped answer used to be silent — the tap did nothing and said nothing. */}
      {delivery.error && delivery.error !== publishError ? (
        <p data-slot="ask-error" role="alert" className="mt-3 text-label text-danger">
          {delivery.error}
        </p>
      ) : null}
    </div>
    </WithAskChips>
  )
}

/** What the box's title leaves out: the details, and a question it cuts short or that a newer card reworded. */
function BoxQuestion({ question, title, cut }: { question: string; title: string; cut: boolean }) {
  const text = useContext(AskTextContext)
  const { main, details } = splitQuestionText(question)
  return (
    <>
      {questionSummary(question) !== title || cut ? <p data-slot="ask-question" className="text-body font-semibold wrap-anywhere whitespace-pre-wrap">{text.render(main)}</p> : null}
      {details !== undefined ? <QuestionDetails summaryClassName={cn(BOX_TARGET, 'content-center')}>{text.render(details)}</QuestionDetails> : null}
    </>
  )
}

function AskQuestionBlock({
  question,
  disabled,
  oneTap,
  fixed,
  extrasBelow = false,
  prChip,
  answer,
  assetRow,
  onView,
  viewing,
  onChange,
  onSubmit,
}: {
  question: UiAskQuestion
  /** The asset row under the question text (design question-card-asset-link, Variant A). */
  assetRow?: ReactNode
  /** Opens the card's asset at an option's `view`; absent when the card names no asset. */
  onView?: ((view: string) => void) | undefined
  /** The option view the pane shows now. */
  viewing?: string | undefined
  disabled: boolean
  /** The card's only question, single-select: a final pick sends at once. */
  oneTap: boolean
  /** Fixed actions in place of the task's own options (a publishing card). */
  fixed?: ReactNode
  /** Other… and Need more info sit at the card's end, by the reply input, not above the drafts. */
  extrasBelow?: boolean
  /** A publishing card's link to its pull request, in place of the header chip. */
  prChip?: ReactNode
  answer: AskQuestionAnswer
  onChange: (answer: AskQuestionAnswer) => void
  onSubmit: (answer: AskQuestionAnswer) => void
}) {
  const multiSelect = question.multiSelect === true
  const text = useContext(AskTextContext)
  const body = splitQuestionText(question.question)
  const questionId = useId()
  // A pick that settles the question: sent at once on a one-tap card, held otherwise.
  const settle = (next: AskQuestionAnswer) => (oneTap ? onSubmit(next) : onChange(next))

  const pick = (label: string) => {
    const next = nextPick(question, answer, label)
    if (!multiSelect) settle(next)
    else onChange(next)
  }

  return (
    <div role="group" aria-labelledby={questionId}>
      {fixed !== undefined && !multiSelect && !prChip ? null : <div className="mb-0.5 flex items-center gap-2">
        {/* A quiet chip in sentence case: the question leads, not its label (item-86672d). */}
        {/* A publishing card's header only repeats its question; its pull request is what to reach (#2818). */}
        {fixed !== undefined ? prChip : (
          <span data-slot="ask-header" className="min-w-0 truncate rounded-full bg-muted px-2 py-0.5 text-micro font-medium text-muted-foreground">
            {text.render(question.header, 'option')}
          </span>
        )}
        {multiSelect ? (
          <span aria-hidden="true" className="ml-auto text-micro text-soft-foreground">select all that apply</span>
        ) : null}
      </div>}
      {/* A workflow writes its gate text with line breaks, and they carry meaning (#2477). */}
      <p id={questionId} data-slot="ask-question" className="mb-2.5 min-w-0 max-w-full overflow-x-hidden wrap-anywhere break-words whitespace-pre-wrap text-body font-semibold text-foreground">
        {text.render(body.main)}
        {multiSelect ? <span className="sr-only"> (select all that apply)</span> : null}
      </p>
      {body.details !== undefined ? <QuestionDetails className="mb-2.5">{text.render(body.details)}</QuestionDetails> : null}
      {assetRow}
      <div className="flex flex-col gap-2">
        {fixed !== undefined ? fixed : question.options.map((option) => (
          <AskChoice
            key={option.label}
            label={option.label}
            description={option.description}
            checkbox={multiSelect}
            selected={answer.labels.includes(option.label)}
            disabled={disabled}
            onClick={() => pick(option.label)}
            {...(onView && option.view ? { onView: () => onView(option.view!), viewing: viewing === option.view } : {})}
          />
        ))}
        {extrasBelow ? null : <QuestionExtras question={question} disabled={disabled} oneTap={oneTap} answer={answer} onChange={onChange} onSubmit={onSubmit} />}
      </div>
    </div>
  )
}

/** "Other…" and "Need more info": quiet text actions, with the own-answer field they open. */
function QuestionExtras({ question, disabled, oneTap, answer, onChange, onSubmit }: {
  question: UiAskQuestion
  disabled: boolean
  oneTap: boolean
  answer: AskQuestionAnswer
  onChange: (answer: AskQuestionAnswer) => void
  onSubmit: (answer: AskQuestionAnswer) => void
}) {
  const multiSelect = question.multiSelect === true
  const text = useContext(AskTextContext)
  const body = splitQuestionText(question.question)
  const newlineOnEnter = useEnterInsertsNewline()
  const otherOpen = answer.other !== undefined
  const otherInput = useRef<HTMLTextAreaElement>(null)
  // Focus only on the click that opens the field — never `autoFocus`, which would also fire
  // when a virtualized row remounts on scroll and yank the viewport to it.
  const [focusOther, setFocusOther] = useState(false)
  useEffect(() => {
    if (!focusOther) return
    otherInput.current?.focus()
    setFocusOther(false)
  }, [focusOther])
  const settle = (next: AskQuestionAnswer) => (oneTap ? onSubmit(next) : onChange(next))
  // Own text sits beside the picked options on a multi-select question, and replaces them on
  // a single-select one.
  const toggleOther = () => {
    if (otherOpen) {
      onChange({ labels: answer.labels })
      return
    }
    onChange({ labels: multiSelect ? answer.labels : [], other: '' })
    setFocusOther(true)
  }
  const toggleMoreInfo = () => (answer.moreInfo ? onChange(EMPTY_ANSWER) : settle({ labels: [], moreInfo: true }))
  return (
    <>
      <div data-slot="ask-extras" className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <AskExtraChoice slot="ask-other" selected={otherOpen} disabled={disabled} onClick={toggleOther}>
          Other…
        </AskExtraChoice>
        <AskExtraChoice
          slot="ask-more-info"
          selected={answer.moreInfo === true}
          disabled={disabled}
          onClick={toggleMoreInfo}
        >
          Need more info
        </AskExtraChoice>
      </div>
      {otherOpen ? (
        <div data-slot="ask-other-input" className="flex flex-col gap-2">
          <Textarea
            ref={otherInput}
            rows={2}
            aria-label={`Your own answer: ${text.plain(body.main)}`}
            placeholder="Type your own answer"
            value={answer.other}
            disabled={disabled}
            // Same rule as the composer: on a phone Enter is a newline and only Send sends.
            enterKeyHint={oneTap && !newlineOnEnter ? 'send' : 'enter'}
            onChange={(event) => onChange({ ...answer, other: event.target.value })}
            onKeyDown={(event) => {
              const sends = composerEnterSends({
                key: event.key,
                shiftKey: event.shiftKey,
                metaKey: event.metaKey,
                ctrlKey: event.ctrlKey,
                altKey: event.altKey,
                repeat: event.repeat,
                isComposing: event.nativeEvent.isComposing,
                keyCode: event.keyCode,
              }, newlineOnEnter)
              if (oneTap && sends) {
                event.preventDefault()
                onSubmit(answer)
              }
            }}
          />
          {oneTap ? (
            <div>
              <Button size="sm" disabled={disabled || !isAnswered(answer)} onClick={() => onSubmit(answer)}>
                Send answer
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </>
  )
}

function PublishActions({ review, phone, reviewState, state, onState, keptCount, body, total, threadCount, disabled, posting, publicationPaused, onPost, onDecline, onRereview, onReviseStale, rereviewBusy, rereviewDisabled, extra }: {
  review: boolean
  phone: boolean
  reviewState: boolean
  state: QuestionReviewState
  onState: (state: QuestionReviewState) => void
  keptCount: number
  /** The selected content includes the body. */
  body: boolean
  total: number
  threadCount: number
  disabled: boolean
  posting: boolean
  publicationPaused: boolean
  onPost: () => void
  onDecline: () => void
  onRereview?: (() => void) | undefined
  /** Stale comments: "Revise comments for the new changes" leads, posting drops to a secondary action. */
  onReviseStale?: (() => void) | undefined
  rereviewBusy?: boolean
  rereviewDisabled?: boolean
  extra?: ReactNode
}) {
  const hintId = useId()
  const [moreOpen, setMoreOpen] = useState(false)
  const compactActions = useNewViewPhone() || phone
  const stateDisabled = disabled || publicationPaused
  const postable = keptCount > 0 || body || (reviewState && state === 'approve')
  const primary = (
    <Button
      type="button"
      size="sm"
      data-slot="ask-post-selected"
      disabled={disabled || publicationPaused || !postable}
      aria-busy={posting || undefined}
      aria-describedby={review && !postable ? hintId : undefined}
      variant={onReviseStale ? 'outline' : undefined}
      className={cn(
        // Never squeezed: its own full row on a phone, its natural width beside the quiet actions on desktop.
        'pointer-coarse:min-h-11 min-w-0 max-w-full shrink-0 max-md:w-full max-md:justify-center disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100 disabled:shadow-[inset_0_0_0_1px_var(--border)]',
        review && 'h-auto min-h-8 px-3.5 py-1.5 max-md:min-h-11 max-md:whitespace-normal max-md:text-center',
      )}
      onClick={onPost}
    >
      {posting ? 'Posting…' : review ? reviewPostLabel(state, keptCount, body, threadCount) : 'Post selected'}
    </Button>
  )
  const decline = (
    <Button
      type="button"
      size="sm"
      variant={review ? 'ghost' : 'outline'}
      data-slot="ask-dont-post"
      disabled={disabled || publicationPaused}
      aria-label={review ? 'Discard review (post nothing)' : undefined}
      className={cn('pointer-coarse:min-h-11 shrink-0 whitespace-nowrap', review ? 'text-muted-foreground' : 'max-md:w-full')}
      onClick={onDecline}
    >
      {review ? 'Discard' : 'Don’t post'}
    </Button>
  )
  const reviseStale = onReviseStale ? (
    <Button
      type="button"
      size="sm"
      data-slot="ask-revise-stale"
      disabled={rereviewDisabled}
      aria-busy={rereviewBusy || undefined}
      className="pointer-coarse:min-h-11 h-auto min-h-8 min-w-0 max-w-full shrink-0 px-3.5 py-1.5 max-md:w-full max-md:justify-center max-md:whitespace-normal"
      onClick={onReviseStale}
    >
      {rereviewBusy ? 'Revising the comments…' : 'Revise comments for the new changes'}
    </Button>
  ) : null
  const rereview = review && !onReviseStale ? (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      data-slot="ask-rereview"
      aria-label="Re-review at the current PR head"
      className="pointer-coarse:min-h-11 shrink-0 whitespace-nowrap text-muted-foreground"
      disabled={rereviewDisabled}
      aria-busy={rereviewBusy || undefined}
      onClick={onRereview}
    >
      Re-review
    </Button>
  ) : null
  // A stale review's extra controls can include Next question, which needs to stay in reach.
  const more = compactActions && !onReviseStale && (rereview || extra) ? (
    <Popover open={moreOpen} onOpenChange={setMoreOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" className="min-h-11" disabled={posting}>
          More actions <ChevronDownIcon aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent aria-label="More review actions" side="top" align="end" className="w-56 p-1.5">
        <div className="grid gap-0.5 [&_button]:min-h-11 [&_button]:w-full [&_button]:justify-start" onClick={(event) => {
          if (event.target instanceof Element && event.target.closest('button:not(:disabled)')) setMoreOpen(false)
        }}>
          {rereview}
          {extra}
        </div>
      </PopoverContent>
    </Popover>
  ) : null
  return (
    <div data-slot="ask-publish-actions" className="flex min-w-0 max-w-full flex-col gap-3">
      {reviewState ? (
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-x-3 gap-y-1.5 max-md:flex-col max-md:items-stretch">
          {review ? <span aria-hidden="true" className="text-label text-muted-foreground">Review state</span> : null}
          <ReviewStateGroup state={state} onState={onState} disabled={stateDisabled} className="flex w-fit max-w-full rounded-lg bg-muted p-0.5 max-md:w-full"
            buttonClass={(_, checked) => cn(
              'shrink-0 rounded-md px-3 py-1 text-label font-medium whitespace-nowrap outline-none transition-colors motion-reduce:transition-none focus-visible:ring-[3px] focus-visible:ring-ring/50 pointer-coarse:min-h-11 max-md:flex-1 max-md:px-2',
              checked ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
            )}
            label={({ label }) => label} />
        </div>
      ) : null}
      {review ? (
        <>
          {/* One action bar: the primary first, the quiet ones together after it (Skip never alone on a line). */}
          <div data-slot="ask-publish-buttons" className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5">
            {reviseStale}
            {primary}
            <div data-slot="ask-publish-secondary" className={cn('flex min-w-0 flex-wrap items-center gap-1 max-md:w-full', more ? 'justify-between' : 'max-md:justify-center')}>
              {decline}
              {more ?? <>{rereview}{extra}</>}
            </div>
          </div>
          {postable || onReviseStale ? null : <p id={hintId} className="text-meta text-muted-foreground">Select the review summary or a comment to submit this review.</p>}
        </>
      ) : (
        <div data-slot="ask-publish-buttons" className="flex flex-wrap items-center gap-2 max-md:flex-col max-md:items-stretch">
          {primary}
          {decline}
          {extra}
          <span data-slot="ask-post-count" className="text-meta text-muted-foreground">
            {keptCount === 0
              ? body ? 'post the body without comments' : postable ? 'approve without comments' : 'tick a draft to post it'
              : `${keptCount} of ${total} ${total === 1 ? 'draft' : 'drafts'}`}
          </span>
        </div>
      )}
    </div>
  )
}

function AskChoice({
  label,
  description,
  checkbox,
  selected,
  disabled,
  onClick,
  onView,
  viewing = false,
}: {
  label: string
  description?: string
  checkbox: boolean
  selected: boolean
  disabled: boolean
  onClick: () => void
  /** Shows the option's place in the card's asset (its `view`). */
  onView?: () => void
  viewing?: boolean
}) {
  const text = useContext(AskTextContext)
  const descriptionId = useId()
  const box = cn(
    'flex w-full flex-col gap-0.5 rounded-md border px-3.5 py-2.5 text-left outline-none transition-colors motion-reduce:transition-none pointer-coarse:min-h-11',
    selected ? 'border-primary/60 bg-primary/[0.06]' : 'border-border bg-card',
  )
  const content = (
    <>
      <span className="flex min-w-0 items-start gap-2 text-ui font-semibold text-foreground">
        {checkbox ? (
          <span
            aria-hidden
            className={cn(
              'flex size-4 shrink-0 items-center justify-center rounded border text-micro',
              selected ? 'border-primary bg-primary text-primary-foreground' : 'border-soft-foreground',
            )}
          >
            {selected ? '✓' : ''}
          </span>
        ) : null}
        <span className="min-w-0 break-words">{text.render(label, 'option')}</span>
      </span>
      {description ? (
        <span id={descriptionId} className="min-w-0 break-words text-label text-muted-foreground">{text.render(description, 'option')}</span>
      ) : null}
    </>
  )
  // A chip is a link of its own, and a link inside a button is neither: the button lies over the
  // whole option and the chips sit above it, so a click on a chip opens it and anywhere else picks.
  // View is a button of its own beside the pick, so the option takes the overlay shape below.
  if (onView || text.interactive(label) || (description !== undefined && text.interactive(description))) {
    return (
      <div
        data-slot="ask-choice"
        className={cn(
          box,
          'relative has-[>button:hover]:border-primary/50 has-[>button:hover]:bg-primary/[0.06]',
          'has-[>button:focus-visible]:ring-[3px] has-[>button:focus-visible]:ring-ring/50',
          disabled && 'opacity-50',
        )}
      >
        <button
          type="button"
          disabled={disabled}
          aria-pressed={selected}
          aria-label={text.plain(label)}
          {...(description ? { 'aria-describedby': descriptionId } : {})}
          onClick={onClick}
          className="absolute inset-0 rounded-md outline-none"
        />
        {onView ? (
          <span className="flex min-w-0 items-start gap-2">
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">{content}</span>
            <button
              type="button"
              data-slot="ask-choice-view"
              aria-label={`View ${text.plain(label)}`}
              aria-pressed={viewing}
              onClick={onView}
              className={cn(
                'relative z-10 -my-0.5 shrink-0 rounded-md border px-2 py-0.5 text-label outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 pointer-coarse:min-h-11 pointer-coarse:text-info',
                viewing ? 'border-info/40 text-info' : 'border-transparent text-soft-foreground hover:border-info/40 hover:text-info',
              )}
            >
              View
            </button>
          </span>
        ) : content}
      </div>
    )
  }
  return (
    <button
      type="button"
      data-slot="ask-choice"
      disabled={disabled}
      aria-pressed={selected}
      onClick={onClick}
      className={cn(
        box,
        'focus-visible:ring-[3px] focus-visible:ring-ring/50',
        'hover:border-primary/50 hover:bg-primary/[0.06] disabled:pointer-events-none disabled:opacity-50',
      )}
    >
      {content}
    </button>
  )
}

/** The two answers cezar adds to every question: quiet text beside the agent's own options. */
function AskExtraChoice({
  slot,
  selected,
  disabled,
  onClick,
  children,
}: {
  slot: string
  selected: boolean
  disabled: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      data-slot={slot}
      disabled={disabled}
      aria-pressed={selected}
      onClick={onClick}
      className={cn(
        // Quiet text actions, no boxes (item-86672d); pressed reads as ink and an underline.
        'rounded py-0.5 text-label text-muted-foreground underline-offset-4 outline-none transition-colors motion-reduce:transition-none',
        'focus-visible:ring-[3px] focus-visible:ring-ring/50 pointer-coarse:min-h-11',
        'hover:text-foreground disabled:pointer-events-none disabled:opacity-50',
        selected && 'font-medium text-foreground underline',
      )}
    >
      {children}
    </button>
  )
}

/** Bring an open question card into view and hand it the focus (the `#ask` deep link, the header's Answer). */
export function revealAskCard(card: HTMLElement): void {
  card.scrollIntoView?.({ block: 'center' })
  card.querySelector<HTMLElement>('button, input, textarea')?.focus()
}

/** The latest unresolved question card inside `root`, or null when none is mounted. */
export function latestOpenAskCard(root: ParentNode): HTMLElement | null {
  const cards = root.querySelectorAll<HTMLElement>('[data-slot="ask-card"][data-resolved="false"]')
  return cards.length > 0 ? cards[cards.length - 1]! : null
}
