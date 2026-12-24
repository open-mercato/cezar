import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { workspaceUiStatePath } from '../paths.ts';
import { mergeWriteWorkspaceUiState } from '../workspace/ui-state.ts';
import { GoalsStore } from './goals-store.ts';
import { ROUTINE_JOB_REPAIR_KEY } from './routine-goal-attach.ts';
import { bootRepairLooseJobs } from './routine-job-repair-boot.ts';
import { ManagerStore } from './store.ts';

const NOW = '2026-12-02T17:00:00.000Z';

describe('bootRepairLooseJobs (real workspace UI state)', () => {
  let home: string;
  let prevHome: string | undefined;
  let managerStore: ManagerStore;
  let goalsStore: GoalsStore;
  let goalId: string;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'cezar-rt-boot-'));
    prevHome = process.env.CEZ_HOME;
    process.env.CEZ_HOME = home;
    managerStore = new ManagerStore();
    goalsStore = new GoalsStore();
    managerStore.mutate(() => [{
      id: 'ws1', name: 'Maintenance', instructions: '', projects: ['shop'], cronMinutes: 0, avatar: 1, notify: true, followUp: true,
      jobs: [{ id: 'j-deps', name: 'Dependency updates', prompt: 'Open one pull request per outdated dependency update', everyMinutes: 60, enabled: true }],
      createdAt: NOW, updatedAt: NOW,
    }]);
    goalId = goalsStore.create('ws1', { title: 'Dependency updates', kind: 'ongoing' }, NOW).id;
  });

  afterEach(() => {
    if (prevHome === undefined) delete process.env.CEZ_HOME;
    else process.env.CEZ_HOME = prevHome;
    rmSync(home, { recursive: true, force: true });
  });

  const uiState = () => JSON.parse(readFileSync(workspaceUiStatePath(), 'utf8')) as Record<string, unknown>;

  it('links once in the new view, records it in ui-state.json, and keeps the user’s other prefs', async () => {
    await mergeWriteWorkspaceUiState(() => ({ view: 'new', theme: 'dark' }));
    expect(await bootRepairLooseJobs(managerStore, goalsStore, { at: NOW })).toEqual([{ jobId: 'j-deps', goalId }]);
    expect(uiState()).toEqual({ view: 'new', theme: 'dark', [ROUTINE_JOB_REPAIR_KEY]: NOW });

    goalsStore.unlinkRoutine('ws1', goalId, 'job:j-deps', NOW);
    expect(await bootRepairLooseJobs(managerStore, goalsStore, { at: NOW })).toBeUndefined();
    expect(goalsStore.get('ws1', goalId)?.routineRefs).toEqual([]);
  });

  it('does nothing in Classic and writes no flag', async () => {
    await mergeWriteWorkspaceUiState(() => ({ view: 'classic' }));
    expect(await bootRepairLooseJobs(managerStore, goalsStore, { at: NOW })).toBeUndefined();
    expect(uiState()).toEqual({ view: 'classic' });
    expect(goalsStore.get('ws1', goalId)?.routineRefs).toEqual([]);
  });

  it('logs a failed flag write instead of swallowing it, and never throws', async () => {
    await mergeWriteWorkspaceUiState(() => ({ view: 'new' }));
    const warn = vi.fn();
    const markDone = () => Promise.reject(new Error('read-only home'));
    await expect(bootRepairLooseJobs(managerStore, goalsStore, { at: NOW, warn, markDone })).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith('one-time routine link repair failed, it will run again next boot: Error: read-only home');
    expect(uiState()[ROUTINE_JOB_REPAIR_KEY]).toBeUndefined();
  });
});
