import { describe, expect, it } from 'vitest'

import { managerFixture } from '@/routes/manager/manager-fixtures'
import { DEFAULT_SIDEBAR_WIDTH } from '@/lib/sidebar-width'

import { NEW_VIEW_SIDEBAR_WIDTH, newViewSidebarWidth } from './new-view-shell'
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

describe('newViewSidebarWidth', () => {
  it('shows the prototype 268px column for the shared default and keeps a dragged width', () => {
    expect(newViewSidebarWidth(DEFAULT_SIDEBAR_WIDTH)).toBe(NEW_VIEW_SIDEBAR_WIDTH)
    expect(NEW_VIEW_SIDEBAR_WIDTH).toBe(268)
    expect(newViewSidebarWidth(320)).toBe(320)
  })
})
