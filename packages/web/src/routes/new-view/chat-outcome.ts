import type { ManagerMessage } from '@open-mercato/cezar-api-client'

import { landingText } from './landing'

type Action = Extract<ManagerMessage, { kind: 'action' }>
export type GoalProposalCard = Action & { action: Extract<Action['action'], { type: 'goal-proposal' }> }

export const isGoalProposal = (message: ManagerMessage): message is GoalProposalCard =>
  message.kind === 'action' && message.action.type === 'goal-proposal'

/** What became of something you said (WORKSPACE-CHAT.md "What each message shows"). */
export type Outcome = { state: 'ask' } | { state: 'done' | 'failed'; text: string; goalId?: string; workspaceId?: string }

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
  return { state: card.status === 'failed' ? 'failed' : 'done', text: card.result ?? 'Left it', ...(goalId ? { goalId, ...(workspaceId ? { workspaceId } : {}) } : {}) }
}

/** One outcome per request: a message with two requests shows what became of each (#uc=wcj-multi). */
export function outcomesOf(message: Extract<ManagerMessage, { kind: 'user' }>, messages: readonly ManagerMessage[]): Outcome[] {
  const cards = messages
    .filter((candidate): candidate is GoalProposalCard => isGoalProposal(candidate) && candidate.action.sourceMessageId === message.id)
    .sort((a, b) => (a.action.segment ?? 0) - (b.action.segment ?? 0))
  const next = messages.find((candidate) => candidate.seq > message.seq && (candidate.kind === 'user' || candidate.kind === 'assistant'))
  // The manager's turn filed the work (item-a7bf0f): say where, linked, as an approved proposal does.
  const answered = message.landed
    ? [{ state: 'done' as const, text: landingText(message.landed), goalId: message.landed.goalId }]
    : next?.kind === 'assistant' && !next.streaming
      ? [{ state: 'done' as const, text: 'Answered', ...(message.aboutGoalId ? { goalId: message.aboutGoalId } : {}) }]
      : []
  if (cards.length === 0) return answered
  // A question beside proposals is answered by the manager's turn; proposals alone are not.
  return [...cards.map(cardOutcome), ...(message.aboutGoalId || message.landed ? answered : [])]
}
