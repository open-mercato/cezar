import { describe, expect, it } from 'vitest'

import type { ProjectListEntry } from '@open-mercato/cezar-api-client'

import { resolveWorkspaceProjects, workflowCapabilityChips, workflowItemKey } from './use-workspace-workflows'

const project = (id: string, status = 'ok') => ({ id, name: id, status }) as unknown as ProjectListEntry

describe('workflowCapabilityChips', () => {
  it('says Read only when a workflow can do nothing outside the worktree', () => {
    expect(workflowCapabilityChips({ push: false, openPr: false, postToGithub: false }).map((c) => c.id)).toEqual(['readonly'])
  })

  it('lists each capability, posting on GitHub as the warning', () => {
    const chips = workflowCapabilityChips({ push: true, openPr: true, postToGithub: true })
    expect(chips.map((c) => c.id)).toEqual(['push', 'openPr', 'postToGithub'])
    expect(chips.filter((c) => c.tone === 'warn').map((c) => c.id)).toEqual(['postToGithub'])
  })
})

describe('resolveWorkspaceProjects', () => {
  const registry = [project('a'), project('b'), project('gone', 'missing')]

  it('expands all to every usable project', () => {
    expect(resolveWorkspaceProjects({ projects: 'all' }, registry).map((p) => p.id)).toEqual(['a', 'b'])
  })

  it('keeps the workspace’s order and drops unknown or missing ids', () => {
    expect(resolveWorkspaceProjects({ projects: ['b', 'x', 'gone', 'a'] }, registry).map((p) => p.id)).toEqual(['b', 'a'])
  })
})

describe('workflowItemKey', () => {
  it('tells a project file from the built-in of the same name', () => {
    const workflow = { name: 'review' } as never
    expect(workflowItemKey({ workflow, projectId: undefined })).not.toBe(workflowItemKey({ workflow, projectId: 'p1' }))
  })
})
