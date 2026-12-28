import { focusManager, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { CodeHostCheck, CodeHostResponse, ProjectListEntry } from '@open-mercato/cezar-api-client'
import { queryKeys, workspaceQueryKeys } from '@/api/queries'
import { createQueryClient } from '@/api/query-client'
import { ListViewProvider } from '@/components/list-view'
import { AppRoutes } from '@/routes'
import { ThemeProvider } from '@/components/theme-provider'

/**
 * Project settings → General (project-general.tsx): the dashboard the settings index became.
 *
 * What it must answer about the project you are inside — where it is, what state its folder is
 * in, how many of its tasks may run at once — and the action that used to exist only as a row in
 * the GLOBAL registry table: Remove. The removal path is the one worth pinning hardest, because
 * it deregisters the project whose URL the page is rendered at.
 */

const ROOT = '/Users/me/code/demo-project'
const BOOT_ROOT = '/Users/me/code/cezar'

let requests: Array<{ method: string; url: string; body?: unknown }> = []
let codeHost: CodeHostResponse | undefined
let codeHostAfterProbe: CodeHostResponse | undefined
let codeHostCheck: CodeHostCheck | 'fails' = { ok: true, text: 'Signed in as sam' }

function serve() {
  requests = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      const body = init?.body ? (JSON.parse(String(init.body)) as unknown) : undefined
      requests.push({ method, url, body })
      const json = (payload: unknown, status = 200) =>
        new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } })
      if (url.endsWith('/open-targets')) return json({ targets: [] })
      if (url.endsWith('/code-host') && method === 'GET' && codeHost) return json(codeHost)
      if (url.endsWith('/code-host/detect') && method === 'POST' && codeHostAfterProbe) {
        codeHost = codeHostAfterProbe
        return json(codeHost)
      }
      if (url.endsWith('/code-host/check')) return codeHostCheck === 'fails' ? json({ error: 'offline' }, 500) : json(codeHostCheck)
      if (url.startsWith('/api/v1/projects/') && method === 'DELETE') {
        return json({ removed: true, id: url.split('/').pop() })
      }
      if (url.startsWith('/api/v1/projects/') && method === 'PATCH') {
        return json({ project: { ...project('demo'), maxParallel: 3 } })
      }
      return new Promise<never>(() => {})
    }),
  )
}

function project(id: 'boot' | 'demo') {
  return id === 'boot'
    ? {
        id: 'boot',
        name: 'cezar',
        root: BOOT_ROOT,
        addedAt: '2026-01-05T10:00:00.000Z',
        lastOpenedAt: '2026-07-31T10:00:00.000Z',
        source: 'local' as const,
        status: 'ok' as const,
        branch: 'main',
      }
    : {
        id: 'demo',
        name: 'demo-project',
        root: ROOT,
        addedAt: '2026-07-20T10:00:00.000Z',
        lastOpenedAt: '2026-08-01T10:00:00.000Z',
        source: 'checkout' as const,
        status: 'ok' as const,
        branch: 'feature/x',
      }
}

/** Seeds everything the page reads: the route gates, the registry, and the workspace cap the
 *  concurrency select names in its "Inherit workspace (N)" option.
 *
 *  `singleProject` flips the capability the registry half of the page is gated on, and
 *  `registry` overrides the seeded entries — a folder that has gone missing, or a workspace
 *  holding only the boot project. */
function seededClient({
  singleProject = false,
  registry,
}: { singleProject?: boolean; registry?: ProjectListEntry[] } = {}) {
  const client = createQueryClient()
  client.setQueryData(queryKeys.health, {
    bootProject: 'boot',
    repoRoot: BOOT_ROOT,
    repo: { root: BOOT_ROOT, branch: 'main' },
    capabilities: { localHandoff: true, terminal: false, followups: true, singleProject },
  })
  client.setQueryData(workspaceQueryKeys.projects, {
    projects: registry ?? [project('boot'), project('demo')],
    bootProject: 'boot',
    projectsDir: '~/cezar/projects',
  })
  client.setQueryData(workspaceQueryKeys.config, {
    browseRoot: '~/',
    projectsDir: '~/cezar/projects',
    skillsAutoUpdate: null,
    effectiveSkillsAutoUpdate: true,
    composerDefaults: {
      autonomous: null,
      worktree: null,
      inheritedAutonomous: 'source-dependent',
      inheritedWorktree: true,
    },
    resources: {
      maxParallel: 4,
      maxMonitoringSessions: 2,
      monitoringWakeIntervalMinutes: null,
      memoryLimitMb: null,
      maxActiveWorktrees: 6, maxHeavyRuns: 2, worktreeRetentionDefault: 10, worktreeIdleDaysDefault: 7, archivedTaskDeleteDaysDefault: 90, taskFinishDefault: 'stop', worktreeRemoveGraceHours: 24, runsKept: 300, automationRunsKept: 300, diskGuard: { minFreePercent: 10, minFreeGb: 5, maxWorktreesGb: 20 },
    },
  })
  return client
}

function renderAt(entry: string, seed?: Parameters<typeof seededClient>[0], client = seededClient(seed)) {
  render(
    <QueryClientProvider client={client}>
      {/* The app shell normally provides it; the removal test navigates onto the tasks overview,
          which reads it. */}
      <ListViewProvider>
        <ThemeProvider>
          <MemoryRouter initialEntries={[entry]}>
            <AppRoutes />
          </MemoryRouter>
        </ThemeProvider>
      </ListViewProvider>
    </QueryClientProvider>,
  )
}

const general = () => document.querySelector('[data-slot="project-general"]')

beforeEach(() => serve())

afterEach(() => {
  cleanup()
  codeHost = undefined
  codeHostAfterProbe = undefined
  codeHostCheck = { ok: true, text: 'Signed in as sam' }
  focusManager.setFocused(undefined)
  vi.unstubAllGlobals()
})

describe('the General page', () => {
  it('reads out the registry entry for the project you are inside', async () => {
    renderAt('/p/demo/settings')
    const facts = await waitFor(() => {
      const el = document.querySelector('[data-slot="project-facts"]')
      expect(el).not.toBeNull()
      return el!
    })
    const text = facts.textContent ?? ''
    expect(text).toContain('demo-project')
    expect(text).toContain('feature/x')
    // Source is stated in the reader's words, not the wire's enum.
    expect(text).toContain('cloned from GitHub')
    expect(facts.querySelector('[data-slot="project-general-status"]')?.textContent).toContain('ok')
    // The folder itself, in full.
    expect(general()?.querySelector('[data-slot="project-location-path"]')?.textContent).toBe(ROOT)
  })

  it('is two settings cards of form rows; Remove is danger-ghost on the page and destructive in the dialog', async () => {
    renderAt('/p/demo/settings')
    await waitFor(() => expect(document.querySelector('[data-action="project-general-remove"]')).not.toBeNull())
    const cards = general()!.querySelectorAll('[data-slot="settings-card"]')
    expect(cards).toHaveLength(2)
    expect(general()!.querySelectorAll('[data-slot="form-row"]').length).toBeGreaterThanOrEqual(4)
    expect(general()!.querySelector('[data-slot="project-folder-row"]')).not.toBeNull()
    // Webhooks moved to Settings → Integrations; General carries no webhook row.
    expect(general()!.querySelector('[data-slot="webhook-card"]')).toBeNull()
    expect(document.querySelector('select')).toBeNull()
    expect(document.querySelector('input[type="number"]')).toBeNull()
    expect(document.querySelector('[data-slot="project-general"] [title]')).toBeNull()
    const remove = document.querySelector('[data-action="project-general-remove"]')!
    expect(remove.getAttribute('data-variant')).toBe('danger-ghost')
    fireEvent.click(remove)
    const confirm = await waitFor(() => {
      const el = document.querySelector('[data-action="projects-confirm-remove"]')
      expect(el).not.toBeNull()
      return el!
    })
    expect(confirm.className).toContain('bg-danger')
    expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain('cannot be undone')
  })

  it('carries the per-project concurrency ceiling, named against the workspace cap', async () => {
    renderAt('/p/demo/settings')
    const select = await screen.findByLabelText('Max parallel tasks for demo-project')
    expect((select as HTMLInputElement).placeholder).toBe('Inherit (4)')

    fireEvent.change(select, { target: { value: '3' } })
    fireEvent.keyDown(select, { key: 'Enter' })

    await waitFor(() => {
      const patch = requests.find((r) => r.method === 'PATCH')
      expect(patch?.url).toBe('/api/v1/projects/demo')
      expect(patch?.body).toEqual({ maxParallel: 3 })
    })
  })

  it('removes the project after a confirm, then leaves the URL that just stopped resolving', async () => {
    renderAt('/p/demo/settings')
    const remove = await screen.findByRole('button', { name: /^Remove demo-project from the workspace/ })

    fireEvent.click(remove)

    // The confirm insists on what Remove does NOT do, and names the folder it will not delete.
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog.textContent).toContain('nothing on disk is deleted')
    expect(dialog.textContent).toContain(ROOT)

    fireEvent.click(screen.getByRole('button', { name: 'Remove from list' }))

    await waitFor(() => {
      expect(requests.some((r) => r.method === 'DELETE' && r.url === '/api/v1/projects/demo')).toBe(true)
    })
    // Straight to the boot project — staying would render a settings page for a project the
    // registry no longer has.
    await waitFor(() => {
      expect(document.querySelector('[data-route="settings"]')).toBeNull()
    })
  })

  it('refuses to remove the boot project before the click, with the reason', async () => {
    renderAt('/p/boot/settings')
    const remove = await screen.findByRole('button', { name: /^Remove cezar from the workspace/ })
    expect(remove.hasAttribute('disabled')).toBe(true)
    expect(document.querySelector('[data-slot="project-general-remove-boot"]')?.textContent).toContain(
      'cezar is serving this project',
    )
  })

  it('offers to add — not manage — the folder cezar is serving but has not saved', async () => {
    // The ordinary state since boot registration became seed-once: the server lists the folder
    // it is serving so the cockpit can reach it, flagged because there is no registry row behind
    // it. Max parallel is stored ON that row and Remove would 404, so neither is offered.
    const unregistered: ProjectListEntry = {
      id: 'boot',
      name: 'cezar',
      root: BOOT_ROOT,
      addedAt: '',
      lastOpenedAt: '',
      source: 'local',
      status: 'ok',
      unregistered: true,
    }
    renderAt('/p/boot/settings', { registry: [unregistered, project('demo')] })

    await waitFor(() => expect(general()).not.toBeNull())
    expect(document.querySelector('[data-slot="project-general-unregistered"]')?.textContent).toContain(
      'served because cezar was started here',
    )
    expect(document.querySelector('[data-action="project-general-remove"]')).toBeNull()
    expect(document.querySelector('[data-slot="project-max-parallel"]')).toBeNull()

    fireEvent.click(await screen.findByRole('button', { name: /^Add cezar to your projects/ }))
    await waitFor(() =>
      expect(requests.filter((r) => r.method === 'POST')).toEqual([
        { method: 'POST', url: '/api/v1/projects', body: { root: BOOT_ROOT } },
      ]),
    )
  })

  it('offers to add the launch folder even when the registry does not list it (#1432)', async () => {
    // Once the user has projects the server leaves the launch folder out of the list (#1057),
    // but `serve` still opens the cockpit on it — its Settings must not render blank.
    renderAt('/p/boot/settings', { registry: [project('demo')] })

    await waitFor(() => expect(general()).not.toBeNull())
    expect(document.querySelector('[data-slot="project-general-unregistered"]')).not.toBeNull()
    expect(general()?.querySelector('[data-slot="project-location-path"]')?.textContent).toBe(BOOT_ROOT)

    fireEvent.click(await screen.findByRole('button', { name: /^Add cezar to your projects/ }))
    await waitFor(() =>
      expect(requests.filter((r) => r.method === 'POST')).toEqual([
        { method: 'POST', url: '/api/v1/projects', body: { root: BOOT_ROOT } },
      ]),
    )
  })

  it('is the project area only — global settings has no project to describe', async () => {
    renderAt('/settings/global/notifications')
    await waitFor(() => {
      expect(document.querySelector('[data-slot="settings-nav"][data-scope="global"]')).not.toBeNull()
    })
    expect(general()).toBeNull()
  })

  it('names a folder that is gone, and says what to do about it', async () => {
    renderAt('/p/demo/settings', {
      registry: [project('boot'), { ...project('demo'), status: 'missing' }],
    })
    const status = await waitFor(() => {
      const el = document.querySelector('[data-slot="project-general-status"]')
      expect(el).not.toBeNull()
      return el!
    })
    expect(status.textContent).toContain('folder not found')
    // "folder not found" alone does not say what to do about it; the hint points at the Remove
    // field rendered directly below.
    expect(status.textContent).toContain('remove it below')
  })

  it('single-project mode keeps what describes the project and drops what manages the registry', async () => {
    // `CEZ_SINGLE_PROJECT=1` makes PATCH and DELETE `/api/v1/projects/:id` answer 409 (server.ts)
    // and drops the whole global Projects section from the nav registry. Offering the same two
    // controls here would be a knob whose every change is refused; what the project IS stays true.
    renderAt('/settings', { singleProject: true, registry: [project('boot')] })
    await waitFor(() => {
      expect(general()).not.toBeNull()
    })
    expect(document.querySelector('[data-slot="project-facts"]')).not.toBeNull()
    expect(document.querySelector('[data-slot="project-location-path"]')?.textContent).toBe(BOOT_ROOT)
    expect(screen.queryByLabelText('Max parallel tasks for cezar')).toBeNull()
    expect(document.querySelector('[data-action="project-general-remove"]')).toBeNull()
  })

  it('sends a missing folder to the path when there is no Remove button to point at', async () => {
    // The other half of the gate: single-project mode took the Remove field away, so the hint
    // must not send the reader "below" to a control that is not rendered.
    renderAt('/settings', {
      singleProject: true,
      registry: [{ ...project('boot'), status: 'missing' }],
    })
    const status = await waitFor(() => {
      const el = document.querySelector('[data-slot="project-general-status"]')
      expect(el).not.toBeNull()
      return el!
    })
    expect(status.textContent).toContain('folder not found')
    expect(status.textContent).toContain('restore the folder at the path above')
    expect(status.textContent).not.toContain('remove it below')
  })
})

describe('the Code host line', () => {
  const OWN: CodeHostResponse = { remote: { host: 'git.example.com', path: 'acme/platform/widget' }, detected: null, setting: null }
  const row = async () => {
    renderAt('/p/demo/settings')
    return waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-slot="code-host-value"]')
      expect(el).not.toBeNull()
      return el!
    })
  }
  const change = () => document.querySelector<HTMLElement>('[data-action="code-host-change"]')!
  const detectionRequests = () => requests.filter(({ url }) => url.endsWith('/code-host') || url.endsWith('/code-host/detect'))
  const checks = () => requests.filter((r) => r.url.endsWith('/code-host/check'))
  const patches = () => requests.filter((r) => r.method === 'PATCH')

  it('says GitHub was detected, and asks no server about it', async () => {
    codeHost = { remote: { host: 'github.com', path: 'acme/widget' }, detected: { kind: 'github', host: 'github.com', via: 'remote' }, setting: null }
    expect((await row()).textContent).toBe('GitHub · detected from remote')
    expect(change().textContent).toBe('Change')
    expect(checks()).toEqual([])
    expect(detectionRequests().map(({ method }) => method)).toEqual(['GET'])
  })

  it('starts detection once after an opening read says the project needs a probe', async () => {
    codeHost = { ...OWN, question: 'ask', probeNeeded: true }
    codeHostAfterProbe = { ...OWN, question: 'checking' }
    await row()
    expect(await screen.findByText('Checking git.example.com…')).toBeTruthy()
    expect(detectionRequests().map(({ method }) => method)).toEqual(['GET', 'POST', 'GET'])
  })

  it('only reads code-host state on focus, even if a probe is now due', async () => {
    codeHost = { ...OWN, question: 'ask' }
    codeHostAfterProbe = { ...OWN, question: 'checking' }
    const client = seededClient()
    const key = queryKeys.codeHost('demo')
    client.setQueryDefaults(key, { refetchOnWindowFocus: 'always' })
    renderAt('/p/demo/settings', undefined, client)
    await screen.findByText('cezar can’t tell what runs on git.example.com.')
    codeHost = { ...codeHost, probeNeeded: true }
    act(() => {
      focusManager.setFocused(false)
      focusManager.setFocused(true)
    })
    await waitFor(() => expect(client.getQueryData(key)).toMatchObject({ probeNeeded: true }))
    expect(detectionRequests().map(({ method }) => method)).toEqual(['GET', 'GET'])
  })

  it('picks GitLab for an unknown server: address prefilled, sign-in checked, saved', async () => {
    codeHost = OWN
    expect((await row()).textContent).toBe('Not set')
    expect(change().textContent).toBe('Choose')
    fireEvent.click(change())
    fireEvent.click(await screen.findByRole('radio', { name: /GitLab/ }))
    expect((screen.getByLabelText('GitLab address') as HTMLInputElement).value).toBe('git.example.com')
    await screen.findByText('Signed in as sam')
    expect(checks()[0]?.body).toEqual({ host: 'git.example.com' })
    fireEvent.click(screen.getByRole('button', { name: 'Use GitLab' }))
    await waitFor(() => expect(patches()[0]?.body).toEqual({ forge: { kind: 'gitlab', host: 'git.example.com' } }))
  })

  it('takes a pasted link and refuses to save what is not a server', async () => {
    codeHost = OWN
    await row()
    fireEvent.click(change())
    fireEvent.click(await screen.findByRole('radio', { name: /GitLab/ }))
    const address = screen.getByLabelText('GitLab address')
    fireEvent.change(address, { target: { value: 'not a server' } })
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Use GitLab' }).disabled).toBe(true)
    fireEvent.change(address, { target: { value: 'https://git.example.com/acme/platform/widget' } })
    fireEvent.click(screen.getByRole('button', { name: 'Use GitLab' }))
    await waitFor(() => expect(patches()[0]?.body).toEqual({ forge: { kind: 'gitlab', host: 'git.example.com' } }))
  })

  it('says what to type when the address is not a server, for each kind', async () => {
    codeHost = OWN
    await row()
    fireEvent.click(change())
    fireEvent.click(await screen.findByRole('radio', { name: /GitLab/ }))
    fireEvent.change(screen.getByLabelText('GitLab address'), { target: { value: 'not a server' } })
    expect((await screen.findByRole('alert')).textContent).toBe('Enter just the server, like gitlab.example.com.')
    fireEvent.click(screen.getByRole('radio', { name: /GitHub Enterprise/ }))
    expect((await screen.findByRole('alert')).textContent).toBe('Enter just the server, like github.example.com.')
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Use GitHub' }).disabled).toBe(true)
  })

  it('saves GitHub Enterprise on its own address, without asking glab', async () => {
    codeHost = OWN
    await row()
    fireEvent.click(change())
    fireEvent.click(await screen.findByRole('radio', { name: /GitHub Enterprise/ }))
    fireEvent.change(screen.getByLabelText('GitHub address'), { target: { value: 'github.example.com' } })
    fireEvent.click(screen.getByRole('button', { name: 'Use GitHub' }))
    await waitFor(() => expect(patches()[0]?.body).toEqual({ forge: { kind: 'github', host: 'github.example.com' } }))
    expect(checks()).toEqual([])
  })

  it('prefills the GitHub Enterprise hostname without the remote port', async () => {
    codeHost = { ...OWN, remote: { host: 'enterprise.example.test:8443', path: 'example/widget' } }
    await row()
    fireEvent.click(change())
    fireEvent.click(await screen.findByRole('radio', { name: /GitLab/ }))
    expect((screen.getByLabelText('GitLab address') as HTMLInputElement).value).toBe('enterprise.example.test:8443')
    fireEvent.click(screen.getByRole('radio', { name: /GitHub Enterprise/ }))
    expect((screen.getByLabelText('GitHub address') as HTMLInputElement).value).toBe('enterprise.example.test')
    fireEvent.click(screen.getByRole('button', { name: 'Use GitHub' }))
    await waitFor(() => expect(patches()[0]?.body).toEqual({ forge: { kind: 'github', host: 'enterprise.example.test' } }))
  })

  it('saves None, which github.com does not offer', async () => {
    codeHost = OWN
    await row()
    fireEvent.click(change())
    fireEvent.click(await screen.findByRole('radio', { name: /None/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Use none' }))
    await waitFor(() => expect(patches()[0]?.body).toEqual({ forge: { kind: 'none' } }))
    cleanup()

    codeHost = { remote: { host: 'github.com', path: 'acme/widget' }, detected: { kind: 'github', host: 'github.com', via: 'remote' }, setting: null }
    await row()
    fireEvent.click(change())
    await screen.findByRole('radio', { name: /GitLab/ })
    expect(screen.queryByRole('radio', { name: /None/ })).toBeNull()
  })

  it('takes a server name without a dot', async () => {
    codeHost = { ...OWN, remote: { host: 'gitlab', path: 'team/app' } }
    await row()
    fireEvent.click(change())
    fireEvent.click(await screen.findByRole('radio', { name: /GitLab/ }))
    await screen.findByText('Signed in as sam')
    fireEvent.click(screen.getByRole('button', { name: 'Use GitLab' }))
    await waitFor(() => expect(patches()[0]?.body).toEqual({ forge: { kind: 'gitlab', host: 'gitlab' } }))
  })

  it('a failed Check again does not stick to the next address', async () => {
    codeHost = OWN
    codeHostCheck = { ok: false, code: 'signed-out', text: 'Not signed in to git.example.com', help: 'Run this.' }
    await row()
    fireEvent.click(change())
    fireEvent.click(await screen.findByRole('radio', { name: /GitLab/ }))
    await screen.findByText('Not signed in to git.example.com')
    codeHostCheck = 'fails'
    fireEvent.click(document.querySelector('[data-action="code-host-check"]')!)
    await screen.findByText(/Couldn.t check the sign-in/)
    codeHostCheck = { ok: true, text: 'Signed in as sam' }
    fireEvent.change(screen.getByLabelText('GitLab address'), { target: { value: 'other.example.org' } })
    await screen.findByText('Signed in as sam')
    expect(screen.queryByText(/Couldn.t check the sign-in/)).toBeNull()
  })

  it('flags a missing glab on the line, with Fix opening the command', async () => {
    codeHost = { ...OWN, setting: { kind: 'gitlab', host: 'git.example.com' } }
    codeHostCheck = { ok: false, code: 'missing', text: 'glab isn’t installed', help: 'cezar reads GitLab through glab.', command: 'brew install glab' }
    expect((await row()).textContent).toBe('GitLab · set by you')
    await waitFor(() => expect(change().textContent).toBe('Fix'))
    expect(document.querySelector('[data-slot="code-host-problem"]')?.textContent).toContain('glab isn’t installed')
    fireEvent.click(change())
    await screen.findByText('brew install glab')
    fireEvent.click(document.querySelector('[data-action="code-host-check"]')!)
    await waitFor(() => expect(checks().at(-1)?.body).toEqual({ host: 'git.example.com', refresh: true }))
  })
})
