import { useQueryClient } from '@tanstack/react-query'
import { BrainIcon, CheckIcon, ChevronDownIcon, GitMergeIcon, MoreHorizontalIcon, PaletteIcon, PanelLeftCloseIcon, PanelLeftOpenIcon, PanelRightCloseIcon, PanelRightOpenIcon, PencilIcon, RepeatIcon, SettingsIcon, TargetIcon } from 'lucide-react'
import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject, type SyntheticEvent } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router'

import { ApiError } from '@/api/client'
import { goalQueryKeys, useGoals } from '@/api/goals'
import { managerKeys, sendManagerMessage, useWorkingResync } from '@/api/managers'
import { inlineReferenceText } from '@/lib/managers'
import {
  beginOutboxSend,
  goalThreadKey,
  markOutboxFailed,
  optimisticAttachmentsOf,
  pendingOutboxFor,
  reconcileOutboxMessage,
  useThreadOutbox,
} from '@/api/manager-outbox'
import { useProjects } from '@/api/queries'
import { ChatOriginContext, ManagerProjectsContext, useChatProjects } from '@/components/chat/chat-reference-scope'
import { isTaskReport, type TaskReportMessage } from '@/components/chat/chat-task-chips'
import { TaskReportCards } from './task-report-cards'
import { GoalBranchList, openGoalBranches } from './goal-branch-list'
import { GoalBranchMenu } from './goal-branch-menu'
import { BranchChipsContext, branchChipIndex } from '@/components/chat/chat-branch-chips'
import { TaskStateDot } from '@/components/task-state-dot'
import { CenteredState } from '@/components/centered-state'
import type { ComposerHandle } from '@/components/composer/composer'
import { insertMarkdownQuote } from '@/components/composer/composer-text'
import { BackToDraft, carryChatDraft, chatDraftKey, hasChatDraft, HeldQuestionsHint, useChatComposer, useChatDraftBorrow, useHasChatDraft } from '@/components/composer/held-draft'
import { ReferenceChip } from '@/components/reference-chip'
import { ReferenceStatusProvider } from '@/components/reference-status'
import { LinesSkeleton, LoadingState } from '@/components/loading-state'
import { OpeningQuestion } from '@/components/open-feedback'
import { Skeleton } from '@/components/ui/skeleton'
import { Button } from '@/components/ui/button'
import { IconTooltip } from '@/components/ui/icon-tooltip'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { toast } from '@/components/ui/toaster'
import { reopenSkippedCard, skipCard } from '@/api/attention-skips'
import { scrollWithin } from '@/lib/scroll-within'
import { cn } from '@/lib/utils'
import { ManagerAvatar } from '@/routes/manager/manager-avatar'
import { useDismissStaleMerges, type DecideAction } from '@/routes/manager/manager-approval'
import { useManagerActivityActions } from '@/routes/manager/manager-activity'
import { ChatJumpControl, ChatJumpStrip } from '@/components/my-messages/chat-jump-control'
import { useChatAway, useChatMyMessages } from '@/components/my-messages/use-chat-my-messages'
import { ManagerMessageRow, OptimisticUserMessageRow } from '@/routes/manager/manager-message'
import { ConnectorRetryGroupsContext, connectorRetryGroups } from '@/routes/manager/connector-call-guidance'
import { PrTitlesContext, usePrTitles } from '@/routes/manager/manager-reference'
import { ReplySelection, useReplyQuoteActions } from '@/routes/task-thread/reply-selection'
import { changeUrlNumber, isReviewPreview, messageSkipCard, OPENING_BRIEF_ID_PREFIX, questionKey, reviewCardMatchesGoal, type AttachmentEntry, type DecideGoalCompletionInput, type ManagerMessage, type ManagerSummary } from '@open-mercato/cezar-api-client'

import { chatNavItems } from '../chat-nav-items'
import { NewViewPage, useNewViewPhone } from '../new-view-shell'
import { allGoalsHref, backLabel, goalMemoryPath, goalPath, goalTaskPath, newRoutinePath, workspaceMemoryPath, workspaceChatPath, workspaceGoalsPath, type GoalBranchPage, type TaskFrom } from '../paths'
import { questionStackWorkspace } from '../phone-navigation'
import { refreshPhoneQuestions } from '../phone-questions'
import { GoalTaskView, type TaskView } from './goal-task-view'
import { GoalAttentionBar } from './goal-attention-bar'
import { GoalWorkingLine, useTasksActivityStore, type TaskActivityStore } from './goal-working-line'
import { useRoutineActions, type PastRoutine, type Routine } from '../routines-source'
import { DayDivider, GoalRoutineRunRows, useOpenRuns, useToday, type RunRowsContext } from './goal-routine-run-rows'
import { foldedReports, threadPlan, threadRuns, trailingRunIds } from './goal-routine-runs'
import { liveTaskRoutines, RoutineFocusBar, RoutineMarksProvider, useRoutineMarks } from './goal-routine-marks'
import { GoalSettingsPopover } from '../goal-settings-page'
import { GoalColorPicker } from '../goal-icon'
import {
  undoMoveGoal,
  useGoalCompletionDecision,
  useGoalDecide,
  useGoalDetail,
  useGoalList,
  useGoalMessages,
  useSendGoalMessage,
  useMarkGoalDone,
  useMergeGoal,
  useMoveGoalTask,
  useMoveGoalToWorkspace,
  useUpdateGoal,
  useGoalSplitAnswer,
  type GoalSummary,
  type SplitAnswer,
  type GoalTask,
} from './goal-data'
import { AllTasksView, GoalPanel, GoalScopeContext, GoalTaskListOriginContext, type GoalTaskListOrigin, type PhoneGoalList } from './goal-panel'
import { ATTACH_ROUTINE_PARAM, GOAL_ROUTINES_ID, GoalAttachExisting, GoalRoutineSidecard, GoalRoutines, useGoalRoutines, useOutsideProjects } from './goal-routines'
import { scheduleLine } from './goal-routine-model'
import { GoalReplyBox, isHandoffDecision, isMergeDecision, MergeLine, useGoalDecisions, type Decision } from './goal-reply'
import { SkippedCardsLink, skippedRows, useSkippedDecisions, type SkippedRow } from './skipped-cards'
import { GoalHandoffs, HandedFromLine } from './goal-handoff'
import { AskedLine, cardReplyAccepts, decisionQuestion, GoalReplyLine, GoalReviewReceipt, replyLabel } from './goal-reply-line'
import type { StackEntry } from '@/routes/merge-card/merge-card-model'
import { useQuestionCursor } from './question-nav'
import { chatMessageHash, highlightChatMessage, SEEK_CHAT_MESSAGE, seekChatMessage } from './chat-message-href'
import { useSeekGoalMessage } from './goal-message-seek'
import { GoalBranchesSkeleton, GoalPageSkeleton } from './goal-page-skeleton'
import { GoalPrStatusesContext, useGoalTasks } from './goal-tasks'
import { GoalCompletionHistory, isGoalCompletion } from './goal-completion'
import { isWorkspaceReadOnly, missingProjectsForGoal } from '../workspace-merge-menu'
import { TaskHandOffButton } from '../task-hand-off'
import type { BranchMode } from '../task/branch-mode'
import { GoalMemoryDialog } from '@/routes/manager/manager-memory'

const safeDecode = (value: string) => {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}
const NO_SKIPPED: ReadonlySet<string> = new Set()
/** A branch's sub-page in the goal URL → the tool it opens (item-879fef). */
function branchView(param: string | undefined): TaskView | undefined {
  switch (param) {
    case 'changes':
    case 'commits':
    case 'files':
    case 'assets':
    case 'terminal':
      return param
    case 'preview':
      return 'browser'
    default:
      return undefined
  }
}
const lowerFirst = (text: string) => text.charAt(0).toLowerCase() + text.slice(1)
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** F5's goal settings page (`/ws/:id/goals/:goal/settings`, PR 2608): the one place goal settings live. */
export const goalSettingsHref = (workspaceId: string, goalId: string, section?: 'merges' | 'status') =>
  `${goalPath(workspaceId, goalId)}/settings${section ? `#${section}` : ''}`

const NONE_WITHDRAWN: ReadonlySet<string> = new Set()
const NO_SUCCESSOR = (): string | undefined => undefined
/** A merge being run: shown in the reply line, never counted in its pager (#2763). */
export const mergeRunning = (decision: Decision): boolean => decision.kind === 'action' && decision.action.type === 'merge-pr' && decision.status === 'running'

/** The draft slot (and mount) every merge card of a goal shares for its free composer. */
const MERGE_CHAT_DRAFT = 'merge-chat'
const OUTCOME_MS = 1200

/** The merge card that just settled on show, kept for a moment with its outcome; any step ends it. */
export function useMergeOutcome(current: Decision | undefined, merges: readonly Decision[]): Decision | undefined {
  const [seen, setSeen] = useState<{ id: string | undefined; outcome: Decision | undefined }>({ id: current?.id, outcome: undefined })
  let state = seen
  if (seen.id !== current?.id) {
    const outcome = merges.find((merge) => merge.id === seen.id && merge.kind === 'action' && (merge.status === 'done' || merge.status === 'rejected'))
    state = { id: current?.id, outcome }
    setSeen(state)
  }
  const { outcome } = state
  useEffect(() => {
    if (!outcome) return
    const timer = setTimeout(() => setSeen((prev) => (prev.outcome === outcome ? { ...prev, outcome: undefined } : prev)), OUTCOME_MS)
    return () => clearTimeout(timer)
  }, [outcome])
  return outcome
}

/** The open cards as the merge card's dots and grouped list read them. */
export function stackEntries(shown: readonly Decision[]): StackEntry[] {
  return shown.map((entry) => {
    if (entry.kind === 'action' && entry.action.type === 'merge-pr') {
      return {
        id: entry.id,
        kind: 'merge',
        projectId: entry.action.projectId,
        number: entry.action.number,
        title: entry.action.title,
        ...(entry.status === 'pending' && entry.action.headSha ? { headSha: entry.action.headSha } : {}),
      }
    }
    const label = inlineReferenceText(decisionQuestion(entry))
    if (entry.kind === 'assistant' && (entry.reviewPublishReceipt || isReviewPreview(entry.ask?.preview))) {
      const number = entry.reviewPublishReceipt?.prNumber ?? changeUrlNumber(entry.reviewPublishReceipt?.prUrl ?? entry.ask?.preview?.prUrl)
      return { id: entry.id, kind: 'review', label, number, status: replyLabel(entry) }
    }
    return { id: entry.id, kind: 'other', label }
  })
}

/**
 * The reply line's pager over the cards on show. A merge being run is shown, not counted (it is no
 * longer a question): its line says how many still wait instead, and ‹ › reach every card on show (#2763).
 */
export function replyPager(shown: readonly Decision[], index: number, answered: number) {
  const counted = shown.filter((entry) => !mergeRunning(entry)).length
  const current = shown[index]
  return {
    position: answered + shown.slice(0, index).filter((entry) => !mergeRunning(entry)).length + 1,
    total: answered + counted,
    waiting: current && mergeRunning(current) ? counted : undefined,
    movable: shown.length > 1,
  }
}

/**
 * How many decisions were settled while the page was open, so "2 of 2" survives the first answer.
 * One `withdrawn` (merge proposals switched off) was never answered: it leaves the count too.
 */
export function useAnswered(decisions: readonly Decision[], goalId: string, withdrawn: ReadonlySet<string> = NONE_WITHDRAWN, successor?: (id: string) => string | undefined): number {
  const seen = useRef(new Set<string>())
  const [answered, setAnswered] = useState(0)
  useEffect(() => { seen.current = new Set(); setAnswered(0) }, [goalId])
  useEffect(() => {
    const open = new Set(decisions.map((decision) => decision.id))
    let gone = 0
    // A revised card is the same question, not an answered one.
    for (const id of seen.current) if (!open.has(id) && !withdrawn.has(id) && !open.has(successor?.(id) ?? '')) gone++
    seen.current = new Set([...[...seen.current].filter((id) => open.has(id)), ...open])
    if (decisions.length === 0) setAnswered(0)
    else if (gone) setAnswered((count) => count + gone)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `successor` is read with the decisions it came with.
  }, [decisions, withdrawn])
  return answered
}

type MergeCard = Extract<ManagerMessage, { kind: 'action' }>
const byTime = (a: ManagerMessage, b: ManagerMessage) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)
const taskOfMerge = (tasks: readonly GoalTask[], message: MergeCard) =>
  message.action.type === 'merge-pr' ? tasks.find((task) => message.action.type === 'merge-pr' && task.projectId === message.action.projectId && task.prNumber === message.action.number) : undefined

const EMPTY_GOAL_HISTORY: readonly ManagerMessage[] = []
const NO_ROUTINES: readonly Routine[] = []
const NO_PAST: readonly PastRoutine[] = []
const DECISION_HASH = '#decision-'

/** Where a goal's open question sits, for links such as "Merge? In the chat". */
export const decisionHref = (workspaceId: string, goalId: string, decisionId: string) =>
  `${goalPath(workspaceId, goalId)}${DECISION_HASH}${encodeURIComponent(decisionId)}`

/** Lightweight starter prompts shown when a new goal is waiting on the user with nothing running yet. */
const GOAL_STARTER_PROMPTS = [
  'Outline a quick plan and propose the first task',
  'Inspect the codebase and summarize what needs to change',
  'List any open questions before starting work',
]

/** Quiet ephemeral working footer above the composer (Variant A): vanishes once work settles or a decision opens. */
/**
 * The goal's conversation, oldest first. An open question or approval is answered in the reply line
 * (prototype `responseArea`, F1 #2600); where it was asked the stream keeps a quiet "Asked you"
 * marker. A settled merge, or one with proposals off, is one quiet line.
 */
function GoalChat({ box, manager, goal, messages, loading = false, decisions, merges, decide, tasks, settingsHref, inReplyBox, held = false, visible, scrollPosition, skipped = NO_SKIPPED, jumpToEnd, managerWorking = false, runningTaskCount = 0, tasksLoading = false, paused = false, sending = false, onSendStarter, routines = NO_ROUTINES, pastRoutines = NO_PAST, activity }: {
  box: RefObject<HTMLElement | null>
  /** The goal's routines: their runs join the thread as quiet rows (design routine-run-rows.html, variant B). */
  routines?: readonly Routine[]
  /** Automations that left this goal: their earlier runs stay in the thread. */
  pastRoutines?: readonly PastRoutine[]
  /** Live steps of the goal's running tasks, for a live run's details. */
  activity?: TaskActivityStore | undefined
  manager: ManagerSummary
  goal: GoalSummary
  messages: readonly ManagerMessage[]
  /** The history is still on its way: a skeleton, never the empty state (item-845533). */
  loading?: boolean
  decisions: readonly Decision[]
  /** Every merge card about the goal's pull requests, open or settled. */
  merges: readonly MergeCard[]
  decide: DecideAction
  tasks: readonly GoalTask[]
  settingsHref: string
  /** The decision the reply box shows right now: its "Asked you" line would only repeat it. */
  inReplyBox?: string | undefined
  /** Skipped cards (item-cfec0d): their words stay, their "Asked you" line waits under Skipped. */
  skipped?: ReadonlySet<string>
  /** The reply box holds your draft: the questions wait behind it. */
  held?: boolean
  visible: boolean
  scrollPosition: RefObject<{ hash: string; top: number } | null>
  /** A navigation that lands at the chat's end once (Ask for status), keyed by its location. */
  jumpToEnd?: string | undefined
  /** The manager has an active or queued turn on this goal. */
  managerWorking?: boolean
  /** Number of running or queued tasks linked to this goal. */
  runningTaskCount?: number
  /** The goal detail is still out: `tasks` and the merges it selects are not known yet. */
  tasksLoading?: boolean
  paused?: boolean
  sending?: boolean
  onSendStarter?: (prompt: string) => void
}) {
  const { hash, key: locationKey } = useLocation()
  const routineActions = useRoutineActions(manager)
  const jumped = useRef<string | undefined>(undefined)
  const highlighted = useRef<string | null>(null)
  const [seekTick, setSeekTick] = useState(0)
  useEffect(() => {
    const onSeek = (event: Event) => {
      const id = (event as CustomEvent<unknown>).detail
      if (typeof id === 'string' && id.length > 0) setSeekTick((tick) => tick + 1)
    }
    window.addEventListener(SEEK_CHAT_MESSAGE, onSeek)
    return () => window.removeEventListener(SEEK_CHAT_MESSAGE, onSeek)
  }, [])
  const origin = useMemo(() => ({ id: manager.id, name: manager.name }), [manager.id, manager.name])
  const open = useMemo(() => new Set(decisions.map((decision) => decision.id)), [decisions])
  // Keep the reply line and pending decisions responsive while React renders history.
  const history = useDeferredValue(messages, EMPTY_GOAL_HISTORY)
  // A decision may come from the workspace chat (it names this goal's task or PR): it joins the stream by time.
  // A routine's plain run report reads as its run's row, not a message (its text is in the row's details).
  const reports = useMemo(() => foldedReports([...routines, ...pastRoutines], history), [routines, pastRoutines, history])
  const stream = useMemo(() => {
    const visibleHistory = history.filter((message) => !reports.texts.has(message.id)
      && (message.kind !== 'assistant' || !message.reviewPublishReceipt?.workspace || reviewCardMatchesGoal(message, tasks)))
    const shown = new Set([...open, ...visibleHistory.map((message) => message.id)])
    return [...visibleHistory.filter((message) => !open.has(message.id)), ...decisions, ...merges.filter((merge) => !shown.has(merge.id))].sort(byTime)
  }, [history, reports, decisions, merges, open, tasks])
  // A run of goal task updates reads as one row of quiet chips, as the TODO backlinks do (item-f3b833).
  const rows = useMemo(() => groupTaskUpdates(stream, open), [stream, open])
  const retryGroups = useMemo(() => connectorRetryGroups(stream), [stream])
  // A run the thread already shows as a message (a job's reply, an automation's report) stays that message.
  const runs = useMemo(() => threadRuns([...routines, ...pastRoutines], new Set(stream.map((message) => message.id)), reports.runs), [routines, pastRoutines, stream, reports])
  // A focused routine (its card or marker) shows only its runs; messages stay (routine-log-attribution.html).
  const { focus: routineFocus } = useRoutineMarks()
  const shownRuns = useMemo(() => (routineFocus ? runs.filter((entry) => entry.routine.id === routineFocus) : runs), [runs, routineFocus])
  const today = useToday()
  const plan = useMemo(() => threadPlan(rows.map((row) => ('reports' in row ? row.reports[0]!.at : row.at)), shownRuns, new Date(today)), [rows, shownRuns, today])
  const { open: openRuns, toggle: toggleRun } = useOpenRuns()
  const runContext = useMemo<RunRowsContext>(() => ({
    workspaceId: manager.id, routines: new Map(routines.map((routine) => [routine.id, routine])), past: new Map(pastRoutines.map((routine) => [routine.id, routine])),
    actions: routineActions, open: openRuns, toggle: toggleRun, activity, reports: reports.texts,
  }), [manager.id, routines, pastRoutines, routineActions, openRuns, toggleRun, activity, reports])
  const outbox = useThreadOutbox(goalThreadKey(manager.id, goal.id))
  const pendingOutbox = useMemo(() => pendingOutboxFor(stream, outbox), [stream, outbox])
  // The last streaming assistant message: any user message after it is saved on the server and queued for the next turn.
  const lastStreamingIndex = useMemo(() => {
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      const row = rows[i]!
      if (!('reports' in row) && row.kind === 'assistant' && row.streaming) return i
    }
    return -1
  }, [rows])
  const lastAssistantIndex = useMemo(() => {
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      const row = rows[i]!
      if (!('reports' in row) && row.kind === 'assistant') return i
    }
    return -1
  }, [rows])
  const busyElsewhere = manager.status === 'working' && !managerWorking
  const pendingMerges = useMemo(() => visible ? merges.filter((merge) => merge.status === 'pending') : [], [merges, visible])
  useDismissStaleMerges(pendingMerges, decide)
  const wasVisible = useRef(false)
  // Follow the tail only from the tail: a reader scrolled up stays put and the control counts what arrived.
  const scroll = useChatAway(box, goal.id)
  const tail = useMemo(() => [
    ...stream.map((message) => ({ id: message.kind === 'user' && message.clientId ? message.clientId : message.id, mine: message.kind === 'user' })),
    // A run row after the last message is new at the tail too (review of #2977).
    ...trailingRunIds(plan).map((id) => ({ id, mine: false })),
    ...pendingOutbox.filter((entry) => entry.status === 'sending').map((entry) => ({ id: entry.clientId, mine: true })),
  ], [stream, plan, pendingOutbox])
  const { settle, sync } = scroll
  useLayoutEffect(() => {
    const node = box.current
    const returning = visible && !wasVisible.current
    wasVisible.current = visible
    if (!node) return
    const follow = settle(tail)
    if (!visible) return
    if (jumpToEnd && jumped.current !== jumpToEnd) {
      jumped.current = jumpToEnd
      node.scrollTop = node.scrollHeight
      return
    }
    if (returning && scrollPosition.current?.hash === hash) {
      node.scrollTop = scrollPosition.current.top
      sync()
      return
    }
    // "Merge? In the chat" lands on its question, not at the bottom.
    // A branch's "Go to the message" lands on the user's message that started it.
    const messageId = hash.startsWith('#message-') ? safeDecode(hash.slice('#message-'.length)) : null
    const target = hash.startsWith(DECISION_HASH)
      ? node.querySelector<HTMLElement>(`[id="${CSS.escape(safeDecode(hash.slice(1)))}"]`)
      : messageId ? node.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(messageId)}"]`) : null
    // A message link lands once per click; after that new messages follow the tail as usual.
    const mark = `${locationKey}:${messageId ?? ''}:${seekTick}`
    const landed = messageId !== null && highlighted.current === mark
    if (target && !target.hidden && !landed) {
      // Only the transcript scrolls: scrollIntoView would also move the page's clipped boxes (item-fd376e).
      scrollWithin(node, target)
      sync()
      if (messageId) {
        highlighted.current = mark
        highlightChatMessage(target)
      }
    } else if ((!messageId || landed) && (follow || returning)) node.scrollTop = node.scrollHeight
  }, [tail, settle, sync, hash, visible, scrollPosition, jumpToEnd, locationKey, seekTick])
  // The task page's "your messages" control (item-131d7d): your messages and the questions asked you.
  const navItems = useMemo(() => {
    const skip = new Set<string>()
    for (const row of rows) {
      if ('reports' in row || row.kind === 'user') continue
      const said = row.kind === 'assistant' && Boolean(row.text.trim() || row.commands.length || row.stackedAsks?.length)
      // The decision in the reply box and a receipt without words have no row to land on.
      if ((row.id === inReplyBox || (row.kind === 'assistant' && row.reviewPublishReceipt)) && !said) skip.add(row.id)
    }
    return chatNavItems(rows, { open, skip })
  }, [rows, open, inReplyBox])
  const nav = useChatMyMessages({ items: navItems, scrollRef: box, away: scroll.away, revealAt: scroll.revealAt })
  const hasStreamingAssistant = stream.some((message) => message.kind === 'assistant' && message.streaming)
  const hasAssistantReply = stream.some((message) => message.kind === 'assistant')
  const hasConversationMessages = pendingOutbox.length > 0 || stream.some((message) => message.kind === 'user' || message.kind === 'assistant' || message.kind === 'action')
  // Goal opening variant B: the request opens the thread, the manager's reply summarizes it, so the purpose box steps aside.
  // Hidden only once a summary exists: a lost kickoff leaves the request alone, so the purpose stays.
  const opensWithRequest = stream.some((message) => message.kind === 'user' && Boolean(message.via))
  const opensWithSummary = stream.some((message) => message.id.startsWith(OPENING_BRIEF_ID_PREFIX)) || (opensWithRequest && hasAssistantReply)
  // Only while the manager has this goal queued or running: a kickoff lost to a restart must not plan forever.
  const showPlanning = !loading && goal.status !== 'done' && managerWorking && !hasStreamingAssistant && !hasAssistantReply
  // Running tasks are unknown until the detail lands: never offer starters over them.
  // A routine run is activity: never "Nothing is running" over its row.
  const showWaitingEmpty = !loading && !tasksLoading && !managerWorking && runningTaskCount === 0 && decisions.length === 0 && !hasConversationMessages && runs.length === 0
  const starters = showWaitingEmpty && goal.status !== 'done' ? GOAL_STARTER_PROMPTS : []
  return (
    <>
    <section ref={box} onScroll={(event) => {
      if (visible) scrollPosition.current = { hash, top: event.currentTarget.scrollTop }
    }} aria-label={`Conversation about ${goal.title}`} tabIndex={0} data-slot="goal-transcript" className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain outline-none">
      <div className="mx-auto flex w-full min-w-0 max-w-[860px] flex-col gap-5 px-4 py-6 md:px-6">
        <RoutineFocusBar runCount={shownRuns.length} />
        <HandedFromLine goal={goal} />
        {goal.purpose && !opensWithSummary ? <p data-slot="goal-purpose" className="rounded-xl bg-muted/50 px-4 py-3 text-ui text-muted-foreground">{goal.purpose}</p> : null}
        {loading && stream.length === 0 ? (
          <LoadingState label="Loading the conversation…" delayMs={0} data-slot="goal-chat-loading" className="flex flex-col gap-5">
            <LinesSkeleton lines={3} /><LinesSkeleton lines={2} className="ml-auto w-2/3" /><LinesSkeleton lines={4} />
          </LoadingState>
        ) : null}
        {!loading && goal.status === 'done' && stream.length === 0 && messages.length === 0 ? (
          <p className="py-8 text-center text-ui text-muted-foreground">No conversation recorded for this goal.</p>
        ) : null}
        {showWaitingEmpty && goal.status !== 'done' ? (
          <article data-slot="goal-waiting-empty" className="flex min-w-0 flex-col gap-2.5">
            <p className="flex items-baseline gap-1.5 text-xs text-muted-foreground">
              <span className="font-medium">{manager.name}</span>
              <span aria-hidden="true">·</span>
              <span>Ready when you are</span>
            </p>
            <p className="text-sm text-foreground/90">Nothing is running for this goal yet. Tell me what to kick off first, or pick a starting point below.</p>
            {onSendStarter ? (
              <div data-slot="goal-starter-prompts" className="flex flex-wrap gap-1.5 pt-0.5">
                {starters.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    disabled={paused || sending}
                    data-slot="goal-starter-chip"
                    onClick={() => onSendStarter(prompt)}
                    className="max-w-full rounded-lg border border-border bg-card px-2.5 py-1.5 text-left text-xs text-foreground/90 transition-colors hover:border-foreground/25 hover:bg-muted disabled:pointer-events-none disabled:opacity-50"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            ) : null}
          </article>
        ) : null}
        <ConnectorRetryGroupsContext.Provider value={retryGroups}>
        {plan.map((step) => {
          if (step.kind === 'divider') return <DayDivider key={step.key} label={step.label} />
          if (step.kind === 'runs') return <GoalRoutineRunRows key={step.key} entries={step.entries} context={runContext} />
          const index = step.index
          const message = rows[index]!
          if ('reports' in message) {
            return <TaskReportCards key={message.id} reports={message.reports} workspaceId={manager.id} goalId={goal.id} tasks={tasks} />
          }
          if (message.kind === 'user' && message.reviewReceiptAnswer) return null
          if (message.kind === 'assistant' && message.reviewPublishReceipt) {
            const { ask: _ask, ...said } = message
            return (
              <div key={message.id} className="flex flex-col gap-2">
                {said.text.trim() || said.commands.length ? <ManagerMessageRow message={said} origin={origin} onDecide={decide} /> : null}
                {message.id !== inReplyBox ? <GoalReviewReceipt decision={message} /> : null}
              </div>
            )
          }
          if (open.has(message.id)) {
            const decision = message as Decision
            // A question keeps its words in the stream; its choices are in the reply line.
            if (decision.kind === 'assistant') {
              const { ask: _ask, ...said } = decision
              return (
                <div key={message.id} className="flex flex-col gap-2">
                  {said.text.trim() || said.commands.length || said.stackedAsks?.length ? <ManagerMessageRow message={said} origin={origin} onDecide={decide} /> : null}
                  {decision.id === inReplyBox ? <span id={`decision-${decision.id}`} hidden /> : skipped.has(decision.id) ? null : <AskedLine decision={decision} held={held} />}
                </div>
              )
            }
            if (decision.id === inReplyBox) return <span key={message.id} id={`decision-${decision.id}`} hidden />
            if (skipped.has(decision.id)) return null
            return <AskedLine key={message.id} decision={decision} held={held} />
          }
          if (isMergeDecision(message)) return <MergeLine key={message.id} decision={message} task={taskOfMerge(tasks, message)} settingsHref={settingsHref} />
          if (isGoalCompletion(message)) return <GoalCompletionHistory key={message.id} message={message} />
          // An unanswered question removed from the stack is already superseded. Its old
          // stream row must never reopen it with the workspace manager's delivery callback.
          const superseded = message.kind === 'assistant' && !!message.ask && message.askAnswer === undefined && !message.askClosed
          const rowKey = message.kind === 'user' && message.clientId ? message.clientId : message.id
          const queued = message.kind === 'user' && ((lastStreamingIndex !== -1 && index > lastStreamingIndex) || (busyElsewhere && index > lastAssistantIndex))
          // A reply's started tasks show as branch chips under the user message it answers (R1).
          return <ManagerMessageRow key={rowKey} message={message} origin={origin} onDecide={decide} superseded={superseded} queued={queued} />
        })}
        </ConnectorRetryGroupsContext.Provider>
        {pendingOutbox.map((entry) => (
          <OptimisticUserMessageRow key={entry.clientId} entry={entry} />
        ))}
        {tasksLoading && !loading ? (
          // Task updates and merge cards arrive with the goal detail.
          <LoadingState label="Loading this goal’s tasks…" data-slot="goal-tasks-loading" className="flex flex-col gap-2">
            <LinesSkeleton lines={2} className="w-1/2" />
          </LoadingState>
        ) : null}
        {showPlanning ? (
          <article data-slot="goal-planning" className="min-w-0">
            <p className="mb-1 flex items-baseline gap-2 text-xs text-muted-foreground">
              <span className="font-medium">{manager.name}</span>
            </p>
            <p data-slot="manager-thinking" className="text-sm text-muted-foreground">
              <span className="inline-block shimmer working-shimmer">Planning the first step</span>
              <span className="sr-only">…</span>
            </p>
          </article>
        ) : null}
      </div>
    </section>
    <ChatJumpStrip slot="goal-chat-floating">
      {visible && scroll.away ? <ChatJumpControl nav={nav} onLatest={scroll.jump} latestSlot="goal-chat-scroll-bottom" fresh={scroll.fresh} /> : null}
    </ChatJumpStrip>
    </>
  )
}

type TaskUpdateRow = { id: string; reports: TaskReportMessage[] }

/** Consecutive task updates (not an open question) collapse into one chip row; everything else passes through. */
export function groupTaskUpdates<T extends ManagerMessage>(stream: readonly T[], open: ReadonlySet<string>): Array<T | TaskUpdateRow> {
  const rows: Array<T | TaskUpdateRow> = []
  for (const message of stream) {
    const report = !open.has(message.id) && isTaskReport(message) ? message : undefined
    const last = rows.at(-1)
    if (report && last && 'reports' in last) last.reports.push(report)
    else rows.push(report ? { id: `task-updates-${report.id}`, reports: [report] } : message)
  }
  return rows
}

/** Under an open task or the full list, where the chat is out of view: its open merge question waits there. */
export function MergeWaitsNote({ merge, task, href }: { merge: MergeCard; task: GoalTask | undefined; href: string }) {
  if (merge.action.type !== 'merge-pr') return null
  const { projectId, number, title } = merge.action
  return (
    <p data-slot="goal-merge-note" className="flex flex-wrap items-center gap-1.5 px-1 pb-2 text-meta text-muted-foreground">
      <GitMergeIcon aria-hidden="true" className="size-3.5" />
      <span>Propose merge</span>
      <ReferenceStatusProvider requests={[{ projectId, kind: 'PR', number }]}>
        <ReferenceChip reference={{ kind: 'PR', number, ...(task?.prUrl ? { url: task.prUrl } : {}) }} taskTitle={title ?? `#${number}`} projectId={projectId} />
      </ReferenceStatusProvider>
      <span>waits in the chat.</span>
      <Link to={href} className="underline underline-offset-2 hover:text-foreground">Answer it there</Link>
    </p>
  )
}

const PANEL_KEY = (workspaceId: string, goalId: string) => `cez-goal-panel:${workspaceId}:${goalId}`

/**
 * Whether a goal's task list is unfolded: the person's own choice, else open on desktop when the
 * goal has tasks. A goal with no tasks folds it, and unfolds it by itself when its first task comes.
 */
export function goalPanelOpen(choice: boolean | null, phone: boolean, taskCount: number): boolean {
  return choice ?? (!phone && taskCount > 0)
}

/** Unfolding an empty goal holds for this browser session. */
export function readGoalPanelChoice(workspaceId: string, goalId: string): boolean | null {
  try {
    return sessionStorage.getItem(PANEL_KEY(workspaceId, goalId)) === 'open' ? true : null
  } catch {
    return null
  }
}

export function writeGoalPanelChoice(workspaceId: string, goalId: string, keepOpen: boolean): void {
  try {
    if (keepOpen) sessionStorage.setItem(PANEL_KEY(workspaceId, goalId), 'open')
    else sessionStorage.removeItem(PANEL_KEY(workspaceId, goalId))
  } catch {
    // Private mode: the choice lasts as long as the page.
  }
}

type GoalList = Extract<PhoneGoalList, { kind: 'tasks' }>
type AskedSession = { projectId: string; runId: string; title: string }
interface BranchActions {
  moveBranch: (task: GoalTask, targetGoalId: string) => void
  goToMessage: (messageId: string) => void
  askAboutSession: (session: AskedSession) => void
}
type GoalLocationState = TaskFrom & Partial<GoalTaskListOrigin> & { phoneGoalList?: PhoneGoalList | null; phoneBranchesFrom?: boolean; settingsFromBranches?: boolean; toChatEnd?: boolean }
const GOAL_LIST_SCROLLER = '[data-slot="goal-panel-scroll"], [data-slot="goal-list-scroll"]'

/**
 * A goal's page (prototype `goalPage()`, scenarios merge, onebyone, taskview, goalreached,
 * goalchat, goalmemory): its chat and reply box, with its task panel beside them.
 */
export function GoalPage({ manager, workspaces = [], goalId, back, settingsOpen = false }: { manager: ManagerSummary; workspaces?: readonly ManagerSummary[]; goalId: string; back: { to: string; label: string }; settingsOpen?: boolean }) {
  const phone = useNewViewPhone()
  const queryClient = useQueryClient()
  const projectsQuery = useProjects()
  const origin = useMemo(() => ({ id: manager.id, name: manager.name }), [manager.id, manager.name])
  const detail = useGoalDetail(manager.id, goalId)
  const { goals: workspaceGoals } = useGoalList(manager.id)
  // Until the detail answers, the workspace list's copy draws the header and chat; the panel waits.
  const detailLoading = detail.isPending
  const goal = detail.data?.goal ?? (detailLoading ? workspaceGoals.find((listed) => listed.id === goalId) : undefined)
  const connected = useChatProjects(goal?.projects?.length ? goal.projects : manager.connectedProjectIds)
  const rawTasks = useMemo(() => detail.data?.tasks ?? [], [detail.data])
  // One source for the rail, the full list and the header's "N left" (`useGoalTasks`).
  const taskView = useGoalTasks(rawTasks)
  const tasks = taskView.tasks
  // Read beside the goal, not after it: the chat and its open card need no goal detail (item-845533).
  const messages = useGoalMessages(manager.id, goalId, true)
  const goalMessages = useMemo(() => messages.data ?? [], [messages.data])
  const managerOnGoal = Boolean(manager.workingGoalIds?.includes(goalId))
    || goalMessages.some((message) => message.kind === 'assistant' && message.streaming)
  useWorkingResync(manager.id, managerOnGoal, goalId)
  const send = useSendGoalMessage(manager.id, goalId)
  const activity = useManagerActivityActions()
  // A 409 says the manager is inactive even when the cached summary has not caught up yet.
  const [refused, setRefused] = useState(false)
  const paused = manager.inactive !== undefined || refused
  useEffect(() => { if (manager.inactive === undefined) setRefused(false) }, [manager.inactive])
  const navigate = useNavigate()
  const { projectId: taskProject, id: taskRun, view: taskViewParam } = useParams()
  // Opened from another new-view page (Tasks, Now, Routines…): Back returns there, not to the chat.
  const location = useLocation()
  const raisedMessageId = location.hash.startsWith('#message-') ? safeDecode(location.hash.slice('#message-'.length)) : null
  useSeekGoalMessage({
    managerId: manager.id,
    goalId,
    messageId: raisedMessageId,
    present: raisedMessageId !== null && goalMessages.some((message) => message.id === raisedMessageId),
    hasMore: messages.hasMore === true,
  })
  // The old settings#memory link opened the editor. New editor links use the query string.
  const [settingsInPlace, setSettingsInPlace] = useState(false)
  useEffect(() => setSettingsInPlace(false), [goalId])
  const memoryOpen = settingsOpen && (new URLSearchParams(location.search).get('memory') === 'edit' || location.hash === '#memory')
  const moreButton = useRef<HTMLButtonElement>(null)
  const branchesButton = useRef<HTMLButtonElement>(null)
  const branchesSheet = useRef<HTMLDivElement>(null)
  const arrivedState = location.state as GoalLocationState | null
  // toChatEnd fires once: every state carried into a new history entry drops it (item-fd376e).
  const locationState = useMemo(() => {
    if (!arrivedState?.toChatEnd) return arrivedState
    const { toChatEnd: _once, ...carried } = arrivedState
    return carried
  }, [arrivedState])
  const taskFrom = locationState?.from
  const goalHref = goalPath(manager.id, goalId)
  const inQuestionStack = phone && Boolean(questionStackWorkspace(location.state))
  const decisionId = location.hash.startsWith(DECISION_HASH) ? safeDecode(location.hash.slice(DECISION_HASH.length)) : undefined
  const chatAnchor = decisionId !== undefined || location.hash.startsWith('#message-')
  // Ask for status: back to the chat at its end, once per navigation (item-fd376e).
  const toChatEnd = arrivedState?.toChatEnd === true && !taskRun
  const openTask = taskProject && taskRun ? { projectId: taskProject, view: branchView(taskViewParam) } : null
  // The goal chat beside an open branch can fold away to give the branch the room (item-879fef).
  const [chatCollapsed, setChatCollapsed] = useState(false)
  const originList = locationState?.fromGoalList
  const taskOrigin = openTask && originList?.goal === goalHref && phone ? originList : undefined
  const phoneList = phone ? (openTask ? taskOrigin?.list : locationState?.phoneGoalList) : undefined
  const taskListLinkState = phoneList ? { fromGoalList: { goal: goalHref, list: phoneList } } : undefined
  const scope = useMemo(() => ({ workspaceId: manager.id, goalId }), [manager.id, goalId])
  const { decisions, merges, withdrawn, successor = NO_SUCCESSOR, workspaceChat } = useGoalDecisions(manager, tasks, goalMessages, goal?.effectiveMergeProposals ?? 'card', goalId)
  const prTitles = usePrTitles([...goalMessages, ...merges])
  const workspaceGoalTasks = useGoals(manager.id).data?.checklistTasks
  // Moved tasks keep their chip under the message that started them, naming the goal they moved to.
  const otherGoalTasks = useMemo(() => workspaceGoals.filter((listed) => listed.id !== goalId).map((listed) => ({ id: listed.id, title: listed.title, tasks: workspaceGoalTasks?.[listed.id] ?? [] })), [workspaceGoals, workspaceGoalTasks, goalId])
  const branchChipValue = useMemo(() => ({
    index: branchChipIndex(tasks, { workspaceId: manager.id, goalId, messages: goalMessages, otherGoals: otherGoalTasks }),
    open: taskProject && taskRun ? `${taskProject}/${taskRun}` : undefined,
  }), [tasks, manager.id, goalId, goalMessages, otherGoalTasks, taskProject, taskRun])
  const answered = useAnswered(decisions, goalId, withdrawn, successor)
  const answerSplit = useGoalSplitAnswer(manager.id, goalId)
  const decideGoalAction = useGoalDecide(manager.id, goalId)
  const decide = useCallback<DecideAction>(async (...args) => {
    const result = await decideGoalAction(...args)
    if (phone) refreshPhoneQuestions(queryClient, manager.id)
    return result
  }, [decideGoalAction, manager.id, phone, queryClient])
  const markDone = useMarkGoalDone(manager.id, goalId)
  const completion = useGoalCompletionDecision(manager.id, goalId)
  const updateGoal = useUpdateGoal(manager.id, goalId)
  const mergeGoal = useMergeGoal(manager.id, goalId)
  const moveTask = useMoveGoalTask(manager.id)
  const moveToWorkspace = useMoveGoalToWorkspace(manager.id, goalId)
  const otherActiveGoals = useMemo(
    () => workspaceGoals.filter((g) => g.status !== 'done' && g.id !== goalId).map((g) => ({ id: g.id, title: g.title })),
    [workspaceGoals, goalId],
  )
  const otherWorkspaces = useMemo(
    () => workspaces.filter((ws) => ws.id !== manager.id),
    [workspaces, manager.id],
  )
  const [moreOpen, setMoreOpen] = useState(false)
  const [colorOpen, setColorOpen] = useState(false)
  const colorAfterMenu = useRef(false)
  const goalRoutines = useGoalRoutines(manager, goalId)
  const outsideProjects = useOutsideProjects(manager)
  const [renameOpen, setRenameOpen] = useState(false)
  const [renameValue, setRenameValue] = useState('')
  const [mergeTarget, setMergeTarget] = useState<{ id: string; title: string } | null>(null)
  const [moveWsTarget, setMoveWsTarget] = useState<{ workspace: ManagerSummary; missing: string[] } | null>(null)
  // null follows the default (open on desktop when the goal is loaded); a toggle sets it.
  const [panelChoice, setPanelChoice] = useState<boolean | null>(() => readGoalPanelChoice(manager.id, goalId))
  const panel = goalPanelOpen(panelChoice, phone, goal ? 1 : 0)
  const transcript = useRef<HTMLElement>(null)
  const scrollPosition = useRef<{ hash: string; top: number } | null>(null)
  const rememberTranscript = () => {
    if (chatVisible && transcript.current) scrollPosition.current = { hash: location.hash, top: transcript.current.scrollTop }
  }
  const setPhoneList = (next: PhoneGoalList | null, clearAnchor = false) => {
    rememberTranscript()
    const here = `${location.pathname}${location.search}${clearAnchor ? '' : location.hash}`
    if (!next && locationState?.phoneBranchesFrom) {
      void navigate(-1)
      return
    }
    const opening = next?.kind === 'rail' && !phoneList
    void navigate(here, { replace: !opening, state: {
      ...locationState,
      phoneGoalList: next,
      phoneBranchesFrom: opening || Boolean(locationState?.phoneBranchesFrom),
    } })
  }
  const setPanel = (open: boolean) => {
    if (phone) {
      setPhoneList(open ? { kind: 'rail' } : null)
      return
    }
    setPanelChoice(open)
    // Whether it has tasks is unknown until the detail lands: keep the choice for this visit only.
    if (!detailLoading) writeGoalPanelChoice(manager.id, goalId, open && tasks.length === 0)
  }
  // Back from All tasks' This goal switch: its list opens again (design all-tasks Variant A).
  const [list, setList] = useState<GoalList | null>(() => arrivedState?.phoneGoalList?.kind === 'tasks' ? arrivedState.phoneGoalList : null)
  const retainedList = phoneList?.kind === 'rail' ? null : phone ? phoneList : openTask ? null : list
  const activeList = openTask ? null : retainedList
  const keepPanel = phone ? phoneList?.kind === 'rail' : panel
  const showPanel = keepPanel && !(phone && openTask)
  const chatVisible = !activeList && !(openTask && (phone || chatCollapsed))
  const closeList = () => phone ? setPhoneList(null) : setList(null)
  useEffect(() => { setList(null) }, [manager.id, goalId])
  // Links to a question or to a message bring the chat back into view.
  useEffect(() => {
    if (chatAnchor || toChatEnd || taskRun) setList(null)
  }, [chatAnchor, toChatEnd, taskRun, location.key])
  // The phone's branches are a sheet over the chat. A message link has to close it without dropping the hash.
  useEffect(() => {
    if (!phone || !location.hash.startsWith('#message-') || phoneList?.kind !== 'rail') return
    void navigate(`${location.pathname}${location.search}${location.hash}`, {
      replace: true,
      state: { ...locationState, phoneGoalList: null, phoneBranchesFrom: false },
    })
  }, [phone, location.hash, location.pathname, location.search, phoneList, locationState, navigate])

  const goalLayout = useRef<HTMLDivElement>(null)
  const listScroll = useRef<{ key: string; top: number } | null>(null)
  const recentTask = useRef<string | null>(null)
  const listForScroll = phoneList
  const rememberListScroll = (event: SyntheticEvent) => {
    if (!listForScroll || openTask || !(event.target instanceof Element)) return
    const scroller = event.target.closest<HTMLElement>(GOAL_LIST_SCROLLER)
    if (scroller) listScroll.current = { key: location.key, top: scroller.scrollTop }
  }
  const restoreTaskRow = useCallback((container: HTMLElement, href: string) => {
    const scroller = container.querySelector<HTMLElement>(GOAL_LIST_SCROLLER)
    if (!scroller) return false
    const saved = listScroll.current
    if (saved?.key === location.key) scroller.scrollTop = saved.top
    const link = Array.from(scroller.querySelectorAll<HTMLAnchorElement>('a[href]')).find((candidate) => candidate.getAttribute('href') === href)
    link?.focus({ preventScroll: true })
    return Boolean(link)
  }, [location.key])
  useLayoutEffect(() => {
    const layout = goalLayout.current
    if (!layout) return
    if (taskOrigin) {
      recentTask.current = location.pathname
      return
    }
    const href = recentTask.current
    if (href && showPanel && phone) return // The branches sheet restores focus when it opens.
    recentTask.current = null
    if (href && listForScroll) restoreTaskRow(layout, href)
  }, [listForScroll, taskOrigin, location.key, location.pathname, phone, showPanel, restoreTaskRow])
  // The close button unmounts with its branch: focus goes back to the branch's row, where Esc and Back leave it (#2924).
  const closedBranch = useRef<string | null>(null)
  useLayoutEffect(() => {
    const href = closedBranch.current
    if (!href || openTask) return
    closedBranch.current = null
    if (document.activeElement && document.activeElement !== document.body) return
    const row = Array.from(goalLayout.current?.querySelectorAll<HTMLAnchorElement>('[data-slot="goal-branch-link"]') ?? []).find((link) => link.getAttribute('href') === href)
    ;(row ?? transcript.current)?.focus({ preventScroll: true })
  }, [openTask])

  // With a task or the full list open, a merge waits in the chat (prototype compact mode, `mergeNote`).
  const compact = Boolean(activeList || (openTask && !chatVisible))
  // Skipped cards (item-cfec0d) wait under "Skipped (N)", out of the stack, until reopened.
  const skipView = useSkippedDecisions(manager.id, decisions)
  const skippedIds = useMemo(() => new Set(skipView.skipped.map((decision) => decision.id)), [skipView.skipped])
  const shown = compact ? skipView.open.filter((decision) => !isMergeDecision(decision)) : skipView.open
  // Your unsent words keep the reply box: a question waits behind them until it is empty (user, 3 Dec).
  const chat = useChatComposer(chatDraftKey.goal(manager.id, goalId), shown[0]?.id)
  const composer = useRef<ComposerHandle>(null)
  const quoteCaret = useRef<{ key: string; caret: number } | null>(null)
  const replyQuotes = useReplyQuoteActions({
    composer,
    revealComposer: (excerpt) => {
      // Quote into the goal's regular draft, even when a decision occupies the reply box.
      // The card stays pending and its answer keeps its own delivery path.
      const { value, onValueChange } = chat.composer
      const next = insertMarkdownQuote(value, value.length, excerpt)
      quoteCaret.current = { key: chat.key, caret: next.caret }
      onValueChange(next.text)
      chat.hold.back()
      return true
    },
  })
  // The question in the reply line: ‹ › move through the stack, an answer drops it (#2616).
  const cursor = useQuestionCursor(shown, chat.key, decisionId === undefined ? undefined : { id: decisionId, key: location.key }, successor)
  const exactId = (id: string) => shown.find((decision) => decision.id === id)
  const exact = phone && decisionId !== undefined ? exactId(decisionId) ?? exactId(successor(decisionId) ?? '') : undefined
  const skipDecision = async (decision: Decision) => {
    const card = messageSkipCard(manager.id, decision)
    if (card) await skipCard(queryClient, manager.id, card)
  }
  const reopenSkipped = (row: SkippedRow) => {
    void reopenSkippedCard(queryClient, row.skipKey, manager.id)
      .then(() => navigate(decisionHref(manager.id, goalId, row.id)))
      .catch((error: unknown) => toast(errorText(error), { tone: 'danger' }))
  }
  // A card just merged or declined says so for a moment, then the next one takes its place (design v-b).
  const settled = useMergeOutcome(inQuestionStack ? undefined : cursor.current, merges)
  const replying = inQuestionStack ? exact : settled ?? cursor.current
  // A linked card not read yet: the reply line holds its skeleton until it arrives (item-845533).
  // A cached history may predate the card: wait for the read this page started, not for later polls.
  const reading = (query: { isPending: boolean; isFetching: boolean; isFetchedAfterMount: boolean } | undefined) =>
    Boolean(query && (query.isPending || (query.isFetching && !query.isFetchedAfterMount)))
  const historyLoading = reading(messages) || reading(workspaceChat)
  const openingId = decisionId !== undefined && historyLoading
    && !shown.some((decision) => decision.id === decisionId || decision.id === successor(decisionId)) ? decisionId : undefined
  const { refetch: refetchMessages } = messages
  const refetchWorkspaceChat = workspaceChat?.refetch
  const retryOpening = useCallback(() => Promise.allSettled([refetchMessages(), refetchWorkspaceChat?.()]), [refetchMessages, refetchWorkspaceChat])
  const pager = replyPager(shown, cursor.index, answered)
  const { hold } = chat
  const held = hold.held && !exact
  const replyingCardId = replying ? (inQuestionStack ? replying.id : cursor.key ?? replying.id) : undefined
  const replyingMerge = replying !== undefined && replying.kind === 'action' && replying.action.type === 'merge-pr'
  const cardDraftKey = replyingCardId ? chatDraftKey.goalQuestion(chat.key, replyingCardId) : undefined
  // The composer under a merge card talks to the goal: one draft for the whole queue. Reply mode keeps its own per card.
  const replyingDraftKey = replyingMerge ? chatDraftKey.goalQuestion(chat.key, MERGE_CHAT_DRAFT) : cardDraftKey
  const mergeReplyKey = replyingMerge ? cardDraftKey : undefined
  // Persisted with the drafts: a reload or a goal switch must not forget which card holds the chat's words.
  const [borrow, setBorrow] = useChatDraftBorrow(chat.key)
  const carriedCardKey = borrow?.cardKey
  const replyingAccepts = replying ? cardReplyAccepts(replying, { completion: isGoalCompletion(replying) }) : 'full'
  const cardHasDraft = useHasChatDraft(replyingDraftKey)
  const carriedHasDraft = useHasChatDraft(carriedCardKey)
  const composerMode: 'opening' | 'card' | 'normal' = goal?.status === 'done'
    ? 'normal'
    : openingId !== undefined
      ? 'opening'
      : replying && !held
        ? 'card'
        : 'normal'
  const prevComposerRef = useRef<{
    goalKey: string
    mode: 'opening' | 'card' | 'normal'
    cardId: string | undefined
    cardDraftKey: string | undefined
    /** Words kept for a merge in Reply mode. */
    replyKey?: string | undefined
  } | null>(null)
  // Carry unsent text and attachments across card-answer <-> normal composer mode switches within
  // the same goal so resolving a merge/decision card or toggling modes never discards user input.
  // A card that is only held or peeked keeps its own answer: only a resolved card's words, or words
  // the goal draft lent to the card, move back (reply-quote-hosts pins the held case).
  useLayoutEffect(() => {
    const prev = prevComposerRef.current
    let settledNormal = false
    const stillOpen = (cardId: string | undefined) => cardId !== undefined
      && shown.some((decision) => decision.id === cardId || decision.id === successor(cardId))
    if (prev && prev.goalKey === chat.key) {
      // A merge that went away while you wrote a reply about it: the words stay in the composer on show.
      if (prev.replyKey && prev.replyKey !== mergeReplyKey && !stillOpen(prev.cardId)) {
        carryChatDraft(prev.replyKey, replyingMerge && composerMode === 'card' && replyingDraftKey ? replyingDraftKey : chat.key)
      }
      if (prev.mode === 'card' && composerMode === 'normal') {
        if (prev.cardDraftKey && (prev.cardDraftKey === carriedCardKey || !stillOpen(prev.cardId))) {
          carryChatDraft(prev.cardDraftKey, chat.key)
        }
        if (carriedCardKey && carriedCardKey !== prev.cardDraftKey) carryChatDraft(carriedCardKey, chat.key)
        setBorrow(undefined)
      } else if (prev.mode === 'normal' && composerMode === 'card' && replyingDraftKey && replying?.id && replyingAccepts !== 'none') {
        // Never into a card with no reply box, where the words would be hidden. A card that cannot
        // send images leaves them on the chat's draft, for Back to draft.
        if (!hasChatDraft(replyingDraftKey) && carryChatDraft(chat.key, replyingDraftKey, { attachments: replyingAccepts === 'full' })) {
          setBorrow({ cardKey: replyingDraftKey, cardId: replying.id })
        }
      } else if (
        prev.mode === 'card'
        && composerMode === 'card'
        && prev.cardDraftKey
        && prev.cardDraftKey !== replyingDraftKey
      ) {
        if (!stillOpen(prev.cardId) && hasChatDraft(prev.cardDraftKey)) {
          carryChatDraft(prev.cardDraftKey, chat.key)
          if (carriedCardKey === prev.cardDraftKey) setBorrow(undefined)
          settledNormal = true
        }
      }
    }
    prevComposerRef.current = settledNormal
      ? { goalKey: chat.key, mode: 'normal', cardId: undefined, cardDraftKey: undefined }
      : {
          goalKey: chat.key,
          mode: composerMode,
          cardId: replying?.id,
          cardDraftKey: replyingDraftKey,
          replyKey: mergeReplyKey,
        }
  }, [carriedCardKey, chat.key, composerMode, mergeReplyKey, replying?.id, replyingDraftKey, replyingAccepts, replyingMerge, setBorrow, shown, successor])
  // A borrowing card that resolved or vanished, here or on another device, hands the words back.
  useEffect(() => {
    if (!borrow || historyLoading || composerMode === 'opening') return
    if (shown.some((decision) => decision.id === borrow.cardId || decision.id === successor(borrow.cardId))) return
    carryChatDraft(borrow.cardKey, chat.key)
    setBorrow(undefined)
  }, [borrow, chat.key, composerMode, historyLoading, setBorrow, shown, successor])
  useLayoutEffect(() => {
    const pending = quoteCaret.current
    if (!pending) return
    if (pending.key !== chat.key) quoteCaret.current = null
    else if (composer.current) {
      composer.current.focusAt(pending.caret)
      quoteCaret.current = null
    }
  }, [chat.key, held])

  const activeTasks = useMemo(() => tasks.filter((task) => task.taskState === 'in_progress'), [tasks])
  // One shared `/workspace/activity` SSE connection for both the working line and the branch Sessions tab.
  // A store, not state: a live step re-renders its two readers, never this whole page.
  const activityFeeds = useTasksActivityStore(activeTasks)
  // Which routine started each running task: the working line names it when the goal has several.
  const taskRoutines = useMemo(() => liveTaskRoutines(goalRoutines.routines), [goalRoutines.routines])
  // A branch row's ⋯ moves any task; only the open one takes the page along (item-879fef).
  const openBranchTask = useMemo(
    () => (taskProject && taskRun ? tasks.find((task) => task.projectId === taskProject && task.runId === taskRun) : undefined),
    [tasks, taskProject, taskRun],
  )
  // The branch's callbacks read the latest render through this ref, so `branchMode` (a context value)
  // stays one object while the chat streams and the branch pane does not re-render with it.
  const branchActions = useRef<BranchActions | null>(null)
  const onMoveBranch = useCallback((task: GoalTask, targetGoalId: string) => branchActions.current?.moveBranch(task, targetGoalId), [])
  const onGoToMessage = useCallback((messageId: string) => branchActions.current?.goToMessage(messageId), [])
  const onAskSession = useCallback((session: AskedSession) => branchActions.current?.askAboutSession(session), [])
  const leaveBranch = useCallback(() => void navigate(goalHref), [navigate, goalHref])
  // The close button marks the branch it left, so focus returns to that branch's row.
  const closeBranch = useCallback(() => {
    closedBranch.current = location.pathname
    leaveBranch()
  }, [location.pathname, leaveBranch])
  const branchMode = useMemo<BranchMode>(() => ({
    onClose: closeBranch,
    workspaceId: manager.id,
    goalId,
    activityFeeds,
    onAskSession,
    summary: openBranchTask,
    // The open branch's ⋯ is its row's menu, reachable with the list collapsed (item-5a5a86).
    // Hand off (#main) rides the strip's pinned end beside it; a phone has it in its top bar already.
    ...(openBranchTask ? { menu: (
      <>
        {phone ? null : <TaskHandOffButton projectId={openBranchTask.projectId} runId={openBranchTask.runId} />}
        <GoalBranchMenu task={openBranchTask} workspaceId={manager.id} goalId={goalId} open onClosed={leaveBranch} otherGoals={otherActiveGoals} onMove={onMoveBranch} onGoToMessage={onGoToMessage} />
      </>
    ) } : {}),
  }), [closeBranch, manager.id, goalId, activityFeeds, onAskSession, openBranchTask, phone, otherActiveGoals, onMoveBranch, onGoToMessage])

  if (detailLoading && !goal) return <GoalPageSkeleton back={back} panel={!phone} />
  const missingGoal = detail.isError && detail.error instanceof ApiError && detail.error.status === 404
  if (detail.isError && !missingGoal) {
    return (
      <CenteredState
        icon={<TargetIcon />}
        tone="danger"
        title="This goal could not load"
        subtitle={errorText(detail.error)}
        action={<Button variant="outline" disabled={detail.isFetching} onClick={() => void detail.refetch()}>{detail.isFetching ? 'Retrying…' : 'Retry'}</Button>}
      />
    )
  }
  if (!goal || missingGoal) {
    return (
      <NewViewPage title="Goal" subtitle={manager.name} back={back} slot="new-view-goal-page">
        <CenteredState icon={<TargetIcon />} heading="h2" title="This goal is gone" subtitle="It was deleted, or the link is from another computer." />
      </NewViewPage>
    )
  }

  const done = goal.status === 'done'
  const queuedTasks = tasks.filter((task) => task.taskState === 'queued')
  const runningTaskCount = activeTasks.length + queuedTasks.length
  const managerWorkingOnGoal = !done && managerOnGoal
  // Only a follow-up to a card already in the chat: the line reads quietly, not as more work starting.
  const managerFollowUp = managerWorkingOnGoal && Boolean(manager.followUpGoalIds?.includes(goalId))
  const goalWorking = !done && (managerWorkingOnGoal || runningTaskCount > 0)
  const replyLineOccupied = !done && (openingId !== undefined || Boolean(replying && !held))
  const hasAssistantReply = goalMessages.some((message) => message.kind === 'assistant')
  // Mark done sits in the ⋯ menu for every goal: the header has no status button (item-5f900f).
  const canMarkDone = !done
  // The header's loop icon jumps to the goal panel's Routines section (variant C).
  const firstRoutine = goalRoutines.routines[0]
  const routineJump = goalRoutines.routines.length + goalRoutines.proposals.length > 0 ? {
    label: goalRoutines.proposals.length ? 'A routine waits for your approval' : firstRoutine ? `Runs ${lowerFirst(scheduleLine(firstRoutine, new Date(), Boolean(manager.inactive)))}` : 'Routine',
    onJump: () => {
      setPanel(true)
      let tries = 0
      const reveal = () => {
        const section = document.getElementById(GOAL_ROUTINES_ID)
        if (section) {
          section.scrollIntoView({ block: 'nearest' })
          section.focus({ preventScroll: true })
        } else if (++tries < 20) window.setTimeout(reveal, 50)
      }
      window.setTimeout(reveal, 0)
    },
  } : undefined
  // Reopen (and turning paused routines back on) lives in F5's goal settings, Status section.
  const startReopen = () => navigate(goalSettingsHref(manager.id, goalId, 'status'))
  const doMarkDone = (openBranches?: readonly string[]) => markDone.mutate(openBranches, {
    onSuccess: () => toast(goal.routineCount ? `Marked done. Its ${goal.routineCount === 1 ? 'routine is' : `${goal.routineCount} routines are`} paused.` : 'Marked done.'),
    onError: (error) => toast(errorText(error), { tone: 'danger' }),
  })
  const doRename = () => {
    const title = renameValue.trim()
    if (!title || title === goal.title) {
      setRenameOpen(false)
      return
    }
    updateGoal.mutate({ title }, {
      onSuccess: () => {
        setRenameOpen(false)
        toast(`Renamed to “${title}”.`)
      },
      onError: (error) => toast(errorText(error), { tone: 'danger' }),
    })
  }
  const doMerge = () => {
    if (!mergeTarget) return
    const target = mergeTarget
    mergeGoal.mutate(target.id, {
      onSuccess: () => {
        setMergeTarget(null)
        toast(`Merged into “${target.title}”.`)
        void navigate(goalPath(manager.id, target.id), { replace: true })
      },
      onError: (error) => toast(errorText(error), { tone: 'danger' }),
    })
  }
  const projectNames = new Map((projectsQuery.data?.projects ?? []).map((p) => [p.id, p.name]))
  const formatProjects = (ids: readonly string[]) => ids.map((id) => projectNames.get(id) ?? id)
  const runMoveToWorkspace = (target: ManagerSummary) => {
    const originalTitle = goal.title
    const fromManagerId = manager.id
    const originalGoalId = goal.id
    moveToWorkspace.mutate(target.id, {
      onSuccess: (res) => {
        setMoveWsTarget(null)
        const addedLabels = formatProjects(res.addedProjects)
        void navigate(goalPath(res.targetManagerId, res.goal.id), { replace: true })
        toast(
          `Moved “${originalTitle}” to ${target.name}${addedLabels.length ? `, and added ${addedLabels.join(', ')} there` : ''}.`,
          {
            durationMs: 10_000,
            action: {
              label: 'Undo',
              onClick: () => {
                void undoMoveGoal(fromManagerId, res.undoToken)
                  .then(async (undone) => {
                    await Promise.allSettled([
                      queryClient.invalidateQueries({ queryKey: goalQueryKeys.list(fromManagerId) }),
                      queryClient.invalidateQueries({ queryKey: goalQueryKeys.list(res.targetManagerId) }),
                      queryClient.invalidateQueries({ queryKey: managerKeys.list }),
                      queryClient.invalidateQueries({ queryKey: managerKeys.messages(fromManagerId) }),
                    ])
                    void navigate(goalPath(undone.managerId, undone.goal.id || originalGoalId), { replace: true })
                    toast('Undone.')
                  })
                  .catch((error: unknown) => toast(errorText(error), { tone: 'danger' }))
              },
            },
          },
        )
      },
      onError: (error) => toast(errorText(error), { tone: 'danger' }),
    })
  }
  const startMoveToWorkspace = (target: ManagerSummary) => {
    const missing = missingProjectsForGoal(goal, tasks, target)
    if (missing.length > 0) setMoveWsTarget({ workspace: target, missing })
    else runMoveToWorkspace(target)
  }
  const doMoveTask = (targetGoalId: string) => {
    if (!openTask || !taskRun) return
    const targetTitle = otherActiveGoals.find((g) => g.id === targetGoalId)?.title ?? 'another goal'
    moveTask.mutate(
      { targetGoalId, projectId: openTask.projectId, runId: taskRun },
      {
        onSuccess: () => {
          toast(`Moved to “${targetTitle}”.`)
          void navigate(goalTaskPath(manager.id, targetGoalId, openTask.projectId, taskRun, branchView(taskViewParam) ? taskViewParam as GoalBranchPage : undefined), { replace: true })
        },
        onError: (error) => toast(errorText(error), { tone: 'danger' }),
      },
    )
  }
  const moveBranch = (task: GoalTask, targetGoalId: string) => {
    if (openTask && task.projectId === openTask.projectId && task.runId === taskRun) {
      doMoveTask(targetGoalId)
      return
    }
    const targetTitle = otherActiveGoals.find((g) => g.id === targetGoalId)?.title ?? 'another goal'
    moveTask.mutate(
      { targetGoalId, projectId: task.projectId, runId: task.runId },
      {
        // Undo links it back here; its chip says "Moved to …" until then (R7).
        onSuccess: () => toast(`Moved to “${targetTitle}”.`, {
          durationMs: 8_000,
          action: { label: 'Undo', onClick: () => moveTask.mutate({ targetGoalId: goalId, projectId: task.projectId, runId: task.runId }, { onError: (error) => toast(errorText(error), { tone: 'danger' }) }) },
        }),
        onError: (error) => toast(errorText(error), { tone: 'danger' }),
      },
    )
  }
  // A branch's "Go to the message": the chat scrolls to the message that started it and rings it.
  const goToMessage = (messageId: string) => {
    if (phone) {
      void navigate(`${goalHref}${chatMessageHash(messageId)}`)
      return
    }
    setChatCollapsed(false)
    const hash = chatMessageHash(messageId)
    if (location.hash === hash) seekChatMessage(messageId)
    else void navigate(`${location.pathname}${location.search}${hash}`, { replace: true, state: location.state })
  }
  // A Sessions tab "Ask" action: jump to the goal's chat with the session referenced in the composer.
  const askAboutSession = (session: AskedSession) => {
    const token = `[[task:${session.projectId}/${session.runId}]]`
    const { value, onValueChange } = chat.composer
    const next = value.includes(token)
      ? value
      : value.trim()
        ? `${value.trimEnd()} ${token} `
        : `${token} `
    quoteCaret.current = { key: chat.key, caret: next.length }
    onValueChange(next)
    chat.hold.back()
    if (phone) {
      void navigate(goalHref)
    } else {
      setChatCollapsed(false)
      composer.current?.focusAt(next.length)
    }
  }
  branchActions.current = { moveBranch, goToMessage, askAboutSession }
  const openList = (next: GoalList) => {
    if (phone) {
      setPhoneList(next, chatAnchor)
      return
    }
    rememberTranscript()
    setList(next)
    // Leave the task route or chat anchor so the list can take the main column.
    if (openTask || chatAnchor) void navigate(goalHref, { replace: true })
  }
  const toggleAllTasks = () => {
    if (activeList?.kind === 'tasks') closeList()
    else openList({ kind: 'tasks', filter: 'all' })
  }
  const openMerge = decisions.find(isMergeDecision)
  const mergeLinks = new Map(decisions.filter(isMergeDecision).flatMap((merge) =>
    merge.action.type === 'merge-pr' ? [[`${merge.action.projectId}#${merge.action.number}`, decisionHref(manager.id, goalId, merge.id)] as const] : []))
  // The list's copy has no tasks or PR states: no open-branches warning until the detail lands.
  const completionOpenBranches = !detailLoading && replying && isGoalCompletion(replying) && goal.kind !== 'ongoing'
    ? openGoalBranches(tasks, taskView.prStatuses)
    : []
  const sendToGoal = async (text: string, answering?: Decision, askId?: string, attachments: AttachmentEntry[] = [], existingClientId?: string) => {
    const threadKey = goalThreadKey(manager.id, goalId)
    const optimistic = askId === undefined
    let clientId: string | undefined
    if (optimistic) {
      clientId = beginOutboxSend(threadKey, {
        text,
        attachments: optimisticAttachmentsOf(attachments),
        ...(existingClientId ? { clientId: existingClientId } : {}),
        retry: () => sendToGoal(text, answering, askId, attachments, clientId),
      })
    }
    // Your own words on a merge send it back, with this note (prototype `respondFree`).
    try {
      const sent = await send.mutateAsync({ text, ...(askId ? { askId } : {}), ...(clientId ? { idempotencyKey: clientId } : {}), ...(attachments.length > 0 ? { images: attachments } : {}) })
      if (clientId) reconcileOutboxMessage(threadKey, clientId)
      // A handoff answered in your own words is a "Not now" too (prototype `respondFree` `handoff`).
      if (answering && (isMergeDecision(answering) || isHandoffDecision(answering))) await decide(answering.id, 'reject').catch((error: unknown) => toast(errorText(error), { tone: 'danger' }))
      return sent
    } catch (error) {
      if (error instanceof ApiError && error.status === 409 && error.message === 'manager inactive') {
        setRefused(true)
        const inactiveError = new Error(`Not sent: ${manager.name} is paused. Resume it to get an answer.`)
        if (clientId) markOutboxFailed(threadKey, clientId, inactiveError.message)
        throw inactiveError
      }
      if (clientId) markOutboxFailed(threadKey, clientId, errorText(error))
      throw error
    }
  }
  // A question goes back where it was asked, by its ask id: the goal's chat, or the workspace chat.
  const answerAsk = async (question: Extract<ManagerMessage, { kind: 'assistant' }>, text: string, attachments: AttachmentEntry[] = []) => {
    const images = attachments.length > 0 ? attachments : undefined
    const result = goalMessages.some((message) => message.id === question.id)
      ? await sendToGoal(text, undefined, question.id, attachments)
      : await sendManagerMessage(manager.id, text, images, question.id)
    if (phone) refreshPhoneQuestions(queryClient, manager.id)
    return result
  }
  const openGoalSettings = (section?: 'memory') => {
    const to = section === 'memory' ? goalMemoryPath(manager.id, goalId) : goalSettingsHref(manager.id, goalId)
    if (!phone) {
      void navigate(to)
      return
    }
    void navigate(to, { state: {
      ...locationState, phoneGoalList: null, phoneBranchesFrom: false, settingsFromBranches: true,
    } })
  }
  const closeGoalSettings = () => {
    if (phone && locationState?.settingsFromBranches) void navigate(-1)
    else void navigate(goalHref, { replace: true })
  }
  // In the task header's breadcrumb the goal's menu is a ▾ beside its name, not a second ⋯.
  const goalMenu = (crumb: boolean) => (
    <>
      <DropdownMenu open={moreOpen} onOpenChange={setMoreOpen}>
        <DropdownMenuTrigger asChild>
          <Button ref={moreButton} type="button" variant="ghost" size="icon-sm" aria-label="More for this goal" title="More for this goal" data-slot="goal-more-menu" className={crumb ? 'size-5 text-muted-foreground [&_svg]:size-3' : undefined}>
            {crumb ? <ChevronDownIcon aria-hidden="true" /> : <MoreHorizontalIcon aria-hidden="true" />}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align={crumb ? 'start' : 'end'} className="w-56" data-slot="goal-more-content"
          onCloseAutoFocus={(event) => {
            // Goal color opens once the menu has handed focus back, or that hand-back closes it.
            if (!colorAfterMenu.current) return
            colorAfterMenu.current = false
            event.preventDefault()
            setColorOpen(true)
          }}>
          <DropdownMenuItem
            data-slot="goal-rename"
            onSelect={() => {
              setRenameValue(goal.title)
              setRenameOpen(true)
            }}
          >
            <PencilIcon aria-hidden="true" />
            Rename
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => openGoalSettings('memory')}>
            <BrainIcon aria-hidden="true" />
            Goal memory
          </DropdownMenuItem>
          {!done && goalRoutines.canAddProjectRoutine ? (
            <DropdownMenuItem data-slot="goal-menu-add-routine" onSelect={() => void navigate(newRoutinePath(manager.id, goalId))}>
              <RepeatIcon aria-hidden="true" />
              Add routine
            </DropdownMenuItem>
          ) : null}
          {!done && (goalRoutines.unlinked.length > 0 || outsideProjects.length > 0) ? (
            <DropdownMenuItem data-slot="goal-menu-attach-routine" onSelect={() => {
              const next = new URLSearchParams(location.search)
              next.set(ATTACH_ROUTINE_PARAM, 'existing')
              void navigate({ pathname: location.pathname, search: `?${next}` }, { state: location.state })
            }}>
              <RepeatIcon aria-hidden="true" />
              Add an existing routine…
            </DropdownMenuItem>
          ) : null}
          {routineJump ? (
            <DropdownMenuItem data-slot="goal-menu-color" onSelect={() => { colorAfterMenu.current = true }}>
              <PaletteIcon aria-hidden="true" />
              Goal color
            </DropdownMenuItem>
          ) : null}
          {canMarkDone ? (
            <DropdownMenuItem
              data-slot="goal-menu-mark-done"
              disabled={markDone.isPending}
              onSelect={() => {
                const open = openGoalBranches(tasks, taskView.prStatuses)
                doMarkDone(open.length ? open : undefined)
              }}
            >
              <CheckIcon aria-hidden="true" />
              Mark goal as done
            </DropdownMenuItem>
          ) : null}
          {!done && otherActiveGoals.length > 0 ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuSub>
                <DropdownMenuSubTrigger data-slot="goal-merge-select">Merge into</DropdownMenuSubTrigger>
                <DropdownMenuSubContent aria-label="Merge into another goal" className="max-w-[260px]">
                  {otherActiveGoals.map((other) => (
                    <DropdownMenuItem
                      key={other.id}
                      data-slot={`goal-merge-${other.id}`}
                      onSelect={() => {
                        setMoreOpen(false)
                        setMergeTarget(other)
                      }}
                    >
                      <span className="truncate">{other.title}</span>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            </>
          ) : null}
          {otherWorkspaces.length > 0 ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuSub>
                <DropdownMenuSubTrigger data-slot="goal-move-workspace-select">Move to workspace</DropdownMenuSubTrigger>
                <DropdownMenuSubContent aria-label="Move to another workspace" className="max-w-[260px]">
                  {otherWorkspaces.map((ws) => (
                    <DropdownMenuItem
                      key={ws.id}
                      data-slot={`goal-move-workspace-${ws.id}`}
                      onSelect={() => {
                        setMoreOpen(false)
                        startMoveToWorkspace(ws)
                      }}
                    >
                      <span className="truncate">{ws.name}{ws.closed || ws.inactive ? ' (closed)' : ''}</span>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>

    </>
  )

  const goalSettings = (
    <>
      {/* Goal settings anchors open the popover or sheet. The memory editor has its own URL. */}
      <GoalSettingsPopover
        workspace={manager}
        goalId={goalId}
        open={(settingsOpen || settingsInPlace) && !memoryOpen}
        onOpenChange={(next) => {
          // The ⚙ opens the popover where it is: an open branch stays open (item-f9f4b6).
          setSettingsInPlace(next)
          if (!next && settingsOpen) closeGoalSettings()
        }}
        trigger={phone ? undefined : (
          <Button type="button" variant="ghost" size="icon-sm" aria-label="Goal settings" title="Goal settings" data-slot="goal-settings">
            <SettingsIcon aria-hidden="true" />
          </Button>
        )}
      />
      {memoryOpen ? (
        <GoalMemoryDialog
          manager={manager}
          goal={goal}
          sharedMemoryHref={workspaceMemoryPath(manager.id)}
          onClose={closeGoalSettings}
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            moreButton.current?.focus()
          }}
        />
      ) : null}
    </>
  )
  const chatToggle = (
    <IconTooltip label={chatCollapsed ? 'Show the goal chat' : 'Hide the goal chat'}>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-pressed={!chatCollapsed}
        aria-label={chatCollapsed ? 'Show the goal chat' : 'Hide the goal chat'}
        data-slot="goal-chat-toggle"
        onClick={() => setChatCollapsed(!chatCollapsed)}
      >
        {chatCollapsed ? <PanelLeftOpenIcon aria-hidden="true" /> : <PanelLeftCloseIcon aria-hidden="true" />}
      </Button>
    </IconTooltip>
  )
  const panelToggle = (
    <IconTooltip label={`${showPanel ? 'Hide' : 'Show'} the branches`}>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-pressed={showPanel}
        aria-controls="goal-panel"
        aria-label={`${showPanel ? 'Hide' : 'Show'} this goal’s branches`}
        data-slot="goal-panel-toggle"
        onClick={() => setPanel(!showPanel)}
      >
        {showPanel ? <PanelRightCloseIcon aria-hidden="true" /> : <PanelRightOpenIcon aria-hidden="true" />}
      </Button>
    </IconTooltip>
  )
  // The phone's Branches is a bottom-bar tab while a goal is open (item-0f5839), not a header button.
  const actions = phone ? undefined : (
    <>
      {paused ? (
        // Prototype `header()`: a paused workspace shows "Paused · Resume" in the title row.
        <Button variant="outline" size="sm" className="rounded-full" data-slot="goal-manager-paused" title={`${manager.name} is inactive: nothing answers here until you resume it`} onClick={() => void activity.reactivate(manager)}>
          Paused · Resume
        </Button>
      ) : null}
      {done ? (
        <span data-slot="goal-done-pill" className="rounded-full bg-muted px-2.5 py-0.5 text-meta text-muted-foreground">
          Done{goal.doneAt ? ` ${new Date(goal.doneAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}` : ''}
        </span>
      ) : null}
      {/* One header for the goal view: an open branch is a sub-view under it (item-879fef). */}
      {openTask ? chatToggle : null}
      {goalMenu(false)}
      {goalSettings}
      {panelToggle}
    </>
  )
  const panelContents = (
    <GoalPanel
      tasks={tasks}
      allOpen={activeList?.kind === 'tasks'}
      onToggleAll={toggleAllTasks}
      routines={<GoalRoutines manager={manager} goalId={goalId} goal={goal} />}
      // While the detail loads its tasks are unknown: a skeleton, not "No branches yet".
      branches={detailLoading ? <GoalBranchesSkeleton /> : (
        <GoalBranchList
          tasks={tasks}
          workspaceId={manager.id}
          goalId={goalId}
          prStatuses={taskView.prStatuses}
          open={openTask ? `${openTask.projectId}/${taskRun}` : undefined}
          otherGoals={otherActiveGoals}
          onMove={moveBranch}
          onClosed={() => void navigate(goalHref)}
          onGoToMessage={goToMessage}
        />
      )}
      className={phone ? 'min-h-0 min-w-0 flex-1' : 'w-80 shrink-0 border-l border-border'}
    />
  )

  // Plain text: the title is not a way anywhere (item-879fef). A list or a branch has its own close.
  const titleLink = (
    <span data-slot="goal-title" className={phone ? 'line-clamp-2 whitespace-normal' : 'block truncate'}>{goal.title}</span>
  )
  // Desktop: the goal's header spans the page, built like the task header (crumb line over the title).
  const desktopHeader = phone ? null : (
    <header data-slot="goal-header" data-tauri-drag-region="" className="relative z-20 shrink-0 border-b border-border bg-background px-6 py-2">
      <div className="flex min-h-[30px] min-w-0 items-center gap-2.5">
        <span className="flex min-w-0 flex-1 flex-col">
          <span data-slot="goal-header-crumb" className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
            <GoalColorPicker managerId={manager.id} goalId={goalId} kind={goal.kind} color={goal.color} className="size-3.5" tone="text-muted-foreground" routine={routineJump} {...(routineJump ? { open: colorOpen, onOpenChange: setColorOpen } : {})} />
            <span className="truncate">{manager.name}</span>
          </span>
          <h1 className="min-w-0 truncate text-lead font-semibold">{titleLink}</h1>
        </span>
        <div data-slot="new-view-header-actions" className="flex shrink-0 items-center gap-1">{actions}</div>
      </div>
    </header>
  )

  return (
    <NewViewPage
      // Phone (prototype phone goal header): "‹ Goals" back to the workspace list, the title on up to two
      // lines, its kind underneath instead of a leading icon.
      title={titleLink}
      subtitle={phone ? (
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <span className="inline-flex items-center gap-1">
            <GoalColorPicker managerId={manager.id} goalId={goalId} kind={goal.kind} color={goal.color} className="size-3" routine={routineJump} {...(routineJump ? { open: colorOpen, onOpenChange: setColorOpen } : {})} />
            {goal.kind === 'ongoing' ? 'Recurring' : 'One-off'}
          </span>
          {goalWorking ? (
            <span data-slot="goal-phone-working" className="inline-flex items-center gap-1 text-violet">
              <span aria-hidden="true" className="text-muted-foreground">·</span>
              <TaskStateDot state="in_progress" decorative />
              <span>Working</span>
            </span>
          ) : null}
        </span>
      ) : undefined}
      // The phone names the goal's workspace by its manager's avatar (item-61b560); desktop has the sidebar.
      leading={phone ? <ManagerAvatar avatar={manager.avatar} mascot={manager.mascot} className="size-6" sizes="24px" /> : <GoalColorPicker managerId={manager.id} goalId={goalId} kind={goal.kind} color={goal.color} className="size-4" tone="text-muted-foreground" routine={routineJump} {...(routineJump ? { open: colorOpen, onOpenChange: setColorOpen } : {})} />}
      actions={actions}
      back={back}
      slot="new-view-goal-page"
      fill
      hideHeader={Boolean(phone && openTask) || !phone}
    >
      <ChatOriginContext.Provider value={origin}>
      <RoutineMarksProvider routines={goalRoutines.routines} goalId={goalId} onFocus={phone ? () => setPanel(false) : undefined}>
      <ManagerProjectsContext.Provider value={connected}>
      <PrTitlesContext.Provider value={prTitles}>
      <BranchChipsContext.Provider value={branchChipValue}>
      <GoalScopeContext.Provider value={scope}>
      <GoalTaskListOriginContext.Provider value={taskListLinkState}>
      <GoalPrStatusesContext.Provider value={taskView.prStatuses}>
      {/* The rail's PR chips read conflicts and the status card from here, as the tasks list's do. */}
      <ReferenceStatusProvider requests={taskView.tasks.flatMap((task) => (task.prNumber !== undefined ? [{ projectId: task.projectId, kind: 'PR' as const, number: task.prNumber }] : []))}>
      <div ref={goalLayout} data-slot="goal-page" className="relative isolate flex min-h-0 min-w-0 flex-1 flex-col overflow-clip" onClickCapture={rememberListScroll} onScrollCapture={rememberListScroll}>
        {/* The goal's one header spans the whole page: chat, open branch and branch list (item-11383d). */}
        {desktopHeader}
        <div data-slot="goal-body" className="flex min-h-0 min-w-0 flex-1">
        <div data-slot="goal-main" className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div data-slot="goal-columns" className="flex min-h-0 min-w-0 flex-1">
        <div
          data-slot="goal-chat-side"
          className={cn(
            'min-h-0 min-w-0 flex-col',
            !openTask ? 'flex flex-1' : phone || chatCollapsed ? 'hidden' : 'flex w-[clamp(320px,36%,560px)] shrink-0 border-r border-border',
          )}
        >
            {retainedList ? (
              <div hidden={Boolean(openTask)} className="flex min-h-0 flex-1 flex-col">
                <AllTasksView tasks={tasks} initialFilter={retainedList.filter} mergeLinks={mergeLinks} onClose={closeList} allGoalsTo={allGoalsHref(manager.id, goalId)} />
              </div>
            ) : null}
            {/* The chat keeps a readable strip under any card: a sliver would show half a line of the card above. */}
            <div hidden={!chatVisible} data-slot="goal-chat-column" className="flex min-h-28 min-w-0 flex-1 flex-col">
              {chatVisible && !done ? <ReplySelection key={chat.key} scope={{ within: transcript }} {...replyQuotes} /> : null}
              {chatVisible && !done && !inQuestionStack ? <GoalAttentionBar workspaceId={manager.id} goalId={goalId} openingId={openingId} /> : null}
              <GoalChat box={transcript} routines={goalRoutines.routines} pastRoutines={goalRoutines.past} activity={activityFeeds} visible={chatVisible} scrollPosition={scrollPosition} jumpToEnd={toChatEnd ? location.key : undefined} manager={manager} goal={goal} messages={goalMessages} loading={messages.isPending} decisions={decisions} merges={merges} decide={decide} tasks={tasks} settingsHref={goalSettingsHref(manager.id, goalId, 'merges')} inReplyBox={!done && !held ? replying?.id : undefined} held={!done && held} skipped={skippedIds} managerWorking={managerWorkingOnGoal} runningTaskCount={runningTaskCount} tasksLoading={detailLoading} paused={paused} sending={send.isPending} onSendStarter={(prompt) => { void sendToGoal(prompt).catch((error: unknown) => toast(errorText(error), { tone: 'danger' })) }} />
            </div>
            {openMerge && compact ? (
              <div className="mx-auto w-full min-w-0 max-w-[860px] px-3 pt-2 md:px-6">
                <MergeWaitsNote merge={openMerge} task={taskOfMerge(tasks, openMerge)} href={decisionHref(manager.id, goalId, openMerge.id)} />
              </div>
            ) : null}
            {/* An open task has its own composer. A card takes what the chat leaves and scrolls inside (item-937413). */}
            <div data-slot="goal-composer" className="mx-auto flex min-h-0 min-w-0 w-full max-w-[860px] flex-col px-3 pb-3 md:px-6">
              <GoalHandoffs goal={goal} />
              {!done && !held ? <SkippedCardsLink rows={skippedRows(manager.id, skipView.skipped)} onReopen={reopenSkipped} className="mb-1 self-start" /> : null}
              {chatVisible && goalWorking && !replyLineOccupied ? (
                <GoalWorkingLine
                  managerWorking={managerWorkingOnGoal}
                  managerFollowUp={managerFollowUp}
                  hasAssistantReply={hasAssistantReply}
                  activeTasks={activeTasks}
                  taskRoutines={taskRoutines}
                  queuedTasks={queuedTasks}
                  workspaceId={manager.id}
                  goalId={goalId}
                  feeds={activityFeeds}
                />
              ) : null}
              {!done && openingId !== undefined ? (
                <OpeningQuestion key={openingId} onRetry={retryOpening} className="mb-1" />
              ) : !done && replying && !held ? (
                <GoalReplyLine
                  // One mount across a card's revisions: the same review, at the same scroll (item-cefad9).
                  // One mount for a queue of merges too, so the composer keeps its focus and words.
                  key={replyingMerge ? MERGE_CHAT_DRAFT : replyingCardId}
                  draftKey={replyingDraftKey}
                  replyDraftKey={mergeReplyKey}
                  decision={replying}
                  {...(inQuestionStack ? { position: 1, total: 1, movable: false } : settled ? { ...pager, position: Math.max(1, pager.position - 1) } : pager)}
                  onPrev={inQuestionStack ? undefined : cursor.prev}
                  onNext={inQuestionStack ? undefined : cursor.next}
                  onJump={inQuestionStack ? undefined : cursor.goTo}
                  stack={inQuestionStack ? undefined : stackEntries(shown)}
                  onChat={(text, attachments) => sendToGoal(text, undefined, undefined, attachments)}
                  tasks={tasks}
                  ownerId={manager.id}
                  onDecide={decide}
                  onAnswerSplit={async (...args) => {
                    const result = await answerSplit(...args)
                    if (phone) refreshPhoneQuestions(queryClient, manager.id)
                    return result
                  }}
                  onAnswerAsk={answerAsk}
                  onSkipAsk={(decision) => skipDecision(decision)}
                  dismissKey={replying.kind === 'assistant' && replying.ask && replying.askAnswer === undefined && !replying.askClosed
                    ? questionKey({ kind: 'manager', managerId: manager.id, messageId: replying.id,
                      ...(goalMessages.some((message) => message.id === replying.id) ? { goalId } : {}) })
                    : undefined}
                  onSend={(text, attachments) => sendToGoal(text, replying, undefined, attachments)}
                  {...(isGoalCompletion(replying) ? {
                    completion: {
                      openBranches: completionOpenBranches,
                      // Open branches come from the tasks and PRs the detail carries: no answer before it lands.
                      busy: completion.isPending || markDone.isPending || detailLoading,
                      loading: detailLoading,
                      decide: async (input: DecideGoalCompletionInput) => {
                        await completion.mutateAsync({ actionId: replying.id, input })
                        if (phone) refreshPhoneQuestions(queryClient, manager.id)
                      },
                    },
                  } : {})}
                />
              ) : (
                <GoalReplyBox
                  key={chat.key}
                  goal={goal}
                  decisions={shown}
                  composer={chat.composer}
                  composerRef={composer}
                  held={held ? <HeldQuestionsHint count={shown.length} onOpen={hold.open} /> : null}
                  onSend={chat.track((text, attachments) => sendToGoal(text, undefined, undefined, attachments))}
                  onReopen={startReopen}
                />
              )}
              {!done && (hold.peeking || (hold.peeked && (cardHasDraft || carriedHasDraft)) || exact && (hold.held || cardHasDraft || carriedHasDraft)) ? <BackToDraft onBack={() => {
                if (carriedCardKey) carryChatDraft(carriedCardKey, chat.key)
                setBorrow(undefined)
                if (exact) void navigate(goalHref, { replace: true })
                hold.back()
              }} /> : null}
            </div>
        </div>
        {openTask ? (
              <div data-slot="goal-branch-side" className="flex min-h-0 min-w-0 flex-1 flex-col">
              <GoalTaskView
                key={`${openTask.projectId}/${taskRun}`}
                projectId={openTask.projectId}
                view={openTask.view}
                workspace={manager}
                backTo={phone ? workspaceGoalsPath(manager.id) : taskFrom ?? goalHref}
                {...(taskOrigin
                  ? { backText: taskOrigin.list.kind === 'rail' ? 'Back to Branches' : 'Back to all tasks', onBack: () => void navigate(-1) }
                  : phone ? { backText: 'Back to goals' } : taskFrom ? { backText: backLabel(taskFrom) } : {})}
                headerActions={<TaskHandOffButton projectId={openTask.projectId} runId={taskRun!} />}
                otherGoals={otherActiveGoals}
                onMoveToGoal={doMoveTask}
                moving={moveTask.isPending}
                branch={branchMode}
              />
              </div>
            ) : null}
        </div>
        </div>
        {keepPanel && !phone ? panelContents : null}
        </div>
        {phone ? (
          <Sheet open={showPanel} onOpenChange={(open) => { if (!open) setPanel(false) }}>
            <SheetContent ref={branchesSheet} side="bottom" aria-describedby={undefined} className="max-h-[85dvh] gap-0 rounded-t-2xl pb-[env(safe-area-inset-bottom)]"
              onOpenAutoFocus={(event) => {
                const href = recentTask.current
                recentTask.current = null
                if (href && branchesSheet.current && restoreTaskRow(branchesSheet.current, href)) event.preventDefault()
              }}
              onCloseAutoFocus={(event) => {
                if (!branchesButton.current || settingsOpen || openTask) return
                event.preventDefault()
                branchesButton.current.focus({ preventScroll: true })
              }}>
              <SheetHeader>
                <SheetTitle>Branches</SheetTitle>
                <div className="flex flex-wrap items-center gap-1">
                  {goalMenu(false)}
                  <Button type="button" size="icon-sm" variant="ghost" aria-label="Goal settings" onClick={() => openGoalSettings()}>
                    <SettingsIcon aria-hidden="true" />
                  </Button>
                </div>
              </SheetHeader>
              {panelContents}
            </SheetContent>
          </Sheet>
        ) : null}
      </div>
      </ReferenceStatusProvider>
      </GoalPrStatusesContext.Provider>
      </GoalTaskListOriginContext.Provider>
      </GoalScopeContext.Provider>
      </BranchChipsContext.Provider>
      </PrTitlesContext.Provider>
      </ManagerProjectsContext.Provider>
      </RoutineMarksProvider>
      </ChatOriginContext.Provider>
      {phone ? goalSettings : null}
      <GoalAttachExisting manager={manager} goalId={goalId} goalTitle={goal.title} />
      <GoalRoutineSidecard manager={manager} />
      <Dialog open={renameOpen} onOpenChange={setRenameOpen}>
        <DialogContent data-slot="goal-rename-dialog" className="max-w-md">
          <DialogHeader>
            <DialogTitle>Rename goal</DialogTitle>
            <DialogDescription>Give this goal a clearer name. Its tasks, routines and chat stay as they are.</DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(event) => {
              event.preventDefault()
              doRename()
            }}
            className="flex flex-col gap-4"
          >
            <Input
              autoFocus
              value={renameValue}
              onChange={(event) => setRenameValue(event.target.value)}
              aria-label="Goal name"
              data-slot="goal-rename-input"
              maxLength={120}
            />
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => setRenameOpen(false)}>Cancel</Button>
              <Button type="submit" disabled={!renameValue.trim() || updateGoal.isPending} data-slot="goal-rename-save">
                {updateGoal.isPending ? 'Saving…' : 'Save'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <Dialog open={mergeTarget !== null} onOpenChange={(next) => { if (!next) setMergeTarget(null) }}>
        <DialogContent data-slot="goal-merge-dialog" className="max-w-md">
          <DialogHeader>
            <DialogTitle>Merge “{goal.title}” into “{mergeTarget?.title}”?</DialogTitle>
            <DialogDescription>
              Its {tasks.length} {tasks.length === 1 ? 'task moves' : 'tasks move'} to “{mergeTarget?.title}”, along with its routines. Its chat stays readable under Done.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setMergeTarget(null)}>Cancel</Button>
            <Button type="button" disabled={mergeGoal.isPending} onClick={doMerge} data-slot="goal-merge-confirm">
              {mergeGoal.isPending ? 'Merging…' : 'Merge'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={moveWsTarget !== null} onOpenChange={(next) => { if (!next && !moveToWorkspace.isPending) setMoveWsTarget(null) }}>
        <DialogContent data-slot="goal-move-workspace-dialog" className="max-w-md">
          {moveWsTarget ? (() => {
            const labels = formatProjects(moveWsTarget.missing)
            const joined = labels.length <= 2 ? labels.join(' and ') : `${labels.slice(0, -1).join(', ')} and ${labels.at(-1)}`
            const readOnly = isWorkspaceReadOnly(moveWsTarget.workspace)
            return (
              <>
                <DialogHeader>
                  <DialogTitle>Move to {moveWsTarget.workspace.name}?</DialogTitle>
                  <DialogDescription data-slot="goal-move-workspace-description">
                    {joined} {labels.length === 1 ? 'isn’t' : 'aren’t'} in {moveWsTarget.workspace.name} yet; moving “{goal.title}” adds {labels.length === 1 ? 'it' : 'them'} there{readOnly ? ' (read-only)' : ''}, so its tasks keep working.
                  </DialogDescription>
                </DialogHeader>
                <DialogFooter>
                  <Button type="button" variant="ghost" disabled={moveToWorkspace.isPending} onClick={() => setMoveWsTarget(null)}>
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    disabled={moveToWorkspace.isPending}
                    onClick={() => runMoveToWorkspace(moveWsTarget.workspace)}
                    data-slot="goal-move-workspace-confirm"
                  >
                    {moveToWorkspace.isPending ? 'Moving…' : `Move and add ${labels.join(', ')}`}
                  </Button>
                </DialogFooter>
              </>
            )
          })() : null}
        </DialogContent>
      </Dialog>
      {activity.dialog}
    </NewViewPage>
  )
}
