import { afterEach, describe, expect, it, vi } from 'vitest'

import { goalIdOf, goalPath, isNewViewPathname, rememberedWorkspace, rememberWorkspace, workspaceIdOf, workspacePath } from './paths'

afterEach(() => {
  localStorage.clear()
  vi.restoreAllMocks()
})

describe('isNewViewPathname', () => {
  it.each(['/w', '/w/', '/w/now', '/ws', '/ws/m1', '/ws/m1/goals/g1'])('matches %s', (pathname) => {
    expect(isNewViewPathname(pathname)).toBe(true)
  })

  it.each(['/', '/wx', '/workspace', '/wsx/m1', '/p/w', '/manager', '/settings/global'])('leaves %s to Classic', (pathname) => {
    expect(isNewViewPathname(pathname)).toBe(false)
  })
})

describe('workspaceIdOf / goalIdOf', () => {
  it('round-trips ids through the path builders, encoding included', () => {
    const path = goalPath('a b/c', 'g?1')
    expect(path).toBe('/ws/a%20b%2Fc/goals/g%3F1')
    expect(workspaceIdOf(path)).toBe('a b/c')
    expect(goalIdOf(path)).toBe('g?1')
    expect(workspaceIdOf(workspacePath('m1'))).toBe('m1')
  })

  it('is null off a workspace, and for a malformed escape', () => {
    expect(workspaceIdOf('/w/now')).toBeNull()
    expect(workspaceIdOf('/ws')).toBeNull()
    expect(workspaceIdOf('/ws/%E0%A4%A')).toBeNull()
    expect(goalIdOf('/ws/m1/goals/%E0%A4%A')).toBeNull()
  })

  it('never reads the new-goal page as a goal', () => {
    expect(goalIdOf('/ws/m1/goals/new')).toBeNull()
    expect(goalIdOf('/ws/m1/routines')).toBeNull()
    expect(goalIdOf('/ws/m1/goals/g1/anything')).toBe('g1')
  })
})

describe('the remembered workspace', () => {
  it('round-trips through localStorage', () => {
    expect(rememberedWorkspace()).toBeNull()
    rememberWorkspace('m1')
    expect(rememberedWorkspace()).toBe('m1')
  })

  it('degrades to null when storage throws', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('private mode')
    })
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('private mode')
    })
    expect(() => rememberWorkspace('m1')).not.toThrow()
    expect(rememberedWorkspace()).toBeNull()
  })
})
