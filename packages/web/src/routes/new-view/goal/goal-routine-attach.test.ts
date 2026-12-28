import { describe, expect, it } from 'vitest'

import type { Routine } from '../routines-source'
import { attachSuggestions, combineCandidates, unlinkedRoutines } from './goal-routine-attach'

const routine = (id: string, title: string, extra: Partial<Routine> & { project?: string; prompt?: string } = {}): Routine => {
  const { project = 'web', prompt = 'Review it', ...rest } = extra
  return {
    id, title, goalId: null, on: true, pausedWithGoal: false, pending: false, when: 'Every day', raw: '', triggerKind: 'schedule',
    source: { kind: 'automation', projectId: project, projectName: project, automationId: id, automationKind: 'schedule' },
    what: { kind: 'task', workflow: 'quick-task', project, prompt, prepareMode: 'script-agent' },
    report: 'every', whenValue: null, runs7d: 0, runs: [], canRunNow: true,
    ...rest,
  }
}

const goal = { id: 'g1', title: 'Self-review pull requests', purpose: 'Every PR I open gets a review first.' }

describe('goal routine attach', () => {
  it('suggests routines in no goal that fit the goal’s words or do what one of its routines does', () => {
    const own = routine('own', 'Nightly sweep', { goalId: 'g1', prepareRun: 'scripts/next-pr.sh' })
    const fitting = routine('fit', 'Self-review open pull requests')
    const sibling = routine('sib', 'Sweep the other repo', { project: 'api', prepareRun: 'scripts/next-pr.sh' })
    const unrelated = routine('no', 'Dependency audit')
    const replaced = routine('old', 'Self-review pull requests', { replacedBy: 'automation:web:new' })
    const all = [own, fitting, sibling, unrelated, replaced]
    expect(unlinkedRoutines(all).map((r) => r.id)).toEqual(['fit', 'sib', 'no'])
    expect(attachSuggestions(all, goal).map((r) => r.id)).toEqual(['fit', 'sib'])
    expect(attachSuggestions(all, goal, new Set(['fit'])).map((r) => r.id)).toEqual(['sib'])
  })

  it('offers Combine for script routines of the goal doing the same work in different projects', () => {
    const web = routine('w', 'Review next ready PR', { goalId: 'g1', prepareRun: 'scripts/next-pr.sh' })
    const api = routine('a', 'Review next ready PR', { goalId: 'g1', project: 'api', prepareRun: 'scripts/next-pr.sh' })
    const sameProject = routine('w2', 'Review next ready PR', { goalId: 'g1', prepareRun: 'scripts/next-pr.sh' })
    const other = routine('x', 'Audit', { goalId: 'g1', project: 'docs', prepareRun: 'scripts/audit.sh' })
    expect(combineCandidates([web, sameProject, api, other]).map((r) => r.id)).toEqual(['w', 'a'])
    expect(combineCandidates([web, other])).toEqual([])
    expect(combineCandidates([web, { ...api, projectIds: ['api', 'docs'] }])).toEqual([])
  })
})
