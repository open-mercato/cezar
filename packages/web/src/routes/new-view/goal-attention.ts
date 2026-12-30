import { githubReviewPrRef, parseQuestionKey, questionKey, type AttentionItem, type GoalSummary } from '@open-mercato/cezar-api-client'
import { useMemo } from 'react'

import { useAttention } from '@/api/attention'
import { useReferenceStatuses, type ReferenceStatusLookup } from '@/api/queries'

import { goalDecisionPath, goalTaskPath } from './paths'

export type GoalAction = {
  kind: 'question' | 'approval' | 'failure' | 'merge'
  title: string
  href: string
  /** A goal chat card: opening it unfolds a folded phone card (item-f45f3b). */
  decisionId?: string
  questionKey?: string
}

const runKey = (projectId: string, runId: string) => JSON.stringify([projectId, runId])

export function goalActions(
  workspaceId: string,
  goal: Pick<GoalSummary, 'id' | 'status' | 'attention'>,
  items: readonly AttentionItem[],
  lookup: ReferenceStatusLookup,
): GoalAction[] {
  if (goal.status === 'done' || !goal.attention) return []
  const { tasks, decisions, pullRequests } = goal.attention
  const linked = new Map(tasks.map((task) => [runKey(task.projectId, task.runId), task]))
  const actions = new Map<string, GoalAction>()
  const addDecision = (messageId: string, kind: 'question' | 'approval', title: string, key?: string) => {
    const href = goalDecisionPath(workspaceId, goal.id, messageId)
    actions.set(href, { kind, title, href, decisionId: messageId, ...(key ? { questionKey: key } : {}) })
  }
  for (const decision of decisions) {
    const key = decision.kind === 'question' ? questionKey({ kind: 'manager', managerId: workspaceId, messageId: decision.messageId, goalId: goal.id }) : undefined
    addDecision(decision.messageId, decision.kind, decision.title, key)
  }
  for (const item of items) {
    if (item.settled) continue
    if (item.projectId && item.runId) {
      const task = linked.get(runKey(item.projectId, item.runId))
      if (!task) continue
      const href = goalTaskPath(workspaceId, goal.id, item.projectId, item.runId)
      if (item.kind === 'question' && item.questionKey && task.routineQuestionId !== null) {
        const source = parseQuestionKey(item.questionKey)
        if (source?.kind === 'task' && source.projectId === item.projectId && source.runId === item.runId &&
            (task.routineQuestionId === undefined || source.requestId === task.routineQuestionId)) {
          const questionHref = href + (task.routineQuestionId ? `#ask-${encodeURIComponent(task.routineQuestionId)}` : '#ask')
          actions.set(questionHref, { kind: 'question', title: item.title, href: questionHref, questionKey: item.questionKey })
        }
      }
      if ((task.failure === 'failed' && item.kind === 'failed') || (task.failure === 'worktree' && item.kind === 'task')) {
        actions.set(href, { kind: 'failure', title: item.title, href })
      }
      continue
    }
    if (item.managerId !== workspaceId || item.goalId !== goal.id) continue
    if (item.kind === 'approval' && item.actionId) addDecision(item.actionId, 'approval', item.title)
    if (item.kind === 'question' && item.questionKey) {
      const source = parseQuestionKey(item.questionKey)
      if (source?.kind === 'manager' && source.managerId === workspaceId) addDecision(source.messageId, 'question', item.title, item.questionKey)
    }
  }
  for (const pr of pullRequests) {
    const entry = lookup({ projectId: pr.projectId, kind: 'PR', number: pr.number })
    const verified = entry.state === 'ready' && githubReviewPrRef(entry.mergeReadyUrl)
    const filed = githubReviewPrRef(pr.url)
    if (!verified || !filed || verified.url.toLowerCase() !== filed.url.toLowerCase()) continue
    actions.set(verified.url, { kind: 'merge', title: `PR #${pr.number} ready to merge`, href: verified.url })
  }
  const rank = { question: 0, approval: 0, merge: 1, failure: 2 }
  return [...actions.values()].sort((a, b) => rank[a.kind] - rank[b.kind])
}

export function goalAttentionReason(
  actions: readonly GoalAction[],
  cards?: { questions: number; approvals: number },
): string | null {
  const prs = actions.filter((action) => action.kind === 'merge')
  const count = (kind: GoalAction['kind']) => actions.filter((action) => action.kind === kind).length
  const label = (total: number, kind: string) => total > 0 ? `${total} ${kind}${total === 1 ? '' : 's'}` : null
  return [
    prs.length === 1 ? prs[0]!.title : prs.length ? `${prs.length} PRs ready to merge` : null,
    label(cards?.questions ?? count('question'), 'question'),
    label(cards?.approvals ?? count('approval'), 'approval'),
    label(count('failure'), 'failure'),
  ].filter(Boolean).join(' · ') || null
}

export function goalSidebarAttention(attention: GoalSummary['attention'], actions: readonly GoalAction[]) {
  const cards = attention?.openCards ?? { questions: 0, approvals: 0 }
  // Routine rows waiting on the user bold the goal too, from the same rule as its checklist line (item-e188be).
  const steps = attention?.routineSteps?.length ?? 0
  const reason = goalAttentionReason(actions, cards)
  return {
    hasOpenCard: cards.questions + cards.approvals + steps > 0,
    attentionReason: steps ? [reason, `${steps} ${steps === 1 ? 'step needs' : 'steps need'} you`].filter(Boolean).join(' · ') : reason,
  }
}

const NO_GOALS: readonly GoalSummary[] = []
const NO_ATTENTION: readonly AttentionItem[] = []

export function useWorkspaceGoalActions(workspaceId: string | null, goals = NO_GOALS) {
  const items = useAttention(Boolean(workspaceId && goals.some((goal) => goal.attention))).data?.items ?? NO_ATTENTION
  const requests = useMemo(() => goals.flatMap((goal) => goal.attention?.pullRequests.map(({ projectId, number }) => ({ projectId, number, kind: 'PR' as const })) ?? []), [goals])
  const statuses = useReferenceStatuses(requests)
  return useMemo(() => {
    const actions = new Map<string, GoalAction[]>()
    if (workspaceId) for (const goal of goals) actions.set(goal.id, goalActions(workspaceId, goal, items, statuses))
    return actions
  }, [workspaceId, goals, items, statuses])
}
