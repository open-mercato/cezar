import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RunStore } from '../runs/store.ts';
import { handoffPath } from '../handoff.ts';
import type { RunManager } from '../workflows/run.ts';
import { apiRequest } from './loopback-request.testkit.ts';
import { createApp } from './server.ts';
import { buildPrBody } from './forge/github.ts';

/** GET /runs leaves out `workflowDef` (~1.3 MB per run); `?full=1` and GET /runs/:id keep it. */
describe('GET /runs omits workflowDef', () => {
  let repoRoot: string;
  let store: RunStore;
  let id: string;

  beforeEach(() => {
    repoRoot = mkdtempSync(join(realpathSync(tmpdir()), 'cez-runs-slim-'));
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    id = store.createRun({ title: 't', workflow: 'w', task: 't', steps: [] }).id;
    store.updateRun(id, { workflowDef: { name: 'w', steps: [], source: 'file' } });
  });
  afterEach(() => {
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true });
  });

  const get = async (path: string) => {
    const app = createApp({ repoRoot, store, manager: {} as RunManager, version: '0.0.0-test' });
    const res = await apiRequest(app, path);
    expect(res.status).toBe(200);
    return res.json();
  };

  it('slim by default', async () => {
    const run = ((await get('/api/v1/runs')) as Array<Record<string, unknown>>)[0]!;
    expect(run.id).toBe(id);
    expect('workflowDef' in run).toBe(false);
  });

  it('?full=1 and /runs/:id keep it', async () => {
    const run = ((await get('/api/v1/runs?full=1')) as Array<Record<string, unknown>>)[0]!;
    expect(run.workflowDef).toBeDefined();
    expect(((await get(`/api/v1/runs/${id}`)) as Record<string, unknown>).workflowDef).toBeDefined();
  });

  it('keeps the raw resume handle for recovery and returns a stable alias from list and detail', async () => {
    const raw = 'thread-synthetic-handle-7';
    store.addStep(id, { id: 'step', name: 'Work', kind: 'agent' });
    store.registerManagedRunSecret(id, 'synthetic-handle');
    store.updateStep(id, 'step', { sessionId: raw });
    const detail = await get(`/api/v1/runs/${id}`) as { steps: Array<{ sessionId: string; sessionIdProjected: true }> };
    expect(detail.steps[0]).toMatchObject({ sessionIdProjected: true });
    const publicId = detail.steps[0]?.sessionId;
    expect(publicId).toBeTruthy();
    expect(JSON.stringify(detail)).not.toContain('synthetic-handle');
    store.flush();
    store = RunStore.open(store.getDataDir());
    expect(store.getRun(id)?.steps[0]?.sessionId).toBe(raw);
    expect(await get('/api/v1/runs')).toMatchObject([{ steps: [{ sessionId: publicId, sessionIdProjected: true }] }]);
  });

  it('redacts legacy journal text in the handoff API, variants and constructed PR body', async () => {
    const key = 'synthetic-journal-key';
    store.registerManagedRunSecret(id, key);
    store.updateRun(id, { groupId: 'variants' });
    writeFileSync(handoffPath(store.getDataDir(), id), `## Goal\n\nWork\n\n## Progress log\n\n- Checked ${key}\n`);
    const app = createApp({ repoRoot, store, manager: {} as RunManager, version: '0.0.0-test' });
    const handoff = await apiRequest(app, `/api/v1/runs/${id}/handoff`);
    expect(await handoff.text()).toContain('Checked [REDACTED]');
    const group = await get('/api/v1/groups/variants');
    expect(group).toMatchObject({ runs: [{ handoffExcerpt: '- Checked [REDACTED]' }] });
    const body = buildPrBody(store.readPublishedHandoff(id), 'Work');
    expect(body).toContain('Checked [REDACTED]');
    expect(body).not.toContain(key);
  it('redacts Telegram delivery identifiers from list and detail responses', async () => {
    const source = { provider: 'telegram' as const,
      id: randomUUID(), botId: 'bot-123', epoch: randomUUID(), projectId: 'project', receiverId: 'receiver',
      grantId: randomUUID(), grantGeneration: randomUUID(), enableGeneration: randomUUID(), chatId: 'chat-456',
      userId: 'user-456', sourceMessageId: '7', updateId: 8, episodeId: 'episode', requestId: randomUUID(),
      state: 'finished' as const, createdAt: 1, updatedAt: 2,
    };
    const telegramId = store.createRun({ title: 'telegram', workflow: 'w', task: 't', steps: [], chatSource: source }).id;

    for (const path of ['/api/v1/runs', `/api/v1/runs/${telegramId}`]) {
      const runs = path.endsWith('/runs')
        ? (await get(path) as Array<Record<string, unknown>>)
        : [await get(path) as Record<string, unknown>];
      const wireSource = runs.find((run) => run.id === telegramId)?.chatSource as Record<string, unknown>;
      expect(wireSource).toMatchObject({ id: source.id, projectId: 'project' });
      expect(wireSource).not.toHaveProperty('state');
      expect(wireSource).not.toHaveProperty('chatId');
      expect(wireSource).not.toHaveProperty('userId');
      expect(wireSource).not.toHaveProperty('botId');
      expect(wireSource).not.toHaveProperty('grantId');
      expect(wireSource).not.toHaveProperty('sourceMessageId');
      expect(wireSource).not.toHaveProperty('updateId');
    }
  });
});
