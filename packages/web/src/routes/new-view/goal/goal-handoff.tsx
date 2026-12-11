import { ForwardIcon } from 'lucide-react'
import { Link } from 'react-router'

import { TaskStateDot } from '@/components/task-state-dot'
import type { GoalHandoff } from '@open-mercato/cezar-api-client'

import { goalPath } from '../paths'
import { TASK_STATE_META, useGoalDetail, type GoalSummary, type TaskState } from './goal-data'

/** A handed-off task stops counting as "handed off" once it settles (#uc=handoff). */
const FINISHED: ReadonlySet<TaskState> = new Set(['done', 'failed', 'cancelled', 'closed_after_inactivity'])

/** Whether a handoff's task is still going, from the state its new goal's panel shows. */
export function handoffWorking(state: TaskState | undefined): boolean {
  return state === undefined || !FINISHED.has(state)
}

function HandoffLine({ handoff }: { handoff: GoalHandoff }) {
  const detail = useGoalDetail(handoff.workspaceId, handoff.goalId)
  const task = detail.data?.tasks.find((candidate) => candidate.projectId === handoff.projectId && candidate.runId === handoff.runId)
  const state = task?.taskState
  if (!handoffWorking(state)) return null
  return (
    <p data-slot="goal-handoff" data-workspace={handoff.workspaceId} className="flex flex-wrap items-center gap-1.5 px-1 pb-2 text-meta text-muted-foreground">
      <ForwardIcon aria-hidden="true" className="size-3.5" />
      <span>Handed off to <b className="font-semibold text-foreground">{handoff.workspaceName}</b>:</span>
      <Link to={goalPath(handoff.workspaceId, handoff.goalId)} className="underline underline-offset-2 hover:text-foreground">“{handoff.goalTitle}”</Link>
      {state ? <span className="inline-flex items-center gap-1"><TaskStateDot state={state} />{TASK_STATE_META[state].label.toLowerCase()}</span> : null}
    </p>
  )
}

/** Above the reply box: each fix this goal handed to another workspace, until its task finishes. */
export function GoalHandoffs({ goal }: { goal: GoalSummary }) {
  if (!goal.handoffs?.length) return null
  return <>{goal.handoffs.map((handoff) => <HandoffLine key={`${handoff.workspaceId}/${handoff.runId}`} handoff={handoff} />)}</>
}

/** At the top of a handed-over goal's chat: where it came from, linked back. */
export function HandedFromLine({ goal }: { goal: GoalSummary }) {
  const from = goal.handedFrom
  if (!from) return null
  return (
    <p data-slot="goal-handed-from" className="flex flex-wrap items-center gap-1.5 text-meta text-muted-foreground">
      <ForwardIcon aria-hidden="true" className="size-3.5" />
      <span>Handed over by <b className="font-semibold text-foreground">{from.workspaceName}</b> from</span>
      <Link to={goalPath(from.workspaceId, from.goalId)} className="underline underline-offset-2 hover:text-foreground">“{from.goalTitle}”</Link>
    </p>
  )
}
