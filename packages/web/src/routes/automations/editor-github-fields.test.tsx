import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it } from 'vitest'

import type { AutomationEvent } from '@open-mercato/cezar-api-client'

import { DEFAULT_FILTERS, type DraftFilters } from './editor-draft'
import { EditorGithubFields } from './editor-github-fields'

afterEach(cleanup)

function Harness({
  events: initial = ['issue.opened'],
  filters: initialFilters,
}: {
  events?: AutomationEvent[]
  filters?: Partial<DraftFilters>
}) {
  const [state, setState] = useState<{ events: AutomationEvent[]; intervalSeconds: number; filters: DraftFilters }>({
    events: initial,
    intervalSeconds: 300,
    filters: { ...DEFAULT_FILTERS, ...initialFilters },
  })
  return (
    <>
      <EditorGithubFields {...state} onChange={(patch) => setState((current) => ({ ...current, ...patch }))} />
      <output data-testid="events">{state.events.join(',')}</output>
      <output data-testid="drafts">{state.filters.drafts}</output>
    </>
  )
}

describe('EditorGithubFields', () => {
  it('offers the seven events as a multi-select, kept in contract order', () => {
    render(<Harness />)
    const chips = screen.getAllByRole('button', { pressed: true })
    // The chip reads in plain words; the event id stays its accessible name and its small print.
    expect(chips.map((chip) => chip.getAttribute('aria-label'))).toEqual(['issue.opened'])
    expect(chips[0]?.textContent).toBe('An issue opensissue.opened')
    fireEvent.click(screen.getByRole('button', { name: 'pull_request.opened' }))
    expect(screen.getByTestId('events').textContent).toBe('pull_request.opened,issue.opened')
    fireEvent.click(screen.getByRole('button', { name: 'pull_request.ready_for_review' }))
    expect(screen.getByTestId('events').textContent).toBe('pull_request.opened,pull_request.ready_for_review,issue.opened')
    fireEvent.click(screen.getByRole('button', { name: 'pull_request.ready_for_review' }))
    fireEvent.click(screen.getByRole('button', { name: 'issue.opened' }))
    expect(screen.getByTestId('events').textContent).toBe('pull_request.opened')
    expect(screen.queryByRole('button', { name: 'release.published' })).toBeNull()
  })

  it('counts a non-default draft PR filter as active and opens filters with the selector', () => {
    render(<Harness events={['pull_request.opened', 'pull_request.ready_for_review']} filters={{ drafts: 'exclude' }} />)
    expect(screen.getByText('· 1 set')).not.toBeNull()
    expect(screen.getByLabelText('Draft pull requests').textContent).toContain('Exclude drafts')
    expect(screen.getByTestId('drafts').textContent).toBe('exclude')
  })

  it('shows the poll line from the filters', () => {
    render(<Harness />)
    expect(screen.getByText('while this cockpit is open, looking back 7 days, at most 25 records.')).not.toBeNull()
  })

  it('flags changed labels as required for a label event and opens the filters', () => {
    render(<Harness events={['issue.labeled']} />)
    expect(screen.getByText('· changed labels required')).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Filters/ }))
    const input = screen.getByLabelText('Changed labels (required)')
    expect(input.getAttribute('aria-invalid')).toBe('true')
    fireEvent.change(input, { target: { value: 'bug' } })
    expect(screen.queryByText('· changed labels required')).toBeNull()
    // The limits are IntegerSteppers: a value out of range never commits and says so inline.
    const lookback = screen.getByLabelText('Lookback days (1–90)')
    expect(lookback.getAttribute('role')).toBe('spinbutton')
    expect(document.querySelector('input[type="number"]')).toBeNull()
    fireEvent.change(lookback, { target: { value: '120' } })
    fireEvent.blur(lookback)
    expect(screen.getByText(/Enter a whole number from 1 to 90/)).not.toBeNull()
    expect(screen.getByText('while this cockpit is open, looking back 7 days, at most 25 records.')).not.toBeNull()
    fireEvent.change(lookback, { target: { value: '30' } })
    fireEvent.blur(lookback)
    expect(screen.getByText('while this cockpit is open, looking back 30 days, at most 25 records.')).not.toBeNull()
  })
})
