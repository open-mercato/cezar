import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createQueryClient } from '@/api/query-client'
import type { ApiRun, ChangesPayload, HealthResponse, RepoResponse } from '@open-mercato/cezar-api-client'

import { TaskChangesRoute } from './task-changes'

/**
 * #1286: the URL reveal waits for the diff's ready signal instead of polling the handle for
 * three seconds. The renderer here arrives later than that polling budget.
 */
const gate = vi.hoisted(() => ({ open: false, listeners: new Set<() => void>() }))
vi.mock('@/components/diff', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/diff')>()
  const { useEffect, useState, createElement } = await import('react')
  const LateDiff = (props: React.ComponentProps<typeof actual.Diff>) => {
    const [open, setOpen] = useState(gate.open)
    useEffect(() => {
      const listener = () => setOpen(true)
      gate.listeners.add(listener)
      return () => void gate.listeners.delete(listener)
    }, [])
    return open ? createElement(actual.Diff, props) : null
  }
  return { ...actual, Diff: LateDiff }
})

afterEach(() => {
  vi.useRealTimers()
  cleanup()
  vi.unstubAllGlobals()
  gate.open = false
  gate.listeners.clear()
})

const RUN: ApiRun = {
  id: 'r1',
  title: 'do the thing plz',
  titleSummary: 'Do the thing',
  workflow: 'quick-task',
  task: 'Summarize what this project does.',
  status: 'review',
  createdAt: '2026-07-15T08:00:00.000Z',
  tokensUsed: 0,
  archived: false,
  worktreePath: '/tmp/wt/r1',
  branch: 'cez/abc12345',
  baseBranch: 'main',
  steps: [
    { id: 'task', name: 'Do the task', kind: 'agent', status: 'done', iterations: 1, tokensUsed: 0, sessionId: 's-1' },
  ],
}

const HEALTH: HealthResponse = {
  version: '0.0.0-test',
  runtimeId: '00000000-0000-4000-8000-000000000001',
  projects: [],
  bootProject: 'default',
  repoRoot: '/repo',
  repo: { root: '/repo', branch: 'main', remote: 'git@github.com:acme/demo.git' },
  checks: [],
  defaultRunner: 'claude',
  forge: { kind: 'github', available: true },
  capabilities: { localHandoff: true, terminal: false, designMode: false, tokenMetrics: true, tokenUsageMetrics: true, costMetrics: true, followups: false, phonePairing: false, singleProject: false, automations: false, webhooks: false, dispatch: false, fileEdit: false },
}

/** The PROJECT-scoped `/repo` answer. The remote that gates Push is read from here rather than
 *  from `health.repo`, which describes the boot folder only (#791). */
const REPO: RepoResponse = {
  info: { root: '/repo', branch: 'main', remote: 'git@github.com:acme/demo.git' },
  status: [],
  log: [],
  branches: ['main'],
  checkedOutElsewhere: {},
  baseBranch: null,
}

const CHANGES: ChangesPayload = {
  files: [
    {
      path: 'notes.md',
      status: 'added',
      adds: 2,
      dels: 0,
      binary: false,
      patch: 'diff --git a/notes.md b/notes.md\n--- /dev/null\n+++ b/notes.md\n@@ -0,0 +1,2 @@\n+one\n+two\n',
    },
    {
      path: 'src/util/a.ts',
      status: 'modified',
      adds: 3,
      dels: 1,
      binary: false,
      patch:
        'diff --git a/src/util/a.ts b/src/util/a.ts\n--- a/src/util/a.ts\n+++ b/src/util/a.ts\n@@ -1,2 +1,4 @@\n context\n-gone\n+one\n+two\n+three\n',
    },
  ],
  stat: { adds: 5, dels: 1, files: 2 },
}

interface SentRequest {
  path: string
  method: string
  body: unknown
}

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

/** Fetch stub in the house style (review-panel.test.tsx): records requests, serves the run,
 *  health and changes fixtures, and lets a test override specific `METHOD path` keys. */
function stubFetch(overrides: Record<string, () => Response> = {}): SentRequest[] {
  const sent: SentRequest[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const path = String(input)
      const method = init.method ?? 'GET'
      sent.push({ path, method, body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined })
      const override = overrides[`${method} ${path}`]
      if (override) return override()
      if (method === 'GET' && path === '/api/v1/runs/r1') return jsonResponse(RUN)
      if (method === 'GET' && path === '/api/v1/runs/r1/changes') return jsonResponse(CHANGES)
      if (method === 'GET' && path === '/api/v1/runs/r1/git/status') return jsonResponse({ uncommitted: 2, unpushed: null })
      if (method === 'GET' && path === '/api/v1/health') return jsonResponse(HEALTH)
      if (method === 'GET' && path === '/api/v1/repo') return jsonResponse(REPO)
      if (method === 'GET' && path === '/api/v1/runs') return jsonResponse([])
      return jsonResponse({})
    }),
  )
  return sent
}


describe('the Changes tab reveal from the URL', () => {
  it('reveals once when the renderer arrives later than the old polling budget', async () => {
    stubFetch()
    // Only intervals are faked: the old polling's whole budget passes at once, nothing else moves.
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter initialEntries={['/tasks/r1/changes?file=src%2Futil%2Fa.ts&side=new&line=3']}>
          <Routes>
            <Route path="/tasks/:id/changes" element={<TaskChangesRoute />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    // Past both 40 × 75 ms polling stages the effects used to give up after.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300))
      await vi.advanceTimersByTimeAsync(10_000)
    })
    vi.useRealTimers()
    expect(document.querySelector('[data-flash="true"]')).toBeNull()
    act(() => {
      gate.open = true
      gate.listeners.forEach((listener) => listener())
    })
    await waitFor(() => expect(document.querySelectorAll('[data-flash="true"]')).toHaveLength(1), { timeout: 3000 })
    expect(document.querySelector<HTMLElement>('[data-flash="true"]')?.dataset.newLine).toBe('3')
  })
})
