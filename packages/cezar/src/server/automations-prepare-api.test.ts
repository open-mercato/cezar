import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RunStore } from '../runs/store.ts';
import type { RunManager } from '../workflows/run.ts';
import { apiRequest } from './loopback-request.testkit.ts';
import { createApp } from './server.ts';

// Prepare scripts on scheduled automations (spec 2026-12-15-automation-prepare-scripts).
describe('automation API — prepare scripts', () => {
  let root: string;
  let home: string;
  let store: RunStore;
  const saved = { automations: process.env.CEZ_AUTOMATIONS, remote: process.env.CEZ_REMOTE };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'cezar-prepare-api-'));
    home = mkdtempSync(join(tmpdir(), 'cezar-prepare-api-home-'));
    process.env.CEZ_HOME = home;
    delete process.env.CEZ_AUTOMATIONS;
    delete process.env.CEZ_REMOTE;
    mkdirSync(join(root, '.ai/cezar'), { recursive: true });
    mkdirSync(join(root, 'scripts'), { recursive: true });
    writeFileSync(join(root, 'scripts/check.sh'), 'echo found one\n');
    store = RunStore.open(join(root, '.ai/cezar'));
  });
  afterEach(() => {
    store.flush();
    rmSync(root, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
    delete process.env.CEZ_HOME;
    for (const [key, name] of [['automations', 'CEZ_AUTOMATIONS'], ['remote', 'CEZ_REMOTE']] as const) {
      if (saved[key] === undefined) delete process.env[name];
      else process.env[name] = saved[key];
    }
  });

  const app = () => createApp({ repoRoot: root, store, manager: {} as RunManager, version: 'test' });
  const json = (body: unknown, method = 'POST', headers: Record<string, string> = {}): RequestInit => ({
    method, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
  const scripted = {
    name: 'Nightly check', kind: 'schedule', schedule: { type: 'daily', hour: 4, minute: 0 },
    prepare: { run: 'bash scripts/check.sh' },
    task: { prompt: 'Act on this:\n{{script.output}}' },
  };
  const create = async (server: ReturnType<typeof app>, body: unknown = scripted) =>
    ((await (await apiRequest(server, '/api/v1/automations', json(body))).json()) as any).automation;
  const waitForLog = async (server: ReturnType<typeof app>, id: string) => {
    for (let i = 0; i < 100; i += 1) {
      const rows = ((await (await apiRequest(server, `/api/v1/automation-log?automationId=${id}`)).json()) as any).records ?? [];
      if (rows.length) return rows;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error('no log row');
  };

  it('refuses a prepare script on a poll and a script placeholder without one', async () => {
    const server = app();
    const poll = await apiRequest(server, '/api/v1/automations', json({ ...scripted, kind: 'github', schedule: undefined, events: ['issue.opened'], intervalSeconds: 300 }));
    expect(poll.status).toBe(400);
    const bare = await apiRequest(server, '/api/v1/automations', json({ ...scripted, prepare: undefined }));
    expect(bare.status).toBe(400);
    expect(((await bare.json()) as any).error).toContain('{{script.output}}');
  });

  it('refuses scripts from a hosted cockpit', async () => {
    process.env.CEZ_REMOTE = '1';
    const refused = await apiRequest(app(), '/api/v1/automations', json(scripted));
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as any).error).toContain('local cockpit');
    const tried = await apiRequest(app(), '/api/v1/automations/prepare/try', json({ prepare: { run: 'echo hi' } }));
    expect(tried.status).toBe(409);
  });

  it('pins script files on enable, refuses an agent enabling, and pauses on an agent edit', async () => {
    const server = app();
    const created = await create(server);
    expect(created.enabled).toBe(false);
    const byAgent = await apiRequest(server, `/api/v1/automations/${created.id}/enable`, { method: 'POST', headers: { 'x-cez-agent': 'task' } });
    expect(byAgent.status).toBe(409);

    const enabled = await apiRequest(server, `/api/v1/automations/${created.id}/enable`, { method: 'POST' });
    expect(enabled.status).toBe(200);
    const pinned = ((await (await apiRequest(server, `/api/v1/automations/${created.id}`)).json()) as any).automation;
    expect(pinned.prepare.pins).toEqual([{ path: 'scripts/check.sh', sha256: expect.stringMatching(/^[0-9a-f]{64}$/) }]);

    // A rename keeps the approved pins.
    const { prepare: _, ...rest } = scripted;
    const renamed = await apiRequest(server, `/api/v1/automations/${created.id}`, json({ ...rest, prepare: scripted.prepare, name: 'Renamed', enabled: true, expectedRevision: pinned.revision }, 'PUT'));
    expect(renamed.status).toBe(200);
    const kept = ((await renamed.json()) as any).automation;
    expect(kept.prepare.pins).toEqual(pinned.prepare.pins);

    const edited = await apiRequest(server, `/api/v1/automations/${created.id}`, json({ ...rest, prepare: { run: 'echo changed' }, enabled: true, expectedRevision: kept.revision }, 'PUT', { 'x-cez-agent': 'task' }));
    expect(edited.status).toBe(200);
    expect(((await edited.json()) as any).automation).toMatchObject({ enabled: false });
  });

  it('shows the current script contents beside the approved hash', async () => {
    const server = app();
    const created = await create(server, { ...scripted, enable: true });
    writeFileSync(join(root, 'scripts/check.sh'), 'echo something else\n');
    const files = ((await (await apiRequest(server, `/api/v1/automations/${created.id}/script`)).json()) as any).files;
    expect(files[0]).toMatchObject({ path: 'scripts/check.sh', content: 'echo something else\n', changed: true });
  });

  it('runs a script by hand in the background and logs nothing to do', async () => {
    const server = app();
    const created = await create(server, { ...scripted, prepare: { run: 'true' } });
    const unapproved = await apiRequest(server, `/api/v1/automations/${created.id}/run`, { method: 'POST' });
    expect(unapproved.status).toBe(409);
    expect((await apiRequest(server, `/api/v1/automations/${created.id}/enable`, { method: 'POST' })).status).toBe(200);
    expect((await apiRequest(server, `/api/v1/automations/${created.id}/pause`, { method: 'POST' })).status).toBe(200);
    const run = await apiRequest(server, `/api/v1/automations/${created.id}/run`, { method: 'POST' });
    expect(run.status).toBe(202);
    expect(await run.json()).toEqual({ preparing: true });
    const rows = await waitForLog(server, created.id);
    expect(rows[0]).toMatchObject({ result: 'nothing-to-do', script: { verdict: 'nothing', agentStarted: false } });
  });

  it('refuses to try a command from a task or manager', async () => {
    const server = app();
    for (const agent of ['task', 'manager']) {
      const response = await apiRequest(server, '/api/v1/automations/prepare/try', json({ prepare: { run: 'true' } }, 'POST', { 'x-cez-agent': agent }));
      expect(response.status).toBe(409);
    }
  });

  it('tries a script and renders the prompt the agent would get', async () => {
    const response = await apiRequest(app(), '/api/v1/automations/prepare/try', json({ prepare: { run: 'echo two findings' }, prompt: 'Fix:\n{{script.output}}' }));
    expect(response.status).toBe(200);
    const body = (await response.json()) as any;
    expect(body).toMatchObject({ verdict: 'work', agentStarts: true, exitCode: 0, stdout: 'two findings\n' });
    expect(body.prompt).toContain('Fix:\ntwo findings');
    const empty = (await (await apiRequest(app(), '/api/v1/automations/prepare/try', json({ prepare: { run: 'true' } }))).json()) as any;
    expect(empty).toMatchObject({ verdict: 'nothing', agentStarts: false });
  });
});
