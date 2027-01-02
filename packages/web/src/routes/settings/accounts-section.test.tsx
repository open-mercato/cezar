import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter, useNavigate } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { queryKeys, workspaceQueryKeys } from '@/api/queries'
import { createQueryClient } from '@/api/query-client'
import type { AgentProfile, AgentProfilesResponse } from '@open-mercato/cezar-api-client'
import { Toaster, onDangerToast, resetToasts } from '@/components/ui/toaster'
import { AppRoutes } from '@/routes'
import { ThemeProvider } from '@/components/theme-provider'
import { AddAccountProvider } from '@/components/add-account/add-account-host'
import { ApiKeyForm } from '@/components/add-account/api-key-form'
import { applyAgentLoginEvent } from '@/api/agent-login'

/**
 * Global settings → Agent accounts (spec `.ai/specs/2026-07-29-agent-profiles.md`).
 *
 * What this pins, in order of how easy each is to break:
 *
 * - the DISCOVERED account carries no Rename/Remove — it is a fact, not a setting;
 * - a folder the CLI has not created yet is listed honestly, not refused;
 * - Remove says out loud that nothing on disk is deleted, because "Remove" next to a path reads
 *   as "delete my folder";
 * - hosted mode shows no paths at all.
 */

const profile = (over: Partial<AgentProfile> & Pick<AgentProfile, 'id'>): AgentProfile => ({
  provider: 'claude',
  label: over.id,
  configDir: `~/.claude-${over.id}`,
  path: `/home/u/.claude-${over.id}`,
  exists: true,
  looksValid: true,
  isDefault: false,
  status: { provider: 'claude', status: 'connected' },
  files: [],
  ...over,
})

const DEFAULTS: AgentProfile[] = [
  profile({ id: 'default', label: 'Default', configDir: '/home/u/.claude', path: '/home/u/.claude', isDefault: true }),
  profile({
    id: 'default',
    provider: 'codex',
    label: 'Default',
    configDir: '/home/u/.codex',
    path: '/home/u/.codex',
    isDefault: true,
    status: { provider: 'codex', status: 'disconnected' },
    files: [],
  }),
]

let requests: Array<{ method: string; url: string; body?: unknown }> = []
/** Every `…/details` GET — used to prove none happens until the row is expanded. */
let detailReads: string[] = []
/** Every `…/status` GET — the listing must never carry auth, so each row asks for its own. */
let statusReads: string[] = []

function serve(
  response: AgentProfilesResponse,
  options: {
    deleteStatus?: number
    deleteError?: string
    createStatus?: number
    createError?: string
    details?: unknown
    openStatus?: number
    openError?: string
    targets?: unknown
    status?: unknown
    connect?: { status: number; body: unknown }
    apiKey?: {
      replaceProblem?: string
      recheckProblem?: string
      signOutWarning?: string
      inferenceRequired?: boolean
      modelRefreshProblem?: 'invalid-key' | 'no-credit'
    }
    cursorModels?: { source: 'live' | 'cache' | 'unavailable'; stale: boolean; models: Array<{ id: string; label: string; description: string }> }
  } = {},
) {
  requests = []
  detailReads = []
  statusReads = []
  let state = response
  const json = (payload: unknown, status = 200) =>
    new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined
      requests.push({ method, url, body })
      if (url === '/api/v1/providers/status') return json({ providers: state.profiles.map((p) => p.status ?? { provider: p.provider, status: 'unknown' }) })
      if (url === '/api/v1/workspace/agent-profiles' && method === 'GET') return json(state)
      const keyRoute = url.match(/\/agent-profiles\/([^/]+)\/api-key(?:\/recheck)?$/)
      if (keyRoute) {
        const account = state.profiles.find((p) => p.id === keyRoute[1])!
        if (method === 'PUT' && options.apiKey?.replaceProblem) return json({ problem: options.apiKey.replaceProblem }, 422)
        if (method === 'POST' && options.apiKey?.recheckProblem) return json({ problem: options.apiKey.recheckProblem }, 422)
        if (method === 'POST' && !body?.model) return json({ problem: 'model-required' }, 422)
        const { lastFour: _lastFour, ...apiKey } = account.apiKey!
        const updated: AgentProfile = {
          ...account,
          apiKey: method === 'DELETE' ? { ...apiKey, state: 'signed-out' } : { ...account.apiKey!, state: 'connected' },
        }
        state = { ...state, profiles: state.profiles.map((p) => p.id === account.id ? updated : p) }
        return json({ profile: updated, ...(method === 'DELETE' && options.apiKey?.signOutWarning ? { warning: options.apiKey.signOutWarning } : {}) })
      }
      if (url.startsWith('/api/v1/workspace/agent-profiles/') && method === 'DELETE') {
        if (options.deleteStatus) return json({ error: options.deleteError }, options.deleteStatus)
        const id = url.split('/').pop()!
        state = { ...state, profiles: state.profiles.filter((p) => p.isDefault || p.id !== id) }
        return json({ removed: true, id })
      }
      if (url.startsWith('/api/v1/workspace/agent-profiles/') && method === 'PATCH') {
        const id = url.split('/').pop()!
        state = {
          ...state,
          profiles: state.profiles.map((p) =>
            !p.isDefault && p.id === id ? { ...p, label: String(body?.label ?? p.label) } : p,
          ),
        }
        return json({ profile: state.profiles.find((p) => !p.isDefault && p.id === id) })
      }
      if (url === '/api/v1/workspace/agent-profiles' && method === 'POST') {
        if (options.createStatus) return json({ error: options.createError }, options.createStatus)
        if (body?.managed) {
          const made = profile({
            id: 'work',
            label: String(body.label ?? 'work'),
            configDir: '/home/u/.cezar/agent-homes/claude/work',
            path: '/home/u/.cezar/agent-homes/claude/work',
            provider: body.provider as AgentProfile['provider'],
            managed: true,
            pending: true,
          })
          state = { ...state, profiles: [...state.profiles, made] }
          return json({ profile: made }, 201)
        }
        const created = profile({
          id: 'added',
          label: String(body?.label ?? 'added'),
          configDir: String(body?.configDir),
          path: String(body?.configDir).replace('~', '/home/u'),
          provider: body?.provider as AgentProfile['provider'],
        })
        state = { ...state, profiles: [...state.profiles, created] }
        return json({ profile: created }, 201)
      }
      if (url.includes('/agent-profiles/') && url.endsWith('/details') && method === 'GET') {
        detailReads.push(url)
        return json(options.details ?? { available: true, fields: [
          { label: 'Email', value: 'me@example.com' },
          { label: 'Organization', value: "me@example.com's Organization" },
        ] })
      }
      if (url.includes('/agent-profiles/') && url.endsWith('/open') && method === 'POST') {
        if (options.openStatus) return json({ error: options.openError }, options.openStatus)
        return json({ opened: true, path: '/home/u/.claude/settings.json' })
      }
      if (url.includes('/agent-profiles/') && url.includes('/status') && method === 'GET') {
        statusReads.push(url)
        return json({
          status: options.status ?? { provider: 'claude', status: 'connected' },
          ...(url.endsWith('recheck=1') && options.apiKey?.inferenceRequired ? { inferenceRequired: true } : {}),
          ...(url.endsWith('recheck=1') && options.apiKey?.modelRefreshProblem
            ? { modelRefreshProblem: options.apiKey.modelRefreshProblem }
            : {}),
        })
      }
      if (url === '/api/v1/providers/login' && method === 'POST') {
        return json({ sessionId: 's1', provider: body?.provider, profileId: body?.profileId, method: 'browser', phase: 'starting' })
      }
      if (url === '/api/v1/providers/login/s1' && method === 'DELETE') {
        return json({ sessionId: 's1', provider: 'claude', profileId: 'work', method: 'browser', phase: 'cancelled' })
      }
      if (url === '/api/v1/providers/connect' && options.connect) {
        return json(options.connect.body, options.connect.status)
      }
      if (url.endsWith('/open-targets') && method === 'GET') {
        return json({ targets: options.targets ?? [
          { id: 'finder', label: 'Finder', icon: 'folder' },
          { id: 'terminal', label: 'Terminal', icon: 'terminal' },
          { id: 'vscode', label: 'VS Code', icon: 'vscode' },
          { id: 'cli:claude', label: 'Claude CLI', icon: 'claude' },
        ] })
      }
      if (url.startsWith('/api/v1/fs/browse') && method === 'GET') {
        return json({
          path: '/home/u',
          parent: null,
          dirs: [{ name: '.claude-second', path: '/home/u/.claude-second', isRepo: false }],
          truncated: false,
        })
      }
      if (url === '/api/v1/projects' && method === 'GET') {
        return json({ projects: [], bootProject: 'boot', projectsDir: '~/cezar/projects' })
      }
      if (String(input).startsWith('/api/v1/models?runner=')) {
        const runner = String(input).includes('cursor') ? 'cursor' : 'codex'
        if (runner === 'cursor' && options.cursorModels) return json({ runner, ...options.cursorModels })
        return json({ runner, models: [], source: 'unavailable', stale: false })
      }
      return new Promise<never>(() => {})
    }),
  )
}

/** Navigates the mounted router to another `?agent=` — what back/forward does. */
function AgentParamProbe() {
  const navigate = useNavigate()
  return (
    <button type="button" onClick={() => navigate('/settings/global/agents?agent=codex')}>
      go codex
    </button>
  )
}

let lastClient: ReturnType<typeof createQueryClient> | undefined
/** The client the last `renderAccounts` mounted, for pushing SSE frames into it. */
const currentClient = () => lastClient!

function renderAccounts(
  entry = '/settings/global/accounts',
  extra: ReactNode = null,
  localHandoff: boolean | null = true,
) {
  const client = createQueryClient()
  lastClient = client
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } })
  if (localHandoff !== null) client.setQueryData(queryKeys.health, {
    bootProject: 'boot',
    // The install/version rows come from the health probe — the one place a version can honestly
    // come from. Codex is present but UNAVAILABLE, which is "not installed"; an agent missing
    // from `checks` entirely is a different state ("Checking…") and must not be conflated.
    checks: [
      { name: 'claude', available: true, version: '2.1.220' },
      { name: 'codex', available: false, hint: 'optional: install the Codex CLI' },
    ],
    capabilities: { localHandoff },
  })
  client.setQueryData(workspaceQueryKeys.projects, {
    projects: [],
    bootProject: 'boot',
    projectsDir: '~/cezar/projects',
  })
  render(
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <MemoryRouter initialEntries={[entry]}>
          <AddAccountProvider>
            <AppRoutes />
            {extra}
            <Toaster />
          </AddAccountProvider>
        </MemoryRouter>
      </ThemeProvider>
    </QueryClientProvider>,
  )
}

const rows = () => [...document.querySelectorAll('[data-slot="account-row"]')]
/** The "Installed on this machine" rows, in the order the card lists them. */
const agentRows = () =>
  [...document.querySelectorAll('[data-slot="accounts-provider-row"]')].map((el) => el.getAttribute('data-provider'))
const agentRow = (provider: string) =>
  document.querySelector(`[data-slot="accounts-provider-row"][data-provider="${provider}"]`)?.closest('[data-slot="accounts-provider"]') ?? null
const showNotInstalled = () => document.querySelector<HTMLButtonElement>('[data-action="accounts-show-not-installed"]')
const rowFor = (id: string) => document.querySelector(`[data-slot="account-row"][data-account="${id}"]`)

/** Radix Select in jsdom: open from the keyboard, pick with a click on the option. */
async function pick(trigger: HTMLElement, option: string | RegExp) {
  fireEvent.keyDown(trigger, { key: 'ArrowDown' })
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

describe('Cursor connection', () => {
  function serveCursor(state: 'connected' | 'disconnected' | 'not-installed' | 'unknown' = 'connected', options: Parameters<typeof serve>[1] = {}) {
    serve({ editable: true, profileCapableProviders: ['claude', 'codex'], selections: {}, defaults: {}, profiles: [
      profile({ id: 'default', provider: 'cursor', isDefault: true, status: { provider: 'cursor', status: state } }),
    ] }, { status: { provider: 'cursor', status: state }, ...options })
  }

  it('gives a connected Cursor user sign-in, verification, live models, and a new-task action', async () => {
    serveCursor('connected', {
      connect: { status: 200, body: { opened: true, command: 'cursor-agent login' } },
      cursorModels: { source: 'live', stale: false, models: [{ id: 'composer-2.5', label: 'Composer 2.5', description: '' }] },
    })
    renderAccounts()
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in again' }))
    await screen.findByText(/Finish signing in with Cursor/)
    expect(requests.find((r) => r.url === '/api/v1/providers/connect')?.body).toEqual({ provider: 'cursor', reconnect: true })
    expect(await screen.findByText('Composer 2.5')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'New task with Cursor' }).getAttribute('href')).toBe('/new?runner=cursor')
    expect(screen.getByText(/attaching or listing existing Cloud Agent sessions is not supported/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Verify connection' }))
    await waitFor(() => expect(statusReads.some((url) => url.includes('recheck=1'))).toBe(true))
    await waitFor(() => expect(requests.filter((r) => r.url === '/api/v1/models?runner=cursor').length).toBeGreaterThan(1))
    expect(await screen.findByText('Cursor connection check: connected.')).toBeTruthy()
  })

  it.each(['disconnected', 'unknown'] as const)('offers sign-in for a %s CLI and retains the manual command on failure', async (state) => {
    serveCursor(state, { connect: { status: 409, body: { error: 'No terminal emulator could be opened. Run this command manually.', command: '/opt/cursor-agent login' } } })
    renderAccounts()
    fireEvent.click(await screen.findByRole('button', { name: 'Connect Cursor account' }))
    expect(await screen.findByText('/opt/cursor-agent login')).toBeTruthy()
    expect(screen.getByText(/No terminal emulator could be opened/)).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'New task with Cursor' })).toBeNull()
  })

  it('explains installation when CLI is missing without opening a doomed login', async () => {
    serveCursor('not-installed')
    renderAccounts()
    expect(await screen.findByRole('link', { name: 'Installation help' })).toBeTruthy()
    expect(screen.getByText(/Install Cursor CLI on the machine running Cezar/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Connect Cursor account' })).toBeNull()
  })

  it('keeps verification useful when models are unavailable', async () => {
    serveCursor()
    renderAccounts()
    expect(await screen.findByText(/Models could not be verified/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Verify connection' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Sign-in help' }).getAttribute('href')).toContain('/authentication')
  })

  it('explains how to enable a connected Cursor without offering a task that would select another runner', async () => {
    serve({ editable: true, profileCapableProviders: [], selections: {}, defaults: {}, profiles: [
      profile({ id: 'default', provider: 'cursor', isDefault: true, status: { provider: 'cursor', status: 'connected', enabled: false } }),
    ] })
    renderAccounts()
    expect(await screen.findByText(/Cursor is disabled for tasks/)).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'New task with Cursor' })).toBeNull()
    expect(screen.getByRole('link', { name: 'Open task agent settings' }).getAttribute('href')).toBe('/settings/agents')
  })

  it('shows host-side login instructions when local handoff is unavailable', async () => {
    serveCursor('disconnected')
    renderAccounts('/settings/global/accounts', null, false)
    expect(await screen.findByText(/Sign in on the machine hosting Cezar/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Connect Cursor account' })).toBeNull()
    expect(requests.some((r) => r.url === '/api/v1/providers/connect')).toBe(false)
  })
})

/**
 * Rename and Remove live inside "Show details", not on the collapsed row: a row is a reading
 * surface, and a destructive action on it sits one stray click away from a list you scan. So every
 * management assertion below opens the panel first — and the guards that those controls are ABSENT
 * check them with the panel open, or they would pass for the wrong reason.
 */
const openDetails = async (id: string) => {
  const row = await waitFor(() => {
    expect(rowFor(id)).not.toBeNull()
    return rowFor(id)!
  })
  fireEvent.click(row.querySelector('[data-action="account-details-toggle"]')!)
  await waitFor(() => expect(row.querySelector('[data-slot="account-details"]')).not.toBeNull())
  return row
}

describe('API-key account checks', () => {
  const gateway = (state: NonNullable<AgentProfile['apiKey']>['state']): AgentProfilesResponse => ({
    editable: true, profileCapableProviders: ['claude', 'codex'], defaults: {}, selections: {},
    profiles: [profile({
      id: 'gateway', provider: 'codex', managed: true,
      apiKey: { endpoint: 'https://gateway.example.test/v1', state, models: ['vendor/model-a', 'vendor/model-b'], lastFour: '1234' },
    })],
  })

  it('asks for confirmation before retrying enrollment with a paid model check', async () => {
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body))
      return Response.json(body.allowInference ? { profile: gateway('connected').profiles[0] } : { problem: 'no-models' },
        { status: body.allowInference ? 201 : 422 })
    })
    vi.stubGlobal('fetch', fetcher)
    const onSaved = vi.fn()
    render(
      <QueryClientProvider client={createQueryClient()}>
        <ApiKeyForm provider="codex" onBack={() => {}} onSaved={onSaved} />
      </QueryClientProvider>,
    )
    const key = screen.getByLabelText('API key', { exact: true })
    fireEvent.change(key, { target: { value: 'fixture-enrollment-key' } })
    fireEvent.click(screen.getByRole('button', { name: 'Check and connect' }))
    await screen.findByRole('alert')
    fireEvent.change(screen.getByLabelText('Model ID'), { target: { value: 'vendor/model-a' } })
    fireEvent.submit(key.closest('form')!)
    expect(fetcher).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('checkbox', { name: 'Run a short billable model check' }))
    fireEvent.click(screen.getByRole('button', { name: 'Check model and connect' }))
    await waitFor(() => expect(onSaved).toHaveBeenCalledOnce())
    expect(JSON.parse(String(fetcher.mock.calls[1]?.[1]?.body))).toMatchObject({ model: 'vendor/model-a', allowInference: true })
  })

  it('discloses billing and requires consent before submitting a replacement key', async () => {
    serve(gateway('connected'), { apiKey: { replaceProblem: 'no-credit' } })
    renderAccounts()
    const row = await openDetails('gateway')
    fireEvent.click(within(row as HTMLElement).getByRole('button', { name: 'Replace key' }))
    const dialog = within(await screen.findByRole('dialog'))
    const key = dialog.getByLabelText('API key', { exact: true })
    fireEvent.change(key, { target: { value: 'fixture-replacement-key' } })
    fireEvent.change(dialog.getByLabelText('Model ID'), { target: { value: 'manager/selected-model' } })
    expect(dialog.getByText(/may bill .* 16 output tokens/)).toBeTruthy()
    fireEvent.submit(key.closest('form')!)
    expect(requests.some((r) => r.method === 'PUT' && r.url.endsWith('/api-key'))).toBe(false)
    fireEvent.click(dialog.getByRole('checkbox', { name: 'Run a short billable model check' }))
    fireEvent.click(dialog.getByRole('button', { name: 'Check and save key' }))
    expect((await dialog.findByRole('alert')).textContent).toContain('The saved key is unchanged.')
    expect(requests.find((r) => r.method === 'PUT' && r.url.endsWith('/api-key'))?.body).toMatchObject({
      allowInference: true, model: 'manager/selected-model',
    })
  })

  it.each([
    ['no-credit', 'Check credit'],
    ['key-rejected', 'Check API key'],
  ] as const)('uses an explicitly confirmed inference probe to recover %s', async (state, button) => {
    serve(gateway(state))
    renderAccounts()
    fireEvent.click(await screen.findByRole('button', { name: button }))
    const dialog = within(await screen.findByRole('dialog'))
    expect(dialog.getByText(/may bill .* 16 output tokens/)).toBeTruthy()
    expect(requests.some((r) => r.url.endsWith('/api-key/recheck'))).toBe(false)
    fireEvent.click(dialog.getByRole('button', { name: 'Run billable check' }))
    expect((await dialog.findByRole('alert')).textContent).toContain('Enter the ID of a model')
    expect((dialog.getByLabelText('Model ID') as HTMLInputElement).required).toBe(true)
    fireEvent.change(dialog.getByLabelText('Model ID'), { target: { value: 'manager/chosen-model' } })
    fireEvent.click(dialog.getByRole('button', { name: 'Run billable check' }))
    await screen.findByText('Signed in · API key')
    expect(requests.filter((r) => r.method === 'POST' && r.url.endsWith('/api-key/recheck')).map((r) => r.body)).toEqual([
      { allowInference: true },
      { allowInference: true, model: 'manager/chosen-model' },
    ])
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('keeps an inference-only account connected and offers a separately confirmed paid check', async () => {
    serve(gateway('connected'), {
      status: { provider: 'codex', status: 'connected' },
      apiKey: { inferenceRequired: true },
    })
    renderAccounts()
    fireEvent.click(await screen.findByRole('button', { name: 'Refresh models' }))
    const paidCheck = await screen.findByRole('button', { name: 'Check with a model' })
    expect(screen.getByText('Signed in · API key')).toBeTruthy()
    expect(screen.getByText('The endpoint didn’t return a model list.')).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(paidCheck)
    const dialog = within(await screen.findByRole('dialog'))
    expect(dialog.getByText(/may bill .* 16 output tokens/)).toBeTruthy()
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }))
    expect(requests.some((r) => r.url.endsWith('/api-key/recheck'))).toBe(false)

    fireEvent.click(paidCheck)
    const confirmed = within(await screen.findByRole('dialog'))
    fireEvent.change(confirmed.getByLabelText('Model ID'), { target: { value: 'vendor/model-a' } })
    fireEvent.click(confirmed.getByRole('button', { name: 'Run billable check' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(statusReads).toEqual(['/api/v1/workspace/agent-profiles/gateway/status?refresh=1&recheck=1'])
    expect(requests.filter((r) => r.method === 'POST' && r.url.endsWith('/api-key/recheck')).map((r) => r.body)).toEqual([
      { allowInference: true, model: 'vendor/model-a' },
    ])
    expect(screen.getByText('Signed in · API key')).toBeTruthy()
  })

  it.each([
    ['invalid-key', 'The model catalog rejected this key.'],
    ['no-credit', 'The model catalog reported no credit.'],
  ] as const)('shows the %s outcome after catalog refresh without changing sign-in', async (modelRefreshProblem, message) => {
    serve(gateway('connected'), {
      status: { provider: 'codex', status: 'connected' },
      apiKey: { modelRefreshProblem },
    })
    renderAccounts()
    fireEvent.click(await screen.findByRole('button', { name: 'Refresh models' }))
    expect(await screen.findByText(message)).toBeTruthy()
    expect(screen.getByText('Signed in · API key')).toBeTruthy()
    expect(requests.some((r) => r.url.endsWith('/api-key/recheck'))).toBe(false)
  })

  it('points to key replacement when a credit check rejects the saved key', async () => {
    serve(gateway('no-credit'), { apiKey: { recheckProblem: 'invalid-key' } })
    renderAccounts()
    fireEvent.click(await screen.findByRole('button', { name: 'Check credit' }))
    const dialog = within(await screen.findByRole('dialog'))
    fireEvent.click(dialog.getByRole('button', { name: 'Run billable check' }))
    expect((await dialog.findByRole('alert')).textContent).toMatch(/replace key/i)
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByText('No credit')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Replace key' })).toBeTruthy()
  })

  it('shows signed-out state and the config warning when credential revocation succeeds', async () => {
    const warning = 'The saved key was removed, but the endpoint could not be removed from the account config.'
    serve(gateway('connected'), { apiKey: { signOutWarning: warning } })
    renderAccounts()
    const row = await openDetails('gateway')
    fireEvent.click(within(row as HTMLElement).getByRole('button', { name: 'Sign out' }))
    const confirm = within(await screen.findByRole('alertdialog'))
    fireEvent.click(confirm.getByRole('button', { name: 'Sign out' }))
    await screen.findByText('Signed out')
    expect(await screen.findByText(warning)).toBeTruthy()
  })
})

describe('the agent accounts section', () => {
  it('unfolds the not-installed agent named by ?agent= — the Tools menu\'s "Set up" deep link', async () => {
    serve({ editable: true, profileCapableProviders: ['claude', 'codex'], defaults: {}, selections: {}, profiles: DEFAULTS })
    renderAccounts('/settings/global/accounts?agent=codex')
    // The old page's URL still lands here, on the Accounts card.
    await waitFor(() => expect(agentRow('codex')).not.toBeNull())
    expect(agentRow('codex')?.textContent).toContain('@openai/codex')
    expect(showNotInstalled()?.textContent).toBe('Hide 1 not installed')
  })

  it('scrolls to and highlights the row ?agent= names, not the top of the card', async () => {
    serve({ editable: true, profileCapableProviders: ['claude', 'codex'], defaults: {}, selections: {}, profiles: DEFAULTS })
    const scrolled: Element[] = []
    Element.prototype.scrollIntoView = vi.fn(function (this: Element) {
      scrolled.push(this)
    })
    renderAccounts('/settings/global/accounts?agent=codex')
    await waitFor(() => expect(scrolled.map((el) => el.id)).toContain('agent-codex'))
    // The shell's `#accounts` scroll runs first; the row's scroll lands after it.
    expect(scrolled.at(-1)?.id).toBe('agent-codex')
    const row = document.getElementById('agent-codex')!
    expect(row.getAttribute('data-slot')).toBe('accounts-provider')
    expect(row.hasAttribute('data-highlighted')).toBe(true)
    expect(agentRow('claude')?.hasAttribute('data-highlighted')).toBe(false)
  })

  it('an unknown or absent ?agent= keeps the not-installed agents folded', async () => {
    const data: AgentProfilesResponse = { editable: true, profileCapableProviders: ['claude', 'codex'], defaults: {}, selections: {}, profiles: DEFAULTS }
    serve(data)
    renderAccounts('/settings/global/accounts?agent=bogus')
    await waitFor(() => expect(agentRow('claude')).not.toBeNull())
    expect(agentRow('codex')).toBeNull()
    cleanup()

    serve(data)
    renderAccounts('/settings/global/accounts', <AgentParamProbe />)
    await waitFor(() => expect(agentRow('claude')).not.toBeNull())
    expect(agentRow('codex')).toBeNull()
    // A changed `?agent=` on the SAME mounted pane (back/forward) is honoured too.
    fireEvent.click(screen.getByRole('button', { name: 'go codex' }))
    await waitFor(() => expect(agentRow('codex')).not.toBeNull())
  })

  it('lists the discovered account with no edit controls at all', async () => {
    serve({ editable: true, profileCapableProviders: ['claude', 'codex'],
      defaults: {},
      selections: {}, profiles: DEFAULTS })
    renderAccounts()

    // Every agent's logins on one card: the claude and codex discovered accounts.
    await waitFor(() => expect(rows()).toHaveLength(2))
    expect(rows().map((row) => row.getAttribute('data-provider'))).toEqual(['claude', 'codex'])
    expect(document.body.textContent).toContain('discovered')
    // The discovered profile is what cezar found — a Rename or Remove would imply a setting. Checked
    // with the panel OPEN, since that is now the only place either could appear.
    await openDetails('default')
    expect(document.querySelector('[data-slot="account-manage"]')).toBeNull()
    expect(document.querySelector('[data-action="account-rename"]')).toBeNull()
    expect(document.querySelector('[data-action="account-remove"]')).toBeNull()
  })

  it('shows an extra account with its folder as the user wrote it', async () => {
    serve({
      defaults: {},
      editable: true,
      profileCapableProviders: ['claude', 'codex'],
      selections: {},
      profiles: [...DEFAULTS, profile({ id: 'klaudiusz', label: 'Klaudiusz' })],
    })
    renderAccounts()

    await waitFor(() => expect(rowFor('klaudiusz')).not.toBeNull())
    const row = rowFor('klaudiusz')!
    // Stored spelling in the text, the expanded absolute path only in the tooltip — a Tooltip,
    // not a native `title` (checklist: native title only on external links).
    const path = row.querySelector<HTMLElement>('[data-slot="account-path"]')!
    expect(path.textContent).toBe('~/.claude-klaudiusz')
    expect(path.getAttribute('title')).toBeNull()
    fireEvent.pointerMove(path)
    fireEvent.focus(path)
    // Radix mounts the tooltip text twice (a visually hidden copy for assistive tech), so the
    // text is checked with `toContain`.
    await waitFor(() =>
      expect(document.querySelector('[data-slot="icon-tooltip"]')?.textContent).toContain('/home/u/.claude-klaudiusz'),
    )
  })

  it('says a not-yet-created folder is fine, rather than showing it as broken', async () => {
    serve({
      defaults: {},
      editable: true,
      profileCapableProviders: ['claude', 'codex'],
      selections: {},
      profiles: [...DEFAULTS, profile({ id: 'later', exists: false, looksValid: false })],
    })
    renderAccounts()

    await waitFor(() => expect(rowFor('later')).not.toBeNull())
    const row = rowFor('later')!
    expect(row.querySelector('[data-slot="account-missing"]')?.textContent).toContain(
      'Connect will make it',
    )
  })

  it('flags an unrecognised folder without refusing it', async () => {
    serve({
      defaults: {},
      editable: true,
      profileCapableProviders: ['claude', 'codex'],
      selections: {},
      profiles: [...DEFAULTS, profile({ id: 'odd', exists: true, looksValid: false })],
    })
    renderAccounts()

    await waitFor(() => expect(rowFor('odd')).not.toBeNull())
    expect(rowFor('odd')!.querySelector('[data-slot="account-unrecognised"]')).not.toBeNull()
    // Still fully usable — the flow is add → Connect → the CLI writes the folder.
    const row = await openDetails('odd')
    expect(row.querySelector('[data-action="account-remove"]')).not.toBeNull()
  })

  /**
   * How a user actually signs a second account in. This is the gap that let the whole affordance
   * ship missing: the pane was thoroughly tested for rename, remove, details, open and selection,
   * and never asked how anyone logs in — while three separate strings told them to press Connect.
   */
  describe('signing an account in', () => {
    it('offers Connect on an account that is not signed in, aimed at THAT account', async () => {
      serve({
        editable: true,
        profileCapableProviders: ['claude', 'codex'],
        selections: {},
        defaults: {},
        profiles: [...DEFAULTS, profile({
          id: 'klaudiusz',
          label: 'Klaudiusz',
          status: { provider: 'claude', status: 'disconnected' },
        })],
      })
      renderAccounts()

      const row = await waitFor(() => {
        expect(rowFor('klaudiusz')).not.toBeNull()
        return rowFor('klaudiusz')!
      })
      fireEvent.click(row.querySelector('[data-action="account-connect"]')!)

      await waitFor(() => expect(requests.some((r) => r.url === '/api/v1/providers/connect')).toBe(true))
      // `profileId` is the whole point: without it the server signs the user into the DISCOVERED
      // account and reports success, which is the failure that made this a merge blocker.
      expect(requests.find((r) => r.url === '/api/v1/providers/connect')?.body).toEqual({
        provider: 'claude',
        profileId: 'klaudiusz',
      })
    })

    it('sends no profileId for the discovered account — it has no stored id', async () => {
      serve({
        editable: true,
        profileCapableProviders: ['claude', 'codex'],
        selections: {},
        defaults: {},
        profiles: [profile({
          id: 'default',
          label: 'Default',
          isDefault: true,
          status: { provider: 'claude', status: 'disconnected' },
        })],
      })
      renderAccounts()

      const row = await waitFor(() => {
        expect(rowFor('default')).not.toBeNull()
        return rowFor('default')!
      })
      fireEvent.click(row.querySelector('[data-action="account-connect"]')!)

      await waitFor(() => expect(requests.some((r) => r.url === '/api/v1/providers/connect')).toBe(true))
      expect(requests.find((r) => r.url === '/api/v1/providers/connect')?.body).toEqual({
        provider: 'claude',
      })
    })

    // telemetry 23976d8d / 77825860 / d655679e: Connect on a CLI that is not installed could only
    // ever 409 with the install hint, and that expected answer was reported as an error.
    it('shows the install hint instead of Connect when the CLI is not installed', async () => {
      serve({
        editable: true,
        profileCapableProviders: ['claude', 'codex'],
        selections: {},
        defaults: {},
        profiles: [...DEFAULTS, profile({
          id: 'klaudiusz',
          status: { provider: 'claude', status: 'not-installed', hint: 'Install Claude Code, then run `claude auth login`.' },
        })],
      })
      renderAccounts()

      const row = await waitFor(() => {
        const found = rowFor('klaudiusz')
        expect(found?.querySelector('[data-slot="account-install-hint"]')).toBeTruthy()
        return found!
      })
      expect(row.querySelector('[data-slot="account-install-hint"]')?.textContent).toContain('Install Claude Code')
      expect(row.querySelector('[data-action="account-connect"]')).toBeNull()
    })

    it('shows a login it could not open, with its command, without reporting it as an error', async () => {
      serve(
        {
          editable: true,
          profileCapableProviders: ['claude', 'codex'],
          selections: {},
          defaults: {},
          profiles: [...DEFAULTS, profile({ id: 'klaudiusz', status: { provider: 'claude', status: 'disconnected' } })],
        },
        { connect: { status: 409, body: { error: 'Run this command on the machine hosting cezar.', command: 'claude auth login' } } },
      )
      const reported: string[] = []
      const off = onDangerToast((message) => reported.push(message))
      try {
        renderAccounts()
        const row = await waitFor(() => {
          expect(rowFor('klaudiusz')).not.toBeNull()
          return rowFor('klaudiusz')!
        })
        fireEvent.click(row.querySelector('[data-action="account-connect"]')!)
        await screen.findByText(/Run this command on the machine hosting cezar\. — run: claude auth login/)
        expect(reported).toEqual([])
      } finally {
        off()
      }
    })

    it('hides Connect once the account IS signed in, but keeps Check again', async () => {
      serve({
        editable: true,
        profileCapableProviders: ['claude', 'codex'],
        selections: {},
        defaults: {},
        profiles: [...DEFAULTS, profile({
          id: 'klaudiusz',
          status: { provider: 'claude', status: 'connected' },
        })],
      })
      renderAccounts()

      const row = await waitFor(() => {
        expect(rowFor('klaudiusz')).not.toBeNull()
        return rowFor('klaudiusz')!
      })
      await waitFor(() => expect(row.querySelector('[data-action="account-connect"]')).toBeNull())
      // A connected account can still have been logged out elsewhere, and the listing serves a
      // cached answer for minutes — so the re-check is what makes that recoverable.
      expect(row.querySelector('[data-action="account-recheck"]')).not.toBeNull()
    })

    it('re-checks ONE account for real, with refresh=1&recheck=1', async () => {
      serve({
        editable: true,
        profileCapableProviders: ['claude', 'codex'],
        selections: {},
        defaults: {},
        profiles: [...DEFAULTS, profile({ id: 'klaudiusz' })],
      })
      renderAccounts()

      const row = await waitFor(() => {
        expect(rowFor('klaudiusz')).not.toBeNull()
        return rowFor('klaudiusz')!
      })
      fireEvent.click(row.querySelector('[data-action="account-recheck"]')!)

      await waitFor(() =>
        expect(requests.some((r) => r.url.includes('/status?refresh=1&recheck=1'))).toBe(true))
    })
  })

  it('keeps Rename and Remove off the collapsed row, behind Show details', async () => {
    serve({
      defaults: {},
      editable: true,
      profileCapableProviders: ['claude', 'codex'],
      selections: {},
      profiles: [...DEFAULTS, profile({ id: 'klaudiusz', label: 'Klaudiusz' })],
    })
    renderAccounts()

    // Scanning the list must not put a destructive action under the cursor.
    const row = await waitFor(() => {
      expect(rowFor('klaudiusz')).not.toBeNull()
      return rowFor('klaudiusz')!
    })
    expect(row.querySelector('[data-action="account-remove"]')).toBeNull()
    expect(row.querySelector('[data-action="account-rename"]')).toBeNull()
    expect(row.querySelector('[data-slot="account-manage"]')).toBeNull()

    await openDetails('klaudiusz')
    expect(row.querySelector('[data-action="account-remove"]')).not.toBeNull()
    expect(row.querySelector('[data-action="account-rename"]')).not.toBeNull()

    // …and folding it away takes them with it.
    fireEvent.click(row.querySelector('[data-action="account-details-toggle"]')!)
    await waitFor(() => expect(row.querySelector('[data-slot="account-manage"]')).toBeNull())
  })

  it('renames without touching the folder', async () => {
    serve({
      defaults: {},
      editable: true,
      profileCapableProviders: ['claude', 'codex'],
      selections: {},
      profiles: [...DEFAULTS, profile({ id: 'klaudiusz', label: 'Klaudiusz' })],
    })
    renderAccounts()

    const row = await openDetails('klaudiusz')
    fireEvent.click(row.querySelector('[data-action="account-rename"]')!)
    fireEvent.change(screen.getByLabelText('Name for Klaudiusz'), { target: { value: 'Client A' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(requests.some((r) => r.method === 'PATCH')).toBe(true))
    expect(requests.find((r) => r.method === 'PATCH')?.body).toEqual({ label: 'Client A' })
  })

  it('confirms a removal by saying what is NOT deleted', async () => {
    serve({
      defaults: {},
      editable: true,
      profileCapableProviders: ['claude', 'codex'],
      selections: {},
      profiles: [...DEFAULTS, profile({ id: 'klaudiusz', label: 'Klaudiusz' })],
    })
    renderAccounts()

    const row = await openDetails('klaudiusz')
    fireEvent.click(row.querySelector('[data-action="account-remove"]')!)

    const confirm = await waitFor(() => document.querySelector('[data-slot="accounts-remove-confirm"]')!)
    expect(confirm.textContent).toContain('~/.claude-klaudiusz')
    expect(confirm.textContent).toContain('is deleted')
    expect(confirm.textContent).toContain('fall back to the default account')
    // A destructive confirmation: says it cannot be undone from here, and the confirming button
    // is the filled red one (checklist § Dialogs).
    expect(confirm.textContent).toContain('cannot be undone')
    expect(screen.getByRole('button', { name: 'Remove' }).className).toContain('bg-danger')
    // The row's own Remove stays the quiet danger ghost: filled red belongs to the dialog only.
    expect(row.querySelector('[data-action="account-remove"]')?.getAttribute('data-variant')).toBe('danger-ghost')

    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(requests.some((r) => r.method === 'DELETE')).toBe(true))
    await waitFor(() => expect(rowFor('klaudiusz')).toBeNull())
  })

  it("surfaces a refused removal in the server's own words", async () => {
    serve(
      {
        defaults: {},
        editable: true,
        profileCapableProviders: ['claude', 'codex'],
      selections: {},
        profiles: [...DEFAULTS, profile({ id: 'klaudiusz', label: 'Klaudiusz' })],
      },
      { deleteStatus: 409, deleteError: 'a task is still running on this account' },
    )
    renderAccounts()

    const row = await openDetails('klaudiusz')
    fireEvent.click(row.querySelector('[data-action="account-remove"]')!)
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }))

    await waitFor(() =>
      expect(document.querySelector('[data-slot="toast"]')?.textContent).toContain(
        'a task is still running on this account',
      ),
    )
    // The row did not lie: it stayed, because the server refused.
    expect(rowFor('klaudiusz')).not.toBeNull()
  })

  describe('auth status arrives per row (perf split)', () => {
    it('renders immediately with Checking…, then fills each dot in', async () => {
      // The listing deliberately carries no `status`: probing it cost a CLI spawn per provider and
      // per account, ~2.5s on a real machine. The row says "Checking…" until its own answer lands,
      // which is a distinct state from any probe RESULT — `unknown` would claim a check that never ran.
      serve({
        editable: true,
        profileCapableProviders: ['claude', 'codex'],
        selections: {},
        profiles: [profile({ id: 'default', label: 'Default', isDefault: true, status: undefined })],
      } as never)
      renderAccounts()

      await waitFor(() => expect(rows()).toHaveLength(1))
      await waitFor(() =>
        expect(document.querySelector('[data-slot="account-status"]')?.textContent).toBe('Connected'),
      )
      expect(statusReads).toHaveLength(1)
      expect(statusReads[0]).toContain('default%3Aclaude')
    })

    it('uses a status the listing DID carry, without asking again', async () => {
      // A server whose probe cache was already warm answers inline; re-asking would be a request
      // for something we already have.
      serve({
        editable: true,
        profileCapableProviders: ['claude', 'codex'],
        selections: {},
        profiles: [profile({
          id: 'default',
          label: 'Default',
          isDefault: true,
          status: { provider: 'claude', status: 'disconnected' },
        })],
      } as never)
      renderAccounts()

      await waitFor(() =>
        expect(document.querySelector('[data-slot="account-status"]')?.textContent).toBe('Not connected'),
      )
    })
  })

  describe('Show details', () => {
    const CLAUDE_FILES = [
      { id: 'claude.user.settings', label: 'settings.json', path: '/home/u/.claude/settings.json', exists: true },
      { id: 'claude.user.memory', label: 'CLAUDE.md', path: '/home/u/.claude/CLAUDE.md', exists: false },
    ]
    const withFiles = () => ({
      editable: true as const,
      profileCapableProviders: ['claude', 'codex'] as const,
      selections: {},
      profiles: [profile({ id: 'default', label: 'Default', isDefault: true, files: CLAUDE_FILES })],
    })
    const toggle = () => document.querySelector<HTMLButtonElement>('[data-action="account-details-toggle"]')!

    it('fetches NOTHING until asked — hidden means absent, not merely unrendered', async () => {
      serve(withFiles() as never)
      renderAccounts()

      await waitFor(() => expect(rows()).toHaveLength(1))
      expect(detailReads).toEqual([])
      expect(document.querySelector('[data-slot="account-details"]')).toBeNull()
      // …and the listing itself never carried an identity to leak.
      expect(JSON.stringify(withFiles())).not.toContain('@example.com')
    })

    it('reveals the identity on demand, and hides it again', async () => {
      serve(withFiles() as never)
      renderAccounts()
      await waitFor(() => expect(rows()).toHaveLength(1))

      fireEvent.click(toggle())
      await waitFor(() =>
        expect(document.querySelector('[data-slot="account-identity"]')?.textContent).toContain(
          'me@example.com',
        ),
      )
      expect(detailReads).toHaveLength(1)
      // Addressed as `default:<provider>`, since every discovered account shares `id: "default"`.
      expect(detailReads[0]).toContain('default%3Aclaude')

      fireEvent.click(toggle())
      await waitFor(() => expect(document.querySelector('[data-slot="account-details"]')).toBeNull())
    })

    it('says WHY there is nothing rather than showing an empty panel', async () => {
      serve(withFiles() as never, {
        details: { available: false, reason: 'Not signed in on this account yet — use Connect.', fields: [] },
      })
      renderAccounts()
      await waitFor(() => expect(rows()).toHaveLength(1))

      fireEvent.click(toggle())
      await waitFor(() =>
        expect(
          document.querySelector('[data-slot="account-identity-unavailable"]')?.textContent,
        ).toContain('Not signed in'),
      )
    })

    const fileMenus = () => [...document.querySelectorAll('[data-slot="account-open-file"]')]
    /** Radix opens on pointerdown; then pick an item by its target id. */
    const pickFrom = async (trigger: Element, target: string) => {
      fireEvent.pointerDown(trigger)
      await waitFor(() => expect(document.querySelector(`[data-target="${target}"]`)).not.toBeNull())
      fireEvent.click(document.querySelector(`[data-target="${target}"]`)!)
    }
    const openBody = () => requests.find((r) => r.url.endsWith('/open'))?.body

    it('offers each of the account\'s own config files, and its folder', async () => {
      serve(withFiles() as never)
      renderAccounts()
      await waitFor(() => expect(rows()).toHaveLength(1))
      fireEvent.click(toggle())

      await waitFor(() => expect(fileMenus()).toHaveLength(2))
      // A file the agent has not written yet is listed but disabled, and says so in its own label.
      expect(fileMenus().map((b) => b.textContent)).toEqual(['settings.json', 'CLAUDE.md (not created yet)'])
      expect(fileMenus().every((b) => b.getAttribute('title') === null)).toBe(true)
      expect(document.querySelector('[data-slot="account-open-folder"]')).not.toBeNull()
    })

    it('opens with the system default by ID — never by a path the client composed', async () => {
      serve(withFiles() as never)
      renderAccounts()
      await waitFor(() => expect(rows()).toHaveLength(1))
      fireEvent.click(toggle())
      await waitFor(() => expect(fileMenus()).toHaveLength(2))

      await pickFrom(fileMenus()[0]!, 'system')
      await waitFor(() => expect(openBody()).toBeDefined())
      // No `target` at all is what "system default" means on the wire.
      expect(openBody()).toEqual({ file: 'claude.user.settings' })
      // The path is the server's to resolve; nothing path-shaped is sent.
      expect(JSON.stringify(openBody())).not.toContain('/')
    })

    it('lets you pick a detected editor instead of the system default', async () => {
      serve(withFiles() as never)
      renderAccounts()
      await waitFor(() => expect(rows()).toHaveLength(1))
      fireEvent.click(toggle())
      await waitFor(() => expect(fileMenus()).toHaveLength(2))

      await pickFrom(fileMenus()[0]!, 'vscode')
      await waitFor(() => expect(openBody()).toBeDefined())
      expect(openBody()).toEqual({ file: 'claude.user.settings', target: 'vscode' })
    })

    it('never offers a target that cannot act on a FILE', async () => {
      serve(withFiles() as never)
      renderAccounts()
      await waitFor(() => expect(rows()).toHaveLength(1))
      fireEvent.click(toggle())
      await waitFor(() => expect(fileMenus()).toHaveLength(2))

      fireEvent.pointerDown(fileMenus()[0]!)
      await waitFor(() => expect(document.querySelector('[data-target="vscode"]')).not.toBeNull())
      // `terminal` would `cd` into the file; a `cli:` handoff would start an agent session in the
      // config folder. The route refuses both — the menu must not offer them either.
      expect(document.querySelector('[data-target="terminal"]')).toBeNull()
      expect(document.querySelector('[data-target="cli:claude"]')).toBeNull()
      expect(document.querySelector('[data-target="finder"]')).toBeNull()
    })

    it('does offer the file manager and a terminal for the FOLDER', async () => {
      serve(withFiles() as never)
      renderAccounts()
      await waitFor(() => expect(rows()).toHaveLength(1))
      fireEvent.click(toggle())
      await waitFor(() =>
        expect(document.querySelector('[data-slot="account-open-folder"]')).not.toBeNull(),
      )

      fireEvent.pointerDown(document.querySelector('[data-slot="account-open-folder"]')!)
      await waitFor(() => expect(document.querySelector('[data-target="finder"]')).not.toBeNull())
      expect(document.querySelector('[data-target="terminal"]')).not.toBeNull()
      // Still never an agent CLI: that opens a task worktree, not a config folder.
      expect(document.querySelector('[data-target="cli:claude"]')).toBeNull()
    })

    // telemetry e06065bd: the file vanished after the list was drawn; the server's 409 is expected.
    it('shows the server 409 on a vanished file without reporting it, and refetches the accounts', async () => {
      serve(withFiles() as never, { openStatus: 409, openError: 'this account has no settings.json yet' })
      renderAccounts()
      await waitFor(() => expect(rows()).toHaveLength(1))
      fireEvent.click(toggle())
      await waitFor(() => expect(fileMenus()).toHaveLength(2))
      const listReads = () => requests.filter((r) => r.url.endsWith('/agent-profiles') && r.method === 'GET').length
      const before = listReads()
      const reported: string[] = []
      const off = onDangerToast((message) => reported.push(message))
      try {
        await pickFrom(fileMenus()[0]!, 'system')
        await screen.findByText('this account has no settings.json yet')
        expect(reported).toEqual([])
        await waitFor(() => expect(listReads()).toBeGreaterThan(before))
      } finally {
        off()
      }
    })

    it('does not offer to open a file that is not there yet (telemetry 8b1ae4e3)', async () => {
      serve(withFiles() as never)
      renderAccounts()
      await waitFor(() => expect(rows()).toHaveLength(1))
      fireEvent.click(toggle())
      await waitFor(() => expect(fileMenus()).toHaveLength(2))

      const missing = fileMenus()[1] as HTMLButtonElement
      expect(missing.disabled).toBe(true)
      fireEvent.pointerDown(missing)
      fireEvent.click(missing)
      expect(document.querySelector('[data-target="system"]')).toBeNull()
      expect(requests.some((r) => r.url.endsWith('/open'))).toBe(false)
    })
  })

  /**
   * A cockpit newer than the server it is talking to — routine in development, where Vite serves
   * this bundle while `dist/` or a separate process serves the API. An additive field the server
   * has never heard of must degrade, not crash: `account.files.map` of undefined took the whole
   * pane down with a white screen.
   */
  it('survives a server that answers without the additive collections', async () => {
    serve({
      editable: true,
      profiles: [{
        id: 'default',
        provider: 'claude',
        label: 'Default',
        configDir: '/home/u/.claude',
        path: '/home/u/.claude',
        exists: true,
        looksValid: true,
        isDefault: true,
        status: { provider: 'claude', status: 'connected' },
        // No `files` — the field this pane crashed on.
      }],
      // No `profileCapableProviders`, no `selections` either.
    } as never)
    renderAccounts()

    await waitFor(() => expect(rows()).toHaveLength(1))
    fireEvent.click(document.querySelector('[data-action="account-details-toggle"]')!)

    // The panel renders, with no file buttons and the folder action still usable.
    await waitFor(() => expect(document.querySelector('[data-slot="account-details"]')).not.toBeNull())
    expect([...document.querySelectorAll('[data-slot="account-open-file"]')]).toHaveLength(0)
    expect(document.querySelector('[data-slot="account-open-folder"]')).not.toBeNull()
    // …and no Add button, because the server never said which providers can carry one.
    expect(document.querySelector('[data-action="accounts-add"]')).toBeNull()
  })

  it('withholds every path in hosted mode', async () => {
    serve({ editable: false, profileCapableProviders: ['claude', 'codex'],
      defaults: {},
      selections: {}, profiles: [] })
    renderAccounts()

    await waitFor(() =>
      expect(document.querySelector('[data-slot="accounts-hosted"]')?.textContent).toContain(
        'CEZ_REMOTE_AGENT_ACCOUNTS=1',
      ),
    )
    expect(rows()).toHaveLength(0)
    expect(document.querySelector('[data-action="accounts-add"]')).toBeNull()
  })

  it.each([false, null])('hides desktop-open actions with localHandoff=%s', async (localHandoff) => {
    const work = profile({
      id: 'work',
      files: [{ id: 'settings', label: 'settings.json', path: '/home/u/.claude-work/settings.json', exists: true }],
    })
    serve({ editable: true, profileCapableProviders: ['claude', 'codex'],
      defaults: {}, selections: {}, profiles: [DEFAULTS[0]!, work] })
    renderAccounts(undefined, null, localHandoff)

    await openDetails(work.id)
    expect(document.querySelector('[data-slot="account-open-file"]')).toBeNull()
    expect(document.querySelector('[data-slot="account-open-folder"]')).toBeNull()
    expect(document.querySelector('[data-slot="account-manage"]')).not.toBeNull()
  })

  it('lists installed agents first and folds the rest behind "Show N not installed"', async () => {
    serve({ editable: true, profileCapableProviders: ['claude', 'codex'],
      defaults: {},
      selections: {}, profiles: DEFAULTS })
    renderAccounts()

    await waitFor(() => expect(agentRows()).toContain('claude'))
    // Codex is the one agent health says is NOT installed: folded. The agents health has not
    // answered for are not folded on a guess — they read "Checking…".
    expect(agentRows()[0]).toBe('claude')
    expect(agentRows()).not.toContain('codex')
    expect(agentRows()).toHaveLength(10)
    expect(document.querySelector('[data-slot="accounts-installed-count"]')?.textContent).toBe('10')
    // A version and an install belong to the BINARY: every login of one CLI shares them.
    expect(agentRow('claude')?.querySelector('[data-slot="agent-version"]')?.textContent).toBe('2.1.220')
    expect(agentRow('claude')?.querySelector('[data-slot="agent-installed"]')?.textContent).toBe('Yes')
    expect(agentRow('claude')?.textContent).toContain('Default agent for new projects')

    expect(showNotInstalled()?.textContent).toBe('Show 1 not installed')
    fireEvent.click(showNotInstalled()!)
    await waitFor(() => expect(agentRows().at(-1)).toBe('codex'))
    // The install command, and no version row at all.
    expect(agentRow('codex')?.textContent).toContain('@openai/codex')
    expect(agentRow('codex')?.querySelector('[data-slot="agent-version"]')).toBeNull()
    expect(showNotInstalled()?.textContent).toBe('Hide 1 not installed')
  })

  it('offers one Add account, and says why some agents can only hold one login', async () => {
    serve({ editable: true, profileCapableProviders: ['claude', 'codex'],
      defaults: {},
      selections: {}, profiles: DEFAULTS })
    renderAccounts()

    await waitFor(() => expect(rows()).toHaveLength(2))
    expect(document.querySelectorAll('[data-action="accounts-add"]')).toHaveLength(1)
    expect(document.querySelector('[data-slot="accounts-single-only"]')?.textContent).toContain('OpenCode')
    expect(document.querySelector('[data-slot="accounts-single-only"]')?.textContent).toContain(
      'credentials outside their config folder',
    )
  })
})

/**
 * "Add agent account". The folder is a TYPED field, not a browse-only selection, and that is the
 * whole point: every agent config folder is hidden, and the documented flow adds one that does
 * not exist yet — neither is reachable through a picker that only lists visible directories.
 */
describe('the add-account dialog', () => {
  // The folder field is the wizard's Advanced choice now (spec 2026-11-24-add-account-in-cockpit).
  const openDialog = async () => {
    await waitFor(() => expect(document.querySelector<HTMLButtonElement>('[data-action="accounts-add"]')?.disabled).toBe(false))
    fireEvent.click(document.querySelector('[data-action="accounts-add"]')!)
    await waitFor(() => expect(document.querySelector('[data-action="add-account-advanced"]')).not.toBeNull())
    fireEvent.click(document.querySelector('[data-action="add-account-advanced"]')!)
    await waitFor(() => expect(document.querySelector('[data-slot="add-account-dialog"]')).not.toBeNull())
  }
  const dirField = () => screen.getByLabelText<HTMLInputElement>('Config folder')
  const confirmButton = () => document.querySelector<HTMLButtonElement>('[data-slot="add-account-confirm"]')!

  it('accepts a hand-typed `~` folder that does not exist yet', async () => {
    serve({ editable: true, profileCapableProviders: ['claude', 'codex'],
      defaults: {},
      selections: {}, profiles: DEFAULTS })
    renderAccounts()
    await openDialog()

    // Nothing browsed, nothing selected — just typed, which is the fast path.
    expect(confirmButton().disabled).toBe(true)
    fireEvent.change(dirField(), { target: { value: '~/.claude-second' } })
    expect(confirmButton().disabled).toBe(false)
    fireEvent.click(confirmButton())

    await waitFor(() => expect(requests.some((r) => r.method === 'POST')).toBe(true))
    // Sent as WRITTEN: the `~` is the server's to expand, and it stores the user's spelling.
    expect(requests.find((r) => r.method === 'POST')?.body).toEqual({
      provider: 'claude',
      configDir: '~/.claude-second',
    })
  })

  it('refuses an empty folder without sending anything', async () => {
    serve({ editable: true, profileCapableProviders: ['claude', 'codex'],
      defaults: {},
      selections: {}, profiles: DEFAULTS })
    renderAccounts()
    await openDialog()

    fireEvent.change(dirField(), { target: { value: '   ' } })
    expect(confirmButton().disabled).toBe(true)
    expect(requests.some((r) => r.method === 'POST')).toBe(false)
  })

  it('asks the browser for HIDDEN folders — otherwise it lists no candidate at all', async () => {
    serve({ editable: true, profileCapableProviders: ['claude', 'codex'],
      defaults: {},
      selections: {}, profiles: DEFAULTS })
    renderAccounts()
    await openDialog()

    // Collapsed by default: typing is the fast path, and no browse request has been made yet.
    expect(requests.some((r) => r.url.startsWith('/api/v1/fs/browse'))).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Browse…' }))

    await waitFor(() => expect(requests.some((r) => r.url.startsWith('/api/v1/fs/browse'))).toBe(true))
    expect(requests.find((r) => r.url.startsWith('/api/v1/fs/browse'))?.url).toContain('showHidden=1')
    // …and the dotfolder the server returned is actually offered.
    expect(await screen.findByText('.claude-second')).not.toBeNull()
  })

  it('browsing FILLS the folder field rather than replacing it as a hidden selection', async () => {
    serve({ editable: true, profileCapableProviders: ['claude', 'codex'],
      defaults: {},
      selections: {}, profiles: DEFAULTS })
    renderAccounts()
    await openDialog()
    fireEvent.click(screen.getByRole('button', { name: 'Browse…' }))

    fireEvent.click(await screen.findByText('.claude-second'))
    // The user can see, and still edit, exactly what will be submitted.
    await waitFor(() => expect(dirField().value).toBe('/home/u/.claude-second'))

    fireEvent.click(confirmButton())
    await waitFor(() => expect(requests.some((r) => r.method === 'POST')).toBe(true))
    expect(requests.find((r) => r.method === 'POST')?.body).toMatchObject({
      configDir: '/home/u/.claude-second',
    })
  })

  it('opens on the first agent that can carry a login, and follows the agent picked inside', async () => {
    serve({ editable: true, profileCapableProviders: ['claude', 'codex'],
      defaults: {},
      selections: {}, profiles: DEFAULTS })
    renderAccounts()
    await openDialog()

    // The Radix select (checklist: native `<select>` is retired), picked through its options.
    expect(document.querySelector('[data-slot="add-account-dialog"] select')).toBeNull()
    const agent = () => screen.getByRole('combobox', { name: 'Agent' })
    expect(agent().getAttribute('data-value')).toBe('claude')
    await pick(agent(), 'codex')
    await waitFor(() => expect(agent().getAttribute('data-value')).toBe('codex'))
    // The placeholder follows too, so the example folder is not the wrong agent's. It stays a
    // GENERIC name — this string ships to every cezar user, so it must not carry one person's.
    expect(dirField().placeholder).toBe('~/.codex-second')
  })

  it("shows the server's refusal verbatim", async () => {
    serve(
      { editable: true, profileCapableProviders: ['claude', 'codex'],
        defaults: {},
      selections: {}, profiles: DEFAULTS },
      { createStatus: 409, createError: "that is already this agent's default folder" },
    )
    renderAccounts()
    await openDialog()

    fireEvent.change(dirField(), { target: { value: '~/.claude' } })
    fireEvent.click(confirmButton())

    await waitFor(() =>
      expect(document.querySelector('[data-slot="add-account-error"]')?.textContent).toBe(
        "that is already this agent's default folder",
      ),
    )
  })
})

/** Add account from the cockpit (spec 2026-11-24-add-account-in-cockpit). */
describe('the add-account wizard', () => {
  const PROFILES = { editable: true, profileCapableProviders: ['claude', 'codex'], defaults: {}, selections: {}, profiles: DEFAULTS } as AgentProfilesResponse
  const openWizard = async () => {
    await waitFor(() => expect(document.querySelector<HTMLButtonElement>('[data-action="accounts-add"]')?.disabled).toBe(false))
    fireEvent.click(document.querySelector('[data-action="accounts-add"]')!)
    await waitFor(() => expect(document.querySelector('[data-slot="add-account-wizard"]')).not.toBeNull())
  }

  it('creates a managed account, shows the link to copy without opening a tab, then who signed in', async () => {
    serve(PROFILES)
    const opened = vi.fn()
    vi.stubGlobal('open', opened)
    renderAccounts()
    await openWizard()
    fireEvent.change(document.querySelector('[data-slot="add-account-name"]')!, { target: { value: 'Work' } })
    fireEvent.click(document.querySelector('[data-action="add-account-continue"]')!)

    await waitFor(() => expect(requests.find((r) => r.method === 'POST' && r.url === '/api/v1/workspace/agent-profiles')?.body)
      .toEqual({ provider: 'claude', managed: true, label: 'Work' }))
    await waitFor(() => expect(requests.find((r) => r.url === '/api/v1/providers/login')?.body).toEqual({ provider: 'claude', profileId: 'work' }))
    act(() => applyAgentLoginEvent(currentClient(), { sessionId: 's1', provider: 'claude', profileId: 'work', method: 'browser', phase: 'waiting', url: 'https://claude.com/cai/oauth/authorize?x=1' }))
    await waitFor(() => expect(screen.getByText('https://claude.com/cai/oauth/authorize?x=1')).toBeTruthy())
    expect(screen.getByRole('button', { name: 'Copy link' })).toBeTruthy()
    expect(opened).not.toHaveBeenCalled()

    act(() => applyAgentLoginEvent(currentClient(), { sessionId: 's1', provider: 'claude', profileId: 'work', method: 'browser', phase: 'connected' }))
    await waitFor(() => expect(document.querySelector('[data-slot="add-account-ready"]')).not.toBeNull())
    await waitFor(() => expect(document.querySelector('[data-slot="add-account-identity"]')?.textContent).toContain('me@example.com'))
  })

  it('cancelling a sign-in asks first, then deletes the new account', async () => {
    serve(PROFILES)
    renderAccounts()
    await openWizard()
    fireEvent.click(document.querySelector('[data-action="add-account-continue"]')!)
    await waitFor(() => expect(document.querySelector('[data-slot="add-account-signing"]')).not.toBeNull())
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(document.querySelector('[data-slot="add-account-cancel"]')).not.toBeNull())
    expect(requests.some((r) => r.method === 'DELETE' && r.url.includes('/agent-profiles/'))).toBe(false)
    fireEvent.click(document.querySelector('[data-action="add-account-discard"]')!)
    await waitFor(() => expect(requests.some((r) => r.method === 'DELETE' && r.url === '/api/v1/workspace/agent-profiles/work')).toBe(true))
    await waitFor(() => expect(document.querySelector('[data-slot="add-account-wizard"]')).toBeNull())
  })

  it('shows the server refusal in step 1', async () => {
    serve(PROFILES, { createStatus: 409, createError: 'agent accounts are disabled in hosted mode' })
    renderAccounts()
    await openWizard()
    fireEvent.click(document.querySelector('[data-action="add-account-continue"]')!)
    await waitFor(() => expect(document.querySelector('[data-slot="add-account-error"]')?.textContent).toContain('disabled in hosted mode'))
  })

  it('on a phone: no folder paths, no Advanced, and only cezar-made accounts can be removed', async () => {
    serve({
      ...PROFILES,
      hostPaths: false,
      profiles: [
        ...DEFAULTS.map((row) => ({ ...row, configDir: '', path: '' })),
        profile({ id: 'own', configDir: '', path: '' }),
        profile({ id: 'made', configDir: '', path: '', managed: true }),
        profile({ id: 'half', configDir: '', path: '', managed: true, pending: true }),
      ],
    })
    renderAccounts()
    await waitFor(() => expect(document.querySelector('[data-account="made"]')).not.toBeNull())
    expect(document.querySelector('[data-slot="account-path"]')).toBeNull()
    expect(document.querySelector('[data-account="half"] [data-slot="account-pending"]')).not.toBeNull()
    expect(document.querySelector('[data-account="half"] [data-action="account-finish-sign-in"]')).not.toBeNull()

    fireEvent.click(document.querySelector('[data-account="own"] [data-action="account-details-toggle"]')!)
    await waitFor(() => expect(document.querySelector('[data-account="own"] [data-slot="account-details"]')).not.toBeNull())
    expect(document.querySelector('[data-account="own"] [data-action="account-remove"]')).toBeNull()
    fireEvent.click(document.querySelector('[data-account="made"] [data-action="account-details-toggle"]')!)
    await waitFor(() => expect(document.querySelector('[data-account="made"] [data-action="account-remove"]')).not.toBeNull())
    expect(document.querySelector('[data-account="made"] [data-action="account-rename"]')).toBeNull()

    await openWizard()
    expect(document.querySelector('[data-action="add-account-advanced"]')).toBeNull()
  })
})
