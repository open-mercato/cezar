import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { GoalBranchSessionsResponse } from '@open-mercato/cezar-api-client'
import { goalQueryKeys } from '@/api/goals'

import { BranchSessionsView } from './branch-sessions'

const mocks = vi.hoisted(() => ({
  getGoalBranchSessions: vi.fn(),
}))

vi.mock('@/api/goals', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/goals')>()),
  getGoalBranchSessions: mocks.getGoalBranchSessions,
}))

afterEach(cleanup)
beforeEach(() => {
  mocks.getGoalBranchSessions.mockReset()
})

function renderSessions(
  data: GoalBranchSessionsResponse,
  extra: {
    activityFeeds?: Record<string, { recent: Array<{ text: string; at: number }> }>
    onAskSession?: (session: { projectId: string; runId: string; title: string }) => void
  } = {},
) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  client.setQueryData(goalQueryKeys.branchSessions('ws', 'g1', 'acme', 'main-1'), data)
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <BranchSessionsView
          workspaceId="ws"
          goalId="g1"
          projectId="acme"
          runId="main-1"
          activityFeeds={extra.activityFeeds ? { subscribe: () => () => {}, get: () => extra.activityFeeds! } : undefined}
          onAskSession={extra.onAskSession}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('BranchSessionsView (Variant A — Quiet ledger)', () => {
  it('renders totals, active time, shimmering running title without Running chip, hairline activity, and Ask handoff without raw IDs', () => {
    const onAsk = vi.fn()
    renderSessions(
      {
        branch: 'cez/a1b2c3d4',
        prNumber: 418,
        prUrl: 'https://github.com/acme/repo/pull/418',
        prStatus: 'open',
        sessions: [
          {
            projectId: 'acme',
            runId: 'main-1',
            role: 'main',
            title: 'Implement backoff schedule',
            state: 'done',
            runner: 'claude',
            model: 'claude-sonnet-4-6',
            account: 'work-primary',
            inputTokens: 42800,
            outputTokens: 6150,
            cacheReadTokens: 180000,
            cacheCreationTokens: 9400,
            costUsd: 0.42,
            activeMs: 258_000,
            runs: 2,
            startedAt: '2026-12-10T09:12:00.000Z',
            lastFinishedAt: '2026-12-10T09:42:00.000Z',
            lastActivityAt: '2026-12-10T09:42:00.000Z',
          },
          {
            projectId: 'acme',
            runId: 'fix-1',
            role: 'fix',
            title: 'Clamp retry-after header',
            state: 'running',
            runner: 'claude',
            model: 'claude-sonnet-4-6',
            account: 'work-primary',
            inputTokens: 15400,
            outputTokens: 1890,
            cacheReadTokens: 52300,
            costUsd: 0.11,
            activeMs: 69_000,
            runningSince: new Date(Date.now() - 5_000).toISOString(),
            runs: 1,
            startedAt: new Date(Date.now() - 74_000).toISOString(),
            lastActivityAt: new Date().toISOString(),
            currentActivity: 'Seeded activity line',
          },
        ],
        totals: {
          activeMs: 327_000,
          inputTokens: 58200,
          outputTokens: 8040,
          cacheReadTokens: 232300,
          cacheCreationTokens: 9400,
          costUsd: 0.53,
        },
      },
      {
        activityFeeds: {
          'acme/fix-1': { recent: [{ text: 'Running vitest on retry-policy.test.ts', at: Date.now() }] },
        },
        onAskSession: onAsk,
      },
    )

    // No composer or thread inputs inside the Sessions tab.
    expect(document.querySelector('textarea, input')).toBeNull()

    // Totals bar shows active time, tokens, cache, and cost.
    const totals = document.querySelector('[data-slot="branch-sessions-totals"]')!
    expect(totals.textContent).toContain('cez/a1b2c3d4')
    expect(totals.textContent).toContain('2 sessions')
    expect(totals.textContent).toContain('Time')
    expect(totals.textContent).toContain('$0.53')

    const rows = [...document.querySelectorAll<HTMLElement>('[data-slot="branch-session-row"]')]
    expect(rows).toHaveLength(2)

    // Settled row shows active time with continuation count; no Done chip.
    expect(rows[0]!.querySelector('[data-slot="branch-session-state"]')).toBeNull()
    expect(rows[0]!.querySelector('[data-slot="branch-session-timing"]')!.textContent).toContain('4m 18s active (2 runs)')

    // Running row has shimmering title, no Running chip, and live hairline activity from shared feed.
    const runningTitle = rows[1]!.querySelector('[data-slot="branch-session-title"]')!
    expect(runningTitle.className).toContain('shimmer')
    expect(runningTitle.className).toContain('working-shimmer')
    expect(rows[1]!.querySelector('[data-slot="branch-session-state"]')).toBeNull()
    const activity = rows[1]!.querySelector('[data-slot="branch-session-activity"]')!
    expect(activity.textContent).toBe('Running vitest on retry-policy.test.ts')
    expect(activity.className).toContain('border-l-2')

    // Expanding a row shows Started, Last finished, Active time, Cache — and no raw run IDs.
    fireEvent.click(rows[0]!.querySelector('[role="button"]')!)
    const detail = rows[0]!.querySelector('[data-slot="branch-session-detail"]')!
    expect(detail.textContent).toContain('Started')
    expect(detail.textContent).toContain('Last finished')
    expect(detail.textContent).toContain('Active time')
    expect(detail.textContent).toContain('(2 runs)')
    expect(document.body.textContent).not.toContain('main-1')
    expect(document.body.textContent).not.toContain('fix-1')

    // Ask button hands off to the goal chat without toggling expansion.
    const askButtons = screen.getAllByRole('button', { name: 'Ask' })
    fireEvent.click(askButtons[1]!)
    expect(onAsk).toHaveBeenCalledWith({ projectId: 'acme', runId: 'fix-1', title: 'Clamp retry-after header' })
  })

  it('renders a calm empty state when there are zero sessions', () => {
    renderSessions({
      branch: 'cez/empty1',
      sessions: [],
      totals: { activeMs: 0 },
    })
    expect(document.querySelector('[data-slot="branch-sessions-empty"]')).toBeTruthy()
  })
})
