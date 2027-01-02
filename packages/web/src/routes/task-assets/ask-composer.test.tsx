import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createQueryClient } from '@/api/query-client'
import type { ApiRun, RunStatus } from '@open-mercato/cezar-api-client'

import { localIso } from './artifact-bridge'
import { AssetsAskComposer } from './ask-composer'
import { holdStepReport, readPendingSteps } from './pending-steps'

/** Step updates through the REAL delivery seam, against a stubbed server: which request goes out. */

const CLICKED = new Date(Date.now() - 24 * 3600_000)
CLICKED.setHours(16, 54, 0, 0)
const AT = localIso(CLICKED.getTime())
const TEXT = `Step updates from the page \`plan.html\`:\n- plan \`p\`, step \`switch-dns\`: failed at ${AT}. Note: "no answer"`

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

function mount(id: string, status: RunStatus, post: () => Response = () => json({})) {
  const posts: Array<{ path: string; body: unknown }> = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const path = String(input)
      if ((init.method ?? 'GET') === 'POST') {
        posts.push({ path, body: JSON.parse(String(init.body)) })
        return post()
      }
      if (path === '/api/v1/providers/status') return json({ providers: [{ provider: 'claude', status: 'connected', enabled: true }] })
      return json({})
    }),
  )
  const run = {
    id,
    title: 't',
    workflow: 'quick-task',
    task: 't',
    status,
    createdAt: '2026-12-01T10:00:00.000Z',
    tokensUsed: 0,
    archived: false,
    steps: [{ id: 'task', name: 'Task', kind: 'agent', status: 'done', iterations: 1, tokensUsed: 0, sessionId: 's1' }],
  } as unknown as ApiRun
  holdStepReport(id, 'plan.html', { plan: 'p', step: 'switch-dns', status: 'failed', note: 'no answer', at: AT })
  render(
    <QueryClientProvider client={createQueryClient()}>
      <AssetsAskComposer run={run} asset="plan.html" reference={null} onClearReference={() => {}} />
    </QueryClientProvider>,
  )
  return posts
}

const sendButton = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Send to task' })
async function clickSend() {
  await waitFor(() => expect(sendButton().disabled).toBe(false))
  fireEvent.click(sendButton())
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  sessionStorage.clear()
})

describe('Send to task', () => {
  it('messages a running task, on the click only, and lets go of the updates', async () => {
    const posts = mount('live', 'running')
    await act(async () => {})
    expect(screen.getByText('switch-dns')).toBeTruthy()
    expect(screen.getByText(/no answer/)).toBeTruthy()
    expect(screen.getByText(/^\d{1,2} \w+ \d{4} at 16:54$/).getAttribute('datetime')).toBe(AT)
    expect(posts).toEqual([])
    await clickSend()
    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0]).toMatchObject({ path: '/api/v1/runs/live/messages', body: { text: TEXT } })
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Send to task' })).toBeNull())
    expect(readPendingSteps('live', 'plan.html')).toEqual([])
  })

  it('continues a finished task', async () => {
    const posts = mount('ended', 'done')
    expect(screen.getByText(/sending continues the task/)).toBeTruthy()
    await clickSend()
    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0]).toMatchObject({ path: '/api/v1/runs/ended/continue', body: { text: TEXT } })
  })

  it('keeps the updates and shows the reason when the server refuses', async () => {
    mount('refused', 'running', () => json({ error: 'nope' }, 400))
    await clickSend()
    expect(await screen.findByText('nope')).toBeTruthy()
    expect(readPendingSteps('refused', 'plan.html')).toHaveLength(1)
  })

  it('removes a single update without sending', () => {
    const posts = mount('removed', 'running')
    fireEvent.click(screen.getByRole('button', { name: 'Remove the update for switch-dns' }))
    expect(readPendingSteps('removed', 'plan.html')).toEqual([])
    expect(posts).toEqual([])
  })
})
