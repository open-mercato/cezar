import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import type { ManagerMemoryEntry, ManagerMemoryResponse } from '@open-mercato/cezar-api-client'

import { MemoryDialog } from './manager-memory'
import { managerFixture } from './manager-fixtures'

const entry: ManagerMemoryEntry = { key: 'full-prs', kind: 'feedback', text: 'Open full PRs, not drafts', why: 'reviews start sooner', updatedAt: 't', source: 'import' }
const memory = (entries = [entry]): ManagerMemoryResponse => ({ entries, limits: { entries: 40, bytes: 6144 }, usedBytes: 180 })

function stub(responses: { get: ManagerMemoryResponse; write?: ManagerMemoryResponse }) {
  const calls: Array<{ url: string; method: string; body?: unknown }> = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    calls.push({ url, method, ...(typeof init?.body === 'string' ? { body: JSON.parse(init.body) } : {}) })
    return new Response(JSON.stringify(method === 'GET' ? responses.get : responses.write ?? responses.get), { status: 200 })
  }))
  return calls
}

function renderDialog() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryDialog manager={managerFixture({})} open onOpenChange={vi.fn()} />
    </QueryClientProvider>,
  )
}

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn()
  Element.prototype.hasPointerCapture = vi.fn(() => false)
  Element.prototype.releasePointerCapture = vi.fn()
})

/** Radix Select in jsdom: open from the keyboard, then click the option (there is no real pointer). */
async function pick(trigger: HTMLElement, option: string) {
  fireEvent.keyDown(trigger, { key: 'ArrowDown' })
  fireEvent.click(await screen.findByRole('option', { name: option }))
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('MemoryDialog (spec 2026-11-21-manager-short-sessions-and-memory § 2.1)', () => {
  it('lists rules with the budget and discloses why on demand', async () => {
    stub({ get: memory() })
    renderDialog()
    expect(await screen.findByText('Open full PRs, not drafts')).toBeTruthy()
    const why = screen.getByText('Why')
    const disclosure = why.closest('details')!
    expect(disclosure.open).toBe(false)
    fireEvent.click(why)
    expect(disclosure.open).toBe(true)
    expect(disclosure.textContent).toContain('reviews start sooner')
    expect(screen.getByText('1 of 40 entries · 180 of 6144 bytes')).toBeTruthy()
    expect(screen.queryByText('Manager memory full')).toBeNull()
  })

  it('shows the persisted full state and clears it after saving an edit that makes room', async () => {
    const calls = stub({ get: { ...memory(), full: true }, write: memory([{ ...entry, text: 'Open full PRs' }]) })
    renderDialog()
    expect(await screen.findByText('Manager memory full')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Edit full-prs' }))
    fireEvent.change(screen.getByLabelText('What to remember'), { target: { value: 'Open full PRs' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Open full PRs')).toBeTruthy()
    expect(screen.queryByText('Manager memory full')).toBeNull()
    expect(calls.at(-1)).toMatchObject({
      method: 'PUT',
      body: { kind: 'feedback', text: 'Open full PRs', why: 'reviews start sooner', source: 'user' },
    })
  })

  it('adds an entry under a key made from its text, as the user', async () => {
    const calls = stub({ get: memory([]), write: memory([{ ...entry, key: 'html-design-before-ui', text: 'HTML design before UI', source: 'user' }]) })
    renderDialog()
    fireEvent.click(await screen.findByRole('button', { name: 'Add' }))
    fireEvent.change(screen.getByLabelText('What to remember'), { target: { value: 'HTML design before UI' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(calls.at(-1)?.method).toBe('PUT'))
    expect(calls.at(-1)).toMatchObject({ url: expect.stringContaining('/memory/html-design-before-ui'), body: { kind: 'preference', text: 'HTML design before UI', source: 'user' } })
    expect(await screen.findByText('HTML design before UI')).toBeTruthy()
  })

  it('refuses to add a new entry under a key that is already saved', async () => {
    const calls = stub({ get: memory() })
    renderDialog()
    fireEvent.click(await screen.findByRole('button', { name: 'Add' }))
    fireEvent.change(screen.getByLabelText('Key'), { target: { value: 'full-prs' } })
    fireEvent.change(screen.getByLabelText('What to remember'), { target: { value: 'Something else' } })
    expect(screen.getByText(/already saved/)).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true)
    expect(calls.every((call) => call.method === 'GET')).toBe(true)
  })

  it('deletes an entry', async () => {
    const calls = stub({ get: memory(), write: memory([]) })
    renderDialog()
    fireEvent.click(await screen.findByRole('button', { name: 'Delete full-prs' }))
    await waitFor(() => expect(calls.at(-1)?.method).toBe('DELETE'))
    expect(await screen.findByText(/Nothing yet/)).toBeTruthy()
  })

  it('switches the pruning list between independent workspace and goal stores', async () => {
    const workspace = managerFixture({})
    const base = `/api/v1/workspace/managers/${workspace.id}`
    const goal = { id: 'samples', title: 'Update samples', status: 'done' }
    const goalEntry = { ...entry, key: 'sample', text: 'Use amber markers', why: 'Fixture reason' }
    const fetchMemory = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === `${base}/goals`) return Response.json({ goals: [goal] })
      if (url === `${base}/memory`) return Response.json(memory())
      if (url === `${base}/goals/samples/memory`) return Response.json({ ...memory([goalEntry]), full: true })
      if (url === `${base}/goals/samples/memory/sample` && init?.method === 'DELETE') return Response.json(memory([]))
      throw new Error(`Unexpected request: ${url}`)
    })
    vi.stubGlobal('fetch', fetchMemory)
    renderDialog()
    await screen.findByText(entry.text)
    const picker = await screen.findByRole('combobox', { name: 'Memory scope' })
    expect(picker.textContent).toContain('Workspace')
    fireEvent.keyDown(picker, { key: 'ArrowDown' })
    expect(await screen.findByRole('option', { name: 'Workspace' })).toBeTruthy()
    expect(screen.getByRole('group', { name: 'Goals' })).toBeTruthy()
    fireEvent.click(await screen.findByRole('option', { name: 'Update samples (done)' }))
    await screen.findByText('Use amber markers')
    expect(screen.getByText('Goal memory full')).toBeTruthy()
    expect(screen.getByText(/Archived memory/)).toBeTruthy()
    expect(screen.queryByText(entry.text)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Delete sample' }))
    await waitFor(() => expect(fetchMemory).toHaveBeenCalledWith(`${base}/goals/samples/memory/sample`, expect.objectContaining({ method: 'DELETE' })))
    await screen.findByText(/Nothing yet/)
    await pick(picker, 'Workspace')
    await screen.findByText(entry.text)
    expect(screen.queryByText('Goal memory full')).toBeNull()
  })
})
