import { beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ getGoalDetail: vi.fn(), pauseGoal: vi.fn(), resumeGoal: vi.fn() }))
vi.mock('@/api/goals', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/api/goals')>()), ...api }))

import { undoGoalDone } from './goal-data'

describe('undoGoalDone', () => {
  beforeEach(() => { for (const fn of Object.values(api)) fn.mockReset() })

  it('reopens a still-done goal, resuming routines only when the archive paused some', async () => {
    api.getGoalDetail.mockResolvedValue({ goal: { status: 'done' } })
    await undoGoalDone('w1', 'g1', { status: 'active', resumeRoutines: true })
    expect(api.resumeGoal).toHaveBeenLastCalledWith('w1', 'g1', { resumeRoutines: true })
    await undoGoalDone('w1', 'g1', { status: 'active', resumeRoutines: false })
    expect(api.resumeGoal).toHaveBeenLastCalledWith('w1', 'g1', {})
    await undoGoalDone('w1', 'g1', { status: 'paused', resumeRoutines: false })
    expect(api.pauseGoal).toHaveBeenCalledWith('w1', 'g1')
  })

  it('leaves a goal reopened elsewhere as it is', async () => {
    api.getGoalDetail.mockResolvedValue({ goal: { status: 'active' } })
    await expect(undoGoalDone('w1', 'g1', { status: 'paused', resumeRoutines: false })).rejects.toThrow(/changed since it was archived/)
    expect(api.pauseGoal).not.toHaveBeenCalled()
    expect(api.resumeGoal).not.toHaveBeenCalled()
  })
})
