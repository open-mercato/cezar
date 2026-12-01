import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Manager } from '@open-mercato/cezar-contract';
import { GoalsStore } from '../managers/goals-store.ts';
import { ManagerStore } from '../managers/store.ts';
import type { RunRecord } from '../runs/store.ts';
import { goalsRoutinesRoutes } from './goals-routes.ts';

describe('goalsRoutinesRoutes HTTP API', () => {
  let home: string;
  let prevHome: string | undefined;
  let managerStore: ManagerStore;
  let goalsStore: GoalsStore;
  let automationEnabled: Record<string, boolean>;
  let app: ReturnType<typeof goalsRoutinesRoutes>;

  const jsonReq = async (path: string, init?: { method?: string; body?: unknown }) => {
    const res = await app.request(path, {
      method: init?.method ?? 'GET',
      ...(init?.body !== undefined
        ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(init.body) }
        : {}),
    });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'cez-goals-api-'));
    prevHome = process.env.CEZ_HOME;
    process.env.CEZ_HOME = home;
    managerStore = new ManagerStore(() => {});
    goalsStore = new GoalsStore(() => {});
    automationEnabled = { 'p1:a1': true };

    const manager: Manager = {
      id: 'm1',
      name: 'Delivery',
      instructions: 'Watch storefront',
      avatar: 0,
      projects: ['p1'],
      cronMinutes: 15,
      mergeProposals: 'chip',
      jobs: [
        {
          id: 'j1',
          name: 'Hourly check',
          prompt: 'Check PRs',
          everyMinutes: 60,
          enabled: true,
        },
      ],
      createdAt: '2026-12-01T08:00:00.000Z',
      updatedAt: '2026-12-01T08:00:00.000Z',
    };
    managerStore.mutate(() => [manager]);

    const runs: RunRecord[] = [
      {
        id: 'r1',
        title: 'Idle task',
        task: 'Idle task',
        workflow: 'quick-task',
        status: 'waiting',
        idleClosedAt: '2026-11-25T10:00:00.000Z',
        archived: false,
        steps: [],
        tokensUsed: 0,
        createdAt: '2026-11-18T10:00:00.000Z',
      } as RunRecord,
    ];

    app = goalsRoutinesRoutes({
      requireManagers: async (_c, next) => {
        await next();
      },
      managerStore,
      goalsStore,
      projectSources: async () => [{ projectId: 'p1', dataDir: join(home, 'p1-data'), runs }],
      setAutomationEnabled: async (projectId, automationId, enabled) => {
        const key = `${projectId}:${automationId}`;
        if (automationEnabled[key] === enabled) return false;
        automationEnabled[key] = enabled;
        return true;
      },
      now: () => new Date('2026-12-01T12:00:00.000Z'),
    });
  });

  afterEach(() => {
    if (prevHome === undefined) delete process.env.CEZ_HOME;
    else process.env.CEZ_HOME = prevHome;
    rmSync(home, { recursive: true, force: true });
  });

  it('supports goal CRUD, linking tasks & routines, pausing/resuming routines, memory, chat, and unified routines', async () => {
    const created = await jsonReq('/workspace/managers/m1/goals', {
      method: 'POST',
      body: { title: 'Ship checkout', purpose: 'One-page checkout' },
    });
    expect(created.status).toBe(201);
    const goal = created.body.goal as { id: string; effectiveMergeProposals: string };
    expect(goal.id).toBe('ship-checkout');
    expect(goal.effectiveMergeProposals).toBe('chip');

    // Link task + both routine kinds
    expect(
      (await jsonReq(`/workspace/managers/m1/goals/${goal.id}/tasks`, { method: 'POST', body: { projectId: 'p1', runId: 'r1' } })).status,
    ).toBe(200);
    expect(
      (await jsonReq(`/workspace/managers/m1/goals/${goal.id}/routines`, { method: 'POST', body: { kind: 'manager-job', jobId: 'j1' } })).status,
    ).toBe(200);
    expect(
      (
        await jsonReq(`/workspace/managers/m1/goals/${goal.id}/routines`, {
          method: 'POST',
          body: { kind: 'automation', projectId: 'p1', automationId: 'a1' },
        })
      ).status,
    ).toBe(200);

    // Goal detail resolves taskState via deriveTaskState
    const detail = await jsonReq(`/workspace/managers/m1/goals/${goal.id}`);
    expect(detail.status).toBe(200);
    const tasks = detail.body.tasks as Array<{ runId: string; taskState: string }>;
    expect(tasks).toHaveLength(1);
    expect(tasks[0]?.taskState).toBe('closed_after_inactivity');

    // Pause goal pauses its linked manager job and automation
    const paused = await jsonReq(`/workspace/managers/m1/goals/${goal.id}/pause`, { method: 'POST' });
    expect(paused.status).toBe(200);
    expect(paused.body.pausedRoutineIds).toEqual(['job:j1', 'automation:p1:a1']);
    expect(managerStore.get('m1')?.jobs[0]?.enabled).toBe(false);
    expect(automationEnabled['p1:a1']).toBe(false);

    // Resume goal with resumeRoutines: true turns them back on
    const resumed = await jsonReq(`/workspace/managers/m1/goals/${goal.id}/resume`, {
      method: 'POST',
      body: { resumeRoutines: true },
    });
    expect(resumed.status).toBe(200);
    expect(resumed.body.resumedRoutineIds).toEqual(['job:j1', 'automation:p1:a1']);
    expect(managerStore.get('m1')?.jobs[0]?.enabled).toBe(true);
    expect(automationEnabled['p1:a1']).toBe(true);

    // Goal memory
    const memPut = await jsonReq(`/workspace/managers/m1/goals/${goal.id}/memory/squash`, {
      method: 'PUT',
      body: { kind: 'preference', text: 'Use one squash commit', source: 'user' },
    });
    expect(memPut.status).toBe(200);
    expect((memPut.body.entries as unknown[]).length).toBe(1);

    // Goal chat
    const sent = await jsonReq(`/workspace/managers/m1/goals/${goal.id}/messages`, {
      method: 'POST',
      body: { text: 'Land checkout this week' },
    });
    expect(sent.status).toBe(201);
    const msgs = await jsonReq(`/workspace/managers/m1/goals/${goal.id}/messages`);
    expect((msgs.body.messages as unknown[]).length).toBe(1);

    // Unified routines endpoint
    const routines = await jsonReq(`/workspace/managers/m1/routines?goalId=${goal.id}`);
    expect(routines.status).toBe(200);
    expect((routines.body.routines as Array<{ id: string }>).map((r) => r.id)).toEqual(['job:j1']);
  });

  it('refuses a link past the schema cap instead of writing a goal that no longer parses', async () => {
    const created = await jsonReq('/workspace/managers/m1/goals', { method: 'POST', body: { title: 'Full goal' } });
    const goalId = (created.body.goal as { id: string }).id;
    goalsStore.mutate('m1', (goals) => goals.map((goal) => ({
      ...goal,
      taskRefs: Array.from({ length: 2000 }, (_, i) => ({ projectId: 'p1', runId: `r-${i}`, linkedAt: '2026-12-01T00:00:00.000Z' })),
    })));
    const refused = await jsonReq(`/workspace/managers/m1/goals/${goalId}/tasks`, { method: 'POST', body: { projectId: 'p1', runId: 'one-more' } });
    expect(refused.status).toBe(409);
    // Re-linking a task already on the goal is still fine at the cap.
    expect((await jsonReq(`/workspace/managers/m1/goals/${goalId}/tasks`, { method: 'POST', body: { projectId: 'p1', runId: 'r-5' } })).status).toBe(200);
    expect(goalsStore.get('m1', goalId)?.taskRefs).toHaveLength(2000);
  });
});
