import { useQueryClient } from '@tanstack/react-query'
import { reviewReceiptError } from '@/api/review-receipts'
import { ArrowRightIcon, ChevronDownIcon, ReplyIcon, SkipForwardIcon, XIcon } from 'lucide-react'
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type MutableRefObject, type ReactNode, type RefObject, type TouchEvent } from 'react'
import { createPortal } from 'react-dom'
import { Link } from 'react-router'

import { updateManagerReviewReceipt, useManagerChat } from '@/api/managers'
import { updateGoalReviewReceipt, useGoalMessages } from '@/api/goals'
import { useMergeCardState } from '@/api/queries'
import { answerQuestion, settleQuestion, useQuestions } from '@/api/questions'
import { ChatMessageBody } from '@/components/chat/chat-message-body'
import { Composer, type ComposerHandle } from '@/components/composer/composer'
import type { PendingAttachment } from '@/components/composer/composer-attachments'
import { carryChatDraft, hasChatDraft, readChatDraft, useChatAttachments, useChatDraft } from '@/components/composer/held-draft'
import { ReferenceStatusProvider } from '@/components/reference-status'
import { ReferenceChip } from '@/components/reference-chip'
import { Button } from '@/components/ui/button'
import { toast } from '@/components/ui/toaster'
import { useNow } from '@/lib/use-now'
import { cn } from '@/lib/utils'
import { PHONE_QUERY, useMediaQuery } from '@/lib/use-media-query'
import { actionTitle, askedQuestion, handoffQuestion, inlineReferenceText } from '@/lib/managers'
import type { DecideAction } from '@/routes/manager/manager-approval'
import { DecisionQueueNav, QueueRail, MergeCard, usePrefetchNextMergeCard } from '@/routes/merge-card/merge-card'
import type { MergeCardMessage, StackEntry } from '@/routes/merge-card/merge-card-model'
import { AuthorLine } from '@/routes/merge-card/merge-card-people'
import { ManagerAskText, ManagerReferenceText } from '@/routes/manager/manager-reference'
import { AskForm, otherAnswerText } from '@/routes/task-thread/ask-card'
import { staleDraftsOf } from '@/routes/task-thread/ask-preview'
import { AskStatusSlotContext } from '@/routes/task-thread/ask-revision'
import { BOX_BUTTON, BOX_FOOTER, MENU_ROW, MenuText, ReviewBoxContext, useReviewBox } from '@/routes/task-thread/review-box'
import { BoxReadMenu } from '@/routes/task-thread/review-box-actions'
import { forgetAskPicks } from '@/routes/task-thread/ask-selections'
import { hasPublishDrafts, isBoxReview } from '@/routes/task-thread/draft-selection'
import { changeUrlNumber, newerAskCardId, parseQuestionKey, REVIEW_CHAT_REQUIRED, reviewDraftPrKey, questionSummary, reviewPublishChoice, splitQuestionText, type AttachmentEntry, type ManagerMessage, type QuestionItem, type QuestionPreview } from '@open-mercato/cezar-api-client'
import { useReviseMark } from '@/routes/task-thread/publish-revise'

import { newViewTaskPath, workspaceSettingsPath } from '../paths'
import { GoalScopeContext, taskHref } from './goal-panel'
import type { GoalTask, SplitAnswer } from './goal-data'
import { DraftsMissing, arrivedCard, draftingTask, draftsCandidates, draftsState, knownDraftsCard, prFramedQuestions, publishesBlind, safeQuestions, useDraftsRequest } from './drafts-missing'
import { continueExistingPrRun } from '../pr-task-reuse'
import type { Decision } from './goal-reply'
import { useNewViewPhone } from '../new-view-shell'
import { DismissQuestionButton } from '@/routes/questions/dismiss-question-button'
import { QuestionDetails } from '@/routes/questions/question-states'
import { refreshPhoneQuestions } from '../phone-questions'
import { QuestionNav, useQuestionKeys, useQuestionSwipe } from './question-nav'
import { inheritedFold, noteQuestionMove, noteQuestionStep, saveInheritedFold, settleQuestionMove, useCardFoldDrag, useCardFoldKey, useFoldAnimation, useFoldSwipe, usePublicationPause, useQuestionEnter, useQuestionFold } from './question-fold'
import { ReviewPublishReceiptLine } from './review-publish-receipt'
import { GoalCompletionButtons, GoalCompletionEvidence, type GoalCompletionReply } from './goal-completion'

// No drafts exist anywhere for that card's PR: someone has to review it first.
const REVIEW_REQUEST = 'No review drafts exist for that card\'s pull request. Review it and ask again with the drafts attached as a "preview".'
// cezar's lookup gave up (the number matches several repositories, or too many reviews): drafts may exist.
const WHICH_REVIEW_REQUEST = 'cezar could not tell which review\'s drafts that card means: its pull request number matches several repositories or reviews. Ask again naming the review task in "about" (or with its drafts attached as a "preview"); review it only if no drafts exist.'

type Action = Extract<ManagerMessage, { kind: 'action' }>
type Assistant = Extract<ManagerMessage, { kind: 'assistant' }>

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** The reply line's label per kind (prototype `KLABEL`, "Propose merge" for merges). */
export function replyLabel(decision: Decision): string {
  if (decision.kind === 'assistant') {
    // An answered review card stays here only to show its result (item-57061c).
    const status = decision.reviewPublishReceipt?.status
    if (status === 'posting') return 'Posting your answer'
    if (status === 'failed') return 'Needs a check'
    if (status) return 'Answered'
    return 'Needs your answer'
  }
  if (decision.action.type === 'merge-pr') return 'Propose merge'
  if (decision.action.type === 'split') return 'Belongs elsewhere?'
  if (decision.action.type === 'handoff') return 'Needs your call'
  if (decision.action.type === 'complete-goal') return 'Goal completion'
  if (decision.action.type === 'cleanup-goals') return 'Clean up goals'
  return 'Needs your approval'
}

/** What its own input says, per kind (prototype `PH`); `short` fits a phone's one-line input. */
export function replyPlaceholder(decision: Decision, short = false): string {
  if (short) {
    if (decision.kind === 'assistant') return 'Answer in your own words…'
    if (decision.action.type === 'merge-pr') return 'What should change first…'
    if (decision.action.type === 'split') return 'Where does it go…'
    if (decision.action.type === 'complete-goal') return 'What is still missing…'
    if (decision.action.type === 'cleanup-goals') return 'What to keep instead…'
    return 'What to do instead…'
  }
  if (decision.kind === 'assistant') return 'Or answer in your own words…'
  if (decision.action.type === 'merge-pr') return 'Or say what should change before it merges…'
  if (decision.action.type === 'split') return 'Or say where it goes…'
  if (decision.action.type === 'handoff') return 'Or say what to do instead…'
  if (decision.action.type === 'complete-goal') return 'Or say what is still missing…'
  if (decision.action.type === 'cleanup-goals') return 'Or say what to keep instead…'
  return 'Or say what you want instead…'
}

const splitQuestion = (action: { runId?: string | undefined; title: string }) =>
  action.runId ? `Move “${action.title}” out of this goal?` : 'Where should this go?'

/** The card's question as one line, never the details under its `---`; every label of a card reads it. */
export const decisionQuestion = (decision: Decision) => decision.kind === 'assistant'
  ? askedQuestion(decision)
  : decision.action.type === 'merge-pr'
    ? `Merge ${decision.action.title ? `“${decision.action.title}”` : `#${decision.action.number}`}?`
    : decision.action.type === 'split' ? splitQuestion(decision.action)
      : decision.action.type === 'handoff' ? handoffQuestion(decision.action) : actionTitle(decision.action)

export function AskedLine({ decision, held = false }: { decision: Decision; held?: boolean }) {
  const what = decisionQuestion(decision)
  return (
    <p data-slot="goal-asked" data-decision={decision.id} id={`decision-${decision.id}`} className="block w-full min-w-0 max-w-full wrap-anywhere px-3 text-center text-meta text-muted-foreground max-md:max-w-[100vw] max-md:text-left">
      Asked you: <b className="font-semibold text-foreground"><ManagerReferenceText text={what} /></b> · {held ? 'waits until you send your draft' : 'in the reply box'}
    </p>
  )
}

/** The reply line's own input: your words and attachments answer the question (prototype `.compose.in`). */
type Draft = {
  text: string
  setText: (text: string) => void
  images: PendingAttachment[]
  setImages: (images: PendingAttachment[]) => void
}

/** The card's own-words box: the chat's composer, so a pasted or dropped image goes with the answer. */
function ReplyInput({ placeholder, shortPlaceholder, label, onSend, draftKey, draft, locked = false, images = true, composerRef }: {
  placeholder: string
  /** A phone's one-line input shows this instead. */
  shortPlaceholder?: string | undefined
  label: string
  onSend: (text: string, attachments: AttachmentEntry[]) => Promise<unknown>
  draftKey: string | undefined
  /** The card's words and attachments, held above the input so they move with it between the card and its folded bar. */
  draft?: Draft | undefined
  locked?: boolean
  /** Off where the answer goes somewhere that cannot carry images. */
  images?: boolean
  composerRef?: RefObject<ComposerHandle | null>
}) {
  const [ownText, setOwnText] = useChatDraft(draft ? undefined : draftKey)
  const [ownImages, setOwnImages] = useChatAttachments(draft ? undefined : draftKey)
  const text = draft ? draft.text : ownText
  const setText = draft ? draft.setText : setOwnText
  const pendingImages = draft ? draft.images : ownImages
  const setPendingImages = draft ? draft.setImages : setOwnImages
  const phone = useMediaQuery(PHONE_QUERY)
  return (
    <div data-slot="goal-reply-input">
      <Composer
        {...(composerRef ? { ref: composerRef } : {})}
        compact
        oneRow
        dictation={false}
        attachments={images}
        value={text}
        onValueChange={setText}
        images={pendingImages}
        onImagesChange={setPendingImages}
        {...(draftKey ? { draftKey } : {})}
        onSubmit={(value, attachments) => onSend(value, attachments)}
        submitDisabled={locked}
        placeholder={phone && shortPlaceholder ? shortPlaceholder : placeholder}
        ariaLabel={label}
        sendShortcut="↵"
        sendHint={false}
      />
    </div>
  )
}

/** An enable, a job or a connector call: approve on the second press, reject, or dismiss it as moot. */
function ApprovalButtons({ decision, onDecide }: { decision: Action; onDecide: DecideAction }) {
  const [armed, setArmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const decide = (verdict: 'approve' | 'reject' | 'dismiss') => {
    setBusy(true)
    void onDecide(decision.id, verdict).catch((error: unknown) => toast(errorText(error), { tone: 'danger' })).finally(() => setBusy(false))
  }
  return (
    <>
      <Button size="sm" disabled={busy} data-slot="goal-approval-approve" onClick={() => (armed ? decide('approve') : setArmed(true))} onBlur={() => setArmed(false)}>
        {armed ? 'Press again to approve' : 'Approve'}
      </Button>
      <Button size="sm" variant="outline" disabled={busy} data-slot="goal-approval-reject" onClick={() => decide('reject')}>Reject</Button>
      <Button size="sm" variant="ghost" disabled={busy} data-slot="goal-approval-dismiss" onClick={() => decide('dismiss')}>Dismiss</Button>
    </>
  )
}

function SplitButtons({ decision, onAnswer, publicationPaused }: {
  decision: Action & { action: Extract<Action['action'], { type: 'split' }> }
  onAnswer: (actionId: string, answer: SplitAnswer) => Promise<unknown>
  publicationPaused: boolean
}) {
  const [busy, setBusy] = useState(false)
  const answer = (choice: SplitAnswer) => {
    if (choice === 'own-goal' && publicationPaused) return
    setBusy(true)
    void onAnswer(decision.id, choice).catch((error: unknown) => toast(errorText(error), { tone: 'danger' })).finally(() => setBusy(false))
  }
  return (
    <>
      <Button size="sm" disabled={busy || publicationPaused} data-slot="goal-split-own" onClick={() => answer('own-goal')}>Make it its own goal</Button>
      {decision.action.targetTitle ? <Button size="sm" variant="outline" disabled={busy} data-slot="goal-split-move" onClick={() => answer('move')}>Move to “{decision.action.targetTitle}”</Button> : null}
      <Button size="sm" variant="ghost" disabled={busy} data-slot="goal-split-keep" onClick={() => answer('keep')}>Keep it here</Button>
    </>
  )
}

/** A handoff only proposes: nothing starts in the other workspace until "Hand it over" (#uc=handoff). */
function HandoffButtons({ decision, onDecide, publicationPaused }: { decision: Action; onDecide: DecideAction; publicationPaused: boolean }) {
  const [busy, setBusy] = useState(false)
  const decide = (verdict: 'approve' | 'reject') => {
    if (verdict === 'approve' && publicationPaused) return
    setBusy(true)
    void onDecide(decision.id, verdict).catch((error: unknown) => toast(errorText(error), { tone: 'danger' })).finally(() => setBusy(false))
  }
  return (
    <>
      <Button size="sm" disabled={busy || publicationPaused} data-slot="goal-handoff-approve" onClick={() => decide('approve')}>Hand it over</Button>
      <Button size="sm" variant="outline" disabled={busy} data-slot="goal-handoff-reject" onClick={() => decide('reject')}>Not now</Button>
    </>
  )
}

/** The words that close the old card once its re-asked copy was answered in the task. */
export const answeredInTask = (task: { projectId: string; runId: string }, answer: string) =>
  `I answered this in [[task:${task.projectId}/${task.runId}]], which re-asked it with the exact drafts: ${answer}\nThe task acts on it; don't post anything for it yourself.`

/** A question with nothing to pick yet: its details fold under it, as on every open card. */
function BlindQuestion({ questions }: { questions: ReadonlyArray<{ question: string }> }) {
  const details = questions.flatMap(({ question }) => splitQuestionText(question).details ?? []).join('\n\n')
  return (
    <>
      <p data-slot="goal-blind-question" className="mb-1.5 text-body"><ManagerReferenceText text={questions.map(({ question }) => questionSummary(question)).join(' ')} /></p>
      {details ? <QuestionDetails className="mb-1.5"><ManagerReferenceText text={details} /></QuestionDetails> : null}
    </>
  )
}

/**
 * A publishing card without its drafts (#2616). Never a lock: the picks that publish nothing, your
 * own words and Skip stay live; the drafts request is a quiet line that survives leaving the page;
 * and the drafting task's re-asked card, with its preview, takes this card's place as soon as it lands.
 */
function BlindAsk({ decision, ask, ownerId, onAnswerAsk: answerAsk, onAskManager, onSkip, draftKey, draft, folded, freeSend }: {
  decision: Assistant
  ask: NonNullable<Assistant['ask']>
  ownerId: string
  onAnswerAsk: (question: Assistant, text: string) => Promise<unknown>
  onAskManager: (text: string) => Promise<unknown>
  onSkip?: ((question: Assistant) => void | Promise<unknown>) | undefined
  draftKey: string | undefined
  draft: Draft
  /** Folded: its own words go through the folded bar's input, via `freeSend`. */
  folded: boolean
  freeSend: MutableRefObject<((text: string) => Promise<unknown>) | undefined>
}) {
  const queryClient = useQueryClient()
  const drafts = useDraftsRequest({ decisionId: decision.id, askedSince: decision.at, ask })
  const { reasked, task } = drafts
  const held = decision.askClosed !== undefined
  const answerDecision = async (question: Assistant, text: string) => {
    // A held relay is already closed. While the replacement is still coming, reply to its task.
    if (held && task) await continueExistingPrRun(task.projectId, task.runId, text)
    else await answerAsk(question, text)
    drafts.forget()
  }
  const closeRelayed = async (question: Assistant, text: string) => {
    drafts.forget()
    if (!held) await answerAsk(question, text)
  }
  // Drafts cezar already holds (an open card on the same id or task): shown at once, no round trip.
  const questionList = useQuestions()
  const chat = useManagerChat(ownerId)
  const known = useMemo(
    () => knownDraftsCard(ask, draftsCandidates([
      ...(questionList.data?.closed ?? []), ...(questionList.data?.open ?? []),
    ], chat.messages, ownerId), decision.at),
    [ask, questionList.data, chat.messages, ownerId, decision.at],
  )
  // Answered on the task's own card (it posts); the old card closes with that answer.
  const answerReasked = async (text: string) => {
    if (!reasked || !task) return answerDecision(decision, text)
    settleQuestion(queryClient, await answerQuestion(reasked.key, text))
    await closeRelayed(decision, answeredInTask(task, text)).catch((error: unknown) => toast(errorText(error), { tone: 'danger' }))
  }
  useEffect(() => {
    freeSend.current = answerReasked
  })
  const deliver = (answer: (text: string) => Promise<unknown>) => ({
    mode: 'live' as const,
    isPending: false,
    send: async (text: string) => { try { await answer(text); return undefined } catch (error) { return errorText(error) } },
  })
  const safe = prFramedQuestions(safeQuestions(ask.questions), ask, task?.projectId)
  // No drafts anywhere and no review task: ask for a review once; past the stall window it can be asked again.
  const [reviewAskedAt, setReviewAskedAt] = useState<string | undefined>(undefined)
  const askingReview = useRef(false)
  const reviewNow = useNow(15_000, reviewAskedAt !== undefined)
  const reviewPhase = draftsState({ askedAt: reviewAskedAt, run: undefined, arrived: false, now: Math.max(reviewNow, Date.now()) })
  const askForReview = async () => {
    if (askingReview.current || reviewPhase === 'pending') return
    askingReview.current = true
    setReviewAskedAt(new Date().toISOString())
    try {
      await onAskManager(ask.draftsLookup === 'ambiguous' ? WHICH_REVIEW_REQUEST : REVIEW_REQUEST)
    } catch (error) {
      setReviewAskedAt(undefined)
      toast(errorText(error), { tone: 'danger' })
    } finally {
      askingReview.current = false
    }
  }
  return (
    <>
      {reasked && task ? (
        <div data-slot="drafts-arrived" className="mb-2.5">
          <p className="mb-1.5 flex flex-wrap items-center gap-1.5 text-ui text-muted-foreground">
            The drafts are here, from <ManagerReferenceText text={`[[task:${task.projectId}/${task.runId}]]`} />
          </p>
          <PublishAsk decision={decision} ownerId={ownerId} card={reasked} task={task} taskCard={reasked} onAnswerAsk={closeRelayed} onAskManager={onAskManager} />
        </div>
      ) : known ? (
        <div data-slot="drafts-known" className="mb-2.5">
          <PublishAsk
            decision={decision}
            ownerId={ownerId}
            card={{ id: decision.id, questions: ask.questions, preview: known.preview, ...(ask.prEnded ? { prEnded: ask.prEnded } : {}) }}
            task={known.task}
            taskCard={known.source?.kind === 'task' ? known.source.card : undefined}
            draftMessageId={known.source?.kind === 'manager' ? known.source.messageId : undefined}
            reviseAskId={known.cardId}
            onAnswerAsk={answerDecision}
            onAskManager={onAskManager}
          />
        </div>
      ) : (
        <>
          <DraftsMissing phase={task ? drafts.phase : reviewPhase} task={task} error={drafts.error}
            ambiguous={ask.draftsLookup === 'ambiguous'} onRequest={task ? drafts.request : askForReview} />
          <ManagerAskText ask={ask}>
            {/* Only what publishes nothing is a pick until the drafts arrive. */}
            {safe.length === 0 ? <BlindQuestion questions={ask.questions} /> : null}
            {safe.length > 0 ? (
              <AskForm
                oneAtATime
                ask={{ id: decision.id, questions: safe, ...(ask.prEnded ? { prEnded: ask.prEnded } : {}) }}
                ownerId={ownerId}
                delivery={deliver((text) => answerDecision(decision, text))}
                asker="Your decision"
                framed={false}
              />
            ) : null}
          </ManagerAskText>
        </>
      )}
      {onSkip ? <div className="mb-2.5 flex flex-wrap items-center gap-2"><SkipAsk decision={decision} onSkip={onSkip} /></div> : null}
      {folded ? null : (
        <ReplyInput
          draftKey={draftKey}
          draft={draft}
          placeholder="Or answer in your own words…"
          shortPlaceholder="Answer in your own words…"
          label="Answer: Needs your answer"
          images={false}
          onSend={(text) => answerReasked(text)}
        />
      )}
    </>
  )
}

function SkipAsk<D extends Decision>({ decision, onSkip, look }: { decision: D; onSkip: (decision: D) => void | Promise<unknown>; /** In the review box: beside its buttons, or a row of its ⋯ menu. */ look?: 'box' | 'menu' }) {
  const [busy, setBusy] = useState(false)
  const skip = () => {
    setBusy(true)
    void Promise.resolve(onSkip(decision)).catch((error: unknown) => toast(errorText(error), { tone: 'danger' })).finally(() => setBusy(false))
  }
  if (look === 'menu') {
    return <button type="button" disabled={busy} data-slot="goal-ask-skip" aria-label="Skip" className={MENU_ROW} onClick={skip}><SkipForwardIcon aria-hidden="true" /><MenuText hint="Waits under Skipped">Skip</MenuText></button>
  }
  return (
    <Button
      size="sm"
      variant="ghost"
      disabled={busy}
      className={cn('shrink-0 whitespace-nowrap text-muted-foreground pointer-coarse:min-h-11', look && cn(BOX_BUTTON, 'px-3'))}
      data-slot="goal-ask-skip"
      title="Not now: it waits under Skipped until you reopen it"
      onClick={skip}
    >
      Skip
    </Button>
  )
}

type TaskRef = { projectId: string; runId: string }
type ShownCard = {
  id?: string | undefined
  key?: string
  cardId?: string | undefined
  questions: NonNullable<Assistant['ask']>['questions']
  preview?: QuestionPreview | undefined
  prEnded?: NonNullable<Assistant['ask']>['prEnded']
  assets?: NonNullable<Assistant['ask']>['assets']
  about?: NonNullable<Assistant['ask']>['about']
}

/**
 * EVERY publishing card in the reply box: the decision's own drafts, drafts cezar already holds from
 * another card, or the drafting task's re-asked card. One component, so Post selected, the review
 * state, Revise, Redo drafts and v1 · v2 reach all three. Revise goes to the task that drafted them
 * (the manager when none is named); its re-asked card with the new drafts
 * takes this one's place: answered there, it posts, and the decision closes with that answer.
 */
function PublishAsk({ decision, ownerId, card, task, taskCard, draftMessageId, reviseAskId, onAnswerAsk, onAskManager, extraActions, staleDrafts, publishFooterSlot, publicationPaused, locked }: {
  decision: Assistant
  ownerId: string
  /** What is shown until a revision lands: the decision's ask, a borrowed preview or the task's card. */
  card: ShownCard
  task: TaskRef | undefined
  /** The task's own open card being shown: an answer settles it and closes the decision. */
  taskCard?: QuestionItem | undefined
  draftMessageId?: string | undefined
  /** The card id the drafting task re-asks on, when it is not the shown card's own. */
  reviseAskId?: string | undefined
  onAnswerAsk: (question: Assistant, text: string) => Promise<unknown>
  onAskManager: (text: string) => Promise<unknown>
  /** The stack's Skip, in the card's own action bar. */
  extraActions?: ReactNode
  staleDrafts?: ComponentProps<typeof AskForm>['staleDrafts']
  publishFooterSlot?: HTMLElement | null | undefined
  publicationPaused?: boolean | undefined
  locked?: boolean | undefined
}) {
  const queryClient = useQueryClient()
  const scope = useContext(GoalScopeContext)
  // Keyed by the decision, never by the shown card: a revision from any source is its next version.
  const versionKey = `${ownerId}:${decision.ask?.id ?? decision.id}`
  const phone = useNewViewPhone()
  const mark = useReviseMark(versionKey)
  const questionList = useQuestions(Boolean(task)).data
  const open = questionList?.open
  const newer = mark && task
    ? arrivedCard(open?.filter((item) => item.key !== mark.previousKey), task, decision.at, mark.askId)
    : undefined
  const liveTask = !newer && task && decision.ask && !decision.reviewPublishReceipt
    ? knownDraftsCard(
        decision.ask,
        draftsCandidates([...(questionList?.closed ?? []), ...(open ?? [])], [], ownerId)
          .filter((candidate) => candidate.source?.kind === 'task'),
        decision.at,
      )
    : undefined
  const liveTaskCard = liveTask?.source?.kind === 'task' ? liveTask.source.card : undefined
  const via = newer ?? liveTaskCard ?? taskCard
  const livePreview = liveTaskCard?.preview
    ? {
        ...liveTaskCard.preview,
        ...(liveTaskCard.preview.reviewHeadSha ? {} : card.preview?.reviewHeadSha
          && (Date.parse(liveTaskCard.askedAt) <= Date.parse(decision.at)
            || (liveTaskCard.preview.body === card.preview.body
              && JSON.stringify(liveTaskCard.preview.items) === JSON.stringify(card.preview.items)))
          ? { reviewHeadSha: card.preview.reviewHeadSha } : {}),
        ...(liveTaskCard.preview.prUrl ? {} : card.preview?.prUrl ? { prUrl: card.preview.prUrl } : {}),
      }
    : undefined
  const shown: ShownCard = newer ?? (liveTaskCard && livePreview
    ? { ...card, preview: livePreview, ...(liveTaskCard.prEnded ? { prEnded: liveTaskCard.prEnded } : {}) }
    : card)
  const preview = shown.preview
  const prEnded = via?.prEnded ?? shown.prEnded ?? decision.ask?.prEnded
  const [pending, setPending] = useState(false)
  // The same replace rule the poster refuses on: an older card links the newer one instead of posting.
  const goalMessages = useGoalMessages(scope?.workspaceId, scope?.goalId).data?.messages
  const workspaceChat = useManagerChat(ownerId, !scope)
  const newerId = newerAskCardId(scope ? goalMessages ?? [] : workspaceChat.messages, decision.id)
  const newerCardHref = newerId ? `#decision-${newerId}` : undefined
  const publishReceipt = async (text: string, submitPreview?: QuestionPreview) => {
    const receipt = decision.reviewPublishReceipt
    const replaceAttemptId = receipt?.status === 'failed' && receipt.retryable ? receipt.attemptId : undefined
    const draft = submitPreview ?? preview
    const input = {
      operation: 'submit' as const,
      answer: text,
      ...(draft ? { preview: draft } : {}),
      ...(via?.source.kind === 'task' && parseQuestionKey(via.key)?.kind === 'task' ? { taskQuestionKey: via.key } : {}),
      ...(!via && draftMessageId ? { draftMessageId } : {}),
      ...(replaceAttemptId ? { replaceAttemptId } : {}),
    }
    if (scope) await updateGoalReviewReceipt(queryClient, scope.workspaceId, scope.goalId, decision.id, input)
    else await updateManagerReviewReceipt(queryClient, ownerId, decision.id, input)
    if (phone) refreshPhoneQuestions(queryClient, ownerId)
  }
  const reviewSubmit = async (answer: string, submitPreview: QuestionPreview) => {
    try {
      setPending(true)
      await publishReceipt(answer, submitPreview)
      return undefined
    } catch (error) {
      return reviewReceiptError(error)
    } finally {
      setPending(false)
    }
  }
  const send = async (text: string) => {
    const publishingReview = reviewPublishChoice(text) !== undefined
    try {
      if (publishingReview) {
        setPending(true)
        await publishReceipt(text)
      } else if (via && task) {
        settleQuestion(queryClient, await answerQuestion(via.key, text))
        await onAnswerAsk(decision, answeredInTask(task, text)).catch((error: unknown) => toast(errorText(error), { tone: 'danger' }))
      } else {
        await onAnswerAsk(decision, text)
      }
      return undefined
    } catch (error) {
      return publishingReview ? reviewReceiptError(error) : errorText(error)
    } finally {
      setPending(false)
    }
  }
  const linked = task && decision.ask?.about?.find((ref) => 'task' in ref && ref.task === `${task.projectId}/${task.runId}`)
  const linkedAskId = linked && 'task' in linked ? linked.ask : undefined
  const original = via ?? arrivedCard(open, task, undefined, reviseAskId ?? linkedAskId)
  // The card's own ask id before the message id: a re-ask reuses it, and the stack hides by it.
  const askId = original?.cardId ?? reviseAskId ?? linkedAskId ?? shown.cardId ?? (newer ? shown.id : undefined) ?? decision.ask?.id ?? shown.id ?? decision.id
  const revise = !decision.reviewPublishReceipt && hasPublishDrafts(preview) ? {
    askId,
    previousKey: original?.key,
    send: (text: string) => (task ? continueExistingPrRun(task.projectId, task.runId, text) : onAskManager(text)),
  } : undefined
  if (newerCardHref && !decision.reviewPublishReceipt) {
    return (
      <p data-slot="publish-replaced" className="text-ui text-muted-foreground">
        Replaced, <a href={newerCardHref} className="font-medium text-foreground underline underline-offset-4">open the newer card</a>
      </p>
    )
  }
  return (
    <ManagerAskText ask={shown}>
      <AskForm
        oneAtATime
        ask={{
          id: via ? via.cardId ?? via.key : shown.id ?? decision.id,
          questions: shown.questions,
          ...(preview ? { preview } : {}),
          ...(prEnded ? { prEnded } : {}),
          assets: shown.assets ?? decision.ask?.assets,
          about: shown.about ?? decision.ask?.about,
          askedAt: newer?.askedAt ?? decision.at,
        }}
        askingTask={via?.source.kind === 'task' ? `${via.source.projectId}/${via.source.runId}` : undefined}
        ownerId={ownerId}
        delivery={{ mode: 'live', isPending: pending, send }}
        asker="Your decision"
        framed={false}
        versionKey={versionKey}
        reviewSubmit={reviewSubmit}
        initialReviewAnswer={decision.reviewPublishReceipt ? decision.askAnswer : undefined}
        revise={revise}
        reviseTarget={task ? <ManagerReferenceText text={`[[task:${task.projectId}/${task.runId}]]`} /> : 'the manager'}
        questionKey={via?.key}
        inboxKeys={via?.key ? [via.key] : undefined}
        rereviewAskId={askId}
        newerCardHref={newerCardHref}
        extraActions={extraActions}
        staleDrafts={staleDrafts}
        publishFooterSlot={publishFooterSlot}
        publicationPaused={publicationPaused}
        locked={locked}
      />
    </ManagerAskText>
  )
}

function NextQuestion({ onNext }: { onNext: () => Promise<unknown> }) {
  const [busy, setBusy] = useState(false)
  const box = useReviewBox()
  return (
    <Button size="sm" variant="ghost" type="button" disabled={busy} data-slot="goal-receipt-next" aria-label={box ? 'Next question →' : undefined} className={cn('shrink-0 whitespace-nowrap text-muted-foreground pointer-coarse:min-h-11', box && cn(BOX_BUTTON, 'px-3'))}
      onClick={() => {
        setBusy(true)
        void onNext().catch((error: unknown) => toast(errorText(error), { tone: 'danger' })).finally(() => setBusy(false))
      }}>
      {box ? 'Next →' : 'Next question →'}
    </Button>
  )
}

/** Receipts stay actionable in the transcript after Next, including failures that arrive later. */
export function GoalReviewReceipt({ decision, showNext = false, onSkip, publishFooterSlot, nextLabel, publicationPaused: cardPaused }: {
  decision: Assistant
  showNext?: boolean
  /** The stack's Skip; it joins the card's own action bar when the card is shown. */
  onSkip?: ((decision: Assistant) => void | Promise<unknown>) | undefined
  publishFooterSlot?: HTMLElement | null | undefined
  nextLabel?: string | undefined
  publicationPaused?: boolean | undefined
}) {
  const scope = useContext(GoalScopeContext)
  const queryClient = useQueryClient()
  const box = useReviewBox()
  const [editing, setEditing] = useState<string>()
  // Edit choices puts Post where it was tapped, so a double tap must not publish the old choices.
  const [editPaused, pauseForEdit] = usePublicationPause()
  const publicationPaused = cardPaused || editPaused
  const receipt = decision.reviewPublishReceipt
  const ask = decision.ask
  if (!scope || !receipt) return null
  const editActive = receipt.status === 'failed' && receipt.retryable && editing === receipt.attemptId
  const reviewOnly = async () => { throw new Error(REVIEW_CHAT_REQUIRED) }
  // Nothing posted, the comments went stale: the card itself warns and leads with Revise (#2818).
  if (ask && receipt.status === 'failed' && receipt.retryable && receipt.staleComments?.length) {
    const revise = async () => { await updateGoalReviewReceipt(queryClient, scope.workspaceId, scope.goalId, decision.id, { operation: 'redo', attemptId: receipt.attemptId }) }
    // The stack's way on, as the receipt line offers it in every other state.
    const next = showNext ? <NextQuestion onNext={() => {
      noteQuestionMove(decision.id, 1, { protectPublication: true })
      return updateGoalReviewReceipt(queryClient, scope.workspaceId, scope.goalId, decision.id, { operation: 'next' })
        .then((result) => { settleQuestionMove(decision.id, true); return result }, (error: unknown) => { settleQuestionMove(decision.id, false); throw error })
    }} /> : null
    // The review box keeps Skip among its own actions.
    const moveOn = box ? next ?? undefined : next || onSkip ? <>{next}{onSkip ? <SkipAsk decision={decision} onSkip={onSkip} /> : null}</> : undefined
    // Revise runs: the card waits calmly in place; the way on stays open (item-c419f8).
    if (receipt.revising) {
      return (
        <div data-slot="goal-review-revising" className="flex min-w-0 flex-col gap-3">
          <div role="status" className="flex min-w-0 flex-col gap-1 rounded-xl border bg-card px-3.5 py-3">
            <strong className="shimmer text-ui font-semibold">Revising the comments for the new changes</strong>
            <span className="text-label text-muted-foreground">
              The review agent is re-reviewing only what changed. You can move on to the next question; this card comes back here with the revised comments when they are ready.
            </span>
          </div>
          <div role="group" aria-label="Review drafts, locked while revising" className="min-w-0">
            <PublishAsk decision={decision} ownerId={scope.workspaceId} card={{ ...ask, id: decision.id }} task={draftingTask(ask)} onAnswerAsk={reviewOnly} onAskManager={reviewOnly} locked />
          </div>
          {box ? publishFooterSlot && createPortal(<div className={cn(BOX_FOOTER, 'flex-row items-center justify-end gap-1')}>{moveOn}{box.skip?.('box')}<BoxReadMenu preview={ask.preview}>{box.dismiss?.('menu')}</BoxReadMenu></div>, publishFooterSlot)
            : moveOn ? <div className="flex flex-wrap items-center justify-end gap-2">{moveOn}</div> : null}
        </div>
      )
    }
    return (
      <div className="flex min-w-0 flex-col gap-2">
        {receipt.revisionError ? (
          <p role="alert" data-slot="goal-review-revision-error" className="text-label text-destructive">
            Revising failed: {receipt.revisionError} Nothing was posted.
          </p>
        ) : null}
        <PublishAsk decision={decision} ownerId={scope.workspaceId} card={{ ...ask, id: decision.id }} task={draftingTask(ask)} onAnswerAsk={reviewOnly} onAskManager={reviewOnly}
          staleDrafts={{ ...staleDraftsOf(receipt), onRevise: revise }}
          extraActions={moveOn} publishFooterSlot={publishFooterSlot} publicationPaused={publicationPaused} />
      </div>
    )
  }
  return (
    <div className="flex flex-col gap-2">
      <ReviewPublishReceiptLine id={decision.id} managerId={scope.workspaceId} goalId={scope.goalId} receipt={receipt} showNext={showNext} publicationPaused={publicationPaused} preview={ask?.preview}
        // Editing puts the review's own actions in the footer; the receipt then keeps to its line.
        nextSlot={!editActive && (box || receipt.status === 'posted' || receipt.status === 'discarded') ? publishFooterSlot : undefined}
        nextLabel={receipt.status === 'posted' || receipt.status === 'discarded' ? nextLabel : undefined}
        onEdit={ask && receipt.status === 'failed' ? () => { setEditing(receipt.attemptId); pauseForEdit() } : undefined} />
      {ask && (editActive || (showNext && receipt.status === 'posting')) ? (
        <div role="group" aria-label={editActive ? 'Review drafts' : 'Review drafts, locked while posting'} className="min-w-0">
          <PublishAsk decision={decision} ownerId={scope.workspaceId} card={{ ...ask, id: decision.id }} task={draftingTask(ask)} onAnswerAsk={reviewOnly} onAskManager={reviewOnly}
            publishFooterSlot={editActive ? publishFooterSlot : undefined} publicationPaused={publicationPaused} locked={!editActive} />
        </div>
      ) : null}
    </div>
  )
}

/** The folded card: its header chip, the question's first line and how many it asks. Tap or swipe up opens it. */
function FoldedBar({ decision, label, onUnfold }: { decision: Decision; label: string; onUnfold: () => void }) {
  const questions = decision.kind === 'assistant' ? decision.ask?.questions ?? [] : []
  const chip = questions[0]?.header
  // A button can't hold the chips' own links, so the bar reads the markers as `#12`.
  const text = inlineReferenceText(decisionQuestion(decision))
  return (
    <button type="button" data-slot="goal-reply-unfold" aria-expanded="false" aria-label={`Show the question: ${text}`} onClick={onUnfold} className="flex w-full min-w-0 flex-col items-stretch gap-1 px-3.5 pt-1.5 pb-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <span aria-hidden="true" className="mx-auto h-1 w-9 shrink-0 rounded-full bg-[color-mix(in_srgb,var(--foreground)_28%,transparent)]" />
      <span className="truncate text-label text-soft-foreground">{label}</span>
      <span className="flex min-h-7 min-w-0 items-center gap-2">
        {chip ? <span data-slot="goal-reply-folded-chip" className="max-w-[40%] shrink-0 truncate rounded-full bg-muted px-2 py-0.5 text-micro font-medium text-muted-foreground">{chip}</span> : null}
        <span data-slot="goal-reply-folded-question" className="min-w-0 flex-1 truncate text-ui font-semibold">{text}</span>
        {questions.length > 1 ? <span data-slot="goal-reply-folded-count" className="shrink-0 text-label text-muted-foreground">{questions.length} questions</span> : null}
      </span>
    </button>
  )
}

/**
 * The goal's reply line (prototype `responseArea`, restored 3 Dec): while a question or approval is
 * open, the reply box IS that question: its label and "1 of N", the pull request for a merge, the
 * question and the manager's reason, its choices, and your own words in its input. Nothing is
 * stacked on it; the stream keeps a quiet "Asked you" marker where it was asked.
 */
/**
 * What a card's reply box takes: nothing for a goal completion without controls, text for a blind
 * ask or a goal completion with controls, and text and attachments for the other composers.
 */
export function cardReplyAccepts(decision: Decision, { completion }: { completion: boolean }): 'none' | 'text' | 'full' {
  if (decision.kind === 'assistant' && decision.ask) {
    if (decision.reviewPublishReceipt) return 'full'
    return publishesBlind(decision.ask) ? 'text' : 'full'
  }
  if (decision.kind === 'action' && decision.action.type === 'complete-goal') return completion ? 'text' : 'none'
  return 'full'
}

type GoalReplyLineProps = {
  decision: Decision
  position: number
  total: number
  /** A merge being run is not counted (#2763): its line says how many cards still wait behind it instead. */
  waiting?: number | undefined
  /** Whether another card is there to move to; defaults to `total > 1`. */
  movable?: boolean | undefined
  /** Move through the open questions (‹ ›, ←/→, a swipe); moving on keeps this one open. */
  onPrev?: (() => void) | undefined
  onNext?: (() => void) | undefined
  tasks: readonly GoalTask[]
  /** The workspace whose question this is: the options form keeps its picks under it. */
  ownerId: string
  onDecide: DecideAction
  onAnswerSplit: (actionId: string, answer: SplitAnswer) => Promise<unknown>
  /** A question's answer, delivered where it was asked (its workspace chat or the goal's). */
  onAnswerAsk: (question: Assistant, text: string, attachments?: AttachmentEntry[]) => Promise<unknown>
  /** Not now (item-cfec0d): the card leaves the stack, kept skipped until reopened. Any card type. */
  onSkipAsk?: ((decision: Decision) => void | Promise<unknown>) | undefined
  dismissKey?: string | undefined
  /** Free words for an approval: the goal's chat (a merge reply also sends it back). */
  onSend: (text: string, attachments?: AttachmentEntry[]) => Promise<unknown>
  draftKey?: string
  /** Where Reply mode keeps its words, per merge card; `draftKey` then holds the free composer's. */
  replyDraftKey?: string | undefined
  completion?: GoalCompletionReply
  /** Every open card in the stack, for the merge card's dots and grouped list. */
  stack?: readonly StackEntry[] | undefined
  /** Jump straight to one card of the stack. */
  onJump?: ((id: string) => void) | undefined
  /** Words for the goal's chat, about nothing on the card (the merge card's free composer). */
  onChat?: ((text: string, attachments?: AttachmentEntry[]) => Promise<unknown>) | undefined
}

/** A merge proposal gets the merge card (design v-b); every other card keeps the reply line. */
export function GoalReplyLine(props: GoalReplyLineProps) {
  const { decision } = props
  return decision.kind === 'action' && decision.action.type === 'merge-pr' ? <MergeReplyLine {...props} /> : <CardReplyLine {...props} />
}

function jumpToCard(from: string, to: string, stack: readonly StackEntry[] | undefined, onJump: GoalReplyLineProps['onJump']) {
  if (!onJump || !stack || from === to) return
  const destination = stack.findIndex((entry) => entry.id === to)
  if (destination < 0) return
  const step = destination < stack.findIndex((entry) => entry.id === from) ? -1 : 1
  noteQuestionStep(from, step, { protectPublication: true, jumpTo: to })
  onJump(to)
}

/** Whether a line-clamped element hides part of its text, at its current width. */
function useClamped(element: HTMLElement | null, text: string) {
  const [clamped, setClamped] = useState(false)
  useLayoutEffect(() => {
    if (!element) return
    const read = () => setClamped(element.scrollHeight > element.clientHeight + 1)
    read()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(read)
    observer.observe(element)
    return () => observer.disconnect()
  }, [element, text])
  return clamped
}

function CardReplyLine({ decision, position, total, waiting, movable, tasks, ownerId, onDecide, onAnswerSplit, onAnswerAsk, onSkipAsk, dismissKey, onSend, onPrev, onNext, onJump, onChat, stack, draftKey, completion }: GoalReplyLineProps) {
  const scope = useContext(GoalScopeContext)
  const receipt = decision.kind === 'assistant' ? decision.reviewPublishReceipt : undefined
  const preview = decision.kind === 'assistant' ? decision.ask?.preview : undefined
  const task = decision.kind === 'assistant' && decision.ask ? draftingTask(decision.ask) : undefined
  const publish = Boolean(receipt) || hasPublishDrafts(preview)
  // A receipt always gets the box; a card gets it only when the box can draw its actions.
  const review = Boolean(receipt) || (decision.kind === 'assistant' && decision.ask !== undefined && isBoxReview(decision.ask))
  const label = `${replyLabel(decision)}${waiting !== undefined ? (waiting > 0 ? ` · ${waiting} more waiting` : '') : total > 1 ? ` · ${position} of ${total}` : ''}`
  const [titleElement, setTitleElement] = useState<HTMLElement | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const reviewWrapper = useRef<HTMLDivElement>(null)
  const canMove = Boolean(onPrev && onNext) && (movable ?? total > 1)
  usePrefetchNextMergeCard(canMove ? stack : undefined, decision.id, canMove)
  const prev = () => { if (!canMove) return; noteQuestionStep(decision.id, -1); onPrev?.() }
  const next = () => { if (!canMove) return; noteQuestionStep(decision.id, 1); onNext?.() }
  const publicationPaused = useQuestionEnter(box, decision.id)
  useQuestionKeys(review ? reviewWrapper : box, canMove, prev, next)
  const swipe = useQuestionSwipe(canMove, prev, next)
  // The card folds to a slim bar so the chat behind it can be read first (item-f45f3b); a phone also swipes it.
  const phone = useNewViewPhone()
  const [folded, setFoldedNow] = useQuestionFold(decision.id, true)
  const captureFold = useFoldAnimation(box, folded)
  const setFolded = (next: boolean) => {
    if (next !== folded) captureFold()
    setFoldedNow(next)
  }
  const content = useRef<HTMLElement>(null)
  const [publishFooterSlot, setPublishFooterSlot] = useState<HTMLDivElement | null>(null)
  // The card has already tracked the finger. Finish with the same snap as the merge card.
  useCardFoldDrag(box, phone && review, folded, setFoldedNow, '[data-slot="goal-reply-content"], [data-slot="goal-review-actions"]')
  useCardFoldKey(review, () => setFoldedNow(!folded))
  const foldSwipe = useFoldSwipe(phone && !review, folded, setFolded, () => content.current)
  const [draftText, setDraftText] = useChatDraft(draftKey)
  const [draftImages, setDraftImages] = useChatAttachments(draftKey)
  const draft = useMemo<Draft>(
    () => ({ text: draftText, setText: setDraftText, images: draftImages, setImages: setDraftImages }),
    [draftText, setDraftText, draftImages, setDraftImages],
  )
  const blindSend = useRef<(text: string) => Promise<unknown>>(undefined)
  // The card's revision status lands in the sticky head, in sight however far the drafts scroll (item-69c7b5).
  const [statusSlot, setStatusSlot] = useState<HTMLElement | null>(null)
  const touch = {
    onTouchStart: (event: TouchEvent) => { swipe.onTouchStart?.(event); foldSwipe.onTouchStart?.(event) },
    onTouchEnd: (event: TouchEvent) => { swipe.onTouchEnd?.(event); foldSwipe.onTouchEnd?.(event) },
  }
  let sub: ReactNode = null
  let question: ReactNode = null
  let evidence: ReactNode = null
  let buttons: ReactNode = null
  type Send = (text: string, attachments?: AttachmentEntry[]) => Promise<unknown>
  let send: Send = onSend
  let input: ReactNode = undefined
  // What the folded bar's input sends: the card's free-text answer, as its "Other…" would.
  let freeSend: Send | undefined
  // The blind card's answers go through paths that carry no images.
  let freeImages = true
  if (decision.kind === 'assistant' && decision.ask) {
    const ask = decision.ask
    // Answered in words: the card's picks are spent too, so a reload never brings them back.
    const spent = <T,>(answer: Promise<T>) => answer.then((result) => {
      forgetAskPicks(ownerId, { id: decision.id, questions: ask.questions })
      return result
    })
    send = (text, attachments) => spent(onAnswerAsk(decision, text, attachments))
    const only = ask.questions.length === 1 && !hasPublishDrafts(ask.preview) ? ask.questions[0] : undefined
    freeSend = only ? (text, attachments) => send(otherAnswerText(only, text), attachments) : send
    // A card asked before previews existed: never a lock, only its blind picks wait (#2616).
    if (receipt && scope) {
      buttons = <GoalReviewReceipt decision={decision} showNext onSkip={onSkipAsk} publishFooterSlot={publishFooterSlot} publicationPaused={publicationPaused}
        nextLabel={canMove ? 'Next →' : 'Back to chat'} />
      input = null
      freeSend = undefined
    } else if (publishesBlind(ask)) {
      buttons = <BlindAsk decision={decision} ask={ask} ownerId={ownerId} onAnswerAsk={onAnswerAsk} onAskManager={onSend} onSkip={onSkipAsk} draftKey={draftKey} draft={draft} folded={folded} freeSend={blindSend} />
      input = null
      freeImages = false
      freeSend = (text) => {
        const answer = blindSend.current
        return answer ? spent(answer(text)) : Promise.reject(new Error('Open the question to answer it'))
      }
    } else {
      // Skip joins the card's own action bar rather than floating on a line of its own.
      buttons = <PublishAsk decision={decision} ownerId={ownerId} card={{ ...ask, id: decision.id }} task={task} onAnswerAsk={onAnswerAsk} onAskManager={onSend}
        publishFooterSlot={publishFooterSlot} publicationPaused={publicationPaused}
        extraActions={!review && onSkipAsk ? <SkipAsk decision={decision} onSkip={onSkipAsk} /> : undefined} />
    }
  } else if (decision.kind === 'action') {
    const action = decision.action
    if (action.type === 'split') {
      const split = decision as Action & { action: typeof action }
      question = splitQuestion(action)
      buttons = <SplitButtons decision={split} onAnswer={onAnswerSplit} publicationPaused={publicationPaused} />
    } else if (action.type === 'handoff') {
      question = handoffQuestion(action)
      const found = action.evidence
      const foundTask = found ? tasks.find((candidate) => candidate.projectId === found.projectId && candidate.runId === found.runId) : undefined
      evidence = found
        ? <Link to={foundTask ? taskHref(foundTask, scope) : newViewTaskPath(found.projectId, found.runId)} data-slot="goal-handoff-evidence" className="underline underline-offset-2 hover:text-foreground">See what I found</Link>
        : null
      buttons = <HandoffButtons decision={decision} onDecide={onDecide} publicationPaused={publicationPaused} />
    } else if (action.type === 'complete-goal') {
      question = actionTitle(action)
      evidence = <GoalCompletionEvidence text={action.evidence} />
      if (completion) {
        buttons = <GoalCompletionButtons {...completion} />
        send = (remaining) => completion.decide({ decision: 'reject', remaining })
        freeImages = false
      } else {
        input = null
      }
    } else {
      question = actionTitle(action)
      buttons = <ApprovalButtons decision={decision} onDecide={onDecide} />
    }
  }
  if (decision.kind === 'action') freeSend = input === null ? undefined : send
  const locked = completion?.busy ?? false
  const jump = (id: string) => jumpToCard(decision.id, id, stack, onJump)
  const prUrl = receipt?.prUrl ?? preview?.prUrl
  const prNumber = receipt?.prNumber ?? changeUrlNumber(prUrl)
  const readPeople = review && !folded && Boolean(task && prUrl && prNumber)
  const { data: prState, isPending: peoplePending } = useMergeCardState(task?.projectId ?? '', prNumber ?? 0, false, readPeople)
  // The drafting project can contain a different pull request with the same number.
  const people = readPeople && prState?.available && reviewDraftPrKey(prState.mergeState.url) === reviewDraftPrKey(prUrl) ? prState.people : undefined
  const showPeopleRow = readPeople && (peoplePending || people !== undefined)
  const title = decision.kind === 'assistant' && !decision.ask ? 'Review' : decisionQuestion(decision)
  const reviewHeader = review ? (
    <div data-slot={folded ? 'review-folded' : 'goal-reply-head'} className="flex min-w-0 shrink-0 flex-wrap items-center gap-x-1 pt-2.5 pr-2.5 pl-5 max-md:pt-1.5 max-md:pr-1.5 max-md:pl-4">
      {prNumber && prUrl ? <ReferenceChip reference={{ kind: 'PR', number: prNumber, url: prUrl }} taskTitle={inlineReferenceText(decisionQuestion(decision))}
        {...(task ? { projectId: task.projectId } : {})} className="-ml-2 h-9 shrink-0 rounded-lg border-transparent bg-transparent hover:bg-muted max-md:h-11 pointer-coarse:h-11" /> : null}
      <p data-slot="goal-reply-label" className={folded ? 'min-w-0 flex-1 truncate text-ui font-semibold' : 'sr-only'} aria-live="polite">
        {folded ? inlineReferenceText(decisionQuestion(decision)) : 'Review'}
      </p>
      <div className={cn('ml-auto flex shrink-0 items-center gap-1', folded && 'pb-2.5 max-md:pb-1.5')}>
        {canMove ? <DecisionQueueNav question small={folded} currentId={decision.id} queue={{ position, total, onPrev: prev, onNext: next,
          stack: onJump ? (stack ?? []) : [], onJump: jump }} /> : null}
        <Button type="button" size="icon" variant="ghost" data-slot={folded ? 'goal-reply-unfold' : 'goal-reply-fold'}
          aria-expanded={!folded} aria-label={folded ? `Show the question: ${inlineReferenceText(decisionQuestion(decision))}` : 'Fold the question'}
          title={folded ? 'Show the review (F)' : 'Hide the review (F)'}
          className="rounded-[10px] text-muted-foreground max-md:size-11 pointer-coarse:size-11" onClick={() => setFoldedNow(!folded)}>
          <ChevronDownIcon aria-hidden="true" className={cn('size-5', folded && 'rotate-180')} />
        </Button>
      </div>
      <div ref={setStatusSlot} hidden={folded} data-slot="goal-reply-status" className="w-full min-w-0 basis-full empty:hidden" />
    </div>
  ) : null
  const titleCut = useClamped(titleElement, title)
  const reviewBox = {
    phone,
    title,
    titleCut,
    skip: onSkipAsk ? (look: 'box' | 'menu') => <SkipAsk decision={decision} onSkip={onSkipAsk} look={look} /> : undefined,
    dismiss: dismissKey && receipt?.status !== 'posting' ? (look: 'box' | 'menu') => <DismissQuestionButton menu={look === 'menu'} questionKey={dismissKey} /> : undefined,
  }
  const reviewTitle = review && !folded ? (
    <>
      <h3 ref={setTitleElement} data-slot="goal-review-title" title={inlineReferenceText(title)} className="line-clamp-2 shrink-0 px-5 pt-1 text-lead leading-snug font-semibold tracking-[-0.012em] wrap-anywhere max-md:px-4"><ManagerReferenceText text={title} /></h3>
      {showPeopleRow ? (
        <div data-slot="goal-review-people" className="flex h-8 min-w-0 shrink-0 items-center px-3 max-md:h-11 max-md:px-2 pointer-coarse:h-11">
          {people && prNumber ? <AuthorLine people={people} number={prNumber} phone={phone} roomy disabled={publicationPaused} />
            : <span aria-hidden="true" className="ml-2 h-3 w-48 animate-pulse rounded bg-muted motion-reduce:animate-none" />}
        </div>
      ) : null}
      {canMove && onJump && stack ? <QueueRail phone={phone} stack={stack} currentId={decision.id} onJump={jump} /> : null}
    </>
  ) : null
  const body = (
    <div ref={box} tabIndex={-1} {...(phone ? touch : swipe)} data-slot="goal-reply" data-decision={decision.id} data-kind={decision.kind === 'action' ? decision.action.type : 'ask'} data-publish={publish || undefined} data-folded={folded || undefined}
      className={cn('flex min-h-0 w-full min-w-0 max-md:max-w-[100vw] flex-col overflow-hidden rounded-[14px] border border-[color-mix(in_srgb,var(--foreground)_24%,var(--border))] bg-card', review && 'rounded-[18px]', review && !folded && 'h-[min(36rem,70dvh)] md:h-[min(38rem,72dvh)]')}>
      {review ? reviewHeader : folded ? (
        <>
          <FoldedBar decision={decision} label={label} onUnfold={() => setFolded(false)} />
          {/* The reply line stays while folded: words typed here answer the card (item-42de31). */}
          {freeSend ? (
            <div data-slot="goal-reply-folded-input" className="px-3.5 pb-2.5">
              <ReplyInput draftKey={draftKey} draft={draft} placeholder={replyPlaceholder(decision)} shortPlaceholder={replyPlaceholder(decision, true)} label={`Answer: ${replyLabel(decision)}`} onSend={freeSend} locked={locked} images={freeImages} />
            </div>
          ) : null}
        </>
      ) : (
        <button type="button" data-slot="goal-reply-fold" aria-expanded="true" aria-label="Fold the question" title={phone ? 'Fold the question (or swipe down)' : 'Fold the question'} onClick={() => setFolded(true)} className="flex h-5 w-full shrink-0 items-end justify-center outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-6">
          <span aria-hidden="true" className="h-1 w-9 rounded-full bg-[color-mix(in_srgb,var(--foreground)_28%,transparent)]" />
        </button>
      )}
      {!review ? <div hidden={folded} data-slot="goal-reply-head" className="flex shrink-0 flex-wrap items-center justify-between gap-x-2.5 gap-y-1 border-b border-border/60 px-4 pb-2.5 pt-1">
        <div className="flex min-w-0 items-center gap-1">
          <p data-slot="goal-reply-label" aria-live="polite" className="min-w-0 truncate text-label text-soft-foreground">{label}</p>
          {canMove ? <QuestionNav onPrev={prev} onNext={next} /> : null}
        </div>
        {dismissKey && receipt?.status !== 'posting' ? <DismissQuestionButton questionKey={dismissKey} /> : null}
        <div ref={setStatusSlot} data-slot="goal-reply-status" className="w-full min-w-0 basis-full empty:hidden" />
      </div> : null}
      {reviewTitle}
      {/* Keep the drafts mounted across folds so the selection and scroll position survive. */}
      <section
        ref={content}
        hidden={folded}
        data-slot="goal-reply-content"
        aria-label="Decision details"
        tabIndex={0}
        className={cn('min-h-0 min-w-0 overflow-x-hidden overflow-y-auto overscroll-contain wrap-anywhere px-4 pb-3 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring [&_[data-slot=ask-publish-footer]]:static [&_[data-slot=ask-preview-hunk]]:[overflow-wrap:normal] [&_[data-slot=ask-preview-hunk]]:overflow-x-auto', review && 'mt-1.5 flex-1 border-t border-border/60 px-5 pt-3 max-md:px-4')}
      >
        {review ? null : <div aria-hidden="true" data-slot="goal-reply-fade" className="pointer-events-none sticky top-0 z-10 -mx-4 mb-0.5 h-2.5 bg-gradient-to-b from-card to-transparent" />}
        {sub}
        {question ? <p data-slot="goal-reply-question" className="mb-[3px] min-w-0 max-w-full wrap-anywhere text-base font-[650] tracking-[-0.01em] max-md:text-lead">{typeof question === 'string' ? <ManagerReferenceText text={question} /> : question}</p> : null}
        {decision.kind === 'action' && decision.reason ? <div className="mb-[7px] text-ui leading-normal text-muted-foreground"><ChatMessageBody text={decision.reason} taskCards={false} /></div> : null}
        {evidence ? <div className="mb-2.5 flex flex-wrap gap-x-3.5 gap-y-1.5 text-ui">{evidence}</div> : null}
        <AskStatusSlotContext.Provider value={statusSlot}>
          {review ? <ReviewBoxContext.Provider value={reviewBox}>{buttons}</ReviewBoxContext.Provider> : input === null ? buttons : (
            <>
              <div className="mb-2.5 flex flex-wrap items-center gap-2">{buttons}{decision.kind === 'action' && onSkipAsk ? <SkipAsk decision={decision} onSkip={onSkipAsk} /> : null}</div>
              {folded ? null : <ReplyInput draftKey={draftKey} draft={draft} placeholder={replyPlaceholder(decision)} shortPlaceholder={replyPlaceholder(decision, true)} label={`Answer: ${replyLabel(decision)}`} onSend={send} locked={locked} images={freeImages} />}
            </>
          )}
        </AskStatusSlotContext.Provider>
      </section>
      {review ? <div hidden={folded} ref={setPublishFooterSlot} data-slot="goal-review-actions" className="max-h-[60%] min-w-0 shrink-0 overflow-y-auto overscroll-contain empty:hidden" /> : null}
    </div>
  )
  if (!review) return body
  const sendReviewReply = input === null ? onChat : send
  const requests = stack?.flatMap((entry) => entry.kind === 'merge' ? [{ projectId: entry.projectId, kind: 'PR' as const, number: entry.number }] : []) ?? []
  if (task && prNumber && prUrl) requests.push({ projectId: task.projectId, kind: 'PR', number: prNumber })
  return (
    <ReferenceStatusProvider requests={requests}>
      <div ref={reviewWrapper} className="flex min-h-0 min-w-0 flex-col gap-2">
        {body}
        {sendReviewReply ? <div data-slot="goal-review-composer" className="shrink-0">
          <ReplyInput draftKey={draftKey} draft={draft} placeholder={input === null ? 'Message the goal…' : replyPlaceholder(decision)}
            shortPlaceholder={input === null ? 'Message the goal…' : replyPlaceholder(decision, true)}
            label={input === null ? 'Message the goal' : `Answer: ${replyLabel(decision)}`} onSend={sendReviewReply} locked={locked} images={freeImages} />
        </div> : null}
      </div>
    </ReferenceStatusProvider>
  )
}

/** Which control the keyboard was on when a card left: the next card's same one, never its merge button. */
type LeftFocus = { slot: string | undefined }

/** One card of the queue. Keyed by its id, while the composer under it stays mounted. */
function MergeCardSlot({ id, focus, children }: { id: string; focus: MutableRefObject<LeftFocus | undefined>; children: (publicationPaused: boolean) => ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  const publicationPaused = useQuestionEnter(box, id)
  useLayoutEffect(() => {
    const el = box.current
    const left = focus.current
    focus.current = undefined
    if (left && el && !el.contains(document.activeElement)) {
      const same = left.slot === undefined ? null : el.querySelector<HTMLElement>(`[data-slot="${left.slot}"]`)
      ;(same ?? el.querySelector<HTMLElement>('[data-decision]'))?.focus({ preventScroll: true })
    }
    // Runs before the old card leaves the document, so its focus is still readable.
    return () => {
      const active = document.activeElement
      if (!(active instanceof HTMLElement) || !el?.contains(active)) return
      const slot = active.dataset.slot
      focus.current = { slot: slot === 'question-prev' || slot === 'question-next' ? slot : undefined }
    }
  }, [focus])
  return <div ref={box} className="min-w-0">{children(publicationPaused)}</div>
}

/**
 * The merge card docked over the goal's composer (design v-b). The composer under it stays free:
 * words go to the goal's chat and the card stays as it is. Reply (or the hint's link) switches it to
 * a reply about this merge, which sends the card back to its task with your note; Esc or × leaves it.
 * One mount for the whole queue: the next card takes the frame while you keep typing.
 */
function MergeReplyLine({ decision, position, total, movable, onPrev, onNext, onJump, stack, tasks, ownerId, onDecide, onSkipAsk, onSend, onChat, draftKey, replyDraftKey }: GoalReplyLineProps) {
  const merge = decision as MergeCardMessage
  const { number } = merge.action
  const scope = useContext(GoalScopeContext)
  const box = useRef<HTMLDivElement>(null)
  const composer = useRef<ComposerHandle>(null)
  const leftFocus = useRef<LeftFocus>(undefined)
  const canMove = Boolean(onPrev && onNext) && (movable ?? total > 1)
  const prev = () => { if (!canMove) return; noteQuestionStep(decision.id, -1); onPrev?.() }
  const next = () => { if (!canMove) return; noteQuestionStep(decision.id, 1); onNext?.() }
  useQuestionKeys(box, canMove, prev, next)
  const swipe = useQuestionSwipe(canMove, prev, next)
  // Words left half-written as a reply reopen as one.
  const unsentReply = () => replyDraftKey !== undefined && hasChatDraft(replyDraftKey)
  const [replyMode, setReplyMode] = useState(unsentReply)
  const [shownId, setShownId] = useState(decision.id)
  // Undefined for the first card: it reads its own stored fold.
  const [inherited, setInherited] = useState<boolean>()
  if (shownId !== decision.id) {
    setInherited(inheritedFold(shownId, decision.id))
    setShownId(decision.id)
    setReplyMode(unsentReply())
  }
  useLayoutEffect(() => {
    if (inherited !== undefined) saveInheritedFold(decision.id, inherited)
  }, [decision.id, inherited])
  const shown = useRef(decision.id)
  useEffect(() => { shown.current = decision.id }, [decision.id])
  const open = merge.status === 'pending'
  // Without a chat route every word is a reply, as before.
  const replying = onChat ? replyMode && open : true
  const activeKey = replying && onChat && replyDraftKey ? replyDraftKey : draftKey
  const [draftText, setDraftText] = useChatDraft(activeKey)
  const [draftImages, setDraftImages] = useChatAttachments(activeKey)
  const draft = useMemo<Draft>(
    () => ({ text: draftText, setText: setDraftText, images: draftImages, setImages: setDraftImages }),
    [draftText, setDraftText, draftImages, setDraftImages],
  )
  // The words on screen follow the switch, unless the other side already holds some.
  const switchReply = (on: boolean) => {
    if (on !== replyMode && draftKey && replyDraftKey) {
      const [from, to] = on ? [draftKey, replyDraftKey] : [replyDraftKey, draftKey]
      if (!hasChatDraft(to)) carryChatDraft(from, to)
    }
    setReplyMode(on)
    composer.current?.focusAt(readChatDraft((on ? replyDraftKey : draftKey) ?? '').length)
  }
  const entries = stack && stack.length > 0 ? stack : [{ id: decision.id, kind: 'merge' as const, projectId: merge.action.projectId, number, title: merge.action.title }]
  const requests = entries.flatMap((entry) => (entry.kind === 'merge' ? [{ projectId: entry.projectId, kind: 'PR' as const, number: entry.number }] : []))
  // A merged card shows its outcome a moment longer than it is open: its chip still reads.
  if (!entries.some((entry) => entry.id === decision.id)) requests.push({ projectId: merge.action.projectId, kind: 'PR', number })
  const settingsHref = scope ? `${workspaceSettingsPath(scope.workspaceId)}#merges` : undefined
  const send = async (text: string, attachments: AttachmentEntry[]) => {
    if (replying) {
      const about = decision.id
      await onSend(text, attachments)
      if (shown.current === about) setReplyMode(false)
      return
    }
    await onChat?.(text, attachments)
  }
  return (
    <ReferenceStatusProvider requests={requests}>
      <div ref={box} {...swipe} data-slot="goal-reply" data-decision={decision.id} data-kind="merge-pr" data-replying={replying || undefined}
        onKeyDown={(event) => { if (event.key === 'Escape' && replyMode && !event.defaultPrevented) { event.preventDefault(); switchReply(false) } }}
        className="flex min-h-0 w-full min-w-0 flex-col gap-2 max-md:max-w-[100vw]">
        {/* Always mounted, so a step or the next card taking the place is heard. */}
        <span role="status" data-slot="merge-card-position" className="sr-only">{canMove ? `Card ${position} of ${total}: #${number}` : ''}</span>
        <MergeCardSlot key={decision.id} id={decision.id} focus={leftFocus}>
          {(publicationPaused) => <MergeCard
            message={merge}
            managerId={ownerId}
            inheritedFold={inherited}
            tasks={tasks}
            onDecide={onDecide}
            onSkip={onSkipAsk ? () => onSkipAsk(decision) : undefined}
            onReply={onChat ? () => switchReply(true) : undefined}
            queue={canMove ? { stack: entries, position, total, onPrev: prev, onNext: next, onJump: (id) => jumpToCard(decision.id, id, entries, onJump) } : undefined}
            hotkeys
            publicationPaused={publicationPaused}
            settingsHref={settingsHref}
          />}
        </MergeCardSlot>
        <div data-slot="merge-card-composer" className="flex min-w-0 flex-col gap-1">
          {replying && onChat ? (
            <p data-slot="merge-card-replying" className="flex min-w-0 items-center gap-2 rounded-lg border border-violet/30 bg-violet/8 py-1 pr-1 pl-3 text-label text-muted-foreground">
              <ReplyIcon aria-hidden="true" className="size-3.5 shrink-0 text-violet" />
              <span className="min-w-0 flex-1 truncate">Replying about <b className="font-semibold text-foreground">#{number}</b> — it goes back to its task with your note</span>
              <Button type="button" variant="ghost" size="icon-xs" className="pointer-coarse:size-9" aria-label="Stop replying (Esc)" title="Stop replying (Esc)" onClick={() => switchReply(false)}><XIcon aria-hidden="true" /></Button>
            </p>
          ) : null}
          <ReplyInput
            composerRef={composer}
            draftKey={activeKey}
            draft={draft}
            placeholder={replying ? `Reply about #${number}: what should change first…` : 'Message the goal…'}
            shortPlaceholder={replying ? 'What should change first…' : 'Message the goal…'}
            label={replying ? `Reply about #${number}` : 'Message the goal'}
            onSend={send}
          />
          {onChat ? (
            <p data-slot="merge-card-route" className="flex min-w-0 items-center gap-1.5 px-1 text-meta text-soft-foreground">
              {replying ? (
                <><ReplyIcon aria-hidden="true" className="size-3 shrink-0" /><span className="truncate">To #{number} only<span className="pointer-coarse:hidden"> · Esc goes back to the chat</span></span></>
              ) : (
                <>
                  <ArrowRightIcon aria-hidden="true" className="size-3 shrink-0" />
                  <span className="min-w-0 truncate">To the goal chat{open ? <span className="max-md:hidden"> — not about #{number}; the card stays as it is</span> : null}</span>
                  {open ? (
                    <>
                      <span aria-hidden="true">·</span>
                      <button type="button" data-slot="merge-card-reply-link" onClick={() => switchReply(true)} className="shrink-0 underline underline-offset-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">Reply about #{number} instead</button>
                    </>
                  ) : null}
                </>
              )}
            </p>
          ) : null}
        </div>
      </div>
    </ReferenceStatusProvider>
  )
}
