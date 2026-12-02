import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { goalQueryKeys } from '@/api/goals'
import { createQueryClient } from '@/api/query-client'

import { useWorkspaceGoals } from './goals-source'

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(() => new Promise<never>(() => {})))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function render(workspaceId: string | null, goals?: unknown[]) {
  const client = createQueryClient()
  if (goals && workspaceId) client.setQueryData(goalQueryKeys.list(workspaceId), { goals })
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
  return renderHook(() => useWorkspaceGoals(workspaceId), { wrapper }).result.current
}

describe('useWorkspaceGoals', () => {
  it('maps the data layer goal list to the shell rows', () => {
    const result = render('m1', [
      { id: 'g1', title: 'Ship it', kind: 'once', status: 'active', waitingTaskCount: 0 },
      { id: 'g2', title: 'Keep deps fresh', kind: 'ongoing', status: 'done', waitingTaskCount: 2 },
    ])
    expect(result).toEqual({
      available: true,
      goals: [
        { id: 'g1', title: 'Ship it', kind: 'one-off', done: false, needsYou: false },
        { id: 'g2', title: 'Keep deps fresh', kind: 'recurring', done: true, needsYou: true },
      ],
    })
  })

  it('is unavailable, not empty, until the list answers, and with no workspace', () => {
    expect(render('m1')).toEqual({ available: false, goals: [] })
    expect(render(null)).toEqual({ available: false, goals: [] })
  })
})
