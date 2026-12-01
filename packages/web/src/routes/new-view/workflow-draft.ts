import type { WorkflowStepDef } from '@open-mercato/cezar-api-client'

import type { WorkspaceWorkflowItem } from './use-workspace-workflows'

/** What "Read only" restricts an agent step to. */
export const READ_ONLY_TOOLS = ['Read', 'Grep', 'Glob', 'LS']

/** One step as the new view's editor shows it. `source` keeps the fields it does not edit. */
export interface StepDraft {
  id: string
  kind: 'agent' | 'check'
  name: string
  prompt: string
  skill: string
  command: string
  retry: string
  source?: WorkflowStepDef
}

/**
 * The workflow's tool policy on save: `keep` leaves each step's own `allowedTools`/`bashAllowlist`
 * alone, `readonly` and `standard` are the user switching "What it may do" in the editor.
 */
export type ToolsChoice = 'keep' | 'readonly' | 'standard'

export function slugify(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

export function stepToDraft(step: WorkflowStepDef, index: number): StepDraft {
  const isCheck = Boolean(step.command)
  return {
    id: step.id || `step-${index + 1}`,
    kind: isCheck ? 'check' : 'agent',
    // No fallback: a step saved without a name stays without one.
    name: step.name ?? '',
    prompt: step.prompt ?? '',
    skill: step.skill ?? '',
    command: step.command ?? '',
    retry: step.onFail?.retry ?? '',
    source: step,
  }
}

/** The step id a draft saves under (and that a later step's retry names). */
export function draftStepId(draft: Pick<StepDraft, 'id' | 'name' | 'source'>, index: number): string {
  // An existing step keeps its id verbatim: later steps' `onFail.retry` names it as written.
  if (draft.source?.id) return draft.source.id
  return slugify(draft.id || draft.name) || `step-${index + 1}`
}

/**
 * Back to a step. Fields the editor does not show (model, runner, reasoning effort, tool limits,
 * secrets, retry bounds) are carried over from the step it was opened from, so a save never
 * drops them; a step whose kind was switched keeps none of its old kind's fields.
 */
export function draftToStep(draft: StepDraft, index: number, tools: ToolsChoice, readOnly: boolean): WorkflowStepDef {
  const stepId = draftStepId(draft, index)
  const name = draft.name.trim() ? { name: draft.name.trim() } : {}
  const source = draft.source && Boolean(draft.source.command) === (draft.kind === 'check') ? draft.source : undefined
  if (draft.kind === 'check') {
    const retry = draft.retry.trim()
    return {
      id: stepId,
      ...name,
      command: draft.command.trim(),
      ...(retry
        ? { onFail: { max: 2, ...(source?.onFail ?? {}), retry } }
        : {}),
      ...(source?.secrets ? { secrets: source.secrets } : {}),
    }
  }
  const { allowedTools, bashAllowlist } = agentTools(source, tools, readOnly)
  return {
    id: stepId,
    ...name,
    ...(draft.prompt.trim() ? { prompt: draft.prompt.trim() } : {}),
    ...(draft.skill.trim() ? { skill: draft.skill.trim() } : {}),
    ...(source?.model ? { model: source.model } : {}),
    ...(source?.reasoningEffort ? { reasoningEffort: source.reasoningEffort } : {}),
    ...(source?.runner ? { runner: source.runner } : {}),
    ...(allowedTools ? { allowedTools } : {}),
    ...(bashAllowlist ? { bashAllowlist } : {}),
    ...(source?.onFail ? { onFail: source.onFail } : {}),
  }
}

function agentTools(
  source: WorkflowStepDef | undefined,
  tools: ToolsChoice,
  readOnly: boolean,
): { allowedTools?: string[]; bashAllowlist?: string[] } {
  if (tools === 'readonly') return { allowedTools: READ_ONLY_TOOLS }
  if (tools === 'standard') return {}
  // Unchanged choice: a step keeps its own limits; a new step in a read-only workflow gets the read set.
  if (source?.allowedTools || source?.bashAllowlist) {
    return {
      ...(source.allowedTools ? { allowedTools: source.allowedTools } : {}),
      ...(source.bashAllowlist ? { bashAllowlist: source.bashAllowlist } : {}),
    }
  }
  return readOnly && !source ? { allowedTools: READ_ONLY_TOOLS } : {}
}

export function defaultStepDraft(kind: 'agent' | 'check', index: number): StepDraft {
  return {
    id: kind === 'agent' ? `agent-${index + 1}` : `check-${index + 1}`,
    kind,
    name: kind === 'agent' ? 'New agent step' : 'Run the tests',
    prompt: '',
    skill: '',
    command: kind === 'check' ? 'npm test' : '',
    retry: '',
  }
}

/**
 * The catalog entry a workflow URL names. With a project, only that project's file or a
 * built-in of that name — never a same-named workflow of another project.
 */
export function findWorkflowItem(
  items: readonly WorkspaceWorkflowItem[],
  name: string,
  projectId: string | undefined,
): WorkspaceWorkflowItem | undefined {
  const named = items.filter((item) => item.workflow.name === name)
  if (!projectId) return named[0]
  return named.find((item) => item.projectId === projectId) ?? named.find((item) => item.projectId === undefined)
}

/** The most a saved step list may hold (`saveWorkflowInputSchema`). */
export const MAX_WORKFLOW_STEPS = 8

/**
 * How the workflow page offers editing. A `version: 2` graph — a built-in one too — is only ever
 * edited on its canvas: a step list saved from it (or copied from it) would drop its graph.
 */
export function workflowEditAction(
  workflow: { source?: string; graph?: unknown },
  projectId: string | undefined,
): 'graph' | 'copy' | 'edit' | 'none' {
  if (workflow.graph) return projectId ? 'graph' : 'none'
  if (workflow.source === 'built-in') return 'copy'
  return projectId ? 'edit' : 'none'
}
