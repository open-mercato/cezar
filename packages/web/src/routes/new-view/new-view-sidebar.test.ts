import { describe, expect, it } from 'vitest'

import { managerFixture } from '@/routes/manager/manager-fixtures'

import { orderWorkspaces } from './new-view-sidebar'

describe('orderWorkspaces', () => {
  it('keeps creation order, inactive workspaces last, without mutating its input', () => {
    const input = [
      managerFixture({ id: 'late', createdAt: '2026-11-03T00:00:00.000Z' }),
      managerFixture({ id: 'off', createdAt: '2026-11-01T00:00:00.000Z', inactive: { since: '2026-11-04T00:00:00.000Z' } }),
      managerFixture({ id: 'early', createdAt: '2026-11-02T00:00:00.000Z' }),
    ]
    expect(orderWorkspaces(input).map((workspace) => workspace.id)).toEqual(['early', 'late', 'off'])
    expect(input.map((workspace) => workspace.id)).toEqual(['late', 'off', 'early'])
  })
})
