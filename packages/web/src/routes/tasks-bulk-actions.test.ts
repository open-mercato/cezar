import { describe, expect, it } from 'vitest'
import type { RunRecord } from '@open-mercato/cezar-api-client'
import { bulkConfirmation, bulkResultMessage } from './tasks-bulk-actions'

const run = (id: string, status: RunRecord['status'] = 'done'): RunRecord => ({
  id, title: `Task ${id}`, task: id, workflow: 'default', status, archived: false,
  createdAt: '2026-12-01T00:00:00.000Z', tokensUsed: 0, steps: [],
})

describe('bulk action copy', () => {
  it('reports partial failures with each task title and reason', () => {
    const runs = [run('a'), run('b'), run('c')]
    expect(bulkResultMessage('delete', { results: [
      { id: 'a', status: 'ok' },
      { id: 'b', status: 'skipped', reason: 'not found' },
      { id: 'c', status: 'error', reason: 'worktree in use' },
    ] }, runs)).toEqual({ message: 'Deleted 1 task, 1 skipped, 1 failed: Task c: worktree in use.', failed: true })
    expect(bulkResultMessage('cancel', { results: [{ id: 'a', status: 'ok' }, { id: 'b', status: 'ok' }] }, runs))
      .toEqual({ message: 'Stopped 2 tasks.', failed: false })
  })

  it('counts only stoppable tasks for Stop, and the whole selection for Archive and Delete', () => {
    const runs = [run('a', 'running'), run('b', 'review'), run('c')]
    expect(bulkConfirmation('cancel', runs)).toMatchObject({ count: 2, title: 'Stop 2 tasks' })
    expect(bulkConfirmation('archive', runs)).toMatchObject({ count: 3, title: 'Archive 3 tasks' })
    expect(bulkConfirmation('delete', [run('c')]).description).toBe('None of them is running or queued. Each task is removed with its worktree and branch. This cannot be undone.')
  })
})
