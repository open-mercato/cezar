import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { queryKeys, workspaceQueryKeys } from '@/api/queries'
import { createQueryClient } from '@/api/query-client'
import type { ConfigResponse } from '@open-mercato/cezar-api-client'
import { Toaster, resetToasts } from '@/components/ui/toaster'
import { AppRoutes } from '@/routes'
import { ThemeProvider } from '@/components/theme-provider'

/** Project settings → Tasks → "When a task finishes" (spec 2026-12-11-chat-first-task-view §3). */

let requests: Array<{ method: string; url: string; body?: Record<string, unknown> }> = []

function serve(config: Partial<ConfigResponse> = {}, workspaceDefault: ConfigResponse['taskFinish'] = 'stop') {
  requests = []
  const state: ConfigResponse = {
    baseBranch: null, defaultRunner: 'claude', systemPrompt: null, branchNaming: null, defaultModels: {}, modelsLocked: false,
    maxParallel: 2, memoryLimitMb: null,
    worktreeRetention: 10, worktreeIdleDays: 7, worktreeIdleDaysOwn: false, archivedTaskDeleteDays: 90, archivedTaskDeleteDaysOwn: false,
    taskFinish: workspaceDefault, taskFinishOwn: false,
    liveTitleUpdates: null, reviewGate: null,
    profile: null, taskWorkspace: null, landing: null, landingBlocked: null, requiredChecks: [], defaultSkill: null, askSkill: null, teamSkills: true, bypassPermissions: false, bypassPermissionsBlocked: null, worktreeDiscardLocalChanges: false, worktreeDiscardLocalChangesBlocked: null,
    ...config,
  }
  const json = (payload: unknown) => new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } })
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined
    requests.push({ method, url, body })
    if (url === '/api/v1/config' && method === 'GET') return json(state)
    if (url === '/api/v1/config' && method === 'PUT') {
      if (body?.taskFinish !== undefined) {
        state.taskFinishOwn = body.taskFinish !== null
        state.taskFinish = (body.taskFinish as ConfigResponse['taskFinish'] | null) ?? workspaceDefault
      }
      return json(state)
    }
    return new Promise<never>(() => {})
  }))
}

function renderTasks() {
  const client = createQueryClient()
  client.setQueryData(queryKeys.health, { bootProject: 'boot' })
  client.setQueryData(workspaceQueryKeys.projects, { projects: [], bootProject: 'boot', projectsDir: '~/cezar/projects' })
  render(
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <MemoryRouter initialEntries={['/settings/tasks']}>
          <AppRoutes />
          <Toaster />
        </MemoryRouter>
      </ThemeProvider>
    </QueryClientProvider>,
  )
}

const trigger = () => document.querySelector<HTMLElement>('[data-slot="tasks-task-finish"]')
const puts = () => requests.filter((r) => r.method === 'PUT' && r.url === '/api/v1/config')

async function pick(el: HTMLElement, option: string | RegExp) {
  fireEvent.keyDown(el, { key: 'ArrowDown' })
  fireEvent.click(await screen.findByRole('option', { name: option }))
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
})

afterEach(() => {
  act(() => resetToasts())
  cleanup()
  vi.unstubAllGlobals()
})

describe('Project settings → Tasks: When a task finishes', () => {
  it('inherits the workspace default and says which one', async () => {
    serve({}, 'draft-pr')
    renderTasks()
    await waitFor(() => expect(trigger()).not.toBeNull())
    expect(trigger()!.dataset.value).toBe('inherit')
    expect(screen.getByText(/Inherited from Settings → Behaviour: Open a draft PR\./)).not.toBeNull()
  })

  it('saves a project value, then clears it back to the workspace default with null', async () => {
    serve()
    renderTasks()
    await waitFor(() => expect(trigger()).not.toBeNull())
    await pick(trigger()!, 'Open a PR')
    await waitFor(() => expect(puts()).toHaveLength(1))
    expect(puts()[0]?.body).toEqual({ taskFinish: 'pr' })
    await waitFor(() => expect(trigger()!.dataset.value).toBe('pr'))
    expect(screen.getByText(/This project: Open a PR\./)).not.toBeNull()
    await pick(trigger()!, 'Workspace default')
    await waitFor(() => expect(puts()).toHaveLength(2))
    expect(puts()[1]?.body).toEqual({ taskFinish: null })
    await waitFor(() => expect(trigger()!.dataset.value).toBe('inherit'))
  })
})
