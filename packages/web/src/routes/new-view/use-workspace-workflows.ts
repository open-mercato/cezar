import { useQueries, useQueryClient, type UseQueryResult } from '@tanstack/react-query'
import { useCallback, useMemo } from 'react'

import { getWorkflowsForProject } from '@/api/client'
import type {
  ManagerSummary,
  ProjectListEntry,
  WorkflowCapabilities,
  WorkflowCatalogEntry,
  WorkflowsResponse,
} from '@open-mercato/cezar-api-client'

/** One workflow entry in a workspace's combined catalog (either built-in or belonging to a project). */
export interface WorkspaceWorkflowItem {
  workflow: WorkflowCatalogEntry
  /** Undefined for built-ins; the project id for `.ai/cezar/workflows/*.yaml` files. */
  projectId: string | undefined
  /** Human-readable project name, or undefined for built-ins. */
  projectName: string | undefined
}

export interface WorkspaceWorkflowGroup {
  /** `'built-in'` or the project id. */
  key: string
  label: string
  projectId: string | undefined
  items: WorkspaceWorkflowItem[]
}

/** One key per catalog entry: a project's file and a built-in of the same name differ. */
export const workflowItemKey = (item: Pick<WorkspaceWorkflowItem, 'projectId' | 'workflow'>) =>
  `${item.projectId ?? 'built-in'}:${item.workflow.name}`

export const projectWorkflowsQueryKey = (projectId: string) => [projectId, 'workflows'] as const

/** Resolve the concrete list of projects connected to a workspace (`'all'` expands to the registry). */
export function resolveWorkspaceProjects(
  workspace: Pick<ManagerSummary, 'projects'>,
  allProjects: readonly ProjectListEntry[],
): ProjectListEntry[] {
  const usable = allProjects.filter((project) => project.status !== 'missing')
  if (workspace.projects === 'all') return usable
  const byId = new Map(usable.map((project) => [project.id, project]))
  return workspace.projects
    .map((id) => byId.get(id))
    .filter((project): project is ProjectListEntry => project !== undefined)
}

/** Human-readable capability badges matching the prototype (`CAPS`). */
export interface WorkflowCapabilityChip {
  id: 'readonly' | 'push' | 'openPr' | 'postToGithub'
  label: string
  description: string
  tone: 'neutral' | 'warn'
}

export function workflowCapabilityChips(capabilities: WorkflowCapabilities): WorkflowCapabilityChip[] {
  const isReadOnly = !capabilities.push && !capabilities.openPr && !capabilities.postToGithub
  if (isReadOnly) {
    return [
      {
        id: 'readonly',
        label: 'Read only',
        description: 'Looks and reports; changes nothing outside the worktree.',
        tone: 'neutral',
      },
    ]
  }
  const chips: WorkflowCapabilityChip[] = []
  if (capabilities.push) {
    chips.push({
      id: 'push',
      label: 'Pushes a branch',
      description: 'Commits to its own branch, never to main.',
      tone: 'neutral',
    })
  }
  if (capabilities.openPr) {
    chips.push({
      id: 'openPr',
      label: 'Opens pull requests',
      description: 'Opens a pull request for you to review and merge.',
      tone: 'neutral',
    })
  }
  if (capabilities.postToGithub) {
    chips.push({
      id: 'postToGithub',
      label: 'Posts on GitHub',
      description: 'Comments, reviews or labels, as allowed.',
      tone: 'warn',
    })
  }
  return chips
}

function combineWorkflowQueries(results: ReadonlyArray<UseQueryResult<WorkflowsResponse>>) {
  return { responses: results.map((result) => result.data), loading: results.some((result) => result.isPending) }
}

/**
 * Loads workflows for every project in the workspace, deduplicates built-ins into one
 * "Built into cezar" group, and groups file workflows by project.
 */
export function useWorkspaceWorkflows(projects: readonly ProjectListEntry[]) {
  const queryClient = useQueryClient()
  // A stable `combine` keeps `responses` the same array until a response changes, so the memo holds.
  const { responses, loading } = useQueries({
    queries: projects.map((project) => ({
      queryKey: projectWorkflowsQueryKey(project.id),
      queryFn: ({ signal }: { signal: AbortSignal }) => getWorkflowsForProject(project.id, { signal }),
      staleTime: 30_000,
    })),
    combine: combineWorkflowQueries,
  })

  const { groups, allItems } = useMemo(() => {
    const builtIns = new Map<string, WorkspaceWorkflowItem>()
    const projectGroups: WorkspaceWorkflowGroup[] = []
    const items: WorkspaceWorkflowItem[] = []

    projects.forEach((project, index) => {
      const data = responses[index]
      if (!data) return
      const fileItems: WorkspaceWorkflowItem[] = []
      for (const workflow of data.workflows) {
        if (workflow.source === 'built-in') {
          if (!builtIns.has(workflow.name)) {
            const entry: WorkspaceWorkflowItem = { workflow, projectId: undefined, projectName: undefined }
            builtIns.set(workflow.name, entry)
          }
        } else {
          const entry: WorkspaceWorkflowItem = {
            workflow,
            projectId: project.id,
            projectName: project.name,
          }
          fileItems.push(entry)
        }
      }
      if (fileItems.length > 0) {
        projectGroups.push({
          key: project.id,
          label: project.name,
          projectId: project.id,
          items: fileItems,
        })
      }
    })

    const builtInList = [...builtIns.values()]
    const resultGroups: WorkspaceWorkflowGroup[] = []
    if (builtInList.length > 0) {
      resultGroups.push({
        key: 'built-in',
        label: 'Built into cezar',
        projectId: undefined,
        items: builtInList,
      })
      items.push(...builtInList)
    }
    for (const group of projectGroups) {
      resultGroups.push(group)
      items.push(...group.items)
    }
    return { groups: resultGroups, allItems: items }
  }, [projects, responses])

  const invalidateProject = useCallback(
    (projectId: string) => {
      void queryClient.invalidateQueries({ queryKey: projectWorkflowsQueryKey(projectId) })
    },
    [queryClient],
  )

  return { groups, allItems, loading, invalidateProject }
}
