import { describe, expect, it } from 'vitest';

import type { RunRecord } from '../runs/store.ts';
import { runCanImplement } from './run-can-implement.ts';

const run = (extra: Record<string, unknown> = {}): RunRecord =>
  ({ id: 'r1', title: 'Add a cache', task: 't', workflow: 'quick-task', status: 'done', steps: [], createdAt: '2026-12-01T10:00:00.000Z', ...extra }) as unknown as RunRecord;

describe('runCanImplement (#2924 review)', () => {
  it('a plain task, or one with no step yet, can implement', () => {
    expect(runCanImplement(run())).toBe(true);
    expect(runCanImplement(run({ steps: [{ kind: 'agent', toolPolicy: { allowedTools: ['Read', 'Edit'] } }] }))).toBe(true);
  });

  it('read-only runs and dispatched reviews or verifications cannot', () => {
    expect(runCanImplement(run({ readOnly: true }))).toBe(false);
    expect(runCanImplement(run({ enforceReadOnly: true }))).toBe(false);
    expect(runCanImplement(run({ dispatch: { kind: 'review' } }))).toBe(false);
    expect(runCanImplement(run({ dispatch: { verification: true } }))).toBe(false);
    expect(runCanImplement(run({ dispatch: { reviewOf: ['cez/abc'] } }))).toBe(false);
    expect(runCanImplement(run({ dispatch: { report: { verdict: 'approve' } } }))).toBe(false);
  });

  it('the built-in review-pr and assess-impact cannot; a custom workflow of that name is read by its steps', () => {
    expect(runCanImplement(run({ workflow: 'review-pr' }))).toBe(false);
    expect(runCanImplement(run({ workflow: 'assess-impact', workflowDef: { name: 'assess-impact', source: 'built-in', steps: [{ id: 'a', prompt: 'x' }] } }))).toBe(false);
    expect(runCanImplement(run({ workflow: 'review-pr', workflowDef: { name: 'review-pr', source: 'project', steps: [{ id: 'a', prompt: 'x' }] } }))).toBe(true);
  });

  it('a workflow can implement only through a step that may write', () => {
    const steps = (allowedTools: string[]) => ({ workflowDef: { name: 'w', source: 'project', steps: [{ id: 'c', command: 'npm test' }, { id: 'a', prompt: 'x', allowedTools }] } });
    expect(runCanImplement(run(steps(['Read', 'Grep'])))).toBe(false);
    expect(runCanImplement(run(steps(['Read', 'Edit'])))).toBe(true);
    expect(runCanImplement(run({ steps: [{ kind: 'check' }, { kind: 'agent', toolPolicy: { allowedTools: ['Read'], enforceReadOnly: true } }] }))).toBe(false);
  });

  it('a graph implements through an agent that may write, a dispatch or a sub-workflow', () => {
    const graph = (nodes: unknown[]) => ({ workflowDef: { name: 'g', source: 'project', steps: [], graph: { nodes, edges: [] } } });
    expect(runCanImplement(run(graph([{ id: 'r', type: 'agent', prompt: 'x', allowedTools: ['Read'] }])))).toBe(false);
    expect(runCanImplement(run(graph([{ id: 'r', type: 'agent', prompt: 'x', allowedTools: ['Read', 'Write'] }])))).toBe(true);
    expect(runCanImplement(run(graph([{ id: 'd', type: 'dispatch' }])))).toBe(true);
    expect(runCanImplement(run(graph([{ id: 'w', type: 'workflow' }])))).toBe(true);
  });
});
