import { isQuickTasksGoal, QUICK_TASKS_GOAL, type GoalSummary, type ManagerMessage } from '@open-mercato/cezar-api-client'

import { landingText } from './landing'

type Action = Extract<ManagerMessage, { kind: 'action' }>
export type GoalProposalCard = Action & { action: Extract<Action['action'], { type: 'goal-proposal' }> }

export const isGoalProposal = (message: ManagerMessage): message is GoalProposalCard =>
  message.kind === 'action' && message.action.type === 'goal-proposal'

/** What became of something you said (WORKSPACE-CHAT.md "What each message shows"). */
export type Outcome = { state: 'ask' } | { state: 'done' | 'failed'; text: string; goalId?: string; workspaceId?: string; task?: OutcomeTask }

/** The task a message started: its outcome line's Move re-files it. */
export interface OutcomeTask {
  projectId: string
  runId: string
}

/**
 * The quiet line under a user message: waiting on its proposal, what the pick did, or "Answered"
 * once the manager replied, linked to the goal it was about. Nothing while it is being read.
 */
export function outcomeOf(message: Extract<ManagerMessage, { kind: 'user' }>, messages: readonly ManagerMessage[]): Outcome | undefined {
  return outcomesOf(message, messages)[0]
}

const cardOutcome = (card: GoalProposalCard): Outcome => {
  if (card.status === 'pending' || card.status === 'running') return { state: 'ask' }
  // A goal of another workspace left unpicked links nowhere; picked, it links there.
  const goalId = card.action.resultGoalId ?? (card.status === 'rejected' && !card.action.workspaceId ? card.action.goalId : undefined)
  const workspaceId = card.action.resultGoalId ? card.action.resultWorkspaceId : undefined
  // A task the pick started in this workspace can be moved from the line, as a landed one can.
  const task = card.status === 'done' && card.action.resultGoalId && !workspaceId && card.action.projectId && card.action.runId
    ? { projectId: card.action.projectId, runId: card.action.runId }
    : undefined
  return { state: card.status === 'failed' ? 'failed' : 'done', text: card.result ?? 'Left it', ...(goalId ? { goalId, ...(workspaceId ? { workspaceId } : {}) } : {}), ...(task ? { task } : {}) }
}

/** One outcome per request: a message with two requests shows what became of each (#uc=wcj-multi). */
export function outcomesOf(message: Extract<ManagerMessage, { kind: 'user' }>, messages: readonly ManagerMessage[]): Outcome[] {
  const cards = messages
    .filter((candidate): candidate is GoalProposalCard => isGoalProposal(candidate) && candidate.action.sourceMessageId === message.id)
    .sort((a, b) => (a.action.segment ?? 0) - (b.action.segment ?? 0))
  const next = messages.find((candidate) => candidate.seq > message.seq && (candidate.kind === 'user' || candidate.kind === 'assistant'))
  // The manager's turn filed the work (item-a7bf0f): say where, linked, as an approved proposal does.
  const answered = message.landed
    ? [{ state: 'done' as const, text: landingText(message.landed), goalId: message.landed.goalId, ...(message.landed.task ? { task: message.landed.task } : {}) }]
    : next?.kind === 'assistant' && !next.streaming
      ? [{ state: 'done' as const, text: 'Answered', ...(message.aboutGoalId ? { goalId: message.aboutGoalId } : {}) }]
      : []
  if (cards.length === 0) return answered
  // A question beside proposals is answered by the manager's turn; proposals alone are not.
  return [...cards.map(cardOutcome), ...(message.aboutGoalId || message.landed ? answered : [])]
}

type MoveGoal = Pick<GoalSummary, 'id' | 'title' | 'status' | 'taskRefs'>

/**
 * Where its task is now: a Move from the line (or the goal's own page) re-filed it, so the line says
 * so and links there. Unchanged while the goals are loading or the task is where it landed.
 */
export function movedOutcome(outcome: Outcome, goals: readonly MoveGoal[] | undefined): Outcome {
  if (outcome.state === 'ask' || !outcome.task || !outcome.goalId || outcome.workspaceId || !goals) return outcome
  const { projectId, runId } = outcome.task
  const now = goals.find((goal) => goal.taskRefs.some((ref) => ref.projectId === projectId && ref.runId === runId))
  if (!now || now.id === outcome.goalId) return outcome
  return { ...outcome, text: isQuickTasksGoal(now) ? 'Moved to Quick tasks' : `Moved to “${now.title}”`, goalId: now.id }
}

/** One place Move can send a task: another open goal of the workspace, Quick tasks, or a new goal. */
export type MoveTarget = { kind: 'goal'; goalId: string; title: string } | { kind: 'quick-tasks'; goalId: string } | { kind: 'new-goal' }

/** The Move menu: the workspace's other open goals, then Quick tasks unless it is there, then a new goal. */
export function moveTargets(goals: readonly MoveGoal[], currentGoalId: string | undefined): MoveTarget[] {
  const open = goals.filter((goal) => goal.status !== 'done' && goal.id !== currentGoalId)
  const inQuick = goals.some((goal) => goal.id === currentGoalId && isQuickTasksGoal(goal))
  // An older Quick tasks keeps its own id; none yet, the server makes the pinned one on the move.
  const quick = goals.find((goal) => isQuickTasksGoal(goal) && goal.status !== 'done') ?? goals.find(isQuickTasksGoal)
  return [
    ...open.filter((goal) => !isQuickTasksGoal(goal)).map((goal) => ({ kind: 'goal' as const, goalId: goal.id, title: goal.title })),
    ...(inQuick ? [] : [{ kind: 'quick-tasks' as const, goalId: quick?.id ?? QUICK_TASKS_GOAL.id }]),
    { kind: 'new-goal' },
  ]
}
