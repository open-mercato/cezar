import { describe, expect, it } from 'vitest'
import type { RunRecord } from '@open-mercato/cezar-api-client'
import { bulkAcrossProjects, bulkConfirmation, bulkResultMessage, isStoppableRun } from './tasks-bulk-actions'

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
    const runs = [run('a', 'running'), run('b', 'waiting'), run('c')]
    expect(bulkConfirmation('cancel', runs)).toMatchObject({ count: 2, title: 'Stop 2 tasks' })
    expect(bulkConfirmation('archive', runs)).toMatchObject({ count: 3, title: 'Archive 3 tasks' })
    expect(bulkConfirmation('archive', runs).description).toContain('2 tasks running, queued or waiting will be stopped first.')
    expect(bulkConfirmation('delete', [run('c')]).description).toBe('None of them is running, queued or waiting. Each task is removed with its worktree and branch. This cannot be undone.')
  })

  it('treats a review-gated task as not stoppable, like the single Stop', () => {
    expect(isStoppableRun(run('a', 'review'))).toBe(false)
    expect(['running', 'queued', 'waiting'].every((status) => isStoppableRun(run('x', status as RunRecord['status'])))).toBe(true)
    expect(bulkConfirmation('cancel', [run('a', 'review'), run('b', 'running')])).toMatchObject({
      count: 1, title: 'Stop 1 task', description: expect.stringContaining('1 task not running will be skipped.'),
    })
  })
})

describe('bulkAcrossProjects', () => {
  it('sends one call per project and reports a failed project per task', async () => {
    const calls: [string, string[], string | undefined][] = []
    const send = async (action: string, ids: string[], projectId?: string) => {
      calls.push([action, ids, projectId])
      if (projectId === 'down') throw new Error('offline')
      return { results: ids.map((id) => ({ id, status: 'ok' as const })) }
    }
    const runs = [{ ...run('a'), projectId: 'web' }, { ...run('b'), projectId: 'down' }, { ...run('c'), projectId: 'web' }, run('d')]
    const response = await bulkAcrossProjects('archive', runs, send)
    expect(calls).toEqual([['archive', ['a', 'c'], 'web'], ['archive', ['b'], 'down'], ['archive', ['d'], undefined]])
    expect(response.results).toEqual([
      { id: 'a', status: 'ok' }, { id: 'c', status: 'ok' },
      { id: 'b', status: 'error', reason: 'offline' },
      { id: 'd', status: 'ok' },
    ])
  })
})

describe('a gateway timeout on the bulk call', () => {
  it('reports one unconfirmed line instead of "0 deleted, N failed: 504"', async () => {
    const { ApiError } = await import('@/api/client')
    const runs = [run('a'), run('b'), run('c')]
    const response = await bulkAcrossProjects('delete', runs, async () => { throw new ApiError(504, '504 Gateway Timeout') })
    const { message, failed } = bulkResultMessage('delete', response, runs)
    expect(failed).toBe(true)
    expect(message).toBe('Deleted 0 tasks, 3 not confirmed: the connection timed out before cezar answered, so some of them may still have been done; the list is refreshing.')
    expect(message).not.toContain('504')
  })
})
