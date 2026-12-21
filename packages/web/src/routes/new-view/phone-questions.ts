import type { QueryClient } from '@tanstack/react-query'
import { isReviewPreview, parseQuestionKey, questionKey, type AttentionItem, type GoalSummary, type GoalTaskEntry, type ManagerSummary, type QuestionItem } from '@open-mercato/cezar-api-client'

import { attentionKeys, useAttention } from '@/api/attention'
import { goalQueryKeys, useGoals } from '@/api/goals'
import { questionKeys, usePendingDismissals, useQuestions, visibleOpen } from '@/api/questions'

import { branchesNeedingYou } from './goal-branch-needs'
import { goalDecisionPath, goalTaskPath, newViewTaskPath, workspaceDecisionPath } from './paths'

export interface PhoneQuestion {
  id: string
  href: string
  goalId?: string
  keepsReceipt?: boolean
}

/** The inbox has already folded task relays. Keep the goal's exact decision route when it owns
 * that copy (in particular, a review with drafts), and keep the task route for ordinary task asks. */
export function phoneQuestions(
  workspace: Pick<ManagerSummary, 'id' | 'closed' | 'inactive' | 'followedTasks'>,
  goals: readonly GoalSummary[],
  attention: readonly AttentionItem[],
  open: readonly QuestionItem[] | undefined,
  closed: readonly QuestionItem[] = [],
  hidden: ReadonlySet<string> = new Set(),
): PhoneQuestion[] {
  if (workspace.closed || workspace.inactive) return []
  const byGoalId = new Map(goals.map((goal) => [goal.id, goal]))
  const hasOpenGoal = (id: string) => byGoalId.has(id) && byGoalId.get(id)?.status !== 'done'
  const projections = new Map<string, string>()
  const tasks = new Map<string, string>()
  for (const goal of goals) {
    for (const id of goal.attention?.openCards?.messageIds ?? goal.attention?.decisions.map((card) => card.messageId) ?? []) {
      const earlier = projections.get(id)
      if (!earlier || byGoalId.get(earlier)?.status === 'done') projections.set(id, goal.id)
    }
    if (goal.status === 'done') continue
    for (const task of [...goal.taskRefs, ...(goal.attention?.tasks ?? [])]) {
      const key = `${task.projectId}/${task.runId}`
      if (!tasks.has(key)) tasks.set(key, goal.id)
    }
  }

  const byKey = new Map(attention.map((item) => [item.questionKey ?? item.key, item]))
  const unavailableQuestion = (key: string) => {
    const reason = byKey.get(key)?.settled?.why
    // Older is a triage category. It leaves the original question open for an answer.
    return hidden.has(`question:${key}`) || (reason !== undefined && reason !== 'quiet')
  }
  const askedAt = new Map(open?.map((item) => [item.key, item.askedAt]))
  const closedKeys = new Set(closed.flatMap((item) => [item.key, ...(item.linked ? [item.linked.key] : [])]))
  const cards = new Map<string, PhoneQuestion>()
  const decision = (key: string, messageId: string, goalId: string | undefined, keepsReceipt = false) => {
    if (goalId && !hasOpenGoal(goalId)) return
    const href = goalId ? goalDecisionPath(workspace.id, goalId, messageId) : workspaceDecisionPath(workspace.id, messageId)
    cards.set(key, { id: key, href, ...(goalId ? { goalId } : {}), ...(keepsReceipt ? { keepsReceipt } : {}) })
  }
  const taskQuestion = (key: string, projectId: string, runId: string, requestId: string, keepsReceipt = false) => {
    const task = `${projectId}/${runId}`
    const goalId = tasks.get(task)
    if (!goalId && !workspace.followedTasks.includes(task)) return
    const path = goalId ? goalTaskPath(workspace.id, goalId, projectId, runId) : newViewTaskPath(projectId, runId)
    cards.set(key, {
      id: key, href: `${path}#ask-${encodeURIComponent(requestId)}`,
      ...(goalId ? { goalId } : {}), ...(keepsReceipt ? { keepsReceipt } : {}),
    })
  }

  for (const [messageId, goalId] of projections) {
    const direct = byGoalId.get(goalId)?.attention?.decisions.find((card) => card.messageId === messageId)
    if (direct?.kind !== 'approval') continue
    const key = `approval:${workspace.id}:${messageId}`
    if (!hidden.has(key) && !byKey.get(key)?.settled) decision(key, messageId, goalId)
  }
  for (const item of attention) {
    if (item.settled || hidden.has(item.key) || item.managerId !== workspace.id || item.kind !== 'approval' || !item.actionId) continue
    decision(item.key, item.actionId, projections.get(item.actionId) ?? item.goalId)
  }
  if (open !== undefined) {
    for (const item of open) {
      if (item.closed || item.stale || unavailableQuestion(item.key) || (item.linked && unavailableQuestion(item.linked.key))) continue
      const source = parseQuestionKey(item.key)
      const keepsReceipt = isReviewPreview(item.preview)
      const relay = item.linked && parseQuestionKey(item.linked.key)
      if (source?.kind === 'manager' && source.managerId === workspace.id) {
        // When the original is live the inbox emits the paired task item instead.
        if (item.about?.some((ref) => 'task' in ref && ref.ask)) continue
        const goalId = source.goalId ?? projections.get(source.messageId) ?? (keepsReceipt ? undefined : byKey.get(item.key)?.goalId)
        decision(item.key, source.messageId, goalId, keepsReceipt)
      } else if (source?.kind === 'task') {
        const goalId = relay?.kind === 'manager' && relay.managerId === workspace.id ? projections.get(relay.messageId) : undefined
        if (goalId && hasOpenGoal(goalId) && relay?.kind === 'manager') decision(item.key, relay.messageId, goalId, keepsReceipt)
        else taskQuestion(item.key, source.projectId, source.runId, source.requestId, keepsReceipt)
      }
    }
  } else {
    // Older or transiently unavailable inbox reads still have exact attention targets.
    for (const item of attention) {
      if (item.kind !== 'question' || !item.questionKey || closedKeys.has(item.questionKey) || unavailableQuestion(item.questionKey)) continue
      const source = parseQuestionKey(item.questionKey)
      if (source?.kind === 'manager' && source.managerId === workspace.id) {
        decision(item.questionKey, source.messageId, source.goalId ?? projections.get(source.messageId) ?? item.goalId, true)
      } else if (source?.kind === 'task') taskQuestion(item.questionKey, source.projectId, source.runId, source.requestId, true)
    }
    for (const [messageId, goalId] of projections) {
      const goal = byGoalId.get(goalId)
      const direct = goal?.attention?.decisions.find((card) => card.messageId === messageId)
      if (!direct || direct.kind !== 'question') continue
      // A goal chat's card is keyed with its goal (item-cfec0d); the workspace spelling is an older server's.
      const keys = [questionKey({ kind: 'manager', managerId: workspace.id, messageId, goalId }), questionKey({ kind: 'manager', managerId: workspace.id, messageId })]
      if (keys.some((key) => cards.has(key) || closedKeys.has(key) || unavailableQuestion(key))) continue
      decision(keys[byKey.has(keys[0]!) ? 0 : 1]!, messageId, goalId, true)
    }
  }

  return [...cards.values()].sort((a, b) => {
    const sinceA = askedAt.get(a.id) ?? byKey.get(a.id)?.since ?? ''
    const sinceB = askedAt.get(b.id) ?? byKey.get(b.id)?.since ?? ''
    return sinceA.localeCompare(sinceB) || a.id.localeCompare(b.id)
  })
}

const RECENT_MS = 14 * 24 * 60 * 60 * 1000

/** `tasks` is the goal list's `checklistTasks` (each goal's tasks); `needYou` counts its branches waiting on the user. */
export function phoneGoals(
  goals: readonly GoalSummary[],
  cards: readonly PhoneQuestion[],
  now = Date.now(),
  all = false,
  tasks: Readonly<Record<string, readonly GoalTaskEntry[]>> = {},
) {
  const withQuestions = new Set(cards.map((card) => card.goalId))
  return goals.flatMap((goal) => {
    if (goal.status === 'done') return []
    const needYou = branchesNeedingYou(tasks[goal.id] ?? []).length
    // Running or waiting tasks keep a goal listed; the row's shimmer reads goalIsWorking instead.
    const busy = goal.activeTaskCount > 0 || goal.waitingTaskCount > 0
    const hasQuestion = withQuestions.has(goal.id)
    return all || hasQuestion || busy || needYou || Date.parse(goal.updatedAt) >= now - RECENT_MS
      ? [{ goal, needYou, hasQuestion }]
      : []
  }).sort((a, b) => Number(b.hasQuestion) - Number(a.hasQuestion)
    || b.goal.updatedAt.localeCompare(a.goal.updatedAt)).slice(0, all ? undefined : 5)
}

const NO_TASKS: Readonly<Record<string, readonly GoalTaskEntry[]>> = {}

export function usePhoneQuestions(workspace: ManagerSummary) {
  const goals = useGoals(workspace.id)
  const enabled = !workspace.closed && !workspace.inactive
  const attention = useAttention(enabled)
  const questions = useQuestions(enabled)
  const dismissals = usePendingDismissals()
  const items = attention.data?.items ?? []
  const hidden = new Set([...(attention.data?.overrides.filter((override) => override.mode === 'dismiss'
    && (!override.until || Date.parse(override.until) > Date.now())).map((override) => override.key) ?? []),
  // Skipped cards (item-cfec0d) wait under Skipped, out of the stack.
  ...(attention.data?.skipped ?? []).map((item) => item.key)])
  const open = questions.data ? visibleOpen(questions.data, dismissals) : undefined
  return {
    goals: goals.data?.goals ?? [],
    tasks: goals.data?.checklistTasks ?? NO_TASKS,
    cards: goals.isPending || (enabled && questions.isPending && !questions.isError) ? [] : phoneQuestions(workspace, goals.data?.goals ?? [], items, open, questions.data?.closed, hidden),
    loading: goals.isPending,
    error: goals.error,
    retry: () => void goals.refetch(),
  }
}

/** After a successful answer, bring the active stack up to date without waiting for a stream frame. */
export function refreshPhoneQuestions(client: QueryClient, workspaceId: string) {
  void client.invalidateQueries({ queryKey: questionKeys.all })
  void client.invalidateQueries({ queryKey: attentionKeys.all })
  void client.invalidateQueries({ queryKey: goalQueryKeys.list(workspaceId), exact: true })
}
