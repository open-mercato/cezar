import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RoutineScriptsResponse } from '@open-mercato/cezar-api-client'

import { createQueryClient } from '@/api/query-client'
import { getRoutineScriptCopies, getRoutineScripts, restoreRoutineScript } from '@/api/routine-scripts'

import { gitStatusText, lineDiff, RoutineScriptCard, ScriptsLink } from './routine-scripts-ui'

// The hooks call their fetchers inside the module, so they are rebuilt here over the mocked fetchers.
vi.mock('@/api/routine-scripts', async (importOriginal) => {
  const { useQuery } = await import('@tanstack/react-query')
  const actual = await importOriginal<typeof import('@/api/routine-scripts')>()
  const getRoutineScripts = vi.fn()
  const getRoutineScriptCopies = vi.fn()
  const getRoutineScriptFile = vi.fn(async (_project: string, path: string) => ({ path, content: '#!/bin/bash\necho demo\n' }))
  return {
    ...actual,
    getRoutineScripts,
    getRoutineScriptCopies,
    getRoutineScriptFile,
    restoreRoutineScript: vi.fn(async () => ({ ok: true, revision: 2 })),
    useRoutineScripts: (projectId: string | undefined, options: { enabled?: boolean } = {}) =>
      useQuery({ queryKey: ['scripts', projectId], queryFn: () => getRoutineScripts(projectId), enabled: !!projectId && options.enabled !== false }),
    useRoutineScriptFile: (projectId: string | undefined, path: string | undefined, _sha?: string, enabled = true) =>
      useQuery({ queryKey: ['file', projectId, path], queryFn: () => getRoutineScriptFile(projectId!, path!), enabled: enabled && !!path }),
    useRoutineScriptCopies: (projectId: string | undefined, id: string | undefined) =>
      useQuery({ queryKey: ['copies', projectId, id], queryFn: () => getRoutineScriptCopies(projectId, id) }),
  }
})
vi.mock('@/components/ui/toaster', async (importOriginal) => ({ ...(await importOriginal<object>()), toast: vi.fn() }))

afterEach(() => { cleanup(); vi.clearAllMocks() })

const wrap = (children: ReactNode) => (
  <QueryClientProvider client={createQueryClient()}><MemoryRouter>{children}</MemoryRouter></QueryClientProvider>
)
const commit = { sha: 'a'.repeat(40), at: '2026-12-01T09:00:00.000Z', message: 'Add check.sh', author: { kind: 'you' as const, label: 'you' }, files: ['demo/check.sh'] }
const listing = (refs: RoutineScriptsResponse['routines'][number]['refs'], extra: Partial<RoutineScriptsResponse> = {}): RoutineScriptsResponse => ({
  dir: '/home/demo/.cezar/scripts', project: 'demo', commits: 1,
  files: [{ path: 'demo/check.sh', size: 20, lastCommit: commit, routines: [{ id: 'a1', name: 'Sample check', enabled: true }] }],
  routines: [{ id: 'a1', name: 'Sample check', enabled: true, refs }],
  ...extra,
})

describe('routine scripts UI', () => {
  it('diffs two versions line by line', () => {
    expect(lineDiff('a\nb\nc', 'a\nx\nc')).toEqual([
      { kind: ' ', text: 'a' }, { kind: '-', text: 'b' }, { kind: '+', text: 'x' }, { kind: ' ', text: 'c' },
    ])
  })

  it('names the git state: none, pushed, waiting, failing, behind', () => {
    const git = { kind: 'remote' as const, target: 'git@example.com:demo/scripts.git', branch: 'main', autoPush: true, ahead: 0, behind: 0, unpushed: [] }
    expect(gitStatusText(undefined).tone).toBe('quiet')
    expect(gitStatusText(git)).toEqual({ text: 'In git@example.com:demo/scripts.git, branch main.', tone: 'ok' })
    expect(gitStatusText({ ...git, ahead: 1, unpushed: ['demo/check.sh'] }, 'demo/check.sh').tone).toBe('warn')
    expect(gitStatusText({ ...git, lastPush: { ok: false, at: commit.at, error: 'rejected' } }).text).toBe('Push failed: rejected')
    expect(gitStatusText({ ...git, behind: 2 }).text).toContain('2 changes')
  })

  it('shows a stored script with its last change and a link to the Scripts page', async () => {
    vi.mocked(getRoutineScripts).mockResolvedValue(listing([{ kind: 'store', path: 'demo/check.sh', exists: true }]))
    render(wrap(<RoutineScriptCard workspaceId="w1" projectId="demo" automationId="a1" canEdit />))
    expect(await screen.findByText('check.sh')).toBeTruthy()
    expect(await screen.findByText(/echo demo/)).toBeTruthy()
    expect(screen.getByText(/Last change .* by you: Add check.sh/)).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Open in Scripts' }).getAttribute('href')).toBe('/ws/w1/routines/scripts?project=demo&script=demo%2Fcheck.sh')
  })

  it('shows the prepare script even when a later Script step is missing', async () => {
    const prepareRefs = [{ kind: 'store' as const, path: 'demo/check.sh', exists: true }]
    const data = listing([...prepareRefs, { kind: 'store', path: 'demo/missing.sh', exists: false }])
    vi.mocked(getRoutineScripts).mockResolvedValue({
      ...data,
      routines: data.routines.map(routine => ({ ...routine, prepareRefs })),
    })
    render(wrap(<RoutineScriptCard workspaceId="w1" projectId="demo" automationId="a1" canEdit />))
    expect(await screen.findByText('check.sh')).toBeTruthy()
    expect(screen.queryByText(/is missing/)).toBeNull()
  })

  it('restores a missing script from the copy it found', async () => {
    vi.mocked(getRoutineScripts).mockResolvedValue(listing([{ kind: 'project', path: '.ai/cezar/scripts/check.sh', exists: false }]))
    vi.mocked(getRoutineScriptCopies).mockResolvedValue({ path: '.ai/cezar/scripts/check.sh', copies: [
      { id: 'worktree:task-1', source: 'worktree', ref: 'task-1', sha256: 'f'.repeat(64), size: 10, content: 'echo copy\n' },
    ] })
    render(wrap(<RoutineScriptCard workspaceId="w1" projectId="demo" automationId="a1" canEdit />))
    expect(await screen.findByText(/is missing, so this routine fails/)).toBeTruthy()
    fireEvent.click(await screen.findByRole('button', { name: 'Preview' }))
    expect(document.querySelector('[data-slot="script-copy-preview"]')?.textContent).toContain('echo copy')
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }))
    await waitFor(() => expect(restoreRoutineScript).toHaveBeenCalledWith('demo', 'a1', 'worktree:task-1'))
  })

  it('renders nothing for a cockpit that cannot edit scripts', () => {
    const { container } = render(wrap(<RoutineScriptCard workspaceId="w1" projectId="demo" automationId="a1" canEdit={false} />))
    expect(container.textContent).toBe('')
    expect(getRoutineScripts).not.toHaveBeenCalled()
  })

  it('counts scripts and missing ones in the Routines header link', async () => {
    vi.mocked(getRoutineScripts).mockResolvedValue(listing([{ kind: 'project', path: '.ai/cezar/scripts/gone.sh', exists: false }]))
    render(wrap(<ScriptsLink workspaceId="w1" projectIds={['demo']} />))
    const link = await screen.findByRole('link')
    await waitFor(() => expect(link.textContent).toBe('Scripts · 1· 1 missing'))
    expect(link.getAttribute('href')).toBe('/ws/w1/routines/scripts')
  })
})
