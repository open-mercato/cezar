import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MANAGER_TURN_TOKEN_HEADER } from '@open-mercato/cezar-contract';

import { AutomationStore } from '../automations/store.ts';
import type { ManagerEngine } from '../managers/engine.ts';
import type { RoutineManager } from '../managers/routine-env.ts';
import { RunStore, type RunRecord } from '../runs/store.ts';
import type { RunManager } from '../workflows/run.ts';
import { createApp, WorkspaceEventBus } from './server.ts';

vi.mock('../telemetry.ts', async (importOriginal) => ({ ...(await importOriginal<object>()), track: vi.fn() }));

type Probe = ((run: RunRecord) => RoutineManager | undefined) | undefined;

/** The server arms each project's routine probe (spec 2026-10-31-managers § Routine tasks). */
describe('createApp routine manager wiring', () => {
  let root: string;
  let home: string;
  let store: RunStore;
  let engine: ManagerEngine | undefined;
  const saved = { CEZ_HOME: process.env.CEZ_HOME, CEZ_DRY_RUN: process.env.CEZ_DRY_RUN, CEZ_MANAGERS: process.env.CEZ_MANAGERS };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'cez-routine-server-'));
    home = mkdtempSync(join(tmpdir(), 'cez-routine-server-home-'));
    process.env.CEZ_HOME = home;
    process.env.CEZ_DRY_RUN = '1';
    delete process.env.CEZ_MANAGERS;
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
    store = RunStore.open(join(root, '.ai/cezar'));
  });

  afterEach(async () => {
    await engine?.shutdown();
    store.flush();
    for (const dir of [root, home]) rmSync(dir, { recursive: true, force: true });
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('names the manager a routine reports to, with a routine token, and nothing under CEZ_MANAGERS=0', async () => {
    let probe: Probe;
    const record = store.createRun({ title: 't', workflow: 'w', task: 't', steps: [{ id: 's', name: 's', kind: 'agent' }] });
    const automationStore = AutomationStore.open(join(root, '.ai/cezar'));
    const app = createApp({
      repoRoot: root,
      version: 'test',
      store,
      automationStore,
      // Its agent session is open: the token lives as long as that.
      manager: { setRoutineManagerProbe: (next: Probe) => { probe = next; }, isActive: (runId: string) => runId === record.id } as unknown as RunManager,
      workspaceEvents: new WorkspaceEventBus(),
      onManagerEngine: (built) => { engine = built; },
    });
    const created = await app.request('/api/v1/workspace/managers', {
      method: 'POST',
      headers: { 'content-type': 'application/json', host: '127.0.0.1' },
      body: JSON.stringify({ instructions: 'Watch', projects: 'all' }),
    });
    expect(created.status).toBe(201);
    const { id: managerId } = await created.json() as { id: string };
    const automation = automationStore.create({
      name: 'Nightly notes',
      enabled: false,
      kind: 'schedule',
      schedule: { type: 'cron', expr: '0 4 * * *' },
      schedules: [{ type: 'cron', expr: '0 4 * * *' }],
      task: { prompt: 'Summarize the notes' },
      report: { managerId, mode: 'post-result' },
    } as Parameters<AutomationStore['create']>[0]);
    const run = { ...record, automationTrigger: { automationId: automation.id } } as unknown as RunRecord;

    expect(probe).toBeDefined();
    const named = probe!(run);
    expect(named).toMatchObject({ managerId, token: expect.stringMatching(/^routine-/) });
    expect(engine!.callerTurn(managerId, named!.token)).toBe('routine');
    expect(probe!({ id: 'r2', status: 'running' } as unknown as RunRecord)).toBeUndefined();

    process.env.CEZ_MANAGERS = '0';
    expect(probe!(run)).toBeUndefined();
  });

  it('holds a routine\'s merge for approval and refuses it decisions and job removal', async () => {
    let live = true;
    const app = createApp({
      repoRoot: root,
      version: 'test',
      store,
      manager: { setRoutineManagerProbe: () => {}, isActive: () => false } as unknown as RunManager,
      workspaceEvents: new WorkspaceEventBus(),
      onManagerEngine: (built) => { engine = built; },
    });
    const headers = { 'content-type': 'application/json', host: '127.0.0.1' };
    const created = await app.request('/api/v1/workspace/managers', { method: 'POST', headers, body: JSON.stringify({ instructions: 'Watch', projects: 'all' }) });
    const { id } = await created.json() as { id: string };
    const token = engine!.routineToken(id, 'routine-run', () => live);
    const asRoutine = { ...headers, [MANAGER_TURN_TOKEN_HEADER]: token };

    const propose = vi.spyOn(engine!, 'propose').mockResolvedValue({ actionId: 'card-1', status: 'pending' });
    const merge = { action: { type: 'merge-pr', projectId: 'demo', number: 42, method: 'squash' } };
    expect((await app.request(`/api/v1/workspace/managers/${id}/actions`, { method: 'POST', headers: asRoutine, body: JSON.stringify(merge) })).status).toBe(201);
    expect(propose.mock.calls[0]?.[3]).toEqual({ holdAutoMerge: 'Approve this merge in the cockpit' });

    const decide = vi.spyOn(engine!, 'decide');
    const decision = await app.request(`/api/v1/workspace/managers/${id}/actions/card-1/decision`, { method: 'POST', headers: asRoutine, body: JSON.stringify({ decision: 'approve' }) });
    expect(decision.status).toBe(403);
    expect(decide).not.toHaveBeenCalled();

    const removeJob = vi.spyOn(engine!, 'removeJob');
    const removed = await app.request(`/api/v1/workspace/managers/${id}/jobs/job-1`, { method: 'DELETE', headers: asRoutine });
    expect(removed.status).toBe(403);
    expect(removeJob).toHaveBeenCalledWith(id, 'job-1', token);
    live = false;
  });
});
