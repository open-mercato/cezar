import { QueryClientContext } from '@tanstack/react-query'
import type { ProjectsResponse, ReferenceStatus } from '@open-mercato/cezar-api-client'
import { useContext } from 'react'
import { Link } from 'react-router'

import { workspaceQueryKeys } from '@/api/queries'
import { useReferenceStatus } from '@/components/reference-status'
import { scopeTo } from '@/lib/project-router'
import { isHttpUrl } from '@/lib/utils'

import type { GoalTask } from './goal-data'
import { directItemTask, ItemTaskChip } from './goal-item-tasks'
import type { GoalScope } from './goal-panel'
import { goalPrKey, GoalPrStatusesContext } from './goal-tasks'
import { PrChip, type ItemPr, type WhatsLeftItem } from './goal-whats-left'

const OPEN_PR_STATUSES = new Set<ReferenceStatus>([
  'open', 'draft', 'review-required', 'changes-requested', 'checks-pending', 'checks-failing', 'ready',
])

export function ChecklistQuickChips({ item, tasks, scope, pr, prStatus, onNavigate }: {
  item: WhatsLeftItem
  tasks: readonly GoalTask[]
  scope: GoalScope
  pr?: ItemPr | undefined
  prStatus?: ReferenceStatus | undefined
  onNavigate?: (() => void) | undefined
}) {
  const task = directItemTask(item, tasks)
  const reference = task?.prNumber === undefined ? pr : {
    projectId: task.projectId,
    number: task.prNumber,
    url: task.prUrl ?? (pr?.projectId === task.projectId && pr.number === task.prNumber ? pr.url : undefined),
  }
  const projectId = task?.projectId ?? reference?.projectId

  // The goal loads the registry and batches PR statuses. Rows only read those results.
  const queryClient = useContext(QueryClientContext)
  const projects = projectId ? queryClient?.getQueryData<ProjectsResponse>(workspaceQueryKeys.projects)?.projects : undefined
  const projectName = projects?.find((project) => project.id === projectId)?.name ?? projectId
  const prRepo = projects?.find((project) => project.id === reference?.projectId)?.repoUrl?.replace(/\/+$/, '')
  const prUrl = reference?.url ?? (reference && prRepo ? `${prRepo}/pull/${reference.number}` : undefined)
  const goalStatuses = useContext(GoalPrStatusesContext)
  const entry = useReferenceStatus('PR', reference?.number, reference?.projectId)
  const checklistStatus = reference?.projectId === pr?.projectId && reference?.number === pr?.number ? prStatus : undefined
  const status = reference ? goalStatuses.get(goalPrKey({ projectId: reference.projectId, prNumber: reference.number })) ?? entry.status ?? checklistStatus : undefined
  const prState = status === 'merged' ? 'Merged' : status === 'closed' ? 'Closed' : status && OPEN_PR_STATUSES.has(status) ? 'Open' : undefined

  if (!projectId) return null
  return (
    <div data-slot="goal-checklist-quick-chips" className="flex min-w-0 flex-wrap items-center gap-1">
      {task ? <ItemTaskChip task={task} scope={scope} onNavigate={onNavigate} showState /> : null}
      {reference && prUrl && isHttpUrl(prUrl) ? (
        <PrChip pr={{ ...reference, url: prUrl }} state={prState} className="gap-1 border border-border bg-background px-1.5" />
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
