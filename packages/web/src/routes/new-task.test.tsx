import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { createQueryClient } from '@/api/query-client'
import { workspaceQueryKeys } from '@/api/queries'
import type {
  AgentFallbackPolicy,
  AgentProfilesResponse,
  ConfigResponse,
  HealthResponse,
  ProviderStatusResponse,
  RepoResponse,
  Skill,
  WorkspaceConfigResponse,
  WorkflowsResponse,
} from '@open-mercato/cezar-api-client'
import { resetToasts, Toaster } from '@/components/ui/toaster'

import { readAttachments, readDraft, resetDraft, writeAttachments, writeDraft } from './new-task-draft'
import { harnessSetupPrefill } from './new-task-form'
import { NewTaskRoute } from './new-task'

/**
 * The /new screen against a mocked API: picker data flows (runner hidden on single-backend
 * hosts, model presets switching per runner, variants gated on git), the EXACT submit bodies
 * (workflow vs skill vs variants — the wire contract with POST /api/v1/runs), lastTask
 * persistence, draft survival across unmounts, ?skill/?ref prefill, and the suggested chips.
 */

beforeAll(() => {
  // cmdk scrolls the selected item into view; jsdom has no scrollIntoView.
  Element.prototype.scrollIntoView = vi.fn()
})

beforeEach(() => {
  resetDraft()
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

// ---- fixtures --------------------------------------------------------------------------------

const HEALTH: HealthResponse = {
  version: '0.1.3',
  runtimeId: '00000000-0000-4000-8000-000000000001',
  projects: [],
  bootProject: 'default',
  repoRoot: '/repo',
  repo: { root: '/repo', branch: 'main' },
  defaultRunner: 'claude',
  checks: [
    { name: 'claude', available: true, version: '2.0.44' },
    { name: 'git', available: true, version: '2.43.0' },
  ],
  forge: null,
  capabilities: { localHandoff: true, terminal: false, designMode: false, tokenMetrics: true, tokenUsageMetrics: true, costMetrics: true, followups: true, phonePairing: false, singleProject: false, automations: false, webhooks: false, dispatch: false },
}

const HEALTH_MULTI: HealthResponse = {
  ...HEALTH,
  checks: [
    { name: 'claude', available: true },
    { name: 'codex', available: true },
    { name: 'git', available: true },
  ],
}

const HEALTH_ALL: HealthResponse = {
  ...HEALTH,
  checks: [
    { name: 'claude', available: true },
    { name: 'codex', available: true },
    { name: 'opencode', available: true },
    { name: 'git', available: true },
  ],
}

const HEALTH_NO_GIT: HealthResponse = {
  ...HEALTH,
  repo: null,
  checks: [{ name: 'claude', available: true }],
}

const PROVIDERS_CONNECTED: ProviderStatusResponse = {
  providers: [
    { provider: 'claude', status: 'connected', enabled: true },
    { provider: 'codex', status: 'disconnected', enabled: true },
    { provider: 'opencode', status: 'not-installed', enabled: true },
    { provider: 'cursor', status: 'not-installed', enabled: true },
  ],
}

/** Two usable runners (claude + codex). Cursor stays not-installed so multi-backend
 *  scenarios stay a 2-choice pill unless a test opts Cursor in explicitly. */
const PROVIDERS_MULTI: ProviderStatusResponse = {
  providers: [
    { provider: 'claude', status: 'connected', enabled: true },
    { provider: 'codex', status: 'connected', enabled: true },
    { provider: 'opencode', status: 'disconnected', enabled: true },
    { provider: 'cursor', status: 'not-installed', enabled: true },
  ],
}

const PROVIDERS_NONE: ProviderStatusResponse = {
  providers: [
    { provider: 'claude', status: 'disconnected', enabled: true },
    { provider: 'codex', status: 'not-installed', enabled: true },
    { provider: 'opencode', status: 'disconnected', enabled: true },
    { provider: 'cursor', status: 'disconnected', enabled: true },
  ],
}

const SKILLS: Skill[] = [
  { name: 'om-fix', description: 'Fix an issue end to end', body: '', path: '/p/om-fix.md', source: 'ai' },
  { name: 'deploy', description: 'Deploy from anywhere', body: '', path: '/g/deploy.md', source: 'global' },
]

const WORKFLOWS: WorkflowsResponse = {
  workflows: [
    { name: 'quick-task', description: 'Single step, no gates', source: 'built-in', capabilities: { push: true, openPr: true, postToGithub: true }, steps: [] },
    { name: 'fix-and-verify', source: 'built-in', capabilities: { push: true, openPr: true, postToGithub: true }, steps: [] },
  ],
  issues: [],
}

const REPO: RepoResponse = {
  info: { root: '/repo', branch: 'main' },
  status: [],
  log: [],
  branches: ['main', 'develop'],
  checkedOutElsewhere: {},
  baseBranch: null,
}

const REPO_NO_GIT: RepoResponse = { info: null, status: [], log: [], branches: [], checkedOutElsewhere: {}, baseBranch: null }

const CONFIG: ConfigResponse = {
  baseBranch: null,
  defaultRunner: 'claude',
  systemPrompt: null,
  branchNaming: null,
  defaultModels: {},
  modelsLocked: false,
  multiModel: false,
  maxParallel: 2,
  memoryLimitMb: null,
  worktreeRetention: 10, worktreeIdleDays: 7, worktreeIdleDaysOwn: false, archivedTaskDeleteDays: 90, archivedTaskDeleteDaysOwn: false, taskFinish: 'stop', taskFinishOwn: false,
  liveTitleUpdates: null,
  reviewGate: null,
  profile: null, taskWorkspace: null, landing: null, landingBlocked: null, requiredChecks: [], defaultSkill: null, askSkill: null, teamSkills: true, bypassPermissions: false, bypassPermissionsBlocked: null,
}

const WORKSPACE_CONFIG: WorkspaceConfigResponse = {
  branding: { name: 'cezar', logoUrl: null },
  computerName: 'Test Mac',
  agentDefaults: {},
  browseRoot: '~/',
  projectsDir: '~/cezar/projects',
  skillsAutoUpdate: null,
  effectiveSkillsAutoUpdate: true,
  orgSkillsRepos: [],
  systemPrompt: null,
  responseStyle: 'short',
  workStyle: 'lean',
  composerDefaults: {
    autonomous: null,
    worktree: null,
    inheritedAutonomous: 'source-dependent',
    inheritedWorktree: true,
  },
  resources: {
    maxParallel: 2,
    maxMonitoringSessions: 2,
    idleTimeoutMinutes: 15,
    stallTimeoutMinutes: 10,
    monitoringWakeIntervalMinutes: null,
    autoResumeOnUsageLimit: true, autoReclaimOnLowDisk: true,
    memoryLimitMb: null,
    maxActiveWorktrees: 6, maxHeavyRuns: 2, worktreeRetentionDefault: 10, worktreeIdleDaysDefault: 7, archivedTaskDeleteDaysDefault: 90, taskFinishDefault: 'stop', worktreeRemoveGraceHours: 24, runsKept: 300, automationRunsKept: 300, diskGuard: { minFreePercent: 10, minFreeGb: 5, maxWorktreesGb: 20 },
  },
}

// ---- harness ---------------------------------------------------------------------------------

type Recorded = { method: string; url: string; body?: unknown }
let requests: Recorded[]

function deferredJson<T>() {
  let resolve!: (response: Response) => void
  return {
    fetch: () => new Promise<Response>((done) => { resolve = done }),
    release: (payload: T) =>
      resolve(
        new Response(JSON.stringify(payload), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      ),
  }
}

function serve(overrides: {
  health?: HealthResponse | (() => Promise<Response>)
  /** Active project's scoped config; health may describe a different boot project. */
  config?: Partial<ConfigResponse> | (() => Promise<Response>)
  workspaceConfig?: WorkspaceConfigResponse
  /** Host authentication state, or a delayed answer for pending/refresh tests. */
  providerStatus?: ProviderStatusResponse | (() => Promise<Response>)
  providerStatusStatus?: number
  skills?: Skill[]
  workflows?: WorkflowsResponse
  repo?: RepoResponse
  uiState?: Record<string, unknown>
  /** Non-2xx `GET /api/v1/ui-state` answers (the query-errored path: `data` stays undefined). */
  uiStateStatus?: number
  /** Non-2xx catalog answers, or a request that never settles (`'pending'`). */
  skillsStatus?: number | 'pending'
  workflowsStatus?: number | 'pending'
  deferredPreview?: () => Promise<Response>
  createRun?: unknown
  /** Non-2xx `POST /api/v1/runs` answers (the auto-start failure path). */
  createRunStatus?: number
  /** What `GET /api/v1/launch-key` answers — the bookmarklet auto-start secret. */
  launchKey?: string
  /** Agent accounts (spec 2026-07-29-agent-profiles). Omitted answers a 404, which is how every
   *  pre-existing test here keeps a composer with no account pill at all. */
  agentProfiles?: AgentProfilesResponse
  fallbackPolicy?: AgentFallbackPolicy
  /** What `GET …/agent-profiles/:id/status` probes, per account id — read per request. */
  accountStatus?: Record<string, 'connected' | 'disconnected'>
} = {}) {
  const data = {
    health: HEALTH,
    config: CONFIG,
    workspaceConfig: WORKSPACE_CONFIG,
    providerStatus: PROVIDERS_CONNECTED,
    providerStatusStatus: 200,
    skills: SKILLS,
    workflows: WORKFLOWS,
    repo: REPO,
    uiState: {},
    uiStateStatus: 200,
    skillsStatus: 200 as number | 'pending',
    workflowsStatus: 200 as number | 'pending',
    createRun: { id: 'r1' },
    createRunStatus: 201,
    launchKey: 'k-real',
    ...overrides,
  }
  requests = []
  const json = (payload: unknown, status = 200) =>
    new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      const body = init?.body ? (JSON.parse(String(init.body)) as unknown) : undefined
      requests.push({ method, url, body })
      if (url.endsWith('/deferred-start/options')) return json({ timeZone: 'UTC', usageReset: { available: true, provider: 'claude' } })
      if (url.endsWith('/deferred-start/preview') && data.deferredPreview) return data.deferredPreview()
      if (url.endsWith('/deferred-start') && method === 'POST') return json({ scheduled: { id: 'd1', requestDigest: 'x', outcome: 'pending', runIds: [] } }, 201)
      if (url === '/api/v1/health') {
        return typeof data.health === 'function' ? data.health() : json(data.health)
      }
      if (url === '/api/v1/providers/status') {
        return typeof data.providerStatus === 'function'
          ? data.providerStatus()
          : json(data.providerStatus, data.providerStatusStatus)
      }
      if (url === '/api/v1/models?runner=codex') {
        return json({
          runner: 'codex',
          models: [{
            id: 'gpt-future',
            label: 'gpt-future',
            description: 'Newest',
            reasoningEfforts: [
              { id: 'low', description: 'Faster' },
              { id: 'high', description: 'More thorough' },
            ],
          }],
          source: 'live',
          stale: false,
        })
      }
      // One catalog per discovering runner — the composer reads the selected runner's, so a
      // single shared answer would let a codex-only fixture stand in for claude's picker.
      if (url === '/api/v1/models?runner=claude') return json({ runner: 'claude', models: [{ id: 'opus', label: 'opus', description: 'Opus 5', reasoningEfforts: [{ id: 'high', description: '' }, { id: 'max', description: '' }] }, { id: 'sonnet', label: 'sonnet', description: 'Sonnet 5' }], source: 'live', stale: false })
      if (url === '/api/v1/harness/status') return json({ enabled: true, models: [] })
      if (url === '/api/v1/harness/probe') return json({ profile: 'multi-optimized', ready: true, models: [] })
      if (url === '/api/v1/models?runner=cursor') return json({ runner: 'cursor', models: [{ id: 'composer-2.5', label: 'Composer 2.5', description: '' }], source: 'live', stale: false })
      if (url === '/api/v1/skills') {
        if (data.skillsStatus === 'pending') return new Promise<never>(() => {})
        return json(data.skills, data.skillsStatus)
      }
      if (url === '/api/v1/workflows' && method === 'GET') {
        if (data.workflowsStatus === 'pending') return new Promise<never>(() => {})
        return json(data.workflows, data.workflowsStatus)
      }
      if (url === '/api/v1/repo') return json(data.repo)
      if (url === '/api/v1/launch-key') return json({ key: data.launchKey })
      if (url === '/api/v1/ui-state' && method === 'GET') return json(data.uiState, data.uiStateStatus)
      if (url === '/api/v1/ui-state' && method === 'PUT') return json(body ?? {})
      if (url === '/api/v1/runs' && method === 'POST') return json(data.createRun, data.createRunStatus)
      if (url === '/api/v1/config' && method === 'GET')
        return typeof data.config === 'function'
          ? data.config()
          : json({ ...CONFIG, ...data.config })
      if (url === '/api/v1/config' && method === 'PUT')
        return json({ baseBranch: (body as { baseBranch: string | null }).baseBranch, defaultRunner: 'claude' })
      if (url === '/api/v1/workspace/config' && method === 'GET') return json(data.workspaceConfig)
      if (url === '/api/v1/workspace/agent-profiles' && method === 'GET' && data.agentProfiles) {
        return json(data.agentProfiles)
      }
      if (url === '/api/v1/workspace/agent-profiles/fallback-policy?projectId=default' && data.fallbackPolicy) {
        return json(data.fallbackPolicy)
      }
      const accountStatus = url.match(/^\/api\/v1\/workspace\/agent-profiles\/([^/?]+)\/status/)
      if (accountStatus && data.accountStatus?.[accountStatus[1]!]) {
        return json({ status: { provider: 'claude', status: data.accountStatus[accountStatus[1]!], profileId: accountStatus[1] } })
      }
      return json({ error: `unmocked ${method} ${url}` }, 404)
    }),
  )
}

function LocationProbe() {
  const location = useLocation()
  return <output data-testid="location">{location.pathname + location.search}</output>
}

function renderNewTask(entry = '/new') {
  const client = createQueryClient()
  const rendered = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route path="/new" element={<NewTaskRoute />} />
          <Route path="/p/:projectId/new" element={<NewTaskRoute />} />
          <Route path="*" element={<div data-testid="elsewhere" />} />
        </Routes>
        <LocationProbe />
        <Toaster />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return { ...rendered, client }
}

const textarea = () => screen.getByLabelText('Describe a task for the agent') as HTMLTextAreaElement

const pngFile = (name = 'shot.png', bytes: number[] = [1, 2, 3]) =>
  new File([new Uint8Array(bytes)], name, { type: 'image/png' })

const paste = (target: HTMLTextAreaElement, files: File[]) =>
  fireEvent.paste(target, {
    clipboardData: {
      items: files.map((file) => ({ kind: 'file', type: file.type, getAsFile: () => file })),
    },
  })

const attachmentChips = () => screen.queryAllByLabelText(/^Remove /)
const sourcePill = () => screen.getByRole('button', { name: 'Choose a skill or workflow' })
const location = () => screen.getByTestId('location').textContent

/** Seed the composer draft with a picked source — the ONLY thing that preselects one now.
 *  The persisted `lastTask` deliberately no longer does (see `resolveSource`), which is what
 *  keeps a skill from following the user into every task after the one they picked it for. */
const draftSource = (source: { source: 'skill' | 'workflow'; ref: string }) =>
  writeDraft({ ...readDraft(), source })

/** The pickers resolve once workflows+skills+ui-state answered — wait for the real label.
 *  The default is the EMPTY source pill: `/new` opens with no skill and no workflow picked. */
async function pillReady(label = 'Skill') {
  await waitFor(() => {
    expect(sourcePill().textContent).toContain(label)
    expect(textarea().disabled).toBe(false)
  })
}

const startTask = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Start task' }))
  await waitFor(() => expect(requests.some((r) => r.method === 'POST' && r.url === '/api/v1/runs')).toBe(true))
}

const postedBody = () => requests.find((r) => r.method === 'POST' && r.url === '/api/v1/runs')?.body

// ---- the Options panel (design Proposal 5) ----------------------------------------------------
// Everything that is not one of the three value pills lives behind "Options ⌄": the tests reach
// those controls by opening it first. The panel stays open across the pickers inside it.
const optionsPanel = () => document.querySelector('[data-slot="composer-options"]') as HTMLElement | null
async function openOptions(): Promise<HTMLElement> {
  if (!optionsPanel()) {
    fireEvent.click(screen.getByRole('button', { name: 'Options' }))
    await waitFor(() => expect(optionsPanel()).not.toBeNull())
  }
  return optionsPanel()!
}
/** Pick a row of a menu pill by its label. */
async function pickPill(slot: string, label: string) {
  fireEvent.pointerDown(document.querySelector(`[data-slot="${slot}"]`) as HTMLElement)
  const options = await screen.findAllByRole('menuitemradio')
  fireEvent.click(options.find((o) => o.textContent?.includes(label)) as HTMLElement)
  await waitFor(() => expect(screen.queryAllByRole('menuitemradio')).toHaveLength(0))
}
/** The panel's own copy of a row picker — the row's copy sits OUTSIDE the popover, so a pointer
 *  on it dismisses the panel (as any outside click should). */
const inPanel = (name: string) => within(optionsPanel()!).getByRole('button', { name })
const isolationPill = () => document.querySelector('[data-slot="isolation-pill"]') as HTMLButtonElement | null
const modePill = () => document.querySelector('[data-slot="mode-pill"]') as HTMLButtonElement | null
/** The "Start" row: the schedule menu lives inside Options now. */
async function openScheduleMenu() {
  await openOptions()
  fireEvent.click(screen.getByRole('button', { name: 'Choose task start time' }))
}
/** The dispatch settings' Selects (the repo's, not native): read the offered labels, pick one. */
async function selectOptions(label: string): Promise<string[]> {
  fireEvent.click(screen.getByLabelText(label))
  const options = await screen.findAllByRole('option')
  const labels = options.map((o) => o.textContent ?? '')
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
  await waitFor(() => expect(screen.queryAllByRole('option')).toHaveLength(0))
  return labels
}
async function pickSelect(label: string, option: string) {
  fireEvent.click(screen.getByLabelText(label))
  fireEvent.click(await screen.findByRole('option', { name: option }))
  await waitFor(() => expect(screen.queryAllByRole('option')).toHaveLength(0))
}

// ---- the hero surface -------------------------------------------------------------------------

describe('the hero surface', () => {
  it('prefills Cursor from the connection page without starting a task or keeping another runner\'s model', async () => {
    writeDraft({ ...readDraft(), text: 'Keep my prompt', runner: 'claude', agentProfile: 'claude-work', model: 'opus', reasoningEffort: 'high' })
    serve({ health: { ...HEALTH, checks: [...HEALTH.checks, { name: 'cursor', available: true }] },
      providerStatus: { providers: [
        { provider: 'claude', status: 'connected', enabled: true },
        { provider: 'cursor', status: 'connected', enabled: true },
      ] },
    })
    renderNewTask('/new?runner=cursor')
    await pillReady()
    await waitFor(() => expect(document.querySelector('[data-slot="runner-pill"]')?.textContent).toContain('cursor'))
    expect(textarea().value).toBe('Keep my prompt')
    expect(readDraft()).toMatchObject({ runner: 'cursor', agentProfile: null, model: null, reasoningEffort: null })
    expect(requests.some((r) => r.method === 'POST' && r.url.endsWith('/runs'))).toBe(false)
    fireEvent.pointerDown(document.querySelector('[data-slot="model-pill"]') as HTMLElement)
    fireEvent.click(await screen.findByRole('menuitemradio', { name: /Composer 2.5/ }))
    await startTask()
    expect(postedBody()).toMatchObject({ runner: 'cursor', model: 'composer-2.5', task: 'Keep my prompt' })
  })

  it('offers one Start action without a plan-mode switcher', async () => {
    serve()
    renderNewTask()
    await pillReady()

    expect(screen.getByRole('button', { name: 'Start task' })).toBeTruthy()
    expect(screen.queryByRole('radiogroup', { name: 'Run mode' })).toBeNull()
  })

  it('renders the hero in the onboarding grammar: title, subtitle, a plain violet surface, and focus lands in the textarea', async () => {
    serve()
    renderNewTask()
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('What should the agent work on?')
    expect(screen.getByText('Runs in an isolated worktree — review everything before it lands.')).toBeTruthy()
    // Spec 2026-10-26-first-run-onboarding § Composer: the page wears the onboarding palette and
    // no background texture — the twinkles and the ghost code are gone.
    expect(document.querySelector('[data-route="new"]')?.hasAttribute('data-onboarding')).toBe(true)
    expect(document.querySelector('[data-route="new"] [data-slot="twinkle-backdrop"]')).toBeNull()
    // Asserted here for the DEFAULT run mode only. #793: this line used to be printed
    // unconditionally, so it also claimed isolation for runs that had opted out of it — the
    // per-state cases live in "the run-mode note" below.
    await pillReady()
    // ⌘N drops you here to type — after the provider check enables the composer, the caret
    // must land in the box without the user clicking it.
    await waitFor(() => expect(document.activeElement).toBe(textarea()))
  })

  it('suggested chips fill the textarea (and only fill — no fetch, no navigation)', async () => {
    serve()
    renderNewTask()
    await pillReady()
    const chips = document.querySelectorAll('[data-slot="suggested-chip"]')
    expect(chips.length).toBe(3)
    fireEvent.click(chips[0] as HTMLElement)
    expect(textarea().value).toContain('failing or flaky test')
    expect(requests.some((r) => r.method === 'POST')).toBe(false)
    expect(location()).toBe('/new')
  })

  it('the Multi-model tab exists only behind the multiModel flag (off by default)', async () => {
    serve({ config: { multiModel: false } })
    renderNewTask()
    await pillReady()
    // Task-only composer: no mode tablist at all, and a persisted multi draft
    // falls back to the Task surface instead of stranding.
    expect(document.querySelector('[data-slot="multi-model-tab"]')).toBeNull()
    expect(screen.queryByRole('tablist', { name: 'Composer mode' })).toBeNull()
    expect(screen.getByText('Runs in an isolated worktree — review everything before it lands.')).toBeTruthy()
  })

  it('explains why a multi-model lineup cannot start when native model settings are locked', async () => {
    writeDraft({ ...readDraft(), text: 'Keep my brief', composerMode: 'multi' })
    serve({ config: { multiModel: true, modelsLocked: true }, health: HEALTH_MULTI, providerStatus: PROVIDERS_MULTI })
    renderNewTask()
    expect(await screen.findByText(/multi-model lineups need model selection unlocked/i)).toBeTruthy()
    expect(textarea().disabled).toBe(false)
    expect(textarea().value).toBe('Keep my brief')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start multi-model run' }).hasAttribute('disabled')).toBe(true))
    expect(requests.some((request) => request.method === 'POST' && /harness\/probe|\/runs$/.test(request.url))).toBe(false)
  })

  it('explains the required issue inline, keeps the brief editable, and accepts an explicit issue id', async () => {
    writeDraft({ ...readDraft(), text: 'Fix the email layout', composerMode: 'multi' })
    serve({ config: { multiModel: true }, health: HEALTH_MULTI, providerStatus: PROVIDERS_MULTI,
      workflows: { workflows: [{ name: 'harness-fix-issue', source: 'built-in', steps: [], capabilities: { push: false, openPr: false, postToGithub: false } }], issues: [] },
    })
    renderNewTask()
    const issue = await screen.findByRole('textbox', { name: /issue id/i })
    expect(screen.getByText(/working from a brief.*build a feature/i)).toBeTruthy()
    const start = screen.getByRole('button', { name: 'Start multi-model run' })
    await waitFor(() => expect(start.hasAttribute('disabled')).toBe(true))
    expect(textarea().disabled).toBe(false)
    expect(textarea().value).toBe('Fix the email layout')
    expect(requests.some((r) => r.method === 'POST' && r.url === '/api/v1/runs')).toBe(false)
    fireEvent.change(issue, { target: { value: '#642' } })
    await waitFor(() => expect(start.hasAttribute('disabled')).toBe(false))
    fireEvent.click(start)
    await waitFor(() => expect(postedBody()).toMatchObject({ harness: { issueId: '642' } }))
  })

  it('preserves a separately entered issue URL for host-side project validation', async () => {
    writeDraft({ ...readDraft(), text: 'Fix this issue', composerMode: 'multi' })
    serve({ config: { multiModel: true }, health: HEALTH_MULTI, providerStatus: PROVIDERS_MULTI,
      workflows: { workflows: [{ name: 'harness-fix-issue', source: 'built-in', steps: [], capabilities: { push: false, openPr: false, postToGithub: false } }], issues: [] },
    })
    renderNewTask()
    const issue = await screen.findByRole('textbox', { name: /issue id/i })
    const url = 'https://github.com/acme/project/issues/642'
    fireEvent.change(issue, { target: { value: url } })
    const start = screen.getByRole('button', { name: 'Start multi-model run' })
    await waitFor(() => expect(start.hasAttribute('disabled')).toBe(false))
    fireEvent.click(start)
    await waitFor(() => expect(postedBody()).toMatchObject({ harness: { issueId: url } }))
  })

  it('switches from an issue fix to a feature brief without requiring an issue id', async () => {
    writeDraft({ ...readDraft(), text: 'Improve email layout', composerMode: 'multi' })
    serve({ config: { multiModel: true }, health: HEALTH_MULTI, providerStatus: PROVIDERS_MULTI,
      workflows: { workflows: [{ name: 'harness-implement-feature', source: 'built-in', steps: [], capabilities: { push: false, openPr: false, postToGithub: false } }], issues: [] },
    })
    renderNewTask()
    await screen.findByRole('textbox', { name: /issue id/i })
    fireEvent.click(screen.getByRole('radio', { name: /build a feature/i }))
    expect(screen.queryByRole('textbox', { name: /issue id/i })).toBeNull()
    const start = screen.getByRole('button', { name: 'Start multi-model run' })
    await waitFor(() => expect(start.hasAttribute('disabled')).toBe(false))
    fireEvent.click(start)
    await waitFor(() => expect(postedBody()).toMatchObject({ workflow: 'harness-implement-feature' }))
    expect((postedBody() as { harness: object }).harness).not.toHaveProperty('issueId')
  })

  it('keeps Task draft attachments while Multi-model sends a text-only brief', async () => {
    const attachment = { id: 'img-1', name: 'ordinary.png', data: 'AAA', mediaType: 'image/png', preview: 'data:image/png;base64,AAA', isImage: true }
    writeAttachments([attachment])
    writeDraft({ ...readDraft(), text: 'Improve email layout', composerMode: 'multi', harnessMode: 'implement-feature' })
    serve({ config: { multiModel: true }, health: HEALTH_MULTI, providerStatus: PROVIDERS_MULTI,
      workflows: { workflows: [{ name: 'harness-implement-feature', source: 'built-in', steps: [], capabilities: { push: false, openPr: false, postToGithub: false } }], issues: [] },
    })
    renderNewTask()
    await screen.findByRole('radio', { name: /build a feature/i })
    const start = await screen.findByRole('button', { name: 'Start multi-model run' })
    await waitFor(() => expect(start.hasAttribute('disabled')).toBe(false))
    expect(screen.queryByLabelText('Remove ordinary.png')).toBeNull()
    expect(document.querySelector('[data-slot="composer"] input[type="file"]')).toBeNull()
    fireEvent.click(start)
    await waitFor(() => expect(postedBody()).toMatchObject({ workflow: 'harness-implement-feature' }))
    expect(postedBody()).not.toHaveProperty('images')
    expect(readAttachments()).toEqual([attachment])
  })

  it.each([['Fix issue #642', '642'], ['Fix https://github.com/acme/project/issues/642', 'https://github.com/acme/project/issues/642']])('fills the issue id from %s and preserves an explicit override', async (text, expected) => {
    writeDraft({ ...readDraft(), text, composerMode: 'multi' })
    serve({ config: { multiModel: true }, health: HEALTH_MULTI, providerStatus: PROVIDERS_MULTI })
    renderNewTask()
    const issue = await screen.findByRole('textbox', { name: /issue id/i }) as HTMLInputElement
    expect(issue.value).toBe(expected)
    fireEvent.change(issue, { target: { value: 'OM-777' } })
    fireEvent.change(textarea(), { target: { value: 'Related to issue #888' } })
    expect(issue.value).toBe('OM-777')
    expect(readDraft().harnessIssueId).toBe('OM-777')
  })

  it('blocks a feature session in a non-Git project before submitting without disabling typing', async () => {
    writeDraft({ ...readDraft(), text: 'Improve email layout', composerMode: 'multi', harnessMode: 'implement-feature' })
    serve({ config: { multiModel: true }, health: HEALTH_MULTI, providerStatus: PROVIDERS_MULTI, repo: REPO_NO_GIT })
    renderNewTask()
    expect(await screen.findByText(/choose a git repository/i)).toBeTruthy()
    expect(screen.getByText(/creates an isolated worktree automatically/i)).toBeTruthy()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start multi-model run' }).hasAttribute('disabled')).toBe(true))
    expect(textarea().disabled).toBe(false)
    fireEvent.keyDown(textarea(), { key: 'Enter' })
    expect(requests.some((r) => r.method === 'POST' && r.url === '/api/v1/runs')).toBe(false)
    expect(location()).toBe('/new')
  })

  it('switches composer mode with arrow keys and labels the active panel', async () => {
    serve({ config: { multiModel: true }, health: HEALTH_MULTI, providerStatus: PROVIDERS_MULTI })
    renderNewTask()
    await pillReady()
    const taskTab = screen.getByRole('tab', { name: 'Task' })
    act(() => taskTab.focus())
    fireEvent.keyDown(taskTab, { key: 'ArrowRight' })
    const multiTab = screen.getByRole('tab', { name: 'Multi-model' })
    await waitFor(() => expect(multiTab.getAttribute('aria-selected')).toBe('true'))
    expect(document.activeElement).toBe(multiTab)
    expect(screen.getByRole('tabpanel', { name: 'Multi-model' }).id).toBe(multiTab.getAttribute('aria-controls'))
    fireEvent.keyDown(multiTab, { key: 'ArrowLeft' })
    await waitFor(() => expect(taskTab.getAttribute('aria-selected')).toBe('true'))
    expect(screen.getByRole('tabpanel', { name: 'Task' })).toBeTruthy()
  })

  // the setup prompt took the composer and the brief was gone for good.
  it('keeps an unsent brief when Configure models takes the composer', async () => {
    writeDraft({ ...readDraft(), text: 'My long brief', composerMode: 'multi' })
    serve({ config: { multiModel: true } })
    renderNewTask()
    fireEvent.click(await screen.findByRole('button', { name: /configure models/i }))
    await waitFor(() => expect(textarea().value).toMatch(/Configure the multi-model agent harness/))

    fireEvent.click(screen.getByRole('button', { name: 'Restore it now' }))
    await waitFor(() => expect(textarea().value).toBe('My long brief'))
    expect(document.querySelector('[data-slot="setup-stash-note"]')).toBeNull()
  })

  it('starts an ordinary task from a persisted multi-model draft when the feature is off', async () => {
    writeDraft({
      ...readDraft(),
      text: 'Fix the stale draft',
      composerMode: 'multi',
      source: { source: 'workflow', ref: 'harness-fix-issue' },
    })
    serve({ config: { multiModel: false } })
    renderNewTask()
    await pillReady()
    expect(document.querySelector('[data-slot="harness-panel"]')).toBeNull()
    expect(document.querySelector('[data-slot="harness-setup-dialog"]')).toBeNull()
    expect(requests.some((request) => request.url.includes('/harness/'))).toBe(false)
    await startTask()
    expect(postedBody()).toMatchObject({ task: 'Fix the stale draft', workflow: 'quick-task' })
    expect(postedBody()).not.toHaveProperty('harness')
  })

  it('starts an attachment-only task: empty task text, the attachment in images (telemetry 18c930de)', async () => {
    serve()
    renderNewTask()
    await pillReady()
    paste(textarea(), [pngFile()])
    await waitFor(() => expect(attachmentChips()).toHaveLength(1))

    await startTask()

    const body = postedBody() as { task: string; images?: unknown[] }
    expect(body.task).toBe('')
    expect(body.images).toHaveLength(1)
  })
})

// ---- picker data flows ------------------------------------------------------------------------

describe('picker data flows', () => {
  it('updates the harness role pickers when Claude model discovery changes', async () => {
    serve({ config: { multiModel: true }, health: HEALTH_MULTI, providerStatus: PROVIDERS_MULTI })
    const { client } = renderNewTask()
    await pillReady()
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Multi-model' }), { button: 0 })
    fireEvent.click(await screen.findByRole('button', { name: 'Orchestrator model' }))
    await waitFor(() => expect(client.getQueryState(workspaceQueryKeys.models('claude'))?.fetchStatus).toBe('idle'))

    act(() => {
      client.setQueryData(workspaceQueryKeys.models('claude'), {
        runner: 'claude',
        models: [{ id: 'claude-future', label: 'Future Claude', description: 'Discovered by the CLI' }],
        source: 'live',
        stale: false,
      })
    })

    fireEvent.click(await screen.findByRole('option', { name: /claude · Future Claude/ }))
    expect(screen.getByRole('button', { name: 'Orchestrator model' }).textContent).toContain('Future Claude')
    expect(readDraft().harnessRoles?.orchestrator).toMatchObject({ runner: 'claude', model: 'claude-future' })
  })

  it('hides the runner pill on a single-backend host (legacy rule)', async () => {
    serve()
    renderNewTask()
    await pillReady()
    expect(document.querySelector('[data-slot="runner-pill"]')).toBeNull()
    expect(document.querySelector('[data-slot="model-pill"]')).not.toBeNull()
  })

  it('shows the runner pill with >1 backend, and switching runner swaps the model presets', async () => {
    serve({ health: HEALTH_MULTI, providerStatus: PROVIDERS_MULTI })
    renderNewTask()
    await pillReady()

    const runnerPill = () => document.querySelector('[data-slot="runner-pill"]') as HTMLElement
    await waitFor(() => expect(runnerPill()).not.toBeNull())
    expect(runnerPill().textContent).toContain('claude')

    // claude's presets first…
    fireEvent.pointerDown(document.querySelector('[data-slot="model-pill"]') as HTMLElement)
    let options = await screen.findAllByRole('menuitemradio')
    expect(options.map((o) => o.textContent)).toEqual(
      expect.arrayContaining([expect.stringContaining('opus'), expect.stringContaining('sonnet')]),
    )
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    await waitFor(() => expect(screen.queryAllByRole('menuitemradio')).toHaveLength(0))

    // …pick codex…
    fireEvent.pointerDown(runnerPill())
    options = await screen.findAllByRole('menuitemradio')
    fireEvent.click(options.find((o) => o.textContent?.includes('codex')) as HTMLElement)
    await waitFor(() => expect(runnerPill().textContent).toContain('codex'))
    // …the model reset to auto and the presets are codex's now.
    expect((document.querySelector('[data-slot="model-pill"]') as HTMLElement).textContent).toContain('auto')
    fireEvent.pointerDown(document.querySelector('[data-slot="model-pill"]') as HTMLElement)
    // codex's catalog is fetched for the runner now SELECTED (#794), so it lands after the switch.
    await waitFor(() => {
      const labels = screen.getAllByRole('menuitemradio').map((o) => o.textContent ?? '')
      expect(labels.some((l) => l.includes('gpt-future'))).toBe(true)
      expect(labels.some((l) => l.includes('opus'))).toBe(false)
    })
  })

  it('shows effort only for a concrete discovered Codex model and posts an explicit choice', async () => {
    serve({ health: HEALTH_MULTI, providerStatus: PROVIDERS_MULTI })
    renderNewTask()
    await pillReady()

    fireEvent.pointerDown(document.querySelector('[data-slot="runner-pill"]') as HTMLElement)
    let options = await screen.findAllByRole('menuitemradio')
    fireEvent.click(options.find((option) => option.textContent?.includes('codex')) as HTMLElement)

    // Let the pick land (the closing menu hands focus back to its pill) before opening the
    // panel, or that focus return would read as leaving the panel and dismiss it.
    await waitFor(() => expect(document.querySelector('[data-slot="runner-pill"]')?.textContent).toContain('codex'))
    await openOptions()
    // Model auto has no discovered capability, so there is no effort picker yet. Effort is an
    // Options row (design Proposal 5), so the panel is open for the rest of this test.
    expect(document.querySelector('[data-slot="effort-pill"]')).toBeNull()
    fireEvent.pointerDown(inPanel('Model'))
    let discovered: HTMLElement | undefined
    await waitFor(() => {
      discovered = screen.getAllByRole('menuitemradio').find((option) => option.textContent?.includes('gpt-future'))
      expect(discovered).toBeDefined()
    })
    fireEvent.click(discovered as HTMLElement)
    await waitFor(() => expect(document.querySelector('[data-slot="effort-pill"]')).not.toBeNull())

    fireEvent.pointerDown(document.querySelector('[data-slot="effort-pill"]') as HTMLElement)
    options = await screen.findAllByRole('menuitemradio')
    fireEvent.click(options.find((option) => option.textContent?.includes('high')) as HTMLElement)
    fireEvent.change(textarea(), { target: { value: 'Think it through' } })
    await startTask()

    expect(postedBody()).toMatchObject({
      task: 'Think it through',
      runner: 'codex',
      model: 'gpt-future',
      reasoningEffort: 'high',
    })
  })

  it('offers the Claude CLI\'s own effort levels for a discovered Claude model (#808)', async () => {
    serve({ health: HEALTH_MULTI, providerStatus: PROVIDERS_MULTI })
    renderNewTask()
    await pillReady()
    await openOptions()

    expect(document.querySelector('[data-slot="effort-pill"]')).toBeNull()
    fireEvent.pointerDown(inPanel('Model'))
    let opus: HTMLElement | undefined
    await waitFor(() => {
      opus = screen.getAllByRole('menuitemradio').find((option) => option.textContent?.includes('Opus 5'))
      expect(opus).toBeDefined()
    })
    fireEvent.click(opus as HTMLElement)
    // Value only, inside a row already labelled "Effort": `default`, not "Effort: Claude default".
    await waitFor(() => expect(document.querySelector('[data-slot="effort-pill"]')?.textContent).toBe('default'))

    fireEvent.pointerDown(document.querySelector('[data-slot="effort-pill"]') as HTMLElement)
    const options = await screen.findAllByRole('menuitemradio')
    fireEvent.click(options.find((option) => option.textContent?.includes('max')) as HTMLElement)
    fireEvent.change(textarea(), { target: { value: 'Think hard' } })
    await startTask()

    expect(postedBody()).toMatchObject({ task: 'Think hard', model: 'opus', reasoningEffort: 'max' })
  })

  it('excludes disconnected providers from the runner choices even when health detects them', async () => {
    serve({ health: HEALTH_ALL, providerStatus: PROVIDERS_MULTI })
    renderNewTask()
    await pillReady()

    const runnerPill = document.querySelector('[data-slot="runner-pill"]') as HTMLElement
    fireEvent.pointerDown(runnerPill)
    const options = await screen.findAllByRole('menuitemradio')
    expect(options.map((option) => option.textContent)).toEqual([
      expect.stringContaining('claude'),
      expect.stringContaining('codex'),
    ])
    expect(options.some((option) => option.textContent?.includes('opencode'))).toBe(false)
  })

  it('excludes connected but disabled providers while retaining an enabled runner choice', async () => {
    serve({
      health: HEALTH_ALL,
      providerStatus: {
        providers: [
          { provider: 'claude', status: 'connected', enabled: false },
          { provider: 'codex', status: 'connected', enabled: true },
          { provider: 'opencode', status: 'connected', enabled: false },
          { provider: 'cursor', status: 'connected', enabled: false },
        ],
      },
    })
    renderNewTask()
    await pillReady()

    expect(document.querySelector('[data-slot="runner-pill"]')).toBeNull()
    expect(textarea().disabled).toBe(false)
  })

  it('offers Cursor in the runner pill when the provider is connected and enabled', async () => {
    serve({
      health: {
        ...HEALTH,
        checks: [
          { name: 'claude', available: true },
          { name: 'codex', available: true },
          { name: 'cursor', available: true },
          { name: 'git', available: true },
        ],
      },
      providerStatus: {
        providers: [
          { provider: 'claude', status: 'connected', enabled: true },
          { provider: 'codex', status: 'disconnected', enabled: true },
          { provider: 'opencode', status: 'not-installed', enabled: true },
          { provider: 'cursor', status: 'connected', enabled: true },
        ],
      },
    })
    renderNewTask()
    await pillReady()

    const runnerPill = document.querySelector('[data-slot="runner-pill"]') as HTMLElement
    await waitFor(() => expect(runnerPill).not.toBeNull())
    fireEvent.pointerDown(runnerPill)
    const options = await screen.findAllByRole('menuitemradio')
    expect(options.map((option) => option.textContent)).toEqual([
      expect.stringContaining('claude'),
      expect.stringContaining('cursor'),
    ])
  })

  it('drops a persisted model preset that belongs to another runner', async () => {
    writeDraft({
      text: '', source: null, runner: 'codex', agentProfile: null, model: 'claude-opus-4-8', reasoningEffort: null, variants: 1,
      worktree: null, autonomous: null, generateFollowups: null, dispatch: null,
      composerMode: null,
      harnessMode: null,
      harnessSkillProfile: null,
      harnessRoles: null,
    })
    serve({ health: HEALTH_MULTI, providerStatus: PROVIDERS_MULTI })
    renderNewTask()
    await pillReady()

    const modelPill = document.querySelector('[data-slot="model-pill"]') as HTMLElement
    await waitFor(() => expect(modelPill.textContent).toContain('auto'))
    fireEvent.pointerDown(modelPill)
    const options = await screen.findAllByRole('menuitemradio')
    expect(options.some((option) => option.textContent?.includes('claude-opus-4-8'))).toBe(false)
  })

  describe('the run-mode note (#793)', () => {
    const note = () => document.querySelector('[data-slot="run-mode-note"]')?.textContent

    it('promises isolation only while the run will actually get a worktree', async () => {
      serve()
      renderNewTask()
      await pillReady()
      expect(note()).toBe('Runs in an isolated worktree — review everything before it lands.')

      // Unchecking the chip changes where the work lands, so it has to change what the header
      // says. This is the regression: the line was printed unconditionally, so it kept promising
      // isolation for a run that was about to edit the user's checkout directly.
      await openOptions()
      await pickPill('isolation-pill', 'in place')
      await waitFor(() => expect(note())
        .toBe('Runs in the repo working tree — your checkout is modified directly.'))
    })

    it('explains a non-git folder rather than warning about a checkout', async () => {
      // There is no worktree to opt into here, so "your checkout is modified directly" would be
      // the wrong half of the truth — the user needs to know WHY there is no isolation on offer.
      serve({ health: HEALTH_NO_GIT, repo: REPO_NO_GIT })
      renderNewTask()
      await pillReady()
      expect(note())
        .toBe('Runs in place — no git repository detected, so there is no worktree to isolate in.')
    })

    it('follows the workspace Worktree-off policy, not just an explicit click', async () => {
      // The resolved mode, not the draft: a run can land in the checkout because policy said so,
      // and the header has to be honest about that too.
      serve({
        workspaceConfig: {
          ...WORKSPACE_CONFIG,
          composerDefaults: { ...WORKSPACE_CONFIG.composerDefaults!, inheritedWorktree: false },
        },
      })
      renderNewTask()
      await pillReady()
      await waitFor(() => expect(note())
        .toBe('Runs in the repo working tree — your checkout is modified directly.'))
    })
  })

  it('gates variants on git: no repo → pill disabled with the honest reason, base pill gone', async () => {
    serve({ health: HEALTH_NO_GIT, repo: REPO_NO_GIT })
    renderNewTask()
    await pillReady()
    await openOptions()
    const pill = document.querySelector('[data-slot="variants-pill"]') as HTMLButtonElement
    expect(pill.disabled).toBe(true)
    expect(pill.title).toContain('need a git repository')
    expect(document.querySelector('[data-slot="base-pill"]')).toBeNull()
  })

  // #791: health is bound to the boot folder, so a cezar booted outside a git repo answered
  // `repo: null` for EVERY project. Reading git state from the project-scoped `/repo` instead is
  // what keeps the worktree controls alive for a git project under a non-git boot root.
  it('gates variants on the project repo, not the boot folder: boot without git still offers worktrees', async () => {
    serve({ health: HEALTH_NO_GIT, repo: REPO })
    renderNewTask()
    await pillReady()
    await openOptions()
    const pill = document.querySelector('[data-slot="variants-pill"]') as HTMLButtonElement
    expect(pill.disabled).toBe(false)
    expect(isolationPill()).not.toBeNull()
    fireEvent.change(textarea(), { target: { value: 'Fix the composer git detection' } })
    await startTask()
    // `worktree` is sent only when explicitly OFF (new-task-form.ts): an absent key IS the
    // isolated-worktree default, so absence — not `worktree: false` — is what the fix restores.
    expect(postedBody()).not.toHaveProperty('worktree')
  })

  it.each([harnessSetupPrefill().text, 'Run cez-setup-harness --check'])('preserves the unsent brief across a Settings setup link and reload: %s', async (prompt) => {
    writeDraft({ ...readDraft(), text: 'My unsent change', composerMode: 'multi' })
    serve({ skills: [...SKILLS, { name: 'cez-setup-harness', description: 'Setup', body: '', path: '/bundled/setup', source: 'bundled' }] })
    const view = renderNewTask('/new?skill=cez-setup-harness&ref=' + encodeURIComponent(prompt))
    await pillReady('cez-setup-harness')
    expect(textarea().value).toBe(prompt)
    view.unmount()
    renderNewTask('/new')
    fireEvent.click(await screen.findByRole('button', { name: /restore/i }))
    await waitFor(() => expect(readDraft()).toMatchObject({ text: 'My unsent change', composerMode: 'multi' }))
  })

  // the setup prefill wrote `worktree: false` into the sticky draft, so every
  // ordinary task after "Configure models" ran in the user's checkout.
  it('runs harness setup in the checkout without making in-place the next task\'s default', async () => {
    const setup: Skill = {
      name: 'cez-setup-harness',
      description: 'Configure the harness',
      body: '',
      path: '/bundled/cez-setup-harness/SKILL.md',
      source: 'bundled',
    }
    writeDraft({ ...readDraft(), ...harnessSetupPrefill() })
    serve({ skills: [...SKILLS, setup] })
    renderNewTask()
    await pillReady('cez-setup-harness')
    expect(document.querySelector('[data-slot="worktree-toggle"]')).toBeNull()

    await startTask()

    expect(postedBody()).toMatchObject({ worktree: false })
    expect(readDraft().worktree).not.toBe(false)
  })

  it('base branch pill shows config default (falling back to the checkout) and PUTs /api/v1/config', async () => {
    serve({ repo: { ...REPO, baseBranch: 'develop' } })
    renderNewTask()
    await pillReady()
    await openOptions()
    const basePill = () => document.querySelector('[data-slot="base-pill"]') as HTMLElement
    await waitFor(() => expect(basePill()).not.toBeNull())
    // Value only: the row is labelled "Base branch", so the pill carries just the branch.
    expect(basePill().textContent).toBe('develop')

    fireEvent.pointerDown(basePill())
    const options = await screen.findAllByRole('menuitemradio')
    expect(options.map((o) => o.textContent)).toEqual([
      expect.stringContaining('follow checked-out branch (main)'),
      expect.stringContaining('main'),
      expect.stringContaining('develop'),
    ])
    fireEvent.click(options[0] as HTMLElement)
    await waitFor(() =>
      expect(requests.some((r) => r.method === 'PUT' && r.url === '/api/v1/config')).toBe(true),
    )
    // find the PUT specifically — the composer also GETs /api/v1/config for the model presets.
    expect(requests.find((r) => r.method === 'PUT' && r.url === '/api/v1/config')?.body).toEqual({
      baseBranch: null,
    })
  })

  it('filters base branches by name', async () => {
    serve({ repo: { ...REPO, branches: ['main', 'develop', 'feature/searchable-base'] } })
    renderNewTask()
    await pillReady()
    await openOptions()

    fireEvent.pointerDown(document.querySelector('[data-slot="base-pill"]') as HTMLElement)
    const search = await screen.findByRole('searchbox', { name: 'Search branches…' })
    fireEvent.change(search, { target: { value: 'searchable' } })

    expect(screen.getAllByRole('menuitemradio').map((option) => option.textContent)).toEqual([
      expect.stringContaining('feature/searchable-base'),
    ])
    expect(screen.queryByText('develop')).toBeNull()

    fireEvent.change(search, { target: { value: 'missing' } })
    expect(screen.queryAllByRole('menuitemradio')).toHaveLength(0)
    expect(screen.getByText('No matches found.')).not.toBeNull()

    fireEvent.keyDown(search, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('searchbox', { name: 'Search branches…' })).toBeNull())
    fireEvent.pointerDown(document.querySelector('[data-slot="base-pill"]') as HTMLElement)
    const reopenedSearch = await screen.findByRole('searchbox', { name: 'Search branches…' })
    expect((reopenedSearch as HTMLInputElement).value).toBe('')
    expect(screen.getAllByRole('menuitemradio')).toHaveLength(4)
  })

  it('opens with NOTHING picked, whatever the last run used', async () => {
    // The report this fixes: a skill picked once sat in the pill for every task afterwards,
    // and the composer offered no way to take it out. `lastTask` is still recorded — it just
    // no longer decides what the next task runs.
    serve({ uiState: { lastTask: { source: 'skill', ref: 'om-fix' } } })
    renderNewTask()
    await pillReady()
    expect(sourcePill().getAttribute('data-source-kind')).toBe('none')
    expect(sourcePill().textContent).not.toContain('om-fix')
  })

  it('preselects the draft pick, and drops it when the catalog no longer has it', async () => {
    draftSource({ source: 'workflow', ref: 'fix-and-verify' })
    serve()
    renderNewTask()
    await pillReady('fix-and-verify')

    cleanup()
    resetDraft()
    draftSource({ source: 'skill', ref: 'deleted-skill' })
    serve()
    renderNewTask()
    await pillReady()
    expect(sourcePill().getAttribute('data-source-kind')).toBe('none')
  })

  it('the source menu groups: Project skills (bold), Workflows, Global last', async () => {
    serve()
    renderNewTask()
    await pillReady()
    fireEvent.click(sourcePill())
    await screen.findByPlaceholderText('search skills & workflows…')

    const options = [...document.querySelectorAll('[data-slot="source-option"]')]
    // "No skill" leads, heading-less; `quick-task` is NOT a row of its own — that row is it.
    expect(options.map((o) => o.getAttribute('data-source-kind'))).toEqual([
      'none', 'skill', 'workflow', 'skill',
    ])
    expect(options.map((o) => o.getAttribute('data-source-ref'))).toEqual([
      null, 'om-fix', 'fix-and-verify', 'deploy',
    ])
    expect(options[0]!.textContent).toContain('No skill')
    const headings = [...document.querySelectorAll('[cmdk-group-heading]')].map((h) => h.textContent)
    expect(headings).toEqual(['Project skills', 'Workflows', 'Global'])
  })

  it('multi-keyword search: "fix issue" matches om-fix via hyphen-split keywords (#411)', async () => {
    serve()
    renderNewTask()
    await pillReady()
    fireEvent.click(sourcePill())
    const input = await screen.findByPlaceholderText('search skills & workflows…')

    // "fix issue" should match "om-fix" because both "fix" and "issue" appear in the
    // combined value+keywords text (name splits: "om","fix" + description "Fix an issue end to end").
    fireEvent.change(input, { target: { value: 'fix issue' } })
    await waitFor(() => {
      const visible = [...document.querySelectorAll('[data-slot="source-option"]')]
      expect(visible.some((o) => o.getAttribute('data-source-ref') === 'om-fix')).toBe(true)
    })
  })

  it('multi-keyword search hides items that do not match all words (#411)', async () => {
    serve()
    renderNewTask()
    await pillReady()
    fireEvent.click(sourcePill())
    const input = await screen.findByPlaceholderText('search skills & workflows…')

    fireEvent.change(input, { target: { value: 'deploy fix' } })
    await waitFor(() => {
      // "deploy" does not have "fix" in its name/description, and "om-fix" does not have "deploy"
      const visible = [...document.querySelectorAll('[data-slot="source-option"]')]
      expect(visible).toHaveLength(0)
    })
  })
})

// ---- clearing the source (the reported bug: no way to deselect a skill) -----------------------

describe('clearing the picked skill or workflow', () => {
  const clearButton = () => document.querySelector<HTMLButtonElement>('[data-slot="source-pill-clear"]')
  const openMenu = async () => {
    fireEvent.click(sourcePill())
    await screen.findByPlaceholderText('search skills & workflows…')
  }
  const option = (kind: string, ref?: string) =>
    document.querySelector<HTMLElement>(
      ref === undefined
        ? `[data-slot="source-option"][data-source-kind="${kind}"]`
        : `[data-slot="source-option"][data-source-kind="${kind}"][data-source-ref="${ref}"]`,
    )

  it('the ✕ clears in one click, without opening the menu', async () => {
    draftSource({ source: 'skill', ref: 'om-fix' })
    serve()
    renderNewTask()
    await pillReady('om-fix')

    expect(clearButton()?.getAttribute('aria-label')).toBe('Clear the skill om-fix')
    fireEvent.click(clearButton()!)

    await waitFor(() => expect(sourcePill().getAttribute('data-source-kind')).toBe('none'))
    // No menu was ever opened — the whole point of the affordance.
    expect(screen.queryByPlaceholderText('search skills & workflows…')).toBeNull()
    // And the run really does go out as the plain built-in.
    fireEvent.change(textarea(), { target: { value: 'Ship it plain' } })
    await startTask()
    expect(postedBody()).toEqual({ task: 'Ship it plain', workflow: 'quick-task' })
  })

  it('offers no ✕ while nothing is picked — there is nothing to clear', async () => {
    serve()
    renderNewTask()
    await pillReady()
    expect(clearButton()).toBeNull()
  })

  it('Backspace on the focused pill clears it, like a token in a tag field', async () => {
    draftSource({ source: 'workflow', ref: 'fix-and-verify' })
    serve()
    renderNewTask()
    await pillReady('fix-and-verify')

    fireEvent.keyDown(sourcePill(), { key: 'Backspace' })
    await waitFor(() => expect(sourcePill().getAttribute('data-source-kind')).toBe('none'))
  })

  it('leaves the pill alone on ⌘/Ctrl+Backspace — that is a text gesture, not a picker one', async () => {
    draftSource({ source: 'skill', ref: 'om-fix' })
    serve()
    renderNewTask()
    await pillReady('om-fix')

    fireEvent.keyDown(sourcePill(), { key: 'Backspace', metaKey: true })
    expect(sourcePill().getAttribute('data-source-kind')).toBe('skill')
  })

  it('picking the SELECTED row again clears it — for a skill and for a workflow', async () => {
    draftSource({ source: 'skill', ref: 'om-fix' })
    serve()
    renderNewTask()
    await pillReady('om-fix')

    await openMenu()
    fireEvent.click(option('skill', 'om-fix')!)
    await waitFor(() => expect(sourcePill().getAttribute('data-source-kind')).toBe('none'))

    await openMenu()
    fireEvent.click(option('workflow', 'fix-and-verify')!)
    await waitFor(() => expect(sourcePill().textContent).toContain('fix-and-verify'))
    await openMenu()
    fireEvent.click(option('workflow', 'fix-and-verify')!)
    await waitFor(() => expect(sourcePill().getAttribute('data-source-kind')).toBe('none'))
  })

  it('the "No skill" row clears the picker, and answers to a search for quick-task', async () => {
    draftSource({ source: 'skill', ref: 'om-fix' })
    serve()
    renderNewTask()
    await pillReady('om-fix')

    await openMenu()
    const input = screen.getByPlaceholderText('search skills & workflows…')
    // The built-in has no row of its own any more — typing its name finds the row that runs it.
    fireEvent.change(input, { target: { value: 'quick' } })
    await waitFor(() => {
      const visible = [...document.querySelectorAll('[data-slot="source-option"]')]
      expect(visible.map((o) => o.getAttribute('data-source-kind'))).toEqual(['none'])
    })

    fireEvent.click(option('none')!)
    await waitFor(() => expect(sourcePill().getAttribute('data-source-kind')).toBe('none'))
  })

  it('a cleared pill stays cleared for the NEXT task, and the started one is not remembered', async () => {
    draftSource({ source: 'skill', ref: 'om-fix' })
    serve({ createRun: { id: 'run-2' } })
    renderNewTask()
    await pillReady('om-fix')
    fireEvent.change(textarea(), { target: { value: 'Fix it with the skill' } })
    await startTask()
    await waitFor(() => expect(location()).toBe('/tasks/run-2'))

    // Same browser, same project, next visit: the skill went with the task it ran.
    cleanup()
    serve()
    renderNewTask()
    await pillReady()
    expect(sourcePill().getAttribute('data-source-kind')).toBe('none')
  })
})

// ---- provider authentication gate -------------------------------------------------------------

describe('provider authentication gate', () => {
  it('keeps a pending status honest without claiming that providers are missing', async () => {
    let release!: (response: Response) => void
    serve({
      providerStatus: () =>
        new Promise<Response>((resolve) => {
          release = resolve
        }),
    })
    renderNewTask()

    await waitFor(() => expect(sourcePill().textContent).toContain('Skill'))
    expect(textarea().disabled).toBe(true)
    expect(textarea().placeholder).toBe('Checking agent providers…')
    expect(screen.queryByRole('link', { name: 'Configure providers' })).toBeNull()
    expect(document.body.textContent).not.toContain('Connect an agent provider')

    release(
      new Response(JSON.stringify(PROVIDERS_CONNECTED), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    )
  })

  it('disables Start and links to project-aware provider settings when none connect', async () => {
    serve({ providerStatus: PROVIDERS_NONE })
    renderNewTask('/p/acme/new')

    await waitFor(() =>
      expect(textarea().placeholder).toBe('Connect an agent provider before starting a task.'),
    )
    expect((screen.getByRole('button', { name: 'Start task' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByRole('link', { name: 'Configure providers' }).getAttribute('href')).toBe(
      '/p/acme/settings/agents#providers',
    )
  })

  it('disables submission with verification-failed copy and setup guidance on a status error', async () => {
    serve({ providerStatus: { providers: [] }, providerStatusStatus: 404 })
    renderNewTask()

    await waitFor(() =>
      expect(textarea().placeholder).toBe('Provider authentication could not be verified.'),
    )
    expect((screen.getByRole('button', { name: 'Start task' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByRole('link', { name: 'Configure providers' }).getAttribute('href')).toBe(
      '/settings/agents#providers',
    )
  })

  it('one connected provider suppresses the runner pill but leaves submission enabled', async () => {
    serve({
      health: { ...HEALTH_MULTI, defaultRunner: 'codex' },
      providerStatus: {
        providers: [
          { provider: 'claude', status: 'disconnected', enabled: true },
          { provider: 'codex', status: 'connected', enabled: true },
          { provider: 'opencode', status: 'not-installed', enabled: true },
          { provider: 'cursor', status: 'not-installed', enabled: true },
        ],
      },
    })
    renderNewTask()
    await pillReady()

    expect(document.querySelector('[data-slot="runner-pill"]')).toBeNull()
    fireEvent.change(textarea(), { target: { value: 'Use the only connected provider' } })
    expect((screen.getByRole('button', { name: 'Start task' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('can safely omit the runner while boot health is pending because project config is authoritative', async () => {
    const delayedHealth = deferredJson<HealthResponse>()
    serve({ health: delayedHealth.fetch })
    renderNewTask()
    await pillReady()

    fireEvent.change(textarea(), { target: { value: 'Start before health resolves' } })
    await startTask()

    expect((postedBody() as Record<string, unknown>).runner).toBeUndefined()
    delayedHealth.release(HEALTH)
  })

  it('posts an explicit connected fallback when the configured default is disconnected', async () => {
    serve({
      providerStatus: {
        providers: [
          { provider: 'claude', status: 'disconnected', enabled: true },
          { provider: 'codex', status: 'connected', enabled: true },
          { provider: 'opencode', status: 'not-installed', enabled: true },
          { provider: 'cursor', status: 'not-installed', enabled: true },
        ],
      },
    })
    renderNewTask()
    await pillReady()
    fireEvent.change(textarea(), { target: { value: 'Fall back safely' } })
    await startTask()

    expect((postedBody() as Record<string, unknown>).runner).toBe('codex')
  })

  it('stays enabled when one provider is connected and another status is unknown', async () => {
    serve({
      providerStatus: {
        providers: [
          { provider: 'claude', status: 'unknown', enabled: true },
          { provider: 'codex', status: 'connected', enabled: true },
          { provider: 'opencode', status: 'not-installed', enabled: true },
          { provider: 'cursor', status: 'not-installed', enabled: true },
        ],
      },
    })
    renderNewTask()
    await pillReady()
    fireEvent.change(textarea(), { target: { value: 'Known-good provider wins' } })
    await startTask()

    expect((postedBody() as Record<string, unknown>).runner).toBe('codex')
  })

  it('a status refresh enables an already-open form without a reload', async () => {
    let current = PROVIDERS_NONE
    serve({
      providerStatus: () =>
        Promise.resolve(
          new Response(JSON.stringify(current), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        ),
    })
    const { client } = renderNewTask()
    await waitFor(() =>
      expect(textarea().placeholder).toBe('Connect an agent provider before starting a task.'),
    )

    current = PROVIDERS_CONNECTED
    await client.invalidateQueries({ queryKey: workspaceQueryKeys.providerStatus })
    await waitFor(() => expect(textarea().disabled).toBe(false))
  })
})

// ---- submit bodies (the wire contract) ---------------------------------------------------------

describe('submit', () => {
  it('a SKILL source posts the one-step inline chain and persists lastTask, then navigates', async () => {
    draftSource({ source: 'skill', ref: 'om-fix' })
    serve({ createRun: { id: 'run-9' } })
    renderNewTask()
    await pillReady('om-fix')
    fireEvent.change(textarea(), { target: { value: 'Fix the flaky worktree test' } })
    await startTask()

    expect(postedBody()).toEqual({
      task: 'Fix the flaky worktree test',
      steps: [{ id: 'task', name: 'om-fix', skill: 'om-fix', prompt: '{{task}}' }],
      // Skills default to autonomous (#autonomous).
      autonomous: true,
    })
    await waitFor(() => expect(location()).toBe('/tasks/run-9'))
    await waitFor(() =>
      expect(requests.find((r) => r.method === 'PUT' && r.url === '/api/v1/ui-state')?.body).toEqual({
        lastTask: { source: 'skill', ref: 'om-fix' },
        // The run also lands at the head of the recency list (picker sort)...
        recentSources: [{ source: 'skill', ref: 'om-fix' }],
        lastGenerateFollowups: true,
        // ...and bumps its usage count for the #408 frequency sort (a workflow source would
        // NOT carry a skillUsage key at all — see the WORKFLOW test below).
        skillUsage: { 'om-fix': 1 },
      }),
    )
  })

  it('a SKILL run with ui-state unavailable omits skillUsage rather than wiping the map', async () => {
    // `sourcesReady` only rules out `isPending`, so an ERRORED ui-state query still lets the
    // form submit with `uiState.data === undefined`. The PUT merge is shallow, so bumping off
    // that would send a one-entry map and replace every stored count.
    // 404, not a 5xx: the query client never retries a 4xx (query-client.ts), so the query
    // lands in its errored state immediately and the test stays deterministic.
    writeDraft({
      text: '', source: { source: 'skill', ref: 'om-fix' }, runner: null, agentProfile: null, model: null, reasoningEffort: null,
      variants: 1, worktree: null, autonomous: null, generateFollowups: null, dispatch: null,
      composerMode: null, harnessMode: null, harnessSkillProfile: null, harnessRoles: null,
    })
    serve({ createRun: { id: 'run-9' }, uiStateStatus: 404 })
    renderNewTask()
    await pillReady('om-fix')
    fireEvent.change(textarea(), { target: { value: 'Fix the flaky worktree test' } })
    await startTask()

    await waitFor(() => expect(location()).toBe('/tasks/run-9'))
    const put = requests.find((r) => r.method === 'PUT' && r.url === '/api/v1/ui-state')
    // The other prefs still persist — only the unknowable map is left alone.
    expect(put?.body).not.toHaveProperty('skillUsage')
  })

  // Telemetry 31eda062: a failed catalog fetch left `sourcesReady` false forever, so every
  // Start answered "Still loading workflows and skills". 404s land errored at once (no retry).
  it('a FAILED skills fetch still starts the drafted workflow — never "Still loading"', async () => {
    draftSource({ source: 'workflow', ref: 'fix-and-verify' })
    serve({ skillsStatus: 404 })
    renderNewTask()
    await waitFor(() => expect(textarea().disabled).toBe(false))
    fireEvent.change(textarea(), { target: { value: 'Ship it' } })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start task' }).hasAttribute('disabled')).toBe(false))
    await startTask()

    expect(postedBody()).toEqual({ task: 'Ship it', workflow: 'fix-and-verify' })
    expect(screen.queryByText(/Still loading workflows and skills/)).toBeNull()
  })

  it('a FAILED catalog keeps the drafted skill instead of swapping in quick-task', async () => {
    draftSource({ source: 'skill', ref: 'om-fix' })
    serve({ skillsStatus: 404, workflowsStatus: 404 })
    renderNewTask()
    await waitFor(() => expect(textarea().disabled).toBe(false))
    fireEvent.change(textarea(), { target: { value: 'Fix it' } })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start task' }).hasAttribute('disabled')).toBe(false))
    await startTask()

    expect(postedBody()).toMatchObject({ task: 'Fix it', steps: [expect.objectContaining({ skill: 'om-fix' })] })
  })

  it('Start stays disabled while the catalog is still loading', async () => {
    serve({ workflowsStatus: 'pending' })
    renderNewTask()
    await waitFor(() => expect(textarea().disabled).toBe(false))
    fireEvent.change(textarea(), { target: { value: 'Ship it' } })

    expect(screen.getByRole('button', { name: 'Start task' }).hasAttribute('disabled')).toBe(true)
  })

  it('a WORKFLOW source posts { workflow, task }', async () => {
    draftSource({ source: 'workflow', ref: 'fix-and-verify' })
    serve()
    renderNewTask()
    await pillReady('fix-and-verify')
    fireEvent.change(textarea(), { target: { value: 'Ship it' } })
    await startTask()

    expect(postedBody()).toEqual({ task: 'Ship it', workflow: 'fix-and-verify' })
  })

  it('NO source posts the plain quick-task, records lastTask:null and no recency entry', async () => {
    serve({ createRun: { id: 'run-plain' } })
    renderNewTask()
    await pillReady()
    fireEvent.change(textarea(), { target: { value: 'Ship it' } })
    await startTask()

    expect(postedBody()).toEqual({ task: 'Ship it', workflow: 'quick-task' })
    await waitFor(() =>
      expect(requests.find((r) => r.method === 'PUT' && r.url === '/api/v1/ui-state')?.body).toEqual({
        // An honest record of a run that picked nothing — and the value that stops an older
        // cockpit restoring a stale skill from this same file.
        lastTask: null,
        // Nothing was picked, so nothing joins the recency list or the frequency map.
        lastGenerateFollowups: true,
      }),
    )
  })

  it('posts worktree:false after opt-out for every single-step source shape', async () => {
    const cases: Array<{
      label: string
      source?: { source: 'skill' | 'workflow'; ref: string }
      overrides: NonNullable<Parameters<typeof serve>[0]>
      expected: Record<string, unknown>
    }> = [
      {
        label: 'Skill',
        overrides: {},
        expected: { workflow: 'quick-task' },
      },
      {
        label: 'om-fix',
        source: { source: 'skill', ref: 'om-fix' },
        overrides: {},
        expected: { steps: [{ id: 'task', name: 'om-fix', skill: 'om-fix', prompt: '{{task}}' }] },
      },
      {
        label: 'one-step',
        source: { source: 'workflow', ref: 'one-step' },
        overrides: {
          workflows: {
            workflows: [
              ...WORKFLOWS.workflows,
              { name: 'one-step', source: 'file', capabilities: { push: true, openPr: true, postToGithub: true }, steps: [{ id: 'task', name: 'Task', prompt: '{{task}}' }] },
            ],
            issues: [],
          },
        },
        expected: { workflow: 'one-step' },
      },
    ]

    for (const testCase of cases) {
      cleanup()
      resetDraft()
      if (testCase.source) draftSource(testCase.source)
      serve(testCase.overrides)
      renderNewTask()
      await pillReady(testCase.label)
      await openOptions()
      await pickPill('isolation-pill', 'in place')
      expect(isolationPill()?.textContent).toContain('in place')
      fireEvent.change(textarea(), { target: { value: `Run ${testCase.label} in place` } })
      await startTask()
      expect(postedBody()).toMatchObject({ ...testCase.expected, worktree: false })
    }
  })

  it('carries an inherited Worktree-off policy into the submitted payload', async () => {
    serve({
      workspaceConfig: {
        ...WORKSPACE_CONFIG,
        composerDefaults: {
          ...WORKSPACE_CONFIG.composerDefaults!,
          inheritedWorktree: false,
        },
      },
    })
    renderNewTask()
    await pillReady()
    await openOptions()
    expect(isolationPill()?.textContent).toContain('in place')
    fireEvent.change(textarea(), { target: { value: 'Use the environment seed' } })
    await startTask()
    expect(postedBody()).toMatchObject({ workflow: 'quick-task', worktree: false })
  })

  it('picking a model and ×2 variants rides along; {runs} answer navigates to the FIRST variant', async () => {
    serve({ createRun: { runs: [{ id: 'v-a' }, { id: 'v-b' }] } })
    renderNewTask()
    await pillReady()

    fireEvent.pointerDown(document.querySelector('[data-slot="model-pill"]') as HTMLElement)
    let options = await screen.findAllByRole('menuitemradio')
    fireEvent.click(options.find((o) => o.textContent?.includes('sonnet')) as HTMLElement)
    await waitFor(() => expect(screen.queryAllByRole('menuitemradio')).toHaveLength(0))

    await openOptions()
    fireEvent.pointerDown(document.querySelector('[data-slot="variants-pill"]') as HTMLElement)
    options = await screen.findAllByRole('menuitemradio')
    fireEvent.click(options.find((o) => o.textContent?.includes('×2')) as HTMLElement)
    await waitFor(() =>
      expect((document.querySelector('[data-slot="variants-pill"]') as HTMLElement).textContent).toContain('×2'),
    )

    fireEvent.change(textarea(), { target: { value: 'Race two attempts' } })
    await startTask()

    expect(postedBody()).toEqual({
      task: 'Race two attempts',
      workflow: 'quick-task',
      model: 'sonnet',
      variants: 2,
    })
    await waitFor(() => expect(location()).toBe('/tasks/v-a'))
  })

  it('shows a locked native default but omits it from the direct run request', async () => {
    writeDraft({ ...readDraft(), model: 'opus' })
    serve({
      providerStatus: PROVIDERS_MULTI,
      config: {
        defaultModels: { claude: 'native-sonnet', codex: 'gpt-5.6-codex' },
        modelsLocked: true,
      },
    })
    renderNewTask()
    await pillReady()

    const modelPill = document.querySelector('[data-slot="model-pill"]') as HTMLElement
    expect(modelPill.textContent).toContain('native-sonnet')
    expect(modelPill.textContent).not.toContain('opus')
    expect(modelPill.tagName).toBe('SPAN')
    expect(modelPill.querySelector('svg')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Model' })).toBeNull()

    fireEvent.pointerDown(screen.getByRole('button', { name: 'Runner' }))
    const runnerOptions = await screen.findAllByRole('menuitemradio')
    fireEvent.click(runnerOptions.find((option) => option.textContent?.includes('Codex')) as HTMLElement)
    await waitFor(() => expect(modelPill.textContent).toContain('gpt-5.6-codex'))

    fireEvent.change(textarea(), { target: { value: 'Use native settings' } })
    await startTask()
    expect(postedBody()).toEqual({
      task: 'Use native settings',
      workflow: 'quick-task',
      runner: 'codex',
    })
  })

  it('single-backend hosts omit `runner` when it matches the server default', async () => {
    serve()
    renderNewTask()
    await pillReady()
    fireEvent.change(textarea(), { target: { value: 'no runner key' } })
    await startTask()
    expect((postedBody() as Record<string, unknown>).runner).toBeUndefined()
  })

  it('uses the active project default rather than the boot project health default', async () => {
    serve({ health: { ...HEALTH, defaultRunner: 'codex' }, config: { defaultRunner: 'claude' } })
    renderNewTask()
    await pillReady()
    fireEvent.change(textarea(), { target: { value: 'follow the project default' } })
    await startTask()
    expect((postedBody() as Record<string, unknown>).runner).toBeUndefined()
  })

  it('sends an explicit runner pick when boot health claims that runner is the default', async () => {
    serve({
      health: { ...HEALTH_MULTI, defaultRunner: 'codex' },
      config: { defaultRunner: 'claude' },
      providerStatus: PROVIDERS_MULTI,
    })
    renderNewTask()
    await pillReady()
    fireEvent.pointerDown(document.querySelector('[data-slot="runner-pill"]') as HTMLElement)
    const options = await screen.findAllByRole('menuitemradio')
    fireEvent.click(options.find((option) => option.textContent?.includes('codex')) as HTMLElement)
    fireEvent.change(textarea(), { target: { value: 'pin codex' } })
    await startTask()
    expect(postedBody()).toMatchObject({ runner: 'codex' })
  })

  it('defaults follow-up generation on, but posts and remembers an explicit opt-out', async () => {
    serve()
    renderNewTask()
    await pillReady()
    await openOptions()
    const toggle = document.querySelector(
      '[data-slot="generate-followups-toggle"]',
    ) as HTMLButtonElement
    expect(toggle.getAttribute('aria-checked')).toBe('true')

    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    fireEvent.change(textarea(), { target: { value: 'No follow-up inbox items' } })
    await startTask()

    expect((postedBody() as Record<string, unknown>).generateFollowups).toBe(false)
    await waitFor(() =>
      expect(requests.find((r) => r.method === 'PUT' && r.url === '/api/v1/ui-state')?.body).toMatchObject({
        lastGenerateFollowups: false,
      }),
    )
  })

  it('uses the remembered follow-up preference when the draft has no choice', async () => {
    serve({ uiState: { lastGenerateFollowups: false } })
    renderNewTask()
    await pillReady()
    await openOptions()
    expect(
      document
        .querySelector('[data-slot="generate-followups-toggle"]')
        ?.getAttribute('aria-checked'),
    ).toBe('false')
  })

  it('applies an interactive skill hint to untouched controls while keeping both overridable', async () => {
    // The composer opens on no source, so an interactive skill only drives the recommendation
    // once it is the selected one — here from the draft.
    draftSource({ source: 'skill', ref: 'om-fix' })
    serve({ skills: [{ ...SKILLS[0]!, interactive: true }, SKILLS[1]!] })
    renderNewTask()
    await pillReady('om-fix')
    await openOptions()

    expect(modePill()?.textContent).toContain('supervised')
    expect(isolationPill()?.textContent).toContain('in place')
    expect(screen.getByText(/recommends an interactive run in the current checkout/i)).toBeTruthy()

    await pickPill('mode-pill', 'autonomous')
    await pickPill('isolation-pill', 'worktree')
    expect(modePill()?.textContent).toContain('autonomous')
    expect(isolationPill()?.textContent).toContain('worktree')
  })

  it('lets a multi-step workflow opt out and submits worktree:false', async () => {
    draftSource({ source: 'workflow', ref: 'fix-and-verify' })
    serve({
      workflows: {
        workflows: [
          WORKFLOWS.workflows[0]!,
          {
            name: 'fix-and-verify',
            source: 'file',
            capabilities: { push: true, openPr: true, postToGithub: true },
            steps: [
              { id: 'fix', name: 'Fix', prompt: '{{task}}' },
              { id: 'verify', name: 'Verify', command: 'npm test' },
            ],
          },
        ],
        issues: [],
      },
    })
    renderNewTask()
    await pillReady('fix-and-verify')
    await openOptions()

    expect(isolationPill()?.disabled).toBe(false)
    await pickPill('isolation-pill', 'in place')
    expect(isolationPill()?.textContent).toContain('in place')
    fireEvent.change(textarea(), { target: { value: 'Run the whole workflow in place' } })
    await startTask()
    expect(postedBody()).toMatchObject({ workflow: 'fix-and-verify', worktree: false })
  })

  // #471 — the composer must not offer a switch the server overrides anyway.
  const inboxOffHealth: HealthResponse = {
    ...HEALTH,
    capabilities: { localHandoff: true, terminal: false, designMode: false, tokenMetrics: true, tokenUsageMetrics: true, costMetrics: true, followups: false, phonePairing: false, singleProject: false, automations: false, webhooks: false, dispatch: false },
  }
  const followupsToggle = () =>
    document.querySelector('[data-slot="generate-followups-toggle"]')

  it('hides the follow-up toggle when the server has the inbox off', async () => {
    serve({ health: inboxOffHealth })
    renderNewTask()
    await pillReady()
    await openOptions()
    await waitFor(() => expect(followupsToggle()).toBeNull())
    // The neighbouring controls are untouched — the gate owns exactly one row.
    expect(modePill()).not.toBeNull()
  })

  it('posts generateFollowups:false from an inbox-less server', async () => {
    serve({ health: inboxOffHealth })
    renderNewTask()
    await pillReady()
    await waitFor(() => expect(followupsToggle()).toBeNull())

    fireEvent.change(textarea(), { target: { value: 'No inbox on this server' } })
    await startTask()

    expect((postedBody() as Record<string, unknown>).generateFollowups).toBe(false)
  })

  it('does not overwrite the remembered preference it never offered', async () => {
    // The user last chose "on". With the inbox off there is no toggle, so persisting the
    // forced `false` would silently flip their choice for when CEZ_FOLLOWUPS comes back.
    serve({ health: inboxOffHealth, uiState: { lastGenerateFollowups: true } })
    renderNewTask()
    await pillReady()
    await waitFor(() => expect(followupsToggle()).toBeNull())

    fireEvent.change(textarea(), { target: { value: 'Leave my preference alone' } })
    await startTask()

    await waitFor(() =>
      expect(requests.some((r) => r.method === 'PUT' && r.url === '/api/v1/ui-state')).toBe(true),
    )
    const persisted = requests
      .filter((r) => r.method === 'PUT' && r.url === '/api/v1/ui-state')
      .map((r) => r.body as Record<string, unknown>)
    for (const body of persisted) expect(body).not.toHaveProperty('lastGenerateFollowups')
  })

})

// ---- drafts & prefill ---------------------------------------------------------------------------

describe('drafts and prefill', () => {
  it('text and picker choices survive an unmount/remount (navigation away and back)', async () => {
    serve()
    const first = renderNewTask()
    await pillReady()
    fireEvent.change(textarea(), { target: { value: 'half-written thought' } })
    fireEvent.click(sourcePill())
    await screen.findByPlaceholderText('search skills & workflows…')
    fireEvent.click(document.querySelector('[data-source-ref="fix-and-verify"]') as HTMLElement)
    await pillReady('fix-and-verify')
    first.unmount()

    renderNewTask()
    await pillReady('fix-and-verify')
    expect(textarea().value).toBe('half-written thought')
  })

  it('?skill=&ref= prefill: ref becomes the text, the skill is selected — beating the draft', async () => {
    serve()
    const first = renderNewTask()
    await pillReady()
    fireEvent.change(textarea(), { target: { value: 'stale draft' } })
    first.unmount()

    renderNewTask('/new?skill=deploy&ref=https%3A%2F%2Fgithub.com%2Fo%2Fr%2Fissues%2F5&auto=1&key=whatever')
    // auto=1 with the WRONG key resolves to the blocked/prefill path — never a run.
    await pillReady('deploy')
    expect(textarea().value).toBe('https://github.com/o/r/issues/5')
    expect(requests.some((r) => r.method === 'POST' && r.url === '/api/v1/runs')).toBe(false)
  })

  // #374: the composer is the middle of the inbox round trip — the Run link carries `todo=`,
  // and the started run must carry it back so the entry is marked started and leaves the inbox.
  it('?todo= prefill: the entry id rides along to POST /api/v1/runs so the inbox entry is marked', async () => {
    serve()
    renderNewTask('/new?skill=deploy&ref=ship%20it&todo=t1')
    await pillReady('deploy')
    await startTask()

    expect((postedBody() as Record<string, unknown>).todoId).toBe('t1')
  })

  it('a plain launch (no ?todo=) sends no todoId — the inbox is left alone', async () => {
    serve()
    renderNewTask()
    await pillReady()
    fireEvent.change(textarea(), { target: { value: 'unrelated task' } })
    await startTask()

    expect((postedBody() as Record<string, unknown>).todoId).toBeUndefined()
  })

  // The two are orthogonal concerns (#374 vs #444): turning follow-up generation OFF for the
  // NEW task must never stop the entry it was launched FROM being marked started.
  it('carries todoId even when follow-up generation is switched off', async () => {
    serve()
    renderNewTask('/new?skill=deploy&ref=ship%20it&todo=t1')
    await pillReady('deploy')
    await openOptions()
    fireEvent.click(
      document.querySelector('[data-slot="generate-followups-toggle"]') as HTMLElement,
    )
    await startTask()

    const body = postedBody() as Record<string, unknown>
    expect(body.todoId).toBe('t1')
    expect(body.generateFollowups).toBe(false)
  })

  it('submit spends the draft text', async () => {
    serve()
    renderNewTask()
    await pillReady()
    fireEvent.change(textarea(), { target: { value: 'send me' } })
    await startTask()
    await waitFor(() => expect(screen.queryByTestId('elsewhere')).not.toBeNull())

    renderNewTask()
    expect(textarea().value).toBe('')
  })
})

// ---- bookmarklet auto-start (spec 011, Step 1.3 — legacy handleDeepLink parity) -----------------

describe('bookmarklet auto-start', () => {
  const runsPosted = () => requests.filter((r) => r.method === 'POST' && r.url === '/api/v1/runs')
  const keyFetched = () => requests.some((r) => r.method === 'GET' && r.url === '/api/v1/launch-key')

  it('waits for provider status before a valid signed bookmarklet starts', async () => {
    let release!: (response: Response) => void
    serve({
      providerStatus: () =>
        new Promise<Response>((resolve) => {
          release = resolve
        }),
    })
    renderNewTask('/new?skill=deploy&ref=hello&auto=1&key=k-real')

    await waitFor(() =>
      expect(requests.some((request) => request.url === '/api/v1/providers/status')).toBe(true),
    )
    expect(keyFetched()).toBe(false)
    expect(runsPosted()).toHaveLength(0)

    release(
      new Response(JSON.stringify(PROVIDERS_CONNECTED), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    )
    await waitFor(() => expect(screen.queryByTestId('elsewhere')).not.toBeNull())
    expect(runsPosted()).toHaveLength(1)
  })

  it('waits for project config, then keeps an untouched project-default runner implicit', async () => {
    const delayedConfig = deferredJson<ConfigResponse>()
    const delayedProviders = deferredJson<ProviderStatusResponse>()
    serve({
      health: { ...HEALTH, defaultRunner: 'codex' },
      config: delayedConfig.fetch,
      providerStatus: delayedProviders.fetch,
    })
    const { client } = renderNewTask('/new?skill=deploy&ref=hello&auto=1&key=k-real')

    await waitFor(() => {
      expect(requests.some((request) => request.url === '/api/v1/config')).toBe(true)
      expect(requests.some((request) => request.url === '/api/v1/providers/status')).toBe(true)
    })
    await act(async () => {
      delayedProviders.release(PROVIDERS_CONNECTED)
      await Promise.resolve()
    })
    await waitFor(() =>
      expect(client.getQueryState(workspaceQueryKeys.providerStatus)?.status).toBe('success'),
    )
    expect(keyFetched()).toBe(false)
    expect(runsPosted()).toHaveLength(0)

    delayedConfig.release(CONFIG)
    await waitFor(() => expect(screen.queryByTestId('elsewhere')).not.toBeNull())
    expect(runsPosted().map((request) => request.body)).toEqual([
      {
        task: 'hello',
        steps: [{ id: 'task', name: 'deploy', skill: 'deploy', prompt: '{{task}}' }],
      },
    ])
  })

  it('waits for project config and keeps the form when that default is unavailable', async () => {
    const delayedConfig = deferredJson<ConfigResponse>()
    const delayedProviders = deferredJson<ProviderStatusResponse>()
    serve({ config: delayedConfig.fetch, providerStatus: delayedProviders.fetch })
    const { client } = renderNewTask('/new?skill=deploy&ref=hello&auto=1&key=k-real')

    await waitFor(() => {
      expect(requests.some((request) => request.url === '/api/v1/config')).toBe(true)
      expect(requests.some((request) => request.url === '/api/v1/providers/status')).toBe(true)
    })
    await act(async () => {
      delayedProviders.release(PROVIDERS_CONNECTED)
      await Promise.resolve()
    })
    await waitFor(() =>
      expect(client.getQueryState(workspaceQueryKeys.providerStatus)?.status).toBe('success'),
    )
    expect(keyFetched()).toBe(false)
    expect(runsPosted()).toHaveLength(0)

    delayedConfig.release({ ...CONFIG, defaultRunner: 'codex' })
    await waitFor(() => expect(textarea().value).toBe('hello'))
    expect(runsPosted()).toHaveLength(0)
    expect(screen.queryByTestId('elsewhere')).toBeNull()
  })

  it('valid key + auto=1 + skill/ref → starts unattended with the exact legacy body, then the thread', async () => {
    serve()
    renderNewTask('/new?skill=deploy&ref=hello&auto=1&key=k-real')
    await waitFor(() => expect(screen.queryByTestId('elsewhere')).not.toBeNull())

    expect(keyFetched()).toBe(true)
    // The body pin: Step 1.1's skill-source shape, nothing else on the wire — no model, no
    // runner, no variants (legacy's bookmarklet start never sent them either).
    expect(runsPosted().map((r) => r.body)).toEqual([
      { task: 'hello', steps: [{ id: 'task', name: 'deploy', skill: 'deploy', prompt: '{{task}}' }] },
    ])
    expect(location()).toBe('/tasks/r1')
    // Unattended starts do not rewrite the sticky lastTask (legacy parity).
    expect(requests.some((r) => r.method === 'PUT' && r.url === '/api/v1/ui-state')).toBe(false)
  })

  it('keeps the prefilled composer when the saved server default is disconnected', async () => {
    serve({
      providerStatus: {
        providers: [
          { provider: 'claude', status: 'disconnected', enabled: true },
          { provider: 'codex', status: 'connected', enabled: true },
          { provider: 'opencode', status: 'not-installed', enabled: true },
          { provider: 'cursor', status: 'not-installed', enabled: true },
        ],
      },
    })
    renderNewTask('/new?skill=deploy&ref=hello&auto=1&key=k-real')
    await waitFor(() => expect(textarea().value).toBe('hello'))

    expect(runsPosted()).toHaveLength(0)
    expect(screen.queryByTestId('elsewhere')).toBeNull()
  })

  it('keeps the prefilled composer when the saved server default is disabled', async () => {
    serve({
      config: { defaultRunner: 'claude' },
      providerStatus: {
        providers: [
          { provider: 'claude', status: 'connected', enabled: false },
          { provider: 'codex', status: 'connected', enabled: true },
          { provider: 'opencode', status: 'not-installed', enabled: true },
          { provider: 'cursor', status: 'not-installed', enabled: true },
        ],
      },
    })
    renderNewTask('/new?skill=deploy&ref=hello&auto=1&key=k-real')
    await waitFor(() => expect(textarea().value).toBe('hello'))

    expect(runsPosted()).toHaveLength(0)
    expect(screen.queryByTestId('elsewhere')).toBeNull()
  })

  it('keeps the prefilled composer disabled and does not POST when none are connected', async () => {
    serve({ providerStatus: PROVIDERS_NONE })
    renderNewTask('/new?skill=deploy&ref=hello&auto=1&key=k-real')

    await waitFor(() =>
      expect(textarea().placeholder).toBe('Connect an agent provider before starting a task.'),
    )
    expect(textarea().value).toBe('hello')
    expect(runsPosted()).toHaveLength(0)
    expect(screen.getByRole('link', { name: 'Configure providers' })).toBeTruthy()
  })

  it('ref only (no skill) + valid key → quick-task, exactly like legacy', async () => {
    serve()
    renderNewTask('/new?ref=hello&auto=1&key=k-real')
    await waitFor(() => expect(screen.queryByTestId('elsewhere')).not.toBeNull())
    expect(runsPosted().map((r) => r.body)).toEqual([{ task: 'hello', workflow: 'quick-task' }])
  })

  it('the legacy `task` alias for ref still auto-starts', async () => {
    serve()
    renderNewTask('/new?task=hello&auto=1&key=k-real')
    await waitFor(() => expect(screen.queryByTestId('elsewhere')).not.toBeNull())
    expect(runsPosted().map((r) => r.body)).toEqual([{ task: 'hello', workflow: 'quick-task' }])
  })

  it('an unknown skill with a valid key STILL starts (legacy never validated it client-side)', async () => {
    // The server notes `skill "…" not found — running with the plain prompt` and runs anyway
    // (src/workflows/run.ts); blocking here would break saved bookmarklets legacy honored.
    serve()
    renderNewTask('/new?skill=ghost&ref=hello&auto=1&key=k-real')
    await waitFor(() => expect(screen.queryByTestId('elsewhere')).not.toBeNull())
    expect(runsPosted().map((r) => r.body)).toEqual([
      { task: 'hello', steps: [{ id: 'task', name: 'ghost', skill: 'ghost', prompt: '{{task}}' }] },
    ])
  })

  it('wrong key + auto=1 → blocked: prefill, a toast, focus on Start, no run, key never rendered', async () => {
    serve()
    renderNewTask('/new?skill=deploy&ref=hello&auto=1&key=wrong')
    await pillReady('deploy')
    await screen.findByText('Auto-start blocked (bad key) — review and press Start')

    expect(keyFetched()).toBe(true)
    expect(runsPosted()).toHaveLength(0)
    expect(textarea().value).toBe('hello')
    expect(document.body.textContent).not.toContain('k-real')
    // Legacy focused the Run button so a bare Enter submits the reviewed form.
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Start task' })),
    )
  })

  it('missing key + auto=1 → the same blocked path', async () => {
    serve()
    renderNewTask('/new?skill=deploy&ref=hello&auto=1')
    await pillReady('deploy')
    await screen.findByText('Auto-start blocked (bad key) — review and press Start')
    expect(runsPosted()).toHaveLength(0)
    expect(textarea().value).toBe('hello')
  })

  it('valid key WITHOUT auto=1 → prefill + toast, the key is not even fetched', async () => {
    serve()
    renderNewTask('/new?skill=deploy&ref=hello&key=k-real')
    await pillReady('deploy')
    await screen.findByText('Prefilled from link — review and press Start')
    expect(keyFetched()).toBe(false)
    expect(runsPosted()).toHaveLength(0)
    expect(textarea().value).toBe('hello')
    expect(document.body.textContent).not.toContain('k-real')
  })

  it('the generic launcher link (auto=0&key=&ref=, no skill) prefills — never starts', async () => {
    // Exactly what legacy `bookmarkletUrl('', false, key)` emits: auto=0 still carries the key.
    serve()
    renderNewTask('/new?auto=0&key=k-real&ref=hello')
    await pillReady()
    await screen.findByText('Prefilled from link — review and press Start')
    expect(textarea().value).toBe('hello')
    expect(runsPosted()).toHaveLength(0)
    expect(keyFetched()).toBe(false)
  })

  it('an unknown skill on the prefill path → honest toast + the legacy quick-task embedding', async () => {
    serve()
    renderNewTask('/new?skill=ghost&ref=hello')
    await screen.findByText('Unknown skill "ghost" — prefilled for quick-task; review and press Start')
    // Legacy initFromQuery verbatim: the intent goes into the text, quick-task resolves it.
    expect(textarea().value).toBe('Use the "ghost" skill on: hello')
    // "quick-task" IS the empty picker now — the prefill lands on it by picking nothing.
    await pillReady()
    expect(sourcePill().getAttribute('data-source-kind')).toBe('none')
    expect(runsPosted()).toHaveLength(0)
  })

  it('a failed unattended POST falls back to the prefilled composer with the reason', async () => {
    serve({ createRun: { error: 'boom' }, createRunStatus: 500 })
    renderNewTask('/new?skill=deploy&ref=hello&auto=1&key=k-real')
    await screen.findByText('Auto-start failed: boom — review and press Start')
    expect(runsPosted()).toHaveLength(1)
    expect(textarea().value).toBe('hello')
    expect(location()).toBe('/new')
  })

  it('cleans the sensitive params from the URL immediately (legacy history.replaceState)', async () => {
    serve()
    renderNewTask('/new?skill=deploy&ref=hello&auto=1&key=wrong')
    await waitFor(() => expect(location()).toBe('/new'))
  })

  it('cleans the URL on plain prefill links too', async () => {
    serve()
    renderNewTask('/new?ref=hello')
    await waitFor(() => expect(location()).toBe('/new'))
  })
})

 // ---- prompt templates on /new (#413 follow-up) ---------------------------------------------------

describe('prompt templates on the new-task composer', () => {
  const ASSIGNED = [
    { id: 'assigned', label: 'Fix rules', text: 'Follow the fix rules.', skills: ['om-fix'] },
    { id: 'manual', label: 'Manual', text: 'Never auto.' },
  ]

  const templateTrigger = () => screen.getByRole('button', { name: 'Insert a prompt template' })
  const option = (id: string) =>
    document.querySelector<HTMLElement>(`[data-slot="prompt-template-option"][data-template="${id}"]`)

  const pickSource = async (ref: string) => {
    fireEvent.click(sourcePill())
    await screen.findByPlaceholderText('search skills & workflows…')
    fireEvent.click(document.querySelector(`[data-slot="source-option"][data-source-ref="${ref}"]`)!)
  }

  it('the trigger is icon-only here — the footer pill row is already full', async () => {
    serve()
    renderNewTask()
    await pillReady()

    // No "templates" word next to the icon, unlike the roomier GitHub/Inbox composers.
    expect(templateTrigger().textContent).toBe('')
    expect(templateTrigger().querySelector('svg')).not.toBeNull()
  })

  it('inserts a template into the composer draft at the caret', async () => {
    serve()
    renderNewTask()
    await pillReady()

    fireEvent.change(textarea(), { target: { value: 'Ship it' } })
    fireEvent.click(templateTrigger())
    await waitFor(() => expect(option('add-tests')).not.toBeNull())
    fireEvent.click(option('add-tests')!)

    await waitFor(() =>
      expect(textarea().value).toBe('Ship it\n\nAlso add or update tests covering this change.'),
    )
  })

  it('picking a skill auto-applies the templates assigned to it into an empty composer', async () => {
    serve({ uiState: { promptTemplates: ASSIGNED } })
    renderNewTask()
    await pillReady()

    await pickSource('om-fix')
    await waitFor(() => expect(textarea().value).toBe('Follow the fix rules.'))
  })

  it('switching to a skill with nothing assigned takes the auto-applied text back out', async () => {
    serve({ uiState: { promptTemplates: ASSIGNED } })
    renderNewTask()
    await pillReady()

    await pickSource('om-fix')
    await waitFor(() => expect(textarea().value).toBe('Follow the fix rules.'))

    await pickSource('deploy')
    await waitFor(() => expect(textarea().value).toBe(''))
  })

  it('NEVER overwrites a draft the user already typed', async () => {
    serve({ uiState: { promptTemplates: ASSIGNED } })
    renderNewTask()
    await pillReady()

    fireEvent.change(textarea(), { target: { value: 'my own words' } })
    await pickSource('om-fix')

    await waitFor(() => expect(sourcePill().textContent).toContain('om-fix'))
    expect(textarea().value).toBe('my own words')
  })

  it('a workflow never auto-applies — assignment is a skill concept', async () => {
    serve({ uiState: { promptTemplates: ASSIGNED } })
    renderNewTask()
    await pillReady()

    await pickSource('fix-and-verify')
    await waitFor(() => expect(sourcePill().textContent).toContain('fix-and-verify'))
    expect(textarea().value).toBe('')
  })

  it('the auto-applied text is what actually gets submitted', async () => {
    serve({ uiState: { promptTemplates: ASSIGNED } })
    renderNewTask()
    await pillReady()

    await pickSource('om-fix')
    await waitFor(() => expect(textarea().value).toBe('Follow the fix rules.'))

    await startTask()
    // The auto-applied text is the real task text on the wire, not just something on screen.
    expect(postedBody()).toMatchObject({
      task: 'Follow the fix rules.',
      steps: [{ id: 'task', name: 'om-fix', skill: 'om-fix', prompt: '{{task}}' }],
    })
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
      status: { provider: 'claude', status: 'connected', profileId: 'work' },
      files: [],
    },
  ],
}

const DISCOVERED_SIGNED_OUT: ProviderStatusResponse = {
  providers: [{ provider: 'claude', status: 'disconnected', enabled: true }],
}
const BACKUP_POLICY: AgentFallbackPolicy = {
  enabled: true,
  candidates: [{ provider: 'claude', profileId: 'default' }],
  revision: 1,
  incarnation: null,
  revocation: null,
}

function endpointProfiles(state: 'connected' | 'no-credit' | 'key-rejected', models: string[] = []): AgentProfilesResponse {
  return {
    ...ACCOUNTS,
    profiles: ACCOUNTS.profiles.map((profile) => profile.isDefault ? profile : {
      ...profile,
      status: { provider: 'claude', profileId: profile.id, status: state === 'connected' ? 'connected' : 'disconnected' },
      apiKey: { endpoint: 'https://gateway.example.test', state, models },
      endpointModels: models,
    }),
  }
}

/** The one pill that now carries both: which agent, and which of that agent's logins. */
const runnerPill = () => document.querySelector('[data-slot="runner-pill"]') as HTMLElement | null

/** Open a PickerPill and click the option whose label contains `match`. */
const pickFrom = async (pill: HTMLElement, match: string) => {
  fireEvent.pointerDown(pill)
  const options = await screen.findAllByRole('menuitemradio')
  fireEvent.click(options.find((o) => o.textContent?.includes(match)) as HTMLElement)
}

/**
 * The account lives INSIDE the runner pill (spec 2026-07-29-agent-profiles): "which agent" and
 * "which of my logins for that agent" are one decision, and the composer row already carries six
 * pills. The account defaults to whatever the repo is set to and is overridable per task.
 */
describe('the composer runner pill carries the account', () => {
  it('adds nothing when no second login exists — the zero-config composer is unchanged', async () => {
    serve({
      agentProfiles: { ...ACCOUNTS, profiles: ACCOUNTS.profiles.filter((p: (typeof ACCOUNTS)['profiles'][number]) => p.isDefault) },
    })
    renderNewTask()
    await pillReady()
    // Settled: the model pill (rendered unconditionally beside it) is up, so this is not a race.
    await waitFor(() => expect(document.querySelector('[data-slot="model-pill"]')).not.toBeNull())
    // One runner and no accounts leaves nothing to choose, so the pill stays away entirely.
    expect(runnerPill()).toBeNull()
    expect(document.querySelector('[data-slot="account-pill"]')).toBeNull()
  })

  it('lists every agent-and-login as ONE flat row, on a single-runner host too', async () => {
    // Two regressions in one: folding the account into the runner pill must not hide it on a
    // claude-only machine (where the pill never used to render), and the list must be flat —
    // one row per thing that can run the task, not a runner choice with an account choice nested
    // under it.
    serve({ agentProfiles: ACCOUNTS })
    renderNewTask()
    await pillReady()
    await waitFor(() => expect(runnerPill()).not.toBeNull())

    fireEvent.pointerDown(runnerPill()!)
    const options = await screen.findAllByRole('menuitemradio')
    expect(options.map((o) => o.textContent?.replace(/\s+/g, ' '))).toEqual([
      'claude · Default/home/u/.claude'.replace(/\s+/g, ' '),
      'claude · Klaudiusz~/.claude-klaudiusz'.replace(/\s+/g, ' '),
    ])
    // Each row names its folder: the labels are cezar's invention, the folder is the account.
    expect(options[1]?.textContent).toContain('~/.claude-klaudiusz')
  })

  it('starts on the account the repo is set to, without the user picking anything', async () => {
    serve({
      agentProfiles: { ...ACCOUNTS, selections: { '/repo': { claude: 'klaudiusz' } } },
    })
    renderNewTask()
    await pillReady()
    // The repo's choice IS the initial selection — no "repo default" abstraction to decode.
    await waitFor(() => expect(runnerPill()?.textContent).toContain('claude · Klaudiusz'))

    fireEvent.change(textarea(), { target: { value: 'do the thing' } })
    await startTask()
    // …and an untouched pill still sends nothing, so the repo stays in charge.
    expect(postedBody()).not.toHaveProperty('agentProfile')
  })

  it('sends `default` explicitly when the repo points elsewhere — not an absent key', async () => {
    // The one case where "follow the repo" and "the discovered account" differ. An absent key would
    // run the task on Klaudiusz, which is the opposite of what picking `claude · Default` says.
    serve({
      agentProfiles: { ...ACCOUNTS, selections: { '/repo': { claude: 'klaudiusz' } } },
    })
    renderNewTask()
    await pillReady()
    await waitFor(() => expect(runnerPill()?.textContent).toContain('claude · Klaudiusz'))

    await pickFrom(runnerPill()!, 'Default')
    await waitFor(() => expect(runnerPill()?.textContent).toContain('claude · Default'))
    fireEvent.change(textarea(), { target: { value: 'do the thing' } })
    await startTask()

    expect(postedBody()).toMatchObject({ agentProfile: 'default' })
  })

  it('sends the picked account on the wire', async () => {
    serve({ agentProfiles: ACCOUNTS })
    renderNewTask()
    await pillReady()
    await waitFor(() => expect(runnerPill()).not.toBeNull())

    await pickFrom(runnerPill()!, 'Klaudiusz')
    // The pill says which login the task will really use, not just which agent.
    await waitFor(() => expect(runnerPill()?.textContent).toContain('claude · Klaudiusz'))
    fireEvent.change(textarea(), { target: { value: 'do the thing' } })
    await startTask()

    expect(postedBody()).toMatchObject({ agentProfile: 'klaudiusz' })
  })

  it('sends NOTHING when the repo default is left alone', async () => {
    serve({ agentProfiles: ACCOUNTS })
    renderNewTask()
    await pillReady()
    await waitFor(() => expect(runnerPill()).not.toBeNull())

    fireEvent.change(textarea(), { target: { value: 'do the thing' } })
    await startTask()
    // An absent key means "follow the repo", which is what an untouched control means.
    expect(postedBody()).not.toHaveProperty('agentProfile')
  })

  it('switches back to the discovered account after picking another', async () => {
    serve({ agentProfiles: ACCOUNTS })
    renderNewTask()
    await pillReady()
    await waitFor(() => expect(runnerPill()).not.toBeNull())

    await pickFrom(runnerPill()!, 'Klaudiusz')
    await waitFor(() => expect(runnerPill()?.textContent).toContain('claude · Klaudiusz'))
    await pickFrom(runnerPill()!, 'Default')
    await waitFor(() => expect(runnerPill()?.textContent).toContain('claude · Default'))

    fireEvent.change(textarea(), { target: { value: 'do the thing' } })
    await startTask()
    // This repo has no selection of its own, so `default` and "follow the repo" agree — but the
    // pick was explicit, and saying so keeps it true if the repo setting changes before it starts.
    expect(postedBody()).toMatchObject({ agentProfile: 'default' })
  })

  it('offers the connected endpoint while the selected discovered account is signed out', async () => {
    serve({ agentProfiles: endpointProfiles('connected'), providerStatus: DISCOVERED_SIGNED_OUT })
    renderNewTask()
    await pillReady()
    await waitFor(() => expect(runnerPill()?.textContent).toContain('claude · Default'))
    fireEvent.change(textarea(), { target: { value: 'use the intended account' } })
    expect(await screen.findByText(/account "Default" is not signed in/)).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Start task' }) as HTMLButtonElement).disabled).toBe(true)
    expect(postedBody()).toBeUndefined()

    await pickFrom(runnerPill()!, 'Klaudiusz')
    await startTask()
    expect(postedBody()).toMatchObject({ runner: 'claude', agentProfile: 'klaudiusz' })
  })

  it.each([['git repo', REPO, HEALTH], ['non-git project', REPO_NO_GIT, HEALTH_NO_GIT]] as const)(
    'can start on a connected %s endpoint while the discovered account is signed out', async (_, repo, health) => {
      serve({
        repo, health,
        agentProfiles: { ...endpointProfiles('connected'), selections: { '/repo': { claude: 'klaudiusz' } } },
        providerStatus: DISCOVERED_SIGNED_OUT,
      })
      renderNewTask()
      await pillReady()
      expect(runnerPill()?.textContent).toContain('claude · Klaudiusz')
      fireEvent.change(textarea(), { target: { value: 'use this project’s endpoint' } })
      await startTask()
      expect(postedBody()).not.toHaveProperty('agentProfile')
    },
  )

  it('keeps an explicit account selected when it becomes held, even with fallback enabled', async () => {
    const profiles = endpointProfiles('connected')
    serve({
      agentProfiles: profiles,
      providerStatus: { providers: [...DISCOVERED_SIGNED_OUT.providers, { provider: 'codex', status: 'connected', enabled: true }] },
      fallbackPolicy: BACKUP_POLICY,
      accountStatus: { klaudiusz: 'disconnected' },
    })
    const { client } = renderNewTask()
    await pillReady()
    await pickFrom(runnerPill()!, 'Klaudiusz')
    fireEvent.change(textarea(), { target: { value: 'stay on the pinned account' } })
    act(() => client.setQueryData(workspaceQueryKeys.agentProfiles, endpointProfiles('no-credit')))

    expect(await screen.findByText(/account "Klaudiusz" has no API credit/)).toBeTruthy()
    expect(runnerPill()?.textContent).toContain('claude · Klaudiusz')
    expect((screen.getByRole('button', { name: 'Start task' }) as HTMLButtonElement).disabled).toBe(true)
    expect(postedBody()).toBeUndefined()

    await pickFrom(runnerPill()!, 'codex')
    await startTask()
    expect(postedBody()).toMatchObject({ runner: 'codex' })
    expect(postedBody()).not.toHaveProperty('agentProfile')
  })

  it('offers the selected endpoint’s models and submits the verified model after a same-runner switch', async () => {
    writeDraft({ ...readDraft(), text: 'use the endpoint model', runner: 'claude', model: 'opus', reasoningEffort: 'high' })
    serve({ agentProfiles: endpointProfiles('connected', ['gateway/task-model']) })
    renderNewTask()
    await pillReady()
    await pickFrom(runnerPill()!, 'Klaudiusz')

    const modelPill = () => document.querySelector<HTMLElement>('[data-slot="model-pill"]')!
    await waitFor(() => expect(modelPill().textContent).toContain('gateway/task-model'))
    fireEvent.pointerDown(modelPill())
    const endpointModel = await screen.findByRole('menuitemradio', { name: /gateway\/task-model/ })
    expect(screen.queryByRole('menuitemradio', { name: /opus/i })).toBeNull()
    fireEvent.click(endpointModel)
    await startTask()
    expect(postedBody()).toMatchObject({ agentProfile: 'klaudiusz', model: 'gateway/task-model' })
    expect(postedBody()).not.toHaveProperty('reasoningEffort')
  })

  it('drops an endpoint model when switching back to the discovered account', async () => {
    writeDraft({
      ...readDraft(), text: 'use the discovered account', runner: 'claude',
      agentProfile: 'klaudiusz', model: 'gateway/task-model',
    })
    serve({ agentProfiles: endpointProfiles('connected', ['gateway/task-model']) })
    renderNewTask()
    await pillReady()
    await pickFrom(runnerPill()!, 'Default')
    await startTask()
    expect(postedBody()).toMatchObject({ agentProfile: 'default' })
    expect(postedBody()).not.toHaveProperty('model')
  })

  it('preserves a removed explicit account until the user picks another', async () => {
    writeDraft({ ...readDraft(), text: 'keep this draft', runner: 'claude', agentProfile: 'removed-account' })
    serve({ agentProfiles: ACCOUNTS, providerStatus: PROVIDERS_MULTI })
    renderNewTask()
    await pillReady()

    expect(await screen.findByText(/account "removed-account" is unavailable/)).toBeTruthy()
    expect(runnerPill()?.textContent).toContain('claude · removed-account')
    expect((screen.getByRole('button', { name: 'Start task' }) as HTMLButtonElement).disabled).toBe(true)
    expect(postedBody()).toBeUndefined()

    await pickFrom(runnerPill()!, 'Default')
    await startTask()
    expect(postedBody()).toMatchObject({ agentProfile: 'default' })
  })

  // Telemetry ac53a6ef (0.15.2): `GET /providers/status` describes the discovered login only, so a
  // project on a signed-out named account looked startable and every Start came back a 409 that
  // pointed at a Providers card showing Claude connected.
  describe('a signed-out selected account', () => {
    const SIGNED_OUT_MESSAGE =
      'Claude Code account "Klaudiusz" is not signed in. Sign it in under Settings → Agents → Accounts, or choose another account for this task.'
    const signedOut = (): AgentProfilesResponse => ({
      ...ACCOUNTS,
      selections: { '/repo': { claude: 'klaudiusz' } },
      profiles: ACCOUNTS.profiles.map((profile: (typeof ACCOUNTS)['profiles'][number]) =>
        profile.isDefault ? profile : { ...profile, status: { provider: 'claude', status: 'disconnected', profileId: 'klaudiusz' } }),
    })

    it('says so before Start, and does not post a run the server would refuse', async () => {
      serve({ agentProfiles: signedOut(), accountStatus: { klaudiusz: 'disconnected' } })
      renderNewTask()
      await pillReady()
      const alert = await waitFor(() => {
        const node = document.querySelector('[data-slot="account-signed-out"]')
        expect(node).not.toBeNull()
        return node as HTMLElement
      })
      expect(alert.textContent).toContain(SIGNED_OUT_MESSAGE)
      expect(within(alert).getByRole('link', { name: 'Agent accounts' }).getAttribute('href')).toBe('/settings/global/accounts')

      fireEvent.change(textarea(), { target: { value: 'do the thing' } })
      fireEvent.click(screen.getByRole('button', { name: 'Start task' }))
      // Verified fresh before refusing, exactly like the server gate.
      await waitFor(() => expect(requests.some((r) => r.url.endsWith('/klaudiusz/status?refresh=1'))).toBe(true))
      await screen.findAllByText(SIGNED_OUT_MESSAGE) // the toast; the alert also carries its link
      expect(requests.some((r) => r.method === 'POST' && r.url === '/api/v1/runs')).toBe(false)
      expect(textarea().value).toBe('do the thing')
    })

    it('starts once the fresh probe finds the account signed in — a terminal login is honoured', async () => {
      const accountStatus: Record<string, 'connected' | 'disconnected'> = { klaudiusz: 'disconnected' }
      serve({ agentProfiles: signedOut(), accountStatus })
      renderNewTask()
      await pillReady()
      await waitFor(() => expect(document.querySelector('[data-slot="account-signed-out"]')).not.toBeNull())

      accountStatus.klaudiusz = 'connected'
      fireEvent.change(textarea(), { target: { value: 'do the thing' } })
      await startTask()
      expect(postedBody()).not.toHaveProperty('agentProfile')
    })

    it('never blocks on the listing alone — its cached status can be arbitrarily old', async () => {
      serve({ agentProfiles: signedOut(), accountStatus: { klaudiusz: 'connected' } })
      renderNewTask()
      await pillReady()
      await waitFor(() => expect(requests.some((r) => r.url.endsWith('/klaudiusz/status'))).toBe(true))

      fireEvent.change(textarea(), { target: { value: 'do the thing' } })
      await startTask()
      expect(document.querySelector('[data-slot="account-signed-out"]')).toBeNull()
    })

    it('lets the server try an automatic backup for an implicit held API-key account', async () => {
      serve({
        agentProfiles: { ...endpointProfiles('no-credit'), selections: signedOut().selections },
        fallbackPolicy: BACKUP_POLICY,
        accountStatus: { klaudiusz: 'disconnected' },
      })
      renderNewTask()
      await pillReady()
      await waitFor(() => expect(requests.some((r) => r.url.includes('/fallback-policy'))).toBe(true))

      fireEvent.change(textarea(), { target: { value: 'do the thing' } })
      const start = () => screen.getByRole('button', { name: 'Start task' }) as HTMLButtonElement
      await waitFor(() => expect(start().disabled).toBe(false))
      await startTask()
      expect(postedBody()).not.toHaveProperty('agentProfile')
      expect(document.querySelector('[data-slot="account-signed-out"]')).toBeNull()
    })

    it.each([
      [{ ...BACKUP_POLICY, enabled: false }, /Automatic fallback is off/],
      [{ ...BACKUP_POLICY, candidates: [] }, /No backup account is configured/],
      [{ ...BACKUP_POLICY, candidates: [{ provider: 'claude', profileId: 'klaudiusz' }] }, /No backup account is configured/],
    ] satisfies [AgentFallbackPolicy, RegExp][])('explains an implicit hold when policy is %j', async (fallbackPolicy, notice) => {
      serve({
        agentProfiles: { ...endpointProfiles('key-rejected'), selections: signedOut().selections },
        providerStatus: DISCOVERED_SIGNED_OUT,
        fallbackPolicy,
        accountStatus: { klaudiusz: 'disconnected' },
      })
      renderNewTask()
      await pillReady()
      fireEvent.change(textarea(), { target: { value: 'show why the task cannot start' } })

      expect((await screen.findByText(notice)).textContent).toContain('has a rejected API key')
      expect((screen.getByRole('button', { name: 'Start task' }) as HTMLButtonElement).disabled).toBe(true)
      expect(postedBody()).toBeUndefined()
    })

    it('leaves automatic fallback to the server on a paired phone', async () => {
      serve({
        agentProfiles: { ...endpointProfiles('no-credit'), hostPaths: false, defaults: { claude: 'klaudiusz' } },
        providerStatus: DISCOVERED_SIGNED_OUT,
        accountStatus: { klaudiusz: 'disconnected' },
      })
      renderNewTask()
      await pillReady()
      fireEvent.change(textarea(), { target: { value: 'start from a paired phone' } })
      await startTask()

      expect(requests.some((r) => r.url.includes('/fallback-policy'))).toBe(false)
      expect(postedBody()).not.toHaveProperty('agentProfile')
    })

    it('sends an explicit held account to the scheduled preflight without substituting a backup', async () => {
      writeDraft({ ...readDraft(), text: 'preview on the selected account', runner: 'claude', agentProfile: 'klaudiusz' })
      serve({
        agentProfiles: endpointProfiles('no-credit'),
        providerStatus: DISCOVERED_SIGNED_OUT,
        fallbackPolicy: BACKUP_POLICY,
        health: { ...HEALTH, capabilities: { ...HEALTH.capabilities, automations: true } },
        deferredPreview: async () => Response.json({
          available: false, reason: 'account-unverifiable', message: 'The selected account cannot be checked.',
        }),
      })
      renderNewTask()
      await pillReady()
      await openScheduleMenu()
      await waitFor(() => expect((screen.getByLabelText('After usage limit resets') as HTMLInputElement).disabled).toBe(false))
      fireEvent.click(screen.getByLabelText('After usage limit resets'))

      expect(await screen.findAllByText('The selected account cannot be checked.')).not.toHaveLength(0)
      const preview = requests.find((r) => r.url.endsWith('/deferred-start/preview'))
      expect(preview?.body).toMatchObject({ task: { runner: 'claude', agentProfile: 'klaudiusz' } })
      expect((screen.getByRole('button', { name: 'Schedule task' }) as HTMLButtonElement).disabled).toBe(true)
      expect(postedBody()).toBeUndefined()
    })
  })

  it('drops an account belonging to another runner when the runner switches', async () => {
    // A Claude account must not ride along into a codex run: the id means nothing there, and
    // sending it would assert a choice the user never made for that engine.
    serve({ agentProfiles: ACCOUNTS, health: HEALTH_MULTI, providerStatus: PROVIDERS_MULTI })
    renderNewTask()
    await pillReady()
    await waitFor(() => expect(runnerPill()).not.toBeNull())

    await pickFrom(runnerPill()!, 'Klaudiusz')
    await waitFor(() => expect(runnerPill()?.textContent).toContain('Klaudiusz'))

    await pickFrom(runnerPill()!, 'codex')

    // Codex has no second login, so the account group goes away and the pill is a runner again…
    await waitFor(() => expect(runnerPill()?.textContent?.trim()).toBe('codex'))
    fireEvent.change(textarea(), { target: { value: 'do the thing' } })
    await startTask()
    // …and nothing account-shaped reaches the wire.
    expect(postedBody()).not.toHaveProperty('agentProfile')
  })
})

// ---- the Dispatch toggle (spec 2026-09-10-dispatch) --------------------------------------------

describe('the Dispatch toggle', () => {
  const HEALTH_DISPATCH: HealthResponse = {
    ...HEALTH,
    capabilities: { ...HEALTH.capabilities, dispatch: true },
  }
  const dispatchToggle = () =>
    document.querySelector('[data-slot="dispatch-toggle"]') as HTMLButtonElement | null
  const worktreeToggle = () => isolationPill()!
  const autonomousToggle = () => modePill()!
  const note = () => document.querySelector('[data-slot="run-mode-note"]')?.textContent
  const hint = () => document.querySelector('[data-slot="dispatch-hint"]')
  const settings = () => document.querySelector('[data-slot="dispatch-settings"]')
  /** The desktop split pill's chevron — the settings route a mouse actually has. */
  const settingsTrigger = () =>
    document.querySelector('[data-slot="dispatch-settings-trigger"]') as HTMLButtonElement | null

  /** Render with dispatch on the server and wait for the icon to be there. */
  async function readyWithDispatch(overrides: Parameters<typeof serve>[0] = {}) {
    serve({ health: HEALTH_DISPATCH, ...overrides })
    renderNewTask()
    await pillReady()
    await openOptions()
    await waitFor(() => expect(dispatchToggle()).not.toBeNull())
    return dispatchToggle()!
  }

  /** Hold the icon past the long-press delay. Fake timers only for the hold itself — the
   *  rest of the harness (`waitFor`, react-query) runs on real ones. */
  function longPress(target: HTMLElement) {
    vi.useFakeTimers()
    try {
      fireEvent.pointerDown(target, { button: 0, clientX: 5, clientY: 5 })
      act(() => vi.advanceTimersByTime(500))
    } finally {
      vi.useRealTimers()
    }
    // What the browser sends after the hold — the click must be swallowed, not toggle.
    fireEvent.pointerUp(target)
    fireEvent.click(target)
  }

  it('is hidden while the server has dispatch off, and sends nothing', async () => {
    serve()
    renderNewTask()
    await pillReady()
    await openOptions()
    expect(dispatchToggle()).toBeNull()
    fireEvent.change(textarea(), { target: { value: 'Plain run' } })
    await startTask()
    expect(postedBody()).not.toHaveProperty('dispatch')
  })

  it('renders off by default when the capability is on; off sends no dispatch key', async () => {
    const toggle = await readyWithDispatch()
    expect(toggle.getAttribute('role')).toBe('switch')
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    expect(toggle.getAttribute('aria-label')).toBe('Dispatch')
    expect(hint()).toBeNull()
    fireEvent.change(textarea(), { target: { value: 'Still a plain run' } })
    await startTask()
    expect(postedBody()).not.toHaveProperty('dispatch')
  })

  it('a tap turns it on: hint, forced worktree, autonomous by default, and the bare `{}` on the wire', async () => {
    const toggle = await readyWithDispatch()
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-checked')).toBe('true')

    // The hint line under the composer, and the header's one-liner, both say what changed.
    expect(hint()?.textContent).toContain('Dispatch is on.')
    expect(hint()?.textContent).toContain('Long-press the icon for limits.')
    expect(note()).toBe('Runs on its own and fans work out to subtasks — it will not pause for you.')

    // Subtasks fork off this task's commits, so the worktree is no longer the user's call.
    expect(worktreeToggle().disabled).toBe(true)
    expect(worktreeToggle().textContent).toContain('worktree')
    expect(worktreeToggle().title).toBe("Dispatch forks this task's commits — subtasks need a worktree")
    expect(autonomousToggle().textContent).toContain('autonomous')

    fireEvent.change(textarea(), { target: { value: 'Review every open PR' } })
    await startTask()
    const body = postedBody() as Record<string, unknown>
    expect(body.dispatch).toEqual({})
    expect(body).not.toHaveProperty('worktree')
    expect(body.autonomous).toBe(true)
  })

  it('an explicit Autonomous off survives dispatch, and the note says so', async () => {
    const toggle = await readyWithDispatch()
    fireEvent.click(toggle)
    await pickPill('mode-pill', 'supervised')
    expect(autonomousToggle().textContent).toContain('supervised')
    expect(note()).toBe('Fans work out to subtasks in isolated worktrees.')

    // Off again: the ordinary note and an enabled worktree chip come back.
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    expect(hint()).toBeNull()
    expect(worktreeToggle().disabled).toBe(false)
    expect(note()).toBe('Runs in an isolated worktree — review everything before it lands.')
  })

  it('on desktop the chevron opens the settings without toggling; limits set there turn it on and ride the body', async () => {
    const toggle = await readyWithDispatch()
    // A mouse has no natural hold: the split pill's chevron is the route to the settings.
    fireEvent.click(settingsTrigger()!)
    await waitFor(() => expect(settings()).not.toBeNull())
    // The chevron is the secondary action — it did not flip the switch.
    expect(toggle.getAttribute('aria-checked')).toBe('false')

    await pickSelect('Max subtasks', '10')
    await pickSelect('In flight at once', '2')
    // A limit is a statement about a dispatch that will happen: setting one turns it on.
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    expect(hint()).not.toBeNull()
    expect(readDraft().dispatch).toEqual({ maxSubtasks: 10, inFlight: 2 })

    fireEvent.change(textarea(), { target: { value: 'Fan out the review' } })
    await startTask()
    expect((postedBody() as Record<string, unknown>).dispatch).toEqual({ maxSubtasks: 10, inFlight: 2 })
  })

  it('the settings offer the host runners and the model catalog of the chosen subtask runner', async () => {
    const toggle = await readyWithDispatch({ health: { ...HEALTH_DISPATCH, checks: HEALTH_MULTI.checks }, providerStatus: PROVIDERS_MULTI })
    fireEvent.click(settingsTrigger()!)
    await waitFor(() => expect(settings()).not.toBeNull())

    // The repo's Select, not a native one (design Proposal 9).
    expect(document.querySelector('select[data-slot="dispatch-runner"]')).toBeNull()
    expect(await selectOptions('Subtask runner')).toEqual(['same as parent', 'claude', 'codex'])
    // "same as parent" resolves against the parent's (claude) catalog — the live one.
    expect(await selectOptions('Subtask model')).toEqual(['same as parent', 'opus', 'sonnet'])

    // Picking a model, then another runner: the model pin is dropped with it (presets are
    // per-runner), and the list becomes CODEX's — its own discovered catalog, not the parent's
    // and not the `auto`-only static presets discovery replaced (#784/#794).
    await pickSelect('Subtask model', 'sonnet')
    expect(readDraft().dispatch).toEqual({ model: 'sonnet' })
    await pickSelect('Subtask runner', 'codex')
    expect(readDraft().dispatch).toEqual({ runner: 'codex' })
    await waitFor(async () => expect(await selectOptions('Subtask model')).toEqual(['same as parent', 'gpt-future']))
    await pickSelect('Subtask model', 'gpt-future')
    expect(readDraft().dispatch).toEqual({ runner: 'codex', model: 'gpt-future' })
    fireEvent.change(screen.getByLabelText('Budget per subtask'), { target: { value: '2.5' } })
    expect(readDraft().dispatch).toEqual({ runner: 'codex', model: 'gpt-future', budgetUsd: 2.5 })

    // Back to the parent's runner: the pin is dropped again and the parent's catalog returns.
    await pickSelect('Subtask runner', 'same as parent')
    expect(readDraft().dispatch).toEqual({ budgetUsd: 2.5 })
    await waitFor(async () => expect(await selectOptions('Subtask model')).toEqual(['same as parent', 'opus', 'sonnet']))

    // The header switch is the same on/off as the pill.
    fireEvent.click(document.querySelector('[data-slot="dispatch-settings-switch"]')!)
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    expect(readDraft().dispatch).toBeNull()
  })

  it("a Codex subtask under a Claude parent can pin a Codex model, and it rides the body", async () => {
    await readyWithDispatch({ health: { ...HEALTH_DISPATCH, checks: HEALTH_MULTI.checks }, providerStatus: PROVIDERS_MULTI })
    fireEvent.click(settingsTrigger()!)
    await waitFor(() => expect(settings()).not.toBeNull())

    // The composer itself stays on claude — only the SUBTASKS run as codex.
    await pickSelect('Subtask runner', 'codex')
    await waitFor(async () => expect(await selectOptions('Subtask model')).toEqual(['same as parent', 'gpt-future']))
    await pickSelect('Subtask model', 'gpt-future')

    fireEvent.change(textarea(), { target: { value: 'Fan this out to codex' } })
    await startTask()
    const body = postedBody() as Record<string, unknown>
    expect(body.dispatch).toEqual({ runner: 'codex', model: 'gpt-future' })
    // The parent's own engine is untouched by the subtask pick.
    expect(body).not.toHaveProperty('model')
  })

  it('the keyboard reaches the settings with ArrowDown', async () => {
    const toggle = await readyWithDispatch()
    fireEvent.keyDown(toggle, { key: 'ArrowDown' })
    await waitFor(() => expect(settings()).not.toBeNull())
    expect(toggle.getAttribute('aria-checked')).toBe('false')
  })

  it('on a phone the settings are a bottom sheet, not a popover', async () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn((query: string) => ({
        matches: query !== '(min-width: 768px)',
        media: query,
        addEventListener() {},
        removeEventListener() {},
      })),
    )
    const toggle = await readyWithDispatch()
    // No chevron on a phone — the hold is the route there, and the pill stays a single icon.
    expect(settingsTrigger()).toBeNull()
    longPress(toggle)
    await waitFor(() => expect(settings()).not.toBeNull())
    expect(settings()?.getAttribute('data-slot')).toBe('dispatch-settings')
    expect(document.querySelector('[data-slot="sheet-overlay"]')).not.toBeNull()
    // The Options panel is a popover of its own; the settings are not inside one.
    expect(document.querySelector('[data-slot="popover-content"] [data-slot="dispatch-settings"]')).toBeNull()

    // The sheet's close button is absolutely positioned over the top-right corner, which is where
    // the settings header keeps its on/off switch — without the reserved strip the X swallows it.
    expect(settings()?.className).toContain('pt-16')
  })

  it('survives a remount through the draft, and is dropped when the server no longer offers it', async () => {
    const first = await readyWithDispatch()
    fireEvent.click(first)
    expect(readDraft().dispatch).toEqual({})
    cleanup()

    // Same draft, dispatch turned off server-side: no icon, and the stored intent is not sent.
    serve()
    renderNewTask()
    await pillReady()
    await openOptions()
    expect(dispatchToggle()).toBeNull()
    expect(worktreeToggle().disabled).toBe(false)
    fireEvent.change(textarea(), { target: { value: 'Server says no' } })
    await startTask()
    expect(postedBody()).not.toHaveProperty('dispatch')
  })
})

describe('trunk-based projects (spec 2026-10-20-trunk-based-projects)', () => {
  const TRUNK_SKILLS: Skill[] = [
    ...SKILLS,
    { name: 'ingest', description: 'File a note', body: '', path: '/p/ingest.md', source: 'ai' },
    { name: 'ask', description: 'Answer from the notes', body: '', path: '/p/ask.md', source: 'ai' },
  ]
  const TRUNK_CONFIG: Partial<ConfigResponse> = {
    profile: 'trunk',
    taskWorkspace: 'in-place',
    landing: 'auto',
    defaultSkill: 'ingest',
    askSkill: 'ask',
  }
  const note = () => document.querySelector('[data-slot="run-mode-note"]')?.textContent

  it('files a note in place with the default skill', async () => {
    serve({ config: TRUNK_CONFIG, skills: TRUNK_SKILLS })
    renderNewTask()
    await pillReady('ingest')
    expect(note()).toContain('review the changes, then Commit lands them on the base branch')
    fireEvent.change(textarea(), { target: { value: '1on1 with Bjorn, I owe him the deck by Friday' } })
    await startTask()
    expect(postedBody()).toMatchObject({
      worktree: false,
      steps: [{ skill: 'ingest' }],
    })
    expect(postedBody()).not.toHaveProperty('readOnly')
    // The default skill must not make the task autonomous: that would land it unreviewed.
    expect(postedBody()).not.toHaveProperty('autonomous')
  })

  it('asks a question read-only with the Ask skill', async () => {
    serve({ config: TRUNK_CONFIG, skills: TRUNK_SKILLS })
    renderNewTask()
    await pillReady('ingest')
    fireEvent.change(textarea(), { target: { value: "what's open with Daniel?" } })
    await openOptions()
    await waitFor(() => expect(document.querySelector('[data-slot="ask-toggle"]')?.getAttribute('aria-checked')).toBe('true'))
    expect(isolationPill()).toBeNull()
    await startTask()
    expect(postedBody()).toMatchObject({ readOnly: true, steps: [{ skill: 'ask' }] })
    expect(postedBody()).not.toHaveProperty('worktree')
  })

  it('lets the project default win over a Worktree choice remembered from before it changed', async () => {
    localStorage.setItem('cez-new-task-draft', JSON.stringify({ worktree: true }))
    serve({ config: TRUNK_CONFIG, skills: TRUNK_SKILLS })
    renderNewTask()
    await pillReady('ingest')
    await openOptions()
    expect(isolationPill()?.textContent).toContain('in place')
    // Picking it now is a choice made under this setting, so it sticks.
    await pickPill('isolation-pill', 'worktree')
    await waitFor(() => expect(isolationPill()?.textContent).toContain('worktree'))
  })

  it('leaves a branch-per-task project without the Ask chip', async () => {
    serve()
    renderNewTask()
    await pillReady()
    await openOptions()
    expect(document.querySelector('[data-slot="ask-toggle"]')).toBeNull()
  })
})

it.each([['trailing space', 'Later '], ['trailing newline', 'Later\n']])('schedules a checked prompt with a %s', async (_, text) => {
  serve({
    health: { ...HEALTH, capabilities: { ...HEALTH.capabilities, automations: true } },
    deferredPreview: async () => new Response(JSON.stringify({ available: true, notBefore: '2099-01-01T09:00:00Z', timeZone: 'UTC', previewRevision: 'r' }), { status: 200, headers: { 'content-type': 'application/json' } }),
  })
  renderNewTask()
  await pillReady()
  fireEvent.change(textarea(), { target: { value: text } })
  await openScheduleMenu()
  await waitFor(() => expect((screen.getByLabelText('After usage limit resets') as HTMLInputElement).disabled).toBe(false))
  fireEvent.click(screen.getByLabelText('After usage limit resets'))
  const send = () => screen.getByRole('button', { name: 'Schedule task' }) as HTMLButtonElement
  await waitFor(() => expect(send().disabled).toBe(false), { timeout: 3000 })
  fireEvent.click(send())
  await waitFor(() => expect(requests.find(r => r.method === 'POST' && r.url.endsWith('/deferred-start'))).toBeTruthy())
  const created = requests.find(r => r.method === 'POST' && r.url.endsWith('/deferred-start'))!
  expect((created.body as { task: { task: string } }).task.task).toBe('Later')
  const preview = requests.find(r => r.url.endsWith('/deferred-start/preview'))!
  expect((preview.body as { task: { task: string } }).task.task).toBe('Later')
})

it('keeps the start-time menu in Options → Start, one labelled Start button, and summarizes a chosen start beside it', async () => {
  serve({
    health: { ...HEALTH, capabilities: { ...HEALTH.capabilities, automations: true } },
    deferredPreview: async () => new Response(JSON.stringify({ available: true, notBefore: '2099-01-01T09:00:00Z', timeZone: 'UTC', previewRevision: 'r' }), { status: 200, headers: { 'content-type': 'application/json' } }),
  })
  renderNewTask()
  await pillReady()
  // No split button: the control row ends in ONE primary Start (design Proposal 5).
  expect(screen.queryByRole('button', { name: 'Choose task start time' })).toBeNull()
  expect(screen.getByRole('button', { name: 'Start task' }).textContent).toBe('Start')
  expect(document.querySelector('[data-slot="schedule-summary"]')).toBeNull()
  const panel = await openOptions()
  const menu = screen.getByRole('button', { name: 'Choose task start time' })
  expect(panel.contains(menu)).toBe(true)
  expect(menu.closest('[data-option="start"]')).not.toBeNull()
  expect(menu.textContent).toContain('now')
  fireEvent.change(textarea(), { target: { value: 'Later' } })
  fireEvent.click(menu)
  await waitFor(() => expect((screen.getByLabelText('After usage limit resets') as HTMLInputElement).disabled).toBe(false))
  fireEvent.click(screen.getByLabelText('After usage limit resets'))
  await waitFor(() => expect(document.querySelector('[data-slot="schedule-summary"]')?.textContent).toContain('After reset'), { timeout: 3000 })
  // The Start row names the choice too, and the summary beside Send reopens the panel on it.
  expect(screen.getByRole('button', { name: 'Choose task start time' }).textContent).toContain('After reset')
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
  await waitFor(() => expect(optionsPanel()).toBeNull())
  fireEvent.click(document.querySelector('[data-slot="schedule-summary"]') as HTMLElement)
  await waitFor(() => expect(optionsPanel()).not.toBeNull())
  await screen.findByLabelText('After usage limit resets')
})

// #2434 review: a deferred start drops its tags in phase 1, so the composer says so up front.
it('notes that a scheduled start drops the draft tags', async () => {
  serve({
    health: { ...HEALTH, capabilities: { ...HEALTH.capabilities, automations: true } },
    deferredPreview: async () => new Response(JSON.stringify({ available: true, notBefore: '2099-01-01T09:00:00Z', timeZone: 'UTC', previewRevision: 'r' }), { status: 200, headers: { 'content-type': 'application/json' } }),
  })
  writeDraft({ ...readDraft(), tags: [{ id: 'tt-batch000001', name: 'batch', color: 'blue' }] })
  renderNewTask()
  await pillReady()
  const note = () => document.querySelector('[data-slot="composer-tags-scheduled"]')
  expect(note()).toBeNull()
  fireEvent.change(textarea(), { target: { value: 'Later' } })
  await openScheduleMenu()
  await waitFor(() => expect((screen.getByLabelText('After usage limit resets') as HTMLInputElement).disabled).toBe(false))
  fireEvent.click(screen.getByLabelText('After usage limit resets'))
  await waitFor(() => expect(note()?.textContent).toBe('Scheduled tasks start untagged'))
})

it('gates scheduling while unchecked, checking, unavailable and changed, including keyboard submit', async () => {
  const delayed = deferredJson<unknown>()
  serve({ health: { ...HEALTH, capabilities: { ...HEALTH.capabilities, automations: true } }, deferredPreview: delayed.fetch })
  renderNewTask()
  await pillReady()
  fireEvent.change(textarea(), { target: { value: 'Later' } })
  await openScheduleMenu()
  await waitFor(() => expect((screen.getByLabelText('After usage limit resets') as HTMLInputElement).disabled).toBe(false))
  fireEvent.click(screen.getByLabelText('After usage limit resets'))
  const send = () => screen.getByRole('button', { name: 'Schedule task' }) as HTMLButtonElement
  expect(send().disabled).toBe(true)
  expect(textarea().disabled).toBe(false)
  const why = () => document.querySelector('[data-slot="schedule-blocked"]')?.textContent
  expect(why()).toBe('Finding when your usage limit resets…')
  fireEvent.keyDown(textarea(), { key: 'Enter', ctrlKey: true })
  expect(textarea().value).toBe('Later')
  expect(requests.some(r => r.method === 'POST' && !r.url.endsWith('/options'))).toBe(false)
  const previews = () => requests.filter(r => r.url.endsWith('/deferred-start/preview')).length
  await waitFor(() => expect(previews()).toBe(1), { timeout: 3000 })
  expect(send().disabled).toBe(true)
  await act(async () => delayed.release({ available: true, notBefore: '2099-01-01T09:00:00Z', timeZone: 'UTC', previewRevision: 'r' }))
  await waitFor(() => expect(send().disabled).toBe(false))
  expect(why()).toBeUndefined()
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
  expect(send().disabled).toBe(true)
  await act(async () => delayed.release({ available: false, reason: 'account-unverifiable', message: 'No reset available' }))
  await screen.findByRole('alert')
  expect(send().disabled).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  await act(async () => delayed.release({ available: true, notBefore: '2099-01-01T09:00:00Z', timeZone: 'UTC', previewRevision: 'r2' }))
  await waitFor(() => expect(send().disabled).toBe(false))
  // Rewording the prompt keeps the check: the preview binds execution settings, not wording.
  fireEvent.change(textarea(), { target: { value: 'Later, reworded' } })
  expect(send().disabled).toBe(false)
  expect(why()).toBeUndefined()
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 700)) })
  expect(previews()).toBe(3)
  fireEvent.change(textarea(), { target: { value: 'Later' } })
  expect(send().disabled).toBe(false)
  await pickPill('mode-pill', 'autonomous')
  expect(send().disabled).toBe(true)
  await pickPill('mode-pill', 'supervised')
  expect(send().disabled).toBe(true)
  fireEvent.keyDown(textarea(), { key: 'Enter', ctrlKey: true })
  expect(textarea().value).toBe('Later')
  expect(requests.some(r => r.method === 'POST' && !r.url.endsWith('/preview') && !r.url.endsWith('/options'))).toBe(false)
  await openScheduleMenu()
  fireEvent.click(screen.getByLabelText('Now', { selector: 'input' }))
  expect((screen.getByRole('button', { name: 'Start task' }) as HTMLButtonElement).disabled).toBe(false)
})


describe('lost schedule response recovery', () => {
  it('stores the public endpoint model in the frozen schedule request', async () => {
    const profiles = endpointProfiles('connected', ['catalog/model'])
    serve({
      health: { ...HEALTH, capabilities: { ...HEALTH.capabilities, automations: true } },
      agentProfiles: {
        ...profiles,
        profiles: profiles.profiles.map((profile) => profile.apiKey
          ? { ...profile, apiKey: { ...profile.apiKey, models: ['older/catalog-model'] } }
          : profile),
      },
      deferredPreview: async () => Response.json({
        available: true, notBefore: '2099-01-01T09:00:00Z', timeZone: 'UTC', previewRevision: 'r1',
      }),
    })
    const originalFetch = globalThis.fetch
    let responseLost = false
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/deferred-start') && !responseLost) {
        responseLost = true
        throw new Error('Accepted, but response lost')
      }
      return originalFetch(input, init)
    })
    writeDraft({ ...readDraft(), text: 'Schedule the endpoint task', runner: 'claude', agentProfile: 'klaudiusz' })
    renderNewTask()
    await pillReady()
    await openScheduleMenu()
    fireEvent.click(screen.getByLabelText('Pick date & time'))
    fireEvent.change(screen.getByLabelText('Date'), { target: { value: '2099-01-01' } })
    const schedule = screen.getByRole('button', { name: 'Schedule task' }) as HTMLButtonElement
    await waitFor(() => expect(schedule.disabled).toBe(false))
    fireEvent.click(schedule)
    await screen.findByRole('button', { name: 'Recover original schedule' })

    const saved = sessionStorage.getItem('cez-pending-schedule:default')
    expect(saved).not.toBeNull()
    expect(JSON.parse(saved!)).toMatchObject({ task: { agentProfile: 'klaudiusz', model: 'catalog/model' } })
    fireEvent.click(screen.getByRole('button', { name: 'Recover original schedule' }))
    await waitFor(() => expect(location()).toBe('/'))
    expect(sessionStorage.getItem('cez-pending-schedule:default')).toBeNull()
  })

  it.each(['preview', 'settings', 'now', 'remount', 'retry-error', 'server-error', 'disabled-replay'])('replays only the frozen creation after changing %s', async (change) => {
    let revision = 'r1'
    serve({ health: { ...HEALTH, capabilities: { ...HEALTH.capabilities, automations: true } },
      deferredPreview: async () => new Response(JSON.stringify({ available: true, notBefore: '2099-01-01T09:00:00Z', timeZone: 'UTC', previewRevision: revision }), { status: 200 }),
    })
    const originalFetch = globalThis.fetch
    const accepted = new Map<string, unknown>()
    let loseResponse = true
    let disabledReplay = change === 'disabled-replay'
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await originalFetch(input, init)
      if (String(input).endsWith('/deferred-start')) {
        if (!loseResponse && disabledReplay) {
          disabledReplay = false
          return new Response(JSON.stringify({ error: 'Automations are off — this cockpit was started with CEZ_AUTOMATIONS=0' }), { status: 409 })
        }
        const body = JSON.parse(String(init?.body))
        accepted.set(body.idempotencyKey, body)
        if (loseResponse) {
          loseResponse = false
          await new Promise(resolve => setTimeout(resolve, 20))
          if (change === 'server-error') return new Response(JSON.stringify({ error: 'Failed after persistence' }), { status: 409 })
          throw new Error('Accepted, but response lost')
        }
      }
      return response
    })
    renderNewTask()
    await pillReady()
    fireEvent.change(textarea(), { target: { value: 'Original task' } })
    await openScheduleMenu()
    await waitFor(() => expect((screen.getByLabelText('After usage limit resets') as HTMLInputElement).disabled).toBe(false))
    fireEvent.click(screen.getByLabelText('After usage limit resets'))
    await waitFor(() => expect((screen.getByRole('button', { name: 'Schedule task' }) as HTMLButtonElement).disabled).toBe(false), { timeout: 3000 })
    fireEvent.click(screen.getByRole('button', { name: 'Schedule task' }))
    await screen.findByRole('button', { name: 'Recover original schedule' })
    await waitFor(() => expect(textarea().value).toBe('Original task'))
    revision = 'r2'
    if (change === 'remount') {
      cleanup()
      renderNewTask()
      await pillReady()
      await screen.findByRole('button', { name: 'Recover original schedule' })
      await openScheduleMenu()
      await waitFor(() => expect((screen.getByLabelText('After usage limit resets') as HTMLInputElement).disabled).toBe(false))
      fireEvent.click(screen.getByLabelText('After usage limit resets'))
    }
    if (change === 'settings') {
      fireEvent.change(textarea(), { target: { value: 'Changed task' } })
      await pickPill('mode-pill', 'autonomous')
    }
    if (change === 'now') fireEvent.click(screen.getByLabelText('Now', { selector: 'input' }))
    else {
      // Changed settings (or a fresh mount) re-check by themselves; otherwise the user refreshes.
      if (change !== 'settings' && change !== 'remount') fireEvent.click(await screen.findByRole('button', { name: 'Refresh' }))
      await waitFor(() => expect(requests.filter(r => r.url.endsWith('/preview')).length).toBe(2), { timeout: 3000 })
    }
    expect((screen.getByRole('button', { name: change === 'now' ? 'Start task' : 'Schedule task' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.keyDown(textarea(), { key: 'Enter', ctrlKey: true })
    expect(requests.filter(r => r.url.endsWith('/deferred-start'))).toHaveLength(1)
    if (change === 'retry-error' || change === 'disabled-replay') {
      loseResponse = change === 'retry-error'
      fireEvent.click(screen.getByRole('button', { name: 'Recover original schedule' }))
      await screen.findByRole('button', { name: 'Recover original schedule' })
      expect((screen.getByRole('button', { name: 'Schedule task' }) as HTMLButtonElement).disabled).toBe(true)
    }
    fireEvent.click(screen.getByRole('button', { name: 'Recover original schedule' }))
    await waitFor(() => expect(location()).toBe('/'))
    const bodies = requests.filter(r => r.url.endsWith('/deferred-start')).map(r => r.body)
    expect(bodies).toHaveLength(change === 'retry-error' || change === 'disabled-replay' ? 3 : 2)
    for (const body of bodies) expect(body).toEqual(bodies[0])
    if (change === 'settings') expect(readDraft().text).toBe('Changed task')
    expect(accepted.size).toBe(1)
    expect(postedBody()).toBeUndefined()
  })
})

it.each([
  [400, 'Choose a future date and time in the server time zone.'],
  [409, 'Settings or reset time changed. Check the preview again.'],
  [409, 'Automations are off — this cockpit was started with CEZ_AUTOMATIONS=0'],
])('preserves deferred intent after definite %s rejection: %s', async (status, error) => {
  serve({ health: { ...HEALTH, capabilities: { ...HEALTH.capabilities, automations: true } },
    deferredPreview: async () => new Response(JSON.stringify({ available: true, notBefore: '2099-01-01T09:00:00Z', timeZone: 'UTC', previewRevision: 'r1' }), { status: 200 }),
  })
  const originalFetch = globalThis.fetch
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await originalFetch(input, init)
    return String(input).endsWith('/deferred-start')
      ? new Response(JSON.stringify({ error }), { status })
      : response
  })
  renderNewTask()
  await pillReady()
  fireEvent.change(textarea(), { target: { value: 'Rejected task' } })
  await openScheduleMenu()
  fireEvent.click(screen.getByLabelText('Pick date & time'))
  fireEvent.change(screen.getByLabelText('Date'), { target: { value: '2099-01-01' } })
  await waitFor(() => expect((screen.getByRole('button', { name: 'Schedule task' }) as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(screen.getByRole('button', { name: 'Schedule task' }))
  await waitFor(() => expect(textarea().value).toBe('Rejected task'))
  expect((screen.getByRole('button', { name: 'Schedule task' }) as HTMLButtonElement).disabled).toBe(true)
  expect(screen.queryByText(/Earliest start:/)).toBeNull()
  expect((screen.getByLabelText('Date') as HTMLInputElement).value).toBe('2099-01-01')
  expect(screen.queryByRole('button', { name: 'Recover original schedule' })).toBeNull()
  expect(sessionStorage.getItem('cez-pending-schedule:default')).toBeNull()
  fireEvent.keyDown(textarea(), { key: 'Enter', ctrlKey: true })
  expect(postedBody()).toBeUndefined()
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  await waitFor(() => expect((screen.getByRole('button', { name: 'Schedule task' }) as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(screen.getByLabelText('Now', { selector: 'input' }))
  fireEvent.change(textarea(), { target: { value: 'Corrected task' } })
  await startTask()
  expect(postedBody()).toMatchObject({ task: 'Corrected task' })
})

it('restores a frozen schedule from tab storage before a bookmarklet can start another task', async () => {
  const frozen = {
    task: { task: 'Original task', workflow: 'quick-task', runner: 'claude', variants: 3 },
    start: { kind: 'usage-reset' },
    previewRevision: 'original-revision',
    idempotencyKey: 'b76aee2a-0067-4410-bfd1-67096e0e6a14',
  }
  sessionStorage.setItem('cez-pending-schedule:default', JSON.stringify(frozen))
  serve()
  renderNewTask('/new?skill=om-fix&ref=123&auto=1&key=k-real')
  await screen.findByRole('button', { name: 'Recover original schedule' })
  await pillReady('om-fix')
  expect(postedBody()).toBeUndefined()
  fireEvent.click(screen.getByRole('button', { name: 'Recover original schedule' }))
  await waitFor(() => expect(location()).toBe('/'))
  expect(requests.find(r => r.url.endsWith('/deferred-start'))?.body).toEqual(frozen)
  expect(sessionStorage.getItem('cez-pending-schedule:default')).toBeNull()
  expect(postedBody()).toBeUndefined()
})

it.each(['launched', 'cancelled'] as const)('recovers a terminal %s result without creating another task', async outcome => {
  const frozen = {
    task: { task: 'Original task', workflow: 'quick-task', runner: 'claude' },
    start: { kind: 'usage-reset' }, previewRevision: 'original-revision',
    idempotencyKey: 'b76aee2a-0067-4410-bfd1-67096e0e6a14',
  }
  sessionStorage.setItem('cez-pending-schedule:default', JSON.stringify(frozen))
  serve()
  const originalFetch = globalThis.fetch
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await originalFetch(input, init)
    if (String(input).endsWith('/deferred-start')) return new Response(JSON.stringify({ scheduled: {
      id: 'original', requestDigest: 'x', outcome, runIds: outcome === 'launched' ? ['started-run'] : [],
    } }), { status: 201 })
    return response
  })
  renderNewTask()
  await screen.findByRole('button', { name: 'Recover original schedule' })
  fireEvent.click(screen.getByRole('button', { name: 'Recover original schedule' }))
  await waitFor(() => expect(location()).toBe(outcome === 'launched' ? '/tasks/started-run' : '/'))
  expect(sessionStorage.getItem('cez-pending-schedule:default')).toBeNull()
  expect(requests.filter(r => r.url.endsWith('/deferred-start'))).toHaveLength(1)
  expect(postedBody()).toBeUndefined()
})

// ---- the composer asks one question (design Proposal 5) -----------------------------------------

describe('the composer asks one question (design Proposal 5)', () => {
  const row = () => document.querySelector('[data-slot="composer-controls"]') as HTMLElement
  const rowSlots = () => [...row().querySelectorAll('[data-slot]')].map((el) => el.getAttribute('data-slot'))

  it('renders the prompt, three value pills, Options and Start — nothing else, on ONE row', async () => {
    serve()
    renderNewTask()
    await pillReady()
    // Where it runs · what runs · who runs it, then Options, then Start. The single-project host
    // shows the project as a plain chip, named after the folder until the registry answers.
    expect(row().querySelector('[data-slot="project-chip"]')?.textContent).toBe('repo · from main')
    expect(row().querySelector('[data-slot="source-pill"]')).not.toBeNull()
    expect(row().querySelector('[data-slot="engine-pill"] [data-slot="model-pill"]')).not.toBeNull()
    const trigger = row().querySelector('[data-slot="composer-options-trigger"]') as HTMLElement
    expect(trigger).not.toBeNull()
    // Options and Start share the row's trailing group (#composer-row-wrap): the pills are the
    // row's own items, so a long model name truncates instead of pushing Options and Start onto
    // lines of their own.
    const start = screen.getByRole('button', { name: 'Start task' })
    expect(row().contains(start)).toBe(true)
    expect(document.querySelector('[data-slot="composer-controls-end"]')?.contains(trigger)).toBe(true)
    expect(document.querySelector('[data-slot="composer-controls-end"]')?.contains(start)).toBe(true)
    expect(document.querySelector('[data-slot="composer-footer-start"]')?.className).toBe('contents')
    expect(row().querySelector('[data-slot="engine-pill"]')?.className).toContain('min-w-0')
    expect(row().querySelector('[data-slot="model-pill"]')?.className).toContain('max-w-[18rem]')
    // The former pills are gone from the row: they live behind Options.
    for (const slot of ['variants-pill', 'effort-pill', 'base-pill', 'isolation-pill', 'mode-pill', 'generate-followups-toggle', 'start-time-trigger', 'runner-pill']) {
      expect(rowSlots()).not.toContain(slot)
    }
    expect(document.querySelector('[data-slot="composer-send-hint"]')?.textContent).toBe('↵')
    expect(start.textContent).toBe('Start')
  })

  it('a long model id truncates in the pill and keeps its full name on hover', async () => {
    const long = 'open-mercato-gateway/qwen/qwen3.8-27b-instruct-2507'
    serve({ config: { ...CONFIG, defaultModels: { claude: long } } })
    renderNewTask()
    await pillReady()
    const pill = row().querySelector('[data-slot="model-pill"]') as HTMLElement
    expect(pill.textContent).toBe(`claude · ${long}`)
    expect(pill.getAttribute('title')).toBe(long)
    expect(pill.querySelector('span')?.className).toContain('truncate')
  })

  it('Options is a popover that exposes every former pill\'s picker in a labelled row', async () => {
    serve({ health: HEALTH_MULTI, providerStatus: PROVIDERS_MULTI })
    renderNewTask()
    await pillReady()
    const panel = await openOptions()
    expect(panel.getAttribute('role')).toBe('dialog')
    // Below the trigger, never over the prompt; the eyebrow says what the values are keyed by.
    await waitFor(() => expect(panel.getAttribute('data-side')).toBe('bottom'))
    expect(panel.getAttribute('data-align')).toBe('start')
    expect(panel.querySelector('[data-slot="composer-options-eyebrow"]')?.textContent).toBe('Options · remembered for repo')
    const rowOf = (id: string) => panel.querySelector(`[data-option="${id}"]`) as HTMLElement | null
    expect(rowOf('source')?.querySelector('[data-slot="source-pill"]')).not.toBeNull()
    expect(rowOf('variants')?.querySelector('[data-slot="variants-pill"]')).not.toBeNull()
    expect(rowOf('engine')?.querySelector('[data-slot="runner-pill"]')).not.toBeNull()
    expect(rowOf('engine')?.querySelector('[data-slot="model-pill"]')).not.toBeNull()
    expect(rowOf('isolation')?.querySelector('[data-slot="isolation-pill"]')).not.toBeNull()
    expect(rowOf('mode')?.querySelector('[data-slot="mode-pill"]')).not.toBeNull()
    expect(rowOf('followups')?.querySelector('[data-slot="generate-followups-toggle"]')).not.toBeNull()
    expect(rowOf('base')?.querySelector('[data-slot="base-pill"]')).not.toBeNull()
    expect(rowOf('start')?.querySelector('[data-slot="start-time-trigger"]')).not.toBeNull()
    expect(screen.getByRole('button', { name: 'Reset to defaults' })).toBeTruthy()
    // The labels name the setting, the pills carry only the value.
    expect([...panel.querySelectorAll('[data-option] > span:first-child')].map((el) => el.textContent)).toEqual([
      'Skill · workflow', 'Variants', 'Agent · model', 'Isolation', 'Mode', 'Follow-ups', 'Base branch', 'Start',
    ])
    // Escape closes it and hands focus back to the trigger.
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    await waitFor(() => expect(optionsPanel()).toBeNull())
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Options' }))
  })

  it('pills show the value only; a label stays only where the value alone is ambiguous', async () => {
    serve({ health: HEALTH_MULTI, providerStatus: PROVIDERS_MULTI, repo: { ...REPO, baseBranch: 'develop' } })
    renderNewTask()
    await pillReady()
    expect(row().querySelector('[data-slot="runner-pill"]')?.textContent).toBe('claude')
    expect(row().querySelector('[data-slot="model-pill"]')?.textContent).toBe('auto')
    await openOptions()
    expect(document.querySelector('[data-slot="base-pill"]')?.textContent).toBe('develop')
    expect(isolationPill()?.textContent).toBe('worktree')
    expect(modePill()?.textContent).toBe('supervised')
    expect(document.querySelector('[data-slot="variants-pill"]')?.textContent).toBe('×1')
    expect(document.querySelector('[data-slot="start-time-trigger"]')?.textContent).toBe('now')
    // Effort's default is the one value that does not explain itself — but inside the labelled
    // row it reads `default`; the bare pill elsewhere keeps its `Effort:` prefix.
    fireEvent.pointerDown(inPanel('Model'))
    const opus = (await screen.findAllByRole('menuitemradio')).find((o) => o.textContent?.includes('opus'))
    fireEvent.click(opus as HTMLElement)
    await waitFor(() => expect(document.querySelector('[data-slot="effort-pill"]')?.textContent).toBe('default'))
  })

  it('a single-backend host folds the agent into the model pill: one `agent · model` value', async () => {
    serve()
    renderNewTask()
    await pillReady()
    expect(row().querySelector('[data-slot="runner-pill"]')).toBeNull()
    expect(row().querySelector('[data-slot="model-pill"]')?.textContent).toBe('claude · auto')
  })

  it('Reset to defaults puts every remembered option back and keeps the prompt', async () => {
    serve()
    renderNewTask()
    await pillReady()
    fireEvent.change(textarea(), { target: { value: 'keep me' } })
    await openOptions()
    await pickPill('variants-pill', '×2')
    await pickPill('mode-pill', 'autonomous')
    await waitFor(() => expect(readDraft()).toMatchObject({ variants: 2, autonomous: true }))
    fireEvent.click(screen.getByRole('button', { name: 'Reset to defaults' }))
    await waitFor(() => expect(document.querySelector('[data-slot="variants-pill"]')?.textContent).toBe('×1'))
    expect(modePill()?.textContent).toBe('supervised')
    expect(readDraft()).toMatchObject({ text: 'keep me', variants: 1, autonomous: null, source: null })
    expect(textarea().value).toBe('keep me')
  })

  it('the Options rows are the remembered defaults: a pick survives leaving and coming back', async () => {
    serve()
    renderNewTask()
    await pillReady()
    await openOptions()
    // Isolation first: parallel variants force the worktree, so the order matters.
    await pickPill('isolation-pill', 'in place')
    await pickPill('mode-pill', 'autonomous')
    await pickPill('variants-pill', '×3')
    cleanup()

    renderNewTask()
    await pillReady()
    await openOptions()
    expect(document.querySelector('[data-slot="variants-pill"]')?.textContent).toBe('×3 variants')
    expect(modePill()?.textContent).toBe('autonomous')
    // Remembered as "in place", but ×3 forces a worktree while it is picked.
    expect(isolationPill()?.textContent).toBe('worktree')
    expect(isolationPill()?.disabled).toBe(true)
    expect(readDraft()).toMatchObject({ variants: 3, worktree: false, autonomous: true })
  })
})

describe('carried-over options are visible without opening Options', () => {
  const summary = () => document.querySelector('[data-slot="composer-options-summary"]') as HTMLElement | null
  const trigger = () => document.querySelector('[data-slot="composer-options-trigger"]') as HTMLElement

  it('a fresh composer shows no summary and no marker — defaults stay hidden', async () => {
    serve()
    renderNewTask()
    await pillReady()
    expect(summary()).toBeNull()
    expect(trigger().hasAttribute('data-modified')).toBe(false)
    expect(document.querySelector('[data-slot="composer-options-marker"]')).toBeNull()
  })

  it('last task\'s ×3 and autonomous show beside Options, which wears a marker; a click opens the panel', async () => {
    writeDraft({ ...readDraft(), variants: 3, autonomous: true })
    serve()
    renderNewTask()
    await pillReady()
    await waitFor(() => expect(summary()?.textContent).toBe('×3 variants·autonomous'))
    expect(trigger().hasAttribute('data-modified')).toBe(true)
    expect(trigger().querySelector('[data-slot="composer-options-marker"]')).not.toBeNull()
    expect(document.querySelector('[data-slot="run-mode-note"]')?.textContent).toBe(
      'Runs 3 competing variants on their own, each in its own worktree — pick the diff you keep.',
    )
    expect(optionsPanel()).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '×3 variants — change in Options' }))
    await waitFor(() => expect(optionsPanel()).not.toBeNull())
  })

  it('the interactive-skill hint shows under the composer with Options closed', async () => {
    draftSource({ source: 'skill', ref: 'om-fix' })
    serve({ skills: [{ ...SKILLS[0]!, interactive: true }, SKILLS[1]!] })
    renderNewTask()
    await pillReady('om-fix')
    expect(optionsPanel()).toBeNull()
    const hint = document.querySelector('[data-slot="interactive-skill-hint"]') as HTMLElement
    expect(hint.textContent).toMatch(/recommends an interactive run in the current checkout/)
    // The skill's recommendation IS this composer's default, so the hint — not the summary — says it.
    expect(summary()).toBeNull()
  })
})
