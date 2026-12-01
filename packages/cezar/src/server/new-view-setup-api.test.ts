import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Context, Next } from 'hono';
import { setupResultResponseSchema, type Manager } from '@open-mercato/cezar-contract';
import { GoalsStore } from '../managers/goals-store.ts';
import type { ManagerStore } from '../managers/store.ts';
import { newViewSetupRoutes } from './new-view-setup-routes.ts';

const NOW = new Date('2026-12-01T12:00:00.000Z');

describe('new view setup routes', () => {
  let home: string;
  let prevHome: string | undefined;
  let goals: GoalsStore;
  let manager: Manager;
  let managersOn: boolean;
  const setAutomationEnabled = vi.fn(async () => true);

  const managerStore = {
    list: () => [manager],
    get: (id: string) => (id === manager.id ? manager : undefined),
    messages: () => [],
    dir: (id: string) => join(home, 'managers', id),
    update: (_id: string, change: (m: Manager) => Manager) => {
      manager = change(manager);
      return manager;
    },
  } as unknown as ManagerStore;

  const app = () =>
    newViewSetupRoutes({
      requireManagers: async (c: Context, next: Next) => (managersOn ? next() : c.json({ error: 'managers are off' }, 409)),
      managerStore,
      goalsStore: goals,
      projects: async () => [],
      projectRoot: async (id) => (id === 'p1' ? home : undefined),
      setAutomationEnabled,
      now: () => NOW,
    });

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'cez-nv-setup-api-'));
    prevHome = process.env.CEZ_HOME;
    process.env.CEZ_HOME = home;
    goals = new GoalsStore(() => {});
    managersOn = true;
    setAutomationEnabled.mockClear();
    manager = {
      id: 'm1',
      name: 'Delivery',
      instructions: '',
      avatar: 0,
      projects: ['p1'],
      cronMinutes: 15,
      jobs: [{ id: 'j1', name: 'Nightly', prompt: 'run', everyMinutes: 60, enabled: true }],
      createdAt: '2026-11-01T00:00:00.000Z',
      updatedAt: '2026-11-01T00:00:00.000Z',
    } as Manager;
  });

  afterEach(() => {
    if (prevHome === undefined) delete process.env.CEZ_HOME;
    else process.env.CEZ_HOME = prevHome;
    rmSync(home, { recursive: true, force: true });
  });

  it('answers 409 on every route when managers are off', async () => {
    managersOn = false;
    expect((await app().request('/workspace/new-view/setup')).status).toBe(409);
    expect((await app().request('/workspace/new-view/setup/undo', { method: 'POST' })).status).toBe(409);
  });

  it('answers 404 for the branches of an unknown project', async () => {
    expect((await app().request('/workspace/new-view/setup/branches/nope')).status).toBe(404);
  });

  it('undo re-enables the routines a removed goal paused and answers the recomputed status', async () => {
    const applied = await app().request('/workspace/new-view/setup/apply', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        workspaces: [
          {
            managerId: 'm1',
            goals: [
              { key: 'routine:green', title: 'Keep main green', kind: 'ongoing', tasks: [], routines: [{ kind: 'manager-job', jobId: 'j1' }, { kind: 'automation', projectId: 'p1', automationId: 'a1' }] },
            ],
          },
        ],
      }),
    });
    const { created } = setupResultResponseSchema.parse(await applied.json());
    const goalId = created[0]!.goalId;
    // The user paused the goal: its routines went off with it.
    manager = { ...manager, jobs: manager.jobs.map((job) => ({ ...job, enabled: false })) };
    goals.setLifecycle('m1', goalId, 'paused', NOW.toISOString(), { markPausedRoutineIds: new Set(['job:j1', 'automation:p1:a1']) });

    const res = await app().request('/workspace/new-view/setup/undo', { method: 'POST' });
    expect(res.status).toBe(200);
    const body = setupResultResponseSchema.parse(await res.json());
    expect(body).toMatchObject({ removed: 1, kept: 0, status: 'nothing' });
    expect(manager.jobs[0]!.enabled).toBe(true);
    expect(setAutomationEnabled).toHaveBeenCalledWith('p1', 'a1', true);
    expect(goals.get('m1', goalId)).toBeUndefined();
  });
});
