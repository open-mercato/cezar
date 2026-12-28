import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { attentionSkipsResponseSchema } from '@open-mercato/cezar-contract';
import { createAttentionSkipStore } from '../attention/skips.ts';
import { RunStore } from '../runs/store.ts';
import type { RunManager } from '../workflows/run.ts';
import { createApp, WorkspaceEventBus } from './server.ts';
import { apiRequest } from './loopback-request.testkit.ts';

vi.mock('../core/backend-detect.ts', () => ({ detectEnvironment: async () => [] }));

// Skip on a decision card (item-cfec0d): the routes, end to end, across a restart.
describe('attention skip routes', () => {
  const savedDry = process.env.CEZ_DRY_RUN;
  let repoRoot: string;
  let store: RunStore;

  beforeEach(() => {
    process.env.CEZ_DRY_RUN = '1';
    repoRoot = mkdtempSync(join(realpathSync(tmpdir()), 'cez-attention-skips-'));
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
  });

  afterEach(() => {
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true });
    if (savedDry === undefined) delete process.env.CEZ_DRY_RUN;
    else process.env.CEZ_DRY_RUN = savedDry;
  });

  const build = () => {
    const workspaceEvents = new WorkspaceEventBus();
    const events: Array<[string, unknown]> = [];
    workspaceEvents.on((event, data) => { if (event === 'attention-change' || event === 'goal-change') events.push([event, data]); });
    const attentionSkips = createAttentionSkipStore(() => join(repoRoot, 'attention-skips.json'));
    const app = createApp({ repoRoot, store, manager: {} as RunManager, version: '0.0.0-test', attentionSkips, workspaceEvents });
    const request = async (path: string, body?: unknown) => {
      const response = await apiRequest(app, path, body === undefined ? undefined : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      return { status: response.status, body: await response.json() as unknown };
    };
    return { request, events };
  };

  it('records a skip, keeps it across a restart and clears it on reopen', async () => {
    const first = build();
    const set = await first.request('/api/v1/workspace/attention/skips', { key: 'ask:mgr:id:review-41', head: 'A'.repeat(40), managerId: 'mgr' });
    expect(set.status).toBe(200);
    expect(attentionSkipsResponseSchema.strict().parse(set.body).skips).toEqual([
      expect.objectContaining({ key: 'ask:mgr:id:review-41', head: 'a'.repeat(40), managerId: 'mgr' }),
    ]);
    expect(first.events).toEqual([['attention-change', {}], ['goal-change', { managerId: 'mgr' }]]);

    const restarted = build();
    const read = attentionSkipsResponseSchema.parse((await restarted.request('/api/v1/workspace/attention/skips')).body);
    expect(read.skips.map((entry) => entry.key)).toEqual(['ask:mgr:id:review-41']);
    const cleared = await restarted.request('/api/v1/workspace/attention/skips/clear', { key: 'ask:mgr:id:review-41' });
    expect(attentionSkipsResponseSchema.parse(cleared.body).skips).toEqual([]);
    expect(restarted.events.at(-1)).toEqual(['goal-change', { managerId: 'mgr' }]);
  });

  it('refuses a body that names no card', async () => {
    const { request } = build();
    expect((await request('/api/v1/workspace/attention/skips', { head: 'abc' })).status).toBe(400);
    expect((await request('/api/v1/workspace/attention/skips', { key: 'k', extra: 1 })).status).toBe(400);
  });
});
