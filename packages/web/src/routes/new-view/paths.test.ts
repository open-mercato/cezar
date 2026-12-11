import { afterEach, describe, expect, it, vi } from 'vitest'

import { backLabel, goalIdOf, goalPath, goalSettingsPath, isNewViewPathname, newWorkflowPath, rememberedWorkspace, rememberWorkspace, runWorkflowChipTarget, standaloneWorkflowPath, standaloneWorkflowWorkspace, workflowPath, workspaceIdOf, workspacePath } from './paths'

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

describe('workflow URLs', () => {
  it('encodes the name and carries the project', () => {
    expect(workflowPath('m 1', 'a/b')).toBe('/ws/m%201/workflows/a%2Fb')
    expect(workflowPath('m1', 'review', 'p 1')).toBe('/ws/m1/workflows/review?project=p%201')
    expect(newWorkflowPath('m1')).toBe('/ws/m1/workflows/new')
    expect(newWorkflowPath('m1', { projectId: 'p1', copyFrom: 'quick-task' })).toBe('/ws/m1/workflows/new?project=p1&copy=quick-task')
    expect(standaloneWorkflowPath('review', 'p1')).toBe('/w/workflows/review?project=p1')
    expect(goalSettingsPath('m1', 'g1')).toBe('/ws/m1/goals/g1/settings')
  })
})

describe('runWorkflowChipTarget', () => {
  it('opens Classic’s own project-scoped page outside the new view', () => {
    expect(runWorkflowChipTarget('review', { newView: false, projectId: 'p1' })).toEqual({ to: '/workflows/review', scoped: true })
  })

  it('opens the standalone page in the new view, with the project', () => {
    expect(runWorkflowChipTarget('review', { newView: true, projectId: 'p1' })).toEqual({ to: '/w/workflows/review?project=p1', scoped: false })
  })

  it('has no target for an inline chain or a missing workflow', () => {
    expect(runWorkflowChipTarget('(planned)', { newView: false })).toBeNull()
    expect(runWorkflowChipTarget(undefined, { newView: true })).toBeNull()
  })
})

describe('standaloneWorkflowWorkspace', () => {
  const a = { id: 'a', projects: ['p1'] as string[] | 'all' }
  const b = { id: 'b', projects: ['p2'] as string[] | 'all' }
  const all = { id: 'all', projects: 'all' as const }

  it('borrows the remembered workspace, else the first', () => {
    expect(standaloneWorkflowWorkspace([a, b], 'b', null)).toBe(b)
    expect(standaloneWorkflowWorkspace([a, b], 'gone', null)).toBe(a)
    expect(standaloneWorkflowWorkspace([], null, null)).toBeNull()
  })

  it('only borrows a workspace that includes the named project', () => {
    expect(standaloneWorkflowWorkspace([a, b], 'a', 'p2')).toBe(b)
    expect(standaloneWorkflowWorkspace([a, all], 'a', 'p9')).toBe(all)
    expect(standaloneWorkflowWorkspace([a, b], 'a', 'p9')).toBeNull()
  })
})

describe('backLabel', () => {
  it.each([
    ['/ws/m1/chat', 'Back to the workspace'],
    ['/ws/m1/chat#decision-x', 'Back to the workspace'],
    ['/ws/m1', 'Back to the workspace'],
    ['/ws/m1/goals/g1', 'Back to the goal’s chat'],
    ['/ws/m1/routines', 'Back to Routines'],
    ['/ws/m1/done', 'Back to Done goals'],
    ['/w/tasks', 'Back to Tasks'],
    ['/w/now?ws=m1', 'Back to Now'],
    ['/ws/m1/settings', 'Back'],
    ['/ws/m1/chat/extra', 'Back'],
  ])('%s reads %s', (from, label) => {
    expect(backLabel(from)).toBe(label)
  })
})
