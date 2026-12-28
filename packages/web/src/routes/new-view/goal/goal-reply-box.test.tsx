import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'

import type { ChatComposerBinding } from '@/components/composer/held-draft'

import type { GoalSummary } from './goal-data'
import { GoalReplyBox } from './goal-reply'

afterEach(cleanup)

const goal = { id: 'g1', title: 'Ship it', status: 'active', kind: 'once', routineRefs: [] } as unknown as GoalSummary

function Box({ onSend }: { onSend: (...args: unknown[]) => Promise<unknown> }) {
  let value = 'Fix the login'
  const composer: ChatComposerBinding = { draftKey: 'k', value, onValueChange: (next: string) => { value = next }, images: [], onImagesChange: () => {} }
  return <GoalReplyBox goal={goal} decisions={[]} composer={composer} onSend={onSend} onReopen={() => {}} />
}

it('omits the task Options button and sends the message directly without task defaults', async () => {
  const onSend = vi.fn(async () => ({}))
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>
      <MemoryRouter><Box onSend={onSend} /></MemoryRouter>
    </QueryClientProvider>,
  )
  expect(document.querySelector('[data-slot="composer-options-trigger"]')).toBeNull()
  expect(screen.queryByRole('button', { name: /Options/i })).toBeNull()
  fireEvent.keyDown(screen.getByRole('textbox', { name: 'Write about Ship it' }), { key: 'Enter' })
  await waitFor(() => expect(onSend).toHaveBeenCalledWith('Fix the login', []))
})
