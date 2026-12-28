import { describe, expect, it } from 'vitest'

import { denseRows, denseWorkspaces, SIDEBAR_DENSE, SUB_ROW_SIZE, subRowSize } from './sidebar-density'

describe('sidebar density (prototype 8fb7ba877)', () => {
  it('turns compact only past the thresholds', () => {
    expect(denseWorkspaces(SIDEBAR_DENSE.workspaces)).toBe(false)
    expect(denseWorkspaces(SIDEBAR_DENSE.workspaces + 1)).toBe(true)
    expect(denseRows(SIDEBAR_DENSE.rows)).toBe(false)
    expect(denseRows(SIDEBAR_DENSE.rows + 1)).toBe(true)
  })

  it('keeps goal rows comfortable targets, a few px apart, even when dense', () => {
    for (const size of Object.values(SUB_ROW_SIZE)) {
      expect(size.height).toBeGreaterThanOrEqual(36)
      expect(size.height).toBeLessThanOrEqual(40)
      expect(size.gap).toBeGreaterThanOrEqual(2)
      expect(size.row).toContain(`min-h-[${size.height}px]`)
    }
    expect(subRowSize(false)).toBe(SUB_ROW_SIZE.roomy)
    expect(subRowSize(true)).toBe(SUB_ROW_SIZE.dense)
  })
})
