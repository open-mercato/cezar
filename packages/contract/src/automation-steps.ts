import { z } from 'zod';
import { routineScriptPathSchema } from './routine-scripts.ts';
import { stepSecretsSchema } from './secrets.ts';
import { workflowStepDefSchema, type WorkflowStepDef } from './workflows.ts';

/** A run allows at most this many steps, a routine's expanded workflow steps included. */
export const AUTOMATION_RUN_STEPS_MAX = 8;

/** A routine step that runs a file from the scripts store (`<project>/<file>`), as a check step. */
export const automationScriptStepSchema = z.object({
  id: z.string().min(1),
  name: z.string().optional(),
  script: routineScriptPathSchema,
  timeoutMs: z.number().int().positive().max(2_147_483_647).optional(),
  secrets: stepSecretsSchema.optional(),
}).strict();
export type AutomationScriptStep = z.infer<typeof automationScriptStepSchema>;

/** A routine step replaced by a named workflow's steps, read fresh when each run starts. */
export const automationWorkflowStepSchema = z.object({
  id: z.string().min(1),
  name: z.string().optional(),
  workflow: z.string().trim().min(1).max(200),
}).strict();
export type AutomationWorkflowStep = z.infer<typeof automationWorkflowStepSchema>;

/** One of a routine's own steps: a script, a workflow, or an ordinary agent or check step. */
export const automationStepSchema = z.union([automationScriptStepSchema, automationWorkflowStepSchema, workflowStepDefSchema]);
export type AutomationStep = AutomationScriptStep | AutomationWorkflowStep | WorkflowStepDef;

export type AutomationStepKind = 'prompt' | 'script' | 'workflow' | 'command';
export function automationStepKind(step: AutomationStep): AutomationStepKind {
  if ('script' in step && typeof step.script === 'string') return 'script';
  if ('workflow' in step && typeof step.workflow === 'string') return 'workflow';
  if ('command' in step && step.command !== undefined) return 'command';
  return 'prompt';
}
