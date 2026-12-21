import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { managerKeys } from '@/api/managers'
import { workspaceQueryKeys } from '@/api/queries'
import type { ManagerActionRequest, ManagerMessage } from '@open-mercato/cezar-api-client'

import { CLAUDE_CONNECTOR_SETTINGS_URL, ConnectorRetryGroupsContext, connectorRetryGroups } from './connector-call-guidance'
import { ActionCard } from './manager-approval'
import { actionMessage, userMessage } from './manager-fixtures'

const retry = vi.hoisted(() => vi.fn(async () => ({ ok: true })))
vi.mock('@/api/managers', async (actual) => ({ ...(await actual<typeof import('@/api/managers')>()), retryManagerConnectorCalls: retry }))

const call = (summary: string, connector = 'claude_ai_Example_Calendar'): ManagerActionRequest => ({
  type: 'connector-call', connector, connectorName: 'Example Calendar', tool: 'create_event', args: { summary },
})
type Action = Extract<ManagerMessage, { kind: 'action' }>
const failed = (seq: number, connectorCall: Action['connectorCall'], status: Action['status'] = 'failed', connector?: string): Action =>
  actionMessage(seq, { action: call(`Event ${seq}`, connector), status, result: 'Example Calendar is temporarily unavailable. Try again when it reconnects.', connectorCall })

function renderCard(message: Action, groups: ReadonlyMap<string, readonly string[]> = new Map()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  client.setQueryData(workspaceQueryKeys.projects, { projects: [], bootProject: 'alpha', projectsDir: '' })
  client.setQueryData(managerKeys.list, { managers: [{ id: 'm1', name: 'Desk' }] })
  render(
    <QueryClientProvider client={client}>
      <ConnectorRetryGroupsContext.Provider value={groups}>
        <ActionCard origin={{ id: 'm1', name: 'Desk' }} message={message} onDecide={vi.fn(async () => ({ ok: true }))} />
      </ConnectorRetryGroupsContext.Provider>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))
  retry.mockClear()
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('connector call guidance', () => {
  it('replaces the raw error with the cause, its fix and Retry, which re-runs that card', async () => {
    renderCard(failed(1, { cause: 'disconnected' }))
    const guide = screen.getByText(/Example Calendar is disconnected\./)
    expect(guide.textContent).toContain('Reconnect it in Claude’s connector settings, then retry.')
    expect(screen.queryByText(/temporarily unavailable/)).toBeNull()
    expect(screen.getByRole('link', { name: /Open connector settings/ }).getAttribute('href')).toBe(CLAUDE_CONNECTOR_SETTINGS_URL)
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(retry).toHaveBeenCalledWith('m1', ['a1']))
  })

  it('words each cause', () => {
    renderCard(failed(1, { cause: 'loading' }))
    expect(screen.getByText(/was still starting when the call ran/)).toBeTruthy()
    expect(screen.queryByRole('link')).toBeNull()
    cleanup()
    // Still starting after a retry may be a removed connector: the settings link shows then.
    renderCard(failed(1, { cause: 'loading', retries: 1 }))
    expect(screen.getByRole('link', { name: /Open connector settings/ }).getAttribute('href')).toBe(CLAUDE_CONNECTOR_SETTINGS_URL)
    cleanup()
    renderCard(failed(1, { cause: 'auth' }))
    expect(screen.getByText(/needs you to sign in again/)).toBeTruthy()
    expect(screen.getByRole('link', { name: /Sign in again/ })).toBeTruthy()
    cleanup()
    renderCard(failed(1, { cause: 'tool' }))
    expect(screen.getByText(/no longer offers create_event/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Manager connectors' })).toBeTruthy()
  })

  it('shows the retry phases, then Done on retry or Still failing', () => {
    renderCard(failed(1, { cause: 'disconnected', phase: 'checking' }, 'running'))
    expect(screen.getByText('Checking connector…')).toBeTruthy()
    expect(screen.getByText('Checking that Example Calendar is connected…')).toBeTruthy()
    cleanup()
    renderCard(failed(1, { cause: 'disconnected', phase: 'retrying' }, 'running'))
    expect(screen.getByText('Running the same call again…')).toBeTruthy()
    cleanup()
    renderCard({ ...failed(1, { retries: 1 }, 'done'), result: 'Added Event 1.' })
    expect(screen.getByText('Done on retry')).toBeTruthy()
    expect(screen.getByText('Added Event 1.')).toBeTruthy()
    cleanup()
    renderCard(failed(1, { cause: 'disconnected', retries: 1 }))
    expect(screen.getByText('Still failing')).toBeTruthy()
    expect(screen.getByText(/^Still failing\. Example Calendar is disconnected\./)).toBeTruthy()
  })

  it('offers Retry all on the last card of a run that failed the same way', async () => {
    renderCard(failed(3, { cause: 'disconnected' }), new Map([['a3', ['a1', 'a2', 'a3']]]))
    const outcome = screen.getByRole('status')
    fireEvent.click(within(outcome).getByRole('button', { name: 'Retry all 3' }))
    await waitFor(() => expect(retry).toHaveBeenCalledWith('m1', ['a1', 'a2', 'a3']))
  })
})

describe('connectorRetryGroups', () => {
  it('groups a turn’s cards by connector and cause, keyed by the last one', () => {
    const groups = connectorRetryGroups([
      userMessage(1),
      failed(2, { cause: 'disconnected' }),
      failed(3, { cause: 'disconnected' }),
      failed(4, { cause: 'auth' }),
      failed(5, { cause: 'disconnected' }, 'failed', 'claude_ai_Other'),
      failed(6, { cause: 'disconnected' }),
      failed(7, { cause: 'disconnected', phase: 'checking' }, 'running'),
      userMessage(8),
      failed(9, { cause: 'disconnected' }),
    ])
    expect([...groups]).toEqual([['a6', ['a2', 'a3', 'a6']]])
  })
})
