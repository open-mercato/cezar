import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createQueryClient } from '@/api/query-client'
import type { FsBrowseResponse, ProjectListEntry } from '@open-mercato/cezar-api-client'
import { AddProjectDialog } from '@/components/add-project-dialog'

/**
 * The add-project folder browser (multi-project spec, step 4.2).
 *
 * Driven through a stubbed `fetch` rather than a mocked client: the request the dialog actually
 * puts on the wire (`?path=`, the POST body) is half of what this step is, and a mocked client
 * would assert the dialog's intent instead of its behavior.
 */

const fetchMock = vi.fn<typeof fetch>()

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  fetchMock.mockReset()
  vi.unstubAllGlobals()
})

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function project(over: Partial<ProjectListEntry> = {}): ProjectListEntry {
  return {
    id: 'cezar',
    name: 'cezar',
    root: '/home/me/Projects/cezar',
    addedAt: '2026-07-01T00:00:00.000Z',
    lastOpenedAt: '2026-07-20T12:00:00.000Z',
    source: 'local',
    status: 'ok',
    ...over,
  }
}

/** The two listings every test browses: the root (`~`, no parent) and one level down. */
const HOME: FsBrowseResponse = {
  path: '/home/me',
  parent: null,
  dirs: [{ name: 'Projects', path: '/home/me/Projects', isRepo: false }],
  truncated: false,
}

const PROJECTS: FsBrowseResponse = {
  path: '/home/me/Projects',
  parent: '/home/me',
  dirs: [
    { name: 'cezar', path: '/home/me/Projects/cezar', isRepo: true },
    { name: 'notes', path: '/home/me/Projects/notes', isRepo: false },
  ],
  truncated: false,
}

type Answers = {
  /** Keyed by the `path` query value; `''` is the browse root. */
  browse?: Record<string, Response | (() => Response)>
  projects?: ProjectListEntry[]
  /** What `POST /api/v1/projects` answers. Receives the posted root. */
  register?: (root: string) => Response
}

const posted: { root: string }[] = []

function serve({ browse = { '': json(HOME) }, projects = [], register }: Answers = {}): void {
  posted.length = 0
  fetchMock.mockImplementation(async (input, init) => {
    const url = new URL(String(input), 'http://localhost')
    if (url.pathname === '/api/v1/projects' && init?.method === 'POST') {
      const root = (JSON.parse(String(init.body)) as { root: string }).root
      posted.push({ root })
      return register ? register(root) : json({ project: project({ id: 'added', root }) })
    }
    if (url.pathname === '/api/v1/projects') return json({ projects, bootProject: 'cezar', projectsDir: '~/cezar/projects' })
    if (url.pathname === '/api/v1/fs/browse') {
      const answer = browse[url.searchParams.get('path') ?? '']
      if (answer === undefined) return json({ error: 'unexpected browse path' }, 500)
      return typeof answer === 'function' ? answer() : answer.clone()
    }
    return json({ error: `unexpected ${String(init?.method ?? 'GET')} ${url.pathname}` }, 404)
  })
}

/** Makes the post-registration navigation assertable. */
function LocationProbe() {
  return <span data-testid="location">{useLocation().pathname}</span>
}

function renderDialog(onAdded?: (projectId: string) => void) {
  const onOpenChange = vi.fn()
  render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={['/p/cezar/']}>
        <AddProjectDialog open onOpenChange={onOpenChange} {...(onAdded ? { onAdded } : {})} />
        <LocationProbe />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return { onOpenChange }
}

const rows = () => within(document.querySelector('[data-slot="fs-listing"]') as HTMLElement)
const breadcrumb = () => document.querySelector('[data-slot="fs-breadcrumb"]') as HTMLElement
const addButton = () => document.querySelector('[data-slot="add-project-confirm"]') as HTMLButtonElement
const target = () => document.querySelector('[data-slot="add-project-target"]') as HTMLElement

describe('AddProjectDialog', () => {
  it('lists the browse root, badges git repos, and renders no "up" row when parent is null', async () => {
    serve({ browse: { '': json(HOME) } })
    renderDialog()
    await waitFor(() => expect(breadcrumb().textContent).toBe('/home/me'))
    expect(rows().getByText('Projects')).toBeTruthy()
    // parent === null AT the root: an "up" row there would only ever 400.
    expect(document.querySelector('[data-slot="fs-up"]')).toBeNull()
    // Nothing selected yet — the target is the folder being looked at.
    expect(target().textContent).toBe('/home/me')
  })

  it('navigates into a folder and back up, asking the server for each path', async () => {
    // Going back up asks for the parent by its ABSOLUTE path, not for the root sentinel — so
    // `/home/me` must be answerable both ways (`''` on first load, spelled out on the way back).
    serve({
      browse: { '': json(HOME), '/home/me': json(HOME), '/home/me/Projects': json(PROJECTS) },
    })
    renderDialog()
    await waitFor(() => expect(rows().getByText('Projects')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Open Projects' }))
    await waitFor(() => expect(breadcrumb().textContent).toBe('/home/me/Projects'))
    // The git repo is badged; the plain folder is not — and both are listed.
    expect(within(rows().getByText('cezar').closest('button') as HTMLElement).getByText('git')).toBeTruthy()
    expect(rows().getByText('notes')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Up one level/ }))
    await waitFor(() => expect(breadcrumb().textContent).toBe('/home/me'))
  })

  it('registers a selected NON-GIT folder and navigates to its scope', async () => {
    serve({
      browse: { '': json(PROJECTS) },
      register: (root) => json({ project: project({ id: 'notes', name: 'notes', root, status: 'not-git' }) }),
    })
    renderDialog()
    await waitFor(() => expect(rows().getByText('notes')).toBeTruthy())
    // A folder without `.git` is selectable and registerable — the spec's explicit requirement.
    fireEvent.click(rows().getByText('notes'))
    expect(target().textContent).toBe('/home/me/Projects/notes')
    fireEvent.click(addButton())
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/p/notes/'))
    expect(posted).toEqual([{ root: '/home/me/Projects/notes' }])
  })

  it('registers the folder currently being browsed when nothing is selected', async () => {
    serve({ browse: { '': json(PROJECTS) } })
    renderDialog()
    await waitFor(() => expect(target().textContent).toBe('/home/me/Projects'))
    fireEvent.click(addButton())
    await waitFor(() => expect(posted).toEqual([{ root: '/home/me/Projects' }]))
  })

  it('marks an already-registered folder and navigates to it when the server answers 409', async () => {
    serve({
      browse: { '': json(PROJECTS) },
      projects: [project({ id: 'cezar', root: '/home/me/Projects/cezar' })],
      // The registry dedupes by realpath and answers the EXISTING entry — not a dead end.
      register: (root) =>
        json({ project: project({ id: 'cezar', root }), error: 'already registered as cezar' }, 409),
    })
    renderDialog()
    await waitFor(() => expect(rows().getByText('cezar')).toBeTruthy())
    expect(within(rows().getByText('cezar').closest('button') as HTMLElement).getByText('already added')).toBeTruthy()
    fireEvent.click(rows().getByText('cezar'))
    fireEvent.click(addButton())
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/p/cezar/'))
    expect(document.querySelector('[data-slot="add-project-error"]')).toBeNull()
  })

  it('does not mark the folder cezar is serving but has not registered', async () => {
    serve({
      browse: { '': json(PROJECTS) },
      // What `GET /api/v1/projects` answers when the boot folder is not in the registry: the row
      // is there so the cockpit can reach it, flagged so nothing reads it as saved. Badging it
      // "already added" here would contradict Settings, which offers to add the same folder.
      projects: [project({ id: 'cezar', root: '/home/me/Projects/cezar', unregistered: true })],
    })
    renderDialog()
    await waitFor(() => expect(rows().getByText('cezar')).toBeTruthy())
    expect(
      within(rows().getByText('cezar').closest('button') as HTMLElement).queryByText('already added'),
    ).toBeNull()
  })

  it('shows a register refusal verbatim and stays put', async () => {
    serve({
      browse: { '': json(HOME) },
      register: () => json({ error: 'not a project folder: ~ is your home directory or a cezar task worktree' }, 400),
    })
    const { onOpenChange } = renderDialog()
    await waitFor(() => expect(addButton().disabled).toBe(false))
    fireEvent.click(addButton())
    await waitFor(() =>
      expect(document.querySelector('[data-slot="add-project-error"]')?.textContent).toBe(
        'not a project folder: ~ is your home directory or a cezar task worktree',
      ),
    )
    expect(screen.getByTestId('location').textContent).toBe('/p/cezar/')
    expect(onOpenChange).not.toHaveBeenCalled()
    // Server messages quote unbreakable paths — they must wrap, not widen the grid column.
    expect(document.querySelector('[data-slot="add-project-error"]')?.className).toContain('break-words')
  })

  it('shows a browse failure instead of an empty listing', async () => {
    serve({ browse: { '': json({ error: 'path is outside the browsable root' }, 400) } })
    renderDialog()
    await waitFor(() =>
      expect(document.querySelector('[data-slot="fs-error"]')?.textContent).toBe(
        'path is outside the browsable root',
      ),
    )
    expect(document.querySelector('[data-slot="fs-listing"]')).toBeNull()
    // Same wrap-don't-widen contract as the register error.
    expect(document.querySelector('[data-slot="fs-error"]')?.className).toContain('break-words')
  })

  it('a folder macOS privacy blocks offers System Settings, a retry, and a way back', async () => {
    let blocked = true
    serve({
      browse: {
        '': json(HOME),
        '/home/me': json(HOME),
        '/home/me/Projects': () =>
          blocked
            ? json({ error: 'macOS privacy settings do not allow cezar to read this folder.' }, 403)
            : json(PROJECTS),
      },
    })
    renderDialog()
    await waitFor(() => expect(rows().getByText('Projects')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Open Projects' }))
    await waitFor(() => expect(document.querySelector('[data-slot="fs-privacy-settings"]')).toBeTruthy())
    expect(document.querySelector('[data-slot="fs-privacy-settings"]')?.getAttribute('href')).toBe(
      'x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders',
    )
    // A failed listing has no "up" row, so the error itself leads back out.
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    await waitFor(() => expect(breadcrumb().textContent).toBe('/home/me'))

    // Allowed in System Settings meanwhile — "Try again" lists it without leaving the folder.
    fireEvent.click(screen.getByRole('button', { name: 'Open Projects' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy())
    blocked = false
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(rows().getByText('cezar')).toBeTruthy())
  })

  it.each(['C:\\', '\\\\?\\C:\\'])('Back from a Windows listing error returns to %s', async (root) => {
    const folder = `${root}Repos`
    const listing: FsBrowseResponse = {
      path: root, parent: null, truncated: false,
      dirs: [{ name: 'Repos', path: folder, isRepo: false }],
    }
    serve({ browse: {
      '': json(listing),
      [root]: json(listing),
      [folder]: json({ error: 'no such directory' }, 404),
    } })
    renderDialog()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Open Repos' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Open Repos' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Back' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    await waitFor(() => expect(breadcrumb().textContent).toBe(root))
    expect(fetchMock.mock.calls.some(([input]) =>
      new URL(String(input), 'http://localhost').searchParams.get('path') === root,
    )).toBe(true)
  })

  it('a plain browse failure offers no privacy settings', async () => {
    serve({ browse: { '': json({ error: 'no such directory' }, 404) } })
    renderDialog()
    await waitFor(() => expect(document.querySelector('[data-slot="fs-error"]')).toBeTruthy())
    expect(document.querySelector('[data-slot="fs-privacy-settings"]')).toBeNull()
  })

  it('surfaces the truncated flag rather than showing a silently short list', async () => {
    serve({ browse: { '': json({ ...PROJECTS, truncated: true }) } })
    renderDialog()
    await waitFor(() => expect(document.querySelector('[data-slot="fs-truncated"]')).toBeTruthy())
  })

  it('keeps a long target path from widening the dialog (grid-blowout regression)', async () => {
    const DEEP: FsBrowseResponse = {
      path: '/home/me/projects/workspace/whisper/whisper-admin-with-a-very-long-name',
      parent: '/home/me',
      dirs: [{ name: 'docs', path: '/home/me/projects/workspace/whisper/whisper-admin-with-a-very-long-name/docs', isRepo: false }],
      truncated: false,
    }
    serve({ browse: { '': json(DEEP) } })
    renderDialog()
    await waitFor(() => expect(target().textContent).toBe(DEEP.path))
    // jsdom does no layout, so the guard is the class contract. DialogContent is a CSS grid,
    // and a grid item with visible overflow cannot shrink below its min-content: without
    // min-w-0 on the footer, the unbreakable mono path forces the grid column wider than the
    // card, and every row — the folder list included — renders past the dialog's right edge.
    const footer = document.querySelector('[data-slot="dialog-footer"]') as HTMLElement
    expect(footer.className).toContain('min-w-0')
    // …and the path itself must be the thing that gives way, by truncating.
    expect(target().className).toContain('truncate')
  })

  it('refetches the project registry after a successful add so the sidebar picks it up', async () => {
    serve({ browse: { '': json(PROJECTS) } })
    renderDialog()
    await waitFor(() => expect(addButton().disabled).toBe(false))
    const listCalls = () =>
      fetchMock.mock.calls.filter(
        ([input, init]) => String(input) === '/api/v1/projects' && init?.method !== 'POST',
      ).length
    const before = listCalls()
    fireEvent.click(addButton())
    await waitFor(() => expect(listCalls()).toBeGreaterThan(before))
  })
})

describe('AddProjectDialog with onAdded (the first run)', () => {
  it('hands the new project id to onAdded and does not navigate', async () => {
    serve({ browse: { '': json(PROJECTS) }, register: (root) => json({ project: project({ id: 'notes', name: 'notes', root }) }) })
    const onAdded = vi.fn()
    renderDialog(onAdded)
    await waitFor(() => expect(rows().getByText('notes')).toBeTruthy())
    fireEvent.click(rows().getByText('notes'))
    fireEvent.click(addButton())
    await waitFor(() => expect(onAdded).toHaveBeenCalledWith('notes', 'notes'))
    expect(screen.getByTestId('location').textContent).toBe('/p/cezar/')
  })
})
