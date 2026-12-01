import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BulkRunsResponse } from '@open-mercato/cezar-contract';
import { createWorktree } from '../git-worktree.ts';
import { RunStore } from '../runs/store.ts';
import type { RunManager } from '../workflows/run.ts';
import { apiRequest } from './loopback-request.testkit.ts';
import { createApp } from './server.ts';
import { track } from '../telemetry.ts';

vi.mock('../telemetry.ts', async (importOriginal) => ({ ...(await importOriginal<object>()), track: vi.fn() }));

const exec = promisify(execFile);
const GIT_ID = ['-c', 'user.name=test', '-c', 'user.email=test@local'];
const JSON_POST = { method: 'POST', headers: { origin: 'http://127.0.0.1:4321', 'content-type': 'application/json' } };

describe('POST /runs/bulk-{cancel,archive,delete}', () => {
  let repo: string;
  let cezHome: string;
  let store: RunStore;
  let app: Hono;
  let active: Set<string>;
  let cancel: ReturnType<typeof vi.fn>;
  let reclaimOf: ReturnType<typeof vi.fn>;
  const savedHome = process.env.CEZ_HOME;

  beforeEach(async () => {
    vi.mocked(track).mockClear();
    cezHome = mkdtempSync(join(tmpdir(), 'cez-bulk-home-'));
    process.env.CEZ_HOME = cezHome;
    repo = mkdtempSync(join(tmpdir(), 'cez-bulk-'));
    await exec('git', ['init', '-q', '-b', 'main'], { cwd: repo });
    writeFileSync(join(repo, 'base.txt'), 'base\n');
    await exec('git', ['add', '-A'], { cwd: repo });
    await exec('git', [...GIT_ID, 'commit', '-q', '-m', 'base'], { cwd: repo });
    mkdirSync(join(repo, '.ai/cezar'), { recursive: true });
    store = RunStore.open(join(repo, '.ai/cezar'));
    active = new Set();
    // The real manager's contract, reduced: cancel settles the record and frees the slot.
    cancel = vi.fn((id: string) => {
      if (!active.has(id)) return false;
      active.delete(id);
      store.updateRun(id, { status: 'cancelled' });
      return true;
    });
    reclaimOf = vi.fn(async () => []);
    const manager = {
      isActive: (id: string) => active.has(id),
      cancel,
      reclaimWorktreesOf: reclaimOf,
      sweepPrHeadRefs: async () => {},
    } as unknown as RunManager;
    app = createApp({ repoRoot: repo, store, manager, version: '0.0.0-test' });
  });

  afterEach(() => {
    store.flush();
    if (savedHome === undefined) delete process.env.CEZ_HOME;
    else process.env.CEZ_HOME = savedHome;
    rmSync(repo, { recursive: true, force: true });
    rmSync(cezHome, { recursive: true, force: true });
  });

  function run(status: 'running' | 'queued' | 'done' | 'review'): string {
    const { id } = store.createRun({ title: status, workflow: 'w', task: 't', steps: [] });
    store.updateRun(id, { status });
    if (status === 'running' || status === 'queued') active.add(id);
    return id;
  }

  async function post(path: string, ids: string[]): Promise<BulkRunsResponse> {
    const res = await apiRequest(app, `/api/v1/runs/${path}`, { ...JSON_POST, body: JSON.stringify({ ids }) });
    expect(res.status).toBe(200);
    return (await res.json()) as BulkRunsResponse;
  }

  it('cancel stops live tasks and skips finished and unknown ids', async () => {
    const live = run('running');
    const queued = run('queued');
    const done = run('done');
    const { results } = await post('bulk-cancel', [live, queued, done, 'missing']);
    expect(results).toEqual([
      { id: live, status: 'ok' },
      { id: queued, status: 'ok' },
      { id: done, status: 'skipped', reason: 'not running' },
      { id: 'missing', status: 'skipped', reason: 'not found' },
    ]);
    expect(store.getRun(live)?.status).toBe('cancelled');
    expect(store.getRun(done)?.status).toBe('done');
  });

  it('archive stops a running task first, then archives every state and reclaims each worktree', async () => {
    const live = run('running');
    const review = run('review');
    const { results } = await post('bulk-archive', [live, review, 'missing']);
    expect(results.map((r) => r.status)).toEqual(['ok', 'ok', 'skipped']);
    expect(cancel).toHaveBeenCalledWith(live);
    expect(cancel).not.toHaveBeenCalledWith(review);
    expect(store.getRun(live)).toMatchObject({ archived: true, status: 'cancelled' });
    expect(store.getRun(review)).toMatchObject({ archived: true, status: 'review' });
    expect(reclaimOf).toHaveBeenCalledWith([live]);
    expect(reclaimOf).toHaveBeenCalledWith([review]);
  });

  it('delete stops an active task and removes it with its worktree and branch, like single delete', async () => {
    const live = run('running');
    const wt = await createWorktree(repo, live, 'main');
    store.updateRun(live, { worktreePath: wt.path, branch: wt.branch });
    const done = run('done');
    const { results } = await post('bulk-delete', [live, done, 'missing']);
    expect(results).toEqual([
      { id: live, status: 'ok' },
      { id: done, status: 'ok' },
      { id: 'missing', status: 'skipped', reason: 'not found' },
    ]);
    expect(store.getRun(live)).toBeUndefined();
    expect(store.getRun(done)).toBeUndefined();
    expect(existsSync(wt.path)).toBe(false);
    const { stdout } = await exec('git', ['branch', '--list', wt.branch], { cwd: repo });
    expect(stdout.trim()).toBe('');
    // One `task_deleted` per removed task, labelled like single delete's; none for the unknown id.
    const deletedLabels = vi.mocked(track).mock.calls.filter(([event]) => event === 'task_deleted').map(([, props]) => props?.label);
    expect(deletedLabels).toEqual(['running', 'done']);
  });

  it('rejects an empty or malformed id list', async () => {
    for (const body of [{ ids: [] }, {}, { ids: 'x' }]) {
      const res = await apiRequest(app, '/api/v1/runs/bulk-delete', { ...JSON_POST, body: JSON.stringify(body) });
      expect(res.status).toBe(400);
    }
  });
});
