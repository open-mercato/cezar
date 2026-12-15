import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { workspaceQueryKeys } from '@/api/queries'
import { ReferenceChip } from '@/components/reference-chip'
import { TaskReferenceChip } from '@/components/reference-conflict-action'
import { ManagerMessageRow } from '@/routes/manager/manager-message'
import { assistantMessage } from '@/routes/manager/manager-fixtures'
import { AskForm } from '@/routes/task-thread/ask-card'

// Spies over the real components: the point is WHICH component paints a marker, not a lookalike.
vi.mock('@/components/reference-chip', async (load) => {
  const actual = await load<typeof import('@/components/reference-chip')>()
  return { ...actual, ReferenceChip: vi.fn(actual.ReferenceChip) }
})
vi.mock('@/components/reference-conflict-action', async (load) => {
  const actual = await load<typeof import('@/components/reference-conflict-action')>()
  return { ...actual, TaskReferenceChip: vi.fn(actual.TaskReferenceChip) }
})

const TEXT = 'Merged [[pr:alpha/466]], closes [[issue:alpha/12]], from [[task:alpha/run-1]] today.'
const ASK = {
  id: 'a1',
  questions: [{
    header: 'Next',
    question: TEXT,
    options: [{ label: 'Ship it' }, { label: 'Wait' }],
  }],
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(() => new Promise<never>(() => {})))
  vi.mocked(ReferenceChip).mockClear()
  vi.mocked(TaskReferenceChip).mockClear()
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function mount(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  client.setQueryData(workspaceQueryKeys.projects, { projects: [{ id: 'alpha', name: 'Alpha', repoUrl: 'https://github.com/o/alpha' }], bootProject: null, projectsDir: '' })
  client.setQueryData(workspaceQueryKeys.runsIndex, {
    runs: [{ projectId: 'alpha', id: 'run-1', title: 'Fix checkout', status: 'review', archived: false, createdAt: '2026-12-01T09:00:00Z', workflow: 'quick-task', lastActivityAt: '2026-12-01T09:00:00Z', prNumber: 470, pullRequestUrl: 'https://github.com/o/alpha/pull/470' }],
  })
  return render(<QueryClientProvider client={client}><MemoryRouter>{node}</MemoryRouter></QueryClientProvider>)
}

/** Each marker went through the shared component, with the link the task header's chip has. */
function expectSharedChips(root: HTMLElement) {
  const painted = vi.mocked(ReferenceChip).mock.calls.map(([props]) => `${props.reference.kind}#${props.reference.number}`)
  expect(painted).toEqual(expect.arrayContaining(['PR#466', 'Issue#12', 'PR#470']))
  expect(vi.mocked(TaskReferenceChip).mock.calls.some(([props]) => props.run.id === 'run-1')).toBe(true)
  expect(root.querySelector('[data-slot="pr-chip"]')?.getAttribute('href')).toBe('https://github.com/o/alpha/pull/466')
  expect(root.querySelector('[data-slot="issue-chip"]')?.getAttribute('href')).toBe('https://github.com/o/alpha/issues/12')
  expect(root.querySelector('[data-slot="task-marker"] [data-slot="pr-chip"]')?.getAttribute('href')).toBe('https://github.com/o/alpha/pull/470')
  expect(root.textContent).not.toMatch(/\[\[(task|pr|issue):/)
}

describe('[[pr:]], [[issue:]] and [[task:]] markers in the new view', () => {
  it('the goal chat paints them as ReferenceChip and TaskReferenceChip', () => {
    const { container } = mount(<ManagerMessageRow message={assistantMessage(1, { text: TEXT })} origin={{ id: 'ws', name: 'Workspace' }} onDecide={vi.fn()} />)
    expectSharedChips(container)
  })

  it('a question card paints them as ReferenceChip and TaskReferenceChip', () => {
    const delivery = { mode: 'live' as const, isPending: false, send: vi.fn(async () => undefined) }
    const { container } = mount(<AskForm ask={ASK} ownerId="run9" delivery={delivery} asker="The agent is asking" />)
    expectSharedChips(container)
  })
})
