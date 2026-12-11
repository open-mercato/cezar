import { describe, expect, it } from 'vitest'

import { gitActionPolicy, type GitActionState } from '@/lib/git-actions'

import { headerGitStep } from './header-git-step'

const base: GitActionState = {
  status: 'review',
  hasWorktree: true,
  branch: 'cez/abc',
  uncommitted: 0,
  unpushed: 0,
  behind: 0,
  ahead: 3,
  remote: 'git@github.com:acme/demo.git',
  forge: { kind: 'github', available: true },
}

const step = (patch: Partial<GitActionState>) => {
  const state = { ...base, ...patch }
  return headerGitStep(state.status, gitActionPolicy(state), state)
}
const label = (patch: Partial<GitActionState>) => step(patch).action?.label ?? null
const ways = (patch: Partial<GitActionState>) => step(patch).action?.alternatives?.map((way) => way.label)

describe('headerGitStep (spec 2026-12-11-chat-first-task-view § 1)', () => {
  it('names the next step: Commit and push → Push and create PR → Create PR', () => {
    expect(label({ uncommitted: 4, unpushed: null })).toBe('Commit and push')
    expect(label({ uncommitted: 0, unpushed: 3 })).toBe('Push and create PR')
    expect(label({ uncommitted: 0, unpushed: null })).toBe('Push and create PR')
    expect(label({ uncommitted: 0, unpushed: 0 })).toBe('Create PR')
    expect(step({ unpushed: 3 }).combined).toBe(true)
    expect(step({ unpushed: 3 }).action?.id).toBe('create-pr')
  })

  it('shows nothing while the task is running or queued', () => {
    expect(step({ status: 'running', uncommitted: 4 })).toEqual({ action: null, combined: false })
    expect(step({ status: 'queued', uncommitted: 4 })).toEqual({ action: null, combined: false })
  })

  it('puts the toolbar’s other ways under ▾, never the step itself', () => {
    expect(ways({ uncommitted: 4 })).toEqual(['Commit', 'Create draft PR', 'Create PR'])
    expect(ways({ unpushed: 3 })).toEqual(['Commit', 'Commit and push', 'Create draft PR'])
    expect(ways({})).toEqual(['Commit', 'Commit and push', 'Create draft PR'])
    // The policy's own extra (Update branch while behind) still rides along.
    expect(ways({ behind: 2 })).toContain('Update branch')
  })

  it('with a PR: the policy’s step as it is — Push only for unpushed commits, nothing when published', () => {
    const pr = 'https://github.com/acme/demo/pull/7'
    expect(label({ prUrl: pr, unpushed: 2 })).toBe('Push update')
    expect(label({ prUrl: pr })).toBeNull()
    expect(label({ prUrl: pr, uncommitted: 1 })).toBe('Commit and push')
    expect(ways({ prUrl: pr, uncommitted: 1 })).toEqual(['Commit'])
  })

  it('keeps a closed step closed, with the policy’s reason', () => {
    const blocked = step({ forge: { kind: 'github', available: false, reason: 'offline' } }).action
    expect(blocked?.enabled).toBe(false)
    expect(blocked?.reason).toMatch(/offline/)
  })
})
