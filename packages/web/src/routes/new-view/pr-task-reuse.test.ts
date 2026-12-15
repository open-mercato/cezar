import type { RunIndexEntry } from '@open-mercato/cezar-api-client'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const send = vi.hoisted(() => vi.fn())
const cont = vi.hoisted(() => vi.fn())
const create = vi.hoisted(() => vi.fn())
vi.mock('@/api/client', () => {
  class ApiError extends Error {
    status: number
    constructor(status: number, message: string) {
      super(message)
      this.status = status
    }
  }
  return { ApiError, sendProjectRunMessage: send, continueProjectRun: cont, createProjectRun: create }
})

import { ApiError } from '@/api/client'
import { classifyNewViewPrTask, continueExistingPrRun, continueFromReviewReport, findExistingPrRun } from './pr-task-reuse'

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
  beforeEach(() => {
    send.mockReset()
    cont.mockReset()
    create.mockReset()
  })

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

  it('continues the same runId: message, then continue on 409, never create', async () => {
    send.mockResolvedValueOnce(undefined)
    await continueExistingPrRun('alpha', 'r1', 'Re-review this PR at the current head.')
    expect(send).toHaveBeenCalledWith('alpha', 'r1', { text: 'Re-review this PR at the current head.' })
    expect(cont).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()

    send.mockRejectedValueOnce(new ApiError(409, 'session closed'))
    cont.mockResolvedValueOnce(undefined)
    await continueExistingPrRun('alpha', 'r1', 'again')
    expect(cont).toHaveBeenCalledWith('alpha', 'r1', { text: 'again' })
    expect(create).not.toHaveBeenCalled()
  })

  it('continues from a preview report without creating', async () => {
    send.mockResolvedValueOnce(undefined)
    await continueFromReviewReport({ kind: 'review', report: 'alpha/r1' }, 're-review')
    expect(send).toHaveBeenCalledWith('alpha', 'r1', { text: 're-review' })
    expect(create).not.toHaveBeenCalled()
  })
})
