import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it } from 'vitest'

import type { ManagerSummary } from '@open-mercato/cezar-api-client'

import { managerFixture } from './manager-fixtures'
import { WatchingPanel } from './manager-watching'

afterEach(cleanup)

const FOLLOWED = { waitingForHuman: 0, monitoring: 0, queued: 0, running: 0, unknown: 0 }

function show(manager: ManagerSummary) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <WatchingPanel id="w" manager={manager} messages={[]} loadedAll onPatch={() => {}} onAddJob={() => {}} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  const text = (slot: string) => document.querySelector(`[data-slot="${slot}"]`)?.textContent
  return { reason: text('manager-idle-reason'), next: text('manager-idle-next'), section: document.querySelector('[data-slot="manager-watching-idle"]') }
}

describe('Watching panel idle status (#3026)', () => {
  it('shows the reason, the next evaluation and the blocked counts', () => {
    const soon = new Date(Date.now() + 12 * 60_000 + 5_000).toISOString()
    const { reason, next, section } = show(managerFixture({
      idleStatus: { reason: 'waiting-for-you', also: ['monitoring'], nextWake: { at: soon, source: 'job' }, followed: { ...FOLLOWED, waitingForHuman: 2, monitoring: 1 } },
    }))
    expect(reason).toBe('Waiting for you')
    expect(next).toBe('job in 13 min')
    expect(section?.textContent).toContain('Waiting for a human2')
    expect(section?.textContent).toContain('Monitoring an external event1')
    expect(section?.textContent).toContain('Also')
  })

  it('says event-driven and unknown explicitly', () => {
    expect(show(managerFixture({ idleStatus: { reason: 'event-driven', nextWake: { source: 'event-driven' }, followed: FOLLOWED } })).next).toBe('Event-driven, no set time')
    cleanup()
    const unknown = show(managerFixture({ idleStatus: { reason: 'unknown', nextWake: { source: 'unknown' }, followed: { ...FOLLOWED, unknown: 1 } } }))
    expect([unknown.reason, unknown.next]).toEqual(['Unknown', 'Unknown'])
  })

  it('shows no status section for a manager that is not idle', () => {
    expect(show(managerFixture({ status: 'working' })).section).toBeNull()
  })
})
