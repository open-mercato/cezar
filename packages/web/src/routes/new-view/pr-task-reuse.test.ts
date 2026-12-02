import type { RunIndexEntry } from '@open-mercato/cezar-api-client'
import { describe, expect, it } from 'vitest'

import { classifyNewViewPrTask, findExistingPrRun } from './pr-task-reuse'

function run(overrides: Partial<RunIndexEntry> & { id: string }): RunIndexEntry {
  return {
    projectId: 'cezar',
    title: 'Task',
    workflow: 'quick-task',
    status: 'done',
    archived: false,
    createdAt: '2026-12-01T10:00:00.000Z',
    lastActivityAt: '2026-12-01T10:00:00.000Z',
    ...overrides,
  }
}

describe('pr-task-reuse', () => {
  it('classifies review vs fix PR requests', () => {
    expect(classifyNewViewPrTask('review-pr', 'Review PR #2463')).toEqual({ kind: 'review', prNumber: 2463 })
    expect(classifyNewViewPrTask('quick-task', 'Re-review PR #2463 at c07881ab8')).toEqual({ kind: 'review', prNumber: 2463 })
    expect(classifyNewViewPrTask('quick-task', 'Fix review findings on PR #2463')).toEqual({ kind: 'fix', prNumber: 2463 })
    expect(classifyNewViewPrTask('quick-task', 'Build the search index')).toBeUndefined()
  })

  it('finds the newest non-failed matching review or fix run for the PR', () => {
    const runs: RunIndexEntry[] = [
      run({ id: 'rev-old', title: 'Review PR #2463', workflow: 'review-pr', lastActivityAt: '2026-12-01T09:00:00.000Z' }),
      run({ id: 'rev-new', title: 'Review PR #2463', workflow: 'review-pr', lastActivityAt: '2026-12-01T12:00:00.000Z' }),
      run({ id: 'rev-failed', title: 'Review PR #2463', workflow: 'review-pr', status: 'failed', lastActivityAt: '2026-12-01T13:00:00.000Z' }),
      run({ id: 'fix-1', title: 'Implement limit fallback', workflow: 'quick-task', prNumber: 2463, lastActivityAt: '2026-12-01T11:00:00.000Z' }),
    ]
    expect(findExistingPrRun(runs, 'cezar', 2463, 'review')?.id).toBe('rev-new')
    expect(findExistingPrRun(runs, 'cezar', 2463, 'fix')?.id).toBe('fix-1')
    expect(findExistingPrRun(runs, 'cezar', 9999, 'review')).toBeUndefined()
  })
})
