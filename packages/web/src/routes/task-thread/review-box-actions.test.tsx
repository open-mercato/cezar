import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'

import { ReviewBoxContext } from './review-box'
import { BoxPublishActions } from './review-box-actions'

afterEach(cleanup)

const renderActions = (props: Partial<ComponentProps<typeof BoxPublishActions>> = {}) => render(
  <MemoryRouter>
    <ReviewBoxContext.Provider value={{ phone: false, title: 'Post the widget review?' }}>
      <BoxPublishActions preview={{ kind: 'review', report: 'sample/widget-review', prUrl: 'https://github.com/example/widgets/pull/42', items: [] }} older={false}
        state="request-changes" onState={vi.fn()} keptCount={2} body={false} threadCount={0} disabled={false} posting={false} publicationPaused={false} onPost={vi.fn()} onDecline={vi.fn()} {...props} />
    </ReviewBoxContext.Provider>
  </MemoryRouter>,
)

it.each([[false, 1], [true, 0]])('older version %s offers Review on diff %i times', (older, count) => {
  renderActions({ older })
  fireEvent.click(screen.getByRole('button', { name: 'More actions' }))
  expect(screen.queryAllByRole('link', { name: 'Review on diff' })).toHaveLength(count)
  expect(screen.getByRole('link', { name: 'PR diff' })).toBeTruthy()
})

it('starts the post button’s name with the text it shows when some comments are obsolete', () => {
  renderActions({ onReviseStale: vi.fn() })
  expect(screen.getByRole('button', { name: 'Post the others: Request changes with 2 comments' }).textContent).toMatch(/^Post the others/)
})
