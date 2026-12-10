import type { ManagerListResponse, ManagerSummary } from '@open-mercato/cezar-api-client'
import { useQueryClient } from '@tanstack/react-query'
import type { ReactElement } from 'react'

import { managerKeys, useUpdateManager } from '@/api/managers'
import { AddProjectMenu } from '@/components/add-project-menu'
import { toast } from '@/components/ui/toaster'

/** The Say something shortcut shows for an empty workspace or a draft about adding a repo (ADD-REPO.md). */
const ADD_REPO_TEXT = /\b(add|connect|clone|open|new)\b[^.?!\n]*\b(repo|repos|repository|repositories|project|folder)\b/i

export function wantsAddRepo(text: string, connectedProjects: number | undefined): boolean {
  return connectedProjects === 0 || ADD_REPO_TEXT.test(text)
}

/** The ids a workspace sees after `projectId` joins it; `null` when it already does (`all`, or listed). */
export function projectsWithRepo(projects: ManagerSummary['projects'], projectId: string): string[] | null {
  if (projects === 'all' || projects.includes(projectId)) return null
  return [...projects, projectId]
}

/**
 * Connects a just-added project to the workspace on screen (item-5b4756), through the same
 * `projects` patch Settings → Projects writes, and confirms in one toast. Reads the workspace
 * from the cache at that moment: the dialog may have stayed open across a settings change.
 */
export function useConnectAddedRepo(workspace: ManagerSummary | undefined) {
  const queryClient = useQueryClient()
  const update = useUpdateManager(workspace?.id ?? '')
  return (projectId: string, name: string) => {
    if (!workspace) {
      toast(`Added ${name}.`)
      return
    }
    const latest = queryClient.getQueryData<ManagerListResponse>(managerKeys.list)?.managers.find((entry) => entry.id === workspace.id) ?? workspace
    const next = projectsWithRepo(latest.projects, projectId)
    if (next === null) {
      toast(`Added ${name} to ${latest.name}.`)
      return
    }
    update.mutate({ projects: next }, {
      onSuccess: () => toast(`Added ${name} to ${latest.name}.`),
      onError: (error) => toast(`Added ${name}, but could not connect it to ${latest.name}: ${error instanceof Error ? error.message : String(error)}`, { tone: 'danger' }),
    })
  }
}

/**
 * "Add repo": the cockpit's Add project menu (open a folder, clone, create), whose result joins
 * the workspace instead of opening the project. `trigger` is the row or button that opens it.
 */
export function AddRepoMenu({ workspace, trigger, align }: { workspace: ManagerSummary | undefined; trigger: ReactElement; align?: 'start' | 'end' }) {
  const connect = useConnectAddedRepo(workspace)
  return (
    <AddProjectMenu
      trigger={trigger}
      heading={workspace ? `Add a repo to ${workspace.name}` : 'Add a repo'}
      onAdded={connect}
      {...(align ? { align } : {})}
    />
  )
}
