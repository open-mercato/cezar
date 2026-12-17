import { QUICK_TASKS_GOAL } from '@open-mercato/cezar-api-client'
import { useMutation, useQueryClient } from '@tanstack/react-query'

import { createGoal, linkTaskToGoal, useGoals } from '@/api/goals'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { toast } from '@/components/ui/toaster'
import { cn } from '@/lib/utils'

import { moveTargets, type MoveTarget, type OutcomeTask } from './chat-outcome'
import { tidyTitle } from './say-route'

/** Where Move put the task. */
export interface MovedTo {
  goalId: string
  title: string
}

/** Re-files a message's task through the goal link route (it moves the task off its old goal). */
export function useMoveLanded(workspaceId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async ({ target, task, request }: { target: MoveTarget; task: OutcomeTask; request: string }): Promise<MovedTo> => {
      if (target.kind === 'goal') {
        await linkTaskToGoal(workspaceId, target.goalId, task)
        return { goalId: target.goalId, title: target.title }
      }
      if (target.kind === 'quick-tasks') {
        const { goal } = await linkTaskToGoal(workspaceId, target.goalId, task)
        return { goalId: goal.id, title: QUICK_TASKS_GOAL.title }
      }
      const said = request.trim().split('\n', 1)[0] ?? ''
      const { goal } = await createGoal(workspaceId, { title: tidyTitle(said) || 'New goal', kind: 'once' })
      await linkTaskToGoal(workspaceId, goal.id, task)
      return { goalId: goal.id, title: goal.title }
    },
    onSettled: () => client.invalidateQueries({ queryKey: ['workspace', 'managers', workspaceId, 'goals'] }),
  })
}

const label = (target: MoveTarget) => (target.kind === 'goal' ? target.title : target.kind === 'quick-tasks' ? QUICK_TASKS_GOAL.title : 'New goal')

/**
 * The quiet Move on a "where it went" line (item-a7bf0f): another goal of the same workspace, Quick
 * tasks, or a new goal named after the request. Nothing until the goals have loaded.
 */
export function MoveLanded({ workspaceId, currentGoalId, task, request, onMoved, className }: {
  workspaceId: string
  currentGoalId: string | undefined
  task: OutcomeTask
  request: string
  onMoved?: ((moved: MovedTo) => void) | undefined
  className?: string
}) {
  const goals = useGoals(workspaceId).data?.goals
  const move = useMoveLanded(workspaceId)
  if (!goals) return null
  const targets = moveTargets(goals, currentGoalId)
  const goalTargets = targets.filter((target) => target.kind === 'goal')
  const pick = (target: MoveTarget) => move.mutate({ target, task, request }, {
    onSuccess: (moved) => {
      toast(moved.title === QUICK_TASKS_GOAL.title ? 'Moved to Quick tasks' : `Moved to “${moved.title}”`)
      onMoved?.(moved)
    },
    onError: (failure) => toast(failure instanceof Error ? failure.message : 'Could not move the task.', { tone: 'danger' }),
  })
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          data-slot="move-landed"
          disabled={move.isPending}
          aria-label="Move this task to another goal"
          className={cn('rounded-sm text-meta text-soft-foreground underline-offset-2 hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-50', className)}
        >
          {move.isPending ? 'Moving…' : 'Move'}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-w-[280px]">
        <DropdownMenuLabel>Move to</DropdownMenuLabel>
        {goalTargets.map((target) => (
          <DropdownMenuItem key={target.goalId} onSelect={() => pick(target)}><span className="truncate">{label(target)}</span></DropdownMenuItem>
        ))}
        {goalTargets.length ? <DropdownMenuSeparator /> : null}
        {targets.filter((target) => target.kind !== 'goal').map((target) => (
          <DropdownMenuItem key={target.kind} onSelect={() => pick(target)}>{label(target)}</DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
