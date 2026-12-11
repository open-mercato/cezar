import { describe, expect, it } from 'vitest'

import { changesCount } from './changes-count'

describe('the Changes tab count', () => {
  const stat = { adds: 3, dels: 1, files: 2 }

  it('is the run\'s diffStat while its worktree is there', () => {
    expect(changesCount({ diffStat: stat }, undefined)).toBe(2)
    expect(changesCount({}, undefined)).toBe(0)
  })

  it('once the worktree is reclaimed, is what the tab can show from the kept branch, else nothing', () => {
    const reclaimed = { diffStat: stat, worktreeReclaimedAt: '2026-11-30T10:00:00.000Z' }
    // The report: a count of 2 over "No changes to show".
    expect(changesCount(reclaimed, 'unavailable')).toBe(0)
    expect(changesCount(reclaimed, undefined)).toBe(0)
    expect(changesCount(reclaimed, { files: 5 })).toBe(5)
  })
})
