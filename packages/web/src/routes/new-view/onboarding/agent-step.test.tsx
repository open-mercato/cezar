import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AgentStep } from './agent-step'

type Row = { provider: 'claude' | 'codex'; status: 'connected' | 'disconnected' | 'not-installed'; enabled?: boolean }

const api = vi.hoisted(() => ({
  rows: [] as Row[],
  refresh: vi.fn(),
  connect: vi.fn(),
  write: vi.fn(),
}))

vi.mock('@/api/queries', () => ({
  useProviderStatus: () => ({ data: { providers: api.rows } }),
  useAgentProfiles: () => ({ data: { profiles: [], profileCapableProviders: [] } }),
  useRefreshProviderStatus: () => ({ mutate: api.refresh, isPending: false }),
  useConnectAgentAccount: () => ({ mutate: api.connect, isPending: false }),
}))
vi.mock('@/lib/onboarding', () => ({
  hasSignedInAgent: (data: { providers: Row[] } | undefined) => (data ? data.providers.some((r) => r.status === 'connected') : undefined),
  agentSetupRows: () => [{ provider: 'claude', command: 'npm i -g claude', login: 'claude login' }],
}))
vi.mock('@/lib/provider-status', () => ({ RUNNER_ORDER: ['claude', 'codex'] }))
vi.mock('@/components/onboarding-kit', () => ({ useOnboardingWrite: () => api.write }))
vi.mock('@/components/add-account/add-account-dialog', () => ({ AddAccountDialog: () => null }))
vi.mock('@/components/first-run', () => ({ CommandBox: ({ command }: { command: string }) => <code>{command}</code> }))
vi.mock('../new-view-shell', () => ({ useNewViewPhone: () => false }))

const slot = (name: string) => document.querySelector(`[data-slot="${name}"]`) as HTMLButtonElement | null

beforeEach(() => {
  vi.useFakeTimers()
  api.rows = [{ provider: 'claude', status: 'disconnected' }, { provider: 'codex', status: 'not-installed' }]
  api.connect.mockImplementation((_input: unknown, opts: { onSuccess: (r: { opened: boolean }) => void }) => opts.onSuccess({ opened: true }))
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.clearAllMocks()
})

const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })

describe('AgentStep', () => {
  it('gates Next on a signed-in agent, and Skip records the skip and moves on', () => {
    const onNext = vi.fn()
    render(<AgentStep onNext={onNext} />)
    expect(slot('ag-next')!.disabled).toBe(true)
    fireEvent.click(slot('ag-skip')!)
    expect(api.write).toHaveBeenCalledWith({ agentCheckSkipped: true })
    expect(onNext).toHaveBeenCalledTimes(1)
  })

  it('enables Next and hides Skip once an agent is signed in', () => {
    api.rows = [{ provider: 'claude', status: 'connected' }]
    const onNext = vi.fn()
    render(<AgentStep onNext={onNext} />)
    expect(slot('ag-skip')).toBeNull()
    fireEvent.click(slot('ag-next')!)
    expect(onNext).toHaveBeenCalledTimes(1)
  })

  it('polls while the sign-in window is open and stops once the agent is connected', () => {
    const view = render(<AgentStep onNext={vi.fn()} />)
    fireEvent.click(slot('agx-signin-claude')!)
    expect(screen.getByText(/Signing in… finish it in the window that opened/)).toBeTruthy()
    advance(3_000)
    expect(api.refresh).toHaveBeenCalledTimes(1)

    api.rows = [{ provider: 'claude', status: 'connected' }]
    view.rerender(<AgentStep onNext={vi.fn()} />)
    expect(screen.getByText('Signed in')).toBeTruthy()
    api.refresh.mockClear()
    advance(60_000)
    // Neither the sign-in poll nor the idle re-check runs once an agent is signed in.
    expect(api.refresh).not.toHaveBeenCalled()
  })

  it('gives up waiting after 60 sign-in ticks and offers Sign in again', () => {
    render(<AgentStep onNext={vi.fn()} />)
    fireEvent.click(slot('agx-signin-claude')!)
    advance(3_000 * 60)
    expect(screen.queryByText(/Signing in…/)).toBeTruthy()
    advance(3_000)
    expect(screen.queryByText(/Signing in…/)).toBeNull()
    expect(slot('agx-signin-claude')).toBeTruthy()

    // Only the idle 10s re-check is left.
    api.refresh.mockClear()
    advance(30_000)
    expect(api.refresh).toHaveBeenCalledTimes(3)
  })

  it('shows the error and the login command when sign-in cannot start', () => {
    api.connect.mockImplementation((_input: unknown, opts: { onError: (e: Error) => void }) => opts.onError(new Error('Could not open the login')))
    render(<AgentStep onNext={vi.fn()} />)
    fireEvent.click(slot('agx-signin-claude')!)
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toContain('Could not open the login')
    expect(alert.textContent).toContain('claude login')
  })
})
