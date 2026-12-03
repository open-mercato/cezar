import { QueryClientContext } from '@tanstack/react-query'
import type { ProjectsResponse, ReferenceStatus } from '@open-mercato/cezar-api-client'
import { useContext } from 'react'
import { Link } from 'react-router'

import { workspaceQueryKeys } from '@/api/queries'
import { ReferenceChip } from '@/components/reference-chip'
import { scopeTo } from '@/lib/project-router'

import type { GoalTask } from './goal-data'
import { directItemTask, ItemTaskChip } from './goal-item-tasks'
import type { GoalScope } from './goal-panel'
import { goalPrKey, GoalPrStatusesContext } from './goal-tasks'
import type { ItemPr, WhatsLeftItem } from './goal-whats-left'

export function ChecklistQuickChips({ item, tasks, scope, pr, prStatus, onNavigate }: {
  item: WhatsLeftItem
  tasks: readonly GoalTask[]
  scope: GoalScope
  pr?: ItemPr | undefined
  prStatus?: ReferenceStatus | undefined
  onNavigate?: (() => void) | undefined
}) {
  const task = directItemTask(item, tasks)
  const taskPr = task?.prNumber === undefined ? undefined : {
    projectId: task.projectId,
    number: task.prNumber,
    url: task.prUrl,
  }
  const reference = pr ?? taskPr
  const prUrl = reference?.url ?? (taskPr?.projectId === reference?.projectId && taskPr?.number === reference?.number ? taskPr?.url : undefined)
  const projectId = task?.projectId ?? reference?.projectId

  // The goal loads the registry and batches PR statuses. Rows only read those results.
  const queryClient = useContext(QueryClientContext)
  const projects = projectId ? queryClient?.getQueryData<ProjectsResponse>(workspaceQueryKeys.projects)?.projects : undefined
  const projectName = projects?.find((project) => project.id === projectId)?.name ?? projectId
  const goalStatuses = useContext(GoalPrStatusesContext)
  const status = reference ? goalStatuses.get(goalPrKey({ projectId: reference.projectId, prNumber: reference.number })) ?? prStatus : undefined

  if (!projectId) return null
  return (
    <div data-slot="goal-checklist-quick-chips" className="flex min-w-0 flex-wrap items-center gap-1.5">
      {task ? <ItemTaskChip task={task} scope={scope} onNavigate={onNavigate} showState /> : null}
      {reference ? (
        <ReferenceChip
          reference={{ kind: 'PR', number: reference.number, ...(prUrl ? { url: prUrl } : {}) }}
          projectId={reference.projectId}
          taskTitle={item.title}
          {...(status ? { status } : {})}
          compact
          className="shrink-0 bg-background px-1.5 text-label"
        />
      ) : null}
      <Link
        to={scopeTo(projectId, '/tasks')}
        onClick={onNavigate}
        aria-label={`Tasks in ${projectName}`}
        title={`Tasks in ${projectName}`}
        data-slot="goal-checklist-project"
        className="inline-flex h-5 max-w-[12rem] min-w-0 items-center rounded border border-border bg-background px-1.5 text-label text-muted-foreground hover:bg-muted hover:text-foreground pointer-coarse:h-7"
      >
        <span className="truncate">{projectName}</span>
      </Link>
    </div>
  )
}
