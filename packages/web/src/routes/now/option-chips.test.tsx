import { cleanup, fireEvent, render } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { AttentionItem } from '@open-mercato/cezar-api-client'

import { AttentionRow, type AttentionActions } from './now-attention'

/** item-3b15c6: long answer chips squeezed the title into one letter per line. */

const LONG = [
  '1. Start in Ship the mobile app with phone relay and push notifications',
  '2. Start in Ship the new workspace view for every manager',
  '3. Start in Make agent accounts and providers easy to set up',
  '4. Start in Release the bot with the page cache fixes',
  '5. Leave it for later and keep the current plan',
]

const question: AttentionItem = {
  key: 'q-long', kind: 'question', title: 'Where should this start?', since: new Date().toISOString(), counted: true,
  managerId: 'demo', managerName: 'Demo manager', questionKey: 'm:demo:1', options: LONG,
}

function actions(): AttentionActions {
  return { answer: vi.fn(async () => undefined), decide: vi.fn(async () => undefined), markRead: vi.fn(async () => undefined) }
}

afterEach(cleanup)

describe('Now row with long option chips', () => {
  it('keeps the title readable and puts at most three chips on their own line, then +N more', () => {
    const acts = actions()
    render(<MemoryRouter><AttentionRow item={question} actions={acts} /></MemoryRouter>)
    const row = document.querySelector('[data-slot="now-attention-row"]')!
    const title = row.querySelector('[data-slot="now-title-block"]')!
    expect(title.className).toMatch(/\bmd:min-w-48\b/)
    expect(row.className).toContain('md:grid-cols-[16px_minmax(12rem,1fr)_auto]')

    const chips = row.querySelector('[data-slot="option-chips"]')!
    expect(chips).toBeTruthy()
    // Their own row container: not inside the actions column, not inside the title.
    expect(chips.closest('[data-slot="now-attention-actions"]')).toBeNull()
    expect(title.contains(chips)).toBe(false)
    expect(chips.className).toContain('flex-wrap')
    expect(chips.className).toContain('col-start-2')
    expect(chips.className).toContain('md:col-end-4')

    const shown = [...chips.querySelectorAll('[data-slot="now-answer-option"]')]
    expect(shown).toHaveLength(3)
    for (const chip of shown) {
      expect(chip.className).toContain('min-w-0')
      expect(chip.querySelector('span')!.className).toContain('truncate')
    }
    expect(shown[0]!.getAttribute('title')).toBe(LONG[0])
    const more = chips.querySelector('[data-slot="option-chips-more"]')!
    expect(more.textContent).toBe('+2 more')

    // The actions column holds Open and keeps its own place.
    const bar = row.querySelector('[data-slot="now-attention-actions"]')!
    expect(bar.querySelector('[data-slot="now-open"]')).toBeTruthy()
    expect(bar.querySelectorAll('[data-slot="now-answer-option"]')).toHaveLength(0)

    fireEvent.click(shown[1]!)
    expect(acts.answer).toHaveBeenCalledWith(question, expect.stringContaining('Start in Ship the new workspace view'))
  })

  it('shows no +N more for three or fewer answers', () => {
    render(<MemoryRouter><AttentionRow item={{ ...question, options: LONG.slice(0, 3) }} actions={actions()} /></MemoryRouter>)
    expect(document.querySelectorAll('[data-slot="now-answer-option"]')).toHaveLength(3)
    expect(document.querySelector('[data-slot="option-chips-more"]')).toBeNull()
  })
})
