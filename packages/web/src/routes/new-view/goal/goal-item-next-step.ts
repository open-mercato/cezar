import type { GoalRoutineItem, ReferenceStatus } from '@open-mercato/cezar-api-client'

import { goalTaskPath } from '../paths'
import type { GoalScope } from './goal-panel'
import { itemStatusText, type ItemPr, type WhatsLeftItem } from './goal-whats-left'

export interface ItemNextStep {
  /** One line on what the item needs now. */
  text: string
  /** Its one primary action: the decision waiting on you, the PR, or the task doing the work. */
  action?: { label: 'Open decision' | 'Open PR' | 'Open task'; href: string; external?: true }
}

const LIVE = new Set(['queued', 'in_progress', 'working', 'failed'])

/** A review card settled with Don't post: the verdict decides whether anything is left (OPEN-QUESTIONS). */
export const REVIEW_NOT_POSTED_TEXT: Record<NonNullable<GoalRoutineItem['reviewNotPosted']>, string> = {
  'nothing-to-post': 'Reviewed, nothing to post',
  'needs-decision': 'Not posted, still needs a decision',
}

/**
 * What an expanded checklist item needs now and the one place to act on it (item-57061c,
 * prototype `leftPop`: a row's sub line and its single "go").
 */
export function itemNextStep(item: WhatsLeftItem, pr: ItemPr | undefined, prStatus: ReferenceStatus | undefined, scope?: GoalScope | null): ItemNextStep {
  const routine = item.routine
  const subject = routine?.subject?.kind === 'pr' ? routine.subject : undefined
  const prUrl = (item.done && routine?.resultUrl) || pr?.url || subject?.url
  const taskHref = item.href ?? item.sourceHref
    ?? (scope && item.task ? goalTaskPath(scope.workspaceId, scope.goalId, item.task.projectId, item.task.runId) : undefined)
  const task = item.work?.worker?.taskState ?? item.linkedTaskState
  const phase = routine?.state ?? item.work?.state ?? task
  const outcome = routine?.prOutcome
  const merged = outcome === 'merged' || prStatus === 'merged'
  const closed = outcome === 'closed' || outcome === 'folded' || prStatus === 'closed'

  const text = item.done
    ? merged ? 'Merged'
      : closed ? 'Closed without merging'
        : routine?.reviewNotPosted === 'nothing-to-post' ? REVIEW_NOT_POSTED_TEXT['nothing-to-post']
        : routine?.resultUrl && subject ? 'Review posted'
          : itemStatusText(item.work ?? { state: 'done' }, item)
    : item.decisionHref || phase === 'awaiting-you' || phase === 'waiting' || phase === 'waiting_on_you' ? 'Waiting on you'
      : phase === 'failed' ? 'Failed · open the task to retry or drop it'
        : phase === 'working' || phase === 'in_progress' ? 'Being worked on'
          : phase === 'queued' ? 'Queued'
            : routine?.reviewNotPosted === 'needs-decision' ? REVIEW_NOT_POSTED_TEXT['needs-decision']
            : outcome === 'changes-requested' || prStatus === 'changes-requested' ? 'Waiting on the author'
              : outcome === 'approved' || prStatus === 'ready' ? 'Approved · waiting to merge'
                : phase === 'unconfirmed' ? 'Posted, not confirmed by GitHub yet'
                  : outcome === 'review-pending' || prStatus === 'review-required' ? 'Waiting for review'
                    : item.gap ? 'No task covers this yet'
                      : item.mine && item.work ? itemStatusText(item.work, item)
                        : item.sub ?? 'Not started'

  const action: ItemNextStep['action'] = !item.done && item.decisionHref ? { label: 'Open decision', href: item.decisionHref }
    : !item.done && taskHref && phase && LIVE.has(phase) ? { label: 'Open task', href: taskHref }
      : prUrl ? { label: 'Open PR', href: prUrl, external: true }
        : taskHref ? { label: 'Open task', href: taskHref } : undefined
  return action ? { text, action } : { text }
}
