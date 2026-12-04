import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentRunResult, AgentRunSpec, AgentRunner } from '../core/agent-runner.ts';
import type { ManagerEngine } from '../managers/engine.ts';
import * as goalItemRemoval from '../managers/goal-item-removal.ts';
import { GoalsStore } from '../managers/goals-store.ts';
import { RunStore } from '../runs/store.ts';
import type { RunManager } from '../workflows/run.ts';
import { createApp } from './server.ts';
import { apiRequest } from './loopback-request.testkit.ts';

/** `POST /runs/:id/cancel` keeps a canceller's reason on the run (spec 2026-10-31-managers, `task cancel`). */
describe('POST /runs/:id/cancel reason', () => {
  let repoRoot: string;
  let store: RunStore;

  beforeEach(() => {
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-cancel-reason-'));
    const dataDir = join(repoRoot, '.ai/cezar');
    mkdirSync(dataDir, { recursive: true });
    store = RunStore.open(dataDir);
  });

  afterEach(() => {
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true });
  });

  const manager = {
    cancel: (id: string) => {
      if (store.getRun(id)?.status !== 'running') return false;
      store.updateRun(id, { status: 'cancelled' });
      return true;
    },
  } as unknown as RunManager;
  const app = () => createApp({ repoRoot, store, manager, version: '0.0.0-test' });
  const running = () => {
    const run = store.createRun({ title: 't', workflow: 'quick-task', task: 't', steps: [] });
    store.updateRun(run.id, { status: 'running' });
    return run.id;
  };
  const cancel = (id: string, body?: unknown) => apiRequest(app(), `/api/v1/runs/${id}/cancel`, {
    method: 'POST',
    ...(body !== undefined ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
  });

  it('records why and by whom', async () => {
    const id = running();
    const res = await cancel(id, { reason: 'review only', cancelledBy: 'Coding Manager' });
    expect(await res.json()).toEqual({ cancelled: true });
    expect(store.getRun(id)).toMatchObject({ status: 'cancelled', cancelReason: 'review only', cancelledBy: 'Coding Manager' });
  });

  it('still takes an empty POST, as the cockpit sends it', async () => {
    const id = running();
    expect(await (await cancel(id)).json()).toEqual({ cancelled: true });
    expect(store.getRun(id)?.cancelReason).toBeUndefined();
  });

  it('leaves a settled run as it was', async () => {
    const id = running();
    store.updateRun(id, { status: 'done' });
    expect(await (await cancel(id, { reason: 'late' })).json()).toEqual({ cancelled: false });
    expect(store.getRun(id)?.cancelReason).toBeUndefined();
  });

  it('refuses single-run cancellation without the scoped manager forward', async () => {
    const id = running();
    expect((await cancel(id, { onlyRun: true })).status).toBe(403);
    expect(store.getRun(id)?.status).toBe('running');
  });

  it('returns the scoped cancellation conflict when authorization changes during forwarding', async () => {
    vi.stubEnv('CEZ_HOME', join(repoRoot, 'home'));
    vi.stubEnv('CEZ_DRY_RUN', '1');
    let engine!: ManagerEngine;
    let turn: AgentRunSpec | undefined;
    const runner: AgentRunner = {
      backend: 'claude',
      async run() { return { text: '', toolCalls: [], tokensUsed: 0 }; },
      async interrupt() {},
      startSession(spec) {
        turn = spec;
        let end!: () => void;
        const result = new Promise<AgentRunResult>((resolve) => {
          end = () => resolve({ text: '', toolCalls: [], tokensUsed: 0 });
        });
        return { open: true, end, interrupt: end, sendMessage: () => false, result };
      },
    };
    const disposers: Array<() => void> = [];
    createApp({
      repoRoot, store, manager, version: '0.0.0-test', bootProjectId: 'demo',
      onManagerEngine: (built) => { engine = built; },
      managerRunnerFor: () => runner,
      onDispose: (dispose) => { disposers.push(dispose); },
    });
    const authorized = vi.spyOn(goalItemRemoval, 'mayCancelGoalItemRun').mockReturnValueOnce(false);
    try {
      const owner = await engine.create({ instructions: 'Maintain goal', projects: 'all', cronMinutes: 0 });
      if ('error' in owner) throw new Error(owner.error);
      const id = running();
      store.updateRun(id, { startedByManager: { id: owner.id, name: owner.name } });
      const goals = new GoalsStore(() => {});
      const at = new Date().toISOString();
      const goal = goals.create(owner.id, { title: 'Verify the callback' }, at);
      const added = goals.addChecklistItem(owner.id, goal.id, {
        title: 'Check the fixture', addedBy: 'user', task: { projectId: 'demo', runId: id },
      }, at);
      if (!added || 'error' in added) throw new Error('checklist fixture unavailable');
      const request = await engine.requestGoalItemRemoval(owner.id, goal.id, added.item.id);
      if ('error' in request) throw new Error(request.error);
      await vi.waitFor(() => expect(turn?.env?.CEZ_MANAGER_TURN_TOKEN).toBeTruthy());

      const message = goals.allMessages(owner.id, goal.id).find((entry) => entry.kind === 'user');
      if (!message) throw new Error('removal request message unavailable');
      const result = await engine.completeGoalItemRemoval(owner.id, goal.id, message.id, turn?.env?.CEZ_MANAGER_TURN_TOKEN);
      expect(authorized).toHaveBeenCalledOnce();
      expect(result).toEqual({ error: 'The checklist item or its authorization changed.', status: 409 });
      expect(store.getRun(id)).toMatchObject({ status: 'running' });
      expect(store.getRun(id)?.cancelReason).toBeUndefined();
    } finally {
      authorized.mockRestore();
      await engine.shutdown();
      for (const dispose of disposers) dispose();
      vi.unstubAllEnvs();
    }
  });

  it('refuses a body that is not the schema', async () => {
    expect((await cancel(running(), { reason: 42 })).status).toBe(400);
  });
});
