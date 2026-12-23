import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { WorkflowDef } from '../workflows/types.ts';
import { scriptsDir, sha256 } from './script-store.ts';
import { approveStepScripts, changedStepPin, expandRoutineSteps, pinStepScripts, routineStepsIssue, stepsRunKey, type RoutineStep } from './step-kinds.ts';

describe('routine step kinds', () => {
  let home: string;
  const saved = process.env.CEZ_HOME;
  const writeScript = (path: string, content: string) => {
    mkdirSync(join(scriptsDir(), path.split('/')[0]!), { recursive: true });
    writeFileSync(join(scriptsDir(), path), content);
  };
  const review: WorkflowDef = {
    name: 'review', source: 'file',
    steps: [{ id: 'read', prompt: '{{task}}' }, { id: 'check', command: 'true', onFail: { retry: 'read', max: 1 } }],
  };

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'cezar-step-kinds-'));
    process.env.CEZ_HOME = home;
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.CEZ_HOME; else process.env.CEZ_HOME = saved;
    rmSync(home, { recursive: true, force: true });
  });

  it('expands a workflow step with prefixed ids and points a loop-back at its first step', async () => {
    const steps: RoutineStep[] = [
      { id: 'wf', workflow: 'review' },
      { id: 'gate', command: 'true', onFail: { retry: 'wf', max: 1 } },
    ];
    const expanded = await expandRoutineSteps('/unused', steps, [review]);
    expect(expanded.map((step) => step.id)).toEqual(['wf.read', 'wf.check', 'gate']);
    expect(expanded[1]!.onFail?.retry).toBe('wf.read');
    expect(expanded[2]!.onFail?.retry).toBe('wf.read');
  });

  it('refuses a missing or graph workflow and a run past the step cap', async () => {
    await expect(expandRoutineSteps('/unused', [{ id: 'wf', workflow: 'gone' }], [review])).rejects.toThrow(/does not have/);
    const graph = { ...review, name: 'graph', graph: {} } as unknown as WorkflowDef;
    await expect(expandRoutineSteps('/unused', [{ id: 'wf', workflow: 'graph' }], [graph])).rejects.toThrow(/graph workflow/);
    const big: WorkflowDef = { name: 'big', source: 'file', steps: Array.from({ length: 8 }, (_, i) => ({ id: `s${i}`, command: 'true' })) };
    await expect(expandRoutineSteps('/unused', [{ id: 'wf', workflow: 'big' }, { id: 'x', prompt: '{{task}}' }], [big]))
      .rejects.toThrow('Step "wf" runs workflow "big" (8 steps): the routine would run 9 steps, and a run allows at most 8.');
    expect(await routineStepsIssue('/unused', [{ id: 'a', prompt: 'x' }, { id: 'a', command: 'true' }])).toBe('duplicate step id "a"');
  });

  it('runs a script step through a hash check of the approved file', async () => {
    writeScript('demo/check.sh', 'echo ok\n');
    const [step] = await expandRoutineSteps('/unused', [{ id: 'gate', script: 'demo/check.sh' }], [], [{ path: '~scripts/demo/check.sh', sha256: sha256('echo ok\n') }]);
    expect(step!.name).toBe('check.sh');
    expect(step!.command).toContain(sha256('echo ok\n'));
    expect(step!.command).toContain(`bash '${join(scriptsDir(), 'demo/check.sh')}'`);
  });

  it('pins new script files, keeps earlier approvals, and reports a changed or missing file', () => {
    writeScript('demo/check.sh', 'echo one\n');
    const steps: RoutineStep[] = [{ id: 'gate', script: 'demo/check.sh' }];
    const pins = pinStepScripts(steps)!;
    expect(pins).toEqual([{ path: '~scripts/demo/check.sh', sha256: sha256('echo one\n') }]);
    expect(changedStepPin({ task: { prompt: 'x', steps }, stepPins: pins } as never)).toBeUndefined();

    writeScript('demo/check.sh', 'echo two\n');
    // A save that keeps the step keeps the old approval: an edited file is not approved by it.
    expect(pinStepScripts(steps, { task: { prompt: 'x', steps }, stepPins: pins } as never)).toEqual(pins);
    expect(changedStepPin({ task: { prompt: 'x', steps }, stepPins: pins } as never)).toEqual({
      path: '~scripts/demo/check.sh', approvedSha256: sha256('echo one\n'), currentSha256: sha256('echo two\n'),
    });
    const approved = approveStepScripts(pins, { 'demo/check.sh': sha256('echo two\n') });
    expect(changedStepPin({ task: { prompt: 'x', steps }, stepPins: approved } as never)).toBeUndefined();

    // Missing and never pinned is no change: the step itself fails with "No such file".
    expect(changedStepPin({ task: { prompt: 'x', steps: [{ id: 'g', script: 'demo/none.sh' }] } } as never)).toBeUndefined();
  });

  it('keys what steps run on the machine, ignoring prompt edits', () => {
    const before: RoutineStep[] = [{ id: 'a', prompt: 'one' }, { id: 'b', command: 'npm test' }];
    expect(stepsRunKey(before)).toBe(stepsRunKey([{ id: 'a', prompt: 'two' }, { id: 'b', command: 'npm test' }]));
    expect(stepsRunKey(before)).not.toBe(stepsRunKey([{ id: 'a', prompt: 'one' }, { id: 'b', command: 'npm test -- --bail' }]));
  });
});
