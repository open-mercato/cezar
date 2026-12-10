import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { ReviewDraftLocation, ReviewDraftText } from './review-draft-presentation'

afterEach(cleanup)

describe('ReviewDraftText', () => {
  it('renders separate paragraphs, inline code and the caller’s slot and styling', () => {
    const text = 'The first paragraph uses `pendingCount`.\n\nThe second paragraph explains why.'
    const { container } = render(<ReviewDraftText text={text} slot="ask-preview-text" className="line-through" />)

    const draft = container.querySelector('[data-slot="ask-preview-text"]')!
    const paragraphs = draft.querySelectorAll('p')
    expect(Array.from(paragraphs, (paragraph) => paragraph.textContent)).toEqual([
      'The first paragraph uses pendingCount.',
      'The second paragraph explains why.',
    ])
    expect(paragraphs[0]?.querySelector('code')?.textContent).toBe('pendingCount')
    expect(draft.classList.contains('line-through')).toBe(true)
  })

  it('uses the transcript link safety dialog', () => {
    render(<ReviewDraftText text="[Design notes](https://example.com/notes)" slot="ask-preview-summary" />)

    const link = screen.getByRole('link', { name: 'Design notes' })
    expect(link.getAttribute('href')).toBe('https://example.com/notes')
    fireEvent.click(link)
    expect(screen.getByRole('alertdialog', { name: 'Open this link?' })).toBeTruthy()
  })
})

describe('ReviewDraftLocation', () => {
  const where = 'src/features/checkout/fixtures/FixtureCheckout.ts:39'

  it('clips the directories in the middle, keeps the file name whole and the full checkbox description', () => {
    render(
      <>
        <label><input type="checkbox" aria-describedby="draft-path" />Post</label>
        <ReviewDraftLocation id="draft-path" where={where} />
      </>,
    )

    const path = screen.getByRole('button', { name: where })
    expect(path.title).toBe(where)
    expect(path.textContent).toBe(where)
    expect(path.dataset.truncate).toBe('middle')
    const head = path.querySelector('[data-slot="ask-preview-where-head"]')!
    expect(head.textContent).toBe('src/features/checkout/fixtures/')
    expect(head.classList.contains('truncate')).toBe(true)
    const tail = path.querySelector('[data-slot="ask-preview-where-tail"]')!
    expect(tail.textContent).toBe('FixtureCheckout.ts:39')
    expect(tail.classList.contains('truncate')).toBe(true)
    expect(tail.classList.contains('[direction:rtl]')).toBe(true)
    expect(tail.querySelector('bdi')?.dir).toBe('ltr')
    expect(screen.getByRole('checkbox', { name: 'Post', description: where })).toBeTruthy()
  })

  it('reveals the full path in a selectable disclosure when tapped', () => {
    render(<ReviewDraftLocation id="draft-path" where={where} />)

    const path = screen.getByRole('button', { name: where })
    expect(path.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(path)

    const disclosure = screen.getByRole('dialog', { name: 'Full file path' })
    expect(path.getAttribute('aria-expanded')).toBe('true')
    expect(within(disclosure).getByText(where).classList.contains('select-text')).toBe(true)
  })
})
