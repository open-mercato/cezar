import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { GoalSummary, ManagerSummary } from '@open-mercato/cezar-api-client'
import * as React from 'react'
import { useNavigate } from 'react-router'

import { createGoal, deleteGoal, goalQueryKeys, linkTaskToGoal, unlinkTaskFromGoal } from '@/api/goals'
import { refreshAllTasks } from '@/api/queries'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { toast } from '@/components/ui/toaster'
import { ManagerAvatar } from '@/routes/manager/manager-avatar'
import { cn } from '@/lib/utils'

import { goalPath } from './paths'

export interface HandOffTask {
  projectId: string
  projectName: string
  runId: string
  title: string
  from: ManagerSummary | undefined
  fromGoal: GoalSummary | undefined
}

const NEW_GOAL = '__new'

/** A workspace that can take the task: it sees the task's project. */
export function canTake(workspace: ManagerSummary, projectId: string): boolean {
  return workspace.projects === 'all' || workspace.projects.includes(projectId)
}

/** An existing goal that can hold the task: still open, and unscoped or scoped to the task's project. */
export function canHold(goal: GoalSummary, projectId: string): boolean {
  return goal.status !== 'done' && (!goal.projects?.length || goal.projects.includes(projectId))
}

/**
 * Hand work to another workspace (prototype `handoff`): the task moves to a goal in a workspace
 * that sees its project, a new one by default, and you land on that goal, already working.
 */
export function HandOffDialog({ task, workspaces, goals, onClose }: {
  task: HandOffTask | undefined
  workspaces: readonly ManagerSummary[]
  goals: ReadonlyMap<string, readonly GoalSummary[]>
  onClose: () => void
}) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const targets = task ? workspaces.filter((workspace) => workspace.id !== task.from?.id && canTake(workspace, task.projectId)) : []
  const [target, setTarget] = React.useState<string>()
  const [goalChoice, setGoalChoice] = React.useState(NEW_GOAL)
  const [title, setTitle] = React.useState('')
  React.useEffect(() => {
    setTarget(undefined)
    setGoalChoice(NEW_GOAL)
    setTitle(task?.title.slice(0, 160) ?? '')
  }, [task])
  const chosen = targets.find((workspace) => workspace.id === target) ?? targets[0]
  const openGoals = chosen && task ? (goals.get(chosen.id) ?? []).filter((goal) => canHold(goal, task.projectId)) : []

  const mutation = useMutation({
    mutationFn: async () => {
      if (!task || !chosen) throw new Error('Pick a workspace')
      const created = goalChoice === NEW_GOAL
        ? (await createGoal(chosen.id, {
          title: title.trim() || task.title.slice(0, 160),
          purpose: task.from ? `Handed over from ${task.from.name}.` : 'Handed over from the classic view.',
          projects: [task.projectId],
        })).goal.id
        : undefined
      const goalId = created ?? goalChoice
      try {
        await linkTaskToGoal(chosen.id, goalId, { projectId: task.projectId, runId: task.runId })
      } catch (error) {
        // Leave no empty goal behind when the task never reached it.
        if (created) await deleteGoal(chosen.id, created).catch(() => undefined)
        throw error
      }
      // A task sits in one goal: the old link goes once the new one holds. The hand-off already happened if this fails.
      const unlinked = task.from && task.fromGoal
        ? await unlinkTaskFromGoal(task.from.id, task.fromGoal.id, task.projectId, task.runId).then(() => true, () => false)
        : true
      return { workspace: chosen, goalId, unlinked }
    },
    onSuccess: ({ workspace, goalId, unlinked }) => {
      toast(unlinked ? `Handed to ${workspace.name}.` : `Handed to ${workspace.name}, but it is still listed in “${task?.fromGoal?.title}” too.`, unlinked ? {} : { tone: 'danger' })
      onClose()
      navigate(goalPath(workspace.id, goalId))
    },
    onError: (error: Error) => toast(`Could not hand it over: ${error.message}`, { tone: 'danger' }),
    onSettled: () => {
      if (task?.from) void queryClient.invalidateQueries({ queryKey: goalQueryKeys.list(task.from.id) })
      if (chosen) void queryClient.invalidateQueries({ queryKey: goalQueryKeys.list(chosen.id) })
      // All tasks labels each row with its goal and workspace.
      void refreshAllTasks(queryClient)
    },
  })

  return (
    <Dialog open={task !== undefined} onOpenChange={(open) => { if (!open && !mutation.isPending) onClose() }}>
      <DialogContent data-slot="hand-off-dialog">
        <DialogHeader>
          <DialogTitle>Hand to another workspace</DialogTitle>
          <DialogDescription>
            “{task?.title}” moves to a goal there and keeps running. Only workspaces that see {task?.projectName ?? 'its project'} can take it.
          </DialogDescription>
        </DialogHeader>
        {targets.length === 0 ? (
          <p className="text-ui text-muted-foreground">No other workspace sees {task?.projectName}. Add the project to one in its settings first.</p>
        ) : (
          <div className="flex flex-col gap-3">
            <div role="radiogroup" aria-label="Workspace" className="flex flex-col gap-1">
              {targets.map((workspace) => (
                <button
                  key={workspace.id}
                  type="button"
                  role="radio"
                  aria-checked={chosen?.id === workspace.id}
                  onClick={() => { setTarget(workspace.id); setGoalChoice(NEW_GOAL) }}
                  className={cn('flex items-center gap-3 rounded-lg border px-3 py-2 text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50', chosen?.id === workspace.id ? 'border-primary bg-muted' : 'border-border hover:bg-muted')}
                >
                  <ManagerAvatar avatar={workspace.avatar} mascot={workspace.mascot} className="size-6" sizes="24px" />
                  <span className="flex-1 truncate text-ui font-medium">{workspace.name}</span>
                </button>
              ))}
            </div>
            <div className="flex flex-col gap-1 text-label text-muted-foreground">
              <span id="hand-off-goal-label">Goal</span>
              <Select value={goalChoice} onValueChange={setGoalChoice}>
                <SelectTrigger aria-labelledby="hand-off-goal-label" className="w-full text-foreground" data-slot="hand-off-goal">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NEW_GOAL}>A new goal</SelectItem>
                  {openGoals.map((goal) => <SelectItem key={goal.id} value={goal.id}>{goal.title}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            {goalChoice === NEW_GOAL ? (
              <label className="flex flex-col gap-1 text-label text-muted-foreground">
                New goal’s title
                <Input value={title} maxLength={160} onChange={(event) => setTitle(event.target.value)} data-slot="hand-off-title" />
              </label>
            ) : null}
          </div>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={mutation.isPending} onClick={onClose}>Keep it here</Button>
          <Button type="button" disabled={mutation.isPending || !chosen} onClick={() => mutation.mutate()} data-slot="hand-off-confirm">
            {mutation.isPending ? 'Handing over…' : chosen ? `Hand it to ${chosen.name}` : 'Hand it over'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
