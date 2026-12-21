import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PrepareLifecycle } from '../automations/prepare-lifecycle.ts';
import { settledPush } from '../automations/script-store.ts';
import { RunStore } from '../runs/store.ts';
import type { RunManager } from '../workflows/run.ts';
import { apiRequest } from './loopback-request.testkit.ts';
import { createApp } from './server.ts';

// Routine scripts live in the store under ~/.cezar/scripts, never in a checkout or a task worktree.
describe('routine scripts API', () => {
  let root: string;
  let home: string;
  let store: RunStore;
  let lifecycle: PrepareLifecycle;
  const saved = { automations: process.env.CEZ_AUTOMATIONS, remote: process.env.CEZ_REMOTE, home: process.env.CEZ_HOME };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'cezar-scripts-api-'));
    home = mkdtempSync(join(tmpdir(), 'cezar-scripts-api-home-'));
    process.env.CEZ_HOME = home;
    delete process.env.CEZ_AUTOMATIONS;
    delete process.env.CEZ_REMOTE;
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
    mkdirSync(join(root, '.ai/cezar/scripts'), { recursive: true });
    store = RunStore.open(join(root, '.ai/cezar'));
    lifecycle = new PrepareLifecycle();
  });
  afterEach(async () => {
    await settledPush();
    await lifecycle.shutdown();
    store.flush();
    rmSync(root, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
    for (const [key, name] of [['automations', 'CEZ_AUTOMATIONS'], ['remote', 'CEZ_REMOTE'], ['home', 'CEZ_HOME']] as const) {
      if (saved[key] === undefined) delete process.env[name];
      else process.env[name] = saved[key];
    }
  });

  const app = () => createApp({ repoRoot: root, store, manager: {} as RunManager, version: 'test', prepareLifecycle: lifecycle });
  const json = (body: unknown, method = 'POST', headers: Record<string, string> = {}): RequestInit => ({
    method, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
  const routine = (run: string) => ({
    name: 'Demo gate', kind: 'schedule', schedule: { type: 'daily', hour: 4, minute: 0 },
    prepare: { run }, task: { prompt: 'Act on this:\n{{script.output}}' },
  });
  const read = async (res: Response) => (await res.json()) as any;

  it('moves a new routine script into the store and lists it with its routine', async () => {
    writeFileSync(join(root, '.ai/cezar/scripts/gate.sh'), 'echo demo\n');
    const server = app();
    const created = (await read(await apiRequest(server, '/api/v1/automations', json(routine('bash .ai/cezar/scripts/gate.sh'))))).automation;
    expect(created.prepare.run).toMatch(/^bash "\$CEZ_SCRIPTS_DIR\/[^/]+\/gate\.sh"$/);
    const list = await read(await apiRequest(server, '/api/v1/routine-scripts'));
    expect(list.files).toEqual([expect.objectContaining({ path: `${list.project}/gate.sh`, routines: [{ id: created.id, name: 'Demo gate', enabled: false }] })]);
    expect(list.routines[0].refs).toEqual([{ kind: 'store', path: `${list.project}/gate.sh`, exists: true }]);
  });

  it('restores a missing script from a task worktree for the user, never for an agent', async () => {
    const server = app();
    const created = (await read(await apiRequest(server, '/api/v1/automations', json(routine('bash .ai/cezar/scripts/gone.sh'))))).automation;
    expect(created.prepare.run).toBe('bash .ai/cezar/scripts/gone.sh');
    const worktree = join(root, '.ai/cezar/worktrees/task-1/.ai/cezar/scripts');
    mkdirSync(worktree, { recursive: true });
    writeFileSync(join(worktree, 'gone.sh'), 'echo restored\n');

    const copies = await read(await apiRequest(server, `/api/v1/routine-scripts/copies?id=${created.id}`));
    expect(copies.copies).toEqual([expect.objectContaining({ source: 'worktree', ref: 'task-1', content: 'echo restored\n' })]);
    const agent = await apiRequest(server, '/api/v1/routine-scripts/restore', json({ id: created.id, copyId: copies.copies[0].id }, 'POST', { 'x-cez-agent': 'task' }));
    expect(agent.status).toBe(409);
    const restored = await apiRequest(server, '/api/v1/routine-scripts/restore', json({ id: created.id, copyId: copies.copies[0].id }));
    expect(restored.status).toBe(200);
    const after = (await read(await apiRequest(server, `/api/v1/automations/${created.id}`))).automation;
    expect(after.prepare.run).toMatch(/^bash "\$CEZ_SCRIPTS_DIR\/[^/]+\/gone\.sh"$/);
  });

  it("approves the user's own edit and leaves an agent's edit waiting for approval", async () => {
    writeFileSync(join(root, '.ai/cezar/scripts/gate.sh'), 'echo one\n');
    const server = app();
    const created = (await read(await apiRequest(server, '/api/v1/automations', json(routine('bash .ai/cezar/scripts/gate.sh'))))).automation;
    expect((await apiRequest(server, `/api/v1/automations/${created.id}/enable`, { method: 'POST' })).status).toBe(200);
    const path = created.prepare.run.match(/CEZ_SCRIPTS_DIR\/([^"]+)/)[1];
    const pinOf = async () => (await read(await apiRequest(server, `/api/v1/automations/${created.id}`))).automation.prepare.pins;
    const before = await pinOf();

    expect((await apiRequest(server, '/api/v1/routine-scripts/file', json({ path, content: 'echo two\n' }, 'PUT'))).status).toBe(200);
    const mine = await pinOf();
    expect(mine).not.toEqual(before);

    expect((await apiRequest(server, '/api/v1/routine-scripts/file', json({ path, content: 'echo three\n' }, 'PUT', { 'x-cez-agent': 'manager demo' }))).status).toBe(200);
    expect(await pinOf()).toEqual(mine);
    const history = await read(await apiRequest(server, `/api/v1/routine-scripts/history?path=${encodeURIComponent(path)}`));
    expect(history.commits.map((c: any) => c.author.kind)).toEqual(['manager', 'you', 'you']);
  });

  it('refuses the store from a hosted cockpit', async () => {
    process.env.CEZ_REMOTE = '1';
    expect((await apiRequest(app(), '/api/v1/routine-scripts')).status).toBe(409);
  });
});
