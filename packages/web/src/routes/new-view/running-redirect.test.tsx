import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, describe, expect, it } from 'vitest'

import { RunningRedirect } from './running-redirect'

function Where() {
  const location = useLocation()
  return <output data-testid="where">{`${location.pathname}${location.search}`}</output>
}

const at = (url: string) => {
  render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route path="/w/running" element={<RunningRedirect />} />
        <Route path="/w/tasks" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  )
  return screen.getByTestId('where').textContent
}

afterEach(cleanup)

describe('RunningRedirect', () => {
  it('sends the old Running page to the Running tab', () => {
    expect(at('/w/running')).toBe('/w/tasks?tab=running')
  })

  it('keeps the Queued switch as the Queued tab', () => {
    expect(at('/w/running?show=queued')).toBe('/w/tasks?tab=queued')
  })
})
