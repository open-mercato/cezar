import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { DONT_POST_ANSWER } from './dont-post-answer'
import { AskPrEnded } from './ask-pr-ended'

const questions = [{ header: 'Review' }]

afterEach(cleanup)

describe('AskPrEnded', () => {
  it.each([['merged', 'PR merged'], ['closed', 'PR closed']] as const)('shows "%s" with a Discard that sends the no-post answer', (state, label) => {
    const onDecline = vi.fn()
    const { container } = render(<AskPrEnded prEnded={{ state }} questions={questions} onDecline={onDecline} />)
    const row = container.querySelector('[data-slot="ask-pr-ended"]')
    expect(row?.textContent).toContain(label)
    fireEvent.click(container.querySelector('[data-slot="ask-pr-ended-discard"]')!)
    expect(onDecline).toHaveBeenCalledExactlyOnceWith(`Review: ${DONT_POST_ANSWER}`)
  })

  it('renders nothing for an open PR and stays inert while a send is pending', () => {
    const onDecline = vi.fn()
    const { container, rerender } = render(<AskPrEnded prEnded={undefined} questions={questions} onDecline={onDecline} />)
    expect(container.querySelector('[data-slot="ask-pr-ended"]')).toBeNull()
    rerender(<AskPrEnded prEnded={{ state: 'merged' }} questions={questions} disabled onDecline={onDecline} />)
    fireEvent.click(container.querySelector('[data-slot="ask-pr-ended-discard"]')!)
    expect(onDecline).not.toHaveBeenCalled()
  })
})
