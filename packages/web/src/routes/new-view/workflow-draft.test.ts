import { describe, expect, it } from 'vitest'

import type { WorkflowCatalogEntry, WorkflowStepDef } from '@open-mercato/cezar-api-client'

import type { WorkspaceWorkflowItem } from './use-workspace-workflows'
import { draftStepId, draftToStep, findWorkflowItem, READ_ONLY_TOOLS, slugify, stepToDraft, workflowEditAction } from './workflow-draft'

const roundTrip = (step: WorkflowStepDef, tools: 'keep' | 'readonly' | 'standard' = 'keep', readOnly = false) =>
  draftToStep(stepToDraft(step, 0), 0, tools, readOnly)

describe('the workflow editor round trip', () => {
  it('keeps every agent-step field the editor does not show', () => {
    const step: WorkflowStepDef = {
      id: 'implement',
      name: 'Implement',
      prompt: '{{task}}',
      model: 'opus',
      reasoningEffort: 'high',
      runner: 'codex',
      allowedTools: ['Read', 'Edit', 'Bash(git diff)'],
      bashAllowlist: ['git diff'],
      onFail: { retry: 'plan', max: 3 },
    }
    expect(roundTrip(step)).toEqual(step)
  })

  it('keeps a check step’s secrets and retry bounds', () => {
    const step: WorkflowStepDef = {
      id: 'tests',
      name: 'Tests',
      command: 'npm test',
      onFail: { retry: 'implement', max: 4, retryOn: [1] },
      secrets: ['NPM_TOKEN'],
    }
    expect(roundTrip(step)).toEqual(step)
  })

  it('applies the edits on top of what it keeps', () => {
    const draft = { ...stepToDraft({ id: 'tests', command: 'npm test', onFail: { retry: 'a', max: 4 } }, 0), command: ' npm run test:unit ', retry: 'b' }
    expect(draftToStep(draft, 0, 'keep', false)).toEqual({ id: 'tests', command: 'npm run test:unit', onFail: { retry: 'b', max: 4 } })
    expect(draftToStep({ ...draft, retry: '' }, 0, 'keep', false)).not.toHaveProperty('onFail')
  })

  it('drops the old kind’s fields when a step switches kind', () => {
    const draft = { ...stepToDraft({ id: 'tests', command: 'npm test', secrets: ['X'] }, 0), kind: 'agent' as const, prompt: 'look' }
    expect(draftToStep(draft, 0, 'keep', false)).toEqual({ id: 'tests', prompt: 'look' })
  })

  it('never widens a step’s tool limits unless the user picks Standard', () => {
    const limited: WorkflowStepDef = { id: 'a', prompt: 'p', allowedTools: ['Read', 'Bash(npm test)'] }
    expect(roundTrip(limited, 'keep', false).allowedTools).toEqual(['Read', 'Bash(npm test)'])
    expect(roundTrip(limited, 'readonly', true).allowedTools).toEqual(READ_ONLY_TOOLS)
    expect(roundTrip(limited, 'standard', false)).not.toHaveProperty('allowedTools')
  })

  it('gives a new step of a read-only workflow the read tools', () => {
    const fresh = { id: 'look', kind: 'agent' as const, name: 'Look', prompt: 'p', skill: '', command: '', retry: '' }
    expect(draftToStep(fresh, 0, 'keep', true).allowedTools).toEqual(READ_ONLY_TOOLS)
    expect(draftToStep(fresh, 0, 'keep', false)).not.toHaveProperty('allowedTools')
  })

  it('keeps a hand-written id verbatim, so later retries still name it', () => {
    const steps: WorkflowStepDef[] = [
      { id: 'implement_fix', prompt: '{{task}}' },
      { id: 'Run Tests', command: 'npm test', onFail: { retry: 'implement_fix', max: 2 } },
    ]
    expect(steps.map((step, i) => draftToStep(stepToDraft(step, i), i, 'keep', false))).toEqual(steps)
    expect(draftStepId(stepToDraft(steps[0]!, 0), 0)).toBe('implement_fix')
  })

  it('never invents a name for a step saved without one', () => {
    expect(stepToDraft({ id: 'a', prompt: 'p' }, 0).name).toBe('')
    expect(roundTrip({ id: 'a', prompt: 'p' })).toEqual({ id: 'a', prompt: 'p' })
  })

  it('names steps by slug, falling back to the position', () => {
    expect(slugify('  Run the Tests! ')).toBe('run-the-tests')
    expect(draftStepId({ id: '', name: 'Run the tests' }, 2)).toBe('run-the-tests')
    expect(draftStepId({ id: '', name: '!!!' }, 2)).toBe('step-3')
  })
})

const entry = (name: string) => ({ name, steps: [], capabilities: { push: false, openPr: false, postToGithub: false } }) as unknown as WorkflowCatalogEntry
const item = (name: string, projectId?: string): WorkspaceWorkflowItem => ({ workflow: entry(name), projectId, projectName: projectId })

describe('findWorkflowItem', () => {
  const items = [item('review'), item('review', 'p1'), item('ship', 'p2')]

  it('prefers the named project’s file, then the built-in', () => {
    expect(findWorkflowItem(items, 'review', 'p1')).toBe(items[1])
    expect(findWorkflowItem(items, 'review', 'p2')).toBe(items[0])
  })

  it('never answers with another project’s file of that name', () => {
    expect(findWorkflowItem(items, 'ship', 'p1')).toBeUndefined()
  })

  it('takes the first match without a project', () => {
    expect(findWorkflowItem(items, 'ship', undefined)).toBe(items[2])
  })
})

describe('workflowEditAction', () => {
  const graph = { nodes: [], edges: [] }

  it('sends every graph workflow, built-in ones too, to the graph editor and never to a step copy', () => {
    expect(workflowEditAction({ source: 'built-in', graph }, 'p1')).toBe('graph')
    expect(workflowEditAction({ source: 'file', graph }, 'p1')).toBe('graph')
    expect(workflowEditAction({ source: 'built-in', graph }, undefined)).toBe('none')
  })

  it('offers a copy of a step built-in and an edit of a project step file', () => {
    expect(workflowEditAction({ source: 'built-in' }, 'p1')).toBe('copy')
    expect(workflowEditAction({ source: 'file' }, 'p1')).toBe('edit')
  })
})
