import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RunStore } from '../runs/store.ts';
import type { RunManager } from '../workflows/run.ts';
import { apiRequest } from './loopback-request.testkit.ts';
import { createApp } from './server.ts';
import { followActivity, HEARD_THROTTLE_MS, parseActivityRuns, slimActivityEvent } from './workspace-activity.ts';

const tool = (title: string) => ({ type: 'item.started', ts: '2026-01-01T00:00:00.000Z', item: { kind: 'tool', toolKind: 'execute', title, name: 'Bash', input: { command: 'secret' } } });

describe('workspace activity (one connection for a goal\'s running tasks)', () => {
  let root: string;
  let store: RunStore;
  let app: Hono;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'cez-activity-'));
    mkdirSync(join(root, '.ai/cezar'), { recursive: true });
    store = RunStore.open(join(root, '.ai/cezar'));
    app = createApp({ repoRoot: root, store, manager: {} as RunManager, version: 'test' });
  });

  afterEach(() => {
    store.flush();
    rmSync(root, { recursive: true, force: true });
  });

  it('parses unique project/run keys and skips malformed ones', () => {
    expect(parseActivityRuns('a/r1,a/r1,/x,b/,c/r/2,b/r2')).toEqual([{ projectId: 'a', runId: 'r1' }, { projectId: 'b', runId: 'r2' }]);
  });

  it('slims a step to what the line reads, never a tool input', () => {
    expect(slimActivityEvent(tool('Ran npm test'))).toEqual({ type: 'item.started', ts: '2026-01-01T00:00:00.000Z', item: { kind: 'tool', toolKind: 'execute', title: 'Ran npm test', name: 'Bash' } });
    expect(slimActivityEvent({ type: 'item.delta', ts: 'x', item: { text: 'secret' } })).toEqual({ type: 'item.delta', ts: 'x' });
  });

  it('seeds each run, forwards live steps and throttles the rest', async () => {
    const run = store.createRun({ title: 'run', workflow: 'w', task: 't', steps: [] });
    store.appendEvent(run.id, tool('Read a.ts'));
    store.flush();
    const frames: unknown[] = [];
    let clock = 0;
    const off = await followActivity(
      [{ projectId: 'p', runId: run.id }, { projectId: 'gone', runId: 'x' }],
      (projectId) => (projectId === 'p' ? { store, dataDir: join(root, '.ai/cezar') } : undefined),
      (frame) => frames.push(frame),
      () => clock,
    );
    expect(frames).toEqual([{ projectId: 'p', runId: run.id, seed: true, events: [expect.objectContaining({ item: expect.objectContaining({ title: 'Read a.ts' }) })] }]);
    store.appendEvent(run.id, tool('Edited b.ts'));
    clock = HEARD_THROTTLE_MS;
    store.appendEvent(run.id, { type: 'item.delta' });
    store.appendEvent(run.id, { type: 'item.delta' });
    expect(frames).toHaveLength(3);
    off();
    store.appendEvent(run.id, tool('Ran tsc'));
    expect(frames).toHaveLength(3);
  });

  it('is a chained, workspace-level SSE route', async () => {
    const run = store.createRun({ title: 'run', workflow: 'w', task: 't', steps: [] });
    const response = await apiRequest(app, `/api/v1/workspace/activity?runs=${encodeURIComponent(`default/${run.id}`)}`);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    let text = '';
    while (!text.includes('event: activity')) text += new TextDecoder().decode((await reader.read()).value);
    expect(text).toContain(`"runId":"${run.id}"`);
    await reader.cancel();
    expect((await apiRequest(app, '/api/v1/workspace/activity')).status).toBe(400);
  });
});
