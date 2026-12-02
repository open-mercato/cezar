import type { WorkspaceUiState } from '@open-mercato/cezar-api-client'
import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect } from 'react'
import { useNavigate } from 'react-router'

import { putWorkspaceUiState } from '@/api/client'
import { useWorkspaceUiState, workspaceQueryKeys } from '@/api/queries'
import { toast } from '@/components/ui/toaster'
import { tasksHref } from '@/lib/manager-location'

import { leaveNewView, NEW_VIEW_HOME } from './paths'

export type CockpitView = 'classic' | 'new'

const STORAGE_KEY = 'cez-view'

/**
 * The view this person picked, from the localStorage mirror: the boot redirect reads it before the
 * ui-state query answers. `~/.cezar/ui-state.json` (`view`) is the per-user truth.
 */
export function storedView(): CockpitView {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'new' ? 'new' : 'classic'
  } catch {
    return 'classic'
  }
}

function writeStoredView(view: CockpitView): void {
  try {
    localStorage.setItem(STORAGE_KEY, view)
  } catch {
    // Private mode: the server copy still carries it.
  }
}

/** Keeps the mirror on the server's answer, so the next cold boot on any browser agrees. */
export function useViewPreferenceSync(): CockpitView {
  const served = useWorkspaceUiState().data
  useEffect(() => {
    if (served !== undefined) writeStoredView(served.view === 'new' ? 'new' : 'classic')
  }, [served])
  if (served !== undefined) return served.view === 'new' ? 'new' : 'classic'
  return storedView()
}

/**
 * Switch views both ways: store the choice (mirror first, then the server) and go there. Classic
 * lands on the page this tab last had in Classic; the new view on its home.
 */
export function useSwitchView(): (view: CockpitView) => void {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  return useCallback(
    (view: CockpitView) => {
      if (view === 'classic') leaveNewView()
      writeStoredView(view)
      queryClient.setQueryData<WorkspaceUiState | undefined>(workspaceQueryKeys.uiState, (prev) =>
        prev ? { ...prev, view } : prev,
      )
      putWorkspaceUiState({ view })
        .then((merged) => queryClient.setQueryData(workspaceQueryKeys.uiState, merged))
        .catch((error: unknown) => toast(error instanceof Error ? error.message : String(error), { tone: 'danger' }))
      void navigate(view === 'new' ? NEW_VIEW_HOME : (tasksHref() ?? '/'))
    },
    [navigate, queryClient],
  )
}
