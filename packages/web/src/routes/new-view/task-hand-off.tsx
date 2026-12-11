import { ArrowRightLeftIcon } from 'lucide-react'
import * as React from 'react'

import { useProjectRun, useProjects } from '@/api/queries'
import { Button } from '@/components/ui/button'
import { runTitle } from '@/lib/task-groups'

import { canTake, HandOffDialog, type HandOffTask } from './hand-off-dialog'
import { placeOf, placeTasks, useWorkspaceIndex } from './workspace-index'

/**
 * "Hand off…" in a task's header: move the task to a goal in another workspace that sees its
 * project. Hidden while no other workspace could take it.
 */
export function TaskHandOffButton({ projectId, runId }: { projectId: string; runId: string }) {
  const index = useWorkspaceIndex()
  const projects = useProjects()
  const run = useProjectRun(projectId, runId)
  const [task, setTask] = React.useState<HandOffTask>()
  const place = React.useMemo(() => placeOf(placeTasks([{ projectId, id: runId }], index), projectId, runId), [index, projectId, runId])
  const targets = index.workspaces.filter((workspace) => workspace.id !== place.workspace?.id && canTake(workspace, projectId))
  if (targets.length === 0 || !run.data) return null
  const open = () => setTask({
    projectId,
    projectName: projects.data?.projects.find((project) => project.id === projectId)?.name ?? projectId,
    runId,
    title: runTitle(run.data),
    from: place.workspace,
    fromGoal: place.goal,
  })
  return (
    <>
      <Button type="button" variant="ghost" size="sm" className="h-8 gap-1 px-2 text-meta text-muted-foreground" data-slot="task-hand-off" onClick={open}>
        <ArrowRightLeftIcon aria-hidden="true" className="size-3.5" />
        Hand off…
      </Button>
      <HandOffDialog task={task} workspaces={index.workspaces} goals={index.goals} onClose={() => setTask(undefined)} />
    </>
  )
}
