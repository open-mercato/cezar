import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Context, Next } from 'hono';
import { applySortResponseSchema, migrationProposalSchema, setupResultResponseSchema, sortStateResponseSchema, type Manager } from '@open-mercato/cezar-contract';
import type { RunRecord } from '../runs/store.ts';
import { proposalPath } from '../managers/migration-sort.ts';
import { GoalsStore } from '../managers/goals-store.ts';
import type { ManagerStore } from '../managers/store.ts';
import { newViewSetupRoutes } from './new-view-setup-routes.ts';

const NOW = new Date('2026-12-01T12:00:00.000Z');

describe('new view setup routes', () => {
  let home: string;
  let prevHome: string | undefined;
  let goals: GoalsStore;
  let manager: Manager;
  let extraManager: Manager | undefined;
  let managersOn: boolean;
  const setAutomationEnabled = vi.fn(async () => true);
  const notifySystem = vi.fn();

  const managerStore = {
    list: () => extraManager ? [manager, extraManager] : [manager],
    get: (id: string) => (id === manager.id ? manager : undefined),
    messages: () => [],
    dir: (id: string) => join(home, 'managers', id),
    update: (_id: string, change: (m: Manager) => Manager) => {
      manager = change(manager);
      return manager;
    },
  } as unknown as ManagerStore;

  let runs: RunRecord[] = [];
  let askModel: ((system: string, user: string) => Promise<string | null>) | undefined;
  const app = () =>
    newViewSetupRoutes({
      ...(askModel ? { askModel } : {}),
      requireManagers: async (c: Context, next: Next) => (managersOn ? next() : c.json({ error: 'managers are off' }, 409)),
      managerStore,
      goalsStore: goals,
      projects: async () => [{ projectId: 'p1', name: 'storefront', dataDir: join(home, 'repo/.ai/cezar'), runs }],
      projectRoot: async (id) => (id === 'p1' ? home : undefined),
      setAutomationEnabled,
      notifySystem,
      now: () => NOW,
    });

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'cez-nv-setup-api-'));
    prevHome = process.env.CEZ_HOME;
    process.env.CEZ_HOME = home;
    goals = new GoalsStore(() => {});
    managersOn = true;
    runs = [];
    askModel = undefined;
    extraManager = undefined;
    setAutomationEnabled.mockClear();
    notifySystem.mockClear();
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
    // The job has no goal again, so the review is offered again: the sort files every routine.
    expect(body).toMatchObject({ removed: 1, kept: 0, status: 'pending' });
    expect(manager.jobs[0]!.enabled).toBe(true);
    expect(setAutomationEnabled).toHaveBeenCalledWith('p1', 'a1', true);
    expect(goals.get('m1', goalId)).toBeUndefined();
  });

  it('fresh marks the first run, so the review is not offered; undo offers it again', async () => {
    runs = [{ id: 'r1', title: 'Task', workflow: 'quick-task', status: 'running', archived: false, steps: [], createdAt: NOW.toISOString() } as unknown as RunRecord];
    const fresh = setupResultResponseSchema.parse(await (await app().request('/workspace/new-view/setup/fresh', { method: 'POST' })).json());
    expect(fresh.status).toBe('fresh');
    expect(((await (await app().request('/workspace/new-view/setup')).json()) as { status: string }).status).toBe('fresh');
    expect((await app().request('/workspace/new-view/setup/skip', { method: 'POST' })).status).toBe(404);
    const undone = setupResultResponseSchema.parse(await (await app().request('/workspace/new-view/setup/undo', { method: 'POST' })).json());
    expect(undone.status).toBe('pending');
  });

  it('fresh verifies the first-run workspace and keeps a previous setup review', async () => {
    const route = app();
    const fresh = '/workspace/new-view/setup/fresh';
    expect((await route.request(`${fresh}?managerId=BAD`, { method: 'POST' })).status).toBe(400);
    expect((await route.request(`${fresh}?managerId=missing`, { method: 'POST' })).status).toBe(409);
    extraManager = { ...manager, id: 'm2' };
    expect((await route.request(`${fresh}?managerId=m2`, { method: 'POST' })).status).toBe(409);
    extraManager = undefined;

    const applied = await route.request('/workspace/new-view/setup/apply', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ workspaces: [] }),
    });
    expect(applied.status).toBe(200);
    expect((await route.request(`${fresh}?managerId=m1`, { method: 'POST' })).status).toBe(409);
    expect(await (await route.request('/workspace/new-view/setup')).json()).toMatchObject({ status: 'applied' });
  });

  describe('migration sort', () => {
    const json = (method: string, body: unknown) => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const prevDry = process.env.CEZ_DRY_RUN;
    beforeEach(() => {
      process.env.CEZ_DRY_RUN = '1';
      runs = [
        { id: 'r1', title: 'Checkout flow', workflow: 'quick-task', status: 'running', archived: false, steps: [], createdAt: NOW.toISOString() } as unknown as RunRecord,
        { id: 'r2', title: 'Bump vite', workflow: 'quick-task', status: 'running', archived: false, steps: [], createdAt: NOW.toISOString() } as unknown as RunRecord,
      ];
    });
    afterEach(() => {
      if (prevDry === undefined) delete process.env.CEZ_DRY_RUN;
      else process.env.CEZ_DRY_RUN = prevDry;
    });

    it('falls back to a guess by project when the dry run has no canned answer', async () => {
      const state = sortStateResponseSchema.parse(await (await app().request('/workspace/new-view/sort')).json());
      expect(state).toMatchObject({ proposal: null, count: 3, ai: { available: false, reason: 'no-answer' } });
      const res = await app().request('/workspace/new-view/sort/propose', json('POST', { mode: 'ai' }));
      const proposal = migrationProposalSchema.parse(await res.json());
      expect(proposal).toMatchObject({ source: 'project', fallback: 'no-answer' });
      expect((await app().request('/workspace/new-view/setup/fresh?managerId=m1', { method: 'POST' })).status).toBe(409);
      expect(existsSync(proposalPath())).toBe(true);
      const manual = migrationProposalSchema.parse(await (await app().request('/workspace/new-view/sort/propose', json('POST', { mode: 'project' }))).json());
      expect(manual.fallback).toBe('no-answer');
    });

    it('keeps the review across reloads until apply, which links the runs and deletes it', async () => {
      const answer = { goals: [{ id: 'checkout', title: 'Ship checkout', why: 'Titles.', confidence: 0.9 }], assignments: [{ itemId: 'i1', goalId: 'checkout', confidence: 0.9 }] };
      const { writeFileSync, mkdirSync } = await import('node:fs');
      mkdirSync(join(home, 'migrations'), { recursive: true });
      writeFileSync(join(home, 'migrations', 'dry-run-answer.json'), JSON.stringify(answer));
      const proposed = migrationProposalSchema.parse(await (await app().request('/workspace/new-view/sort/propose', json('POST', { mode: 'ai' }))).json());
      expect(proposed.source).toBe('ai');
      // Every item lands in a goal: the routine and the unassigned task go to Other work.
      expect(proposed.goals.map((g) => [g.title, g.itemIds.length])).toEqual([['Ship checkout', 1], ['Other work', 2]]);

      const edited = await app().request('/workspace/new-view/sort', json('PUT', { goals: [{ id: 'checkout', title: 'Ship the checkout', itemIds: proposed.goals[0]!.itemIds }, { id: 'other', title: 'Other work', itemIds: proposed.goals[1]!.itemIds }] }));
      expect(edited.status).toBe(200);
      const reloaded = sortStateResponseSchema.parse(await (await app().request('/workspace/new-view/sort')).json());
      expect(reloaded.proposal!.goals[0]!.title).toBe('Ship the checkout');

      const bad = await app().request('/workspace/new-view/sort', json('PUT', { goals: [{ id: 'checkout', title: 'X', itemIds: [] }] }));
      expect(bad.status).toBe(400);

      const applied = applySortResponseSchema.parse(await (await app().request('/workspace/new-view/sort/apply', json('POST', {}))).json());
      expect(applied.created.map((c) => [c.title, c.tasks, c.routines])).toEqual([['Ship the checkout', 1, 0], ['Other work', 1, 1]]);
      expect(goals.list('m1')[0]!.taskRefs.map((r) => r.runId)).toEqual(['r1']);
      expect(existsSync(proposalPath())).toBe(false);
      const plan = (await (await app().request('/workspace/new-view/setup')).json()) as { status: string };
      expect(plan.status).toBe('applied');
    });

    it('Sort them myself leaves no task without a goal: open work by project, older work in Earlier work', async () => {
      runs.push({ id: 'old', title: 'Old fix', workflow: 'quick-task', status: 'done', archived: false, steps: [], createdAt: '2026-09-01T09:00:00.000Z', finishedAt: '2026-09-01T10:00:00.000Z' } as unknown as RunRecord);
      const manual = migrationProposalSchema.parse(await (await app().request('/workspace/new-view/sort/propose', json('POST', { mode: 'project' }))).json());
      expect(manual.source).toBe('project');
      await app().request('/workspace/new-view/sort/apply', json('POST', {}));
      const linked = new Set(goals.list('m1').flatMap((g) => g.taskRefs.map((r) => r.runId)));
      expect([...linked].sort()).toEqual(['old', 'r1', 'r2']);
      expect(goals.list('m1').find((g) => g.title === 'Earlier work')?.status).toBe('done');
    });

    it('sends a system notification when the background sort finishes or fails', async () => {
      askModel = async () => JSON.stringify({
        goals: [{ id: 'checkout', title: 'Ship checkout', why: 'Checkout work.', sure: true }],
        assignments: [
          { itemId: 'task:p1/r1', goalId: 'checkout', sure: true },
          { itemId: 'task:p1/r2', goalId: 'checkout', sure: true },
          { itemId: 'routine:m1/j1', goalId: 'checkout', sure: true },
        ],
      });
      const res = await app().request('/workspace/new-view/sort/start', json('POST', { mode: 'ai', accountId: 'claude:default' }));
      expect(res.status).toBe(200);
      await vi.waitFor(() => expect(notifySystem).toHaveBeenCalledWith('Your new view is ready', expect.stringContaining('ready. Switch in cezar')));

      notifySystem.mockClear();
      askModel = async () => { throw new Error('Account out of credits'); };
      const failRes = await app().request('/workspace/new-view/sort/start', json('POST', { mode: 'ai', accountId: 'claude:default' }));
      expect(failRes.status).toBe(200);
      await vi.waitFor(() => expect(notifySystem).toHaveBeenCalledWith('Preparing your new view stopped', expect.stringContaining('Account out of credits')));
    });

    it('starts one sort for two concurrent starts and refuses edits while it runs', async () => {
      let release: () => void = () => {};
      let calls = 0;
      askModel = async () => {
        calls += 1;
        await new Promise<void>((resolve) => { release = resolve; });
        return JSON.stringify({ goals: [], assignments: [] });
      };
      const shared = app();
      const [a, b] = await Promise.all([
        shared.request('/workspace/new-view/sort/start', json('POST', { mode: 'ai', accountId: 'claude:default' })),
        shared.request('/workspace/new-view/sort/start', json('POST', { mode: 'ai', accountId: 'claude:default' })),
      ]);
      // The loser answers the running job, or 409 while the winner is still loading it.
      expect([a.status, b.status]).toContain(200);
      expect((await shared.request('/workspace/new-view/sort', { method: 'DELETE' })).status).toBe(409);
      await vi.waitFor(() => expect(calls).toBe(1));
      release();
      await vi.waitFor(() => expect(notifySystem).toHaveBeenCalled());
      expect(calls).toBe(1);
    });

    it('applies a sort once when two applies race, and leaves the watch cadence alone', async () => {
      const shared = app();
      migrationProposalSchema.parse(await (await shared.request('/workspace/new-view/sort/propose', json('POST', { mode: 'project' }))).json());
      const [a, b] = await Promise.all([
        shared.request('/workspace/new-view/sort/apply', json('POST', {})),
        shared.request('/workspace/new-view/sort/apply', json('POST', {})),
      ]);
      expect([a.status, b.status].sort()).toEqual([200, 409]);
      const titles = goals.list('m1').map((g) => g.title);
      expect(new Set(titles).size).toBe(titles.length);
      expect(manager.cronMinutes).toBe(15);
    });
  });
});
