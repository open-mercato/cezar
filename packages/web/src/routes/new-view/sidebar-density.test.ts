import { describe, expect, it } from 'vitest'

import { denseRows, denseWorkspaces, SIDEBAR_DENSE, SUB_ROW_SIZE, subRowSize, workspaceDescription, workspaceNeedsCount } from './sidebar-density'

const counts = { closed: undefined, needsYou: undefined, pendingActions: 0, pendingQuestions: 0 }

describe('sidebar density (prototype 8fb7ba877)', () => {
  it('turns compact only past the thresholds', () => {
    expect(denseWorkspaces(SIDEBAR_DENSE.workspaces)).toBe(false)
    expect(denseWorkspaces(SIDEBAR_DENSE.workspaces + 1)).toBe(true)
    expect(denseRows(SIDEBAR_DENSE.rows)).toBe(false)
    expect(denseRows(SIDEBAR_DENSE.rows + 1)).toBe(true)
  })

  it('shows a second line only from the user’s own description, its first non-empty line', () => {
    expect(workspaceDescription({ instructions: '' })).toBeNull()
    expect(workspaceDescription({ instructions: '  \n' })).toBeNull()
    expect(workspaceDescription({ instructions: '\nPersonal notes\nMore' })).toBe('Personal notes')
  })

  it('counts what waits on the user, never for a closed workspace', () => {
    expect(workspaceNeedsCount({ ...counts, pendingActions: 2, pendingQuestions: 1 })).toBe(3)
    expect(workspaceNeedsCount({ ...counts, pendingActions: 2, needsYou: { approvals: 1, questions: 0 } })).toBe(1)
    expect(workspaceNeedsCount({ ...counts, pendingActions: 2, closed: { at: '', reason: 'done' } as never })).toBe(0)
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
