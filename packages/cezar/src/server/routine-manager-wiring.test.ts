import { describe, expect, it, vi } from 'vitest';

import type { RoutineManager } from '../managers/routine-env.ts';
import type { RunRecord } from '../runs/store.ts';
import { wireRoutineManager, type RoutineManagerWiring } from './routine-manager-wiring.ts';

type Probe = ((run: RunRecord) => RoutineManager | undefined) | undefined;

const run = (id: string, status: RunRecord['status'], automationId?: string) =>
  ({ id, status, ...(automationId ? { automationTrigger: { automationId } } : {}) }) as unknown as RunRecord;

function setup(overrides: Partial<RoutineManagerWiring> = {}) {
  const runs = new Map<string, RunRecord>();
  let probe: Probe;
  const project = {
    manager: { setRoutineManagerProbe: (next: Probe) => { probe = next; } },
    store: { getRun: (id: string) => runs.get(id) },
    automationStore: { get: () => undefined },
  };
  const goalServing = vi.fn((projectId: string, automationId: string) =>
    (projectId === 'proj' && automationId === 'auto' ? { managerId: 'm1', goalId: 'g1' } : undefined));
  const lives: Array<() => boolean> = [];
  const wiring: RoutineManagerWiring = {
    managersOn: () => true,
    projectId: () => 'proj',
    goalServing,
    managerExists: () => true,
    ensureShim: () => '/shim',
    token: (_managerId, _projectId, runId, live) => { lives.push(live); return `tok-${runId}`; },
    ...overrides,
  };
  const off = wireRoutineManager(project, wiring);
  return { runs, probe: () => probe, off, goalServing, lives };
}

describe('wireRoutineManager', () => {
  it('names the goal\'s manager for a routine run, with the shim and a token that ends with the run', () => {
    const { runs, probe, lives } = setup();
    const routine = run('r1', 'running', 'auto');
    runs.set('r1', routine);
    expect(probe()?.(routine)).toEqual({ managerId: 'm1', goalId: 'g1', shimDir: '/shim', token: 'tok-r1' });
    expect(lives[0]?.()).toBe(true);
    runs.set('r1', run('r1', 'done', 'auto'));
    expect(lives[0]?.()).toBe(false);
    // A plain task names nothing.
    expect(probe()?.(run('r2', 'running'))).toBeUndefined();
  });

  it('names nothing with managers off', () => {
    const { probe } = setup({ managersOn: () => false });
    expect(probe()?.(run('r1', 'running', 'auto'))).toBeUndefined();
  });

  it('asks the goals under the project id they use (the boot project resolves to its real id)', () => {
    let id = 'default';
    const { probe, goalServing } = setup({ projectId: () => id });
    expect(probe()?.(run('r1', 'running', 'auto'))).toBeUndefined();
    id = 'proj';
    expect(probe()?.(run('r1', 'running', 'auto'))).toMatchObject({ managerId: 'm1' });
    expect(goalServing.mock.calls.map(([projectId]) => projectId)).toEqual(['default', 'proj']);
  });

  it('still names the manager when the shim cannot be written', () => {
    const { probe } = setup({ ensureShim: () => { throw new Error('read-only home'); } });
    const named = probe()?.(run('r1', 'running', 'auto'));
    expect(named).toEqual({ managerId: 'm1', goalId: 'g1', token: 'tok-r1' });
  });

  it('clears the probe on dispose', () => {
    const { probe, off } = setup();
    expect(probe()).toBeDefined();
    off();
    expect(probe()).toBeUndefined();
  });
});
