import { createContext, useMemo } from 'react'

import { useProjects } from '@/api/queries'
import type { ManagerOrigin } from '@/lib/managers'

import type { ManagerReferenceProject } from './chat-message-parser'

export const ChatOriginContext = createContext<ManagerOrigin | undefined>(undefined)
export const ManagerProjectsContext = createContext<readonly ManagerReferenceProject[]>([])

export function useChatProjects(projectIds: readonly string[]): readonly ManagerReferenceProject[] {
  const registry = useProjects().data?.projects
  return useMemo(
    () => (registry ?? []).filter((project) => projectIds?.includes(project.id)),
    [registry, projectIds],
  )
}
