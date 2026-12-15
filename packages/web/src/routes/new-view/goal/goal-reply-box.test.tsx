import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'

import type { ChatComposerBinding } from '@/components/composer/held-draft'

import type { GoalSummary } from './goal-data'
import { GoalReplyBox } from './goal-reply'

vi.mock('@/api/queries', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useProjects: () => ({ data: { projects: [] } }),
  useProviderStatus: () => ({ data: { providers: [{ provider: 'codex', status: 'connected' }] } }),
}))
vi.mock('../use-workspace-workflows', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useWorkspaceWorkflows: () => ({ allItems: [] }),
}))

afterEach(cleanup)

const goal = { id: 'g1', title: 'Ship it', status: 'active', kind: 'once', routineRefs: [] } as unknown as GoalSummary

function Box({ onSend }: { onSend: (...args: unknown[]) => Promise<unknown> }) {
  let value = 'Fix the login'
  const composer: ChatComposerBinding = { draftKey: 'k', value, onValueChange: (next: string) => { value = next }, images: [], onImagesChange: () => {} }
  return <GoalReplyBox goal={goal} decisions={[]} composer={composer} onSend={onSend} onReopen={() => {}} />
}

it('sends the Options model with the message for the tasks it starts, then resets it (item-b6c4c3)', async () => {
  const onSend = vi.fn(async () => ({}))
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>
      <MemoryRouter><Box onSend={onSend} /></MemoryRouter>
    </QueryClientProvider>,
  )
  fireEvent.click(document.querySelector('[data-slot="composer-options-trigger"]')!)
  fireEvent.change(await screen.findByRole('textbox', { name: 'Model' }), { target: { value: 'gpt-5' } })
  expect(document.querySelector('[data-slot="composer-options-trigger"]')!.hasAttribute('data-modified')).toBe(true)
  fireEvent.keyDown(screen.getByRole('textbox', { name: 'Write about Ship it' }), { key: 'Enter' })
  await waitFor(() => expect(onSend).toHaveBeenCalledWith('Fix the login', [], { model: 'gpt-5' }))
  await waitFor(() => expect(document.querySelector('[data-slot="composer-options-trigger"]')!.hasAttribute('data-modified')).toBe(false))
})
