import { describe, expect, it } from 'vitest'

import { goalNextLine, goalRowTime } from './phone-workspaces'

describe('goalNextLine', () => {
  it('says nothing while no task waits on you', () => {
    expect(goalNextLine({ waitingTaskCount: 0 })).toBeNull()
  })
  it('names your answer, or counts them', () => {
    expect(goalNextLine({ waitingTaskCount: 1 })).toBe('Next: your answer')
    expect(goalNextLine({ waitingTaskCount: 3 })).toBe('Next: 3 answers from you')
  })
})

describe('goalRowTime', () => {
  const now = new Date(2026, 11, 1, 18, 0)
  it('shows the clock for today', () => {
    expect(goalRowTime(new Date(2026, 11, 1, 9, 5).toISOString(), now)).toMatch(/09.05/)
  })
  it('shows a date for an earlier day, and nothing for a bad timestamp', () => {
    expect(goalRowTime(new Date(2026, 10, 28, 9, 5).toISOString(), now)).toMatch(/28/)
    expect(goalRowTime('not a date', now)).toBe('')
  })
})
