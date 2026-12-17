import * as React from 'react'

import { useRunsIndex } from '@/api/queries'

import { phoneTasksTab, type PhoneTasksTab } from './phone-tasks-model'
import { useWorkspaceIndex } from './workspace-index'

/** The bar's middle tab: label, count and target for the goal context it passes (or none). */
export function usePhoneTasksTab(goal?: { workspaceId: string; goalId: string } | null): PhoneTasksTab {
  const index = useWorkspaceIndex()
  const runs = useRunsIndex().data?.runs
  const workspaceId = goal?.workspaceId
  const goalId = goal?.goalId
  return React.useMemo(
    () => phoneTasksTab(index, runs ?? [], workspaceId && goalId ? { workspaceId, goalId } : null),
    [index, runs, workspaceId, goalId],
  )
}
