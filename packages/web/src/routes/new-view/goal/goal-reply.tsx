import { useQuery } from '@tanstack/react-query'
import { CheckCircle2Icon, ExternalLinkIcon, GitMergeIcon, XIcon } from 'lucide-react'
import { useContext, useEffect, useMemo, useRef, type ReactNode, type Ref } from 'react'

import { getPendingManagerActions, managerKeys, useManagerChat } from '@/api/managers'
import { markAnswering, usePendingDismissals, useQuestions } from '@/api/questions'
import { Composer, type ComposerHandle } from '@/components/composer/composer'
import type { ChatComposerBinding } from '@/components/composer/held-draft'
import { ReferenceChip } from '@/components/reference-chip'
import { ReferenceStatusProvider } from '@/components/reference-status'
import { closedQuestionKeys } from '@/routes/questions/dismiss-question-button'
import { Button } from '@/components/ui/button'
import { toast } from '@/components/ui/toaster'
import { DismissWhenPrCloses, type DecideAction } from '@/routes/manager/manager-approval'
<<<<<<< HEAD
import { MERGE_PROPOSALS_OFF_RESULT, askReplaces, isReviewPreview, newerAskCardId, reviewCardMatchesGoal, supersededAskIds, type AttachmentEntry, type GoalChecklist, type ManagerMessage, type ManagerSummary } from '@open-mercato/cezar-api-client'
=======
import { MERGE_PROPOSALS_OFF_RESULT, askReplaces, isReviewPreview, newerAskCardId, questionKey, reviewCardMatchesGoal, supersededAskIds, type AttachmentEntry, type ManagerMessage, type ManagerSummary } from '@open-mercato/cezar-api-client'
>>>>>>> 2a35eec (fix(questions): dismiss pinned questions and close stale goal cards (#3106))
import { Link } from 'react-router'

import { isRereviewingAskId, rereviewingQuestionKeys, syncRereviewAgainstOpen, useRereviewTick } from '@/routes/task-thread/publish-revise'
import { draftingTask, heldForDrafts, publishesBlind, readDraftsAsked, useDraftsAskedVersion } from './drafts-missing'
import { GoalScopeContext, taskHref } from './goal-panel'
import type { GoalSummary, GoalTask, MergeProposalsMode, SplitAnswer } from './goal-data'

type Action = Extract<ManagerMessage, { kind: 'action' }>
type Assistant = Extract<ManagerMessage, { kind: 'assistant' }>
export type Decision = Action | Assistant

const isMerge = (message: Decision): message is Action => message.kind === 'action' && message.action.type === 'merge-pr'
const openAsk = (message: Assistant): boolean =>
  message.ask !== undefined && message.askAnswer === undefined && (message.askClosed === undefined || heldForDrafts(message))
const NONE: ReadonlySet<string> = new Set()
/**
 * A review card whose publish is under way or failed holds the reply line; a settled one only when
 * the page watched it post, until Next. Reopening the goal never re-queues an answered card (item-57061c).
 */
const heldReview = (message: Assistant, settling: ReadonlySet<string>): boolean => {
  const receipt = message.reviewPublishReceipt
  if (!receipt || message.reviewPublishAdvanced === true) return false
  return receipt.status === 'posting' || receipt.status === 'failed' || settling.has(message.id)
}
// A merge being run keeps its card in the reply line, so the click is never silent (#2760).
const pendingAction = (message: ManagerMessage): message is Action => message.kind === 'action'
  && (message.status === 'pending' || (message.status === 'running' && message.action.type === 'merge-pr'))

/** A later card with a preview, about the same drafting task: the re-ask the blind card asked for. */
function reasksWithDrafts(newer: Decision, older: Assistant): boolean {
  if (newer.kind !== 'assistant' || !newer.ask?.preview || newer.at <= older.at || !older.ask) return false
  const exact = older.ask.about?.find((ref) => 'task' in ref && ref.ask)
  if (exact && 'task' in exact && !newer.ask.about?.some((ref) => 'task' in ref && ref.task === exact.task && ref.ask === exact.ask)) return false
  const was = draftingTask(older.ask)
  const now = draftingTask(newer.ask) ?? (newer.ask.preview.report ? { projectId: newer.ask.preview.report.split('/')[0], runId: newer.ask.preview.report.split('/')[1] } : undefined)
  return was !== undefined && now !== undefined && was.projectId === now.projectId && was.runId === now.runId
}

function goalPrKeys(tasks: readonly GoalTask[], checklist?: GoalChecklist): Set<string> {
  const prs = new Set(tasks.flatMap((task) => (task.prNumber ? [`${task.projectId}#${task.prNumber}`] : [])))
  for (const item of checklist?.mine ?? []) {
    if (item.fixedIn?.goalPr) prs.add(`${item.fixedIn.goalPr.projectId}#${item.fixedIn.goalPr.number}`)
  }
  return prs
}

function mergeMatchesGoal(action: Extract<Action['action'], { type: 'merge-pr' }>, prs: ReadonlySet<string>, goalId?: string): boolean {
  if (action.goalId) return goalId !== undefined && action.goalId === goalId
  return prs.has(`${action.projectId}#${action.number}`)
}

/**
 * What waits on the user in this goal, oldest first (prototype `openDecs`): the goal's own open
 * questions and approvals, plus the workspace's that name one of its tasks or pull requests.
 * Until the engine files decisions under goals, that naming is the link [nv-goal-decisions].
 */
export function selectGoalDecisions(tasks: readonly GoalTask[], goalMessages: readonly ManagerMessage[], workspaceMessages: readonly ManagerMessage[], mergeStyle: MergeProposalsMode, goalId?: string, settling: ReadonlySet<string> = NONE, checklist?: GoalChecklist): Decision[] {
  const prs = goalPrKeys(tasks, checklist)
  const prNumbers = new Set([
    ...tasks.flatMap((task) => (task.prNumber ? [task.prNumber] : [])),
    ...(checklist?.mine ?? []).flatMap((item) => (item.fixedIn?.goalPr ? [item.fixedIn.goalPr.number] : [])),
  ])
  const runs = new Set(tasks.map((task) => `${task.projectId}/${task.runId}`))
  const workspace = new Map<string, ManagerMessage>()
  for (const message of workspaceMessages) workspace.set(message.id, message)
  const all = [...workspace.values()]
  const superseded = supersededAskIds(all)
  const mine = (message: ManagerMessage): message is Decision => {
    if (pendingAction(message)) {
      // A split, handoff or goal cleanup names the goal it was raised in.
      if (message.action.type === 'split' || message.action.type === 'handoff') return message.action.goalId === goalId
      if (message.action.type === 'cleanup-goals') return message.action.goalId === goalId || message.action.targetGoalId === goalId
      return message.action.type === 'merge-pr' && mergeMatchesGoal(message.action, prs, goalId)
    }
    if (message.kind !== 'assistant' || !heldReview(message, settling) && (!openAsk(message) || superseded.has(message.id))) return false
    if (message.reviewPublishReceipt || isReviewPreview(message.ask?.preview) || (message.ask && publishesBlind(message.ask))) {
      return reviewCardMatchesGoal(message, tasks)
    }
    return (message.ask?.about ?? []).some((ref) => ('pr' in ref && prNumbers.has(ref.pr)) || ('task' in ref && runs.has(ref.task)))
  }
  const ownSuperseded = supersededAskIds(goalMessages)
  const own = goalMessages.filter((message): message is Decision => {
    if (message.kind === 'assistant' && message.reviewPublishReceipt?.workspace && !reviewCardMatchesGoal(message, tasks)) return false
    return pendingAction(message) || (message.kind === 'assistant' && (heldReview(message, settling) || (openAsk(message) && !ownSuperseded.has(message.id))))
  })
  const ownIds = new Set([...own.map((decision) => decision.id), ...goalMessages.flatMap((message) =>
    message.kind === 'assistant' && message.reviewPublishReceipt ? [message.id] : [])])
  const open = [...own, ...all.filter(mine).filter((decision) => !ownIds.has(decision.id))]
  // The drafts a blind card's Show drafts asked for take its slot, not the end of the stack (#2616).
  const asked = [...goalMessages, ...all].filter((message): message is Assistant =>
    message.kind === 'assistant' && message.ask !== undefined && publishesBlind(message.ask) && readDraftsAsked(message.id) !== undefined)
  // A revised card keeps the slot of the card it replaced, so "N of M" never moves under the user (item-cefad9).
  const cards = [...goalMessages, ...all].filter((message): message is Assistant & { ask: NonNullable<Assistant['ask']> } =>
    message.kind === 'assistant' && message.ask !== undefined && message.askAnswer === undefined)
  const firstAsked = (message: Decision) => message.kind !== 'assistant' || !message.ask ? message.at
    : cards.reduce((at, older) => (older.at < at && askReplaces(message.ask!, older.ask) ? older.at : at), message.at)
  const slot = (message: Decision) => asked.find((older) => reasksWithDrafts(message, older))?.at ?? firstAsked(message)
  return open
    .filter((message) => !(isMerge(message) && mergeStyle === 'off'))
    // A blind card a later card re-asked with the drafts is superseded by it, never a second card (#2616).
    .filter((message) => !(message.kind === 'assistant' && message.ask && publishesBlind(message.ask) && open.some((newer) => reasksWithDrafts(newer, message))))
    .sort((a, b) => { const x = slot(a); const y = slot(b); return x < y ? -1 : x > y ? 1 : 0 })
}

/**
 * The card that replaced a decision: its revised copy (the same ask, re-asked) or the drafts a blind
 * card asked for. The pager stays on it rather than moving on (item-cefad9).
 */
export function decisionSuccessor(goalMessages: readonly ManagerMessage[], workspaceMessages: readonly ManagerMessage[], decisions: readonly Decision[], id: string): string | undefined {
  const newer = newerAskCardId(goalMessages, id) ?? newerAskCardId(workspaceMessages, id)
  if (newer) return newer
  const older = [...goalMessages, ...workspaceMessages].find((message): message is Assistant => message.id === id && message.kind === 'assistant')
  return older ? decisions.find((decision) => reasksWithDrafts(decision, older))?.id : undefined
}

/** How far the workspace chat read has come. */
export type WorkspaceChatRead = { isPending: boolean; isFetching: boolean; isFetchedAfterMount: boolean; refetch: () => Promise<unknown> }

export function useGoalDecisions(manager: ManagerSummary, tasks: readonly GoalTask[], goalMessages: readonly ManagerMessage[], mergeStyle: MergeProposalsMode, goalId?: string, checklist?: GoalChecklist): { decisions: Decision[]; merges: MergeAction[]; withdrawn: ReadonlySet<string>; successor: (id: string) => string | undefined; workspaceChat?: WorkspaceChatRead } {
  const chat = useManagerChat(manager.id)
  const pending = useQuery({
    queryKey: managerKeys.approvals(manager.id),
    queryFn: ({ signal }) => getPendingManagerActions(manager.id, signal),
    enabled: manager.pendingActions > 0,
  })
  // A Show drafts mark held or released a card: the stack re-reads.
  const draftsAsked = useDraftsAskedVersion()
  const rereviewTick = useRereviewTick()
  const questionList = useQuestions().data
  const openQuestions = questionList?.open
  const pendingDismissals = usePendingDismissals()
  useEffect(() => {
    const before = rereviewingQuestionKeys()
    syncRereviewAgainstOpen(openQuestions ?? [])
    for (const key of before) {
      if (!rereviewingQuestionKeys().includes(key)) markAnswering(key, false)
    }
  }, [openQuestions])
  // Cards this page saw posting: their result stays in the reply line until Next.
  const settling = useRef(new Set<string>())
  const selected = useMemo(() => {
    // The chat first: the approvals list is the fresher read of a pending card.
    const workspace = [...chat.messages, ...(manager.pendingActions > 0 ? pending.data ?? [] : [])]
    for (const message of [...goalMessages, ...workspace]) {
      if (message.kind === 'assistant' && message.reviewPublishReceipt?.status === 'posting') settling.current.add(message.id)
    }
    const withdrawn = new Set(workspace.flatMap((message) => (isMergeAction(message) && message.result === MERGE_PROPOSALS_OFF_RESULT ? [message.id] : [])))
<<<<<<< HEAD
    const decisions = selectGoalDecisions(tasks, goalMessages, workspace, mergeStyle, goalId, settling.current, checklist)
      .filter((decision) => decision.kind !== 'assistant' || !isRereviewingAskId(decision.ask?.id ?? decision.id, decision.ask?.preview))
    const successor = (id: string) => decisionSuccessor(goalMessages, workspace, decisions, id)
    return { decisions, merges: selectGoalMerges(tasks, workspace, goalId, checklist), withdrawn, successor }
  }, [tasks, goalMessages, chat.messages, pending.data, manager.pendingActions, mergeStyle, goalId, checklist, draftsAsked, rereviewTick])
=======
    const hidden = closedQuestionKeys(questionList, pendingDismissals)
    const goalIds = new Set(goalMessages.map((message) => message.id))
    const decisions = selectGoalDecisions(tasks, goalMessages, workspace, mergeStyle, goalId, settling.current)
      .filter((decision) => {
        if (decision.kind !== 'assistant') return true
        const key = questionKey({ kind: 'manager', managerId: manager.id, messageId: decision.id, ...(goalId && goalIds.has(decision.id) ? { goalId } : {}) })
        return (!hidden.has(key) || heldReview(decision, settling.current) && decision.reviewPublishReceipt?.status !== 'failed')
          && !isRereviewingAskId(decision.ask?.id ?? decision.id, decision.ask?.preview)
      })
    const successor = (id: string) => decisionSuccessor(goalMessages, workspace, decisions, id)
    return { decisions, merges: selectGoalMerges(tasks, workspace, goalId), withdrawn, successor }
  }, [tasks, goalMessages, chat.messages, pending.data, manager.pendingActions, mergeStyle, goalId, draftsAsked, rereviewTick, manager.id, questionList, pendingDismissals])
>>>>>>> 2a35eec (fix(questions): dismiss pinned questions and close stale goal cards (#3106))
  const { isPending, isFetching, isFetchedAfterMount, refetch } = chat
  // The workspace chat may hold a goal's card: a page opening one waits for this read too (item-845533).
  const workspaceChat = useMemo(() => ({ isPending, isFetching, isFetchedAfterMount, refetch }), [isPending, isFetching, isFetchedAfterMount, refetch])
  return useMemo(() => ({ ...selected, workspaceChat }), [selected, workspaceChat])
}

/** What the reply box's free text says, per kind of decision (prototype `PH`). */
function placeholderFor(decision: Decision | undefined, goal: GoalSummary): string {
  if (!decision) return `Write about ${goal.title.charAt(0).toLowerCase()}${goal.title.slice(1)}`
  if (decision.kind === 'action') {
    if (decision.action.type === 'merge-pr') return 'Or say what should change before it merges…'
    if (decision.action.type === 'handoff') return 'Or say what to do instead…'
    return decision.action.type === 'split' ? 'Or say where it goes…' : 'Or say what you want instead…'
  }
  return 'Or answer in your own words…'
}

type MergeAction = Action & { action: Extract<Action['action'], { type: 'merge-pr' }> }
const isMergeAction = (message: ManagerMessage): message is MergeAction => message.kind === 'action' && message.action.type === 'merge-pr'

/**
 * Every merge card about one of the goal's pull requests, whatever its state: a pending one is the
 * Propose merge question (or, with proposals off, a "Ready to merge" line); a settled one, its outcome.
 */
export function selectGoalMerges(tasks: readonly GoalTask[], workspaceMessages: readonly ManagerMessage[], goalId?: string, checklist?: GoalChecklist): MergeAction[] {
  const prs = goalPrKeys(tasks, checklist)
  const byId = new Map<string, MergeAction>()
  for (const message of workspaceMessages) {
    if (!isMergeAction(message) || !mergeMatchesGoal(message.action, prs, goalId)) continue
    // Withdrawn by switching merge proposals off: it leaves no trace in the goal.
    if (message.result === MERGE_PROPOSALS_OFF_RESULT) { byId.delete(message.id); continue }
    // The chat and the approvals list may both hold it: the later read wins (it carries the status).
    byId.set(message.id, message)
  }
  return [...byId.values()]
}

type SplitAction = Action & { action: Extract<Action['action'], { type: 'split' }> }
export const isSplitDecision = (message: ManagerMessage): message is SplitAction => message.kind === 'action' && message.action.type === 'split'

const MERGE_OUTCOME: Partial<Record<Action['status'], string>> = { rejected: 'You chose not to merge', running: 'Merging' }

/**
 * A merge card's quiet line in the stream: its outcome once settled, or, with merge proposals off,
 * the pull request simply "Ready to merge" (scenario `merge-off`).
 */
export function MergeLine({ decision, task, settingsHref }: { decision: MergeAction; task: GoalTask | undefined; settingsHref: string }) {
  const { projectId, number, title } = decision.action
  const chip = <ReferenceChip reference={{ kind: 'PR', number, ...(task?.prUrl ? { url: task.prUrl } : {}) }} taskTitle={title ?? `#${number}`} projectId={projectId} />
  const pending = decision.status === 'pending'
  const queued = decision.mergeOutcome === 'queued'
  // The chip already says "#7": a done line reads "Merged automatically", "Merged (bypassed …)" (#2763).
  const merged = decision.status === 'done' ? `Merged${decision.result?.replace(/^Merged #\d+/, '') ?? ''}` : undefined
  const text = pending ? 'Ready to merge' : queued ? 'Queued to merge'
    : decision.mergeOutcome === 'already-merged' ? 'Already merged' : merged ?? MERGE_OUTCOME[decision.status] ?? decision.result ?? 'Closed'
  return (
    <p data-slot={pending ? 'goal-merge-ready' : 'goal-merge-outcome'} data-decision={decision.id} className="flex flex-wrap items-center gap-1.5 text-meta text-muted-foreground">
      {pending || queued ? <GitMergeIcon aria-hidden="true" className="size-3.5" /> : decision.status === 'done' || decision.mergeOutcome === 'already-merged' ? <CheckCircle2Icon aria-hidden="true" className="size-3.5 text-success" /> : <XIcon aria-hidden="true" className="size-3.5" />}
      {chip}
      <span className={pending ? 'text-foreground' : undefined}>{text}</span>
      {pending ? <span>· merge proposals are off in <Link to={settingsHref} className="underline underline-offset-2 hover:text-foreground">settings</Link></span> : null}
      {decision.status === 'failed' && decision.result ? <span>· {decision.result}</span> : null}
      {pending && decision.mergeError ? <span data-slot="goal-merge-error-line" className="text-danger">· {decision.mergeError.reason}</span> : null}
    </p>
  )
}

export const isMergeDecision = (message: ManagerMessage): message is MergeAction => isMergeAction(message)

type HandoffAction = Action & { action: Extract<Action['action'], { type: 'handoff' }> }
export const isHandoffDecision = (message: ManagerMessage): message is HandoffAction => message.kind === 'action' && message.action.type === 'handoff'

/**
 * The goal's reply box: its composer, and nothing stacked on it. While a question or approval is open the
 * reply line (`GoalReplyLine`) takes its place. A done goal shows its done line with Reopen instead.
 */
export function GoalReplyBox({ goal, decisions, composer, composerRef, held, onSend, onReopen }: {
  goal: GoalSummary
  decisions: readonly Decision[]
  /** The goal's unsent reply and attachments (`useChatComposer`): they outlive the box while a question is opened early. */
  composer: ChatComposerBinding
  composerRef?: Ref<ComposerHandle>
  /** Questions waiting behind the draft, shown as a quiet hint under the box. */
  held?: ReactNode
  onSend: (text: string, attachments: AttachmentEntry[]) => Promise<unknown>
  onReopen: () => void
}) {
  if (goal.status === 'done') {
    return (
      <div data-slot="goal-done-bar" className="flex items-center gap-3 rounded-xl border border-border bg-muted/50 px-4 py-3 text-ui">
        <CheckCircle2Icon aria-hidden="true" className="size-4 shrink-0 text-success" />
        <span className="min-w-0 flex-1">
          <b className="font-semibold">Done{goal.doneAt ? ` ${new Date(goal.doneAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}` : ''}.</b>{' '}
          {goal.routineRefs.some((ref) => ref.pausedWithGoal) ? <span className="text-muted-foreground">Its routines are paused.</span> : null}
        </span>
        <Button size="sm" data-slot="goal-reopen" onClick={onReopen}>Reopen goal</Button>
      </div>
    )
  }
  return (
    <div data-slot="goal-reply" className="flex flex-col gap-1">
      <Composer
        ref={composerRef}
        dictation={false}
        {...composer}
        onSubmit={(text, attachments) => onSend(text, attachments)}
        placeholder={placeholderFor(decisions[0], goal)}
        ariaLabel={`Write about ${goal.title}`}
        sendShortcut="↵"
      />
      {held}
    </div>
  )
}
