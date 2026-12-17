import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { createQueryClient } from '@/api/query-client'
import type {
  AgentProfilesResponse,
  ApiRun,
  HealthResponse,
  ProviderStatusResponse,
  StepState,
} from '@open-mercato/cezar-api-client'
import { resetToasts, Toaster } from '@/components/ui/toaster'
import { Link } from '@/lib/project-router'

import { useContinueAction } from './follow-up-engine'

/**
 * The follow-up composer's Continue control (#401): the runner + model pills default to the
 * run's current backend, so an untouched Continue posts nothing extra (backward compat); a pick
 * rides through to `POST /continue`; the runner pill is hidden on a single-backend host.
 *
 * The hook has no button of its own — the composer's send is what fires it — so the harness
 * below supplies one, standing in for that send.
 */

beforeAll(() => {
  // Radix scrolls the active item into view; jsdom has neither.
  Element.prototype.scrollIntoView = vi.fn()
})

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
})

afterEach(() => {
  cleanup()
  resetToasts()
  vi.unstubAllGlobals()
})

const HEALTH_MULTI: HealthResponse = {
  version: '0.1.5',
  runtimeId: '00000000-0000-4000-8000-000000000001',
  projects: [],
  bootProject: 'default',
  repoRoot: '/repo',
  repo: { root: '/repo', branch: 'main' },
  defaultRunner: 'claude',
  checks: [
    { name: 'claude', available: true },
    { name: 'codex', available: true },
    { name: 'git', available: true },
  ],
  forge: null,
  // `followups` became a required capability in #471 (merged from main): irrelevant to the
  // Continue pills these tests drive, but the shape must be whole.
  capabilities: { localHandoff: true, terminal: false, designMode: false, tokenMetrics: true, tokenUsageMetrics: true, costMetrics: true, followups: true, phonePairing: false, singleProject: false, automations: false, webhooks: false, dispatch: false },
}

type Recorded = { method: string; url: string; body?: unknown }
let requests: Recorded[]

const providersForHealth = (health: HealthResponse): ProviderStatusResponse => ({
  providers: (['claude', 'codex', 'opencode', 'cursor'] as const).map((provider) => ({
    provider,
    status: health.checks.some((check) => check.name === provider && check.available)
      ? 'connected' as const
      : 'not-installed' as const,
    enabled: true,
  })),
})

function serve(
  health: HealthResponse = HEALTH_MULTI,
  defaultModels: Record<string, string> = {},
  providerStatus: ProviderStatusResponse | { error: string } = providersForHealth(health),
  providerStatusCode = 200,
  modelsLocked = false,
  /** Agent accounts (spec 2026-07-29-agent-profiles); omitted answers the zero-config host. */
  agentProfiles?: AgentProfilesResponse,
) {
  requests = []
  const json = (payload: unknown, status = 200) =>
    new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = String(input)
      const method = init.method ?? 'GET'
      const body = init.body ? (JSON.parse(String(init.body)) as unknown) : undefined
      requests.push({ method, url, body })
      if (url === '/api/v1/health') return json(health)
      if (url === '/api/v1/providers/status') return json(providerStatus, providerStatusCode)
      if (url === '/api/v1/models?runner=codex') {
        return json({
          runner: 'codex',
          models: [{
            id: 'gpt-future',
            label: 'gpt-future',
            description: 'Newest',
            reasoningEfforts: [{ id: 'high', description: 'More thorough' }],
          }, {
            id: 'gpt-5.6-codex',
            label: 'gpt-5.6-codex',
            description: 'Latest',
            reasoningEfforts: [{ id: 'high', description: 'More thorough' }],
          }],
          source: 'live',
          stale: false,
        })
      }
      if (url === '/api/v1/models?runner=opencode') {
        return json({
          runner: 'opencode',
          models: [{
            id: 'vercel/deepseek/deepseek-v4.1-flash-1214',
            label: 'vercel/deepseek/deepseek-v4.1-flash-1214',
            description: 'via vercel',
            reasoningEfforts: [
              { id: 'high', description: 'High reasoning effort' },
              { id: 'max', description: 'Maximum reasoning effort' },
            ],
            defaultReasoningEffort: 'high',
          }],
          source: 'live',
          stale: false,
        })
      }
      if (url === '/api/v1/models?runner=claude') return json({ runner: 'claude', models: [{ id: 'opus', label: 'opus', description: 'Opus 5' }, { id: 'sonnet', label: 'sonnet', description: 'Sonnet 5' }], source: 'live', stale: false })
      if (url === '/api/v1/models?runner=cursor') return json({ runner: 'cursor', models: [{ id: 'composer-2.5', label: 'Composer 2.5', description: '' }], source: 'live', stale: false })
      if (url === '/api/v1/config' && method === 'GET')
        return json({
          baseBranch: null,
          defaultRunner: 'claude',
          systemPrompt: null,
          branchNaming: null,
          defaultModels,
          modelsLocked,
          maxParallel: 1,
          memoryLimitMb: null,
        })
      if (url === '/api/v1/runs' && method === 'GET') return json([])
      if (url === '/api/v1/workspace/agent-profiles' && method === 'GET')
        return agentProfiles ? json(agentProfiles) : json({ error: 'not found' }, 404)
      if (url === '/api/v1/repo' && method === 'GET')
        return json({ info: { root: '/repo', branch: 'main' } })
      if (url.endsWith('/continue') && method === 'POST') return json({ continued: true })
      return json({}, 200)
    }),
  )
}

const step = (extra: Partial<StepState> = {}): StepState => ({
  id: 'task',
  name: 'Do the task',
  kind: 'agent',
  status: 'done',
  iterations: 1,
  tokensUsed: 0,
  ...extra,
})

const makeRun = (extra: Partial<ApiRun> = {}): ApiRun => ({
  id: 'r1',
  title: 'do the thing',
  workflow: 'quick-task',
  task: 'do the thing',
  status: 'done',
  createdAt: '2026-07-16T00:00:00.000Z',
  tokensUsed: 0,
  archived: false,
  runner: 'claude',
  steps: [step({ sessionId: 'sess-1' })],
  ...extra,
})

/** Stands in for the thread composer: the pills, plus a send that submits `draft`. */
function Harness({ run, draft = '' }: { run: ApiRun; draft?: string }) {
  const action = useContinueAction(run)
  if (!action.available) return null
  if (!action.canContinue) {
    return (
      <div data-slot="follow-up-provider-gate">
        <span>{action.reason}</span>
        {!action.providerPending ? (
          <Link to="/settings/agents#providers">Configure providers</Link>
        ) : null}
      </div>
    )
  }
  return (
    <>
      {action.pills}
      <button type="button" data-pending={action.providerPending} onClick={() => void action.continueWith(draft, [])}>
        Continue
      </button>
    </>
  )
}

function renderAction(record: ApiRun, draft = '', entry = '/') {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={[entry]}>
        <Harness run={record} draft={draft} />
        <Toaster />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const continueBody = () =>
  requests.find((r) => r.url.endsWith('/continue') && r.method === 'POST')?.body

describe('follow-up ContinueAction runner/model selection (#401)', () => {
  it('an untouched Continue omits runner & model — the run keeps its backend', async () => {
    serve()
    renderAction(makeRun())
    fireEvent.click(await screen.findByRole('button', { name: /continue/i }))
    await waitFor(() => expect(continueBody()).toBeDefined())
    expect(continueBody()).toEqual({})
  })

  it('carries the composer draft as the prompt the reopened session starts on', async () => {
    serve()
    renderAction(makeRun(), 'now also update the changelog')
    fireEvent.click(await screen.findByRole('button', { name: /continue/i }))
    await waitFor(() => expect(continueBody()).toBeDefined())
    // Only `text` — the pills were never touched, so the run keeps its backend.
    expect(continueBody()).toEqual({ text: 'now also update the changelog' })
  })

  it('sends the chosen runner, model, and effort through to /continue', async () => {
    serve()
    renderAction(makeRun())

    // Two backends detected → the runner pill appears; pick codex.
    fireEvent.pointerDown(await screen.findByRole('button', { name: 'Runner' }))
    let options = await screen.findAllByRole('menuitemradio')
    fireEvent.click(options.find((o) => o.textContent?.includes('codex')) as HTMLElement)

    // The model pill now lists codex's discovered models; pin one once the catalog lands (#794).
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Model' }))
    let discovered: HTMLElement | undefined
    await waitFor(() => {
      discovered = screen.getAllByRole('menuitemradio').find((o) => o.textContent?.includes('gpt-future'))
      expect(discovered).toBeDefined()
    })
    fireEvent.click(discovered as HTMLElement)

    fireEvent.pointerDown(await screen.findByRole('button', { name: 'Effort' }))
    options = await screen.findAllByRole('menuitemradio')
    fireEvent.click(options.find((o) => o.textContent?.includes('high')) as HTMLElement)

    fireEvent.click(screen.getByRole('button', { name: /continue/i }))
    await waitFor(() => expect(continueBody()).toBeDefined())
    expect(continueBody()).toEqual({ runner: 'codex', model: 'gpt-future', reasoningEffort: 'high' })
  })

  it('shows the persisted Codex effort without overriding it until the user picks a new value', async () => {
    serve()
    renderAction(makeRun({ runner: 'codex', model: 'gpt-future', reasoningEffort: 'high' }))

    expect((await screen.findByLabelText('Effort')).textContent).toContain('high')
    fireEvent.click(screen.getByRole('button', { name: /continue/i }))
    await waitFor(() => expect(continueBody()).toBeDefined())
    expect(continueBody()).toEqual({})
  })

  it('offers High and Max for OpenCode DeepSeek V4.1 Flash 1214 and sends a changed Max follow-up', async () => {
    const health = { ...HEALTH_MULTI, checks: [...HEALTH_MULTI.checks, { name: 'opencode' as const, available: true }] }
    const target = 'vercel/deepseek/deepseek-v4.1-flash-1214'
    serve(health)
    renderAction(makeRun({ runner: 'opencode', model: target, reasoningEffort: 'high' }))

    expect((await screen.findByLabelText('Effort')).textContent).toContain('high')
    fireEvent.pointerDown(await screen.findByRole('button', { name: 'Effort' }))
    const options = await screen.findAllByRole('menuitemradio')
    expect(options.map((option) => option.textContent)).toEqual([
      expect.stringContaining('high'),
      expect.stringContaining('max'),
    ])
    fireEvent.click(options.find((option) => option.textContent?.includes('max')) as HTMLElement)
    fireEvent.click(screen.getByRole('button', { name: /continue/i }))
    await waitFor(() => expect(continueBody()).toBeDefined())
    expect(continueBody()).toEqual({ reasoningEffort: 'max' })
  })

  it('sends High by default for an existing OpenCode target run without a recorded effort', async () => {
    const health = { ...HEALTH_MULTI, checks: [...HEALTH_MULTI.checks, { name: 'opencode' as const, available: true }] }
    const target = 'vercel/deepseek/deepseek-v4.1-flash-1214'
    serve(health)
    renderAction(makeRun({ runner: 'opencode', model: target }))

    expect((await screen.findByLabelText('Effort')).textContent).toContain('high')
    fireEvent.click(screen.getByRole('button', { name: /continue/i }))
    await waitFor(() => expect(continueBody()).toBeDefined())
    expect(continueBody()).toEqual({ reasoningEffort: 'high' })
  })

  it('keeps a persisted OpenCode High on an untouched Continue', async () => {
    const health = { ...HEALTH_MULTI, checks: [...HEALTH_MULTI.checks, { name: 'opencode' as const, available: true }] }
    const target = 'vercel/deepseek/deepseek-v4.1-flash-1214'
    serve(health)
    renderAction(makeRun({ runner: 'opencode', model: target, reasoningEffort: 'high' }))

    expect((await screen.findByLabelText('Effort')).textContent).toContain('high')
    fireEvent.click(screen.getByRole('button', { name: /continue/i }))
    await waitFor(() => expect(continueBody()).toBeDefined())
    expect(continueBody()).toEqual({})
  })

  it('resets carried effort explicitly when the model changes', async () => {
    serve()
    renderAction(makeRun({ runner: 'codex', model: 'gpt-future', reasoningEffort: 'high' }))

    // The model list comes with provider status, which Continue no longer waits for (#719).
    const button = await screen.findByRole('button', { name: /continue/i })
    await waitFor(() => expect(button.getAttribute('data-pending')).toBe('false'))
    fireEvent.pointerDown(await screen.findByRole('button', { name: 'Model' }))
    const options = await screen.findAllByRole('menuitemradio')
    fireEvent.click(options.find((option) => option.textContent?.includes('gpt-5.6-codex')) as HTMLElement)

    expect((await screen.findByLabelText('Effort')).textContent).toContain('Effort: default')
    fireEvent.click(screen.getByRole('button', { name: /continue/i }))
    await waitFor(() => expect(continueBody()).toBeDefined())
    expect(continueBody()).toEqual({ model: 'gpt-5.6-codex', reasoningEffort: '' })
  })

  it('shows a read-only native model while locked and still permits switching runners', async () => {
    serve(
      HEALTH_MULTI,
      { claude: 'native-sonnet', codex: 'gpt-5.6-codex' },
      providersForHealth(HEALTH_MULTI),
      200,
      true,
    )
    renderAction(makeRun({ runner: 'claude', model: 'old-run-model' }))

    await waitFor(() => expect(screen.getByLabelText('Model').tagName).toBe('SPAN'))
    const model = screen.getByLabelText('Model')
    expect(model.textContent).toContain('native-sonnet')
    expect(screen.queryByRole('button', { name: 'Model' })).toBeNull()

    fireEvent.pointerDown(screen.getByRole('button', { name: 'Runner' }))
    const options = await screen.findAllByRole('menuitemradio')
    fireEvent.click(options.find((option) => option.textContent?.includes('Codex')) as HTMLElement)
    await waitFor(() => expect(model.textContent).toContain('gpt-5.6-codex'))

    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    await waitFor(() => expect(continueBody()).toEqual({ runner: 'codex' }))
  })

  it('a legacy run (no persisted runner) shows claude — the server continues it on claude, not defaultRunner', async () => {
    serve({ ...HEALTH_MULTI, defaultRunner: 'codex' })
    renderAction(makeRun({ runner: undefined }))
    const pill = await screen.findByRole('button', { name: 'Runner' })
    expect(pill.textContent).toContain('claude')
  })

  it('a model-only pick on a legacy run can only send a claude model — never a codex one', async () => {
    serve({ ...HEALTH_MULTI, defaultRunner: 'codex' })
    renderAction(makeRun({ runner: undefined }))
    fireEvent.pointerDown(await screen.findByRole('button', { name: 'Model' }))
    const options = await screen.findAllByRole('menuitemradio')
    // The menu lists claude presets, so a codex model id cannot even be picked.
    expect(options.some((o) => o.textContent?.includes('gpt-5.1-codex'))).toBe(false)
    fireEvent.click(options.find((o) => o.textContent?.includes('opus')) as HTMLElement)
    fireEvent.click(screen.getByRole('button', { name: /continue/i }))
    await waitFor(() => expect(continueBody()).toBeDefined())
    // Claude takes an effort too (#808), so a model change carries the explicit native-default reset.
    expect(continueBody()).toEqual({ model: 'opus', reasoningEffort: '' })
  })

  it("a legacy run's pinned model stays the pill default — keyed under claude, not defaultRunner", async () => {
    serve({ ...HEALTH_MULTI, defaultRunner: 'codex' })
    renderAction(makeRun({ runner: undefined, model: 'opus' }))
    const pill = await screen.findByRole('button', { name: 'Model' })
    expect(pill.textContent).toContain('opus')
  })

  it('hides the runner pill on a single-backend host — the model pill stays', async () => {
    serve({
      ...HEALTH_MULTI,
      checks: [
        { name: 'claude', available: true },
        { name: 'git', available: true },
      ],
    })
    renderAction(makeRun())
    await screen.findByRole('button', { name: 'Model' })
    expect(screen.queryByRole('button', { name: 'Runner' })).toBeNull()
  })

  it('preserves session affinity when the current runner remains connected', async () => {
    serve(
      HEALTH_MULTI,
      {},
      {
        providers: [
          { provider: 'claude', status: 'connected', enabled: true },
          { provider: 'codex', status: 'disconnected', enabled: true },
          { provider: 'opencode', status: 'not-installed', enabled: true },
          { provider: 'cursor', status: 'not-installed', enabled: true },
        ],
      },
    )
    renderAction(makeRun({ runner: 'claude', model: 'opus' }))

    fireEvent.click(await screen.findByRole('button', { name: /continue/i }))
    await waitFor(() => expect(continueBody()).toBeDefined())
    expect(continueBody()).toEqual({})
  })

  it('sends the connected fallback when the current runner disconnected and the pills were untouched', async () => {
    serve(
      HEALTH_MULTI,
      {},
      {
        providers: [
          { provider: 'claude', status: 'disconnected', enabled: true },
          { provider: 'codex', status: 'connected', enabled: true },
          { provider: 'opencode', status: 'not-installed', enabled: true },
          { provider: 'cursor', status: 'not-installed', enabled: true },
        ],
      },
    )
    renderAction(makeRun({ runner: 'claude', model: 'opus' }))

    const button = await screen.findByRole('button', { name: /continue/i })
    // Continue is on offer while provider status loads (#719); the fallback needs the answer.
    await waitFor(() => expect(button.getAttribute('data-pending')).toBe('false'))
    expect(screen.queryByRole('button', { name: 'Runner' })).toBeNull()
    fireEvent.click(button)

    await waitFor(() => expect(continueBody()).toBeDefined())
    expect(continueBody()).toEqual({ runner: 'codex' })
  })

  it('keeps an Antigravity run on agy when a network blip leaves its auth unknown — no silent claude fallback', async () => {
    serve(
      HEALTH_MULTI,
      {},
      {
        providers: [
          { provider: 'claude', status: 'connected', enabled: true },
          { provider: 'codex', status: 'not-installed', enabled: true },
          { provider: 'opencode', status: 'not-installed', enabled: true },
          { provider: 'cursor', status: 'not-installed', enabled: true },
          { provider: 'antigravity', status: 'unknown', enabled: true },
        ],
      },
    )
    renderAction(makeRun({ runner: 'antigravity', model: 'Gemini 3.8 Flash (High)' }))

    fireEvent.click(await screen.findByRole('button', { name: /continue/i }))
    await waitFor(() => expect(continueBody()).toBeDefined())
    expect(continueBody()).toEqual({})
  })

  it('excludes a connected disabled current runner and sends the enabled fallback', async () => {
    serve(
      HEALTH_MULTI,
      {},
      {
        providers: [
          { provider: 'claude', status: 'connected', enabled: false },
          { provider: 'codex', status: 'connected', enabled: true },
          { provider: 'opencode', status: 'not-installed', enabled: true },
          { provider: 'cursor', status: 'not-installed', enabled: true },
        ],
      },
    )
    renderAction(makeRun({ runner: 'claude', model: 'opus' }))

    const button = await screen.findByRole('button', { name: /continue/i })
    // Continue is on offer while provider status loads (#719); the fallback needs the answer.
    await waitFor(() => expect(button.getAttribute('data-pending')).toBe('false'))
    expect(screen.queryByRole('button', { name: 'Runner' })).toBeNull()
    fireEvent.click(button)

    await waitFor(() => expect(continueBody()).toBeDefined())
    expect(continueBody()).toEqual({ runner: 'codex' })
  })

  it('shows project-aware setup guidance instead of controls when none are connected', async () => {
    serve(
      HEALTH_MULTI,
      {},
      {
        providers: [
          { provider: 'claude', status: 'disconnected', enabled: true },
          { provider: 'codex', status: 'unknown', enabled: true },
          { provider: 'opencode', status: 'not-installed', enabled: true },
          { provider: 'cursor', status: 'disconnected', enabled: true },
        ],
      },
    )
    renderAction(makeRun(), '', '/p/acme/tasks/r1')

    const link = await screen.findByRole('link', { name: 'Configure providers' })
    expect(link.getAttribute('href')).toBe('/p/acme/settings/agents#providers')
    expect(screen.queryByRole('button', { name: /continue/i })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Runner' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Model' })).toBeNull()
    expect(continueBody()).toBeUndefined()
  })

  it('describes a provider route error as failed verification', async () => {
    serve(HEALTH_MULTI, {}, { error: 'provider probe failed' }, 404)
    renderAction(makeRun())

    expect(await screen.findByText('Provider authentication could not be verified.')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Configure providers' })).toBeTruthy()
    expect(document.body.textContent).not.toContain('No agent provider is connected')
    expect(screen.queryByRole('button', { name: /continue/i })).toBeNull()
  })

  it('never offers disconnected providers in the runner picker', async () => {
    const providers: ProviderStatusResponse = {
      providers: [
        { provider: 'claude', status: 'connected', enabled: true },
        { provider: 'codex', status: 'disconnected', enabled: true },
        { provider: 'opencode', status: 'connected', enabled: true },
        { provider: 'cursor', status: 'connected', enabled: true },
        ],
    }
    serve(HEALTH_MULTI, {}, providers)
    renderAction(makeRun({ runner: 'claude' }))

    fireEvent.pointerDown(await screen.findByRole('button', { name: 'Runner' }))
    const options = await screen.findAllByRole('menuitemradio')
    expect(options.map((option) => option.textContent)).toEqual(
      expect.arrayContaining([expect.stringContaining('claude'), expect.stringContaining('opencode')]),
    )
    expect(options.some((option) => option.textContent?.includes('codex'))).toBe(false)
  })
})

// ---- agent accounts (spec 2026-07-29-agent-profiles) ------------------------------------------

/** One extra Claude login beside the discovered defaults. */
const ACCOUNTS: AgentProfilesResponse = {
  defaults: {},
  editable: true,
  profileCapableProviders: ['claude', 'codex'],
  selections: {},
  profiles: [
    {
      id: 'default',
      provider: 'claude',
      label: 'Default',
      configDir: '/home/u/.claude',
      path: '/home/u/.claude',
      exists: true,
      looksValid: true,
      isDefault: true,
      status: { provider: 'claude', status: 'connected' },
      files: [],
    },
    {
      id: 'klaudiusz',
      provider: 'claude',
      label: 'Klaudiusz',
      configDir: '~/.claude-klaudiusz',
      path: '/home/u/.claude-klaudiusz',
      exists: true,
      looksValid: true,
      isDefault: false,
      status: { provider: 'claude', status: 'connected' },
      files: [],
    },
  ],
}

const runnerPill = () => document.querySelector('[data-slot="runner-pill"]') as HTMLElement | null

/** Open the runner pill and click the row whose label contains `match`. */
const pickFrom = async (pill: HTMLElement, match: string) => {
  fireEvent.pointerDown(pill)
  const options = await screen.findAllByRole('menuitemradio')
  fireEvent.click(options.find((o) => o.textContent?.includes(match)) as HTMLElement)
}

const serveAccounts = (
  accounts: AgentProfilesResponse = ACCOUNTS,
  health: HealthResponse = HEALTH_MULTI,
) => serve(health, {}, providersForHealth(health), 200, false, accounts)

/**
 * The thread's Continue carries the SAME flat runner pill the /new composer does — `claude ·
 * Default` / `claude · Klaudiusz` / `codex` — so "continue this on my other Claude login" is
 * sayable after the task has started, not only when it is created.
 */
describe('the follow-up runner pill carries the account', () => {
  it('lists every agent-and-login as one flat row, on a single-backend host too', async () => {
    serveAccounts(ACCOUNTS, {
      ...HEALTH_MULTI,
      checks: [
        { name: 'claude', available: true },
        { name: 'git', available: true },
      ],
    })
    renderAction(makeRun())
    // One runner is not a choice, but a second login is — so the pill appears where it used to be
    // hidden entirely.
    await waitFor(() => expect(runnerPill()).not.toBeNull())

    fireEvent.pointerDown(runnerPill()!)
    const options = await screen.findAllByRole('menuitemradio')
    expect(options.map((o) => o.textContent)).toEqual([
      'claude · Default/home/u/.claude',
      'claude · Klaudiusz~/.claude-klaudiusz',
    ])
  })

  it('starts on the account the run is actually on, not the project selection', async () => {
    // The step that spawned is what a Continue reattaches to; the project has since been switched
    // to Klaudiusz, and that must not relabel a run that ran on the discovered account.
    serveAccounts({ ...ACCOUNTS, selections: { '/repo': { claude: 'klaudiusz' } } })
    renderAction(makeRun({ steps: [step({ sessionId: 'sess-1', profileId: 'default' })] }))
    await waitFor(() => expect(runnerPill()?.textContent).toContain('claude · Default'))

    fireEvent.click(screen.getByRole('button', { name: /continue/i }))
    // Untouched, the Continue says nothing about the account — the run keeps the one it is on.
    await waitFor(() => expect(continueBody()).toEqual({}))
  })

  it('shows the account the run recorded even when it is not the discovered one', async () => {
    serveAccounts()
    renderAction(makeRun({ steps: [step({ sessionId: 'sess-1', profileId: 'klaudiusz' })] }))
    await waitFor(() => expect(runnerPill()?.textContent).toContain('claude · Klaudiusz'))
  })

  it('sends the picked account through to /continue', async () => {
    serveAccounts()
    renderAction(makeRun({ steps: [step({ sessionId: 'sess-1', profileId: 'default' })] }))
    await waitFor(() => expect(runnerPill()).not.toBeNull())

    await pickFrom(runnerPill()!, 'Klaudiusz')
    await waitFor(() => expect(runnerPill()?.textContent).toContain('claude · Klaudiusz'))
    fireEvent.click(screen.getByRole('button', { name: /continue/i }))

    // The runner did not change, so only the account rides the request.
    await waitFor(() => expect(continueBody()).toEqual({ agentProfile: 'klaudiusz' }))
  })

  it('keeps the model pin when only the account changes', async () => {
    serveAccounts()
    renderAction(makeRun({ model: 'opus', steps: [step({ sessionId: 'sess-1', profileId: 'default' })] }))
    await waitFor(() => expect(runnerPill()).not.toBeNull())
    // The catalog is identical across logins of one agent, so the pin survives the switch.
    expect(screen.getByRole('button', { name: 'Model' }).textContent).toContain('opus')

    await pickFrom(runnerPill()!, 'Klaudiusz')
    await waitFor(() => expect(runnerPill()?.textContent).toContain('Klaudiusz'))
    expect(screen.getByRole('button', { name: 'Model' }).textContent).toContain('opus')
  })

  it('drops a claude account when the continuation switches to another agent', async () => {
    serveAccounts()
    renderAction(makeRun({ steps: [step({ sessionId: 'sess-1', profileId: 'default' })] }))
    await waitFor(() => expect(runnerPill()).not.toBeNull())

    await pickFrom(runnerPill()!, 'Klaudiusz')
    await waitFor(() => expect(runnerPill()?.textContent).toContain('Klaudiusz'))
    await pickFrom(runnerPill()!, 'codex')
    await waitFor(() => expect(runnerPill()?.textContent?.trim()).toBe('codex'))

    fireEvent.click(screen.getByRole('button', { name: /continue/i }))
    // A Claude login means nothing to codex, so it must not ride along.
    await waitFor(() => expect(continueBody()).toEqual({ runner: 'codex' }))
  })

  it('leaves the zero-config thread exactly as it was', async () => {
    serve(
      {
        ...HEALTH_MULTI,
        checks: [
          { name: 'claude', available: true },
          { name: 'git', available: true },
        ],
      },
    )
    renderAction(makeRun())
    await screen.findByRole('button', { name: 'Model' })
    expect(runnerPill()).toBeNull()
  })
})
