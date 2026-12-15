import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RunStore } from '../runs/store.ts';
import type { RunManager } from '../workflows/run.ts';
import { createApp } from './server.ts';
import { apiRequest } from './loopback-request.testkit.ts';

describe('PATCH /api/v1/runs/:id { autonomous }', () => {
  let repoRoot: string;
  let store: RunStore;
  beforeEach(() => {
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-patch-auto-'));
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
  });
  afterEach(() => {
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true });
  });

  it('forwards the switch, and a refused one writes nothing', async () => {
    const setAutonomous = vi.fn(() => true);
    const editTask = vi.fn(() => false);
    const app = createApp({ repoRoot, store, manager: { setAutonomous, editTask } as unknown as RunManager, version: '0.0.0-test' });
    const record = store.createRun({ title: 'task', workflow: 'quick-task', task: 't', steps: [] });
    const patch = (body: unknown) =>
      apiRequest(app, `/api/v1/runs/${record.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

    expect((await patch({ autonomous: false })).status).toBe(200);
    expect(setAutonomous).toHaveBeenLastCalledWith(record.id, false);
    expect((await patch({ autonomous: true, task: 'new prompt' })).status).toBe(409);
    expect(setAutonomous).toHaveBeenCalledTimes(1);
    store.updateRun(record.id, { dispatch: { rootRunId: 'root', parentRunId: 'root' } });
    expect((await patch({ autonomous: true, title: 'renamed' })).status).toBe(409);
    expect(setAutonomous).toHaveBeenCalledTimes(1);
    expect(store.getRun(record.id)?.title).toBe('task');
  });
});
