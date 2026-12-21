import { goalChecklistOutcome } from '@open-mercato/cezar-contract';
import { collectSecretValues, redactSecrets } from '../core/secret-redaction.ts';
import { stepCanImplement } from '../dispatch/engine.ts';
import type { RunRecord } from '../runs/store.ts';
import { stepKind } from '../workflows/types.ts';

/** A short objective for a task row when its PR title is unavailable. */
export function taskOutcome(run: RunRecord, number?: number): string | undefined {
  return goalChecklistOutcome([run.titleSummary, run.title], number)
    ?? goalChecklistOutcome([redactSecrets(run.task?.trimStart().split(/\r?\n/, 1)[0] ?? '', collectSecretValues())], number);
}

/** Whether a run can change code (not a review, a verification or read-only): only its landings count as work landed. */
export function runCanImplement(run: RunRecord): boolean {
  const dispatch = run.dispatch;
  if (run.readOnly || run.enforceReadOnly || dispatch?.kind === 'review' || dispatch?.verification ||
    dispatch?.reviewOf?.length || dispatch?.report?.verdict) return false;
  const def = run.workflowDef;
  if ((!def || def.source === 'built-in') && (run.workflow === 'review-pr' || run.workflow === 'assess-impact')) return false;
  if (def?.graph) {
    return def.graph.nodes.some((node) =>
      node.type === 'dispatch' || node.type === 'workflow' || (node.type === 'agent' && stepCanImplement(node)));
  }
  if (def) return def.steps.some((step) => stepKind(step) === 'agent' && stepCanImplement(step));
  return !run.steps.length || run.steps.some((step) => step.kind !== 'check' &&
    (!step.toolPolicy || (!step.toolPolicy.enforceReadOnly && stepCanImplement(step.toolPolicy))));
}
