import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it } from 'vitest'

import { ChatMessageBody } from './chat-message-body'

afterEach(cleanup)

const url = 'https://github.com/example-org/example-repo/pull/123'

function renderBody(text: string) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter><ChatMessageBody text={text} /></MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('ChatMessageBody markdown links with PR numbers', () => {
  it('renders `[PR #123](url)` as one link to that URL, with no stray brackets', () => {
    const { container } = renderBody(`See [PR #123](${url}) for details.`)
    const links = [...container.querySelectorAll('a')]
    expect(links).toHaveLength(1)
    expect(links[0]!.getAttribute('href')).toBe(url)
    expect(links[0]!.textContent).toBe('PR #123')
    expect(container.textContent).toBe('See PR #123 for details.')
  })

  it('keeps a link in a list item whole and inline code literal', () => {
    const { container } = renderBody(`- [#123](${url})\n- \`[PR #124](${url})\``)
    const links = [...container.querySelectorAll('a')]
    expect(links).toHaveLength(1)
    expect(links[0]!.getAttribute('href')).toBe(url)
    expect(container.querySelector('code')?.textContent).toBe(`[PR #124](${url})`)
  })
})
