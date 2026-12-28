import type { GithubMergeMethod, WorkspaceUiState } from '@open-mercato/cezar-api-client'
import { useQueryClient } from '@tanstack/react-query'
import { useCallback } from 'react'

import { putWorkspaceUiState } from '@/api/client'
import { useWorkspaceUiState, workspaceQueryKeys } from '@/api/queries'

const STORAGE_KEY = 'cez-last-merge-method'
const METHODS: readonly GithubMergeMethod[] = ['merge', 'squash', 'rebase']

const isMethod = (value: unknown): value is GithubMergeMethod => METHODS.includes(value as GithubMergeMethod)

function storedMethod(): GithubMergeMethod | undefined {
  try {
    const value = localStorage.getItem(STORAGE_KEY)
    return isMethod(value) ? value : undefined
  } catch {
    return undefined
  }
}

function writeStoredMethod(method: GithubMergeMethod): void {
  try {
    localStorage.setItem(STORAGE_KEY, method)
  } catch {
    // Private mode: the server copy still carries it.
  }
}

/**
 * The merge method the user last picked on any merge card: `~/.cezar/ui-state.json`
 * (`lastMergeMethod`) is the truth, localStorage a mirror for before it loads or when it fails.
 */
export function useRememberedMergeMethod(): readonly [GithubMergeMethod | undefined, (method: GithubMergeMethod) => void] {
  const queryClient = useQueryClient()
  const served = useWorkspaceUiState().data?.lastMergeMethod
  const remember = useCallback((method: GithubMergeMethod) => {
    writeStoredMethod(method)
    queryClient.setQueryData<WorkspaceUiState | undefined>(workspaceQueryKeys.uiState, (prev) => (prev ? { ...prev, lastMergeMethod: method } : prev))
    putWorkspaceUiState({ lastMergeMethod: method })
      .then((merged) => queryClient.setQueryData(workspaceQueryKeys.uiState, merged))
      .catch(() => {})
  }, [queryClient])
  return [isMethod(served) ? served : storedMethod(), remember] as const
}

/**
 * The method a merge card starts on: the proposal's own, then the remembered one when the
 * repository allows it, else the repository's default when allowed, else its first allowed method.
 * Nothing remembered: none. `allowed` empty or absent means not known yet, so the remembered one stands.
 */
export function preselectMergeMethod({ proposed, remembered, allowed, defaultMethod }: {
  proposed: GithubMergeMethod | undefined
  remembered: GithubMergeMethod | undefined
  allowed: readonly GithubMergeMethod[] | undefined
  defaultMethod?: GithubMergeMethod | null | undefined
}): GithubMergeMethod | undefined {
  if (proposed) return proposed
  if (!remembered) return undefined
  if (!allowed?.length || allowed.includes(remembered)) return remembered
  return defaultMethod && allowed.includes(defaultMethod) ? defaultMethod : allowed[0]
}
