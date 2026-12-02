import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Manager } from '@open-mercato/cezar-contract';
import { GoalsStore } from './goals-store.ts';
import { attachWorkspaceRoutinesToGoals } from './routine-goal-attach.ts';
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
