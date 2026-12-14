import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ counts: undefined as Record<string, number> | undefined }))
vi.mock('@/api/queries', async (original) => ({
  ...(await original<typeof import('@/api/queries')>()),
  useRunsIndexCounts: () => ({ data: mocks.counts }),
}))

import { AllTasksNavRow } from './new-view-sidebar'

afterEach(() => {
  cleanup()
  mocks.counts = undefined
})

const draw = (current = false) => render(<MemoryRouter><AllTasksNavRow current={current} /></MemoryRouter>)

describe('AllTasksNavRow', () => {
  it('links to All tasks with the running and waiting counts', () => {
    mocks.counts = { all: 9, needs: 2, running: 3, queued: 0, failed: 1, code: 4 }
    draw(true)
    const link = screen.getByRole('link', { name: 'All tasks, 3 running, 2 need you' })
    expect(link.getAttribute('href')).toBe('/w/tasks')
    expect(link.getAttribute('aria-current')).toBe('page')
  })

  it('is a plain All tasks link before the counts arrive', () => {
    draw()
    expect(screen.getByRole('link', { name: 'All tasks' }).getAttribute('aria-current')).toBeNull()
  })
})
