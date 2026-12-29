import { afterEach, describe, expect, it } from 'vitest'

import { goalPanelOpen, readGoalPanelChoice, writeGoalPanelChoice } from './goal-page'

afterEach(() => sessionStorage.clear())

describe('a goal’s task list fold', () => {
  it('folds a goal with no tasks by default, and keeps a goal with tasks open on desktop', () => {
    expect(goalPanelOpen(null, false, 0)).toBe(false)
    expect(goalPanelOpen(null, false, 3)).toBe(true)
  })
  it('keeps the phone’s folded default either way', () => {
    expect(goalPanelOpen(null, true, 0)).toBe(false)
    expect(goalPanelOpen(null, true, 3)).toBe(false)
  })
  it('unfolds by itself when the first task arrives, unless the person folded it', () => {
    expect(goalPanelOpen(null, false, 0)).toBe(false)
    expect(goalPanelOpen(null, false, 1)).toBe(true)
    expect(goalPanelOpen(false, false, 1)).toBe(false)
  })
  it('remembers an unfolded empty goal for the session only', () => {
    expect(readGoalPanelChoice('ws', 'g1')).toBeNull()
    writeGoalPanelChoice('ws', 'g1', true)
    expect(readGoalPanelChoice('ws', 'g1')).toBe(true)
    expect(goalPanelOpen(readGoalPanelChoice('ws', 'g1'), false, 0)).toBe(true)
    writeGoalPanelChoice('ws', 'g1', false)
    expect(readGoalPanelChoice('ws', 'g1')).toBeNull()
  })
})
