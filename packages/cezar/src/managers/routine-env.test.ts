import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { isManagerSpec } from '../core/global-instructions.ts';
import { RunStore } from '../runs/store.ts';
import { registerProject } from '../workspace/projects.ts';
import { RunManager } from '../workflows/run.ts';
import { readManagerFile } from './manager-cli.ts';
import { isRoutineTaskEnv, routineManagerEnv, routineManagerOf } from './routine-env.ts';

/** A routine's agent runs as a task, but its prompt calls `cez-manager` for the manager it serves. */
describe('routine manager env', () => {
  const lookup = (overrides: Partial<Parameters<typeof routineManagerOf>[0]> = {}) => routineManagerOf({
    automationId: 'auto-1',
    automation: () => undefined,
    goalServing: () => undefined,
    managerExists: () => true,
    ...overrides,
  });

  it('names the manager of the goal that links the routine, else the one it reports to', () => {
    expect(lookup({ goalServing: () => ({ managerId: 'm1', goalId: 'g1' }) })).toEqual({ managerId: 'm1', goalId: 'g1' });
    expect(lookup({ automation: () => ({ report: { managerId: 'm2', mode: 'post-result' } }) })).toEqual({ managerId: 'm2' });
    // A stray task, an unlinked routine and a deleted manager name nothing.
    expect(lookup({ automationId: undefined, goalServing: () => ({ managerId: 'm1', goalId: 'g1' }) })).toBeUndefined();
    expect(lookup()).toBeUndefined();
    expect(lookup({ automation: () => ({ report: { managerId: 'gone', mode: 'post-result' } }), managerExists: () => false })).toBeUndefined();
  });

  it('gives the task what a job turn has: the manager, the goal, its own token and `cez-manager` on PATH', () => {
    expect(routineManagerEnv({ managerId: 'm1', goalId: 'g1', shimDir: '/shim', token: 'tok' }, '/usr/bin')).toEqual({
      CEZ_MANAGER_ID: 'm1',
      CEZ_MANAGER_TURN: 'routine',
      CEZ_TURN_TRIGGER: 'routine',
      CEZ_MANAGER_TURN_TOKEN: 'tok',
      CEZ_GOAL_ID: 'g1',
      PATH: `/shim${delimiter}/usr/bin`,
    });
    expect(routineManagerEnv({ managerId: 'm1' }, '/usr/bin')).toEqual({ CEZ_MANAGER_ID: 'm1', CEZ_MANAGER_TURN: 'routine', CEZ_TURN_TRIGGER: 'routine' });
  });

  it('keeps a routine task a task for the instructions it gets', () => {
    const routine = { CEZ_MANAGER_ID: 'm1', CEZ_TASK_ID: 'r1', CEZ_MANAGER_TURN: 'routine' };
    expect(isManagerSpec({ userPrompt: 'x', cwd: '/', env: { CEZ_MANAGER_ID: 'm1' } })).toBe(true);
    expect(isManagerSpec({ userPrompt: 'x', cwd: '/', env: routine })).toBe(false);
    // One rule everywhere: a task id plus the routine turn kind. A manager turn names its own kind.
    expect(isRoutineTaskEnv(routine)).toBe(true);
    expect(isRoutineTaskEnv({ CEZ_TASK_ID: 'r1', CEZ_MANAGER_TURN: 'chat' })).toBe(false);
    expect(isRoutineTaskEnv({ CEZ_MANAGER_TURN: 'routine' })).toBe(false);
    expect(isRoutineTaskEnv(undefined)).toBe(false);
  });

  it('lets a routine task pass its own brief with --file, but still confines a manager turn', async () => {
    const dir = mkdtempSync(join(realpathSync(tmpdir()), 'cez-routine-file-'));
    try {
      const brief = join(dir, 'brief.md');
      writeFileSync(brief, 'review the change');
      const home = { CEZ_HOME: join(dir, 'home'), CEZ_MANAGER_ID: 'm1' };
      expect(await readManagerFile(brief, { ...home, CEZ_TASK_ID: 'r1', CEZ_MANAGER_TURN: 'routine', CEZ_MANAGER_TURN_TOKEN: 't' })).toBe('review the change');
      // A manager turn names its own kind: an inherited task id does not lift the confinement.
      await expect(readManagerFile(brief, { ...home, CEZ_TASK_ID: 'r1', CEZ_MANAGER_TURN: 'job', CEZ_MANAGER_TURN_TOKEN: 't' })).rejects.toThrow('only files in the manager');
      await expect(readManagerFile(brief, { ...home, CEZ_MANAGER_TURN: 'routine' })).rejects.toThrow('only files in the manager');
      await expect(readManagerFile(brief, home)).rejects.toThrow('only files in the manager');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  describe('at the spawn', () => {
    const savedHome = process.env.CEZ_HOME;
    let home: string;
    let repoRoot: string;
    let store: RunStore;
    let manager: RunManager;
    type Seam = {
      agentEnvForStep(runId: string, backend: 'claude', options?: { namingOnly?: boolean }): Promise<{ env: Record<string, string> }>;
      agentEnv(runId: string, generateFollowups?: boolean, options?: { routine?: boolean }): Record<string, string>;
    };

    beforeEach(async () => {
      home = mkdtempSync(join(realpathSync(tmpdir()), 'cez-routine-env-home-'));
      repoRoot = mkdtempSync(join(realpathSync(tmpdir()), 'cez-routine-env-repo-'));
      process.env.CEZ_HOME = home;
      store = RunStore.open(join(repoRoot, '.ai/cezar'));
      manager = new RunManager(store, repoRoot);
      await registerProject(repoRoot);
    });

    afterEach(() => {
      store.flush();
      for (const dir of [home, repoRoot]) rmSync(dir, { recursive: true, force: true });
      if (savedHome === undefined) delete process.env.CEZ_HOME;
      else process.env.CEZ_HOME = savedHome;
    });

    const newRun = () => store.createRun({ title: 't', workflow: 'w', task: 't', steps: [{ id: 's', name: 's', kind: 'agent' }] });

    it('sets the manager env on a routine run only', async () => {
      const routine = newRun();
      const plain = newRun();
      manager.setRoutineManagerProbe((run) => (run.id === routine.id ? { managerId: 'm1', goalId: 'g1', shimDir: '/shim', token: 'tok' } : undefined));
      const seam = manager as unknown as Seam;
      const env = (await seam.agentEnvForStep(routine.id, 'claude')).env;
      expect(env).toMatchObject({ CEZ_MANAGER_ID: 'm1', CEZ_GOAL_ID: 'g1', CEZ_MANAGER_TURN: 'routine', CEZ_MANAGER_TURN_TOKEN: 'tok', CEZ_TASK_ID: routine.id });
      expect(env.PATH?.split(delimiter)[0]).toBe('/shim');
      expect((await seam.agentEnvForStep(plain.id, 'claude')).env.CEZ_MANAGER_ID).toBeUndefined();
      // Naming a launch and auto-land's checks never call the manager: no routine env, no token.
      for (const env of [(await seam.agentEnvForStep(routine.id, 'claude', { namingOnly: true })).env, seam.agentEnv(routine.id, true, { routine: false })]) {
        expect(env.CEZ_MANAGER_ID).toBeUndefined();
        expect(env.CEZ_MANAGER_TURN_TOKEN).toBeUndefined();
      }
      // The cockpit's address reaches a routine even with dispatch and automations off.
      const saved = { url: process.env.CEZ_API_URL, dispatch: process.env.CEZ_DISPATCH, automations: process.env.CEZ_AUTOMATIONS };
      Object.assign(process.env, { CEZ_API_URL: 'http://127.0.0.1:9', CEZ_DISPATCH: '0', CEZ_AUTOMATIONS: '0' });
      try {
        expect((await seam.agentEnvForStep(routine.id, 'claude')).env.CEZ_API_URL).toBe('http://127.0.0.1:9');
        expect((await seam.agentEnvForStep(plain.id, 'claude')).env.CEZ_API_URL || undefined).toBeUndefined();
      } finally {
        for (const [key, value] of [['CEZ_API_URL', saved.url], ['CEZ_DISPATCH', saved.dispatch], ['CEZ_AUTOMATIONS', saved.automations]] as const) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
      // A failing probe degrades to a plain task.
      manager.setRoutineManagerProbe(() => { throw new Error('boom'); });
      expect((await seam.agentEnvForStep(routine.id, 'claude')).env.CEZ_MANAGER_ID).toBeUndefined();
    });
  });
});
