import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it } from 'vitest'

import { createQueryClient } from '@/api/query-client'
import { UserBubble } from '@/routes/task-thread/thread-items'

import { isLongMessage } from './collapsible-message'

afterEach(cleanup)

// Synthetic long brief (item-975a90): headings, numbered steps and long rule lines.
const LONG_BRIEF = [
  '# Brief: tighten the checkout retry path',
  '',
  '## Steps',
  ...Array.from({ length: 30 }, (_, i) => `${i + 1}. Step ${i + 1} of the retry fix, with enough words to wrap on a phone.`),
  '',
  'Report after step 4 and again when item-xxxxxx lands.',
  'Rules: Conventional Commits. Run only related tests, one typecheck at integration, never the full suite or parallel full tsc. Browser QA headless only.',
].join('\n')

const bubble = (text: string) =>
  render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter>
        <UserBubble text={text} />
      </MemoryRouter>
    </QueryClientProvider>,
  )

describe('long sent messages (item-975a90)', () => {
  it('collapses a long brief behind Show more / Show less, keeping the text in the DOM', () => {
    expect(isLongMessage(LONG_BRIEF)).toBe(true)
    bubble(LONG_BRIEF)
    const region = document.querySelector('[data-slot="user-bubble"] [data-slot="bubble-collapsible"]')
    expect(region?.getAttribute('data-expanded')).toBe('false')
    expect(region?.className).toContain('overflow-hidden')
    expect(region?.textContent).toContain('Report after step 4')

    const toggle = screen.getByRole('button', { name: 'Show more' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(toggle)
    expect(region?.getAttribute('data-expanded')).toBe('true')
    expect(region?.className).not.toContain('overflow-hidden')
    fireEvent.click(screen.getByRole('button', { name: 'Show less' }))
    expect(region?.getAttribute('data-expanded')).toBe('false')
  })

  it('leaves a short message alone', () => {
    expect(isLongMessage('Fix the typo in the README.')).toBe(false)
    bubble('Fix the typo in the README.')
    expect(document.querySelector('[data-slot="bubble-collapsible"]')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull()
  })

  it('collapses one very long paragraph too, not only many lines', () => {
    expect(isLongMessage('word '.repeat(400))).toBe(true)
  })

  // jsdom has no layout: pin the containment that keeps a wide brief inside the column.
  it('sent bubbles wrap long tokens, and the new-view shell main can shrink below its content', () => {
    const read = (relative: string) => readFileSync(resolve(__dirname, relative), 'utf8')
    expect(read('../../routes/task-thread/thread-items.tsx')).toMatch(/data-slot="user-bubble"\s+className=\{chatStyle \? cn\('group', CHAT_USER_BUBBLE\) : '[^']*wrap-anywhere/)
    expect(read('../../routes/task-thread/chat-style.ts')).toMatch(/CHAT_USER_BUBBLE = '[^']*wrap-anywhere/)
    expect(read('../../routes/manager/manager-message.tsx')).toMatch(/data-slot="manager-user-bubble" className="[^"]*wrap-anywhere/)
    expect(read('../../routes/manager/manager-message.tsx')).toMatch(/<CollapsibleMessage text=\{message\.text\}>/)
    const shell = read('../../routes/new-view/new-view-shell.tsx')
    // overflow-clip is not a scroll container, so without min-w-0 the grid item grows to the
    // transcript's min-content and the right-aligned bubble lands off-screen.
    expect(shell).toMatch(/<main data-slot="main" className="[^"]*\bmin-w-0\b[^"]*has-\[\[data-fill-page\]\]:overflow-clip/)
    expect(shell).toContain('grid-cols-[minmax(0,1fr)]')
  })
})
