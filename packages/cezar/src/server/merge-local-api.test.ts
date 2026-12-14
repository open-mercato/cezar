import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RunStore, type RunRecord } from '../runs/store.ts';
import { RunManager } from '../workflows/run.ts';
import { createApp } from './server.ts';

const sameOrigin = { host: '127.0.0.1:4321', origin: 'http://127.0.0.1:4321', 'sec-fetch-site': 'same-origin' };

describe('POST /runs/:id/merge-local (#2807)', { timeout: 20_000 }, () => {
  let root: string;
  let worktree: string;
  let store: RunStore;
  let manager: RunManager;
  let app: Hono;
  let id: string;

  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const merge = async (runId = id) => {
    const response = await app.request(`/api/v1/runs/${runId}/merge-local`, { method: 'POST', headers: sameOrigin }, {
      incoming: { socket: { localAddress: '127.0.0.1', remoteAddress: '127.0.0.1' } },
    });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  const patch = (fields: Partial<RunRecord>) => store.updateRun(id, fields);

  beforeEach(() => {
    vi.stubEnv('CEZ_TELEMETRY', '0');
    root = mkdtempSync(join(tmpdir(), 'cez-merge-api-'));
    git(root, 'init', '-q', '-b', 'main');
    git(root, 'config', 'user.name', 'test');
    git(root, 'config', 'user.email', 'test@local');
    writeFileSync(join(root, 'a.txt'), 'one\n');
    git(root, 'add', 'a.txt');
    git(root, 'commit', '-q', '-m', 'base');
    worktree = join(root, '.ai/cezar/worktrees/task');
    mkdirSync(join(root, '.ai/cezar/worktrees'), { recursive: true });
    git(root, 'worktree', 'add', '-q', '-b', 'cez/task', worktree, 'main');
    writeFileSync(join(worktree, 'b.txt'), 'two\n');
    git(worktree, 'add', 'b.txt');
    git(worktree, 'commit', '-q', '-m', 'task work');
    store = RunStore.open(join(root, '.ai/cezar'));
    manager = new RunManager(store, root);
    app = createApp({ repoRoot: root, store, manager, version: '0.0.0-test' });
    id = store.createRun({ title: 't', task: 't', workflow: 'quick-task', steps: [] }).id;
    patch({ status: 'review', branch: 'cez/task', baseBranch: 'main', worktreePath: worktree });
  });

  afterEach(() => {
    manager.dispose();
    store.flush();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  it('merges a reviewed task into the local base and records it', async () => {
    const tip = git(worktree, 'rev-parse', 'HEAD');
    expect(await merge()).toEqual({ status: 200, body: { merged: true, base: 'main', sha: tip, fastForward: true } });
    expect(git(root, 'rev-parse', 'main')).toBe(tip);
    expect(store.getRun(id)).toMatchObject({
      status: 'done',
      completionReason: 'accepted',
      landing: { status: 'landed', branch: 'main', sha: tip, pushed: false, files: ['b.txt'] },
    });
  });

  it.each([
    ['an unfinished task', () => patch({ status: 'waiting' }), 'only a finished task'],
    ['a dispatched child', () => patch({ dispatch: { parentRunId: 'p' } as RunRecord['dispatch'] }), 'parent'],
    ['uncommitted work in the worktree', () => writeFileSync(join(worktree, 'b.txt'), 'edit\n'), 'uncommitted'],
    ['a dirty project folder', () => writeFileSync(join(root, 'a.txt'), 'edit\n'), 'uncommitted'],
    ['required checks', () => writeFileSync(join(root, '.ai/cezar/config.json'), '{"requiredChecks":["true"]}'), 'required checks'],
    ['a worktree switched to another branch', () => git(worktree, 'checkout', '-q', '-b', 'elsewhere'), 'is not on cez/task'],
  ])('answers 409 for %s and leaves main alone', async (_name, arrange, reason) => {
    const before = git(root, 'rev-parse', 'main');
    arrange();
    const answer = await merge();
    expect(answer).toMatchObject({ status: 409, body: { error: expect.stringContaining(reason) } });
    expect(git(root, 'rev-parse', 'main')).toBe(before);
    expect(store.getRun(id)?.landing).toBeUndefined();
  });

  it('answers 404 for an unknown task', async () => {
    expect((await merge('nope')).status).toBe(404);
  });
});
