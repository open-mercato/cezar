import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setApiScope, type RunRecord } from '@open-mercato/cezar-api-client'
import { createQueryClient } from '@/api/query-client'
import { ListViewProvider } from '@/components/list-view'
import { TasksOverviewRoute } from './tasks-overview'

const stamp = '2026-10-30T12:00:00.000Z'
const run = (id: string): RunRecord => ({ id, title: id, task: id, workflow: 'default', status: 'done',
  createdAt: stamp, finishedAt: stamp, tokensUsed: 0, archived: false, steps: [] })
const json = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } })
function select(id: string) {
  const node = document.querySelector(`[data-slot="task-table-row"][data-run-id="${id}"]`)
  if (!(node instanceof HTMLElement)) throw new Error(`Missing ${id}`)
  fireEvent.click(within(node).getByRole('checkbox'))
}
afterEach(() => { cleanup(); setApiScope(null); vi.unstubAllGlobals(); localStorage.clear() })

describe('Tasks action route integration (#1599)', () => {
  it('posts only selected ids to the explicit project and patches the list/detail caches', async () => {
    setApiScope('project-a')
    const client = createQueryClient()
    let list = [run('chosen'), run('untouched')]
    const posts: { url: string; body: unknown }[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (init?.method === 'POST') {
        posts.push({ url, body: JSON.parse(String(init.body)) })
        list = list.map((r) => r.id === 'chosen' ? { ...r, archived: true } : r)
        return json(list[0])
      }
      if (url.endsWith('/runs')) return json(list)
      if (url.endsWith('/automations')) return json({ automations: [] })
      return json({})
    }))
    render(<QueryClientProvider client={client}><MemoryRouter><ListViewProvider><TasksOverviewRoute /></ListViewProvider></MemoryRouter></QueryClientProvider>)
    await waitFor(() => expect(document.querySelector('[data-run-id="chosen"]')).not.toBeNull())
    const chosenRow = document.querySelector('[data-slot="task-table-row"][data-run-id="chosen"]') as HTMLElement
    fireEvent.click(within(chosenRow).getByRole('button', { name: 'Archive: chosen' }))
    await waitFor(() => expect(screen.getByRole('status', { name: 'Task action status' }).textContent).toContain('1 succeeded'))
    expect(posts).toEqual([{ url: '/api/v1/p/project-a/runs/chosen/archive', body: { archived: true, surface: 'tasks_table' } }])
    expect(client.getQueryData<RunRecord>(['project-a', 'runs', 'detail', 'chosen'])?.archived).toBe(true)
    expect(client.getQueryData<RunRecord[]>(['project-a', 'runs', 'list'])?.find((r) => r.id === 'untouched')?.archived).toBe(false)
    expect(document.querySelector('[data-slot="task-table-row"][data-run-id="chosen"]')).toBeNull()
  })

  it('keeps a queued batch on its original project after navigation changes the global scope', async () => {
    setApiScope('project-a')
    const client = createQueryClient()
    const posts: string[] = []
    let release: (() => void) | undefined
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (init?.method === 'POST') {
        posts.push(url)
        if (posts.length === 1) await new Promise<void>((resolve) => { release = resolve })
        return json({ ...run(url.includes('/one/') ? 'one' : 'two'), seenAt: stamp })
      }
      if (url.endsWith('/runs')) return json([run('one'), run('two')])
      if (url.endsWith('/automations')) return json({ automations: [] })
      return json({})
    }))
    const view = render(<QueryClientProvider client={client}><MemoryRouter><ListViewProvider><TasksOverviewRoute /></ListViewProvider></MemoryRouter></QueryClientProvider>)
    await waitFor(() => expect(document.querySelector('[data-run-id="one"]')).not.toBeNull())
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select displayed tasks' }))
    fireEvent.click(screen.getByRole('button', { name: 'Mark read (2)' }))
    await waitFor(() => expect(posts).toHaveLength(1))
    view.unmount()
    setApiScope('project-b')
    client.setQueryData(['project-b', 'runs', 'detail', 'one'], run('one'))
    await act(async () => release?.())
    await waitFor(() => expect(posts).toHaveLength(2))
    expect(posts).toEqual(['/api/v1/p/project-a/runs/one/read', '/api/v1/p/project-a/runs/two/read'])
    expect(client.getQueryData<RunRecord>(['project-b', 'runs', 'detail', 'one'])?.seenAt).toBeUndefined()
  })

  describe('bulk Stop / Archive / Delete', () => {
    function stubServer(initial: RunRecord[]) {
      let list = initial
      const posts: { url: string; body: unknown }[] = []
      vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (init?.method === 'POST') {
          const body = JSON.parse(String(init.body)) as { ids: string[] }
          posts.push({ url, body })
          const failed = body.ids.find((id) => id === 'broken')
          if (url.endsWith('/bulk-delete')) list = list.filter((r) => !body.ids.includes(r.id) || r.id === failed)
          return json({ results: body.ids.map((id) => id === failed ? { id, status: 'error', reason: 'worktree in use' } : { id, status: 'ok' }) })
        }
        if (url.endsWith('/runs')) return json(list)
        if (url.endsWith('/automations')) return json({ automations: [] })
        return json({})
      }))
      return posts
    }
    async function mount() {
      setApiScope('project-a')
      render(<QueryClientProvider client={createQueryClient()}><MemoryRouter><ListViewProvider><TasksOverviewRoute /></ListViewProvider></MemoryRouter></QueryClientProvider>)
      await waitFor(() => expect(document.querySelector('[data-run-id="a"]')).not.toBeNull())
    }

    it('asks before stopping, states the counts, and Cancel sends nothing', async () => {
      const posts = stubServer([{ ...run('a'), status: 'running' }, { ...run('b'), status: 'queued' }, { ...run('c'), status: 'waiting' }, run('d')])
      await mount()
      fireEvent.click(screen.getByRole('checkbox', { name: 'Select displayed tasks' }))
      fireEvent.click(screen.getByRole('button', { name: /Stop \(3\)/ }))
      const dialog = await screen.findByRole('dialog')
      expect(within(dialog).getByRole('heading').textContent).toBe('Stop 3 tasks')
      expect(dialog.textContent).toContain('2 running or queued, 1 waiting on you.')
      expect(dialog.textContent).toContain('1 task not running will be skipped.')
      fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      expect(posts).toEqual([])
      expect(screen.getByText('4 selected')).toBeTruthy()
    })

    it('stops on confirm with every selected id, then clears the selection', async () => {
      const posts = stubServer([{ ...run('a'), status: 'running' }, run('d')])
      await mount()
      fireEvent.click(screen.getByRole('checkbox', { name: 'Select displayed tasks' }))
      fireEvent.click(screen.getByRole('button', { name: /Stop \(1\)/ }))
      fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Stop 1 task' }))
      await waitFor(() => expect(posts).toEqual([{ url: '/api/v1/p/project-a/runs/bulk-cancel', body: { ids: ['a', 'd'] } }]))
      await waitFor(() => expect(screen.queryByText(/selected$/)).toBeNull())
      expect(screen.queryByRole('dialog')).toBeNull()
    })

    it('archives every selected task whatever its state after confirming', async () => {
      const posts = stubServer([{ ...run('a'), status: 'running' }, run('b')])
      await mount()
      fireEvent.click(screen.getByRole('checkbox', { name: 'Select displayed tasks' }))
      fireEvent.click(screen.getByRole('button', { name: /Archive \(2\)/ }))
      const dialog = await screen.findByRole('dialog')
      expect(dialog.textContent).toContain('1 task running, queued or waiting will be stopped first.')
      fireEvent.click(within(dialog).getByRole('button', { name: 'Archive 2 tasks' }))
      await waitFor(() => expect(posts).toEqual([{ url: '/api/v1/p/project-a/runs/bulk-archive', body: { ids: ['a', 'b'] } }]))
    })

    it('styles Delete as destructive, warns it cannot be undone, and refreshes the list', async () => {
      const posts = stubServer([run('a'), run('broken')])
      await mount()
      fireEvent.click(screen.getByRole('checkbox', { name: 'Select displayed tasks' }))
      fireEvent.click(screen.getByRole('button', { name: /Delete \(2\)/ }))
      const dialog = await screen.findByRole('dialog')
      expect(dialog.textContent).toContain('This cannot be undone.')
      const confirm = within(dialog).getByRole('button', { name: 'Delete 2 tasks' })
      expect(confirm.className).toContain('bg-danger')
      fireEvent.click(confirm)
      await waitFor(() => expect(posts).toEqual([{ url: '/api/v1/p/project-a/runs/bulk-delete', body: { ids: ['a', 'broken'] } }]))
      await waitFor(() => expect(document.querySelector('[data-slot="task-table-row"][data-run-id="a"]')).toBeNull())
      expect(document.querySelector('[data-slot="task-table-row"][data-run-id="broken"]')).not.toBeNull()
    })
  })
})
