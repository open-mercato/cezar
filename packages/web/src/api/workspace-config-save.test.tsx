import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createQueryClient } from './query-client'
import { queryKeys, useSaveWorkspaceConfig, workspaceQueryKeys } from './queries'

/**
 * A workspace-config save can change what a project RESOLVES: `agentDefaults` is the fallback for
 * every key a repo leaves unset, so the per-project `GET /config` (effective value + "inherit"
 * label in Settings → Agents) is stale the moment it lands.
 */
const fetchMock = vi.fn<typeof fetch>()

beforeEach(() => vi.stubGlobal('fetch', fetchMock))
afterEach(() => {
  cleanup()
  fetchMock.mockReset()
  vi.unstubAllGlobals()
})

describe('useSaveWorkspaceConfig', () => {
  it('stores the answer in the workspace config cache and invalidates the project config queries', async () => {
    const answer = { agentDefaults: { claudePermissionMode: 'manual' }, orgSkillsRepos: [] }
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify(answer), { status: 200, headers: { 'content-type': 'application/json' } }),
    )
    const client = createQueryClient()
    client.setQueryData(queryKeys.config, { claudePermissionMode: null })
    client.setQueryData(['other-project', 'config'], { claudePermissionMode: null })
    client.setQueryData(queryKeys.agentConfig, { unrelated: true })
    const { result } = renderHook(() => useSaveWorkspaceConfig(), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    })

    await act(async () => {
      await result.current.mutateAsync({ agentDefaults: { claudePermissionMode: 'manual' } })
    })

    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
      agentDefaults: { claudePermissionMode: 'manual' },
    })
    expect(client.getQueryData(workspaceQueryKeys.config)).toMatchObject(answer)
    expect(client.getQueryState(queryKeys.config)?.isInvalidated).toBe(true)
    expect(client.getQueryState(['other-project', 'config'])?.isInvalidated).toBe(true)
    // Neither the workspace answer just stored nor an unrelated project query is touched.
    expect(client.getQueryState(workspaceQueryKeys.config)?.isInvalidated).toBe(false)
    expect(client.getQueryState(queryKeys.agentConfig)?.isInvalidated).toBe(false)
  })
})
