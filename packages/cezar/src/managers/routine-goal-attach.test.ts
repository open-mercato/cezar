import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Manager } from '@open-mercato/cezar-contract';
import { GoalsStore } from './goals-store.ts';
import { attachWorkspaceRoutinesToGoals, linkLooseJobsToRoutineGoals, repairLooseJobsOnce, ROUTINE_JOB_REPAIR_KEY } from './routine-goal-attach.ts';
import { ManagerStore } from './store.ts';

const textOf = (message: object): string => ('text' in message && typeof message.text === 'string' ? message.text : '');

const NOW = '2026-12-02T17:00:00.000Z';

describe('attachWorkspaceRoutinesToGoals', () => {
  let home: string;
  let prevHome: string | undefined;
  let managerStore: ManagerStore;
  let goalsStore: GoalsStore;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'cezar-rt-attach-'));
    prevHome = process.env.CEZ_HOME;
    process.env.CEZ_HOME = home;
    managerStore = new ManagerStore();
    goalsStore = new GoalsStore();
  });

  afterEach(() => {
    if (prevHome === undefined) delete process.env.CEZ_HOME;
    else process.env.CEZ_HOME = prevHome;
    rmSync(home, { recursive: true, force: true });
  });

  it('attaches each workspace-level routine to a fitting goal or a new recurring goal and posts one quiet summary line', () => {
    const manager: Manager = {
      id: 'ws1',
      name: 'Maintenance',
      instructions: '',
      projects: ['shop'],
      cronMinutes: 0,
      avatar: 1,
      notify: true,
      followUp: true,
      jobs: [
        { id: 'j-ci', name: 'Watch flaky CI builds', prompt: 'Check failing CI checks and flaky builds on main', everyMinutes: 240, enabled: true },
        { id: 'j-morning', name: 'Morning summary', prompt: 'Summarize what happened overnight', everyMinutes: 1440, enabled: true },
      ],
      createdAt: NOW,
      updatedAt: NOW,
    };
    managerStore.mutate(() => [manager]);
    const ciGoal = goalsStore.create('ws1', { title: 'Keep CI builds green', purpose: 'Fix flaky CI checks on main', kind: 'ongoing' }, NOW);

    const moved = attachWorkspaceRoutinesToGoals(managerStore, goalsStore, 'ws1', NOW);
    expect(moved).toHaveLength(2);
    expect(moved[0]).toMatchObject({ jobId: 'j-ci', goalId: ciGoal.id, createdGoal: false });
    expect(moved[1]).toMatchObject({ jobId: 'j-morning', goalTitle: 'Morning summary', createdGoal: true });

    const goals = goalsStore.list('ws1');
    expect(goals).toHaveLength(2);
    const created = goals.find((g) => g.title === 'Morning summary')!;
    expect(created.kind).toBe('ongoing');
    expect(created.routineRefs.map((r) => (r.kind === 'manager-job' ? r.jobId : ''))).toEqual(['j-morning']);

    const wsNotices = managerStore.messages('ws1');
    expect(wsNotices).toHaveLength(1);
    expect(textOf(wsNotices[0]!)).toContain('Moved 2 workspace routines into goals:');
    expect(textOf(wsNotices[0]!)).toContain('Watch flaky CI builds → Keep CI builds green');
    expect(textOf(wsNotices[0]!)).toContain('Morning summary → Morning summary');

    // Idempotent on second run
    expect(attachWorkspaceRoutinesToGoals(managerStore, goalsStore, 'ws1', NOW)).toEqual([]);
    expect(managerStore.messages('ws1')).toHaveLength(1);
  });
});

describe('linkLooseJobsToRoutineGoals', () => {
  let home: string;
  let prevHome: string | undefined;
  let managerStore: ManagerStore;
  let goalsStore: GoalsStore;
  const job = (id: string, name: string, prompt: string) => ({ id, name, prompt, everyMinutes: 60, enabled: true });
  const seed = (jobs: Manager['jobs']) => managerStore.mutate(() => [{
    id: 'ws1', name: 'Maintenance', instructions: '', projects: ['shop'], cronMinutes: 0, avatar: 1, notify: true, followUp: true,
    jobs, createdAt: NOW, updatedAt: NOW,
  }]);

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'cezar-rt-repair-'));
    prevHome = process.env.CEZ_HOME;
    process.env.CEZ_HOME = home;
    managerStore = new ManagerStore();
    goalsStore = new GoalsStore();
  });

  afterEach(() => {
    if (prevHome === undefined) delete process.env.CEZ_HOME;
    else process.env.CEZ_HOME = prevHome;
    rmSync(home, { recursive: true, force: true });
  });

  it('links a loose job to the empty recurring goal it clearly fits, and nothing else', () => {
    seed([job('j-deps', 'Dependency updates', 'Open one pull request per outdated dependency update')]);
    const fits = goalsStore.create('ws1', { title: 'Keep dependency updates flowing', kind: 'ongoing' }, NOW);
    const oneOff = goalsStore.create('ws1', { title: 'Dependency updates audit', kind: 'once' }, NOW);

    expect(linkLooseJobsToRoutineGoals(managerStore, goalsStore, 'ws1', NOW)).toEqual([{ jobId: 'j-deps', goalId: fits.id }]);
    expect(goalsStore.get('ws1', fits.id)?.routineRefs).toEqual([expect.objectContaining({ kind: 'manager-job', jobId: 'j-deps' })]);
    expect(goalsStore.get('ws1', oneOff.id)?.routineRefs).toEqual([]);
    expect(goalsStore.list('ws1')).toHaveLength(2);
    // Idempotent: a linked job never moves again.
    expect(linkLooseJobsToRoutineGoals(managerStore, goalsStore, 'ws1', NOW)).toEqual([]);
  });

  it('skips jobs that fit no empty recurring goal, goals that already have a routine, and other jobs with onlyJobId', () => {
    seed([
      job('j-old', 'Nightly backup check', 'Verify the nightly database backups'),
      job('j-deps', 'Dependency updates', 'Open one pull request per outdated dependency update'),
      job('j-docs', 'Docs link check', 'Find broken links in the docs site'),
    ]);
    const busy = goalsStore.create('ws1', { title: 'Docs link check', kind: 'ongoing' }, NOW);
    goalsStore.linkRoutine('ws1', busy.id, { kind: 'manager-job', jobId: 'j-other' }, NOW);
    const deps = goalsStore.create('ws1', { title: 'Dependency updates', kind: 'ongoing' }, NOW);

    expect(linkLooseJobsToRoutineGoals(managerStore, goalsStore, 'ws1', NOW, 'j-old')).toEqual([]);
    expect(linkLooseJobsToRoutineGoals(managerStore, goalsStore, 'ws1', NOW)).toEqual([{ jobId: 'j-deps', goalId: deps.id }]);
    expect(goalsStore.get('ws1', busy.id)?.routineRefs.map((ref) => ref.kind === 'manager-job' && ref.jobId)).toEqual(['j-other']);
  });

  it('links at most one job per goal and skips paused, done and quick-tasks goals', () => {
    seed([
      job('j-a', 'Dependency updates', 'Open one pull request per outdated dependency update'),
      job('j-b', 'Dependency updates nightly', 'Open one pull request per outdated dependency update'),
      job('j-quick', 'Quick tasks', 'Small one-off tasks'),
    ]);
    const deps = goalsStore.create('ws1', { title: 'Dependency updates', kind: 'ongoing' }, NOW);
    const paused = goalsStore.create('ws1', { title: 'Dependency updates paused', kind: 'ongoing' }, NOW);
    goalsStore.setLifecycle('ws1', paused.id, 'paused', NOW);
    const done = goalsStore.create('ws1', { title: 'Dependency updates done', kind: 'ongoing' }, NOW);
    goalsStore.setLifecycle('ws1', done.id, 'done', NOW);
    const quick = goalsStore.ensureQuickTasks('ws1', NOW);

    expect(linkLooseJobsToRoutineGoals(managerStore, goalsStore, 'ws1', NOW)).toEqual([{ jobId: 'j-a', goalId: deps.id }]);
    for (const skipped of [paused, done, quick]) expect(goalsStore.get('ws1', skipped.id)?.routineRefs).toEqual([]);
  });

  describe('repairLooseJobsOnce (boot)', () => {
    const boot = async (state: Record<string, unknown>) => {
      const marks: string[] = [];
      const linked = await repairLooseJobsOnce({
        readState: async () => state,
        markDone: async (at) => { marks.push(at); state[ROUTINE_JOB_REPAIR_KEY] = at; },
        managerStore, goalsStore, at: NOW,
      });
      return { linked, marks };
    };

    it('links a loose job in the new view, once: the second boot changes nothing', async () => {
      seed([job('j-deps', 'Dependency updates', 'Open one pull request per outdated dependency update')]);
      const goal = goalsStore.create('ws1', { title: 'Dependency updates', kind: 'ongoing' }, NOW);
      const state: Record<string, unknown> = { view: 'new' };
      expect(await boot(state)).toEqual({ linked: [{ jobId: 'j-deps', goalId: goal.id }], marks: [NOW] });
      // The user moves the routine out of its goal; a restart must not put it back.
      goalsStore.unlinkRoutine('ws1', goal.id, 'job:j-deps', NOW);
      expect(await boot(state)).toEqual({ linked: undefined, marks: [] });
      expect(goalsStore.get('ws1', goal.id)?.routineRefs).toEqual([]);
    });

    it('changes nothing in Classic and leaves the repair for the new view', async () => {
      seed([job('j-deps', 'Dependency updates', 'Open one pull request per outdated dependency update')]);
      const goal = goalsStore.create('ws1', { title: 'Dependency updates', kind: 'ongoing' }, NOW);
      expect(await boot({ view: 'classic' })).toEqual({ linked: undefined, marks: [] });
      expect(goalsStore.get('ws1', goal.id)?.routineRefs).toEqual([]);
    });
  });
});
